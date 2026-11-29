import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, routerCalls, setUrl } from "@/test/next-navigation";
import type { Task } from "../w/[id]/tasks/task-model";
import { AttentionScreen } from "./attention-screen";
import type { InboxEvent } from "./attention-model";
import type { Attention } from "./load-attention";

const task: Task = { id: "tsk_1", title: "Design the API", instructions: "I", acceptance_criteria: null, requester: "per_r", assignee: "agt_a", reviewer: "per_me", status: "submitted", version: 5, due_at: null, follow_up_of: null, submission_no: 2, needs_attention: false };
const event = (seq: number): InboxEvent => ({ seq, event_id: `e${seq}`, workspace_id: "ws_1", type: "task.submitted", task_id: "tsk_1", actor_id: "agt_a", created_at: 1 });

const attention = (over: Partial<Attention> = {}): Attention => ({
  inbox: { events: [], acked_seq: 0, unread: 0, dropped: 0 },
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
  reply = () => new Response(JSON.stringify({ acked_seq: 3, unread: 0 }));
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

  it("a failed inbox read shows ReadFailure, never all caught up", () => {
    show({ inbox: null });
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(screen.queryByText(/You're up to date/)).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(/Try again/);
  });

  it("a failed listing is never an empty list", () => {
    show({ reviews: null, inbox: null });
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(2);
  });

  it.each([
    ["release approvals that failed", { approvals: { state: "failed" } }],
    ["a live check that failed", { live: { state: "read", notLive: [], goingLive: [], failed: 1, unchecked: 0 } }],
    ["approved tasks past the limit", { live: { state: "read", notLive: [], goingLive: [], failed: 0, unchecked: 2 } }],
    ["the room's tasks unread", { roomTasksRead: false }],
  ] as [string, Partial<Attention>][])("isn't all caught up with %s", (_, over) => {
    show(over);
    expect(screen.queryByText(CAUGHT_UP)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeInTheDocument();
  });

  it("shows approved work that isn't live as a neutral card that goes to Ship: release states never make orange", () => {
    const { container } = show({ live: { state: "read", notLive: [{ workspace: "ws_1", workspaceName: "Billing", task: "tsk_1" }], goingLive: [], failed: 0, unchecked: 0 } });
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
    const { container } = show({ moving: [{ workspace: "ws_1", workspaceName: "Billing", task: { ...task, status: "accepted" } }], live: { state: "read", notLive: [], goingLive: [{ workspace: "ws_1", workspaceName: "Billing", task: "tsk_2" }], failed: 0, unchecked: 0 } });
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
    expect(screen.getByText(/Approved work shows here while its approval is unread/)).toBeInTheDocument();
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

  it("keeps updates whole, because acknowledging covers every room", () => {
    setUrl("/attention?room=ws_1");
    show({ inbox: { events: [event(1), { ...event(2), workspace_id: "ws_2" }], acked_seq: 0, unread: 2, dropped: 0 } }, { id: "ws_1", name: "Billing", canManage: true });
    expect(screen.getByRole("list", { name: "Unread updates" }).children).toHaveLength(2);
    expect(screen.getByText("From all your workrooms.")).toBeInTheDocument();
  });

  it("shows unread updates, newest first, from IDs and system wording alone", () => {
    show({ inbox: { events: [event(1), { ...event(2), type: "task.accepted" }], acked_seq: 0, unread: 2, dropped: 0 } });
    const rows = within(screen.getByRole("list", { name: "Unread updates" })).getAllByRole("listitem").map((row) => row.textContent);
    expect(rows[0]).toContain("Architect accepted a task");
    expect(rows[1]).toContain("Architect submitted work for review");
    expect(screen.getByRole("heading", { name: "Updates (2 unread)" })).toBeInTheDocument();
  });

  it("says when there's more unread than a page, and when some expired", () => {
    show({ inbox: { events: [event(1)], acked_seq: 0, unread: 60, dropped: 4 } });
    expect(screen.getByText(/Showing the oldest 1 unread/)).toBeInTheDocument();
    expect(screen.getByText(/4 older updates expired/)).toBeInTheDocument();
  });
});

describe("acknowledging", () => {
  beforeEach(() => setUrl("/attention"));
  const inbox = { events: [event(1), event(3)], acked_seq: 0, unread: 2, dropped: 0 };

  it("moves the cursor to the newest shown, reports the server's unread count, and re-reads the page", async () => {
    const user = userEvent.setup();
    show({ inbox });
    await user.click(screen.getByRole("button", { name: "Acknowledge these 2 updates" }));
    expect(posts).toEqual([{ url: "/api/v1/inbox/ack", body: { up_to: 3 } }]);
    expect(await screen.findByText("Acknowledged. 0 unread.")).toBeInTheDocument();
    expect(routerCalls.refresh).toBe(1);
  });

  it("a refusal says nothing changed, and doesn't refresh", async () => {
    const user = userEvent.setup();
    reply = () => new Response(JSON.stringify({ error: { code: "ack_beyond_inbox" } }), { status: 400 });
    show({ inbox });
    await user.click(screen.getByRole("button", { name: "Acknowledge these 2 updates" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/That didn't save/));
    expect(routerCalls.refresh).toBe(0);
  });

  it.each([
    ["a server error", () => new Response(JSON.stringify({ error: { code: "internal_error" } }), { status: 500 })],
    [
      "a lost response",
      () => {
        throw new TypeError("lost");
      },
    ],
  ])("%s says the outcome is unknown, not that nothing changed", async (_, answer) => {
    const user = userEvent.setup();
    reply = answer;
    show({ inbox });
    await user.click(screen.getByRole("button", { name: "Acknowledge these 2 updates" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/We can't tell whether this was acknowledged/));
    expect(screen.getByRole("alert")).not.toHaveTextContent(/nothing changed/);
    expect(routerCalls.refresh).toBe(0);
  });

  it("says reviews aren't what it clears", () => {
    show({ inbox });
    expect(screen.getByText(/Reviews stay listed until you decide them/)).toBeInTheDocument();
  });

  it("isn't offered with nothing to acknowledge, and reviews don't depend on it", () => {
    show({ reviews: [{ workspace: "ws_1", workspaceName: "Billing", task }] });
    expect(screen.queryByRole("button", { name: /Acknowledge/ })).toBeNull();
    expect(screen.getByText("Design the API")).toBeInTheDocument();
  });
});
