import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, routerCalls, setUrl } from "@/test/next-navigation";
import { accountMenuPlacement } from "./account-menu";
import { AppShell, type ShellRoom } from "./app-shell";
import { notificationsChanged } from "./today-badge";
import { forgetDeletedRoom, forgetDeletedRoomsForTests, forgetRoomList, type RoomList } from "./room-list";
import type { MenuOrg } from "./workroom-menu";
import { ReportRoom, useShipOff } from "./shell-room";
import { memo } from "react";

const account = {
  name: "Pat Lee",
  email: "pat@example.test",
  organizations: [
    { id: "org_1", name: "Acme", personal: false },
    { id: "org_p", name: "Pat Lee", personal: true },
    { id: "org_2", name: "Beta", personal: false },
  ],
  currentOrg: "org_2",
};
const room: ShellRoom = { id: "ws_1", name: "Billing v2", canManage: true };
const orgs: MenuOrg[] = [
  { id: "org_1", name: "Acme", personal: false, role: "member" },
  { id: "org_p", name: "Pat Lee", personal: true, role: "admin" },
  { id: "org_2", name: "Beta", personal: false, role: "admin" },
];
/** The listing, by name as the API orders it. `org_id` is the organization the person's membership counts under. */
const listed: RoomList = {
  ok: true,
  rows: [
    { workspace_id: "ws_a", workspace_name: "Alpha", role: "member", status: "active", org_id: "org_2" },
    { workspace_id: "ws_1", workspace_name: "Billing v2", role: "owner", status: "active", org_id: "org_2" },
    { workspace_id: "ws_n", workspace_name: "Notes", role: "owner", status: "active", org_id: "org_p" },
    { workspace_id: "ws_r", workspace_name: "Recipes", role: "owner", status: "active", org_id: "org_p" },
  ],
};
type ShellOptions = { at?: ShellRoom | null; open?: boolean; rooms?: RoomList | null; menuOrgs?: MenuOrg[] | null; lastRoom?: string | null; currentOrg?: string };
const shell = ({ at = room as ShellRoom | null, open = true, rooms = listed, menuOrgs = orgs, lastRoom = null, currentOrg = account.currentOrg }: ShellOptions = {}) =>
  render(
    <AppShell account={{ ...account, currentOrg }} room={at} sidebarOpen={open} rooms={rooms} orgs={menuOrgs} lastRoom={lastRoom}>
      content
    </AppShell>,
  );

const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("null"));

beforeEach(() => {
  setUrl("/attention");
  forgetRoomList();
  forgetDeletedRoomsForTests();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

const names = (label: string) =>
  within(screen.getByRole("navigation", { name: label }))
    .getAllByRole("link")
    .map((link) => link.textContent);

describe("the Sidebar", () => {
  it("is one Sidebar for everyone: Today, then the Workroom part, then the Agents part (decision 261, the demo since 2026-11-28)", () => {
    shell({ at: null });
    const navs = screen.getAllByRole("navigation").filter((nav) => nav.getAttribute("aria-label") !== "Breadcrumb");
    expect(navs.map((nav) => within(nav).getAllByRole("link").map((link) => link.textContent))).toEqual([["Today"], ["Brief", "Decisions", "Board", "Ship", "History", "Team", "Settings"], ["Explore", "Your agents"]]);
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("href", "/attention");
    // Each part is named by its visible label.
    expect(screen.getByText("Workroom")).toHaveAttribute("id", "sidebar-part-workroom");
    expect(names("Agents")).toEqual(["Explore", "Your agents"]);
  });

  it("outside a room keeps the workroom card and a Personal room's pages, not a Your workrooms link (owner, 2026-11-29)", () => {
    shell({ at: null });
    expect(screen.getByRole("button", { name: /^Notes,\s*Switch workroom$/ })).toHaveAttribute("aria-haspopup", "menu");
    expect(screen.queryByRole("link", { name: "Your workrooms" })).toBeNull();
    const hrefs = within(screen.getByRole("navigation", { name: "Workroom" }))
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual(["/w/ws_n/overview", "/w/ws_n/decisions", "/w/ws_n/tasks", "/w/ws_n/ship", "/w/ws_n/activity", "/w/ws_n/team", "/w/ws_n/settings"]);
    // None of them is the page the person is on.
    for (const link of within(screen.getByRole("navigation", { name: "Workroom" })).getAllByRole("link")) expect(link).not.toHaveAttribute("aria-current");
  });

  it("outside a room stays on Personal whichever organization is active, so its pages don't change meaning", () => {
    for (const currentOrg of ["org_2", "org_1", "org_p"]) {
      const { unmount } = shell({ at: null, currentOrg });
      expect(screen.getByRole("button", { name: /^Notes,/ })).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^(Alpha|Billing v2),/ })).toBeNull();
      unmount();
    }
  });

  it("outside a room shows the last room the person was in when it's Personal's, and never another organization's", () => {
    const first = shell({ at: null, lastRoom: "ws_r" });
    expect(screen.getByRole("button", { name: /^Recipes,/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Board" })).toHaveAttribute("href", "/w/ws_r/tasks");
    first.unmount();
    shell({ at: null, lastRoom: "ws_1" });
    expect(screen.getByRole("button", { name: /^Notes,/ })).toBeInTheDocument();
  });

  it("prefers an active Personal room to an archived one", () => {
    shell({ at: null, rooms: { ok: true, rows: [{ workspace_id: "ws_old", workspace_name: "Archive", role: "owner", status: "archived", org_id: "org_p" }, { workspace_id: "ws_new", workspace_name: "Zeta", role: "owner", status: "active", org_id: "org_p" }] } });
    expect(screen.getByRole("button", { name: /^Zeta,/ })).toBeInTheDocument();
  });

  it("with no Personal rooms, shows the demo's empty Personal card, and Start a workroom only while acting in Personal", () => {
    const empty: RoomList = { ok: true, rows: listed.ok ? listed.rows.filter((row) => row.org_id !== "org_p") : [] };
    const first = shell({ at: null, rooms: empty, currentOrg: "org_p" });
    expect(screen.getByRole("button", { name: /^Pat Lee,\s*No workrooms yet · start one$/ })).toBeInTheDocument();
    expect(names("Workroom")).toEqual(["Start a workroom"]);
    expect(screen.getByRole("link", { name: "Start a workroom" })).toHaveAttribute("href", "/workrooms/new");
    expect(screen.queryByRole("link", { name: "Brief" })).toBeNull();
    first.unmount();
    // A room goes to the organization the person is acting in, so from another one starting here would land elsewhere.
    shell({ at: null, rooms: empty, currentOrg: "org_2" });
    expect(screen.getByRole("button", { name: /^Pat Lee,\s*No workrooms yet$/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Start a workroom" })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Workroom" })).toBeNull();
  });

  it("without the organizations or the list, names no room and offers no room's pages", () => {
    const first = shell({ at: null, menuOrgs: null });
    expect(screen.getByRole("button", { name: /^Workrooms,\s*Switch workroom$/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Brief" })).toBeNull();
    first.unmount();
    shell({ at: null, rooms: { ok: false } });
    expect(screen.getByRole("button", { name: /^Workrooms,\s*Switch workroom$/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Brief" })).toBeNull();
  });

  it("after a client navigation out of a room, whose render read no list, asks the list ⌘K shares, once", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ workspaces: listed.ok ? listed.rows : [] }), { headers: { "content-type": "application/json" } }));
    shell({ at: null, rooms: null });
    expect(screen.getByRole("button", { name: /Loading workrooms/ })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /^Notes,/ })).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/v1/workspaces")).toHaveLength(1);
    fetchMock.mockImplementation(async () => new Response("null"));
  });

  it("offers no Add an agent, Spend or Track record, which need reads or decisions the web doesn't have", () => {
    shell({ at: null });
    for (const name of ["Add an agent", "Spend", "Track record"]) expect(screen.queryByRole("link", { name })).toBeNull();
  });

  it("leaves Decisions out of the room's pages while the room has it off (issue 837)", () => {
    setUrl("/w/ws_1/tasks");
    shell({ at: { ...room, decisionsOn: false } });
    expect(names("Workroom")).toEqual(["Brief", "Board", "Ship", "History", "Team", "Settings"]);
  });

  it("tells a page part whether this room has Ship off, and doesn't re-render it when the same room is reported again", () => {
    // The page below the shell may still be hydrating when its layout reports the room: a context value that changed then
    // made React re-render the page on the client and drop what was chosen early (the a11y keyboard path "a filter ticked
    // before the page is ready", PR 935). The value is the room's ID, so a report of the same room changes nothing.
    setUrl("/w/ws_1/tasks");
    let renders = 0;
    const Probe = memo(function Probe() {
      renders += 1;
      return <p>{useShipOff("ws_1") ? "ship off here" : "ship on here"}</p>;
    });
    render(
      <AppShell account={account} room={{ ...room, shipOn: false }} sidebarOpen rooms={listed} orgs={orgs} lastRoom={null}>
        <ReportRoom {...room} shipOn={false} />
        <Probe />
      </AppShell>,
    );
    expect(screen.getByText("ship off here")).toBeInTheDocument();
    expect(renders).toBe(1);
  });

  it("leaves Ship out of the room's pages while the room has it off (issue 891)", () => {
    setUrl("/w/ws_1/tasks");
    shell({ at: { ...room, shipOn: false } });
    expect(names("Workroom")).toEqual(["Brief", "Decisions", "Board", "History", "Team", "Settings"]);
  });

  it("inside a room shows its card, the switcher, and its pages on today's routes", () => {
    setUrl("/w/ws_1/tasks");
    shell();
    expect(screen.getByRole("button", { name: /^Billing v2,\s*Switch workroom$/ })).toHaveAttribute("aria-haspopup", "menu");
    expect(names("Workroom")).toEqual(["Brief", "Decisions", "Board", "Ship", "History", "Team", "Settings"]);
    const hrefs = within(screen.getByRole("navigation", { name: "Workroom" }))
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual(["/w/ws_1/overview", "/w/ws_1/decisions", "/w/ws_1/tasks", "/w/ws_1/ship", "/w/ws_1/activity", "/w/ws_1/team", "/w/ws_1/settings"]);
    // Your workrooms is in the card's menu, and Today, still first, opens every room's Today, as its count counts.
    expect(screen.queryByRole("link", { name: "Your workrooms" })).toBeNull();
    expect(names("Today")).toEqual(["Today"]);
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("href", "/attention");
    expect(names("Agents")).toEqual(["Explore", "Your agents"]);
  });

  it("Today scoped to a room is inside it: its card, Today current, and no room page (slice 4)", () => {
    setUrl("/attention?room=ws_1");
    shell();
    expect(screen.getByRole("button", { name: /^Billing v2,\s*Switch workroom$/ })).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "Today" })).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("href", "/attention");
    expect(within(screen.getByRole("navigation", { name: "Today" })).getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "page");
    for (const link of within(screen.getByRole("navigation", { name: "Workroom" })).getAllByRole("link")) expect(link).not.toHaveAttribute("aria-current");
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(crumbs.getByText("Billing v2")).toBeInTheDocument();
    expect(crumbs.getByText("Today")).toHaveAttribute("aria-current", "page");
  });

  it("Today naming a room no read answered for stays outside any room, so the link shows nothing about it", () => {
    setUrl("/attention?room=ws_9");
    shell();
    expect(screen.queryByRole("button", { name: /^This workroom/ })).toBeNull();
    // Outside any room, the card is Personal's, as anywhere else outside one.
    expect(screen.getByRole("button", { name: /^Notes,/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/w/ws_n/settings");
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("href", "/attention");
    expect(within(screen.getByRole("navigation", { name: "Today" })).getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "page");
  });

  it("Today follows the room the Today page reports after a client navigation", () => {
    setUrl("/attention?room=ws_2");
    render(
      <AppShell account={account} room={null}>
        <ReportRoom id="ws_2" name="Launch" canManage={false} />
      </AppShell>,
    );
    expect(screen.getByRole("button", { name: /^Launch,\s*Switch workroom$/ })).toBeInTheDocument();
  });

  it("offers Settings to everyone in the room, since it's read-only for those who can't manage it", () => {
    setUrl("/w/ws_1/overview");
    shell({ at: { ...room, canManage: false } });
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/w/ws_1/settings");
  });

  it("never names another room from a read for a different room", () => {
    setUrl("/w/ws_2/team");
    shell();
    expect(screen.queryByText("Billing v2")).toBeNull();
    expect(screen.getByRole("button", { name: /^This workroom,\s*Switch workroom$/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/w/ws_2/settings");
    expect(screen.getByRole("link", { name: "Team" })).toHaveAttribute("href", "/w/ws_2/team");
  });

  it("follows the room the room's layout reports, because a client navigation keeps the shell's own render", () => {
    setUrl("/w/ws_2/team");
    render(
      <AppShell account={account} room={room}>
        <ReportRoom id="ws_2" name="Launch" canManage />
      </AppShell>,
    );
    expect(screen.getByRole("button", { name: /^Launch,\s*Switch workroom$/ })).toBeInTheDocument();
    expect(names("Workroom")).toContain("Settings");
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByText("Launch")).toBeInTheDocument();
  });

  it("forgets a reported room once its layout has gone", () => {
    setUrl("/w/ws_2/team");
    const { rerender } = render(
      <AppShell account={account}>
        <ReportRoom id="ws_2" name="Launch" canManage />
      </AppShell>,
    );
    rerender(
      <AppShell account={account}>
        {null}
      </AppShell>,
    );
    expect(screen.queryByText("Launch")).toBeNull();
  });

  it.each([
    ["/w/ws_1/tasks", "Board"],
    ["/w/ws_1/activity", "History"],
    ["/w/ws_1/collaboration", "History"],
    ["/w/ws_1/settings", "Settings"],
    ["/w/ws_1/settings?section=code", "Settings"],
  ])("at %s marks only %s as the current page", (path, current) => {
    setUrl(path);
    shell();
    const marked = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "page")
      .map((link) => link.textContent);
    expect(marked).toEqual([current]);
  });

  it.each([
    ["/attention", "Today"],
    ["/workrooms/explore", "Explore"],
    ["/agents/connect", "Your agents"],
    ["/oversight/ws_1/agt_1", "Your agents"],
  ])("at %s marks only %s as current", (path, current) => {
    setUrl(path);
    shell({ at: null });
    const marked = screen
      .getAllByRole("link")
      .filter((link) => link.getAttribute("aria-current") === "page")
      .map((link) => link.textContent);
    expect(marked).toEqual([current]);
  });

  it("counts Today from one page of the person's visible unread notifications, never getMe's inbox count (issue 888)", async () => {
    const unreadItem = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: "mention", workspace_id: "ws_1", task_id: "tsk_1", release_id: null, actor_id: "agt_1", created_at: 1, read: false, done: false, ...over });
    let page: unknown = { items: [unreadItem("ntf_1"), unreadItem("ntf_2"), unreadItem("ntf_3")], incomplete: false };
    fetchMock.mockImplementation(async (input) => (String(input).startsWith("/api/v1/notifications") ? new Response(JSON.stringify(page), { headers: { "content-type": "application/json" } }) : new Response("null")));
    const first = shell({ at: null });
    await waitFor(() => expect(within(screen.getByRole("link", { name: /^Today/ })).getByText(/^3 unread$/)).toBeInTheDocument());
    expect(within(screen.getByRole("link", { name: /^Today/ })).getByText(/^3$/)).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/v1/notifications?view=unread&limit=50&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed%2Cidea_submitted%2Cidea_accepted%2Cidea_rejected%2Cidea_duplicate%2Cidea_reopened%2Ctest_report")).toHaveLength(1);
    first.unmount();

    // A full page with more after it says so.
    page = { items: Array.from({ length: 50 }, (_, index) => unreadItem(`ntf_${index}`)), incomplete: false, next_before: 5 };
    const full = shell({ at: null });
    await waitFor(() => expect(within(screen.getByRole("link", { name: /^Today/ })).getByText(/^50 or more unread$/)).toBeInTheDocument());
    expect(within(screen.getByRole("link", { name: /^Today/ })).getByText("50+")).toBeInTheDocument();
    full.unmount();

    // Architect ruling 2026-12-12: a lower bound. 3 shown with Ideas notices Notifications leaves out (no idea ID to link to)
    // filling the page and a later page after it reads "3+", not "3".
    const idea = (index: number) => unreadItem(`ntf_idea_${index}`, { kind: "idea_submitted", task_id: null });
    page = { items: [unreadItem("ntf_1"), unreadItem("ntf_2"), unreadItem("ntf_3"), ...Array.from({ length: 47 }, (_, index) => idea(index))], incomplete: false, next_before: 5 };
    const lower = shell({ at: null });
    await waitFor(() => expect(within(screen.getByRole("link", { name: /^Today/ })).getByText(/^3 or more unread$/)).toBeInTheDocument());
    expect(within(screen.getByRole("link", { name: /^Today/ })).getByText(/^3\+$/)).toBeInTheDocument();
    expect(within(screen.getByRole("link", { name: /^Today/ })).queryByText(/^3 unread$/)).toBeNull();
    lower.unmount();

    // Only notices Notifications leaves out on the page, with a later page: hidden, with no count and no mark.
    page = { items: Array.from({ length: 50 }, (_, index) => idea(index)), incomplete: false, next_before: 5 };
    const hidden = shell({ at: null });
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/v1/notifications"))).toBe(true));
    await act(async () => undefined);
    expect(screen.getByRole("link", { name: /^Today/ }).querySelector('[data-slot="count"]')).toBeNull();
    expect(screen.queryByText(/unread$/)).toBeNull();
    hidden.unmount();
    fetchMock.mockClear();

    // Nothing unread shows nothing, and so does a read that failed or a room that didn't answer with nothing visible.
    for (const answer of [{ items: [], incomplete: false }, { items: [], incomplete: true }]) {
      page = answer;
      const { unmount } = shell({ at: null });
      await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/v1/notifications"))).toBe(true));
      await act(async () => undefined);
      expect(screen.queryByText(/unread/)).toBeNull();
      unmount();
      fetchMock.mockClear();
    }
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ error: { code: "unavailable" } }), { status: 503, headers: { "content-type": "application/json" } }));
    shell({ at: null });
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith("/api/v1/notifications"))).toBe(true));
    await act(async () => undefined);
    expect(screen.queryByText(/unread/)).toBeNull();
    fetchMock.mockImplementation(async () => new Response("null"));
  });

  it("reads Today's count again when a screen marks notifications and when the organization changes, and clears it when a read fails", async () => {
    const unreadItem = (id: string) => ({ id, kind: "review_request", workspace_id: "ws_1", task_id: "tsk_1", release_id: null, actor_id: "agt_1", created_at: 1, read: false, done: false });
    let answer = (): Response => new Response(JSON.stringify({ items: [unreadItem("ntf_1"), unreadItem("ntf_2")], incomplete: false }), { headers: { "content-type": "application/json" } });
    fetchMock.mockImplementation(async (input) => (String(input).startsWith("/api/v1/notifications") ? answer() : new Response("null")));
    const reads = () => fetchMock.mock.calls.filter(([url]) => String(url).startsWith("/api/v1/notifications")).length;
    const view = shell({ at: null });
    await waitFor(() => expect(screen.getByRole("link", { name: /^Today/ })).toHaveTextContent("2 unread"));

    answer = () => new Response(JSON.stringify({ items: [unreadItem("ntf_2")], incomplete: false }), { headers: { "content-type": "application/json" } });
    act(() => notificationsChanged());
    await waitFor(() => expect(screen.getByRole("link", { name: /^Today/ })).toHaveTextContent("1 unread"));
    expect(reads()).toBe(2);

    // Another organization renders the shell again under it, and the count is read again rather than kept.
    answer = () => new Response(JSON.stringify({ error: { code: "unavailable" } }), { status: 503, headers: { "content-type": "application/json" } });
    view.rerender(
      <AppShell account={{ ...account, currentOrg: "org_1" }} room={null} rooms={listed} orgs={orgs}>
        content
      </AppShell>,
    );
    await waitFor(() => expect(reads()).toBe(3));
    await waitFor(() => expect(screen.queryByText(/unread/)).toBeNull());
    fetchMock.mockImplementation(async () => new Response("null"));
  });

  it("collapses with ⌘B and keeps the choice in the Sidebar's cookie", async () => {
    shell({ at: null });
    const toggle = screen.getByRole("button", { name: "Collapse sidebar" });
    await userEvent.keyboard("{Meta>}b{/Meta}");
    expect(document.cookie).toContain("sidebar_state=false");
    expect(toggle).toHaveAccessibleName("Expand sidebar");
    await userEvent.click(toggle);
    expect(document.cookie).toContain("sidebar_state=true");
    expect(toggle).toHaveAccessibleName("Collapse sidebar");
  });

  it("leaves ⌘B to a field the person is typing in", async () => {
    render(
      <AppShell account={account}>
        <input aria-label="Note" />
        <div aria-label="Editor" role="textbox" contentEditable suppressContentEditableWarning />
      </AppShell>,
    );
    const toggle = screen.getByRole("button", { name: "Collapse sidebar" });
    await userEvent.click(screen.getByRole("textbox", { name: "Note" }));
    await userEvent.keyboard("{Meta>}b{/Meta}");
    expect(toggle).toHaveAccessibleName("Collapse sidebar");
    await userEvent.click(screen.getByRole("textbox", { name: "Editor" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(toggle).toHaveAccessibleName("Collapse sidebar");
  });

  it("starts collapsed when that was the last choice", () => {
    shell({ at: null, open: false });
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeInTheDocument();
  });

  it("offers a way past the navigation", () => {
    shell();
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main-content");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main-content");
  });
});

describe("the workroom switcher", () => {
  const openSwitcher = async (name: RegExp) => {
    await userEvent.click(screen.getByRole("button", { name }));
    return screen.findByRole("menu", { name: "Workrooms" });
  };
  const groupNames = (menu: HTMLElement) => within(menu).getAllByRole("group").map((group) => group.getAttribute("aria-labelledby") && document.getElementById(group.getAttribute("aria-labelledby")!)?.textContent);

  it("lists All workrooms and Start a workroom first, then rooms as the demo's menu groups them: Personal, then each organization (issue 743)", async () => {
    shell({ at: null });
    const menu = await openSwitcher(/^Notes,/);
    expect(groupNames(menu)).toEqual(["Personal", "Acme", "Beta"]);
    const items = within(menu)
      .getAllByRole("menuitem")
      .map((item) => [item.textContent, item.getAttribute("href")]);
    expect(items).toEqual([
      ["All workrooms", "/workrooms"],
      ["Start a workroom", "/workrooms/new"],
      ["NNotes, Owner", "/w/ws_n/overview"],
      ["RRecipes, Owner", "/w/ws_r/overview"],
      ["ANo workrooms yet, Switch to it to start one", "/workrooms"],
      ["AAlpha, Member", "/w/ws_a/overview"],
      ["BVBilling v2, Owner", "/w/ws_1/overview"],
    ]);
    // Outside a room no row is the current one.
    for (const item of within(menu).getAllByRole("menuitem")) expect(item).not.toHaveAttribute("aria-current");
    // The shell's own list seeded the one ⌘K shares, so opening asks nothing.
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/v1/workspaces")).toHaveLength(0);
  });

  it("lists apart, under Other organizations, a room counted under Personal that the person doesn't own, and never shows it as Personal's", async () => {
    const withShared: RoomList = { ok: true, rows: [{ workspace_id: "ws_s", workspace_name: "Aardvark", role: "member", status: "active", org_id: "org_p" }, ...(listed.ok ? listed.rows : [])] };
    shell({ at: null, rooms: withShared, lastRoom: "ws_s" });
    // Their last room, and first by name, but another organization's: the card stays on a room Personal owns.
    expect(screen.getByRole("button", { name: /^Notes,/ })).toBeInTheDocument();
    const menu = await openSwitcher(/^Notes,/);
    expect(groupNames(menu)).toEqual(["Personal", "Acme", "Beta", "Other organizations"]);
    const groups = within(menu).getAllByRole("group");
    expect(within(groups[0]).queryByText("Aardvark")).toBeNull();
    expect(within(groups[3]).getByRole("menuitem", { name: /Aardvark/ })).toHaveAttribute("href", "/w/ws_s/overview");
  });

  it("leaves out a room deleted here, from the card and the menu, even while the shell's own read still lists it (issue 792)", async () => {
    forgetDeletedRoom("ws_n");
    shell({ at: null, lastRoom: "ws_n" });
    // Notes was the last room and first by name; once deleted the card falls to the next Personal room.
    const menu = await openSwitcher(/^Recipes,/);
    expect(within(menu).queryByRole("menuitem", { name: /Notes/ })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: /Recipes/ })).toHaveAttribute("href", "/w/ws_r/overview");
    expect(within(menu).getByRole("menuitem", { name: /Billing v2/ })).toBeInTheDocument();
    expect(within(screen.getByRole("navigation", { name: "Workroom" })).getAllByRole("link")[0]).toHaveAttribute("href", "/w/ws_r/overview");
  });

  it("with only invited rooms counted under Personal, shows Personal's empty card", () => {
    shell({ at: null, rooms: { ok: true, rows: [{ workspace_id: "ws_s", workspace_name: "Shared", role: "member", status: "active", org_id: "org_p" }] }, currentOrg: "org_p" });
    expect(screen.getByRole("button", { name: /^Pat Lee,\s*No workrooms yet · start one$/ })).toBeInTheDocument();
  });

  it("asks for the list again on coming out of a room once the shell's own read is past ⌘K's minute", async () => {
    let now = 1_000_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ workspaces: [{ workspace_id: "ws_z", workspace_name: "Zebra", role: "owner", status: "active", org_id: "org_p" }] }), { headers: { "content-type": "application/json" } }));
    const view = (path: string) => (
      <AppShell account={account} room={null} rooms={listed} orgs={orgs}>
        {path}
      </AppShell>
    );
    setUrl("/agents");
    const { rerender } = render(view("/agents"));
    expect(screen.getByRole("button", { name: /^Notes,/ })).toBeInTheDocument();
    // Into a room and out again within the minute: the seed still answers, and nothing is asked.
    setUrl("/w/ws_1/tasks");
    rerender(view("/w/ws_1/tasks"));
    setUrl("/agents");
    rerender(view("/agents"));
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/v1/workspaces")).toHaveLength(0);
    // Out again after it: the layout's `rooms` is the first render's, so the list is asked again and the card follows it.
    setUrl("/w/ws_1/tasks");
    rerender(view("/w/ws_1/tasks"));
    now += 61_000;
    setUrl("/workrooms");
    rerender(view("/workrooms"));
    expect(await screen.findByRole("button", { name: /^Zebra,/ })).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/v1/workspaces")).toHaveLength(1);
    clock.mockRestore();
    fetchMock.mockImplementation(async () => new Response("null"));
  });

  it("offers to start one in an empty organization only while acting in it", async () => {
    shell({ at: null, currentOrg: "org_1" });
    const menu = await openSwitcher(/^Notes,/);
    expect(within(menu).getByRole("menuitem", { name: /No workrooms yet,\s*Start one/ })).toHaveAttribute("href", "/workrooms/new");
  });

  it("inside a room marks it, reads the list only when opened, and keeps it for the next open", async () => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ workspaces: listed.ok ? listed.rows : [] }), { headers: { "content-type": "application/json" } }));
    setUrl("/w/ws_1/tasks");
    shell({ rooms: null });
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/v1/workspaces")).toHaveLength(0);
    const menu = await openSwitcher(/^Billing v2,/);
    const current = await within(menu).findByRole("menuitem", { name: /Billing v2/ });
    expect(current).toHaveAttribute("aria-current", "page");
    // aria-current says it once; no hidden words repeat it.
    expect(current).not.toHaveTextContent("current");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: /^Billing v2,/ })).toHaveFocus());
    await openSwitcher(/^Billing v2,/);
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/v1/workspaces")).toHaveLength(1);
    fetchMock.mockImplementation(async () => new Response("null"));
  });

  it("keeps the actions out of the part that scrolls, so a long list never hides them", async () => {
    shell({ at: null });
    const menu = await openSwitcher(/^Notes,/);
    const actions = menu.querySelector('[data-slot="switcher-actions"]')!;
    const rooms = menu.querySelector('[data-slot="switcher-rooms"]')!;
    expect(rooms.className).toContain("overflow-y-auto");
    expect(menu.className).toContain("overflow-hidden");
    expect(actions.className).not.toContain("overflow");
    // Create an organization is the account menu's now (issue 839).
    expect(within(menu).queryByRole("menuitem", { name: "Create an organization" })).toBeNull();
    for (const name of ["All workrooms", "Start a workroom"]) {
      expect(actions).toContainElement(within(menu).getByRole("menuitem", { name }));
      expect(rooms).not.toContainElement(within(menu).getByRole("menuitem", { name }));
    }
    expect(rooms).toContainElement(within(menu).getByRole("menuitem", { name: /Notes/ }));
    expect(actions.compareDocumentPosition(rooms) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("moves through the actions and on into the rooms with the arrow keys", async () => {
    shell({ at: null });
    await userEvent.click(screen.getByRole("button", { name: /^Notes,/ }));
    const menu = await screen.findByRole("menu", { name: "Workrooms" });
    await userEvent.keyboard("{ArrowDown}");
    expect(within(menu).getByRole("menuitem", { name: "All workrooms" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(within(menu).getByRole("menuitem", { name: /Notes/ })).toHaveFocus();
    await userEvent.keyboard("{End}");
    expect(within(menu).getByRole("menuitem", { name: /Billing v2/ })).toHaveFocus();
    await userEvent.keyboard("{Home}");
    expect(within(menu).getByRole("menuitem", { name: "All workrooms" })).toHaveFocus();
  });

  it("says when the list couldn't be read, and still links to All workrooms", async () => {
    setUrl("/w/ws_1/tasks");
    shell({ rooms: null });
    const menu = await openSwitcher(/^Billing v2,/);
    expect(await within(menu).findByText("Your workrooms couldn't be listed just now.")).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "All workrooms" })).toHaveAttribute("href", "/workrooms");
  });

  it("shows room names as plain text", async () => {
    shell({ at: null, rooms: { ok: true, rows: [{ workspace_id: "ws_n", workspace_name: "\u202eNotes", role: "owner", status: "active", org_id: "org_p" }] } });
    expect(screen.getByRole("button", { name: /^Notes,/ })).toBeInTheDocument();
    const menu = await openSwitcher(/^Notes,/);
    expect(within(menu).getByRole("menuitem", { name: /^Notes/ }).textContent).not.toContain("\u202e");
  });

  it("remembers the room the person is in, in their own cookie, only to show it first later", () => {
    setUrl("/w/ws_1/tasks");
    shell();
    expect(document.cookie).toContain("podster-last-room=ws_1");
    document.cookie = "podster-last-room=; max-age=0; path=/";
  });

  it("at Your workrooms marks nothing in the Sidebar as current, as the demo does", () => {
    setUrl("/workrooms");
    shell({ at: null });
    expect(screen.getAllByRole("link").filter((link) => link.getAttribute("aria-current") === "page")).toEqual([]);
  });
});

describe("the agent shortcuts (issue 893)", () => {
  const agent = (id: string, over: Record<string, unknown> = {}) => ({ id, org_id: "org_2", name: `Agent ${id}`, description: null, created_at: 1, revoked_at: null, archived_at: null, ...over });
  const directory = (agents: unknown[]) => {
    fetchMock.mockImplementation(async (input) => (input === "/api/agents" ? new Response(JSON.stringify({ agents, truncated: false }), { headers: { "content-type": "application/json" } }) : new Response("null")));
  };
  const shortcutNames = () =>
    within(screen.getByRole("list", { name: "Agent shortcuts" }))
      .getAllByRole("link")
      .map((link) => link.textContent);

  it("lists up to five of the acting organization's agents under Your agents, in Your agents' order, each to its profile", async () => {
    directory([agent("agt_1"), agent("agt_x", { org_id: "org_1" }), agent("agt_2"), agent("agt_3"), agent("agt_4"), agent("agt_5"), agent("agt_6")]);
    shell({ at: null });
    await waitFor(() => expect(shortcutNames()).toEqual(["Agent agt_1", "Agent agt_2", "Agent agt_3", "Agent agt_4", "Agent agt_5"]));
    expect(names("Agents")).toEqual(["Explore", "Your agents", "Agent agt_1", "Agent agt_2", "Agent agt_3", "Agent agt_4", "Agent agt_5"]);
    expect(screen.getByRole("link", { name: "Agent agt_1" })).toHaveAttribute("href", "/profiles/agents/agt_1");
    // Indented under Your agents, inside its item.
    expect(screen.getByRole("link", { name: "Your agents" }).closest("li")).toContainElement(screen.getByRole("list", { name: "Agent shortcuts" }));
    expect(fetchMock.mock.calls.filter(([url]) => url === "/api/agents")).toHaveLength(1);
  });

  it("leaves out archived and revoked agents, and shows just the two links when none is left", async () => {
    directory([agent("agt_off", { revoked_at: 5 }), agent("agt_hid", { revoked_at: 4, archived_at: 6 }), agent("agt_ok")]);
    const first = shell({ at: null });
    await waitFor(() => expect(shortcutNames()).toEqual(["Agent agt_ok"]));
    first.unmount();
    directory([agent("agt_off", { revoked_at: 5 }), agent("agt_hid", { archived_at: 6 })]);
    shell({ at: null });
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === "/api/agents")).toBe(true));
    await act(async () => undefined);
    expect(screen.queryByRole("list", { name: "Agent shortcuts" })).toBeNull();
    expect(names("Agents")).toEqual(["Explore", "Your agents"]);
  });

  it("shows just the two links when the directory can't be read", async () => {
    fetchMock.mockImplementation(async (input) => (input === "/api/agents" ? new Response(JSON.stringify({ error: { code: "unavailable" } }), { status: 503, headers: { "content-type": "application/json" } }) : new Response("null")));
    shell({ at: null });
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === "/api/agents")).toBe(true));
    await act(async () => undefined);
    expect(names("Agents")).toEqual(["Explore", "Your agents"]);
  });

  it("follows an organization switch, and never shows the old organization's agents meanwhile", async () => {
    directory([agent("agt_2"), agent("agt_1", { org_id: "org_1" })]);
    const view = shell({ at: null });
    await waitFor(() => expect(shortcutNames()).toEqual(["Agent agt_2"]));
    let answer: (value: Response) => void = () => undefined;
    fetchMock.mockImplementation((input) => (input === "/api/agents" ? new Promise<Response>((resolve) => (answer = resolve)) : Promise.resolve(new Response("null"))));
    view.rerender(
      <AppShell account={{ ...account, currentOrg: "org_1" }} room={null} rooms={listed} orgs={orgs}>
        content
      </AppShell>,
    );
    expect(screen.queryByRole("link", { name: "Agent agt_2" })).toBeNull();
    await act(async () => answer(new Response(JSON.stringify({ agents: [agent("agt_2"), agent("agt_1", { org_id: "org_1" })], truncated: false }), { headers: { "content-type": "application/json" } })));
    await waitFor(() => expect(shortcutNames()).toEqual(["Agent agt_1"]));
  });

  it("marks a shortcut current on its agent's profile, and Your agents only on the list", async () => {
    directory([agent("agt_1"), agent("agt_2")]);
    setUrl("/profiles/agents/agt_1");
    const first = shell({ at: null });
    await waitFor(() => expect(screen.getByRole("link", { name: "Agent agt_1" })).toHaveAttribute("aria-current", "page"));
    expect(screen.getByRole("link", { name: "Agent agt_2" })).not.toHaveAttribute("aria-current");
    expect(screen.getByRole("link", { name: "Your agents" })).not.toHaveAttribute("aria-current");
    first.unmount();
    setUrl("/agents");
    shell({ at: null });
    await waitFor(() => expect(screen.getByRole("link", { name: "Agent agt_1" })).toBeInTheDocument());
    expect(screen.getByRole("link", { name: "Your agents" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Agent agt_1" })).not.toHaveAttribute("aria-current");
  });

  it("shows an agent's name as plain text", async () => {
    directory([agent("agt_1", { name: "<b>Bold</b>\u202e Agent" })]);
    shell({ at: null });
    const link = await screen.findByRole("link", { name: "<b>Bold</b> Agent" });
    expect(link.querySelector("b")).toBeNull();
  });
});

describe("the top bar", () => {
  it("names the room and the page, the room's name as plain text", () => {
    setUrl("/w/ws_1/tasks");
    shell({ at: { ...room, name: "‮Billing v2" } });
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" })).getAllByRole("listitem");
    expect(crumbs.map((crumb) => crumb.textContent?.replace("/", ""))).toEqual(["Billing v2", "Board"]);
    expect(within(crumbs[1]).getByText("Board")).toHaveAttribute("aria-current", "page");
  });

  it("links back to the page a sub-page belongs to", () => {
    setUrl("/w/ws_1/collaboration");
    shell();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "History" })).toHaveAttribute("href", "/w/ws_1/activity");
  });

  it("calls the inbox Today", () => {
    shell({ at: null });
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByText("Today")).toHaveAttribute("aria-current", "page");
  });
});

describe("the account menu", () => {
  const openMenu = async () => {
    await userEvent.click(screen.getByRole("button", { name: /^Account menu:/ }));
    return screen.findByRole("dialog", { name: "Account" });
  };

  it("sits at the bottom left, after the navigation", () => {
    shell();
    const button = within(screen.getByTestId("sidebar-footer")).getByRole("button", { name: /^Account menu:/ });
    expect(button).toHaveAccessibleName(/Pat Lee/);
    expect(screen.getByRole("navigation", { name: "Today" }).compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("opens to the right of its button, level with its bottom, at the demo's width", async () => {
    shell();
    const menu = await openMenu();
    expect(menu).toHaveAttribute("data-side", "right");
    expect(menu).toHaveAttribute("data-align", "end");
    expect(menu.className).toContain("w-[min(268px,calc(100vw-32px))]");
    expect(menu.className).not.toContain("380px");
  });

  it("still opens to the right with the sidebar collapsed to icons", async () => {
    shell({ open: false });
    const menu = await openMenu();
    expect(menu).toHaveAttribute("data-side", "right");
    expect(menu).toHaveAttribute("data-align", "end");
  });

  it("opens above its button on a phone, where the sidebar is a sheet", () => {
    expect(accountMenuPlacement(true)).toEqual({ side: "top", align: "start", sideOffset: 6 });
    expect(accountMenuPlacement(false)).toEqual({ side: "right", align: "end", sideOffset: 16 });
  });

  it("has what the spec lists, in order, with no separate Organization item and no billing (issue 839)", async () => {
    shell();
    const menu = await openMenu();
    const items = [...menu.querySelectorAll("a, button")].map((item) => item.textContent?.trim());
    expect(items).toEqual(["Personal", "Acme", "BetaCurrent", "Create an organization", "Account", "Notifications", "Connect your chat", "Keyboard shortcuts", "Sign out"]);
    expect(within(menu).queryByRole("link", { name: "Organization" })).toBeNull();
    expect(within(menu).queryByText("Billing")).toBeNull();
    expect(within(menu).getByRole("link", { name: "Connect your chat" })).toHaveAttribute("href", "/account/connect");
  });

  it("marks the organization the person is working in, and links it to its own page (issue 839)", async () => {
    shell();
    const menu = await openMenu();
    const current = within(menu).getByRole("link", { name: /Beta/ });
    expect(current).toHaveAttribute("aria-current", "true");
    expect(current).toHaveAttribute("href", "/organization");
    expect(within(menu).getByRole("button", { name: /Acme/ })).not.toHaveAttribute("aria-current");
  });

  it("calls the person's own organization Personal in Working in, first, and each team by its real name (issue 743)", async () => {
    shell();
    const menu = await openMenu();
    const scopes = [...within(menu).getByRole("group", { name: "Working in" }).querySelectorAll("a, button")].map((item) => item.textContent);
    expect(scopes).toEqual(["Personal", "Acme", "BetaCurrent", "Create an organization"]);
    expect(within(menu).queryByRole("button", { name: /Pat Lee/ })).toBeNull();
  });

  it("names Personal on its button while working there, and the team's real name otherwise", () => {
    const { unmount } = shell({ currentOrg: "org_p" });
    expect(screen.getByRole("button", { name: /^Account menu:/ })).toHaveTextContent("Personal");
    unmount();
    shell({ currentOrg: "org_1" });
    expect(screen.getByRole("button", { name: /^Account menu:/ })).toHaveTextContent("Acme");
  });

  it("switching organization only sets a selector, and opens that organization's own page under it (issue 839)", async () => {
    setUrl("/w/ws_1/tasks");
    shell();
    const before = routerCalls.refresh;
    const menu = await openMenu();
    await userEvent.click(within(menu).getByRole("button", { name: /Acme/ }));
    expect(document.cookie).toContain("podster-org=org_1");
    expect(routerCalls.refresh).toBe(before + 1);
    expect(currentUrl()).toBe("/organization");
    expect(screen.queryByRole("dialog", { name: "Account" })).toBeNull();
    document.cookie = "podster-org=; max-age=0; path=/";
  });

  it("switches from Personal to a team, and back to Personal, each time opening the one switched to", async () => {
    const first = shell({ currentOrg: "org_p" });
    let menu = await openMenu();
    expect(within(menu).getByRole("link", { name: /Personal/ })).toHaveAttribute("aria-current", "true");
    await userEvent.click(within(menu).getByRole("button", { name: /Beta/ }));
    expect(document.cookie).toContain("podster-org=org_2");
    expect(currentUrl()).toBe("/organization");
    first.unmount();
    setUrl("/workrooms");
    shell({ currentOrg: "org_2" });
    menu = await openMenu();
    await userEvent.click(within(menu).getByRole("button", { name: /Personal/ }));
    expect(document.cookie).toContain("podster-org=org_p");
    expect(currentUrl()).toBe("/organization");
    document.cookie = "podster-org=; max-age=0; path=/";
  });

  it("offers Working in and Create an organization to someone with only Personal, in the same flow as before", async () => {
    shell({ currentOrg: "org_p", menuOrgs: orgs.filter((org) => org.personal) });
    const menu = await openMenu();
    expect(within(menu).getByRole("link", { name: /Personal/ })).toHaveAttribute("href", "/organization");
    expect(within(menu).getByRole("link", { name: "Create an organization" })).toHaveAttribute("href", "/organizations/new");
  });

  it("reaches Working in with the keyboard, and Create an organization closes the menu", async () => {
    shell();
    await openMenu();
    const menu = screen.getByRole("dialog", { name: "Account" });
    const create = within(menu).getByRole("link", { name: "Create an organization" });
    for (let step = 0; step < 10 && document.activeElement !== create; step++) await userEvent.tab();
    expect(create).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { name: "Account" })).toBeNull();
  });

  it("Esc closes it and gives focus back to its button", async () => {
    shell();
    await openMenu();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Account" })).toBeNull();
    expect(screen.getByRole("button", { name: /^Account menu:/ })).toHaveFocus();
  });

  it("signing out forgets an invitation kept in this tab", async () => {
    sessionStorage.setItem("podster-org-invitation", "oin_1.secret");
    shell();
    const menu = await openMenu();
    await userEvent.click(within(menu).getByRole("button", { name: "Sign out" }));
    expect(sessionStorage.getItem("podster-org-invitation")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/sign-out", expect.objectContaining({ method: "POST" }));
  });

  it("opens the shortcuts list", async () => {
    shell();
    const menu = await openMenu();
    await userEvent.click(within(menu).getByRole("button", { name: "Keyboard shortcuts" }));
    expect(await screen.findByRole("dialog", { name: "Keyboard shortcuts" })).toBeInTheDocument();
    // Closed, so Radix's focus scope doesn't outlive the test.
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: /^Account menu:/ })).toHaveFocus());
  });
});

describe("the footer and the ? list", () => {
  it("has a small footer on every page", () => {
    shell({ at: null });
    expect(screen.getByRole("contentinfo")).toHaveTextContent(`© ${new Date().getFullYear()} Open Network LLC`);
    expect(within(screen.getByRole("contentinfo")).getByRole("button", { name: "Keyboard shortcuts" })).toBeInTheDocument();
  });

  it("? opens the shortcuts list, Esc closes it, and focus comes back", async () => {
    shell({ at: null });
    const button = screen.getByRole("button", { name: "Jump to anything" });
    button.focus();
    await userEvent.keyboard("?");
    const dialog = await screen.findByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(dialog).getByText("Jump to anything")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    // Radix gives focus back on the next task.
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("? while typing is just a question mark", async () => {
    render(
      <AppShell account={account}>
        <input aria-label="Note" />
      </AppShell>,
    );
    await userEvent.click(screen.getByRole("textbox", { name: "Note" }));
    await userEvent.keyboard("?");
    expect(screen.queryByRole("dialog", { name: "Keyboard shortcuts" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Note" })).toHaveValue("?");
  });

  it("lists only keys that work today", () => {
    shell({ at: null });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "?" }));
    });
    const dialog = screen.getByRole("dialog", { name: "Keyboard shortcuts" });
    expect(within(dialog).queryByText(/review panel|next thing/i)).toBeNull();
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
  });
});

describe("the stale organization", () => {
  it("drops a selected organization the person is no longer in, so room reads work again", () => {
    document.cookie = "podster-org=org_gone; path=/";
    const before = routerCalls.refresh;
    render(
      <AppShell account={account} staleOrg>
        content
      </AppShell>,
    );
    expect(document.cookie).not.toContain("podster-org=org_gone");
    expect(routerCalls.refresh).toBe(before + 1);
  });
});
