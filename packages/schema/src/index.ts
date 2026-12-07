import { z } from "zod";
import { TIERS, VERDICT_LEVELS } from "./tiers";

export { TIER_ORDER, VERDICT_LEVELS, VERDICT_RANGES, type VerdictLevel } from "./tiers";

/** How much reviewer attention a change deserves. Ordered most → least. */
export const Tier = z.enum(TIERS);
export type Tier = z.infer<typeof Tier>;

export const FlagKind = z.enum([
  "uncertain", // the agent guessed
  "untested", // no test covers this
  "deviation", // differs from the plan / request
  "risky", // touches auth, money, data, security
]);
export type FlagKind = z.infer<typeof FlagKind>;

/** Something the change builds, as the user would name it. Files are grouped by these in the viewer. */
export const Feature = z.object({
  name: z.string().describe("2 to 4 words, e.g. \"Reminder scheduling\""),
  why: z.string().describe("One short sentence: what it does, in product terms"),
});
export type Feature = z.infer<typeof Feature>;

/** A reviewable unit: a whole file, or one symbol inside it. */
export const Section = z.object({
  file: z.string(),
  symbol: z.string().nullable().describe("Function/class/method name, or null for the whole file"),
  tier: Tier,
  why: z.string().describe("One short sentence: what changed and why it matters to a reviewer"),
  feature: z.string().nullable().describe("Name of the feature (from `features`) this section builds, or null for setup and plumbing that serves none"),
});
export type Section = z.infer<typeof Section>;

/** A flag as the model writes it: it quotes the line instead of numbering it, since diffs carry no line numbers per line. */
export const FlagDraft = z.object({
  file: z.string().nullable(),
  symbol: z.string().nullable(),
  kind: FlagKind,
  note: z.string(),
  quote: z
    .string()
    .nullable()
    .describe("The one added or unchanged line the flag is about, copied exactly from the diff without its leading + or space; null when it's about the whole file"),
});
export type FlagDraft = z.infer<typeof FlagDraft>;

/** A flag as cached and served: the quote resolved to a new-file line number (null when it's about the whole file or couldn't be found). */
export const Flag = FlagDraft.omit({ quote: true }).extend({ line: z.number().int().positive().nullable() });
export type Flag = z.infer<typeof Flag>;

/** Set once from what the PR changed; never moves during the review. See packages/cli/src/verdict.ts. */
export const Verdict = z.object({
  level: z.enum(VERDICT_LEVELS),
  score: z.number().int().min(0).max(100),
});
export type Verdict = z.infer<typeof Verdict>;

/** What the model returns. Kept separate so the prompt schema stays small. */
export const AnnotationDraft = z.object({
  summary: z.string().describe("One or two sentences describing the whole change"),
  features: z.array(Feature).describe("What the change builds, 1 to 5 items, most important first"),
  sections: z.array(Section).describe("Every changed file, in the order a reviewer should read them"),
  flags: z.array(FlagDraft),
});
export type AnnotationDraft = z.infer<typeof AnnotationDraft>;

/** What gets cached under `.git/changestack/reviews/` and served to the viewer. */
export const Annotation = AnnotationDraft.omit({ flags: true }).extend({
  version: z.literal(3),
  flags: z.array(Flag),
  verdict: Verdict,
  pr: z.number().int().positive().describe("Pull request number the annotation was made for"),
  base: z.string().describe("Full sha of the PR's base commit when the diff was fetched"),
  head: z.string().describe("Full sha of the PR's head commit when the diff was fetched"),
  /** sha256 of the diff text plus prompt version and model; the cache key. */
  diffHash: z.string(),
  createdAt: z.string(),
  model: z.string(),
  /** Tokens the classifier call used, as the harness reported them. */
  usage: z
    .object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number(), costUsd: z.number().nullable() })
    .optional(),
  /** Session transcripts that fed the classifier, if any were found. */
  transcripts: z.array(z.string()),
  /** Sections whose tier was forced up by a deterministic rule. */
  overrides: z.array(z.object({ file: z.string(), from: Tier, to: Tier, rule: z.string() })),
});
export type Annotation = z.infer<typeof Annotation>;

/** The PR being reviewed, as the viewer needs it. */
export const PrInfo = z.object({
  number: z.number().int().positive(),
  title: z.string(),
  url: z.string(),
  baseRefName: z.string(),
  headRefName: z.string(),
  baseRefOid: z.string(),
  headRefOid: z.string(),
});
export type PrInfo = z.infer<typeof PrInfo>;

/**
 * Where classification stands. It only runs when the reviewer asks (`idle` until then), since the
 * walkthrough is the main read and doesn't need it. The viewer polls while it is `classifying`.
 */
export const ClassifyStatus = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle"), files: z.number(), model: z.string() }),
  z.object({ state: z.literal("classifying"), startedAt: z.string(), files: z.number(), model: z.string(), detail: z.string() }),
  z.object({ state: z.literal("ready"), cached: z.boolean() }),
  z.object({ state: z.literal("error"), message: z.string() }),
]);
export type ClassifyStatus = z.infer<typeof ClassifyStatus>;

/** One CI check on the PR's head, as `gh pr checks` buckets it. */
export const CiCheck = z.object({
  name: z.string(),
  bucket: z.enum(["pass", "fail", "pending", "skipping", "cancel"]),
  url: z.string(),
});
export type CiCheck = z.infer<typeof CiCheck>;

/** The PR head's CI, summed up: any failure wins, then anything still running. */
export const CiStatus = z.object({
  state: z.enum(["passing", "failing", "pending", "none"]),
  checks: z.array(CiCheck),
  checkedAt: z.string(),
});
export type CiStatus = z.infer<typeof CiStatus>;

/** A test, type-check or lint command the agent ran in one of the PR's sessions. */
export const TestRun = z.object({
  command: z.string(),
  kind: z.enum(["test", "check"]),
  ok: z.boolean(),
  /** 1-based: which of the user's prompts in that session the run followed. */
  turn: z.number().int().nonnegative(),
  /** When the session started; tells runs from different sessions apart. */
  session: z.string(),
  at: z.string().nullable(),
});
export type TestRun = z.infer<typeof TestRun>;

/** Plain facts for the Briefing's Check first row. Gathered without the model, never cached. */
export const BriefingFacts = z.object({
  /** Null when `gh pr checks` couldn't be asked. */
  ci: CiStatus.nullable(),
  /** Oldest first. Empty when no session was found or none ran tests. */
  testRuns: z.array(TestRun),
  /** Test files the PR adds or changes. */
  testFiles: z.array(z.object({ file: z.string(), status: z.enum(["added", "modified"]) })),
});
export type BriefingFacts = z.infer<typeof BriefingFacts>;

/**
 * A comment from a review tool, shown in the Context margin beside the code. `source` says
 * which: CodeRabbit's review on GitHub, or a local analyzer (fallow) run on the PR's head.
 *
 * A CodeRabbit review comment, cleaned for the Context margin: its badges, title and prose,
 * without the collapsed analysis, suggestion and agent-prompt blocks (those stay on GitHub).
 * `line` is the new-file line (old-file for `side: "old"`), or null for a whole-file or
 * whole-PR comment. Comments CodeRabbit had to put in a review body ("outside diff range")
 * carry a line that usually isn't in the diff; the viewer puts those at the top of the file.
 */
export const CodeRabbitComment = z.object({
  id: z.string(),
  source: z.enum(["coderabbit", "fallow"]).default("coderabbit"),
  file: z.string().nullable(),
  side: z.enum(["old", "new"]),
  line: z.number().int().positive().nullable(),
  startLine: z.number().int().positive().nullable(),
  /** "Critical", "Major", "Minor", "Trivial", "Info", or null when CodeRabbit gave none. */
  severity: z.string().nullable(),
  /** The other badges, e.g. "Functional Correctness", "Quick win". */
  tags: z.array(z.string()),
  title: z.string(),
  /** Markdown prose: paragraphs, lists, `code` and fenced blocks. */
  body: z.string(),
  /** The comment on GitHub; null for a local analyzer's finding, which lives nowhere else. */
  url: z.string().nullable(),
  createdAt: z.string(),
  /** The thread is resolved on GitHub. */
  resolved: z.boolean(),
  /** Written against an earlier commit, and the code has moved on. */
  outdated: z.boolean(),
  /** Replies in the thread after CodeRabbit's comment. */
  replies: z.number().int().nonnegative(),
});
export type CodeRabbitComment = z.infer<typeof CodeRabbitComment>;

/** Payload of GET /api/review. */
export const ReviewPayload = z.object({
  pr: PrInfo,
  status: ClassifyStatus,
  annotation: Annotation.nullable(),
  diff: z.string(),
  /** Null until gathered, a second or so after startup. */
  facts: BriefingFacts.nullable(),
  /**
   * CodeRabbit's comments on the PR, fetched at startup, then what the repo's own analyzers
   * (fallow) found that the PR introduces; empty when neither had anything.
   */
  coderabbit: z.array(CodeRabbitComment),
});
export type ReviewPayload = z.infer<typeof ReviewPayload>;

/** What the reviewer saw when they marked a file reviewed; see the viewer's marks.ts. */
export const ReviewMark = z.object({
  /** Hash of the file's diff, ignoring line numbers. The mark holds while it matches. */
  sig: z.string(),
  /** Hashes of the added and removed lines, to point out the ones that are new since. */
  lines: z.array(z.string()),
});
export type ReviewMark = z.infer<typeof ReviewMark>;

const SeenFiles = z.object({ head: z.string(), files: z.array(z.string()) });

/** One PR's reviewed marks, kept across pushes and restarts. */
export const MarkSet = z.object({
  version: z.literal(1),
  files: z.record(z.string(), ReviewMark),
  /** The diff's files at the head where a mark last changed. */
  seen: SeenFiles.nullable(),
  /** The diff's files at the head before that one. */
  before: z.array(z.string()).nullable(),
});
export type MarkSet = z.infer<typeof MarkSet>;

/** Body of PUT /api/marks. */
export const MarksPatch = z.object({ set: z.record(z.string(), ReviewMark), unset: z.array(z.string()), seen: SeenFiles });
export type MarksPatch = z.infer<typeof MarksPatch>;

/** GET /api/ping. `head` is the commit this server shows; `latestHead` the PR's newest one GitHub reported. */
export const Ping = z.object({ ok: z.literal(true), head: z.string(), latestHead: z.string() });
export type Ping = z.infer<typeof Ping>;

/** Body of POST /api/submit's success response. */
export const SubmitResult = z.object({ url: z.string(), posted: z.number(), inBody: z.number() });
export type SubmitResult = z.infer<typeof SubmitResult>;

/**
 * Which set of drafts a review belongs to. PR reviews use `pr:<number>`, so each PR
 * keeps its own drafts; `branch:` and `detached:` remain valid for older files.
 */
export const DraftScope = z.string().regex(/^(branch|pr|detached):[^\0]{1,200}$/);
export type DraftScope = z.infer<typeof DraftScope>;

/**
 * A line comment the reviewer hasn't sent anywhere yet.
 * `side` + `line` say which line it sits on: `new` for added/context lines
 * (new-file numbering), `old` for deleted lines (old-file numbering).
 * `lineText` is the line's content when the draft was written. It lets the
 * viewer find the line again after the diff changes.
 */
export const Draft = z.object({
  id: z.string().min(1).max(64),
  file: z.string().min(1),
  side: z.enum(["old", "new"]),
  line: z.number().int().positive(),
  lineText: z.string(),
  body: z.string().min(1).max(20_000),
  /** `outdated` once the line can't be found in the current diff. The draft is kept, not deleted. */
  status: z.enum(["active", "outdated"]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Draft = z.infer<typeof Draft>;

/** On-disk drafts file, one per scope, under `.git/changestack/drafts/`. Also the GET /api/drafts payload. */
export const DraftSet = z.object({
  version: z.literal(1),
  scope: DraftScope,
  drafts: z.array(Draft),
});
export type DraftSet = z.infer<typeof DraftSet>;

// ---------------------------------------------------------------- chat

/** What a question is about: the whole PR, one file, or a run of lines in one file. */
export const ChatScope = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("pr") }),
  z.object({ kind: z.literal("file"), file: z.string().min(1).max(1000) }),
  z.object({
    kind: z.literal("lines"),
    file: z.string().min(1).max(1000),
    side: z.enum(["old", "new"]),
    start: z.number().int().positive(),
    end: z.number().int().positive(),
    /** The lines as the reviewer saw them, so the model needn't look them up. */
    text: z.string().max(20_000),
  }),
]);
export type ChatScope = z.infer<typeof ChatScope>;

/** A file the model read or searched while answering, shown as progress. */
export const ChatStep = z.object({ tool: z.string(), target: z.string(), done: z.boolean() });
export type ChatStep = z.infer<typeof ChatStep>;

export const ChatTurn = z.object({
  id: z.string(),
  question: z.string(),
  scope: ChatScope,
  askedAt: z.string(),
  /** Markdown; grows while the answer streams. */
  answer: z.string(),
  steps: z.array(ChatStep),
  state: z.enum(["answering", "done", "error"]),
  error: z.string().nullable(),
  model: z.string().nullable(),
});
export type ChatTurn = z.infer<typeof ChatTurn>;

export const ChatThread = z.object({
  id: z.string(),
  startedAt: z.string(),
  /** The PR head the answers read; a thread from an older head is kept but marked as such. */
  head: z.string(),
  turns: z.array(ChatTurn),
});
export type ChatThread = z.infer<typeof ChatThread>;

/** Kept per PR in `.git/changestack/chats/`; the last thread is the open one. */
export const ChatSet = z.object({ version: z.literal(1), pr: z.number().int(), threads: z.array(ChatThread) });
export type ChatSet = z.infer<typeof ChatSet>;

/* ---------- Walkthrough: the PR as steps, each a view of the code beside the code itself ---------- */

/** What a step is about. Sets its pill and which views make sense. */
export const StepKind = z.enum(["contract", "flow", "access", "states", "money", "data", "other"]);
export type StepKind = z.infer<typeof StepKind>;

/** New-side lines of one changed file, inclusive. */
export const LineRef = z.object({
  file: z.string().describe("Path exactly as in the diff's <file path>"),
  start: z.number().int().describe("First line number, as printed at the start of the diff line"),
  end: z.number().int().describe("Last line number, inclusive; same as start for one line"),
});
export type LineRef = z.infer<typeof LineRef>;

export const PseudoLine = z.object({
  indent: z.number().int().min(0).max(4).describe("Nesting depth: 0 top level, 1 inside an if/loop, …"),
  text: z.string().describe("Plain words for what these lines do, at most ~15 words. **bold** the key word if one matters"),
  refs: z.array(LineRef).describe("The exact lines this pseudocode line describes; empty only for a line about something the code lacks"),
});
export type PseudoLine = z.infer<typeof PseudoLine>;

export const SequenceDiagram = z.object({
  participants: z.array(z.string()).describe("2 to 5 actors left to right, e.g. Caller, Top-ups, Postgres, Stripe"),
  messages: z.array(
    z.object({
      from: z.string().describe("One of participants"),
      to: z.string().describe("One of participants; the same as from for work done locally"),
      label: z.string().describe("What is sent or done, at most ~6 words"),
      note: z.string().nullable().describe("A short second line, or null"),
      reply: z.boolean().describe("True for a response to an earlier message"),
      branch: z
        .string()
        .nullable()
        .describe("When the message happens only on one path, that path's label, e.g. \"If it already has a payment\" or \"Otherwise\"; consecutive messages share it. Null on the main path"),
      refs: z.array(LineRef),
    }),
  ),
});
export type SequenceDiagram = z.infer<typeof SequenceDiagram>;

export const StateDiagram = z.object({
  states: z.array(z.string()).describe("Every status value, as spelled in the code"),
  final: z.array(z.string()).describe("States nothing leaves"),
  transitions: z.array(
    z.object({
      from: z.string(),
      to: z.string(),
      label: z.string().describe("What triggers it, at most ~4 words. from = to for an event that leaves the state as it is"),
      movesMoney: z.boolean(),
      built: z.boolean().describe("False for a transition the session or spec expects but the code doesn't have"),
      refs: z.array(LineRef),
    }),
  ),
});
export type StateDiagram = z.infer<typeof StateDiagram>;

export const ExampleTable = z.object({
  columns: z.array(z.string()).describe("First column names the case; others show values, e.g. Balance"),
  rows: z.array(
    z.object({
      cells: z.array(z.string()).describe("One per column. Show a change as `before → after`"),
      refs: z.array(LineRef),
    }),
  ),
  note: z.string().nullable().describe("One sentence on units or assumptions, or null"),
});
export type ExampleTable = z.infer<typeof ExampleTable>;

const SchemaChange = z.enum(["added", "changed", "removed", "unchanged"]);

export const SchemaDiagram = z.object({
  tables: z
    .array(
      z.object({
        name: z.string().describe("As spelled in the code, without quotes or schema prefix"),
        change: SchemaChange.describe("unchanged for a table shown only because a changed one points at it"),
        columns: z
          .array(
            z.object({
              name: z.string(),
              type: z.string().describe("Short, as written: uuid, text, timestamptz, int, jsonb"),
              key: z.enum(["pk", "fk", "unique", "none"]),
              nullable: z.boolean(),
              change: SchemaChange,
              note: z.string().nullable().describe("A default, check or generated value worth knowing, at most ~6 words, or null"),
              refs: z.array(LineRef),
            }),
          )
          .describe("A new table: all its columns. Otherwise every added, changed or removed column, plus the keys and columns the relations use"),
        rules: z
          .array(z.object({ text: z.string().describe("An index, constraint or trigger, at most ~10 words, e.g. \"unique userId where type = user.created\""), refs: z.array(LineRef) }))
          .describe("Indexes, constraints and triggers on this table that the PR adds or changes"),
        refs: z.array(LineRef),
      }),
    )
    .describe("1 to 8 tables"),
  relations: z.array(
    z.object({
      from: z.string().describe("table.column holding the reference"),
      to: z.string().describe("table.column it points at"),
      note: z.string().nullable().describe("e.g. \"on delete cascade\", or null"),
      refs: z.array(LineRef),
    }),
  ),
});
export type SchemaDiagram = z.infer<typeof SchemaDiagram>;

export const StepDraft = z.object({
  title: z.string().describe("2 to 5 words, as the user would name the behaviour, e.g. \"Crediting the account\""),
  kind: StepKind,
  purpose: z.string().describe("What this piece is supposed to do, in plain words, 1 to 3 sentences"),
  refs: z.array(LineRef).describe("All the lines a reviewer needs to read for this step"),
  pseudocode: z.array(PseudoLine),
  sequence: SequenceDiagram.nullable().describe("A flow between actors; required for a money step that writes, showing begin, each write and commit"),
  states: StateDiagram.nullable(),
  example: ExampleTable.nullable(),
  schema: SchemaDiagram.nullable().describe("Tables, columns, keys and relations a step creates or changes"),
});
export type StepDraft = z.infer<typeof StepDraft>;

/** What sort of thing a piece is, so the diagram can draw a database as a database. */
export const ComponentKind = z
  .enum(["entry", "code", "screen", "job", "database", "external"])
  .describe(
    "entry: what starts the work, drawn on the top row: an API route or handler group, an incoming webhook, a scheduler tick, a CLI command, a user action; code: a module or service in this codebase; screen: a page, screen or UI a person sees; job: something that runs on a schedule or in the background; database: a database, table, cache, file store or on-device storage; external: a third-party service or API outside this codebase",
  );
export type ComponentKind = z.infer<typeof ComponentKind>;

/** For walkthroughs cached before pieces had a kind: a guess from the name, good enough to draw. */
export function guessKind(c: { name: string; change: string; files: string[] }): ComponentKind {
  const n = c.name.toLowerCase();
  if (/postgres|mysql|sqlite|maria|mongo|redis|dynamo|database|\bdb\b|table|storage|store$|bucket|\bs3\b|cache|ledger/.test(n)) return "database";
  if (/\b(job|cron|worker|scheduler|cleanup|rotation|sweeper|queue consumer)\b/.test(n)) return "job";
  if (/screen|page|view|\bui\b|dashboard|modal|sheet|form/.test(n)) return "screen";
  if (/google|stripe|github|apple|twilio|sendgrid|\baws\b|firebase|openai|anthropic|slack|paypal|auth0|okta|mailgun|resend/.test(n)) return "external";
  return "code";
}

/** The page before the steps: the PR from above, so the steps have somewhere to hang. */
export const Overview = z.object({
  title: z.string().describe("The architecture as one claim, 4 to 9 words, e.g. \"Ledger core with feature services on top\""),
  takeaway: z.string().describe("What the shape guarantees, 1 to 2 sentences, e.g. \"Only the ledger changes balances; each feature service owns its own records.\""),
  summary: z.string().describe("What the PR does and why, 2 to 4 sentences, for a reader who has never seen this codebase"),
  before: z.string().describe("How the system behaved before this PR, from a user's or caller's point of view, 1 to 2 sentences"),
  after: z.string().describe("What is different once it lands, 1 to 2 sentences"),
  components: z
    .array(
      z.object({
        name: z.string().describe("A short name for a piece of the system, 1 to 3 words, e.g. \"Top-up API\", \"Ledger\", \"Stripe\""),
        role: z.string().describe("What it does in this change, one sentence, at most ~20 words"),
        tagline: z.string().describe("Drawn under the name in its box: 2 to 4 things it does, joined by \" · \", in the code's own words where they're short, e.g. \"Move(from, to, amt) · Σ = 0\", \"open · search · balance\". At most ~32 characters. Empty for a table or an entry point"),
        note: z.string().describe("Drawn small under the box: the one thing a reviewer should notice about it, at most ~24 characters, e.g. \"+ stripe_clearing row\", \"+ processed_events\", \"Paymob later\". Empty for most pieces"),
        kind: ComponentKind,
        focus: z.boolean().describe("True for the one piece this PR is really about, the core the rest leans on. At most one"),
        built: z.boolean().describe("False for a piece the PR or session plans but doesn't build yet (drawn dashed); true otherwise"),
        change: z.enum(["added", "changed", "unchanged"]).describe("added: the PR creates it; changed: the PR edits it; unchanged: shown only because a changed piece talks to it"),
        files: z.array(z.string()).describe("Changed files that make up this piece, paths exactly as in the diff; empty for an unchanged or external piece"),
      }),
    )
    .describe("3 to 12 pieces: entry points, services, tables, screens, external APIs. Group code by what it does, not one per file; each table its own piece"),
  connections: z
    .array(
      z.object({
        from: z.string().describe("One of components, by name"),
        to: z.string().describe("One of components, by name"),
        label: z.string().describe("What passes or happens, 1 to 3 words, e.g. \"debit + credit\", \"status\", \"insert\""),
        critical: z.boolean().describe("True for the few connections on the path that matters most, such as the one that moves money or checks access; false for the rest"),
      }),
    )
    .describe("How the pieces talk, in the direction of the call or the data. Every component in at least one"),
  concepts: z
    .array(z.object({ term: z.string(), meaning: z.string().describe("One sentence, plain words") }))
    .describe("0 to 6 domain or codebase terms the steps rely on that a newcomer wouldn't know"),
  schema: SchemaDiagram.nullable().describe(
    "When the PR creates or changes tables: all of them in one diagram, across every step, with their relations. Null when no table changes",
  ),
});
export type Overview = z.infer<typeof Overview>;

/** What the model returns. */
export const WalkthroughDraft = z.object({
  overview: Overview.describe("The big picture, read before the steps"),
  steps: z.array(StepDraft).describe("1 to 8 steps, in the order a reviewer should read them; fewer rather than padding"),
});
export type WalkthroughDraft = z.infer<typeof WalkthroughDraft>;

/** How many line references survived the check against the diff. */
export const RefReport = z.object({ total: z.number(), exact: z.number(), clamped: z.number(), dropped: z.number(), stepsDropped: z.number() });
export type RefReport = z.infer<typeof RefReport>;

/** What gets cached under `.git/changestack/walkthroughs/` and served to the viewer. */
export const Walkthrough = WalkthroughDraft.extend({
  version: z.literal(1),
  pr: z.number().int().positive(),
  head: z.string(),
  diffHash: z.string(),
  createdAt: z.string(),
  model: z.string(),
  usage: z
    .object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number(), costUsd: z.number().nullable() })
    .optional(),
  transcripts: z.array(z.string()),
  refs: RefReport,
});
export type Walkthrough = z.infer<typeof Walkthrough>;

/** Where the PR's walkthrough stands. It is written when the PR opens, unless cached. */
export const WalkthroughStatus = z.discriminatedUnion("state", [
  z.object({ state: z.literal("idle"), model: z.string() }),
  z.object({ state: z.literal("writing"), model: z.string(), startedAt: z.string() }),
  z.object({ state: z.literal("ready"), walkthrough: Walkthrough }),
  z.object({ state: z.literal("error"), model: z.string(), message: z.string() }),
]);
export type WalkthroughStatus = z.infer<typeof WalkthroughStatus>;
