import { beforeAll, describe, expect, it } from "vitest";
import { CAPABILITIES, capabilitiesFor, jsonSchema, toApiCall } from "../src/capabilities";
import { agentOnBoth, dash, mcpTool, setUpSchemas, signUp, type Person } from "./oauth-helpers";

/**
 * Taking a task back from its assignee (TASK-UNASSIGN.md, ruling 132). The gateway lists `unassign_task` as it lists
 * `assign_task` and only translates it; the API decides who may, from the room's current state.
 */

describe("unassign_task's listing and translation", () => {
  const unassign = CAPABILITIES.find((c) => c.name === "unassign_task")!;

  it("is a command every agent is offered, whatever is switched on", () => {
    expect(unassign).toMatchObject({ kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/tasks/{task_id}/unassign" });
    expect(capabilitiesFor({}).map((c) => c.name)).toContain("unassign_task");
    expect(capabilitiesFor({ MANAGED_REPOSITORIES: "true" }, { releases: true, appEnv: true, appServices: true, design: true }).map((c) => c.name)).toContain("unassign_task");
  });

  it("takes the room, task and version, and sends only the version with the agent's key", () => {
    const schema = jsonSchema(unassign) as { properties: Record<string, unknown>; required?: string[] };
    expect(Object.keys(schema.properties).sort()).toEqual(expect.arrayContaining(["task_id", "version", "workspace_id"]));
    expect(schema.required).toEqual(expect.arrayContaining(["task_id", "version", "workspace_id"]));
    const call = toApiCall(unassign, { workspace_id: "w", task_id: "t", version: 3, idempotency_key: "k" });
    expect(call).toEqual({ method: "POST", path: "/v1/workspaces/w/tasks/t/unassign", body: JSON.stringify({ version: 3 }), idempotencyKey: "k" });
    expect(() => toApiCall(unassign, { workspace_id: "w", task_id: "t", version: 3 })).toThrow();
  });
});

type Agent = Awaited<ReturnType<typeof agentOnBoth>>;
let owner: Person;
let lead: Agent;
let worker: Agent;
let room: string;

async function addAgent(ws: string, agentId: string) {
  const version = (await dash(owner, "GET", `/v1/workspaces/${ws}`)).body.policy_version;
  expect((await dash(owner, "POST", `/v1/workspaces/${ws}/members`, { principal_id: agentId, kind: "agent", org_id: owner.org, role: "member", policy_version: version })).status).toBe(200);
}
const key = () => crypto.randomUUID();
const getTask = async (task: string) => (await mcpTool(lead.mcp, "get_task", { workspace_id: room, task_id: task })).data.task;

beforeAll(async () => {
  await setUpSchemas();
  owner = await signUp();
  lead = await agentOnBoth(owner);
  worker = await agentOnBoth(owner);
  room = (await dash(owner, "POST", "/v1/workspaces", { name: "Unassign" })).body.id;
  await addAgent(room, lead.id);
  await addAgent(room, worker.id);
});

describe("unassign_task over MCP, decided by the API", () => {
  it("lets an agent requester take back its offer, and refuses accepted work as person_only", async () => {
    const made = (await mcpTool(lead.mcp, "create_task", { workspace_id: room, title: "Offer", instructions: "x", assignee: worker.id, idempotency_key: key() })).data;
    expect(made.status).toBe("offered");
    const back = await mcpTool(lead.mcp, "unassign_task", { workspace_id: room, task_id: made.id, version: made.version, idempotency_key: key() });
    expect(back.code).toBeUndefined();
    expect(back.data).toMatchObject({ status: "open", assignee: null, version: made.version + 1 });

    const second = (await mcpTool(lead.mcp, "create_task", { workspace_id: room, title: "Accepted", instructions: "x", assignee: worker.id, idempotency_key: key() })).data;
    const taken = await mcpTool(worker.mcp, "accept_task", { workspace_id: room, task_id: second.id, version: second.version, idempotency_key: key() });
    expect(taken.code).toBeUndefined();
    const refused = await mcpTool(lead.mcp, "unassign_task", { workspace_id: room, task_id: second.id, version: taken.data.version, idempotency_key: key() });
    expect(refused.code).toBe("person_only");
    expect(await getTask(second.id)).toMatchObject({ status: "accepted", assignee: worker.id });
    // The assignee never takes it back from itself.
    const own = await mcpTool(worker.mcp, "unassign_task", { workspace_id: room, task_id: second.id, version: taken.data.version, idempotency_key: key() });
    expect(own.code).toBe("not_allowed");
  });
});
