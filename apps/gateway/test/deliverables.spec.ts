import { beforeAll, describe, expect, it } from "vitest";
import { CAPABILITIES, jsonSchema, toApiCall } from "../src/capabilities";
import { agentOnBoth, call, dash, mcpTool, setUpSchemas, signUp, type Person } from "./oauth-helpers";

// A task's Deliverable over MCP (issue 977, DELIVERABLES.md section 9.2; slice V3). The gateway carries create_task's and
// update_task's two fields to the API as given and get_task's answer back; the room decides whether they hold, whether it
// requires one, and what a change does. The gateway decides nothing.

const tool = (name: string) => CAPABILITIES.find((c) => c.name === name)!;

describe("the tools' fields", () => {
  it("are optional on create_task and update_task, with update_task's text nullable, and say a deliverable grants nothing", () => {
    for (const name of ["create_task", "update_task"]) {
      const schema = jsonSchema(tool(name)) as { properties: Record<string, any>; required?: string[] };
      expect(schema.properties.deliverable_types.type, name).toBe("array");
      expect(schema.properties.deliverable_types.items.type, name).toBe("string");
      expect(schema.properties.deliverable_types.description, name).toMatch(/pull_request.*other/);
      expect(schema.required ?? [], name).not.toContain("deliverable_types");
      expect(schema.required ?? [], name).not.toContain("deliverable_text");
      expect(tool(name).description, name).toMatch(/grants nothing/);
    }
    expect(JSON.stringify((jsonSchema(tool("update_task")) as any).properties.deliverable_text)).toMatch(/null/);
    expect(tool("create_task").description).toMatch(/deliverable_types is required/);
    expect(tool("get_task").description).toMatch(/deliverable_types and deliverable_text/);
  });

  it("are copied to the API's body as given, null included, and left out when not given", () => {
    const create = toApiCall(tool("create_task"), { workspace_id: "w", title: "T", instructions: "I", deliverable_types: ["merge", "note"], deliverable_text: "x", idempotency_key: "k" });
    // An unknown code goes on as sent: the room refuses it, not the gateway.
    expect(JSON.parse(create.body!)).toEqual({ title: "T", instructions: "I", deliverable_types: ["merge", "note"], deliverable_text: "x" });
    const update = toApiCall(tool("update_task"), { workspace_id: "w", task_id: "t", version: 3, deliverable_types: [], deliverable_text: null, idempotency_key: "k" });
    expect(JSON.parse(update.body!)).toEqual({ version: 3, deliverable_types: [], deliverable_text: null });
    const plain = toApiCall(tool("create_task"), { workspace_id: "w", title: "T", instructions: "I", idempotency_key: "k" });
    expect(Object.keys(JSON.parse(plain.body!))).toEqual(["title", "instructions"]);
  });
});

type Agent = Awaited<ReturnType<typeof agentOnBoth>>;
let owner: Person;
let agent: Agent;
let room: string;

/** A tool call's whole result, for a refusal's details. */
async function raw(name: string, args: Record<string, unknown>) {
  const res = await call("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${agent.mcp}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return (await res.json<any>()).result;
}

beforeAll(async () => {
  await setUpSchemas();
  owner = await signUp();
  agent = await agentOnBoth(owner);
  room = (await dash(owner, "POST", "/v1/workspaces", { name: "Deliverables" })).body.id;
  const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  const added = await dash(owner, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent.id, kind: "agent", org_id: owner.org, role: "member", policy_version: version });
  expect(added.status, JSON.stringify(added.body)).toBe(200);
});

describe("over MCP, against the room", () => {
  it("creates, reads and updates a task's deliverable, and the room's refusals come back as its codes", async () => {
    // A person's task, read by the agent.
    const made = await dash(owner, "POST", `/v1/workspaces/${room}/tasks`, { title: "Design note", instructions: "Write it.", deliverable_types: ["document", "decision"], deliverable_text: "A decision and a note." });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect([made.body.deliverable_types, made.body.deliverable_text]).toEqual([["decision", "document"], "A decision and a note."]);
    const read = await mcpTool(agent.mcp, "get_task", { workspace_id: room, task_id: made.body.id });
    expect([read.data.task.deliverable_types, read.data.task.deliverable_text]).toEqual([["decision", "document"], "A decision and a note."]);
    expect(read.data.provenance.inputs.map((i: any) => i.input)).toContain("deliverable");
    // The agent may not edit a task it didn't request: the room says so.
    expect((await mcpTool(agent.mcp, "update_task", { workspace_id: room, task_id: made.body.id, version: made.body.version, deliverable_text: null, idempotency_key: crypto.randomUUID() })).code).toBe("not_allowed");
    // Its own task: made without a deliverable, then given one.
    const mine = await mcpTool(agent.mcp, "create_task", { workspace_id: room, title: "Mine", instructions: "Do it.", idempotency_key: crypto.randomUUID() });
    expect([mine.data.deliverable_types, mine.data.deliverable_text]).toEqual([[], null]);
    const changed = await mcpTool(agent.mcp, "update_task", { workspace_id: room, task_id: mine.data.id, version: mine.data.version, deliverable_types: ["note"], idempotency_key: crypto.randomUUID() });
    expect(changed.code).toBeUndefined();
    expect(changed.data.deliverable_types).toEqual(["note"]);
    const unknown = await raw("create_task", { workspace_id: room, title: "T", instructions: "I", deliverable_types: ["merge"], idempotency_key: crypto.randomUUID() });
    expect(unknown.isError).toBe(true);
    expect(JSON.stringify(unknown.content)).toContain("deliverable_type_unknown");

    // The room's owner turns the requirement on: a task without a deliverable is refused, naming the rule.
    const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
    const on = await dash(owner, "PUT", `/v1/workspaces/${room}/deliverables/settings`, { policy_version: version, enabled: true });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    const refused = await raw("create_task", { workspace_id: room, title: "T", instructions: "I", idempotency_key: crypto.randomUUID() });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toBe("invalid_argument");
    expect(JSON.stringify(refused.content)).toContain("deliverable_required");
  });
});
