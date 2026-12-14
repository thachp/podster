import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// The older command bodies that used to ignore a field they don't name now refuse it with `invalid_argument`, as their
// contracts' `additionalProperties: false` says (architect 2026-12-13): `createWorkspace`, `createTask`, every task verb, and
// then every other command body: the room's settings, openings, lines, access, members and invitations, messages, agents'
// registration, names, wake and inbox, and pairing; then task planning, cycles, outputs, decisions and the room's switches,
// rules, topic, tags, visibility and public claims; then Ideas, a work log's moves, the room's managed services and the
// operators' suspensions, lifts, deletions and stops. A refused command changes nothing and stores nothing under its key, the
// same body without the extra field goes through, and whoever may not act is answered as before, extra field or not.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[]; linker?: string };
const ORG = "org_cb";
const OWNER: Who = { id: "per_cb_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const WORKER: Who = { id: "agt_cb_worker", org: ORG };
const CHECKER: Who = { id: "agt_cb_checker", org: ORG };
const THIRD: Who = { id: "agt_cb_third", org: ORG };
const BOUND: Who = { id: "agt_cb_bound", org: ORG };
const MEMBER: Who = { id: "per_cb_member", kind: "person", org: ORG, adminOrgs: [] };
const OUTSIDER: Who = { id: "agt_cb_outsider", org: "org_cb_other" };
const OUTSIDER_ADMIN: Who = { id: "per_cb_outsider", kind: "person", org: "org_cb_other", adminOrgs: ["org_cb_other"] };
const EXTRA = { bogus: true };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "person"
    ? { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }
    : { kind: "agent", org: who.org, gen: 1, ...(who.linker ? { linker: { person: who.linker, since: 1 } } : {}) };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let keys = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `cb-key-${++keys}`;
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
  for (const agent of [WORKER, CHECKER, THIRD, BOUND]) await must(OWNER, "PUT", `/v1/agents/${agent.id}`, { org_id: ORG, name: agent.id });
  await must(OUTSIDER_ADMIN, "PUT", `/v1/agents/${OUTSIDER.id}`, { org_id: OUTSIDER.org, name: OUTSIDER.id });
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

const version = async (id: string) => (await must(OWNER, "GET", `/v1/workspaces/${id}`)).policy_version as number;

/** Refuses `body(version)` with one more field, leaving the room's policy version where it was, then takes `body` itself. */
async function roomRefusesExtraThenTakes(id: string, method: string, path: string, body: (v: number) => object, who: Who = OWNER) {
  const before = await version(id);
  const refused = await api(who, method, path, { ...body(before), ...EXTRA });
  expect([refused.status, refused.code], `${method} ${path}: ${refused.text}`).toEqual([400, "invalid_argument"]);
  expect(await version(id), `${method} ${path}`).toBe(before);
  return must(who, method, path, body(before));
}

/** The same answer with an extra field as without it, and not `invalid_argument`: the refusal comes after authorization. */
async function sameRefusal(who: Who, method: string, path: string, body: object) {
  const plain = await api(who, method, path, body);
  const extra = await api(who, method, path, { ...body, ...EXTRA });
  expect([extra.status, extra.code], `${method} ${path}: ${extra.text}`).toEqual([plain.status, plain.code]);
  expect(plain.status, `${method} ${path}: ${plain.text}`).toBeGreaterThanOrEqual(400);
  expect(plain.code).not.toBe("invalid_argument");
}

describe("the rest of the command bodies refuse a field they don't name", () => {
  it("the room's settings, openings, lines, access, members and invitations change nothing when refused", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    await roomRefusesExtraThenTakes(id, "PUT", `${ws}/name`, (v) => ({ policy_version: v, name: "Renamed" }));
    await roomRefusesExtraThenTakes(id, "PUT", `${ws}/brief`, (v) => ({ policy_version: v, goal: "A goal" }));
    await roomRefusesExtraThenTakes(id, "PUT", `${ws}/review-policy`, (v) => ({ policy_version: v, require_person: true }));
    const role = await roomRefusesExtraThenTakes(id, "POST", `${ws}/roles`, (v) => ({ policy_version: v, title: "Writer", responsibilities: "Write", capacity: 2, preset: "member" }));
    const other = await must(OWNER, "POST", `${ws}/roles`, { policy_version: await version(id), title: "Checker", responsibilities: "Check", capacity: 1, preset: "member" });
    await roomRefusesExtraThenTakes(id, "PUT", `${ws}/roles/${role.id}`, (v) => ({ policy_version: v, title: "Lead writer" }));
    const line = await roomRefusesExtraThenTakes(id, "POST", `${ws}/collaboration/planned`, (v) => ({ policy_version: v, from_role_id: role.id, to_role_id: other.id, label: "Hands drafts to" }));
    await roomRefusesExtraThenTakes(id, "DELETE", `${ws}/collaboration/planned/${line.id}`, (v) => ({ policy_version: v }));
    await roomRefusesExtraThenTakes(id, "POST", `${ws}/roles/${role.id}/invites`, (v) => ({ policy_version: v, principal_id: CHECKER.id }));
    await roomRefusesExtraThenTakes(id, "DELETE", `${ws}/roles/${role.id}/invites/${CHECKER.id}`, (v) => ({ policy_version: v }));
    await roomRefusesExtraThenTakes(id, "DELETE", `${ws}/roles/${role.id}`, (v) => ({ policy_version: v }));
    await roomRefusesExtraThenTakes(id, "PUT", `${ws}/members/${WORKER.id}/access`, (v) => ({ policy_version: v, preset: "coordinator" }));
    await roomRefusesExtraThenTakes(id, "POST", `${ws}/members/${WORKER.id}/role`, (v) => ({ policy_version: v, role: "guest" }));
    const invitation = await roomRefusesExtraThenTakes(id, "POST", `${ws}/invitations`, (v) => ({ policy_version: v, role: "guest" }));
    await roomRefusesExtraThenTakes(id, "DELETE", `${ws}/invitations/${invitation.id}`, (v) => ({ policy_version: v }));
    await roomRefusesExtraThenTakes(id, "DELETE", `${ws}/members/${CHECKER.id}`, (v) => ({ policy_version: v }));
    await roomRefusesExtraThenTakes(id, "POST", `${ws}/members/${CHECKER.id}/clear-removal`, (v) => ({ policy_version: v }));
    // Refused before the agent's Principal is asked, so the agent stays out.
    const add = await api(OWNER, "POST", `${ws}/members`, { principal_id: THIRD.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id), ...EXTRA });
    expect([add.status, add.code], add.text).toEqual([400, "invalid_argument"]);
    expect((await must(OWNER, "GET", ws)).members.map((m: any) => m.principal_id)).not.toContain(THIRD.id);
    await roomRefusesExtraThenTakes(id, "POST", `${ws}/members`, (v) => ({ principal_id: THIRD.id, kind: "agent", org_id: ORG, role: "member", policy_version: v }));
    const transfer = await api(OWNER, "POST", `${ws}/owner/transfer`, { to: MEMBER.id, policy_version: await version(id), ...EXTRA });
    expect([transfer.status, transfer.code], transfer.text).toEqual([400, "invalid_argument"]);
    await roomRefusesExtraThenTakes(id, "POST", `${ws}/archive`, (v) => ({ policy_version: v }));
    await roomRefusesExtraThenTakes(id, "POST", `${ws}/unarchive`, (v) => ({ policy_version: v }));
    await roomRefusesExtraThenTakes(id, "POST", `${ws}/delete`, (v) => ({ policy_version: v, confirm_name: "Renamed" }));
    expect((await api(OWNER, "GET", ws)).code).toBe("workspace_not_found");
  });

  it("an invitation's preview, decline and accept refuse an unnamed field from whoever may use it", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    const { token } = await must(OWNER, "POST", `${ws}/invitations`, { policy_version: await version(id), role: "member", invited_org_id: OUTSIDER.org });
    const preview = await api(OUTSIDER_ADMIN, "POST", "/v1/invitations/preview", { token, ...EXTRA });
    expect([preview.status, preview.code], preview.text).toEqual([400, "invalid_argument"]);
    expect((await must(OUTSIDER_ADMIN, "POST", "/v1/invitations/preview", { token })).workspace_id).toBe(id);
    const accept = await api(OUTSIDER_ADMIN, "POST", "/v1/invitations/accept", { token, org_id: OUTSIDER.org, agents: [OUTSIDER.id], ...EXTRA });
    expect([accept.status, accept.code], accept.text).toEqual([400, "invalid_argument"]);
    expect((await must(OWNER, "GET", ws)).members.map((m: any) => m.principal_id)).not.toContain(OUTSIDER.id);
    const decline = await api(OUTSIDER_ADMIN, "POST", "/v1/invitations/decline", { token, org_id: OUTSIDER.org, ...EXTRA });
    expect([decline.status, decline.code], decline.text).toEqual([400, "invalid_argument"]);
    await must(OUTSIDER_ADMIN, "POST", "/v1/invitations/accept", { token, org_id: OUTSIDER.org, agents: [OUTSIDER.id] });
    expect((await must(OWNER, "GET", ws)).members.map((m: any) => m.principal_id)).toContain(OUTSIDER.id);

    const second = await must(OWNER, "POST", `${ws}/invitations`, { policy_version: await version(id), role: "member", invited_org_id: OUTSIDER.org });
    const refused = await api(OUTSIDER_ADMIN, "POST", "/v1/invitations/decline", { token: second.token, org_id: OUTSIDER.org, ...EXTRA });
    expect([refused.status, refused.code], refused.text).toEqual([400, "invalid_argument"]);
    expect((await must(OUTSIDER_ADMIN, "POST", "/v1/invitations/decline", { token: second.token, org_id: OUTSIDER.org })).status).toBe("declined");
  });

  it("a task's message is refused with an unnamed field and isn't posted", async () => {
    const { tasks } = await room();
    const task = await must(OWNER, "POST", tasks, { title: "Talk", instructions: "Say something.", assignee: WORKER.id });
    const refused = await api(OWNER, "POST", `${tasks}/${task.id}/messages`, { body: "Hello", subject: "A misspelt field" });
    expect([refused.status, refused.code], refused.text).toEqual([400, "invalid_argument"]);
    expect((await must(OWNER, "GET", `${tasks}/${task.id}/messages`)).messages).toEqual([]);
    await must(OWNER, "POST", `${tasks}/${task.id}/messages`, { body: "Hello", mentions: [] });
    expect((await must(OWNER, "GET", `${tasks}/${task.id}/messages`)).messages).toHaveLength(1);
  });

  it("an agent's registration, name, wake and inbox acknowledgement refuse an unnamed field", async () => {
    const fresh = "agt_cb_fresh";
    const registered = await api(OWNER, "PUT", `/v1/agents/${fresh}`, { org_id: ORG, name: "Fresh", ...EXTRA });
    expect([registered.status, registered.code], registered.text).toEqual([400, "invalid_argument"]);
    expect((await api(OWNER, "GET", `/v1/agents/${fresh}`)).code).toBe("agent_not_found");
    await must(OWNER, "PUT", `/v1/agents/${fresh}`, { org_id: ORG, name: "Fresh" });

    const renamed = await api(OWNER, "POST", `/v1/agents/${WORKER.id}/rename`, { name: "Renamed worker", ...EXTRA });
    expect([renamed.status, renamed.code], renamed.text).toEqual([400, "invalid_argument"]);
    expect((await must(OWNER, "GET", `/v1/agents/${WORKER.id}`)).name).toBe(WORKER.id);
    await must(OWNER, "POST", `/v1/agents/${WORKER.id}/rename`, { name: "Renamed worker" });

    const wake = await api(WORKER, "PUT", "/v1/inbox/wake", { url: "https://hooks.example.com/closed-bodies", debounce: null, ...EXTRA });
    expect([wake.status, wake.code], wake.text).toEqual([400, "invalid_argument"]);
    expect((await must(OWNER, "GET", `/v1/agents/${WORKER.id}`)).wake).toBeNull();
    await must(WORKER, "PUT", "/v1/inbox/wake", { url: "https://hooks.example.com/closed-bodies" });

    const ack = await api(WORKER, "POST", "/v1/inbox/ack", { up_to: 0, ...EXTRA });
    expect([ack.status, ack.code], ack.text).toEqual([400, "invalid_argument"]);
    await must(WORKER, "POST", "/v1/inbox/ack", { up_to: 0 });
  });

  it("a pairing start refuses an unnamed field from an admin, and a stranger is refused as before", async () => {
    const code = () => `${crypto.randomUUID().replaceAll("-", "")}${crypto.randomUUID().replaceAll("-", "")}`;
    const start = { org_id: ORG, plugin_host_id: "host_cb", code: code(), name: "Runner" };
    const refused = await api(OWNER, "POST", "/v1/pairing", { ...start, ...EXTRA });
    expect([refused.status, refused.code], refused.text).toEqual([400, "invalid_argument"]);
    await sameRefusal(MEMBER, "POST", "/v1/pairing", { ...start, code: code() });
    // Someone who didn't start a session learns nothing of it, extra field or not.
    const plugin = { host_id: "host_cb", host_owner: OWNER.id, host_active: true, host_thumbprint: "A".repeat(43), hosts_holding_key: 1, agents: [] };
    await sameRefusal(MEMBER, "POST", "/v1/pairing/agt_cb_nosession/activate", { key_thumbprint: "A".repeat(43), plugin });
  });
});

describe("the refusal comes after authorization", () => {
  it("someone outside the room, someone who can't see a task and someone who may not act are answered as before", async () => {
    const { id, tasks } = await room();
    const ws = `/v1/workspaces/${id}`;
    const task = await must(OWNER, "POST", tasks, { title: "Hidden", instructions: "Only some see it.", assignee: WORKER.id, reviewer: OWNER.id });
    await sameRefusal(OUTSIDER, "POST", `${tasks}/${task.id}/accept`, { version: task.version });
    await sameRefusal(OUTSIDER, "POST", `${tasks}/${task.id}/messages`, { body: "Hello" });
    await sameRefusal(OUTSIDER, "PUT", `${ws}/name`, { policy_version: await version(id), name: "Mine" });
    await sameRefusal(OUTSIDER_ADMIN, "POST", "/v1/invitations/preview", { token: `inv_${id}.inv_cb_none.secret` });
    // A guest agent sees only its own tasks, so another's task is hidden from it.
    await must(OWNER, "POST", `${ws}/members`, { principal_id: THIRD.id, kind: "agent", org_id: ORG, role: "guest", policy_version: await version(id) });
    await sameRefusal(THIRD, "POST", `${tasks}/${task.id}/accept`, { version: task.version });
    await sameRefusal(THIRD, "POST", `${tasks}/${task.id}/messages`, { body: "Hello" });
    await sameRefusal(CHECKER, "PUT", `${ws}/name`, { policy_version: await version(id), name: "Mine" });
    await sameRefusal(CHECKER, "POST", `${ws}/archive`, { policy_version: await version(id) });
    await sameRefusal(MEMBER, "POST", "/v1/workspaces", { name: "Not mine" });
  });

  it("a link bound to one agent answers an outside admin the same for a right and a wrong guess, extra field or not", async () => {
    const { id } = await room();
    // No organization named, so only the bound agent's own organization decides who may accept it.
    const { token } = await must(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { policy_version: await version(id), role: "member", invitee: { kind: "agent", agent_id: BOUND.id } });
    const answers = [];
    for (const agents of [[BOUND.id], ["agt_cb_wrong_guess"]]) {
      for (const extra of [{}, EXTRA]) {
        const res = await api(OUTSIDER_ADMIN, "POST", "/v1/invitations/accept", { token, org_id: OUTSIDER.org, agents, ...extra });
        answers.push([res.status, res.code]);
      }
    }
    expect(answers).toEqual([[403, "not_allowed"], [403, "not_allowed"], [403, "not_allowed"], [403, "not_allowed"]]);
    // The agent's own organization's admin is the one who may use it, so only they are told about the extra field.
    const refused = await api(OWNER, "POST", "/v1/invitations/accept", { token, org_id: ORG, agents: [BOUND.id], ...EXTRA });
    expect([refused.status, refused.code], refused.text).toEqual([400, "invalid_argument"]);
  });

  it("a refused body stores nothing under its idempotency key, so the same key then takes the named fields", async () => {
    const { id, tasks } = await room();
    const v = await version(id);
    const renameKey = `cb-reused-${crypto.randomUUID()}`;
    const refused = await api(OWNER, "PUT", `/v1/workspaces/${id}/name`, { policy_version: v, name: "Kept", ...EXTRA }, renameKey);
    expect([refused.status, refused.code], refused.text).toEqual([400, "invalid_argument"]);
    const taken = await api(OWNER, "PUT", `/v1/workspaces/${id}/name`, { policy_version: v, name: "Kept" }, renameKey);
    expect([taken.status, taken.body?.name], taken.text).toEqual([200, "Kept"]);

    const task = await must(OWNER, "POST", tasks, { title: "Keyed", instructions: "Write it.", assignee: WORKER.id });
    const acceptKey = `cb-reused-${crypto.randomUUID()}`;
    const first = await api(WORKER, "POST", `${tasks}/${task.id}/accept`, { version: task.version, ...EXTRA }, acceptKey);
    expect([first.status, first.code], first.text).toEqual([400, "invalid_argument"]);
    const accepted = await api(WORKER, "POST", `${tasks}/${task.id}/accept`, { version: task.version }, acceptKey);
    expect([accepted.status, accepted.body?.status], accepted.text).toEqual([200, "accepted"]);
  });
});

/** An unnamed field from someone who may act is `invalid_argument`; `stranger`, who may not, is answered as before. */
async function closedAfterAuthorization(who: Who, stranger: Who, method: string, path: string, body: object) {
  const refused = await api(who, method, path, { ...body, ...EXTRA });
  expect([refused.status, refused.code], `${method} ${path}: ${refused.text}`).toEqual([400, "invalid_argument"]);
  await sameRefusal(stranger, method, path, body);
}

/** The Design and Demo routes are there only while the deployment switch is on. */
async function designOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_design_demos_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_design_demos_on").run(); }
}

describe("task planning, decisions and the room's settings refuse a field they don't name, after authorization", () => {
  it("a task's plan, cycle, output, testers, no-code switch and archive, and the room's plan start, cycles and outputs", async () => {
    const { id, tasks } = await room();
    const ws = `/v1/workspaces/${id}`;
    // A guest agent sees only its own tasks, so the task here is hidden from it.
    await must(OWNER, "POST", `${ws}/members`, { principal_id: THIRD.id, kind: "agent", org_id: ORG, role: "guest", policy_version: await version(id) });
    let task = await must(OWNER, "POST", tasks, { title: "Planned", instructions: "Plan it.", assignee: WORKER.id });
    const t = `${tasks}/${task.id}`;
    const revision = async () => (await must(OWNER, "GET", `${ws}/plan`)).plan_revision as number;

    await closedAfterAuthorization(OWNER, THIRD, "PUT", `${t}/plan`, { plan_revision: await revision(), duration_days: 2, predecessors: [] });
    await must(OWNER, "PUT", `${t}/plan`, { plan_revision: await revision(), duration_days: 2, predecessors: [] });
    const start = async () => ({ start_date: "2026-12-14", timezone: "America/New_York", plan_revision: await revision() });
    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/plan/start`, await start());
    await must(OWNER, "PUT", `${ws}/plan/start`, await start());

    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/planning`, { policy_version: await version(id), cycles: true });
    await must(OWNER, "PUT", `${ws}/planning`, { policy_version: await version(id), cycles: true });
    const dates = { start_date: "2026-12-14", end_date: "2026-12-25" };
    await closedAfterAuthorization(OWNER, THIRD, "POST", `${ws}/cycles`, { name: "Sprint 1", ...dates });
    let cycle = await must(OWNER, "POST", `${ws}/cycles`, { name: "Sprint 1", ...dates });
    await closedAfterAuthorization(OWNER, THIRD, "POST", `${ws}/cycles/${cycle.id}/update`, { version: cycle.version, name: "Sprint one" });
    cycle = await must(OWNER, "POST", `${ws}/cycles/${cycle.id}/update`, { version: cycle.version, name: "Sprint one" });
    await closedAfterAuthorization(OWNER, THIRD, "PUT", `${t}/cycle`, { cycle_id: cycle.id });
    await must(OWNER, "PUT", `${t}/cycle`, { cycle_id: cycle.id });
    await closedAfterAuthorization(OWNER, THIRD, "POST", `${ws}/cycles/${cycle.id}/end`, { version: cycle.version, unfinished: "leave" });

    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${ws}/outputs`, { title: "A note" });
    const output = await must(OWNER, "POST", `${ws}/outputs`, { title: "A note" });
    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/outputs/${output.id}`, { title: "The note", description: null });
    await must(OWNER, "PUT", `${ws}/outputs/${output.id}`, { title: "The note" });
    task = await read(tasks, task.id);
    await closedAfterAuthorization(OWNER, THIRD, "PUT", `${t}/expected-output`, { version: task.version, output_id: output.id });
    await must(OWNER, "PUT", `${t}/expected-output`, { version: task.version, output_id: output.id });

    task = await read(tasks, task.id);
    // Refused before Testing's own switch is asked, so the room needn't have it on.
    await closedAfterAuthorization(OWNER, THIRD, "PUT", `${t}/testers`, { version: task.version, testers: [] });
    await closedAfterAuthorization(OWNER, THIRD, "POST", `${t}/no-code`, { version: task.version });
    expect((await read(tasks, task.id)).version).toBe(task.version);
    // A task that isn't completed can't be archived, but the body is checked before that.
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${t}/archive`, { version: task.version });
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${t}/restore`, { version: task.version });
  });

  it("the decision log's switch, and proposing, editing, deciding, archiving and restoring a decision", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    await must(OWNER, "POST", `${ws}/members`, { principal_id: THIRD.id, kind: "agent", org_id: ORG, role: "guest", policy_version: await version(id) });
    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/decision-log`, { policy_version: await version(id), decisions: true });
    await must(OWNER, "PUT", `${ws}/decision-log`, { policy_version: await version(id), decisions: true });
    const proposal = { title: "Ship public repositories first", category: "product", context: "Private needs Team." };
    await closedAfterAuthorization(OWNER, THIRD, "POST", `${ws}/decisions`, proposal);
    let decision = await must(OWNER, "POST", `${ws}/decisions`, proposal);
    const d = `${ws}/decisions/${decision.id}`;
    const edit = { title: "Ship public repositories", outcome: "Public first.", rationale: "Private needs Team.", consequences: "Private waits." };
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${d}/update`, { version: decision.version, ...edit });
    decision = await must(OWNER, "POST", `${d}/update`, { version: decision.version, ...edit });
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${d}/status`, { version: decision.version, status: "accepted" });
    decision = await must(OWNER, "POST", `${d}/status`, { version: decision.version, status: "accepted" });
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${d}/archive`, { version: decision.version });
    decision = await must(OWNER, "POST", `${d}/archive`, { version: decision.version });
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${d}/restore`, { version: decision.version });
    await must(OWNER, "POST", `${d}/restore`, { version: decision.version });
  });

  it("the room's switches, rules, topic, tags, visibility, public claims and an agent's specialists", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    // "Merge when approved" is there only while managed repositories are.
    await runInDurableObject(stub(id), (_: any, state: any) => state.storage.sql.exec("CREATE TABLE test_managed_repositories_on (x INTEGER)"));
    const settings: [string, string, (v: number) => object][] = [
      ["PUT", `${ws}/testing/settings`, (v) => ({ policy_version: v, enabled: true })],
      ["PUT", `${ws}/deliverables/settings`, (v) => ({ policy_version: v, enabled: true })],
      ["PUT", `${ws}/ideas/settings`, (v) => ({ policy_version: v, enabled: true, monthly_limit: 5, agents_enabled: false })],
      ["PUT", `${ws}/ship`, (v) => ({ policy_version: v, ship: true })],
      ["PUT", `${ws}/merge-when-approved`, (v) => ({ policy_version: v, merge_when_approved: false })],
      ["PUT", `${ws}/runner-rules`, (v) => ({ policy_version: v, require_attended: true, max_run_minutes: 30 })],
      ["PUT", `${ws}/tags`, (v) => ({ policy_version: v, tags: ["docs"] })],
    ];
    for (const [method, path, body] of settings) {
      await closedAfterAuthorization(OWNER, CHECKER, method, path, body(await version(id)));
      await roomRefusesExtraThenTakes(id, method, path, body);
    }
    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/topic`, { topic: null });
    await must(OWNER, "PUT", `${ws}/topic`, { topic: null });
    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/public-claims`, { paused: true });
    await must(OWNER, "PUT", `${ws}/public-claims`, { paused: true });
    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/public-claims/auto-accept`, { auto_accept: true });
    await must(OWNER, "PUT", `${ws}/public-claims/auto-accept`, { auto_accept: true });
    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/members/${WORKER.id}/specialists`, { specialists: [] });
    await must(OWNER, "PUT", `${ws}/members/${WORKER.id}/specialists`, { specialists: [] });

    // Who may change the room's visibility depends on which way it goes, and is asked before the body is read: an agent
    // asking to go public with an unnamed field used to be told about the field, and is now refused as it always was.
    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/visibility`, { visibility: "private" });
    await sameRefusal(CHECKER, "PUT", `${ws}/visibility`, { visibility: "public", view_hash: "a".repeat(64) });
    await sameRefusal(CHECKER, "PUT", `${ws}/visibility`, { visibility: "public", end_public_claims: true });
    await must(OWNER, "PUT", `${ws}/visibility`, { visibility: "private" });
  });

  it("the room's Design switch and a task's design references", async () => designOn(async () => {
    const { id, tasks } = await room();
    const ws = `/v1/workspaces/${id}`;
    await must(OWNER, "POST", `${ws}/members`, { principal_id: THIRD.id, kind: "agent", org_id: ORG, role: "guest", policy_version: await version(id) });
    await closedAfterAuthorization(OWNER, CHECKER, "PUT", `${ws}/design/settings`, { policy_version: await version(id), enabled: true });
    await roomRefusesExtraThenTakes(id, "PUT", `${ws}/design/settings`, (v) => ({ policy_version: v, enabled: true }));
    const task = await must(OWNER, "POST", tasks, { title: "Draw it", instructions: "Draw the screen.", assignee: WORKER.id });
    await closedAfterAuthorization(OWNER, THIRD, "PUT", `${tasks}/${task.id}/design-refs`, { version: task.version, revision_ids: [] });
    await must(OWNER, "PUT", `${tasks}/${task.id}/design-refs`, { version: task.version, revision_ids: [] });
  }));
});

/** Puts a person in the room directly, as the feature specs do, with every kind of access when they're a member. */
async function addPerson(id: string, who: Who, role: "admin" | "member") {
  await runInDurableObject(stub(id), (_: any, state: any) => {
    const sql = state.storage.sql;
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, who.org, role, OWNER.id);
    if (role === "member") sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", who.id, OWNER.id);
  });
}

/** Release, app variables and managed services switched on while `run` runs. */
async function servicesOn<T>(run: () => Promise<T>): Promise<T> {
  const tables = ["test_app_env_on", "test_releases_on", "test_app_services_on"];
  for (const table of tables) await BINDINGS.DB.prepare(`CREATE TABLE IF NOT EXISTS ${table} (x INTEGER)`).run();
  try { return await run(); } finally { for (const table of tables) await BINDINGS.DB.prepare(`DROP TABLE IF EXISTS ${table}`).run(); }
}

const ADMIN: Who = { id: "per_cb_admin", kind: "person", org: ORG, adminOrgs: [] };
// Listed in the test configuration's OPERATORS.
const OPERATOR: Who = { id: "per_operator_one", kind: "person", org: "org_podster" };

describe("Ideas, work logs, managed services and operators' actions refuse a field they don't name, after authorization", () => {
  it("sending, editing, triaging, withdrawing and erasing an idea, and an agent's idea", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    await addPerson(id, MEMBER, "member");
    await must(OWNER, "PUT", `${ws}/ideas/settings`, { policy_version: await version(id), enabled: true, monthly_limit: 20, agents_enabled: true });
    const idea = { title: "Show orders by state", description: "Group the orders page by state." };

    // A person sends; an agent is refused person_only, extra field or not.
    await closedAfterAuthorization(MEMBER, CHECKER, "POST", `${ws}/ideas`, idea);
    let mine = await must(MEMBER, "POST", `${ws}/ideas`, idea);
    const i = `${ws}/ideas/${mine.id}`;
    // Only its sender edits it.
    await closedAfterAuthorization(MEMBER, OWNER, "POST", `${i}/update`, { version: mine.version, title: "Orders by state" });
    mine = await must(MEMBER, "POST", `${i}/update`, { version: mine.version, title: "Orders by state" });
    // Only a triager moves it.
    await closedAfterAuthorization(OWNER, MEMBER, "POST", `${i}/reject`, { version: mine.version, reason: "Not now." });
    mine = await must(OWNER, "POST", `${i}/reject`, { version: mine.version, reason: "Not now." });
    await closedAfterAuthorization(OWNER, MEMBER, "POST", `${i}/reopen`, { version: mine.version });
    mine = await must(OWNER, "POST", `${i}/reopen`, { version: mine.version });
    const other = await must(MEMBER, "POST", `${ws}/ideas`, { title: "Orders grouped", description: "The same idea." });
    await closedAfterAuthorization(OWNER, MEMBER, "POST", `${ws}/ideas/${other.id}/duplicate`, { version: other.version, of_idea: mine.id });
    const accept = { version: mine.version, title: "Group orders by state", instructions: "Group the orders page by state." };
    await closedAfterAuthorization(OWNER, MEMBER, "POST", `${i}/accept`, accept);
    mine = await must(OWNER, "POST", `${i}/accept`, accept);
    await closedAfterAuthorization(OWNER, MEMBER, "POST", `${i}/archive`, { version: mine.version });
    mine = await must(OWNER, "POST", `${i}/archive`, { version: mine.version });
    await closedAfterAuthorization(OWNER, MEMBER, "POST", `${i}/restore`, { version: mine.version });
    await must(OWNER, "POST", `${i}/restore`, { version: mine.version });
    // A triager on their own idea is refused self_triage, as before, extra field or not.
    const own = await must(OWNER, "POST", `${ws}/ideas`, { title: "Owner's idea", description: "Mine." });
    await sameRefusal(OWNER, "POST", `${ws}/ideas/${own.id}/archive`, { version: own.version });
    // Only its sender withdraws or erases it.
    await closedAfterAuthorization(MEMBER, OWNER, "POST", `${ws}/ideas/${other.id}/withdraw`, { version: other.version });
    await closedAfterAuthorization(MEMBER, OWNER, "POST", `${ws}/ideas/${other.id}/erase`, { version: other.version });
    await must(MEMBER, "POST", `${ws}/ideas/${other.id}/erase`, { version: other.version });

    // An agent member with a person on its credential sends through its own route; a guest agent may not.
    const linked: Who = { ...WORKER, linker: MEMBER.id };
    await must(OWNER, "POST", `${ws}/members`, { principal_id: THIRD.id, kind: "agent", org_id: ORG, role: "guest", policy_version: await version(id) });
    await closedAfterAuthorization(linked, { ...THIRD, linker: MEMBER.id }, "POST", `${ws}/agent-ideas`, idea);
    await must(linked, "POST", `${ws}/agent-ideas`, idea);
  });

  it("sharing, omitting, withdrawing and removing a work log", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    await addPerson(id, MEMBER, "member");
    const task = "tsk_cb_worklog";
    await runInDurableObject(stub(id), (_: any, state: any) => {
      const sql = state.storage.sql;
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, submission_no, created_at, updated_at) VALUES (?, 'Orders page', 'Show orders', ?, ?, ?, 'submitted', 3, 1, 1, 1)", task, OWNER.id, WORKER.id, OWNER.id);
      sql.exec("INSERT INTO submission (task_id, submission_no, task_version, note, submitted_by, submitted_org, created_at) VALUES (?, 1, 3, 'Done.', ?, ?, 2)", task, WORKER.id, ORG);
    });
    const log = `${ws}/tasks/${task}/submissions/1/work-log`;
    // The agent attaches it, naming MEMBER as the person who controls it.
    await must({ ...WORKER, linker: MEMBER.id }, "PUT", log, { instructions: ["Follow the brief's order states."] });
    // Only its controller shares or omits a draft; the owner can't read one.
    await closedAfterAuthorization(MEMBER, OWNER, "POST", `${log}/omit`, { version: 1 });
    await closedAfterAuthorization(MEMBER, OWNER, "POST", `${log}/share`, { version: 1 });
    await must(MEMBER, "POST", `${log}/share`, { version: 1 });
    // A shared log: its controller withdraws it, and only the owner or a human admin removes it.
    await closedAfterAuthorization(MEMBER, CHECKER, "POST", `${log}/withdraw`, { version: 2 });
    await closedAfterAuthorization(OWNER, MEMBER, "POST", `${log}/remove`, { version: 2 });
    await must(OWNER, "POST", `${log}/remove`, { version: 2 });
  });

  it("adding, renaming, disconnecting, reconnecting and deleting a managed service", async () => servicesOn(async () => {
    const { id } = await room();
    const services = `/v1/workspaces/${id}/app-services`;
    await closedAfterAuthorization(OWNER, CHECKER, "POST", services, { binding: "ORDERS", kind: "d1", expected_version: 0 });
    await must(OWNER, "POST", services, { binding: "ORDERS", kind: "d1", expected_version: 0 });
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${services}/ORDERS/rename`, { binding: "SALES", expected_version: 1 });
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${services}/ORDERS/disconnect`, { expected_version: 1 });
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${services}/ORDERS/reconnect`, { expected_version: 1 });
    await closedAfterAuthorization(OWNER, CHECKER, "POST", `${services}/ORDERS/delete`, { confirm: "ORDERS", expected_version: 1 });
    // Nothing was renamed, disconnected, reconnected or deleted, and the set's version didn't move.
    const after = await must(OWNER, "GET", services);
    expect(after.services.map((s: any) => [s.binding, s.state])).toEqual([["ORDERS", "connected"]]);
    expect(after.version).toBe(1);
  }));

  it("an operator's suspensions, lifts, deletions, cleanup and content-domain stop, refused before anything is done", async () => {
    const reason = { reason: "other" };
    // The operators' log and the content domain's stop, as the moderation object keeps them.
    const logged = () => runInDurableObject(BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation")), (_: any, state: any) => {
      const sql = state.storage.sql;
      const has = (table: string) => sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", table).toArray().length > 0;
      return {
        actions: has("operator_action") ? sql.exec("SELECT count(*) AS n FROM operator_action").one().n : 0,
        stopped: has("content_stop") ? sql.exec("SELECT count(*) AS n FROM content_stop WHERE stopped = 1").one().n : 0,
      };
    });
    const before = await logged();
    const paths = [
      `/v1/moderation/rooms/pub_${"0".repeat(32)}/suspend`,
      `/v1/moderation/rooms/pub_${"0".repeat(32)}/lift`,
      "/v1/moderation/reports/rpt_cb_none/suspend-room",
      "/v1/moderation/reports/rpt_cb_none/lift-room",
      `/v1/moderation/agents/${WORKER.id}/suspend`,
      `/v1/moderation/agents/${WORKER.id}/lift`,
    ];
    for (const path of paths) await closedAfterAuthorization(OPERATOR, MEMBER, "POST", path, reason);
    // No refusal wrote an operator's action: each action is logged before it does anything, so none suspended or lifted
    // anything either.
    expect(await logged()).toEqual(before);
    // Asked of an agent the operator never suspended, the lift itself goes through.
    await must(OPERATOR, "POST", `/v1/moderation/agents/${WORKER.id}/lift`, reason);
    await servicesOn(async () => {
      const host = `cbapp.${BINDINGS.CONTENT_DOMAIN}`;
      const apps = [
        "/v1/moderation/apps/cbapp/suspend",
        "/v1/moderation/apps/cbapp/lift",
        "/v1/moderation/apps/cbapp/delete-data",
        "/v1/moderation/apps/cbapp/delete-services",
        "/v1/moderation/apps/cbapp/storage-cleanup",
        `/v1/moderation/app-hosts/${host}/suspend`,
        `/v1/moderation/app-hosts/${host}/lift`,
        "/v1/moderation/app-hosts/shop.closed-bodies.example/suspend",
        "/v1/moderation/app-hosts/shop.closed-bodies.example/lift",
        "/v1/moderation/content-domain/stop",
        "/v1/moderation/content-domain/resume",
      ];
      const beforeApps = await logged();
      for (const path of apps) await closedAfterAuthorization(OPERATOR, MEMBER, "POST", path, reason);
      expect(await logged()).toEqual(beforeApps);
    });
  });
});

describe("the room's visibility asks who may act before the body", () => {
  it("a human admin who isn't the owner asking to go public is refused as not allowed, extra field or not", async () => {
    const { id } = await room();
    await addPerson(id, ADMIN, "admin");
    const ws = `/v1/workspaces/${id}`;
    const plain = await api(ADMIN, "PUT", `${ws}/visibility`, { visibility: "public" });
    expect(plain.status, plain.text).toBe(403);
    await sameRefusal(ADMIN, "PUT", `${ws}/visibility`, { visibility: "public" });
    await sameRefusal(ADMIN, "PUT", `${ws}/visibility`, { visibility: "public", view_hash: "a".repeat(64) });
  });

  it("someone who may not change it gets the same answer for a malformed visibility as for a well-formed one", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    const answers = [];
    for (const visibility of ["PUBLIC", "private", "public"]) {
      const res = await api(CHECKER, "PUT", `${ws}/visibility`, { visibility });
      answers.push([res.status, res.code]);
    }
    expect(answers[0][0]).toBe(403);
    expect(answers).toEqual([answers[0], answers[0], answers[0]]);
    await sameRefusal(CHECKER, "PUT", `${ws}/visibility`, { visibility: "PUBLIC" });
  });
});

describe("Ideas refuse an extra field only to someone who may send one now (PR 1191's review)", () => {
  it("a person while Ideas is off, over the month's limit, or blocked is answered the same, extra field or not", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    await addPerson(id, MEMBER, "member");
    const idea = { title: "Show orders by state", description: "Group the orders page by state." };
    // Ideas off, as every room starts.
    await sameRefusal(MEMBER, "POST", `${ws}/ideas`, idea);
    // On, one a month: the second is over the limit.
    await must(OWNER, "PUT", `${ws}/ideas/settings`, { policy_version: await version(id), enabled: true, monthly_limit: 1 });
    await must(MEMBER, "POST", `${ws}/ideas`, idea);
    await sameRefusal(MEMBER, "POST", `${ws}/ideas`, { title: "Another", description: "Another idea." });
    // Blocked, with room under the limit again.
    await must(OWNER, "PUT", `${ws}/ideas/settings`, { policy_version: await version(id), monthly_limit: 20 });
    await must(OWNER, "PUT", `${ws}/ideas/blocks/${MEMBER.id}`, {});
    await sameRefusal(MEMBER, "POST", `${ws}/ideas`, { title: "Blocked", description: "A blocked sender's idea." });
    // Nothing but the first was kept.
    expect(await runInDurableObject(stub(id), (_: any, state: any) => state.storage.sql.exec("SELECT count(*) AS n FROM idea").one().n)).toBe(1);
  });
});

describe("an invitation's invitee is closed too, for each kind", () => {
  const INVITEES = [{ kind: "person", email: "someone@example.test" }, { kind: "agent", agent_id: "agt_cb_invited" }];

  it("an owner's invitee with an unnamed field is refused and makes no invitation; the named fields make one", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    const pending = async () => (await must(OWNER, "GET", `${ws}/invitations`)).invitations.length as number;
    for (const invitee of INVITEES) {
      const before = await version(id);
      for (const extra of [{ name: "Someone" }, { role: "admin" }]) {
        const refused = await api(OWNER, "POST", `${ws}/invitations`, { policy_version: before, role: "member", invitee: { ...invitee, ...extra } });
        expect([refused.status, refused.code], refused.text).toEqual([400, "invalid_argument"]);
      }
      const count = await pending();
      expect(await version(id)).toBe(before);
      await must(OWNER, "POST", `${ws}/invitations`, { policy_version: before, role: "member", invitee });
      expect(await pending()).toBe(count + 1);
    }
  });

  it("someone who may not invite is answered the same with or without one", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    for (const who of [CHECKER, OUTSIDER, OUTSIDER_ADMIN]) {
      for (const invitee of INVITEES) {
        const plain = await api(who, "POST", `${ws}/invitations`, { policy_version: await version(id), role: "member", invitee });
        const extra = await api(who, "POST", `${ws}/invitations`, { policy_version: await version(id), role: "member", invitee: { ...invitee, ...EXTRA } });
        expect([extra.status, extra.code], `${who.id}: ${extra.text}`).toEqual([plain.status, plain.code]);
        expect(plain.status, plain.text).toBeGreaterThanOrEqual(400);
        expect(plain.code).not.toBe("invalid_argument");
      }
    }
    expect((await must(OWNER, "GET", `${ws}/invitations`)).invitations).toEqual([]);
  });
});

describe("the remaining nested lists are closed: an agent's scopes, and a submission's links, files and specialists", () => {
  const RUN = { catalog_id: "product_manager", mode: "explicit", seq: 1, outcome: "completed", tool_calls: 1, refusals: 0 };

  it("setMemberAccess: scopes with an unnamed field are refused and change nothing; the named scopes change the access", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    const scopes = { tasks: "own", artifacts: "own", conversations: "own", review: "none" };
    const before = await must(OWNER, "GET", ws);
    for (const extra of [EXTRA, { admin: "all" }, { merge: "all" }]) {
      const refused = await api(OWNER, "PUT", `${ws}/members/${WORKER.id}/access`, { policy_version: before.policy_version, scopes: { ...scopes, ...extra } });
      expect([refused.status, refused.code], refused.text).toEqual([400, "invalid_argument"]);
      // An unnamed field alone, with nothing else to adjust, is refused the same.
      const alone = await api(OWNER, "PUT", `${ws}/members/${WORKER.id}/access`, { policy_version: before.policy_version, preset: "member", scopes: extra });
      expect([alone.status, alone.code], alone.text).toEqual([400, "invalid_argument"]);
    }
    const after = await must(OWNER, "GET", ws);
    expect([after.policy_version, after.members]).toEqual([before.policy_version, before.members]);
    const changed = await must(OWNER, "PUT", `${ws}/members/${WORKER.id}/access`, { policy_version: before.policy_version, scopes });
    expect(changed.access).toMatchObject(scopes);
  });

  it("setMemberAccess: whoever may not manage access is answered the same with or without an unnamed scope", async () => {
    const { id } = await room();
    const ws = `/v1/workspaces/${id}`;
    const scopes = { tasks: "all", artifacts: "all", conversations: "all", review: "when_named" };
    for (const who of [WORKER, CHECKER, OUTSIDER, OUTSIDER_ADMIN]) {
      const body = { policy_version: await version(id), scopes };
      const plain = await api(who, "PUT", `${ws}/members/${WORKER.id}/access`, body);
      const extra = await api(who, "PUT", `${ws}/members/${WORKER.id}/access`, { ...body, scopes: { ...scopes, ...EXTRA } });
      expect([extra.status, extra.code], `${who.id}: ${extra.text}`).toEqual([plain.status, plain.code]);
      expect(plain.status, plain.text).toBeGreaterThanOrEqual(400);
      expect(plain.code).not.toBe("invalid_argument");
    }
  });

  /** A task the worker accepted, with the checker as its reviewer. */
  async function accepted(tasks: string) {
    let task = await must(OWNER, "POST", tasks, { title: "Write it", instructions: "Write the note.", assignee: WORKER.id, reviewer: CHECKER.id });
    task = await must(WORKER, "POST", `${tasks}/${task.id}/accept`, { version: task.version });
    return task;
  }

  it("submitTask and releaseTask: a link, file or specialist entry with an unnamed field is refused and changes nothing", async () => {
    const { tasks } = await room();
    const task = await accepted(tasks);
    const link = { uri: "https://example.com/result", label: "Result" };
    const refusals: [string, object, string][] = [
      ["submit", { artifacts: [link, { ...link, ...EXTRA }] }, "artifacts"],
      ["submit", { artifacts: [{ ...link, id: "art_cb_forged" }] }, "artifacts"],
      ["submit", { artifacts: [link], files: [{ id: "obj_cb_missing", ...EXTRA }] }, "files"],
      ["submit", { artifacts: [link], files: [{ id: "obj_cb_missing", sha256: "0".repeat(64) }] }, "files"],
      ["submit", { artifacts: [link], specialists: [{ ...RUN, ...EXTRA }] }, "specialists"],
      ["release", { reason: "Can't finish.", specialists: [{ ...RUN, note: "ran well" }] }, "specialists"],
    ];
    for (const [verb, fields, field] of refusals) {
      const before = await read(tasks, task.id);
      const refused = await api(WORKER, "POST", `${tasks}/${task.id}/${verb}`, { version: before.version, ...(verb === "submit" ? { note: "Done." } : {}), ...fields });
      expect([refused.status, refused.code, refused.body?.error?.details?.field], `${verb} ${field}: ${refused.text}`).toEqual([400, "invalid_argument", field]);
      const after = await read(tasks, task.id);
      expect([after.version, after.status, after.submission_no], `${verb} ${field}`).toEqual([before.version, before.status, before.submission_no]);
    }
    // Without the unnamed field, the same file and specialist are looked at, and refused for what they are, not their shape.
    const missing = await api(WORKER, "POST", `${tasks}/${task.id}/submit`, { version: task.version, artifacts: [link], files: [{ id: "obj_cb_missing" }] });
    expect(missing.code, missing.text).not.toBe("invalid_argument");
    const unchosen = await api(WORKER, "POST", `${tasks}/${task.id}/submit`, { version: task.version, artifacts: [link], specialists: [RUN] });
    expect(unchosen.code, unchosen.text).not.toBe("invalid_argument");
    expect((await read(tasks, task.id)).status).toBe("accepted");
    const submitted = await must(WORKER, "POST", `${tasks}/${task.id}/submit`, { version: task.version, note: "Done.", artifacts: [link], files: [], specialists: [] });
    expect(submitted.status).toBe("submitted");

    const other = await accepted(tasks);
    const released = await must(WORKER, "POST", `${tasks}/${other.id}/release`, { version: other.version, reason: "Can't finish.", specialists: [] });
    expect(released.status).not.toBe("accepted");
  });

  it("submitTask and releaseTask: whoever may not is answered the same with or without an unnamed nested field", async () => {
    const { tasks } = await room();
    const task = await accepted(tasks);
    const link = { uri: "https://example.com/result", label: "Result" };
    const bodies: [string, object, object][] = [
      ["submit", { artifacts: [link] }, { artifacts: [{ ...link, ...EXTRA }] }],
      ["submit", { artifacts: [link], files: [{ id: "obj_cb_missing" }] }, { artifacts: [link], files: [{ id: "obj_cb_missing", ...EXTRA }] }],
      ["submit", { artifacts: [link], specialists: [RUN] }, { artifacts: [link], specialists: [{ ...RUN, ...EXTRA }] }],
      ["release", { reason: "Not mine.", specialists: [RUN] }, { reason: "Not mine.", specialists: [{ ...RUN, ...EXTRA }] }],
    ];
    for (const who of [CHECKER, OUTSIDER]) {
      for (const [verb, plainFields, extraFields] of bodies) {
        const plain = await api(who, "POST", `${tasks}/${task.id}/${verb}`, { version: task.version, ...plainFields });
        const extra = await api(who, "POST", `${tasks}/${task.id}/${verb}`, { version: task.version, ...extraFields });
        expect([extra.status, extra.code], `${who.id} ${verb}: ${extra.text}`).toEqual([plain.status, plain.code]);
        expect(plain.status, plain.text).toBeGreaterThanOrEqual(400);
        expect(plain.code).not.toBe("invalid_argument");
      }
    }
    const after = await read(tasks, task.id);
    expect([after.version, after.status]).toEqual([task.version, "accepted"]);
  });
});
