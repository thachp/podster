import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isForwardable } from "@/lib/gateway/forward";
import { forgetRoomList, readRooms, seedRoomList } from "@/components/shell/room-list";
import { currentUrl, landRefreshes, routerCalls, setUrl } from "@/test/next-navigation";
import { DeleteOrganization, ORG_DELETED_NOTICE, type DeleteOrganizationProps } from "./delete-organization";

const props: DeleteOrganizationProps = {
  org: { id: "org_a", name: "Acme Studio" },
  personalOrg: "org_personal",
  people: ["Sam", "Riya"],
  agents: ["Coding Agent"],
  roomNames: { ws_1: "Billing", ws_2: "Bakery preorders" },
};

const sent: { method: string; url: string; body: unknown; key: string | null }[] = [];
let reply: { status: number; body: unknown };
let release: (() => void) | null = null;

beforeEach(() => {
  setUrl("/organization?org=org_a");
  sent.length = 0;
  reply = { status: 200, body: { status: "deleted" } };
  release = null;
  document.cookie = "podster-org=org_a; path=/";
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null, key: new Headers(init.headers).get("idempotency-key") });
    if (release === null && reply.status === 0) await new Promise<void>((resolve) => (release = resolve));
    return new Response(JSON.stringify(reply.body), { status: reply.status || 200 });
  });
});

async function openDialog() {
  const user = userEvent.setup();
  render(<DeleteOrganization {...props} />);
  await user.click(screen.getByRole("button", { name: "Delete organization…" }));
  return { user, dialog: await screen.findByRole("alertdialog") };
}

describe("deleting an organization", () => {
  it("says what goes, in the owner's words, without offering to move workrooms", async () => {
    const { dialog } = await openDialog();
    expect(screen.getByText(/Its workrooms must be deleted first\./)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/or move/i);
    expect(dialog).toHaveTextContent("Sam and Riya");
    expect(dialog).toHaveTextContent("disconnected everywhere, including other organizations' workrooms: Coding Agent");
    expect(dialog).toHaveTextContent(ORG_DELETED_NOTICE);
    expect(ORG_DELETED_NOTICE).toBe("Your organization is deleted now, and nothing can act for it. Podster's operators can restore it for 7 days. After that its details are erased, though Cloudflare keeps a backup of its records for up to 30 more days.");
  });

  it("sends nothing until the shown name is typed exactly, then sends the stored name", async () => {
    const { user, dialog } = await openDialog();
    const submit = within(dialog).getByRole("button", { name: "Delete organization" });
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByRole("textbox"), "acme studio");
    expect(submit).toBeDisabled();
    await user.clear(within(dialog).getByRole("textbox"));
    await user.type(within(dialog).getByRole("textbox"), "Acme Studio");
    expect(sent).toEqual([]);
    await user.click(submit);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ method: "POST", url: "/api/orgs/org_a/delete", body: { confirm_name: "Acme Studio" } });
    expect(sent[0].key).toBeTruthy();
    // This host's /api forwards only what it lists, so the dialog's request has to be one of them (issue 742).
    expect(isForwardable(new URL(sent[0].url, "https://app.test").pathname)).toBe(true);
  });

  it("compares against the name as shown, and sends it as stored", async () => {
    const user = userEvent.setup();
    render(<DeleteOrganization {...props} org={{ id: "org_a", name: "Acme​ Studio" }} />);
    await user.click(screen.getByRole("button", { name: "Delete organization…" }));
    const dialog = await screen.findByRole("alertdialog");
    await user.type(within(dialog).getByRole("textbox"), "Acme Studio");
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    await waitFor(() => expect(sent[0]?.body).toEqual({ confirm_name: "Acme​ Studio" }));
  });

  it("is nothing optimistic: it waits for the server, then moves the person to Personal", async () => {
    reply = { status: 0, body: { status: "deleted" } };
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByRole("textbox"), "Acme Studio");
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "Working…" })).toBeDisabled());
    expect(currentUrl()).toContain("org=org_a");
    expect(document.cookie).toContain("podster-org=org_a");
    release!();
    await waitFor(() => expect(currentUrl()).toContain("/organization?deleted=1"));
    expect(document.cookie).toContain("podster-org=org_personal");
    expect(routerCalls.refresh).toBeGreaterThan(0);
    // The refresh isn't dropped by a navigation, so the shell renders again without the organization (issue 792).
    landRefreshes();
    expect(routerCalls.refreshed).toBe(1);
  });

  it("moves to Personal when the selected organization's cookie isn't valid encoding, rather than failing after the delete", async () => {
    document.cookie = "podster-org=%E0%A4%A; path=/";
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByRole("textbox"), "Acme Studio");
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    await waitFor(() => expect(currentUrl()).toContain("/organization?deleted=1"));
    expect(document.cookie).toContain("podster-org=org_personal");
  });

  it("reads the Sidebar's rooms again after the delete, and keeps another organization the person chose (issue 792)", async () => {
    document.cookie = "podster-org=org_b; path=/";
    seedRoomList([{ workspace_id: "ws_old", workspace_name: "Old" }]);
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByRole("textbox"), "Acme Studio");
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    await waitFor(() => expect(currentUrl()).toContain("/organization?deleted=1"));
    expect(document.cookie).toContain("podster-org=org_b");
    expect(document.cookie).not.toContain("org_personal");
    // The kept list was forgotten, so the next open asks the server.
    reply = { status: 200, body: { workspaces: [] } };
    expect(await readRooms()).toEqual({ ok: true, rows: [] });
    expect(sent.at(-1)).toMatchObject({ method: "GET", url: "/api/v1/workspaces" });
    forgetRoomList();
  });

  it("names the workrooms still here and deletes nothing", async () => {
    reply = { status: 409, body: { error: { code: "organization_has_workrooms" }, workspace_ids: ["ws_1", "ws_2", "ws_hidden"] } };
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByRole("textbox"), "Acme Studio");
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("3 workrooms are still here");
    expect(status).toHaveTextContent("Delete Billing and Bakery preorders, and 1 you aren't in, first. Then you can delete Acme Studio.");
    expect(status.textContent).not.toMatch(/move/i);
    expect(currentUrl()).toContain("org=org_a");
    expect(document.cookie).toContain("podster-org=org_a");
    await user.click(within(status).getByRole("button", { name: "OK" }));
    expect(screen.getByRole("button", { name: "Delete organization…" })).toBeInTheDocument();
  });

  it.each([
    ["name_mismatch", 409, "isn't the organization's name exactly"],
    ["not_allowed", 403, "Only the person who created this organization, or its only admin"],
    ["organization_deleting", 409, "already under way"],
  ])("says why %s stopped it, and keeps the dialog", async (code, status, text) => {
    reply = { status, body: { error: { code } } };
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByRole("textbox"), "Acme Studio");
    await user.click(within(dialog).getByRole("button", { name: "Delete organization" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(text);
    expect(currentUrl()).toContain("org=org_a");
    expect(document.cookie).toContain("podster-org=org_a");
    expect(routerCalls.refresh).toBe(0);
  });
});
