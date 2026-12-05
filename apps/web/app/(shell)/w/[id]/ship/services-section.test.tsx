import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setUrl } from "@/test/next-navigation";
import { ServicesSection } from "./services-section";
import { appServicesOf, appServicesRead, bindingProblem, databaseWord, explainServiceRefusal, SERVICES_HIDDEN, SERVICES_MEMBER, SERVICES_OFF, type AppServices } from "./services-model";

// Ship · Infrastructure's databases (issue 892, slice 4; decision 279; apps/demo `infraTab()` within MANAGED-SERVICES.md
// section 9): binding names and states only, never a database's name or ID. The owner and admins change them; people in
// the room read them; the room answers everyone else nothing.

const ORDERS = `svc_${"a1".repeat(16)}`;
const SESSIONS = `svc_${"b2".repeat(16)}`;
const raw = (over: Record<string, unknown> = {}) => ({
  version: 4,
  services: [
    { id: ORDERS, binding: "ORDERS", kind: "d1", state: "connected", added_by: "per_owner", added_at: Date.UTC(2026, 11, 2), updated_at: 1, preview: { state: "made", failure: null }, production: { state: "made", failure: null } },
    { id: SESSIONS, binding: "SESSIONS", kind: "d1", state: "disconnected", added_by: "per_admin", added_at: Date.UTC(2026, 10, 30), updated_at: 1, preview: { state: "none", failure: null }, production: { state: "failed", failure: "service_quota_exceeded" } },
  ],
  deletions: [],
  limits: { databases_per_app: 3, store_counted: true, changes_per_day: 20 },
  ...over,
});
const services = (over: Record<string, unknown> = {}) => appServicesOf(raw(over)) as AppServices;

const sent: { method: string; url: string; body: unknown }[] = [];
let reply: { status: number; body: unknown };
beforeEach(() => {
  setUrl("/w/ws_1/ship?section=infrastructure");
  sent.length = 0;
  reply = { status: 200, body: raw() };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});
afterEach(() => vi.unstubAllGlobals());

const show = (manages: boolean, opts: { archived?: boolean; read?: Parameters<typeof ServicesSection>[0]["read"] } = {}) =>
  render(<ServicesSection roomId="ws_1" read={opts.read ?? { kind: "read", services: services() }} manages={manages} archived={opts.archived ?? false} addedBy={{ per_owner: "you" }} />);

describe("the databases section", () => {
  it("lists each database by binding name with its state and where each environment's database stands, never an ID", () => {
    show(false);
    const table = screen.getByRole("table", { name: "Databases" });
    const [, orders, sessions] = within(table).getAllByRole("row");
    expect(orders).toHaveTextContent(/ORDERS.*Connected.*Ready.*Ready.*Added by you, Dec 2/);
    expect(sessions).toHaveTextContent(/SESSIONS.*Disconnected · data kept.*Failed · over the limit.*Not made yet.*Added Nov 30/);
    expect(table.textContent).not.toMatch(/svc_|per_/);
  });

  it("is read-only for a member: no add, rename, disconnect, reconnect or delete", () => {
    show(false);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText(SERVICES_MEMBER)).toBeInTheDocument();
  });

  it("says so when the deployment has no databases, the viewer may not see them, or the read failed", () => {
    const { unmount } = show(true, { read: { kind: "off" } });
    expect(screen.getByText(SERVICES_OFF)).toBeInTheDocument();
    unmount();
    const hidden = show(true, { read: { kind: "hidden" } });
    expect(screen.getByText(SERVICES_HIDDEN)).toBeInTheDocument();
    hidden.unmount();
    show(true, { read: { kind: "failed" } });
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("adds a database by its binding name with the version read, refusing a reserved or taken name before anything is sent", async () => {
    const user = userEvent.setup();
    const one = { ...raw(), services: [raw().services[0]] };
    render(<ServicesSection roomId="ws_1" read={{ kind: "read", services: appServicesOf(one)! }} manages archived={false} addedBy={{}} />);
    await user.click(screen.getByRole("button", { name: "Add a database" }));
    const form = screen.getByRole("form", { name: "Add a database" });
    const input = within(form).getByLabelText("Binding name");
    await user.type(input, "store");
    await user.click(within(form).getByRole("button", { name: "Add database" }));
    expect(await within(form).findByText(/STORE is the app's own store/)).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "orders");
    expect(await within(form).findByText(/already has a database called ORDERS/)).toBeInTheDocument();
    expect(sent).toEqual([]);
    await user.clear(input);
    await user.type(input, "payments");
    reply = { status: 200, body: { ...one, version: 5, services: [...one.services, { ...raw().services[0], id: `svc_${"c3".repeat(16)}`, binding: "PAYMENTS", preview: { state: "none", failure: null }, production: { state: "none", failure: null } }] } };
    await user.click(within(form).getByRole("button", { name: "Add database" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/app-services", body: { binding: "PAYMENTS", kind: "d1", expected_version: 4 } });
    expect(await screen.findByText(/^Added\. No database is made until a release or preview needs one\./)).toBeInTheDocument();
    expect(screen.getByRole("table", { name: "Databases" })).toHaveTextContent("PAYMENTS");
  });

  it("offers no Add at the app's limit, its store counted", () => {
    show(true);
    expect(screen.getByRole("button", { name: "Add a database" })).toBeDisabled();
  });

  it("disconnects after confirming, reconnects and renames, each by its binding name with the version read", async () => {
    const user = userEvent.setup();
    show(true);
    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Disconnect ORDERS?");
    expect(dialog).toHaveTextContent(/Its databases and data are kept, still count toward the app's 3, and you can reconnect it/);
    await user.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/app-services/ORDERS/disconnect", body: { expected_version: 4 } });
    await user.click(screen.getByRole("button", { name: "Reconnect SESSIONS" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/app-services/SESSIONS/reconnect", body: { expected_version: 4 } });
    await user.click(screen.getByRole("button", { name: "Rename ORDERS" }));
    const form = screen.getByRole("form", { name: "Rename ORDERS" });
    const input = within(form).getByLabelText("New binding name");
    await user.clear(input);
    await user.type(input, "SESSIONS");
    await user.click(within(form).getByRole("button", { name: "Rename" }));
    expect(await within(form).findByText(/already has a database called SESSIONS/)).toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "SHOP_ORDERS");
    await user.click(within(form).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(sent).toHaveLength(3));
    expect(sent[2]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/app-services/ORDERS/rename", body: { binding: "SHOP_ORDERS", expected_version: 4 } });
  });

  it("deletes only once the binding name is typed exactly, sending it as confirm, and explains a database still in use", async () => {
    const user = userEvent.setup();
    show(true);
    await user.click(screen.getByRole("button", { name: "Delete ORDERS" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Delete ORDERS and its data?");
    expect(dialog).toHaveTextContent(/Podster can't bring them back/);
    const submit = within(dialog).getByRole("button", { name: "Delete database" });
    expect(submit).toBeDisabled();
    await user.type(within(dialog).getByLabelText(/Type ORDERS to confirm/), "orders");
    expect(submit).toBeDisabled();
    await user.clear(within(dialog).getByLabelText(/Type ORDERS to confirm/));
    await user.type(within(dialog).getByLabelText(/Type ORDERS to confirm/), "ORDERS");
    reply = { status: 409, body: { error: { code: "service_still_bound" } } };
    await user.click(submit);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ method: "POST", url: "/api/v1/workspaces/ws_1/app-services/ORDERS/delete", body: { confirm: "ORDERS", expected_version: 4 } });
    expect(await screen.findByText(/A release or preview still uses this database\. Disconnect it, release without it, then delete it\. Nothing changed\./)).toBeInTheDocument();
  });

  it("sends one change at a time: a double click sends once, and every control waits for the answer (the review of PR 1018, item 2)", async () => {
    const user = userEvent.setup();
    let answer!: () => void;
    const held = new Promise<void>((resolve) => { answer = resolve; });
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      sent.push({ method: init.method ?? "GET", url, body: init.body ? JSON.parse(String(init.body)) : null });
      await held;
      return new Response(JSON.stringify(raw()), { status: 200 });
    });
    show(true);
    await user.dblClick(screen.getByRole("button", { name: "Reconnect SESSIONS" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    for (const name of ["Reconnect SESSIONS", "Rename ORDERS", "Disconnect", "Delete ORDERS", "Delete SESSIONS", "Add a database"]) expect(screen.getByRole("button", { name })).toBeDisabled();
    answer();
    await waitFor(() => expect(screen.getByRole("button", { name: "Rename ORDERS" })).toBeEnabled());
    expect(sent).toHaveLength(1);
  });

  it("offers only Delete in an archived room, which only takes away, and counts databases being deleted", () => {
    show(true, { archived: true, read: { kind: "read", services: services({ deletions: [{ service_id: ORDERS, environment: "production", state: "deleting", cause: "owner_deleted", owed_at: 1, deleted_at: null }, { service_id: ORDERS, environment: "preview", state: "deleted", cause: "owner_deleted", owed_at: 1, deleted_at: 2 }] }) } });
    expect(screen.queryByRole("button", { name: /Rename|Disconnect|Reconnect|Add a database/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Delete / })).toHaveLength(2);
    expect(screen.getByText("1 database of a deleted service is being deleted.")).toBeInTheDocument();
  });
});

describe("the databases model", () => {
  it("reads a missing route as off, a refusal as hidden, and anything odd as a failed read", () => {
    expect(appServicesRead({ ok: false, status: 404, code: "not_found" })).toEqual({ kind: "off" });
    expect(appServicesRead({ ok: false, status: 403, code: "not_allowed" })).toEqual({ kind: "hidden" });
    expect(appServicesRead({ ok: false, status: 503, code: "x" })).toEqual({ kind: "failed" });
    expect(appServicesRead({ ok: true, data: { ...raw(), services: [{ ...raw().services[0], binding: "orders" }] } })).toEqual({ kind: "failed" });
    expect(appServicesRead({ ok: true, data: { ...raw(), services: [{ ...raw().services[0], production: { state: "failed", failure: null } }] } })).toEqual({ kind: "failed" });
    expect(appServicesRead({ ok: true, data: raw() })).toMatchObject({ kind: "read", services: { version: 4, limit: 3 } });
  });

  it("words each database state as the demo does, and each refusal as changing nothing", () => {
    expect(databaseWord({ state: "none", failure: null })).toBe("Not made yet");
    expect(databaseWord({ state: "creating", failure: null })).toBe("Being made");
    expect(databaseWord({ state: "made", failure: null })).toBe("Ready");
    expect(databaseWord({ state: "failed", failure: "service_create_failed" })).toBe("Failed · Cloudflare refused it");
    expect(bindingProblem("PODSTER_X")).toMatch(/keeps this name/);
    expect(bindingProblem("ORDERS")).toBeNull();
    for (const code of ["service_limit", "service_rate_limited", "service_name_taken", "ship_off", "service_still_bound", "workspace_archived"]) expect(explainServiceRefusal(code, 409)).toMatch(/Nothing changed\./);
  });
});
