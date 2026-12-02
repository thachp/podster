import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentActivity } from "./agent-activity";

type Handler = (url: string, init: RequestInit) => Response | Promise<Response> | undefined;

const EVENT = { seq: 3, event_id: "e3", workspace_id: "ws_other", type: "task.offered", task_id: "tsk_9", actor_id: "per_9", created_at: Date.now() - 120_000 };
// Newest first, as the profile asks for it.
const INBOX = { events: [EVENT, { ...EVENT, seq: 2, event_id: "e2" }], acked_seq: 2, unread: 1, dropped: 0, next_before: null };
const ROOMS = [
  { workspace_id: "ws_mine", workspace_name: "Platform", role: "member", status: "active", left: false },
  { workspace_id: "ws_other", workspace_name: "Their room", role: "guest", status: "active", left: false },
];
/** The viewer's own rooms, which the page reads on the server. */
const OWN = [{ workspace_id: "ws_mine", workspace_name: "Platform" }];

const calls: { url: string; method: string }[] = [];
let special: Handler = () => undefined;

function server(url: string, init: RequestInit = {}) {
  calls.push({ url, method: init.method ?? "GET" });
  const answered = special(url, init);
  if (answered) return Promise.resolve(answered);
  if (url === "/api/v1/agents/agt_1/rooms") return Promise.resolve(Response.json({ rooms: ROOMS, truncated: false }));
  if (url.startsWith("/api/v1/agents/agt_1/inbox")) return Promise.resolve(Response.json(INBOX));
  return Promise.resolve(Response.json({ error: { code: "not_found" } }, { status: 404 }));
}

beforeEach(() => {
  calls.length = 0;
  special = () => undefined;
  vi.stubGlobal("fetch", vi.fn(server));
});

const shown = async () => {
  render(<AgentActivity agentId="agt_1" name="Code Agent" ownRooms={OWN} />);
  await screen.findByRole("heading", { name: "Recent activity" });
};
const commands = () => calls.filter((call) => call.method !== "GET");

describe("who sees it (issue 840)", () => {
  it("a refused inbox read shows nothing, not an error", async () => {
    special = (url) => (url.includes("/inbox") ? Response.json({ error: { code: "forbidden" } }, { status: 403 }) : undefined);
    const { container } = render(<AgentActivity agentId="agt_1" name="Code Agent" ownRooms={OWN} />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("an outage isn't a refusal: it says the activity couldn't be read", async () => {
    special = (url) => (url.includes("/inbox") ? new Response("{}", { status: 503 }) : undefined);
    await shown();
    expect(screen.getByText("Couldn't read this agent's recent activity.")).toHaveAttribute("role", "alert");
  });
});

describe("reading once (issue 840 review)", () => {
  it("a server re-render with a new but equal rooms array doesn't re-read, and keeps older pages and the cursor", async () => {
    const page = (seqs: number[], next: number | null) => ({ ...INBOX, events: seqs.map((seq) => ({ ...EVENT, seq, event_id: `e${seq}` })), next_before: next });
    special = (url) => {
      if (!url.includes("/inbox")) return undefined;
      return url.includes("before=") ? Response.json(page([5, 4], 4)) : Response.json(page([7, 6], 6));
    };
    const { rerender } = render(<AgentActivity agentId="agt_1" name="Code Agent" ownRooms={OWN} />);
    await screen.findByRole("heading", { name: "Recent activity" });
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Recent activity, newest first" })).getAllByRole("listitem")).toHaveLength(4));
    rerender(<AgentActivity agentId="agt_1" name="Code Agent" ownRooms={OWN.map((room) => ({ ...room }))} />);
    await act(async () => undefined);
    expect(within(screen.getByRole("list", { name: "Recent activity, newest first" })).getAllByRole("listitem")).toHaveLength(4);
    expect(calls.filter((call) => call.url.includes("/inbox")).map((call) => call.url)).toEqual(["/api/v1/agents/agt_1/inbox?order=newest&limit=10", "/api/v1/agents/agt_1/inbox?before=6&limit=10"]);
    // The next older read still follows the last page shown.
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    await waitFor(() => expect(calls.at(-1)?.url).toBe("/api/v1/agents/agt_1/inbox?before=4&limit=10"));
  });

  it("a new room name from the server names rows without a re-read", async () => {
    special = (url) => (url.includes("/inbox") ? Response.json({ ...INBOX, events: [{ ...EVENT, workspace_id: "ws_mine", task_id: null }] }) : undefined);
    const { rerender } = render(<AgentActivity agentId="agt_1" name="Code Agent" ownRooms={OWN} />);
    expect(await screen.findByRole("link", { name: "Platform" })).toBeInTheDocument();
    rerender(<AgentActivity agentId="agt_1" name="Code Agent" ownRooms={[{ workspace_id: "ws_mine", workspace_name: "Platform 2" }]} />);
    expect(screen.getByRole("link", { name: "Platform 2" })).toBeInTheDocument();
    expect(calls.filter((call) => call.url.includes("/inbox"))).toHaveLength(1);
  });
});

describe("UI-09: recent activity on the profile (issues 547 and 840)", () => {
  type Event = Omit<typeof EVENT, "task_id"> & { task_id: string | null };
  const at = (index: number) => Date.now() - (100 - index) * 60_000;
  const made = (seq: number, extra: Partial<Event> = {}): Event => ({ ...EVENT, seq, event_id: `e${seq}`, created_at: at(seq), ...extra });
  /** An inbox that answers newest-first reads by `before`, as the API does, `size` at a time. */
  const paged = (events: Event[], page: Partial<typeof INBOX> = {}) => (url: string) => {
    if (!url.startsWith("/api/v1/agents/agt_1/inbox")) return undefined;
    const query = new URL(url, "https://x").searchParams;
    const before = Number(query.get("before") ?? Infinity);
    const limit = Number(query.get("limit"));
    const below = events.filter((event) => event.seq < before).toSorted((a, b) => b.seq - a.seq);
    const shown = below.slice(0, limit);
    return Response.json({ ...INBOX, ...page, events: shown, next_before: below.length > limit ? shown.at(-1)!.seq : null });
  };
  const inboxReads = () => calls.filter((call) => call.url.includes("/inbox")).map((call) => call.url);
  const rows = () => within(screen.getByRole("list", { name: "Recent activity, newest first" })).getAllByRole("listitem");

  it("shows the newest 10 first as readable rows, with titles only from rooms the viewer is in, and only ever reads", async () => {
    const events = [
      ...Array.from({ length: 11 }, (_, index) => made(index + 1, { type: "task.updated", task_id: null })),
      made(12, { workspace_id: "ws_other", task_id: "tsk_9" }),
      made(13, { workspace_id: "ws_mine", task_id: "tsk_1" }),
    ];
    special = (url) => (url === "/api/v1/workspaces/ws_mine/tasks?cursor=&order=newest" ? Response.json({ tasks: [{ id: "tsk_1", title: "Build the Hello World app" }], next_cursor: null }) : paged(events, { acked_seq: 11, unread: 2 })(url));
    await shown();
    expect(screen.getByRole("heading", { name: "Recent activity" })).toBeInTheDocument();
    expect(screen.getByText("2 unread")).toBeInTheDocument();
    expect(inboxReads()).toEqual(["/api/v1/agents/agt_1/inbox?order=newest&limit=10"]);
    expect(rows()).toHaveLength(10);
    await waitFor(() => expect(rows()[0]).toHaveTextContent("Offered · Build the Hello World app"));
    expect(rows()[0]).toHaveTextContent(/^Offered · Build the Hello World appPlatform · 1 hour ago · Unread$/);
    expect(within(rows()[0]).getByRole("link", { name: "Platform" })).toHaveAttribute("href", "/w/ws_mine/overview");
    // Another organization's room is named from the agent's listing, isn't a link, and its tasks aren't read.
    expect(rows()[1]).toHaveTextContent(/^Offered · a taskTheir room · 1 hour ago · Unread$/);
    expect(within(rows()[1]).queryByRole("link")).toBeNull();
    expect(rows()[2]).toHaveTextContent(/^EditedTheir room · 1 hour ago$/);
    expect(calls.some((call) => call.url.includes("/workspaces/ws_other/tasks"))).toBe(false);
    // Raw types, IDs and the cursor are folded away.
    const details = screen.getByText("Technical details").closest("details")!;
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByText("Cursor position").nextSibling).toHaveTextContent("11");
    expect(details).toHaveTextContent("13 · task.offered · e13 · workroom ws_mine · task tsk_1 · by per_9");
    expect(commands()).toEqual([]);
    expect(calls.some((call) => /ack/.test(call.url))).toBe(false);
  });

  it("loads older activity without duplicates, and says when there's no more", async () => {
    const events = Array.from({ length: 15 }, (_, index) => made(index + 1));
    special = (url) => {
      // New events arrived between reads, so the older page repeats one already shown.
      if (url.includes("before=")) return Response.json({ ...INBOX, events: [made(6), made(5), made(4), made(3), made(2), made(1)], next_before: null });
      return paged(events)(url);
    };
    await shown();
    expect(rows()).toHaveLength(10);
    expect(screen.queryByText("No older activity.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    await waitFor(() => expect(rows()).toHaveLength(15));
    expect(inboxReads()).toEqual(["/api/v1/agents/agt_1/inbox?order=newest&limit=10", "/api/v1/agents/agt_1/inbox?before=6&limit=10"]);
    const seqs = within(screen.getByText("Technical details").closest("details")!).getAllByRole("listitem").map((item) => Number(item.textContent!.split(" · ")[0]));
    expect(seqs).toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(screen.queryByRole("button", { name: "Load older activity" })).toBeNull();
    expect(screen.getByText("No older activity.")).toBeInTheDocument();
    expect(commands()).toEqual([]);
  });

  it("at the end of history on the first page, offers nothing older", async () => {
    special = paged([made(1), made(2)]);
    await shown();
    expect(rows()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Load older activity" })).toBeNull();
    expect(screen.getByText("No older activity.")).toBeInTheDocument();
  });

  it("an empty inbox says so, with no unread badge", async () => {
    special = paged([], { acked_seq: 0, unread: 0 });
    await shown();
    expect(screen.getByRole("heading", { name: "Recent activity" })).toBeInTheDocument();
    expect(screen.queryByText(/unread$/)).toBeNull();
    expect(screen.getByText("No recent activity.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Load older activity" })).toBeNull();
    expect(screen.queryByText("No older activity.")).toBeNull();
  });

  it("shows that older activity is loading, and can't be asked for twice", async () => {
    const events = Array.from({ length: 12 }, (_, index) => made(index + 1));
    let release: () => void = () => undefined;
    special = (url) => (url.includes("before=") ? (new Promise<Response>((resolve) => (release = () => resolve(paged(events)(url)!))) as unknown as Response) : paged(events)(url));
    await shown();
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    const busy = await screen.findByRole("button", { name: "Loading older activity…" });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute("aria-busy", "true");
    await act(async () => release());
    await waitFor(() => expect(rows()).toHaveLength(12));
    expect(inboxReads().filter((url) => url.includes("before="))).toHaveLength(1);
  });

  it("a failed first read doesn't look like an empty inbox", async () => {
    special = (url) => (url.includes("/inbox") ? new Response("{}", { status: 503 }) : undefined);
    await shown();
    expect(screen.getByText("Couldn't read this agent's recent activity.")).toHaveAttribute("role", "alert");
    expect(screen.queryByText("No recent activity.")).toBeNull();
  });

  it("a failed older read says so, keeps what's shown, and can be tried again", async () => {
    const events = Array.from({ length: 12 }, (_, index) => made(index + 1));
    let fail = true;
    special = (url) => (url.includes("before=") && fail ? new Response("{}", { status: 503 }) : paged(events)(url));
    await shown();
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    expect(await screen.findByText("Couldn't load older activity.")).toHaveAttribute("role", "alert");
    expect(rows()).toHaveLength(10);
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    await waitFor(() => expect(rows()).toHaveLength(12));
    expect(screen.queryByText("Couldn't load older activity.")).toBeNull();
  });

  it("pages through 48 events, ten at a time, each once and newest first, without touching the cursor", async () => {
    const events = Array.from({ length: 48 }, (_, index) => made(index + 1, { type: "task.message" }));
    special = paged(events, { acked_seq: 48, unread: 0, dropped: 2 });
    await shown();
    expect(screen.getByText(/2 unread events were dropped/)).toBeInTheDocument();
    expect(screen.queryByText(/\d+ unread$/)).toBeNull();
    for (let page = 0; page < 4; page++) {
      await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
      await waitFor(() => expect(rows()).toHaveLength(Math.min(48, 20 + page * 10)));
    }
    expect(screen.queryByRole("button", { name: "Load older activity" })).toBeNull();
    const seqs = within(screen.getByText("Technical details").closest("details")!).getAllByRole("listitem").map((item) => Number(item.textContent!.split(" · ")[0]));
    expect(seqs).toEqual(Array.from({ length: 48 }, (_, index) => 48 - index));
    expect(inboxReads()).toEqual([
      "/api/v1/agents/agt_1/inbox?order=newest&limit=10",
      "/api/v1/agents/agt_1/inbox?before=39&limit=10",
      "/api/v1/agents/agt_1/inbox?before=29&limit=10",
      "/api/v1/agents/agt_1/inbox?before=19&limit=10",
      "/api/v1/agents/agt_1/inbox?before=9&limit=10",
    ]);
    expect(commands()).toEqual([]);
  });
});

