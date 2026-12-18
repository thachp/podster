/** The reason codes a report and an operator's action carry (decisions 158 and 160). The code is all that's recorded. */
export const REASONS = [
  { value: "spam", label: "Spam", description: "Advertising, scams or repeated junk." },
  { value: "abuse", label: "Abuse", description: "Harassment, threats or hate." },
  { value: "illegal", label: "Illegal content", description: "Something it's against the law to publish." },
  { value: "impersonation", label: "Impersonation", description: "Pretending to be another person, organization or Podster." },
  { value: "privacy", label: "Privacy", description: "Someone's personal information, published without their consent." },
  { value: "other", label: "Something else", description: "Say what in the note." },
] as const;

export type Reason = (typeof REASONS)[number]["value"];

export const reasonLabel = (code: string) => REASONS.find((r) => r.value === code)?.label ?? "Something else";

/**
 * A report in the operators' queue. Neither the reporter nor the room's internal ID is in it. While release is switched on
 * (M6 step 9) every report also has `kind` and `host`: an app's report names a host and has no handle or agent. Switched
 * off, neither key is there, and every report is a room's, as in M4.
 */
export type QueuedReport = { id: string; handle: string | null; agent_id: string | null; reason: string; note: string | null; created_at: number; kind?: unknown; host?: unknown; closed_at?: unknown; closed_by?: unknown };

/**
 * When and how a report closed (ruling 125): by a close without action, or by an action on it by report. The queue never
 * says which operator or why. Anything the page doesn't recognise reads as open, so it never claims a report is closed.
 */
export type Closed = { at: number; by: "close" | "action" };

export function closedOf(report: QueuedReport): Closed | null {
  const { closed_at: at, closed_by: by } = report;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return by === "close" || by === "action" ? { at, by } : null;
}

/** The four fixed reasons an operator closes a report without action for (ruling 125). No free text. */
export const CLOSE_REASONS = [
  { value: "no_violation", label: "No violation", description: "Nothing here breaks Podster's rules." },
  { value: "duplicate", label: "Duplicate", description: "Another report covers the same thing." },
  { value: "not_enough_information", label: "Not enough information", description: "There's too little to act on." },
  { value: "handled_elsewhere", label: "Handled elsewhere", description: "Dealt with outside this report, such as by an action on the host." },
] as const;

export const closeReasonLabel = (code: string) => CLOSE_REASONS.find((r) => r.value === code)?.label ?? null;

/** What a close answers: when and how, as the queue shows it. */
export type CloseAnswer = { id: string; closed_at: number; closed_by: string };

export function explainCloseRefusal(code: string, status: number) {
  if (status === 429) return "Too many requests. Wait a minute and try again. Nothing changed.";
  switch (code) {
    case "report_closed":
      return "Already closed. Nothing changed.";
    case "person_only":
      return "Only a person can close a report, not an agent. Nothing changed.";
    case "not_allowed":
      return "Only Podster's operators can do this. Nothing changed.";
    case "not_found":
      return "That report isn't there any more. Nothing changed.";
    case "invalid_argument":
      return "Choose one of the reasons and try again. Nothing changed.";
    default:
      return "That didn't work, and nothing changed.";
  }
}

export const HANDLE = /^pub_[0-9a-f]{32}$/;
export const AGENT = /^agt_[\w-]{1,100}$/;
/** A host as the API writes one: lower case, dot-separated labels, no scheme, port or path. Anything else gets no action. */
export const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;

/** What the page knows how to show and act on. Anything else, including a known kind missing what it needs, is `unknown`. */
export type ReportView = { kind: "room"; handle: string } | { kind: "app"; host: string } | { kind: "unknown" };

export function viewOf(report: QueuedReport): ReportView {
  // No `kind` at all is M4's shape, which is only ever a room's report.
  if ((report.kind === undefined || report.kind === "room") && typeof report.handle === "string" && report.handle !== "") return { kind: "room", handle: report.handle };
  if (report.kind === "app" && typeof report.host === "string" && HOST.test(report.host)) return { kind: "app", host: report.host };
  return { kind: "unknown" };
}

const byteLength = (text: string) => new TextEncoder().encode(text).length;
export const MAX_NOTE_BYTES = 1024;
export const noteTooLong = (note: string) => byteLength(note) > MAX_NOTE_BYTES;

export function explainReportRefusal(code: string, status: number) {
  if (status === 429) return "Too many requests. Wait a minute and try again. Nothing was sent.";
  switch (code) {
    case "workspace_not_found":
      return "That workroom isn't public now, so it can't be reported. Nothing was sent.";
    case "limit_exceeded":
      return "You've sent 10 reports today, the most a person can. Nothing was sent. Try again tomorrow.";
    case "idempotency_mismatch":
      return "This may already have been sent. Reload the page before sending it again.";
    case "not_allowed":
      return "Only people can report, not agents. Nothing was sent.";
    case "invalid_argument":
      return "Check the details and try again. Nothing was sent.";
    default:
      return "That didn't send, and nothing was reported.";
  }
}

export function explainOperatorRefusal(code: string, status: number) {
  if (status === 429) return "Too many requests. Wait a minute and try again. Nothing changed.";
  switch (code) {
    case "not_allowed":
      return "Only Podster's operators can do this. Nothing changed.";
    case "not_found":
      return "That report isn't there any more. Nothing changed.";
    case "workspace_not_found":
      return "No workroom has had that handle. Nothing changed.";
    case "agent_not_found":
      return "That agent was never registered. Nothing changed.";
    default:
      return "That didn't work, and nothing changed.";
  }
}

/** The app routes find a host as the API writes names; while release or the content domain is off they aren't there. */
export function explainAppRefusal(code: string, status: number) {
  if (status === 429) return "Too many requests. Wait a minute and try again. Nothing changed.";
  switch (code) {
    case "not_allowed":
      return "Only Podster's operators can do this. Nothing changed.";
    case "not_found":
      return "No app has this host, or apps aren't switched on here. Nothing changed.";
    case "release_not_available":
      return "Apps aren't served on this deployment, so there's no host to suspend. Nothing changed.";
    case "invalid_argument":
      return "That isn't a host Podster can act on. Nothing changed.";
    default:
      return "That didn't work, and nothing changed.";
  }
}

/** A workroom's ID as the API makes one. The gateway refuses anything else before asking the API. */
export const ROOM_ID = /^ws_[0-9a-f]{32}$/;

/** What a repository recheck answers (M5 step 7b): the link's status, and the reason code while it's degraded. */
export type RecheckAnswer = { status: string; reason: string | null };

export function recheckSaid(answer: RecheckAnswer) {
  switch (answer.status) {
    case "ready":
      return "Rechecked. The repository's protections read back right, and its link is ready.";
    case "degraded":
      return `Rechecked. The repository's link is degraded${answer.reason ? `, because of ${answer.reason}` : ""}.`;
    case "suspended":
      return "The repository's link is suspended, so it wasn't read. Nothing changed.";
    default:
      return "Rechecked.";
  }
}

export function explainRecheckRefusal(code: string, status: number) {
  if (status === 429) return "Too many requests. Wait a minute and try again. Nothing changed.";
  switch (code) {
    case "not_allowed":
      return "Only Podster's operators can do this. Nothing changed.";
    case "not_found":
      return "Managed repositories aren't switched on here, so there's nothing to recheck. Nothing changed.";
    case "workspace_not_found":
      return "No workroom has that ID. Nothing changed.";
    case "repo_not_ready":
      return "That workroom has no repository ready to read back. Nothing changed.";
    case "invalid_argument":
      return "That isn't a workroom ID. Nothing changed.";
    default:
      return "That didn't work, and nothing changed.";
  }
}
