import { env, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// The older command bodies that used to ignore a field they don't name now refuse it with `invalid_argument`, as their
// contracts' `additionalProperties: false` says (architect 2026-12-13): `createWorkspace`, `createTask` and every task verb.
// A refused command changes nothing, and the same body without the extra field goes through.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const ORG = "org_cb";
const OWNER: Who = { id: "per_cb_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const WORKER: Who = { id: "agt_cb_worker", org: ORG };
const CHECKER: Who = { id: "agt_cb_checker", org: ORG };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "person"
    ? { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }
    : { kind: "agent", org: who.org, gen: 1 };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let keys = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `cb-key-${++keys}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
const must = async (who: Who, method: string, path: string, body?: unknown) => {
  const res = await api(who, method, path, body);
  expect(res.status, `${method} ${path}: ${res.text}`).toBe(200);
  return res.body;
};

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const made: string[] = [];
afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const agent of [WORKER, CHECKER]) await must(OWNER, "PUT", `/v1/agents/${agent.id}`, { org_id: ORG, name: agent.id });
});

/** A room the owner made, with both agents as members. */
async function room() {
  const created = await must(OWNER, "POST", "/v1/workspaces", { name: "Closed bodies" });
  const id: string = created.id;
  made.push(id);
  await manualAlarms(stub(id));
  for (const agent of [WORKER, CHECKER]) {
    const { policy_version } = await must(OWNER, "GET", `/v1/workspaces/${id}`);
    await must(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: agent.id, kind: "agent", org_id: ORG, role: "member", policy_version });
  }
  return { id, tasks: `/v1/workspaces/${id}/tasks` };
}

/** The task as getTask answers it, whether it comes as the answer or inside it. */
const read = async (tasks: string, taskId: string) => {
  const answer = await must(OWNER, "GET", `${tasks}/${taskId}`);
  return answer.task ?? answer;
};

/** Refuses `body` with one more field, leaving the task as it was, then takes `body` itself. */
async function refusesExtraThenTakes(who: Who, tasks: string, taskId: string, verb: string, body: object) {
  const before = await read(tasks, taskId);
  const refused = await api(who, "POST", `${tasks}/${taskId}/${verb}`, { ...body, owner: OWNER.id });
  expect([refused.status, refused.code], `${verb}: ${refused.text}`).toEqual([400, "invalid_argument"]);
  const after = await read(tasks, taskId);
  expect([after.version, after.status], verb).toEqual([before.version, before.status]);
  return must(who, "POST", `${tasks}/${taskId}/${verb}`, body);
}

describe("command bodies refuse a field they don't name", () => {
  it("createWorkspace: a visibility, owner or misspelt goal is refused, and no room is made", async () => {
    const listed = async () => (await must(OWNER, "GET", "/v1/workspaces")).workspaces.length as number;
    const rooms = await listed();
    for (const extra of [{ visibility: "public" }, { owner: "per_cb_someone" }, { goals: "A misspelt goal" }]) {
      const refused = await api(OWNER, "POST", "/v1/workspaces", { name: "Not made", ...extra });
      expect([refused.status, refused.code], JSON.stringify(extra)).toEqual([400, "invalid_argument"]);
    }
    expect(await listed()).toBe(rooms);
    await room();
  });

  it("createTask: an unnamed field is refused and makes no task; the named ones still make one", async () => {
    const { tasks } = await room();
    for (const extra of [{ requester: WORKER.id }, { status: "completed" }, { acceptance: "A misspelt field" }]) {
      const refused = await api(OWNER, "POST", tasks, { title: "Write it", instructions: "Write the note.", ...extra });
      expect([refused.status, refused.code], JSON.stringify(extra)).toEqual([400, "invalid_argument"]);
    }
    expect((await must(OWNER, "GET", tasks)).tasks).toEqual([]);
    const task = await must(OWNER, "POST", tasks, { title: "Write it", instructions: "Write the note.", acceptance_criteria: "- A note", assignee: WORKER.id, reviewer: CHECKER.id, due_at: null, no_code: false });
    expect([task.status, task.assignee, task.reviewer]).toEqual(["offered", WORKER.id, CHECKER.id]);
  });

  it("every task verb refuses an unnamed field and changes nothing, then takes its own fields", async () => {
    const { tasks } = await room();
    let task = await must(OWNER, "POST", tasks, { title: "Write it", instructions: "Write the note." });
    task = await refusesExtraThenTakes(OWNER, tasks, task.id, "set-reviewer", { version: task.version, reviewer: CHECKER.id });
    task = await refusesExtraThenTakes(OWNER, tasks, task.id, "assign", { version: task.version, assignee: WORKER.id, specialist: null });
    // `reason` is in accept's contract, and agents' accept_task passes it on.
    task = await refusesExtraThenTakes(WORKER, tasks, task.id, "accept", { version: task.version, reason: "Mine." });
    task = await refusesExtraThenTakes(WORKER, tasks, task.id, "submit", { version: task.version, note: "Done.", artifacts: [], specialists: null });
    task = await refusesExtraThenTakes(CHECKER, tasks, task.id, "request-changes", { submission_no: task.submission_no, reason: "Say more." });
    task = await must(WORKER, "POST", `${tasks}/${task.id}/submit`, { version: task.version, note: "Done, with more." });
    task = await refusesExtraThenTakes(CHECKER, tasks, task.id, "verify", { submission_no: task.submission_no, self_review_acknowledged: false });
    expect(task.status).toBe("completed");

    let other = await must(OWNER, "POST", tasks, { title: "Another", instructions: "Write another.", assignee: WORKER.id });
    other = await refusesExtraThenTakes(OWNER, tasks, other.id, "set-requester", { version: other.version, requester: CHECKER.id });
    other = await refusesExtraThenTakes(WORKER, tasks, other.id, "decline", { version: other.version, reason: "Not now." });
    other = await must(OWNER, "POST", `${tasks}/${other.id}/assign`, { version: other.version, assignee: WORKER.id });
    other = await must(WORKER, "POST", `${tasks}/${other.id}/accept`, { version: other.version });
    other = await refusesExtraThenTakes(WORKER, tasks, other.id, "release", { version: other.version, reason: "Can't finish.", specialists: [] });
    other = await refusesExtraThenTakes(OWNER, tasks, other.id, "cancel", { version: other.version, reason: "Not needed." });
    expect(other.status).toBe("canceled");
  });
});
