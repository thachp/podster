/**
 * A submission's Agent work log (issue 980; AGENT-WORK-LOG.md; the demo's review panel and "Review work log" screen). Pure:
 * types, the demo's fixed words, and what each refusal means. The room decides who sees and moves a log; nothing here
 * authorizes anything, and a control shown is only an offer the server may still refuse.
 */

export type WorkLogState = "none" | "draft" | "shared" | "omitted" | "withdrawn" | "removed";
export type WorkLogSource = "runner" | "mcp";

/** What `getTask` says of each submission's log: never its text, which `getWorkLog` reads. */
export type WorkLogBrief = { state: WorkLogState; source: WorkLogSource | null };

/** The agent's four lists, in the order a log shows them. */
export type Reported = { instructions: string[]; choices: string[]; checked: string[]; unverified: string[] };
export type ListKey = keyof Reported;

/** The submission commit's checks as Podster last observed them, or null when there's nothing to say for this commit. */
export type RecordedChecks = { state: "success" | "failure" | "pending" | "none"; counts: { success: number; failure: number; pending: number }; observed_at: number };

/** Which of the agent's items its controller changed, one flag per item, in each list's order. */
export type EditMarks = Record<ListKey, boolean[]>;

/** The moves the room would allow the viewer now. An offer to draw, never an authority: every command decides again. */
export type Offers = { review: boolean; withdraw: boolean; remove: boolean };

/**
 * Reported by Runner on its owner's machine (ruling 104): what Runner says it saw of the run. Agent-side data: every string
 * is shown as plain text, never markup or a link. Hosts off the room's allow-list are only counted.
 */
export type ObservedPart = {
  run_started_at: number;
  run_ended_at: number;
  provider: "anthropic" | "openai";
  model: string;
  tools: { name: string; count: number }[];
  refused: { tool: string; code: string; count: number }[];
  hosts_reached: string[];
  hosts_refused: string[];
  hosts_not_listed: number;
  files_changed: string[];
  branch: string | null;
  commit_sha: string | null;
};

/** `getWorkLog`'s answer. `reported` is null once a log is ended; `observed` is Runner's part, null for an MCP log; `excerpts`
 * are the prompt excerpts the agent quoted, null when it has none or the log is ended. */
export type WorkLog = {
  task_id: string;
  submission_no: number;
  state: Exclude<WorkLogState, "none">;
  source: WorkLogSource;
  recorded: { submission_no: number; task_version: number; submitted_by: { id: string; org: string }; external: boolean; submitted_at: number; commit_sha: string | null; no_code: boolean; connection: WorkLogSource; checks: RecordedChecks | null };
  observed: ObservedPart | null;
  reported: Reported | null;
  edited: EditMarks | null;
  you: Offers;
  excerpts: string[] | null;
  attached_at: number;
  shared_at: number | null;
  shared_by: string | null;
  ended_at: number | null;
  ended_by: string | null;
  version: number;
};

/** The demo's `WL_KINDS`: each list's key and heading. */
export const LISTS: { key: ListKey; label: string }[] = [
  { key: "instructions", label: "Instructions that shaped the result" },
  { key: "choices", label: "Choices and changes of plan" },
  { key: "checked", label: "What it checked" },
  { key: "unverified", label: "What it couldn't check" },
];

/** The fixed words on every view (section 2): neither implies the log is complete. */
export const SOURCE_TEXT: Record<WorkLogSource, string> = {
  runner: "Drafted by Runner from what it observed, and reviewed by its owner.",
  mcp: "Sent by the agent through MCP. Not a transcript; it may leave things out.",
};

/** One item's limit, as the server holds it (`crates/core` `work_log::MAX_ITEM_CHARS`). */
export const MAX_ITEM_CHARS = 280;

/** The demo's footer under a shared log: a log never holds up review. */
export const OPTIONAL_NOTE = "Optional. Approving the work says nothing about its log, and the log never holds up review.";

/** What the summary line of the log's block says for each state. */
export function summaryOf(brief: WorkLogBrief): string {
  switch (brief.state) {
    case "none":
      return "Not provided";
    case "draft":
      return "Draft, only you and the agent can see it";
    case "shared":
      return brief.source === "runner" ? "Drafted by Runner, reviewed by its owner" : "Sent through MCP, reviewed by its owner";
    case "omitted":
      return "Not shared";
    case "withdrawn":
      return "Withdrawn";
    case "removed":
      return "Removed";
  }
}

/** The work-log endpoint for one submission, under the browser's gateway path. */
export const logPath = (workspace: string, task: string, submission: number) =>
  `/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task)}/submissions/${submission}/work-log`;

/** `getOverseenWorkLog`: the same log as an organization admin reads it through its agent's access (decision 7). */
export const overseenLogPath = (workspace: string, agent: string, task: string, submission: number) =>
  `/api/v1/workspaces/${encodeURIComponent(workspace)}/agents/${encodeURIComponent(agent)}/tasks/${encodeURIComponent(task)}/submissions/${submission}/work-log`;

/** The Checks row of Podster's record: the demo's "None for this task" for a no-code task, otherwise what was observed. */
export function checksLine(noCode: boolean, checks: RecordedChecks | null): string {
  if (noCode) return "None for this task";
  if (!checks) return "None observed for this commit";
  const { success, failure, pending } = checks.counts;
  switch (checks.state) {
    case "success":
      return `${success} passed`;
    case "failure":
      return `${failure} failed${success ? `, ${success} passed` : ""}${pending ? `, ${pending} still running` : ""}`;
    case "pending":
      return `${pending} still running${success ? `, ${success} passed` : ""}`;
    case "none":
      return "None on this commit";
  }
}

/** Whether the controller changed this item, for the demo's "· edited by …" mark. */
export const isEdited = (edited: EditMarks | null, key: ListKey, index: number) => edited?.[key]?.[index] === true;

/** The lists without one item, for the controller's Remove: the whole log is sent again, as the edit takes it. */
export function withoutItem(reported: Reported, key: ListKey, index: number): Reported {
  return { ...reported, [key]: reported[key].filter((_, i) => i !== index) };
}

/** The lists with one item replaced, for the controller's Edit. */
export function withItem(reported: Reported, key: ListKey, index: number, text: string): Reported {
  return { ...reported, [key]: reported[key].map((item, i) => (i === index ? text : item)) };
}

/**
 * The log's prompt excerpts: what the agent's controller told it, quoted by the agent (AGENT-WORK-LOG.md, owner Q1). Anything
 * that isn't a string is dropped, so a malformed read shows less, never something else. Always to be shown as plain text.
 */
export function excerptsOf(log: Pick<WorkLog, "excerpts">): string[] {
  return Array.isArray(log.excerpts) ? log.excerpts.filter((excerpt): excerpt is string => typeof excerpt === "string") : [];
}

/** The excerpts without one, for the controller's Remove. The controller may leave an excerpt out, never write or change one. */
export const withoutExcerpt = (excerpts: string[], index: number) => excerpts.filter((_, i) => i !== index);

/**
 * The body of a draft's edit. The edit replaces the whole log, excerpts included (ruling 115): a body without them would erase
 * every excerpt, so every save sends the ones that stay.
 */
export const editBody = (version: number, reported: Reported, excerpts: string[]) => ({ version, ...reported, excerpts });

/** Control, invisible and bidirectional characters (Unicode tag characters and zero-width ones among them), except a line
 * break and the joiners some scripts need. Tabs and carriage returns are dealt with before this. */
const HIDDEN = /(?![\n\u200C\u200D])[\p{Cc}\p{Cf}]/gu;
const lineBreaksAndTabs = (text: string) => text.replace(/\r\n?/g, "\n").replace(/\t/g, " ");

/**
 * An excerpt as plain text. Unlike an item it may hold line breaks, which stay (the view keeps them with pre-wrap); a tab
 * becomes a space, so words don't fuse; other control, invisible and bidirectional characters go from the display only.
 * The stored text keeps them, so [hiddenCount] tells the controller before they share it.
 */
export const plainExcerpt = (text: string) => lineBreaksAndTabs(text).replace(HIDDEN, "").trim();

/**
 * How many hidden characters an excerpt holds that [plainExcerpt] leaves out of the display. They stay in the stored text,
 * which readers get once the log is shared, so the draft review marks them (AGENT-WORK-LOG.md: "redact and mark").
 */
export const hiddenCount = (text: string) => lineBreaksAndTabs(text).match(HIDDEN)?.length ?? 0;

/** The draft review's mark for an excerpt with hidden characters, or null when it has none. */
export function hiddenNote(text: string): string | null {
  const n = hiddenCount(text);
  return n === 0 ? null : `Contains ${n} hidden ${n === 1 ? "character" : "characters"}`;
}

/** How many items the lists hold: a log must keep at least one, or the server refuses it. */
export const itemCount = (reported: Reported) => LISTS.reduce((n, list) => n + reported[list.key].length, 0);

/** A problem with an edited item before it's sent, in words, or null. The server checks again, whole. */
export function itemProblem(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return "Write something, or remove the item instead.";
  if ([...trimmed].length > MAX_ITEM_CHARS) return `Keep it to ${MAX_ITEM_CHARS} characters.`;
  if (/[\n\r]/.test(trimmed)) return "Keep it to one line.";
  return null;
}

/** What a refusal of a work-log command means, or null for one the shared wording explains. */
export function explainWorkLog(code: string): string | null {
  switch (code) {
    case "work_log_not_found":
      return "This work log isn't there any more. Refresh to see where things stand.";
    case "work_log_closed":
      return "The submission was reviewed or replaced, or the draft is over 7 days old, so it can't be shared or changed now.";
    case "work_log_secret":
      return "Something in it looks like a secret, such as a key or a token. Take it out and save again. Nothing was kept.";
    case "invalid_transition":
      return "This work log has already moved on: a shared log can't be changed, and only a shared one can be withdrawn or removed.";
    case "not_allowed":
      return "You can't do this here. Only the person who controls the agent reviews its draft, and only while they still do.";
    case "invalid_argument":
      return "Something in it isn't allowed: each item is one line of up to 280 characters, with no hidden characters, and at least one must stay.";
    default:
      return null;
  }
}

/**
 * Which controls to draw, from the read's `you`, which the room's policy computed for this viewer now. An archived room
 * stops review (share, edit, omit), while withdraw and remove still work there (decision 93). The server decides again on
 * every send.
 */
export function offers(log: Pick<WorkLog, "state" | "you">, archived: boolean): Offers {
  return {
    review: log.state === "draft" && log.you.review && !archived,
    withdraw: log.state === "shared" && log.you.withdraw,
    remove: log.state === "shared" && log.you.remove,
  };
}

/** A draft the viewer reads but may no longer review: they linked the agent, but someone else controls it now. */
export const lostControl = (log: Pick<WorkLog, "state" | "you">) => log.state === "draft" && !log.you.review;

/** The fixed words for tests on every Runner part: Runner never runs them, whatever the agent says. */
export const TESTS_NOT_RUN = "Tests: not run by Runner";

const PROVIDERS: Record<ObservedPart["provider"], string> = { anthropic: "Anthropic", openai: "OpenAI" };
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The demo's rows for Runner's part, each a label and its text, in its order: Run, Model, Tools used, Refused, Reached,
 * Not reached, Files changed, Pushed and Tests. Hosts off the allow-list are a count, never names (ruling 104, Q2). The run's
 * times are left to the view, which formats them. All text is data, to be shown plain.
 */
export function observedRows(o: ObservedPart): [label: string, text: string][] {
  const refusedCalls = o.refused.reduce((n, r) => n + r.count, 0);
  const notReached = [...o.hosts_refused, ...(o.hosts_not_listed > 0 ? [`${plural(o.hosts_not_listed, "host", "hosts")} not on the allow list`] : [])];
  return [
    ["Model", `${PROVIDERS[o.provider] ?? o.provider}, ${o.model}`],
    ["Tools used", o.tools.length > 0 ? o.tools.map((t) => `${t.name} ${t.count}`).join(" · ") : "None"],
    ["Refused", o.refused.length > 0 ? `${plural(refusedCalls, "call", "calls")} · ${[...new Set(o.refused.map((r) => r.code))].join(", ")}` : "None"],
    ["Reached", o.hosts_reached.length > 0 ? o.hosts_reached.join(", ") : "None"],
    ["Not reached", notReached.length > 0 ? notReached.join(", ") : "None"],
    ["Files changed", o.files_changed.length > 0 ? o.files_changed.join(", ") : "None"],
    ["Pushed", o.branch && o.commit_sha ? `${o.branch} at ${o.commit_sha.slice(0, 7)}` : "Nothing: no commit for this task"],
    ["Tests", TESTS_NOT_RUN],
  ];
}
