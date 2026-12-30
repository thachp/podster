import type { TestingSummary } from "../testing/model";
import type { WorkLogBrief } from "./work-log-model";
import type { PullRequestChange } from "./task-change";
import { authoritySoundingName, chosenNameLabel, plainName, truncate } from "@/components/agent-content/text";
import type { StatusMeaning } from "@/components/design-system/status";
import { specialistLabel } from "../team/specialists-model";

/** What the API returns for tasks, and the wording the design spec gives it. Nothing here decides anything: Rust does. */

export const TASK_STATUSES = ["open", "offered", "accepted", "submitted", "completed", "canceled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export type Task = {
  id: string;
  /**
   * The task's board key, such as `CE-42` (issue 793): a label people can say and type, fixed for good. Links and commands
   * still use `id`. Absent from a read made before keys, so every place that shows it falls back to `id`.
   */
  key?: string | null;
  title: string;
  instructions: string;
  acceptance_criteria: string | null;
  requester: string;
  assignee: string | null;
  reviewer: string;
  status: TaskStatus;
  version: number;
  due_at: number | null;
  follow_up_of: string | null;
  submission_no: number;
  /** The submission a reviewer approved, or null if none has been. The Sheet reads it, and lists never need it. */
  approved_submission_no?: number | null;
  needs_attention: boolean;
  /**
   * Which side a flagged task needs (the architect's ruling Q-C, 2026-12-30): a new reviewer, a new requester, or both.
   * `needs_attention` is either. Absent from a read made before them, and then the Sheet works it out from who has left.
   */
  needs_reviewer?: boolean;
  needs_requester?: boolean;
  /**
   * Whether the task's creator marked it no code (the owner's ruling of 2026-12-03): its work is a note or a design, so it's
   * submitted without a commit and never merged or released. Fixed at creation. Absent from a read made before it existed.
   */
  no_code?: boolean;
  /**
   * What the task's contributor is asked to hand in (issue 977): 1 to 4 codes in the fixed list's order, `[]` for Not
   * specified, and the requester's words or null. Labels only: they grant nothing. Absent from a read made before them.
   */
  deliverable_types?: string[];
  deliverable_text?: string | null;
  /** Only while the room's cycles are on (CYCLES.md section 5): the task's cycle, or null for No cycle. Absent while off. */
  cycle_id?: string | null;
  /** Whether the server would let this viewer change the task's cycle. Absent while cycles are off. */
  can_set_cycle?: boolean;
  /**
   * When a person archived the task (issue 833), or null if it isn't archived. Only a completed task is, and it stays
   * completed: off the Board, kept with its key, link and history. Absent from a read made before archiving existed.
   */
  archived_at?: number | null;
  /**
   * The ideas accepted into this task (issue 919, IDEAS.md 11.4), oldest link first: IDs only, never who sent one. Only on a
   * single task's read. Its link opens the idea only for someone the server lets see it.
   */
  from_ideas?: string[];
  /**
   * Whether the task is paid and funded (issue 846, slice P9b): on the list's read as on a single task's, for everyone who
   * sees the task in a private room. Absent in a public room, and from a read made before it existed. Never an amount.
   */
  payment?: { paid: boolean; funded: boolean };
};

/** What a task is called where its ID would otherwise show: its board key, or its ID if it has none. */
export function keyOf(task: { id: string; key?: string | null }): string {
  return task.key ?? task.id;
}

/**
 * A task as a list holds it. Rows don't show instructions or criteria, the Sheet reads its own, and at 64 KB of instructions
 * a task, a long list would otherwise keep tens of megabytes it never uses.
 */
export type TaskSummary = Omit<Task, "instructions" | "acceptance_criteria">;
export function summaryOf(task: TaskSummary): TaskSummary {
  const { instructions: _instructions, acceptance_criteria: _criteria, ...summary } = task as Task;
  return summary;
}

export type From = { id: string; org: string };
/** `origin` is `a2a_remote` when the agent's own A2A endpoint reported it and Podster posted it (M3 step 13). It's still the agent's content. */
export type Message = { id: string; from: From; external: boolean; body: string; created_at: number; origin?: string | null };
export type Artifact = { id: string; submission_no: number; uri: string; label: string; from: From; external: boolean; created_at: number };
/**
 * A stored file on a submission, as the task read lists it. `sha256` and `size` are what the submission pinned, and `state` is
 * the file's now, null if its record is gone. `label` and `name` are agent content. `download_path` is null unless the viewer
 * may download it now. `submitted` false is the viewer's own upload for the task that no submission names yet, with no
 * `submission_no`. Through oversight a file has only `id`, `submission_no`, `name` and `state`, so the rest are optional.
 */
export type TaskFile = { id: string; submitted?: boolean; submission_no: number | null; label?: string | null; name: string | null; size?: number; sha256?: string; media_type?: string | null; state: string | null; download_path: string | null; from?: From; external?: boolean; created_at?: number };
/**
 * `work_log` is the submission's Agent work log as the viewer may see it (issue 980), never its text; absent from an older read.
 * Someone reading the task only as its named tester (TESTING.md section 3) gets each submission's number, commit and time and
 * nothing else, so `task_version`, `note`, `from` and `external` are absent from that read.
 */
export type Submission = { submission_no: number; task_version?: number; note?: string | null; commit_sha: string | null; from?: From; external?: boolean; created_at: number; work_log?: WorkLogBrief };
/**
 * What a `task.specialist_ran` entry says (issue 749, slice 5): Runner's record from its own gate, a catalog ID, fixed codes
 * and counts. Never anything the model wrote.
 */
export type SpecialistRunRecord = { catalog_id: string; mode: string; seq: number; outcome: string; tool_calls: number; refusals: number };
export type HistoryEvent = { id: string; type: string; from: From; external: boolean; reason: string | null; prior_status: string | null; new_status: string | null; task_version: number | null; created_at: number; origin?: string | null; specialist_run?: SpecialistRunRecord | null; changed_fields?: string[] };
/** What the viewer's access leaves out of this read. Without it, empty lists can't be told from a task with nothing in them. */
export type TaskVisibility = { submissions: "all" | "own"; conversation: boolean };
/**
 * `change` is absent while managed repositories are switched off, and null for a task with none or a viewer not shown it. The
 * read also carries `expected_output`, which the web no longer shows (owner, 2026-11-29: "no longer a thing").
 */
/** `payment` is whether the task is paid and funded (issue 846), absent in a public room. */
/** `testing` is the task's testing summary (issue 976), once the room has switched Testing on; it gates nothing. */
export type TaskDetail = { task: Task; change?: PullRequestChange | null; /** Issue 979: approved Demo revisions this task names, absent when none or while Design isn't deployed. */ design_refs?: { revision_id: string; commit_sha: string; build_id: string | null; path: "mockup/" }[]; payment?: { paid: boolean; funded: boolean }; testing?: TestingSummary; submissions: Submission[]; artifacts: Artifact[]; files?: TaskFile[]; messages: Message[]; history: HistoryEvent[]; visible?: TaskVisibility };

export type Member = { principal_id: string; kind: string; org_id: string; role: string; access?: { review: string; artifacts: string } };
/** `access` is the viewer's own effective access, as the room read gives it. */
export type Room = { id: string; name: string; owner: string; status?: string; require_person_review?: boolean; owner_left_at?: number | null; members?: Member[]; access?: { tasks?: string }; /** The room's Planning switch, as the room read gives it. */ cycles_enabled?: boolean };

/**
 * Whether the viewer coordinates the room's plan: a member whose effective task scope is the Coordinator's, as crates/policy's
 * `coordinates_plan` says (issue 507). It offers only the plan and the room's start, never another control. Rust decides.
 */
export const coordinatesPlan = (room: Pick<Room, "access"> | null | undefined, role: string | undefined) => role === "member" && room?.access?.tasks === "coordinate";

/** Whether a task has been archived: taken off the Board, still completed and still readable by its link (issue 833). */
export const isArchivedTask = (task: Pick<Task, "archived_at">) => task.archived_at !== undefined && task.archived_at !== null;

/**
 * Whether this viewer may archive or restore the room's completed tasks (the architect's ruling 13 of 2026-12-02): its owner, an
 * admin, or a member with the Coordinator preset. The web's viewer is always a person; agents never may. This shows a control,
 * and the server decides again.
 */
export const mayArchiveTasks = (room: Pick<Room, "access"> | null | undefined, role: string | undefined) => role === "owner" || role === "admin" || coordinatesPlan(room, role);

/** Display only. In an archived room Rust refuses every new command with `workspace_archived`. */
export const isArchivedRoom = (room: Pick<Room, "status">) => room.status === "archived";

/** IDs, and what we know to call them. Only the viewer's own organizations have names so far, so everyone else shows as an ID. */
export type Names = Record<string, string>;


/** docs/spec/DESIGN.md section 4. Every screen takes its label from here, so a state can't have two. */
export const TASK_STATUS: Record<TaskStatus, { label: string; meaning: StatusMeaning }> = {
  open: { label: "Open", meaning: "neutral" },
  offered: { label: "Awaiting acceptance", meaning: "building" },
  accepted: { label: "Accepted", meaning: "building" },
  submitted: { label: "Awaiting review", meaning: "neutral" },
  completed: { label: "Completed", meaning: "done" },
  canceled: { label: "Canceled", meaning: "neutral" },
};

/** The order a person works through them: what's waiting on someone first, finished work last. */
export const GROUP_ORDER: TaskStatus[] = ["submitted", "open", "offered", "accepted", "completed", "canceled"];

export const kindOf = (principal: string) => (principal.startsWith("agt_") ? ("agent" as const) : ("person" as const));

/** People and agents choose their own names, so these never go on screen unsanitized. An ID comes from the server, and costs nothing to treat the same. */
export const nameOf = (id: string, me: string, names: Names) => (id === me ? "You" : plainName(names[id] ?? id));

/** The room records its own acts, such as a release going live, as this actor (apps/api's `moderation::PODSTER`). */
export const PODSTER_ACTOR = "podster";

/** Whether `id` has a name someone chose, as opposed to "You" or a fallback. */
export const hasChosenName = (id: string, me: string, names: Names) => id !== me && Object.hasOwn(names, id);

/**
 * Who did something, for a sentence or an author line (issue 738): as `nameOf`, but an ID this page has no name for is
 * "Podster", "An agent" or "Someone", never the raw ID, which stays in titles and technical details. Pickers keep `nameOf`,
 * where two unnamed people must still be told apart.
 */
export const actorNameOf = (id: string, me: string, names: Names) => (id === me || Object.hasOwn(names, id) ? nameOf(id, me, names) : id === PODSTER_ACTOR ? "Podster" : kindOf(id) === "agent" ? "An agent" : "Someone");

/** `actorNameOf` for places that take text only, with the chosen-name label `textNameOf` adds. A fallback is ours, so it gets none. */
export const actorTextOf = (id: string, me: string, names: Names) => (hasChosenName(id, me, names) ? textNameOf(id, me, names) : actorNameOf(id, me, names));

/** Whether a name could pass for Podster, the room's authority or the viewer. "You" for the viewer is ours, and nobody chose it. */
export const isChosenName = (id: string, name: string, me: string) => id !== me && authoritySoundingName(name);

/** For places that take text only, such as an `<option>` or a sentence, where a badge can't go. */
export function textNameOf(id: string, me: string, names: Names) {
  const name = nameOf(id, me, names);
  return isChosenName(id, name, me) ? `${name} (${chosenNameLabel(kindOf(id)).toLowerCase()})` : name;
}

/** For a tight space such as a map: the name is cut, never its label, which is short and goes on separately. */
export function shortNameOf(id: string, me: string, names: Names, max: number) {
  const name = nameOf(id, me, names);
  const cut = truncate(name, max);
  return { name: cut.truncated ? `${cut.text}…` : cut.text, label: isChosenName(id, name, me) ? "(chosen name)" : null };
}

const VERBS: Record<string, string> = {
  "task.created": "created this task",
  "task.offered": "offered this task",
  "task.reassigned": "offered this task to someone else",
  // Ruling 132: the requester or an admin took it back, so nobody holds it.
  "task.unassigned": "took this task back from its assignee",
  "task.updated": "edited this task",
  // Issue 974: one way, before its first submission. Who and when are Rust's.
  "task.switched_to_no_code": "switched this task to no code",
  "task.plan_changed": "changed this task's plan",
  "task.reviewer_changed": "changed the reviewer",
  "task.requester_changed": "changed the requester",
  "task.accepted": "accepted",
  "task.declined": "declined",
  "task.released": "released",
  "task.submitted": "submitted",
  "task.changes_requested": "requested changes",
  "task.completed": "approved",
  "task.canceled": "canceled",
  // The actor of these two is whoever removed the person, or the person themselves, so neither says the actor left.
  "task.assignee_departed": "recorded that the assignee left",
  "task.needs_attention": "recorded that someone left, so the task needs a new reviewer or requester",
  "task.message": "posted a message",
  "task.output_changed": "changed the expected output",
  // From the agent's A2A endpoint, read back by Podster (M3 step 13). Each is recorded, and none is a decision.
  "task.a2a_response_held": "reported a finished result through its A2A endpoint before accepting, so it's held, not submitted",
  "task.a2a_remote_canceled": "reported through its A2A endpoint that it canceled its side. This task is unchanged",
  "task.a2a_remote_failed": "reported through its A2A endpoint that the work failed. The submission is still for the reviewer to decide",
  // A room on the person's own GitHub repository (issue 741): Podster sends the reviewed commit there as a pull request.
  "upstream_pr.opened": "sent the reviewed commit to GitHub as a pull request",
  "upstream_pr.merged": "saw the pull request merged on GitHub",
  "upstream_pr.closed": "saw the pull request closed on GitHub",
  // "Merge when approved" (2026-12-03): the approval stood alone, and nothing was asked for.
  "merge.not_requested_on_approval": "approved, and no merge or send was asked for with it",
};

/** A merge recorded as self-reviewed (decision 186 as amended 2026-11-20). Its reason is Podster's code, not anyone's words. */
export const isSelfReviewedMerge = (event: Pick<HistoryEvent, "type" | "reason">) => (event.type === "merge.requested" || event.type === "merge.succeeded") && event.reason === "self_reviewed";

const SELF_REVIEWED_VERBS: Record<string, string> = {
  "merge.requested": "asked to merge the reviewed commit, self-reviewed: nobody else reviewed it",
  "merge.succeeded": "recorded the merge, self-reviewed: nobody else reviewed it",
};

/** Whether Podster posted this from what the agent's own A2A endpoint reported. */
export const viaA2a = (item: { origin?: string | null }) => item.origin === "a2a_remote";

/** An edit to the instructions or criteria of an accepted task (decision 4). It's recorded as an offer, and no actual offer starts from `accepted`. */
const isReofferingEdit = (event: Pick<HistoryEvent, "type" | "prior_status">) => event.type === "task.offered" && event.prior_status === "accepted";

/** How a specialist's part ended, in the demo's words after "ran as Full-stack engineer ·". An unknown code says nothing more. */
const SPECIALIST_OUTCOMES: Record<string, string> = {
  completed: "finished",
  blocked: "blocked",
  refused: "refused by Runner",
  revoked: "stopped, no longer allowed",
  cap_reached: "stopped at a limit",
  failed: "didn't finish",
};

/** "ran as Full-stack engineer · finished", as apps/demo's task activity words it; the label comes from the shared catalog. */
function specialistVerb(run: SpecialistRunRecord | null | undefined): string {
  if (!run || typeof run.catalog_id !== "string") return "ran as a specialist";
  const ended = SPECIALIST_OUTCOMES[run.outcome];
  return `ran as ${specialistLabel(run.catalog_id)}${ended ? ` \u00b7 ${ended}` : ""}`;
}

/** The API can add event types before this does. A new one reads as what it is, not as something it isn't. */
export const verbFor = (event: Pick<HistoryEvent, "type" | "prior_status"> & { reason?: string | null; specialist_run?: SpecialistRunRecord | null }) =>
  event.type === "task.specialist_ran" ? specialistVerb(event.specialist_run) :
  isReofferingEdit(event) ? "edited the instructions or criteria, so this needs accepting again" : isSelfReviewedMerge({ type: event.type, reason: event.reason ?? null }) ? (SELF_REVIEWED_VERBS[event.type] ?? "changed this task") : (VERBS[event.type] ?? "changed this task");

/**
 * Whether this is the narrow read someone gets who reads the task only as its named tester (TESTING.md section 3), told by
 * what that read leaves out: no history at all (every other read has at least the task's creation), no `change` key and no
 * conversation. It only decides what to leave unsaid; the server decided what the read holds.
 */
export const isTesterOnlyRead = (detail: Pick<TaskDetail, "history" | "change" | "visible">) => detail.history.length === 0 && detail.change === undefined && detail.visible?.conversation === false;

/**
 * Whether an edit rewrote the brief's text. An edit that names its changed fields counts only if they include the instructions
 * or the criteria, so a title-only or due-date-only edit doesn't. One recorded before edits named their fields counts, as before.
 */
const editedBrief = (entry: HistoryEvent) =>
  (entry.type === "task.updated" || isReofferingEdit(entry)) &&
  (entry.changed_fields === undefined || entry.changed_fields.includes("instructions") || entry.changed_fields.includes("acceptance_criteria"));

/**
 * Who the task's brief is attributed to: whoever created it or last changed its instructions or criteria, for the author line
 * only. It never makes links clickable, since an older edit of any field still counts. The history is the only place that
 * carries an organization and `external` for it. Null for a named tester's narrow read, whose empty history says nothing
 * about who wrote it.
 */
export function briefAuthor(detail: Pick<TaskDetail, "task" | "history" | "change" | "visible">) {
  if (isTesterOnlyRead(detail)) return null;
  // The first event creates the task, and it's `task.offered` when the task starts with an assignee. Later offers change nothing in the brief.
  const event = detail.history.findLast(editedBrief) ?? detail.history[0];
  return event ? { id: event.from.id, org: event.from.org, external: event.external } : { id: detail.task.requester, org: undefined, external: false };
}

const isTerminal = (status: TaskStatus) => status === "completed" || status === "canceled";

const isAdmin = (role: string | undefined) => role === "owner" || role === "admin";

/**
 * Which controls to show. This mirrors crates/policy so people aren't offered what would fail, and it grants nothing:
 * the server decides each request again.
 */
export function viewerActions(task: Task, me: string, role: string | undefined, archived = false) {
  if (archived) return { review: false, respond: false, submit: false, cancel: false, assign: false, unassign: false, edit: false, setReviewer: false, setRequester: false };
  const admin = isAdmin(role);
  const manages = task.requester === me || admin;
  const live = !isTerminal(task.status);
  return {
    review: task.status === "submitted" && task.reviewer === me && task.assignee !== me,
    // The assignee hands in work, whoever they are. The server decides again.
    submit: task.status === "accepted" && task.assignee === me,
    // Accept or decline an offer, which only the one it's offered to can do.
    respond: task.status === "offered" && task.assignee === me,
    cancel: manages && live,
    assign: manages && (task.status === "open" || task.status === "offered"),
    // Take it back to nobody (ruling 132): offered or accepted, never by its own assignee, who declines or releases instead.
    unassign: manages && (task.status === "offered" || task.status === "accepted") && task.assignee !== null && task.assignee !== me,
    edit: manages && live && task.status !== "submitted",
    // Once there's a submission to judge, a requester can't choose who judges it.
    setReviewer: live && (admin || (manages && task.status !== "submitted")),
    // Decision 24. The Coordinator's own takeover arrives with access presets in M1.
    setRequester: live && admin,
  };
}

/**
 * Whether to offer "Switch to no code" (issue 974): a linked code task never handed in, still open, offered or accepted, to its
 * requester or an owner or admin. `linked` is the room's repository read; display only, since Rust decides again.
 */
export function maySwitchToNoCode(task: Task, me: string, role: string | undefined, linked: boolean, archived = false) {
  if (archived || !linked || task.no_code === true || task.submission_no > 0) return false;
  if (task.status !== "open" && task.status !== "offered" && task.status !== "accepted") return false;
  // Never the assignee, even one that's also its requester, an owner or an admin (the security review of PR 1006).
  if (task.assignee === me) return false;
  return task.requester === me || isAdmin(role);
}

/** Decision 22: guests don't create tasks from the dashboard. This shows a control, and the server decides again. */
export const canCreateTask = (role: string | undefined) => role === "owner" || role === "admin" || role === "member";

/** The API lists a room's owner apart from its members, so being absent from `members` doesn't mean having no role. */
export const roleOf = (room: Pick<Room, "owner" | "members">, me: string) => (room.owner === me ? "owner" : room.members?.find((member) => member.principal_id === me)?.role);

/** Everyone in the room, whether or not they could review. An owner who left stays recorded as its owner, but isn't here, and only those who manage access are told. */
const whoIsHere = (room: Pick<Room, "owner" | "members" | "owner_left_at">) => [...new Set([...(room.owner_left_at ? [] : [room.owner]), ...(room.members ?? []).map((member) => member.principal_id)])];

/** Whether a member could review, as far as this read says. Access goes only to those who manage it, so anyone else can pick someone the server then refuses. */
const canReview = (member: Member, room: Pick<Room, "require_person_review">) => {
  if (room.require_person_review && member.principal_id.startsWith("agt_")) return false;
  return !member.access || (member.access.review === "when_named" && member.access.artifacts !== "shared");
};

/** Who can be named reviewer: the owner and every member who could review, never the assignee. The server checks again. */
export const reviewerChoices = (room: Pick<Room, "owner" | "members" | "require_person_review" | "owner_left_at">, assignee: string) => [...new Set([...(room.owner_left_at ? [] : [room.owner]), ...(room.members ?? []).filter((member) => canReview(member, room)).map((member) => member.principal_id)])].filter((id) => id !== assignee);

type Flags = Pick<Task, "needs_attention" | "needs_reviewer" | "needs_requester" | "requester" | "reviewer">;

/** Whether the read says which side a flag needs (ruling Q-C). Every reader of the flag gets it, a guest included. */
const readSays = (task: Flags) => typeof task.needs_reviewer === "boolean" && typeof task.needs_requester === "boolean";

/**
 * Who named on a flagged task has left, as far as this read shows. A guest sees only itself in `members`, and a departed
 * owner stays listed, so this can come back with neither.
 */
function whoLeft(task: Flags, room: Pick<Room, "owner" | "members">, role: string | undefined) {
  if (!task.needs_attention || role === "guest") return { requester: false, reviewer: false };
  const present = new Set(whoIsHere(room));
  return { requester: !present.has(task.requester), reviewer: !present.has(task.reviewer) };
}

/** What a flagged task needs: what the read says, or, from a read made before it said, a guess from who has left. */
export function flagged(task: Flags, room: Pick<Room, "owner" | "members">, role: string | undefined) {
  if (!task.needs_attention) return { requester: false, reviewer: false };
  if (readSays(task)) return { requester: task.needs_requester === true, reviewer: task.needs_reviewer === true };
  return whoLeft(task, room, role);
}

/**
 * Who could become the reviewer or requester. Choosing the same one again is pointless, except on a flag nobody can place:
 * someone who left and came back still has the flag, and naming them again is what clears it.
 */
function choicesFor(ids: string[], current: string, side: "requester" | "reviewer", task: Flags, room: Pick<Room, "owner" | "members">, role: string | undefined) {
  const need = flagged(task, room, role);
  // When the read says this side is flagged, the current one is offered only if still here, as `ids` holds only those.
  const keepCurrent = readSays(task) ? need[side] : task.needs_attention && !need.requester && !need.reviewer;
  return ids.filter((id) => keepCurrent || id !== current);
}
export const newReviewerChoices = (room: Pick<Room, "owner" | "members" | "require_person_review">, task: Flags & Pick<Task, "assignee">, role: string | undefined) => choicesFor(reviewerChoices(room, task.assignee ?? ""), task.reviewer, "reviewer", task, room, role);
export const newRequesterChoices = (room: Pick<Room, "owner" | "members" | "owner_left_at">, task: Flags, role: string | undefined) => choicesFor(whoIsHere(room), task.requester, "requester", task, room, role);

/** The flag in words, including who can fix it, because that's often not the person reading. */
export function flagText(task: Task, room: Pick<Room, "owner" | "members" | "status" | "require_person_review" | "owner_left_at">, me: string, role: string | undefined) {
  const can = viewerActions(task, me, role);
  const need = flagged(task, room, role);
  const left = whoLeft(task, room, role);
  const whom = need.requester && need.reviewer ? "a new reviewer and a new requester" : need.requester ? "a new requester" : need.reviewer ? "a new reviewer" : "a new reviewer or requester";
  // A guest's read holds only itself, so it can't tell who left or why, and shouldn't be told a reason it can't know.
  const canTell = role !== undefined && role !== "guest";
  // Nobody named on it has left, so the flag came from what someone can do here, or from someone who left and came back.
  const stillHere = !left.requester && !left.reviewer;
  const reviewerIsAgent = task.reviewer.startsWith("agt_");
  const said = readSays(task) && (need.requester || need.reviewer);
  const why = need.requester && need.reviewer ? "Someone named on it left, and may have come back." : need.requester ? "Its requester left, and may have come back." : "Its reviewer may not be able to review here any more, or left and came back.";
  const opening = !canTell
    ? `This task needs ${whom}.`
    : !stillHere
      ? `Someone left this workroom, so this task needs ${whom}.`
      : room.require_person_review && reviewerIsAgent && !need.requester
        ? "This workroom requires a person to review, so this task needs a new reviewer."
        : said
          ? `This task needs ${whom}. ${why}`
          : "This task needs a new reviewer or requester. Its reviewer may not be able to review here any more, or someone named on it left, or left and came back.";
  if (isArchivedRoom(room)) return `${opening} It can be fixed once the workroom is back.`;
  const fixable = need.requester === need.reviewer ? can.setRequester || can.setReviewer : need.requester ? can.setRequester : can.setReviewer;
  // The choice is the row's own menu in the task's properties (task-people.tsx).
  const where = need.requester && !need.reviewer ? "the Requester row" : need.reviewer && !need.requester ? "the Reviewer row" : "the Requester and Reviewer rows";
  return `${opening} ${fixable ? `You can choose in ${where}.` : "An owner or admin of this workroom can fix it."}`;
}

/** What the edit form holds. Dates are in the form a date-and-time field uses, so an untouched one compares equal. */
export type TaskDraft = { title: string; instructions: string; criteria: string; due: string };

/** The viewer's own clock, which is what a date-and-time field shows. */
export function toLocalInput(at: number) {
  const local = new Date(at - new Date(at).getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

export const draftOf = (task: Task): TaskDraft => ({ title: task.title, instructions: task.instructions, criteria: task.acceptance_criteria ?? "", due: task.due_at === null ? "" : toLocalInput(task.due_at) });

export type TaskPatch = { title?: string; instructions?: string; acceptance_criteria?: string; due_at?: number };

/**
 * Only what changed, because Rust compares what it's sent, and resending the same words mustn't look like a change. There's no
 * way to remove a due date: the API treats a missing one as "leave it alone".
 */
export function taskPatch(task: Task, draft: TaskDraft): TaskPatch {
  const base = draftOf(task);
  const patch: TaskPatch = {};
  if (draft.title.trim() !== base.title.trim()) patch.title = draft.title.trim();
  if (draft.instructions.trim() !== base.instructions.trim()) patch.instructions = draft.instructions.trim();
  if (draft.criteria.trim() !== base.criteria.trim()) patch.acceptance_criteria = draft.criteria.trim();
  if (draft.due !== "" && draft.due !== base.due) patch.due_at = new Date(draft.due).getTime();
  return patch;
}

/** Decision 4: this edit would send accepted work back to be accepted again. Rust decides the same way, and the result says what happened. */
export const reoffers = (task: Pick<Task, "status">, patch: TaskPatch) => task.status === "accepted" && (patch.instructions !== undefined || patch.acceptance_criteria !== undefined);

/** Only what the person changed: the rest may be someone else's words, which can't show here as if they were the person's. */
export function ownWords(saved: { readAt: Task; draft: TaskDraft }) {
  const before = draftOf(saved.readAt);
  const fields: [string, string, string][] = [
    ["Title", saved.draft.title, before.title],
    ["Instructions", saved.draft.instructions, before.instructions],
    ["Acceptance criteria", saved.draft.criteria, before.criteria],
  ];
  return fields.filter(([, mine, theirs]) => mine.trim() !== theirs.trim() && mine.trim() !== "").map(([label, mine]) => ({ label, text: mine }));
}

/** Limits from crates/core, in bytes, so a form can say so before the server refuses. */
export const LIMITS = { title: 500, instructions: 64 * 1024, criteria: 16 * 1024, message: 16 * 1024 };
export const tooLong = (text: string, limit: number) => new TextEncoder().encode(text.trim()).length > limit;

/** Keeps what the person typed over what someone else just changed, without undoing changes to fields they never touched. */
export function rebaseDraft(draft: TaskDraft, readAt: Task, latest: Task): TaskDraft {
  const before = draftOf(readAt);
  const now = draftOf(latest);
  return { title: draft.title === before.title ? now.title : draft.title, instructions: draft.instructions === before.instructions ? now.instructions : draft.instructions, criteria: draft.criteria === before.criteria ? now.criteria : draft.criteria, due: draft.due === before.due ? now.due : draft.due };
}

/** What moved between two reads of a task, in words, for a person whose edit just lost a race. */
export function changedSince(readAt: Task, latest: Task) {
  const before = draftOf(readAt);
  const now = draftOf(latest);
  const changed = [before.title !== now.title && "title", before.instructions !== now.instructions && "instructions", before.criteria !== now.criteria && "acceptance criteria", before.due !== now.due && "due date", readAt.status !== latest.status && "status", readAt.assignee !== latest.assignee && "assignee", readAt.reviewer !== latest.reviewer && "reviewer", readAt.requester !== latest.requester && "requester"];
  return changed.filter((item): item is string => item !== false);
}

export type TaskChange = "edit" | "reviewer" | "requester" | "message" | "archive" | "restore" | "noCode" | "unassign";

const LOST: Record<TaskChange, string> = {
  edit: "We can't tell whether your edit saved. Save again without changing it: that can't apply it twice.",
  reviewer: "We can't tell whether the reviewer changed, so we read the task again. Check the reviewer above before trying again.",
  requester: "We can't tell whether the requester changed, so we read the task again. Check the requester above before trying again.",
  message: "We can't tell whether this posted. Post it again without changing it: that can't post it twice.",
  archive: "We can't tell whether this task was archived, so we read it again. Check above before trying again.",
  restore: "We can't tell whether this task was restored, so we read it again. Check above before trying again.",
  noCode: "We can't tell whether this task was switched to no code, so we read it again. Check above before trying again.",
  unassign: "We can't tell whether this task was taken back, so we read it again. Check the assignee above before trying again.",
};

const REFUSED: Record<TaskChange, Record<string, string>> = {
  edit: {
    invalid_argument: "A title and instructions are required, and each has a length limit.",
    not_allowed: "Only this task's requester, or an owner or admin of this workroom, can edit it.",
  },
  reviewer: {
    self_sign_off: "The reviewer can't be the person doing the work. Choose someone else, or offer the task to someone else first.",
    invalid_argument: "That person isn't in this workroom any more, or can't review here. Choose someone else.",
    not_allowed: "Only this task's requester, or an owner or admin of this workroom, can change the reviewer. Once work is submitted, only an owner or admin can.",
  },
  requester: {
    invalid_argument: "That person isn't in this workroom any more. Choose someone else.",
    not_allowed: "Only an owner or admin of this workroom can change the requester.",
  },
  message: {
    invalid_argument: "A message can't be empty, and it can be at most 16 KB.",
  },
  archive: {
    not_allowed: "Only this workroom's owner, an admin or a coordinator can archive tasks.",
  },
  restore: {
    not_allowed: "Only this workroom's owner, an admin or a coordinator can restore archived tasks.",
  },
  noCode: {
    not_allowed: "Only this task's requester, or an owner or admin of this workroom, can switch it to no code.",
    already_submitted: "Work was already handed in on this task, so it stays a code task. Make a new task marked No code instead.",
    no_code_task: "This task is already no code.",
    task_not_linked: "This task isn't linked to the workroom's repository, so there's no code to leave out.",
    invalid_transition: "This task is finished, so it can't be switched.",
    payment_locked: "This task's payment is under way, so what it delivers can't change.",
  },
  unassign: {
    not_allowed: "Only this task's requester, or an owner or admin of this workroom, can take it back, and never from yourself.",
    // True while Checkout is open as well as once funded; the payee may be the person who controls an agent assignee.
    payment_locked: "Payment is under way for this task's assignee, so it can't be taken back. Cancel the task, or ask its assignee to give it back.",
    invalid_transition: "This task has moved on (submitted or finished), so it can't be taken back. Request changes or cancel instead.",
  },
};

/** A refusal can't rule out an earlier attempt: access and rate limits answer before the replay lookup. Its key is still good, so posting again is still safe. */
export const messageStillUnknown = (status: number) => (status === 401 ? "You've been signed out, so we still can't tell whether this posted. Copy your text, then sign in again." : "We still can't tell whether this posted. Check the thread above, and post it again without changing it: that can't post it twice.");

/** What to say when a change fails. A refusal says why, except that anything about access stays general. */
export function changeProblem(change: TaskChange, code: string, status: number) {
  if (code === "unknown" || status >= 500) return LOST[change];
  const nothingChanged = change === "message" ? "That didn't post." : "That didn't save, and nothing changed.";
  if (status === 401) return `${nothingChanged} Your session has ended. Copy anything you want to keep, then sign in again.`;
  if (status === 429) return `${nothingChanged} Too many requests, so wait a minute and try again.`;
  if (code === "workspace_archived") return `${nothingChanged} This workroom is archived, so nothing new can happen in it. Its owner or an admin can bring it back.`;
  return `${nothingChanged} ${REFUSED[change][code] ?? "You may no longer be allowed to do this."}`;
}

/** A workroom and task named together, for a Sheet that isn't on its workroom's own page. Neither ID can hold a dot. */
export const crossRoomTarget = (workspace: string, task: string) => `${workspace}.${task}`;

export function parseCrossRoomTarget(target: string) {
  const match = /^([\w-]{1,128})\.([\w-]{1,128})$/.exec(target);
  return match ? { workspace: match[1], task: match[2] } : null;
}

/**
 * A review that lost a race, because the submission changed or the task moved on, is the same to the person as a
 * version conflict: nothing was saved, and they should look at the latest before deciding again.
 */
export const asConflict = <T extends { ok: boolean; code?: string }>(result: T): T => (!result.ok && (result.code === "submission_mismatch" || result.code === "invalid_transition" || result.code === "commit_changed") ? { ...result, code: "version_conflict" } : result);

/**
 * Unassign checks the version before the status, so a stale page taking back a task that has since been submitted or
 * finished gets `version_conflict`, not `invalid_transition`. Given the status read once after that conflict (null when the
 * read failed), this says "moved on" when that's why; anything else stays the conflict it was. Never a retry.
 */
export const movedOnConflict = <T extends { ok: boolean; code?: string }>(result: T, now: TaskStatus | null): T => (!result.ok && result.code === "version_conflict" && (now === "submitted" || (now !== null && isTerminal(now))) ? { ...result, code: "invalid_transition" } : result);

/** A lost response or a server error may have come after the task was committed. The form's key is unchanged, so sending it again returns that task. */
export const UNKNOWN_CREATE = "We can't tell whether this task was created. Send it again without changing it: that can't make a second task.";

/** What to say about a create that didn't succeed. Only a refusal or a limit means nothing happened. */
export function createProblem(status: number, code: string) {
  if (status >= 500) return UNKNOWN_CREATE;
  if (status === 429) return "That didn't save, and nothing changed. Too many requests, so wait a minute and try again.";
  const nothingChanged = "That didn't save, and nothing changed.";
  if (code === "self_sign_off") return `${nothingChanged} The reviewer and the assignee can't be the same.`;
  if (code === "invalid_argument") return `${nothingChanged} Check the fields. The title and instructions are required, and the reviewer and assignee must still be in this workroom.`;
  if (code === "limit_exceeded") return `${nothingChanged} This workroom has too many open tasks. Finish or cancel some first.`;
  if (code === "workspace_archived") return `${nothingChanged} This workroom is archived, so nothing new can happen in it. Its owner or an admin can bring it back.`;
  if (code === "cycles_off") return `${nothingChanged} Cycles are off in this workroom now, so choose No cycle and create it again.`;
  if (code === "cycle_not_found") return `${nothingChanged} That cycle isn't in this workroom any more, so choose another, or No cycle.`;
  // Stays general, because anything more may say something about access.
  return `${nothingChanged} You may no longer be allowed to do this.`;
}
