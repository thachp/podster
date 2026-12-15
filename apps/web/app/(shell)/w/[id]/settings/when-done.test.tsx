import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetDeletedRoomsForTests, forgetRoomList, readRooms, seedRoomList } from "@/components/shell/room-list";
import { currentUrl, landRefreshes, routerCalls, setUrl } from "@/test/next-navigation";
import { WhenDone } from "./when-done";

type Sent = { method: string; url: string; body: unknown; key: string | null };
const sent: Sent[] = [];
let replies: (() => Response)[];

const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status });
const lost = () => {
  throw new TypeError("fetch failed");
};

beforeEach(() => {
  setUrl("/w/ws_1/settings");
  forgetRoomList();
  forgetDeletedRoomsForTests();
  document.cookie = "podster-last-room=; path=/; max-age=0";
  sent.length = 0;
  replies = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null, key: new Headers(init.headers).get("idempotency-key") });
    return (replies.shift() ?? json(200, {}))();
  });
});

afterEach(() => vi.unstubAllGlobals());

const show = (archived = false) => render(<WhenDone base="/api/v1/workspaces/ws_1" room="Launch room" archived={archived} policyVersion={7} />);

describe("archiving from Settings' General", () => {
  it("asks first, names the room and says what happens to a live app", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Archive workroom" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Archive “Launch room”?");
    expect(dialog).toHaveTextContent("archiving takes it down");
    expect(sent).toHaveLength(0);
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(sent).toHaveLength(0);
  });

  it("sends the version it read through the gateway, and changes nothing until the refresh", async () => {
    show();
    await userEvent.click(screen.getByRole("button", { name: "Archive workroom" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    expect(await screen.findByText("Archived. Everything stays readable.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/archive", body: { policy_version: 7 }, key: expect.any(String) }]);
    expect(routerCalls.refresh).toBe(1);
    // Nothing optimistic: the button stays until the server's state comes back on the refresh.
    expect(screen.getByRole("button", { name: "Archive workroom" })).toBeInTheDocument();
  });

  it("shows the server's refusal, and refreshes nothing", async () => {
    replies = [json(403, { error: { code: "forbidden" } })];
    show();
    await userEvent.click(screen.getByRole("button", { name: "Archive workroom" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(routerCalls.refresh).toBe(0);
  });

  it("repeats the same attempt after a lost answer", async () => {
    replies = [lost, json(200, {})];
    show();
    await userEvent.click(screen.getByRole("button", { name: "Archive workroom" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive" }));
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Archived. Everything stays readable.")).toBeInTheDocument();
    expect(sent).toHaveLength(2);
    expect(sent[1].key).toBe(sent[0].key);
  });
});

describe("unarchiving from Settings' General", () => {
  it("says it's archived and brings it back with one click, as the demo does", async () => {
    show(true);
    expect(screen.getByText("Archived.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Archive workroom" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Unarchive" }));
    expect(await screen.findByText("Unarchived. Work can start again.")).toBeInTheDocument();
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/unarchive", body: { policy_version: 7 }, key: expect.any(String) }]);
    expect(routerCalls.refresh).toBe(1);
  });
});

describe("deleting from Settings' General (decision 276)", () => {
  const owned = (name = "Launch room") => render(<WhenDone base="/api/v1/workspaces/ws_1" room={name} name={name} archived={false} policyVersion={7} isOwner />);
  const open = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Delete workroom…" }));
    return screen.findByRole("alertdialog");
  };

  it("is offered to the owner alone, archived or not", () => {
    const { unmount } = owned();
    expect(screen.getByRole("button", { name: "Delete workroom…" })).toBeInTheDocument();
    unmount();
    const archived = render(<WhenDone base="/api/v1/workspaces/ws_1" room="Launch room" name="Launch room" archived policyVersion={7} isOwner />);
    expect(screen.getByRole("button", { name: "Delete workroom…" })).toBeInTheDocument();
    archived.unmount();
    show();
    expect(screen.queryByRole("button", { name: "Delete workroom…" })).not.toBeInTheDocument();
  });

  it("names the room, says what goes and the approved words, and sends nothing until the exact name is typed", async () => {
    owned();
    const dialog = await open();
    expect(within(dialog).getByRole("heading")).toHaveTextContent("Delete “Launch room”?");
    expect(dialog).toHaveTextContent("Your workroom is deleted now, and nothing can read it. Podster's operators can restore it for 7 days. After that its contents are erased, though Cloudflare keeps a backup of the room's records for up to 30 more days; its files are gone for good.");
    expect(dialog).not.toHaveTextContent("recoverable copy");
    expect(dialog).toHaveTextContent("live app and preview");
    expect(dialog).toHaveTextContent("Approved work stays on contributors' track records");
    expect(dialog).toHaveTextContent("A restore brings it back archived");
    const confirm = within(dialog).getByRole("button", { name: "Delete workroom" });
    const field = within(dialog).getByRole("textbox", { name: /Type Launch room to confirm/ });
    expect(confirm).toBeDisabled();
    for (const wrong of ["launch room", "Launch room ", "Launch"]) {
      await userEvent.clear(field);
      await userEvent.type(field, wrong);
      expect(confirm, wrong).toBeDisabled();
    }
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(sent).toHaveLength(0);
  });

  it("sends the name and version through the gateway, waits for the answer, then goes to Your workrooms", async () => {
    owned();
    const dialog = await open();
    await userEvent.type(within(dialog).getByRole("textbox"), "Launch room");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete workroom" }));
    await waitFor(() => expect(currentUrl()).toBe("/workrooms"));
    expect(sent).toEqual([{ method: "POST", url: "/api/v1/workspaces/ws_1/delete", body: { policy_version: 7, confirm_name: "Launch room" }, key: expect.any(String) }]);
    // The address changes in place and the shell renders again, so the Sidebar's render is new (issue 792): a push would
    // keep the shell, and vinext skips a refresh asked for while a push is scheduled.
    expect(routerCalls.push).toBe(0);
    landRefreshes();
    // One refresh: the command's own is skipped, since the delete renders the shell again itself.
    expect(routerCalls.refresh).toBe(1);
    expect(routerCalls.refreshed).toBe(1);
  });

  it("drops the deleted room from the Sidebar's list and the last-room cookie at once, keeping every other room (issue 792)", async () => {
    seedRoomList([
      { workspace_id: "ws_1", workspace_name: "Launch room" },
      { workspace_id: "ws_2", workspace_name: "Notes" },
    ]);
    document.cookie = "podster-last-room=ws_1; path=/";
    owned();
    const dialog = await open();
    await userEvent.type(within(dialog).getByRole("textbox"), "Launch room");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete workroom" }));
    await waitFor(() => expect(currentUrl()).toBe("/workrooms"));
    expect(document.cookie).not.toContain("podster-last-room=ws_1");
    // The listing may still have it for a while; it stays out anyway.
    replies = [json(200, { workspaces: [{ workspace_id: "ws_1", workspace_name: "Launch room" }, { workspace_id: "ws_2", workspace_name: "Notes" }] })];
    expect(await readRooms()).toEqual({ ok: true, rows: [{ workspace_id: "ws_2", workspace_name: "Notes" }] });
  });

  it("keeps a last-room cookie that names another room", async () => {
    document.cookie = "podster-last-room=ws_2; path=/";
    owned();
    const dialog = await open();
    await userEvent.type(within(dialog).getByRole("textbox"), "Launch room");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete workroom" }));
    await waitFor(() => expect(currentUrl()).toBe("/workrooms"));
    expect(document.cookie).toContain("podster-last-room=ws_2");
  });

  it("takes the name as it's shown, and sends the name as stored", async () => {
    const stored = "Launch\u200b room ";
    render(<WhenDone base="/api/v1/workspaces/ws_1" room="Launch room" name={stored} archived={false} policyVersion={7} isOwner />);
    const dialog = await open();
    await userEvent.type(within(dialog).getByRole("textbox", { name: /Type Launch room to confirm/ }), "Launch room");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete workroom" }));
    await waitFor(() => expect(currentUrl()).toBe("/workrooms"));
    expect(sent[0].body).toEqual({ policy_version: 7, confirm_name: stored });
  });

  it("shows the server's refusal, and stays on the room", async () => {
    replies = [json(409, { error: { code: "workspace_suspended" } })];
    owned();
    const dialog = await open();
    await userEvent.type(within(dialog).getByRole("textbox"), "Launch room");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete workroom" }));
    seedRoomList([{ workspace_id: "ws_1", workspace_name: "Launch room" }]);
    expect(await screen.findByRole("alert")).toHaveTextContent("suspended by moderation");
    // A refused delete changes no navigation: the room stays listed.
    expect(await readRooms()).toEqual({ ok: true, rows: [{ workspace_id: "ws_1", workspace_name: "Launch room" }] });
    expect(routerCalls.push).toBe(0);
    expect(routerCalls.refresh).toBe(0);
    expect(currentUrl()).toBe("/w/ws_1/settings");
  });

  it("words payments_open in the demo's paid-task sentence when the page's idea-rewards read shows no hold (Ruling 111)", async () => {
    replies = [json(409, { error: { code: "payments_open" } })];
    owned();
    const dialog = await open();
    await userEvent.type(within(dialog).getByRole("textbox"), "Launch room");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete workroom" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Paid task payments here haven't settled yet, so this workroom can't be deleted until they do. Podster's operators can help.");
    expect(routerCalls.push).toBe(0);
  });

  it("words payments_open in the demo's idea-reward sentence when that read shows a hold (Ruling 111)", async () => {
    replies = [json(409, { error: { code: "payments_open" } })];
    render(<WhenDone base="/api/v1/workspaces/ws_1" room="Launch room" name="Launch room" archived={false} policyVersion={7} isOwner ideaHold={{ why: "a round of idea rewards is open", ownerCanClose: true }} />);
    const dialog = await open();
    await userEvent.type(within(dialog).getByRole("textbox"), "Launch room");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete workroom" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Idea reward payments here haven't settled yet, so this workroom can't be deleted until they do: a round of idea rewards is open. The owner can close the round from Rewards; Podster's operators then confirm any promised rewards.",
    );
    // No read of its own: the only request is the delete.
    expect(sent.map((request) => request.url)).toEqual(["/api/v1/workspaces/ws_1/delete"]);
  });

  it("repeats the same attempt after a lost answer", async () => {
    replies = [lost, json(200, { status: "deleted" })];
    owned();
    const dialog = await open();
    await userEvent.type(within(dialog).getByRole("textbox"), "Launch room");
    await userEvent.click(within(dialog).getByRole("button", { name: "Delete workroom" }));
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    await waitFor(() => expect(currentUrl()).toBe("/workrooms"));
    expect(sent).toHaveLength(2);
    expect(sent[1].key).toBe(sent[0].key);
  });
});

describe("the compact When it's done rows (issue 789)", () => {
  const rows = () => [...document.querySelectorAll('[data-slot="when-done-row"]')] as HTMLElement[];

  it("gives archive and delete a row each, with its words beside its own button, under one heading", () => {
    render(<WhenDone base="/api/v1/workspaces/ws_1" room="Launch room" archived={false} policyVersion={7} isOwner />);
    expect(screen.getByRole("heading", { name: "When it's done" })).toBeInTheDocument();
    expect(rows()).toHaveLength(2);
    expect(within(rows()[0]!).getByRole("button", { name: "Archive workroom" })).toHaveAccessibleDescription("Finished, or taking a break? Archiving stops new work and keeps everything.");
    expect(within(rows()[1]!).getByRole("button", { name: "Delete workroom…" })).toBeInTheDocument();
    expect(within(rows()[1]!).queryByRole("button", { name: "Archive workroom" })).toBeNull();
  });

  it("shows an admin who isn't the owner only the archive row, and an archived room only Unarchive", () => {
    const admin = render(<WhenDone base="/api/v1/workspaces/ws_1" room="Launch room" archived={false} policyVersion={7} />);
    expect(rows()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Delete workroom…" })).toBeNull();
    admin.unmount();
    render(<WhenDone base="/api/v1/workspaces/ws_1" room="Launch room" archived policyVersion={7} isOwner />);
    expect(within(rows()[0]!).getByRole("button", { name: "Unarchive" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Archive workroom" })).toBeNull();
    expect(screen.getByRole("button", { name: "Delete workroom…" })).toBeInTheDocument();
  });

  it("still asks before deleting, and Escape closes the confirmation with focus back on its button", async () => {
    render(<WhenDone base="/api/v1/workspaces/ws_1" room="Launch room" archived={false} policyVersion={7} isOwner />);
    const remove = screen.getByRole("button", { name: "Delete workroom…" });
    await userEvent.click(remove);
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Delete “Launch room”?");
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await waitFor(() => expect(remove).toHaveFocus());
    expect(sent).toHaveLength(0);
  });
});
