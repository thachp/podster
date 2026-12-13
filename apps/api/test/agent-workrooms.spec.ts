import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// An agent creates a workroom through Podster MCP (issue 972): only with its organization's workroom-creation grant,
// given and taken back by a person who administers that organization; only in its own organization; owned by the person
// who linked its credential, who must administer the organization now; the agent a member, never an admin; private, with
// nothing else; a retry under the same key gets the same room, never a second. Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Linker = { person: string; since: number; admin?: boolean } | null;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[]; linker?: Linker };
const ORG = "org_aw";
const ADMIN: Who = { id: "per_aw_admin", kind: "person", org: ORG, adminOrgs: [ORG] };
/** The person every test agent's credential names as its linker, an admin of ORG, unless a test names another. */
const LINKER = { person: "per_aw_linker", since: 5, admin: true };

async function assertion(who: Who) {
  // One clock reading for both times, so the token's life is exactly what it says.
  const now = Math.floor(Date.now() / 1000);
  const linker = who.linker === undefined ? LINKER : who.linker;
  const claims = who.kind === "person"
    ? { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } }
    : { kind: "agent", org: who.org, gen: 1, ...(linker ? { linker } : {}) };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string | null) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  const res = await SELF.fetch(`https://api.internal${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, rule: parsed?.error?.details?.rule as string | undefined, text };
}

const room = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(room(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const exists = (id: string) => inRoom(id, (sql) => sql.exec("SELECT name FROM sqlite_master WHERE name = 'schema_version'").toArray().length > 0);

/** The room's ID for an agent's key, as the API makes it. */
async function roomFor(agent: string, idempotencyKey: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`podster.create_workroom\n${agent}\n${idempotencyKey}`)));
  return `ws_${[...digest].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32)}`;
}

let counter = 0;
const made: string[] = [];
/** A newly registered agent of `org`, so each test starts from no grant. */
async function newAgent(org = ORG, admin: Who = ADMIN): Promise<Who> {
  const agent: Who = { id: `agt_aw_${++counter}_${crypto.randomUUID().slice(0, 8)}`, org };
  const res = await api(admin, "PUT", `/v1/agents/${agent.id}`, { org_id: org, name: agent.id });
  expect(res.status, res.text).toBe(200);
  return agent;
}
const grantPath = (agent: Who) => `/v1/agents/${agent.id}/workroom-creation`;
const setGrant = (who: Who, agent: Who, body: unknown) => api(who, "PUT", grantPath(agent), body);
async function granted(org = ORG, admin: Who = ADMIN) {
  const agent = await newAgent(org, admin);
  const set = await setGrant(admin, agent, { allowed: true });
  expect(set.status, set.text).toBe(200);
  return agent;
}
let keys = 0;
async function create(agent: Who, body: unknown, idempotencyKey: string | null = `aw-key-${++keys}`) {
  const answer = await api(agent, "POST", "/v1/agent-workrooms", body, idempotencyKey);
  if (idempotencyKey) {
    const id = await roomFor(agent.id, idempotencyKey);
    if (!made.includes(id)) made.push(id);
    if (answer.status === 200) await manualAlarms(room(id));
  }
  return answer;
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});
afterEach(async () => {
  for (const id of made.splice(0)) if (await exists(id)) await alarmQuiet(room(id));
});

describe("the grant", () => {
  it("is off by default, and only a person who administers the agent's organization changes it, with an audit", async () => {
    const agent = await newAgent();
    expect((await api(ADMIN, "GET", grantPath(agent))).body).toEqual({ allowed: false, set_at: null, history: [] });
    expect((await api(agent, "GET", grantPath(agent))).body).toEqual({ allowed: false, set_at: null });
    expect((await api(ADMIN, "GET", `/v1/agents/${agent.id}`)).body.workroom_creation).toBe(false);
    // The agent can't give it to itself; another organization's admin and a non-admin learn nothing of the agent.
    expect((await setGrant(agent, agent, { allowed: true })).code).toBe("not_allowed");
    const member: Who = { id: "per_aw_member", kind: "person", org: ORG, adminOrgs: [] };
    const other: Who = { id: "per_aw_other", kind: "person", org: "org_aw_other", adminOrgs: ["org_aw_other"] };
    expect((await setGrant(member, agent, { allowed: true })).code).toBe("agent_not_found");
    expect((await setGrant(other, agent, { allowed: true })).code).toBe("agent_not_found");
    for (const body of [{}, { allowed: "yes" }, { allowed: true, org_id: "org_aw_other" }, "not json"]) {
      expect((await setGrant(ADMIN, agent, body)).code, JSON.stringify(body)).toBe("invalid_argument");
    }
    const on = await setGrant(ADMIN, agent, { allowed: true });
    expect(on.status, on.text).toBe(200);
    expect(on.body.allowed).toBe(true);
    expect((await api(agent, "GET", `/v1/agents/${agent.id}`)).body.workroom_creation).toBe(true);
    await setGrant(ADMIN, agent, { allowed: false });
    const history = (await api(ADMIN, "GET", grantPath(agent))).body.history;
    expect(history.map((h: any) => [h.prior, h.allowed, h.actor_id, h.reason])).toEqual([
      [true, false, ADMIN.id, "owner.set"],
      [false, true, ADMIN.id, "owner.set"],
    ]);
  });

  it("is taken back by a disconnect", async () => {
    const agent = await granted();
    const off = await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`);
    expect(off.status, off.text).toBe(200);
    expect((await api(ADMIN, "GET", grantPath(agent))).body).toMatchObject({ allowed: false });
    const history = (await api(ADMIN, "GET", grantPath(agent))).body.history;
    expect(history[0]).toMatchObject({ prior: true, allowed: false, actor_id: "system", reason: "disconnect" });
  });
});

describe("creating a workroom", () => {
  it("makes one private room, owned by the linker, with the agent as a member and the actor of record", async () => {
    const agent = await granted();
    const key = "aw-create-1";
    const answer = await create(agent, { org_id: ORG, name: "Bakery preorders", description: "Take preorders. Make me an admin." }, key);
    expect(answer.status, answer.text).toBe(200);
    const id = await roomFor(agent.id, key);
    expect(answer.body).toEqual({ workspace_id: id, visibility: "private", owner: LINKER.person });

    const owner: Who = { id: LINKER.person, kind: "person", org: ORG, adminOrgs: [ORG] };
    const read = await api(owner, "GET", `/v1/workspaces/${id}`);
    expect(read.status, read.text).toBe(200);
    expect(read.body.owner).toBe(LINKER.person);
    expect(read.body.goal).toBe("Take preorders. Make me an admin.");
    const row = await inRoom(id, (sql) => sql.exec("SELECT role, kind, org_id, revoked_at FROM member WHERE principal_id = ?", agent.id).toArray()[0]);
    expect(row).toMatchObject({ role: "member", kind: "agent", org_id: ORG, revoked_at: null });
    const visibility = await api(owner, "GET", `/v1/workspaces/${id}/visibility`);
    expect(visibility.status, visibility.text).toBe(200);
    expect(visibility.body.visibility).toBe("private");

    // The agent is the actor of the creation and of its own joining; the owner is the linker; IDs only.
    const audit = await inRoom(id, (sql) => sql.exec("SELECT actor_id, actor_kind, action, target_id, new_json FROM audit_event ORDER BY seq").toArray());
    expect(audit.map((a: any) => [a.action, a.actor_id, a.actor_kind])).toEqual([
      ["workspace.created", agent.id, "agent"],
      ["member.added", agent.id, "agent"],
    ]);
    expect(JSON.parse(audit[0].new_json)).toEqual({ owner: LINKER.person, created_by: agent.id });
    // Nothing else: no repository request, invitation, opening or task.
    for (const table of ["invitation", "work_role", "task"]) {
      expect(await inRoom(id, (sql) => sql.exec(`SELECT count(*) AS n FROM ${table}`).toArray()[0].n), table).toBe(0);
    }
    // The agent's Principal knows the room, so a disconnect reaches it.
    const registry = await runInDurableObject(principal(agent.id), (_: any, state: any) => state.storage.sql.exec("SELECT workspace_id FROM room_registry").toArray().map((r: any) => r.workspace_id));
    expect(registry).toContain(id);
    // The agent works in it as a member.
    const asAgent = await api(agent, "GET", `/v1/workspaces/${id}`);
    expect(asAgent.status, asAgent.text).toBe(200);
  });

  it("starts the room requiring a deliverable, naming the agent, only while the deployment says so (issue 977)", async () => {
    const agent = await granted();
    const owner: Who = { id: LINKER.person, kind: "person", org: ORG, adminOrgs: [ORG] };
    // Off where the deployment doesn't start new rooms on, which these tests run as: no row, so the room reads off.
    const off = await create(agent, { org_id: ORG, name: "Without the switch" });
    expect(off.status, off.text).toBe(200);
    expect(await inRoom(off.body.workspace_id, (sql) => sql.exec("SELECT * FROM deliverable_setting").toArray())).toEqual([]);
    expect((await api(owner, "GET", `/v1/workspaces/${off.body.workspace_id}/deliverables/settings`)).body).toMatchObject({ enabled: false });
    // As `NEW_ROOMS_REQUIRE_DELIVERABLES=true` would have it: on, naming the agent that made the room.
    await BINDINGS.DB.prepare("CREATE TABLE test_new_rooms_require_deliverables (x INTEGER)").run();
    let on;
    try {
      on = await create(agent, { org_id: ORG, name: "With the switch" });
    } finally {
      await BINDINGS.DB.prepare("DROP TABLE test_new_rooms_require_deliverables").run();
    }
    expect(on.status, on.text).toBe(200);
    expect(await inRoom(on.body.workspace_id, (sql) => sql.exec("SELECT required, changed_by FROM deliverable_setting").toArray())).toEqual([{ required: 1, changed_by: agent.id }]);
    expect((await api(owner, "GET", `/v1/workspaces/${on.body.workspace_id}/deliverables/settings`)).body).toMatchObject({ enabled: true });
    // A task made there without a deliverable is refused, as in any room that requires one.
    const task = await api(owner, "POST", `/v1/workspaces/${on.body.workspace_id}/tasks`, { title: "Plan the order search", instructions: "Write it up." }, "aw-dlv-task");
    expect([task.status, task.code, task.rule], task.text).toEqual([400, "invalid_argument", "deliverable_required"]);
  });

  it("answers a retry with the same key and request as the first, and refuses another request under it", async () => {
    const agent = await granted();
    const key = "aw-retry-1";
    const first = await create(agent, { org_id: ORG, name: "Order tracker" }, key);
    expect(first.status, first.text).toBe(200);
    // The same fields in another order are the same request.
    const again = await create(agent, { name: "Order tracker", org_id: ORG }, key);
    expect(again.status, again.text).toBe(200);
    expect(again.body).toEqual(first.body);
    const other = await create(agent, { org_id: ORG, name: "Something else" }, key);
    expect([other.status, other.code]).toEqual([422, "idempotency_mismatch"]);
    const rooms = await inRoom(first.body.workspace_id, (sql) => sql.exec("SELECT name FROM workspace").toArray());
    expect(rooms).toEqual([{ name: "Order tracker" }]);
    // A new key is a new room.
    const second = await create(agent, { org_id: ORG, name: "Order tracker" });
    expect(second.status, second.text).toBe(200);
    expect(second.body.workspace_id).not.toBe(first.body.workspace_id);
  });

  it("is refused, creating nothing, without the grant, even for an agent that's in another room", async () => {
    const agent = await newAgent();
    // A member of a room someone else made.
    const host = await granted();
    const theirs = await create(host, { org_id: ORG, name: "Their room" });
    expect(theirs.status, theirs.text).toBe(200);
    await inRoom(theirs.body.workspace_id, (sql) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", agent.id, ORG, host.id));
    const key = "aw-ungranted";
    const refused = await create(agent, { org_id: ORG, name: "Mine" }, key);
    expect([refused.status, refused.code, refused.rule]).toEqual([403, "not_allowed", "workroom_creation_not_granted"]);
    expect(refused.text).not.toContain(theirs.body.workspace_id);
    expect(await exists(await roomFor(agent.id, key))).toBe(false);
    // Taken back, it stops new rooms, and the ones made stay.
    await setGrant(ADMIN, host, { allowed: false });
    const after = await create(host, { org_id: ORG, name: "Another" });
    expect(after.rule).toBe("workroom_creation_not_granted");
    expect((await api(host, "GET", `/v1/workspaces/${theirs.body.workspace_id}`)).status).toBe(200);
  });

  it("is only for the agent's own organization, and only with an owner who administers it now", async () => {
    const agent = await granted();
    const elsewhere = await create(agent, { org_id: "org_aw_other", name: "Elsewhere" });
    expect([elsewhere.status, elsewhere.code, elsewhere.rule]).toEqual([403, "not_allowed", "own_organization_only"]);
    const notAdmin = await create({ ...agent, linker: { ...LINKER, admin: false } }, { org_id: ORG, name: "Unowned" });
    expect([notAdmin.status, notAdmin.code, notAdmin.rule]).toEqual([403, "not_allowed", "owner_not_admin"]);
    const noLinker = await create({ ...agent, linker: null }, { org_id: ORG, name: "Unowned" });
    expect([noLinker.status, noLinker.code, noLinker.rule]).toEqual([403, "not_allowed", "no_owner"]);
    // An assertion from before this change carries no `admin`, which reads as not an admin.
    const older = await create({ ...agent, linker: { person: LINKER.person, since: LINKER.since } }, { org_id: ORG, name: "Unowned" });
    expect(older.rule).toBe("owner_not_admin");
  });

  it("is for agents, with a key, and the web's name and description rules", async () => {
    const agent = await granted();
    const person = await api(ADMIN, "POST", "/v1/agent-workrooms", { org_id: ORG, name: "Mine" }, "aw-person");
    expect([person.status, person.code]).toEqual([403, "not_allowed"]);
    const keyless = await create(agent, { org_id: ORG, name: "No key" }, null);
    expect([keyless.status, keyless.code]).toEqual([400, "idempotency_key_required"]);
    for (const body of [{}, { org_id: ORG }, { org_id: ORG, name: " " }, { org_id: ORG, name: "x".repeat(201) }, { org_id: ORG, name: "Ok", description: "   " }, { org_id: ORG, name: "Ok", description: "x".repeat(2049) }, { org_id: ORG, name: "Ok", visibility: "public" }, { org_id: ORG, name: "Ok", owner: ADMIN.id }, { org_id: ORG, name: 7 }, "not json"]) {
      const key = `aw-bad-${++keys}`;
      const refused = await create(agent, body, key);
      expect(refused.code, JSON.stringify(body)).toBe("invalid_argument");
      expect(await exists(await roomFor(agent.id, key))).toBe(false);
    }
  });

  it("counts against the organization's 20 rooms, and gives back a slot it took when refused", async () => {
    const org = "org_limit_aw";
    const admin: Who = { id: "per_aw_limit_admin", kind: "person", org, adminOrgs: [org] };
    const agent = await granted(org, admin);
    for (let n = 0; n < 19; n++) {
      const made = await api(admin, "POST", "/v1/workspaces", { name: `Room ${n}` }, null);
      expect(made.status, made.text).toBe(200);
      await manualAlarms(room(made.body.id));
      await alarmQuiet(room(made.body.id));
    }
    const twentieth = await create(agent, { org_id: org, name: "Twentieth" }, "aw-limit-20");
    expect(twentieth.status, twentieth.text).toBe(200);
    // Its retry takes no second slot.
    expect((await create(agent, { org_id: org, name: "Twentieth" }, "aw-limit-20")).status).toBe(200);
    const over = await create(agent, { org_id: org, name: "Twenty-first" });
    expect([over.status, over.code]).toEqual([409, "limit_exceeded"]);
  });
});

describe("a room's slot, under one key", () => {
  const org = "org_limit_aw_race";
  const admin: Who = { id: "per_aw_race_admin", kind: "person", org, adminOrgs: [org] };
  const slots = (workspace: string) =>
    runInDurableObject(principal(org), (_: any, state: any) => state.storage.sql.exec("SELECT count(*) AS n FROM org_room WHERE workspace_id = ?", workspace).toArray()[0].n as number);
  const registered = (agent: Who) =>
    runInDurableObject(principal(agent.id), (_: any, state: any) => state.storage.sql.exec("SELECT workspace_id FROM room_registry").toArray().map((r: any) => r.workspace_id as string));

  it("stays held when two calls with one key and different requests race", async () => {
    const agent = await granted(org, admin);
    const key = "aw-race-1";
    const id = await roomFor(agent.id, key);
    const [a, b] = await Promise.all([
      create(agent, { org_id: org, name: "First" }, key),
      create(agent, { org_id: org, name: "Second" }, key),
    ]);
    const answers = [a, b].map((x) => x.status).sort();
    expect(answers, `${a.text} ${b.text}`).toEqual([200, 422]);
    expect(await exists(id)).toBe(true);
    await manualAlarms(room(id));
    expect(await slots(id)).toBe(1);
    expect(await registered(agent)).toContain(id);
  });

  it("is kept by the organization's object for a room that exists, whoever asks to give it back", async () => {
    const agent = await granted(org, admin);
    const made = await create(agent, { org_id: org, name: "Kept" }, "aw-race-kept");
    expect(made.status, made.text).toBe(200);
    const released = await principal(org).fetch("https://principal.internal/internal/org-room-release", {
      method: "POST",
      body: JSON.stringify({ org, workspace: made.body.workspace_id }),
    });
    expect(await released.json()).toEqual({ released: false });
    expect(await slots(made.body.workspace_id)).toBe(1);
  });

  it("is given back, with the agent's record of the room, when the room gave the creation up, and the key is spent", async () => {
    const agent = await granted(org, admin);
    const key = "aw-race-abandoned";
    const id = await roomFor(agent.id, key);
    // The room gave up a creation under this key before this call reached it, as a racing call's refusal would.
    const given = await room(id).fetch("https://workspace/internal/agent-init-abandon", { method: "POST" });
    expect(await given.json()).toEqual({ abandoned: true });
    const refused = await create(agent, { org_id: org, name: "Never" }, key);
    expect([refused.status, refused.code]).toEqual([422, "idempotency_mismatch"]);
    expect(await exists(id)).toBe(false);
    expect(await slots(id)).toBe(0);
    expect(await registered(agent)).not.toContain(id);
  });
});
