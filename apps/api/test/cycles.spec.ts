import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// Cycles (docs/spec/CYCLES.md, build step 2 with step 1's contract): the room's switch, the cycle commands, a task's cycle,
// `createTask`'s `cycle_id`, `getCycles`, `cycle_id` on task reads, the `listTasks` filter, and events. The switch is
// `ManageRoom`, people only (ruling 1); while off, reads hide cycles and writes answer `cycles_off` (ruling 2). Cycles never
// write an outbox row or move `task.version` or `plan_revision`. Nothing here has run against staging.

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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `cy-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const shift = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const AGENT_ORG = "org_cy_agents";
const agents = {
  member: { id: "agt_cy_member", org: AGENT_ORG, kind: "agent" } as Who,
  coordinator: { id: "agt_cy_coord", org: AGENT_ORG, kind: "agent" } as Who,
  admin: { id: "agt_cy_admin", org: AGENT_ORG, kind: "agent" } as Who,
  guest: { id: "agt_cy_guest", org: AGENT_ORG, kind: "agent" } as Who,
};
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; guest: Who };
/** A room with a human admin, member and guest, a guest who may create, and an agent in each place section 4 names. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_cy_${n}`;
  const owner: Who = { id: `per_cy_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Cycles" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_cy_adm_${n}`, org };
  const member: Who = { id: `per_cy_mem_${n}`, org };
  const guest: Who = { id: `per_cy_gst_${n}`, org };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    grant(member, "all_create");
    add(guest, "person", "guest");
    grant(guest, "own_create");
    add(agents.member, "agent", "member");
    grant(agents.member, "all_create");
    add(agents.coordinator, "agent", "member");
    grant(agents.coordinator, "coordinate");
    add(agents.admin, "agent", "admin");
    add(agents.guest, "agent", "guest");
    grant(agents.guest, "own_create");
  });
  return { id, owner, admin, member, guest };
}

const path = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r))).body.policy_version as number;
const setSwitch = async (r: Room, on: boolean, who: Who = r.owner) => api(who, "PUT", path(r, "/planning"), { policy_version: await policyVersion(r), cycles: on });
const cycles = (r: Room, who: Who = r.owner) => api(who, "GET", path(r, "/cycles"));
const create = (r: Room, body: object, who: Who = r.owner, idempotencyKey?: string) => api(who, "POST", path(r, "/cycles"), body, idempotencyKey);
const update = (r: Room, cycle: string, body: object, who: Who = r.owner) => api(who, "POST", path(r, `/cycles/${cycle}/update`), body);
const end = (r: Room, cycle: string, body: object, who: Who = r.owner) => api(who, "POST", path(r, `/cycles/${cycle}/end`), body);
const setTask = (r: Room, task: string, cycle: string | null, who: Who = r.owner) => api(who, "PUT", path(r, `/tasks/${task}/cycle`), { cycle_id: cycle });
const task = async (r: Room, who: Who = r.owner, extra: object = {}) => {
  const made = await api(who, "POST", path(r, "/tasks"), { title: "Fix the build", instructions: "Make CI pass.", ...extra });
  expect(made.status, made.text).toBe(200);
  return made.body.id as string;
};
const status = (r: Room, id: string, value: string) => inRoom(r.id, (sql) => sql.exec("UPDATE task SET status = ? WHERE id = ?", value, id));
const today = async (r: Room) => (await cycles(r)).body.today as string;
const types = async (r: Room, who: Who = r.owner) => ((await api(who, "GET", path(r, "/activity?order=newest"))).body.events as any[]).map((e) => e.type);
/** What a cycle command must never touch: the outbox, every task's version and the plan's revision. */
const untouched = (r: Room) => inRoom(r.id, (sql) => JSON.stringify([
  sql.exec("SELECT count(*) AS n FROM outbox").one().n,
  sql.exec("SELECT id, version, status, assignee_id FROM task ORDER BY id").toArray(),
  sql.exec("SELECT plan_revision FROM workspace").one().plan_revision,
]));

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_cy_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("the switch", () => {
  it("starts off, hiding every read and refusing every write with cycles_off, after who is asking", async () => {
    const r = await room();
    const t = await task(r);
    expect((await cycles(r)).body).toEqual({ enabled: false });
    expect((await cycles(r, agents.guest)).body).toEqual({ enabled: false });
    expect((await api(r.owner, "GET", path(r))).body.cycles_enabled).toBe(false);
    const body = { name: "Cycle 1", start_date: "2026-11-23", end_date: "2026-11-27" };
    expect(refused(await create(r, body))).toEqual([409, "cycles_off"]);
    // Who first: someone who may not manage cycles is told that, not that they're off.
    expect(refused(await create(r, body, r.member))).toEqual([403, "not_allowed"]);
    expect(refused(await update(r, "cyc_x", { version: 1, name: "x" }))).toEqual([409, "cycles_off"]);
    expect(refused(await end(r, "cyc_x", { version: 1, unfinished: "leave" }))).toEqual([409, "cycles_off"]);
    expect(refused(await setTask(r, t, null))).toEqual([409, "cycles_off"]);
    expect(refused(await api(r.owner, "GET", path(r, "/tasks?cycle=none")))).toEqual([409, "cycles_off"]);
    const before = await all(r.id, "SELECT count(*) AS n FROM task");
    expect(refused(await api(r.owner, "POST", path(r, "/tasks"), { title: "x", instructions: "y", cycle_id: "cyc_x" }))).toEqual([409, "cycles_off"]);
    expect(await all(r.id, "SELECT count(*) AS n FROM task")).toEqual(before);
    // Task reads say nothing of cycles while they're off.
    const read = (await api(r.owner, "GET", path(r, `/tasks/${t}`))).body.task;
    expect(read).not.toHaveProperty("cycle_id");
    expect(read).not.toHaveProperty("can_set_cycle");
    expect((await api(r.owner, "GET", path(r, "/tasks"))).body.tasks[0]).not.toHaveProperty("cycle_id");
    expect(await all(r.id, "SELECT count(*) AS n FROM cycle")).toEqual([{ n: 0 }]);
  });

  it("is the owner's or a human admin's alone, audited, told to everyone and notifying nobody", async () => {
    const r = await room();
    for (const who of [r.member, r.guest, ...Object.values(agents)]) {
      expect(refused(await setSwitch(r, true, who)), who.id).toEqual([403, "not_allowed"]);
    }
    const outbox = await all(r.id, "SELECT count(*) AS n FROM outbox");
    const version = await policyVersion(r);
    const on = await setSwitch(r, true);
    expect(on.status, on.text).toBe(200);
    expect(on.body).toEqual({ cycles: true, policy_version: version + 1 });
    expect((await api(r.owner, "GET", path(r))).body.cycles_enabled).toBe(true);
    expect((await cycles(r)).body).toMatchObject({ enabled: true, timezone: "UTC", complete: true, can: { manage: true, switch: true }, cycles: [] });
    // Saving the value already there changes nothing.
    expect((await setSwitch(r, true, r.admin)).body).toEqual({ cycles: true, policy_version: version + 1 });
    expect((await setSwitch(r, false, r.admin)).body).toEqual({ cycles: false, policy_version: version + 2 });
    expect(refused(await api(r.owner, "PUT", path(r, "/planning"), { policy_version: version, cycles: true }))).toEqual([409, "version_conflict"]);
    expect(refused(await api(r.owner, "PUT", path(r, "/planning"), { policy_version: version + 2, cycles: "yes" }))).toEqual([400, "invalid_argument"]);
    expect(await all(r.id, "SELECT actor_id, action, prior_json, new_json FROM audit_event WHERE action = 'workspace.cycles_changed' ORDER BY seq")).toEqual([
      { actor_id: r.owner.id, action: "workspace.cycles_changed", prior_json: '{"cycles":false}', new_json: '{"cycles":true}' },
      { actor_id: r.admin.id, action: "workspace.cycles_changed", prior_json: '{"cycles":true}', new_json: '{"cycles":false}' },
    ]);
    // IDs only: no task, no subject, nothing about which way.
    expect(await all(r.id, "SELECT task_id, subject_id, reason FROM event WHERE type = 'workspace.cycles_changed'")).toEqual([
      { task_id: null, subject_id: null, reason: null }, { task_id: null, subject_id: null, reason: null },
    ]);
    expect(await all(r.id, "SELECT count(*) AS n FROM outbox")).toEqual(outbox);
    // Everyone in the room sees it, a guest agent limited to its own tasks included.
    expect(await types(r, agents.guest)).toContain("workspace.cycles_changed");
    // A cycle while off shows nobody, and coming back on shows it again.
    const c = await (async () => { await setSwitch(r, true); return (await create(r, { name: "Cycle 1", start_date: "2026-11-23", end_date: "2026-11-27" })).body.id; })();
    await setSwitch(r, false);
    expect(await all(r.id, "SELECT id FROM cycle")).toEqual([{ id: c }]);
    expect(await types(r)).not.toContain("cycle.created");
    expect((await api(r.owner, "GET", path(r, "/events"))).body.events.map((e: any) => e.type)).not.toContain("cycle.created");
    await setSwitch(r, true);
    expect(await types(r)).toContain("cycle.created");
    expect((await cycles(r)).body.cycles.map((x: any) => x.id)).toEqual([c]);
  });

  it("is refused, as every cycle write is, in an archived room", async () => {
    const r = await room();
    await setSwitch(r, true);
    expect((await api(r.owner, "POST", path(r, "/archive"), { policy_version: await policyVersion(r) })).status).toBe(200);
    expect(refused(await setSwitch(r, false))).toEqual([409, "workspace_archived"]);
    expect(refused(await create(r, { name: "Late", start_date: "2026-11-23", end_date: "2026-11-27" }))).toEqual([409, "workspace_archived"]);
  });
});

describe("creating and editing a cycle", () => {
  it("is for the owner, human admins and coordinators, person or agent, and never overlaps", async () => {
    const r = await room();
    await setSwitch(r, true);
    const body = { name: "  Cycle 12 ", goal: "Ship the board", start_date: "2026-11-23", end_date: "2026-11-27" };
    for (const who of [r.member, r.guest, agents.member, agents.admin, agents.guest]) {
      expect(refused(await create(r, body, who)), who.id).toEqual([403, "not_allowed"]);
    }
    expect(refused(await create(r, body, { id: "per_cy_outsider", org: "org_cy_out" }))).toEqual([404, "workspace_not_found"]);
    const before = await untouched(r);
    const made = await create(r, body, agents.coordinator);
    expect(made.status, made.text).toBe(200);
    expect(made.body).toMatchObject({ name: "Cycle 12", goal: "Ship the board", start_date: "2026-11-23", end_date: "2026-11-27", ended_at: null, version: 1, counts: { tasks: 0, completed: 0, unfinished: 0 } });
    expect(made.body.id).toMatch(/^cyc_[0-9a-f]{32}$/);
    expect(await untouched(r)).toBe(before);
    expect(await all(r.id, "SELECT actor_id, task_id, subject_id FROM event WHERE type = 'cycle.created'")).toEqual([{ actor_id: agents.coordinator.id, task_id: null, subject_id: made.body.id }]);
    // An overlap names the cycle it clashes with, by ID and dates, never its name.
    const clash = await create(r, { name: "Next", start_date: "2026-11-27", end_date: "2026-12-04" }, r.admin);
    expect(refused(clash)).toEqual([409, "cycle_overlap"]);
    expect(clash.body.error.details).toEqual({ cycle_id: made.body.id, start_date: "2026-11-23", end_date: "2026-11-27" });
    expect(clash.text).not.toContain("Cycle 12");
    expect((await create(r, { name: "Next", start_date: "2026-11-30", end_date: "2026-12-04" }, r.admin)).status).toBe(200);
    for (const bad of [
      { name: "", start_date: "2026-12-07", end_date: "2026-12-11" },
      { name: "x".repeat(41), start_date: "2026-12-07", end_date: "2026-12-11" },
      { name: "a\nb", start_date: "2026-12-07", end_date: "2026-12-11" },
      { name: "x", goal: "g".repeat(121), start_date: "2026-12-07", end_date: "2026-12-11" },
      { name: "x", start_date: "2026-12-11", end_date: "2026-12-07" },
      { name: "x", start_date: "2026-12-07", end_date: "2027-03-08" },
      { name: "x", start_date: "1999-12-07", end_date: "1999-12-11" },
      { name: "x", start_date: "2026-02-30", end_date: "2026-03-02" },
      { name: "x", start_date: "2026-12-07" },
      { name: "x", start_date: "2026-12-07", end_date: "2026-12-11", colour: "red" },
    ]) expect(refused(await create(r, bad)), JSON.stringify(bad)).toEqual([400, "invalid_argument"]);
    // 91 days, both included, is the longest.
    expect((await create(r, { name: "Long", start_date: "2027-01-01", end_date: "2027-04-01" })).status).toBe(200);
  });

  it("holds at most 200 cycles, and a replay answers the first time without another", async () => {
    const r = await room();
    await setSwitch(r, true);
    const first = await create(r, { name: "Once", start_date: "2026-11-23", end_date: "2026-11-27" }, r.owner, "cy-replay");
    expect((await create(r, { name: "Once", start_date: "2026-11-23", end_date: "2026-11-27" }, r.owner, "cy-replay")).body).toEqual(first.body);
    expect(await all(r.id, "SELECT count(*) AS n FROM cycle")).toEqual([{ n: 1 }]);
    await inRoom(r.id, (sql) => {
      for (let i = 1; i < 200; i++) {
        const start = shift("2001-01-01", i * 7);
        sql.exec("INSERT INTO cycle (id, name, goal, start_date, end_date, version, created_by, created_at, updated_at) VALUES (?, 'old', '', ?, ?, 1, 'per_x', 1, 1)", `cyc_old_${i}`, start, shift(start, 6));
      }
    });
    expect(refused(await create(r, { name: "One too many", start_date: "2090-01-01", end_date: "2090-01-07" }))).toEqual([409, "limit_exceeded"]);
    expect((await cycles(r)).body.cycles).toHaveLength(200);
  });

  it("edits at the current version, keeps an ended cycle's dates, and never moves into another cycle", async () => {
    const r = await room();
    await setSwitch(r, true);
    const a = (await create(r, { name: "A", start_date: "2026-11-23", end_date: "2026-11-27" })).body;
    await create(r, { name: "B", start_date: "2026-11-30", end_date: "2026-12-04" });
    expect(refused(await update(r, a.id, { version: 1, name: "A2" }, r.member))).toEqual([403, "not_allowed"]);
    const renamed = await update(r, a.id, { version: 1, name: "A2", goal: "Board" }, agents.coordinator);
    expect(renamed.body).toMatchObject({ id: a.id, name: "A2", goal: "Board", version: 2 });
    expect(refused(await update(r, a.id, { version: 1, name: "A3" }))).toEqual([409, "version_conflict"]);
    // Saving what's there changes nothing.
    expect((await update(r, a.id, { version: 2, name: "A2" })).body.version).toBe(2);
    const clash = await update(r, a.id, { version: 2, end_date: "2026-11-30" });
    expect(refused(clash)).toEqual([409, "cycle_overlap"]);
    expect(clash.body.error.details.start_date).toBe("2026-11-30");
    expect((await update(r, a.id, { version: 2, start_date: "2026-11-20" })).body).toMatchObject({ start_date: "2026-11-20", version: 3 });
    expect(refused(await update(r, a.id, { version: 3, name: null }))).toEqual([400, "invalid_argument"]);
    expect(refused(await update(r, "cyc_unknown", { version: 1, name: "x" }))).toEqual([404, "cycle_not_found"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE cycle SET ended_at = 1, ended_by = 'per_x' WHERE id = ?", a.id));
    expect(refused(await update(r, a.id, { version: 3, end_date: "2026-11-26" }))).toEqual([409, "invalid_transition"]);
    expect((await update(r, a.id, { version: 3, name: "Done" })).body).toMatchObject({ name: "Done", state: "past", version: 4 });
    expect(await all(r.id, "SELECT count(*) AS n FROM event WHERE type = 'cycle.updated' AND subject_id = ?", a.id)).toEqual([{ n: 3 }]);
  });
});

describe("a task's cycle", () => {
  it("follows the plan's rule, finished tasks included, and moves no version, revision or outbox", async () => {
    const r = await room();
    await setSwitch(r, true);
    const c = (await create(r, { name: "C", start_date: "2026-11-23", end_date: "2026-11-27" })).body.id;
    const t = await task(r);
    const before = await untouched(r);
    // Refusals first: an ordinary member who isn't its requester, a guest who can't see it, an unknown cycle.
    expect(refused(await setTask(r, t, c, r.member))).toEqual([403, "not_allowed"]);
    expect(refused(await setTask(r, t, c, agents.guest))).toEqual([404, "task_not_found"]);
    expect(refused(await setTask(r, t, "cyc_unknown"))).toEqual([404, "cycle_not_found"]);
    expect(refused(await api(r.owner, "PUT", path(r, `/tasks/${t}/cycle`), {}))).toEqual([400, "invalid_argument"]);
    const set = await setTask(r, t, c, agents.coordinator);
    expect(set.body).toEqual({ task_id: t, cycle_id: c });
    expect(await untouched(r)).toBe(before);
    expect(await all(r.id, "SELECT actor_id, task_id, subject_id FROM event WHERE type = 'task.cycle_changed'")).toEqual([{ actor_id: agents.coordinator.id, task_id: t, subject_id: c }]);
    // Saving what's there changes nothing.
    await setTask(r, t, c);
    expect(await all(r.id, "SELECT count(*) AS n FROM task_cycle_change")).toEqual([{ n: 1 }]);
    // A finished task's cycle can still change (ruling 7), here to No cycle.
    await status(r, t, "completed");
    expect((await setTask(r, t, null, r.admin)).body).toEqual({ task_id: t, cycle_id: null });
    expect(await all(r.id, "SELECT old_cycle_id, new_cycle_id, via FROM task_cycle_change ORDER BY seq")).toEqual([
      { old_cycle_id: null, new_cycle_id: c, via: "set" }, { old_cycle_id: c, new_cycle_id: null, via: "set" },
    ]);
    expect(await all(r.id, "SELECT count(*) AS n FROM task_cycle")).toEqual([{ n: 0 }]);
  });

  it("shows on task reads with whether the caller may set it, and narrows listTasks on the server", async () => {
    const r = await room();
    await setSwitch(r, true);
    const c = (await create(r, { name: "C", start_date: "2026-11-23", end_date: "2026-11-27" })).body.id;
    const inside = await task(r);
    const outside = await task(r, r.member);
    await setTask(r, inside, c);
    expect((await api(r.owner, "GET", path(r, `/tasks/${inside}`))).body.task).toMatchObject({ cycle_id: c, can_set_cycle: true });
    expect((await api(r.member, "GET", path(r, `/tasks/${inside}`))).body.task).toMatchObject({ cycle_id: c, can_set_cycle: false });
    expect((await api(r.member, "GET", path(r, `/tasks/${outside}`))).body.task).toMatchObject({ cycle_id: null, can_set_cycle: true });
    const ids = async (query: string) => ((await api(r.owner, "GET", path(r, `/tasks${query}`))).body.tasks as any[]).map((t) => [t.id, t.cycle_id]);
    expect(await ids(`?cycle=${c}`)).toEqual([[inside, c]]);
    expect(await ids("?cycle=none")).toEqual([[outside, null]]);
    expect(await ids("")).toEqual([[inside, c], [outside, null]]);
    expect(refused(await api(r.owner, "GET", path(r, "/tasks?cycle=cyc_unknown")))).toEqual([404, "cycle_not_found"]);
    // While off, history leaves out the cycle change and reads lose the field, and both come back on.
    await setSwitch(r, false);
    const history = async () => ((await api(r.owner, "GET", path(r, `/tasks/${inside}`))).body.history as any[]).map((h) => h.type);
    expect(await history()).not.toContain("task.cycle_changed");
    expect(await all(r.id, "SELECT cycle_id FROM task_cycle")).toEqual([{ cycle_id: c }]);
    await setSwitch(r, true);
    expect(await history()).toContain("task.cycle_changed");
    // A limited party to the task sees neither the change nor anyone's cycle tools beyond its own.
    expect(await types(r, agents.guest)).not.toContain("task.cycle_changed");
  });

  it("is given on createTask in the same transaction, only to a creator who could then set it", async () => {
    const r = await room();
    await setSwitch(r, true);
    const c = (await create(r, { name: "C", start_date: "2026-11-23", end_date: "2026-11-27" })).body.id;
    const made = await api(agents.member, "POST", path(r, "/tasks"), { title: "x", instructions: "y", cycle_id: c });
    expect(made.status, made.text).toBe(200);
    expect(made.body.cycle_id).toBe(c);
    expect(await all(r.id, "SELECT cycle_id FROM task_cycle WHERE task_id = ?", made.body.id)).toEqual([{ cycle_id: c }]);
    expect(await all(r.id, "SELECT via FROM task_cycle_change WHERE task_id = ?", made.body.id)).toEqual([{ via: "create" }]);
    expect((await api(r.owner, "POST", path(r, "/tasks"), { title: "x", instructions: "y" })).body.cycle_id).toBeNull();
    const before = await all(r.id, "SELECT count(*) AS n FROM task");
    // A guest who may create sees only its own tasks, so it may not put one in a cycle, and nothing is made.
    expect(refused(await api(agents.guest, "POST", path(r, "/tasks"), { title: "x", instructions: "y", cycle_id: c }))).toEqual([403, "not_allowed"]);
    expect(refused(await api(r.owner, "POST", path(r, "/tasks"), { title: "x", instructions: "y", cycle_id: "cyc_unknown" }))).toEqual([404, "cycle_not_found"]);
    expect(refused(await api(r.owner, "POST", path(r, "/tasks"), { title: "x", instructions: "y", cycle_id: 7 }))).toEqual([400, "invalid_argument"]);
    expect(await all(r.id, "SELECT count(*) AS n FROM task")).toEqual(before);
    // Without one, the guest creates as before.
    expect((await api(agents.guest, "POST", path(r, "/tasks"), { title: "x", instructions: "y" })).status).toBe(200);
  });
});

describe("reading cycles", () => {
  it("counts only what the viewer can see, and tells only those who see the whole room a cycle is unsettled", async () => {
    const r = await room();
    await setSwitch(r, true);
    const day = await today(r);
    const past = (await create(r, { name: "Past", start_date: shift(day, -10), end_date: shift(day, -6) })).body.id;
    const guestTask = await task(r, r.guest);
    const done = await task(r);
    const dropped = await task(r);
    for (const t of [guestTask, done, dropped]) await setTask(r, t, past);
    await status(r, done, "completed");
    await status(r, dropped, "canceled");
    const whole = (await cycles(r)).body;
    expect(whole).toMatchObject({ enabled: true, today: day, complete: true });
    expect(whole.cycles[0]).toMatchObject({ id: past, state: "past", unsettled: true, counts: { tasks: 2, completed: 1, unfinished: 1 } });
    const limited = (await cycles(r, r.guest)).body;
    expect(limited).toMatchObject({ complete: false, can: { manage: false, switch: false } });
    expect(limited.cycles[0]).toMatchObject({ id: past, unsettled: false, counts: { tasks: 1, completed: 0, unfinished: 1 } });
    expect((await cycles(r, agents.coordinator)).body.can).toEqual({ manage: true, switch: false });
    expect((await cycles(r, r.admin)).body.can).toEqual({ manage: true, switch: true });
    expect(refused(await cycles(r, { id: "per_cy_outsider", org: "org_cy_out" }))).toEqual([404, "workspace_not_found"]);
  });
});

describe("ending a cycle", () => {
  it("moves only unfinished tasks, only where chosen, ends early on yesterday, and records one event", async () => {
    const r = await room();
    await setSwitch(r, true);
    const day = await today(r);
    const current = (await create(r, { name: "Now", start_date: shift(day, -2), end_date: shift(day, 2) })).body;
    const next = (await create(r, { name: "Next", start_date: shift(day, 3), end_date: shift(day, 7) })).body;
    const [a, b, done] = [await task(r), await task(r), await task(r)];
    for (const t of [a, b, done]) await setTask(r, t, current.id);
    await status(r, done, "completed");
    expect(current.state).toBe("current");
    // Refusals: who, a stale version, a target that doesn't fit the choice, an upcoming cycle.
    expect(refused(await end(r, current.id, { version: 1, unfinished: "leave" }, r.member))).toEqual([403, "not_allowed"]);
    expect(refused(await end(r, current.id, { version: 2, unfinished: "leave" }))).toEqual([409, "version_conflict"]);
    expect(refused(await end(r, current.id, { version: 1, unfinished: "move" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await end(r, current.id, { version: 1, unfinished: "leave", to_cycle_id: next.id }))).toEqual([400, "invalid_argument"]);
    expect(refused(await end(r, current.id, { version: 1, unfinished: "move", to_cycle_id: current.id }))).toEqual([400, "invalid_argument"]);
    expect(refused(await end(r, current.id, { version: 1, unfinished: "move", to_cycle_id: "cyc_unknown" }))).toEqual([404, "cycle_not_found"]);
    expect(refused(await end(r, next.id, { version: 1, unfinished: "leave" }))).toEqual([409, "invalid_transition"]);
    const before = await untouched(r);
    const events = await all(r.id, "SELECT count(*) AS n FROM event WHERE type = 'task.cycle_changed'");
    const ended = await end(r, current.id, { version: 1, unfinished: "move", to_cycle_id: next.id }, agents.coordinator);
    expect(ended.status, ended.text).toBe(200);
    expect(ended.body).toMatchObject({ moved: 2, cycle: { id: current.id, state: "past", end_date: shift(day, -1), ended_at: expect.any(Number), version: 2, unsettled: false, counts: { tasks: 1, completed: 1, unfinished: 0 } } });
    expect(await untouched(r)).toBe(before);
    expect(await all(r.id, "SELECT task_id, cycle_id FROM task_cycle ORDER BY task_id")).toEqual(
      [[a, next.id], [b, next.id], [done, current.id]].sort().map(([task_id, cycle_id]) => ({ task_id, cycle_id })),
    );
    expect(await all(r.id, "SELECT count(*) AS n FROM task_cycle_change WHERE via = 'end' AND new_cycle_id = ?", next.id)).toEqual([{ n: 2 }]);
    expect(await all(r.id, "SELECT count(*) AS n FROM event WHERE type = 'task.cycle_changed'")).toEqual(events);
    expect(await all(r.id, "SELECT actor_id, task_id, subject_id FROM event WHERE type = 'cycle.ended'")).toEqual([{ actor_id: agents.coordinator.id, task_id: null, subject_id: current.id }]);
    expect(refused(await end(r, current.id, { version: 2, unfinished: "leave" }))).toEqual([409, "invalid_transition"]);
  });

  it("keeps a cycle begun today on its start, and settles a past one on no_cycle or leave", async () => {
    const r = await room();
    await setSwitch(r, true);
    const day = await today(r);
    const begun = (await create(r, { name: "Today", start_date: day, end_date: shift(day, 4) })).body;
    expect((await end(r, begun.id, { version: 1, unfinished: "leave" })).body.cycle).toMatchObject({ start_date: day, end_date: day, state: "past" });
    const past = (await create(r, { name: "Past", start_date: shift(day, -20), end_date: shift(day, -16) })).body;
    const earlier = (await create(r, { name: "Earlier", start_date: shift(day, -30), end_date: shift(day, -26) })).body;
    // A past cycle with nothing unfinished is settled, so it doesn't end.
    expect(refused(await end(r, past.id, { version: 1, unfinished: "leave" }))).toEqual([409, "invalid_transition"]);
    const open = await task(r);
    await setTask(r, open, past.id);
    // Moving to a past cycle isn't offered.
    expect(refused(await end(r, past.id, { version: 1, unfinished: "move", to_cycle_id: earlier.id }))).toEqual([400, "invalid_argument"]);
    const settled = await end(r, past.id, { version: 1, unfinished: "no_cycle" });
    expect(settled.body).toMatchObject({ moved: 1, cycle: { end_date: shift(day, -16), unsettled: false } });
    expect(await all(r.id, "SELECT count(*) AS n FROM task_cycle WHERE task_id = ?", open)).toEqual([{ n: 0 }]);
    // Leaving them keeps them in place, and the cycle is ended.
    const third = (await create(r, { name: "Third", start_date: shift(day, -40), end_date: shift(day, -36) })).body;
    await setTask(r, open, third.id);
    expect((await end(r, third.id, { version: 1, unfinished: "leave" })).body).toMatchObject({ moved: 0, cycle: { ended_at: expect.any(Number) } });
    expect(await all(r.id, "SELECT cycle_id FROM task_cycle WHERE task_id = ?", open)).toEqual([{ cycle_id: third.id }]);
  });
});
