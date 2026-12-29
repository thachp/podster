import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetLink } from "@/components/sheet/target-sheet";
import { currentUrl, navigate, routerCalls, setUrl } from "@/test/next-navigation";
import { AgentSheet } from "./agent-details-sheet";
import { DISCONNECT_CHECK_MS } from "./agent-sheet";
import { wakeLabel } from "./model";
import { forgetRoomRepositories } from "../w/[id]/settings/repository-read";

type Handler = (url: string, init: RequestInit) => Response | Promise<Response> | undefined;

const AGENT = { id: "agt_1", org_id: "org_1", name: "Code Agent", generation: 1, status: "active", inbox_unread: 2, wake: null };
const EVENT = { seq: 3, event_id: "e3", workspace_id: "ws_other", type: "task.offered", task_id: "tsk_9", actor_id: "per_9", created_at: Date.now() - 120_000 };
// Newest first, as the sheet asks for it.
const INBOX = { events: [EVENT, { ...EVENT, seq: 2, event_id: "e2" }], acked_seq: 2, unread: 1, dropped: 0, next_before: null };
const ROOMS = [
  { workspace_id: "ws_mine", workspace_name: "Platform", role: "member", status: "active", left: false, own_org: true },
  { workspace_id: "ws_other", workspace_name: "Their room", role: "guest", status: "active", left: false, own_org: false },
  { workspace_id: "ws_old", workspace_name: "Old name", role: "guest", status: null, left: true, own_org: false },
];

const calls: { url: string; method: string }[] = [];
let agent: typeof AGENT & { archived_at?: number | null; paired?: boolean; last_seen_at?: number | null; presence?: string; specialists?: unknown; configured_model?: unknown } = { ...AGENT };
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
  forgetRoomRepositories();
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
  it("keeps the menu open when it's opened again before focus has gone back to its button", async () => {
    render(<Screen />);
    await opened();
    await askToDisconnect();
    const dialog = await screen.findByRole("alertdialog");
    // Radix gives focus back on a timer after the dialog has gone, and focus landing on the button then would close the menu.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(within(dialog).getByRole("button", { name: "Keep connected" }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
      fireEvent.keyDown(more(), { key: "Enter" });
      act(() => vi.runOnlyPendingTimers());
    } finally {
      vi.useRealTimers();
    }
    const menu = screen.getByRole("menu");
    expect(menu.contains(document.activeElement)).toBe(true);
    expect(within(menu).getByRole("menuitem", { name: "Disconnect everywhere" })).toBeInTheDocument();
    expect(commands()).toEqual([]);
  });

  it("UI-04, UI-05: a deep link opens it, named, with focus on the title", async () => {
    render(<Screen />);
    expect(await opened()).toHaveFocus();
    expect(screen.getByText("Organization: Acme")).toBeInTheDocument();
    expect(screen.getByText("Access enabled")).toBeInTheDocument();
  });

  describe("Specialists it offers (issue 749, ruling 116)", () => {
    const section = () => screen.getByRole("region", { name: "Specialists it offers" });

    it("lists what its Runner offers, with the catalog's words in catalog order, read-only", async () => {
      agent = { ...AGENT, specialists: ["full_stack_engineer", "product_manager"] };
      render(<Screen />);
      await opened();
      const rows = within(section()).getAllByRole("listitem");
      expect(rows.map((row) => row.textContent)).toEqual([
        "Product managerPlans the work, splits it into tasks and follows each through review.Offered",
        "Full-stack engineerBuilds a change end to end, from the data to the pages people see.Offered",
      ]);
      expect(within(section()).queryByText("No longer offered")).toBeNull();
      expect(within(section()).queryByRole("button")).toBeNull();
      expect(within(section()).queryByRole("checkbox")).toBeNull();
      expect(within(section()).getByText("npx podster config specialists")).toBeInTheDocument();
      // The viewer may not be at the Runner's machine, so the sheet says "its machine" (Ruling 116 wording).
      expect(section().textContent).toContain("Change it on its machine with npx podster config specialists, without pairing again.");
      expect(section().textContent).not.toContain("this Mac");
      expect(section().textContent).toContain("each workroom's owner decides which Code Agent may run there.");
    });

    it("says none is the default for an empty list, and drops IDs the catalog doesn't know", async () => {
      agent = { ...AGENT, specialists: ["<b>evil</b>", 7] };
      render(<Screen />);
      await opened();
      expect(within(section()).getByText("None. Offering none is the default.")).toBeInTheDocument();
      expect(within(section()).queryByRole("listitem")).toBeNull();
      expect(section().textContent).not.toContain("evil");
    });

    it("is hidden when the read carried no list", async () => {
      render(<Screen />);
      await opened();
      expect(screen.queryByRole("region", { name: "Specialists it offers" })).toBeNull();
    });
  });

  describe("Configured model (self-reported) (ruling 118)", () => {
    const section = () => screen.getByRole("region", { name: "Configured model (self-reported)" });
    const AT = Date.UTC(2026, 11, 14, 9, 2);
    const REPORT = { provider: "anthropic", model: "claude-haiku-5-5", version: null, source: "runner", reported_at: AT, changed_at: AT };

    it("shows provider and model, version not reported, who reported it and when, beside who sees it, with no controls", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true, now: AT + 60_000 });
      agent = { ...AGENT, paired: true, configured_model: REPORT };
      render(<Screen />);
      await opened();
      const text = section().textContent;
      expect(text).toContain("Anthropic · claude-haiku-5-5 · version not reported");
      expect(text).toContain("Reported by its Runner, Dec 14, 9:02 AM UTC");
      expect(text).not.toContain("may be out of date");
      expect(text).toContain("What this agent's Runner says it's set up to use. It isn't proof of what any task ran on.");
      expect(text).toContain("Only Code Agent and admins of Acme see this. Workrooms never do.");
      expect(within(section()).queryByRole("button")).toBeNull();
      expect(within(section()).queryByRole("link")).toBeNull();
    });

    it("says Not reported only when the read says null, and Couldn't load when the field is missing", async () => {
      agent = { ...AGENT, paired: true, configured_model: null };
      const { unmount } = render(<Screen />);
      await opened();
      expect(section().textContent).toContain("Not reported");
      expect(section().textContent).toContain("Its Runner reports one when its first run starts after pairing with this feature on.");
      unmount();
      agent = { ...AGENT };
      render(<Screen />);
      await opened();
      expect(section().textContent).toContain("Couldn't load");
      expect(section().textContent).not.toContain("Not reported");
    });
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
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Rename agent", "Disconnect everywhere"]);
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

  it("issue 840: shows no recent activity or technical details, reads no inbox, and points to its page for them", async () => {
    render(<Screen />);
    await opened();
    expect(await screen.findByText("Active · Listed role: member")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Recent activity" })).toBeNull();
    expect(screen.queryByText("Technical details")).toBeNull();
    expect(calls.some((call) => call.url.includes("/inbox"))).toBe(false);
    expect(screen.getByRole("link", { name: "See its recent activity and technical details" })).toHaveAttribute("href", "/profiles/agents/agt_1");
  });

  it("doesn't imply a listed role is its full access, and links to the room's Team", async () => {
    render(<Screen />);
    await opened();
    expect(await screen.findByText(/Listed role: member/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "See Team in Platform" })).toHaveAttribute("href", "/w/ws_mine/team");
  });

  it("UI-06: withdraws from a room the viewer has no role in, which only its rooms listing knows about", async () => {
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
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Rename agent", "Archive"]);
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
    // Archived: only Rename agent (issue 847) in the menu, and Reconnect is still there.
    expect(screen.getByRole("button", { name: "Reconnect" })).toBeEnabled();
    await userEvent.click(more());
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Rename agent"]);
  });

  it("isn't offered for a connected or disconnecting agent", async () => {
    agent = { ...AGENT, status: "disconnecting" };
    render(<Screen />);
    await opened();
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull();
    // Only Rename agent (issue 847), which any status takes.
    await userEvent.click(more());
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Rename agent"]);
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
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Rename agent", "Archive"]);
  });
});

describe("the agent's workrooms", () => {
  it("come from the rooms route, with no 'may be incomplete' and no reads of each room", async () => {
    render(<Screen />);
    await opened();
    // Each current room's Runner rules status is its own read (issue 1046), and nothing else is read per room. The agent's
    // work-log settings (issue 980) are one read for the agent, not per room.
    expect(calls.map((call) => call.url).filter((url) => !url.includes("/runner-rules/status/")).sort()).toEqual(["/api/agents/agt_1", "/api/agents/agt_1/work-log-settings", "/api/v1/agents/agt_1/rooms", "/api/v1/workspaces"]);
    expect(screen.queryByText(/may be incomplete/)).toBeNull();
    expect(screen.queryByText(/list was cut/)).toBeNull();
  });

  it("a room the viewer is in opens as itself, and another organization's offers read-only tasks", async () => {
    render(<Screen />);
    await opened();
    expect(screen.getByRole("link", { name: "Open workroom: Platform" })).toHaveAttribute("href", "/w/ws_mine/overview");
    expect(screen.getByRole("link", { name: "View its tasks, read-only: Their room" })).toHaveAttribute("href", "/oversight/ws_other/agt_1");
    expect(screen.queryByText(/shows as not found/)).toBeNull();
  });

  it("a room of the agent's own organization that the viewer isn't in has no oversight link, and keeps Withdraw", async () => {
    special = (url) => (url.endsWith("/rooms") ? Response.json({ rooms: [...ROOMS, { workspace_id: "ws_own", workspace_name: "Own room", role: "member", status: "active", left: false, own_org: true }], truncated: false }) : undefined);
    render(<Screen />);
    await opened();
    expect(screen.getByText("Own room")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Own room/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Withdraw from Own room" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View its tasks, read-only: Their room" })).toBeInTheDocument();
    expect(screen.queryByText(/shows as not found/)).toBeNull();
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

describe("each workroom's Runner rules (issue 1046, ruling 89 (1))", () => {
  const status = (over: object) => ({ agent_id: "agt_1", revision: 4, status: "applied", code: null, confirmed_revision: 4, updated_at: 1_700_000_000_000, ...over });
  const rules = { workspace_id: "ws_mine", revision: 4, schema: 1, rules: { require_attended: true, tools: ["read", "search", "write", "edit"], network: ["github.com", "pypi.org"], outputs_review: false, max_run_minutes: 60 } };

  it("shows the status, the rules in a line where the viewer is in the room, and what its Runner reported, sites as a count", async () => {
    special = (url) => {
      if (url === "/api/v1/workspaces/ws_mine/runner-rules/status/agt_1") return Response.json(status({ effective: { attended: true, shell: false, outputs_held: false, run_limit_minutes: 45, allowed_sites: 2 } }));
      if (url === "/api/v1/workspaces/ws_other/runner-rules/status/agt_1") return Response.json(status({ status: "pending", confirmed_revision: 3, workspace_id: undefined }));
      if (url === "/api/v1/workspaces/ws_mine/runner-rules") return Response.json(rules);
      if (url === "/api/v1/workspaces/ws_mine") return Response.json({ id: "ws_mine", owner_name: "Elena" });
      return undefined;
    };
    render(<Screen />);
    await opened();
    expect(await screen.findByText("Elena's Runner rules, revision 4")).toBeInTheDocument();
    // Not in the other room, so its owner isn't read for a name.
    expect(screen.getByText("Runner rules, revision 4")).toBeInTheDocument();
    expect(await screen.findByText("On its machine: asks before each run · commands off · sent once checks pass · 45 minutes · 2 sites")).toBeInTheDocument();
    expect(screen.getByText("Approval before each run · no commands · runs up to 1 hour · 2 sites")).toBeInTheDocument();
    expect(await screen.findByText(/Code Agent can't accept tasks here until it confirms these rules/)).toBeInTheDocument();
    // Never a site's name, and the rules of a room the viewer isn't in aren't asked for.
    expect(screen.queryByText(/github\.com|pypi\.org/)).toBeNull();
    expect(calls.map((call) => call.url)).not.toContain("/api/v1/workspaces/ws_other/runner-rules");
  });

  it("names the room's linked repository where the viewer is in the room, and never asks another room's", async () => {
    special = (url) => {
      if (url.endsWith("/runner-rules/status/agt_1")) return Response.json(status({}));
      if (url === "/api/v1/workspaces/ws_mine/runner-rules") return Response.json(rules);
      if (url === "/api/v1/workspaces/ws_mine/repository") return Response.json({ request: null, repository: { id: "rep_1", provider: "github", provider_repo_id: 1, full_name: "podsterdev/customer-order-tracker", visibility: "public", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1 } });
      return undefined;
    };
    render(<Screen />);
    await opened();
    expect(await screen.findByText("podsterdev/customer-order-tracker")).toBeInTheDocument();
    expect(screen.getAllByText("Repository")).toHaveLength(1);
    // Its Runner reported no confirmed repository (an older Runner, or a viewer who doesn't control it): no flag.
    expect(screen.queryByText(/Confirm it in your terminal/)).toBeNull();
    expect(calls.map((call) => call.url)).not.toContain("/api/v1/workspaces/ws_other/repository");
  });

  // Ruling 103: the flag shows only when its Runner applied the current revision and reported a repository ID other than
  // the room's ready link's. The room's own name shows as text; the confirmed one is never named.
  const link = (over: object = {}) => ({ request: null, repository: { id: "rep_1", provider: "github", provider_repo_id: 77, full_name: "podsterdev/order-tracker-v2", visibility: "private", default_branch: "main", status: "ready", status_reason: null, created_at: 1, verified_at: 1, updated_at: 1, ...over } });
  const sheetWith = async (statusOver: object, linkOver: object = {}) => {
    special = (url) => {
      if (url === "/api/v1/workspaces/ws_mine/runner-rules/status/agt_1") return Response.json(status(statusOver));
      if (url === "/api/v1/workspaces/ws_other/runner-rules/status/agt_1") return Response.json({ error: { code: "not_found" } }, { status: 404 });
      if (url === "/api/v1/workspaces/ws_mine/runner-rules") return Response.json(rules);
      if (url === "/api/v1/workspaces/ws_mine/repository") return Response.json(link(linkOver));
      return undefined;
    };
    render(<Screen />);
    await opened();
    expect(await screen.findByText("podsterdev/order-tracker-v2")).toBeInTheDocument();
  };

  it("flags a repository its Runner confirmed that isn't the room's linked one", async () => {
    await sheetWith({ confirmed_repository_id: 41 });
    expect(await screen.findByText("Changed. Confirm it in your terminal")).toBeInTheDocument();
    expect(screen.getByText("Runner asks you before it writes or checks out the new repository. Workroom rules never name one.")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /order-tracker/ })).toBeNull();
  });

  it.each([
    ["the repository matches", { confirmed_repository_id: 77 }, {}],
    ["the status isn't applied", { status: "pending", confirmed_revision: 3, confirmed_repository_id: 41 }, {}],
    ["nothing was reported", {}, {}],
    ["the link isn't ready", { confirmed_repository_id: 41 }, { status: "suspended" }],
  ])("shows no flag when %s", async (_, statusOver, linkOver) => {
    await sheetWith(statusOver, linkOver);
    expect(screen.getAllByText("Repository")).toHaveLength(1);
    expect(screen.queryByText(/Confirm it in your terminal/)).toBeNull();
  });

  it("shows no Repository row while managed repositories are off or the room has no link", async () => {
    special = (url) => {
      if (url.endsWith("/runner-rules/status/agt_1")) return Response.json(status({}));
      if (url === "/api/v1/workspaces/ws_mine/runner-rules") return Response.json(rules);
      if (url === "/api/v1/workspaces/ws_mine/repository") return Response.json({ error: { code: "not_found" } }, { status: 404 });
      return undefined;
    };
    render(<Screen />);
    await opened();
    expect(await screen.findByText("Approval before each run · no commands · runs up to 1 hour · 2 sites")).toBeInTheDocument();
    expect(calls.map((call) => call.url)).toContain("/api/v1/workspaces/ws_mine/repository");
    expect(screen.queryByText("Repository")).toBeNull();
  });

  it("says Couldn't apply as needing its owner, and shows nothing while the rules are switched off", async () => {
    special = (url) => {
      if (url === "/api/v1/workspaces/ws_mine/runner-rules/status/agt_1") return Response.json(status({ status: "not_applied", code: "runner_update_needed", confirmed_revision: 3 }));
      if (url.includes("/runner-rules")) return Response.json({ error: { code: "not_found" } }, { status: 404 });
      return undefined;
    };
    render(<Screen />);
    await opened();
    expect(await screen.findByText("Couldn't apply · Runner needs an update")).toBeInTheDocument();
    expect(screen.getByText("Nothing runs here on its machine until its Runner is updated.")).toBeInTheDocument();
    expect(screen.getAllByText(/Runner rules, revision/)).toHaveLength(1);
  });
});
