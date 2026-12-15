import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, routerCalls, setUrl } from "@/test/next-navigation";
import type { Task } from "../w/[id]/tasks/task-model";
import { AttentionScreen } from "./attention-screen";
import type { NotificationItem } from "../notifications/notifications-model";
import type { InboxEvent } from "./attention-model";
import type { Attention } from "./load-attention";
import { updatesOf } from "./today-model";

const task: Task = { id: "tsk_1", title: "Design the API", instructions: "I", acceptance_criteria: null, requester: "per_r", assignee: "agt_a", reviewer: "per_me", status: "submitted", version: 5, due_at: null, follow_up_of: null, submission_no: 2, needs_attention: false };
const event = (seq: number): InboxEvent => ({ seq, event_id: `e${seq}`, workspace_id: "ws_1", type: "task.submitted", task_id: "tsk_1", actor_id: "agt_a", created_at: 1 });
const note = (n: number, over: Partial<NotificationItem> = {}): NotificationItem => ({ id: `ntf_${n}`, kind: "review_request", workspace_id: "ws_1", task_id: "tsk_1", release_id: null, actor_id: "agt_a", created_at: 100 - n, read: false, done: false, ...over });

const attention = (over: Partial<Attention> = {}): Attention => ({
  inbox: { events: [], acked_seq: 0, unread: 0, dropped: 0 },
  updates: { items: [], more: false, maybeMore: false, incomplete: false },
  reviews: [],
  failedRooms: 0,
  fullRooms: 0,
  uncheckedRooms: 0,
  roomNames: { ws_1: "Billing" },
  taskTitles: { tsk_1: "Design the API" },
  approvals: { state: "unavailable" },
  roomRoles: { ws_1: "owner" },
  flagged: [],
  moving: [],
  live: { state: "skipped" },
  roomTasksRead: null,
  ...over,
});

let posts: { url: string; body: unknown }[];
let reply: () => Response;

beforeEach(() => {
  setUrl("/attention");
  posts = [];
  reply = () => new Response("{}");
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posts.push({ url, body: JSON.parse(init.body as string) });
    return reply();
  });
});

const show = (over: Partial<Attention> = {}, room: { id: string; name: string; canManage: boolean } | null = null) => render(<AttentionScreen attention={attention(over)} me="per_me" names={{ agt_a: "Architect" }} room={room} />);

const CAUGHT_UP = /You're all caught up/;
/** Every element the design system drew orange: a card, a button, a status or a count that needs the viewer. */
const orange = (container: HTMLElement) => container.querySelectorAll('[data-needs-you="true"], [data-kind="need"], [data-meaning="needs-you"], [data-slot="count"]');
const review = { workspace: "ws_1", workspaceName: "Billing", task };
const flaggedTask = { workspace: "ws_1", workspaceName: "Billing", task: { ...task, id: "tsk_f", title: "Lost its reviewer", status: "accepted" as const, needs_attention: true } };

describe("Today", () => {
  it("shows a work log to check as the demo's orange card, opening its review page (issue 980)", () => {
    const card = { item: { ...note(4), kind: "work_log_review" as const, task_id: "tsk_w", actor_id: "agt_a" }, workspaceName: "Billing", title: "Staff <b>notes</b>", reviewer: null };
    const known = { ...card, item: { ...card.item, id: "ntf_9", task_id: "tsk_k" }, title: "Known", reviewer: "per_el" };
    const { container } = render(<AttentionScreen attention={attention({ workLogs: [card, known] })} me="per_me" names={{ agt_a: "Notes Agent", per_el: "Elena Lopez" }} room={null} />);
    // The demo's words, naming the agent; the reviewer only where Today knows them, and "anyone else" otherwise.
    expect(screen.getByText("Notes Agent sent a work log · check it before anyone else sees it")).toBeInTheDocument();
    expect(screen.getByText("Notes Agent sent a work log · check it before Elena Lopez sees it")).toBeInTheDocument();
    expect(screen.getAllByText(/Only you and Notes Agent can see the draft\. It's erased in 7 days if you don't share it\./)).toHaveLength(2);
    expect(screen.getByText("Staff <b>notes</b>")).toBeInTheDocument();
    expect(container.querySelector("b")).toBeNull();
    expect(screen.getByRole("link", { name: "Review the work log on “Staff <b>notes</b>”" })).toHaveAttribute("href", "/w/ws_1/tasks/tsk_w/work-log");
    expect(orange(container).length).toBeGreaterThan(0);
  });

  it("shows a test report as a neutral card under the ones that need you, never counted, whose Done marks only the notice (issue 976, ruling 110)", async () => {
    const report = { item: { ...note(5), kind: "test_report" as const, task_id: "tsk_t", actor_id: "per_marco" }, workspaceName: "Billing", title: "Bigger <b>buttons</b>" };
    const untitled = { item: { ...note(6), kind: "test_report" as const, task_id: "tsk_u", actor_id: "agt_a" }, workspaceName: "Billing", title: null };
    reply = () => new Response(JSON.stringify({ items: [{ id: "ntf_5", read: true, done: true }] }));
    const { container } = render(<AttentionScreen attention={attention({ reviews: [review], testReports: [report, untitled] })} me="per_me" names={{ agt_a: "Coding Agent", per_marco: "Marco Diaz" }} room={null} />);
    const card = screen.getByRole("article", { name: "Bigger <b>buttons</b>" });
    expect(card).toHaveAccessibleDescription("Marco Diaz filed a test report");
    expect(card).toHaveAttribute("data-needs-you", "false");
    expect(card).toHaveTextContent("Billing · You asked for this task. A test report doesn't approve it or move it.");
    expect(within(card).queryAllByRole("button").concat(within(card).queryAllByRole("link")).every((control) => control.getAttribute("data-kind") !== "need")).toBe(true);
    expect(container.innerHTML).not.toContain("<b>buttons");
    expect(screen.getByRole("article", { name: "A task you asked for" })).toHaveAccessibleDescription("Coding Agent filed a test report");
    // Only the review counts, and the report sits below it.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("One thing needs you");
    const articles = screen.getAllByRole("article").map((article) => article.getAttribute("aria-labelledby") && within(article).getByRole("heading").textContent);
    expect(articles).toEqual(["Design the API", "Bigger <b>buttons</b>", "A task you asked for"]);
    expect(within(card).getByRole("link", { name: "Open task “Bigger <b>buttons</b>”" })).toHaveAttribute("href", "/attention?task=ws_1.tsk_t");
    await userEvent.click(within(card).getByRole("button", { name: "Done: Marco Diaz's test report on “Bigger <b>buttons</b>”" }));
    expect(posts).toEqual([{ url: "/api/v1/notifications/mark", body: { ids: ["ntf_5"], done: true } }]);
    expect(routerCalls.refresh).toBeGreaterThan(0);
  });

  it("leaves a test report alone when nothing else waits, and still says you're all caught up", () => {
    const report = { item: { ...note(5), kind: "test_report" as const, task_id: "tsk_t", actor_id: "per_marco" }, workspaceName: "Billing", title: "Bigger buttons" };
    const { container } = render(<AttentionScreen attention={attention({ testReports: [report] })} me="per_me" names={{ per_marco: "Marco Diaz" }} room={null} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Nothing needs you");
    expect(screen.getByText(CAUGHT_UP)).toBeInTheDocument();
    expect(screen.getByRole("article", { name: "Bigger buttons" })).toBeInTheDocument();
    expect(orange(container)).toHaveLength(0);
  });

  it("shows new ideas as the demo's orange \"Ideas · N new\" card, counted, opening the room's Ideas page (ruling 112)", () => {
    const ideas = { workspace: "ws_1", workspaceName: "Billing", count: 3, more: false, title: "Dark <b>mode</b>", senders: ["per_ana", "per_bo"], at: 50 };
    const erased = { workspace: "ws_2", workspaceName: "Docs", count: 1, more: true, title: null, senders: ["per_ana", "per_bo", "per_cy"], at: 10 };
    const { container } = render(<AttentionScreen attention={attention({ ideas: [ideas, erased], roomNames: { ws_1: "Billing", ws_2: "Docs" } })} me="per_me" names={{ per_ana: "Ana Ruiz", per_bo: "Bo Chen", per_cy: "Cy Diaz" }} room={null} />);
    const card = screen.getByRole("article", { name: "Dark <b>mode</b> and 2 more" });
    expect(card).toHaveAccessibleDescription("Ideas · 3 new");
    expect(card).toHaveAttribute("data-needs-you", "true");
    expect(card).toHaveTextContent("Billing · From Ana Ruiz and Bo Chen. Accept one to put it on the Board.");
    const button = within(card).getByRole("link", { name: "Review ideas in Billing" });
    expect(button).toHaveAttribute("href", "/w/ws_1/ideas");
    expect(button).toHaveAttribute("data-kind", "need");
    expect(container.innerHTML).not.toContain("<b>mode");
    // A lower bound when the room has another page; an erased title reads as "An idea".
    const other = screen.getByRole("article", { name: "An idea and more" });
    expect(other).toHaveAccessibleDescription("Ideas · 1+ new");
    expect(other).toHaveTextContent("From Ana Ruiz, Bo Chen and 1 more.");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Two things need you");
    expect(orange(container).length).toBeGreaterThan(0);
  });

  it("scoped to a room, shows only that room's ideas card", () => {
    const ideas = [
      { workspace: "ws_1", workspaceName: "Billing", count: 1, more: false, title: "Here", senders: [], at: 2 },
      { workspace: "ws_2", workspaceName: "Docs", count: 2, more: false, title: "Elsewhere", senders: [], at: 1 },
    ];
    show({ ideas }, { id: "ws_1", name: "Billing", canManage: true });
    expect(screen.getByRole("article", { name: "Here" })).toHaveTextContent("Billing · Accept one to put it on the Board.");
    expect(screen.queryByRole("article", { name: "Elsewhere and 1 more" })).toBeNull();
  });

  it("shows a paid task's decisions as orange cards for its payer, whose one button only opens the task (issue 846, P9b)", () => {
    const fund = { item: { ...note(1), kind: "payment_fund" as const, task_id: "tsk_p", actor_id: "podster" }, workspaceName: "Billing", title: "Show <b>totals</b>", amount: 12000, assignee: "agt_a", payee: "per_sam" };
    const release = { item: { ...note(2), kind: "payment_release" as const, task_id: "tsk_q", actor_id: "podster" }, workspaceName: "Billing", title: null, amount: 8000, assignee: "agt_a", payee: "per_sam" };
    const failed = { item: { ...note(3), kind: "payment_failed" as const, task_id: "tsk_r", actor_id: "podster" }, workspaceName: "Billing", title: "Retry", amount: null, assignee: null, payee: null };
    const { container } = render(<AttentionScreen attention={attention({ payments: [fund, release, failed] })} me="per_me" names={{ agt_a: "Coding Agent", per_sam: "Sam Rivera" }} room={null} />);
    const card = screen.getByRole("article", { name: "Show <b>totals</b>" });
    expect(card).toHaveAccessibleDescription("Paid task · fund it before work starts");
    expect(card).toHaveAttribute("data-needs-you", "true");
    expect(card).toHaveTextContent("Coding Agent can't accept it until you pay $120.00 on Stripe's page.");
    expect(within(card).getByText("Test mode")).toBeInTheDocument();
    expect(within(card).getAllByRole("link").map((link) => link.textContent)).toEqual(["Open"]);
    expect(within(card).queryByRole("button")).toBeNull();
    expect(screen.getByRole("article", { name: "A paid task" })).toHaveTextContent("Release $80.00 to Sam Rivera when you're happy.");
    expect(screen.getByRole("article", { name: "Retry" })).toHaveAccessibleDescription("Paid task · payment didn't go through");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Three things need you");
    expect(container.innerHTML).not.toContain("<b>totals");
  });

  it("shows a review as an orange-dot \"Ready for you to check\" card whose button opens the task's Sheet right here", () => {
    const { container } = show({ reviews: [{ ...review, task: { ...task, submission_no: 1 } }] });
    const card = screen.getByRole("article", { name: "Design the API" });
    expect(card).toHaveAccessibleDescription("Ready for you to check");
    expect(card).toHaveAttribute("data-needs-you", "true");
    expect(within(card).getByText(/Submission 1 · Billing/)).toBeInTheDocument();
    const button = within(card).getByRole("link", { name: "Review submission 1 of “Design the API”" });
    expect(button).toHaveAttribute("href", "/attention?task=ws_1.tsk_1");
    expect(button).toHaveAttribute("data-kind", "need");
    expect(screen.getByRole("heading", { level: 1, name: "One thing needs you" })).toBeInTheDocument();
    expect(orange(container).length).toBeGreaterThan(0);
  });

  it("feeds its reviews to J: the key opens the next review's Sheet here, in card order, and skips nothing it didn't show", async () => {
    const second = { workspace: "ws_2", workspaceName: "Docs", task: { ...task, id: "tsk_2", title: "Write the guide" } };
    reply = () => new Response(JSON.stringify({ error: { code: "task_not_found" } }), { status: 404 });
    const pushState = vi.spyOn(window.history, "pushState");
    window.history.replaceState(null, "", "/attention");
    show({ reviews: [review, second], roomNames: { ws_1: "Billing", ws_2: "Docs" }, inbox: { events: [{ ...event(1), workspace_id: "ws_2", task_id: "tsk_2", created_at: 5 }, { ...event(2), created_at: 3 }], acked_seq: 0, unread: 2, dropped: 0 } });
    await userEvent.keyboard("j");
    expect(pushState).toHaveBeenCalledWith(null, "", "/attention?task=ws_2.tsk_2");
    expect(posts).toHaveLength(0);
    pushState.mockRestore();
  });

  it("says when a review is back for another round", () => {
    show({ reviews: [review] });
    expect(screen.getByRole("article", { name: "Design the API" })).toHaveAccessibleDescription("Back for round 2");
  });

  it("an empty queue is all caught up in a dashed box, and nothing on the page is orange", () => {
    const { container } = show();
    expect(screen.getByText(CAUGHT_UP).closest('[data-slot="empty-state"]')).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Nothing needs you" })).toBeInTheDocument();
    expect(screen.getByText(/You're up to date/)).toBeInTheDocument();
    expect(orange(container)).toHaveLength(0);
  });

  it("doesn't claim there's nothing when a room couldn't be read", () => {
    show({ failedRooms: 2 });
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
    expect(screen.getByText(/Couldn't check 2 workrooms/)).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(/Try again/);
  });

  it("doesn't claim there's nothing when a room has more than it read", () => {
    show({ fullRooms: 1 });
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(screen.getByText(/1 workroom has more submissions/)).toBeInTheDocument();
  });

  it("a failed inbox read finds no card of its own and hides none: approved work comes from rooms' state (issue 845)", () => {
    show({ inbox: null, live: { state: "read", notLive: [{ workspace: "ws_1", workspaceName: "Billing", task: "tsk_1", at: 1 }], goingLive: [], failed: 0, unchecked: 0, failedRooms: 0, uncheckedRooms: 0 } });
    expect(screen.queryByText(/Couldn't read your recent approvals/)).toBeNull();
    expect(screen.getByRole("article", { name: "Design the API" })).toHaveAccessibleDescription("Approved, not live yet");
  });

  it("a failed notifications read shows ReadFailure in Updates, never up to date, and still links to Notifications", () => {
    show({ updates: null });
    expect(screen.queryByText(/You're up to date/)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(/Try again/);
    expect(screen.getByRole("link", { name: "View all notifications" })).toHaveAttribute("href", "/notifications?view=unread");
  });

  it("a failed listing is never an empty list", () => {
    show({ reviews: null, inbox: null });
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it.each([
    ["release approvals that failed", { approvals: { state: "failed" } }],
    ["a live check that failed", { live: { state: "read", notLive: [], goingLive: [], failed: 1, unchecked: 0, failedRooms: 0, uncheckedRooms: 0 } }],
    ["a workroom whose approved work couldn't be read", { live: { state: "read", notLive: [], goingLive: [], failed: 0, unchecked: 0, failedRooms: 1, uncheckedRooms: 0 } }],
    ["workrooms past the limit for approved work", { live: { state: "read", notLive: [], goingLive: [], failed: 0, unchecked: 0, failedRooms: 0, uncheckedRooms: 2 } }],
    ["the room's tasks unread", { roomTasksRead: false }],
  ] as [string, Partial<Attention>][])("isn't all caught up with %s", (_, over) => {
    show(over);
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
  });

  it("approved tasks past the check limit leave the heading's count, and say so: Today checks only the newest", () => {
    show({ live: { state: "read", notLive: [], goingLive: [], failed: 0, unchecked: 2, failedRooms: 0, uncheckedRooms: 0 } });
    expect(screen.getByRole("heading", { level: 1, name: "Nothing needs you" })).toBeInTheDocument();
    expect(screen.getByText(/2 more approved tasks weren't checked/)).toBeInTheDocument();
    // Never "all caught up" beside tasks it didn't check.
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(screen.getByText(/Nothing here needs you\. Some approved tasks weren't checked/).closest('[data-slot="empty-state"]')).not.toBeNull();
  });

  it("orders an approved-work card by when its merge was recorded, among the others", () => {
    show({ live: { state: "read", notLive: [{ workspace: "ws_1", workspaceName: "Billing", task: "tsk_old", at: 1 }, { workspace: "ws_1", workspaceName: "Billing", task: "tsk_new", at: 5 }], goingLive: [], failed: 0, unchecked: 0, failedRooms: 0, uncheckedRooms: 0 }, taskTitles: { tsk_old: "Older", tsk_new: "Newer" } });
    expect(screen.getAllByRole("article").map((card) => card.textContent)).toEqual([expect.stringContaining("Newer"), expect.stringContaining("Older")]);
  });

  it("shows approved work that isn't live as a neutral card that goes to Ship: release states never make orange", () => {
    const { container } = show({ live: { state: "read", notLive: [{ workspace: "ws_1", workspaceName: "Billing", task: "tsk_1", at: 1 }], goingLive: [], failed: 0, unchecked: 0, failedRooms: 0, uncheckedRooms: 0 } });
    const card = screen.getByRole("article", { name: "Design the API" });
    expect(card).toHaveAccessibleDescription("Approved, not live yet");
    expect(card).toHaveAttribute("data-needs-you", "false");
    expect(orange(container)).toHaveLength(0);
    expect(screen.getByRole("heading", { level: 1, name: "Nothing needs you" })).toBeInTheDocument();
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(within(card).getByRole("link", { name: "Release “Design the API” from Ship" })).toHaveAttribute("href", "/w/ws_1/ship");
  });

  it("outside a room, a flagged task is neutral and says it needs the owner or an admin: the listing's role can lag", () => {
    const { container } = show({ flagged: [flaggedTask] });
    const card = screen.getByRole("article", { name: "Lost its reviewer" });
    expect(card).toHaveAttribute("data-needs-you", "false");
    expect(card).toHaveTextContent("until the workroom's owner or an admin chooses");
    expect(orange(container)).toHaveLength(0);
  });

  it("in its room, a flagged task is orange only when the room's own read says the viewer may manage it", () => {
    setUrl("/attention?room=ws_1");
    const { unmount } = show({ flagged: [flaggedTask] }, { id: "ws_1", name: "Billing", canManage: true });
    expect(screen.getByRole("article", { name: "Lost its reviewer" })).toHaveAttribute("data-needs-you", "true");
    expect(screen.getByRole("heading", { level: 1, name: "One thing needs you" })).toBeInTheDocument();
    unmount();
    const { container } = show({ flagged: [flaggedTask] }, { id: "ws_1", name: "Billing", canManage: false });
    expect(screen.getByRole("article", { name: "Lost its reviewer" })).toHaveAttribute("data-needs-you", "false");
    expect(orange(container)).toHaveLength(0);
  });

  it("shows a flagged task as a card that opens its Sheet, where a new reviewer or requester is chosen", () => {
    show({ flagged: [flaggedTask] });
    const card = screen.getByRole("article", { name: "Lost its reviewer" });
    expect(card).toHaveAccessibleDescription("Needs a new reviewer or requester");
    expect(within(card).getByRole("link", { name: "Choose who takes over on “Lost its reviewer”" })).toHaveAttribute("href", "/attention?task=ws_1.tsk_f");
  });

  it("puts work moving without you in quiet sentences, never orange", () => {
    const { container } = show({ moving: [{ workspace: "ws_1", workspaceName: "Billing", task: { ...task, status: "accepted" } }], live: { state: "read", notLive: [], goingLive: [{ workspace: "ws_1", workspaceName: "Billing", task: "tsk_2", at: 1 }], failed: 0, unchecked: 0, failedRooms: 0, uncheckedRooms: 0 } });
    const list = screen.getByRole("list", { name: "Moving without you" });
    expect(list).toHaveTextContent("Design the API");
    expect(list).toHaveTextContent("Architect is on it · Billing");
    expect(list).toHaveTextContent("Going live");
    expect(within(list).getByRole("link", { name: "View “Design the API”" })).toHaveAttribute("href", "/attention?task=ws_1.tsk_1");
    expect(orange(container)).toHaveLength(0);
    expect(screen.getByText(CAUGHT_UP)).toBeInTheDocument();
  });

  it("renders agent-written titles as plain text on one line", () => {
    show({ reviews: [{ ...review, task: { ...task, title: "<b>Bold</b>\nsecond\u202eline" } }] });
    const card = screen.getByRole("article", { name: "<b>Bold</b> secondline" });
    expect(card.querySelector("b")).toBeNull();
  });

  it("is upfront about the items it can't show yet", () => {
    show();
    expect(screen.getByText(/Role invitations and wake or connection problems/)).toBeInTheDocument();
    expect(screen.getByText(/Today checks only your most recently created completed tasks, in workrooms you own or administer\. Each workroom's Ship lists everything that isn't live\./)).toBeInTheDocument();
    expect(screen.queryByText(/recent approvals only/)).toBeNull();
  });

  it("in a workroom, links the approved-work note to that room's Ship", () => {
    setUrl("/attention?room=ws_1");
    show({}, { id: "ws_1", name: "Billing", canManage: true });
    expect(screen.getByText(/Today checks only your most recently created completed tasks/)).toHaveTextContent("Ship lists everything that isn't live.");
    expect(screen.getByRole("link", { name: "Ship" })).toHaveAttribute("href", "/w/ws_1/ship");
  });

  it("says release is unavailable once, quietly, while it's off for the deployment", () => {
    const { container } = show();
    expect(screen.getByText(/Release isn't available on this Podster deployment/)).toBeInTheDocument();
    expect(orange(container)).toHaveLength(0);
  });
});

describe("Today in a workroom", () => {
  const other = { workspace: "ws_2", workspaceName: "Other", task: { ...task, id: "tsk_2", title: "Elsewhere" } };

  it("has no workroom choice outside a room", () => {
    show({ reviews: [review, other] });
    expect(screen.queryByRole("group", { name: "Which workrooms" })).toBeNull();
    expect(screen.getAllByRole("article")).toHaveLength(2);
  });

  it("shows this workroom's decisions, and All workrooms shows every room's without reading again", async () => {
    const user = userEvent.setup();
    setUrl("/attention?room=ws_1");
    show({ reviews: [review, other] }, { id: "ws_1", name: "Billing", canManage: true });
    const group = screen.getByRole("group", { name: "Which workrooms" });
    expect(within(group).getByRole("button", { name: "This workroom" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByRole("article").map((card) => within(card).getByRole("heading").textContent)).toEqual(["Design the API"]);
    expect(screen.getByText(/Decisions waiting on you in Billing/)).toBeInTheDocument();
    await user.click(within(group).getByRole("button", { name: "All workrooms" }));
    expect(currentUrl()).toBe("/attention?room=ws_1&show=all");
    expect(screen.getAllByRole("article")).toHaveLength(2);
    expect(routerCalls.refresh + routerCalls.push).toBe(0);
    await user.click(within(group).getByRole("button", { name: "This workroom" }));
    expect(currentUrl()).toBe("/attention?room=ws_1");
  });

  it("keeps updates whole, as Notifications does", () => {
    setUrl("/attention?room=ws_1");
    show({ updates: updatesOf({ items: [note(1), note(2, { workspace_id: "ws_2" })], incomplete: false }) }, { id: "ws_1", name: "Billing", canManage: true });
    expect(screen.getByRole("list", { name: "Unread updates" }).children).toHaveLength(2);
    expect(screen.getByText("From all your workrooms.")).toBeInTheDocument();
  });
});

describe("Today's unread updates (issue 845)", () => {
  beforeEach(() => setUrl("/attention"));
  const twelve = Array.from({ length: 12 }, (_, i) => note(i + 1));

  it("shows only the newest five of 12 unread, says the rest are in Notifications, and links there", () => {
    show({ updates: updatesOf({ items: twelve, incomplete: false }) });
    const rows = within(screen.getByRole("list", { name: "Unread updates" })).getAllByRole("listitem");
    expect(rows).toHaveLength(5);
    expect(screen.getByText("Showing the newest 5. The rest are in Notifications.")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View all notifications" })).toHaveAttribute("href", "/notifications?view=unread");
  });

  it("never marks anything read or done: rendering Today sends no command", () => {
    show({ updates: updatesOf({ items: twelve, incomplete: false }) });
    expect(posts).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /Acknowledge|Mark/ })).toBeNull();
  });

  it("shows no old inbox count, only the notifications it lists", () => {
    show({ inbox: { events: Array.from({ length: 21 }, (_, i) => event(i + 1)), acked_seq: 0, unread: 21, dropped: 0 }, updates: updatesOf({ items: [], incomplete: false }) });
    expect(screen.queryByText(/21/)).toBeNull();
    expect(screen.queryByRole("list", { name: "Unread updates" })).toBeNull();
    expect(screen.getByText(/You're up to date/)).toBeInTheDocument();
  });

  it("shows fewer than five as they are, with nothing about more", () => {
    show({ updates: updatesOf({ items: [note(1), note(2, { kind: "mention" })], incomplete: false }) });
    const rows = within(screen.getByRole("list", { name: "Unread updates" })).getAllByRole("listitem").map((row) => row.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("Ready for you to check");
    expect(rows[0]).toContain("Design the API · Billing");
    expect(rows[1]).toContain("Architect mentioned you");
    expect(screen.queryByText(/Showing the newest/)).toBeNull();
  });

  it("links each row where Notifications does", () => {
    show({ updates: updatesOf({ items: [note(1), note(2, { kind: "approval", task_id: null, release_id: "rel_1" })], incomplete: false }) });
    expect(screen.getByRole("link", { name: "Review it: Design the API" })).toHaveAttribute("href", "/w/ws_1/tasks/tsk_1");
    expect(screen.getByRole("link", { name: "Open Ship: A release waits for your approval" })).toHaveAttribute("href", "/w/ws_1/ship");
  });

  it("doesn't call itself up to date when some rooms didn't answer or there are pages it didn't read", () => {
    show({ updates: updatesOf({ items: [], incomplete: true }) });
    expect(screen.getByText(/Some workrooms didn't answer/)).toBeInTheDocument();
    expect(screen.queryByText(/You're up to date/)).toBeNull();
  });

  it("renders an agent-named actor as plain text", () => {
    render(<AttentionScreen attention={attention({ updates: updatesOf({ items: [note(1, { kind: "mention", actor_id: "agt_x" })], incomplete: false }) })} me="per_me" names={{ agt_x: "<b>Evil</b>" }} />);
    const list = screen.getByRole("list", { name: "Unread updates" });
    expect(list.querySelector("b")).toBeNull();
    expect(list.textContent).toContain("<b>Evil</b> mentioned you");
  });
});

describe("approval cards in a room with Ship off (issue 891, ruling 40)", () => {
  const item = (workspace: string) => ({ workspace, workspaceName: workspace === "ws_off" ? "Off room" : "On room", release: { id: `rel_${workspace}`, task_id: null, commit_sha: "a".repeat(40), state: "awaiting_approval" as const, requested_by: "per_me", requested_at: 1 } });

  it("offer Decline only where the room has Ship off, and Approve too elsewhere", () => {
    show({ approvals: { state: "read", items: [item("ws_off"), item("ws_on")], failedRooms: 0, fullRooms: 0, uncheckedRooms: 0 }, shipOff: ["ws_off"] });
    const declines = screen.getAllByRole("button", { name: /Decline release of commit/ });
    const approves = screen.getAllByRole("button", { name: /Approve release of commit/ });
    expect([declines.length, approves.length]).toEqual([2, 1]);
  });
});
