import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/**
 * A guest who is only a task's named tester (TESTING.md section 3) follows the Testing page's link to the Board with the task's
 * Sheet asked for. Their list leaves the task out, or can't be read, and the Sheet opens from the task's own read, which the
 * server decides. The narrow read gives each submission's number, commit and time only, as the API's `tester_task_read` does.
 */
const SHA = "a1".repeat(20);
const task = { id: "tsk_1", key: "ORD-1", title: "Order list", instructions: "Build it", acceptance_criteria: "- Saves after a reload", requester: "per_owner", assignee: "agt_coder", reviewer: "per_member", status: "approved", version: 4, due_at: null, follow_up_of: null, submission_no: 1, needs_attention: false };
const TESTER_READ = { task, submissions: [{ submission_no: 1, commit_sha: SHA, created_at: 1_700_000_000_000 }], artifacts: [], files: [], messages: [], history: [], visible: { submissions: "own", conversation: false }, testing: { status: "untested", report_id: null, reports: 0, tester_ids: ["per_guest"] } };
const room = { id: "ws_1", name: "Billing", owner: "per_owner", status: "active", members: [{ principal_id: "per_guest", kind: "person", org_id: "org_g", role: "guest" }] };
const failed = (status: number, code = "error") => ({ ok: false as const, status, code });

const state = vi.hoisted(() => ({ list: null as unknown, detail: null as unknown, reads: [] as string[] }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => (path.includes("/tasks?") ? state.list : failed(404)),
  getIdentity: async () => ({ ok: true, data: { id: "per_guest" } }),
  getOrganizations: async () => ({ ok: true, data: { organizations: [] } }),
}));
vi.mock("@/lib/workroom", () => ({ loadWorkroom: async () => room }));
vi.mock("@/lib/gateway/client", () => ({
  clientQuery: async (path: string) => {
    state.reads.push(path);
    if (path === "/api/v1/workspaces/ws_1/tasks/tsk_1") return state.detail;
    if (path.endsWith("/testing/settings")) return { ok: true, data: { enabled: true, can: { change: false } } };
    if (path.includes("/test-reports")) return { ok: true, data: { status: { status: "untested", report_id: null, reports: 0 }, reports: [] } };
    if (path.endsWith("/test-versions")) return { ok: true, data: { versions: [{ kind: "commit", commit_sha: SHA, commit_match: "submission", submission_no: 1, current: true }] } };
    return failed(404, "not_found");
  },
  clientCommand: async () => failed(500),
}));

const { TasksRead } = await import("./tasks-read");

async function openFromTestingLink() {
  setUrl("/w/ws_1/tasks?task=tsk_1");
  await act(async () => {
    render(await TasksRead({ id: "ws_1" }));
  });
}

beforeEach(() => {
  document.body.innerHTML = "";
  state.reads.length = 0;
  state.detail = { ok: true, data: TESTER_READ };
});

describe("a guest who is only the task's named tester", () => {
  it.each<[string, GatewayResult<unknown>]>([
    ["leaves the task out of their list", { ok: true, data: { tasks: [], next_cursor: null } }],
    ["can't be read for this viewer", failed(403, "not_allowed")],
  ])("opens the task's Sheet with Report a test when the list %s", async (_name, list) => {
    state.list = list;
    await openFromTestingLink();
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading", { name: "Order list" })).toBeInTheDocument();
    expect(within(sheet).getByRole("region", { name: /Testing/ })).toBeInTheDocument();
    expect(await within(sheet).findByRole("button", { name: "Report a test" })).toBeInTheDocument();
    // The narrow read names a submission by number and commit, with nobody's name and no note.
    expect(within(sheet).getByText(SHA)).toBeInTheDocument();
    // The Board's list isn't widened: no row for the task appears behind the Sheet.
    expect(screen.queryByRole("link", { name: "Order list" })).toBeNull();
  });

  it("gets the Sheet's not-found notice, and nothing about the task, when the task read refuses them", async () => {
    state.list = { ok: true, data: { tasks: [], next_cursor: null } };
    state.detail = failed(404, "task_not_found");
    await openFromTestingLink();
    expect(await screen.findByText("We can't find that. It may not exist, or you may not have access to it.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Order list")).toBeNull();
  });

  it("gets the not-found notice too when neither the list nor the task can be read", async () => {
    state.list = failed(403, "not_allowed");
    state.detail = failed(404, "task_not_found");
    await openFromTestingLink();
    expect(await screen.findByText("We can't find that. It may not exist, or you may not have access to it.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
