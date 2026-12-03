import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// The decision log (docs/spec/DECISIONS.md, issue 797): proposing, editing while proposed, the status lifecycle, supersede links,
// who may decide (the architect's ruling 9: the owner, human admins and person Coordinators, never an agent), and reads kept to
// the room, and the room's Decisions switch (issue 837, ruling 16). Decisions write no outbox row and touch no task. Nothing here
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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `dec-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const AGENT_ORG = "org_dec_agents";
const agents = {
  member: { id: "agt_dec_member", org: AGENT_ORG, kind: "agent" } as Who,
  coordinator: { id: "agt_dec_coord", org: AGENT_ORG, kind: "agent" } as Who,
  admin: { id: "agt_dec_admin", org: AGENT_ORG, kind: "agent" } as Who,
};
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; coordinator: Who; guest: Who };
/** A room with a human admin, a member, a person coordinator and a guest, and agents as a member, a coordinator and an admin. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_dec_${n}`;
  const owner: Who = { id: `per_dec_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Decisions" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_dec_adm_${n}`, org };
  const member: Who = { id: `per_dec_mem_${n}`, org };
  const coordinator: Who = { id: `per_dec_crd_${n}`, org };
  const guest: Who = { id: `per_dec_gst_${n}`, org };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    grant(member, "all_create");
    add(coordinator, "person", "member");
    grant(coordinator, "coordinate");
    add(guest, "person", "guest");
    add(agents.member, "agent", "member");
    grant(agents.member, "all_create");
    add(agents.coordinator, "agent", "member");
    grant(agents.coordinator, "coordinate");
    add(agents.admin, "agent", "admin");
  });
  return { id, owner, admin, member, coordinator, guest };
}

const path = (r: Room | string, tail = "") => `/v1/workspaces/${typeof r === "string" ? r : r.id}${tail}`;
const propose = (r: Room, body: object, who: Who = r.owner, idempotencyKey?: string) => api(who, "POST", path(r, "/decisions"), body, idempotencyKey);
const update = (r: Room, id: string, body: object, who: Who = r.owner) => api(who, "POST", path(r, `/decisions/${id}/update`), body);
const setStatus = (r: Room, id: string, body: object, who: Who = r.owner) => api(who, "POST", path(r, `/decisions/${id}/status`), body);
const read = (r: Room, id: string, who: Who = r.owner) => api(who, "GET", path(r, `/decisions/${id}`));
const list = (r: Room, who: Who = r.owner, query = "") => api(who, "GET", path(r, `/decisions${query}`));
const archive = (r: Room, id: string, body: object, who: Who = r.owner, verb: "archive" | "restore" = "archive", idempotencyKey?: string) => api(who, "POST", path(r, `/decisions/${id}/${verb}`), body, idempotencyKey);
const ADR = { title: "Choose D1 for persistence", category: "architecture", context: "We need durable storage.", drivers: "- Cost\n- Latency", options: "1. D1\n2. PostgreSQL" };
const COMPLETE = { outcome: "D1", rationale: "It runs beside the Workers.", consequences: "Good: no new vendor. Bad: SQLite limits." };
const accepted = async (r: Room, body: object = ADR) => {
  const made = await propose(r, { ...body, ...COMPLETE });
  expect(made.status, made.text).toBe(200);
  const done = await setStatus(r, made.body.id, { version: made.body.version, status: "accepted" });
  expect(done.status, done.text).toBe(200);
  return done.body;
};
const untouched = (r: Room) => inRoom(r.id, (sql) => JSON.stringify([
  sql.exec("SELECT count(*) AS n FROM outbox").one().n,
  sql.exec("SELECT id, version, status FROM task ORDER BY id").toArray(),
]));

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_dec_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("proposing and editing", () => {
  it("proposes an ADR without an outcome, completes it, and accepts it, numbering per category", async () => {
    const r = await room();
    const before = await untouched(r);
    const adr = await propose(r, ADR, agents.member);
    expect(adr.status, adr.text).toBe(200);
    expect(adr.body).toMatchObject({ key: "ADR-0001", status: "proposed", category: "architecture", version: 1, outcome: "", author_id: agents.member.id, can: { edit: true, decide: false } });
    // A lean record counts on its own.
    const product = await propose(r, { title: "Ship public repositories first", category: "product", context: "Private needs Team." });
    expect(product.body.key).toBe("PDR-0001");
    expect((await propose(r, { title: "Second ADR", category: "architecture", context: "Another." })).body.key).toBe("ADR-0002");
    // The author, an agent, completes it.
    const done = await update(r, adr.body.id, { version: 1, ...COMPLETE, deciders: ["Owner", "Architect agent"], references: ["https://github.com/o/r/pull/7"] }, agents.member);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ version: 2, outcome: "D1", deciders: ["Owner", "Architect agent"], references: ["https://github.com/o/r/pull/7"] });
    const ok = await setStatus(r, adr.body.id, { version: 2, status: "accepted" });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body).toMatchObject({ status: "accepted", version: 3, history: [{ from: "proposed", to: "accepted", actor_id: r.owner.id }] });
    // A non-architecture record is accepted with the lean template too.
    const lean = await update(r, product.body.id, { version: 1, ...COMPLETE });
    expect((await setStatus(r, product.body.id, { version: lean.body.version, status: "accepted" })).body.status).toBe("accepted");
    const listed = (await list(r, r.guest)).body;
    expect(listed.decisions.map((d: any) => d.key).sort()).toEqual(["ADR-0001", "ADR-0002", "PDR-0001"]);
    expect(listed.can).toEqual({ propose: false, decide: false, switch: false });
    expect(await untouched(r)).toBe(before);
    const events = await all(r.id, "SELECT type, actor_id, task_id, subject_id FROM event WHERE type LIKE 'decision.%' AND subject_id = ? ORDER BY seq", adr.body.id);
    expect(events).toEqual([
      { type: "decision.proposed", actor_id: agents.member.id, task_id: null, subject_id: adr.body.id },
      { type: "decision.updated", actor_id: agents.member.id, task_id: null, subject_id: adr.body.id },
      { type: "decision.status_changed", actor_id: r.owner.id, task_id: null, subject_id: adr.body.id },
    ]);
  });

  it("refuses ADR-only fields on a lean record, bad fields, and those who may not propose or edit", async () => {
    const r = await room();
    expect(refused(await propose(r, { title: "x", category: "delivery", drivers: "Cost" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await propose(r, { title: "x", category: "unknown" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await propose(r, { title: "", category: "product" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await propose(r, { title: "x", category: "product", references: ["javascript:alert(1)"] }))).toEqual([400, "invalid_argument"]);
    expect(refused(await propose(r, { title: "x", category: "product", surprise: 1 }))).toEqual([400, "invalid_argument"]);
    expect(refused(await propose(r, { title: "x", category: "product", task_ids: ["tsk_nowhere"] }))).toEqual([404, "task_not_found"]);
    expect(refused(await propose(r, { title: "x", category: "product" }, r.guest))).toEqual([403, "not_allowed"]);
    const mine = await propose(r, ADR, agents.member);
    expect(refused(await update(r, mine.body.id, { version: 1, title: "Mine now" }, r.member))).toEqual([403, "not_allowed"]);
    expect(refused(await update(r, mine.body.id, { version: 1, category: "product" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await update(r, mine.body.id, { version: 9, title: "Stale" }))).toEqual([409, "version_conflict"]);
    // A decider edits anyone's proposal, and saving it unchanged moves nothing.
    expect((await update(r, mine.body.id, { version: 1, title: ADR.title }, r.coordinator)).body.version).toBe(1);
    expect((await update(r, mine.body.id, { version: 1, title: "Use D1" }, r.coordinator)).body.version).toBe(2);
  });

  it("replays a retried proposal and makes it once", async () => {
    const r = await room();
    const first = await propose(r, ADR, r.owner, "dec-same");
    const again = await propose(r, ADR, r.owner, "dec-same");
    expect(again.body.id).toBe(first.body.id);
    expect(await all(r.id, "SELECT count(*) AS n FROM decision")).toEqual([{ n: 1 }]);
  });
});

describe("who decides (ruling 9)", () => {
  it("never lets an agent accept, whatever its role or preset", async () => {
    const r = await room();
    const made = await propose(r, { ...ADR, ...COMPLETE });
    for (const agent of [agents.member, agents.coordinator, agents.admin]) {
      expect(refused(await setStatus(r, made.body.id, { version: 1, status: "accepted" }, agent)), agent.id).toEqual([403, "not_allowed"]);
    }
    expect((await read(r, made.body.id, agents.coordinator)).body.can.decide).toBe(false);
    expect(await all(r.id, "SELECT status, version FROM decision")).toEqual([{ status: "proposed", version: 1 }]);
    expect(await all(r.id, "SELECT count(*) AS n FROM decision_status_change")).toEqual([{ n: 0 }]);
  });

  it("refuses a person who isn't a decider, and lets the owner, an admin and a person coordinator decide", async () => {
    const r = await room();
    for (const who of [r.member, r.guest]) {
      const made = await propose(r, { ...ADR, ...COMPLETE });
      expect(refused(await setStatus(r, made.body.id, { version: 1, status: "accepted" }, who)), who.id).toEqual([403, "not_allowed"]);
      expect(refused(await setStatus(r, made.body.id, { version: 1, status: "rejected" }, who)), who.id).toEqual([403, "not_allowed"]);
    }
    for (const who of [r.owner, r.admin, r.coordinator]) {
      const made = await propose(r, { ...ADR, ...COMPLETE });
      expect((await setStatus(r, made.body.id, { version: 1, status: "accepted" }, who)).body.status, who.id).toBe("accepted");
    }
  });

  it("doesn't replay a stored status answer to someone who has since lost the right", async () => {
    const r = await room();
    const made = await propose(r, { ...ADR, ...COMPLETE });
    expect((await api(r.admin, "POST", path(r, `/decisions/${made.body.id}/status`), { version: 1, status: "rejected" }, "dec-replay")).status).toBe(200);
    await inRoom(r.id, (sql) => sql.exec("UPDATE member SET role = 'member' WHERE principal_id = ?", r.admin.id));
    expect(refused(await api(r.admin, "POST", path(r, `/decisions/${made.body.id}/status`), { version: 1, status: "rejected" }, "dec-replay"))).toEqual([403, "not_allowed"]);
  });
});

describe("the lifecycle", () => {
  it("enforces its transitions and what accepting needs", async () => {
    const r = await room();
    const bare = await propose(r, ADR);
    expect(refused(await setStatus(r, bare.body.id, { version: 1, status: "accepted" }))).toEqual([409, "decision_incomplete"]);
    expect(refused(await setStatus(r, bare.body.id, { version: 1, status: "deprecated" }))).toEqual([409, "invalid_transition"]);
    expect(refused(await setStatus(r, bare.body.id, { version: 1, status: "proposed" }))).toEqual([409, "invalid_transition"]);
    expect(refused(await setStatus(r, bare.body.id, { version: 1, status: "done" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await setStatus(r, bare.body.id, { version: 0, status: "rejected" }))).toEqual([409, "version_conflict"]);
    const rejected = await setStatus(r, bare.body.id, { version: 1, status: "rejected" });
    expect(rejected.body.status).toBe("rejected");
    // Rejected is final, and its content is frozen.
    expect(refused(await setStatus(r, bare.body.id, { version: 2, status: "accepted" }))).toEqual([409, "invalid_transition"]);
    expect(refused(await update(r, bare.body.id, { version: 2, title: "Again" }))).toEqual([409, "invalid_transition"]);
    const kept = await accepted(r);
    expect(refused(await update(r, kept.id, { version: kept.version, outcome: "Postgres" }))).toEqual([409, "invalid_transition"]);
    const deprecated = await setStatus(r, kept.id, { version: kept.version, status: "deprecated" });
    expect(deprecated.body).toMatchObject({ status: "deprecated", history: [{ to: "accepted" }, { from: "accepted", to: "deprecated" }] });
    expect(refused(await setStatus(r, kept.id, { version: deprecated.body.version, status: "accepted" }))).toEqual([409, "invalid_transition"]);
  });

  it("supersedes with an accepted replacement in the same room, and links both records", async () => {
    const r = await room();
    const old = await accepted(r);
    const draft = await propose(r, { ...ADR, title: "Move to PostgreSQL" });
    expect(refused(await setStatus(r, old.id, { version: old.version, status: "superseded" }))).toEqual([409, "invalid_replacement"]);
    expect(refused(await setStatus(r, old.id, { version: old.version, status: "superseded", superseded_by: draft.body.id }))).toEqual([409, "invalid_replacement"]);
    expect(refused(await setStatus(r, old.id, { version: old.version, status: "superseded", superseded_by: old.id }))).toEqual([409, "invalid_replacement"]);
    expect(refused(await setStatus(r, old.id, { version: old.version, status: "deprecated", superseded_by: old.id }))).toEqual([400, "invalid_argument"]);
    const replacement = await accepted(r, { ...ADR, title: "Move to PostgreSQL" });
    const done = await setStatus(r, old.id, { version: old.version, status: "superseded", superseded_by: replacement.id });
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ status: "superseded", superseded_by: replacement.id, replacement: { id: replacement.id, key: "ADR-0003", status: "accepted" } });
    expect(done.body.history.at(-1)).toMatchObject({ from: "accepted", to: "superseded", superseded_by: replacement.id });
    // The original stays readable, and the replacement names what it supersedes.
    const original = await read(r, old.id, r.guest);
    expect(original.body).toMatchObject({ key: "ADR-0001", status: "superseded", outcome: "D1", replacement: { id: replacement.id } });
    expect((await read(r, replacement.id)).body.supersedes).toEqual([{ id: old.id, key: "ADR-0001", title: ADR.title, status: "superseded" }]);
    expect(refused(await setStatus(r, old.id, { version: done.body.version, status: "accepted" }))).toEqual([409, "invalid_transition"]);
  });
});

describe("a new proposal's context (issue 832)", () => {
  it("needs a non-blank context on a new proposal, and never on an edit, so older records stay valid", async () => {
    const r = await room();
    for (const context of [undefined, "", "   \n "]) {
      const body = context === undefined ? { title: "x", category: "product" } : { title: "x", category: "product", context };
      expect(refused(await propose(r, body)), JSON.stringify(context)).toEqual([400, "invalid_argument"]);
    }
    expect(await all(r.id, "SELECT count(*) AS n FROM decision")).toEqual([{ n: 0 }]);
    // A record made before the rule, with no context, is still read, edited and accepted.
    const made = await propose(r, { ...ADR, ...COMPLETE });
    await inRoom(r.id, (sql) => sql.exec("UPDATE decision SET context = '' WHERE id = ?", made.body.id));
    const edited = await update(r, made.body.id, { version: 1, title: "Still D1" });
    expect(edited.status, edited.text).toBe(200);
    expect(edited.body).toMatchObject({ context: "", version: 2 });
    // An edit may also empty it.
    expect((await update(r, made.body.id, { version: 2, context: "Back.", outcome: COMPLETE.outcome })).body.context).toBe("Back.");
    expect((await update(r, made.body.id, { version: 3, context: "" })).body.context).toBe("");
    expect((await setStatus(r, made.body.id, { version: 4, status: "accepted" })).body.status).toBe("accepted");
  });
});

describe("reopening a rejected decision (ruling 12)", () => {
  it("goes rejected, reopened, edited and accepted, keeping every move in its history with who and when", async () => {
    const r = await room();
    const before = await untouched(r);
    const made = await propose(r, ADR, agents.member);
    const rejected = await setStatus(r, made.body.id, { version: 1, status: "rejected" }, r.admin);
    expect(rejected.body).toMatchObject({ status: "rejected", can: { edit: false, decide: true } });
    const reopened = await setStatus(r, made.body.id, { version: 2, status: "proposed" }, r.coordinator);
    expect(reopened.status, reopened.text).toBe(200);
    // Editing comes back with it, for the author as for any decider.
    expect(reopened.body).toMatchObject({ status: "proposed", version: 3, can: { edit: true, decide: true } });
    expect((await read(r, made.body.id, agents.member)).body.can).toEqual({ edit: true, decide: false, archive: false });
    // It's accepted only once it meets the usual rules.
    expect(refused(await setStatus(r, made.body.id, { version: 3, status: "accepted" }))).toEqual([409, "decision_incomplete"]);
    const completed = await update(r, made.body.id, { version: 3, ...COMPLETE }, agents.member);
    expect(completed.status, completed.text).toBe(200);
    const done = await setStatus(r, made.body.id, { version: 4, status: "accepted" });
    expect(done.status, done.text).toBe(200);
    expect(done.body.history.map((h: any) => [h.from, h.to, h.actor_id])).toEqual([
      ["proposed", "rejected", r.admin.id],
      ["rejected", "proposed", r.coordinator.id],
      ["proposed", "accepted", r.owner.id],
    ]);
    expect(done.body.history.every((h: any) => typeof h.at === "number")).toBe(true);
    expect(await all(r.id, "SELECT old_status, new_status, actor_id FROM decision_status_change WHERE decision_id = ? ORDER BY seq", made.body.id)).toEqual([
      { old_status: "proposed", new_status: "rejected", actor_id: r.admin.id },
      { old_status: "rejected", new_status: "proposed", actor_id: r.coordinator.id },
      { old_status: "proposed", new_status: "accepted", actor_id: r.owner.id },
    ]);
    expect(await untouched(r)).toBe(before);
  });

  it("reopens only a rejected record, never by an agent or a non-decider", async () => {
    const r = await room();
    const made = await propose(r, { ...ADR, ...COMPLETE });
    expect((await setStatus(r, made.body.id, { version: 1, status: "rejected" })).status).toBe(200);
    for (const who of [agents.member, agents.coordinator, agents.admin, r.member, r.guest]) {
      expect(refused(await setStatus(r, made.body.id, { version: 2, status: "proposed" }, who)), who.id).toEqual([403, "not_allowed"]);
    }
    expect(refused(await setStatus(r, made.body.id, { version: 2, status: "proposed", superseded_by: made.body.id }))).toEqual([400, "invalid_argument"]);
    const kept = await accepted(r);
    expect(refused(await setStatus(r, kept.id, { version: kept.version, status: "proposed" }))).toEqual([409, "invalid_transition"]);
    const deprecated = await setStatus(r, kept.id, { version: kept.version, status: "deprecated" });
    expect(refused(await setStatus(r, kept.id, { version: deprecated.body.version, status: "proposed" }))).toEqual([409, "invalid_transition"]);
    expect(await all(r.id, "SELECT status FROM decision WHERE id = ?", made.body.id)).toEqual([{ status: "rejected" }]);
  });
});

describe("archiving and restoring (ruling 12)", () => {
  it("hides an archived record from the default list, keeps it by link and in the archived list, and restores it as it was", async () => {
    const r = await room();
    const before = await untouched(r);
    const old = await accepted(r);
    const replacement = await accepted(r, { ...ADR, title: "Move to PostgreSQL" });
    const superseded = await setStatus(r, old.id, { version: old.version, status: "superseded", superseded_by: replacement.id });
    const archived = await archive(r, old.id, { version: superseded.body.version }, r.coordinator);
    expect(archived.status, archived.text).toBe(200);
    expect(archived.body).toMatchObject({ status: "superseded", superseded_by: replacement.id, version: superseded.body.version + 1, archived_by: r.coordinator.id, can: { edit: false, decide: false, archive: true } });
    expect(typeof archived.body.archived_at).toBe("number");
    // Out of the default list, in the archived one, and still read by link with its status, history and links.
    expect((await list(r)).body.decisions.map((d: any) => d.id)).toEqual([replacement.id]);
    expect((await list(r, r.guest, "?archived=false")).body.decisions.map((d: any) => d.id)).toEqual([replacement.id]);
    const shelf = (await list(r, r.guest, "?archived=true")).body.decisions;
    expect(shelf.map((d: any) => [d.id, d.status, typeof d.archived_at])).toEqual([[old.id, "superseded", "number"]]);
    expect(refused(await list(r, r.owner, "?archived=yes"))).toEqual([400, "invalid_argument"]);
    const byLink = await read(r, old.id, r.guest);
    expect(byLink.body).toMatchObject({ status: "superseded", archived_by: null, replacement: { id: replacement.id }, history: [{ to: "accepted" }, { to: "superseded" }] });
    expect((await read(r, replacement.id)).body.supersedes.map((d: any) => d.id)).toEqual([old.id]);
    // Restored, it's back in the list with the same status, history and links.
    const restored = await archive(r, old.id, { version: archived.body.version }, r.admin, "restore");
    expect(restored.status, restored.text).toBe(200);
    expect(restored.body).toMatchObject({ status: "superseded", archived_at: null, archived_by: null, replacement: { id: replacement.id } });
    expect(restored.body.history).toEqual(byLink.body.history.map((h: any) => ({ ...h, actor_id: expect.anything() })));
    expect((await list(r)).body.decisions.map((d: any) => d.id).sort()).toEqual([old.id, replacement.id].sort());
    expect((await list(r, r.owner, "?archived=true")).body.decisions).toEqual([]);
    const events = await all(r.id, "SELECT type, actor_id, task_id FROM event WHERE subject_id = ? AND type IN ('decision.archived', 'decision.restored') ORDER BY seq", old.id);
    expect(events).toEqual([
      { type: "decision.archived", actor_id: r.coordinator.id, task_id: null },
      { type: "decision.restored", actor_id: r.admin.id, task_id: null },
    ]);
    expect(await all(r.id, "SELECT count(*) AS n FROM decision_archive")).toEqual([{ n: 0 }]);
    expect(await untouched(r)).toBe(before);
  });

  it("freezes an archived record: no edit, status change, or use as a replacement until it's restored", async () => {
    const r = await room();
    const draft = await propose(r, ADR);
    const shelved = await archive(r, draft.body.id, { version: 1 });
    expect(shelved.body).toMatchObject({ status: "proposed", can: { edit: false, decide: false } });
    expect(refused(await update(r, draft.body.id, { version: 2, title: "Changed" }))).toEqual([409, "decision_archived"]);
    expect(refused(await setStatus(r, draft.body.id, { version: 2, status: "rejected" }))).toEqual([409, "decision_archived"]);
    expect(refused(await archive(r, draft.body.id, { version: 2 }))).toEqual([409, "invalid_transition"]);
    const old = await accepted(r);
    const other = await accepted(r, { ...ADR, title: "Other" });
    const otherShelved = await archive(r, other.id, { version: other.version });
    expect(refused(await setStatus(r, old.id, { version: old.version, status: "superseded", superseded_by: other.id }))).toEqual([409, "invalid_replacement"]);
    expect(refused(await archive(r, other.id, { version: other.version }, r.owner, "restore"))).toEqual([409, "version_conflict"]);
    expect((await archive(r, other.id, { version: otherShelved.body.version }, r.owner, "restore")).body.status).toBe("accepted");
    expect(refused(await archive(r, other.id, { version: otherShelved.body.version + 1 }, r.owner, "restore"))).toEqual([409, "invalid_transition"]);
    // Restored, the proposal is editable again.
    const back = await archive(r, draft.body.id, { version: 2 }, r.owner, "restore");
    expect(back.body).toMatchObject({ status: "proposed", version: 3, can: { edit: true, decide: true } });
    expect(refused(await archive(r, draft.body.id, { version: 3, extra: 1 }))).toEqual([400, "invalid_argument"]);
  });

  it("is only for those who decide, never an agent, and a retry isn't replayed to someone who lost the right", async () => {
    const r = await room();
    const made = await propose(r, ADR, agents.member);
    for (const who of [agents.member, agents.coordinator, agents.admin, r.member, r.guest]) {
      expect(refused(await archive(r, made.body.id, { version: 1 }, who)), who.id).toEqual([403, "not_allowed"]);
    }
    expect((await read(r, made.body.id, agents.member)).body.can.archive).toBe(false);
    expect((await archive(r, made.body.id, { version: 1 }, r.admin, "archive", "dec-archive-replay")).status).toBe(200);
    for (const who of [agents.admin, r.member]) {
      expect(refused(await archive(r, made.body.id, { version: 2 }, who, "restore")), who.id).toEqual([403, "not_allowed"]);
    }
    await inRoom(r.id, (sql) => sql.exec("UPDATE member SET role = 'member' WHERE principal_id = ?", r.admin.id));
    expect(refused(await archive(r, made.body.id, { version: 1 }, r.admin, "archive", "dec-archive-replay"))).toEqual([403, "not_allowed"]);
    expect(refused(await archive(r, "dec_unknown", { version: 1 }))).toEqual([404, "decision_not_found"]);
  });
});

describe("reads and other rooms", () => {
  it("names actors and shows linked tasks only to those who may see them", async () => {
    const r = await room();
    const task = await api(r.owner, "POST", path(r, "/tasks"), { title: "Spike D1", instructions: "Try it." });
    expect(task.status, task.text).toBe(200);
    const made = await propose(r, { ...ADR, task_ids: [task.body.id] });
    expect((await read(r, made.body.id, r.member)).body).toMatchObject({ author_id: r.owner.id, tasks: [{ id: task.body.id, title: "Spike D1" }] });
    const limited = (await read(r, made.body.id, r.guest)).body;
    expect(limited).toMatchObject({ author_id: null, tasks: [], title: ADR.title });
    expect((await list(r, r.guest)).body.decisions[0].author_id).toBeNull();
  });

  it("refuses linking a task the caller can't see as it refuses an unknown one, and keeps hidden links on an edit", async () => {
    const r = await room();
    // A guest who may create sees only its own tasks.
    await inRoom(r.id, (sql) => sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'own_create', 'all', 'all', 'when_named', ?, 1)", r.guest.id, r.owner.id));
    const hidden = await api(r.owner, "POST", path(r, "/tasks"), { title: "Owner's task", instructions: "x" });
    const own = await api(r.guest, "POST", path(r, "/tasks"), { title: "Guest's task", instructions: "x" });
    expect([hidden.status, own.status]).toEqual([200, 200]);
    expect(refused(await propose(r, { title: "x", category: "product", task_ids: [hidden.body.id] }, r.guest))).toEqual([404, "task_not_found"]);
    const mine = await propose(r, { title: "x", category: "product", context: "Why.", task_ids: [own.body.id] }, r.guest);
    expect(mine.status, mine.text).toBe(200);
    // The owner links its own task too; the guest's edit, sending only what it sees, keeps it.
    const linked = await update(r, mine.body.id, { version: 1, task_ids: [own.body.id, hidden.body.id] });
    expect(linked.status, linked.text).toBe(200);
    const edited = await update(r, mine.body.id, { version: 2, title: "y", task_ids: [own.body.id] }, r.guest);
    expect(edited.status, edited.text).toBe(200);
    expect(edited.body.tasks.map((t: any) => t.id)).toEqual([own.body.id]);
    expect(await all(r.id, "SELECT task_ids_json FROM decision WHERE id = ?", mine.body.id)).toEqual([{ task_ids_json: JSON.stringify([own.body.id, hidden.body.id]) }]);
  });

  it("keeps a record, its links and its replacement inside its own room", async () => {
    const a = await room();
    const b = await room();
    const inA = await accepted(a);
    const inB = await accepted(b);
    // Someone outside the room is told the room isn't there.
    expect(refused(await list(a, b.owner))).toEqual([404, "workspace_not_found"]);
    expect(refused(await read(a, inA.id, b.owner))).toEqual([404, "workspace_not_found"]);
    expect(refused(await setStatus(a, inA.id, { version: inA.version, status: "deprecated" }, b.owner))).toEqual([404, "workspace_not_found"]);
    // Another room's IDs are unknown here, as a record, a replacement and a task.
    expect(refused(await read(b, inA.id))).toEqual([404, "decision_not_found"]);
    expect(refused(await setStatus(b, inB.id, { version: inB.version, status: "superseded", superseded_by: inA.id }))).toEqual([404, "decision_not_found"]);
    const taskA = await api(a.owner, "POST", path(a, "/tasks"), { title: "Only in A", instructions: "x" });
    expect(refused(await propose(b, { title: "x", category: "product", task_ids: [taskA.body.id] }))).toEqual([404, "task_not_found"]);
    expect((await list(b)).body.decisions.map((d: any) => d.id)).toEqual([inB.id]);
  });

  it("refuses every decision command in an archived room, and still reads", async () => {
    const r = await room();
    const kept = await accepted(r);
    const version = (await api(r.owner, "GET", path(r))).body.policy_version;
    expect((await api(r.owner, "POST", path(r, "/archive"), { policy_version: version })).status).toBe(200);
    expect(refused(await propose(r, ADR))).toEqual([409, "workspace_archived"]);
    expect(refused(await setStatus(r, kept.id, { version: kept.version, status: "deprecated" }))).toEqual([409, "workspace_archived"]);
    expect(refused(await archive(r, kept.id, { version: kept.version }))).toEqual([409, "workspace_archived"]);
    expect((await read(r, kept.id)).body.status).toBe("accepted");
  });
});

describe("the room's Decisions switch (issue 837, ruling 16)", () => {
  const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r))).body.policy_version as number;
  const setSwitch = async (r: Room, on: boolean, who: Who = r.owner) => api(who, "PUT", path(r, "/decision-log"), { policy_version: await policyVersion(r), decisions: on });
  const types = async (r: Room, who: Who = r.owner) => ((await api(who, "GET", path(r, "/activity?order=newest"))).body.events as any[]).map((e) => e.type);

  it("is on by default, and only the owner or a human admin turns it, never a coordinator or an agent", async () => {
    const r = await room();
    expect((await api(r.owner, "GET", path(r))).body.decisions_enabled).toBe(true);
    expect((await list(r)).body).toMatchObject({ enabled: true, can: { propose: true, decide: true, switch: true } });
    expect((await list(r, r.coordinator)).body.can).toEqual({ propose: true, decide: true, switch: false });
    for (const who of [r.coordinator, r.member, r.guest, ...Object.values(agents)]) {
      expect(refused(await setSwitch(r, false, who)), who.id).toEqual([403, "not_allowed"]);
    }
    const outbox = await all(r.id, "SELECT count(*) AS n FROM outbox");
    const version = await policyVersion(r);
    const off = await setSwitch(r, false);
    expect(off.status, off.text).toBe(200);
    expect(off.body).toEqual({ decisions: false, policy_version: version + 1 });
    expect((await api(r.member, "GET", path(r))).body.decisions_enabled).toBe(false);
    // Saving the value already there changes nothing.
    expect((await setSwitch(r, false, r.admin)).body).toEqual({ decisions: false, policy_version: version + 1 });
    expect((await setSwitch(r, true, r.admin)).body).toEqual({ decisions: true, policy_version: version + 2 });
    expect(refused(await api(r.owner, "PUT", path(r, "/decision-log"), { policy_version: version, decisions: false }))).toEqual([409, "version_conflict"]);
    expect(refused(await api(r.owner, "PUT", path(r, "/decision-log"), { policy_version: version + 2, decisions: "no" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await api(r.owner, "PUT", path(r, "/decision-log"), { policy_version: version + 2, decisions: false, extra: 1 }))).toEqual([400, "invalid_argument"]);
    expect(await all(r.id, "SELECT actor_id, action, prior_json, new_json FROM audit_event WHERE action = 'workspace.decisions_changed' ORDER BY seq")).toEqual([
      { actor_id: r.owner.id, action: "workspace.decisions_changed", prior_json: '{"decisions":true}', new_json: '{"decisions":false}' },
      { actor_id: r.admin.id, action: "workspace.decisions_changed", prior_json: '{"decisions":false}', new_json: '{"decisions":true}' },
    ]);
    // IDs only: no task, no subject, nothing about which way, and nobody is notified.
    expect(await all(r.id, "SELECT task_id, subject_id, reason FROM event WHERE type = 'workspace.decisions_changed'")).toEqual([
      { task_id: null, subject_id: null, reason: null }, { task_id: null, subject_id: null, reason: null },
    ]);
    expect(await all(r.id, "SELECT count(*) AS n FROM outbox")).toEqual(outbox);
    expect(await types(r, r.guest)).toContain("workspace.decisions_changed");
  });

  it("refuses every write with decisions_off after who is asking, keeps every record readable, and brings them back as they were", async () => {
    const r = await room();
    const kept = await accepted(r);
    const draft = await propose(r, { title: "Ship weekly", category: "delivery", context: "Cadence." }, agents.member);
    expect(draft.status, draft.text).toBe(200);
    const before = await all(r.id, "SELECT * FROM decision ORDER BY id");
    const history = await all(r.id, "SELECT * FROM decision_status_change ORDER BY seq");
    expect((await setSwitch(r, false)).status).toBe(200);
    // Writes, an agent's included: who is asking comes first, then the switch.
    expect(refused(await propose(r, ADR))).toEqual([409, "decisions_off"]);
    expect(refused(await propose(r, { title: "x", category: "product", context: "y" }, agents.member))).toEqual([409, "decisions_off"]);
    expect(refused(await propose(r, ADR, r.guest))).toEqual([403, "not_allowed"]);
    expect(refused(await update(r, draft.body.id, { version: 1, title: "Changed" }, agents.member))).toEqual([409, "decisions_off"]);
    expect(refused(await update(r, draft.body.id, { version: 1, title: "Changed" }, r.guest))).toEqual([403, "not_allowed"]);
    expect(refused(await setStatus(r, draft.body.id, { version: 1, status: "rejected" }))).toEqual([409, "decisions_off"]);
    expect(refused(await setStatus(r, draft.body.id, { version: 1, status: "rejected" }, agents.admin))).toEqual([403, "not_allowed"]);
    expect(refused(await archive(r, kept.id, { version: kept.version }))).toEqual([409, "decisions_off"]);
    expect(refused(await archive(r, kept.id, { version: kept.version }, r.coordinator, "restore"))).toEqual([409, "decisions_off"]);
    expect(refused(await archive(r, kept.id, { version: kept.version }, r.member))).toEqual([403, "not_allowed"]);
    // Reads go on, labelled as off, offering nothing.
    const listed = (await list(r, r.guest)).body;
    expect(listed).toMatchObject({ enabled: false, can: { propose: false, decide: false, switch: false } });
    expect(listed.decisions.map((d: any) => d.id).sort()).toEqual([kept.id, draft.body.id].sort());
    expect((await list(r)).body.can).toEqual({ propose: false, decide: false, switch: true });
    const one = (await read(r, draft.body.id)).body;
    expect(one).toMatchObject({ enabled: false, status: "proposed", can: { edit: false, decide: false, archive: false } });
    expect((await read(r, kept.id, agents.member)).body).toMatchObject({ enabled: false, status: "accepted" });
    // Nothing was deleted or changed, and on again it's the same log.
    expect(await all(r.id, "SELECT * FROM decision ORDER BY id")).toEqual(before);
    expect(await all(r.id, "SELECT * FROM decision_status_change ORDER BY seq")).toEqual(history);
    expect((await setSwitch(r, true, r.admin)).status).toBe(200);
    expect((await read(r, draft.body.id)).body).toMatchObject({ enabled: true, can: { edit: true, decide: true, archive: true } });
    const edited = await update(r, draft.body.id, { version: 1, title: "Ship weekly, on Mondays" }, agents.member);
    expect(edited.status, edited.text).toBe(200);
  });

  it("is each room's own", async () => {
    const [a, b] = [await room(), await room()];
    expect((await setSwitch(a, false)).status).toBe(200);
    expect(refused(await propose(a, ADR))).toEqual([409, "decisions_off"]);
    expect((await propose(b, ADR)).status).toBe(200);
    expect((await list(b)).body.enabled).toBe(true);
  });

  it("is refused in an archived room", async () => {
    const r = await room();
    expect((await api(r.owner, "POST", path(r, "/archive"), { policy_version: await policyVersion(r) })).status).toBe(200);
    expect(refused(await setSwitch(r, false))).toEqual([409, "workspace_archived"]);
  });
});
