import { isVersioned } from "@/lib/answered-record";

/**
 * The room's decision log (docs/spec/DECISIONS.md, issue 797), as the API answers it. Everything here is display: who may
 * propose, edit and decide is the server's `can`, and Rust decides each request.
 */

export type Category = "architecture" | "product" | "delivery";
export type DecisionStatus = "proposed" | "accepted" | "rejected" | "deprecated" | "superseded";
export type BodyField = "context" | "drivers" | "options" | "outcome" | "rationale" | "consequences";

export type DecisionSummary = {
  id: string;
  key: string;
  title: string;
  category: Category;
  status: DecisionStatus;
  superseded_by: string | null;
  author_id: string | null;
  version: number;
  created_at: number;
  updated_at: number;
  /** When it was archived, or null (issue 832). Apart from its status. */
  archived_at: number | null;
};

export type DecisionLink = { id: string; key: string; title: string; status: DecisionStatus };

export type Decision = DecisionSummary &
  Record<BodyField, string> & {
    deciders: string[];
    references: string[];
    tasks: { id: string; title: string; status: string }[];
    replacement: DecisionLink | null;
    supersedes: DecisionLink[];
    history: { from: DecisionStatus; to: DecisionStatus; superseded_by: string | null; actor_id: string | null; at: number }[];
    archived_by: string | null;
    /** `decide` is false while the record is archived; `archive` covers restoring too. */
    can: { edit: boolean; decide: boolean; archive: boolean };
    /** Whether the room has Decisions on (issue 837). While it's off every `can` is false. */
    enabled?: boolean;
  };

/** `enabled` is whether the room has Decisions on (issue 837); `can.switch`, whether the caller may turn it on or off. */
export type DecisionList = { decisions: DecisionSummary[]; enabled?: boolean; can: { propose: boolean; decide: boolean; switch?: boolean } };

/** Decisions is on unless the server says it's off, as a room made before the switch has it. */
export const decisionsOn = (read: { enabled?: boolean }) => read.enabled !== false;

/** What a reader is told while the room has Decisions off (ruling 16): the records stay readable, and nothing changes. */
export const DECISIONS_OFF = "Decisions is off in this workroom. Its records stay readable, and nothing can be proposed or changed until the owner or an admin turns it on.";

export const CATEGORY_LABELS: Record<Category, string> = { architecture: "Architecture", product: "Product", delivery: "Delivery" };
export const CATEGORY_HINTS: Record<Category, string> = {
  architecture: "An ADR: a technical choice, such as D1 or PostgreSQL for persistence.",
  product: "What to build and in what order, such as public repositories first.",
  delivery: "How work ships, such as staging first with a separate production approval.",
};
export const CATEGORIES: Category[] = ["architecture", "product", "delivery"];

export const STATUS_LABELS: Record<DecisionStatus, string> = { proposed: "Proposed", accepted: "Accepted", rejected: "Rejected", deprecated: "Deprecated", superseded: "Superseded" };

/** A field of a template: its label, and the outline an empty one starts from. */
export type TemplateField = { field: BodyField; label: string; hint: string };

/** The full ADR template, in its order (DECISIONS.md, section 3). */
const ADR: TemplateField[] = [
  { field: "context", label: "Context and problem statement", hint: "What's the situation, and what must be decided?" },
  { field: "drivers", label: "Decision drivers", hint: "The forces and qualities that matter, such as cost or latency." },
  { field: "options", label: "Considered options", hint: "Each option, with its pros and cons if they help." },
  { field: "outcome", label: "Decision outcome", hint: "The chosen option. It can wait while this is proposed." },
  { field: "rationale", label: "Why it wins", hint: "Why the chosen option beats the others against the drivers." },
  { field: "consequences", label: "Consequences", hint: "Good, bad (the trade-offs) and neutral." },
];

/** The lean template for product and delivery: context, choice, rationale and trade-offs. */
const LEAN: TemplateField[] = [
  { field: "context", label: "Context", hint: "What's the situation?" },
  { field: "outcome", label: "Choice", hint: "What we chose. It can wait while this is proposed." },
  { field: "rationale", label: "Rationale", hint: "Why this choice." },
  { field: "consequences", label: "Trade-offs", hint: "What we give up, and what follows." },
];

export const templateOf = (category: Category) => (category === "architecture" ? ADR : LEAN);

export const categoryOf = (value: unknown): Category => (CATEGORIES.includes(value as Category) ? (value as Category) : "architecture");

/** Accepting needs these written (the API's `decision_incomplete`), so the page can say what's missing before it asks. */
export const NEEDED_TO_ACCEPT: BodyField[] = ["outcome", "rationale", "consequences"];

/** The fields accepting still needs, in the template's order. */
export const missingFieldsToAccept = (decision: Pick<Decision, BodyField>) => NEEDED_TO_ACCEPT.filter((field) => decision[field].trim() === "");

export const labelOf = (category: Category, field: BodyField) => templateOf(category).find((entry) => entry.field === field)?.label ?? field;

export const missingToAccept = (decision: Pick<Decision, BodyField | "category">) => missingFieldsToAccept(decision).map((field) => labelOf(decision.category, field));

/** The status moves the lifecycle has from here (DECISIONS.md, section 4). */
export function nextStatuses(status: DecisionStatus): DecisionStatus[] {
  switch (status) {
    case "proposed":
      return ["accepted", "rejected"];
    case "accepted":
      return ["deprecated", "superseded"];
    case "deprecated":
      return ["superseded"];
    case "rejected":
      // Reopening (ruling 12 of 2026-12-02): the only move back, after which it's edited and accepted as any proposal.
      return ["proposed"];
    default:
      return [];
  }
}

export const ACTION_LABELS: Partial<Record<DecisionStatus, string>> = { proposed: "Reopen", accepted: "Accept", rejected: "Reject", deprecated: "Deprecate", superseded: "Supersede…" };

/** What a status history entry says: a move back to proposed is a reopen. */
export const historyLabel = (change: { from: DecisionStatus; to: DecisionStatus }) => (change.from === "rejected" && change.to === "proposed" ? "Reopened" : STATUS_LABELS[change.to]);

/** One label a line, trimmed, blanks and repeats dropped: how the form turns its boxes into the lists the API takes. */
export function linesOf(text: string): string[] {
  const seen: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const value = line.trim();
    if (value !== "" && !seen.includes(value)) seen.push(value);
  }
  return seen;
}

export const decisionsHref = (room: string) => `/w/${encodeURIComponent(room)}/decisions`;
/** The archived records' list (issue 832): archived ones are left out of the default list. */
export const archivedHref = (room: string) => `${decisionsHref(room)}?view=archived`;
export const decisionHref = (room: string, id: string) => `${decisionsHref(room)}/${encodeURIComponent(id)}`;

/** A record's date for lists, in UTC so the server and browser agree. */
export const dateOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** What each decision refusal means, in the page's words. Anything else falls back to the room's own explanations. */
export const DECISION_REFUSALS: Record<string, string> = {
  decision_incomplete: "Write the choice, why it wins and its consequences before accepting it.",
  decision_archived: "This decision is archived. Restore it before changing it.",
  decisions_off: "Decisions is off in this workroom now, so nothing changed. The owner or an admin can turn it on in Settings.",
  invalid_replacement: "Choose another accepted decision in this workroom to replace it.",
  invalid_transition: "This decision's status has moved on, so that isn't possible now. Refresh to see where it stands.",
  decision_not_found: "That decision isn't in this workroom.",
  task_not_found: "One of the linked tasks isn't in this workroom.",
  limit_exceeded: "This workroom holds 500 decisions, its limit.",
  invalid_argument: "Something here isn't accepted: check the title, each field's length, and that references start with https://.",
};

/**
 * A decision command's answer as the record it names, or null for anything else. Update, status, archive and restore each
 * answer the record as our change left it, told to us as the page's read tells it (`can` included), so the page can show and
 * send that until its refresh lands (lib/answered-record). Display only: Rust decides each move again.
 */
export function decisionOf(data: unknown): Decision | null {
  if (!isVersioned(data)) return null;
  const body = data as Partial<Decision>;
  if (typeof body.key !== "string" || typeof body.status !== "string" || typeof body.category !== "string") return null;
  if (!body.can || typeof body.can !== "object" || !Array.isArray(body.history) || !Array.isArray(body.tasks) || !Array.isArray(body.supersedes)) return null;
  return data as Decision;
}
