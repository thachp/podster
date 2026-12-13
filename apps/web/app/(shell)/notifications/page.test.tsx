import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routerCalls } from "@/test/next-navigation";
import type { NotificationItem, NotificationPage } from "./notifications-model";

// Issue 790: the person's own notifications, apart from Today and a workroom's History.

const state = vi.hoisted(() => ({ page: null as unknown, pages: {} as Record<string, unknown>, asked: [] as string[], command: vi.fn() }));
vi.mock("@/lib/gateway/server", () => ({
  getIdentity: async () => ({ ok: true, data: { id: "per_me", org_id: "org_a", orgs: ["org_a"], admin_orgs: [], inbox_unread: 0 } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [] } }),
  getRoomList: async () => ({ ok: true, data: { workspaces: [{ workspace_id: "ws_1", workspace_name: "Customer order tracker", role: "member" }] } }),
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    if (path.startsWith("/api/v1/notifications")) return state.pages[path] ?? state.page;
    if (path === "/api/agents") return { ok: true, data: { agents: [{ id: "agt_coder", name: "Coding Agent" }] } };
    return { ok: false, status: 404, code: "not_found" };
  },
}));
vi.mock("@/lib/gateway/client", () => ({ clientCommand: (...args: unknown[]) => state.command(...args) }));

const { default: Notifications, metadata } = await import("./page");
const model = await import("./notifications-model");

const item = (over: Partial<NotificationItem>): NotificationItem => ({ id: "ntf_1", kind: "review_request", workspace_id: "ws_1", task_id: "tsk_1", release_id: null, actor_id: "agt_coder", created_at: 1_790_000_000_000, read: false, done: false, ...over });
const page = (items: NotificationItem[], extra: Partial<NotificationPage> = {}) => ({ ok: true, data: { items, incomplete: false, ...extra } });

beforeEach(() => {
  state.asked = [];
  state.pages = {};
  state.command.mockReset();
  routerCalls.refresh = 0;
});

describe("Notifications", () => {
  it("lists review requests, mentions and approvals, each linking to its work, with no title it wasn't sent", async () => {
    state.page = page([item({}), item({ id: "ntf_2", kind: "mention", read: true }), item({ id: "ntf_3", kind: "approval", task_id: null, release_id: "rel_1", actor_id: "per_other" })]);
    render(await Notifications({ searchParams: Promise.resolve({}) }));
    expect(metadata.title).toBe("Notifications · Podster");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Notifications");
    expect(state.asked).toContain("/api/v1/notifications?limit=20&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed");
    const rows = within(screen.getByRole("region", { name: "Notifications" })).getAllByRole("listitem");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["Unread: Ready for you to check", "Coding Agent mentioned you", "Unread: A release waits for your approval"]);
    expect(within(rows[0]).getByRole("link", { name: "Review it" })).toHaveAttribute("href", "/w/ws_1/tasks/tsk_1");
    expect(within(rows[1]).getByRole("link", { name: "Open the task" })).toHaveAttribute("href", "/w/ws_1/tasks/tsk_1");
    expect(within(rows[2]).getByRole("link", { name: "Open Ship" })).toHaveAttribute("href", "/w/ws_1/ship");
    expect(rows[0]).toHaveTextContent("Customer order tracker");
    // Today is linked, not repeated.
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("href", "/attention");
  });

  it("marks one item done through the API and shows the server's answer, never the task's", async () => {
    state.page = page([item({})]);
    state.command.mockResolvedValue({ ok: true, data: { items: [{ id: "ntf_1", read: true, done: true }] } });
    render(await Notifications({ searchParams: Promise.resolve({}) }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(routerCalls.refresh).toBe(1));
    expect(state.command).toHaveBeenCalledTimes(1);
    expect(state.command.mock.calls[0]).toEqual(["/api/v1/notifications/mark", { ids: ["ntf_1"], done: true }]);
    fireEvent.click(screen.getByRole("button", { name: "Mark read" }));
    await waitFor(() => expect(state.command).toHaveBeenCalledTimes(2));
    expect(state.command.mock.calls[1]).toEqual(["/api/v1/notifications/mark", { ids: ["ntf_1"], read: true }]);
  });

  it("says when a mark didn't save, and refreshes nothing", async () => {
    state.page = page([item({})]);
    state.command.mockResolvedValue({ ok: false, status: 500, code: "internal_error" });
    render(await Notifications({ searchParams: Promise.resolve({}) }));
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That didn't save. Nothing changed.");
    expect(routerCalls.refresh).toBe(0);
  });

  it("reaches older items and the Done view, and says when a room didn't answer", async () => {
    state.page = page([item({ done: true, read: true })], { next_before: 41, incomplete: true });
    // The next read, which a short page with a cursor makes, finds the rest are hidden and the cursor goes on.
    state.pages["/api/v1/notifications?limit=20&view=done&before=41&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed"] = page([], { next_before: 41 });
    render(await Notifications({ searchParams: Promise.resolve({ view: "done", before: "60" }) }));
    expect(state.asked).toContain("/api/v1/notifications?limit=20&view=done&before=60&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed");
    expect(screen.getByRole("link", { name: "Older" })).toHaveAttribute("href", "/notifications?view=done&before=41");
    expect(screen.getByRole("link", { name: "Done" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByText(/didn.t answer/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Not done" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Mark/ })).toBeNull();
  });

  it("reads on while a page comes back short with a cursor, up to its limit, and offers the rest as Older", async () => {
    state.pages = {
      "/api/v1/notifications?limit=20&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed": page([], { next_before: 90 }),
      "/api/v1/notifications?limit=20&before=90&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed": page([item({ id: "ntf_a" })], { next_before: 70 }),
      "/api/v1/notifications?limit=20&before=70&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed": page([item({ id: "ntf_b", kind: "mention" })], { next_before: 50, incomplete: true }),
    };
    state.page = page([item({ id: "ntf_never" })]);
    render(await Notifications({ searchParams: Promise.resolve({}) }));
    expect(state.asked.filter((p) => p.startsWith("/api/v1/notifications"))).toEqual(["/api/v1/notifications?limit=20&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed", "/api/v1/notifications?limit=20&before=90&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed", "/api/v1/notifications?limit=20&before=70&kinds=mention%2Creview_request%2Capproval%2Cwork_log_review%2Cpayment_fund%2Cpayment_release%2Cpayment_failed"]);
    expect(within(screen.getByRole("region", { name: "Notifications" })).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "Older" })).toHaveAttribute("href", "/notifications?before=50");
    expect(screen.getByText(/didn.t answer/)).toBeInTheDocument();
  });

  it("says what belongs here when there's nothing, and fails visibly when it can't read", async () => {
    state.page = page([]);
    const { unmount } = render(await Notifications({ searchParams: Promise.resolve({}) }));
    expect(screen.getByText(/Mentions, review requests and approvals show here/)).toBeInTheDocument();
    unmount();
    state.page = { ok: false, status: 500, code: "internal_error" };
    render(await Notifications({ searchParams: Promise.resolve({}) }));
    expect(screen.queryByRole("region", { name: "Notifications" })).toBeNull();
  });
});

describe("notifications model", () => {
  it("takes only views and cursors it knows from the address", () => {
    expect([model.viewOf("done"), model.viewOf("unread"), model.viewOf("all"), model.viewOf(["done"])]).toEqual(["done", "unread", "inbox", "inbox"]);
    expect([model.beforeOf("12"), model.beforeOf("0"), model.beforeOf("-1"), model.beforeOf("1e3"), model.beforeOf(undefined)]).toEqual([12, null, null, null, null]);
    expect(model.hrefOf("inbox")).toBe("/notifications");
  });

  it("leaves out an item it can't word or link", () => {
    const shown = model.shownItems({ incomplete: false, items: [item({}), item({ id: "a", kind: "approval", release_id: null }), item({ id: "b", kind: "other" as never }), item({ id: "c", task_id: null })] });
    expect(shown.map((i) => i.id)).toEqual(["ntf_1"]);
  });

  it("words and links a paid task's notices for its payer, and only opens the task (issue 846, P9b)", () => {
    const shown = model.shownItems({ incomplete: false, items: [item({ id: "f", kind: "payment_fund", actor_id: "podster" }), item({ id: "r", kind: "payment_release" }), item({ id: "x", kind: "payment_failed" }), item({ id: "n", kind: "payment_fund", task_id: null })] });
    expect(shown.map((i) => i.id)).toEqual(["f", "r", "x"]);
    expect(shown.map((i) => model.headlineOf(i, "Podster"))).toEqual(["Paid task · fund it before work starts", "Paid task · work approved", "Paid task · payment didn't go through"]);
    expect(model.linkOf(shown[0])).toEqual({ href: "/w/ws_1/tasks/tsk_1", label: "Open" });
  });

  it("asks the API only for the kinds it shows, and shows every kind it asks for", () => {
    expect(new URL(model.pagePath("unread", 7), "https://x").searchParams.get("kinds")?.split(",")).toEqual(["mention", "review_request", "approval", "work_log_review", "payment_fund", "payment_release", "payment_failed"]);
    const asked = model.SHOWN_KINDS.map((kind, index) => item({ id: `k${index}`, kind, release_id: kind === "approval" ? "rel_1" : null }));
    expect(model.shownItems({ incomplete: false, items: asked })).toHaveLength(model.SHOWN_KINDS.length);
    // Not yet shown on the web, so never asked for.
    for (const kind of ["idea_submitted", "idea_accepted", "test_report"]) expect(model.SHOWN_KINDS).not.toContain(kind);
  });

  it("escapes IDs in links", () => {
    expect(model.linkOf(item({ workspace_id: "ws/x", task_id: "t?1" })).href).toBe("/w/ws%2Fx/tasks/t%3F1");
  });
});
