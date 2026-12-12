/**
 * A fresh `get_task` answer, read for the lifecycle (M7 step 8), and the prompt built from it.
 *
 * - **The task's state** is taken by its IDs, status, assignee and version only.
 * - **The prompt is built ONLY from the inputs `provenance` lists,** in its order, and a change request ONLY from the
 *   history entry whose ID is the exact `event_id` provenance names, with type `task.changes_requested` (M2 on #455's
 *   review). Nothing else the answer holds reaches it: not messages, artifact labels, files, other history or any field a
 *   hostile server adds. If an input provenance lists can't be found, there is no prompt, and nothing starts.
 * - **The prompt's bytes** are a fixed JSON form of those inputs, `{"inputs":[{"input":…,"text":…},…]}`, as UTF-8, and
 *   the run decision binds their SHA-256 (`input_hash`). The bytes are held in memory for the run's start and never
 *   stored or logged; only the hash is kept. Step 9's adapter marks them untrusted.
 *
 * - **A deliverable** (issue 977) is the input `deliverable`, listed while the task has one: its codes from the task's
 *   `deliverable_types`, checked against the fixed list, and its words from `deliverable_text`, empty when it has none.
 *   Its entry in the bytes carries both, as Podster hashes both as one input. A malformed list, or a task whose codes
 *   provenance doesn't list, is no prompt.
 *
 * The words are data. Nothing here reads them for meaning, and nothing they say changes what Runner does.
 */
import { isDeliverableList, type DeliverableType } from "./deliverables.js";
import type { TaskSpecialist } from "./specialists.js";
import { isId } from "./state.js";

export type InputName = "title" | "instructions" | "acceptance_criteria" | "deliverable" | "change_request";
const INPUTS: readonly string[] = ["title", "instructions", "acceptance_criteria", "deliverable", "change_request"];
const STATUS = /^[a-z_]{1,32}$/;

/**
 * `no_code`: Podster marked the task no code at its creation (the owner's ruling of 2026-12-03): its work is a note or a
 * design, submitted as text with no commit. True only when the answer says exactly `true`; Podster decides it, never the
 * task's words.
 */
/** `submission_no` is the task's latest submission, when Podster answered one (issue 980, for attaching a work log). */
/**
 * `runner_rules_revision` (issue 1046) is the room's Runner rules revision as this read answered it: 0 when the answer has
 * none (a Podster before the rules, or a room without them), and null when it's there but not a whole number. The server
 * also sends null on purpose when it can't read its own record of the room's rules (unknown, never none: the architect's
 * ruling 98). Runner never reads null as none: the task waits (`rules_unavailable`).
 */
export type TaskView = { id: string; status: string; version: number; assignee: string | null; no_code?: boolean; submission_no?: number; runner_rules_revision?: number | null } & TaskSpecialist;

/** A role catalog ID or `auto`, as Podster writes one. */
const SPECIALIST = /^[a-z][a-z0-9_]{1,47}$/;
/** What a specialist that isn't one Podster could write reads as: it matches nothing, so the task never runs plainly. */
export const MALFORMED_SPECIALIST = "!malformed";

/**
 * What the task runs as, from `get_task` only (issue 749): Podster sends `specialist` and `granted_specialists` to the
 * assignee only, and only for a task offered as a specialist or `auto`. Absent or null is a plain run. Anything else
 * there, or a grant that isn't a list of IDs, reads as a specialist that matches nothing and a grant of none, so it's
 * refused, never run plainly.
 */
function specialistOf(task: Record<string, unknown>): TaskSpecialist {
  const specialist = own(task, "specialist");
  if (specialist === undefined || specialist === null) return {};
  const granted = own(task, "granted_specialists");
  const grantedOk = Array.isArray(granted) && granted.length <= 64 && granted.every((g) => typeof g === "string" && SPECIALIST.test(g));
  return {
    specialist: typeof specialist === "string" && SPECIALIST.test(specialist) ? specialist : MALFORMED_SPECIALIST,
    granted_specialists: grantedOk ? [...(granted as string[])] : [],
  };
}

/** One input's words; the deliverable's carries its codes too. */
export type PromptInput = { input: InputName; text: string; types?: DeliverableType[] };

export type Prompt = {
  /**
   * The policy's `prompt` input: the names provenance lists, the change request's event and, only while the deliverable
   * is listed, its codes, which the policy puts in the run's facts.
   */
  shape: { inputs: InputName[]; change_request_event_id: string | null; deliverable_types?: DeliverableType[] };
  /** The inputs' words, for the owner's ask screen and the adapter. In memory only. */
  inputs: PromptInput[];
  bytes: Uint8Array;
  /** SHA-256 of `bytes`, lower-case hex. */
  hash: string;
};

export type TaskDetail = {
  task: TaskView;
  /** `provenance` as answered, for the policy to check strictly. */
  provenance: unknown;
  /** Null when an input provenance lists can't be found in the answer. */
  prompt: Prompt | null;
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The prompt's bytes for these inputs, in this order. Only the deliverable's entry carries `types`, before its text. */
export function promptBytes(inputs: PromptInput[]): Uint8Array {
  return new TextEncoder().encode(JSON.stringify({ inputs: inputs.map(({ input, text, types }) => (input === "deliverable" ? { input, types: [...(types ?? [])], text } : { input, text })) }));
}

/**
 * The task's deliverable: `[]` and null for Not specified, absent fields included (a Podster before issue 977), or null
 * for a malformed one, which builds no prompt.
 */
function deliverableOf(task: Record<string, unknown>): { types: DeliverableType[]; text: string | null } | null {
  const types = own(task, "deliverable_types");
  const text = own(task, "deliverable_text");
  if (!(text === undefined || text === null || typeof text === "string")) return null;
  if (types === undefined || (Array.isArray(types) && types.length === 0)) return text === undefined || text === null ? { types: [], text: null } : null;
  return isDeliverableList(types) ? { types: [...types], text: typeof text === "string" ? text : null } : null;
}

/** The names and change-request event provenance lists, or null when it isn't shaped as a list of inputs. */
function listed(provenance: unknown): { input: InputName; event_id: string | null }[] | null {
  if (!isObject(provenance)) return null;
  const inputs = own(provenance, "inputs");
  if (!Array.isArray(inputs) || inputs.length > INPUTS.length) return null;
  const out: { input: InputName; event_id: string | null }[] = [];
  for (const entry of inputs) {
    if (!isObject(entry)) return null;
    const name = own(entry, "input");
    if (typeof name !== "string" || !INPUTS.includes(name)) return null;
    const event = own(entry, "event_id");
    out.push({ input: name as InputName, event_id: name === "change_request" && isId(event) ? event : null });
  }
  return out;
}

/** Reads a `get_task` answer. Null when the task itself isn't shaped as one. */
export async function readTaskDetail(answer: unknown): Promise<TaskDetail | null> {
  if (!isObject(answer)) return null;
  const task = own(answer, "task");
  if (!isObject(task)) return null;
  const id = own(task, "id");
  const status = own(task, "status");
  const version = own(task, "version");
  const assignee = own(task, "assignee");
  if (!isId(id) || typeof status !== "string" || !STATUS.test(status) || typeof version !== "number" || !Number.isSafeInteger(version) || version < 0) return null;
  const submissionNo = own(task, "submission_no");
  const rulesRevision = own(task, "runner_rules_revision");
  const view: TaskView = {
    id,
    status,
    version,
    assignee: isId(assignee) ? assignee : null,
    no_code: own(task, "no_code") === true,
    ...(typeof submissionNo === "number" && Number.isSafeInteger(submissionNo) && submissionNo >= 1 ? { submission_no: submissionNo } : {}),
    ...specialistOf(task),
    runner_rules_revision: rulesRevision === undefined ? 0 : typeof rulesRevision === "number" && Number.isSafeInteger(rulesRevision) && rulesRevision >= 0 ? rulesRevision : null,
  };
  const provenance = own(answer, "provenance");
  const names = listed(provenance);
  if (!names) return { task: view, provenance, prompt: null };

  // A deliverable that isn't one Podster could keep, or one provenance doesn't list, is no prompt: a run never goes ahead
  // without the deliverable the task has.
  const deliverable = deliverableOf(task);
  const listsDeliverable = names.some((n) => n.input === "deliverable");
  if (deliverable === null || listsDeliverable !== deliverable.types.length > 0) return { task: view, provenance, prompt: null };

  const inputs: PromptInput[] = [];
  let changeRequestEvent: string | null = null;
  for (const { input, event_id } of names) {
    let text: unknown;
    if (input === "deliverable") {
      inputs.push({ input, text: deliverable.text ?? "", types: [...deliverable.types] });
      continue;
    }
    if (input === "change_request") {
      if (event_id === null) return { task: view, provenance, prompt: null };
      const history = own(answer, "history");
      const entries = Array.isArray(history) ? history.filter((h) => isObject(h) && own(h, "id") === event_id) : [];
      // Exactly one entry with that ID, of the right type: anything else is no prompt.
      if (entries.length !== 1 || own(entries[0], "type") !== "task.changes_requested") return { task: view, provenance, prompt: null };
      text = own(entries[0], "reason");
      changeRequestEvent = event_id;
    } else {
      text = own(task, input);
    }
    if (typeof text !== "string") return { task: view, provenance, prompt: null };
    inputs.push({ input, text });
  }
  const bytes = promptBytes(inputs);
  return {
    task: view,
    provenance,
    prompt: {
      shape: { inputs: names.map((n) => n.input), change_request_event_id: changeRequestEvent, ...(listsDeliverable ? { deliverable_types: [...deliverable.types] } : {}) },
      inputs,
      bytes,
      hash: await sha256Hex(bytes),
    },
  };
}
