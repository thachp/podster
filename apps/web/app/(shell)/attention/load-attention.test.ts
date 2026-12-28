import { describe, expect, it } from "vitest";
import type { Task } from "../w/[id]/tasks/task-model";
import type { InboxEvent } from "./attention-model";
import { loadAttention, MAX_APPROVAL_ROOMS, MAX_ROOMS, MAX_TITLE_READS } from "./load-attention";
import { headingFor, liveCandidates, liveStandOf, MAX_LIVE_CHECKS, MAX_LIVE_ROOMS, MAX_PAYMENT_READS, mergedAtOf, paymentCardText, IDEA_NOTICES_PATH, ideaCardOf, ideaRoomsOf, ideasInboxPath, MAX_IDEA_ROOMS, paymentNoticesOf, sendersText, testReportNoticesOf, TODAY_KINDS, UPDATES_PATH, UPDATES_SHOWN, updatesOf } from "./today-model";

const task = (id: string, over: Partial<Task> = {}) => ({ id, title: `Title ${id}`, status: "submitted", reviewer: "per_me", submission_no: 1, ...over });
const ok = (data: unknown) => ({ ok: true as const, data });
const fail = (status: number) => ({ ok: false as const, status, code: "x" });
const event = (over: Partial<InboxEvent> = {}): InboxEvent => ({ seq: 1, event_id: "e", workspace_id: "ws_1", type: "task.submitted", task_id: "tsk_1", actor_id: "agt_a", created_at: 1, ...over });
const emptyInbox = { events: [], acked_seq: 0, unread: 0, dropped: 0 };

function stub(routes: Record<string, unknown>) {
  const asked: string[] = [];
  const query = async <T,>(path: string) => {
    asked.push(path);
    const hit = Object.entries(routes).find(([prefix]) => path.startsWith(prefix));
    return (hit ? hit[1] : fail(404)) as never as import("@/lib/gateway/result").GatewayResult<T>;
  };
  return { query, asked };
}

const page = (tasks: unknown[]) => ok({ tasks, next_cursor: null });

describe("loadAttention", () => {
  it("leaves out reviews in an archived room, where nothing can be decided", async () => {
    const { query } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/tasks": page([task("a")]),
      "/api/v1/workspaces/ws_2/tasks": page([task("b")]),
      "/api/v1/workspaces": ok({
        workspaces: [
          { workspace_id: "ws_1", workspace_name: "One", role: "member", status: "archived" },
          { workspace_id: "ws_2", workspace_name: "Two", role: "member", status: "active" },
        ],
      }),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.reviews?.map((item) => item.task.id)).toEqual(["b"]);
    expect(result.taskTitles.a).toBe("Title a");
  });

  it("finds reviews by asking each room's current state, newest first, for this person only", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/tasks": page([task("a"), task("b", { reviewer: "per_x" }), task("c")]),
      "/api/v1/workspaces/ws_2/tasks": page([task("d", { status: "completed" })]),
      "/api/v1/workspaces": ok({
        workspaces: [
          { workspace_id: "ws_1", workspace_name: "One", role: "member" },
          { workspace_id: "ws_2", workspace_name: "Two", role: "member" },
        ],
      }),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.reviews?.map((item) => [item.workspaceName, item.task.id])).toEqual([
      ["One", "c"],
      ["One", "a"],
    ]);
    expect(result.failedRooms).toBe(0);
    expect(asked).toContain("/api/v1/workspaces/ws_1/tasks?cursor=&status=submitted&mine=true");
  });

  it("a room that fails is counted, so an empty answer can't look complete", async () => {
    const { query } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/tasks": fail(500),
      "/api/v1/workspaces": ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "One", role: "member" }] }),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.reviews).toEqual([]);
    expect(result.failedRooms).toBe(1);
    // Which room, so a Today scoped to another room doesn't say it (followups row 172).
    expect(result.gaps?.reviewsFailed).toEqual(["ws_1"]);
  });

  it("a room the person has lost isn't a failure: the listing lags, and it's simply gone", async () => {
    const { query } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/tasks": fail(403),
      "/api/v1/workspaces": ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "One", role: "member" }] }),
    });
    expect((await loadAttention(query, "per_me")).failedRooms).toBe(0);
  });

  it("without the room listing it gives no review answer at all", async () => {
    const { query } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces": fail(500) });
    expect((await loadAttention(query, "per_me")).reviews).toBeNull();
  });

  it("a failed inbox doesn't take reviews with it", async () => {
    const { query } = stub({ "/api/v1/inbox": fail(500), "/api/v1/workspaces/ws_1/tasks": page([task("a")]), "/api/v1/workspaces": ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "One", role: "member" }] }) });
    const result = await loadAttention(query, "per_me");
    expect(result.inbox).toBeNull();
    expect(result.reviews).toHaveLength(1);
  });

  it("reaches a room the listing hasn't caught up with, through the inbox", async () => {
    const { query } = stub({
      "/api/v1/inbox": ok({ ...emptyInbox, events: [event({ workspace_id: "ws_new" })], unread: 1 }),
      "/api/v1/workspaces/ws_new/tasks": page([task("a")]),
      "/api/v1/workspaces/ws_new": ok({ name: "New room" }),
      "/api/v1/workspaces": ok({ workspaces: [] }),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.reviews?.[0]).toMatchObject({ workspace: "ws_new", workspaceName: "New room" });
    expect(result.roomNames.ws_new).toBe("New room");
    expect(result.taskTitles.a).toBe("Title a");
  });

  it("reads one page of submissions per room, and says when there's more", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/tasks": ok({ tasks: [task("a")], next_cursor: "tsk_a" }),
      "/api/v1/workspaces": ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "One", role: "member" }] }),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.fullRooms).toBe(1);
    expect(result.gaps?.reviewsFull).toEqual(["ws_1"]);
    expect(result.failedRooms).toBe(0);
    expect(result.reviews).toHaveLength(1);
    expect(asked.filter((path) => path.includes("/tasks"))).toHaveLength(1);
  });

  it("keeps a full page within its budget, however many rooms have unread updates", async () => {
    const workspaces = Array.from({ length: MAX_ROOMS }, (_, i) => ({ workspace_id: `ws_${i}`, workspace_name: `Room ${i}`, role: "member" }));
    const events = workspaces.map((room, i) => event({ seq: i + 1, event_id: `e${i}`, workspace_id: room.workspace_id }));
    const { query, asked } = stub({ "/api/v1/inbox": ok({ ...emptyInbox, events, unread: events.length }), "/api/v1/workspaces/": page([]), "/api/v1/workspaces": ok({ workspaces }) });
    await loadAttention(query, "per_me");
    // Inbox, unread notifications, listing, Runner rules (issue 1046) and the idea notices (ruling 112), then each room and title read.
    expect(asked).toHaveLength(5 + MAX_ROOMS + MAX_TITLE_READS);
  });

  it("stops at its limit and says how many it didn't ask", async () => {
    const workspaces = Array.from({ length: MAX_ROOMS + 3 }, (_, i) => ({ workspace_id: `ws_${i}`, workspace_name: `Room ${i}`, role: "member" }));
    const { query, asked } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces?": ok({}), "/api/v1/workspaces/": page([]), "/api/v1/workspaces": ok({ workspaces }) });
    const result = await loadAttention(query, "per_me");
    expect(result.uncheckedRooms).toBe(3);
    expect(result.gaps?.reviewsUnchecked).toEqual(workspaces.slice(MAX_ROOMS).map((room) => room.workspace_id));
    expect(asked.filter((path) => path.includes("/tasks"))).toHaveLength(MAX_ROOMS);
  });
});

describe("Today's unread updates (issue 845)", () => {
  const item = (n: number, over: Record<string, unknown> = {}) => ({ id: `ntf_${n}`, kind: "review_request", workspace_id: "ws_1", task_id: "tsk_1", release_id: null, actor_id: "agt_a", created_at: n, read: false, done: false, ...over });

  it("asks the Notifications store for its Unread view, one more than it shows, and nothing that marks", async () => {
    expect(UPDATES_PATH).toBe(`/api/v1/notifications?limit=${UPDATES_SHOWN + 1}&view=unread&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed%2Ctest_report`);
    const { query, asked } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/notifications": ok({ items: [item(1)], incomplete: false }), "/api/v1/workspaces": ok({ workspaces: [] }) });
    const result = await loadAttention(query, "per_me");
    expect(asked).toContain(UPDATES_PATH);
    expect(asked.some((path) => path.includes("/mark") || path.includes("/ack"))).toBe(false);
    expect(result.updates?.items.map((i) => i.id)).toEqual(["ntf_1"]);
  });

  it("is null when the read fails, so the screen never calls it empty", async () => {
    const { query } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/notifications": fail(500), "/api/v1/workspaces": ok({ workspaces: [] }) });
    expect((await loadAttention(query, "per_me")).updates).toBeNull();
  });

  it("keeps five of 12 and knows there's more", () => {
    const updates = updatesOf({ items: Array.from({ length: 12 }, (_, i) => item(i)) as never, incomplete: false });
    expect(updates.items).toHaveLength(5);
    expect(updates.more).toBe(true);
  });

  it("counts only what Notifications shows as unread: never read, done, unknown kinds or items without their IDs", () => {
    const updates = updatesOf({
      items: [item(1), item(2, { read: true }), item(3, { done: true }), item(4, { kind: "future" }), item(5, { task_id: null }), item(6, { kind: "approval", task_id: null, release_id: null }), item(7, { kind: "approval", task_id: null, release_id: "rel_1" })] as never,
      incomplete: false,
    });
    expect(updates.items.map((i) => i.id)).toEqual(["ntf_1", "ntf_7"]);
    expect(updates.more).toBe(false);
  });

  it("with an older page unread, says there may be more without claiming it", () => {
    expect(updatesOf({ items: [item(1)] as never, incomplete: true, next_before: 9 })).toMatchObject({ more: false, maybeMore: true, incomplete: true });
    expect(updatesOf({ items: [], incomplete: false })).toMatchObject({ items: [], more: false, maybeMore: false });
  });
});

describe("test report and Ideas notices on Today (issues 976 and 919, ruling 110)", () => {
  const item = (n: number, over: Record<string, unknown> = {}) => ({ id: `ntf_${n}`, kind: "test_report", workspace_id: "ws_1", task_id: `tsk_${n}`, release_id: null, actor_id: "per_marco", created_at: n, read: false, done: false, ...over });

  it("never asks for Ideas notices, which stay in Notifications, so they take no place on Today's short page", () => {
    expect(TODAY_KINDS).toContain("test_report");
    expect(TODAY_KINDS.some((kind) => kind.startsWith("idea_"))).toBe(false);
  });

  it("makes a test report a card, not an unread line: one a notice, unread and not done only", () => {
    const page = { items: [item(1), item(2), { ...item(1), id: "again", actor_id: "agt_q" }, item(3, { read: true }), item(4, { done: true }), item(5, { task_id: null }), item(6, { kind: "idea_accepted", task_id: null, idea_id: "idea_1" }), item(7, { kind: "mention" })] as never, incomplete: false };
    expect(testReportNoticesOf(page).map((i) => i.id)).toEqual(["ntf_1", "ntf_2", "again"]);
    expect(updatesOf(page).items.map((i) => i.id)).toEqual(["ntf_7"]);
  });

  it("names the card's task only from what Today already read, with no read of its own", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/notifications": ok({ items: [item(1, { task_id: "tsk_a" }), item(2, { task_id: "tsk_z" })], incomplete: false }),
      "/api/v1/workspaces/ws_1/tasks": page([task("tsk_a", { title: "Bigger status buttons" })]),
      "/api/v1/workspaces": ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "Customer order tracker", role: "owner", status: "active" }] }),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.testReports?.map((card) => [card.item.id, card.workspaceName, card.title])).toEqual([
      ["ntf_1", "Customer order tracker", "Bigger status buttons"],
      ["ntf_2", "Customer order tracker", null],
    ]);
    expect(asked.some((path) => path.includes("/tasks/tsk_z") || path.includes("/reports") || path.includes("/mark"))).toBe(false);
  });
});

describe("Today's \"Ideas · N new\" card (issue 919, ruling 112)", () => {
  const notice = (n: number, workspace: string, over: Record<string, unknown> = {}) => ({ id: `ntf_${n}`, kind: "idea_submitted", workspace_id: workspace, task_id: null, release_id: null, idea_id: `idea_${n}`, actor_id: "per_ana", created_at: 100 - n, read: true, done: false, ...over });
  const idea = (n: number, over: Record<string, unknown> = {}) => ({ id: `idea_${n}`, key: `IDEA-000${n}`, title: `Idea ${n}`, status: "new", submitter_id: "per_ana", version: 1, created_at: n, updated_at: n, archived_at: null, erased: false, ...over });
  const inbox = (ideas: unknown[], next_before: number | null = null) => ok({ ideas, next_before, enabled: true, can: { submit: true, triage: true } });
  const listing = (ids: string[], status = "active") => ok({ workspaces: ids.map((id) => ({ workspace_id: id, workspace_name: `Room ${id}`, role: "owner", status })) });

  it("asks for undone idea_submitted notices only, read or not", () => {
    expect(IDEA_NOTICES_PATH).toBe("/api/v1/notifications?limit=50&kinds=idea_submitted");
  });

  it("lets undone notices pick at most three rooms, newest first, never an archived one or a done notice", () => {
    const page = { items: [notice(1, "ws_a"), notice(2, "ws_a"), notice(3, "ws_x", { done: true }), notice(4, "ws_arch"), notice(5, "ws_b"), notice(6, "ws_c"), notice(7, "ws_d"), notice(8, "ws_e", { idea_id: null })] as never, incomplete: false };
    expect(ideaRoomsOf(page, new Set(["ws_arch"]))).toEqual(["ws_a", "ws_b", "ws_c"]);
    expect(MAX_IDEA_ROOMS).toBe(3);
  });

  it("counts a room's status=new ideas from its own read, not the notices", () => {
    const card = ideaCardOf("ws_a", "Room", { ideas: [idea(1, { submitter_id: "per_bo" }), idea(3), idea(2, { status: "accepted" }), idea(4, { status: "rejected" }), idea(5, { title: null })], next_before: null });
    expect(card).toEqual({ workspace: "ws_a", workspaceName: "Room", count: 3, more: false, title: null, senders: ["per_bo", "per_ana"], at: 5 });
    expect(ideaCardOf("ws_a", "Room", { ideas: [idea(1, { status: "duplicate" })], next_before: null })).toBeNull();
    expect(ideaCardOf("ws_a", "Room", { nope: true })).toBeNull();
    expect(ideaCardOf("ws_a", "Room", { ideas: [idea(1)], next_before: 7 })?.more).toBe(true);
    expect(sendersText(["Ana", "Bo"])).toBe("Ana and Bo");
    expect(sendersText(["Ana", "Bo", "Cy", "Di"])).toBe("Ana, Bo and 2 more");
  });

  it("reads each picked room's ideas inbox once, and a 403 or failed read hides that room's card", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/notifications?limit=50&kinds=idea_submitted": ok({ items: [notice(1, "ws_a"), notice(2, "ws_b"), notice(3, "ws_c"), notice(4, "ws_d")], incomplete: false }),
      "/api/v1/notifications": ok({ items: [], incomplete: false }),
      [ideasInboxPath("ws_a")]: inbox([idea(1), idea(2)]),
      [ideasInboxPath("ws_b")]: { ok: false, status: 403, code: "not_allowed" },
      [ideasInboxPath("ws_c")]: fail(503),
      "/api/v1/workspaces/": page([]),
      "/api/v1/workspaces": listing(["ws_a", "ws_b", "ws_c", "ws_d"]),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.ideas?.map((card) => [card.workspace, card.workspaceName, card.count])).toEqual([["ws_a", "Room ws_a", 2]]);
    expect(asked.filter((path) => path.includes("/ideas"))).toEqual([ideasInboxPath("ws_a"), ideasInboxPath("ws_b"), ideasInboxPath("ws_c")]);
  });

  it("scoped to a room, picks only that room, so newer notices elsewhere never crowd it out", async () => {
    const notices = { items: [notice(1, "ws_a"), notice(2, "ws_b"), notice(3, "ws_c"), notice(4, "ws_scoped")] as never, incomplete: false };
    expect(ideaRoomsOf(notices, new Set(), "ws_scoped")).toEqual(["ws_scoped"]);
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/notifications?limit=50&kinds=idea_submitted": ok(notices),
      "/api/v1/notifications": ok({ items: [], incomplete: false }),
      [ideasInboxPath("ws_scoped")]: inbox([idea(1)]),
      "/api/v1/workspaces/": page([]),
      "/api/v1/workspaces": listing(["ws_a", "ws_b", "ws_c", "ws_scoped"]),
    });
    const result = await loadAttention(query, "per_me", { room: "ws_scoped" });
    expect(result.ideas?.map((card) => card.workspace)).toEqual(["ws_scoped"]);
    expect(asked.filter((path) => path.includes("/ideas"))).toEqual([ideasInboxPath("ws_scoped")]);
  });

  it("shows no Ideas card when the room listing fails, since which rooms are archived is unknown", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/notifications?limit=50&kinds=idea_submitted": ok({ items: [notice(1, "ws_a")], incomplete: false }),
      "/api/v1/notifications": ok({ items: [], incomplete: false }),
      [ideasInboxPath("ws_a")]: inbox([idea(1)]),
      "/api/v1/workspaces/": page([]),
      "/api/v1/workspaces": fail(500),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.ideas).toEqual([]);
    expect(asked.some((path) => path.includes("/ideas"))).toBe(false);
  });

  it("reads no room's ideas without a notice, or when the notices read fails", async () => {
    for (const answer of [ok({ items: [], incomplete: false }), fail(500)]) {
      const { query, asked } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/notifications?limit=50&kinds=idea_submitted": answer, "/api/v1/notifications": ok({ items: [], incomplete: false }), "/api/v1/workspaces/": page([]), "/api/v1/workspaces": listing(["ws_a"]) });
      const result = await loadAttention(query, "per_me");
      expect(result.ideas).toEqual([]);
      expect(asked.some((path) => path.includes("/ideas"))).toBe(false);
    }
  });
});

describe("a paid task's Today cards (issue 846, slice P9b)", () => {
  const item = (n: number, over: Record<string, unknown> = {}) => ({ id: `ntf_${n}`, kind: "payment_fund", workspace_id: "ws_1", task_id: `tsk_${n}`, release_id: null, actor_id: "podster", created_at: n, read: false, done: false, ...over });
  const record = { id: "pay_1", task_id: "tsk_1", status: "funded", version: 3, amount_minor: 12000, currency: "usd", fee_minor: 0, payment_method: "card", payer_id: "per_me", payee_id: "per_sam", payee_agent_id: "agt_a", prospective_payee_id: null, funded_at: 1, failure_code: null, release_approved_by: null, release_approved_at: null, release_confirmed_by: null, release_confirmed_at: null, transferred_at: null, payout_status: null, refund_status: null, dispute_status: null, review_reason: null, created_at: 1, updated_at: 1 };

  it("makes them cards, not unread lines, one a task and kind, unread and not done only", () => {
    const page = { items: [item(1), item(2, { kind: "payment_release" }), item(3, { kind: "payment_failed", read: true }), item(4, { done: true }), item(5, { task_id: null }), { ...item(1), id: "dup" }, item(6, { kind: "review_request" })] as never, incomplete: false };
    expect(paymentNoticesOf(page).map((i) => i.id)).toEqual(["ntf_1", "ntf_2"]);
    expect(updatesOf(page).items.map((i) => i.id)).toEqual(["ntf_6"]);
  });

  it("reads each card's record and, when no read had it, its task; a failed read leaves a plainer card", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/notifications": ok({ items: [item(1, { kind: "payment_release" }), item(2)], incomplete: false }),
      "/api/v1/workspaces/ws_1/tasks/tsk_1/payment": ok(record),
      "/api/v1/workspaces/ws_1/tasks/tsk_1": ok({ task: task("tsk_1", { title: "Add a status filter", assignee: "agt_a", status: "completed" }) }),
      "/api/v1/workspaces/ws_1/tasks/tsk_2": fail(500),
      "/api/v1/workspaces": ok({ workspaces: [] }),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.payments?.map((card) => [card.item.kind, card.title, card.amount, card.assignee, card.payee])).toEqual([
      ["payment_release", "Add a status filter", 12000, "agt_a", "per_sam"],
      ["payment_fund", null, null, null, null],
    ]);
    expect(asked.filter((path) => path.includes("/mark") || path.includes("/checkout") || path.includes("/release"))).toEqual([]);
  });

  it("reads nothing more when there are no payment notices, and at most MAX_PAYMENT_READS cards' worth when there are many", async () => {
    const none = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/notifications": ok({ items: [], incomplete: false }), "/api/v1/workspaces": ok({ workspaces: [] }) });
    await loadAttention(none.query, "per_me");
    expect(none.asked.some((path) => path.includes("/tasks/"))).toBe(false);
    const many = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/notifications": ok({ items: [1, 2, 3, 4, 5, 6].map((n) => item(n)), incomplete: false }), "/api/v1/workspaces": ok({ workspaces: [] }) });
    const result = await loadAttention(many.query, "per_me");
    expect(result.payments).toHaveLength(6);
    expect(many.asked.filter((path) => path.endsWith("/payment"))).toHaveLength(MAX_PAYMENT_READS);
  });

  it("words each card as the demo does, and plainer without an amount or a name", () => {
    expect(paymentCardText("payment_fund", { amount: 12000, assignee: "Coding Agent", payee: "Sam" })).toBe("Coding Agent can't accept it until you pay $120.00 on Stripe's page.");
    expect(paymentCardText("payment_fund", { amount: null, assignee: null, payee: null })).toBe("It can't be accepted until you fund it on Stripe's page.");
    expect(paymentCardText("payment_release", { amount: 12000, assignee: null, payee: "Sam Rivera" })).toBe("Release $120.00 to Sam Rivera when you're happy.");
    expect(paymentCardText("payment_release", { amount: null, assignee: null, payee: "Sam Rivera" })).toBe("Release the payment when you're happy.");
    expect(paymentCardText("payment_failed", { amount: 12000, assignee: null, payee: null })).toBe("Nothing was paid. Fund it again or remove the budget.");
  });
});

describe("release approvals (M6 step 10(b))", () => {
  const SHA = "a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0";
  const approval = (id: string, at: number, over: Record<string, unknown> = {}) => ({ id: `rel_${id.padStart(32, "0")}`, task_id: "tsk_1", commit_sha: SHA, state: "awaiting_approval", requested_by: "per_r", requested_at: at, ...over });
  const room = (id: string, role: string) => ({ workspace_id: id, workspace_name: `Room ${id}`, role });
  const rooms = (...list: { workspace_id: string; workspace_name: string; role: string }[]) => ok({ workspaces: list });
  const approvalsOf = (asked: string[]) => asked.filter((path) => path.endsWith("/release-approvals"));
  const off = { ok: false as const, status: 404, code: "not_found" };

  it("is unavailable after one read while release is off for the deployment, asking no other room", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/release-approvals": off,
      "/api/v1/workspaces/ws_2/release-approvals": off,
      "/api/v1/workspaces/ws_1/tasks": page([]),
      "/api/v1/workspaces/ws_2/tasks": page([]),
      "/api/v1/workspaces": rooms(room("ws_1", "owner"), room("ws_2", "admin")),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.approvals).toEqual({ state: "unavailable" });
    expect(approvalsOf(asked)).toHaveLength(1);
  });

  it("asks only rooms the person owns or administers, and lists what awaits, newest first", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/release-approvals": ok({ releases: [approval("1", 10)], more: false }),
      "/api/v1/workspaces/ws_2/release-approvals": ok({ releases: [approval("2", 20, { task_id: null })], more: true }),
      "/api/v1/workspaces/ws_3/release-approvals": ok({ releases: [approval("3", 30)], more: false }),
      "/api/v1/workspaces/ws_1/tasks": page([]),
      "/api/v1/workspaces/ws_2/tasks": page([]),
      "/api/v1/workspaces/ws_3/tasks": page([]),
      "/api/v1/workspaces": rooms(room("ws_1", "owner"), room("ws_2", "admin"), room("ws_3", "member")),
    });
    const result = await loadAttention(query, "per_me");
    expect(approvalsOf(asked).sort()).toEqual(["/api/v1/workspaces/ws_1/release-approvals", "/api/v1/workspaces/ws_2/release-approvals"]);
    expect(result.approvals).toEqual({
      state: "read",
      items: [
        { workspace: "ws_2", workspaceName: "Room ws_2", release: approval("2", 20, { task_id: null }) },
        { workspace: "ws_1", workspaceName: "Room ws_1", release: approval("1", 10) },
      ],
      failedRooms: 0,
      fullRooms: 1,
      uncheckedRooms: 0,
    });
  });

  it("counts a room that fails or answers in another shape as unchecked, never as nothing awaiting", async () => {
    const { query } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/release-approvals": ok({ releases: [approval("1", 10)], more: false }),
      "/api/v1/workspaces/ws_2/release-approvals": fail(500),
      "/api/v1/workspaces/ws_3/release-approvals": ok({ releases: [approval("3", 30, { state: "queued" })], more: false }),
      "/api/v1/workspaces/ws_4/release-approvals": ok({ releases: "none" }),
      // A room whose role changed since the listing, or that the person left: it couldn't be read, so it's counted too.
      "/api/v1/workspaces/ws_5/release-approvals": { ok: false as const, status: 403, code: "not_allowed" },
      "/api/v1/workspaces/ws_6/release-approvals": { ok: false as const, status: 403, code: "access_revoked" },
      "/api/v1/workspaces/ws_": page([]),
      "/api/v1/workspaces": rooms(room("ws_1", "owner"), room("ws_2", "owner"), room("ws_3", "owner"), room("ws_4", "owner"), room("ws_5", "admin"), room("ws_6", "admin")),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.approvals).toMatchObject({ state: "read", failedRooms: 5, items: [{ workspace: "ws_1" }] });
  });

  it("is unavailable when a later room says release is off, though the first couldn't be read", async () => {
    for (const code of ["access_revoked", "workspace_not_found"]) {
      const { query, asked } = stub({
        "/api/v1/inbox": ok(emptyInbox),
        "/api/v1/workspaces/ws_1/release-approvals": { ok: false as const, status: code === "access_revoked" ? 403 : 404, code },
        "/api/v1/workspaces/ws_2/release-approvals": off,
        "/api/v1/workspaces/ws_": page([]),
        "/api/v1/workspaces": rooms(room("ws_1", "owner"), room("ws_2", "admin")),
      });
      expect((await loadAttention(query, "per_me")).approvals, code).toEqual({ state: "unavailable" });
      expect(approvalsOf(asked), code).toHaveLength(2);
    }
  });

  it("says it couldn't check, not that nothing waits, when the only room can't be read", async () => {
    const { query } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/release-approvals": { ok: false as const, status: 403, code: "access_revoked" },
      "/api/v1/workspaces/ws_": page([]),
      "/api/v1/workspaces": rooms(room("ws_1", "owner")),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.approvals).toEqual({ state: "read", items: [], failedRooms: 1, fullRooms: 0, uncheckedRooms: 0 });
    expect(result.gaps?.approvalsFailed).toEqual(["ws_1"]);
  });

  it("asks nothing when the person owns and administers no room, and fails when the listing does", async () => {
    const none = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_1/tasks": page([]), "/api/v1/workspaces": rooms(room("ws_1", "member")) });
    expect((await loadAttention(none.query, "per_me")).approvals).toEqual({ state: "none" });
    expect(approvalsOf(none.asked)).toEqual([]);
    const failed = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces": fail(500) });
    expect((await loadAttention(failed.query, "per_me")).approvals).toEqual({ state: "failed" });
  });

  it("names the rooms with a waiting approval whose Ship is off, reusing the configuration it read (issue 891, ruling 40)", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/release-approvals": ok({ releases: [approval("1", 10)], more: false }),
      "/api/v1/workspaces/ws_1/release-config": ok({ enabled: true, ship_enabled: false }),
      "/api/v1/workspaces/ws_1/tasks": ok({ tasks: [], next_cursor: null }),
      "/api/v1/workspaces": ok({ workspaces: [room("ws_1", "owner")] }),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.shipOff).toEqual(["ws_1"]);
    expect(asked.filter((path) => path.endsWith("/release-config"))).toHaveLength(1);
  });

  it("asks at most MAX_APPROVAL_ROOMS rooms and says how many it didn't", async () => {
    const list = Array.from({ length: MAX_APPROVAL_ROOMS + 2 }, (_, n) => room(`ws_${n}`, "owner"));
    const { query, asked } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_": ok({ releases: [], more: false, tasks: [], next_cursor: null }), "/api/v1/workspaces": ok({ workspaces: list }) });
    const result = await loadAttention(query, "per_me");
    expect(approvalsOf(asked)).toHaveLength(MAX_APPROVAL_ROOMS);
    expect(result.approvals).toMatchObject({ state: "read", items: [], uncheckedRooms: 2 });
    expect(result.gaps?.approvalsUnchecked).toEqual(list.slice(MAX_APPROVAL_ROOMS).map((item) => item.workspace_id));
  });

  // The architect's ruling of 2026-12-28 (PR 1391's staging run): a rollback's dialog names the release it goes back to.
  it("reads one page of releases only for a room with a rollback waiting, and names its target and the live release", async () => {
    const record = (id: string, number: number, over: Record<string, unknown> = {}) => ({ id: `rel_${id.padStart(32, "0")}`, number, task_id: "tsk_1", commit_sha: SHA, state: "replaced", served: false, requested_at: number, approved_at: number, served_at: number, finished_at: null, rollback_to: null, failure_code: null, ...over });
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/release-approvals": ok({ releases: [approval("9", 10, { rollback_env_version: 1, services_switch: true })], more: false }),
      "/api/v1/workspaces/ws_2/release-approvals": ok({ releases: [approval("8", 5, { rollback_env_version: null })], more: false }),
      "/api/v1/workspaces/ws_1/releases": ok({ releases: [record("9", 6, { state: "awaiting_approval", served_at: null, rollback_to: `rel_${"3".padStart(32, "0")}` }), record("5", 5, { state: "served", served: true }), record("3", 3)], next_cursor: null }),
      "/api/v1/workspaces/ws_": page([]),
      "/api/v1/workspaces": rooms(room("ws_1", "owner"), room("ws_2", "owner")),
    });
    const result = await loadAttention(query, "per_me");
    expect(asked.filter((path) => path.endsWith("/releases"))).toEqual(["/api/v1/workspaces/ws_1/releases"]);
    expect(result.approvals).toMatchObject({ state: "read", items: [{ workspace: "ws_1", rollback: { to: 3, live: 5, nothingLive: false } }, { workspace: "ws_2" }] });
    expect(result.approvals.state === "read" && "rollback" in result.approvals.items[1]).toBe(false);
  });

  it("names nothing when the releases page fails, and still marks the rollback", async () => {
    const { query } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/release-approvals": ok({ releases: [approval("9", 10, { rollback_env_version: 0 })], more: false }),
      "/api/v1/workspaces/ws_1/releases": fail(500),
      "/api/v1/workspaces/ws_": page([]),
      "/api/v1/workspaces": rooms(room("ws_1", "owner")),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.approvals).toMatchObject({ state: "read", items: [{ workspace: "ws_1", rollback: { to: null, live: null } }] });
  });
});

describe("Today's other cards and quiet lines (DEMO-TO-WEB.md slice 4)", () => {
  const SHA = "a".repeat(40);
  const REL = `rel_${"a1".repeat(16)}`;
  const listing = (role = "owner", status = "active") => ok({ workspaces: [{ workspace_id: "ws_1", workspace_name: "One", role, status }] });
  const approvalsOn = ok({ releases: [], more: false });
  const completed = (task: string, seq = 1) => event({ seq, event_id: `e${seq}`, type: "task.completed", task_id: task });
  const status = (merge: string, release: unknown) => ok({ task_id: "x", linked: true, pull_request: null, checks: null, merge: { state: merge, reason: null, observed_at: 1, sha: SHA, requested_by: null }, release, preview: { exists: false } });
  const served = { exists: true, release_id: REL, commit_sha: SHA, state: "served", observed_at: 1, failure_code: null, served: true, result_url: null };

  const COMPLETED = "/api/v1/workspaces/ws_1/tasks?cursor=&status=completed&order=newest";
  const done = (id: string) => task(id, { status: "completed", reviewer: "per_x" });

  it("asks nothing about live releases while release approvals don't answer for the deployment", async () => {
    const { query, asked } = stub({ "/api/v1/inbox": ok({ ...emptyInbox, events: [completed("tsk_1")], unread: 1 }), "/api/v1/workspaces/ws_1/release-approvals": { ok: false, status: 404, code: "not_found" }, "/api/v1/workspaces/ws_1/tasks": page([]), "/api/v1/workspaces": listing() });
    const result = await loadAttention(query, "per_me");
    expect(result.live).toEqual({ state: "skipped" });
    expect(asked.some((path) => path.includes("release-status") || path.includes("release-config") || path.includes("status=completed"))).toBe(false);
  });

  it("is approved, not live yet only for a merged task with nothing released in a room where release is on", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/release-approvals": approvalsOn,
      "/api/v1/workspaces/ws_1/release-config": ok({ enabled: true }),
      [COMPLETED]: page([done("tsk_going"), done("tsk_live"), done("tsk_none")]),
      "/api/v1/workspaces/ws_1/tasks/tsk_none/release-status": status("succeeded", { exists: false }),
      "/api/v1/workspaces/ws_1/tasks/tsk_live/release-status": status("succeeded", served),
      "/api/v1/workspaces/ws_1/tasks/tsk_going/release-status": status("succeeded", { ...served, state: "uploading", served: false }),
      "/api/v1/workspaces/ws_1/tasks": page([]),
      "/api/v1/workspaces": listing(),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.live).toEqual({ state: "read", notLive: [{ workspace: "ws_1", workspaceName: "One", task: "tsk_none", at: 1 }], goingLive: [{ workspace: "ws_1", workspaceName: "One", task: "tsk_going", at: 1 }], failed: 0, unchecked: 0, failedRooms: 0, uncheckedRooms: 0 });
    expect(result.taskTitles.tsk_none).toBe("Title tsk_none");
    // One configuration read and one page of completed tasks for the room, however many of its tasks are checked.
    expect(asked.filter((path) => path.endsWith("/release-config"))).toHaveLength(1);
    expect(asked.filter((path) => path === COMPLETED)).toHaveLength(1);
  });

  it("shows no approved-not-live card for a room with Ship off, and reads none of its tasks (issue 891)", async () => {
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_1/release-approvals": approvalsOn,
      "/api/v1/workspaces/ws_1/release-config": ok({ enabled: true, ship_enabled: false }),
      [COMPLETED]: page([done("tsk_none")]),
      "/api/v1/workspaces/ws_1/tasks/tsk_none/release-status": status("succeeded", { exists: false }),
      "/api/v1/workspaces/ws_1/tasks": page([]),
      "/api/v1/workspaces": listing(),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.live).toMatchObject({ state: "read", notLive: [], goingLive: [], failed: 0, failedRooms: 0 });
    expect(asked.some((path) => path.endsWith("/release-status") || path === COMPLETED)).toBe(false);
  });

  it("still finds a new approval after more than 50 older inbox events, whose cursor nothing moves (issue 845)", async () => {
    // The inbox's oldest 50 unread: older approvals and submissions, none of them the new one. Its cursor never moves now.
    const events = Array.from({ length: 50 }, (_, i) => (i % 2 ? completed(`tsk_old_${i}`, i + 1) : event({ seq: i + 1, event_id: `s${i}`, task_id: `tsk_sub_${i}` })));
    const { query, asked } = stub({
      "/api/v1/inbox": ok({ ...emptyInbox, events, unread: 75 }),
      "/api/v1/workspaces/ws_1/release-approvals": approvalsOn,
      "/api/v1/workspaces/ws_1/release-config": ok({ enabled: true }),
      [COMPLETED]: page([done("tsk_new")]),
      "/api/v1/workspaces/ws_1/tasks/tsk_new/release-status": status("succeeded", { exists: false }),
      "/api/v1/workspaces/ws_1/tasks": page([]),
      "/api/v1/workspaces": listing(),
    });
    const result = await loadAttention(query, "per_me");
    expect(result.live).toMatchObject({ state: "read", notLive: [{ workspace: "ws_1", task: "tsk_new" }], failed: 0 });
    // Nothing in the inbox is asked about: approved work comes only from the room's current state.
    expect(asked.filter((path) => path.endsWith("/release-status"))).toEqual(["/api/v1/workspaces/ws_1/tasks/tsk_new/release-status"]);
  });

  it("checks at most MAX_LIVE_CHECKS, newest first, and counts the rest", async () => {
    const tasks = Array.from({ length: MAX_LIVE_CHECKS + 2 }, (_, i) => done(`tsk_${MAX_LIVE_CHECKS + 1 - i}`));
    const { query, asked } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_1/release-approvals": approvalsOn, "/api/v1/workspaces/ws_1/release-config": ok({ enabled: true }), [COMPLETED]: page(tasks), "/api/v1/workspaces/ws_1/tasks/": status("succeeded", { exists: false }), "/api/v1/workspaces/ws_1/tasks": page([]), "/api/v1/workspaces": listing() });
    const result = await loadAttention(query, "per_me");
    expect(result.live.state === "read" && result.live.unchecked).toBe(2);
    expect(asked.filter((path) => path.endsWith("/release-status"))).toEqual(tasks.slice(0, MAX_LIVE_CHECKS).map((item) => `/api/v1/workspaces/ws_1/tasks/${item.id}/release-status`));
  });

  it("asks at most MAX_LIVE_ROOMS rooms, the scoped one first, and takes their newest in turns", async () => {
    const workspaces = Array.from({ length: MAX_LIVE_ROOMS + 2 }, (_, i) => ({ workspace_id: `ws_${i}`, workspace_name: `Room ${i}`, role: "owner" }));
    const scoped = `ws_${MAX_LIVE_ROOMS + 1}`;
    const { query, asked } = stub({
      "/api/v1/inbox": ok(emptyInbox),
      "/api/v1/workspaces/ws_0/tasks?cursor=&status=completed": page([done("a0"), done("a1"), done("a2"), done("a3"), done("a4"), done("a5")]),
      [`/api/v1/workspaces/${scoped}/tasks?cursor=&status=completed`]: page([done("s0")]),
      "/api/v1/workspaces/ws_1/tasks?cursor=&status=completed": page([done("b0")]),
      "/api/v1/workspaces/": ok({ releases: [], more: false, enabled: true, tasks: [], next_cursor: null, merge: { state: "succeeded", observed_at: 1 }, release: { exists: false } }),
      "/api/v1/workspaces": ok({ workspaces }),
    });
    const result = await loadAttention(query, "per_me", { room: scoped });
    expect(asked.filter((path) => path.endsWith("/release-config"))).toEqual([scoped, ...workspaces.slice(0, MAX_LIVE_ROOMS - 1).map((room) => room.workspace_id)].map((id) => `/api/v1/workspaces/${id}/release-config`));
    expect(result.live).toMatchObject({ state: "read", uncheckedRooms: 2, unchecked: 2 });
    // The scoped room is asked first, so it's never among the rooms or tasks left unchecked.
    expect(result.gaps?.liveUncheckedRooms).toEqual(workspaces.slice(MAX_LIVE_ROOMS - 1, MAX_LIVE_ROOMS + 1).map((room) => room.workspace_id));
    expect(result.gaps?.liveUnchecked).toHaveLength(2);
    expect(result.gaps?.liveUnchecked).not.toContain(scoped);
    expect(asked.filter((path) => path.endsWith("/release-status")).map((path) => path.split("/")[6])).toEqual(["s0", "a0", "b0", "a1", "a2", "a3"]);
  });

  it("never a card in a room where release is off, an archived room, or a room the person only belongs to", async () => {
    for (const [role, roomStatus, enabled] of [["owner", "active", false], ["owner", "archived", true], ["member", "active", true]] as const) {
      const { query, asked } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_1/release-approvals": approvalsOn, "/api/v1/workspaces/ws_1/release-config": ok({ enabled }), [COMPLETED]: page([done("tsk_1")]), "/api/v1/workspaces/ws_1/tasks/": status("succeeded", { exists: false }), "/api/v1/workspaces/ws_1/tasks": page([]), "/api/v1/workspaces": listing(role, roomStatus) });
      const result = await loadAttention(query, "per_me");
      expect(result.live.state === "read" ? result.live.notLive : null, `${role} ${roomStatus} ${enabled}`).toEqual(role === "member" ? null : []);
      expect(asked.some((path) => path.endsWith("/release-status"))).toBe(false);
      if (!enabled || roomStatus === "archived") expect(asked).not.toContain(COMPLETED);
    }
  });

  it("a check that fails, or answers in another shape, is counted, never not live", async () => {
    const { query } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_1/release-approvals": approvalsOn, "/api/v1/workspaces/ws_1/release-config": ok({ enabled: true }), [COMPLETED]: page([done("tsk_2"), done("tsk_1")]), "/api/v1/workspaces/ws_1/tasks/tsk_1/": fail(500), "/api/v1/workspaces/ws_1/tasks/tsk_2/": ok({ merge: { state: "succeeded" }, release: "yes" }), "/api/v1/workspaces/ws_1/tasks": page([]), "/api/v1/workspaces": listing() });
    const result = await loadAttention(query, "per_me");
    expect(result.live).toMatchObject({ state: "read", notLive: [], failed: 2 });
    expect(result.gaps?.liveFailed).toEqual(["ws_1", "ws_1"]);
  });

  it("a room whose configuration or completed tasks can't be read is counted; one the person lost isn't", async () => {
    for (const [config, tasks, failedRooms] of [[fail(500), page([]), 1], [ok({ enabled: "yes" }), page([]), 1], [ok({ enabled: true }), fail(500), 1], [fail(403), page([]), 0], [ok({ enabled: true }), fail(404), 0]] as const) {
      const { query } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_1/release-approvals": approvalsOn, "/api/v1/workspaces/ws_1/release-config": config, [COMPLETED]: tasks, "/api/v1/workspaces/ws_1/tasks": page([]), "/api/v1/workspaces": listing() });
      const result = await loadAttention(query, "per_me");
      expect(result.live).toMatchObject({ state: "read", notLive: [], failedRooms });
      expect(result.gaps?.liveFailedRooms).toEqual(failedRooms ? ["ws_1"] : []);
    }
  });

  it("leaves a task waiting for approval to its own card, and asks nothing about it", async () => {
    const waiting = { id: REL, task_id: "tsk_1", commit_sha: SHA, state: "awaiting_approval", requested_by: "per_r", requested_at: 1 };
    const { query, asked } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_1/release-approvals": ok({ releases: [waiting], more: false }), "/api/v1/workspaces/ws_1/release-config": ok({ enabled: true }), [COMPLETED]: page([done("tsk_1")]), "/api/v1/workspaces/ws_1/tasks": page([]), "/api/v1/workspaces": listing() });
    const result = await loadAttention(query, "per_me");
    expect(result.live).toMatchObject({ state: "read", notLive: [], unchecked: 0 });
    expect(asked.some((path) => path.endsWith("/release-status"))).toBe(false);
  });

  it("flags tasks only for the room's owner or an admin, and lists offered and accepted work as moving", async () => {
    const tasks = [task("f", { status: "accepted", needs_attention: true, reviewer: "per_gone" }), task("m", { status: "offered", reviewer: "per_x" })];
    for (const role of ["owner", "admin", "member"]) {
      const { query } = stub({ "/api/v1/inbox": ok({ ...emptyInbox, events: [event({ task_id: "f" })], unread: 1 }), "/api/v1/workspaces/ws_1/tasks": page(tasks), "/api/v1/workspaces": listing(role) });
      const result = await loadAttention(query, "per_me");
      expect(result.flagged.map((item) => item.task.id), role).toEqual(role === "member" ? [] : ["f"]);
      expect(result.moving.map((item) => item.task.id).toSorted()).toEqual(["f", "m"]);
    }
  });

  it("scoped to a room, its own read replaces a lagging listing's role for flagged tasks, either way", async () => {
    const tasks = [task("f", { status: "accepted", needs_attention: true, reviewer: "per_gone" })];
    for (const [role, canManage, shown] of [["admin", false, []], ["member", true, ["f"]]] as const) {
      const { query } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_1/tasks": page(tasks), "/api/v1/workspaces": listing(role) });
      const result = await loadAttention(query, "per_me", { room: "ws_1", managed: { id: "ws_1", canManage } });
      expect(result.flagged.map((item) => item.task.id), `${role} ${canManage}`).toEqual(shown);
    }
  });

  it("scoped to a room, asks it first and reads one page of its newest tasks", async () => {
    const workspaces = Array.from({ length: MAX_ROOMS + 1 }, (_, i) => ({ workspace_id: `ws_${i}`, workspace_name: `Room ${i}`, role: "owner" }));
    const { query, asked } = stub({ "/api/v1/inbox": ok(emptyInbox), [`/api/v1/workspaces/ws_${MAX_ROOMS}/tasks?cursor=&order=newest`]: page([task("f", { status: "open", needs_attention: true })]), "/api/v1/workspaces/": page([]), "/api/v1/workspaces": ok({ workspaces }) });
    const result = await loadAttention(query, "per_me", { room: `ws_${MAX_ROOMS}` });
    expect(asked).toContain(`/api/v1/workspaces/ws_${MAX_ROOMS}/tasks?cursor=&status=submitted&mine=true`);
    expect(asked).toContain(`/api/v1/workspaces/ws_${MAX_ROOMS}/tasks?cursor=&order=newest`);
    expect(result.flagged.map((item) => item.task.id)).toEqual(["f"]);
    expect(result.roomTasksRead).toBe(true);
    expect(result.uncheckedRooms).toBe(1);
  });

  it("says when the scoped room's tasks couldn't be read, and nothing is read for a room outside it", async () => {
    const { query, asked } = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_1/tasks?cursor=&order=newest": fail(500), "/api/v1/workspaces/ws_1/tasks": page([]), "/api/v1/workspaces": listing() });
    expect((await loadAttention(query, "per_me", { room: "ws_1" })).roomTasksRead).toBe(false);
    const unscoped = stub({ "/api/v1/inbox": ok(emptyInbox), "/api/v1/workspaces/ws_1/tasks": page([]), "/api/v1/workspaces": listing() });
    expect((await loadAttention(unscoped.query, "per_me")).roomTasksRead).toBeNull();
    expect(unscoped.asked.some((path) => path.includes("order=newest"))).toBe(false);
    // Inbox, unread notifications, listing, Runner rules, idea notices, the room's submissions, its newest tasks, its release approvals and its release configuration.
    expect(asked).toHaveLength(9);
  });
});

describe("today-model", () => {
  it("reads a release status for shape", () => {
    expect(liveStandOf(null)).toBe("failed");
    expect(liveStandOf({ release: { exists: false } })).toBe("failed");
    expect(liveStandOf({ merge: { state: "requested" }, release: { exists: false } })).toBe("other");
    expect(liveStandOf({ merge: { state: "succeeded" }, release: null })).toBe("other");
    expect(liveStandOf({ merge: { state: "succeeded" }, release: { exists: false } })).toBe("not-live");
    const release = { exists: true, release_id: "r", commit_sha: "b".repeat(40), observed_at: 1, failure_code: null, result_url: null };
    expect(liveStandOf({ merge: { state: "succeeded" }, release: { ...release, state: "declined", served: false } })).toBe("not-live");
    expect(liveStandOf({ merge: { state: "succeeded" }, release: { ...release, state: "awaiting_approval", served: false } })).toBe("other");
    expect(liveStandOf({ merge: { state: "succeeded" }, release: { ...release, state: "queued", served: false } })).toBe("going-live");
    expect(liveStandOf({ merge: { state: "succeeded" }, release: { ...release, state: "failed", served: true } })).toBe("other");
  });

  it("takes completed tasks only, once each, in turns across rooms, and none waiting for approval", () => {
    const rooms = [
      { workspace: "ws_1", tasks: [{ id: "a", status: "completed" as const }, { id: "a", status: "completed" as const }, { id: "b", status: "submitted" as const }, { id: "c", status: "completed" as const }] },
      { workspace: "ws_2", tasks: [{ id: "w", status: "completed" as const }, { id: "d", status: "completed" as const }] },
    ];
    expect(liveCandidates(rooms, new Set(["w"]))).toEqual([
      { workspace: "ws_1", task: "a" },
      { workspace: "ws_2", task: "d" },
      { workspace: "ws_1", task: "c" },
    ]);
  });

  it("reads when a merge was recorded, or null", () => {
    expect(mergedAtOf({ merge: { observed_at: 7 } })).toBe(7);
    expect([null, {}, { merge: null }, { merge: { observed_at: "7" } }].map(mergedAtOf)).toEqual([null, null, null, null]);
  });

  it("names the count in words, as the demo does", () => {
    expect([0, 1, 2, 7].map(headingFor)).toEqual(["Nothing needs you", "One thing needs you", "Two things need you", "7 things need you"]);
  });
});
