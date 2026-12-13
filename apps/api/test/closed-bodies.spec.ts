import { env, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// The older command bodies that used to ignore a field they don't name now refuse it with `invalid_argument`, as their
// contracts' `additionalProperties: false` says (architect 2026-12-13): `createWorkspace`, `createTask`, every task verb, and
// then every other command body: the room's settings, openings, lines, access, members and invitations, messages, agents'
// registration, names, wake and inbox, and pairing. A refused command changes nothing and stores nothing under its key, the
// same body without the extra field goes through, and whoever may not act is answered as before, extra field or not.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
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
    : { kind: "agent", org: who.org, gen: 1 };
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
