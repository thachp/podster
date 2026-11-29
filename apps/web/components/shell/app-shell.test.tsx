import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls, setUrl } from "@/test/next-navigation";
import { accountMenuPlacement } from "./account-menu";
import { AppShell, type ShellRoom } from "./app-shell";
import { forgetRoomList } from "./command-palette";
import { ReportRoom } from "./shell-room";

const account = { name: "Pat Lee", email: "pat@example.test", organizations: [{ id: "org_1", name: "Acme" }, { id: "org_2", name: "Beta" }], currentOrg: "org_2" };
const room: ShellRoom = { id: "ws_1", name: "Billing v2", canManage: true };
const shell = ({ unread = 0, at = room as ShellRoom | null, open = true }: { unread?: number | null; at?: ShellRoom | null; open?: boolean } = {}) =>
  render(
    <AppShell unread={unread} account={account} room={at} sidebarOpen={open}>
      content
    </AppShell>,
  );

const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response("null"));

beforeEach(() => {
  setUrl("/attention");
  forgetRoomList();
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
    expect(navs.map((nav) => within(nav).getAllByRole("link").map((link) => link.textContent))).toEqual([["Today"], ["Your workrooms"], ["Your agents", "Explore"]]);
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("href", "/attention");
    // Each part is named by its visible label.
    expect(screen.getByText("Workroom")).toHaveAttribute("id", "sidebar-part-workroom");
    expect(names("Agents")).toEqual(["Your agents", "Explore"]);
  });

  it("outside a room, the Workroom part is Your workrooms, with no card and no room pages", () => {
    shell({ at: null });
    expect(names("Workroom")).toEqual(["Your workrooms"]);
    expect(screen.queryByRole("link", { name: /Switch workroom/ })).toBeNull();
    expect(screen.queryByRole("link", { name: "Brief" })).toBeNull();
  });

  it("offers no start action, Spend or Track record, which need reads or decisions the web doesn't have", () => {
    shell({ at: null });
    for (const name of ["Start a workroom", "Add an agent", "Spend", "Track record"]) expect(screen.queryByRole("link", { name })).toBeNull();
  });

  it("inside a room shows its card, linking to Your workrooms, and its pages on today's routes", () => {
    setUrl("/w/ws_1/tasks");
    shell();
    expect(screen.getByRole("link", { name: /^Billing v2,\s*Switch workroom$/ })).toHaveAttribute("href", "/workrooms");
    expect(names("Workroom")).toEqual(["Brief", "Board", "Ship", "History", "Team", "Rules"]);
    const hrefs = within(screen.getByRole("navigation", { name: "Workroom" }))
      .getAllByRole("link")
      .map((link) => link.getAttribute("href"));
    expect(hrefs).toEqual(["/w/ws_1/overview", "/w/ws_1/tasks", "/w/ws_1/ship", "/w/ws_1/activity", "/w/ws_1/team", "/w/ws_1/settings"]);
    // The card stands in for Your workrooms, and Today, still first, opens every room's Today, as its count counts.
    expect(screen.queryByRole("link", { name: "Your workrooms" })).toBeNull();
    expect(names("Today")).toEqual(["Today"]);
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("href", "/attention");
    expect(names("Agents")).toEqual(["Your agents", "Explore"]);
  });

  it("Today scoped to a room is inside it: its card, Today current, and no room page (slice 4)", () => {
    setUrl("/attention?room=ws_1");
    shell();
    expect(screen.getByRole("link", { name: /^Billing v2,\s*Switch workroom$/ })).toBeInTheDocument();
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
    expect(screen.queryByRole("link", { name: /Switch workroom/ })).toBeNull();
    expect(names("Workroom")).toEqual(["Your workrooms"]);
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("href", "/attention");
    expect(within(screen.getByRole("navigation", { name: "Today" })).getByRole("link", { name: "Today" })).toHaveAttribute("aria-current", "page");
  });

  it("Today follows the room the Today page reports after a client navigation", () => {
    setUrl("/attention?room=ws_2");
    render(
      <AppShell unread={0} account={account} room={null}>
        <ReportRoom id="ws_2" name="Launch" canManage={false} />
      </AppShell>,
    );
    expect(screen.getByRole("link", { name: /^Launch,\s*Switch workroom$/ })).toBeInTheDocument();
  });

  it("offers Rules to everyone in the room, since it's read-only for those who can't manage it", () => {
    setUrl("/w/ws_1/overview");
    shell({ at: { ...room, canManage: false } });
    expect(screen.getByRole("link", { name: "Rules" })).toHaveAttribute("href", "/w/ws_1/settings");
  });

  it("never names another room from a read for a different room", () => {
    setUrl("/w/ws_2/team");
    shell();
    expect(screen.queryByText("Billing v2")).toBeNull();
    expect(screen.getByRole("link", { name: /^This workroom,\s*Switch workroom$/ })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Rules" })).toHaveAttribute("href", "/w/ws_2/settings");
    expect(screen.getByRole("link", { name: "Team" })).toHaveAttribute("href", "/w/ws_2/team");
  });

  it("follows the room the room's layout reports, because a client navigation keeps the shell's own render", () => {
    setUrl("/w/ws_2/team");
    render(
      <AppShell unread={0} account={account} room={room}>
        <ReportRoom id="ws_2" name="Launch" canManage />
      </AppShell>,
    );
    expect(screen.getByRole("link", { name: /^Launch,\s*Switch workroom$/ })).toBeInTheDocument();
    expect(names("Workroom")).toContain("Rules");
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByText("Launch")).toBeInTheDocument();
  });

  it("forgets a reported room once its layout has gone", () => {
    setUrl("/w/ws_2/team");
    const { rerender } = render(
      <AppShell unread={0} account={account}>
        <ReportRoom id="ws_2" name="Launch" canManage />
      </AppShell>,
    );
    rerender(
      <AppShell unread={0} account={account}>
        {null}
      </AppShell>,
    );
    expect(screen.queryByText("Launch")).toBeNull();
  });

  it.each([
    ["/w/ws_1/tasks", "Board"],
    ["/w/ws_1/activity", "History"],
    ["/w/ws_1/collaboration", "History"],
    ["/w/ws_1/artifacts", "Brief"],
    ["/w/ws_1/settings", "Rules"],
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
    ["/workrooms", "Your workrooms"],
    ["/workrooms/new", "Your workrooms"],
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

  it("shows Today's count only when it knows one, and only when something is unread", () => {
    const { unmount } = shell({ unread: 3, at: null });
    expect(screen.getByRole("link", { name: /^Today/ })).toHaveTextContent("3 unread");
    unmount();
    const second = shell({ unread: 0, at: null });
    expect(screen.queryByText(/unread/)).toBeNull();
    second.unmount();
    shell({ unread: null, at: null });
    expect(screen.queryByText(/unread/)).toBeNull();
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
      <AppShell unread={0} account={account}>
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

describe("the top bar", () => {
  it("names the room and the page, the room's name as plain text", () => {
    setUrl("/w/ws_1/tasks");
    shell({ at: { ...room, name: "‮Billing v2" } });
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" })).getAllByRole("listitem");
    expect(crumbs.map((crumb) => crumb.textContent?.replace("/", ""))).toEqual(["Billing v2", "Board"]);
    expect(within(crumbs[1]).getByText("Board")).toHaveAttribute("aria-current", "page");
  });

  it("links back to the page a sub-page belongs to", () => {
    setUrl("/w/ws_1/artifacts");
    shell();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", { name: "Brief" })).toHaveAttribute("href", "/w/ws_1/overview");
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

  it("has what the spec lists, in order, and no billing", async () => {
    shell();
    const menu = await openMenu();
    const items = [...menu.querySelectorAll("a, button")]
      .map((item) => item.textContent?.trim())
      .filter((text) => text !== "Acme" && text !== "BetaCurrent");
    expect(items).toEqual(["Account", "Organization", "Notifications", "Connect your chat", "Keyboard shortcuts", "Sign out"]);
    expect(within(menu).queryByText("Billing")).toBeNull();
    expect(within(menu).getByRole("link", { name: "Connect your chat" })).toHaveAttribute("href", "/settings/connect");
  });

  it("marks the organization the person is working in", async () => {
    shell();
    const menu = await openMenu();
    expect(within(menu).getByRole("button", { name: /Beta/ })).toHaveAttribute("aria-pressed", "true");
    expect(within(menu).getByRole("button", { name: /Acme/ })).toHaveAttribute("aria-pressed", "false");
  });

  it("switching organization only sets a selector, and reads again", async () => {
    shell();
    const before = routerCalls.refresh;
    const menu = await openMenu();
    await userEvent.click(within(menu).getByRole("button", { name: /Acme/ }));
    expect(document.cookie).toContain("podster-org=org_1");
    expect(routerCalls.refresh).toBe(before + 1);
    document.cookie = "podster-org=; max-age=0; path=/";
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
    expect(screen.getByRole("contentinfo")).toHaveTextContent("© 2026 Podster");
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
      <AppShell unread={0} account={account}>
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
      <AppShell unread={0} account={account} staleOrg>
        content
      </AppShell>,
    );
    expect(document.cookie).not.toContain("podster-org=org_gone");
    expect(routerCalls.refresh).toBe(before + 1);
  });
});
