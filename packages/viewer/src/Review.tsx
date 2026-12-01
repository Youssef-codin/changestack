import type { Draft } from "@changestack/schema";
import { createEffect, createMemo, createSignal, For, type JSX, on, onCleanup, onMount, Show, untrack } from "solid-js";
import { WalkthroughButton } from "./Walkthrough";
import { AskButton, CHAT_W, ChatPanel, linesToAsk, selectedLines } from "./Chat";
import { type DiffLine } from "./diff";
import { type DisplayRow, displayRows, outermost } from "./folds";
import { anchorOf } from "./drafts";
import NumberFlow, { define } from "number-flow";

define("number-flow", NumberFlow);
import { commentPrefix, highlight } from "./highlight";
import { type OutlineItem, outlineOf } from "./outline";
import { DefPeek, defClick, defHover, defLeave } from "./GoToDef";
import { Icon } from "./icons";
import { COLLAPSED_BY_DEFAULT, FLAG_ICON, type FlagItem, featureGroups, flagColor, type Group, LINE_H, OTHER, RABBIT_ICON, type RabbitItem, type ReviewFile, rabbitColor, rowIndex, tierGroups } from "./model";
import { Prose } from "./prose";
import { openMenu } from "./Menu";
import { LINE_CAP, type Store, useStore } from "./store";
import { FileName, FlagIcon, GroupSwitch, plural, TierBadge, TierTag, TopBar, VerdictChip } from "./ui";

/** Height of the sticky tool row over the diff. */
const TOOLS_H = 54;
const NOTES_W = 320;
const RAIL_W = 300;
const MARKERS_W = 56;
/** Jumps farther than this many screens skip ahead and glide only the last stretch. */
const SKIP_SCREENS = 1.5;

/**
 * Review, "Margin" layout (docs/design/review-layouts.html#margin): files, flags and drafts
 * on the left; the diff on paper; notes in a margin beside the code, lined up with their
 * line, so the code is never split.
 */
export function Review() {
  const s = useStore();
  let scroller!: HTMLElement;

  // What the diff column lists: files in reading order, and By feature, a heading before each feature's files.
  const entries = createMemo<(ReviewFile | Group)[]>(() => {
    if (s.groupBy() === "tier" || !s.tiered()) return s.order();
    const out: (ReviewFile | Group)[] = [];
    const seen = new Set<string>();
    for (const g of featureGroups(s.model())) {
      const fresh = g.files.filter((f) => !seen.has(f.file));
      if (!fresh.length) continue;
      out.push(g, ...fresh);
      for (const f of fresh) seen.add(f.file);
    }
    return out;
  });

  // Track the file at the top of the diff: whichever file crosses a thin band just under the
  // tool row. An observer instead of measuring on every scroll frame, which forced layout.
  const atTop = new Set<string>();
  let io: IntersectionObserver | undefined;
  // Runs during a jump's glide too, so the file counter ticks past each file on the way.
  const pickCurrent = () => {
    const first = s.order().find((f) => atTop.has(f.file));
    if (first) s.setCurrent(first.file);
  };
  // Files whose own header is on screen: the tool row leaves out what that header already shows.
  const [headsShown, setHeadsShown] = createSignal<ReadonlySet<string>>(new Set());
  let headIo: IntersectionObserver | undefined;
  // Headers come and go as their files near the screen (see FileBlock), so each registers here.
  const heads = new Set<HTMLElement>();
  const watchHead = (el: HTMLElement) => {
    heads.add(el);
    headIo?.observe(el);
    onCleanup(() => {
      heads.delete(el);
      headIo?.unobserve(el);
      const file = el.dataset.head!;
      if (headsShown().has(file)) {
        const next = new Set(headsShown());
        next.delete(file);
        setHeadsShown(next);
      }
    });
  };
  const observeAll = () => {
    if (!io || !headIo) return;
    io.disconnect();
    headIo.disconnect();
    atTop.clear();
    setHeadsShown(new Set<string>());
    for (const el of scroller.querySelectorAll<HTMLElement>("section[data-file]")) io.observe(el);
    for (const el of heads) headIo.observe(el);
  };
  onMount(() => {
    io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const file = (e.target as HTMLElement).dataset.file!;
          e.isIntersecting ? atTop.add(file) : atTop.delete(file);
        }
        pickCurrent();
      },
      { root: scroller, rootMargin: `-${TOOLS_H + 1}px 0px -80% 0px` },
    );
    headIo = new IntersectionObserver(
      (entries) => {
        const next = new Set(headsShown());
        for (const e of entries) {
          const file = (e.target as HTMLElement).dataset.head!;
          e.isIntersecting ? next.add(file) : next.delete(file);
        }
        setHeadsShown(next);
      },
      { root: scroller, rootMargin: `-${TOOLS_H}px 0px 0px 0px` },
    );
    observeAll();
    if (!s.jump()) s.setCurrent(s.order()[0]?.file ?? null);
  });
  onCleanup(() => {
    io?.disconnect();
    headIo?.disconnect();
  });
  createEffect(on(entries, () => queueMicrotask(observeAll), { defer: true }));

  // Jumps use the browser's own smooth scroll: it runs on the compositor, so it stays smooth
  // while the main thread lays out files coming into view (a scroll driven from JS every frame
  // stuttered whenever it was busy). A new press mid-glide re-aims it and keeps its speed.
  // Far jumps first skip to a little over a screen away, so the files in between are never
  // laid out and painted. Off-screen files skip layout (content-visibility), so their heights
  // are guesses until they render: when a glide ends, measure again and correct if needed.
  let settleTimer = 0;
  let passes = 0;
  let waits = 0;
  /** A smooth scroll is in flight. Presses then re-aim it; an instant skip would cancel it, and fast presses kept restarting it. */
  let gliding = false;
  const destination = (j: NonNullable<ReturnType<typeof s.jump>>) => {
    const lineEl = j.line != null ? document.getElementById(`L:${j.file}:${j.side ?? "new"}:${j.line}`) : null;
    const el = lineEl ?? document.getElementById(`F:${j.file}`);
    if (!el) return null;
    const want = lineEl ? offsetIn(lineEl, scroller) - scroller.clientHeight / 2 + LINE_H / 2 : offsetIn(el, scroller) - TOOLS_H;
    return Math.max(0, Math.min(want, scroller.scrollHeight - scroller.clientHeight));
  };
  const land = (j: NonNullable<ReturnType<typeof s.jump>>) => {
    gliding = false;
    clearTimeout(settleTimer);
    scroller.removeEventListener("scrollend", onEnd);
    if (s.jump() !== j) return;
    s.setJump(null);
    s.setCurrent(j.file);
    if (j.line != null) flash(s.litKey(j.file, j.side ?? "new", j.line));
  };
  /** Glide toward the pending jump (or land when there). */
  const glide = () => {
    const j = s.jump();
    if (!j) return;
    const want = destination(j);
    if (want === null) {
      // Not rendered yet (just unfolded or uncapped): wait a few frames.
      if (++waits > 12) return land(j);
      return void requestAnimationFrame(glide);
    }
    const left = want - scroller.scrollTop;
    if (Math.abs(left) <= 2 || passes >= 4) {
      if (Math.abs(left) > 2) scroller.scrollTop = want;
      return land(j);
    }
    passes++;
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) {
      scroller.scrollTop = want;
      return void requestAnimationFrame(glide);
    }
    const skip = scroller.clientHeight * SKIP_SCREENS;
    if (!gliding && Math.abs(left) > skip) scroller.scrollTop = want - Math.sign(left) * skip;
    gliding = true;
    scroller.addEventListener("scrollend", onEnd);
    clearTimeout(settleTimer);
    // If the browser never reports the end, check anyway.
    settleTimer = window.setTimeout(onEnd, 1500);
    scroller.scrollTo({ top: want, behavior: "smooth" });
  };
  function onEnd() {
    gliding = false;
    scroller.removeEventListener("scrollend", onEnd);
    clearTimeout(settleTimer);
    requestAnimationFrame(glide);
  }
  onCleanup(() => {
    clearTimeout(settleTimer);
    scroller.removeEventListener("scrollend", onEnd);
  });
  // Scrolling by hand mid-glide takes over: the jump ends where it is.
  const takeOver = () => {
    const j = s.jump();
    if (!j) return;
    gliding = false;
    clearTimeout(settleTimer);
    scroller.removeEventListener("scrollend", onEnd);
    s.setJump(null);
    s.setCurrent(j.file);
  };
  onMount(() => {
    for (const ev of ["wheel", "touchstart", "pointerdown"] as const) scroller.addEventListener(ev, takeOver, { passive: true });
    onCleanup(() => {
      for (const ev of ["wheel", "touchstart", "pointerdown"] as const) scroller.removeEventListener(ev, takeOver);
    });
  });
  createEffect(
    on(s.jump, (j) => {
      if (!j) return;
      passes = 0;
      waits = 0;
      requestAnimationFrame(glide);
    }),
  );
  const flash = (key: string) => {
    s.setLit(key);
    setTimeout(() => s.lit() === key && s.setLit(null), 1200);
  };

  // ---------- keyboard ----------
  const step = (d: number) => {
    const files = s.order();
    const i = files.findIndex((f) => f.file === (s.jump()?.file ?? s.current()));
    const next = files[Math.max(0, Math.min(files.length - 1, i + d))];
    if (next) s.go("review", { file: next.file });
  };
  const nextFlag = (d: number) => {
    const order = s.order().map((f) => f.file);
    const flags = s.openFlags().filter((f) => f.file).sort((a, b) => order.indexOf(a.file!) - order.indexOf(b.file!) || (a.line ?? 0) - (b.line ?? 0));
    if (!flags.length) return;
    const cur = order.indexOf(s.current() ?? "");
    const after = d > 0 ? flags.find((f) => order.indexOf(f.file!) > cur) ?? flags[0] : [...flags].reverse().find((f) => order.indexOf(f.file!) < cur) ?? flags.at(-1);
    if (after) s.goFlag(after);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      if (s.drawer()) s.setDrawer(false);
      else if (s.composer()) s.setComposer(null);
      else if (s.selLines() || s.askedLines()) s.clearLines();
      else if (s.chatOpen()) s.setChatOpen(false);
      return;
    }
    if (e.target instanceof Element && e.target.closest("input, textarea, [contenteditable]")) return;
    if (e.metaKey || e.ctrlKey || e.altKey || s.drawer()) return;
    const cur = s.current();
    if (e.key === "j") step(1);
    else if (e.key === "k") step(-1);
    else if (e.key === "n") nextFlag(1);
    else if (e.key === "N") nextFlag(-1);
    else if (e.key === "r" && cur) s.toggleReviewed(cur);
    else if (e.key === "x" && cur) s.toggleCollapsed(cur);
    else if (e.key === "[") s.setRailOpen(!s.railOpen());
    else if (e.key === "]") s.setNotesOpen(!s.notesOpen());
    else if (e.key === "?") s.chatOpen() ? s.setChatOpen(false) : s.askAbout(s.chatScope());
    else if (e.key === "a") {
      const scope = linesToAsk(s);
      if (!scope) return;
      s.askAbout(scope);
    } else return;
    e.preventDefault();
  };
  window.addEventListener("keydown", onKey);
  onCleanup(() => window.removeEventListener("keydown", onKey));
  // Dragging across diff lines bands whole lines, as `a` would, instead of the browser's text highlight.
  const onSel = () => s.setSelLines(selectedLines());
  document.addEventListener("selectionchange", onSel);
  onCleanup(() => document.removeEventListener("selectionchange", onSel));
  createEffect(() => document.body.classList.toggle("line-select", !!s.selLines()));

  return (
    <div class="flex h-dvh flex-col">
      <DefPeek store={s} />
      <TopBar
        right={
          <>
            <VerdictChip />
            <ProgressRing />
            <WalkthroughButton />
            <AskButton />
          </>
        }
      />
      <div
        class="relative grid min-h-0 flex-1 transition-[grid-template-columns] duration-300 ease-[cubic-bezier(.2,.7,.2,1)] lg:grid-cols-[var(--rw)_minmax(0,1fr)_var(--cw)]"
        style={{ "--rw": s.railOpen() ? `${RAIL_W}px` : "0px", "--cw": s.chatOpen() ? `${CHAT_W}px` : "0px" }}
      >
        <PanelHandle
          side="left"
          open={s.railOpen()}
          onToggle={() => s.setRailOpen(!s.railOpen())}
          class="max-lg:hidden"
          style={{ top: `${TOOLS_H / 2 - 13}px`, left: s.railOpen() ? `${RAIL_W - 13}px` : "14px" }}
        />
        <Rail />
        <main
          ref={scroller}
          // Solid background: a striped one stays still under moving code, which forced Chrome to blend
          // a transparent code layer every frame. The stripe lives on the content wrapper below instead.
          class="relative min-w-0 overflow-x-hidden overflow-y-auto bg-code"
          style={{ "--nw": s.notesOpen() ? `${NOTES_W}px` : "0px", transition: "--nw .3s cubic-bezier(.2,.7,.2,1)" }}
        >
          <Tools headShown={(file) => headsShown().has(file)} />
          <div class="paper" style={{ "min-height": `calc(100% - ${TOOLS_H}px)` }}>
          <Show when={s.status()?.state === "idle" && !s.isEmpty()}>
            <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ln px-8 py-2 text-[13px]" role="status">
              <Icon name="layers" class="text-[16px] text-mu" />
              <span class="min-w-0 flex-1 text-mu">Showing the diff in GitHub order. Classify it to sort files into tiers and raise flags.</span>
              <button
                class="inline-flex items-center gap-1 rounded-full px-3 py-1 font-medium shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov disabled:opacity-50"
                disabled={s.starting() || s.offline()}
                onClick={() => {
                  // Keep the diff up while it runs; files reorder once it lands.
                  s.readWithoutTiers();
                  void s.classify();
                }}
              >
                <Icon name="neurology" class={`text-[14px] ${s.starting() ? "spin" : ""}`} />
                Classify
              </button>
            </div>
          </Show>
          <Show when={s.status()?.state === "classifying"}>
            <div class="flex items-center gap-2 border-b border-ln px-8 py-2 text-[13px] text-mu" role="status">
              <Icon name="progress_activity" class="spin text-[16px]" />
              Classifying with {(s.status() as { model: string }).model}. Showing the diff in GitHub order until it finishes.
            </div>
          </Show>
          <Show when={s.status()?.state === "error" && !s.isEmpty() && (s.status() as { message: string })}>
            {(st) => (
              <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-ln bg-risky/8 px-8 py-2 text-[13px]" role="alert">
                <Icon name="error" class="text-[16px] text-risky" />
                <span class="min-w-0 flex-1">
                  <b class="font-semibold">Couldn't classify.</b> <span class="text-mu">{st().message} Showing the diff in GitHub order.</span>
                </span>
                <button
                  class="inline-flex items-center gap-1 rounded-full px-3 py-1 font-medium shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov disabled:opacity-50"
                  disabled={s.starting() || s.offline()}
                  onClick={() => {
                    s.readWithoutTiers();
                    void s.classify();
                  }}
                >
                  <Icon name="refresh" class={`text-[14px] ${s.starting() ? "spin" : ""}`} />
                  Try again
                </button>
              </div>
            )}
          </Show>
          <For each={entries()} fallback={<EmptyDiff />}>
            {(e) => ("file" in e ? <FileBlock file={e} watchHead={watchHead} /> : <FeatureHead group={e} />)}
          </For>
          <Show when={s.order().length}>
            <EndOfDiff />
          </Show>
          </div>
        </main>
        <Show when={s.chatOpen()}>
          <ChatPanel />
        </Show>
      </div>
    </div>
  );
}

/**
 * Round handle on a side column's edge that collapses or opens it. Left: the file column.
 * Right: the notes margin (folds to markers). Shows a count badge while the notes are folded.
 */
function PanelHandle(props: {
  side: "left" | "right";
  open: boolean;
  onToggle: () => void;
  count?: number;
  /** Position follows an animating variable already, so don't also transition it. */
  follow?: boolean;
  class?: string;
  style?: JSX.CSSProperties;
}) {
  const what = () => (props.side === "left" ? "files" : "context");
  const label = () => `${props.open ? "Collapse" : "Show"} ${what()} (${props.side === "left" ? "[" : "]"})`;
  const icon = () =>
    props.side === "left" ? (props.open ? "left_panel_close" : "left_panel_open") : props.open ? "right_panel_close" : "right_panel_open";
  return (
    <button
      class={`absolute z-20 grid size-[26px] place-items-center rounded-full bg-code text-[16px] text-mu shadow-[inset_0_0_0_1px_var(--color-ln),0_1px_3px_rgb(0_0_0/.08)] duration-300 ease-[cubic-bezier(.2,.7,.2,1)] hover:text-tx hover:shadow-[inset_0_0_0_1px_var(--color-mu)] ${props.follow ? "transition-[color,box-shadow]" : "transition-[left,right,color,box-shadow]"} ${props.class ?? ""}`}
      style={props.style}
      title={label()}
      aria-label={label()}
      aria-expanded={props.open}
      onClick={props.onToggle}
    >
      <Icon name={icon()} />
      <Show when={!props.open && props.count}>
        <span class="appear absolute -top-[5px] -right-1.5 h-[15px] min-w-[15px] rounded-full bg-pk px-[3px] text-center font-mono text-[10px] leading-[15px] font-semibold text-ink">
          {props.count}
        </span>
      </Show>
    </button>
  );
}

/** By feature: what this run of files builds, before its first file. */
function FeatureHead(props: { group: Group }) {
  const s = useStore();
  const flags = () => props.group.files.reduce((n, f) => n + f.flags.filter((fl) => !s.resolved().has(fl.id)).length, 0);
  return (
    <div class="feature-head flex items-center gap-3 border-t border-ln pt-7 pr-7 pb-0 pl-4 first-of-type:border-t-0 sm:pl-8" style={{ "margin-right": "var(--nw)" }}>
      <span class="grid size-10 shrink-0 place-items-center rounded-full bg-pkbg text-[20px] text-pkink">
        <Icon name={props.group.name === OTHER ? "folder_open" : "category"} />
      </span>
      <div class="min-w-0">
        <b class="text-[17px] font-semibold">{props.group.name}</b>
        <p class="m-0 text-sm text-mu">
          {props.group.why ? `${props.group.why} ` : ""}
          {plural(props.group.files.length, "file")}
          {flags() ? `, ${plural(flags(), "open flag")}` : ""}.
        </p>
      </div>
    </div>
  );
}

/** Top offset of `el` inside the scroll container. */
function offsetIn(el: HTMLElement, container: HTMLElement): number {
  return el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
}

function ProgressRing() {
  const s = useStore();
  const total = () => s.files().length;
  const done = () => s.files().filter((f) => s.reviewed().has(f.file)).length;
  const c = 2 * Math.PI * 9;
  return (
    <span class="inline-flex items-center gap-[7px] text-[13px] whitespace-nowrap text-mu max-sm:hidden">
      <Show
        when={total() > 0 && done() === total()}
        fallback={
          <svg viewBox="0 0 24 24" class="size-[22px] -rotate-90" aria-hidden="true">
            <circle cx="12" cy="12" r="9" fill="none" stroke-width="3.5" class="stroke-ln" />
            <circle
              cx="12"
              cy="12"
              r="9"
              fill="none"
              stroke-width="3.5"
              stroke-linecap="round"
              class="stroke-pk transition-[stroke-dasharray] duration-500"
              stroke-dasharray={`${total() ? (c * done()) / total() : 0} ${c}`}
            />
          </svg>
        }
      >
        <span class="grid size-[22px] place-items-center rounded-full bg-pk text-[15px] text-ink" title="Every file reviewed">
          <Icon name="check" />
        </span>
      </Show>
      <span>
        <b class="font-semibold text-tx">{done()}</b> of {total()} reviewed
      </span>
    </span>
  );
}

// ---------------------------------------------------------------- left column

function Rail() {
  const s = useStore();
  const total = () => s.files().length;
  const done = () => s.files().filter((f) => s.reviewed().has(f.file)).length;
  const count = (files: ReviewFile[]) => `${files.filter((f) => s.reviewed().has(f.file)).length}/${files.length}`;
  return (
    <aside
      class="flex min-h-0 flex-col overflow-hidden bg-(--side) max-lg:hidden [&>*]:w-[300px] [&>*]:shrink-0"
      // Full-height edge: the handle sits on this line, as in the design.
      classList={{ "border-r border-ln": s.railOpen() }}
      aria-hidden={!s.railOpen()}
      inert={!s.railOpen()}
    >
      <nav class="scroll-quiet min-h-0 flex-1 overflow-auto pt-1.5 pr-3.5 pb-2.5 pl-[18px]" aria-label="Files">
        <Show when={s.tiered()} fallback={<div class="mt-3"><For each={s.files()}>{(f) => <FileRow file={f} />}</For></div>}>
        <Show
          when={s.groupBy() === "feature"}
          fallback={
            <For each={tierGroups(s.files())}>
              {(g) => (
                <Fold
                  open={!COLLAPSED_BY_DEFAULT.includes(g.tier)}
                  summary={<GroupHead icon={<TierBadge tier={g.tier} size="lg" />} label={g.tier} count={count(g.files)} actions={groupActions(s, () => g.files)} />}
                >
                  <div class="kids">
                    <For each={g.files}>{(f) => <FileRow file={f} />}</For>
                  </div>
                </Fold>
              )}
            </For>
          }
        >
          <For each={featureGroups(s.model())}>
            {(g) => (
              <Fold
                summary={
                  <GroupHead
                    icon={<Icon name={g.name === OTHER ? "folder_open" : "category"} class="text-[16px]" />}
                    label={g.name}
                    count={count(g.files)}
                    title={g.why ? `${g.why}\n${MARK_ALL_HINT}` : undefined}
                    actions={groupActions(s, () => g.files)}
                  />
                }
              >
                <div class="kids">
                  <For each={tierGroups(g.files)}>
                    {(t) => (
                      <details class="fold" open={!COLLAPSED_BY_DEFAULT.includes(t.tier)}>
                        <summary
                          class="flex cursor-pointer items-center gap-1.5 rounded-full py-1 pr-1 pl-0.5 text-xs font-semibold capitalize hover:bg-hov"
                          title={MARK_ALL_HINT}
                          {...groupActions(s, () => t.files)}
                        >
                          <Icon name="keyboard_arrow_down" class="chev -mr-[5px] -ml-1 text-[18px] text-mu" />
                          <TierBadge tier={t.tier} size="sm" />
                          {t.tier}
                          <em class="ml-auto font-mono text-[11px] font-medium text-mu not-italic">{count(t.files)}</em>
                        </summary>
                        <div class="kids">
                          <For each={t.files}>{(f) => <FileRow file={f} />}</For>
                        </div>
                      </details>
                    )}
                  </For>
                </div>
              </Fold>
            )}
          </For>
        </Show>
        </Show>
      </nav>

      <Show when={s.model().flags.length}>
        <div class="scroll-quiet max-h-[30vh] overflow-auto border-t border-ln pt-1 pr-3.5 pb-2.5 pl-[18px]">
          <Fold summary={<GroupHead icon={<Icon name="flag" class="text-[16px] text-tx" />} label="Flags" count={`${s.openFlags().length} open`} />}>
            <For each={s.model().flags}>{(f) => <FlagJump flag={f} />}</For>
          </Fold>
        </div>
      </Show>
      <Show when={s.model().rabbit.length}>
        <div class="scroll-quiet max-h-[22vh] overflow-auto border-t border-ln pt-1 pr-3.5 pb-2.5 pl-[18px]">
          <Fold summary={<GroupHead icon={<Icon name={RABBIT_ICON} class="text-[16px]" />} label="CodeRabbit" count={`${s.openRabbit().length} open`} />}>
            <For each={s.model().rabbit}>{(c) => <RabbitJump comment={c} />}</For>
          </Fold>
        </div>
      </Show>
      <Show when={s.drafts().length}>
        <div class="scroll-quiet fade-in max-h-[30vh] overflow-auto border-t border-ln pt-1 pr-3.5 pb-2.5 pl-[18px]">
          <Fold summary={<GroupHead icon={<Icon name="edit_note" class="text-[16px]" />} label="Your drafts" count={String(s.drafts().length)} />}>
            <For each={s.sortedDrafts()}>{(d) => <DraftJump draft={d} />}</For>
          </Fold>
        </div>
      </Show>

      <div class="flex flex-col gap-2.5 border-t border-ln pt-3 pr-3.5 pb-3.5 pl-[18px]">
        <div class="flex justify-between text-xs text-mu">
          <span>
            <b class="font-semibold text-tx">{done()}</b> of {plural(total(), "file")} reviewed
          </span>
          <span>{total() ? Math.round((done() / total()) * 100) : 0}%</span>
        </div>
        <div class="h-1.5 overflow-hidden rounded-[3px] bg-hov">
          <i class="block h-full bg-pk transition-[width] duration-500" style={{ width: `${total() ? (done() / total()) * 100 : 0}%` }} />
        </div>
        <GroupSwitch />
      </div>
    </aside>
  );
}

const MOD = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
const MARK_ALL_HINT = `${MOD}+click: mark every file here reviewed (again to unmark). Right-click for more.`;

/**
 * Handlers for a group header: a click with Ctrl or Cmd marks the group reviewed instead
 * of folding it; a right-click opens the group's menu. A plain click still folds.
 */
function groupActions(s: Store, files: () => ReviewFile[]) {
  const names = () => files().map((f) => f.file);
  return {
    onClick: (e: MouseEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      s.toggleReviewedAll(names());
    },
    onContextMenu: (e: MouseEvent) => {
      const list = names();
      const n = list.length;
      const allReviewed = list.every((f) => s.reviewed().has(f));
      const allFolded = list.every((f) => s.collapsed().has(f));
      openMenu(e, [
        {
          label: allReviewed ? `Unmark ${plural(n, "file")}` : `Mark ${plural(n, "file")} reviewed`,
          icon: allReviewed ? "radio_button_unchecked" : "check_circle",
          hint: `${MOD}+click`,
          onSelect: () => s.toggleReviewedAll(list),
        },
        {
          label: allFolded ? "Unfold these files" : "Fold these files",
          icon: allFolded ? "keyboard_arrow_down" : "keyboard_arrow_up",
          onSelect: () => s.setCollapsedAll(list, !allFolded),
        },
      ]);
    },
  };
}

/** A collapsible group in the file column. */
function Fold(props: { summary: JSX.Element; children: JSX.Element; open?: boolean }) {
  return (
    <details class="fold" open={props.open ?? true}>
      {props.summary}
      {props.children}
    </details>
  );
}

function GroupHead(props: {
  icon: JSX.Element;
  label: string;
  count: string;
  title?: string;
  actions?: { onClick: (e: MouseEvent) => void; onContextMenu: (e: MouseEvent) => void };
}) {
  return (
    <summary
      class="mt-4 mb-1 flex cursor-pointer items-center gap-2 text-xs font-semibold tracking-[.07em] text-mu uppercase hover:text-tx"
      title={props.title ?? (props.actions ? MARK_ALL_HINT : undefined)}
      onClick={(e) => props.actions?.onClick(e)}
      onContextMenu={(e) => props.actions?.onContextMenu(e)}
    >
      <Icon name="keyboard_arrow_down" class="chev -mr-[5px] -ml-1 text-[18px]" />
      {props.icon}
      <span class="min-w-0 truncate">{props.label}</span>
      <em class="ml-auto font-mono text-xs font-medium tracking-normal normal-case not-italic">{props.count}</em>
    </summary>
  );
}

function FileRow(props: { file: ReviewFile }) {
  const s = useStore();
  const f = props.file;
  const done = () => s.reviewed().has(f.file);
  const drafts = () => s.draftsByFile().get(f.file)?.length ?? 0;
  const rabbit = () => f.rabbit.filter((c) => !s.rabbitDone(c)).length;
  const kinds = () => {
    const seen = new Map<string, boolean>();
    for (const fl of f.flags) seen.set(fl.kind, (seen.get(fl.kind) ?? true) && s.resolved().has(fl.id));
    return [...seen];
  };
  let row!: HTMLDivElement;
  // Keep the file being read in view in the list, as the diff scrolls past it. Only the list
  // scrolls (scrollIntoView would move the diff too), and only as far as it takes.
  createEffect(
    on(
      () => s.isCurrent(f.file),
      (cur) => {
        const nav = row.closest("nav");
        if (!cur || !nav || !row.offsetParent) return;
        const r = row.getBoundingClientRect();
        const n = nav.getBoundingClientRect();
        const pad = 48;
        if (r.top < n.top + pad) nav.scrollBy({ top: r.top - n.top - pad, behavior: "smooth" });
        else if (r.bottom > n.bottom - pad) nav.scrollBy({ top: r.bottom - n.bottom + pad, behavior: "smooth" });
      },
      { defer: true },
    ),
  );
  return (
    <div
      ref={row}
      data-row={f.file}
      class="twig my-0.5 flex items-center gap-2 rounded-full py-1 pr-2 pl-1 transition-colors duration-200"
      classList={{ "bg-pkbg": s.isCurrent(f.file), "hover:bg-hov": !s.isCurrent(f.file) }}
    >
      <button
        class="grid size-4 shrink-0 place-items-center rounded-full text-[12px]"
        classList={{ "bg-tx text-bg": done(), "shadow-[inset_0_0_0_1.5px_var(--color-ln)] hover:shadow-[inset_0_0_0_1.5px_var(--color-mu)]": !done() }}
        title={done() ? "Reviewed. Click to unmark." : "Mark reviewed"}
        aria-pressed={done()}
        onClick={() => s.toggleReviewed(f.file)}
      >
        <Show when={done()}>
          <Icon name="check" class="appear" />
        </Show>
      </button>
      <button class="flex min-w-0 flex-1 items-center gap-1.5 text-left" title={f.file} onClick={() => s.go("review", { file: f.file })}>
        <FileName
          name={f.label}
          class={`font-mono text-[13px] font-medium ${s.isCurrent(f.file) ? "text-pkink" : done() ? "text-mu" : ""} ${f.status === "deleted" ? "line-through decoration-delt/70" : ""}`}
        />
        <Show when={f.status === "deleted"}>
          <Icon name="delete" class="shrink-0 text-[14px] text-delt" title="Deleted in this PR" />
        </Show>
        <Show when={s.changedSince().has(f.file) || s.newSince().has(f.file)}>
          <span class="shrink-0 rounded-full bg-pkbg px-1.5 text-[10px] leading-4 font-semibold text-pkink" title={s.changedSince().has(f.file) ? "Changed since you reviewed it" : "Added to the PR since your last review"}>
            {s.changedSince().has(f.file) ? "changed" : "new"}
          </span>
        </Show>
        <Show when={f.unclassified}>
          <span class="size-1.5 shrink-0 rounded-full bg-mu" title={f.unclassified!} />
        </Show>
      </button>
      <span class="flex shrink-0 items-center gap-[5px]">
        <Show when={drafts()}>
          <span class="inline-flex items-center gap-0.5 font-mono text-[11px] font-semibold text-mu" title={plural(drafts(), "draft")}>
            <Icon name="edit_note" class="text-[14px]" />
            {drafts()}
          </span>
        </Show>
        <Show when={rabbit()}>
          <span class="inline-flex items-center gap-0.5 font-mono text-[11px] font-semibold text-(--color-rabbit)" title={`${plural(rabbit(), "open CodeRabbit comment")}`}>
            <Icon name={RABBIT_ICON} class="text-[14px]" />
            {rabbit()}
          </span>
        </Show>
        <For each={kinds()}>{([k, res]) => <FlagIcon kind={k as FlagItem["kind"]} resolved={res} />}</For>
      </span>
    </div>
  );
}

function FlagJump(props: { flag: FlagItem }) {
  const s = useStore();
  const done = () => s.resolved().has(props.flag.id);
  const where = () => {
    const f = props.flag;
    if (!f.file) return "whole PR";
    return `${s.fileByName(f.file)?.label ?? f.file}${f.placed ? `:${f.line}` : ""}`;
  };
  return (
    <div class="group my-0.5 flex min-w-0 items-center gap-[9px] rounded-full py-1 pr-2 pl-1 hover:bg-hov" classList={{ "bg-pkbg": !!props.flag.file && s.isCurrent(props.flag.file) }}>
      <button class="flex min-w-0 flex-1 items-center gap-[9px] text-left" title={props.flag.note} onClick={() => s.goFlag(props.flag)}>
        <FlagIcon kind={props.flag.kind} resolved={done()} class="size-[22px] text-[14px]" />
        <span class="flex min-w-0 flex-1 flex-col leading-[1.3]">
          <b class="text-[13px] font-semibold capitalize" classList={{ "strike text-mu": done() }}>
            {props.flag.kind}
          </b>
          <small class="truncate font-mono text-xs text-mu">{where()}</small>
        </span>
      </button>
      <button
        class="grid size-6 shrink-0 place-items-center rounded-full text-[16px] text-mu group-hover:opacity-100 hover:bg-sf hover:text-tx focus-visible:opacity-100"
        classList={{ "opacity-0": !done() }}
        title={done() ? "Reopen" : "Resolve"}
        onClick={() => s.setFlagResolved(props.flag.id)}
      >
        <Icon name={done() ? "undo" : "check"} />
      </button>
    </div>
  );
}

function DraftJump(props: { draft: Draft }) {
  const s = useStore();
  const d = props.draft;
  return (
    <button class="my-0.5 flex w-full min-w-0 items-center gap-[9px] rounded-full py-1 pr-2 pl-1 text-left hover:bg-hov" onClick={() => s.goDraft(d)}>
      <span class="grid size-[22px] shrink-0 place-items-center rounded-full bg-tx text-[14px] text-bg">
        <Icon name="edit_note" />
      </span>
      <span class="flex min-w-0 flex-1 flex-col leading-[1.3]">
        <b class="font-mono text-xs font-medium">
          {s.fileByName(d.file)?.label ?? d.file}:{d.line}
          <Show when={d.status === "outdated"}>
            <span class="ml-1.5 font-sans text-[11px] text-mu">outdated</span>
          </Show>
        </b>
        <small class="truncate text-xs text-mu">{d.body}</small>
      </span>
    </button>
  );
}

/** A CodeRabbit comment in the file column: jumps to its line, or opens it on GitHub when its file isn't in the diff. */
function RabbitJump(props: { comment: RabbitItem }) {
  const s = useStore();
  const c = props.comment;
  const done = () => s.rabbitDone(c);
  const inDiff = () => !!c.file && !!s.fileByName(c.file);
  const where = () => (!c.file ? "whole PR" : `${s.fileByName(c.file)?.label ?? c.file}${c.line !== null ? `:${c.line}` : ""}`);
  return (
    <button
      class="flex w-full min-w-0 items-center gap-2 rounded-full py-[3px] pr-2 pl-1 text-left hover:bg-hov"
      classList={{ "bg-pkbg": !!c.file && s.isCurrent(c.file) }}
      title={`${c.title}\n${where()}${c.severity ? ` · ${c.severity}` : ""}${inDiff() ? "" : " (opens on GitHub)"}`}
      onClick={() => s.goRabbit(c)}
    >
      <RabbitIcon done={done()} class="size-[18px] text-[12px]" />
      <span class="min-w-0 flex-1 truncate text-xs font-medium" classList={{ "strike text-mu": done() }}>
        {c.title}
      </span>
      <small class="shrink-0 font-mono text-[11px] text-mu">{c.line !== null ? c.line : ""}</small>
      <Show when={!inDiff()}>
        <Icon name="open_in_new" class="shrink-0 text-[14px] text-mu" />
      </Show>
    </button>
  );
}

/** CodeRabbit's round icon; gray with a check once resolved. */
function RabbitIcon(props: { done?: boolean; class?: string }) {
  return (
    <span
      class={`inline-grid shrink-0 place-items-center rounded-full ${props.done ? "bg-hov text-mu" : "text-onfl"} ${props.class ?? "size-5 text-[13px]"}`}
      style={props.done ? undefined : { background: rabbitColor }}
    >
      <Icon name={props.done ? "check" : RABBIT_ICON} />
    </span>
  );
}

// ---------------------------------------------------------------- diff column

function Tools(props: { headShown: (file: string) => boolean }) {
  const s = useStore();
  const files = () => s.order();
  const idx = () => files().findIndex((f) => f.file === s.current());
  const cur = () => files()[idx()];
  const count = () => s.openFlags().filter((f) => f.file).length + s.drafts().length + s.openRabbit().filter((c) => c.file && s.fileByName(c.file)).length;
  const nav = (d: number) => {
    // Count from where a pending jump is headed, so quick repeated clicks keep moving.
    const from = files().findIndex((f) => f.file === (s.jump()?.file ?? s.current()));
    const next = files()[Math.max(0, Math.min(files().length - 1, from + d))];
    if (next) s.go("review", { file: next.file });
  };
  return (
    <div
      class="paper-solid sticky top-0 z-10 flex items-center gap-2.5 overflow-hidden border-b border-ln pl-4 text-[13px] text-mu transition-[padding-left] duration-300 sm:pl-8"
      classList={{ "lg:pl-14": !s.railOpen() }}
      // Content stops before the notes margin (and the handle), which slides with --nw.
      style={{ height: `${TOOLS_H}px`, "padding-right": "max(56px, calc(var(--nw) + 28px))" }}
    >
      <button class="grid size-[30px] place-items-center rounded-full text-[20px] text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov" title="Previous file (k)" onClick={() => nav(-1)}>
        <Icon name="keyboard_arrow_up" />
      </button>
      <button class="grid size-[30px] place-items-center rounded-full text-[20px] text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov" title="Next file (j)" onClick={() => nav(1)}>
        <Icon name="keyboard_arrow_down" />
      </button>
      <Show when={cur()}>
        {(f) => (
          <>
            <span class="shrink-0 whitespace-nowrap max-md:hidden">
              <RollingNumber value={idx() + 1} /> of {files().length}
            </span>
            {/* The file's own header says all this while it's on screen; repeat it only once it scrolls away. */}
            <Show when={!props.headShown(f().file)}>
            <>
            <Show when={s.tiered()}>
              <TierBadge tier={f().tier} />
            </Show>
            <button class="min-w-0 truncate text-left font-mono text-tx" title={`${f().file}: back to the top of this file`} onClick={() => s.go("review", { file: f().file })}>
              <span class="text-mu max-xl:hidden">{f().dir}</span>
              <b class="font-medium">{f().name}</b>
            </button>
            <button
              class="inline-flex shrink-0 items-center gap-1.5 rounded-full py-1 pr-3 pl-1.5 text-xs font-semibold"
              classList={{ "bg-pkbg text-pkink": s.reviewed().has(f().file), "text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-pkbg": !s.reviewed().has(f().file) }}
              title="Mark reviewed (r)"
              aria-pressed={s.reviewed().has(f().file)}
              onClick={() => s.toggleReviewed(f().file)}
            >
              <Icon name={s.reviewed().has(f().file) ? "check_circle-fill" : "radio_button_unchecked"} class="text-[16px] text-pkink" />
              {s.reviewed().has(f().file) ? "Reviewed" : "Mark reviewed"}
            </button>
            </>
            </Show>
          </>
        )}
      </Show>
      <span class="flex-1" />
      {/* Pinned to the notes separator (--nw animates), so the label slides in and out with the margin. */}
      <span
        class="pointer-events-none absolute inset-y-0 flex items-center gap-1.5 text-xs font-semibold tracking-[.07em] whitespace-nowrap text-mu uppercase max-md:hidden"
        style={{ left: "calc(100% - var(--nw) + 26px)" }}
        aria-hidden={!s.notesOpen()}
      >
        <Icon name="info" class="text-[16px]" />
        Context
        <em class="font-mono text-xs font-medium tracking-normal not-italic">{count()}</em>
      </span>
      <PanelHandle
        side="right"
        open={s.notesOpen()}
        onToggle={() => s.setNotesOpen(!s.notesOpen())}
        count={count()}
        follow
        class="top-1/2 -translate-y-1/2"
        style={{ right: "max(16px, calc(var(--nw) - 13px))" }}
      />
    </div>
  );
}

/**
 * A number whose digits roll to each new value (NumberFlow): up when it grows, down when it
 * shrinks. It respects reduced motion on its own.
 */
function RollingNumber(props: { value: number }) {
  const el = document.createElement("number-flow") as NumberFlow;
  el.spinTiming = { duration: 450, easing: "cubic-bezier(.2,.7,.2,1)" };
  el.transformTiming = { duration: 450, easing: "cubic-bezier(.2,.7,.2,1)" };
  el.classList.add("tabular-nums");
  createEffect(() => el.update(props.value));
  return el;
}

/*
 * Diff rows exist only for open files near the diff column's viewport. A file's rows are built
 * once it comes within NEAR_PX of the screen and dropped once it is FAR_PX away; the gap between
 * the two keeps a file at the edge from building and dropping as you scroll back and forth. A
 * spacer of the same height stands in for dropped rows, so nothing moves when they go. On a PR
 * with hundreds of files, keeping every row ever built (or building every unfolded file at once)
 * meant hundreds of thousands of nodes and multi-second freezes.
 */
const NEAR_PX = 1500;
const FAR_PX = 6000;

const rangeCallbacks = new Map<Element, (on: boolean) => void>();
let nearIo: IntersectionObserver | undefined;
let farIo: IntersectionObserver | undefined;
/** Calls `set(true)` when `el` comes within NEAR_PX of the diff viewport, `set(false)` once it is past FAR_PX. */
function watchRange(el: HTMLElement, set: (on: boolean) => void): () => void {
  // The Review screen remounts with a new scroller after a trip to the Briefing.
  const root = el.closest("main");
  if (nearIo && nearIo.root !== root) {
    nearIo.disconnect();
    farIo?.disconnect();
    nearIo = farIo = undefined;
  }
  if (!nearIo || !farIo) {
    const report = (want: boolean) => (entries: IntersectionObserverEntry[]) => {
      for (const e of entries) if (e.isIntersecting === want) rangeCallbacks.get(e.target)?.(want);
    };
    nearIo = new IntersectionObserver(report(true), { root, rootMargin: `${NEAR_PX}px 0px` });
    farIo = new IntersectionObserver(report(false), { root, rootMargin: `${FAR_PX}px 0px` });
  }
  rangeCallbacks.set(el, set);
  nearIo.observe(el);
  farIo.observe(el);
  return () => {
    rangeCallbacks.delete(el);
    nearIo?.unobserve(el);
    farIo?.unobserve(el);
  };
}

/*
 * Files waiting for their rows. Each frame builds the nearest ones first until BUDGET_MS is
 * spent, so unfolding a whole tier fills in over a few frames instead of blocking one for
 * seconds. A file that turns out to be past NEAR_PX by then (the observers report a frame late
 * after a big layout change) is skipped and waits for the near observer to report it again.
 */
const BUDGET_MS = 8;
const buildQueue = new Map<HTMLElement, { build: () => void; skip: () => void }>();
let buildFrame = 0;
function queueBuild(el: HTMLElement, build: () => void, skip: () => void): () => void {
  buildQueue.set(el, { build, skip });
  if (!buildFrame) buildFrame = requestAnimationFrame(runBuilds);
  return () => buildQueue.delete(el);
}
function runBuilds() {
  buildFrame = 0;
  const view = nearIo?.root instanceof Element ? nearIo.root.getBoundingClientRect() : { top: 0, bottom: innerHeight };
  const jobs = [...buildQueue].map(([el, job]) => {
    const r = el.getBoundingClientRect();
    return { el, job, d: r.bottom < view.top ? view.top - r.bottom : r.top > view.bottom ? r.top - view.bottom : 0 };
  });
  jobs.sort((a, b) => a.d - b.d);
  const start = performance.now();
  for (const { el, job, d } of jobs) {
    if (performance.now() - start > BUDGET_MS) break;
    buildQueue.delete(el);
    if (d > NEAR_PX) job.skip();
    else job.build();
  }
  if (buildQueue.size) buildFrame = requestAnimationFrame(runBuilds);
}

function FileBlock(props: { file: ReviewFile; watchHead: (el: HTMLElement) => void }) {
  const s = useStore();
  const f = props.file;
  // Memos, so folding or marking one file doesn't re-run every file that reads the shared sets.
  const open = createMemo(() => !s.collapsed().has(f.file));
  // Rows exist while the file is open and near the screen (see watchRange). A jump heading
  // here builds them at once, since it needs the target line to aim at.
  const [inRange, setInRange] = createSignal(false);
  const [built, setBuilt] = createSignal(false);
  const target = createMemo(() => s.jump()?.file === f.file);
  createEffect(() => {
    if (!open()) return setBuilt(false);
    if (target()) {
      setInRange(true);
      return setBuilt(true);
    }
    if (!inRange()) return setBuilt(false);
    if (untrack(built)) return;
    onCleanup(queueBuild(section, () => setBuilt(true), () => setInRange(false)));
  });
  const done = createMemo(() => s.reviewed().has(f.file));
  const shownCount = createMemo(() => (s.uncapped().has(f.file) ? f.lines.length : Math.min(f.lines.length, LINE_CAP)));
  // This file's folded block starts, as a string so other files' folds don't rebuild this one.
  const regions = () => s.regionsOf(f.file);
  const foldedHere = createMemo(() => regions().filter((r) => s.isFolded(f.file, r.start)).map((r) => r.start).join(","));
  const display = createMemo(() => {
    const folded = new Set(foldedHere().split(",").filter(Boolean).map(Number));
    return displayRows(f.lines, shownCount(), regions(), (st) => folded.has(st));
  });
  const runs = createMemo(() => {
    const out: { kind: DiffLine["kind"] | "fold"; rows: DisplayRow[] }[] = [];
    for (const r of display()) {
      const last = out.at(-1);
      // A folded row stays inside the block it interrupts, so the tint doesn't break around it.
      if (r.kind === "fold") {
        if (last && last.kind !== "hunk") last.rows.push(r);
        else out.push({ kind: "fold", rows: [r] });
        continue;
      }
      const kind = r.line.kind;
      if (last && last.kind === kind && kind !== "hunk") last.rows.push(r);
      else out.push({ kind, rows: [r] });
    }
    return out;
  });
  // Where each line is drawn, in rows of LINE_H. Lines inside a folded block map to its "folded" row.
  const rows = createMemo(() => {
    const m = new Map<string, number>();
    display().forEach((r, row) => {
      const mark = (l: DiffLine) => {
        const a = anchorOf(l);
        if (a) m.set(`${a.side}:${a.line}`, row);
      };
      if (r.kind === "line") mark(r.line);
      else for (let i = r.region.start + 1; i < r.region.end; i++) if (f.lines[i]) mark(f.lines[i]!);
    });
    return m;
  });
  const starts = createMemo(() => new Set(regions().map((r) => r.start)));
  const tops = createMemo(() => outermost(regions()).map((r) => r.start));
  const allFolded = () => tops().length > 0 && tops().every((st) => s.isFolded(f.file, st));
  const comment = commentPrefix(f.file);
  // Placed flags by new-file line, for the line tint and number pill.
  const flagAt = new Map(f.flags.filter((fl) => fl.placed).map((fl) => [fl.line!, fl]));
  // Line-number column wide enough for this file's longest number, plus the flag pill's icon and padding.
  const maxNo = f.lines.reduce((m, l) => Math.max(m, l.newNo ?? 0, l.oldNo ?? 0), 0);
  // Plus room on the left for the fold arrow when the file has blocks to fold.
  const gutter = () => Math.max(48, String(maxNo).length * 8 + (f.flags.some((fl) => fl.placed) ? 30 : 12)) + (regions().length ? 14 : 0);
  // A guess at the rendered height, used while the file is off screen (see .file-section).
  const estimate = () => 130 + (s.notesOpen() ? 0 : f.whys.length * 26) + (open() ? display().length * LINE_H + 24 : 30);
  // The spacer stands in at the height the file was last drawn, while nothing it depends on has
  // changed; otherwise at the estimate (less the section's own padding).
  let drawn: { height: number; key: string } | null = null;
  const drawnKey = () => `${open()}:${s.notesOpen()}:${display().length}`;
  const spacer = () => (drawn && drawn.key === drawnKey() ? drawn.height : estimate() - 44);
  const keepHeight = (el: HTMLElement) =>
    onCleanup(() => {
      if (untrack(painted)) drawn = { height: el.offsetHeight, key: untrack(drawnKey) };
    });
  // "In this file": the declarations the diff changes, from the parsed blocks.
  const outline = createMemo(() => outlineOf(f.lines, regions()));
  // With the margin open, the why moves out of the header into a card beside the divider.
  const whyCard = () => s.notesOpen() && f.whys.length > 0;
  let head!: HTMLDivElement;
  let body!: HTMLDivElement;
  let section!: HTMLElement;
  // Whether the browser is laying the section out (content-visibility skips it far off screen).
  // Without the event, near the screen stands in for it.
  const [painted, setPainted] = createSignal(false);
  onMount(() => {
    onCleanup(watchRange(section, setInRange));
    if (!("oncontentvisibilityautostatechange" in section)) return createEffect(() => setPainted(inRange()));
    // The diff's chunks skip layout on their own too, and their events bubble up here: a chunk
    // further down going off screen said nothing about the section, but read as "not painted"
    // and left the margin unplaced (cards stacked at the top, a folded file still full height).
    const onState = (e: Event) => {
      if (e.target === section) setPainted(!(e as Event & { skipped: boolean }).skipped);
    };
    section.addEventListener("contentvisibilityautostatechange", onState);
    onCleanup(() => section.removeEventListener("contentvisibilityautostatechange", onState));
  });

  return (
    <section
      ref={section}
      id={`F:${f.file}`}
      data-file={f.file}
      // Right under a feature heading, the divider (and the Why card beside it) sits close to it.
      class="file-section pt-9 pb-2 pl-4 first-of-type:pt-7 sm:pl-8 [.feature-head+&]:pt-[18px]"
      style={{ "--est": `${estimate()}px` }}
    >
      {/* Divider, header and code share the left column, so the context margin starts level with the divider. */}
      {/* Far from the screen a file is only a spacer as tall as it was last drawn: re-rendering every
          header and margin on each fold or unfold of a big group was what still made it slow. */}
      <Show when={inRange()} fallback={<div style={{ height: `${spacer()}px` }} />}>
      <div ref={keepHeight} class="grid transition-[grid-template-columns] duration-300 ease-[cubic-bezier(.2,.7,.2,1)]" style={{ "grid-template-columns": `minmax(0,1fr) ${s.notesOpen() ? NOTES_W : MARKERS_W}px` }}>
      <div class="min-w-0">
      <div ref={head}>
      <FileDivider joined={whyCard()} />
      {/* Not sticky: one sticky header per file cost real frames while scrolling. The tool row shows the current file instead. */}
      <div ref={props.watchHead} data-head={f.file} class="flex flex-wrap items-center gap-2.5 py-2.5 pr-5">
        <button
          class="-ml-1 grid size-6 place-items-center rounded-full text-[20px] text-mu hover:bg-hov hover:text-tx"
          title={open() ? "Fold this file (x)" : "Show this file (x)"}
          aria-expanded={open()}
          onClick={() => s.toggleCollapsed(f.file)}
        >
          <Icon name="keyboard_arrow_down" class={`transition-[rotate] ${open() ? "" : "-rotate-90"}`} />
        </button>
        <Show when={s.tiered()}>
          <TierTag tier={f.tier} />
        </Show>
        <span class="min-w-0 font-mono text-[15px] font-semibold break-all">
          <small class="font-normal text-mu">{f.dir}</small>
          {f.name}
        </span>
        <span class="font-mono text-[13px] font-medium">
          <span class="text-addt">+{f.additions}</span> <span class="text-delt">−{f.deletions}</span>
        </span>
        <SinceTag file={f.file} />
        <Show when={f.status !== "modified"}>
          <span class="rounded-full px-2.5 py-0.5 text-xs text-mu shadow-[inset_0_0_0_1px_var(--color-ln)]">{f.status}</span>
        </Show>
        <Show when={f.unclassified}>
          <span class="rounded-full px-2.5 py-0.5 text-xs text-mu shadow-[inset_0_0_0_1px_var(--color-ln)]">{f.unclassified}</span>
        </Show>
        <Show when={f.overridden}>
          <span class="rounded-full px-2.5 py-0.5 text-xs text-mu shadow-[inset_0_0_0_1px_var(--color-ln)]" title="The tier was forced up by a rule">
            rule: {f.overridden}
          </span>
        </Show>
        <For each={f.flags}>{(fl) => <FlagPointer flag={fl} />}</For>
        <Show when={open() && tops().length > 0}>
          <button
            class="grid size-7 place-items-center rounded-full text-[17px] text-mu shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov hover:text-tx"
            classList={{ "text-pkink": allFolded() }}
            title={allFolded() ? "Unfold every block in this file" : "Fold every top-level block (functions, types) in this file"}
            aria-label={allFolded() ? "Unfold all" : "Fold all"}
            onClick={() => s.foldMany(f.file, allFolded() ? regions().map((r) => r.start) : tops(), !allFolded())}
          >
            <Icon name={allFolded() ? "unfold_more" : "unfold_less"} />
          </button>
        </Show>
        <Show when={!open() && (s.draftsByFile().get(f.file)?.length ?? 0) > 0}>
          <span class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[13px] text-mu shadow-[inset_0_0_0_1px_var(--color-ln)]">
            <Icon name="edit_note" class="text-[16px]" />
            {plural(s.draftsByFile().get(f.file)!.length, "draft")}
          </span>
        </Show>
        <button
          class="ml-auto inline-flex items-center gap-1.5 rounded-full py-1.5 pr-3.5 pl-2 text-[13px] font-semibold"
          classList={{ "bg-pkbg text-pkink": done(), "text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-pkbg": !done() }}
          title="Mark reviewed (r)"
          aria-pressed={done()}
          onClick={() => s.toggleReviewed(f.file)}
        >
          <Show when={done()} fallback={<Icon name="radio_button_unchecked" class="text-[18px] text-pkink" />}>
            <Icon name="check_circle-fill" class="appear text-[18px] text-pkink" />
          </Show>
          {done() ? "Reviewed" : "Mark reviewed"}
        </button>
      </div>

      <Show when={f.whys.length && !s.notesOpen()}>
        <div class="mt-2 mb-3.5 flex flex-col gap-1 pr-5">
          <For each={f.whys}>
            {(w) => (
              <div class="flex items-baseline gap-2 text-mu">
                <Icon name="function" class="relative top-[3px] text-[18px] text-tx" />
                <span>
                  <Show when={w.symbol}>
                    <b class="font-mono text-sm font-medium text-tx">{w.symbol}</b>{" "}
                  </Show>
                  {w.why}
                </span>
              </div>
            )}
          </For>
        </div>
      </Show>
      </div>

      <div ref={body}>
      <Show
        when={open()}
        fallback={
          <Show
            when={f.status === "deleted"}
            fallback={
              <button class="mt-2 mb-1 ml-1 flex items-center gap-1.5 text-xs text-mu hover:text-tx" onClick={() => s.toggleCollapsed(f.file, false)}>
                <Icon name="unfold_more" class="text-[16px]" />
                {plural(f.additions + f.deletions, "changed line")} folded
              </button>
            }
          >
            <button
              class="mt-2 mb-1 flex w-full items-center gap-2.5 rounded-lg bg-del px-3 py-2.5 text-left text-[13px] text-mu hover:text-tx"
              classList={{ "max-w-[calc(100%-20px)]": s.notesOpen() }}
              onClick={() => s.toggleCollapsed(f.file, false)}
            >
              <Icon name="delete" class="text-[18px] text-delt" />
              <span>
                <b class="font-semibold text-tx">File deleted</b> · {plural(f.deletions, "line")} removed
              </span>
              <span class="ml-auto inline-flex items-center gap-1 text-xs">
                <Icon name="unfold_more" class="text-[16px]" /> Show
              </span>
            </button>
          </Show>
        }
      >
        <div class="fade-in mt-2">
          <div class="min-w-0">
            <div class="overflow-x-auto" classList={{ "mr-5": s.notesOpen() }}>
              <div
                class="w-max min-w-full font-mono text-[13px] leading-6 text-codetx"
                onMouseLeave={() => {
                  s.setHoverLine(null);
                  defLeave();
                }}
                onMouseMove={(e) => defHover(s, f, e)}
                onClick={(e) => defClick(s, f, e)}
              >
                {/* One tinted block per run of added or removed lines, not one per line: thousands of
                    separately painted line backgrounds were the biggest scroll cost. */}
                <Show when={built()} fallback={<div style={{ height: `${display().length * LINE_H}px` }} />}>
                <For each={runs()}>
                  {(run) => (
                    <div class="rounded-lg" classList={{ "bg-add": run.kind === "add", "bg-del": run.kind === "del" }}>
                      {/* Rows go in chunks that each skip layout and paint until near the screen, so a
                          long file renders a chunk at a time instead of all at once (each chunk keeps
                          its exact height, so line positions and notes don't move). */}
                      <For each={chunks(run.rows)}>
                        {(rows) => (
                          <div class="diff-chunk" style={{ "contain-intrinsic-block-size": `auto ${rows.length * LINE_H}px` }}>
                      <For each={rows}>
                        {(r) =>
                          r.kind === "fold" ? (
                            <FoldedRow hidden={r.hidden} gutter={gutter()} onOpen={() => s.toggleFold(f.file, r.region.start, false)} />
                          ) : (
                            <Line
                              file={f}
                              line={r.line}
                              flag={r.line.kind !== "del" && r.line.newNo !== null ? flagAt.get(r.line.newNo) : undefined}
                              comment={comment}
                              gutter={gutter()}
                              fold={starts().has(r.index) ? { folded: s.isFolded(f.file, r.index), toggle: () => s.toggleFold(f.file, r.index) } : undefined}
                            />
                          )
                        }
                      </For>
                          </div>
                        )}
                      </For>
                    </div>
                  )}
                </For>
                </Show>
              </div>
            </div>
            <Show when={shownCount() < f.lines.length}>
              <button class="flex items-center gap-1.5 pt-1.5 pl-[66px] text-xs text-mu hover:text-tx" onClick={() => s.uncap(f.file)}>
                <Icon name="unfold_more" class="text-[16px]" />
                {plural(f.lines.length - shownCount(), "more line")}
              </button>
            </Show>
            <Show when={f.lines.length === 0}>
              <p class="m-0 py-1 pl-[66px] text-[13px] text-mu">No text changes (binary file, or a rename only).</p>
            </Show>
          </div>
        </div>
      </Show>
      </div>
      </div>
      <Notes file={f} rows={rows()} shown={display().length} open={open()} near={inRange()} painted={painted()} outline={outline()} head={() => head} body={() => body} />
      </div>
      </Show>
    </section>
  );
}

/**
 * The rule that opens each file. The header right under it names the file.
 * Joined: the rule runs on to the column edge, where the Why card beside it picks it up.
 */
function FileDivider(props: { joined: boolean }) {
  return <div class="flex h-5 items-center before:h-px before:flex-1 before:bg-ln" classList={{ "mr-5": !props.joined }} />;
}

/** Rows per render chunk of a file's diff. */
const CHUNK_ROWS = 40;
const chunks = <T,>(rows: T[]): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += CHUNK_ROWS) out.push(rows.slice(i, i + CHUNK_ROWS));
  return out;
};

/** In a file's header: what a push did to it since the reviewer's marks. */
function SinceTag(props: { file: string }) {
  const s = useStore();
  const text = () => {
    const lines = s.changedSince().get(props.file);
    if (lines) return lines.size ? `changed since you reviewed: ${plural(lines.size, "new line")}, marked pink` : "changed since you reviewed: no new changed lines";
    return s.newSince().has(props.file) ? "new since your last review" : null;
  };
  return (
    <Show when={text()}>
      <span class="rounded-full bg-pkbg px-2.5 py-0.5 text-xs font-medium text-pkink">{text()}</span>
    </Show>
  );
}

/** "deviation, line 14 →" in the file header: jumps to the flagged line. */
function FlagPointer(props: { flag: FlagItem }) {
  const s = useStore();
  const done = () => s.resolved().has(props.flag.id);
  return (
    <button
      class="inline-flex items-center gap-[5px] rounded-full py-1 pr-[11px] pl-2 text-[13px] font-medium"
      classList={{ "bg-hov text-mu": done(), "text-onfl": !done() }}
      style={done() ? undefined : { background: flagColor(props.flag.kind) }}
      title={props.flag.note}
      onClick={() => s.goFlag(props.flag)}
    >
      <Icon name={done() ? "check" : FLAG_ICON[props.flag.kind]} class="text-[16px]" />
      {props.flag.kind}
      {props.flag.placed ? `, line ${props.flag.line}` : ""}
      {done() ? ", resolved" : ""}
      <Show when={props.flag.placed}>
        <Icon name="east" class="text-[16px]" />
      </Show>
    </button>
  );
}

/** Stands in for a folded block: click to unfold. */
function FoldedRow(props: { hidden: number; gutter: number; onOpen: () => void }) {
  return (
    <div class="flex h-6 items-center" style={{ "padding-left": `${props.gutter + 18}px` }}>
      <button
        class="fade-in inline-flex items-center gap-1.5 rounded-full bg-hov px-2.5 text-xs leading-5 text-mu hover:bg-pkbg hover:text-pkink"
        title="Unfold"
        onClick={props.onOpen}
      >
        <Icon name="unfold_more" class="text-[14px]" />⋯ {plural(props.hidden, "line")} folded
      </button>
    </div>
  );
}

function Line(props: {
  file: ReviewFile;
  line: DiffLine;
  flag: FlagItem | undefined;
  comment: string;
  gutter: number;
  /** Set on a line that opens a foldable block. */
  fold?: { folded: boolean; toggle: () => void };
}) {
  const s = useStore();
  const l = props.line;
  if (l.kind === "hunk") {
    return (
      // A break in the diff: how much unchanged code is left out here, and where it resumes.
      // Not clickable (the skipped lines aren't in the diff), so no expand icon; the raw header is the tooltip.
      <div class="flex h-6 items-center gap-2 pr-5 pl-3 text-xs text-mu" title={l.text}>
        <span class="h-px w-3 shrink-0 bg-ln" />
        <Show when={l.hidden || l.context}>
          <span class="truncate">
            {l.hidden ? `${plural(l.hidden, "unchanged line")} skipped` : ""}
            {l.hidden && l.context ? " · " : ""}
            <Show when={l.context}>
              {l.hidden ? "in " : "In "}
              <b class="font-mono font-medium text-tx/80">{l.context}</b>
            </Show>
          </span>
        </Show>
        <span class="h-px flex-1 bg-ln" />
      </div>
    );
  }
  const a = anchorOf(l)!;
  const key = s.litKey(props.file.file, a.side, a.line);
  const flag = props.flag;
  const resolved = () => !!flag && s.resolved().has(flag.id);
  const color = () => (!flag ? undefined : resolved() ? "var(--color-mu)" : flagColor(flag.kind));
  // In the lines the open chat is about: a pink band, like the design's ask-from-lines.
  const within = (r: { file: string; side: string; start: number; end: number } | null) =>
    !!r && r.file === props.file.file && r.side === a.side && a.line >= r.start && a.line <= r.end;
  const asked = () => within(s.selLines()) || within(s.askedLines());
  return (
    <div
      id={`L:${props.file.file}:${a.side}:${a.line}`}
      class="relative flex h-6"
      classList={{ "rounded-lg": (!!flag || s.isLit(key)) && !asked() }}
      onMouseEnter={() => s.setHoverLine(key)}
      style={{
        background: asked()
          ? "var(--color-pkbg)"
          : flag
            ? `color-mix(in srgb, ${color()} ${resolved() ? 8 : 13}%, var(--color-code))`
            : undefined,
        "box-shadow": s.isLit(key) ? `inset 0 0 0 1.5px ${color() ?? "var(--color-tx)"}` : undefined,
      }}
    >
      {/* Faded with a text color, never opacity: opacity on thousands of elements makes each one its own blend. */}
      <span class="relative shrink-0 pr-2 text-right whitespace-nowrap select-none" style={{ width: `${props.gutter}px` }} classList={{ "text-pkink": asked(), "text-mu/50": !asked() && l.kind === "del", "text-mu/80": !asked() && l.kind !== "del" }} title={l.kind === "del" ? "old line" : "line"}>
        {/* Fold arrow: on hover for a line that opens a block, always while it's folded. */}
        <Show when={props.fold && (props.fold.folded || s.isHoverLine(key))}>
          <button
            class="absolute top-0.5 left-0 grid size-5 place-items-center rounded-full text-[16px] text-mu hover:bg-hov hover:text-tx"
            classList={{ "text-pkink": props.fold!.folded }}
            title={props.fold!.folded ? "Unfold this block" : "Fold this block"}
            aria-label={props.fold!.folded ? "Unfold this block" : "Fold this block"}
            aria-expanded={!props.fold!.folded}
            onClick={() => props.fold!.toggle()}
          >
            <Icon name="keyboard_arrow_down" class={`transition-[rotate] ${props.fold!.folded ? "-rotate-90" : ""}`} />
          </button>
        </Show>
        <Show when={flag} fallback={a.line}>
          <b class="inline-flex items-center gap-0.5 rounded-full pr-1.5 pl-1 leading-[18px] font-semibold" style={{ background: color(), color: resolved() ? "var(--color-code)" : "var(--color-onfl)" }}>
            <Icon name={resolved() ? "check" : FLAG_ICON[flag!.kind]} class="text-[12px]" />
            {a.line}
          </b>
        </Show>
      </span>
      <Show when={s.changedSince().get(props.file.file)?.has(l)}>
        <span class="absolute inset-y-0 left-0 w-[3px] bg-pk" title="New since you reviewed this file" />
      </Show>
      <span class="w-[18px] shrink-0 text-center select-none" classList={{ "text-addt": l.kind === "add", "text-delt": l.kind === "del" }}>
        {l.kind === "add" ? "+" : l.kind === "del" ? "−" : ""}
      </span>
      <code class="selectable pr-10 whitespace-pre" innerHTML={highlight(l.text, props.comment)} />
      {/* Only the hovered line gets a button: thousands of sticky buttons made scrolling stutter. */}
      <Show when={s.isHoverLine(key)}>
        <button
          class="appear sticky right-8 my-0.5 ml-auto grid size-5 shrink-0 place-items-center rounded-full bg-tx text-[13px] text-bg shadow-[0_1px_3px_rgb(0_0_0/.18)]"
          title="Ask about this line (a); select lines first to ask about several"
          aria-label={`Ask about line ${a.line}`}
          onClick={() => s.askAbout({ kind: "lines", file: props.file.file, side: a.side, start: a.line, end: a.line, text: l.text })}
        >
          <Icon name="forum" />
        </button>
        <button
          class="appear sticky right-2 my-0.5 ml-1.5 grid size-5 shrink-0 place-items-center rounded-full bg-pk text-[15px] text-ink shadow-[0_1px_3px_rgb(0_0_0/.18)]"
          title="Comment on this line"
          aria-label={`Comment on line ${a.line}`}
          onClick={() => s.openComposer({ file: props.file.file, side: a.side, line: a.line, lineText: l.text, editingId: null, replyTo: null })}
        >
          <Icon name="add" />
        </button>
      </Show>
    </div>
  );
}

// ---------------------------------------------------------------- notes margin

type NoteItem =
  | { id: string; row: number; side: "old" | "new"; line: null; kind: "why" }
  | { id: string; row: number; side: "old" | "new"; line: null; kind: "outline"; items: OutlineItem[] }
  | { id: string; row: number; side: "old" | "new"; line: number | null; kind: "flag"; flag: FlagItem }
  | { id: string; row: number; side: "old" | "new"; line: number | null; kind: "rabbit"; comment: RabbitItem }
  | { id: string; row: number; side: "old" | "new"; line: number | null; kind: "draft"; draft: Draft }
  | { id: string; row: number; side: "old" | "new"; line: number; kind: "composer" };

const KIND_ORDER = { why: 0, outline: 1, flag: 2, rabbit: 3, draft: 4, composer: 5 } as const;

/** Rows for the items that head the margin, above whole-file notes (row -1). */
const WHY_ROW = -3;
const OUTLINE_ROW = -2;

/**
 * The margin beside one file's diff. Each note starts level with its line and pushes
 * later notes down when they'd overlap; whole-file notes sit at the top. Folded, each
 * note is a small marker at its line.
 */
/**
 * Every file's notes column places itself in one shared pass: all measuring first, then all
 * writing. Laid out file by file, each read forced a reflow of the whole diff after the
 * previous file's writes, which took seconds on a PR with hundreds of files.
 */
const layoutQueue = new Set<() => (() => void) | null>();
function queueLayout(measure: () => (() => void) | null): void {
  if (!layoutQueue.size) {
    queueMicrotask(() => {
      const jobs = [...layoutQueue];
      layoutQueue.clear();
      const writes = jobs.map((m) => m());
      for (const w of writes) w?.();
    });
  }
  layoutQueue.add(measure);
}

function Notes(props: {
  file: ReviewFile;
  rows: Map<string, number>;
  shown: number;
  /** The diff is shown; folded away, only the Why card stays. */
  open: boolean;
  outline: OutlineItem[];
  /** The divider and header, and the diff below them: line rows are measured from the diff's top. */
  head: () => HTMLElement;
  body: () => HTMLElement;
  /** Near the screen (see watchRange): the cards exist only then. */
  near: boolean;
  /** The browser is laying the file out: the cards are only measured and placed then (see layout). */
  painted: boolean;
}) {
  const s = useStore();
  const f = props.file;
  let col!: HTMLDivElement;
  let prevItems = new Map<string, NoteItem>();
  const signature = (it: NoteItem) =>
    `${it.row}:${it.side}:${it.line}:${it.kind === "draft" ? `${it.draft.updatedAt}:${it.draft.status}:${it.draft.line}` : it.kind === "outline" ? it.items.map((o) => `${o.index}:${o.name}`).join(",") : ""}`;

  const items = createMemo<NoteItem[]>(() => {
    const out: NoteItem[] = [];
    if (s.notesOpen() && f.whys.length) out.push({ id: "why", row: WHY_ROW, side: "new", line: null, kind: "why" });
    if (!props.open) return out;
    if (s.notesOpen() && props.outline.length) out.push({ id: "outline", row: OUTLINE_ROW, side: "new", line: null, kind: "outline", items: props.outline });
    const at = (side: "old" | "new", line: number | null) => {
      if (line === null) return -1;
      const r = props.rows.get(`${side}:${line}`);
      return r === undefined ? -1 : Math.min(r, props.shown);
    };
    for (const fl of f.flags) {
      out.push({ id: `f${fl.id}`, row: fl.placed ? at("new", fl.line) : -1, side: "new", line: fl.placed ? fl.line : null, kind: "flag", flag: fl });
    }
    for (const cr of f.rabbit) {
      out.push({ id: `r${cr.id}`, row: cr.placed ? at(cr.side, cr.line) : -1, side: cr.side, line: cr.placed ? cr.line : null, kind: "rabbit", comment: cr });
    }
    const c = s.composer();
    for (const d of s.draftsByFile().get(f.file) ?? []) {
      if (c?.editingId === d.id) continue;
      const active = d.status === "active";
      out.push({ id: `d${d.id}`, row: active ? at(d.side, d.line) : -1, side: d.side, line: active ? d.line : null, kind: "draft", draft: d });
    }
    if (c && c.file === f.file) out.push({ id: "composer", row: at(c.side, c.line), side: c.side, line: c.line, kind: "composer" });
    out.sort((a, b) => a.row - b.row || KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
    // Reuse unchanged items so <For> keeps their elements (and doesn't replay their entrance).
    const next = new Map<string, NoteItem>();
    const stable = out.map((it) => {
      const old = prevItems.get(it.id);
      const keep = old && signature(old) === signature(it) ? old : it;
      next.set(it.id, keep);
      return keep;
    });
    prevItems = next;
    return stable;
  });

  /** Measure now, place later: see queueLayout. */
  const measure = (): (() => void) | null => {
    if (!col) return null;
    const openNotes = s.notesOpen();
    const els = Array.from(col.children) as HTMLElement[];
    if (!els.length) {
      if (col.style.minHeight === "" || col.style.minHeight === "0px") return null;
      return () => (col.style.minHeight = "0px");
    }
    // Line rows count from the top of the diff, which sits below the divider and header.
    const diffTop = props.body().offsetTop - col.offsetTop + 8;
    const heights = els.map((el) => el.offsetHeight);
    return () => {
      let y = -Infinity;
      els.forEach((el, i) => {
        const row = Number(el.dataset.row);
        // The Why card's title row lines up with the divider (20px tall) at the top of the column.
        const want = row === WHY_ROW ? -9 : row < 0 ? 0 : diffTop + row * LINE_H - (openNotes ? 0 : 1);
        const top = Math.max(want, y);
        el.style.top = `${top}px`;
        y = top + heights[i]! + (openNotes ? 12 : 4);
        // Place first without motion; after that, moves glide.
        if (!el.classList.contains("note-placed")) requestAnimationFrame(() => el.classList.add("note-placed"));
      });
      col.style.minHeight = `${Math.max(0, y)}px`;
    };
  };
  /*
   * Placed only while the browser is laying the file out. Off screen the section skips layout
   * (content-visibility), and measuring inside it forces that file to be laid out anyway:
   * folding a tier of 546 files spent most of a second doing that for files nobody could see.
   * Changes made meanwhile are placed when the file comes back.
   */
  let stale = false;
  const layout = () => {
    if (untrack(() => props.painted && props.near)) queueLayout(measure);
    else stale = true;
  };
  createEffect(() => {
    if (props.painted && props.near && stale) {
      stale = false;
      queueLayout(measure);
    }
  });
  const ro = new ResizeObserver(() => layout());
  onCleanup(() => ro.disconnect());
  // The header can wrap and the diff can grow or fold: either moves where line rows start.
  onMount(() => {
    ro.observe(props.head());
    ro.observe(props.body());
  });
  createEffect(() => {
    items();
    s.notesOpen();
    layout();
  });
  const watch = (el: HTMLElement) => {
    ro.observe(el);
    onCleanup(() => ro.unobserve(el));
  };

  const hover = (it: NoteItem, on: boolean) => {
    if (it.line === null) return;
    const key = s.litKey(f.file, it.side, it.line);
    if (on) s.setLit(key);
    else if (s.lit() === key) s.setLit(null);
  };

  return (
    <div ref={col} class="relative overflow-x-clip">
      {/* Off screen the column keeps its height but not its cards: building every file's cards
          again on each fold or unfold of a big group cost as much as the rest put together. */}
      <For each={props.near ? items() : []}>
        {(it) => (
          <div
            ref={watch}
            data-row={it.row}
            class="slide-in absolute"
            // Full width from the start: the opening margin reveals the note instead of squeezing it.
            style={s.notesOpen() ? { width: `${NOTES_W - 24}px` } : undefined}
            classList={{ "left-0 pl-[18px]": s.notesOpen(), "left-3.5": !s.notesOpen() }}
            onMouseEnter={() => hover(it, true)}
            onMouseLeave={() => hover(it, false)}
          >
            <Show when={s.notesOpen()} fallback={<Marker item={it} />}>
              {it.kind === "why" ? (
                <WhyCard file={f} />
              ) : it.kind === "outline" ? (
                <OutlineCard file={f} items={it.items} />
              ) : it.kind === "flag" ? (
                <FlagNote flag={it.flag} />
              ) : it.kind === "rabbit" ? (
                <RabbitNote comment={it.comment} />
              ) : it.kind === "draft" ? (
                <DraftNote draft={it.draft} />
              ) : (
                <ComposerNote />
              )}
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

/** Why the classifier says this file exists, beside its divider; the divider's rule runs into it. */
function WhyCard(props: { file: ReviewFile }) {
  return (
    <div class="relative rounded-[14px] bg-code px-3 pt-[9px] pb-2.5 text-[13px] leading-[1.45] shadow-[inset_0_0_0_1px_var(--color-ln)]">
      <span class="absolute top-[19px] -left-[18px] h-px w-[18px] bg-ln" />
      <div class="mb-1 flex h-5 items-center gap-1.5 text-xs font-semibold tracking-[.07em] text-mu uppercase">
        <Icon name="info" class="text-[15px]" />
        Why this file
      </div>
      <For each={props.file.whys}>
        {(w) => (
          <div class="grid grid-cols-[18px_1fr] gap-x-1.5 [&+&]:mt-1.5">
            <Icon name="function" class="mt-px text-[16px] text-tx" />
            <Show when={w.symbol} fallback={<p class="selectable m-0 text-mu">{w.why}</p>}>
              <b class="truncate font-mono text-[13px] font-medium text-tx">{w.symbol}</b>
              <p class="selectable col-start-2 m-0 text-mu">{w.why}</p>
            </Show>
          </div>
        )}
      </For>
    </div>
  );
}

/** Long lists stop here, with a "N more" line. */
const OUTLINE_MAX = 12;

/** "In this file": the declarations the diff changes, with their lines; click one to jump there. */
function OutlineCard(props: { file: ReviewFile; items: OutlineItem[] }) {
  const s = useStore();
  const f = props.file;
  const [all, setAll] = createSignal(false);
  // Flags and drafts by diff line index, to mark the declarations that hold them.
  const marks = createMemo(() => {
    const idx = rowIndex(f.lines);
    const flags = f.flags.filter((fl) => fl.placed && !s.resolved().has(fl.id)).map((fl) => ({ flag: fl, at: idx.get(`new:${fl.line}`) ?? -1 }));
    const drafts = (s.draftsByFile().get(f.file) ?? []).filter((d) => d.status === "active").map((d) => idx.get(`${d.side}:${d.line}`) ?? -1);
    const rabbit = f.rabbit.filter((c) => c.placed && !s.rabbitDone(c)).map((c) => ({ comment: c, at: idx.get(`${c.side}:${c.line}`) ?? -1 }));
    return { flags, drafts, rabbit };
  });
  // A mark belongs to the innermost listed declaration around it (a method, not also its class).
  const owner = (at: number) => props.items.filter((o) => o.index <= at && at < o.end).at(-1);
  const shown = () => (all() ? props.items : props.items.slice(0, OUTLINE_MAX));
  return (
    <div class="text-[13px]">
      <div class="mt-0.5 mb-1 flex items-center gap-1.5 text-xs font-semibold tracking-[.07em] text-mu uppercase">
        <Icon name="format_list_bulleted" class="text-[15px]" />
        In this file
      </div>
      <For each={shown()}>
        {(o) => {
          const flag = () => marks().flags.find((m) => owner(m.at) === o)?.flag;
          const draft = () => marks().drafts.some((at) => owner(at) === o);
          const rabbit = () => marks().rabbit.find((m) => owner(m.at) === o)?.comment;
          return (
            <div
              role="button"
              tabIndex={0}
              class="flex w-full cursor-pointer items-center gap-2 rounded-full py-[3px] pr-2.5 pl-2 text-left font-mono hover:bg-hov"
              style={{ "padding-left": `${8 + o.depth * 14}px` }}
              title={`Go to ${o.name}, line ${o.line}`}
              onClick={() => s.go("review", { file: f.file, side: o.side, line: o.line })}
              onKeyDown={(e) => e.key === "Enter" && s.go("review", { file: f.file, side: o.side, line: o.line })}
            >
              <span class="min-w-[44px] text-[11px] font-medium text-mu">{o.kind}</span>
              <span class="min-w-0 flex-1 truncate text-tx">{o.name}</span>
              {/* The flag sits somewhere inside the block: its own button goes to the flagged line. */}
              <Show when={flag()}>
                {(fl) => (
                  <button
                    class="grid size-4 shrink-0 place-items-center rounded-full text-[11px] text-onfl hover:ring-2 hover:ring-ln"
                    style={{ background: flagColor(fl().kind) }}
                    title={`${fl().kind}, line ${fl().line}: go to the flag`}
                    aria-label={`${fl().kind} flag, line ${fl().line}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      s.goFlag(fl());
                    }}
                  >
                    <Icon name={FLAG_ICON[fl().kind]} />
                  </button>
                )}
              </Show>
              <Show when={rabbit()}>
                {(cr) => (
                  <button
                    class="grid size-4 shrink-0 place-items-center rounded-full text-[11px] text-onfl hover:ring-2 hover:ring-ln"
                    style={{ background: rabbitColor }}
                    title={`CodeRabbit, line ${cr().line}: ${cr().title}`}
                    aria-label={`CodeRabbit comment, line ${cr().line}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      s.goRabbit(cr());
                    }}
                  >
                    <Icon name={RABBIT_ICON} />
                  </button>
                )}
              </Show>
              <Show when={draft()}>
                <Icon name="edit_note" class="shrink-0 text-[14px] text-mu" />
              </Show>
              <em class="shrink-0 text-xs text-mu not-italic">{o.line}</em>
            </div>
          );
        }}
      </For>
      <Show when={props.items.length > OUTLINE_MAX}>
        <button class="mt-0.5 ml-2 text-xs text-mu hover:text-tx" onClick={() => setAll(!all())}>
          {all() ? "Show fewer" : `${props.items.length - OUTLINE_MAX} more`}
        </button>
      </Show>
    </div>
  );
}

/** Note header: round icon with a tick out to the separator, title, and where it points. */
function NoteHead(props: { color: string; on: string; icon: JSX.Element; title: JSX.Element; where: string; extra?: JSX.Element }) {
  return (
    <div class="relative flex h-6 items-center gap-2">
      <span class="absolute top-[11px] -left-[18px] h-0.5 w-3 rounded-sm" style={{ background: props.color }} />
      <span class="grid size-6 shrink-0 place-items-center rounded-full text-[15px]" style={{ background: props.color, color: props.on }}>
        {props.icon}
      </span>
      <b class="min-w-0 truncate font-semibold">{props.title}</b>
      <span class="ml-auto shrink-0 font-mono text-xs text-mu">{props.where}</span>
      {props.extra}
    </div>
  );
}

const noteBtn = "inline-flex items-center gap-1 rounded-full py-0.5 pr-2 pl-1.5 text-xs text-mu hover:bg-hov hover:text-tx";

function FlagNote(props: { flag: FlagItem }) {
  const s = useStore();
  const fl = props.flag;
  const done = () => s.resolved().has(fl.id);
  const where = fl.placed ? `line ${fl.line}` : "whole file";
  return (
    <Show
      when={!done()}
      fallback={
        <NoteHead
          color="var(--color-mu)"
          on="var(--color-code)"
          icon={<Icon name="check" />}
          title={<span class="strike text-mu capitalize">{fl.kind}</span>}
          where="resolved"
          extra={
            <button class="rounded-full px-[9px] py-px text-xs text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov" onClick={() => s.setFlagResolved(fl.id, false)}>
              Undo
            </button>
          }
        />
      }
    >
      <div class="text-sm">
        <NoteHead color={flagColor(fl.kind)} on="var(--color-onfl)" icon={<Icon name={FLAG_ICON[fl.kind]} />} title={<span class="capitalize">{fl.kind}</span>} where={where} />
        <p class="selectable mt-1 mb-0 ml-8">{fl.note}</p>
        <div class="mt-1.5 ml-8 flex flex-wrap gap-1">
          <button class={`${noteBtn} text-tx shadow-[inset_0_0_0_1px_var(--color-ln)]`} onClick={() => s.setFlagResolved(fl.id, true)}>
            <Icon name="check_circle" class="text-[14px] text-addt" />
            Resolve
          </button>
          <button class={noteBtn} title="Write a review comment from this flag; saving it resolves the flag" onClick={() => s.replyToFlag(fl)}>
            <Icon name="add_comment" class="text-[14px]" />
            Reply as draft
          </button>
        </div>
      </div>
    </Show>
  );
}

/** "line 64" or "lines 49–64"; for a comment off the diff, why it sits at the top. */
function rabbitWhere(c: RabbitItem): string {
  const lines = c.line === null ? null : c.startLine ? `lines ${c.startLine}–${c.line}` : `line ${c.line}`;
  if (c.placed) return lines!;
  if (c.outdated) return "outdated";
  return lines ? `${lines}, off the diff` : "whole file";
}

/** Long comments show this many lines until "Show all". */
const RABBIT_CLAMP = "line-clamp-6";

function RabbitNote(props: { comment: RabbitItem }) {
  const s = useStore();
  const c = props.comment;
  const done = () => s.rabbitDone(c);
  const [all, setAll] = createSignal(false);
  // "Show all" only when the clamp actually hides something; re-measured as the margin opens or resizes.
  const [over, setOver] = createSignal(false);
  const ro = new ResizeObserver(([e]) => {
    const el = e!.target as HTMLElement;
    if (!all()) setOver(el.scrollHeight > el.clientHeight + 1);
  });
  onCleanup(() => ro.disconnect());
  const clamp = (el: HTMLDivElement) => ro.observe(el);
  const title = (
    <>
      CodeRabbit
      <Show when={c.severity}>
        <span class="font-normal text-mu"> · {c.severity}</span>
      </Show>
    </>
  );
  const github = (
    <a class={noteBtn} href={c.url} target="_blank" rel="noopener noreferrer" title="Open this comment and its thread on GitHub">
      <Icon name="open_in_new" class="text-[14px]" />
      {c.replies ? plural(c.replies, "reply", "replies") : "GitHub"}
    </a>
  );
  return (
    <Show
      when={!done()}
      fallback={
        <div class="text-sm">
          <NoteHead
            color="var(--color-mu)"
            on="var(--color-code)"
            icon={<Icon name="check" />}
            title={<span class="strike text-mu">{c.title}</span>}
            where={c.resolved ? "resolved on GitHub" : "resolved"}
            extra={
              <Show when={!c.resolved}>
                <button class="rounded-full px-[9px] py-px text-xs text-tx shadow-[inset_0_0_0_1px_var(--color-ln)] hover:bg-hov" onClick={() => s.setFlagResolved(c.id, false)}>
                  Undo
                </button>
              </Show>
            }
          />
        </div>
      }
    >
      <div class="text-sm">
        <NoteHead color={rabbitColor} on="var(--color-onfl)" icon={<Icon name={RABBIT_ICON} />} title={title} where={rabbitWhere(c)} />
        <p class="selectable mt-1 mb-0 ml-8 font-semibold">{c.title}</p>
        <Show when={c.body}>
          <div class="ml-8">
            <div ref={clamp} class={all() ? undefined : RABBIT_CLAMP}>
              <Prose text={c.body} class="selectable mt-1 text-[13px] leading-[1.45] text-mu" />
            </div>
            <Show when={all() || over()}>
              <button class="mt-0.5 text-xs text-mu hover:text-tx" onClick={() => setAll(!all())}>
                {all() ? "Show less" : "Show all"}
              </button>
            </Show>
          </div>
        </Show>
        <Show when={c.tags.length}>
          <div class="mt-1 ml-8 text-xs text-mu">{c.tags.join(" · ")}</div>
        </Show>
        <div class="mt-1.5 ml-8 flex flex-wrap gap-1">
          <button class={`${noteBtn} text-tx shadow-[inset_0_0_0_1px_var(--color-ln)]`} title="Resolve here; GitHub is not changed" onClick={() => s.setFlagResolved(c.id, true)}>
            <Icon name="check_circle" class="text-[14px] text-addt" />
            Resolve
          </button>
          <button class={noteBtn} title="Write a review comment from this; saving it resolves the comment here" onClick={() => s.replyToRabbit(c)}>
            <Icon name="add_comment" class="text-[14px]" />
            Reply as draft
          </button>
          {github}
        </div>
      </div>
    </Show>
  );
}

function DraftNote(props: { draft: Draft }) {
  const s = useStore();
  const d = props.draft;
  const outdated = d.status === "outdated";
  return (
    <div class="text-sm">
      <NoteHead
        color="var(--color-tx)"
        on="var(--color-bg)"
        icon={<Icon name="edit_note" class="text-[17px]" />}
        title="Your draft"
        where={outdated ? `outdated, was line ${d.line}` : `line ${d.line}`}
      />
      <Show when={outdated}>
        <code class="mt-1 ml-8 block truncate rounded-md bg-hov px-2 font-mono text-xs leading-5 text-mu" title="The line this was written on; it's no longer in the diff">
          {d.lineText.trim() || "(blank line)"}
        </code>
      </Show>
      <p class="selectable mt-1 mb-0 ml-8 whitespace-pre-wrap text-mu">{d.body}</p>
      <div class="mt-1.5 ml-8 flex gap-1">
        <button class={noteBtn} onClick={() => s.editDraft(d)}>
          <Icon name="edit" class="text-[14px]" />
          Edit
        </button>
        <button class={noteBtn} onClick={() => s.deleteDraft(d)}>
          <Icon name="delete" class="text-[14px]" />
          Delete
        </button>
      </div>
    </div>
  );
}

function ComposerNote() {
  const s = useStore();
  const c = () => s.composer()!;
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void s.saveComposer();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      s.setComposer(null);
    }
  };
  return (
    <div class="text-sm">
      <NoteHead
        color="var(--color-pk)"
        on="var(--color-ink)"
        icon={<Icon name={c().editingId ? "edit" : "add_comment"} class="text-[15px]" />}
        title={c().editingId ? "Edit draft" : c().replyTo ? "Reply as draft" : "New comment"}
        where={`line ${c().line}`}
      />
      <div class="mt-1.5 ml-8">
        <textarea
          // Don't let focus scroll: the note is placed beside its line a moment later.
          ref={(el) => queueMicrotask(() => el.focus({ preventScroll: true }))}
          rows={4}
          class="block w-full resize-y rounded-xl border border-ln bg-code px-3 py-2 text-sm text-tx outline-none placeholder:text-mu focus:border-pk"
          placeholder="What should change here?"
          value={s.composerText()}
          onInput={(e) => s.setComposerText(e.currentTarget.value)}
          onKeyDown={onKeyDown}
        />
        <div class="mt-1.5 flex items-center gap-1.5">
          <span class="mr-auto text-[11px] text-mu">Ctrl+Enter saves</span>
          <button class={noteBtn} onClick={() => s.setComposer(null)}>
            Cancel
          </button>
          <button
            class="rounded-full bg-pk px-3 py-1 text-xs font-semibold text-ink disabled:opacity-50"
            disabled={!s.composerText().trim()}
            onClick={() => void s.saveComposer()}
          >
            {c().editingId ? "Update draft" : "Save draft"}
          </button>
        </div>
      </div>
    </div>
  );
}

function Marker(props: { item: NoteItem }) {
  const s = useStore();
  const it = props.item;
  const resolved = () => (it.kind === "flag" && s.resolved().has(it.flag.id)) || (it.kind === "rabbit" && s.rabbitDone(it.comment));
  const color = () =>
    resolved() ? "var(--color-mu)"
    : it.kind === "flag" ? flagColor(it.flag.kind)
    : it.kind === "rabbit" ? rabbitColor
    : it.kind === "composer" ? "var(--color-pk)"
    : "var(--color-tx)";
  const on = () =>
    resolved() ? "var(--color-code)"
    : it.kind === "flag" || it.kind === "rabbit" ? "var(--color-onfl)"
    : it.kind === "composer" ? "var(--color-ink)"
    : "var(--color-bg)";
  const label = () => {
    const where = it.line === null ? "whole file" : `line ${it.line}`;
    return it.kind === "flag" ? `${it.flag.kind}, ${where}` : it.kind === "rabbit" ? `CodeRabbit: ${it.comment.title}, ${where}` : it.kind === "draft" ? `Your draft, ${where}` : `New comment, ${where}`;
  };
  return (
    <button
      class="relative grid size-[26px] place-items-center rounded-full text-[15px]"
      style={{ background: color(), color: on() }}
      title={label()}
      aria-label={`${label()}. Show the context margin.`}
      onClick={() => s.setNotesOpen(true)}
    >
      <span class="absolute top-3 -left-3.5 h-0.5 w-2.5 rounded-sm" style={{ background: color() }} />
      <Icon name={resolved() ? "check" : it.kind === "flag" ? FLAG_ICON[it.flag.kind] : it.kind === "rabbit" ? RABBIT_ICON : it.kind === "draft" ? "edit_note" : "add_comment"} />
    </button>
  );
}

function EmptyDiff() {
  const s = useStore();
  return (
    <div class="grid place-items-center px-8 py-24 text-center text-mu">
      <Show when={s.review()} fallback={<p>Loading the diff…</p>}>
        <p class="m-0 text-lg font-semibold text-tx">Nothing to review</p>
        <p class="m-0">This PR has no file changes.</p>
      </Show>
    </div>
  );
}

function EndOfDiff() {
  const s = useStore();
  const left = () => s.files().filter((f) => !s.reviewed().has(f.file)).length;
  return (
    <div class="flex flex-col items-center gap-3 border-t border-ln px-8 pt-10 pb-24 text-center text-sm text-mu">
      <span>End of the diff. {left() ? `${plural(left(), "file")} not marked reviewed yet.` : "Every file is marked reviewed."}</span>
      <span class="flex flex-wrap justify-center gap-x-3 gap-y-1 text-xs">
        <span><Kbd>j</Kbd> <Kbd>k</Kbd> file</span>
        <span><Kbd>n</Kbd> next flag</span>
        <span><Kbd>r</Kbd> reviewed</span>
        <span><Kbd>x</Kbd> fold file</span>
        <span><Kbd>?</Kbd> ask</span>
      </span>
    </div>
  );
}

function Kbd(props: { children: string }) {
  return <kbd class="rounded-md bg-hov px-1.5 py-px font-mono text-[11px] font-medium text-tx">{props.children}</kbd>;
}
