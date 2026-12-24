import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/** The Testing page, a server component, called and its result rendered. Only the gateway and the room read are replaced. */
const replies = new Map<string, GatewayResult<unknown>>();
const asked: string[] = [];

let role = "guest";
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    asked.push(path);
    return replies.get(path) ?? { ok: false, status: 404, code: "not_found" };
  },
  getIdentity: async () => ({ ok: true, data: { id: "per_Rosa", orgs: ["org_b"], admin_orgs: [] } }),
}));
vi.mock("@/lib/workroom", () => ({
  loadWorkroom: async () => ({ id: "ws_1", name: "Order tracker", owner: "per_Owner", status: "active", policy_version: null, members: [{ principal_id: "per_Rosa", kind: "person", org_id: "org_b", role, name: "Rosa Kim" }] }),
}));

const { default: Testing } = await import("./page");
const BASE = "/api/v1/workspaces/ws_1";
const show = async (query: Record<string, string> = {}) => render(await Testing({ params: Promise.resolve({ id: "ws_1" }), searchParams: Promise.resolve(query) }));
const untested = { status: "untested", reports: 0, tester_ids: ["per_Rosa"] };

beforeEach(() => {
  setUrl("/w/ws_1/testing");
  replies.clear();
  asked.length = 0;
  role = "guest";
  replies.set(`${BASE}/testing/settings`, { ok: true, data: { enabled: true, can: { change: false } } });
  replies.set(`${BASE}/test-reports?limit=50`, { ok: true, data: { enabled: true, tasks: [] } });
  replies.set(`${BASE}/testing/named-tasks`, { ok: true, data: { tasks: [{ task_id: "tsk_18", key: "ORD-18", title: "Checkout <b>flow</b>", testing: untested }], truncated: false } });
});

describe("Testing: the tasks waiting on a named tester (listNamedTesterTasks)", () => {
  it("lists the tasks the viewer is a named tester on that have no report yet, after the tested ones, as text", async () => {
    replies.set(`${BASE}/test-reports?limit=50`, { ok: true, data: { enabled: true, tasks: [{ task_id: "tsk_15", key: "ORD-15", title: "Order list", reports: 1, latest_report_id: "trp_1", latest_reporter_id: "per_Rosa", latest_at: Date.UTC(2026, 11, 1), testing: { status: "passed", reports: 1 } }] } });
    await show();
    expect(asked).toContain(`${BASE}/testing/named-tasks`);
    const rows = within(screen.getByRole("list", { name: "Tested tasks" })).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual(["ORD-15Order list1 report · latest by you, 2026-12-01Passed on the current build", "ORD-18Checkout <b>flow</b>You're a named testerNot tested yet"]);
    expect(within(rows[1]).getByRole("link")).toHaveAttribute("href", "/w/ws_1/tasks?task=tsk_18");
  });

  it("shows them when no task has a report yet, and reads them only on the first page", async () => {
    await show();
    expect(screen.getByRole("list", { name: "Tested tasks" })).toHaveTextContent("You're a named tester");
    expect(screen.queryByText(/No reports yet/)).toBeNull();
    asked.length = 0;
    replies.set(`${BASE}/test-reports?limit=50&before=7`, { ok: true, data: { enabled: true, tasks: [] } });
    await show({ before: "7" });
    expect(asked).not.toContain(`${BASE}/testing/named-tasks`);
  });

  it("says so when the read fails, and still shows the tested tasks", async () => {
    replies.set(`${BASE}/testing/named-tasks`, { ok: false, status: 503, code: "unavailable" });
    await show();
    expect(screen.getByText("Couldn't load the tasks where you're a named tester.")).toBeInTheDocument();
    expect(screen.getByText(/No reports yet/)).toBeInTheDocument();
  });

  it("keeps them under every filter, as the demo does", async () => {
    replies.set(`${BASE}/test-reports?limit=50&status=failed`, { ok: true, data: { enabled: true, tasks: [] } });
    await show({ show: "fail" });
    expect(screen.getByRole("list", { name: "Tested tasks" })).toHaveTextContent("Checkout <b>flow</b>");
  });

  it("says more are waiting when the list was cut short, and then never also says there are no reports", async () => {
    replies.set(`${BASE}/testing/named-tasks`, { ok: true, data: { tasks: [{ task_id: "tsk_18", key: "ORD-18", title: "Checkout", testing: untested }], truncated: true } });
    await show();
    expect(screen.getByText("More tasks are waiting on you as a named tester than are shown here.")).toBeInTheDocument();
    document.body.innerHTML = "";
    replies.set(`${BASE}/testing/named-tasks`, { ok: true, data: { tasks: [], truncated: true } });
    await show();
    expect(screen.getByText("More tasks are waiting on you as a named tester than are shown here.")).toBeInTheDocument();
    expect(screen.queryByText(/No reports yet|aren't a named tester/)).toBeNull();
  });

  it("tells a guest with nothing listed that they aren't a named tester, and anyone else that there are no reports", async () => {
    replies.set(`${BASE}/testing/named-tasks`, { ok: true, data: { tasks: [], truncated: false } });
    await show();
    expect(screen.getByText("You aren't a named tester on any task here. Whoever asked for a task can name you.")).toBeInTheDocument();
    document.body.innerHTML = "";
    role = "member";
    await show();
    expect(screen.getByText("No reports yet. Open a task and choose Report a test.")).toBeInTheDocument();
  });
});
