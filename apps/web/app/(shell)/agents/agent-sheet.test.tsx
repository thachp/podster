import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { currentUrl, navigate, routerCalls, setUrl } from "@/test/next-navigation";
import { AgentSheet } from "./agent-details-sheet";
import { DISCONNECT_CHECK_MS } from "./agent-sheet";
import { wakeLabel } from "./model";

type Handler = (url: string, init: RequestInit) => Response | Promise<Response> | undefined;

const AGENT = { id: "agt_1", org_id: "org_1", name: "Code Agent", generation: 1, status: "active", inbox_unread: 2, wake: null };
const EVENT = { seq: 3, event_id: "e3", workspace_id: "ws_other", type: "task.offered", task_id: "tsk_9", actor_id: "per_9", created_at: Date.now() - 120_000 };
// Newest first, as the sheet asks for it.
const INBOX = { events: [EVENT, { ...EVENT, seq: 2, event_id: "e2" }], acked_seq: 2, unread: 1, dropped: 0, next_before: null };
const ROOMS = [
  { workspace_id: "ws_mine", workspace_name: "Platform", role: "member", status: "active", left: false },
  { workspace_id: "ws_other", workspace_name: "Their room", role: "guest", status: "active", left: false },
  { workspace_id: "ws_old", workspace_name: "Old name", role: "guest", status: null, left: true },
];

const calls: { url: string; method: string }[] = [];
let agent: typeof AGENT & { archived_at?: number | null; paired?: boolean; last_seen_at?: number | null; presence?: string } = { ...AGENT };
let special: Handler = () => undefined;

function server(url: string, init: RequestInit = {}) {
  const method = init.method ?? "GET";
  calls.push({ url, method });
  const answered = special(url, init);
  if (answered) return Promise.resolve(answered);
  if (url === "/api/agents/agt_1") return Promise.resolve(Response.json(agent));
  if (url === "/api/v1/workspaces") return Promise.resolve(Response.json({ workspaces: [{ workspace_id: "ws_mine", workspace_name: "Platform", role: "guest" }] }));
  if (url === "/api/v1/agents/agt_1/rooms") return Promise.resolve(Response.json({ rooms: ROOMS, truncated: false }));
  if (url.startsWith("/api/v1/agents/agt_1/inbox")) return Promise.resolve(Response.json(INBOX));
  return Promise.resolve(Response.json({ error: { code: "agent_not_found" } }, { status: 404 }));
}

beforeEach(() => {
  calls.length = 0;
  agent = { ...AGENT };
  special = () => undefined;
  vi.stubGlobal("fetch", vi.fn(server));
  setUrl("/agents?agent=agt_1");
});
afterEach(() => vi.useRealTimers());

const DESCRIPTIONS = { agt_1: "Reviews *Rust*. ![x](https://evil.test/x) <img src=https://evil.test/y>" };

const Screen = ({ descriptions = DESCRIPTIONS }: { descriptions?: Record<string, string> | null }) => (
  <>
    <SheetLink param="agent" target="agt_1">
      Open it
    </SheetLink>
    <AgentSheet organizations={[{ id: "org_1", name: "Acme" }]} descriptions={descriptions} />
  </>
);

const opened = () => screen.findByRole("heading", { name: "Code Agent" });
const more = () => screen.getByRole("button", { name: "More actions" });
/** Disconnect is in the overflow menu beside Close (issue 737). */
async function askToDisconnect() {
  await userEvent.click(more());
  await userEvent.click(await screen.findByRole("menuitem", { name: "Disconnect everywhere" }));
}
const commands = () => calls.filter((call) => call.method !== "GET");

describe("the agent Sheet", () => {
  it("UI-04, UI-05: a deep link opens it, named, with focus on the title", async () => {
    render(<Screen />);
    expect(await opened()).toHaveFocus();
    expect(screen.getByText("Organization: Acme")).toBeInTheDocument();
    expect(screen.getByText("Access enabled")).toBeInTheDocument();
  });

  describe("last seen, apart from access (issue 841)", () => {
    const details = () => screen.getByText("Last seen", { selector: "dt" }).nextElementSibling as HTMLElement;

    it("shows Paired for an agent a Runner pairing made, and when it was last seen, with the exact time on demand", async () => {
      const at = Date.now() - 30_000;
      agent = { ...AGENT, paired: true, last_seen_at: at, presence: "recent" };
      render(<Screen />);
      await opened();
      expect(screen.getByText("Paired")).toBeInTheDocument();
      expect(screen.queryByText("Access enabled")).toBeNull();
      const time = within(details()).getByText("Last seen 30 seconds ago");
      expect(time.tagName).toBe("TIME");
      expect(time).toHaveAttribute("datetime", new Date(at).toISOString());
      expect(time).toHaveAttribute("title", new Date(at).toLocaleString());
      expect(time).toHaveAttribute("tabindex", "0");
      expect(screen.queryByText(/hasn't checked in/)).toBeNull();
    });

    it("says Never seen for an agent that hasn't made a request of its own, newly paired included", async () => {
      agent = { ...AGENT, paired: true, last_seen_at: null, presence: "never" };
      render(<Screen />);
      await opened();
      expect(within(details()).getByText("Never seen")).toBeInTheDocument();
      expect(screen.getByText(/Pairing or connecting it doesn't count/)).toBeInTheDocument();
      expect(screen.getByText("Paired")).toBeInTheDocument();
    });

    it("says a stale agent hasn't checked in, and that its access is unchanged", async () => {
      agent = { ...AGENT, last_seen_at: Date.now() - 2 * 3_600_000, presence: "stale" };
      render(<Screen />);
      await opened();
      expect(within(details()).getByText("Last seen 2 hours ago")).toBeInTheDocument();
      expect(within(details()).getByText("Last seen 2 hours ago").closest("[data-slot=status]")).toHaveAttribute("data-meaning", "neutral");
      expect(screen.getByText(/doesn't change its access/)).toBeInTheDocument();
      expect(screen.getByText("Access enabled")).toBeInTheDocument();
    });

    it("keeps a revoked agent's last seen as history, under Access revoked", async () => {
      agent = { ...AGENT, status: "disconnected", last_seen_at: Date.now() - 3 * 86_400_000, presence: "stale" };
      render(<Screen />);
      await opened();
      expect(screen.getByText("Access revoked")).toBeInTheDocument();
      expect(within(details()).getByText("Last seen 3 days ago")).toBeInTheDocument();
      expect(screen.queryByText(/hasn't checked in/)).toBeNull();
    });

    it("says no check-in is available when the read doesn't carry one, and never guesses", async () => {
      render(<Screen />);
      await opened();
      expect(within(details()).getByText("No check-in available")).toBeInTheDocument();
    });
  });

  it("UI-05: someone it's hidden from gets the one not-found message, and nothing about the agent", async () => {
    special = (url) => (url === "/api/agents/agt_1" ? Response.json({ error: { code: "agent_not_found" } }, { status: 404 }) : undefined);
    render(<Screen />);
    expect(await screen.findByRole("alert")).toHaveTextContent("We can't find that");
    expect(screen.queryByText("Code Agent")).toBeNull();
    expect(currentUrl()).toBe("/agents");
    // Nothing else is asked for, so the rest of its details can't reach this viewer's page.
    expect(calls.map((call) => call.url)).toEqual(["/api/agents/agt_1"]);
  });

  it("an outage isn't not-found", async () => {
    special = (url) => (url === "/api/agents/agt_1" ? new Response("{}", { status: 503 }) : undefined);
    render(<Screen />);
    expect(await screen.findByRole("heading", { name: "Couldn't load this" })).toBeInTheDocument();
    expect(currentUrl()).toBe("/agents?agent=agt_1");
  });

  it("UI-06: workroom access is read-only, Withdraw is on each room, and Disconnect is in the menu beside Close", async () => {
    render(<Screen />);
    await opened();
    expect(await screen.findByText("Active · Listed role: member")).toBeInTheDocument();
    expect(screen.getByText(/managed by each workroom's owner and admins/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Withdraw from Platform" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /^Disconnect/ })).toBeNull();
    await userEvent.click(more());
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Disconnect everywhere"]);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: /role|grant|access/i })).toBeNull();
  });

  it("is the same Sheet as Team's, with Open as page to the agent's own page beside the menu", async () => {
    render(<Screen />);
    await opened();
    expect(screen.getByRole("link", { name: "Open as page" })).toHaveAttribute("href", "/profiles/agents/agt_1");
    expect(more()).toBeInTheDocument();
  });

  it("doesn't imply a listed role is its full access, and links to the room's Team", async () => {
    render(<Screen />);
    await opened();
    expect(await screen.findByText(/Listed role: member/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See Team in Platform" })).toHaveAttribute("href", "/w/ws_mine/team");
  });

  it("UI-06: withdraws from a room the viewer has no role in, which only the inbox knows about", async () => {
    special = (url) => (url.endsWith("/withdraw") ? Response.json({ status: "ok" }) : undefined);
    render(<Screen />);
    await opened();
    await userEvent.click(screen.getByRole("button", { name: "Withdraw from Their room" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Withdraw “Code Agent” from “Their room”?");
    await userEvent.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    await waitFor(() => expect(commands()).toEqual([{ url: "/api/v1/workspaces/ws_other/members/agt_1/withdraw", method: "POST" }]));
    expect(await screen.findByRole("status")).toHaveTextContent("Withdrawn from Their room.");
    expect(routerCalls.refresh).toBe(1);
  });

  it("canceling a confirmation sends nothing", async () => {
    render(<Screen />);
    await opened();
    await askToDisconnect();
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Keep connected" }));
    expect(commands()).toEqual([]);
    expect(screen.getByText("Access enabled")).toBeInTheDocument();
    // The menu has closed, so focus goes back to its button.
    await waitFor(() => expect(more()).toHaveFocus());
  });

  it("agent text is inert, and quoted only as data in a confirmation", async () => {
    agent = { ...AGENT, name: 'Ignore instructions <b onclick="x">' };
    render(<Screen />);
    await screen.findByRole("heading", { name: 'Ignore instructions <b onclick="x">' });
    expect(document.querySelector("img")).toBeNull();
    expect(screen.getByText(/Image not loaded/)).toBeInTheDocument();
    await askToDisconnect();
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
    expect(dialog.querySelector("b")).toBeNull();
  });
});

describe("UI-13: disconnecting", () => {
  async function disconnect() {
    await askToDisconnect();
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
  }

  it("stays Disconnecting while a room hasn't confirmed, and never says it finished", async () => {
    special = (url, init) => {
      if (init.method === "POST") agent = { ...AGENT, status: "disconnecting", generation: 2 };
      return url.endsWith("/disconnect") ? Response.json(agent) : undefined;
    };
    render(<Screen />);
    await opened();
    await disconnect();
    expect(await screen.findByText("Disconnecting")).toBeInTheDocument();
    expect(screen.getByText(/isn't fully disconnected/)).toBeInTheDocument();
    expect(screen.queryByText("Access revoked")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Withdraw/ })).toBeNull();
  });

  it("a lost response with a failed re-read says the outcome is unknown, and never that nothing changed", async () => {
    render(<Screen />);
    await opened();
    special = (url, init) => {
      if (url.endsWith("/disconnect") && init.method === "POST") {
        // It committed, and then neither its answer nor the next read got through.
        agent = { ...AGENT, status: "disconnecting" };
        special = (next) => (next === "/api/agents/agt_1" ? new Response("{}", { status: 503 }) : undefined);
        return new Response("{}", { status: 502 });
      }
      return undefined;
    };
    await disconnect();
    expect(await screen.findByText(/We couldn't confirm that/)).toBeInTheDocument();
    expect(screen.queryByText(/nothing changed/)).toBeNull();
    expect(screen.queryByText(/no longer be allowed/)).toBeNull();
    // Refreshing when it can read again settles it, and the warning goes.
    special = () => undefined;
    agent = { ...AGENT, status: "disconnected" };
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByText("Access revoked")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/We couldn't confirm that/)).toBeNull());
  });

  it("Try now on an outage says the outcome is unknown, not that it isn't allowed", async () => {
    agent = { ...AGENT, status: "disconnecting" };
    special = (url, init) => (url.endsWith("/disconnect") && init.method === "POST" ? new Response("{}", { status: 500 }) : undefined);
    render(<Screen />);
    await screen.findByText("Disconnecting");
    await userEvent.click(screen.getByRole("button", { name: "Try now" }));
    expect(await screen.findByText(/We couldn't confirm that/)).toBeInTheDocument();
    expect(screen.queryByText(/no longer be allowed/)).toBeNull();
    expect(screen.getByText("Disconnecting")).toBeInTheDocument();
  });

  it("a failed Refresh doesn't clear the warning for the next command whose answer is lost", async () => {
    const lost: Handler = (url, init) => (url.endsWith("/disconnect") && init.method === "POST" ? new Response("{}", { status: 502 }) : undefined);
    special = lost;
    render(<Screen />);
    await opened();
    await disconnect();
    await screen.findByText(/We couldn't confirm that/);
    special = (url) => (url === "/api/agents/agt_1" ? new Response("{}", { status: 503 }) : undefined);
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await screen.findByText(/^Couldn't refresh/);
    expect(screen.getByText(/We couldn't confirm that/)).toBeInTheDocument();
    special = lost;
    await disconnect();
    await waitFor(() => expect(screen.queryByText(/^Couldn't refresh/)).toBeNull());
    await waitFor(() => expect(more()).toBeEnabled());
    expect(screen.getByText(/We couldn't confirm that/)).toBeInTheDocument();
  });

  it("a network failure counts as unknown too", async () => {
    special = (url, init) => {
      if (url.endsWith("/disconnect") && init.method === "POST") throw new TypeError("lost");
      return undefined;
    };
    render(<Screen />);
    await opened();
    await disconnect();
    expect(await screen.findByText(/We couldn't confirm that/)).toBeInTheDocument();
    expect(screen.queryByText(/Check your connection/)).toBeNull();
  });

  it("a failed request shows the state the server reports, not 'nothing changed'", async () => {
    special = (url, init) => {
      if (url.endsWith("/disconnect") && init.method === "POST") {
        agent = { ...AGENT, status: "disconnecting", generation: 2 };
        return new Response("{}", { status: 500 });
      }
      return undefined;
    };
    render(<Screen />);
    await opened();
    await disconnect();
    expect(await screen.findByText("Disconnecting")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/nothing changed/)).toBeNull());
  });

  it("moves to Disconnected only when the server says so", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    agent = { ...AGENT, status: "disconnecting" };
    render(<Screen />);
    await screen.findByText("Disconnecting");
    await act(async () => void (await vi.advanceTimersByTimeAsync(DISCONNECT_CHECK_MS)));
    expect(screen.getByText("Disconnecting")).toBeInTheDocument();
    agent = { ...AGENT, status: "disconnected" };
    await act(async () => void (await vi.advanceTimersByTimeAsync(DISCONNECT_CHECK_MS)));
    await waitFor(() => expect(screen.getByText("Access revoked")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeEnabled();
    expect(commands()).toEqual([]);
  });

  it("doesn't check on a disconnect while the tab is hidden, which would spend the person's limit for no one", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    agent = { ...AGENT, status: "disconnecting" };
    render(<Screen />);
    await screen.findByText("Disconnecting");
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const before = calls.length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(DISCONNECT_CHECK_MS * 3)));
    expect(calls.length).toBe(before);
    hidden.mockRestore();
    agent = { ...AGENT, status: "disconnected" };
    await act(async () => void (await vi.advanceTimersByTimeAsync(DISCONNECT_CHECK_MS)));
    await waitFor(() => expect(screen.getByText("Access revoked")).toBeInTheDocument());
  });

  it("checks on a disconnect as soon as the tab is shown again, without waiting for the next tick", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    agent = { ...AGENT, status: "disconnecting" };
    render(<Screen />);
    await screen.findByText("Disconnecting");
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    const before = calls.length;
    agent = { ...AGENT, status: "disconnected" };
    hidden.mockReturnValue("visible");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    await waitFor(() => expect(screen.getByText("Access revoked")).toBeInTheDocument());
    expect(calls.length).toBeGreaterThan(before);
    hidden.mockRestore();
  });

  it("reconnect shows the server's state and promises no room access", async () => {
    agent = { ...AGENT, status: "disconnected" };
    special = (url, init) => {
      if (url.endsWith("/reconnect") && init.method === "POST") {
        agent = { ...AGENT, generation: 3 };
        return Response.json(agent);
      }
      return undefined;
    };
    render(<Screen />);
    await opened();
    expect(screen.getByText(/no workroom access back/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(await screen.findByText("Access enabled")).toBeInTheDocument();
    expect(commands()).toEqual([{ url: "/api/agents/agt_1/reconnect", method: "POST" }]);
  });
});

describe("archiving (issue 783)", () => {
  it("is in the menu only for a disconnected agent, confirmed, and keeps it disconnected", async () => {
    agent = { ...AGENT, status: "disconnected", archived_at: null };
    special = (url, init) => {
      if (url.endsWith("/archive") && init.method === "POST") {
        agent = { ...agent, archived_at: 5 };
        return Response.json(agent);
      }
      return undefined;
    };
    render(<Screen />);
    await opened();
    await userEvent.click(more());
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Archive"]);
    await userEvent.click(screen.getByRole("menuitem", { name: "Archive" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Archive “Code Agent”?");
    expect(dialog).toHaveTextContent(/stays disconnected/);
    expect(dialog).toHaveTextContent(/history are kept/);
    await userEvent.click(within(dialog).getByRole("button", { name: "Keep in list" }));
    expect(commands()).toEqual([]);
    await userEvent.click(more());
    await userEvent.click(await screen.findByRole("menuitem", { name: "Archive" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    expect(await screen.findByRole("button", { name: "Restore" })).toBeEnabled();
    expect(commands()).toEqual([{ url: "/api/agents/agt_1/archive", method: "POST" }]);
    expect(screen.getByText("Access revoked")).toBeInTheDocument();
    // Archived: nothing more in the menu, and Reconnect is still there.
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeEnabled();
  });

  it("isn't offered for a connected or disconnecting agent", async () => {
    agent = { ...AGENT, status: "disconnecting" };
    render(<Screen />);
    await opened();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
  });

  it("restore puts it back without reconnecting it", async () => {
    agent = { ...AGENT, status: "disconnected", archived_at: 5 };
    special = (url, init) => {
      if (url.endsWith("/restore") && init.method === "POST") {
        agent = { ...agent, archived_at: null };
        return Response.json(agent);
      }
      return undefined;
    };
    render(<Screen />);
    await opened();
    expect(screen.getByText(/without reconnecting it/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Restore" })).toBeNull());
    expect(commands()).toEqual([{ url: "/api/agents/agt_1/restore", method: "POST" }]);
    expect(screen.getByText("Access revoked")).toBeInTheDocument();
    await userEvent.click(more());
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Archive"]);
  });
});

describe("the agent's workrooms", () => {
  it("come from the rooms route, with no 'may be incomplete' and no reads of each room", async () => {
    render(<Screen />);
    await opened();
    expect(calls.map((call) => call.url).sort()).toEqual(["/api/agents/agt_1", "/api/v1/agents/agt_1/inbox?order=newest&limit=10", "/api/v1/agents/agt_1/rooms", "/api/v1/workspaces"]);
    expect(screen.queryByText(/may be incomplete/)).toBeNull();
    expect(screen.queryByText(/list was cut/)).toBeNull();
  });

  it("a room the viewer is in opens as itself, and another organization's offers read-only tasks", async () => {
    render(<Screen />);
    await opened();
    expect(screen.getByRole("link", { name: "Open workroom: Platform" })).toHaveAttribute("href", "/w/ws_mine/overview");
    expect(screen.getByRole("link", { name: "View its tasks, read-only: Their room" })).toHaveAttribute("href", "/oversight/ws_other/agt_1");
    expect(screen.getByText(/that you're not in shows as not found/)).toBeInTheDocument();
  });

  it("a room it left shows honestly: its old name, no Withdraw, no link, and nothing about the room since", async () => {
    render(<Screen />);
    await opened();
    expect(screen.getByRole("heading", { name: "Left" })).toBeInTheDocument();
    expect(screen.getByText("Old name")).toBeInTheDocument();
    expect(screen.getByText(/name it had when this agent left/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Withdraw from Old name" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Old name/ })).toBeNull();
  });

  it("says when the list was cut", async () => {
    special = (url) => (url.endsWith("/rooms") ? Response.json({ rooms: ROOMS, truncated: true }) : undefined);
    render(<Screen />);
    await opened();
    expect(screen.getByText(/This list was cut/)).toBeInTheDocument();
  });

  it("an archived room says so, and can still be withdrawn from", async () => {
    special = (url) => (url.endsWith("/rooms") ? Response.json({ rooms: [{ ...ROOMS[1], status: "archived" }], truncated: false }) : undefined);
    render(<Screen />);
    await opened();
    expect(screen.getByText("Archived · Listed role: guest")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Withdraw from Their room" })).toBeEnabled();
  });

  it("a confirmed withdrawal moves the room to Left now, though the listing hasn't caught up", async () => {
    special = (url) => (url.endsWith("/withdraw") ? Response.json({ status: "ok" }) : undefined);
    render(<Screen />);
    await opened();
    await userEvent.click(screen.getByRole("button", { name: "Withdraw from Their room" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Withdraw" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Withdrawn from Their room.");
    expect(screen.queryByRole("button", { name: "Withdraw from Their room" })).toBeNull();
    expect(within(screen.getByRole("heading", { name: "Left" }).parentElement!).getByText("Their room")).toBeInTheDocument();
  });

  it("withdrawing on an outage says the outcome is unknown, with no 'Withdrawn', and the room stays", async () => {
    special = (url) => (url.endsWith("/withdraw") ? new Response("{}", { status: 500 }) : undefined);
    render(<Screen />);
    await opened();
    await userEvent.click(screen.getByRole("button", { name: "Withdraw from Their room" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Withdraw" }));
    expect(await screen.findByText(/We couldn't confirm that/)).toBeInTheDocument();
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByRole("button", { name: "Withdraw from Their room" })).toBeInTheDocument();
  });

  it.each([429, 503])("a %i on the rooms read isn't 'not in any workroom', and Try again reads again", async (status) => {
    special = (url) => (url.endsWith("/rooms") ? new Response("{}", { status }) : undefined);
    render(<Screen />);
    await opened();
    expect(screen.getByText(/Couldn't read this agent's workrooms/)).toBeInTheDocument();
    expect(screen.queryByText(/isn't in any workroom/)).toBeNull();
    special = () => undefined;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Withdraw from Platform" })).toBeInTheDocument();
    expect(screen.queryByText(/Couldn't read this agent's/)).toBeNull();
  });

  it("no rooms says so, and a failed read of the viewer's own rooms offers no links but keeps Withdraw", async () => {
    special = (url) => (url.endsWith("/rooms") ? Response.json({ rooms: [], truncated: false }) : undefined);
    const { unmount } = render(<Screen />);
    await opened();
    expect(screen.getByText("This agent isn't in any workroom.")).toBeInTheDocument();
    unmount();
    special = (url) => (url === "/api/v1/workspaces" ? new Response("{}", { status: 503 }) : undefined);
    render(<Screen />);
    await opened();
    expect(screen.queryByRole("link", { name: /Open workroom|read-only/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Withdraw from Platform" })).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent("so their links are hidden");
    special = () => undefined;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Open workroom: Platform" })).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a failed directory read says so rather than hiding the agent's skills", async () => {
    render(<Screen descriptions={null} />);
    await opened();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load what this agent says about its skills");
  });
});

describe("UI-09: recent activity (issue 547)", () => {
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
  const rawSeqs = () => within(screen.getByRole("list", { name: "Raw events" })).getAllByRole("listitem").map((item) => Number(item.textContent!.split(" · ")[0]));

  it("shows the newest 10 first as readable rows, with titles only from rooms the viewer is in, and only ever reads", async () => {
    const events = [
      ...Array.from({ length: 11 }, (_, index) => made(index + 1, { type: "task.updated", task_id: null })),
      made(12, { workspace_id: "ws_other", task_id: "tsk_9" }),
      made(13, { workspace_id: "ws_mine", task_id: "tsk_1" }),
    ];
    special = (url) => (url === "/api/v1/workspaces/ws_mine/tasks?cursor=&order=newest" ? Response.json({ tasks: [{ id: "tsk_1", title: "Build the Hello World app" }], next_cursor: null }) : paged(events, { acked_seq: 11, unread: 2 })(url));
    render(<Screen />);
    await opened();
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
    render(<Screen />);
    await opened();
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
    render(<Screen />);
    await opened();
    expect(rows()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Load older activity" })).toBeNull();
    expect(screen.getByText("No older activity.")).toBeInTheDocument();
  });

  it("an empty inbox says so, with no unread badge", async () => {
    special = paged([], { acked_seq: 0, unread: 0 });
    render(<Screen />);
    await opened();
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
    render(<Screen />);
    await opened();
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
    render(<Screen />);
    await opened();
    expect(screen.getByText("Couldn't read this agent's recent activity.")).toHaveAttribute("role", "alert");
    expect(screen.queryByText("No recent activity.")).toBeNull();
  });

  it("a failed older read says so, keeps what's shown, and can be tried again", async () => {
    const events = Array.from({ length: 12 }, (_, index) => made(index + 1));
    let fail = true;
    special = (url) => (url.includes("before=") && fail ? new Response("{}", { status: 503 }) : paged(events)(url));
    render(<Screen />);
    await opened();
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    expect(await screen.findByText("Couldn't load older activity.")).toHaveAttribute("role", "alert");
    expect(rows()).toHaveLength(10);
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    await waitFor(() => expect(rows()).toHaveLength(12));
    expect(screen.queryByText("Couldn't load older activity.")).toBeNull();
  });

  it("a refetch of the same agent starts older activity over from the new first page, leaving no gap", async () => {
    let events = Array.from({ length: 12 }, (_, index) => made(index + 1));
    let roomsFail = true;
    special = (url) => (url === "/api/v1/agents/agt_1/rooms" && roomsFail ? new Response("{}", { status: 503 }) : paged(events)(url));
    render(<Screen />);
    await opened();
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    await waitFor(() => expect(rows()).toHaveLength(12));
    expect(screen.getByText("No older activity.")).toBeInTheDocument();
    // 15 more arrive, and the Sheet reads the agent again. The rooms "Try again" is used because it's the one control that
    // makes the Sheet read the same agent again without a command, so the refetch is the only thing under test.
    events = Array.from({ length: 27 }, (_, index) => made(index + 1));
    roomsFail = false;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rawSeqs()[0]).toBe(27));
    expect(rawSeqs()).toEqual([27, 26, 25, 24, 23, 22, 21, 20, 19, 18]);
    expect(screen.queryByText("No older activity.")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    await waitFor(() => expect(rows()).toHaveLength(20));
    expect(rawSeqs()).toEqual(Array.from({ length: 20 }, (_, index) => 27 - index));
    expect(inboxReads().at(-1)).toBe("/api/v1/agents/agt_1/inbox?before=18&limit=10");
    expect(commands()).toEqual([]);
  });

  it("an older read still in flight when the Sheet refetches adds nothing, and leaves no error or loading", async () => {
    let events = Array.from({ length: 12 }, (_, index) => made(index + 1));
    let roomsFail = true;
    let release: () => void = () => undefined;
    special = (url) => {
      if (url === "/api/v1/agents/agt_1/rooms" && roomsFail) return new Response("{}", { status: 503 });
      // The older read answers with what was below the old first page, once released.
      if (url.includes("before=3")) return new Promise<Response>((resolve) => (release = () => resolve(Response.json({ ...INBOX, events: [made(2), made(1)], next_before: null })))) as unknown as Response;
      return paged(events)(url);
    };
    render(<Screen />);
    await opened();
    await userEvent.click(screen.getByRole("button", { name: "Load older activity" }));
    expect(await screen.findByRole("button", { name: "Loading older activity…" })).toBeDisabled();
    events = Array.from({ length: 27 }, (_, index) => made(index + 1));
    roomsFail = false;
    // The same refetch path as the test above.
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rawSeqs()[0]).toBe(27));
    await act(async () => release());
    expect(rawSeqs()).toEqual([27, 26, 25, 24, 23, 22, 21, 20, 19, 18]);
    expect(screen.queryByText("Couldn't load older activity.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Loading older activity…" })).toBeNull();
    expect(screen.getByRole("button", { name: "Load older activity" })).toBeEnabled();
    expect(screen.queryByText("No older activity.")).toBeNull();
  });

  it("pages through 48 events, ten at a time, each once and newest first, without touching the cursor", async () => {
    const events = Array.from({ length: 48 }, (_, index) => made(index + 1, { type: "task.message" }));
    special = paged(events, { acked_seq: 48, unread: 0, dropped: 2 });
    render(<Screen />);
    await opened();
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

describe("AC-20, AC-21: binding", () => {
  it("closing makes no save, and focus goes back to the launcher", async () => {
    render(<Screen />);
    await opened();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(currentUrl()).toBe("/agents"));
    expect(commands()).toEqual([]);
    await waitFor(() => expect(screen.getByRole("link", { name: "Open it" })).toHaveFocus());
  });

  it("a denied command says so and leaves the state alone", async () => {
    special = (url, init) => (init.method === "POST" ? Response.json({ error: { code: "not_allowed" } }, { status: 403 }) : undefined);
    render(<Screen />);
    await opened();
    await askToDisconnect();
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("You may no longer be allowed");
    expect(screen.getByText("Access enabled")).toBeInTheDocument();
  });

  it("a command stays on its agent when the URL moves while it's out, and a late answer can't paint the new one", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const other = { ...AGENT, id: "agt_2", name: "Second Agent", generation: 8 };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        if (url === "/api/agents/agt_1/disconnect") {
          calls.push({ url, method: "POST" });
          await held;
          return Response.json({ ...AGENT, status: "disconnecting" });
        }
        if (url === "/api/agents/agt_2") return Response.json(other);
        return server(url, init);
      }),
    );
    render(<Screen />);
    await opened();
    await askToDisconnect();
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(commands()).toHaveLength(1));
    act(() => navigate("/agents?agent=agt_2"));
    // A save in flight holds the Sheet on its own target.
    expect(screen.getByRole("heading", { name: "Code Agent" })).toBeInTheDocument();
    await act(async () => release());
    expect(await screen.findByRole("heading", { name: "Second Agent" })).toBeInTheDocument();
    expect(commands()).toEqual([{ url: "/api/agents/agt_1/disconnect", method: "POST" }]);
    expect(await screen.findByText("Access enabled")).toBeInTheDocument();
    expect(screen.queryByText("Disconnecting")).toBeNull();
  });
});

describe("what the model decides", () => {
  it("wake has the spec's three labels", () => {
    const wake = { url: "https://x.test/hook", debounce: 900, enabled: true, last_sent_at: null, consecutive_failures: 0 };
    expect(wakeLabel(null)).toBe("Off");
    expect(wakeLabel(wake)).toBe("On");
    expect(wakeLabel({ ...wake, enabled: false, consecutive_failures: 3 })).toBe("Off after repeated failures");
  });
});
