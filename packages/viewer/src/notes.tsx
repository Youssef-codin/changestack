import { createSignal, type JSX, onCleanup, Show } from "solid-js";
import { Icon } from "./icons";
import { FLAG_ICON, type FlagItem, flagColor, noteSource, type RabbitItem } from "./model";
import { Prose } from "./prose";
import { useStore } from "./store";
import { plural } from "./ui";
import type { Draft } from "@changestack/schema";

/** The cards for flags, CodeRabbit comments, drafts and the comment box: the Review margin and the Walkthrough's code both show them. */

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

export function FlagNote(props: { flag: FlagItem }) {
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

export function RabbitNote(props: { comment: RabbitItem }) {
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
  const src = noteSource(c);
  const title = (
    <>
      {src.name}
      <Show when={c.severity}>
        <span class="font-normal text-mu"> · {c.severity}</span>
      </Show>
    </>
  );
  const github = (
    <Show when={c.url}>
      {(url) => (
        <a class={noteBtn} href={url()} target="_blank" rel="noopener noreferrer" title="Open this comment and its thread on GitHub">
          <Icon name="open_in_new" class="text-[14px]" />
          {c.replies ? plural(c.replies, "reply", "replies") : "GitHub"}
        </a>
      )}
    </Show>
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
        <NoteHead color={src.color} on="var(--color-onfl)" icon={<Icon name={src.icon} />} title={title} where={rabbitWhere(c)} />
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
          <button class={`${noteBtn} text-tx shadow-[inset_0_0_0_1px_var(--color-ln)]`} title={c.url ? "Resolve here; GitHub is not changed" : "Resolve here"} onClick={() => s.setFlagResolved(c.id, true)}>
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

export function DraftNote(props: { draft: Draft }) {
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

export function ComposerNote() {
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
