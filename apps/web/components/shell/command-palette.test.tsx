import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useMemo } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { currentUrl, setUrl } from "@/test/next-navigation";

const clientQuery = vi.fn();
const clientCommand = vi.fn();
// The Sidebar reads on its own: Today's count reads notifications (issue 888) and the agent shortcuts read the directory
// (issue 893). Those reads aren't ⌘K's, so they're answered apart.
vi.mock("@/lib/gateway/client", () => ({
  clientQuery: (path: string, ...rest: unknown[]) => (path.startsWith("/api/v1/notifications") || path === "/api/agents" ? Promise.resolve({ ok: false, status: 503, code: "unavailable" }) : clientQuery(path, ...rest)),
  clientCommand: (...args: unknown[]) => clientCommand(...args),
}));

const { AppShell } = await import("./app-shell");
const { forgetRoomList, rank } = await import("./command-palette");
const { taskTargets, useJumpTargets } = await import("./jump-targets");

const account = { name: "Pat Lee", email: "pat@example.test", organizations: [], currentOrg: null };
const rooms = { workspaces: [{ workspace_id: "ws_1", workspace_name: "Billing v2", status: "active" }, { workspace_id: "ws_2", workspace_name: "Launch‮ site", status: "archived" }] };
const tasks = [
  { id: "tsk_1", title: "Fix the invoice total", status: "submitted", reviewer: "per_me" },
  { id: "tsk_2", title: "Fix the footer", status: "submitted", reviewer: "per_other" },
  { id: "tsk_3", title: "Add <b>bold</b> titles", status: "open", reviewer: "per_me" },
];

/** A Board that has read its tasks and hands them to ⌘K, as the real one does. */
function Board() {
  useJumpTargets("tasks:ws_1", useMemo(() => taskTargets("ws_1", tasks, "per_me"), []));
  return <p>Board</p>;
}

const fetchMock = vi.fn(async () => new Response("null"));

beforeEach(() => {
  forgetRoomList();
  clientQuery.mockReset();
  clientCommand.mockReset();
  clientQuery.mockResolvedValue({ ok: true, data: rooms });
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  setUrl("/w/ws_1/tasks");
});

const shell = (shipOn = true) =>
  render(
    <AppShell account={account} room={{ id: "ws_1", name: "Billing v2", canManage: true, shipOn }}>
      <Board />
    </AppShell>,
  );

const openPalette = async () => {
  await userEvent.keyboard("{Meta>}k{/Meta}");
  return screen.findByRole("dialog", { name: "Jump to anything" });
};
const options = (dialog: HTMLElement) => within(dialog).getAllByRole("option").map((option) => option.textContent);

describe("⌘K", () => {
  it("opens from the top bar's button too", async () => {
    shell();
    await userEvent.click(screen.getByRole("button", { name: "Jump to anything" }));
    expect(await screen.findByRole("dialog", { name: "Jump to anything" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Jump to" })).toHaveFocus();
  });

  it("finds a workroom by its name and opens it with Enter", async () => {
    setUrl("/attention");
    shell();
    const dialog = await openPalette();
    await userEvent.keyboard("billing");
    await waitFor(() => expect(options(dialog)[0]).toContain("Billing v2"));
    await userEvent.keyboard("{Enter}");
    expect(currentUrl()).toBe("/w/ws_1/overview");
    expect(screen.queryByRole("dialog", { name: "Jump to anything" })).toBeNull();
  });

  it("moves with ↑ and ↓, and says which option is active", async () => {
    shell();
    const dialog = await openPalette();
    const input = screen.getByRole("combobox", { name: "Jump to" });
    const first = within(dialog).getAllByRole("option")[0];
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", first.id);
    await userEvent.keyboard("{ArrowDown}");
    const second = within(dialog).getAllByRole("option")[1];
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(input).toHaveAttribute("aria-activedescendant", second.id);
    await userEvent.keyboard("{ArrowUp}{ArrowUp}");
    expect(within(dialog).getAllByRole("option").at(-1)).toHaveAttribute("aria-selected", "true");
  });

  it("Esc closes it and gives focus back", async () => {
    shell();
    const button = screen.getByRole("button", { name: "Jump to anything" });
    button.focus();
    await openPalette();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Jump to anything" })).toBeNull();
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("offers the current room's pages, and its tasks from what the Board already read", async () => {
    shell();
    const dialog = await openPalette();
    await userEvent.keyboard("invoice");
    expect(options(dialog)).toEqual(["Fix the invoice totalTask"]);
    await userEvent.keyboard("{Enter}");
    expect(currentUrl()).toBe("/w/ws_1/tasks?task=tsk_1");
  });

  it("reads only the room list, once for the session, and never a task", async () => {
    shell();
    await openPalette();
    await userEvent.keyboard("{Escape}");
    await openPalette();
    expect(clientQuery).toHaveBeenCalledTimes(1);
    expect(clientQuery).toHaveBeenCalledWith("/api/v1/workspaces");
  });

  it("asks for the room list again after a minute, so a room the person left doesn't stay listed", async () => {
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    shell();
    await openPalette();
    await userEvent.keyboard("{Escape}");
    now.mockReturnValue(1_000_000 + 59_000);
    await openPalette();
    await userEvent.keyboard("{Escape}");
    expect(clientQuery).toHaveBeenCalledTimes(1);
    clientQuery.mockResolvedValue({ ok: true, data: { workspaces: [rooms.workspaces[1]] } });
    now.mockReturnValue(1_000_000 + 61_000);
    const dialog = await openPalette();
    await waitFor(() => expect(clientQuery).toHaveBeenCalledTimes(2));
    await userEvent.keyboard("billing");
    await waitFor(() => expect(within(dialog).queryAllByRole("option").some((option) => option.textContent?.includes("Billing v2Workroom"))).toBe(false));
    now.mockRestore();
  });

  it("forgets the room list when the person switches organization", async () => {
    render(
      <AppShell account={{ ...account, organizations: [{ id: "org_1", name: "Acme", personal: false }, { id: "org_2", name: "Beta", personal: false }], currentOrg: "org_1" }}>
        <Board />
      </AppShell>,
    );
    await openPalette();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: /^Account menu:/ }));
    await userEvent.click(within(await screen.findByRole("dialog", { name: "Account" })).getByRole("button", { name: /Beta/ }));
    await openPalette();
    await waitFor(() => expect(clientQuery).toHaveBeenCalledTimes(2));
    document.cookie = "podster-org=; max-age=0; path=/";
  });

  it("asks again next time if the room list couldn't be read, and says so", async () => {
    clientQuery.mockResolvedValueOnce({ ok: false, status: 503, code: "unavailable" });
    shell();
    const dialog = await openPalette();
    expect(await within(dialog).findByText(/couldn't be listed/)).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await openPalette();
    await waitFor(() => expect(clientQuery).toHaveBeenCalledTimes(2));
  });

  it("'approve' only links to the review of a task this viewer reviews, and never approves", async () => {
    shell();
    const dialog = await openPalette();
    await userEvent.keyboard("approve");
    const approve = within(dialog).getAllByRole("option").filter((option) => option.textContent?.startsWith("Approve:"));
    expect(approve.map((option) => option.textContent)).toEqual(["Approve: Fix the invoice totalOpens the review"]);
    await userEvent.keyboard("{Enter}");
    expect(currentUrl()).toBe("/w/ws_1/tasks?task=tsk_1");
    expect(clientCommand).not.toHaveBeenCalled();
    for (const [, init] of fetchMock.mock.calls as unknown as [string, RequestInit | undefined][]) expect(init?.method ?? "GET").toBe("GET");
  });

  it("'release' opens Ship, where the release is confirmed", async () => {
    shell();
    const dialog = await openPalette();
    await userEvent.keyboard("release");
    expect(options(dialog)[0]).toBe("Release to customersOpens Ship");
    await userEvent.keyboard("{Enter}");
    expect(currentUrl()).toBe("/w/ws_1/ship");
    expect(clientCommand).not.toHaveBeenCalled();
  });

  it("has no 'release' and no Ship page while the room has Ship off (issue 891)", async () => {
    shell(false);
    const dialog = await openPalette();
    await userEvent.keyboard("release");
    const shown = () => within(dialog).queryAllByRole("option").map((option) => option.textContent ?? "");
    expect(shown().some((option) => option.startsWith("Release to customers"))).toBe(false);
    await userEvent.clear(within(dialog).getByRole("combobox"));
    await userEvent.keyboard("ship");
    expect(shown().some((option) => option.startsWith("Ship"))).toBe(false);
  });

  it("shows titles and room names as plain text", async () => {
    shell();
    const dialog = await openPalette();
    await userEvent.keyboard("bold");
    expect(within(dialog).queryByRole("option", { name: /bold/ })?.querySelector("b")).toBeFalsy();
    expect(options(dialog)[0]).toContain("Add <b>bold</b> titles");
    await userEvent.clear(screen.getByRole("combobox", { name: "Jump to" }));
    await userEvent.keyboard("launch");
    await waitFor(() => expect(options(dialog)[0]).toBe("Launch siteWorkroom, archived"));
  });

  it("opens this room's Today, which the Sidebar's Today, opening every room's, doesn't (slice 4)", async () => {
    shell();
    const dialog = await openPalette();
    await userEvent.keyboard("today in");
    expect(options(dialog)).toEqual(["Today in this workroomPage"]);
    await userEvent.keyboard("{Enter}");
    expect(currentUrl()).toBe("/attention?room=ws_1");
  });

  it("offers Settings and its Rules and Code and releases to everyone in the room, and finds visibility on Brief and Settings", async () => {
    render(
      <AppShell account={account} room={{ id: "ws_1", name: "Billing v2", canManage: false }}>
        <Board />
      </AppShell>,
    );
    const dialog = await openPalette();
    await userEvent.keyboard("rules");
    expect(within(dialog).queryAllByRole("option").some((option) => option.textContent?.startsWith("Rules"))).toBe(true);
    await userEvent.clear(screen.getByRole("combobox", { name: "Jump to" }));
    await userEvent.keyboard("code and");
    expect(within(dialog).queryAllByRole("option").some((option) => option.textContent?.startsWith("Code and releases"))).toBe(true);
    await userEvent.clear(screen.getByRole("combobox", { name: "Jump to" }));
    await userEvent.keyboard("visibility");
    expect(within(dialog).queryAllByRole("option").map((option) => option.textContent?.split(/(?=Page)/)[0])).toEqual(["Brief", "Settings"]);
  });

  it("forgets a page's tasks once the page has gone", async () => {
    const { rerender } = shell();
    rerender(
      <AppShell account={account} room={{ id: "ws_1", name: "Billing v2", canManage: true }}>
        <p>Elsewhere</p>
      </AppShell>,
    );
    const dialog = await openPalette();
    await userEvent.keyboard("invoice");
    expect(within(dialog).queryAllByRole("option")).toEqual([]);
    expect(within(dialog).getByText("Nothing matches.")).toBeInTheDocument();
  });
});

describe("rank", () => {
  const items = [
    { id: "1", label: "Team", kind: "Page", href: "/a" },
    { id: "2", label: "My team notes", kind: "Task", href: "/b" },
    { id: "3", label: "Brief", kind: "Page", href: "/c", keywords: "team goal" },
  ];
  it("puts a name that starts with the query first, then one that contains it, then a keyword", () => {
    expect(rank(items, "team").map((item) => item.id)).toEqual(["1", "2", "3"]);
  });
  it("is case-insensitive and ignores spaces around the query", () => {
    expect(rank(items, "  BRIEF ").map((item) => item.id)).toEqual(["3"]);
  });
});
