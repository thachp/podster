import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { rewindTo } from "./schema-steps.ts";

// The record of the specialists that ran (issue 749, slice 5; docs/spec/RUNNER-DEEP-AGENTS.md section 5, answer A6): the
// assignee's submit or release may carry `specialists`, checked against the task's assignment and the room's grant, and
// recorded as ID-only `task.specialist_ran` events in the same transaction. Nothing here has run against staging.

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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `spr-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const AGENT_ORG = "org_spr_agents";
const REGISTRAR: Who = { id: "per_spr_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
const PM = "product_manager";
const FS = "full_stack_engineer";

let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; agent: Who; other: Who; outside: Who };
/** A room with a human admin, a person member who may create and assign tasks, and two agents, each registered fresh. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_spr_${n}`;
  const owner: Who = { id: `per_spr_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Specialist History" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_spr_adm_${n}`, org };
  const member: Who = { id: `per_spr_mem_${n}`, org };
  const agent: Who = { id: `agt_spr_${n}_a`, org: AGENT_ORG, kind: "agent" };
  const other: Who = { id: `agt_spr_${n}_b`, org: AGENT_ORG, kind: "agent" };
  const outside: Who = { id: `agt_spr_${n}_out`, org: AGENT_ORG, kind: "agent" };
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

// The room step that makes `task_specialist_run`.
const STEP = 94;

const run = (catalog_id: string, extra: Record<string, unknown> = {}) => ({ catalog_id, mode: "explicit", seq: 1, outcome: "completed", tool_calls: 4, refusals: 1, ...extra });
const submit = (r: Room, task: any, version: number, specialists?: unknown, who: Who = r.agent) =>
  api(who, "POST", path(r, `/tasks/${task.id}/submit`), specialists === undefined ? { version, note: "Plan" } : { version, note: "Plan", specialists });
const release = (r: Room, task: any, version: number, specialists?: unknown) =>
  api(r.agent, "POST", path(r, `/tasks/${task.id}/release`), specialists === undefined ? { version, reason: "specialist_revoked" } : { version, reason: "specialist_revoked", specialists });
const ranRows = (r: Room) => all(r.id, "SELECT e.type, e.actor_id, e.task_id, e.reason, e.subject_id, s.catalog_id, s.mode, s.seq, s.outcome, s.tool_calls, s.refusals FROM task_specialist_run s JOIN event e ON e.id = s.event_id ORDER BY e.seq");

/** A task offered to the room's agent as `specialist`, and accepted. Answers the task and its accepted version. */
async function accepted(r: Room, specialist?: string, advertised = [PM, FS], granted = [PM]) {
  await advertise(r.agent, advertised);
  await grant(r, r.agent, granted);
  const task = await newTask(r);
  const offered = await assign(r, task, r.agent, specialist);
  expect(offered.status, offered.text).toBe(200);
  const took = await api(r.agent, "POST", path(r, `/tasks/${task.id}/accept`), { version: offered.body.version });
  expect(took.status, took.text).toBe(200);
  return { task, version: took.body.version as number };
}

describe("a submit's record of the specialist that ran", () => {
  it("records the named specialist as an ID-only event before the submission, with its codes and counts, to nobody's inbox", async () => {
    const r = await room();
    const { task, version } = await accepted(r, PM);
    const sent = await submit(r, task, version, [run(PM)]);
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body.status).toBe("submitted");
    expect(await ranRows(r)).toEqual([{ type: "task.specialist_ran", actor_id: r.agent.id, task_id: task.id, reason: null, subject_id: null, catalog_id: PM, mode: "explicit", seq: 1, outcome: "completed", tool_calls: 4, refusals: 1 }]);
    const events = await all(r.id, "SELECT id, type FROM event WHERE task_id = ? ORDER BY seq", task.id);
    const types = events.map((e: any) => e.type);
    expect(types.indexOf("task.specialist_ran")).toBe(types.indexOf("task.submitted") - 1);
    const ran: any = events.find((e: any) => e.type === "task.specialist_ran");
    expect(await all(r.id, "SELECT * FROM outbox WHERE event_id = ?", ran.id)).toEqual([]);
    // History and activity show it to whoever may see the task, as codes and counts.
    const shown = { catalog_id: PM, mode: "explicit", seq: 1, outcome: "completed", tool_calls: 4, refusals: 1 };
    for (const who of [r.owner, r.member, r.agent]) {
      const history = (await api(who, "GET", path(r, `/tasks/${task.id}`))).body.history as any[];
      expect(history.find((e) => e.type === "task.specialist_ran"), who.id).toMatchObject({ specialist_run: shown, reason: null });
      const activity = (await api(who, "GET", path(r, `/activity?task=${task.id}`))).body.events as any[];
      expect(activity.find((e) => e.type === "task.specialist_ran"), who.id).toMatchObject({ specialist_run: shown });
    }
    // Every other event reads as before.
    const activity = (await api(r.owner, "GET", path(r, "/activity"))).body.events as any[];
    expect(activity.filter((e) => e.type !== "task.specialist_ran").some((e) => "specialist_run" in e)).toBe(false);
  });

  it("refuses a record that doesn't match the assignment with specialist_record_invalid, and keeps nothing of the submit", async () => {
    const r = await room();
    const { task, version } = await accepted(r, PM, [PM, FS], [PM, FS]);
    for (const record of [[run(FS)], [run(PM, { mode: "auto" })], [run(PM, { seq: 2 })], [run(PM), run(PM, { seq: 2 })], [run(PM, { outcome: "refused" })]]) {
      expect(refused(await submit(r, task, version, record)), JSON.stringify(record)).toEqual([409, "specialist_record_invalid"]);
    }
    expect(await ranRows(r)).toEqual([]);
    expect((await read(r, task, r.agent)).status).toBe("accepted");
    // A record that holds, or none at all, goes through.
    expect((await submit(r, task, version, [])).status).toBe(200);
  });

  it("refuses a malformed record with invalid_argument naming the field", async () => {
    const r = await room();
    const { task, version } = await accepted(r, PM);
    for (const record of ["product_manager", [PM], [run(PM, { note: "I planned it" })], [run(PM, { tool_calls: "4" })], [run(PM, { tool_calls: -1 })], [run(PM, { outcome: "done" })], [run(PM, { mode: "Explicit" })], [run("Product manager")], Array.from({ length: 21 }, (_, i) => run(PM, { seq: i + 1 }))]) {
      const answer = await submit(r, task, version, record);
      expect(refused(answer), JSON.stringify(record).slice(0, 80)).toEqual([400, "invalid_argument"]);
      expect(answer.text).not.toContain("I planned it");
    }
    expect(await ranRows(r)).toEqual([]);
  });

  it("refuses any record for a plain run", async () => {
    const r = await room();
    const { task, version } = await accepted(r);
    expect(refused(await submit(r, task, version, [run(PM)]))).toEqual([409, "specialist_record_invalid"]);
    expect((await submit(r, task, version)).status).toBe(200);
    expect(await ranRows(r)).toEqual([]);
  });
});

describe("a release's record", () => {
  it("records a named specialist the room stopped granting as revoked, and the task comes back", async () => {
    const r = await room();
    const { task, version } = await accepted(r, PM, [PM, FS], [PM, FS]);
    await grant(r, r.agent, [FS]);
    const back = await release(r, task, version, [run(PM, { outcome: "revoked", tool_calls: 2, refusals: 0 })]);
    expect(back.status, back.text).toBe(200);
    expect(back.body).toMatchObject({ status: "open", assignee: null });
    expect(await ranRows(r)).toMatchObject([{ catalog_id: PM, outcome: "revoked", tool_calls: 2, refusals: 0 }]);
  });

  it("refuses a release whose record names another specialist, and releases with none", async () => {
    const r = await room();
    const { task, version } = await accepted(r, PM);
    expect(refused(await release(r, task, version, [run(FS, { outcome: "failed" })]))).toEqual([409, "specialist_record_invalid"]);
    expect((await read(r, task, r.agent)).status).toBe("accepted");
    expect((await release(r, task, version)).status).toBe(200);
  });
});

describe("a record under Auto", () => {
  it("takes auto entries in order: granted ones that ran, and a refused delegation by catalog ID", async () => {
    const r = await room();
    const { task, version } = await accepted(r, "auto", [PM, FS], [PM, FS]);
    const record = [run(PM, { mode: "auto" }), run("qa", { mode: "auto", seq: 2, outcome: "refused", tool_calls: 0 }), run(FS, { mode: "auto", seq: 3, outcome: "cap_reached" })];
    expect(refused(await submit(r, task, version, [run("qa", { mode: "auto", outcome: "completed" })]))).toEqual([409, "specialist_record_invalid"]);
    expect(refused(await submit(r, task, version, [run(PM)]))).toEqual([409, "specialist_record_invalid"]);
    const sent = await submit(r, task, version, record);
    expect(sent.status, sent.text).toBe(200);
    expect((await ranRows(r)).map((row: any) => [row.catalog_id, row.mode, row.seq, row.outcome])).toEqual([
      [PM, "auto", 1, "completed"],
      ["qa", "auto", 2, "refused"],
      [FS, "auto", 3, "cap_reached"],
    ]);
  });
});

describe("an Auto record's revoked entries (945 review, L1)", () => {
  const auto = (catalog_id: string, seq: number, outcome: string) => run(catalog_id, { mode: "auto", seq, outcome, tool_calls: 0, refusals: 0 });

  it("takes a revoked entry only for a specialist the room granted the agent at some time since the offer", async () => {
    const r = await room();
    const { task, version } = await accepted(r, "auto", [PM, FS], [PM]);
    // Never granted: history would say a grant ended that never existed.
    expect(refused(await release(r, task, version, [auto(PM, 1, "completed"), auto(FS, 2, "revoked")]))).toEqual([409, "specialist_record_invalid"]);
    // Granted after the offer, then taken away: it did lose its grant.
    expect((await grant(r, r.agent, [PM, FS])).status).toBe(200);
    expect((await grant(r, r.agent, [PM])).status).toBe(200);
    const back = await release(r, task, version, [auto(PM, 1, "completed"), auto(FS, 2, "revoked")]);
    expect(back.status, back.text).toBe(200);
    expect((await ranRows(r)).map((row: any) => [row.catalog_id, row.seq, row.outcome])).toEqual([
      [PM, 1, "completed"],
      [FS, 2, "revoked"],
    ]);
  });

  it("doesn't count a grant that ended before the offer, and still takes one granted now", async () => {
    const r = await room();
    await advertise(r.agent, [PM, FS]);
    expect((await grant(r, r.agent, [PM, FS])).status).toBe(200);
    expect((await grant(r, r.agent, [PM])).status).toBe(200);
    // Those changes are from before the offer, whatever the clock's resolution.
    await inRoom(r.id, (sql) => sql.exec("UPDATE audit_event SET created_at = 1 WHERE action = 'specialists.granted'"));
    const { task, version } = await accepted(r, "auto", [PM, FS], [PM]);
    expect(refused(await release(r, task, version, [auto(FS, 1, "revoked")]))).toEqual([409, "specialist_record_invalid"]);
    // Still granted, but its Runner stopped offering it: the run's part ended as revoked.
    expect((await release(r, task, version, [auto(PM, 1, "revoked")])).status).toBe(200);
  });
});

describe("the room's migration step", () => {
  it("makes the table when the room runs its step, and runs again keeping what it holds", async () => {
    const r = await room();
    const { task, version } = await accepted(r, PM);
    expect((await submit(r, task, version, [run(PM)])).status).toBe(200);
    await inRoom(r.id, (sql) => rewindTo(sql, STEP));
    expect((await api(r.owner, "GET", path(r, `/tasks/${task.id}`))).body.history.find((e: any) => e.type === "task.specialist_ran")).toMatchObject({ specialist_run: { catalog_id: PM } });
    const fresh = await room();
    await inRoom(fresh.id, (sql) => {
      sql.exec("DROP TABLE task_specialist_run");
      rewindTo(sql, STEP);
    });
    expect((await api(fresh.owner, "GET", path(fresh))).status).toBe(200);
    expect(await all(fresh.id, "SELECT name FROM sqlite_master WHERE name = 'task_specialist_run'")).toEqual([{ name: "task_specialist_run" }]);
  });
});
