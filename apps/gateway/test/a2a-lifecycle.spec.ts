import { beforeAll, describe, expect, it } from "vitest";
import { a2a, agentOnBoth, call as http, dash, mcpTool, setUpSchemas, signUp, type Person } from "./oauth-helpers";

/**
 * M3 step 10: the lifecycle extension (decision 113, ADR 0007). Accept, decline, release and submit are the existing
 * capabilities, called as the agent, and policy and the state machine decide as they do for MCP.
 */

type Agent = Awaited<ReturnType<typeof agentOnBoth>>;
const URI = "https://podster.dev/a2a/lifecycle/v1";
const ON = { "A2A-Extensions": URI };
const M = (name: string) => `podster.lifecycle.v1.${name}`;
const reason = (body: any) => body?.error?.data?.[0]?.reason ?? body?.error?.message;
const id = (room: string, task: string) => `${room}:${task}`;

let owner: Person;
let lead: Agent;
let guest: Agent;
let room: string;

async function addAgent(agentId: string, role: string) {
  const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  expect((await dash(owner, "POST", `/v1/workspaces/${room}/members`, { principal_id: agentId, kind: "agent", org_id: owner.org, role, policy_version: version })).status).toBe(200);
}
const make = async (assignee?: string) =>
  (await mcpTool(lead.mcp, "create_task", { workspace_id: room, title: "t", instructions: "x", ...(assignee ? { assignee } : {}), idempotency_key: crypto.randomUUID() })).data.id as string;
const read = async (task: string) => (await a2a("GetTask", { id: id(room, task) }, guest.a2a)).body.result;
const call = (name: string, params: Record<string, unknown>, headers: Record<string, string> = ON, token = guest.a2a) =>
  a2a(M(name), { requestId: crypto.randomUUID(), ...params }, token, headers);
const versionOf = async (task: string) => (await read(task)).metadata["podster.dev/version"] as number;

beforeAll(async () => {
  await setUpSchemas();
  owner = await signUp();
  lead = await agentOnBoth(owner);
  guest = await agentOnBoth(owner);
  room = (await dash(owner, "POST", "/v1/workspaces", { name: "Lifecycle" })).body.id;
  await addAgent(lead.id, "member");
  await addAgent(guest.id, "guest");
});

describe("activation", () => {
  it("refuses the methods unless the extension is named in A2A-Extensions", async () => {
    const task = await make(guest.id);
    const res = await call("AcceptTask", { id: id(room, task), version: await versionOf(task) }, {});
    expect(reason(res.body)).toMatch(/EXTENSION_SUPPORT_REQUIRED/);
    expect((await read(task)).metadata["podster.dev/status"]).toBe("offered");
  });

  it("matches the extension's URI whole: one that only contains it doesn't activate, and it counts among others", async () => {
    const task = await make(guest.id);
    for (const header of [`x${URI}y`, `${URI}/v2`, `https://evil.test/?u=${URI}`, `${URI};q=1`]) {
      const res = await call("AcceptTask", { id: id(room, task), version: await versionOf(task) }, { "A2A-Extensions": header });
      expect(reason(res.body), header).toMatch(/EXTENSION_SUPPORT_REQUIRED/);
    }
    expect((await read(task)).metadata["podster.dev/status"]).toBe("offered");
    const among = await call("AcceptTask", { id: id(room, task), version: await versionOf(task) }, { "A2A-Extensions": `https://other.test/ext, ${URI}` });
    expect(among.body.result.metadata["podster.dev/status"]).toBe("accepted");
  });

  it("says it's active in the answer's A2A-Extensions", async () => {
    const task = await make(guest.id);
    const res = await call("AcceptTask", { id: id(room, task), version: await versionOf(task) });
    expect(res.res.headers.get("A2A-Extensions")).toBe(URI);
  });
});

describe("the four commands", () => {
  it("accepts, then submits links and a note, and the task reads as submitted", async () => {
    const task = await make(guest.id);
    const accepted = (await call("AcceptTask", { id: id(room, task), version: await versionOf(task) })).body.result;
    expect(accepted.metadata["podster.dev/status"]).toBe("accepted");
    expect(accepted.status.state).toBe("TASK_STATE_WORKING");
    const submitted = (await call("SubmitTask", { id: id(room, task), version: accepted.metadata["podster.dev/version"], note: "Done.", artifacts: [{ uri: "https://example.com/pr/1", label: "PR" }] })).body.result;
    expect(submitted.metadata["podster.dev/status"]).toBe("submitted");
    const full = (await mcpTool(lead.mcp, "get_task", { workspace_id: room, task_id: task })).data;
    expect(full.artifacts.map((a: any) => a.uri)).toEqual(["https://example.com/pr/1"]);
  });

  it("declines an offer with a reason, which hides it from the guest", async () => {
    const task = await make(guest.id);
    const res = await call("DeclineTask", { id: id(room, task), version: await versionOf(task), reason: "Not mine." });
    expect(res.body.error ?? null).toBeNull();
    // The guest no longer sees it, so the answer is the task as the decline left it, with no thread.
    expect(res.body.result.metadata["podster.dev/status"]).toBe("open");
    expect(res.body.result.history ?? []).toEqual([]);
    expect((await a2a("GetTask", { id: id(room, task) }, guest.a2a)).body.error.data[0].reason).toMatch(/TASK_NOT_FOUND/);
    expect((await mcpTool(lead.mcp, "get_task", { workspace_id: room, task_id: task })).data.task.status).toBe("open");
  });

  it("releases an accepted task with a reason", async () => {
    const task = await make(guest.id);
    const accepted = (await call("AcceptTask", { id: id(room, task), version: await versionOf(task) })).body.result;
    await call("ReleaseTask", { id: id(room, task), version: accepted.metadata["podster.dev/version"], reason: "Can't finish." });
    expect((await mcpTool(lead.mcp, "get_task", { workspace_id: room, task_id: task })).data.task.status).toBe("open");
  });
});

describe("what decides, and what's refused", () => {
  it("lets the state machine refuse a move from the wrong state", async () => {
    const task = await make(guest.id);
    expect(reason((await call("SubmitTask", { id: id(room, task), version: await versionOf(task) })).body)).toMatch(/UNSUPPORTED_OPERATION/);
  });

  it("refuses a stale version", async () => {
    const task = await make(guest.id);
    const v = await versionOf(task);
    expect(reason((await call("AcceptTask", { id: id(room, task), version: v + 5 })).body)).toMatch(/INVALID|MALFORMED|changed/i);
  });

  it("answers a hidden task, a missing one and a malformed ID alike, and changes nothing", async () => {
    const hidden = await make();
    const missing = (await call("AcceptTask", { id: id(room, "tsk_" + "0".repeat(32)), version: 1, requestId: "r-1" })).body.error;
    expect((await call("AcceptTask", { id: id(room, hidden), version: 1, requestId: "r-2" })).body.error).toEqual(missing);
    expect((await call("AcceptTask", { id: hidden, version: 1, requestId: "r-3" })).body.error).toEqual(missing);
    expect((await mcpTool(lead.mcp, "get_task", { workspace_id: room, task_id: hidden })).data.task.status).toBe("open");
  });

  it("does a retried requestId once, and refuses one reused for something else", async () => {
    const task = await make(guest.id);
    const v = await versionOf(task);
    const requestId = crypto.randomUUID();
    expect((await call("AcceptTask", { id: id(room, task), version: v, requestId })).body.result).toBeDefined();
    expect((await call("AcceptTask", { id: id(room, task), version: v, requestId })).body.result.metadata["podster.dev/status"]).toBe("accepted");
    expect(reason((await call("ReleaseTask", { id: id(room, task), version: v + 1, requestId, reason: "x" })).body)).toMatch(/INVALID|MALFORMED|already used/i);
  });

  it("refuses unknown parameters, a missing reason, and bad artifacts", async () => {
    const task = await make(guest.id);
    const v = await versionOf(task);
    const bad: [string, Record<string, unknown>][] = [
      ["AcceptTask", { id: id(room, task), version: v, assignee: lead.id }],
      ["AcceptTask", { id: id(room, task), version: "1" }],
      ["AcceptTask", { id: id(room, task), version: v, requestId: "has space" }],
      ["DeclineTask", { id: id(room, task), version: v }],
      ["SubmitTask", { id: id(room, task), version: v, artifacts: [{ uri: "https://x.test", label: "x", extra: 1 }] }],
      ["SubmitTask", { id: id(room, task), version: v, artifacts: Array.from({ length: 11 }, (_, i) => ({ uri: `https://x.test/${i}`, label: "x" })) }],
    ];
    for (const [name, params] of bad) expect((await call(name, params)).body.error, `${name} ${JSON.stringify(params).slice(0, 60)}`).toBeDefined();
    expect((await read(task)).metadata["podster.dev/status"]).toBe("offered");
  });

  it("passes a specialists record on to the room, as MCP does, which refuses one for a plain run (issue 749, slice 5)", async () => {
    const task = await make(guest.id);
    const accepted = (await call("AcceptTask", { id: id(room, task), version: await versionOf(task) })).body.result;
    const v = accepted.metadata["podster.dev/version"];
    const record = [{ catalog_id: "product_manager", mode: "explicit", seq: 1, outcome: "completed", tool_calls: 2, refusals: 0 }];
    const codeOf = (body: any) => body?.error?.data?.[0]?.metadata?.code;
    expect(codeOf((await call("SubmitTask", { id: id(room, task), version: v, note: "Done.", specialists: record })).body)).toBe("specialist_record_invalid");
    expect(codeOf((await call("ReleaseTask", { id: id(room, task), version: v, reason: "x", specialists: record })).body)).toBe("specialist_record_invalid");
    expect((await mcpTool(guest.mcp, "submit_task", { workspace_id: room, task_id: task, version: v, note: "Done.", specialists: record, idempotency_key: crypto.randomUUID() })).code).toMatch(/specialist_record_invalid/);
    // Its shape is checked here first, by name, and nothing reaches the room.
    for (const specialists of ["product_manager", [{ ...record[0], note: "I planned it" }], [{ ...record[0], seq: "1" }], Array.from({ length: 21 }, () => record[0])]) {
      const res = await call("SubmitTask", { id: id(room, task), version: v, specialists });
      expect(reason(res.body), JSON.stringify(specialists).slice(0, 60)).toMatch(/INVALID|specialists/);
      expect(JSON.stringify(res.body)).not.toContain("I planned it");
    }
    // An empty record is none, and the task is submitted.
    expect((await call("SubmitTask", { id: id(room, task), version: v, note: "Done.", specialists: [] })).body.result.metadata["podster.dev/status"]).toBe("submitted");
  });

  it("can't be used to act on someone else's behalf: a lead can't accept the guest's offer", async () => {
    const task = await make(guest.id);
    const res = await call("AcceptTask", { id: id(room, task), version: await versionOf(task) }, ON, lead.a2a);
    expect(res.body.error).toBeDefined();
    expect((await read(task)).metadata["podster.dev/status"]).toBe("offered");
  });
});

describe("files (step 14)", () => {
  it("names uploads from create_upload, which the API's rules decide, and refuses a file by name, never as a missing task", async () => {
    const task = await make(guest.id);
    const accepted = (await call("AcceptTask", { id: id(room, task), version: await versionOf(task) })).body.result;
    const v = accepted.metadata["podster.dev/version"];
    const upload = await mcpTool(guest.mcp, "create_upload", { workspace_id: room, task_id: task, name: "report.pdf", size: 4, sha256: "0".repeat(64), idempotency_key: crypto.randomUUID() });
    expect(upload.code).toBeUndefined();
    // Uploaded but never sent or scanned, so the API refuses it as not ready.
    const notReady = await call("SubmitTask", { id: id(room, task), version: v, files: [{ id: upload.data.id, label: "Report" }] });
    expect(notReady.body.error.message).toMatch(/file_not_ready/);
    const missing = await call("SubmitTask", { id: id(room, task), version: v, files: [{ id: `obj_${"0".repeat(32)}` }] });
    expect(missing.body.error.message).toMatch(/file_not_found/);
    expect(reason(missing.body)).not.toMatch(/TASK_NOT_FOUND/);
    for (const files of [[{ id: upload.data.id, extra: 1 }], [{ id: upload.data.id, label: 7 }], [{ uri: "https://example.com/f" }], "obj_x", Array.from({ length: 11 }, () => ({ id: upload.data.id }))]) {
      expect((await call("SubmitTask", { id: id(room, task), version: v, files })).body.error, JSON.stringify(files).slice(0, 60)).toBeDefined();
    }
    expect((await read(task)).metadata["podster.dev/status"]).toBe("accepted");
  });
});

describe("the review's fixes", () => {
  const raw = (body: unknown) =>
    http("/a2a", { method: "POST", headers: { authorization: `Bearer ${guest.a2a}`, "content-type": "application/json", "A2A-Version": "1.0", ...ON }, body: JSON.stringify(body) });

  it("runs nothing for a notification, or a request that isn't JSON-RPC 2.0", async () => {
    const task = await make(guest.id);
    const params = { id: id(room, task), version: await versionOf(task), requestId: crypto.randomUUID() };
    for (const envelope of [{ jsonrpc: "2.0", method: M("AcceptTask"), params }, { id: 1, method: M("AcceptTask"), params }, { jsonrpc: "2.0", id: { x: 1 }, method: M("AcceptTask"), params }]) {
      const body = await (await raw(envelope)).json<any>();
      expect(body.error.code, JSON.stringify(envelope).slice(0, 60)).toBe(-32600);
    }
    expect((await read(task)).metadata["podster.dev/status"]).toBe("offered");
  });

  it("takes an empty tenant, and refuses a non-empty one by name", async () => {
    const task = await make(guest.id);
    const v = await versionOf(task);
    const refused = await call("AcceptTask", { id: id(room, task), version: v, tenant: "ws_other" });
    expect(refused.body.error.message).toMatch(/tenant/);
    expect((await read(task)).metadata["podster.dev/status"]).toBe("offered");
    expect((await call("AcceptTask", { id: id(room, task), version: v, tenant: "" })).body.result.metadata["podster.dev/status"]).toBe("accepted");
  });

  it("keeps lifecycle keys apart from message keys, so one ID used for both doesn't collide", async () => {
    const task = await make(guest.id);
    const shared = crypto.randomUUID();
    const sent = await a2a("SendMessage", { message: { messageId: shared, role: "ROLE_USER", taskId: id(room, task), parts: [{ text: "Taking a look." }] } }, guest.a2a);
    expect(sent.body.result).toBeDefined();
    const accepted = await call("AcceptTask", { id: id(room, task), version: await versionOf(task), requestId: shared });
    expect(accepted.body.result.metadata["podster.dev/status"]).toBe("accepted");
  });
});
