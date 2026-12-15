import { parseTaskRelease } from "../w/[id]/tasks/release-stage";
import type { TaskSummary } from "../w/[id]/tasks/task-model";
import { isIdeaNotice, isPaymentNotice, SHOWN_KINDS, shownItems, TEST_REPORT, WORK_LOG_REVIEW, type NotificationItem, type NotificationPage, type PaymentNoticeKind } from "../notifications/notifications-model";
import { usd } from "../w/[id]/tasks/payment-model";
import { asksForApprovals } from "./attention-model";

/**
 * Today's cards and quiet lines (DEMO-TO-WEB.md slice 4), from what the server answered. Nothing here decides anything:
 * whether a card is the viewer's comes from the server's own answer for them (they're the named reviewer, the release list
 * or the room's release configuration was answered to them, the listing says they own or administer the room), never
 * from a state name alone. Rust decides every command again.
 */

export type RoomTask = { workspace: string; workspaceName: string; task: TaskSummary };

/**
 * A flagged task (`needs_attention`) needs a new reviewer or requester, and only the room's owner or an admin can name one
 * for someone who left. Which cards show uses the listing's role, a read model that can lag, so it only chooses what to
 * show. `managed` is the room's own read for the room Today is scoped to, the server's current answer: there it replaces
 * the listing. Whether a card is the viewer's, and orange, is `flaggedNeedsYou`'s. In an archived room nothing can be decided.
 */
export function flaggedFor(seen: RoomTask[], roles: Record<string, string>, archived: Set<string>, managed: { id: string; canManage: boolean } | null = null): RoomTask[] {
  const manages = (workspace: string) => (managed?.id === workspace ? managed.canManage : asksForApprovals(roles[workspace] ?? ""));
  return unique(seen.filter(({ workspace, task }) => task.needs_attention && manages(workspace) && !archived.has(workspace) && task.status !== "completed" && task.status !== "canceled"));
}

/**
 * Orange for a flagged task only from the room's own read (`policy_version`, sent only to those who may manage it), which
 * Today has for the room it's scoped to. Elsewhere the role is the listing's, which can lag, so the card stays neutral.
 */
export const flaggedNeedsYou = (workspace: string, room: { id: string; canManage: boolean } | null) => room !== null && room.id === workspace && room.canManage;

/** Work moving without the viewer: offered or being built, in a room that isn't archived. Quiet, never a card. */
export function movingOf(seen: RoomTask[], archived: Set<string>): RoomTask[] {
  return unique(seen.filter(({ workspace, task }) => (task.status === "offered" || task.status === "accepted") && !archived.has(workspace)));
}

function unique(items: RoomTask[]) {
  const kept = new Map<string, RoomTask>();
  for (const item of items) {
    const key = `${item.workspace}:${item.task.id}`;
    const held = kept.get(key);
    if (!held || held.task.version < item.task.version) kept.set(key, item);
  }
  return [...kept.values()];
}

/**
 * Rooms Today looks in for approved work that isn't live, past which it says how many it didn't. Each costs a configuration
 * read and, where release is on, one page of its newest completed tasks.
 */
export const MAX_LIVE_ROOMS = 5;

/** Past this many approved tasks, Today doesn't check whether they're live, and says so. Ship checks its own room's. */
export const MAX_LIVE_CHECKS = 6;

export type LiveCandidate = { workspace: string; task: string };

/**
 * Approved tasks whose release this page may ask about, from each room's current state (issue 845), never the inbox: the
 * completed tasks of each room read, newest first, taken in turns so one busy room can't use up every check, and never
 * one already waiting for approval, which has its own card. Which rooms are read (owned or administered, not archived,
 * release on) is the caller's: only their owners and admins are answered a room's release configuration.
 */
export function liveCandidates(rooms: { workspace: string; tasks: Pick<TaskSummary, "id" | "status">[] }[], waiting: Set<string>): LiveCandidate[] {
  const queues = rooms.map(({ workspace, tasks }) => tasks.filter((task) => task.status === "completed" && !waiting.has(task.id)).map((task) => ({ workspace, task: task.id })));
  const seen = new Set<string>();
  const out: LiveCandidate[] = [];
  for (let turn = 0; queues.some((queue) => turn < queue.length); turn += 1) {
    for (const queue of queues) {
      const next = queue[turn];
      if (!next) continue;
      const key = `${next.workspace}:${next.task}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(next);
    }
  }
  return out;
}

/** When Podster recorded the task's merge, from its release status, to order cards newest first. Null if it didn't say. */
export function mergedAtOf(body: unknown): number | null {
  if (typeof body !== "object" || body === null) return null;
  const merge = (body as { merge?: unknown }).merge;
  if (typeof merge !== "object" || merge === null) return null;
  const at = (merge as { observed_at?: unknown }).observed_at;
  return typeof at === "number" ? at : null;
}

/** Where an approved task's release stands, as Today needs it. `other` is anything Today doesn't show: live, replaced, not merged. */
export type LiveStand = "not-live" | "going-live" | "other" | "failed";

const GOING = new Set(["queued", "uploading", "uncertain", "awaiting_confirmation"]);
const ENDED = new Set(["declined", "failed", "unpublished"]);

/**
 * One task's release status, read for shape. Approved, not live yet is a merged task with nothing released, or whose latest
 * attempt ended without serving it. A merge that hasn't succeeded isn't releasable yet, and isn't this card. An answer of
 * any other shape is a failed check, never "not live".
 */
export function liveStandOf(body: unknown): LiveStand {
  if (typeof body !== "object" || body === null) return "failed";
  const merge = (body as { merge?: unknown }).merge;
  if (typeof merge !== "object" || merge === null || typeof (merge as { state?: unknown }).state !== "string") return "failed";
  const read = parseTaskRelease(body);
  if (read.kind === "failed" || read.kind === "malformed") return "failed";
  if ((merge as { state: string }).state !== "succeeded") return "other";
  if (read.kind === "hidden") return "other";
  if (read.kind === "none") return "not-live";
  const { release } = read;
  if (release.served) return "other";
  if (GOING.has(release.state)) return "going-live";
  if (ENDED.has(release.state)) return "not-live";
  return "other";
}

/** The demo's heading: how many decisions wait, in words. */
const WORDS = ["Nothing needs you", "One thing needs you", "Two things need you", "Three things need you", "Four things need you", "Five things need you", "Six things need you"];
export const headingFor = (count: number) => (count < WORDS.length ? WORDS[count] : `${count} things need you`);

/** Today is a briefing: it shows at most this many unread updates, and links to Notifications for the rest (issue 845). */
export const UPDATES_SHOWN = 5;

/**
 * The kinds Today reads: everything Notifications shows but the Ideas notices, which architect ruling 110 keeps to
 * Notifications, so they never take a place in Today's short page.
 */
export const TODAY_KINDS = SHOWN_KINDS.filter((kind) => !isIdeaNotice(kind));

/**
 * The unread notifications Today asks for: the same store, view and items as Notifications' Unread view, of `TODAY_KINDS`,
 * one more than it shows so it can tell there's more. Reading marks nothing; only Notifications' own buttons and a test
 * report card's Done do, one item at a time.
 */
export const UPDATES_PATH = `/api/v1/notifications?${new URLSearchParams({ limit: String(UPDATES_SHOWN + 1), view: "unread", kinds: TODAY_KINDS.join(",") })}`;

/**
 * `items` are the newest unread, at most `UPDATES_SHOWN`. `more` is true when Today knows there are others it doesn't show,
 * and `maybeMore` when the server has older pages it didn't read, which may or may not hold more. `incomplete` is the
 * server's: some rooms didn't answer.
 */
export type Updates = { items: NotificationItem[]; more: boolean; maybeMore: boolean; incomplete: boolean };

/** Only what Notifications itself would show as unread: kinds it knows, with their IDs, not read and not done. */
export function updatesOf(page: NotificationPage): Updates {
  // A paid task's notices, a work log to check and a test report are Today's cards (`paymentNoticesOf`, `workLogNoticesOf`,
  // `testReportNoticesOf`), so they aren't listed twice here. Ideas notices stay in Notifications (ruling 110).
  const unread = shownItems(page).filter((item) => !item.read && !item.done && !isPaymentNotice(item.kind) && item.kind !== WORK_LOG_REVIEW && item.kind !== TEST_REPORT && !isIdeaNotice(item.kind));
  const more = unread.length > UPDATES_SHOWN;
  return { items: unread.slice(0, UPDATES_SHOWN), more, maybeMore: !more && !!page.next_before, incomplete: page.incomplete };
}

/**
 * A paid task's decision for its payer (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 3, "Today cards"): the unread
 * payment notices on Today's own notifications read. The API returns one only to the record's payer and only while it still
 * applies, so nothing here decides whether it's theirs. One card a task and kind.
 */
export function paymentNoticesOf(page: NotificationPage): NotificationItem[] {
  const seen = new Set<string>();
  return shownItems(page).filter((item) => {
    if (!isPaymentNotice(item.kind) || item.read || item.done) return false;
    const key = `${item.workspace_id}:${item.task_id}:${item.kind}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * A work log to check before it's shared (issue 980; the demo's "sent a work log · check it before … sees it" card): the
 * unread `work_log_review` notices on Today's own notifications read. The API sends one only to the person who controls the
 * agent, and only while its draft may still be shared, so nothing here decides whether it's theirs. One card a task.
 */
export function workLogNoticesOf(page: NotificationPage): NotificationItem[] {
  const seen = new Set<string>();
  return shownItems(page).filter((item) => {
    if (item.kind !== WORK_LOG_REVIEW || item.read || item.done) return false;
    const key = `${item.workspace_id}:${item.task_id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Someone else's test report on a task the person asked for (issue 976; the demo's `tstNoticeCard`): the unread, undone
 * `test_report` notices on Today's own notifications read. The API sends one only to the task's requester, and only while
 * they still are and may read its reports, so nothing here decides whether it's theirs. It asks for nothing, so its card is
 * neutral and never counted (architect ruling 110). One card a notice, as the demo has: each names its reporter.
 */
export function testReportNoticesOf(page: NotificationPage): NotificationItem[] {
  return shownItems(page).filter((item) => item.kind === TEST_REPORT && !item.read && !item.done);
}

/** Cards past this many show without their amount and names, so a long list can't spend the person's reads. */
export const MAX_PAYMENT_READS = 3;

/**
 * What a payment card shows, from the payer's own reads. `amount` is null when the record's read didn't answer; `assignee`
 * and `payee` are principal IDs, or null when nobody can be named. `title` is the task's, agent-written text, or null.
 */
export type PaymentCard = { item: NotificationItem & { kind: PaymentNoticeKind; task_id: string }; workspaceName: string; title: string | null; amount: number | null; assignee: string | null; payee: string | null };

/**
 * The demo's `payCard` sentence. Names are display names already made plain, never a task title. Without an amount or a
 * name, a plainer sentence says the same thing rather than a guess.
 */
export function paymentCardText(kind: PaymentNoticeKind, { amount, assignee, payee }: { amount: number | null; assignee: string | null; payee: string | null }) {
  switch (kind) {
    case "payment_fund":
      return `${assignee ? `${assignee} can't accept it` : "It can't be accepted"} until you ${amount === null ? "fund it" : `pay ${usd(amount)}`} on Stripe's page.`;
    case "payment_release":
      return amount === null ? "Release the payment when you're happy." : `Release ${usd(amount)}${payee ? ` to ${payee}` : ""} when you're happy.`;
    case "payment_failed":
      return "Nothing was paid. Fund it again or remove the budget.";
  }
}

/**
 * The undone `idea_submitted` notices Today asks for (architect ruling 112): one page of the Notifications store's inbox view
 * (not done, read or not), of that kind only. They only choose which rooms to ask; the count is each room's own read.
 */
export const IDEA_NOTICES_PATH = `/api/v1/notifications?${new URLSearchParams({ limit: "50", kinds: "idea_submitted" })}`;

/** Rooms Today asks for new ideas (ruling 112). Each costs one `listIdeas` read. */
export const MAX_IDEA_ROOMS = 3;

/** One page of a room's ideas inbox, which is everything not archived, newest first: the Ideas page's own page size. */
export const ideasInboxPath = (workspace: string) => `/api/v1/workspaces/${encodeURIComponent(workspace)}/ideas?view=inbox&limit=100`;

/**
 * The rooms whose undone `idea_submitted` notices name them, newest first, at most `MAX_IDEA_ROOMS`, leaving out archived
 * rooms, where nothing can be decided. The API shows the notice only to someone who still triages there, and the room's own
 * read decides again. Scoped to a room (`only`), only that room's notices count, so other rooms never crowd it out.
 */
export function ideaRoomsOf(page: NotificationPage, archived: Set<string>, only: string | null = null): string[] {
  const rooms: string[] = [];
  for (const item of shownItems(page)) {
    if (item.kind !== "idea_submitted" || item.done || (only !== null && item.workspace_id !== only) || archived.has(item.workspace_id) || rooms.includes(item.workspace_id)) continue;
    rooms.push(item.workspace_id);
    if (rooms.length === MAX_IDEA_ROOMS) break;
  }
  return rooms;
}

/** What one room's "Ideas · N new" card shows. `title` is the newest new idea's, person- or agent-written, or null once erased. */
export type IdeaCard = { workspace: string; workspaceName: string; count: number; more: boolean; title: string | null; senders: string[]; at: number | null };

type IdeaRow = { title: string | null; status: string; submitter_id: string; created_at: number; archived_at: number | null };

/**
 * A room's card from its own `listIdeas?view=inbox` answer (ruling 112): the count is its ideas with `status=new`. No new
 * idea, or an answer of another shape, is no card. `more` says the room has another page this didn't read, so the count is
 * a lower bound.
 */
export function ideaCardOf(workspace: string, workspaceName: string, body: unknown): IdeaCard | null {
  if (typeof body !== "object" || body === null || !Array.isArray((body as { ideas?: unknown }).ideas)) return null;
  const rows = (body as { ideas: IdeaRow[] }).ideas.filter((idea) => typeof idea === "object" && idea !== null && idea.status === "new" && !idea.archived_at);
  if (rows.length === 0) return null;
  const senders: string[] = [];
  for (const idea of rows) if (typeof idea.submitter_id === "string" && !senders.includes(idea.submitter_id)) senders.push(idea.submitter_id);
  const newest = rows.reduce((a, b) => (b.created_at > a.created_at ? b : a));
  const next = (body as { next_before?: unknown }).next_before;
  return { workspace, workspaceName, count: rows.length, more: typeof next === "number", title: typeof newest.title === "string" ? newest.title : null, senders, at: typeof newest.created_at === "number" ? newest.created_at : null };
}

/** The demo's `ideaCard` sentence's names: two by name, then how many more. Names are display names already made plain. */
export function sendersText(names: string[]) {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, 2).join(", ")} and ${names.length - 2} more`;
}
