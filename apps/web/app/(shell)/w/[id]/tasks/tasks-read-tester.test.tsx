import { act, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GatewayResult } from "@/lib/gateway/result";
import { setUrl } from "@/test/next-navigation";

/**
 * A guest who is only a task's named tester (TESTING.md section 3) follows the Testing page's link to the Board with the task's
 * Sheet asked for. Their list leaves the task out, or can't be read, and the Sheet opens from the task's own read, which the
 * server decides. The narrow read gives each submission's number, commit and time only, no history and no `change`, as the
 * API's `tester_task_read` does.
 */
const SHA = "a1".repeat(20);
const task = { id: "tsk_1", key: "ORD-1", title: "Order list", instructions: "Build it", acceptance_criteria: "- Saves after a reload", requester: "per_owner", assignee: "agt_coder", reviewer: "per_member", status: "approved", version: 4, due_at: null, follow_up_of: null, submission_no: 1, needs_attention: false };
/** A task the guest's own list does hold, so the Board is really there behind the Sheet. */
const own = { id: "tsk_9", title: "My own task", status: "open", requester: "per_guest", assignee: null, reviewer: "per_guest", version: 1, submission_no: 0, needs_attention: false };
const TESTER_READ = { task, submissions: [{ submission_no: 1, commit_sha: SHA, created_at: 1_700_000_000_000 }], artifacts: [], files: [], messages: [], history: [], visible: { submissions: "own", conversation: false }, testing: { status: "untested", report_id: null, reports: 0, tester_ids: ["per_guest"] } };
const room = { id: "ws_1", name: "Billing", owner: "per_owner", status: "active", members: [{ principal_id: "per_guest", kind: "person", org_id: "org_g", role: "guest" }] };
const failed = (status: number, code = "error") => ({ ok: false as const, status, code });
const OWN_LIST = { ok: true as const, data: { tasks: [own], next_cursor: null } };
const ME = { ok: true as const, data: { id: "per_guest" } };
const NOT_FOUND = "We can't find that. It may not exist, or you may not have access to it.";

const state = vi.hoisted(() => ({ list: null as unknown, identity: null as unknown, detail: null as unknown, reads: [] as string[] }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => (path.includes("/tasks?") ? state.list : failed(404)),
  getIdentity: async () => state.identity,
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
const taskReads = () => state.reads.filter((path) => path === "/api/v1/workspaces/ws_1/tasks/tsk_1").length;

async function openFromTestingLink() {
  setUrl("/w/ws_1/tasks?task=tsk_1");
  let view: ReturnType<typeof render> | undefined;
  await act(async () => {
    view = render(await TasksRead({ id: "ws_1" }));
  });
  return view!;
}

beforeEach(() => {
  document.body.innerHTML = "";
  state.reads.length = 0;
  state.identity = ME;
  state.detail = { ok: true, data: TESTER_READ };
});

describe("a guest who is only the task's named tester", () => {
  it("opens the task's Sheet with Report a test over their own Board, which doesn't gain the task", async () => {
    state.list = OWN_LIST;
    await openFromTestingLink();
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByRole("heading", { name: "Order list" })).toBeInTheDocument();
    expect(within(sheet).getByRole("region", { name: /Testing/ })).toBeInTheDocument();
    expect(await within(sheet).findByRole("button", { name: "Report a test" })).toBeInTheDocument();
    // The narrow read names a submission by number and commit, with nobody's name and no note.
    expect(within(sheet).getByText(SHA)).toBeInTheDocument();
    // The Board behind the modal Sheet shows the guest's own list as it came: their task, and no row for the one they test.
    expect(screen.getByRole("link", { name: "My own task", hidden: true })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Order list", hidden: true })).toBeNull();
  });

  it("says nothing the narrow read can't back: no activity claim, no pull request line and no author for the brief", async () => {
    state.list = OWN_LIST;
    await openFromTestingLink();
    const sheet = await screen.findByRole("dialog");
    expect(within(sheet).getByText("Activity isn't shown to testers.")).toBeInTheDocument();
    expect(within(sheet).queryByText("Nothing has happened yet.")).toBeNull();
    expect(within(sheet).queryByText(/No pull request is linked/)).toBeNull();
    // With no history, the brief isn't credited to the requester or anyone else.
    const instructions = within(sheet).getByText("Build it").closest("article")!;
    expect(instructions).not.toHaveTextContent("per_owner");
    expect(within(instructions).queryByText(/You|per_/)).toBeNull();
  });

  it("opens the Sheet when the list read is refused, and keeps it mounted through a later outage", async () => {
    state.list = failed(403, "not_allowed");
    const view = await openFromTestingLink();
    const sheet = await screen.findByRole("dialog");
    expect(await within(sheet).findByRole("button", { name: "Report a test" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "My own task", hidden: true })).toBeNull();
    const reads = taskReads();
    // A refresh that meets an outage says nothing about access, so the Sheet, and anything half written in it, stays.
    state.list = failed(503);
    await act(async () => {
      view.rerender(await TasksRead({ id: "ws_1" }));
    });
    expect(screen.getByRole("dialog")).toBe(sheet);
    expect(taskReads()).toBe(reads);
  });

  it.each<[string, GatewayResult<unknown>, GatewayResult<unknown>]>([
    ["an outage on the list", failed(503), ME],
    ["the rate limit on the list", failed(429), ME],
    ["a refused identity", OWN_LIST, failed(403)],
    ["a refused list and identity", failed(403), failed(401)],
  ])("shows no Sheet and reads no task after %s on the first load", async (_name, list, identity) => {
    state.list = list;
    state.identity = identity;
    await openFromTestingLink();
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(taskReads()).toBe(0);
  });

  it.each<[string, GatewayResult<unknown>]>([
    ["their list is readable", OWN_LIST],
    ["their list is refused too", failed(403, "not_allowed")],
  ])("gets the Sheet's not-found notice, and nothing about the task, when the task read refuses them and %s", async (_name, list) => {
    state.list = list;
    state.detail = failed(404, "task_not_found");
    await openFromTestingLink();
    expect(await screen.findByText(NOT_FOUND)).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("Order list")).toBeNull();
  });
});
