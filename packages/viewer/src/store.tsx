import type { ChatScope, ChatSet, Draft, MarkSet, Ping, ReviewMark, ReviewPayload, SubmitResult } from "@changestack/schema";
import { createStore as createDeepStore, reconcile } from "solid-js/store";
import { batch, createContext, createEffect, createMemo, createResource, createSelector, createSignal, on, onCleanup, untrack, useContext } from "solid-js";
import type { Region } from "./folds";
import { syntaxFor } from "./syntaxFolds";
import { type Def, indexDefs } from "./definitions";
import type { DiffLine } from "./diff";
import { addedSince, fetchMarks, linesSince, markOf, putMarks } from "./marks";
import { anchorKey, copyText, draftsPrompt, fetchDrafts, newId, putDrafts, reanchor, removeDraft, type Side, submitReview } from "./drafts";
import {
  buildModel,
  COLLAPSED_BY_DEFAULT,
  type FlagItem,
  loadJson,
  type Model,
  noteSource,
  type RabbitItem,
  readingOrder,
  type ReviewFile,
  resumeTarget,
  rowIndex,
  saveJson,
} from "./model";

/** The open comment box: a new draft on a line, or an existing draft being edited. */
export interface Composer {
  file: string;
  side: Side;
  line: number;
  lineText: string;
  editingId: string | null;
  /** Flag this comment replies to; saving resolves it. */
  replyTo: string | null;
}

export type Screen = "briefing" | "review" | "walkthrough";
export type GroupBy = "tier" | "feature";

/** Where to scroll once the Review screen is showing. */
export type Jump = { file: string; side?: Side; line?: number | null };

/** The chat as the server serves it: the PR's threads (last one open), the default model and the choices. */
export type ChatState = ChatSet & { model: string; models: string[] };
type ChatEvent = { type: "state"; state: ChatState } | { type: "text"; turn: string; answer: string };
const MODEL_KEY = "changestack.chatModel";

async function chatCall(method: "GET" | "POST", path: string, body?: unknown): Promise<ChatState> {
  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `${method} ${path} → ${res.status}`);
  return res.json();
}

/** How many lines of a file render before "Show more". */
export const LINE_CAP = 400;
const POLL_MS = 1000;

async function fetchReview(): Promise<ReviewPayload> {
  const res = await fetch("/api/review");
  if (!res.ok) throw new Error(`GET /api/review → ${res.status}`);
  return res.json();
}

/** The walkthrough is the main read, so it's where the page opens. */
const screenFromHash = (): Screen => (location.hash === "#review" ? "review" : location.hash === "#briefing" ? "briefing" : "walkthrough");

export function createStore() {
  const [error, setError] = createSignal<string | null>(null);

  // ---------- review payload, polled while the model runs ----------
  const [payload, { refetch }] = createResource(fetchReview);
  const status = () => payload.latest?.status;
  createEffect(() => {
    if (status()?.state !== "classifying") return;
    const timer = setTimeout(() => void refetch(), POLL_MS);
    onCleanup(() => clearTimeout(timer));
  });
  /** Tiers exist only once there's a classification; until then a file's tier is a placeholder. */
  const tiered = () => !!payload.latest?.annotation;
  /** The reader chose not to wait for the classification. */
  const [readUntiered, setReadUntiered] = createSignal(false);
  /** Hold the diff behind a loading screen, rather than show it unsorted and then reshuffle it. */
  const waiting = () => status()?.state === "classifying" && !tiered() && !readUntiered();
  // Classify on request (it never runs on its own), or again after a failure; polling picks up once the status reads classifying.
  const [starting, setStarting] = createSignal(false);
  const classify = async () => {
    setStarting(true);
    try {
      const res = await fetch("/api/classify", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `POST /api/classify → ${res.status}`);
      await refetch();
    } catch (e) {
      setError(`Couldn't start classifying: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setStarting(false);
    }
  };

  // Is the CLI still there? Drafts save through it, so say so plainly when it's gone.
  const [offline, setOffline] = createSignal(false);
  /** The PR's newest head, once it's past the one shown. */
  const [newHead, setNewHead] = createSignal<string | null>(null);
  const ping = async () => {
    try {
      const res = await fetch("/api/ping", { cache: "no-store" });
      if (res.ok) {
        const { head, latestHead } = (await res.json()) as Ping;
        const shown = payload.latest?.pr.headRefOid;
        // Back after a restart, which may be quicker than a ping: the new run may show other commits.
        if (offline() || (shown && head !== shown)) void refetch();
        setNewHead(latestHead !== head ? latestHead : null);
      }
      setOffline(!res.ok);
    } catch {
      setOffline(true);
    }
  };
  /** Show the new commits in place: the CLI fetches the PR again, then the page reloads its payload. */
  const [reloading, setReloading] = createSignal(false);
  const loadNewCommits = async () => {
    if (reloading()) return;
    setReloading(true);
    try {
      const res = await fetch("/api/reload", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { error?: string } | null)?.error ?? `POST /api/reload → ${res.status}`);
      await refetch();
      setNewHead(null);
    } catch (e) {
      setError(`Couldn't load the new commits: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setReloading(false);
    }
  };
  const heartbeat = setInterval(() => void ping(), 5000);
  const onVisible = () => document.visibilityState === "visible" && void ping();
  document.addEventListener("visibilitychange", onVisible);
  onCleanup(() => {
    clearInterval(heartbeat);
    document.removeEventListener("visibilitychange", onVisible);
  });

  const [now, setNow] = createSignal(Date.now());
  const clock = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(clock));

  // Each poll returns a new object; rebuild only when the diff or annotation changes.
  const review = createMemo(() => payload.latest, undefined, {
    equals: (a, b) => !!a && !!b && a.pr.headRefOid === b.pr.headRefOid && a.annotation?.createdAt === b.annotation?.createdAt,
  });
  const empty: Model = { files: [], flags: [], rabbit: [], features: [] };
  const model = createMemo(() => (review() ? buildModel(review()!) : empty));
  const pr = () => review()?.pr;
  const keyBase = () => `changestack:pr-${pr()?.number ?? 0}:${pr()?.headRefOid ?? "none"}`;
  // Where reviewed marks were kept before the server had them, so ones already made survive.
  const reviewedKey = () => `changestack:reviewed:pr-${pr()?.number ?? 0}:${pr()?.headRefOid ?? "none"}`;

  // ---------- per-viewer state ----------
  const [groupBy, setGroupByRaw] = createSignal<GroupBy>(loadJson("changestack:groupBy", "tier"));
  const setGroupBy = (g: GroupBy) => {
    if (g === groupBy()) return;
    keepPlace(() => setGroupByRaw(g));
    saveJson("changestack:groupBy", g);
  };
  const [railOpen, setRailOpenRaw] = createSignal<boolean>(loadJson("changestack:railOpen", true));
  const setRailOpen = (v: boolean) => {
    setRailOpenRaw(v);
    saveJson("changestack:railOpen", v);
  };
  const [notesOpen, setNotesOpenRaw] = createSignal<boolean>(loadJson("changestack:notesOpen", true));
  const setNotesOpen = (v: boolean) => {
    setNotesOpenRaw(v);
    saveJson("changestack:notesOpen", v);
  };

  // ---------- reviewed marks, saved on the server so they outlive pushes and restarts ----------
  const [markSet, { mutate: setMarkSet }] = createResource(fetchMarks);
  const noMarks: MarkSet = { version: 1, files: {}, seen: null, before: null };
  const marks = () => (markSet.state === "errored" ? noMarks : (markSet.latest ?? noMarks));
  const marksLoaded = () => markSet.state === "ready" || markSet.state === "errored";
  /** Each file as a mark made now would record it. */
  const marksNow = createMemo(() => new Map(model().files.map((f) => [f.file, markOf(f)])));
  /** Marked, and the file's diff is still what was marked. */
  const reviewed = createMemo(() => new Set(model().files.filter((f) => marks().files[f.file]?.sig === marksNow().get(f.file)!.sig).map((f) => f.file)));
  /** Marked once, but the file's diff has changed since: each with its new lines. */
  const changedSince = createMemo(() => {
    const m = new Map<string, Set<DiffLine>>();
    for (const f of model().files) {
      const mark = marks().files[f.file];
      if (mark && !reviewed().has(f.file)) m.set(f.file, linesSince(f, mark));
    }
    return m;
  });
  /** Files a push added since the reviewer last marked something. */
  const newSince = createMemo(() => addedSince(marks(), pr()?.headRefOid ?? "", model().files.map((f) => f.file)));

  // Saves go one at a time, so a slow one can't undo a later one.
  let saving: Promise<unknown> = Promise.resolve();
  const saveMarks = (set: Record<string, ReviewMark>, unset: string[]) => {
    const before = marks();
    const seen = { head: pr()!.headRefOid, files: model().files.map((f) => f.file) };
    const files = { ...before.files, ...set };
    for (const f of unset) delete files[f];
    // Shown at once; the server works out `before` and its answer replaces this.
    const moved = before.seen !== null && before.seen.head !== seen.head;
    setMarkSet({ version: 1, files, seen, before: moved ? before.seen!.files : before.before });
    saving = saving.then(async () => {
      try {
        await putMarks({ set, unset, seen });
      } catch (e) {
        setError(`Couldn't save reviewed marks: ${e instanceof Error ? e.message : String(e)}. Is changestack still running?`);
      }
    });
  };

  const [resolved, setResolved] = createSignal(new Set<string>());
  const [collapsed, setCollapsed] = createSignal(new Set<string>());
  const [uncapped, setUncapped] = createSignal(new Set<string>());
  // Set up folding when the diff or annotation loads, not on every mark.
  createEffect(
    on([model, marksLoaded], ([m, loaded]) => {
      if (!loaded || !m.files.length) return;
      untrack(() => {
        const old = loadJson<string[]>(reviewedKey(), []);
        if (old.length && !marks().seen) {
          saveMarks(Object.fromEntries(old.flatMap((f) => (marksNow().has(f) ? [[f, marksNow().get(f)!]] : []))), []);
        }
        setResolved(new Set(loadJson<string[]>(`${keyBase()}:resolved`, [])));
        // A deleted file is only red lines; fold it unless a flag or comment points into it.
        const goneQuietly = (f: (typeof m.files)[number]) => f.status === "deleted" && !f.flags.length && !f.rabbit.length;
        // A file that changed since it was marked is shown, whatever its tier: that change is unread.
        const fold = (f: (typeof m.files)[number]) => !changedSince().has(f.file) && (COLLAPSED_BY_DEFAULT.includes(f.tier) || reviewed().has(f.file) || goneQuietly(f));
        setCollapsed(new Set(m.files.filter(fold).map((f) => f.file)));
      });
    }),
  );

  // The same set back when nothing changes, so a no-op (every jump unfolds its target) doesn't
  // notify every file that reads the set.
  const toggled = (s: Set<string>, k: string, on?: boolean) => {
    const want = on ?? !s.has(k);
    if (want === s.has(k)) return s;
    const next = new Set(s);
    want ? next.add(k) : next.delete(k);
    return next;
  };
  const toggleReviewed = (file: string) => {
    if (reviewed().has(file)) return saveMarks({}, [file]);
    saveMarks({ [file]: marksNow().get(file)! }, []);
    // Reviewing a file folds it, so the next one moves up.
    setCollapsed(toggled(collapsed(), file, true));
  };
  /** Mark a whole group reviewed, or unmark it when every file in it already is. */
  const toggleReviewedAll = (files: string[]) => {
    if (files.every((f) => reviewed().has(f))) return saveMarks({}, files);
    saveMarks(Object.fromEntries(files.map((f) => [f, marksNow().get(f)!])), []);
    setCollapsed(new Set([...collapsed(), ...files]));
  };
  const setFlagResolved = (id: string, on?: boolean) => {
    const next = toggled(resolved(), id, on);
    setResolved(next);
    saveJson(`${keyBase()}:resolved`, [...next]);
  };
  const toggleCollapsed = (file: string, on?: boolean) => setCollapsed(toggled(collapsed(), file, on));
  /** Fold or unfold many files in the diff at once. */
  const setCollapsedAll = (files: string[], on: boolean) => {
    const next = new Set(collapsed());
    for (const f of files) on ? next.add(f) : next.delete(f);
    setCollapsed(next);
  };

  // Foldable blocks per file, from a real parse (syntaxFolds.ts). Grammars load on demand,
  // so this fills in a moment after the diff shows; until then files have no fold arrows.
  // The same parse finds each file's definitions, for go to definition (definitions.ts).
  const [regions, setRegions] = createSignal(new Map<string, Region[]>());
  const regionsOf = (file: string) => regions().get(file) ?? [];
  const [defs, setDefs] = createSignal(new Map<string, Def[]>());
  createEffect(() => {
    const files = model().files;
    let stale = false;
    onCleanup(() => (stale = true));
    // Parsed a few files at a time with a break between, so a PR with hundreds of files
    // doesn't freeze the page for seconds while it parses.
    void (async () => {
      const list: (readonly [string, Awaited<ReturnType<typeof syntaxFor>>])[] = [];
      let slice = performance.now();
      for (const f of files) {
        if (stale) return;
        list.push([f.file, await syntaxFor(f.file, f.lines)]);
        if (performance.now() - slice > 12) {
          await new Promise((r) => setTimeout(r, 0));
          slice = performance.now();
        }
      }
      return list;
    })().then((list) => {
      if (stale || !list) return;
      batch(() => {
        setRegions(new Map(list.map(([file, x]) => [file, x.regions])));
        setDefs(new Map(list.map(([file, x]) => [file, x.defs])));
      });
    });
  });
  /** Every definition in the PR's diff, by name. */
  const defIndex = createMemo(() => indexDefs(defs()));

  // Folded blocks inside files, keyed `file\0startIndex`. Not saved: a fold is a moment's tidying.
  const [folds, setFolds] = createSignal(new Set<string>());
  const foldKey = (file: string, start: number) => `${file}\0${start}`;
  const isFolded = (file: string, start: number) => folds().has(foldKey(file, start));
  const toggleFold = (file: string, start: number, on?: boolean) => setFolds(toggled(folds(), foldKey(file, start), on));
  const foldMany = (file: string, starts: number[], on: boolean) => {
    const next = new Set(folds());
    for (const st of starts) on ? next.add(foldKey(file, st)) : next.delete(foldKey(file, st));
    setFolds(next);
  };
  /** Unfold every block hiding line `index` of `file`, so a jump can land on it. */
  const reveal = (file: ReviewFile, index: number) => {
    const hiding = regionsOf(file.file).filter((r) => r.start < index && index < r.end && isFolded(file.file, r.start));
    if (hiding.length) foldMany(file.file, hiding.map((r) => r.start), false);
  };
  const uncap = (file: string) => setUncapped(toggled(uncapped(), file, true));

  const order = createMemo(() => readingOrder(model(), groupBy()));
  const openFlags = () => model().flags.filter((f) => !resolved().has(f.id));
  /** Resolved on GitHub, or here (kept in the same set as flags; CodeRabbit ids don't clash with flag ids). */
  const rabbitDone = (c: RabbitItem) => c.resolved || resolved().has(c.id);
  const openRabbit = () => model().rabbit.filter((c) => !rabbitDone(c));

  // ---------- drafts, saved on the server under .git/changestack/drafts/ ----------
  const [draftSet, { mutate: setDraftSet }] = createResource(fetchDrafts);
  const drafts = () => draftSet()?.drafts ?? [];
  const [composer, setComposer] = createSignal<Composer | null>(null);
  const [composerText, setComposerText] = createSignal("");

  const saveDrafts = async (op: () => ReturnType<typeof fetchDrafts>) => {
    try {
      setDraftSet(await op());
      setError(null);
      return true;
    } catch (e) {
      setError(`Couldn't save drafts: ${e instanceof Error ? e.message : String(e)}. Is changestack still running?`);
      return false;
    }
  };

  // The diff may have moved on since a draft was written: find its line again, or mark it outdated.
  createEffect(() => {
    if (!review() || draftSet.state !== "ready") return;
    const changed = reanchor(drafts(), model().files);
    if (changed.length) void saveDrafts(() => putDrafts(changed));
  });

  const draftsByFile = createMemo(() => {
    const m = new Map<string, Draft[]>();
    for (const d of drafts()) m.set(d.file, [...(m.get(d.file) ?? []), d]);
    for (const list of m.values()) list.sort((a, b) => a.line - b.line);
    return m;
  });
  const sortedDrafts = createMemo(() => {
    const files = order().map((f) => f.file);
    return [...drafts()].sort((a, b) => files.indexOf(a.file) - files.indexOf(b.file) || a.line - b.line);
  });

  const openComposer = (c: Composer, text = "") => {
    batch(() => {
      setComposerText(text);
      setComposer(c);
      if (!notesOpen()) setNotesOpen(true);
      toggleCollapsed(c.file, false);
    });
  };
  /** A draft that answers a flag or CodeRabbit comment: on its line, else the file's first line that takes a comment. */
  const replyOn = (fileName: string, side: Side, at: number | null, replyTo: string, text: string) => {
    const file = model().files.find((f) => f.file === fileName);
    if (!file) return;
    const line =
      (at !== null && file.lines.find((l) => (side === "old" ? l.oldNo === at && l.kind === "del" : l.newNo === at && l.kind !== "del"))) ||
      file.lines.find((l) => l.kind === "add" || l.kind === "ctx") ||
      file.lines.find((l) => l.kind === "del");
    if (!line) return;
    const on: Side = line.kind === "del" ? "old" : "new";
    openComposer({ file: file.file, side: on, line: (on === "old" ? line.oldNo : line.newNo)!, lineText: line.text, editingId: null, replyTo }, text);
  };
  const replyToFlag = (flag: FlagItem) => {
    if (flag.file) replyOn(flag.file, "new", flag.placed ? flag.line : null, flag.id, `${flag.note} `);
  };
  const replyToRabbit = (c: RabbitItem) => {
    if (c.file) replyOn(c.file, c.side, c.placed ? c.line : null, c.id, `${noteSource(c).name}: ${c.title}. `);
  };
  const editDraft = (d: Draft) =>
    openComposer({ file: d.file, side: d.side, line: d.line, lineText: d.lineText, editingId: d.id, replyTo: null }, d.body);
  const saveComposer = async () => {
    const c = composer();
    const body = composerText().trim();
    if (!c || !body) return;
    const at = new Date().toISOString();
    const existing = c.editingId ? drafts().find((d) => d.id === c.editingId) : undefined;
    const draft: Draft = existing
      ? { ...existing, body, updatedAt: at }
      : { id: newId(), file: c.file, side: c.side, line: c.line, lineText: c.lineText, body, status: "active", createdAt: at, updatedAt: at };
    // Keep the box open with its text if the save fails.
    if (await saveDrafts(() => putDrafts([draft]))) {
      if (c.replyTo) setFlagResolved(c.replyTo, true);
      setComposer(null);
    }
  };
  const deleteDraft = (d: Draft) => {
    if (composer()?.editingId === d.id) setComposer(null);
    void saveDrafts(() => removeDraft(d.id));
  };

  // ---------- screens and jumping ----------
  const [screen, setScreenSignal] = createSignal<Screen>(screenFromHash());
  // Swap screens inside a view transition where the browser has one and motion is welcome.
  const setScreenRaw = (next: Screen) => {
    if (next === screen()) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!document.startViewTransition || still) return void setScreenSignal(next);
    document.startViewTransition(() => setScreenSignal(next));
  };
  const onHash = () => setScreenRaw(screenFromHash());
  window.addEventListener("hashchange", onHash);
  onCleanup(() => window.removeEventListener("hashchange", onHash));
  const [jump, setJump] = createSignal<Jump | null>(null);
  const go = (s: Screen, target?: Jump) => {
    if (target) {
      // Make sure the target is rendered: unfolded, and within the line cap.
      toggleCollapsed(target.file, false);
      const file = model().files.find((f) => f.file === target.file);
      if (file && target.line != null) {
        const row = rowIndex(file.lines).get(`${target.side ?? "new"}:${target.line}`);
        if (row !== undefined && row >= LINE_CAP) uncap(file.file);
        if (row !== undefined) reveal(file, row);
      }
      setJump(target);
    }
    if (screen() !== s) history.pushState(null, "", s === "walkthrough" ? "#" : `#${s}`);
    setScreenRaw(s);
  };
  const goFlag = (f: FlagItem) => {
    if (!f.file) return go("review");
    go("review", { file: f.file, side: "new", line: f.placed ? f.line : null });
  };
  /** A comment on a file outside the diff, or on the whole PR, opens on GitHub instead. */
  const goRabbit = (c: RabbitItem) => {
    if (!c.file || !model().files.some((f) => f.file === c.file)) return void (c.url && window.open(c.url, "_blank", "noopener"));
    go("review", { file: c.file, side: c.side, line: c.placed ? c.line : null });
  };
  const goDraft = (d: Draft) => go("review", { file: d.file, side: d.side, line: d.status === "active" ? d.line : null });
  /**
   * Where a cited line in an Ask answer opens. The Walkthrough claims it while it shows, to light
   * the lines in its own code pane; a handler returning false (lines in no step) falls back to the diff.
   */
  let citeHandler: ((file: string, start: number, end: number) => boolean) | null = null;
  const onCite = (h: typeof citeHandler) => {
    citeHandler = h;
    onCleanup(() => citeHandler === h && (citeHandler = null));
  };
  const openCite = (file: string, start: number, end: number) => {
    if (screen() === "walkthrough" && citeHandler?.(file, start, end)) return;
    go("review", { file, side: "new", line: start });
  };
  const resume = () => resumeTarget(order(), reviewed(), resolved());

  /** The file at the top of the diff, tracked from scroll. */
  const [current, setCurrent] = createSignal<string | null>(null);
  const isCurrent = createSelector(current);

  /**
   * Run `reorder`, which moves files around in the diff and the file list, and stay on the file
   * being read: at the same height in the diff, and in view in the list.
   */
  const keepPlace = (reorder: () => void) => {
    const file = current();
    const section = () => (file ? document.getElementById(`F:${file}`) : null);
    const scroller = section()?.closest("main");
    if (!file || !scroller) return reorder();
    const height = () => section()!.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const was = height();
    setJump(null);
    reorder();
    // Files now above it render a frame or two later at their real heights, so correct again.
    let frames = 6;
    const settle = () => {
      if (!section()) return;
      scroller.scrollTop += height() - was;
      if (--frames) return void requestAnimationFrame(settle);
      setCurrent(file);
      const row = document.querySelector<HTMLElement>(`[data-row="${CSS.escape(file)}"]`);
      const list = row?.closest("nav");
      if (!row || !list) return;
      const r = row.getBoundingClientRect();
      const n = list.getBoundingClientRect();
      if (r.top < n.top || r.bottom > n.bottom) list.scrollTop += r.top - n.top - n.height / 2;
    };
    settle();
  };

  /** The line a hovered note points at, lit in the diff. */
  /** The diff line under the pointer; only it renders a + comment button. */
  const [hoverLine, setHoverLine] = createSignal<string | null>(null);
  const isHoverLine = createSelector(hoverLine);
  const [lit, setLit] = createSignal<string | null>(null);
  const isLit = createSelector(lit);
  const litKey = (file: string, side: Side, line: number) => anchorKey(file, side, line);

  // ---------- ask: a chat about the PR, answered by the CLI ----------
  // Kept in a store and updated in place, so a streaming answer re-renders only its own text.
  const [chatStore, setChatStore] = createDeepStore<{ value: ChatState | null }>({ value: null });
  const setChat = (next: ChatState) => setChatStore("value", reconcile(next, { key: "id" }));
  const chat = () => chatStore.value ?? undefined;
  {
    const es = new EventSource("/api/chat/events");
    es.onmessage = (m) => {
      const ev = JSON.parse(m.data) as ChatEvent;
      if (ev.type === "state") return setChat(ev.state);
      const threads = chatStore.value?.threads;
      const ti = threads ? threads.length - 1 : -1;
      const ui = ti >= 0 ? threads![ti]!.turns.findIndex((t) => t.id === ev.turn) : -1;
      if (ui >= 0) setChatStore("value", "threads", ti, "turns", ui, "answer", ev.answer);
    };
    onCleanup(() => es.close());
  }
  const chatThread = () => chat()?.threads.at(-1);
  const answering = () => chatThread()?.turns.at(-1)?.state === "answering";
  /** The model to ask with: the reader's last pick, else the server's default. */
  const [pickedModel, setPickedModel] = createSignal<string | null>(
    (() => {
      try {
        return localStorage.getItem(MODEL_KEY);
      } catch {
        return null;
      }
    })(),
  );
  const chatModel = () => {
    const c = chat();
    const p = pickedModel();
    return p && (!c || c.models.includes(p)) ? p : (c?.model ?? p ?? "sonnet");
  };
  const setChatModel = (m: string) => {
    setPickedModel(m);
    try {
      localStorage.setItem(MODEL_KEY, m);
    } catch {}
  };
  const [chatOpen, setChatOpenRaw] = createSignal(false);
  /** Whether the context margin was open before the chat took its place. */
  let notesBeforeChat = false;
  const setChatOpen = (v: boolean) => {
    if (v === chatOpen()) return;
    batch(() => {
      // The chat replaces the context margin while it's open; closing it brings the margin back.
      if (v) {
        notesBeforeChat = notesOpen();
        setNotesOpenRaw(false);
      } else if (notesBeforeChat && !composer()) setNotesOpenRaw(true);
      setChatOpenRaw(v);
    });
  };
  const [chatScope, setChatScope] = createSignal<ChatScope>({ kind: "pr" });
  const [chatText, setChatText] = createSignal("");
  /** Bumped to ask the chat box to take focus. */
  const [chatFocus, setChatFocus] = createSignal(0);
  /** The diff lines a text selection spans, banded like asked lines while you drag. */
  const [selLines, setSelLines] = createSignal<{ file: string; side: "old" | "new"; start: number; end: number } | null>(null, {
    equals: (a, b) => a === b || (!!a && !!b && a.file === b.file && a.side === b.side && a.start === b.start && a.end === b.end),
  });
  /** The lines the open chat is asking about, highlighted in the diff. */
  const askedLines = createMemo(() => {
    const sc = chatScope();
    return chatOpen() && sc.kind === "lines" ? sc : null;
  });
  /** Drop the asked-about lines (and any drag selection), keeping the chat on their file. */
  const clearLines = () => {
    const sc = chatScope();
    batch(() => {
      if (sc.kind === "lines") setChatScope({ kind: "file", file: sc.file });
      window.getSelection()?.removeAllRanges();
      setSelLines(null);
    });
  };
  /** Open the chat about `scope`, ready to type. */
  const askAbout = (scope: ChatScope) => {
    batch(() => {
      setChatScope(scope);
      setChatOpen(true);
      setChatFocus(chatFocus() + 1);
    });
  };
  const ask = async (question: string, scope = chatScope()) => {
    const q = question.trim();
    if (!q || answering()) return false;
    try {
      setChat(await chatCall("POST", "/api/chat", { question: q, scope, model: chatModel() }));
      setChatText("");
      return true;
    } catch (e) {
      setError(`Couldn't ask: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  };
  const chatAction = async (path: "/api/chat/new" | "/api/chat/stop") => {
    try {
      setChat(await chatCall("POST", path, {}));
    } catch (e) {
      setError(`${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // ---------- submit ----------
  const [drawer, setDrawer] = createSignal(false);
  const [reviewBody, setReviewBody] = createSignal("");
  const [submitting, setSubmitting] = createSignal(false);
  const [submitError, setSubmitError] = createSignal<string | null>(null);
  const [posted, setPosted] = createSignal<{ result: SubmitResult; prompt: string } | null>(null);
  const prompt = () => draftsPrompt(drafts(), order().map((f) => f.file));
  const submit = async () => {
    setSubmitting(true);
    setSubmitError(null);
    // The server clears drafts once GitHub accepts, so keep the prompt for Posted.
    const text = prompt();
    try {
      const result = await submitReview(reviewBody().trim() || undefined);
      batch(() => {
        setPosted({ result, prompt: text });
        setReviewBody("");
        setComposer(null);
      });
      setDraftSet(await fetchDrafts());
    } catch (e) {
      // Drafts are untouched on failure; the server only clears them after GitHub accepts.
      setSubmitError(e instanceof Error ? e.message : String(e));
    } finally {
      setSubmitting(false);
    }
  };
  const copy = async (text: string) => {
    try {
      await copyText(text);
      return true;
    } catch (e) {
      setError(`Copy failed: ${String(e)}`);
      return false;
    }
  };

  return {
    payload,
    status,
    tiered,
    waiting,
    readWithoutTiers: () => setReadUntiered(true),
    classify,
    starting,
    reloading,
    loadNewCommits,
    offline,
    now,
    review,
    pr,
    model,
    order,
    files: () => model().files,
    /** The PR loaded and changes no files. */
    isEmpty: () => !!review() && review()!.diff.trim() === "",
    fileByName: (name: string): ReviewFile | undefined => model().files.find((f) => f.file === name),
    groupBy,
    setGroupBy,
    notesOpen,
    setNotesOpen,
    railOpen,
    setRailOpen,
    reviewed,
    changedSince,
    newSince,
    newHead,
    toggleReviewed,
    toggleReviewedAll,
    setCollapsedAll,
    resolved,
    setFlagResolved,
    openFlags,
    rabbitDone,
    openRabbit,
    collapsed,
    toggleCollapsed,
    folds,
    regionsOf,
    defIndex,
    isFolded,
    toggleFold,
    foldMany,
    uncapped,
    uncap,
    drafts,
    draftsByFile,
    sortedDrafts,
    error,
    setError,
    composer,
    setComposer,
    composerText,
    setComposerText,
    openComposer,
    replyToFlag,
    replyToRabbit,
    editDraft,
    saveComposer,
    deleteDraft,
    screen,
    go,
    goFlag,
    goDraft,
    goRabbit,
    onCite,
    openCite,
    jump,
    setJump,
    resume,
    current,
    setCurrent,
    isCurrent,
    setHoverLine,
    hoverLine,
    isHoverLine,
    lit,
    setLit,
    isLit,
    litKey,
    chat,
    chatThread,
    answering,
    chatModel,
    setChatModel,
    chatOpen,
    setChatOpen,
    chatScope,
    setChatScope,
    clearLines,
    askedLines,
    selLines,
    setSelLines,
    chatText,
    setChatText,
    chatFocus,
    askAbout,
    ask,
    newThread: () => chatAction("/api/chat/new"),
    stopAnswer: () => chatAction("/api/chat/stop"),
    drawer,
    setDrawer,
    reviewBody,
    setReviewBody,
    submitting,
    submitError,
    posted,
    setPosted,
    prompt,
    submit,
    copy,
  };
}

export type Store = ReturnType<typeof createStore>;
const Ctx = createContext<Store>();
export const StoreProvider = Ctx.Provider;
export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}
