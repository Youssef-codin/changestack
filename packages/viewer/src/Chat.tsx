import type { ChatScope, ChatTurn } from "@changestack/schema";
import { marked, type Token, type Tokens } from "marked";
import { type Accessor, createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, Show } from "solid-js";
import { Icon } from "./icons";
import { openMenu } from "./Menu";
import type { ReviewFile } from "./model";
import { type Store, useStore } from "./store";
import { Spinner } from "./ui";

/** Width of the chat column on wide screens. */
export const CHAT_W = 420;

/** A `path:LINE` or `path:START-END` the answer cites, resolved against the PR's files. */
interface Cite {
  raw: string;
  path: string;
  start: number;
  end: number;
  /** The PR file it names, when it's one: then it can jump into the diff. */
  file: ReviewFile | undefined;
}

const CITE = /^([\w@~.\/-]+\.[\w-]+|[\w@~.\/-]*\/[\w.-]+):(\d+)(?:-(\d+))?$/;

/** A cited path to the PR file it means: exact, else the one whose path ends with it (`app.go` → `cmd/app.go`). */
function resolveCite(s: Store, raw: string): Cite | null {
  const m = raw.match(CITE);
  if (!m) return null;
  const path = m[1]!.replace(/^\.?\//, "");
  const files = s.files();
  const file = files.find((f) => f.file === path) ?? files.filter((f) => f.file.endsWith(`/${path}`)).at(0);
  const start = Number(m[2]);
  return { raw, path, start, end: m[3] ? Math.max(start, Number(m[3])) : start, file };
}

const scopeLabel = (sc: ChatScope) =>
  sc.kind === "pr" ? "whole PR"
  : sc.kind === "file" ? sc.file.split("/").pop()!
  : `${sc.file.split("/").pop()} · ${sc.start === sc.end ? `line ${sc.start}` : `lines ${sc.start}–${sc.end}`}`;

/** Questions for a line selection, as in the design's ask-from-lines popover. */
const LINE_QUESTIONS = ["Why was this written?", "What calls this?", "Is it tested?"];

/**
 * Ask about this PR: a chat answered by the CLI with read access to the repo at the head.
 * Replaces the context margin while open (store.setChatOpen).
 */
export function ChatPanel() {
  const s = useStore();
  let list!: HTMLDivElement;
  let box!: HTMLTextAreaElement;
  const turns = () => s.chatThread()?.turns ?? [];
  const head = () => s.pr()?.headRefOid.slice(0, 7) ?? "";

  // Follow a new question and its tool steps, unless the reader scrolled up. Once the answer
  // starts streaming the view stays put, so it can be read from the top as it arrives.
  let pinned = true;
  const onScroll = () => (pinned = list.scrollHeight - list.scrollTop - list.clientHeight < 40);
  createEffect(
    on(
      () => {
        const last = turns().at(-1);
        return [turns().length, last?.answer ? -1 : last?.steps.length];
      },
      () => queueMicrotask(() => pinned && list && (list.scrollTop = list.scrollHeight)),
    ),
  );
  createEffect(
    on(s.chatFocus, () => queueMicrotask(() => box?.focus({ preventScroll: true })), { defer: true }),
  );

  const send = async () => {
    pinned = true;
    await s.ask(s.chatText());
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      void send();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      s.setChatOpen(false);
    }
  };
  const scopeMenu = (e: MouseEvent) => {
    const cur = s.current();
    const sc = s.chatScope();
    openMenu(e, [
      { label: "Whole PR", icon: "merge", onSelect: () => s.setChatScope({ kind: "pr" }) },
      ...(cur ? [{ label: `This file: ${cur.split("/").pop()}`, icon: "description" as const, onSelect: () => s.setChatScope({ kind: "file", file: cur }) }] : []),
      ...(sc.kind === "lines" ? [{ label: `Selected lines: ${scopeLabel(sc)}`, icon: "edit_note" as const, onSelect: () => s.setChatScope(sc) }] : []),
    ]);
  };

  return (
    <aside
      aria-label="Ask about this PR"
      class="slide-in flex min-h-0 flex-col border-l border-ln bg-bg max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:w-[min(100vw,440px)] max-lg:shadow-2xl"
    >
      <div class="flex h-[54px] shrink-0 items-center gap-2 border-b border-ln px-4">
        <Icon name="forum" class="text-[18px] text-pkink" />
        <span class="font-semibold">Ask</span>
        <span class="text-xs text-mu">about PR #{s.pr()?.number}</span>
        <span class="flex-1" />
        <button
          class="grid size-8 place-items-center rounded-full text-[18px] text-mu hover:bg-hov hover:text-tx disabled:opacity-40"
          title="New thread"
          aria-label="New thread"
          disabled={!turns().length}
          onClick={() => void s.newThread()}
        >
          <Icon name="add" />
        </button>
        <button class="grid size-8 place-items-center rounded-full text-[18px] text-mu hover:bg-hov hover:text-tx" title="Close (?)" aria-label="Close chat" onClick={() => s.setChatOpen(false)}>
          <Icon name="close" />
        </button>
      </div>

      <div ref={list} onScroll={onScroll} class="scroll-quiet min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <Show when={turns().length} fallback={<EmptyChat head={head()} />}>
          <p class="m-0 mb-4 text-xs text-mu">
            Reads the diff, the classification, the agent's session and the repo at <code class="font-mono">{head()}</code>.
          </p>
          <div class="flex flex-col gap-5">
            <For each={turns()}>{(t) => <Turn turn={t} />}</For>
          </div>
        </Show>
      </div>

      <form
        class="flex shrink-0 flex-col gap-2 border-t border-ln px-4 pt-3 pb-3.5"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-xs text-mu">About</span>
          <button type="button" class="inline-flex max-w-full items-center gap-0.5 rounded-full bg-pkbg py-0.5 pr-1.5 pl-2 font-mono text-[11px] text-pkink" title="What the question is about" onClick={scopeMenu}>
            <span class="truncate">{scopeLabel(s.chatScope())}</span>
            <Icon name="keyboard_arrow_down" class="text-[14px]" />
          </button>
          <Show when={s.chatScope().kind === "lines"}>
            <button
              type="button"
              class="-ml-1 inline-flex size-5 items-center justify-center rounded-full text-pkink hover:bg-pkbg"
              title="Clear the selected lines (Esc)"
              aria-label="Clear the selected lines"
              onClick={() => s.clearLines()}
            >
              <Icon name="close" class="text-[14px]" />
            </button>
          </Show>
          <Show when={s.chatScope().kind === "lines"}>
            <For each={LINE_QUESTIONS}>
              {(q) => (
                <button
                  type="button"
                  class="rounded-full px-2 py-0.5 text-[11px] text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov disabled:opacity-50"
                  disabled={s.answering() || s.offline()}
                  onClick={() => void s.ask(q)}
                >
                  {q}
                </button>
              )}
            </For>
          </Show>
        </div>
        <label for="ask-box" class="sr-only">
          Question
        </label>
        <div class="flex items-end gap-2">
          <textarea
            id="ask-box"
            ref={box}
            rows={2}
            class="block min-h-[44px] flex-1 resize-none rounded-xl border border-tline bg-sf px-3 py-2 text-sm leading-[1.4] text-tx outline-none placeholder:text-mu focus:border-pk"
            placeholder="Ask about this change…"
            value={s.chatText()}
            onInput={(e) => s.setChatText(e.currentTarget.value)}
            onKeyDown={onKeyDown}
          />
          <Show
            when={!s.answering()}
            fallback={
              <button type="button" class="grid size-11 shrink-0 place-items-center rounded-full bg-tx text-[20px] text-bg" title="Stop answering" aria-label="Stop answering" onClick={() => void s.stopAnswer()}>
                <Icon name="close" />
              </button>
            }
          >
            <button type="submit" class="grid size-11 shrink-0 place-items-center rounded-full bg-pk text-[20px] text-ink disabled:opacity-50" title="Send (Enter)" aria-label="Send" disabled={!s.chatText().trim() || s.offline()}>
              <Icon name="north" />
            </button>
          </Show>
        </div>
        <span class="flex flex-wrap items-center gap-x-1 text-[11px] text-mu">
          Asking
          <button
            type="button"
            class="inline-flex items-center rounded-full py-px pr-1 pl-1.5 font-mono text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov"
            title="Model to answer with"
            aria-label={`Model: ${s.chatModel()}. Change`}
            onClick={(e) =>
              openMenu(
                e,
                (s.chat()?.models ?? ["haiku", "sonnet", "opus"]).map((m) => ({
                  label: m === s.chat()?.model ? `${m} (default)` : m,
                  icon: m === s.chatModel() ? ("check" as const) : undefined,
                  onSelect: () => s.setChatModel(m),
                })),
              )
            }
          >
            {s.chatModel()}
            <Icon name="keyboard_arrow_down" class="text-[13px]" />
          </button>
          <span class="basis-full">Each answer is a model call on your usage. Chat never posts to GitHub.</span>
        </span>
      </form>
    </aside>
  );
}

/** Before the first question: what it reads, and a few questions this PR suggests. */
function EmptyChat(props: { head: string }) {
  const s = useStore();
  const suggestions = createMemo(() => {
    const a = s.review()?.annotation;
    const out: string[] = [];
    const feature = a?.features[0]?.name;
    if (feature) out.push(`How does ${feature.toLowerCase()} work, end to end?`);
    const core = a?.sections.find((x) => x.tier === "core" && x.symbol);
    if (core) out.push(`Why did the agent write ${core.symbol} in ${core.file.split("/").pop()} this way?`);
    const risky = a?.flags.find((f) => f.kind === "risky" && f.file);
    if (risky) out.push(`${risky.note.replace(/\.$/, "")}: what guards it?`);
    const untested = a?.flags.find((f) => f.kind === "untested" && f.file);
    if (untested && out.length < 3) out.push(`Is ${untested.file!.split("/").pop()} covered by any test?`);
    if (out.length < 3) out.push("What could break for existing callers?");
    return out.slice(0, 3);
  });
  return (
    <div class="flex flex-col gap-3.5 pt-3">
      <h2 class="m-0 text-lg font-semibold">Ask anything about this change</h2>
      <p class="m-0 leading-normal text-mu">
        Answers come from the diff, the classification, the agent's Claude Code session and the repo at <code class="font-mono">{props.head}</code>, and cite the lines they rely
        on.
      </p>
      <span class="mt-2 text-xs font-semibold tracking-[.07em] text-mu uppercase">Suggested for this PR</span>
      <div class="flex flex-col gap-2">
        <For each={suggestions()}>
          {(q) => (
            <button
              class="min-h-11 rounded-xl bg-code px-3.5 py-2.5 text-left leading-snug shadow-[inset_0_0_0_1px_var(--color-ln)] hover:shadow-[inset_0_0_0_1px_var(--color-mu)] disabled:opacity-50"
              disabled={s.offline()}
              onClick={() => void s.ask(q, { kind: "pr" })}
            >
              {q}
            </button>
          )}
        </For>
      </div>
      <span class="mt-1 text-xs leading-normal text-mu">
        Threads are kept per PR on this machine, next to your drafts. Select lines in the diff and press <Kbd>a</Kbd> to ask about just those.
      </span>
    </div>
  );
}

/**
 * Reveal streamed text at a reading pace, word by word, instead of in the bursts it arrives in.
 * The pace rises with the backlog so a long answer that lands at once still finishes in a few
 * seconds. Text that's already complete when first shown (an old turn) appears whole.
 */
function smoothText(target: Accessor<string>, live: Accessor<boolean>): Accessor<string> {
  let pos = live() ? 0 : target().length;
  const [shown, setShown] = createSignal(target().slice(0, pos));
  let raf = 0;
  let last = 0;
  const tick = (now: number) => {
    const full = target();
    if (!full.startsWith(shown())) {
      // The answer restarted (a new message after tool calls).
      pos = 0;
      setShown("");
    }
    const dt = last ? Math.min(now - last, 100) : 16;
    last = now;
    pos = Math.min(full.length, pos + ((60 + (full.length - pos) * 0.4) * dt) / 1000);
    // End on a word boundary so half-words and half-open markdown don't flicker.
    let end = Math.floor(pos);
    if (end < full.length) {
      const sp = full.slice(end).search(/\s/);
      end = sp < 0 ? (live() ? shown().length : full.length) : end + sp;
    }
    if (end !== shown().length) setShown(full.slice(0, end));
    if (shown().length < full.length || live()) raf = requestAnimationFrame(tick);
    else raf = last = 0;
  };
  createEffect(
    on([target, live], () => {
      if (!raf) raf = requestAnimationFrame(tick);
    }),
  );
  onCleanup(() => cancelAnimationFrame(raf));
  return shown;
}

function Turn(props: { turn: ChatTurn }) {
  const s = useStore();
  const t = () => props.turn;
  const answer = smoothText(() => t().answer, () => t().state === "answering");
  /** Done, and the reveal has caught up: only then the chips and actions below the answer. */
  const settled = () => t().state === "done" && answer().length >= t().answer.length;
  const cites = createMemo(() => {
    const seen = new Set<string>();
    const out: Cite[] = [];
    for (const m of t().answer.matchAll(/`([^`\n]+)`/g)) {
      const c = resolveCite(s, m[1]!);
      if (c && !seen.has(c.raw)) {
        seen.add(c.raw);
        out.push(c);
      }
    }
    return out;
  });
  /** The first cited line that's in the diff, where the answer can become a draft comment. */
  const draftAt = createMemo(() => {
    for (const c of cites()) {
      const line = c.file?.lines.find((l) => l.kind !== "del" && l.kind !== "hunk" && l.newNo === c.start);
      if (c.file && line) return { file: c.file, line };
    }
    return null;
  });
  return (
    <div class="flex flex-col gap-2.5">
      <div class="flex max-w-[88%] flex-col items-end gap-1.5 self-end">
        <Show when={t().scope.kind !== "pr"}>
          <span class="rounded-full bg-pkbg px-2 py-px font-mono text-[11px] text-pkink">{scopeLabel(t().scope)}</span>
        </Show>
        <p class="selectable m-0 rounded-[14px_14px_4px_14px] bg-hov px-3 py-2 leading-snug whitespace-pre-wrap">{t().question}</p>
      </div>

      <Show when={t().state === "answering" || (t().state === "error" && t().steps.length > 1)}>
        <div class="flex flex-col gap-1 text-[13px] text-mu">
          <For each={t().steps}>
            {(st) => (
              <span class="flex min-w-0 items-center gap-1.5" classList={{ "text-tx": !st.done }}>
                <Show when={st.done} fallback={<Spinner class="shrink-0 text-[14px] text-pk" />}>
                  <Icon name="check" class="shrink-0 text-[14px]" />
                </Show>
                <span class="shrink-0">{stepVerb(st.tool, st.done)}</span>
                <code class="truncate font-mono text-xs" title={st.target}>
                  {st.target}
                </code>
              </span>
            )}
          </For>
          <Show when={t().state === "answering" && !answer() && t().steps.every((st) => st.done)}>
            <span class="flex items-center gap-1.5 text-tx">
              <Spinner class="shrink-0 text-[14px] text-pk" />
              Thinking…
            </span>
          </Show>
        </div>
      </Show>

      <Show when={answer()}>
        <Answer text={answer()} />
      </Show>

      <Show when={t().state === "error"}>
        <div class="flex flex-wrap items-center gap-2 text-[13px]">
          <Icon name="error" class="text-[16px] text-risky" />
          <span class="min-w-0 flex-1 text-mu">{t().error}</span>
          <button class="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov disabled:opacity-50" disabled={s.answering()} onClick={() => void s.ask(t().question, t().scope)}>
            <Icon name="refresh" class="text-[14px]" />
            Ask again
          </button>
        </div>
      </Show>

      <Show when={settled()}>
        <Show when={t().model}>
          <span class="font-mono text-[11px] text-mu">{t().model}</span>
        </Show>
        <Show when={cites().length}>
          <div class="flex flex-wrap gap-1.5">
            <For each={cites()}>{(c) => <CiteChip cite={c} />}</For>
          </div>
        </Show>
        <Show when={draftAt()}>
          {(at) => {
            const where = () => `${at().file.name}:${at().line.newNo}`;
            return (
              <button
                class="inline-flex min-h-8 items-center gap-1.5 self-start rounded-full px-3 text-[13px] shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov"
                title="Open a draft comment on that line with this answer in it, to edit before saving"
                onClick={() => {
                  s.go("review", { file: at().file.file, side: "new", line: at().line.newNo });
                  s.openComposer({ file: at().file.file, side: "new", line: at().line.newNo!, lineText: at().line.text, editingId: null, replyTo: null }, t().answer);
                }}
              >
                <Icon name="edit_note" class="text-[16px]" />
                Draft as comment on {where()}
              </button>
            );
          }}
        </Show>
      </Show>
    </div>
  );
}

const stepVerb = (tool: string, done: boolean) =>
  tool === "Read" ? (done ? "Read" : "Reading")
  : tool === "Grep" ? (done ? "Searched for" : "Searching for")
  : tool === "Glob" ? (done ? "Listed" : "Listing")
  : tool === "Prepare" ? (done ? "Unpacked" : "Unpacking")
  : tool;

/** A cited line: jumps into the diff when it names a PR file, plain code otherwise. */
function CiteChip(props: { cite: Cite }) {
  const s = useStore();
  const c = props.cite;
  const label = () => `${c.path.split("/").pop()}:${c.start}${c.end !== c.start ? `-${c.end}` : ""}`;
  return (
    <Show
      when={c.file}
      fallback={
        <code class="rounded-full px-2.5 py-0.5 font-mono text-xs text-mu shadow-[inset_0_0_0_1px_var(--color-ln)]" title={`${c.raw} (not changed in this PR)`}>
          {label()}
        </code>
      }
    >
      <button
        class="rounded-full px-2.5 py-0.5 font-mono text-xs text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov hover:shadow-[inset_0_0_0_1px_var(--color-mu)]"
        title={`Jump to ${c.file!.file}:${c.start}`}
        onClick={() => s.go("review", { file: c.file!.file, side: "new", line: c.start })}
      >
        {label()}
      </button>
    </Show>
  );
}

/**
 * The answer's markdown, lexed by marked and rendered from its tokens as Solid elements: text
 * nodes only, never innerHTML. Top-level blocks are keyed by their source, so while an answer
 * streams only the block still growing re-renders; the ones above it keep their DOM.
 */
function Answer(props: { text: string }) {
  const blocks = createMemo(() => marked.lexer(props.text).filter((t) => t.type !== "space").map((t) => t.raw));
  return (
    <div class="selectable flex min-w-0 flex-col gap-2 leading-[1.55]">
      <For each={blocks()}>{(raw) => <MdBlocks tokens={marked.lexer(raw)} />}</For>
    </div>
  );
}

function MdBlocks(props: { tokens: Token[] }) {
  return <For each={props.tokens}>{(t) => <MdBlock token={t} />}</For>;
}

function MdBlock(props: { token: Token }) {
  const t = props.token as Tokens.Generic;
  switch (t.type) {
    case "paragraph":
      return <p class="m-0">{inline(t.tokens)}</p>;
    case "heading":
      return <p class="m-0 font-semibold">{inline(t.tokens)}</p>;
    case "code":
      return <pre class="m-0 overflow-x-auto rounded-lg bg-code px-3 py-2 font-mono text-xs leading-5 shadow-[inset_0_0_0_1px_var(--color-ln)]">{t.text}</pre>;
    case "blockquote":
      return (
        <div class="flex flex-col gap-2 border-l-2 border-ln pl-3 text-mu">
          <MdBlocks tokens={t.tokens ?? []} />
        </div>
      );
    case "list": {
      const list = t as Tokens.List;
      const start = typeof list.start === "number" ? list.start : 1;
      return (
        <div class="flex flex-col gap-1">
          <For each={list.items}>
            {(item, i) => (
              <div class="flex gap-2 pl-1">
                <span class="shrink-0 text-mu tabular-nums">{list.ordered ? `${start + i()}.` : "•"}</span>
                <div class="flex min-w-0 flex-col gap-1">
                  <For each={item.tokens}>{(c) => (c.type === "text" ? <span>{inline((c as Tokens.Text).tokens ?? [c])}</span> : <MdBlock token={c} />)}</For>
                </div>
              </div>
            )}
          </For>
        </div>
      );
    }
    case "table": {
      const table = t as Tokens.Table;
      return (
        <div class="overflow-x-auto">
          <table class="border-collapse text-[13px]">
            <thead>
              <tr>
                <For each={table.header}>{(c) => <th class="border-b border-ln px-2 py-1 text-left font-semibold">{inline(c.tokens)}</th>}</For>
              </tr>
            </thead>
            <tbody>
              <For each={table.rows}>
                {(row) => (
                  <tr>
                    <For each={row}>{(c) => <td class="border-b border-ln px-2 py-1 align-top">{inline(c.tokens)}</td>}</For>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </div>
      );
    }
    case "hr":
      return <hr class="m-0 border-ln" />;
    case "space":
      return null;
    default:
      return <p class="m-0 whitespace-pre-wrap">{t.text ?? t.raw}</p>;
  }
}

/** Inline tokens to elements. Code spans that cite a PR line become links into the diff. */
function inline(tokens: Token[] | undefined): JSX.Element {
  return <For each={tokens ?? []}>{(t) => <MdInline token={t} />}</For>;
}

function MdInline(props: { token: Token }) {
  const s = useStore();
  const t = props.token as Tokens.Generic;
  switch (t.type) {
    case "strong":
      return <b class="font-semibold">{inline(t.tokens)}</b>;
    case "em":
      return <em>{inline(t.tokens)}</em>;
    case "del":
      return <s>{inline(t.tokens)}</s>;
    case "br":
      return <br />;
    case "codespan": {
      const c = resolveCite(s, t.text);
      return c?.file ? (
        <button class="rounded bg-pkbg px-1 font-mono text-[0.88em] text-pkink hover:underline" title={`Jump to ${c.file.file}:${c.start}`} onClick={() => s.go("review", { file: c.file!.file, side: "new", line: c.start })}>
          {t.text}
        </button>
      ) : (
        <code class="rounded bg-hov px-1 font-mono text-[0.88em]">{t.text}</code>
      );
    }
    case "link":
      return /^https?:\/\//i.test(t.href) ? (
        <a class="text-pkink underline" href={t.href} target="_blank" rel="noopener noreferrer">
          {inline(t.tokens)}
        </a>
      ) : (
        <span>{inline(t.tokens)}</span>
      );
    case "text":
      return t.tokens ? inline(t.tokens) : <>{t.text}</>;
    default:
      return <>{t.text ?? t.raw}</>;
  }
}

function Kbd(props: { children: string }) {
  return <kbd class="rounded-md bg-hov px-1.5 py-px font-mono text-[11px] font-medium text-tx">{props.children}</kbd>;
}

/** The Ask button for the top bar; `?` does the same. */
export function AskButton() {
  const s = useStore();
  return (
    <button
      class="inline-flex shrink-0 items-center gap-1.5 rounded-full py-1.5 pr-2 pl-3 text-sm font-semibold"
      classList={{ "bg-pkbg text-pkink": s.chatOpen(), "text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov": !s.chatOpen() }}
      aria-pressed={s.chatOpen()}
      title="Ask about this PR (?)"
      onClick={() => {
        if (s.chatOpen()) return s.setChatOpen(false);
        if (s.screen() === "briefing") s.go("review");
        s.askAbout(s.chatScope());
      }}
    >
      <Icon name="forum" class="text-[17px]" />
      Ask
      <kbd class="rounded border border-current px-1 font-mono text-[11px] leading-4 font-medium opacity-80">?</kbd>
    </button>
  );
}

/** The diff lines the text selection spans, when it starts and ends in one file and side. */
export function selectedLines(): { file: string; side: "old" | "new"; start: number; end: number } | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return null;
  const lineOf = (n: Node | null) => (n instanceof Element ? n : n?.parentElement)?.closest<HTMLElement>("[id^='L:']") ?? null;
  const parse = (el: HTMLElement | null) => {
    const m = el?.id.match(/^L:(.*):(old|new):(\d+)$/);
    return m ? { file: m[1]!, side: m[2] as "old" | "new", line: Number(m[3]) } : null;
  };
  const a = parse(lineOf(sel.anchorNode));
  const b = parse(lineOf(sel.focusNode));
  if (!a || !b || a.file !== b.file || a.side !== b.side) return null;
  return { file: a.file, side: a.side, start: Math.min(a.line, b.line), end: Math.max(a.line, b.line) };
}

/**
 * The lines to ask about from the diff: the text selection when it spans diff lines of one
 * file and side, else the line under the pointer. Null when neither points at a line.
 */
export function linesToAsk(s: Store): ChatScope | null {
  let a = selectedLines();
  if (!a) {
    const key = s.hoverLine();
    if (!key) return null;
    const [file, side, line] = key.split("\0");
    a = { file: file!, side: side as "old" | "new", start: Number(line), end: Number(line) };
  }
  const file = s.fileByName(a.file);
  if (!file) return null;
  const { start, end } = a;
  const no = (l: ReviewFile["lines"][number]) => (a!.side === "old" ? (l.kind === "del" ? l.oldNo : null) : l.kind !== "del" ? l.newNo : null);
  const text = file.lines.filter((l) => l.kind !== "hunk" && (no(l) ?? 0) >= start && (no(l) ?? 0) <= end).map((l) => l.text).join("\n");
  return { kind: "lines", file: file.file, side: a.side, start, end, text: text.slice(0, 20_000) };
}
