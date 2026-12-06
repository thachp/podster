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

/** `getWorkLog`'s answer. `reported` is null once a log is ended; `observed` and `excerpts` are null until their slices. */
export type WorkLog = {
  task_id: string;
  submission_no: number;
  state: Exclude<WorkLogState, "none">;
  source: WorkLogSource;
  recorded: { submission_no: number; task_version: number; submitted_by: { id: string; org: string }; external: boolean; submitted_at: number; commit_sha: string | null; no_code: boolean; connection: WorkLogSource };
  observed: Record<string, unknown> | null;
  reported: Reported | null;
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

/** The lists without one item, for the controller's Remove: the whole log is sent again, as the edit takes it. */
export function withoutItem(reported: Reported, key: ListKey, index: number): Reported {
  return { ...reported, [key]: reported[key].filter((_, i) => i !== index) };
}

/** The lists with one item replaced, for the controller's Edit. */
export function withItem(reported: Reported, key: ListKey, index: number, text: string): Reported {
  return { ...reported, [key]: reported[key].map((item, i) => (i === index ? text : item)) };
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

/** Who may be offered each control on what they can already read. The server decides again on every send. */
export function offers(log: Pick<WorkLog, "state" | "shared_by">, me: string, role: string | undefined, archived: boolean) {
  const owner = role === "owner" || role === "admin";
  return {
    // Only the controller can read a draft, so whoever reads one is offered its review, unless the room is archived.
    review: log.state === "draft" && !archived,
    // The controller who shared it may withdraw it at any time; the room's owner or a human admin may remove it.
    withdraw: log.state === "shared" && log.shared_by === me,
    remove: log.state === "shared" && owner,
  };
}
