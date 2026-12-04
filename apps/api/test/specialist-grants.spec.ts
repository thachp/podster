import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { rewindTo } from "./schema-steps.ts";

// Specialist grants and choices in a room (issue 749, slice 3; docs/spec/RUNNER-DEEP-AGENTS.md sections 4 and 6, answers A3
// and A5, and PR 912's design decisions): the owner or a human admin allows an agent's advertised specialists here, names
// one or Auto when assigning, the assignee alone reads it, and revoking it stops the work with no fallback. Nothing here
// has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `spg-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const AGENT_ORG = "org_spg_agents";
const REGISTRAR: Who = { id: "per_spg_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
const PM = "product_manager";
const FS = "full_stack_engineer";

let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; agent: Who; other: Who; outside: Who };
/** A room with a human admin, a person member who may create and assign tasks, and two agents, each registered fresh. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_spg_${n}`;
  const owner: Who = { id: `per_spg_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Specialist Board" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_spg_adm_${n}`, org };
  const member: Who = { id: `per_spg_mem_${n}`, org };
  const agent: Who = { id: `agt_spg_${n}_a`, org: AGENT_ORG, kind: "agent" };
  const other: Who = { id: `agt_spg_${n}_b`, org: AGENT_ORG, kind: "agent" };
  const outside: Who = { id: `agt_spg_${n}_out`, org: AGENT_ORG, kind: "agent" };
  for (const a of [agent, other, outside]) {
    const res = await api(REGISTRAR, "PUT", `/v1/agents/${a.id}`, { org_id: AGENT_ORG, name: a.id });
    expect(res.status, res.text).toBe(200);
  }
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    grant(member, "all_create");
    add(agent, "agent", "member");
    grant(agent, "all_create");
    add(other, "agent", "member");
    grant(other, "all_create");
  });
  return { id, owner, admin, member, agent, other, outside };
}

const path = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;
const advertise = (agent: Who, specialists: string[]) => api(agent, "PUT", "/v1/inbox/specialists", { specialists });
const specialists = (r: Room, agent: Who, who: Who = r.owner) => api(who, "GET", path(r, `/members/${agent.id}/specialists`));
const grant = (r: Room, agent: Who, list: unknown, who: Who = r.owner, idempotencyKey?: string) =>
  api(who, "PUT", path(r, `/members/${agent.id}/specialists`), { specialists: list }, idempotencyKey);
const newTask = async (r: Room, who: Who = r.owner) => {
  const made = await api(who, "POST", path(r, "/tasks"), { title: "Add a status filter", instructions: "Build it." });
  expect(made.status, made.text).toBe(200);
  return made.body;
};
const assign = (r: Room, task: any, assignee: Who, specialist?: unknown, who: Who = r.owner) =>
  api(who, "POST", path(r, `/tasks/${task.id}/assign`), specialist === undefined ? { version: task.version, assignee: assignee.id } : { version: task.version, assignee: assignee.id, specialist });
const read = async (r: Room, task: any, who: Who) => (await api(who, "GET", path(r, `/tasks/${task.id}`))).body.task;
const types = async (r: Room, who: Who) => ((await api(who, "GET", path(r, "/activity?order=newest"))).body.events as any[]).map((e) => e.type);

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("granting specialists in a room", () => {
  it("shows the owner what the agent advertises, grants nothing by default, and stores a grant within it in catalog order", async () => {
    const r = await room();
    expect((await specialists(r, r.agent)).body).toEqual({ agent_id: r.agent.id, advertised: [], granted: [], tasks: [] });
    expect((await advertise(r.agent, [FS, PM])).status).toBe(200);
    expect((await specialists(r, r.agent)).body).toMatchObject({ advertised: [PM, FS], granted: [] });
    const set = await grant(r, r.agent, [FS, PM]);
    expect(set.status, set.text).toBe(200);
    expect(set.body).toMatchObject({ advertised: [PM, FS], granted: [PM, FS], tasks: [] });
    // A human admin may change it too.
    expect((await grant(r, r.agent, [PM], r.admin)).body.granted).toEqual([PM]);
    expect((await specialists(r, r.agent, r.admin)).body.granted).toEqual([PM]);
  });

  it("refuses what the agent doesn't advertise, an unknown ID, Auto and a malformed body, and stores nothing", async () => {
    const r = await room();
    await advertise(r.agent, [PM]);
    expect(refused(await grant(r, r.agent, [FS]))).toEqual([409, "specialist_not_advertised"]);
    for (const id of ["auto", "Product manager", "pastry_chef"]) expect(refused(await grant(r, r.agent, [id])), id).toEqual([400, "catalog_id_unknown"]);
    for (const list of ["product_manager", [1], [PM, PM]]) expect(refused(await grant(r, r.agent, list)), JSON.stringify(list)).toEqual([400, "invalid_argument"]);
    expect(refused(await api(r.owner, "PUT", path(r, `/members/${r.agent.id}/specialists`), { specialists: [PM], preset: "coordinator" }))).toEqual([400, "invalid_argument"]);
    expect((await specialists(r, r.agent)).body.granted).toEqual([]);
    expect(await all(r.id, "SELECT * FROM specialist_grant")).toEqual([]);
  });

  it("is the owner's and human admins' only: a member and every agent are refused, and an agent with no place here isn't found", async () => {
    const r = await room();
    await advertise(r.agent, [PM]);
    for (const who of [r.member, r.agent, r.other]) {
      expect(refused(await specialists(r, r.agent, who)), who.id).toEqual([403, "not_allowed"]);
      expect(refused(await grant(r, r.agent, [PM], who)), who.id).toEqual([403, "not_allowed"]);
    }
    // An agent with no place in the room, and a person, aren't agents here to grant to.
    await advertise(r.outside, [PM]);
    expect(refused(await specialists(r, r.outside))).toEqual([404, "agent_not_found"]);
    expect(refused(await grant(r, r.outside, [PM]))).toEqual([404, "agent_not_found"]);
    expect(refused(await grant(r, r.member, []))).toEqual([404, "agent_not_found"]);
    expect(await all(r.id, "SELECT * FROM specialist_grant")).toEqual([]);
  });

  it("records an ID-only event for the owner, the admins and the agent, delivered to the agent's inbox, and no notification", async () => {
    const r = await room();
    await advertise(r.agent, [PM, FS]);
    expect((await grant(r, r.agent, [PM])).status).toBe(200);
    // Saving the same list changes nothing.
    expect((await grant(r, r.agent, [PM])).status).toBe(200);
    const events = await all(r.id, "SELECT id, type, actor_id, subject_id, task_id, reason FROM event WHERE type = 'agent.specialists_granted'");
    expect(events.map(({ id, ...rest }: any) => rest)).toEqual([{ type: "agent.specialists_granted", actor_id: r.owner.id, subject_id: r.agent.id, task_id: null, reason: null }]);
    expect(JSON.stringify(events)).not.toContain(PM);
    const recipients = await all(r.id, "SELECT recipient_principal_id AS to_id FROM outbox WHERE event_id = ?", (events[0] as any).id);
    expect(recipients).toEqual([{ to_id: r.agent.id }]);
    expect(await all(r.id, "SELECT * FROM outbox_notice WHERE event_id = ?", (events[0] as any).id)).toEqual([]);
    for (const who of [r.owner, r.admin, r.agent]) expect(await types(r, who), who.id).toContain("agent.specialists_granted");
    for (const who of [r.member, r.other]) expect(await types(r, who), who.id).not.toContain("agent.specialists_granted");
    // The audit entry names the agent and the lists, catalog IDs only.
    expect((await all(r.id, "SELECT count(*) AS n FROM audit_event WHERE action = 'specialists.granted'"))).toEqual([{ n: 1 }]);
  });

  it("keeps a grant the agent stops advertising, unusable until it advertises it again, and lets nothing new in", async () => {
    const r = await room();
    await advertise(r.agent, [PM, FS]);
    await grant(r, r.agent, [PM, FS]);
    await advertise(r.agent, [PM]);
    expect((await specialists(r, r.agent)).body).toMatchObject({ advertised: [PM], granted: [PM, FS] });
    expect((await grant(r, r.agent, [FS, PM])).body.granted).toEqual([PM, FS]);
    const task = await newTask(r);
    expect(refused(await assign(r, task, r.agent, FS))).toEqual([409, "specialist_not_advertised"]);
    expect((await grant(r, r.agent, [PM])).body.granted).toEqual([PM]);
    expect(refused(await grant(r, r.agent, [PM, FS]))).toEqual([409, "specialist_not_advertised"]);
  });

  it("ends with the agent's place in the room", async () => {
    const r = await room();
    await advertise(r.agent, [PM]);
    await grant(r, r.agent, [PM]);
    const version = (await api(r.owner, "GET", path(r))).body.policy_version;
    const removed = await api(r.owner, "DELETE", path(r, `/members/${r.agent.id}`), { policy_version: version });
    expect(removed.status, removed.text).toBe(200);
    expect(await all(r.id, "SELECT * FROM specialist_grant WHERE principal_id = ?", r.agent.id)).toEqual([]);
    expect(refused(await specialists(r, r.agent))).toEqual([404, "agent_not_found"]);
  });
});

describe("assigning a task to run as a specialist", () => {
  it("names an advertised, granted specialist, which only the assignee reads, with the room's grant", async () => {
    const r = await room();
    await advertise(r.agent, [PM, FS]);
    await grant(r, r.agent, [PM]);
    const task = await newTask(r);
    const offered = await assign(r, task, r.agent, PM);
    expect(offered.status, offered.text).toBe(200);
    expect(offered.body).not.toHaveProperty("specialist");
    expect(await read(r, task, r.agent)).toMatchObject({ specialist: PM, granted_specialists: [PM] });
    for (const who of [r.owner, r.admin, r.member, r.other]) {
      const seen = await read(r, task, who);
      expect(seen, who.id).not.toHaveProperty("specialist");
      expect(seen, who.id).not.toHaveProperty("granted_specialists");
    }
    // The owner's read of the agent lists which open task runs as which.
    expect((await specialists(r, r.agent)).body.tasks).toEqual([{ task_id: task.id, specialist: PM }]);
  });

  it("is a plain run with no specialist, and refuses what isn't granted, isn't advertised, or isn't in the catalog", async () => {
    const r = await room();
    await advertise(r.agent, [PM, FS]);
    await grant(r, r.agent, [PM]);
    const plain = await newTask(r);
    expect((await assign(r, plain, r.agent, null)).status).toBe(200);
    // A plain run reads as it did before specialists: neither field.
    const seen = await read(r, plain, r.agent);
    expect(seen).not.toHaveProperty("specialist");
    expect(seen).not.toHaveProperty("granted_specialists");
    const task = await newTask(r);
    expect(refused(await assign(r, task, r.agent, FS))).toEqual([409, "specialist_not_granted"]);
    expect(refused(await assign(r, task, r.agent, "qa"))).toEqual([409, "specialist_not_advertised"]);
    expect(refused(await assign(r, task, r.agent, "pastry_chef"))).toEqual([400, "catalog_id_unknown"]);
    expect(refused(await assign(r, task, r.agent, 7))).toEqual([400, "invalid_argument"]);
    // A person advertises nothing.
    expect(refused(await assign(r, task, r.member, PM))).toEqual([409, "specialist_not_advertised"]);
    expect((await read(r, task, r.owner)).status).toBe("open");
  });

  it("lets only the owner and human admins name one: a member who may assign gets a plain run only", async () => {
    const r = await room();
    await advertise(r.agent, [PM]);
    await grant(r, r.agent, [PM]);
    const mine = await newTask(r, r.member);
    expect(refused(await assign(r, mine, r.agent, PM, r.member))).toEqual([403, "not_allowed"]);
    expect(refused(await assign(r, mine, r.agent, "auto", r.member))).toEqual([403, "not_allowed"]);
    expect((await assign(r, mine, r.agent, undefined, r.member)).status).toBe(200);
    expect(await read(r, mine, r.agent)).not.toHaveProperty("specialist");
    // An agent that may create and offer tasks can't name one either.
    const its = await newTask(r, r.other);
    expect(refused(await assign(r, its, r.agent, PM, r.other))).toEqual([403, "not_allowed"]);
    const admins = await newTask(r);
    expect((await assign(r, admins, r.agent, PM, r.admin)).status).toBe(200);
  });

  it("offers Auto only with a specialist both granted and advertised, and never as a plain run", async () => {
    const r = await room();
    await advertise(r.agent, [PM, FS]);
    const task = await newTask(r);
    expect(refused(await assign(r, task, r.agent, "auto"))).toEqual([409, "no_specialist_granted"]);
    await grant(r, r.agent, [FS]);
    await advertise(r.agent, [PM]);
    expect(refused(await assign(r, task, r.agent, "auto"))).toEqual([409, "no_specialist_granted"]);
    await grant(r, r.agent, [PM, FS]);
    expect((await assign(r, task, r.agent, "auto")).status).toBe(200);
    expect(await read(r, task, r.agent)).toMatchObject({ specialist: "auto", granted_specialists: [PM, FS] });
  });

  it("can't change while the agent holds the task: unassign and assign again", async () => {
    const r = await room();
    await advertise(r.agent, [PM, FS]);
    await grant(r, r.agent, [PM, FS]);
    const task = await newTask(r);
    const offered = await assign(r, task, r.agent, PM);
    expect(refused(await assign(r, offered.body, r.agent, FS))).toEqual([409, "invalid_transition"]);
    expect(await read(r, task, r.agent)).toMatchObject({ specialist: PM });
    const declined = await api(r.agent, "POST", path(r, `/tasks/${task.id}/decline`), { version: offered.body.version, reason: "Not now" });
    expect(declined.status, declined.text).toBe(200);
    expect((await specialists(r, r.agent)).body.tasks).toEqual([]);
    const again = await assign(r, declined.body, r.agent, FS);
    expect(again.status, again.text).toBe(200);
    expect(await read(r, task, r.agent)).toMatchObject({ specialist: FS });
    // Offered to another agent instead, it runs as whatever that offer said.
    const back = await api(r.agent, "POST", path(r, `/tasks/${task.id}/decline`), { version: again.body.version, reason: "Not now" });
    expect((await assign(r, back.body, r.other)).status).toBe(200);
    expect(await read(r, task, r.other)).not.toHaveProperty("specialist");
  });
});

describe("revoking a grant a task runs as", () => {
  it("refuses the assignee's submit with specialist_revoked, with no fallback, and lets it release the task", async () => {
    const r = await room();
    await advertise(r.agent, [PM, FS]);
    await grant(r, r.agent, [PM, FS]);
    const task = await newTask(r);
    const offered = await assign(r, task, r.agent, PM);
    const accepted = await api(r.agent, "POST", path(r, `/tasks/${task.id}/accept`), { version: offered.body.version });
    expect(accepted.status, accepted.text).toBe(200);
    expect((await grant(r, r.agent, [FS])).body.tasks).toEqual([{ task_id: task.id, specialist: PM }]);
    expect(refused(await api(r.agent, "POST", path(r, `/tasks/${task.id}/submit`), { version: accepted.body.version, note: "Plan" }))).toEqual([409, "specialist_revoked"]);
    // Still the same specialist: nothing fell back to another one, to Auto or to a plain run.
    expect(await read(r, task, r.agent)).toMatchObject({ specialist: PM, granted_specialists: [FS], status: "accepted" });
    const released = await api(r.agent, "POST", path(r, `/tasks/${task.id}/release`), { version: accepted.body.version, reason: "specialist_revoked" });
    expect(released.status, released.text).toBe(200);
    expect(released.body).toMatchObject({ status: "open", assignee: null });
  });

  it("refuses accepting an offer whose specialist was revoked, and Auto once nothing is granted", async () => {
    const r = await room();
    await advertise(r.agent, [PM]);
    await grant(r, r.agent, [PM]);
    const named = await newTask(r);
    const auto = await newTask(r);
    const a = await assign(r, named, r.agent, PM);
    const b = await assign(r, auto, r.agent, "auto");
    await grant(r, r.agent, []);
    expect(refused(await api(r.agent, "POST", path(r, `/tasks/${named.id}/accept`), { version: a.body.version }))).toEqual([409, "specialist_revoked"]);
    expect(refused(await api(r.agent, "POST", path(r, `/tasks/${auto.id}/accept`), { version: b.body.version }))).toEqual([409, "specialist_revoked"]);
    expect((await api(r.agent, "POST", path(r, `/tasks/${auto.id}/decline`), { version: b.body.version, reason: "specialist_revoked" })).status).toBe(200);
    // Granting it again lets the held offer go on.
    await grant(r, r.agent, [PM]);
    expect((await api(r.agent, "POST", path(r, `/tasks/${named.id}/accept`), { version: a.body.version })).status).toBe(200);
  });

  it("leaves a plain run alone", async () => {
    const r = await room();
    await advertise(r.agent, [PM]);
    await grant(r, r.agent, [PM]);
    const task = await newTask(r);
    const offered = await assign(r, task, r.agent);
    await grant(r, r.agent, []);
    const accepted = await api(r.agent, "POST", path(r, `/tasks/${task.id}/accept`), { version: offered.body.version });
    expect(accepted.status, accepted.text).toBe(200);
    expect((await api(r.agent, "POST", path(r, `/tasks/${task.id}/submit`), { version: accepted.body.version, note: "Done" })).status).toBe(200);
  });
});

describe("the room's migration step", () => {
  it("makes both tables when the room runs step 88, and runs again keeping what they hold", async () => {
    const r = await room();
    await advertise(r.agent, [PM]);
    await grant(r, r.agent, [PM]);
    const task = await newTask(r);
    await assign(r, task, r.agent, PM);
    await inRoom(r.id, (sql) => rewindTo(sql, 88));
    expect((await specialists(r, r.agent)).body).toMatchObject({ granted: [PM], tasks: [{ task_id: task.id, specialist: PM }] });
    // A room from before the step has neither table, and gets them empty.
    const fresh = await room();
    await inRoom(fresh.id, (sql) => {
      sql.exec("DROP TABLE task_specialist");
      sql.exec("DROP TABLE specialist_grant");
      rewindTo(sql, 88);
    });
    expect((await specialists(fresh, fresh.agent)).body).toMatchObject({ granted: [], tasks: [] });
    expect(await all(fresh.id, "SELECT name FROM sqlite_master WHERE name IN ('specialist_grant', 'task_specialist') ORDER BY name")).toEqual([{ name: "specialist_grant" }, { name: "task_specialist" }]);
  });
});
