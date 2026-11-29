import { z } from "zod";
import { sessionContext, sessionTestRuns } from "./claude-code-transcripts";
import { relative } from "node:path";
import type { ChatRunRequest, ChatRunResult, Harness, RunJsonRequest, RunJsonResult, Usage } from "./index";

const TIMEOUT_MS = 5 * 60_000;

/**
 * Isolation flags, settled by the headless spike (Claude Code 2.1.319):
 * - `--setting-sources ""`, `--strict-mcp-config`, `--disable-slash-commands`: don't load the
 *   user's CLAUDE.md, MCP servers, skills or hooks. Without them the call carried ~136K tokens
 *   of context and fired the user's SessionStart/Stop hooks.
 * - `--no-session-persistence`: keep the call out of ~/.claude/projects/, so it never shows up
 *   in the user's history or in changestack's own transcript reads.
 * `--bare` would also isolate, but it requires ANTHROPIC_API_KEY and drops OAuth.
 */
const ISOLATION = ["--setting-sources", "", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence"];

/** The subset of `claude -p --output-format json` we rely on. */
const CliResult = z.object({
  is_error: z.boolean(),
  subtype: z.string(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  modelUsage: z.record(z.string(), z.unknown()).optional(),
  total_cost_usd: z.number().optional(),
});

/** Per-model token counts as `claude -p` reports them, summed (a call can touch more than one model). */
const ModelUsage = z.object({
  inputTokens: z.number().default(0),
  outputTokens: z.number().default(0),
  cacheReadInputTokens: z.number().default(0),
  cacheCreationInputTokens: z.number().default(0),
});

function usageOf(parsed: z.infer<typeof CliResult>): Usage | undefined {
  const all = Object.values(parsed.modelUsage ?? {}).map((u) => ModelUsage.safeParse(u)).filter((r) => r.success).map((r) => r.data);
  if (!all.length) return undefined;
  const sum = (k: keyof z.infer<typeof ModelUsage>) => all.reduce((n, u) => n + u[k], 0);
  return {
    input: sum("inputTokens"),
    output: sum("outputTokens"),
    cacheRead: sum("cacheReadInputTokens"),
    cacheWrite: sum("cacheCreationInputTokens"),
    costUsd: parsed.total_cost_usd ?? null,
  };
}

async function runOnce<T>(req: RunJsonRequest<T>, model: string, jsonSchema: string): Promise<RunJsonResult<T>> {
  const argv = [
    "claude", "-p",
    "--model", model,
    "--tools", "",
    "--output-format", "json",
    "--json-schema", jsonSchema,
    "--system-prompt", req.system,
    ...ISOLATION,
  ];

  let proc: Bun.Subprocess<Blob, "pipe", "pipe">;
  try {
    // Prompt goes on stdin: no argv length limit, and no 3s "no stdin" wait.
    proc = Bun.spawn(argv, { stdin: new Blob([req.prompt]), stdout: "pipe", stderr: "pipe", timeout: TIMEOUT_MS });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new FatalHarnessError("`claude` not found on PATH. Install Claude Code: https://claude.com/claude-code");
    }
    throw err;
  }

  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);

  if (proc.signalCode) throw new Error(`claude -p was killed (${proc.signalCode}) after ${TIMEOUT_MS / 1000}s`);

  let parsed: z.infer<typeof CliResult>;
  try {
    parsed = CliResult.parse(JSON.parse(stdout));
  } catch {
    const detail = (stderr || stdout).trim().slice(0, 500) || "(no output)";
    throw new Error(`claude -p exited ${code} without a JSON result: ${detail}`);
  }

  if (parsed.is_error || parsed.subtype !== "success") {
    throw new Error(`claude -p failed (${parsed.subtype}): ${(parsed.result ?? stderr).trim().slice(0, 500)}`);
  }

  // structured_output is set when --json-schema is honoured; fall back to the text result.
  let raw = parsed.structured_output;
  if (raw === undefined && parsed.result) {
    try {
      raw = JSON.parse(parsed.result);
    } catch {
      throw new Error("claude -p returned text that is not JSON");
    }
  }

  const checked = req.schema.safeParse(raw);
  if (!checked.success) throw new Error(`output failed schema validation: ${z.prettifyError(checked.error)}`);

  const used = Object.keys(parsed.modelUsage ?? {});
  return { data: checked.data, model: used[0] ?? model, usage: usageOf(parsed) };
}

/** Tools a chat answer may use. All read-only; nothing that runs commands or writes. */
const CHAT_TOOLS = "Read,Grep,Glob";
/** Tool round trips per answer, so a wandering answer can't run up the user's usage. */
const CHAT_MAX_TURNS = "16";

/** What a tool call is about, for the progress line: a repo-relative path, or the search. */
function stepTarget(cwd: string | null, input: Record<string, unknown>): string {
  const str = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  const path = str("file_path") || str("path");
  const rel = path && cwd && path.startsWith("/") ? relative(cwd, path) || "." : path;
  if (str("pattern")) return rel ? `${str("pattern")} in ${rel}` : str("pattern");
  return rel;
}

/**
 * `claude -p` with read-only tools in `cwd`, streaming. Each stdout line is one event: partial
 * text deltas (stream_event), whole assistant messages (tool calls), tool results (user), and
 * the final result. Text resets at each new message: only the last one is the answer.
 */
async function runChat(req: ChatRunRequest): Promise<ChatRunResult> {
  const argv = [
    "claude", "-p",
    "--model", req.model,
    "--output-format", "stream-json", "--verbose", "--include-partial-messages",
    "--tools", req.cwd ? CHAT_TOOLS : "",
    "--max-turns", CHAT_MAX_TURNS,
    "--system-prompt", req.system,
    ...ISOLATION,
  ];
  let proc: Bun.Subprocess<Blob, "pipe", "pipe">;
  try {
    proc = Bun.spawn(argv, { cwd: req.cwd ?? undefined, stdin: new Blob([req.prompt]), stdout: "pipe", stderr: "pipe", timeout: TIMEOUT_MS });
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") throw new Error("`claude` not found on PATH. Install Claude Code: https://claude.com/claude-code");
    throw err;
  }
  const kill = () => proc.kill();
  req.signal.addEventListener("abort", kill);
  const started = Date.now();
  const stderr = new Response(proc.stderr).text();

  let text = "";
  let final: z.infer<typeof CliResult> | null = null;
  const tools = new Map<string, { tool: string; target: string }>();
  const handle = (ev: Record<string, any>) => {
    if (ev.type === "stream_event") {
      const e = ev.event ?? {};
      if (e.type === "message_start") {
        text = "";
        req.onText(text);
      } else if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && typeof e.delta.text === "string") {
        text += e.delta.text;
        req.onText(text);
      }
    } else if (ev.type === "assistant") {
      for (const b of ev.message?.content ?? []) {
        if (b?.type !== "tool_use" || tools.has(b.id)) continue;
        const step = { tool: String(b.name), target: stepTarget(req.cwd, b.input ?? {}) };
        tools.set(b.id, step);
        req.onStep({ id: b.id, ...step, done: false });
      }
    } else if (ev.type === "user") {
      for (const b of ev.message?.content ?? []) {
        const step = b?.type === "tool_result" ? tools.get(b.tool_use_id) : undefined;
        if (step) req.onStep({ id: b.tool_use_id, ...step, done: true });
      }
    } else if (ev.type === "result") {
      final = CliResult.safeParse(ev).data ?? null;
    }
  };

  let buf = "";
  const decoder = new TextDecoder();
  for await (const chunk of proc.stdout) {
    buf += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      try {
        handle(JSON.parse(line));
      } catch {
        // not an event line
      }
    }
  }
  const code = await proc.exited;
  req.signal.removeEventListener("abort", kill);
  if (req.signal.aborted) throw new Error("Stopped.");
  const done = final as z.infer<typeof CliResult> | null;
  if (!done) {
    // Killed: by our timeout, or from outside. Claude Code traps SIGTERM and exits 143 itself, so
    // the exit code says it as often as signalCode does.
    if (proc.signalCode || code === 143 || code === 137 || code === 130) {
      const timedOut = Date.now() - started >= TIMEOUT_MS - 1000;
      const why = timedOut ? `Took longer than ${TIMEOUT_MS / 60_000} minutes, so it was stopped.` : "Claude Code was stopped before it finished.";
      if (text.trim()) return { answer: `${text.trim()}\n\n(${why} The answer may be incomplete.)`, model: req.model };
      throw new Error(`${why} Ask again, or narrow the question.`);
    }
    const detail = (await stderr).trim().split("\n").find((l) => l.trim())?.trim().slice(0, 200);
    throw new Error(`Claude Code quit without answering (exit ${code})${detail ? `: ${detail}` : "."}`);
  }
  if (done.is_error || done.subtype !== "success") {
    // Out of turns still leaves a useful partial answer more often than not.
    if (done.subtype === "error_max_turns" && text.trim()) return { answer: `${text.trim()}\n\n(Stopped after ${CHAT_MAX_TURNS} tool calls.)`, model: req.model, usage: usageOf(done) };
    throw new Error(`claude -p failed (${done.subtype}): ${(done.result ?? (await stderr)).trim().slice(0, 500)}`);
  }
  const used = Object.keys(done.modelUsage ?? {});
  return { answer: (done.result ?? text).trim(), model: used[0] ?? req.model, usage: usageOf(done) };
}

/** Errors that a retry can't fix. */
class FatalHarnessError extends Error {}

export const claudeCode: Harness = {
  name: "claude-code",
  defaultModel: "haiku",
  sessionContext,
  testRuns: sessionTestRuns,
  runChat,

  async runJson<T>(req: RunJsonRequest<T>): Promise<RunJsonResult<T>> {
    const model = req.model ?? this.defaultModel;
    // claude rejects zod's draft 2020-12 `$schema` URI ("no schema with key or ref"), so drop it.
    const { $schema: _, ...schema } = z.toJSONSchema(req.schema);
    const jsonSchema = JSON.stringify(schema);
    try {
      return await runOnce(req, model, jsonSchema);
    } catch (first) {
      if (first instanceof FatalHarnessError) throw first;
      try {
        return await runOnce(req, model, jsonSchema);
      } catch (second) {
        const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
        throw new Error(`claude -p failed twice. First: ${msg(first)} Second: ${msg(second)}`);
      }
    }
  },
};
