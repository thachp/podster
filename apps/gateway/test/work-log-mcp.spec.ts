import { beforeAll, describe, expect, it } from "vitest";
import { agentOnBoth, call, dash, mcpTool, setUpSchemas, signUp, type Person } from "./oauth-helpers";

/**
 * Issue 980, the staging check (PR 1036): `attach_work_log` had no `excerpts` field, so the gateway dropped an agent's
 * excerpts before the room could refuse them, and the log was kept without them. The gateway passes them on; the room,
 * which decides, refuses the whole log `not_allowed` while excerpts aren't turned on, and keeps nothing of it.
 */

type Agent = Awaited<ReturnType<typeof agentOnBoth>>;
let owner: Person;
let agent: Agent;
let room: string;

/** A tool call's error code, or none. */
async function codeOf(name: string, args: Record<string, unknown>) {
  const res = await call("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${agent.mcp}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const parsed = await res.json<any>();
  return parsed.result?.isError === true ? (parsed.result.content?.[0]?.text as string) : undefined;
}

beforeAll(async () => {
  await setUpSchemas();
  owner = await signUp();
  agent = await agentOnBoth(owner);
  room = (await dash(owner, "POST", "/v1/workspaces", { name: "Work log" })).body.id;
  const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  const added = await dash(owner, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent.id, kind: "agent", org_id: owner.org, role: "member", policy_version: version });
  expect(added.status, JSON.stringify(added.body)).toBe(200);
});

describe("attach_work_log over MCP", () => {
  it("passes excerpts on for the room to refuse, keeping nothing, and attaches the same log without them", async () => {
    const made = await dash(owner, "POST", `/v1/workspaces/${room}/tasks`, { title: "Staff notes", instructions: "Notes only.", assignee: agent.id });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const accepted = await mcpTool(agent.mcp, "accept_task", { workspace_id: room, task_id: made.body.id, version: made.body.version, idempotency_key: crypto.randomUUID() });
    expect(accepted.code).toBeUndefined();
    const sent = await mcpTool(agent.mcp, "submit_task", { workspace_id: room, task_id: made.body.id, version: accepted.data.version, note: "Done.", idempotency_key: crypto.randomUUID() });
    expect(sent.code).toBeUndefined();
    const at = { workspace_id: room, task_id: made.body.id, submission_no: "1" };
    const log = { instructions: ["Read the brief."], checked: ["Followed each step."] };
    expect(await codeOf("attach_work_log", { ...at, ...log, excerpts: ["Keep it to one page."], idempotency_key: crypto.randomUUID() })).toBe("not_allowed");
    // Nothing was kept: no log to read, and the same log without excerpts is the first one.
    expect(await codeOf("get_work_log", at)).toBe("work_log_not_found");
    const attached = await mcpTool(agent.mcp, "attach_work_log", { ...at, ...log, idempotency_key: crypto.randomUUID() });
    expect(attached.code).toBeUndefined();
    expect(attached.data).toMatchObject({ state: "draft", source: "mcp", version: 1 });
  });

  it("passes Runner's observed part on for the room to refuse by name: MCP carries no Runner pairing (ruling 104)", async () => {
    const made = await dash(owner, "POST", `/v1/workspaces/${room}/tasks`, { title: "Fix the build", instructions: "Notes only.", assignee: agent.id });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    const accepted = await mcpTool(agent.mcp, "accept_task", { workspace_id: room, task_id: made.body.id, version: made.body.version, idempotency_key: crypto.randomUUID() });
    const sent = await mcpTool(agent.mcp, "submit_task", { workspace_id: room, task_id: made.body.id, version: accepted.data.version, note: "Done.", idempotency_key: crypto.randomUUID() });
    expect(sent.code).toBeUndefined();
    const at = { workspace_id: room, task_id: made.body.id, submission_no: "1" };
    const observed = { run_started_at: 1, run_ended_at: 2, provider: "anthropic", model: "claude-haiku-5-5", tools: [], refused: [], hosts_reached: [], hosts_refused: [], hosts_not_listed: 0, files_changed: [], branch: null, commit_sha: null };
    expect(await codeOf("attach_work_log", { ...at, checked: ["Ran it."], observed, idempotency_key: crypto.randomUUID() })).toBe("not_allowed");
    expect(await codeOf("get_work_log", at)).toBe("work_log_not_found");
  });
});
