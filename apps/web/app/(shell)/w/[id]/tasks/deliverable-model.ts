/**
 * A task's deliverable (issue 977, docs/spec/DELIVERABLES.md, ruling 81): what its contributor is asked to hand in, as one to
 * four labels from a fixed list and optional words. The wording is the demo's (`DLV_TYPES`); the role suggestions come from
 * `packages/contracts/roles.yaml`, whose values are the demo's `DLV_ROLES`. Labels only: nothing here grants anything, and
 * Rust checks every rule again.
 */
import { ROLE_CATALOG, type CatalogId } from "@/lib/role-catalog";

/** The fixed list, in `crates/core`'s order, with the demo's label and its one-line meaning. Codes never change. */
export const DELIVERABLE_TYPES = [
  { code: "pull_request", label: "Pull request", meaning: "A code change in the workroom's repository" },
  { code: "mockup", label: "Mockup", meaning: "A design or a Demo mockup, linked" },
  { code: "decision", label: "Proposed decision", meaning: "A record on the Decisions page, proposed and linked to the task" },
  { code: "document", label: "Document", meaning: "A design note, PRD or spec, linked from the Brief" },
  { code: "task_plan", label: "Tasks and plan", meaning: "Tasks on the Board, a cycle plan or both" },
  { code: "code_review", label: "Code review", meaning: "A review of a named pull request at a named commit" },
  { code: "test_report", label: "Test report", meaning: "A test report on the task and the version tested" },
  { code: "note", label: "Written answer", meaning: "An answer in the submission's note" },
  { code: "other", label: "Other", meaning: "Described in the text" },
] as const;

export type DeliverableType = (typeof DELIVERABLE_TYPES)[number]["code"];
/** Labels a deliverable carries, at most. */
export const DELIVERABLE_MAX = 4;
/** The text's limit, in UTF-8 bytes, as `crates/core`'s. */
export const DELIVERABLE_TEXT_MAX = 4 * 1024;

const CODES: readonly string[] = DELIVERABLE_TYPES.map((type) => type.code);
export const isDeliverableType = (code: string): code is DeliverableType => CODES.includes(code);

/** A code's label; an unknown one shows as itself, as text. */
export const deliverableLabel = (code: string) => DELIVERABLE_TYPES.find((type) => type.code === code)?.label ?? code;

/** Known codes, each once, in the list's order: the order a task keeps and shows them in. */
export const sortTypes = (codes: readonly string[]): DeliverableType[] => DELIVERABLE_TYPES.map((type) => type.code).filter((code) => codes.includes(code));

/**
 * The "Start from a role" menu's order, the demo's (`DLV_ROLES`). Presentation only: each entry's data comes from the
 * generated catalog. A test fails when an ID here has no catalog default, or a catalog role with one is missing here.
 */
export const DELIVERABLE_ROLE_ORDER: readonly CatalogId[] = ["frontend_engineer", "backend_engineer", "full_stack_engineer", "architect", "product_manager", "ui_ux_designer", "qa", "code_reviewer"];

/**
 * Role suggestions (DELIVERABLES.md section 6): each listed catalog role's `default_deliverable`, from the generated copy of
 * `packages/contracts/roles.yaml`, in the menu's order. A starting value the person edits, never saved by itself.
 */
export const DELIVERABLE_ROLES: readonly { id: CatalogId; label: string; types: readonly DeliverableType[]; text: string }[] = DELIVERABLE_ROLE_ORDER.flatMap((id) => {
  const role = ROLE_CATALOG.find((entry) => entry.catalog_id === id);
  return !role || role.retired || !role.default_deliverable ? [] : [{ id: role.catalog_id, label: role.label, types: sortTypes(role.default_deliverable.types), text: role.default_deliverable.text }];
});

export const roleSuggestion = (id: string) => DELIVERABLE_ROLES.find((role) => role.id === id) ?? null;

/** What the form holds: the role it started from, the labels and the words, and whether the person has changed them. */
export type DeliverableDraft = { role: string; types: DeliverableType[]; text: string; touched: boolean };

export const emptyDraft = (): DeliverableDraft => ({ role: "", types: [], text: "", touched: false });

/** The draft a role starts: its suggestion, untouched, so picking another role still replaces it. No role is empty. */
export function draftFromRole(role: string): DeliverableDraft {
  const found = roleSuggestion(role);
  return found ? { role: found.id, types: [...found.types], text: found.text, touched: false } : emptyDraft();
}

/** Picking a role fills the labels and words only while the person hasn't changed them. */
export const pickRole = (draft: DeliverableDraft, role: string): DeliverableDraft => (draft.touched ? { ...draft, role } : draftFromRole(role));

/** A label added or taken away. A fifth isn't added. */
export function toggleType(draft: DeliverableDraft, code: DeliverableType): DeliverableDraft {
  const on = draft.types.includes(code);
  if (!on && draft.types.length >= DELIVERABLE_MAX) return draft;
  return { ...draft, types: sortTypes(on ? draft.types.filter((type) => type !== code) : [...draft.types, code]), touched: true };
}

const bytes = (text: string) => new TextEncoder().encode(text).length;

/**
 * What a save would refuse, in the demo's words, as the server would: while the room requires one, a new task with none or an
 * edit taking away the labels a task has (`had`); a text with no label; Other with no text; too long. The room's requirement
 * comes first: when it and "words with no type" both apply, it's the more useful one, and picking a type fixes both.
 */
export function deliverableProblem(draft: Pick<DeliverableDraft, "types" | "text">, required: boolean, had?: boolean): string | null {
  const text = draft.text.trim();
  if (required && !draft.types.length && (had === undefined || had)) return had === undefined ? "This workroom needs a deliverable on new tasks. Pick at least one type." : "This workroom needs a deliverable, so a task that has one keeps at least one type.";
  if (!draft.types.length && text) return "Pick at least one type for this text, or clear the text. A deliverable is a type with optional words, or nothing.";
  if (draft.types.includes("other") && !text) return "Say what to hand in when you pick Other.";
  if (bytes(text) > DELIVERABLE_TEXT_MAX) return "That's too long. What to hand in can be at most 4 KB.";
  return null;
}

/** The fields a create sends: none at all for Not specified, so a room that doesn't require one sees no change. */
export function createFields(draft: Pick<DeliverableDraft, "types" | "text">): { deliverable_types?: DeliverableType[]; deliverable_text?: string } {
  if (!draft.types.length) return {};
  const text = draft.text.trim();
  return { deliverable_types: sortTypes(draft.types), ...(text ? { deliverable_text: text } : {}) };
}

/** The fields an update sends: the whole list and the words, null clearing them. */
export function updateFields(draft: Pick<DeliverableDraft, "types" | "text">): { deliverable_types: DeliverableType[]; deliverable_text: string | null } {
  const text = draft.text.trim();
  return { deliverable_types: sortTypes(draft.types), deliverable_text: draft.types.length && text ? text : null };
}

/** Whether an edit changes the saved deliverable. */
export function deliverableChanged(saved: { types: readonly string[]; text: string | null }, draft: Pick<DeliverableDraft, "types" | "text">) {
  const next = updateFields(draft);
  return next.deliverable_types.join() !== sortTypes(saved.types).join() || (next.deliverable_text ?? null) !== (saved.text?.trim() || null);
}

/**
 * The mismatch hint (DELIVERABLES.md section 4, the demo's `dlvMismatch`): a code task whose deliverable asks for no pull
 * request, or a no-code task whose deliverable asks for one. It only says so; nothing switches by itself. Only in a room
 * with a linked repository, where a code task's hand-in needs a commit.
 */
export function mismatchHint(types: readonly string[] | undefined, noCode: boolean, where: "form" | "task"): string | null {
  if (!types || !types.length) return null;
  const pr = types.includes("pull_request");
  if (!noCode && !pr) return `This task is code: handing it in needs a commit and a pull request. The deliverable asks for none.${where === "form" ? " Tick No code if it's notes or design only." : ""}`;
  if (noCode && pr) return `This task is no code: it's handed in without a commit or pull request. The deliverable asks for a pull request.${where === "form" ? " Untick No code, or change the deliverable." : ""}`;
  return null;
}

/** The server's deliverable refusals (rule in `details`), in the demo's words. Null for anything else. */
export function deliverableRefusal(details: Record<string, unknown> | undefined): string | null {
  switch (details?.rule) {
    case "deliverable_required":
      return "This workroom needs a deliverable, so pick at least one type.";
    case "deliverable_text_required":
      return "Say what to hand in when you pick Other.";
    case "deliverable_type_unknown":
      return "One of those types isn't one Podster knows. Pick from the list.";
    case "too_long":
      return details.field === "deliverable_text" ? "That's too long. What to hand in can be at most 4 KB." : null;
    default:
      return null;
  }
}

/**
 * What the form knows of the room's rule: still reading it, required, optional, or unknown because the read failed or took too
 * long. While it's being read the form says neither "optional" nor "required"; the server decides either way.
 */
export type DeliverableRule = "loading" | "required" | "optional" | "unknown";

/** The Deliverable step's heading note, the demo's wording once the rule is known. */
export function deliverableNote(rule: DeliverableRule): string {
  if (rule === "required") return "required in this workroom";
  if (rule === "optional") return "what to hand in, optional";
  if (rule === "loading") return "what to hand in · checking this workroom's rule…";
  return "what to hand in";
}

/** The room's "Require a deliverable on new tasks" switch, as its read answers. */
export type DeliverableSettings = { enabled: boolean; policy_version?: number; can: { change: boolean } };
