import type { Draft, ExampleTable, LineRef, Overview, PseudoLine, SchemaDiagram, SequenceDiagram, StateDiagram, StepDraft, StepKind, Walkthrough as WalkthroughData, WalkthroughStatus } from "@changestack/schema";
import { batch, createEffect, createMemo, createResource, createSignal, For, type JSX, Match, on, onCleanup, onMount, Show, Switch } from "solid-js";
import { AskButton, CHAT_W, ChatPanel } from "./Chat";
import type { DiffLine } from "./diff";
import { anchorKey, anchorOf, type Side } from "./drafts";
import type { FlagItem, RabbitItem } from "./model";
import { ComposerNote, DraftNote, FlagNote, RabbitNote } from "./notes";
import { commentPrefix, highlight } from "./highlight";
import { Icon, type IconName, iconPaths } from "./icons";
import { loadJson, saveJson } from "./model";
import { useStore } from "./store";
import { TopBar } from "./ui";

/**
 * The walkthrough: the PR as a few steps, each a view of one behaviour (pseudocode, a sequence or
 * state diagram, a table of example numbers) beside the exact lines it describes. Hover anything in
 * the view to light its lines; click to pin them and scroll the code to them. Written on request,
 * since writing it is a model call; see packages/cli/src/walkthrough.ts.
 */

const KIND: Record<StepKind, { label: string; icon: IconName; color: string }> = {
  contract: { label: "Contract", icon: "data_object", color: "var(--color-docs)" },
  flow: { label: "Flow", icon: "swap_horiz", color: "var(--color-glue)" },
  access: { label: "Access", icon: "lock", color: "var(--color-risky)" },
  states: { label: "Status changes", icon: "account_tree", color: "var(--color-glue)" },
  money: { label: "Money", icon: "payments", color: "var(--color-core)" },
  data: { label: "Data", icon: "database", color: "var(--color-docs)" },
  other: { label: "Other", icon: "category", color: "var(--color-generated)" },
};

type View = "pseudo" | "sequence" | "states" | "example" | "schema";
const VIEW_NAME: Record<View, string> = { pseudo: "Pseudocode", sequence: "Sequence", states: "Statuses", example: "Example", schema: "Schema" };

const base = (file: string) => file.slice(file.lastIndexOf("/") + 1);
const refLabel = (refs: LineRef[]) =>
  refs.map((r, i) => `${i && refs[i - 1]!.file === r.file ? "" : `${base(r.file).replace(/\.\w+$/, "")}:`}${r.start}${r.end !== r.start ? `–${r.end}` : ""}`).join(", ");

async function fetchStatus(): Promise<WalkthroughStatus> {
  const res = await fetch("/api/walkthrough");
  if (!res.ok) throw new Error(`GET /api/walkthrough → ${res.status}`);
  return res.json();
}

export function Walkthrough() {
  const s = useStore();
  const [status, { refetch, mutate }] = createResource(fetchStatus);
  // Follow a walkthrough being written, and a reload to the PR's new commits.
  createEffect(() => {
    if (status()?.state !== "writing") return;
    const t = setTimeout(() => void refetch(), 1500);
    onCleanup(() => clearTimeout(t));
  });
  createEffect(on(() => s.pr()?.headRefOid, (head, prev) => prev && head !== prev && void refetch(), { defer: true }));
  const write = async () => {
    const res = await fetch("/api/walkthrough", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    const body = await res.json().catch(() => null);
    if (!res.ok) return s.setError((body as { error?: string } | null)?.error ?? `Couldn't start the walkthrough (${res.status}).`);
    mutate(body as WalkthroughStatus);
  };

  return (
    <div class="flex h-dvh flex-col">
      <TopBar
        right={
          <>
            <button
              class="inline-flex shrink-0 items-center gap-1.5 rounded-full py-1.5 pr-3 pl-2.5 text-sm font-semibold shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov"
              title="Read the whole diff instead"
              onClick={() => s.go("review")}
            >
              <Icon name="layers" class="text-[17px]" />
              Diff
            </button>
            <AskButton />
          </>
        }
      />
      <Switch>
        <Match when={status()?.state === "ready" && (status() as Extract<WalkthroughStatus, { state: "ready" }>).walkthrough}>
          {(w) => <Steps w={w()} />}
        </Match>
        <Match when={status()?.state === "writing" && (status() as Extract<WalkthroughStatus, { state: "writing" }>)}>
          {(st) => <Writing model={st().model} startedAt={st().startedAt} />}
        </Match>
        <Match when={status()}>
          {(st) => <Intro status={st()} onWrite={() => void write()} />}
        </Match>
        <Match when={status.error}>
          <Center>
            <p class="m-0 text-mu">Couldn't reach changestack. Is it still running?</p>
          </Center>
        </Match>
      </Switch>
    </div>
  );
}

function Center(props: { children: JSX.Element }) {
  return <div class="grid flex-1 place-content-center justify-items-center gap-3 px-6 text-center">{props.children}</div>;
}

function Intro(props: { status: WalkthroughStatus; onWrite: () => void }) {
  const s = useStore();
  const failed = () => (props.status.state === "error" ? props.status.message : null);
  const model = () => ("model" in props.status ? props.status.model : "");
  return (
    <Center>
      <span class="grid size-14 place-items-center rounded-full bg-pkbg text-[28px] text-pkink">
        <Icon name="route" />
      </span>
      <h1 class="m-0 text-2xl font-semibold">Read this PR as a walkthrough</h1>
      <p class="m-0 max-w-[62ch] leading-relaxed text-mu">
        A few steps, one per behaviour you'd have to sign off: what it's for, and pseudocode, diagrams or example numbers beside the exact lines they describe.
        Written by {model()} from the diff and the agent's session, in about a minute. It's one model call on your plan; the result is kept until the diff changes.
      </p>
      <Show when={failed()}>
        {(msg) => (
          <p class="m-0 flex max-w-[70ch] items-start gap-2 rounded-xl bg-del px-3 py-2 text-left text-sm" role="alert">
            <Icon name="error" class="mt-0.5 text-[16px] text-delt" />
            <span class="min-w-0 break-words">{msg()}</span>
          </p>
        )}
      </Show>
      <button
        class="mt-2 inline-flex items-center gap-2 rounded-full bg-pk py-2.5 pr-5 pl-4 font-semibold text-ink disabled:opacity-50"
        disabled={s.offline() || s.files().length === 0}
        onClick={props.onWrite}
      >
        <Icon name={failed() ? "refresh" : "route"} class="text-[18px]" />
        {failed() ? "Try again" : "Write the walkthrough"}
      </button>
    </Center>
  );
}

function Writing(props: { model: string; startedAt: string }) {
  const s = useStore();
  const elapsed = () => Math.max(0, Math.round((s.now() - Date.parse(props.startedAt)) / 1000));
  return (
    <Center>
      <Icon name="progress_activity" class="spin text-[44px] text-pk" />
      <h1 class="m-0 text-2xl font-semibold">Writing the walkthrough…</h1>
      <p class="m-0 max-w-[60ch] text-mu">
        {props.model} is reading the diff and the session, {elapsed()}s. Usually about a minute.
      </p>
    </Center>
  );
}

/* ---------- the steps ---------- */

/** Lines lit in the code, and the view element pinning them (null while only hovering). */
interface Lit {
  refs: LineRef[];
  pin: string | null;
}

function Steps(props: { w: WalkthroughData }) {
  const s = useStore();
  const key = () => `changestack:walk:${props.w.pr}:${props.w.diffHash.slice(0, 16)}`;
  const [done, setDoneRaw] = createSignal<number[]>(loadJson(key(), []));
  const setDone = (d: number[]) => {
    setDoneRaw(d);
    saveJson(key(), d);
  };
  // -1 is the overview: where a fresh walkthrough opens, so the steps have a big picture to hang on.
  const [cur, setCur] = createSignal(done().length ? Math.min(done().length, props.w.steps.length - 1) : -1);
  const step = () => props.w.steps[Math.max(0, cur())]!;
  const [lit, setLit] = createSignal<Lit>({ refs: [], pin: null });
  const go = (i: number) => {
    if (i < -1 || i >= props.w.steps.length) return;
    batch(() => {
      setCur(i);
      setLit({ refs: [], pin: null });
    });
  };
  // A line cited in an Ask answer lights in this step's code, or in the first step that shows
  // it; lines no step shows open in the diff instead (store.openCite).
  let cites = 0;
  s.onCite((file, start, end) => {
    const shows = (st: StepDraft) => st.refs.some((r) => r.file === file && r.start <= end && r.end >= start);
    const i = shows(step()) ? cur() : props.w.steps.findIndex(shows);
    if (i < 0) return false;
    batch(() => {
      go(i);
      setLit({ refs: [{ file, start, end }], pin: `cite${++cites}` });
    });
    return true;
  });
  const toggleDone = () => {
    const i = cur();
    if (i < 0) return go(0);
    if (done().includes(i)) return setDone(done().filter((x) => x !== i));
    setDone([...done(), i]);
    if (i < props.w.steps.length - 1) go(i + 1);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable]"))) return;
    if (e.key === "j") go(cur() + 1);
    else if (e.key === "k") go(cur() - 1);
    else if (e.key === "r") toggleDone();
    else if (e.key === "?") s.chatOpen() ? s.setChatOpen(false) : s.askAbout(s.chatScope());
    else return;
    e.preventDefault();
  };
  window.addEventListener("keydown", onKey);
  onCleanup(() => window.removeEventListener("keydown", onKey));

  return (
    <div class="relative grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] lg:grid-cols-[60px_minmax(0,1fr)_var(--cw)]" style={{ "--cw": s.chatOpen() ? `${CHAT_W}px` : "0px" }}>
      <StepRail w={props.w} cur={cur()} done={done()} onGo={go} />
      <main class="flex min-h-0 min-w-0 flex-col bg-code">
        <Show when={cur() >= 0} fallback={<OverviewPage w={props.w} onGo={go} />}>
          <StepBar step={step()} index={cur()} count={props.w.steps.length} done={done().includes(cur())} onGo={go} onDone={toggleDone} />
          <div class="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] overflow-y-auto xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] xl:overflow-hidden">
            <ViewPane step={step()} index={cur()} lit={lit()} setLit={setLit} saveKey={`changestack:schema:${props.w.pr}:${props.w.diffHash.slice(0, 16)}:${cur()}`} />
            <CodePane step={step()} lit={lit()} />
          </div>
        </Show>
      </main>
      <Show when={s.chatOpen()}>
        <ChatPanel />
      </Show>
    </div>
  );
}

/** Numbered dots that open into the step list on hover, over the page. */
function StepRail(props: { w: WalkthroughData; cur: number; done: number[]; onGo: (i: number) => void }) {
  return (
    <aside class="group relative z-30 max-lg:hidden" aria-label="Steps">
      <div class="absolute inset-y-0 left-0 flex w-[60px] flex-col overflow-hidden border-r border-ln bg-(--side-solid) transition-[width,box-shadow] duration-200 ease-[cubic-bezier(.2,.7,.2,1)] group-focus-within:w-[300px] group-focus-within:shadow-2xl group-hover:w-[300px] group-hover:shadow-2xl">
        <div class="flex w-[300px] items-center gap-2 px-[18px] pt-4 pb-2 text-xs font-semibold tracking-[.05em] text-mu uppercase">
          <Icon name="route" class="text-[16px] text-pkink" />
          <span class="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">Walkthrough</span>
          <span class="ml-auto font-mono font-medium tracking-normal opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            {props.done.length}/{props.w.steps.length}
          </span>
        </div>
        <div class="flex w-[300px] flex-1 flex-col gap-0.5 overflow-y-auto px-[12px] pb-4">
          <button
            class="mb-1 flex items-center gap-2.5 rounded-full py-1 pr-2 pl-1.5 text-left text-[13px] font-medium"
            classList={{ "bg-pkbg text-pkink": props.cur === -1, "hover:bg-hov": props.cur !== -1 }}
            title="Overview"
            onClick={() => props.onGo(-1)}
          >
            <span
              class="grid size-[22px] shrink-0 place-items-center rounded-full text-[14px]"
              classList={{ "shadow-[inset_0_0_0_1.5px_var(--color-pk)]": props.cur === -1, "text-mu shadow-[inset_0_0_0_1.5px_var(--color-ln)]": props.cur !== -1 }}
            >
              <Icon name="map" />
            </span>
            <span class="min-w-0 flex-1 truncate opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">Overview</span>
          </button>
          <For each={props.w.steps}>
            {(st, i) => {
              const isDone = () => props.done.includes(i());
              const isCur = () => props.cur === i();
              return (
                <button
                  class="flex items-center gap-2.5 rounded-full py-1 pr-2 pl-1.5 text-left text-[13px] font-medium"
                  classList={{ "bg-pkbg text-pkink": isCur(), "hover:bg-hov": !isCur() }}
                  title={st.title}
                  onClick={() => props.onGo(i())}
                >
                  <span
                    class="grid size-[22px] shrink-0 place-items-center rounded-full font-mono text-[11px] font-semibold"
                    classList={{
                      "bg-tx text-bg": isDone(),
                      "shadow-[inset_0_0_0_1.5px_var(--color-pk)]": !isDone() && isCur(),
                      "text-mu shadow-[inset_0_0_0_1.5px_var(--color-ln)]": !isDone() && !isCur(),
                    }}
                  >
                    <Show when={isDone()} fallback={i() + 1}>
                      <Icon name="check" class="text-[14px]" />
                    </Show>
                  </span>
                  <span class="min-w-0 flex-1 truncate opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">{st.title}</span>
                  <span class="size-2 shrink-0 rounded-full opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100" style={{ background: KIND[st.kind].color }} />
                </button>
              );
            }}
          </For>
        </div>
        <div class="w-[300px] border-t border-ln px-[18px] py-3 text-[11px] text-mu">
          <div class="mb-1.5 h-1 w-6 overflow-hidden rounded-full bg-ln transition-[width] group-focus-within:w-full group-hover:w-full">
            <i class="block h-full bg-pk" style={{ width: `${(props.done.length / props.w.steps.length) * 100}%` }} />
          </div>
          <span class="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            Written by {props.w.model}. {props.w.refs.dropped ? `${props.w.refs.dropped} line reference(s) pointed outside the diff and were dropped.` : "Every line reference checked against the diff."}
          </span>
        </div>
      </div>
    </aside>
  );
}

function StepBar(props: { step: StepDraft; index: number; count: number; done: boolean; onGo: (i: number) => void; onDone: () => void }) {
  const k = () => KIND[props.step.kind];
  const nav = "grid size-[30px] shrink-0 place-items-center rounded-full text-[20px] text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov disabled:opacity-35";
  return (
    <div class="flex min-h-[52px] shrink-0 items-center gap-2.5 border-b border-ln px-4 py-2 sm:px-5">
      <button class={nav} title={props.index === 0 ? "Overview (k)" : "Previous step (k)"} onClick={() => props.onGo(props.index - 1)}>
        <Icon name="keyboard_arrow_up" />
      </button>
      <button class={nav} title="Next step (j)" disabled={props.index === props.count - 1} onClick={() => props.onGo(props.index + 1)}>
        <Icon name="keyboard_arrow_down" />
      </button>
      <span class="mr-1 font-mono text-xs text-mu max-sm:hidden">
        {props.index + 1}/{props.count}
      </span>
      <span class="inline-flex shrink-0 items-center gap-1.5 rounded-full py-0.5 pr-2.5 pl-[3px] text-xs font-semibold text-ink max-sm:hidden" style={{ background: k().color }}>
        <span class="grid size-[18px] place-items-center rounded-full bg-ink/15 text-[12px]">
          <Icon name={k().icon} />
        </span>
        {k().label}
      </span>
      <h2 class="m-0 min-w-0 truncate text-[15px] font-semibold">{props.step.title}</h2>
      <span class="flex-1" />
      <button
        class="inline-flex shrink-0 items-center gap-1.5 rounded-full py-1 pr-3 pl-1.5 text-xs font-semibold"
        classList={{ "bg-pkbg text-pkink": props.done, "text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-pkbg": !props.done }}
        title="Mark reviewed (r)"
        onClick={props.onDone}
      >
        <Icon name={props.done ? "check_circle-fill" : "radio_button_unchecked"} class="text-[16px] text-pkink" />
        {props.done ? "Reviewed" : "Mark reviewed"}
      </button>
    </div>
  );
}

/* ---------- the overview ---------- */

const CHANGE: Record<Overview["components"][number]["change"], { label: string; cls: string }> = {
  added: { label: "New", cls: "bg-add text-addt" },
  changed: { label: "Changed", cls: "bg-pkbg text-pkink" },
  unchanged: { label: "Existing", cls: "bg-hov text-mu" },
};

/**
 * The page before step 1: what the PR does, before and after, the pieces it touches and how they
 * connect, the terms the steps lean on, and the steps ahead. No code pane: this is the map, not the territory.
 */
function OverviewPage(props: { w: WalkthroughData; onGo: (i: number) => void }) {
  const s = useStore();
  const o = () => props.w.overview;
  /** The piece hovered in the diagram or the list; lights it in both. */
  const [hot, setHot] = createSignal<string | null>(null);
  const first = () => props.w.steps[0];
  /** No code pane here: a click opens the element's first line in the diff. */
  const openRef: Link = (_id, refs) => ({
    onClick: () => refs[0] && s.go("review", { file: refs[0].file, side: "new", line: refs[0].start }),
  });
  const label = "text-[11px] font-semibold tracking-[.05em] text-mu uppercase";
  return (
    <>
      <div class="flex min-h-[52px] shrink-0 items-center gap-2.5 border-b border-ln px-4 py-2 sm:px-5">
        <span class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-pkbg py-0.5 pr-2.5 pl-[3px] text-xs font-semibold text-pkink">
          <span class="grid size-[18px] place-items-center rounded-full text-[13px]">
            <Icon name="map" />
          </span>
          Overview
        </span>
        <h2 class="m-0 min-w-0 truncate text-[15px] font-semibold">The big picture</h2>
        <span class="flex-1" />
        <Show when={first()}>
          {(st) => (
            <button class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-pk py-1 pr-3 pl-2.5 text-xs font-semibold text-ink" title="First step (j)" onClick={() => props.onGo(0)}>
              Start: {st().title}
              <Icon name="arrow_forward" class="text-[15px]" />
            </button>
          )}
        </Show>
      </div>
      <div class="min-h-0 flex-1 overflow-y-auto bg-(--side-solid)">
        <div class="mx-auto flex max-w-[1080px] flex-col gap-9 px-4 pt-7 pb-16 sm:px-8">
          <section>
            <div class={label}>What this PR does</div>
            <p class="m-0 mt-1.5 max-w-[78ch] text-[17px] leading-relaxed">{rich(o().summary)}</p>
            <div class="mt-5 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] md:items-stretch">
              <div class="rounded-2xl p-4 shadow-[inset_0_0_0_1px_var(--color-ln)]">
                <div class={label}>Before</div>
                <p class="m-0 mt-1 text-[14px] leading-relaxed text-mu">{rich(o().before)}</p>
              </div>
              <Icon name="arrow_forward" class="self-center justify-self-center text-[20px] text-mu max-md:rotate-90" />
              <div class="rounded-2xl bg-pkbg p-4">
                <div class={label}>After</div>
                <p class="m-0 mt-1 text-[14px] leading-relaxed">{rich(o().after)}</p>
              </div>
            </div>
          </section>

          <Show when={o().components.length}>
            <section>
              <div class={label}>How it fits together</div>
              <Show when={o().title}>
                <h3 class="m-0 mt-1.5 text-[19px] font-semibold tracking-[-.01em]">{o().title}</h3>
              </Show>
              <div class="mt-3 overflow-x-auto rounded-2xl bg-code p-4 shadow-[inset_0_0_0_1px_var(--color-ln)]">
                <ArchDiagram o={o()} hot={hot()} setHot={setHot} saveKey={`changestack:arch2:${props.w.pr}:${props.w.diffHash.slice(0, 16)}`} />
                <Show when={o().takeaway}>
                  <p class="m-0 mt-3 max-w-[78ch] text-[13.5px] leading-relaxed text-mu">{rich(o().takeaway)}</p>
                </Show>
              </div>
              <div class="mt-4 grid gap-2.5 md:grid-cols-2">
                <For each={o().components}>
                  {(c) => (
                    <div
                      class="rounded-2xl p-3.5 transition-shadow"
                      classList={{ "shadow-[inset_0_0_0_1.5px_var(--color-pk)]": hot() === c.name, "shadow-[inset_0_0_0_1px_var(--color-ln)]": hot() !== c.name }}
                      onMouseEnter={() => setHot(c.name)}
                      onMouseLeave={() => setHot(null)}
                    >
                      <div class="flex items-center gap-2">
                        <span class="min-w-0 truncate font-semibold">{c.name}</span>
                        <span class={`shrink-0 rounded-full px-2 py-px text-[11px] font-semibold ${CHANGE[c.change].cls}`}>{CHANGE[c.change].label}</span>
                      </div>
                      <p class="m-0 mt-1 text-[13.5px] leading-snug text-mu">{rich(c.role)}</p>
                      <Show when={c.files.length}>
                        <div class="mt-2 flex flex-wrap gap-1">
                          <For each={c.files}>
                            {(f) => (
                              <button
                                class="max-w-full truncate rounded-md bg-hov px-1.5 py-px font-mono text-[11.5px] text-mu hover:text-tx"
                                title={`Open ${f} in the diff`}
                                onClick={() => s.go("review", { file: f, side: "new", line: null })}
                              >
                                {base(f)}
                              </button>
                            )}
                          </For>
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </section>
          </Show>

          <Show when={o().schema}>
            {(d) => (
              <section>
                <div class={label}>The tables it changes</div>
                <p class="m-0 mt-1 max-w-[78ch] text-[13px] text-mu">
                  Every table this PR creates or changes, with the columns it touches. Lines join a column to the one it points at. Click a table, column or rule to open its
                  code.
                </p>
                <div class="mt-3 overflow-x-auto rounded-2xl bg-code p-4 shadow-[inset_0_0_0_1px_var(--color-ln)]">
                  <Schema d={d()} link={openRef} saveKey={`changestack:schema:${props.w.pr}:${props.w.diffHash.slice(0, 16)}:overview`} />
                </div>
              </section>
            )}
          </Show>

          <Show when={o().concepts.length}>
            <section>
              <div class={label}>Terms you'll meet</div>
              <dl class="m-0 mt-2 grid gap-x-6 gap-y-2.5 md:grid-cols-[max-content_minmax(0,1fr)]">
                <For each={o().concepts}>
                  {(c) => (
                    <>
                      <dt class="font-mono text-[13px] font-semibold">{c.term}</dt>
                      <dd class="m-0 text-[14px] leading-snug text-mu max-md:mb-1">{rich(c.meaning)}</dd>
                    </>
                  )}
                </For>
              </dl>
            </section>
          </Show>

          <section>
            <div class={label}>The steps ahead</div>
            <ol class="m-0 mt-2 flex list-none flex-col gap-1 p-0">
              <For each={props.w.steps}>
                {(st, i) => (
                  <li>
                    <button class="flex w-full items-start gap-3 rounded-xl px-2 py-2 text-left hover:bg-hov" onClick={() => props.onGo(i())}>
                      <span class="mt-px grid size-[22px] shrink-0 place-items-center rounded-full font-mono text-[11px] font-semibold text-mu shadow-[inset_0_0_0_1.5px_var(--color-ln)]">
                        {i() + 1}
                      </span>
                      <span class="min-w-0 flex-1">
                        <span class="flex items-center gap-2">
                          <span class="font-semibold">{st.title}</span>
                          <span class="size-2 shrink-0 rounded-full" style={{ background: KIND[st.kind].color }} title={KIND[st.kind].label} />
                        </span>
                        <span class="mt-0.5 block text-[13.5px] leading-snug text-mu">{st.purpose}</span>
                      </span>
                    </button>
                  </li>
                )}
              </For>
            </ol>
          </section>
        </div>
      </div>
    </>
  );
}

type Piece = Overview["components"][number];

/** Longest path to each piece from one nothing calls, never less than its floor, ignoring the edges that close a cycle. */
function archRanks(names: string[], edges: Array<{ from: string; to: string }>, floor: (n: string) => number = () => 0): Map<string, number> {
  const out = new Map<string, string[]>(names.map((n) => [n, []]));
  for (const e of edges) if (e.from !== e.to && out.has(e.from) && out.has(e.to)) out.get(e.from)!.push(e.to);
  // Depth-first from each piece in listed order; an edge into a piece still on the stack closes a cycle.
  const state = new Map<string, 1 | 2>();
  const post: string[] = [];
  const back = new Set<string>();
  const visit = (n: string) => {
    state.set(n, 1);
    for (const m of out.get(n)!) {
      if (state.get(m) === 1) back.add(`${n}\0${m}`);
      else if (!state.has(m)) visit(m);
    }
    state.set(n, 2);
    post.push(n);
  };
  for (const n of names) if (!state.has(n)) visit(n);
  const rank = new Map<string, number>(names.map((n) => [n, floor(n)]));
  for (const n of post.reverse()) for (const m of out.get(n)!) if (!back.has(`${n}\0${m}`)) rank.set(m, Math.max(rank.get(m)!, rank.get(n)! + 1));
  return rank;
}

/**
 * The rows, top to bottom: what starts the work on the first, data stores on the last, and the code
 * between ranked by who calls whom. Each row is then ordered so lines cross as little as they can:
 * a few sweeps down and up, each piece moved to the average place of its neighbours in the row before.
 */
function archRows(o: Overview): string[][] {
  const kind = new Map(o.components.map((c) => [c.name, c.kind]));
  const code = o.components.filter((c) => c.kind !== "database").map((c) => c.name);
  const hasEntry = code.some((n) => kind.get(n) === "entry");
  // An entry point stays on the top row even when something calls it.
  const rank = archRanks(
    code,
    // An implementation hangs below its interface, though its line points up at it.
    o.connections.map((e) => (isImpl(e) ? { from: e.to, to: e.from } : e)).filter((e) => kind.get(e.to) !== "entry"),
    (n) => (hasEntry && kind.get(n) !== "entry" ? 1 : 0),
  );
  const stores = o.components.filter((c) => c.kind === "database").map((c) => c.name);
  const last = code.length ? Math.max(...rank.values()) + 1 : 0;
  for (const n of stores) rank.set(n, last);
  const rows: string[][] = Array.from({ length: last + 1 }, () => []);
  for (const c of o.components) rows[rank.get(c.name)!]!.push(c.name);
  const nonEmpty = rows.filter((r) => r.length);
  const nbrs = new Map<string, string[]>(o.components.map((c) => [c.name, []]));
  for (const e of archLinks(o))
    if (e.from !== e.to && nbrs.has(e.from) && nbrs.has(e.to)) {
      nbrs.get(e.from)!.push(e.to);
      nbrs.get(e.to)!.push(e.from);
    }
  const sweep = (row: string[], ref: string[]) => {
    const at = new Map(ref.map((n, i) => [n, i / Math.max(1, ref.length - 1)]));
    const key = new Map(
      row.map((n, i) => {
        const xs = nbrs.get(n)!.flatMap((m) => (at.has(m) ? [at.get(m)!] : []));
        return [n, xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : i / Math.max(1, row.length - 1)];
      }),
    );
    row.sort((a, b) => key.get(a)! - key.get(b)!);
  };
  for (let pass = 0; pass < 4; pass++) {
    for (let r = 1; r < nonEmpty.length; r++) sweep(nonEmpty[r]!, nonEmpty[r - 1]!);
    for (let r = nonEmpty.length - 2; r >= 0; r--) sweep(nonEmpty[r]!, nonEmpty[r + 1]!);
  }
  return nonEmpty;
}

/** A line from an implementation up to the interface it implements: dashed, and unlabelled. */
const isImpl = (e: { label: string }) => /^implements\b/i.test(e.label.trim());

/** The connections the diagram draws: not keys between two tables, which the schema diagram shows. */
const archLinks = (o: Overview) => {
  const kind = new Map(o.components.map((c) => [c.name, c.kind]));
  return o.connections.filter((e) => !(kind.get(e.from) === "database" && kind.get(e.to) === "database"));
};

/** Whether the segment from (x1, y1) to (x2, y2) passes through the rectangle (Liang–Barsky clipping). */
function segHitsRect([x1, y1, x2, y2]: [number, number, number, number], r: { x: number; y: number; w: number; h: number }): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let lo = 0;
  let hi = 1;
  for (const [p, q] of [
    [-dx, x1 - r.x],
    [dx, r.x + r.w - x1],
    [-dy, y1 - r.y],
    [dy, r.y + r.h - y1],
  ] as const) {
    if (p === 0) {
      if (q < 0) return false;
    } else {
      const t = q / p;
      if (p < 0) lo = Math.max(lo, t);
      else hi = Math.min(hi, t);
      if (lo > hi) return false;
    }
  }
  return true;
}

/** What the diagram shows: every piece but a table nothing here uses yet, which only the schema diagram shows. */
function archView(o: Overview): Overview {
  const linked = new Set(archLinks(o).flatMap((e) => [e.from, e.to]));
  return { ...o, components: o.components.filter((c) => c.kind !== "database" || linked.has(c.name)) };
}

const archMixed = (o: Overview) => o.components.some((c) => c.change === "unchanged") && o.components.some((c) => c.change !== "unchanged");

const monoW = (t: string, size: number) => t.length * size * 0.6;

/**
 * The pieces as a whiteboard sketch, read top to bottom: entry points, then the code they call, then
 * the tables (see archRows). Each piece sits under the average of what it talks to, so most lines run
 * straight down. The piece the PR is about and its main path are drawn in the accent colour, a planned
 * piece dashed. The reader can drag a box anywhere; where they put it is kept per PR, and the lines
 * follow, each label beside its own line.
 */
function ArchDiagram(props: { o: Overview; hot: string | null; setHot: (n: string | null) => void; saveKey: string }) {
  const [paneW, ref] = useParentWidth(760);
  const o = createMemo(() => archView(props.o));
  const [moved, setMoved] = createSignal<Record<string, [number, number]>>(loadJson(props.saveKey, {}));
  const [dragging, setDragging] = createSignal<string | null>(null);
  const PAD = 16;
  const GX = 40;
  const GY = 88;
  const MAXW = 240;
  const rows = createMemo(() => archRows(o()));
  /**
   * Each box's size and text: a table is just its name; anything else its name over its tagline. Every
   * box in a row gets the row's widest width and tallest height, so the rows line up like a sketch.
   */
  const boxes = createMemo(() => {
    const raw = new Map(
      o().components.map((c) => {
        if (c.kind === "database") return [c.name, { w: Math.max(150, monoW(c.name, 12.5) + 34), h: 36, tag: [] as string[], note: c.note }];
        const tag = c.tagline ? wrap(c.tagline, MAXW - 28, 11.5, 2) : [];
        const w = Math.min(MAXW, Math.max(c.kind === "entry" ? 180 : 190, textW(c.name, 13.5) + 44, ...tag.map((l) => textW(l, 11.5) + 32)));
        return [c.name, { w, h: 30 + tag.length * 15 + (c.kind === "screen" ? 8 : 0), tag, note: c.note }];
      }),
    );
    const out = new Map<string, { w: number; h: number; tag: string[]; note: string; pad: number }>();
    for (const row of rows()) {
      const w = Math.max(...row.map((n) => raw.get(n)!.w));
      const h = Math.max(...row.map((n) => raw.get(n)!.h));
      for (const n of row) out.set(n, { ...raw.get(n)!, w, h, pad: (h - raw.get(n)!.h) / 2 });
    }
    return out;
  });
  const piece = createMemo(() => new Map(o().components.map((c) => [c.name, c])));
  /** Some pieces are new or changed and some aren't: then the new and changed ones are outlined in blue. */
  const mixed = createMemo(() => archMixed(o()));
  const base = createMemo(() => {
    const B = boxes();
    const x = new Map<string, number>();
    const nbrs = (n: string) => archLinks(o()).flatMap((e) => (e.from === n ? [e.to] : e.to === n ? [e.from] : [])).filter((m) => m !== n && x.has(m));
    /** Lay a row out at the x each piece wants, in order, pushed apart where boxes would touch. */
    const place = (row: string[], want: (n: string) => number) => {
      const xs = row.map(want);
      for (let i = 1; i < row.length; i++) xs[i] = Math.max(xs[i]!, xs[i - 1]! + (B.get(row[i - 1]!)!.w + B.get(row[i]!)!.w) / 2 + GX);
      // Pushing only right drifts the row; shift it back so on average each piece is where it wanted to be.
      const drift = row.reduce((a, n, i) => a + want(n) - xs[i]!, 0) / row.length;
      row.forEach((n, i) => x.set(n, xs[i]! + drift));
    };
    // Start every row centred on one axis, then let each piece drift under its neighbours.
    for (const row of rows()) {
      const width = row.reduce((a, n) => a + B.get(n)!.w, 0) + GX * (row.length - 1);
      let left = -width / 2;
      for (const n of row) {
        x.set(n, left + B.get(n)!.w / 2);
        left += B.get(n)!.w + GX;
      }
    }
    for (let pass = 0; pass < 6; pass++) {
      const order = pass % 2 ? [...rows()].reverse() : rows();
      for (const row of order)
        place(row, (n) => {
          const ns = nbrs(n);
          return ns.length ? ns.reduce((a, m) => a + x.get(m)!, 0) / ns.length : x.get(n)!;
        });
    }
    const minX = Math.min(...[...x].map(([n, v]) => v - B.get(n)!.w / 2));
    const pos = new Map<string, [number, number]>();
    let top = PAD;
    for (const row of rows()) {
      const rh = Math.max(...row.map((n) => B.get(n)!.h));
      for (const n of row) pos.set(n, [Math.round(x.get(n)! - minX + PAD), Math.round(top + rh / 2)]);
      // A note under a box takes room from the gap below it.
      top += rh + GY + (row.some((n) => B.get(n)!.note) ? 14 : 0);
    }
    return { pos };
  });
  const pos = createMemo(() => {
    const m = new Map(base().pos);
    for (const [n, xy] of Object.entries(moved())) if (m.has(n)) m.set(n, xy);
    return m;
  });
  const layout = createMemo(() => {
    const P = pos();
    const B = boxes();
    const live = archLinks(o())
      .map((e, i) => ({ ...e, i }))
      .filter((e) => e.from !== e.to && P.has(e.from) && P.has(e.to));
    type Side = "l" | "r" | "t" | "b";
    // Down from the bottom edge when the other box is below, up from the top when above, else from the side.
    const sides = live.map((e): [Side, Side] => {
      const [ax, ay] = P.get(e.from)!;
      const [bx, by] = P.get(e.to)!;
      const a = B.get(e.from)!;
      const b = B.get(e.to)!;
      if (by - b.h / 2 > ay + a.h / 2 + 12) return ["b", "t"];
      if (by + b.h / 2 < ay - a.h / 2 - 12) return ["t", "b"];
      return bx >= ax ? ["r", "l"] : ["l", "r"];
    });
    // Spread the lines sharing one side of one box, ordered by where their other end is, so they don't start in one point.
    const offset = new Map<string, number>();
    const groups = new Map<string, Array<{ k: string; along: number }>>();
    live.forEach((e, j) => {
      for (const end of [0, 1] as const) {
        const node = end ? e.to : e.from;
        const other = P.get(end ? e.from : e.to)!;
        const side = sides[j]![end];
        const g = `${node}|${side}`;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g)!.push({ k: `${j}|${end}`, along: side === "l" || side === "r" ? other[1] : other[0] });
      }
    });
    for (const [g, list] of groups) {
      const [node, side] = g.split("|") as [string, Side];
      const room = (side === "l" || side === "r" ? B.get(node)!.h : B.get(node)!.w) * 0.7;
      const step = Math.min(side === "l" || side === "r" ? 9 : 22, room / Math.max(1, list.length - 1));
      list.sort((a, b) => a.along - b.along);
      list.forEach((x, i) => offset.set(x.k, (i - (list.length - 1) / 2) * step));
    }
    const portAt = (node: string, side: Side, off: number): [number, number] => {
      const [x, y] = P.get(node)!;
      const { w, h } = B.get(node)!;
      if (side === "r") return [x + w / 2, y + off];
      if (side === "l") return [x - w / 2, y + off];
      if (side === "b") return [x + off, y + h / 2];
      return [x + off, y - h / 2];
    };
    const ends = live.map((e, j) => {
      const [s0, s1] = sides[j]!;
      return [...portAt(e.from, s0, offset.get(`${j}|0`)!), ...portAt(e.to, s1, offset.get(`${j}|1`)!)] as [number, number, number, number];
    });
    const rects = [...P].map(([n, [x, y]]) => {
      const b = B.get(n)!;
      return { x: x - b.w / 2, y: y - b.h / 2, w: b.w, h: b.h + (b.note ? 24 : 0) };
    });
    const edges = live.map((e, j) => {
      const [s0] = sides[j]!;
      const [sx, sy, ex, ey] = ends[j]!;
      const dx = ex - sx;
      const dy = ey - sy;
      const label = isImpl(e) ? [] : wrap(e.label, 150, 11, 2);
      const lw = Math.max(0, ...label.map((l) => monoW(l, 11)));
      const lh = label.length * 13;
      let lx: number;
      let ly: number;
      let anchor: "start" | "middle" | "end";
      if (s0 === "t" || s0 === "b") {
        // Beside the line, by default in the gap just before the box it points at, on the outside: where lines
        // meet at one box, the side this line comes in on; where they fan out, the way it leans.
        const into = offset.get(`${j}|1`)!;
        const side: "start" | "end" = Math.abs(into) > 1 ? (into < 0 ? "end" : "start") : Math.abs(dx) < 8 || dx > 0 ? "start" : "end";
        const t0 = Math.max(0.5, 1 - Math.min(GY / 2, Math.abs(dy) / 2) / Math.max(1, Math.abs(dy)));
        // Try both sides and a few heights; keep the spot that crosses the fewest other lines and boxes.
        let best = { score: Infinity, lx: 0, ly: 0, anchor: side as "start" | "end" };
        for (const t of [t0, 0.5, t0 - 0.15, 0.35, 0.25, 0.65, 0.8])
          for (const a of [side, side === "start" ? "end" : "start"] as const) {
            const px = sx + dx * t;
            const y = sy + dy * t;
            const x = a === "start" ? px + 8 : px - 8;
            const r = { x: a === "start" ? x : x - lw, y: y - lh / 2, w: lw, h: lh };
            const hits =
              ends.filter((s, k) => k !== j && segHitsRect(s, r)).length + rects.filter((b) => r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y).length;
            const score = hits * 10 + (a === side ? 0 : 1) + Math.abs(t - t0);
            if (score < best.score) best = { score, lx: x, ly: y, anchor: a };
          }
        ({ lx, ly, anchor } = best);
      } else {
        lx = (sx + ex) / 2;
        ly = (sy + ey) / 2 - 10;
        anchor = "middle";
      }
      const left = anchor === "start" ? lx : anchor === "end" ? lx - lw : lx - lw / 2;
      const c = piece();
      return {
        i: e.i,
        from: e.from,
        to: e.to,
        critical: e.critical,
        planned: isImpl(e) || c.get(e.from)?.built === false || c.get(e.to)?.built === false,
        p: `M${sx} ${sy} L ${ex} ${ey}`,
        label,
        anchor,
        lx,
        ly,
        box: { x: left, y: ly - lh / 2, w: lw, h: lh },
      };
    });
    // Nudge labels that would sit on each other apart vertically.
    for (let pass = 0; pass < 12; pass++) {
      let any = false;
      for (let a = 0; a < edges.length; a++)
        for (let b = a + 1; b < edges.length; b++) {
          const A = edges[a]!.box;
          const B2 = edges[b]!.box;
          const ox = Math.min(A.x + A.w, B2.x + B2.w) - Math.max(A.x, B2.x) + 4;
          const oy = Math.min(A.y + A.h, B2.y + B2.h) - Math.max(A.y, B2.y) + 3;
          if (ox > 0 && oy > 0) {
            const s = A.y <= B2.y ? 1 : -1;
            edges[a]!.ly -= (s * oy) / 2;
            A.y -= (s * oy) / 2;
            edges[b]!.ly += (s * oy) / 2;
            B2.y += (s * oy) / 2;
            any = true;
          }
        }
      if (!any) break;
    }
    const W = Math.max(...[...P].map(([n, [x]]) => x + B.get(n)!.w / 2), ...edges.map((e) => e.box.x + e.box.w)) + PAD;
    const H = Math.max(...[...P].map(([n, [, y]]) => y + B.get(n)!.h / 2 + (B.get(n)!.note ? 22 : 0)), ...edges.map((e) => e.box.y + e.box.h)) + PAD;
    return { W, H, edges };
  });
  const on = (n: string) => props.hot === n;
  /** Too wide for the pane: draw it smaller rather than scroll sideways. */
  const scale = () => Math.min(1, paneW() / layout().W);
  const isMoved = () => Object.keys(moved()).length > 0;
  const reset = () => {
    setMoved({});
    saveJson(props.saveKey, {});
  };
  const startDrag = (name: string, ev: PointerEvent) => {
    if (ev.button !== 0) return;
    const el = ev.currentTarget as SVGGElement;
    el.setPointerCapture(ev.pointerId);
    const [x0, y0] = pos().get(name)!;
    const cx = ev.clientX;
    const cy = ev.clientY;
    const { w, h } = boxes().get(name)!;
    const k = scale();
    setDragging(name);
    const move = (e: PointerEvent) => {
      const x = Math.max(PAD + w / 2, x0 + (e.clientX - cx) / k);
      const y = Math.max(PAD + h / 2, y0 + (e.clientY - cy) / k);
      setMoved((m) => ({ ...m, [name]: [Math.round(x), Math.round(y)] }));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      setDragging(null);
      saveJson(props.saveKey, moved());
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };
  return (
    <div class="relative">
      <Show when={isMoved()}>
        <button class="absolute -top-3 -right-3 z-10 inline-flex items-center gap-1 rounded-full bg-hov px-2.5 py-1 text-[11.5px] font-semibold text-mu hover:text-tx" title="Put the boxes back where they started" onClick={reset}>
          <Icon name="restart_alt" class="text-[14px]" />
          Reset layout
        </button>
      </Show>
      <svg ref={ref} class="walk-diag arch mx-auto block" classList={{ dragging: !!dragging() }} width={layout().W * scale()} height={layout().H * scale()} viewBox={`0 0 ${layout().W} ${layout().H}`} role="img" aria-label="Architecture diagram">
        <defs>
          <For each={[["ar-a", "var(--color-mu)"], ["ar-c", "var(--color-glue)"], ["ar-h", "var(--color-pk)"]] as const}>
            {([id, fill]) => (
              <marker id={id} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
                <path d="M0 0 L10 5 L0 10 z" style={{ fill }} />
              </marker>
            )}
          </For>
        </defs>
        <For each={layout().edges}>
          {(e) => {
            const lit = () => on(e.from) || on(e.to);
            return (
              <g class="arch-edge" classList={{ lit: lit(), crit: e.critical, planned: e.planned }}>
                <path class="l" d={e.p} marker-end={lit() ? "url(#ar-h)" : e.critical ? "url(#ar-c)" : "url(#ar-a)"} />
              </g>
            );
          }}
        </For>
        <For each={o().components}>
          {(c) => {
            const xy = () => pos().get(c.name) ?? [0, 0];
            const box = () => boxes().get(c.name)!;
            const top = () => xy()[1] - box().h / 2 + box().pad + (c.kind === "screen" ? 8 : 0);
            return (
              <g
                class={`arch-node k-${c.kind}`}
                classList={{ lit: on(c.name), grabbed: dragging() === c.name, focus: c.focus, planned: c.built === false, changed: mixed() && c.change !== "unchanged" }}
                onMouseEnter={() => props.setHot(c.name)}
                onMouseLeave={() => dragging() !== c.name && props.setHot(null)}
                onPointerDown={(ev) => startDrag(c.name, ev)}
              >
                <title>{`${c.name}: ${c.role}`}</title>
                <NodeShape kind={c.kind} x={xy()[0] - box().w / 2} y={xy()[1] - box().h / 2} w={box().w} h={box().h} />
                <Show
                  when={c.kind !== "database"}
                  fallback={
                    <text class="name mono" text-anchor="middle" x={xy()[0]} y={xy()[1] + 7.5}>
                      {c.name}
                    </text>
                  }
                >
                  <text class="name" text-anchor="middle" x={xy()[0]} y={top() + 20}>
                    {wrap(c.name, box().w - 20, 13.5, 1)[0]}
                  </text>
                  <For each={box().tag}>
                    {(l, i) => (
                      <text class="role" text-anchor="middle" x={xy()[0]} y={top() + 37 + i() * 15}>
                        {l}
                      </text>
                    )}
                  </For>
                </Show>
                <Show when={c.note}>
                  {/* "+ something" is an addition, in code type; anything else an aside. */}
                  <text class="note" classList={{ add: c.note.trim().startsWith("+") }} text-anchor="middle" x={xy()[0]} y={xy()[1] + box().h / 2 + 17}>
                    {c.note}
                  </text>
                </Show>
              </g>
            );
          }}
        </For>
        <For each={layout().edges}>
          {(e) => {
            const lit = () => on(e.from) || on(e.to);
            return (
              <g class="arch-edge" classList={{ lit: lit(), crit: e.critical }}>
                <For each={e.label}>
                  {(l, i) => (
                    <text class="lab" text-anchor={e.anchor} x={e.lx} y={e.ly - (e.label.length * 13) / 2 + 10 + i() * 13}>
                      {l}
                    </text>
                  )}
                </For>
              </g>
            );
          }}
        </For>
      </svg>
      <Legend o={o()} mixed={mixed()} />
    </div>
  );
}

/** A piece's outline: a pill for what starts the work or lives outside, a table for a table, a window for a screen. */
function NodeShape(props: { kind: Piece["kind"]; x: number; y: number; w: number; h: number }) {
  return (
    <Switch fallback={<rect class="shape" x={props.x} y={props.y} width={props.w} height={props.h} rx={props.kind === "job" ? 4 : 8} />}>
      <Match when={props.kind === "database"}>
        <rect class="shape" x={props.x} y={props.y} width={props.w} height={props.h} rx={3} />
        <line class="deco" x1={props.x} x2={props.x + props.w} y1={props.y + 7} y2={props.y + 7} />
      </Match>
      <Match when={props.kind === "entry" || props.kind === "external"}>
        <rect class="shape" x={props.x} y={props.y} width={props.w} height={props.h} rx={Math.min(props.h / 2, 22)} />
      </Match>
      <Match when={props.kind === "screen"}>
        <rect class="shape" x={props.x} y={props.y} width={props.w} height={props.h} rx={6} />
        <line class="deco" x1={props.x} x2={props.x + props.w} y1={props.y + 10} y2={props.y + 10} />
        <For each={[0, 1, 2]}>{(i) => <circle class="dot" cx={props.x + 8 + i * 6} cy={props.y + 5} r={1.6} />}</For>
      </Match>
    </Switch>
  );
}

/** What the colours, outlines and lines mean, for only what this diagram uses. The shapes say what a piece is. */
function Legend(props: { o: Overview; mixed: boolean }) {
  return (
    <div class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 border-t border-ln pt-3 text-[12px] text-mu">
      <Show when={props.mixed}>
        <span class="inline-flex items-center gap-1.5">
          <span class="arch-swatch changed" /> New or changed in this PR
        </span>
      </Show>
      <Show when={props.o.components.some((c) => c.focus)}>
        <span class="inline-flex items-center gap-1.5">
          <span class="arch-swatch focus" /> What this PR is about
        </span>
      </Show>
      <Show when={props.o.connections.some((c) => c.critical)}>
        <span class="inline-flex items-center gap-1.5">
          <span class="arch-swatch crit" /> Main path
        </span>
      </Show>
      <Show when={props.o.components.some((c) => c.built === false)}>
        <span class="inline-flex items-center gap-1.5">
          <span class="arch-swatch planned" /> Not built yet
        </span>
      </Show>
    </div>
  );
}

/* ---------- the view ---------- */

function ViewPane(props: { step: StepDraft; index: number; lit: Lit; setLit: (l: Lit) => void; saveKey: string }) {
  const views = (): View[] =>
    // `!= null`: walkthroughs cached before a view existed don't have its field.
    (["pseudo", "schema", "sequence", "states", "example"] as View[]).filter((v) => v === "pseudo" || props.step[v] != null);
  const [picked, setPicked] = createSignal<Record<number, View>>({});
  const view = () => {
    const p = picked()[props.index];
    if (p && views().includes(p)) return p;
    // Money reads best as numbers, a flow as its sequence, statuses as their diagram, storage as its tables.
    const k = props.step.kind;
    const pref: View[] = k === "money" ? ["example", "sequence"] : k === "states" ? ["states"] : k === "flow" ? ["sequence"] : k === "data" ? ["schema"] : [];
    return pref.find((v) => views().includes(v)) ?? "pseudo";
  };
  /** Hover lights a view element's lines; click pins them (click again to unpin). */
  const link = (id: string, refs: LineRef[]) => ({
    onMouseEnter: () => !props.lit.pin && props.setLit({ refs, pin: null }),
    onMouseLeave: () => !props.lit.pin && props.setLit({ refs: [], pin: null }),
    onFocus: () => !props.lit.pin && props.setLit({ refs, pin: null }),
    onClick: () => props.setLit(props.lit.pin === id ? { refs: [], pin: null } : { refs, pin: id }),
    "data-on": props.lit.pin === id ? "" : undefined,
  });
  return (
    <section class="min-h-0 min-w-0 bg-(--side-solid) xl:overflow-y-auto" aria-label={VIEW_NAME[view()]}>
      <div class="sticky top-0 z-10 flex min-h-[46px] flex-wrap items-center gap-2 border-b border-ln bg-(--side-solid) px-4 py-1.5">
        <Show when={views().length > 1} fallback={<span class="text-xs font-semibold tracking-[.05em] text-mu uppercase">Pseudocode</span>}>
          <div class="inline-flex gap-1 rounded-full p-[3px] shadow-[inset_0_0_0_1px_var(--color-ln)]" role="tablist">
            <For each={views()}>
              {(v) => (
                <button
                  role="tab"
                  aria-selected={view() === v}
                  class="rounded-full px-3 py-[3px] text-[12.5px] font-semibold"
                  classList={{ "bg-pk text-ink": view() === v, "text-mu hover:text-tx": view() !== v }}
                  onClick={() => {
                    setPicked({ ...picked(), [props.index]: v });
                    // The pinned lines belonged to the view being left.
                    props.setLit({ refs: [], pin: null });
                  }}
                >
                  {VIEW_NAME[v]}
                </button>
              )}
            </For>
          </div>
        </Show>
        <span class="ml-auto text-xs text-mu max-md:hidden">Hover to light the code · click to pin</span>
      </div>
      <div class="px-[18px] pt-3.5 pb-1">
        <div class="text-[11px] font-semibold tracking-[.05em] text-mu uppercase">What it's for</div>
        <p class="m-0 mt-0.5 max-w-[72ch] text-[14px] leading-relaxed">{props.step.purpose}</p>
      </div>
      <div class="overflow-x-auto p-4 pt-3">
        <Switch>
          <Match when={view() === "pseudo"}>
            <Pseudo lines={props.step.pseudocode} link={link} />
          </Match>
          <Match when={view() === "sequence" && props.step.sequence}>{(d) => <Sequence d={d()} link={link} />}</Match>
          <Match when={view() === "states" && props.step.states}>{(d) => <States d={d()} link={link} />}</Match>
          <Match when={view() === "example" && props.step.example}>{(d) => <Example d={d()} link={link} />}</Match>
          <Match when={view() === "schema" && props.step.schema}>{(d) => <Schema d={d()} link={link} saveKey={props.saveKey} />}</Match>
        </Switch>
      </div>
    </section>
  );
}

type Link = (id: string, refs: LineRef[]) => Record<string, unknown>;

/** `**word**` in model text, as bold. */
function rich(text: string): JSX.Element {
  return text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <b class="font-semibold">{part}</b> : part));
}

function Pseudo(props: { lines: PseudoLine[]; link: Link }) {
  const s = useStore();
  const askLine = (l: PseudoLine) => {
    const r = l.refs[0];
    if (!r) return;
    const file = s.files().find((f) => f.file === r.file);
    const text = (file?.lines ?? []).filter((x) => x.newNo !== null && x.newNo >= r.start && x.newNo <= r.end && x.kind !== "del").map((x) => x.text).join("\n");
    s.askAbout({ kind: "lines", file: r.file, side: "new", start: r.start, end: r.end, text });
  };
  return (
    <div class="flex flex-col gap-px">
      <For each={props.lines}>
        {(l, i) => (
          <div
            role={l.refs.length ? "button" : undefined}
            tabIndex={l.refs.length ? 0 : undefined}
            class="group/pl relative flex items-baseline gap-2.5 rounded-lg py-[5px] pr-2 text-[14.5px] leading-snug"
            classList={{
              "cursor-pointer hover:bg-pkbg data-[on]:bg-pkbg data-[on]:before:absolute data-[on]:before:inset-y-0 data-[on]:before:left-0 data-[on]:before:w-[2px] data-[on]:before:bg-pk data-[on]:before:content-['']": l.refs.length > 0,
              "text-deviation": l.refs.length === 0,
            }}
            style={{ "padding-left": `${10 + l.indent * 24}px` }}
            {...(l.refs.length ? props.link(`pl${i()}`, l.refs) : {})}
          >
            <span class="min-w-0 flex-1">{rich(l.text)}</span>
            <Show when={l.refs.length}>
              <span class="shrink-0 font-mono text-[11px] whitespace-nowrap text-mu">{refLabel(l.refs)}</span>
              <button
                class="grid size-5 shrink-0 place-items-center self-center rounded-full bg-tx text-[12px] text-bg opacity-0 group-hover/pl:opacity-100 focus-visible:opacity-100"
                title="Ask about these lines"
                aria-label="Ask about these lines"
                onClick={(e) => {
                  e.stopPropagation();
                  askLine(l);
                }}
              >
                <Icon name="forum" />
              </button>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

const textW = (t: string, size: number) => t.length * size * 0.56;

/** Greedy word wrap by estimated width; at most `max` lines, the last one cut with an ellipsis. */
function wrap(text: string, width: number, size: number, max = 3): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/)) {
    const next = line ? `${line} ${word}` : word;
    if (line && textW(next, size) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  if (lines.length > max) return [...lines.slice(0, max - 1), `${lines.slice(max - 1).join(" ").slice(0, Math.max(4, Math.floor(width / (size * 0.56)) - 1))}…`];
  return lines;
}

/** Width of the element's parent, kept current: diagrams fit the pane they're in. */
function useParentWidth(fallback: number) {
  const [w, setW] = createSignal(fallback);
  let el: Element | undefined;
  const ref = (e: Element) => (el = e);
  onMount(() => {
    const parent = el?.parentElement;
    if (!parent) return;
    const ro = new ResizeObserver(([entry]) => entry && setW(entry.contentRect.width));
    ro.observe(parent);
    onCleanup(() => ro.disconnect());
  });
  return [w, ref] as const;
}

/**
 * A sequence diagram, drawn from the model's messages; each arrow links to its lines. Columns fit
 * the pane where they can and labels wrap to their arrow; branch labels band the messages on one path.
 */
function Sequence(props: { d: SequenceDiagram; link: Link }) {
  const [paneW, ref] = useParentWidth(700);
  const layout = createMemo(() => {
    const parts = props.d.participants;
    const n = Math.max(1, parts.length - 1);
    const pad = Math.max(64, textW(parts[0] ?? "", 13) / 2 + 22, textW(parts.at(-1) ?? "", 13) / 2 + 22);
    const span = (m: SequenceDiagram["messages"][number]) => Math.max(1, Math.abs(parts.indexOf(m.to) - parts.indexOf(m.from)));
    const ideal = Math.max(140, ...parts.map((p) => textW(p, 13) + 36), ...props.d.messages.filter((m) => m.from !== m.to).map((m) => (textW(m.label, 12) + 64) / span(m)));
    const colW = Math.max(118, Math.min(ideal, 300, (paneW() - pad * 2) / n));
    const W = pad * 2 + colW * n;
    const x = (name: string) => {
      const i = parts.indexOf(name);
      return i < 0 ? null : pad + i * colW;
    };
    let y = 64;
    let branch: string | null = null;
    let num = 0;
    const items: JSX.Element[] = [];
    props.d.messages.forEach((m, mi) => {
      const x1 = x(m.from);
      const x2 = x(m.to);
      if (x1 === null || x2 === null) return;
      if (m.branch !== branch) {
        branch = m.branch;
        y += 6;
        if (branch) {
          items.push(
            <g class="seq-alt">
              <rect x={6} y={y} width={W - 12} height={20} rx={10} />
              <text x={18} y={y + 14}>{branch.toUpperCase()}</text>
            </g>,
          );
          y += 30;
        }
      }
      const n = ++num;
      const link = props.link(`seq${mi}`, m.refs);
      if (x1 === x2) {
        const room = Math.max(120, W - x1 - 56);
        const label = wrap(m.label, room, 12, 2);
        const note = m.note ? wrap(m.note, room, 11, 2) : [];
        const lines = [...label.map((t) => ({ t, mut: false })), ...note.map((t) => ({ t, mut: true }))];
        items.push(
          <g class="seq-msg" tabIndex={0} {...link}>
            <path class="hit" d={`M${x1} ${y} h36 v20 h-36`} />
            <path d={`M${x1} ${y} h36 v20 h-28`} />
            <path class="arrow" d={`M${x1} ${y + 20} l9 -4.5 v9 z`} />
            <circle class="num" cx={x1 - 14} cy={y + 8} r={8} />
            <text class="numt" text-anchor="middle" x={x1 - 14} y={y + 11.5}>{n}</text>
            <For each={lines}>{(l, i) => <text class={l.mut ? "mut" : undefined} x={x1 + 46} y={y + 9 + i() * 14}>{l.t}</text>}</For>
          </g>,
        );
        y += Math.max(36, lines.length * 14 + 14) + 10;
        return;
      }
      const dir = x2 > x1 ? 1 : -1;
      const room = Math.abs(x2 - x1) - 44;
      const label = wrap(m.label, room, 12);
      const note = m.note ? wrap(m.note, room, 11, 2) : [];
      const lines = [...label.map((t) => ({ t, mut: false })), ...note.map((t) => ({ t, mut: true }))];
      // Text sits above the arrow, centred on the part after its step number.
      const ly = y + lines.length * 14 + 4;
      const mid = (x1 + dir * 26 + x2) / 2;
      items.push(
        <g class={`seq-msg${m.reply ? " reply" : ""}`} tabIndex={0} {...link}>
          <line class="hit" x1={x1} y1={ly} x2={x2} y2={ly} />
          <line x1={x1} y1={ly} x2={x2 - dir * 8} y2={ly} />
          <path class="arrow" d={`M${x2} ${ly} l${-dir * 9} -4.5 v9 z`} />
          <circle class="num" cx={x1 + dir * 14} cy={ly - 11} r={8} />
          <text class="numt" text-anchor="middle" x={x1 + dir * 14} y={ly - 7.5}>{n}</text>
          <For each={lines}>{(l, i) => <text class={l.mut ? "mut" : undefined} text-anchor="middle" x={mid} y={y + 8 + i() * 14}>{l.t}</text>}</For>
        </g>,
      );
      y = ly + 22;
    });
    return { W, H: y + 4, items, parts, x, top: 44 };
  });
  return (
    <figure class="m-0" ref={ref}>
      <svg class="walk-diag" width={layout().W} height={layout().H} viewBox={`0 0 ${layout().W} ${layout().H}`} role="img" aria-label="Sequence diagram">
        <For each={layout().parts}>
          {(p) => {
            const px = () => layout().x(p)!;
            const w = Math.max(92, textW(p, 13) + 28);
            return (
              <>
                <line class="life" x1={px()} y1={layout().top} x2={px()} y2={layout().H - 2} />
                <g class="head">
                  <rect x={px() - w / 2} y={6} width={w} height={32} rx={16} />
                  <text text-anchor="middle" x={px()} y={27}>{p}</text>
                </g>
              </>
            );
          }}
        </For>
        {layout().items}
      </svg>
      <figcaption class="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-mu">
        <span class="inline-flex items-center gap-1.5"><i class="inline-block w-5 border-t-[1.5px] border-tx" />call</span>
        <span class="inline-flex items-center gap-1.5"><i class="inline-block w-5 border-t-[1.5px] border-dashed border-mu" />reply</span>
      </figcaption>
    </figure>
  );
}

/**
 * A state diagram, left to right: each state's column is its longest path from the first state,
 * so pending → processing → succeeded reads as a line even when pending can also jump straight to
 * succeeded. Money-moving transitions are green; ones the code lacks are dashed. A state kept as it
 * is gets a loop above it.
 */
function States(props: { d: StateDiagram; link: Link }) {
  const layout = createMemo(() => {
    const d = props.d;
    const names = [...d.states];
    for (const t of d.transitions) for (const n of [t.from, t.to]) if (!names.includes(n)) names.push(n);
    const order = new Map(names.map((n, i) => [n, i]));
    const rank = new Map<string, number>(names.map((n) => [n, 0]));
    // Longest path, by relaxing edges that go forward in the listed order (so a cycle can't grow forever).
    for (let i = 0; i < names.length; i++) {
      for (const t of d.transitions) {
        if (t.from === t.to || order.get(t.to)! < order.get(t.from)!) continue;
        rank.set(t.to, Math.max(rank.get(t.to)!, rank.get(t.from)! + 1));
      }
    }
    const cols = new Map<number, string[]>();
    for (const n of names) cols.set(rank.get(n)!, [...(cols.get(rank.get(n)!) ?? []), n]);
    const nw = Math.max(108, ...names.map((n) => textW(n, 12.5) + 30));
    const nh = 36;
    const labelW = Math.max(110, ...d.transitions.filter((t) => t.from !== t.to).map((t) => Math.min(190, textW(t.label, 11.5) + 16)));
    const colW = nw + labelW;
    const rowH = 104;
    const loops = new Set(d.transitions.filter((t) => t.from === t.to).map((t) => t.from));
    const tallest = Math.max(1, ...[...cols.values()].map((c) => c.length));
    const top = loops.size ? 74 : 30;
    const H = top + tallest * rowH + 10;
    const pos = new Map<string, [number, number]>();
    for (const [r, col] of cols) col.forEach((n, i) => pos.set(n, [40 + nw / 2 + r * colW, top + rowH / 2 + (i + (tallest - col.length) / 2) * rowH]));
    // Room for the loop labels above the last column too.
    const loopRight = Math.max(0, ...d.transitions.filter((t) => t.from === t.to).map((t) => pos.get(t.from)![0] + Math.min(nw + labelW - 30, textW(t.label, 11.5)) / 2 + 12));
    const W = Math.max(40 + nw + Math.max(0, ...rank.values()) * colW + 40, loopRight);
    /** Where an arrow that skips column `c` should cross it: the middle of the gap between its states nearest to `y`. */
    const gapAt = (c: number, y: number) => {
      const ys = (cols.get(c) ?? []).map((n) => pos.get(n)![1]).sort((a, b) => a - b);
      const edges = [top - rowH / 2 + nh, ...ys.flatMap((v) => [v - nh / 2 - 8, v + nh / 2 + 8]), H + rowH / 2 - nh];
      let best = y;
      let bestD = Infinity;
      for (let i = 0; i < edges.length; i += 2) {
        const lo = edges[i]!;
        const hi = edges[i + 1]!;
        if (hi <= lo) continue;
        const mid = (lo + hi) / 2;
        const free = y > lo && y < hi;
        const dist = free ? 0 : Math.abs(mid - y);
        if (dist < bestD) [bestD, best] = [dist, free ? y : mid];
      }
      return best;
    };
    const first = names[0];
    const unbuilt = new Set(names.filter((n) => n !== first && !d.transitions.some((t) => t.to === n && t.built) && !d.transitions.some((t) => t.from === n && t.from !== t.to && t.built)));
    const clip = (cx: number, cy: number, tx: number, ty: number) => {
      const dx = tx - cx;
      const dy = ty - cy;
      const k = Math.min(Math.abs((nw / 2 + 4) / (dx || 1e-9)), Math.abs((nh / 2 + 4) / (dy || 1e-9)));
      return [cx + dx * k, cy + dy * k] as const;
    };
    const seen = new Map<string, number>();
    const edges = d.transitions.map((t, ti) => {
      const [ax, ay] = pos.get(t.from)!;
      const [bx, by] = pos.get(t.to)!;
      const cls = `st-edge${t.movesMoney ? " money" : ""}${t.built ? "" : " missing"}`;
      const marker = `url(#st-${t.built ? (t.movesMoney ? "g" : "a") : "m"})`;
      if (t.from === t.to) {
        const p = `M${ax - 20} ${ay - nh / 2} C ${ax - 34} ${ay - nh / 2 - 40}, ${ax + 34} ${ay - nh / 2 - 40}, ${ax + 20} ${ay - nh / 2 - 2}`;
        return { ti, cls, marker, p, lx: ax, ly: ay - nh / 2 - 38, label: wrap(t.label, nw + labelW - 30, 11.5, 2), refs: t.refs, built: t.built };
      }
      // A second edge between the same two states, either way round, bends away from the first.
      const pair = [t.from, t.to].sort().join("→");
      const nth = seen.get(pair) ?? 0;
      seen.set(pair, nth + 1);
      const back = rank.get(t.to)! <= rank.get(t.from)! && ay === by;
      const bend = nth ? 46 * (nth % 2 ? 1 : -1) * Math.ceil(nth / 2) : back ? 56 : 0;
      const mx = (ax + bx) / 2;
      const my = (ay + by) / 2;
      const len = Math.hypot(bx - ax, by - ay) || 1;
      let cx = mx + (-(by - ay) / len) * bend;
      let cy = my + ((bx - ax) / len) * bend;
      // An arrow that skips a column passes through the gap between that column's states.
      const ra = rank.get(t.from)!;
      const rb = rank.get(t.to)!;
      if (!nth && Math.abs(rb - ra) > 1) {
        const c = Math.min(ra, rb) + 1;
        const px = 40 + nw / 2 + c * colW;
        const lineY = ay + ((by - ay) * (px - ax)) / (bx - ax || 1);
        const gy = gapAt(c, lineY);
        if (gy !== lineY) {
          // The quadratic's control point that makes the curve pass through (px, gy) at its middle.
          cx = 2 * px - mx;
          cy = 2 * gy - my;
        }
      }
      const curved = cx !== mx || cy !== my;
      const [sx, sy] = clip(ax, ay, cx, cy);
      const [ex, ey] = clip(bx, by, cx, cy);
      const p = curved ? `M${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}` : `M${sx} ${sy} L ${ex} ${ey}`;
      const lx = curved ? (sx + 2 * cx + ex) / 4 : (sx + ex) / 2;
      const ly = curved ? (sy + 2 * cy + ey) / 4 : (sy + ey) / 2;
      return { ti, cls, marker, p, lx, ly: ly - 4, label: wrap(t.label, labelW - 12, 11.5, 2), refs: t.refs, built: t.built };
    });
    return { W, H, nw, nh, pos, edges, names, unbuilt, final: new Set(d.final) };
  });
  const mk = (id: string, color: string) => (
    <marker id={id} viewBox="0 0 10 10" refX={9} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
      <path d="M0 0 L10 5 L0 10 z" style={{ fill: color }} />
    </marker>
  );
  return (
    <figure class="m-0">
      <svg class="walk-diag" width={layout().W} height={layout().H} viewBox={`0 0 ${layout().W} ${layout().H}`} role="img" aria-label="Status diagram">
        <defs>
          {mk("st-a", "var(--color-mu)")}
          {mk("st-g", "var(--color-addt)")}
          {mk("st-m", "var(--color-deviation)")}
        </defs>
        <For each={layout().edges}>
          {(e) => {
            const w = Math.max(...e.label.map((l) => textW(l, 11.5))) + 12;
            const h = e.label.length * 13 + (e.built ? 4 : 17);
            return (
              <g class={e.cls} tabIndex={e.refs.length ? 0 : undefined} {...(e.refs.length ? props.link(`st${e.ti}`, e.refs) : {})}>
                <path class="hit" d={e.p} />
                <path class="l" d={e.p} marker-end={e.marker} />
                <rect class="lab-bg" x={e.lx - w / 2} y={e.ly - h / 2 - 2} width={w} height={h} rx={7} />
                <For each={e.label}>
                  {(l, i) => (
                    <text class="lab" text-anchor="middle" x={e.lx} y={e.ly - h / 2 + 9 + i() * 13}>
                      {l}
                    </text>
                  )}
                </For>
                <Show when={!e.built}>
                  <text class="mut" text-anchor="middle" x={e.lx} y={e.ly + h / 2 - 5}>not built</text>
                </Show>
              </g>
            );
          }}
        </For>
        <For each={layout().names}>
          {(n) => {
            const [x, y] = layout().pos.get(n)!;
            return (
              <g class="st-node" classList={{ final: layout().final.has(n), missing: layout().unbuilt.has(n) }}>
                <rect x={x - layout().nw / 2} y={y - layout().nh / 2} width={layout().nw} height={layout().nh} rx={layout().nh / 2} />
                <text text-anchor="middle" x={x} y={y + 4.5}>{n}</text>
              </g>
            );
          }}
        </For>
      </svg>
      <figcaption class="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-mu">
        <span class="inline-flex items-center gap-1.5"><i class="inline-block w-5 border-t-[1.5px] border-mu" />status change</span>
        <span class="inline-flex items-center gap-1.5"><i class="inline-block w-5 border-t-[2.5px] border-addt" />moves money</span>
        <span class="inline-flex items-center gap-1.5"><i class="inline-block w-5 border-t-[1.5px] border-dashed border-deviation" />expected, not built</span>
        <span>Dark outline: final</span>
      </figcaption>
    </figure>
  );
}

/** `a → b` as a before and an after; anything else as written. */
function Cell(props: { text: string; first: boolean }) {
  const parts = () => props.text.split(/\s*→\s*/);
  return (
    <Show when={!props.first && parts().length === 2} fallback={<>{props.text}</>}>
      <span class="whitespace-nowrap">
        <span class="text-mu">{parts()[0]}</span> → <b class="font-semibold">{parts()[1]}</b>
      </span>
    </Show>
  );
}

function Example(props: { d: ExampleTable; link: Link }) {
  return (
    <figure class="m-0">
      <table class="w-full border-collapse text-[13.5px] tabular-nums">
        <thead>
          <tr>
            <For each={props.d.columns}>{(c) => <th class="border-b border-ln px-2.5 pt-1 pb-2 text-left text-[11px] font-semibold tracking-[.05em] whitespace-nowrap text-mu uppercase">{c}</th>}</For>
          </tr>
        </thead>
        <tbody>
          <For each={props.d.rows}>
            {(r, i) => (
              <tr
                tabIndex={r.refs.length ? 0 : undefined}
                class="border-b border-ln last:border-0"
                classList={{ "cursor-pointer hover:bg-pkbg data-[on]:bg-pkbg": r.refs.length > 0 }}
                {...(r.refs.length ? props.link(`ex${i()}`, r.refs) : {})}
              >
                <For each={r.cells}>
                  {(c, ci) => (
                    <td class="px-2.5 py-2 align-top" classList={{ "font-medium min-w-[160px]": ci() === 0, "font-mono text-[12.5px]": ci() > 0 && /\d/.test(c) }}>
                      <Cell text={c} first={ci() === 0} />
                    </td>
                  )}
                </For>
              </tr>
            )}
          </For>
        </tbody>
      </table>
      <Show when={props.d.note}>
        <figcaption class="mt-3 max-w-[80ch] text-[12.5px] text-mu">{props.d.note}</figcaption>
      </Show>
    </figure>
  );
}

/** A table or column name as the diagram matches it: no quotes, no schema prefix, any case. */
const sqlName = (n: string) => n.replace(/["`[\]]/g, "").trim().toLowerCase().split(".").pop()!;
/** `table.column` → its matching key; the table is what's before the last dot. */
const colKey = (ref: string) => {
  const i = ref.lastIndexOf(".");
  return i < 0 ? sqlName(ref) : `${sqlName(ref.slice(0, i))}.${sqlName(ref.slice(i + 1))}`;
};

const CHANGE_TAG: Record<string, { label: string; cls: string } | undefined> = {
  added: { label: "new", cls: "bg-add text-addt" },
  changed: { label: "changed", cls: "bg-pkbg text-pkink" },
  removed: { label: "removed", cls: "bg-del text-delt" },
};

/**
 * The tables a step creates or changes, as cards: each column with its key, type and whether it
 * can be empty, what the PR did to it marked, and the indexes and triggers below. Foreign keys are
 * drawn as lines from the column to the one it points at, measured off the laid-out cards. The reader
 * can drag a card anywhere; how far they moved it is kept per diagram, and the lines follow.
 */
function Schema(props: { d: SchemaDiagram; link: Link; saveKey: string }) {
  let fig!: HTMLDivElement;
  const [lines, setLines] = createSignal<{ i: number; d: string; ex: number; ey: number }[]>([]);
  const [size, setSize] = createSignal({ w: 0, h: 0 });
  /** How far each card was dragged from where the page put it, by table name. */
  const [moved, setMoved] = createSignal<Record<string, [number, number]>>({});
  const [dragging, setDragging] = createSignal<string | null>(null);
  // One diagram component serves every step, so load the offsets again when the step changes.
  createEffect(on(() => props.saveKey, (k) => setMoved(loadJson(k, {}))));
  const offset = (name: string) => moved()[sqlName(name)] ?? [0, 0];
  const reset = () => {
    setMoved({});
    saveJson(props.saveKey, {});
  };
  /** A press that moves more than a few pixels drags the card; one that doesn't is still a click on what's under it. */
  const startDrag = (name: string, ev: PointerEvent) => {
    if (ev.button !== 0) return;
    const el = ev.currentTarget as HTMLElement;
    const key = sqlName(name);
    const [x0, y0] = offset(name);
    const cx = ev.clientX;
    const cy = ev.clientY;
    // Where the card would sit unmoved, so it can't be dragged past the diagram's top or left edge.
    const box = fig.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    const minX = box.left - (r.left - x0);
    const minY = box.top - (r.top - y0);
    let live = false;
    const move = (e: PointerEvent) => {
      const dx = e.clientX - cx;
      const dy = e.clientY - cy;
      if (!live) {
        if (e.pointerId !== ev.pointerId || Math.hypot(dx, dy) < 5) return;
        live = true;
        el.setPointerCapture(e.pointerId);
        setDragging(key);
      }
      setMoved((m) => ({ ...m, [key]: [Math.round(Math.max(minX, x0 + dx)), Math.round(Math.max(minY, y0 + dy))] }));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      if (!live) return;
      setDragging(null);
      saveJson(props.saveKey, moved());
      // The release ends a drag, not a click on the row under it.
      const eat = (c: MouseEvent) => c.stopPropagation();
      window.addEventListener("click", eat, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", eat, { capture: true }), 0);
    };
    // On the window: until the card captures the pointer, a quick first move may already be off it.
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };
  const target = (ref: string) => {
    const key = colKey(ref);
    return fig.querySelector<HTMLElement>(`[data-col="${CSS.escape(key)}"]`) ?? fig.querySelector<HTMLElement>(`[data-table="${CSS.escape(key.split(".")[0]!)}"] > :first-child`);
  };
  const measure = () => {
    if (!fig) return;
    const box = fig.getBoundingClientRect();
    // Big enough for every card where it is now, moved ones included.
    const cards = [...fig.querySelectorAll<HTMLElement>("[data-table]")].map((c) => c.getBoundingClientRect());
    setSize({
      w: Math.max(fig.clientWidth, ...cards.map((c) => c.right - box.left + 48)),
      h: Math.max(0, ...cards.map((c) => c.bottom - box.top + 8)),
    });
    const out: { i: number; d: string; ex: number; ey: number }[] = [];
    props.d.relations.forEach((r, i) => {
      const a = target(r.from);
      const b = target(r.to);
      if (!a || !b) return;
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      const ay = ra.top + ra.height / 2 - box.top;
      const by = rb.top + rb.height / 2 - box.top;
      let sx: number, ex: number, c1: number, c2: number;
      if (rb.left >= ra.right) [sx, ex, c1, c2] = [ra.right, rb.left, 1, -1];
      else if (rb.right <= ra.left) [sx, ex, c1, c2] = [ra.left, rb.right, -1, 1];
      else {
        // Same column of cards (or the same table): out of the right side and back in.
        const edge = Math.max(ra.right, rb.right);
        [sx, ex, c1, c2] = [ra.right, rb.right, 1, 1];
        const bulge = edge + 36 - box.left;
        out.push({ i, d: `M${sx - box.left} ${ay} C ${bulge} ${ay}, ${bulge} ${by}, ${ex - box.left + 6} ${by}`, ex: ex - box.left, ey: by });
        return;
      }
      const s = sx - box.left;
      const e = ex - box.left;
      const pull = Math.max(30, Math.abs(e - s) / 2);
      out.push({ i, d: `M${s} ${ay} C ${s + c1 * pull} ${ay}, ${e + c2 * pull} ${by}, ${e - c2 * 6} ${by}`, ex: e, ey: by });
    });
    setLines(out);
  };
  onMount(() => {
    const ro = new ResizeObserver(() => measure());
    ro.observe(fig);
    onCleanup(() => ro.disconnect());
  });
  createEffect(on(() => props.d, () => requestAnimationFrame(measure)));
  createEffect(on(moved, () => measure(), { defer: true }));
  /** Whether a relation's column is a real foreign key, rather than an id kept without one. */
  const isFk = (ref: string) => props.d.tables.some((t) => t.columns.some((c) => c.key === "fk" && `${sqlName(t.name)}.${sqlName(c.name)}` === colKey(ref)));
  const fkTo = (table: string, col: string) => props.d.relations.find((r) => colKey(r.from) === `${sqlName(table)}.${sqlName(col)}`);
  return (
    <figure class="relative m-0">
      <Show when={Object.keys(moved()).length}>
        <button class="absolute -top-2 right-0 z-10 inline-flex items-center gap-1 rounded-full bg-hov px-2.5 py-1 text-[11.5px] font-semibold text-mu hover:text-tx" title="Put the tables back where they started" onClick={reset}>
          <Icon name="restart_alt" class="text-[14px]" />
          Reset layout
        </button>
      </Show>
      <div ref={fig} class="relative flex flex-wrap items-start gap-x-20 gap-y-8 pr-10 pb-2" classList={{ "cursor-grabbing": !!dragging() }} style={{ "min-height": `${size().h}px` }}>
        <svg class="walk-diag pointer-events-none absolute top-0 left-0" width={size().w} height={size().h} aria-hidden="true">
          <defs>
            <marker id="sc-a" viewBox="0 0 10 10" refX={9} refY={5} markerWidth={7} markerHeight={7} orient="auto-start-reverse">
              <path d="M0 0 L10 5 L0 10 z" style={{ fill: "var(--color-mu)" }} />
            </marker>
          </defs>
          <For each={lines()}>
            {(l) => {
              const r = props.d.relations[l.i]!;
              return (
                <g class="sc-rel" classList={{ soft: !isFk(r.from) }} style={{ "pointer-events": "auto" }} tabIndex={r.refs.length ? 0 : undefined} {...(r.refs.length ? props.link(`rel${l.i}`, r.refs) : {})}>
                  <title>{`${r.from} → ${r.to}${r.note ? ` (${r.note})` : ""}`}</title>
                  <path class="hit" d={l.d} />
                  <path class="l" d={l.d} marker-end="url(#sc-a)" />
                </g>
              );
            }}
          </For>
        </svg>
        <For each={props.d.tables}>
          {(t, ti) => (
            <div
              data-table={sqlName(t.name)}
              class="relative w-[300px] max-w-full cursor-grab overflow-hidden rounded-xl bg-code text-[13px] shadow-[inset_0_0_0_1px_var(--color-ln)] select-none"
              classList={{ "opacity-60": t.change === "removed", "z-10 shadow-[inset_0_0_0_1px_var(--color-ln),0_6px_18px_rgb(0_0_0/.3)]": dragging() === sqlName(t.name) }}
              style={{ transform: `translate(${offset(t.name)[0]}px, ${offset(t.name)[1]}px)` }}
              onPointerDown={(ev) => startDrag(t.name, ev)}
            >
              <div
                class="flex touch-none items-center gap-2 border-b border-ln bg-(--side-solid) px-3 py-2"
                classList={{ "cursor-pointer hover:bg-pkbg data-[on]:bg-pkbg": t.refs.length > 0 }}
                tabIndex={t.refs.length ? 0 : undefined}
                {...(t.refs.length ? props.link(`tb${ti()}`, t.refs) : {})}
              >
                <Icon name="table" class="text-[15px] text-mu" />
                <b class="min-w-0 truncate font-mono font-semibold" classList={{ "line-through": t.change === "removed" }}>{t.name}</b>
                <Show when={CHANGE_TAG[t.change]}>{(c) => <span class={`ml-auto shrink-0 rounded-full px-2 text-[11px] leading-5 font-semibold ${c().cls}`}>{c().label}</span>}</Show>
              </div>
              <For each={t.columns}>
                {(c, ci) => {
                  const fk = () => (c.key === "fk" ? fkTo(t.name, c.name) : undefined);
                  return (
                    <div
                      data-col={`${sqlName(t.name)}.${sqlName(c.name)}`}
                      class="relative grid grid-cols-[18px_minmax(0,1fr)_auto] items-baseline gap-x-2 px-3 py-[5px]"
                      classList={{
                        // In a new table every column is new; the card's tag says so once.
                        "bg-add": c.change === "added" && t.change !== "added",
                        "bg-del": c.change === "removed",
                        "before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-pk before:content-['']": c.change === "changed",
                        "cursor-pointer hover:bg-pkbg data-[on]:bg-pkbg": c.refs.length > 0,
                      }}
                      tabIndex={c.refs.length ? 0 : undefined}
                      {...(c.refs.length ? props.link(`c${ti()}.${ci()}`, c.refs) : {})}
                    >
                      <span class="self-center text-[14px] text-mu" title={c.key === "pk" ? "Primary key" : c.key === "fk" ? "Foreign key" : c.key === "unique" ? "Unique" : undefined}>
                        <Switch>
                          <Match when={c.key === "pk"}><Icon name="key" class="text-pkink" /></Match>
                          <Match when={c.key === "fk"}><Icon name="link" /></Match>
                          <Match when={c.key === "unique"}><Icon name="fingerprint" /></Match>
                        </Switch>
                      </span>
                      <span class="min-w-0 font-mono" classList={{ "line-through text-mu": c.change === "removed", "font-semibold": c.key === "pk" }}>
                        {c.name}
                        <Show when={c.nullable}><span class="text-mu">?</span></Show>
                      </span>
                      <span class="font-mono text-[12px] text-mu">{c.type}</span>
                      <Show when={fk() || c.note}>
                        <span class="col-start-2 col-end-4 text-[11.5px] leading-snug text-mu">
                          <Show when={fk()}>{(r) => <span class="font-mono">→ {r().to}{r().note ? ` · ${r().note}` : ""}</span>}</Show>
                          <Show when={fk() && c.note}> · </Show>
                          {c.note}
                        </span>
                      </Show>
                    </div>
                  );
                }}
              </For>
              <Show when={t.rules.length}>
                <div class="border-t border-ln py-1">
                  <For each={t.rules}>
                    {(r, ri) => (
                      <div
                        class="flex items-baseline gap-2 px-3 py-[3px] text-[12px] text-mu"
                        classList={{ "cursor-pointer hover:bg-pkbg hover:text-tx data-[on]:bg-pkbg data-[on]:text-tx": r.refs.length > 0 }}
                        tabIndex={r.refs.length ? 0 : undefined}
                        {...(r.refs.length ? props.link(`r${ti()}.${ri()}`, r.refs) : {})}
                      >
                        <Icon name="bolt" class="shrink-0 self-center text-[13px]" />
                        <span class="min-w-0">{rich(r.text)}</span>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          )}
        </For>
      </div>
      <figcaption class="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-mu">
        <span class="inline-flex items-center gap-1"><Icon name="key" class="text-[14px] text-pkink" />primary key</span>
        <span class="inline-flex items-center gap-1"><Icon name="link" class="text-[14px]" />foreign key</span>
        <span class="inline-flex items-center gap-1"><Icon name="fingerprint" class="text-[14px]" />unique</span>
        <span class="inline-flex items-center gap-1"><Icon name="bolt" class="text-[14px]" />index, constraint or trigger</span>
        <span class="inline-flex items-center gap-1.5"><i class="inline-block w-5 border-t-[1.5px] border-dashed border-mu" />refers to, no foreign key</span>
        <span><span class="font-mono">?</span> can be empty</span>
        <span class="inline-flex items-center gap-1.5"><i class="inline-block size-3 rounded-sm bg-add" />new</span>
        <span class="inline-flex items-center gap-1.5"><i class="inline-block h-3 w-[3px] bg-pk" />changed</span>
        <span class="inline-flex items-center gap-1.5"><i class="inline-block size-3 rounded-sm bg-del" />removed</span>
      </figcaption>
    </figure>
  );
}

/* ---------- the code ---------- */

interface Block {
  file: string;
  start: number;
  end: number;
  /** ctx: a line around the cited ones, shown dimmed so a lone line reads in its statement. */
  rows: { line: DiffLine; ctx: boolean }[];
  /** The cited ranges whose extra lines the block's top and bottom "more" buttons grow. */
  upKey: string;
  downKey: string;
  canUp: boolean;
  canDown: boolean;
}

/** Lines of the diff shown, dimmed, above and below each block. */
const CONTEXT = 3;
/** Lines one "more" click adds. */
const MORE = 10;

/** Extra lines asked for around one cited range, keyed `file:start`. */
type More = Record<string, { up: number; down: number }>;

/**
 * The file as one run of rows: the diff's lines with the unchanged lines between, before and after
 * its hunks filled in from the head file, so a block can grow past its hunk. Without the file text,
 * the diff's lines as they are, hunk headers and all.
 */
function withFile(lines: DiffLine[], text: string[] | null): DiffLine[] {
  if (!text) return lines;
  const out: DiffLine[] = [];
  let next = 1;
  let delta = 0;
  const fill = (upto: number) => {
    for (; next < upto && next <= text.length; next++) out.push({ kind: "ctx", oldNo: next - delta, newNo: next, text: text[next - 1]! });
  };
  for (const l of lines) {
    if (l.kind === "hunk") {
      const m = l.text.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      if (m) {
        delta = Number(m[2]) - Number(m[1]);
        fill(Number(m[2]));
      }
      continue;
    }
    if (l.newNo !== null) next = l.newNo + 1;
    if (l.kind === "ctx" && l.oldNo !== null && l.newNo !== null) delta = l.newNo - l.oldNo;
    out.push(l);
  }
  fill(text.length + 1);
  return out;
}

/**
 * The step's lines as diff rows: each file's ranges merged when close (so their context can't
 * overlap), with the removed lines between them kept and a few lines of context either side,
 * plus whatever more was asked for; never past a hunk the file text hasn't filled in. Blocks
 * grown into each other become one.
 */
function blocksFor(step: StepDraft, lines: (file: string) => { rows: DiffLine[]; whole: boolean }, more: More): Block[] {
  const byFile = new Map<string, LineRef[]>();
  for (const r of step.refs) byFile.set(r.file, [...(byFile.get(r.file) ?? []), r]);
  const out: Block[] = [];
  for (const [file, refs] of byFile) {
    const merged: { start: number; end: number }[] = [];
    for (const r of [...refs].sort((a, b) => a.start - b.start)) {
      const last = merged.at(-1);
      if (last && r.start <= last.end + 2 * CONTEXT + 1) last.end = Math.max(last.end, r.end);
      else merged.push({ start: r.start, end: r.end });
    }
    const { rows: all, whole } = lines(file);
    const spans: { start: number; end: number; lo: number; hi: number; cited: [number, number][]; upKey: string; downKey: string }[] = [];
    for (const m of merged) {
      const from = all.findIndex((l) => l.newNo !== null && l.newNo >= m.start);
      let to = -1;
      all.forEach((l, i) => {
        if (l.newNo !== null && l.newNo <= m.end) to = i;
      });
      if (from < 0 || to < from) continue;
      const key = `${file}:${m.start}`;
      const extra = more[key] ?? { up: 0, down: 0 };
      let lo = from;
      for (let n = 0; n < CONTEXT + extra.up && lo > 0 && all[lo - 1]!.kind !== "hunk"; ) if (all[--lo]!.newNo !== null) n++;
      let hi = to;
      for (let n = 0; n < CONTEXT + extra.down && hi < all.length - 1 && all[hi + 1]!.kind !== "hunk"; ) if (all[++hi]!.newNo !== null) n++;
      const last = spans.at(-1);
      if (last && lo <= last.hi + 1) {
        last.end = m.end;
        last.hi = Math.max(last.hi, hi);
        last.cited.push([from, to]);
        last.downKey = key;
      } else spans.push({ ...m, lo, hi, cited: [[from, to]], upKey: key, downKey: key });
    }
    for (const sp of spans) {
      const rows = all.slice(sp.lo, sp.hi + 1).map((line, i) => ({ line, ctx: !sp.cited.some(([a, b]) => sp.lo + i >= a && sp.lo + i <= b) }));
      const firstNew = all.slice(sp.lo).find((l) => l.newNo !== null)?.newNo ?? 1;
      out.push({
        file,
        start: sp.start,
        end: sp.end,
        rows: rows.filter((r) => r.line.kind !== "hunk"),
        upKey: sp.upKey,
        downKey: sp.downKey,
        // Unchanged lines above or below that the head file (fetched on the first click) can show.
        canUp: whole ? sp.lo > 0 : firstNew > 1,
        canDown: !whole || sp.hi < all.length - 1,
      });
    }
  }
  return out;
}

/** Head files fetched to grow blocks, keyed `head:file`: their lines, or null when there's none to fetch. */
const [texts, setTexts] = createSignal<Record<string, string[] | null | "loading">>({});

async function loadText(head: string, file: string) {
  const key = `${head}:${file}`;
  if (key in texts()) return;
  setTexts((t) => ({ ...t, [key]: "loading" }));
  let lines: string[] | null = null;
  try {
    const res = await fetch(`/api/file?path=${encodeURIComponent(file)}`);
    if (res.ok) {
      const body = (await res.json()) as { head: string; text: string };
      lines = body.text.split("\n");
      if (lines.at(-1) === "") lines.pop();
    }
  } catch {
    // Offline: the block grows only inside its hunk.
  }
  setTexts((t) => ({ ...t, [key]: lines }));
}

function CodePane(props: { step: StepDraft; lit: Lit }) {
  const s = useStore();
  let pane!: HTMLElement;
  const [more, setMore] = createSignal<More>({});
  createEffect(on(() => props.step, () => setMore({})));
  const text = (file: string) => {
    const t = texts()[`${s.pr()?.headRefOid}:${file}`];
    return Array.isArray(t) ? t : null;
  };
  const blocks = createMemo(() =>
    blocksFor(
      props.step,
      (f) => {
        const t = text(f);
        return { rows: withFile(s.files().find((x) => x.file === f)?.lines ?? [], t), whole: t !== null || texts()[`${s.pr()?.headRefOid}:${f}`] === null };
      },
      more(),
    ),
  );
  const grow = (b: Block, dir: "up" | "down") => {
    const head = s.pr()?.headRefOid;
    if (head) void loadText(head, b.file);
    const key = dir === "up" ? b.upKey : b.downKey;
    setMore((m) => {
      const cur = m[key] ?? { up: 0, down: 0 };
      return { ...m, [key]: { ...cur, [dir]: cur[dir] + MORE } };
    });
  };
  const count = () => blocks().reduce((n, b) => n + b.rows.filter((r) => !r.ctx).length, 0);
  // The diff's own lines, so lines filled in from the head file can be told apart.
  const inDiff = createMemo(() => {
    const m = new Map<string, Set<DiffLine>>();
    for (const f of s.files()) m.set(f.file, new Set(f.lines));
    return (file: string) => m.get(file) ?? new Set<DiffLine>();
  });
  /** Flags, CodeRabbit comments, drafts and the comment box on one line, in the Review margin's order. */
  const notesAt = (file: string, side: Side, line: number): Note[] => {
    const f = s.fileByName(file);
    const out: Note[] = [];
    for (const fl of f?.flags ?? []) if (fl.placed && side === "new" && fl.line === line) out.push({ kind: "flag", flag: fl });
    for (const c of f?.rabbit ?? []) if (c.placed && c.side === side && c.line === line) out.push({ kind: "rabbit", comment: c });
    const c = s.composer();
    for (const d of s.draftsByFile().get(file) ?? []) if (d.status === "active" && d.side === side && d.line === line && c?.editingId !== d.id) out.push({ kind: "draft", draft: d });
    if (c && c.file === file && c.side === side && c.line === line) out.push({ kind: "composer" });
    return out;
  };
  const shownKeys = createMemo(() => {
    const keys = new Set<string>();
    for (const b of blocks())
      for (const { line } of b.rows) {
        const a = inDiff()(b.file).has(line) ? anchorOf(line) : null;
        if (a) keys.add(anchorKey(b.file, a.side, a.line));
      }
    return keys;
  });
  const shown = (at: { file: string; side: Side; line: number }) => shownKeys().has(anchorKey(at.file, at.side, at.line));
  /** Open notes on this step's files that sit on no line it shows: whole-file and off-diff CodeRabbit comments, and outdated drafts. */
  const elsewhere = createMemo<Note[]>(() => {
    const out: Note[] = [];
    for (const file of new Set(props.step.refs.map((r) => r.file))) {
      const f = s.fileByName(file);
      for (const c of f?.rabbit ?? []) if (!c.placed && !s.rabbitDone(c)) out.push({ kind: "rabbit", comment: c });
      for (const d of s.draftsByFile().get(file) ?? []) if (d.status !== "active") out.push({ kind: "draft", draft: d });
    }
    return out;
  });
  const isLit = (file: string, n: number | null) => n !== null && props.lit.refs.some((r) => r.file === file && n >= r.start && n <= r.end);
  // A new step starts at the top of its code. Before the pin below, so it can't undo that scroll.
  createEffect(on(() => props.step, () => pane && (pane.scrollTop = 0)));
  // A pinned view element, or a cited line, scrolls its first line into view.
  createEffect(
    on(
      () => props.lit.pin,
      (pin) => {
        const r = pin ? props.lit.refs[0] : null;
        if (!r) return;
        const row = pane.querySelector<HTMLElement>(`[data-line="${CSS.escape(`${r.file}:${r.start}`)}"]`);
        if (!row) return;
        const smooth = !matchMedia("(prefers-reduced-motion: reduce)").matches;
        if (pane.scrollHeight > pane.clientHeight + 1 && getComputedStyle(pane).overflowY !== "visible") {
          pane.scrollTo({ top: row.offsetTop - pane.clientHeight / 3, behavior: smooth ? "smooth" : "auto" });
        } else row.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
      },
    ),
  );
  return (
    <section ref={pane} class="relative min-h-0 min-w-0 border-ln max-xl:border-t xl:overflow-y-auto xl:border-l" aria-label="Code">
      <div class="sticky top-0 z-10 flex min-h-[46px] items-center gap-2 border-b border-ln bg-code px-4 text-xs text-mu">
        <span class="font-semibold tracking-[.05em] uppercase">Code</span>
        <span>{count()} lines</span>
      </div>
      {/* A comment box opened on a line this step doesn't show (a reply to a whole-file CodeRabbit comment, say). */}
      <Show when={s.composer() && !shown(s.composer()!) ? s.composer() : null}>
        <InlineNote note={{ kind: "composer" }} />
      </Show>
      <Show when={elsewhere().length}>
        <div class="mx-3 mt-3 overflow-hidden rounded-xl shadow-[inset_0_0_0_1px_var(--color-ln)]">
          <div class="border-b border-ln bg-(--side-solid) px-3.5 py-2 text-xs text-mu">On these files, not on a line shown here</div>
          <For each={elsewhere()}>{(n) => <InlineNote note={n} />}</For>
        </div>
      </Show>
      <For each={blocks()} fallback={<p class="m-4 text-sm text-mu">This step's lines aren't in the diff any more.</p>}>
        {(b) => {
          const comment = commentPrefix(b.file);
          const dir = b.file.slice(0, b.file.lastIndexOf("/") + 1);
          return (
            <div class="mx-3 mt-3 overflow-hidden rounded-xl shadow-[inset_0_0_0_1px_var(--color-ln)]">
              <div class="flex items-center gap-2 border-b border-ln bg-(--side-solid) px-3.5 py-2 font-mono text-[12.5px] text-mu">
                <span class="min-w-0 truncate">
                  {dir}
                  <b class="font-semibold text-tx">{base(b.file)}</b>
                </span>
                <span class="ml-auto shrink-0 text-xs">{b.start === b.end ? b.start : `${b.start}–${b.end}`}</span>
              </div>
              <Show when={b.canUp}>
                <MoreButton dir="up" file={b.file} onClick={() => grow(b, "up")} />
              </Show>
              <div class="overflow-x-auto py-1 font-mono text-[13px] leading-6 text-codetx">
                <For each={b.rows}>
                  {({ line: l, ctx }) => {
                    // Only lines in the diff take a comment: GitHub refuses one on a line filled in from the file.
                    const a = inDiff()(b.file).has(l) ? anchorOf(l) : null;
                    const notes = () => (a ? notesAt(b.file, a.side, a.line) : []);
                    return (
                      <>
                        <div
                          class="group relative flex w-max min-w-full"
                          classList={{ "bg-add": l.kind === "add", "bg-del": l.kind === "del", "walk-lit": isLit(b.file, l.newNo), "opacity-50": ctx && !isLit(b.file, l.newNo) && !notes().length }}
                          data-line={l.newNo !== null ? `${b.file}:${l.newNo}` : undefined}
                        >
                          <span class="w-[52px] shrink-0 pr-2.5 text-right text-mu select-none">{l.newNo ?? l.oldNo}</span>
                          <span class="w-[18px] shrink-0 text-center select-none" classList={{ "text-addt": l.kind === "add", "text-delt": l.kind === "del" }}>
                            {l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}
                          </span>
                          <code class="selectable pr-10 whitespace-pre" innerHTML={highlight(l.text, comment)} />
                          <Show when={a}>
                            {(at) => (
                              <span class="sticky right-2 my-0.5 ml-auto hidden shrink-0 gap-1.5 pl-1.5 group-hover:flex">
                                <button
                                  class="grid size-5 place-items-center rounded-full bg-tx text-[13px] text-bg shadow-[0_1px_3px_rgb(0_0_0/.18)]"
                                  title="Ask about this line"
                                  aria-label={`Ask about line ${at().line}`}
                                  onClick={() => s.askAbout({ kind: "lines", file: b.file, side: at().side, start: at().line, end: at().line, text: l.text })}
                                >
                                  <Icon name="forum" />
                                </button>
                                <button
                                  class="grid size-5 place-items-center rounded-full bg-pk text-[15px] text-ink shadow-[0_1px_3px_rgb(0_0_0/.18)]"
                                  title="Comment on this line"
                                  aria-label={`Comment on line ${at().line}`}
                                  onClick={() => s.openComposer({ file: b.file, side: at().side, line: at().line, lineText: l.text, editingId: null, replyTo: null })}
                                >
                                  <Icon name="add" />
                                </button>
                              </span>
                            )}
                          </Show>
                        </div>
                        <For each={notes()}>{(n) => <InlineNote note={n} />}</For>
                      </>
                    );
                  }}
                </For>
              </div>
              <Show when={b.canDown}>
                <MoreButton dir="down" file={b.file} onClick={() => grow(b, "down")} />
              </Show>
            </div>
          );
        }}
      </For>
      {/* Room below the last block, so it can scroll up to eye level instead of sitting on the window's bottom edge. */}
      <div class="h-[50vh]" aria-hidden="true" />
    </section>
  );
}

type Note = { kind: "flag"; flag: FlagItem } | { kind: "rabbit"; comment: RabbitItem } | { kind: "draft"; draft: Draft } | { kind: "composer" };

/** A note under its line, as wide as the pane however far the code scrolls sideways. */
function InlineNote(props: { note: Note }) {
  const n = props.note;
  return (
    <div class="sticky left-0 border-y border-ln bg-bg py-2.5 pr-4 pl-[34px] font-sans text-sm leading-normal text-tx [&+&]:border-t-0">
      {n.kind === "flag" ? <FlagNote flag={n.flag} /> : n.kind === "rabbit" ? <RabbitNote comment={n.comment} /> : n.kind === "draft" ? <DraftNote draft={n.draft} /> : <ComposerNote />}
    </div>
  );
}

/** Grows a block by MORE lines at one end, past its hunk once the head file is fetched. */
function MoreButton(props: { dir: "up" | "down"; file: string; onClick: () => void }) {
  const s = useStore();
  const loading = () => texts()[`${s.pr()?.headRefOid}:${props.file}`] === "loading";
  return (
    <button
      class="flex w-full items-center gap-1.5 border-ln bg-(--side-solid) px-3.5 py-1 text-left text-xs text-mu hover:bg-hov hover:text-tx disabled:opacity-60"
      classList={{ "border-b": props.dir === "up", "border-t": props.dir === "down" }}
      disabled={loading()}
      onClick={() => props.onClick()}
    >
      <Icon name={loading() ? "progress_activity" : props.dir === "up" ? "keyboard_arrow_up" : "keyboard_arrow_down"} class={`text-[16px] ${loading() ? "spin" : ""}`} />
      {MORE} more lines {props.dir === "up" ? "above" : "below"}
    </button>
  );
}

/** The way in from the diff: the same PR, read as steps. */
export function WalkthroughButton() {
  const s = useStore();
  return (
    <button
      class="inline-flex shrink-0 items-center gap-1.5 rounded-full py-1.5 pr-3 pl-2.5 text-sm font-semibold shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov"
      title="Read this PR as a walkthrough: steps with pseudocode and diagrams beside the code"
      onClick={() => s.go("walkthrough")}
    >
      <Icon name="route" class="text-[17px] text-pkink" />
      Walkthrough
    </button>
  );
}
