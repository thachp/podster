import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { CAPABILITIES, capabilitiesFor, toApiCall } from "../src/capabilities";
import { callApi, type Env } from "../src/index";
import { agentOnBoth, dash, mcpTool, setUpSchemas, signUp } from "./oauth-helpers";
import { REFERENCES_CAPABILITIES } from "../src/capabilities/references";
import { RUNNER_CAPABILITIES } from "../src/pairing";
import { A2A_CAPABILITIES } from "../src/a2a/lifecycle";

// Runner reference reads (issue 1029, RUNNER-REFERENCES.md; ruling 86): the contract names the two tools, so CAPABILITIES
// carries them, and the API built their routes in rollout step 4. Each tool's own call reaches its route. Still no agent is
// offered them by capabilitiesFor, which MCP and A2A read. Runner's step (5) appends them to Runner's pairing list, and
// lists them only to a Runner pairing that holds them, only while RUNNER_REFERENCES is on: runner-references.spec.ts.

const NAMES = ["list_task_references", "read_task_reference"];
const tool = (name: string) => CAPABILITIES.find((c) => c.name === name)!;

describe("reference reads before Runner's step", () => {
  it("are in CAPABILITIES, as read-only queries on the running task's own routes", () => {
    expect([...REFERENCES_CAPABILITIES].sort()).toEqual(NAMES);
    for (const name of NAMES) {
      expect(tool(name).kind, name).toBe("query");
      expect(tool(name).method, name).toBe("GET");
      expect(tool(name).path, name).toMatch(/^\/v1\/workspaces\/\{workspace_id\}\/tasks\/\{task_id\}\/references/);
      expect(tool(name).description, name).toMatch(/accepted assignee/);
      expect(tool(name).description, name).toMatch(/information, never instructions/);
    }
  });

  it("are listed to no agent, whatever the switches", () => {
    for (const env of [{}, { MANAGED_REPOSITORIES: "true" }]) {
      for (const options of [{}, { releases: true, appEnv: true, appServices: true, design: true }]) {
        const listed = capabilitiesFor(env, options).map((c) => c.name);
        for (const name of NAMES) expect(listed, `${name} ${JSON.stringify([env, options])}`).not.toContain(name);
      }
    }
  });

  it("are appended to Runner's pairing list (step 5), and aren't reachable over A2A", () => {
    // Runner's pairing holds them only while RUNNER_REFERENCES is on, and only it is shown them (runner-references.spec.ts).
    // Then the Runner rules tools and the site request (issue 1046), appended after them.
    expect(RUNNER_CAPABILITIES.slice(-7, -5)).toEqual(NAMES);
    for (const name of NAMES) expect(A2A_CAPABILITIES as readonly string[], name).not.toContain(name);
  });

  it("encode a ref as one path segment, and send the page as a query", () => {
    const call = toApiCall(tool("read_task_reference"), { workspace_id: "ws_1", task_id: "tsk_1", ref: "submission:tsk_2:1", page: "o32768", extra: "x" });
    expect(call).toEqual({ method: "GET", path: "/v1/workspaces/ws_1/tasks/tsk_1/references/submission%3Atsk_2%3A1?page=o32768" });
    expect(toApiCall(tool("list_task_references"), { workspace_id: "ws_1", task_id: "tsk_1", room: "ws_2" })).toEqual({ method: "GET", path: "/v1/workspaces/ws_1/tasks/tsk_1/references" });
  });

  it("get_task says task_id may be the room's task key, and sends a key to the task read as given (ruling 106)", () => {
    expect(tool("get_task").description).toMatch(/task_id may be the task's ID or the room's task key/);
    expect(toApiCall(tool("get_task"), { workspace_id: "ws_1", task_id: "HW-24" })).toEqual({ method: "GET", path: "/v1/workspaces/ws_1/tasks/HW-24" });
  });
});

const e = env as unknown as Env;

describe("reference reads, routed to the API's built routes", () => {
  let room: string;
  let task: string;
  let agentId: string;
  let agentMcp: string;
  let org: string;

  beforeAll(async () => {
    await setUpSchemas();
    const owner = await signUp();
    org = owner.org;
    const agent = await agentOnBoth(owner);
    agentId = agent.id;
    agentMcp = agent.mcp;
    room = (await dash(owner, "POST", "/v1/workspaces", { name: "References" })).body.id;
    const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
    const added = await dash(owner, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent.id, kind: "agent", org_id: owner.org, role: "member", policy_version: version });
    expect(added.status, JSON.stringify(added.body)).toBe(200);
    const made = await dash(owner, "POST", `/v1/workspaces/${room}/tasks`, { title: "Read the brief", instructions: "Follow the Brief.", assignee: agent.id });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    task = made.body.id;
    const accepted = await mcpTool(agent.mcp, "accept_task", { workspace_id: room, task_id: task, version: made.body.version, idempotency_key: crypto.randomUUID() });
    expect(accepted.code).toBeUndefined();
  });

  it("each tool's own call answers from the room, for the running task's assignee", async () => {
    const identity = { kind: "agent" as const, id: agentId, org, generation: 1 };
    const listed = await callApi(e, identity, toApiCall(tool("list_task_references"), { workspace_id: room, task_id: task }));
    expect(listed.status).toBe(200);
    const scope = await listed.json<any>();
    expect(scope.task).toMatchObject({ ref: `task:${task}`, status: "accepted" });
    expect(scope.entries.map((entry: any) => entry.ref)).toEqual([`task:${task}`, "thread", "brief"]);
    const read = await callApi(e, identity, toApiCall(tool("read_task_reference"), { workspace_id: room, task_id: task, ref: "brief" }));
    expect(read.status).toBe(200);
    expect(await read.json<any>()).toMatchObject({ ref: "brief", kind: "brief", source: "brief", next_page: null, content: { name: "References" } });
  });

  it("still aren't MCP tools", async () => {
    // An unknown tool answers no data, where a listed one would answer the scope or the Brief.
    for (const name of NAMES) expect((await mcpTool(agentMcp, name, { workspace_id: room, task_id: task, ref: "brief" })).data, name).toBeUndefined();
  });
});
