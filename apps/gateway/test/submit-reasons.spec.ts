import { beforeAll, describe, expect, it } from "vitest";
import { capabilitiesFor, InvalidArguments, invalidArgumentsReason, refusalReason } from "../src/capabilities";
import { agentOnBoth, call, dash, mcpTool, setUpSchemas, signUp, type Person } from "./oauth-helpers";

/**
 * Issue 870: `submit_task` answered a bare `invalid_argument`. The API now names the refused field and the rule it broke
 * in `error.details`, and MCP's tool result passes that on as a second text after the code, never anything the agent sent.
 */

type Agent = Awaited<ReturnType<typeof agentOnBoth>>;
let owner: Person;
let agent: Agent;
let room: string;

/** A tool call with every text of its result, so the reason after the code is seen. */
async function texts(name: string, args: Record<string, unknown>) {
  const res = await call("/mcp", {
    method: "POST",
    headers: { authorization: `Bearer ${agent.mcp}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const parsed = await res.json<any>();
  return { isError: parsed.result?.isError === true, texts: (parsed.result?.content ?? []).map((c: { text: string }) => c.text) as string[] };
}

async function acceptedTask() {
  const made = await dash(owner, "POST", `/v1/workspaces/${room}/tasks`, { title: "Recommend fallback", instructions: "A design note only.", assignee: agent.id });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  const accepted = await mcpTool(agent.mcp, "accept_task", { workspace_id: room, task_id: made.body.id, version: made.body.version, idempotency_key: crypto.randomUUID() });
  expect(accepted.code).toBeUndefined();
  return { task: made.body.id as string, version: accepted.data.version as number };
}

beforeAll(async () => {
  await setUpSchemas();
  owner = await signUp();
  agent = await agentOnBoth(owner);
  room = (await dash(owner, "POST", "/v1/workspaces", { name: "Reasons" })).body.id;
  const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  const added = await dash(owner, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent.id, kind: "agent", org_id: owner.org, role: "member", policy_version: version });
  expect(added.status, JSON.stringify(added.body)).toBe(200);
});

describe("submit_task's refusals over MCP", () => {
  it("pass each field and rule on to the agent after the code, and echo nothing it sent", async () => {
    const t = await acceptedTask();
    const at = { workspace_id: room, task_id: t.task, version: t.version };
    const cases: [Record<string, unknown>, object][] = [
      [{ note: "fallback ".repeat(2000) }, { field: "note", rule: "too_long", max: 16384 }],
      [{ note: "   " }, { field: "artifacts", rule: "nothing_submitted" }],
      [{ note: "Fallback.", artifacts: [{ uri: "http://example.test/fallback", label: "fallback" }] }, { field: "artifacts.uri", rule: "https_link", max: 2048 }],
      [{ note: "Fallback.", artifacts: [{ uri: "https://example.test/fallback", label: " " }] }, { field: "artifacts.label", rule: "text", max: 256 }],
      [{ note: "Fallback.", commit_sha: "" }, { field: "commit_sha", rule: "text", max: 128 }],
      [{ note: "Fallback.", files: [{ id: "obj_fallback", label: "" }] }, { field: "files.label", rule: "text", max: 256 }],
    ];
    for (const [args, details] of cases) {
      const got = await texts("submit_task", { ...at, ...args, idempotency_key: crypto.randomUUID() });
      expect(got.isError).toBe(true);
      // The code stays the first text, alone, as before.
      expect(got.texts[0]).toBe("invalid_argument");
      const reason = JSON.parse(got.texts[1]);
      expect(reason.details, JSON.stringify(details)).toEqual(details);
      expect(typeof reason.message).toBe("string");
      expect(got.texts.join(" ")).not.toContain("allback");
    }
    // A refusal with no details is the code alone.
    const stale = await texts("submit_task", { ...at, version: t.version + 5, note: "Fallback.", idempotency_key: crypto.randomUUID() });
    expect(stale.texts).toEqual(["version_conflict"]);
    // The task is still waiting for a submission, and a good one goes through.
    const sent = await mcpTool(agent.mcp, "submit_task", { ...at, note: "Fallback goes in the router.", idempotency_key: crypto.randomUUID() });
    expect(sent.code).toBeUndefined();
    expect(sent.data.status).toBe("submitted");
  });

  it("refuses an unknown key inside artifacts, files or specialists before any API call, naming it, instead of dropping it", async () => {
    const t = await acceptedTask();
    const at = { workspace_id: room, task_id: t.task, version: t.version };
    const record = { catalog_id: "product_manager", mode: "explicit", seq: 1, outcome: "completed", tool_calls: 2, refusals: 0 };
    const cases: [string, Record<string, unknown>][] = [
      ["submit_task", { note: "Fallback.", artifacts: [{ uri: "https://example.test/fallback", label: "fallback", unknown_artifact_key: "x" }] }],
      ["submit_task", { note: "Fallback.", files: [{ id: "obj_fallback", unknown_file_key: "x" }] }],
      ["submit_task", { note: "Fallback.", specialists: [{ ...record, unknown_specialist_key: "x" }] }],
      ["release_task", { reason: "Not mine.", specialists: [{ ...record, unknown_specialist_key: "x" }] }],
    ];
    for (const [name, args] of cases) {
      const got = await texts(name, { ...at, ...args, idempotency_key: crypto.randomUUID() });
      const key = Object.keys(Object.values(args).find(Array.isArray)![0]).find((k) => k.startsWith("unknown_"))!;
      expect(got.isError, `${name} ${key}`).toBe(true);
      // The SDK's own refusal, so nothing reached the API: a dropped key would have answered from the room instead.
      expect(got.texts[0], `${name} ${key}`).toMatch(/Input validation error/);
      expect(got.texts[0], `${name} ${key}`).toContain(key);
    }
    // Nothing changed the task: it still takes a well-formed submission at the same version.
    const sent = await mcpTool(agent.mcp, "submit_task", { ...at, note: "Fallback goes in the router.", artifacts: [{ uri: "https://example.test/fallback", label: "fallback" }], idempotency_key: crypto.randomUUID() });
    expect(sent.code).toBeUndefined();
    expect(sent.data.status).toBe("submitted");
  });

  it("refuses an unknown top-level argument on any tool before any API call, naming it, instead of dropping it", async () => {
    const t = await acceptedTask();
    const at = { workspace_id: room, task_id: t.task, version: t.version };
    const cases: [string, Record<string, unknown>][] = [
      ["submit_task", { ...at, note: "Fallback.", idempotency_key: crypto.randomUUID(), unknown_submit_key: "x" }],
      ["get_task", { workspace_id: room, task_id: t.task, unknown_read_key: "x" }],
    ];
    for (const [name, args] of cases) {
      const key = Object.keys(args).find((k) => k.startsWith("unknown_"))!;
      const got = await texts(name, args);
      expect(got.isError, name).toBe(true);
      // The SDK's own refusal, raised while parsing the arguments, so the handler and the API never ran.
      expect(got.texts[0], name).toMatch(/Input validation error/);
      expect(got.texts[0], name).toContain(key);
    }
    // Both tools still take a well-formed call, and the task is still waiting at the same version.
    const read = await mcpTool(agent.mcp, "get_task", { workspace_id: room, task_id: t.task });
    expect(read.code).toBeUndefined();
    expect(read.data.task.version).toBe(t.version);
    const sent = await mcpTool(agent.mcp, "submit_task", { ...at, note: "Fallback goes in the router.", idempotency_key: crypto.randomUUID() });
    expect(sent.code).toBeUndefined();
    expect(sent.data.status).toBe("submitted");
  });

  it("says the note's limit and the commit rule in the tool's own schema", () => {
    const submit = capabilitiesFor({ MANAGED_REPOSITORIES: "true" }).find((c) => c.name === "submit_task")!;
    expect(submit.fields!.note.description).toContain("16384 bytes");
    expect(submit.fields!.commit_sha.description).toContain("linked repository");
  });
});

describe("refusalReason", () => {
  it("passes on only an API refusal's message and details, and only when it has details", () => {
    const linked = { code: "invalid_argument", message: "Required because this task has a linked repository.", details: { field: "commit_sha", rule: "required_for_linked_repository" }, extra: "dropped" };
    expect(JSON.parse(refusalReason(linked)!)).toEqual({ message: linked.message, details: linked.details });
    for (const none of [undefined, null, "invalid_argument", { code: "invalid_argument", message: "invalid_argument" }, { code: "x", details: [1] }, { code: "x", details: "text" }]) {
      expect(refusalReason(none), JSON.stringify(none)).toBeUndefined();
    }
    expect(JSON.parse(invalidArgumentsReason(new InvalidArguments("idempotency_key")))).toEqual({ details: { field: "idempotency_key", rule: "required" } });
  });
});
