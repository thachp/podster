import type { GatewayResult } from "@/lib/gateway/result";
import { loadTasks } from "../w/[id]/tasks/load-tasks";
import type { Task } from "../w/[id]/tasks/task-model";
import type { NotificationItem, NotificationPage } from "../notifications/notifications-model";
import { isRecord } from "../w/[id]/tasks/payment-model";
import { flaggedFor, IDEA_NOTICES_PATH, ideaCardOf, ideaRoomsOf, ideasInboxPath, liveCandidates, liveStandOf, MAX_LIVE_CHECKS, MAX_LIVE_ROOMS, MAX_PAYMENT_READS, mergedAtOf, movingOf, paymentNoticesOf, testReportNoticesOf, updatesOf, UPDATES_PATH, workLogNoticesOf, type IdeaCard, type PaymentCard, type RoomTask, type Updates } from "./today-model";
import { RULES_ATTENTION_PATH, rulesAttentionOf, type RulesAttention } from "./runner-rules-today";
import { asksForApprovals, isRollback, parseApprovals, reviewsFor, rollbackNames, type ApprovalItem, type Inbox, type ReviewItem, type RoomEntry } from "./attention-model";
import { parseReleaseList } from "../w/[id]/ship/release-history";

type Query = <T>(path: string) => Promise<GatewayResult<T>>;

/**
 * There's no query across rooms for "reviews assigned to me", so this asks each room, against the person's limit of 600
 * calls a minute (120 until 2026-11-29). A render costs 2 for the shell (the session read isn't counted), 4 for the inbox,
 * the unread notifications (issue 845), listing and agent names, 1 per shared organization named (`MAX_NAMED_ORGS`), 1 per room asked, and up to `MAX_TITLE_READS`, plus 1 for each
 * room the listing hasn't caught up with. That's 36 at these limits. Opening and closing a task's Sheet doesn't render this
 * page again, but a decision does, and adds the Sheet's own reads, so about 17 decisions a minute use it all up. With 3 rooms,
 * one unread and one shared organization it's 12, the release read below included (`call-budget.test.tsx` pins it). It
 * stops here and says so.
 *
 * Release approvals (M6 step 10(b)) add 1 read while release is off for the deployment, which is everywhere today, when
 * the first room the person owns or administers answers: it answers as a route that doesn't exist, and that says it for
 * every room. If that room can't be read (the person left it, say), the rest are asked too, so it is at most
 * `MAX_APPROVAL_ROOMS`, off or on: at most 46 a render at these limits. A room with a rollback waiting adds 1 page of its
 * releases, so the rollback's dialog can name the release it goes back to and the one served now (the architect's ruling of
 * 2026-12-28): only where one waits, so none today and at most `MAX_APPROVAL_ROOMS` more.
 *
 * Today (DEMO-TO-WEB.md slice 4) adds, only while release answers for the deployment, for at most `MAX_LIVE_ROOMS` rooms
 * the person owns or administers, 1 configuration read each and, where release is on, 1 page of its newest completed tasks,
 * then 1 release-status read for each of at most `MAX_LIVE_CHECKS` of those tasks, to say which are approved and not live
 * yet: at most 16. Scoped to a room, it adds that room's read, which the shell's Sidebar shares, and 1 page of its newest
 * tasks, for its flagged tasks and what's moving there: 2. At most 64 a render at these limits.
 *
 * A paid task's notices (issue 846, slice P9b) come on the notifications read Today already makes. Only when there are some,
 * each of at most `MAX_PAYMENT_READS` adds 1 read of its payment record, for the amount and who's paid, and 1 of its task
 * when no read above had it, for its title and assignee: at most 6, so at most 70 a render at these limits.
 *
 * A test report's notice (issue 976) adds nothing: its card names the task only where a read above had its title.
 *
 * Runner rules (issue 1046) add 1 read, `listRunnerRulesAttention`, which answers across rooms for the person's own agents
 * that rooms' rules hold: at most 71 a render.
 *
 * New ideas (architect ruling 112) add 1 read of the person's undone `idea_submitted` notices and, for at most
 * `MAX_IDEA_ROOMS` rooms they name, 1 `listIdeas` inbox page each: at most 4, so at most 75 a render.
 */
export const MAX_ROOMS = 20;

/** Titles only make a row readable, so they get the smallest share. Past this, a row names its room and not its task. */
export const MAX_TITLE_READS = 5;

/** Rooms asked for release approvals, past which the screen says how many weren't. */
export const MAX_APPROVAL_ROOMS = 10;

/**
 * Release approvals waiting on this person. `unavailable` while release is off for the deployment; `none` when they own
 * and administer no room, so nothing can wait on them; `failed` without the room listing, which says where to ask.
 */
export type Approvals =
  | { state: "unavailable" }
  | { state: "none" }
  | { state: "failed" }
  | { state: "read"; items: ApprovalItem[]; failedRooms: number; fullRooms: number; uncheckedRooms: number };

export type Attention = {
  /**
   * The legacy cursor inbox, read only to order review cards and find rooms the listing hasn't caught up with. Today never
   * shows it, its count or a way to acknowledge it (issue 845): what's unread is the Notifications store's answer, in
   * `updates`. Nothing moves its cursor now, so it is never where approved work is found.
   */
  inbox: Inbox | null;
  /** The newest unread notifications, the same items and meaning as Notifications' Unread view, or null when that read failed. */
  updates: Updates | null;
  reviews: ReviewItem[] | null;
  /** Rooms that couldn't be read. What's listed is then only part of the answer, and the screen must say so. */
  failedRooms: number;
  /** Rooms with more submissions than one page, so there may be reviews past it. */
  fullRooms: number;
  /** Rooms not asked at all, past `MAX_ROOMS`. */
  uncheckedRooms: number;
  roomNames: Record<string, string>;
  taskTitles: Record<string, string>;
  approvals: Approvals;
  /** Each room's role for this person, from the listing. It shows or hides a card, and decides nothing. */
  roomRoles: Record<string, string>;
  /** Flagged tasks among those read, in rooms this person owns or administers. */
  flagged: RoomTask[];
  /** Offered or being built, among those read. */
  moving: RoomTask[];
  live: Live;
  /** Whether the scoped room's page of newest tasks answered; null when Today isn't scoped to a room. */
  roomTasksRead: boolean | null;
  /** Rooms whose release configuration said Ship is off (issue 891), so their approval cards offer Decline only (ruling 40). */
  shipOff?: string[];
  /** A paid task's decisions for its payer (issue 846, slice P9b), from the unread notifications read. Empty when it failed. */
  payments?: PaymentCard[];
  /** Work logs waiting for the person who controls their agent to check them (issue 980), from the same read. */
  workLogs?: { item: NotificationItem; workspaceName: string; title: string | null; reviewer: string | null }[];
  /** Test reports someone else filed on tasks the person asked for (issue 976), from the same read, for neutral cards. */
  testReports?: { item: NotificationItem; workspaceName: string; title: string | null }[];
  /** "Ideas · N new" for rooms the person triages (ruling 112), one a room whose own read answered with new ideas. */
  ideas?: IdeaCard[];
  /** The person's own agents that rooms' Runner rules hold (issue 1046), for the demo's `rpCard` and `rpHoldCard`. */
  runnerRules?: RulesAttention;
  /** Which rooms each count of what's missing above is about, so a Today scoped to one room says only what concerns it. */
  gaps?: Gaps;
};

/**
 * The rooms behind each count of what Today couldn't read: one entry per room (or, for `liveFailed` and `liveUnchecked`, per
 * approved task) that the matching count counts. It names nothing new: each room is one the person's own reads named.
 */
export type Gaps = {
  reviewsFailed: string[];
  reviewsFull: string[];
  reviewsUnchecked: string[];
  approvalsFailed: string[];
  approvalsFull: string[];
  approvalsUnchecked: string[];
  liveFailed: string[];
  liveUnchecked: string[];
  liveFailedRooms: string[];
  liveUncheckedRooms: string[];
};

const noGaps = (): Gaps => ({ reviewsFailed: [], reviewsFull: [], reviewsUnchecked: [], approvalsFailed: [], approvalsFull: [], approvalsUnchecked: [], liveFailed: [], liveUnchecked: [], liveFailedRooms: [], liveUncheckedRooms: [] });

/**
 * Which approved tasks are live, from rooms' current state. `skipped` while release approvals didn't answer for the
 * deployment, when no release can be live and nothing is asked; `failed` counts the checks that didn't answer, and
 * `unchecked` those past the limit; `failedRooms` the rooms whose configuration or tasks couldn't be read, and
 * `uncheckedRooms` those past `MAX_LIVE_ROOMS`.
 */
export type Live =
  | { state: "skipped" }
  | { state: "read"; notLive: LiveItem[]; goingLive: LiveItem[]; failed: number; unchecked: number; failedRooms: number; uncheckedRooms: number };
/** `at` is when Podster recorded the task's merge, or null if its status didn't say. */
export type LiveItem = { workspace: string; workspaceName: string; task: string; at: number | null };

/** `canManage` is from the room's own read, the server's current answer, never the listing. */
export type AttentionOptions = { room?: string | null; managed?: { id: string; canManage: boolean } | null };

/** Hidden or gone since the listing was written. Read models lag, and only the room itself decides. Not a failure. */
const isGone = (result: { status: number }) => result.status === 403 || result.status === 404;

export async function loadAttention(query: Query, me: string, { room = null, managed = null }: AttentionOptions = {}): Promise<Attention> {
  const [inboxResult, updatesResult, roomsResult, rulesResult, ideaNotices] = await Promise.all([
    query<Inbox>("/api/v1/inbox?limit=50"),
    query<NotificationPage>(UPDATES_PATH),
    query<{ workspaces: RoomEntry[] }>("/api/v1/workspaces"),
    // One read across rooms; switched off (404), refused or failed, it adds no card.
    query<unknown>(RULES_ATTENTION_PATH).catch(() => null),
    query<NotificationPage>(IDEA_NOTICES_PATH).catch(() => null),
  ]);
  const inbox = inboxResult.ok ? inboxResult.data : null;
  const updates = updatesResult.ok ? updatesOf(updatesResult.data) : null;
  const roomNames: Record<string, string> = {};
  const roomRoles: Record<string, string> = {};
  // Nothing can be decided in an archived room. The listing can lag, and the room would still refuse.
  const archived = new Set<string>();
  if (roomsResult.ok) {
    for (const listed of roomsResult.data.workspaces) {
      roomNames[listed.workspace_id] = listed.workspace_name;
      roomRoles[listed.workspace_id] = listed.role;
      if (listed.status === "archived") archived.add(listed.workspace_id);
    }
  }

  // The listing can lag behind a room this person was just added to, and the inbox knows about those.
  const inboxRooms = new Set(inbox?.events.map((event) => event.workspace_id) ?? []);
  // The room Today is scoped to is asked first, so the limit never leaves it out.
  const rooms = [...new Set([...(room ? [room] : []), ...Object.keys(roomNames), ...inboxRooms])];
  const asked = rooms.slice(0, MAX_ROOMS);
  const titled = new Set([...inboxRooms].slice(0, MAX_TITLE_READS));

  const gaps = noGaps();
  gaps.reviewsUnchecked = rooms.slice(MAX_ROOMS);
  const taskTitles: Record<string, string> = {};
  let failedRooms = 0;
  let fullRooms = 0;
  const reviews: ReviewItem[] = [];
  const seen: RoomTask[] = [];
  const keep = (workspace: string, tasks: Task[]) => {
    for (const task of tasks) seen.push({ workspace, workspaceName: roomNames[workspace] ?? workspace, task });
  };
  let roomTasksRead: boolean | null = null;
  const roomPage = room
    ? loadTasks(query, room, "&order=newest", 1).then((result) => {
        roomTasksRead = result.ok;
        if (result.ok) {
          remember(taskTitles, result.data.tasks);
          return result.data.tasks;
        }
        return [];
      })
    : Promise.resolve([] as Task[]);
  await Promise.all(
    asked.map(async (workspace) => {
      // Without the listing or the inbox event there's no name to show yet, and the room's own read has it.
      if (!roomNames[workspace]) {
        const room = await query<{ name: string }>(`/api/v1/workspaces/${encodeURIComponent(workspace)}`);
        if (room.ok) roomNames[workspace] = room.data.name;
      }
      const submitted = await loadTasks(query, workspace, "&status=submitted&mine=true", 1);
      if (!submitted.ok) {
        if (!isGone(submitted)) {
          failedRooms += 1;
          gaps.reviewsFailed.push(workspace);
        }
        return;
      }
      if (submitted.data.more && !archived.has(workspace)) {
        fullRooms += 1;
        gaps.reviewsFull.push(workspace);
      }
      if (!archived.has(workspace)) for (const task of reviewsFor(submitted.data.tasks, me)) reviews.push({ workspace, workspaceName: roomNames[workspace] ?? workspace, task });
      remember(taskTitles, submitted.data.tasks);
      keep(workspace, submitted.data.tasks);
      // Inbox events carry IDs only. A title makes a row readable, and it's worth one more read only where there's something unread.
      if (titled.has(workspace)) {
        const mine = await query<{ tasks: Task[] }>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks?mine=true`);
        if (mine.ok) {
          remember(taskTitles, mine.data.tasks);
          keep(workspace, mine.data.tasks);
        }
      }
    }),
  );

  if (room) keep(room, await roomPage);
  const approvals = roomsResult.ok ? await loadApprovals(query, roomsResult.data.workspaces, roomNames, gaps) : ({ state: "failed" } as const);
  const shipOn = new Map<string, boolean>();
  const payments = updatesResult.ok ? await loadPayments(query, paymentNoticesOf(updatesResult.data), seen, roomNames, taskTitles) : [];
  const live = approvals.state === "read" ? await loadLive(query, { roles: roomRoles, archived, approvals, roomNames, taskTitles, first: room, shipOn, gaps }) : ({ state: "skipped" } as const);
  const shipOff = approvals.state === "read" ? await shipOffRooms(query, approvals, shipOn) : [];
  // Without the listing, which rooms are archived is unknown, so no Ideas card shows: it fails toward hiding.
  const ideas = ideaNotices?.ok && roomsResult.ok ? await loadIdeaCards(query, ideaRoomsOf(ideaNotices.data, archived, room ?? null), roomNames) : [];

  return {
    inbox,
    updates,
    // Without the listing, this can't say what's in rooms it never heard of, so it says nothing rather than too little.
    reviews: roomsResult.ok ? reviews.toReversed() : null,
    failedRooms,
    fullRooms,
    uncheckedRooms: rooms.length - asked.length,
    roomNames,
    taskTitles,
    approvals,
    roomRoles,
    flagged: flaggedFor(seen, roomRoles, archived, managed),
    moving: movingOf(seen, archived),
    live,
    roomTasksRead,
    shipOff,
    payments,
    ideas,
    runnerRules: rulesAttentionOf(rulesResult),
    gaps,
    // Names only from what Today already read: a card without its title still opens the review page.
    workLogs: updatesResult.ok
      ? workLogNoticesOf(updatesResult.data).map((item) => ({
          item,
          workspaceName: roomNames[item.workspace_id] ?? "A workroom",
          title: taskTitles[item.task_id ?? ""] ?? null,
          // The reviewer only where Today already read the task; the card says "anyone else" otherwise.
          reviewer: seen.find((held) => held.workspace === item.workspace_id && held.task.id === item.task_id)?.task.reviewer ?? null,
        }))
      : [],
    // The same: no read of its own, so a card without its title still opens the task.
    testReports: updatesResult.ok
      ? testReportNoticesOf(updatesResult.data).map((item) => ({ item, workspaceName: roomNames[item.workspace_id] ?? "A workroom", title: taskTitles[item.task_id ?? ""] ?? null }))
      : [],
  };
}

/**
 * Ruling 112: each room's own ideas inbox read gives its count. A refusal (403: the person no longer triages there) or a
 * failed read hides that room's card and says nothing, since the card is only ever a shortcut to the room's Ideas page.
 */
async function loadIdeaCards(query: Query, rooms: string[], roomNames: Record<string, string>): Promise<IdeaCard[]> {
  const cards = await Promise.all(
    rooms.map(async (workspace) => {
      const read = await query<unknown>(ideasInboxPath(workspace)).catch(() => null);
      return read?.ok ? ideaCardOf(workspace, roomNames[workspace] ?? "A workroom", read.data) : null;
    }),
  );
  return cards.filter((card): card is IdeaCard => card !== null);
}

/**
 * Each paid task notice's card: its record's amount and who's paid, and its task's title and assignee, for at most
 * `MAX_PAYMENT_READS` of them. A read that fails leaves the card's sentence plainer, never a guess, and the card still opens
 * the task, where the room decides what shows.
 */
async function loadPayments(query: Query, notices: ReturnType<typeof paymentNoticesOf>, seen: RoomTask[], roomNames: Record<string, string>, taskTitles: Record<string, string>): Promise<PaymentCard[]> {
  return Promise.all(
    notices.map(async (item, index): Promise<PaymentCard> => {
      const task = item.task_id!;
      const base = `/api/v1/workspaces/${encodeURIComponent(item.workspace_id)}/tasks/${encodeURIComponent(task)}`;
      const card: PaymentCard = { item: item as PaymentCard["item"], workspaceName: roomNames[item.workspace_id] ?? "A workroom", title: taskTitles[task] ?? null, amount: null, assignee: null, payee: null };
      const known = seen.find((held) => held.workspace === item.workspace_id && held.task.id === task)?.task;
      if (known) card.assignee = known.assignee;
      if (index >= MAX_PAYMENT_READS) return card;
      const [record, detail] = await Promise.all([query<unknown>(`${base}/payment`).catch(() => null), known ? Promise.resolve(null) : query<{ task: Task }>(base).catch(() => null)]);
      if (record?.ok && isRecord(record.data)) {
        card.amount = record.data.amount_minor;
        card.payee = record.data.payee_id ?? record.data.prospective_payee_id;
      }
      if (detail?.ok && detail.data?.task) {
        card.title = detail.data.task.title;
        card.assignee = detail.data.task.assignee;
      }
      return card;
    }),
  );
}

/**
 * The rooms with a waiting approval whose release configuration says Ship is off (issue 891, ruling 40). Reuses what
 * `loadLive` read, and asks only a room with an approval it didn't ask. A failed read leaves the room as on: the card's
 * Approve is then refused `ship_off` by Rust, never let through.
 */
async function shipOffRooms(query: Query, approvals: Extract<Approvals, { state: "read" }>, shipOn: Map<string, boolean>): Promise<string[]> {
  const rooms = [...new Set(approvals.items.map((item) => item.workspace))];
  await Promise.all(
    rooms
      .filter((workspace) => !shipOn.has(workspace))
      .map(async (workspace) => {
        const config = await query<{ ship_enabled?: unknown }>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/release-config`).catch(() => null);
        if (config?.ok && config.data?.ship_enabled === false) shipOn.set(workspace, false);
      }),
  );
  return rooms.filter((workspace) => shipOn.get(workspace) === false);
}

type LiveInput = { roles: Record<string, string>; archived: Set<string>; approvals: Extract<Approvals, { state: "read" }>; roomNames: Record<string, string>; taskTitles: Record<string, string>; first: string | null; /** Filled with each room's Ship state as its configuration said it. */ shipOn?: Map<string, boolean>; /** Filled with the rooms behind each count. */ gaps?: Gaps };

/**
 * Which approved tasks are live yet, read from each room's current state and never the inbox, whose cursor nothing moves
 * now (issue 845): a newer approval is found however many older inbox events there are. A room's release configuration
 * answers only its owner and admins, and says whether release is on for the room, which a task's own status can't: there
 * `{ exists: false }` is both "off" and "nothing asked". A room that's off has nothing to release, so its tasks aren't
 * cards, nor are a room's with Ship off (issue 891). The listing's role only chooses which rooms to ask; each room's own answer decides what it shows.
 */
async function loadLive(query: Query, { roles, archived, approvals, roomNames, taskTitles, first, shipOn, gaps = noGaps() }: LiveInput): Promise<Live> {
  const waiting = new Set(approvals.items.flatMap((item) => (item.release.task_id ? [item.release.task_id] : [])));
  const managed = Object.keys(roles).filter((workspace) => asksForApprovals(roles[workspace]) && !archived.has(workspace));
  // The room Today is scoped to is asked first, so the limit never leaves it out.
  const rooms = first && managed.includes(first) ? [first, ...managed.filter((workspace) => workspace !== first)] : managed;
  const asked = rooms.slice(0, MAX_LIVE_ROOMS);
  gaps.liveUncheckedRooms = rooms.slice(MAX_LIVE_ROOMS);
  const base = (workspace: string) => `/api/v1/workspaces/${encodeURIComponent(workspace)}`;
  let failedRooms = 0;
  const read = await Promise.all(
    asked.map(async (workspace) => {
      const config = await query<{ enabled?: unknown; ship_enabled?: unknown }>(`${base(workspace)}/release-config`);
      if (config.ok) shipOn?.set(workspace, config.data?.ship_enabled !== false);
      if (config.ok && config.data?.enabled === false) return { workspace, tasks: [] };
      // A room with Ship off (issue 891) releases nothing, so its approved tasks aren't "not live yet" cards.
      if (config.ok && config.data?.ship_enabled === false) return { workspace, tasks: [] };
      if (!config.ok && isGone(config)) return { workspace, tasks: [] };
      if (!config.ok || typeof config.data?.enabled !== "boolean") {
        failedRooms += 1;
        gaps.liveFailedRooms.push(workspace);
        return { workspace, tasks: [] };
      }
      const completed = await loadTasks(query, workspace, "&status=completed&order=newest", 1);
      if (!completed.ok) {
        if (!isGone(completed)) {
          failedRooms += 1;
          gaps.liveFailedRooms.push(workspace);
        }
        return { workspace, tasks: [] };
      }
      remember(taskTitles, completed.data.tasks);
      return { workspace, tasks: completed.data.tasks };
    }),
  );
  const candidates = liveCandidates(read, waiting);
  const checked = candidates.slice(0, MAX_LIVE_CHECKS);
  gaps.liveUnchecked = candidates.slice(MAX_LIVE_CHECKS).map(({ workspace }) => workspace);
  const notLive: LiveItem[] = [];
  const goingLive: LiveItem[] = [];
  let failed = 0;
  const statuses = await Promise.all(checked.map(({ workspace, task }) => query<unknown>(`${base(workspace)}/tasks/${encodeURIComponent(task)}/release-status`)));
  statuses.forEach((status, index) => {
    const { workspace, task } = checked[index];
    const stand = status.ok ? liveStandOf(status.data) : ("failed" as const);
    const item = { workspace, workspaceName: roomNames[workspace] ?? workspace, task, at: status.ok ? mergedAtOf(status.data) : null };
    if (stand === "failed") {
      failed += 1;
      gaps.liveFailed.push(workspace);
    }
    else if (stand === "not-live") notLive.push(item);
    else if (stand === "going-live") goingLive.push(item);
  });
  return { state: "read", notLive, goingLive, failed, unchecked: candidates.length - checked.length, failedRooms, uncheckedRooms: rooms.length - asked.length };
}

/** The room listing's own answer for "release is off for the deployment": the route answers exactly as one that doesn't exist. */
const releaseOff = (result: { ok: boolean; status?: number; code?: string }) => !result.ok && result.status === 404 && result.code === "not_found";

async function loadApprovals(query: Query, listed: RoomEntry[], roomNames: Record<string, string>, gaps: Gaps = noGaps()): Promise<Approvals> {
  const rooms = listed.filter((room) => asksForApprovals(room.role)).map((room) => room.workspace_id);
  if (rooms.length === 0) return { state: "none" };
  const asked = rooms.slice(0, MAX_APPROVAL_ROOMS);
  const read = (workspace: string) => query<unknown>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/release-approvals`);
  // Release is switched on or off for the whole deployment, so any room's "no such route" says it for every room. The
  // first room is asked alone, so today that is one read; only if it answers something else are the rest asked.
  const first = await read(asked[0]);
  if (releaseOff(first)) return { state: "unavailable" };
  const answers = [first, ...(await Promise.all(asked.slice(1).map(read)))];
  if (answers.some(releaseOff)) return { state: "unavailable" };
  const items: ApprovalItem[] = [];
  let failedRooms = 0;
  let fullRooms = 0;
  gaps.approvalsUnchecked = rooms.slice(MAX_APPROVAL_ROOMS);
  answers.forEach((answer, index) => {
    const workspace = asked[index];
    if (!answer.ok) {
      // A room that couldn't be read, whether it failed, the person left it or their role changed since the listing, is
      // counted, so the screen never calls a list it couldn't read empty (review standard 3).
      failedRooms += 1;
      gaps.approvalsFailed.push(workspace);
      return;
    }
    const parsed = parseApprovals(answer.data);
    if (!parsed) {
      failedRooms += 1;
      gaps.approvalsFailed.push(workspace);
      return;
    }
    if (parsed.more) {
      fullRooms += 1;
      gaps.approvalsFull.push(workspace);
    }
    for (const release of parsed.releases) items.push({ workspace, workspaceName: roomNames[workspace] ?? workspace, release });
  });
  // A rollback's names, from 1 page of each such room's releases. A read that fails names nothing, and the dialog still says
  // it is a rollback, in words that need no number.
  const rollbackRooms = [...new Set(items.filter((entry) => isRollback(entry.release)).map((entry) => entry.workspace))];
  const pages = await Promise.all(rollbackRooms.map((workspace) => query<unknown>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/releases`)));
  rollbackRooms.forEach((workspace, index) => {
    const page = pages[index];
    const list = page.ok ? parseReleaseList(page.data) : null;
    for (const entry of items) if (entry.workspace === workspace && isRollback(entry.release)) entry.rollback = list ? rollbackNames(entry.release.id, list.releases, list.more) : { to: null, live: null };
  });
  items.sort((a, b) => b.release.requested_at - a.release.requested_at);
  return { state: "read", items, failedRooms, fullRooms, uncheckedRooms: rooms.length - asked.length };
}

function remember(titles: Record<string, string>, tasks: Task[]) {
  for (const task of tasks) titles[task.id] = task.title;
}
