#!/usr/bin/env bun
import type { ClassifyStatus } from "@changestack/schema";
import { Chat } from "./chat";
import { classify, diffHash, loadCached } from "./classify";
import { gatherFacts } from "./facts";
import { coderabbitComments } from "./coderabbit";
import { fallowFindings } from "./fallow";
import { describePr, parsePrTarget, type PullRequest, prDiff, resolvePr, viewPr } from "./gh";
import { type FileDiff, splitDiff } from "./git";
import { configuredModel, getHarness } from "./harness";
import { repoRoot } from "./paths";
import { openBrowser, type ReviewState, startServer } from "./serve";
import { loadWalkthrough, makeWalkthrough, walkthroughHash, walkthroughModel } from "./walkthrough";

const USAGE = `changestack — review AI-written changes in the order that matters

  changestack [<number|url>] [options]  open a PR for review: the given one, else the current
                                        branch's PR, else pick from open PRs (needs \`gh\`; no checkout).
                                        Writes the walkthrough (cached by diff hash), starts the viewer
                                        and opens it there. The diff is classified only when you ask
                                        in the viewer, or straight away when a classification is cached.
      --port <n>     viewer port (default 4317; falls back to a free one)
      --no-open      don't open the browser
      --refresh      ignore the cached walkthrough and classification; write the walkthrough again
      --diff         print the PR's raw diff to stdout and exit
      --walkthrough  write the PR's walkthrough (cached by diff hash) as JSON to stdout and exit;
                     how many of its line references held up goes to stderr

Environment: CHANGESTACK_MODEL pins the classifier's model; CHANGESTACK_CHAT_MODEL the model
that answers questions in the viewer's Ask panel (default sonnet); CHANGESTACK_TRANSCRIPT_CHARS
caps how much session transcript goes into the prompt (default 24000, 0 = off);
CHANGESTACK_WALKTHROUGH_MODEL the model that writes walkthroughs (default haiku).`;

function flagValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value`);
  args.splice(i, 2);
  return v;
}

/** How long opening a PR waits for fallow before showing it without fallow's findings. */
const FALLOW_WAIT_MS = 20_000;

/** The one command: pick the PR, serve it straight away, write the walkthrough in the background unless cached. */
async function openPr(args: string[]): Promise<void> {
  args = [...args];
  const portArg = flagValue(args, "--port");
  const port = portArg === undefined ? 4317 : Number(portArg);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`bad --port: ${portArg}`);
  const known = new Set(["--diff", "--no-open", "--refresh", "--walkthrough"]);
  const unknown = args.filter((a) => a.startsWith("--") && !known.has(a));
  if (unknown.length) throw new Error(`unknown option ${unknown[0]}; see \`changestack help\``);
  const positional = args.filter((a) => !a.startsWith("--"));
  if (positional.length > 1) throw new Error(`expected at most one PR, got: ${positional.join(" ")}`);

  const root = repoRoot();
  const pr = resolvePr(root, positional[0]);
  if (args.includes("--diff")) {
    process.stdout.write(prDiff(root, pr));
    return;
  }
  if (args.includes("--walkthrough")) {
    const diff = prDiff(root, pr);
    const hash = walkthroughHash(diff);
    const cached = args.includes("--refresh") ? null : loadWalkthrough(root, pr.number, hash);
    if (!cached) console.error(`changestack: writing the walkthrough for ${describePr(pr)} with ${walkthroughModel()}…`);
    const w = cached ?? (await makeWalkthrough({ root, pr, files: splitDiff(diff), hash }));
    const r = w.refs;
    console.error(`changestack: ${cached ? "cached, " : ""}${w.steps.length} step(s) by ${w.model}; line refs: ${r.exact}/${r.total} exact, ${r.clamped} clamped, ${r.dropped} dropped; ${r.stepsDropped} step(s) dropped`);
    if (w.usage) console.error(`changestack: tokens in ${w.usage.input + w.usage.cacheRead + w.usage.cacheWrite}, out ${w.usage.output}`);
    process.stdout.write(`${JSON.stringify(w, null, 2)}\n`);
    return;
  }

  const harness = getHarness();
  const idle = (files: number): ClassifyStatus => ({ state: "idle", files, model: configuredModel(harness) });
  const classifying = (files: number): ClassifyStatus => ({ state: "classifying", startedAt: new Date().toISOString(), files, model: configuredModel(harness), detail: "Starting…" });
  let files: FileDiff[] = [];
  let hash = "";
  let walkHash = "";
  /** Bumped on every load, so work started for an older head can't write over a newer one. */
  let gen = 0;

  const run = async () => {
    if (state.status.state !== "classifying") return;
    const started = state.status;
    const mine = gen;
    try {
      const annotation = await classify({
        root,
        pr: state.pr,
        files,
        hash,
        onProgress: (detail) => {
          if (mine === gen && state.status.state === "classifying") state.status = { ...started, detail };
        },
      });
      if (mine !== gen) return;
      state.annotation = annotation;
      state.status = { state: "ready", cached: false };
      console.error(`changestack: classified ${annotation.sections.length} section(s), ${annotation.flags.length} flag(s) with ${annotation.model}`);
    } catch (err) {
      if (mine !== gen) return;
      const message = err instanceof Error ? err.message : String(err);
      state.status = { state: "error", message };
      console.error(`changestack: classification failed: ${message}`);
    }
  };

  /**
   * Show `next` (the PR at some head): its diff, its walkthrough (cached, or written in the
   * background), a cached classification if there is one, CI and CodeRabbit's comments. Runs at
   * startup and again when the viewer asks for new commits. Resolves once the diff is in.
   */
  const load = async (next: PullRequest, refresh: boolean) => {
    const mine = ++gen;
    // Started first so it runs while the diff downloads. Read-only and best effort: a review
    // without CodeRabbit's comments is still a review.
    const coderabbit = coderabbitComments(root, next).catch((err) => {
      console.error(`changestack: couldn't read CodeRabbit's comments: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    });
    const diff = prDiff(root, next);
    const nextFiles = splitDiff(diff);
    // The repo's own analyzer, if it uses one. Waited for briefly: the viewer builds its notes once
    // per head, so a late answer would only show after a reload (it's cached by then).
    const fallow = fallowFindings(root, next, nextFiles.filter((f) => f.status !== "deleted").map((f) => f.file)).catch((err) => {
      console.error(`changestack: couldn't run fallow: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    });
    const fallowSoon = Promise.race([fallow, Bun.sleep(FALLOW_WAIT_MS).then(() => null)]);
    const nextHash = diffHash(diff);
    const cached = refresh ? null : loadCached(root, next.number, nextHash);
    const nextWalkHash = walkthroughHash(diff);
    const walk = refresh ? null : loadWalkthrough(root, next.number, nextWalkHash);
    console.error(`changestack: ${describePr(next)}`);
    console.error(`changestack: ${next.url} @ ${next.headRefOid.slice(0, 7)}, ${nextFiles.length} file(s) changed`);
    const rabbit = await coderabbit;
    const found = await fallowSoon;
    if (found === null) console.error(`changestack: fallow is still running; its findings show after the next reload`);
    const comments = [...rabbit, ...(found ?? [])];
    if (mine !== gen) return;
    files = nextFiles;
    hash = nextHash;
    walkHash = nextWalkHash;
    Object.assign(state, {
      pr: next,
      diff,
      annotation: cached,
      facts: null,
      coderabbit: comments,
      walkthrough: walk ? { state: "ready", walkthrough: walk } : { state: "idle", model: walkthroughModel() },
      status: cached ? { state: "ready", cached: true } : files.length === 0 ? { state: "error", message: "This PR has no file changes to classify." } : idle(files.length),
    } satisfies Partial<ReviewState>);
    if (rabbit.length) console.error(`changestack: ${rabbit.length} CodeRabbit comment(s)`);
    if (found?.length) console.error(`changestack: ${found.length} fallow finding(s) the PR introduces`);
    if (cached) console.error("changestack: using cached classification");
    if (walk) console.error("changestack: using cached walkthrough");
    // Not cached with the annotation: CI moves, and new sessions may have run tests since.
    void gatherFacts(root, next, files, harness).then((facts) => {
      if (mine === gen) state.facts = facts;
    });
    // The walkthrough is the main read, so it's written straight away. Classification waits to be asked for.
    writeWalkthrough();
  };

  const state: ReviewState = {
    chat: null as unknown as Chat,
    root,
    pr,
    diff: "",
    annotation: null,
    facts: null,
    coderabbit: [],
    walkthrough: { state: "idle", model: walkthroughModel() },
    status: { state: "error", message: "Loading…" },
  };
  // Getters, so the Ask panel follows a reload to the PR's newer head.
  state.chat = new Chat({
    root,
    get pr() {
      return state.pr;
    },
    get diff() {
      return state.diff;
    },
    get files() {
      return files.map((f) => f.file);
    },
    annotation: () => state.annotation,
  });
  // Classify when the viewer asks: the first time, or again after a failure. Only with files to classify.
  const startClassify = () => {
    const was = state.status.state;
    if ((was !== "idle" && was !== "error") || files.length === 0) return false;
    state.status = classifying(files.length);
    console.error(`changestack: classifying${was === "error" ? " again" : ""}`);
    void run();
    return true;
  };
  // New commits from the viewer: look the PR up again and show its newest head.
  const reload = async () => {
    const next = viewPr(root, String(state.pr.number));
    if (next.headRefOid === state.pr.headRefOid) return false;
    console.error(`changestack: loading new commits`);
    await load(next, false);
    return true;
  };

  // Write the walkthrough: on load unless cached, and again from the viewer after a failure.
  function writeWalkthrough() {
    const w = state.walkthrough.state;
    if (w === "writing" || w === "ready" || files.length === 0) return false;
    const mine = gen;
    const model = walkthroughModel();
    state.walkthrough = { state: "writing", model, startedAt: new Date().toISOString() };
    console.error(`changestack: writing the walkthrough with ${model}`);
    makeWalkthrough({ root, pr: state.pr, files, hash: walkHash })
      .then((walkthrough) => {
        if (mine !== gen) return;
        state.walkthrough = { state: "ready", walkthrough };
        const r = walkthrough.refs;
        console.error(`changestack: walkthrough has ${walkthrough.steps.length} step(s); line refs ${r.exact}/${r.total} exact, ${r.clamped} clamped, ${r.dropped} dropped`);
      })
      .catch((err) => {
        if (mine !== gen) return;
        const message = err instanceof Error ? err.message : String(err);
        state.walkthrough = { state: "error", model, message };
        console.error(`changestack: walkthrough failed: ${message}`);
      });
    return true;
  }

  await load(pr, args.includes("--refresh"));
  const server = startServer(state, port, startClassify, reload, writeWalkthrough);
  const url = `http://${server.hostname}:${server.port}`;
  console.error(`changestack: open ${url}  (Ctrl+C to stop)`);
  if (!args.includes("--no-open")) openBrowser(url);
}

const [cmd, ...args] = process.argv.slice(2);

try {
  switch (cmd) {
    case "annotate":
    case "serve":
    case "log":
    case "note":
      throw new Error(`\`${cmd}\` was removed: run \`changestack [<pr>]\`, which reads the agent's session transcripts instead, and delete any changestack hooks from .claude/settings.json`);
    case "help":
    case "--help":
    case "-h":
      console.log(USAGE);
      break;
    default:
      if (cmd === undefined || cmd.startsWith("--") || parsePrTarget(cmd)) {
        await openPr(cmd === undefined ? args : [cmd, ...args]);
        break;
      }
      console.log(USAGE);
      process.exit(1);
  }
} catch (err) {
  console.error(`changestack: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
