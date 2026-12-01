import type { ClassifyStatus } from "@changestack/schema";
import { createSignal, Match, Show, Switch } from "solid-js";
import { Briefing } from "./Briefing";
import { Icon } from "./icons";
import { Menu } from "./Menu";
import { Review } from "./Review";
import { Walkthrough } from "./Walkthrough";
import { createStore, StoreProvider, useStore } from "./store";
import { SubmitDrawer } from "./Submit";
import { Tooltip } from "./Tooltip";
import { plural, TopBar } from "./ui";

/** Three screens: the Walkthrough opens first, the Briefing sums the PR up, Review is the diff. Submit is a drawer over any. */
export function App() {
  const store = createStore();
  return (
    <StoreProvider value={store}>
      <Switch>
        <Match when={store.screen() === "briefing"}>
          <Briefing />
        </Match>
        <Match when={store.screen() === "review" && store.waiting()}>
          <Classifying />
        </Match>
        <Match when={store.screen() === "review"}>
          <Review />
        </Match>
        <Match when={store.screen() === "walkthrough"}>
          <Walkthrough />
        </Match>
      </Switch>
      <SubmitDrawer />
      <OfflineBanner />
      <NewCommitsBanner />
      <ErrorToast />
      <Tooltip />
      <Menu />
    </StoreProvider>
  );
}

/** The CLI is gone: nothing saves until it runs again. Clears itself when it comes back. */
function OfflineBanner() {
  const s = useStore();
  return (
    <Show when={s.offline()}>
      <div
        class="fade-in fixed bottom-4 left-1/2 z-[55] flex max-w-[min(640px,calc(100vw-32px))] -translate-x-1/2 items-center gap-3 rounded-full bg-ink py-2 pr-4 pl-3 text-sm text-white shadow-lg"
        role="alert"
      >
        <Icon name="cloud_off" class="shrink-0 text-[18px] text-pk" />
        <span class="min-w-0">
          <b class="font-semibold">changestack stopped.</b> Drafts can't save until you run{" "}
          <code class="font-mono text-[13px]">changestack {s.pr()?.number ?? ""}</code> again.
        </span>
      </div>
    </Show>
  );
}

/** The diff screen while the model is still sorting it. */
function Classifying() {
  const s = useStore();
  const status = () => s.status() as Extract<ClassifyStatus, { state: "classifying" }>;
  const elapsed = () => Math.max(0, Math.round((s.now() - Date.parse(status().startedAt)) / 1000));
  return (
    <div class="flex h-dvh flex-col">
      <TopBar />
      <div class="grid flex-1 place-content-center justify-items-center gap-3 px-6 text-center" role="status">
        <Icon name="progress_activity" class="spin text-[44px] text-pk" />
        <h1 class="m-0 text-2xl font-semibold">Sorting the diff…</h1>
        <p class="m-0 max-w-[60ch] text-mu">
          Classifying {plural(status().files, "file")} with {status().model}, {elapsed()}s. {status().detail}
        </p>
        <button class="mt-2 text-sm text-mu underline underline-offset-2 hover:text-tx" onClick={s.readWithoutTiers}>
          Read it now without tiers
        </button>
      </div>
    </div>
  );
}

/** The PR moved on: offer to load its new commits in place. */
function NewCommitsBanner() {
  const s = useStore();
  const [dismissed, setDismissed] = createSignal<string | null>(null);
  return (
    // The offline banner takes the same spot and matters more.
    <Show when={!s.offline() && s.newHead() && s.newHead() !== dismissed() ? s.newHead() : null}>
      {(head) => (
        <div
          class="fade-in fixed bottom-4 left-1/2 z-[45] flex w-max max-w-[min(680px,calc(100vw-32px))] -translate-x-1/2 items-center gap-3 rounded-2xl bg-ink py-2 pr-2 pl-4 text-sm text-white shadow-lg"
          role="status"
        >
          <Icon name="refresh" class={`shrink-0 text-[18px] text-pk ${s.reloading() ? "spin" : ""}`} />
          <span class="min-w-0">
            <b class="font-semibold">This PR has new commits</b> ({head().slice(0, 7)}).
          </span>
          <button
            class="shrink-0 rounded-full bg-white/10 px-3 py-1 font-semibold hover:bg-white/20 disabled:opacity-60"
            disabled={s.reloading()}
            onClick={() => void s.loadNewCommits()}
          >
            {s.reloading() ? "Loading…" : "Load them"}
          </button>
          <button class="grid size-7 shrink-0 place-items-center rounded-full text-[16px] hover:bg-white/10" title="Dismiss" onClick={() => setDismissed(head())}>
            <Icon name="close" />
          </button>
        </div>
      )}
    </Show>
  );
}

function ErrorToast() {
  const s = useStore();
  return (
    // While the CLI is gone, the banner already says why saving fails.
    <Show when={!s.offline() && s.error()}>
      <div class="fixed bottom-4 left-1/2 z-50 flex max-w-[min(640px,calc(100vw-32px))] -translate-x-1/2 items-center gap-3 rounded-2xl bg-ink py-2.5 pr-2.5 pl-4 text-sm text-white shadow-lg" role="alert">
        <Icon name="error" class="text-[18px] text-pk" />
        <span class="min-w-0 flex-1">{s.error()}</span>
        <button class="grid size-7 place-items-center rounded-full text-[16px] hover:bg-white/10" title="Dismiss" onClick={() => s.setError(null)}>
          <Icon name="close" />
        </button>
      </div>
    </Show>
  );
}
