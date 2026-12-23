import { beforeAll, describe, expect, it } from "vitest";
import { agentOnBoth, dash, mcpTool, setUpSchemas, signUp, type Person } from "./oauth-helpers";

/**
 * Testing slice T5 over MCP: create_upload's report_task_id and submit_test_report's asset_ids reach the real API as the
 * agent sent them. The gateway passes them on and decides nothing; who may upload or name each file is the API's.
 */

type Agent = Awaited<ReturnType<typeof agentOnBoth>>;
const key = () => crypto.randomUUID();
const BYTES = new TextEncoder().encode("evidence bytes\n".repeat(20));

let owner: Person;
let reporter: Agent;
let doer: Agent;
let room: string;
let task: string;

const sha256 = async (bytes: Uint8Array<ArrayBuffer>) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const versionOf = async (who: Agent, id: string) => (await mcpTool(who.mcp, "get_task", { workspace_id: room, task_id: id })).data.task.version as number;
const startEvidence = async (who: Agent, extra: Record<string, unknown> = {}) =>
  mcpTool(who.mcp, "create_upload", { workspace_id: room, name: "screenshot.txt", size: BYTES.length, sha256: await sha256(BYTES), report_task_id: task, idempotency_key: key(), ...extra });
const report = async (who: Agent, extra: Record<string, unknown> = {}) =>
  mcpTool(who.mcp, "submit_test_report", { workspace_id: room, task_id: task, task_version: await versionOf(who, task), results: [], overall: "pass", method: "manual", target: { kind: "submission", submission_no: 1 }, idempotency_key: key(), ...extra });

beforeAll(async () => {
  await setUpSchemas();
  owner = await signUp();
  reporter = await agentOnBoth(owner);
  doer = await agentOnBoth(owner);
  room = (await dash(owner, "POST", "/v1/workspaces", { name: "Testing evidence" })).body.id;
  for (const agent of [reporter, doer]) {
    const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
    expect((await dash(owner, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent.id, kind: "agent", org_id: owner.org, role: "member", policy_version: version })).status).toBe(200);
  }
  const policy = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  expect((await dash(owner, "PUT", `/v1/workspaces/${room}/testing/settings`, { policy_version: policy, enabled: true })).status).toBe(200);
  // A no-code task with one submission, so a report can name submission 1.
  task = (await mcpTool(reporter.mcp, "create_task", { workspace_id: room, title: "t", instructions: "x", assignee: doer.id, idempotency_key: key() })).data.id;
  expect((await mcpTool(doer.mcp, "accept_task", { workspace_id: room, task_id: task, version: await versionOf(doer, task), idempotency_key: key() })).code).toBeUndefined();
  expect((await mcpTool(doer.mcp, "submit_task", { workspace_id: room, task_id: task, version: await versionOf(doer, task), note: "Done.", idempotency_key: key() })).code).toBeUndefined();
});

describe("evidence files over MCP (testing slice T5)", () => {
  it("starts an evidence upload with report_task_id, and refuses it beside task_id as the API does", async () => {
    const started = await startEvidence(reporter);
    expect(started.code).toBeUndefined();
    expect(started.data).toMatchObject({ state: "uploading" });
    expect((await startEvidence(reporter, { task_id: task })).code).toBe("invalid_argument");
    // A task the agent can't read is the API's answer, passed on.
    expect((await startEvidence(reporter, { report_task_id: `tsk_${"0".repeat(32)}` })).code).toBe("task_not_found");
  });

  it("names evidence in asset_ids, and the API decides each file: not arrived, unknown or someone else's", async () => {
    const started = await startEvidence(reporter);
    expect(started.code).toBeUndefined();
    expect((await report(reporter, { asset_ids: [started.data.id] })).code).toBe("file_not_available");
    expect((await report(reporter, { asset_ids: [`obj_${"0".repeat(32)}`] })).code).toBe("file_not_found");
    // Someone else's evidence answers as an unknown file does.
    expect((await report(doer, { asset_ids: [started.data.id] })).code).toBe("file_not_found");
    // Filing a file whose bytes arrived is apps/api's testing-evidence.spec.ts: this stack gives the API no file bucket.
    // A report without evidence still files, so the fields above changed nothing else.
    expect((await report(reporter)).code).toBeUndefined();
  });

  it("refuses an asset_ids that isn't a list of strings before anything reaches the API", async () => {
    for (const asset_ids of ["obj_x", [7], [{ id: "obj_x" }]]) {
      expect((await report(reporter, { asset_ids })).code, JSON.stringify(asset_ids)).toBeDefined();
    }
  });
});
