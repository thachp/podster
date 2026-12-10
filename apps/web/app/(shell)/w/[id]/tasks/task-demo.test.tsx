import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SheetApi } from "@/components/sheet/target-sheet";
import type { GatewayResult } from "@/lib/gateway/result";
import { TaskDemoSection, TaskDesignRefs, useRoomDemo, type DesignRef } from "./task-demo";
import type { LoadedTask } from "./task-sheet";

/** The task Sheet's Demo and Design reference sections (issue 979). The gateway is `fetch`; nothing else is replaced. */
const WS = "/api/v1/workspaces/ws_1";
const hex = (c: string, n: number) => c.repeat(n);
const COMMIT = hex("a", 40);
const rev = (id: string, over: Record<string, unknown> = {}) => ({ id: `drv_${hex(id, 32)}`, commit_sha: COMMIT, mockup_tree_sha: null, build_id: `bld_${hex(id, 32)}`, source: "draft", state: "served", task_id: "tsk_1", task_title: "Mock up the checkout screen", task_key: "POD-1", submission_no: 2, failure_code: null, requested_at: 1, served_at: 2, approved_at: null, expires_at: Date.UTC(2026, 11, 31), retired_at: null, host: null, ...over });
const demo = (over: Record<string, unknown> = {}) => ({ enabled: true, locked: false, access: "room", version: 1, current_revision_id: null, host: null, revisions: [], next_before: null, ...over });

let demoReply: () => Response;
let sent: { method: string; url: string; body: unknown }[];
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  sent = [];
  demoReply = () => json(200, demo());
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === `${WS}/demo`) return demoReply();
    sent.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : null });
    return json(200, { revision_id: "drv_x", state: "requested" });
  });
});
afterEach(() => vi.unstubAllGlobals());

type Over = { status?: string; reviewer?: string; assignee?: string | null; role?: string; refs?: DesignRef[]; commit?: string | null };
function loaded({ status = "submitted", reviewer = "per_Owner", assignee = "agt_ux", role, commit = COMMIT }: Over = {}): LoadedTask {
  const members = role ? [{ principal_id: "per_Me", kind: "person", org_id: "org_a", role }] : [];
  return {
    workspace: "ws_1",
    room: { id: "ws_1", name: "Order tracker", owner: "per_Owner", status: "active", members } as unknown as LoadedTask["room"],
    task: { id: "tsk_1", title: "Mock up the checkout screen", instructions: "", acceptance_criteria: null, requester: "per_Owner", assignee, reviewer, status, version: 7, due_at: null, follow_up_of: null, submission_no: 2, needs_attention: false } as unknown as LoadedTask["task"],
    submissions: [{ submission_no: 2, task_version: 7, note: null, commit_sha: commit, from: { id: "agt_ux", org: "org_a" }, external: false, created_at: 1 }],
    artifacts: [],
    messages: [],
    history: [],
  } as unknown as LoadedTask;
}

const runs: unknown[] = [];
function sheetApi(data: LoadedTask): SheetApi<LoadedTask> {
  return {
    data,
    binding: { target: "tsk_1", version: data.task.version } as unknown as SheetApi<LoadedTask>["binding"],
    dirty: false,
    setDirty: () => undefined,
    setUnsaved: () => undefined,
    setSending: () => undefined,
    saving: false,
    run: async <R,>(command: (binding: SheetApi<LoadedTask>["binding"]) => Promise<GatewayResult<R>>) => {
      const result = await command({ target: "tsk_1", version: data.task.version } as unknown as SheetApi<LoadedTask>["binding"]);
      runs.push(result);
      return result;
    },
    failure: null,
    claimFailureSlot: () => () => undefined,
    refresh: () => undefined,
    refreshList: () => undefined,
    close: () => undefined,
  };
}

function Harness({ data, me, refs = [], mayEdit = true }: { data: LoadedTask; me: string; refs?: DesignRef[]; mayEdit?: boolean }) {
  const { read, reload } = useRoomDemo("ws_1");
  const api = sheetApi(data);
  return (
    <>
      <TaskDemoSection api={api} me={me} demoRead={read} onPublished={reload} />
      <TaskDesignRefs api={api} refs={refs} demoRead={read} mayEdit={mayEdit} />
    </>
  );
}

describe("A task's Demo section (issue 979)", () => {
  it("lets the owner publish a draft from the submission's commit, naming the task and that commit only", async () => {
    render(<Harness data={loaded()} me="per_Owner" />);
    const section = await screen.findByRole("region", { name: "Demo" });
    expect(section).toHaveTextContent("No Demo revision from this commit, aaaaaaa, yet.");
    expect(section).toHaveTextContent("A Demo is a design, not the app.");
    expect(section).toHaveTextContent("This submission's commit has no Demo revision, so approving it approves none.");
    await userEvent.click(within(section).getByRole("button", { name: "Publish a draft from aaaaaaa" }));
    expect(sent).toEqual([{ method: "POST", url: `${WS}/demo/revisions`, body: { task_id: "tsk_1", commit_sha: COMMIT } }]);
    expect(await within(section).findByRole("status")).toHaveTextContent("Asked to publish a draft from aaaaaaa.");
  });

  it("greys publishing for a member who isn't its reviewer or assignee, saying who can", async () => {
    render(<Harness data={loaded({ role: "member" })} me="per_Me" />);
    const button = await screen.findByRole("button", { name: "Publish a draft from aaaaaaa" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("title", "The owner, a human admin, this task's reviewer, or its assignee with a Demo grant can publish it");
  });

  it("shows the revision from this commit on its own host, in a new tab, and what approving the review does", async () => {
    demoReply = () => json(200, demo({ revisions: [rev("b", { host: "d-7q2n5w8c.podster.site" })] }));
    const { container } = render(<Harness data={loaded()} me="per_Owner" />);
    const section = await screen.findByRole("region", { name: "Demo" });
    expect(section).toHaveTextContent("Demo revision drv_bbbbbbbb… from this commit, aaaaaaa");
    expect(section).toHaveTextContent("A draft is always Room only");
    const open = within(section).getByRole("link", { name: "Open demo" });
    expect(open).toHaveAttribute("href", "https://d-7q2n5w8c.podster.site/");
    expect(open).toHaveAttribute("target", "_blank");
    expect(section).toHaveTextContent("Approving this review approves drv_bbbbbbbb…. Approving a Demo revision merges, releases and deploys nothing.");
    expect(within(section).queryByRole("button", { name: /Publish a draft/ })).toBeNull();
    expect(container.querySelector("iframe, object, embed")).toBeNull();
  });

  it("says why a draft from this commit failed", async () => {
    demoReply = () => json(200, demo({ revisions: [rev("d", { state: "failed", build_id: null, failure_code: "demo_path_outside" })] }));
    render(<Harness data={loaded()} me="per_Owner" />);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Not published: demo_path_outside");
    expect(alert).toHaveTextContent("outside mockup/");
  });

  it("while Design is off, keeps the task's revisions in view and greys publishing", async () => {
    demoReply = () => json(200, demo({ enabled: false, revisions: [rev("d", { state: "failed", build_id: null, failure_code: "demo_code_refused" })] }));
    render(<Harness data={loaded()} me="per_Owner" />);
    const section = await screen.findByRole("region", { name: "Demo" });
    expect(section).toHaveTextContent("Design is off. Publishing is refused. Revisions already served keep their addresses.");
    expect(within(section).getByRole("button", { name: "Publish a draft from aaaaaaa" })).toHaveAttribute("title", "Design is off. Turn it on in Settings to publish.");
  });

  it("shows nothing where the deployment has no Design, the room is locked, or Design is off with nothing published", async () => {
    demoReply = () => json(404, { error: { code: "not_found", message: "not_found" } });
    const first = render(<Harness data={loaded()} me="per_Owner" />);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Demo" })).toBeNull());
    first.unmount();
    demoReply = () => json(200, demo({ enabled: false, locked: true }));
    const second = render(<Harness data={loaded()} me="per_Owner" />);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Design reference" })).toBeNull());
    second.unmount();
    demoReply = () => json(200, demo({ enabled: false }));
    render(<Harness data={loaded()} me="per_Owner" />);
    await waitFor(() => expect(screen.queryByRole("region", { name: "Demo" })).toBeNull());
  });
});

describe("A task's Design reference (issue 979)", () => {
  const approved = rev("c", { state: "approved", expires_at: null, host: "d-9w3m6t2r.podster.site" });
  const ref = (id: string): DesignRef => ({ revision_id: `drv_${hex(id, 32)}`, commit_sha: COMMIT, build_id: `bld_${hex(id, 32)}`, path: "mockup/" });

  it("links an approved revision with the task's version, and unlinks it", async () => {
    demoReply = () => json(200, demo({ revisions: [approved] }));
    const first = render(<Harness data={loaded({ commit: null })} me="per_Owner" />);
    const section = await screen.findByRole("region", { name: "Design reference" });
    expect(section).toHaveTextContent("0 of 5");
    await userEvent.click(within(section).getByRole("button", { name: "Link an approved revision" }));
    await userEvent.click(within(section).getByRole("button", { name: "Link" }));
    expect(sent).toEqual([{ method: "PUT", url: `${WS}/tasks/tsk_1/design-refs`, body: { version: 7, revision_ids: [approved.id] } }]);
    first.unmount();
    sent = [];
    render(<Harness data={loaded({ commit: null })} me="per_Owner" refs={[ref("c")]} />);
    const linked = await screen.findByRole("region", { name: "Design reference" });
    expect(linked).toHaveTextContent("POD-1 Mock up the checkout screen · version 2");
    expect(linked).toHaveTextContent("mockup/ · aaaaaaa · bld_cccccccc…");
    expect(within(linked).getByRole("link", { name: "Open demo" })).toHaveAttribute("href", "https://d-9w3m6t2r.podster.site/");
    await userEvent.click(within(linked).getByRole("button", { name: "Unlink" }));
    expect(sent).toEqual([{ method: "PUT", url: `${WS}/tasks/tsk_1/design-refs`, body: { version: 7, revision_ids: [] } }]);
  });

  it("with no host for the viewer, says to read the source from the repository, and offers no edits to who can't edit", async () => {
    demoReply = () => json(200, demo({ revisions: [{ ...approved, host: null }] }));
    render(<Harness data={loaded({ commit: null })} me="per_Me" refs={[ref("c")]} mayEdit={false} />);
    const section = await screen.findByRole("region", { name: "Design reference" });
    expect(section).toHaveTextContent("Read the source from the repository at aaaaaaa, in mockup/.");
    expect(within(section).queryByRole("link", { name: "Open demo" })).toBeNull();
    expect(within(section).queryByRole("button")).toBeNull();
  });
});
