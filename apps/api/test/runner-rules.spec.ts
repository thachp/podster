import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// Runner rules, the server slice (issue 1046, RUNNER-POLICY.md decisions 1 to 11; ruling 89): the room's routes, the
// confirmation and its pairing check, the accept gate, the status reads, the event and the departure delete. RP-02, RP-08
// to RP-12 and RP-14 where they apply to the server, and the #1046 server-slice gates (1) to (4).

const BINDINGS = env as any;
let key: any;
type Pairing = { plugin_agent: string; capability: string };
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; pairing?: Pairing; gen?: number };
const ORG = "org_rru";
const OWNER: Who = { id: "per_rru_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
/** A member person: neither the owner nor an admin. */
const MEMBER: Who = { id: "per_rru_member", kind: "person", org: ORG, adminOrgs: [] };
/** A human admin of the room who doesn't administer the organization: no control of its agents. */
const ADMIN: Who = { id: "per_rru_admin", kind: "person", org: ORG, adminOrgs: [] };
/** Admin of the agents' organization, with no place in the room: their controller (ruling 27). The owner is one too. */
const AGENT_ORG = ORG;
const CONTROLLER: Who = { id: "per_rru_controller", kind: "person", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
const STRANGER: Who = { id: "per_rru_stranger", kind: "person", org: "org_rru_x", adminOrgs: ["org_rru_x"] };
/** A Runner pairing's agent: its Principal holds an activated session linking PLUGIN. */
const PLUGIN = "rru_plugin_agent";
const RUNNER: Who = { id: "agt_rru_runner", org: AGENT_ORG, pairing: { plugin_agent: PLUGIN, capability: "confirm_runner_rules" } };
/** The same agent through any other credential: no claim. */
const RUNNER_BARE: Who = { id: RUNNER.id, org: AGENT_ORG };
/** An agent with no pairing on its Principal, claiming one. */
const PLAIN: Who = { id: "agt_rru_plain", org: AGENT_ORG, pairing: { plugin_agent: "rru_other_plugin", capability: "confirm_runner_rules" } };
const GUEST: Who = { id: "agt_rru_guest", org: AGENT_ORG };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const claims = isAgent
    ? { kind: "agent", org: who.org, gen: who.gen ?? 1, ...(who.pairing ? { runner_pairing: who.pairing } : {}) }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `rru-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

const roomStub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = (id: string, fn: (sql: any) => unknown) => runInDurableObject(roomStub(id), (_: any, state: any) => fn(state.storage.sql));
const all = async (id: string, query: string, ...args: unknown[]) => (await inRoom(id, (sql) => sql.exec(query, ...args).toArray())) as any[];
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version;

/** Gives an agent's Principal an activated Runner pairing session linking `plugin`, as the pairing's confirmation leaves it. */
async function seedPairing(agent: string, plugin: string, status = "activated") {
  await runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(agent)), (_: any, state: any) => {
    const sql = state.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS pairing_session (id INTEGER PRIMARY KEY CHECK (id = 1), agent_id TEXT NOT NULL, org_id TEXT NOT NULL,
      person_id TEXT NOT NULL, name TEXT NOT NULL, plugin_host_id TEXT NOT NULL, code_verifier TEXT NOT NULL, status TEXT NOT NULL,
      attempts INTEGER NOT NULL, key_thumbprint TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    sql.exec("CREATE TABLE IF NOT EXISTS pairing_link (id INTEGER PRIMARY KEY CHECK (id = 1), plugin_agent_id TEXT NOT NULL, linked_at INTEGER NOT NULL)");
    sql.exec("DELETE FROM pairing_session");
    sql.exec("DELETE FROM pairing_link");
    sql.exec("INSERT INTO pairing_session VALUES (1, ?, ?, ?, 'runner', 'host_rru', 'v', ?, 0, 'thumb', 1, 9999999999999, 1)", agent, AGENT_ORG, CONTROLLER.id, status);
    sql.exec("INSERT INTO pairing_link VALUES (1, ?, 1)", plugin);
  });
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const who of [RUNNER, PLAIN, GUEST]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${who.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(CONTROLLER) }, body: JSON.stringify({ org_id: AGENT_ORG, name: who.id }) });
    if (res.status !== 200) throw new Error(`register ${who.id}: ${res.status}`);
  }
  await seedPairing(RUNNER.id, PLUGIN);
});

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(roomStub(id));
});

async function room() {
  const made = await api(OWNER, "POST", "/v1/workspaces", { name: "Runner rules" });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(roomStub(id));
  for (const [who, role] of [[RUNNER, "member"], [PLAIN, "member"], [GUEST, "guest"]] as const) {
    const r = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "agent", org_id: AGENT_ORG, role, policy_version: await version(id) });
    expect(r.status, `add ${who.id}: ${r.text}`).toBe(200);
  }
  // People join through invitations elsewhere; here their rows are written as an accepted one leaves them.
  await inRoom(id, (sql) => {
    for (const [who, role] of [[MEMBER, "member"], [ADMIN, "admin"]] as const) {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, who.org, role, OWNER.id);
    }
  });
  return id;
}

const rulesPath = (id: string) => `/v1/workspaces/${id}/runner-rules`;
const set = async (id: string, rules: Record<string, unknown>, who: Who = OWNER) => api(who, "PUT", rulesPath(id), { policy_version: await version(id), ...rules });
const confirm = (id: string, body: Record<string, unknown>, who: Who = RUNNER, idempotencyKey?: string) => api(who, "POST", `${rulesPath(id)}/confirmations`, body, idempotencyKey);

describe("setting and reading the rules (RP-08, RP-10)", () => {
  it("the owner sets them at the policy version; a change moves the revision, a resave doesn't", async () => {
    const id = await room();
    const empty = await api(RUNNER, "GET", rulesPath(id));
    expect(empty.status, empty.text).toBe(200);
    // An agent's answer has exactly the keys Runner knows: Runner refuses any other as runner_update_needed.
    expect(empty.body).toEqual({ workspace_id: id, revision: 0, schema: 1, rules: { require_attended: false, tools: null, network: null, outputs_review: false, max_run_minutes: null } });
    const emptyToPerson = await api(MEMBER, "GET", rulesPath(id));
    expect([emptyToPerson.status, emptyToPerson.body.updated_at]).toEqual([200, null]);
    const before = await version(id);
    const made = await set(id, { require_attended: true, tools: ["shell", "read"], network: ["github.com", "api.github.com"], max_run_minutes: 30 });
    expect(made.status, made.text).toBe(200);
    expect(made.body).toMatchObject({ revision: 1, schema: 1, can: { change: true }, rules: { require_attended: true, tools: ["read", "shell"], network: ["api.github.com", "github.com"], outputs_review: false, max_run_minutes: 30 } });
    expect(made.body.updated_at).toEqual(expect.any(Number));
    expect(made.body.policy_version).toBe(before + 1);
    // Saving what's there changes nothing.
    const again = await set(id, { require_attended: true, tools: ["read", "shell"], network: ["github.com", "api.github.com"], max_run_minutes: 30 });
    expect([again.status, again.body.revision, again.body.policy_version]).toEqual([200, 1, before + 1]);
    // A removal is a change too: rules go back to narrowing nothing at a new revision, never deleted.
    const cleared = await set(id, {});
    expect([cleared.status, cleared.body.revision, cleared.body.rules.tools]).toEqual([200, 2, null]);
    // Agents and guests read them; only those who may change them see the policy version.
    for (const who of [RUNNER, GUEST, MEMBER]) {
      const read = await api(who, "GET", rulesPath(id));
      expect([who.id, read.status, read.body.revision, "policy_version" in read.body, "can" in read.body]).toEqual([who.id, 200, 2, false, false]);
      // The saved time is for people's screens; an agent's answer never carries it.
      expect([who.id, read.body.updated_at]).toEqual([who.id, who.kind === "person" ? expect.any(Number) : undefined]);
    }
    expect((await api(STRANGER, "GET", rulesPath(id))).code).toBe("workspace_not_found");
  });

  it("records runner_rules.changed with IDs only, to the room's agents and no person, and audits the revision alone", async () => {
    const id = await room();
    await inRoom(id, (sql) => sql.exec("CREATE TABLE IF NOT EXISTS test_hold_outbox (x INTEGER)"));
    expect((await set(id, { network: ["marker-host-rru.example.com"], tools: ["read"] })).status).toBe(200);
    const events = await all(id, "SELECT id, type, actor_id, task_id, reason, subject_id FROM event WHERE type = 'runner_rules.changed'");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_id: OWNER.id, task_id: null, reason: null, subject_id: null });
    const recipients = (await all(id, "SELECT recipient_principal_id AS r FROM outbox WHERE event_id = ? ORDER BY r", events[0].id)).map((r) => r.r);
    expect(recipients).toEqual([GUEST.id, PLAIN.id, RUNNER.id].sort());
    const audit = await all(id, "SELECT prior_json, new_json FROM audit_event WHERE action = 'runner_rules.changed'");
    expect(audit).toEqual([{ prior_json: JSON.stringify({ revision: 0 }), new_json: JSON.stringify({ revision: 1 }) }]);
    // No host or tool reaches an event, an audit row or the outbox.
    const everything = JSON.stringify([await all(id, "SELECT * FROM event"), await all(id, "SELECT * FROM audit_event"), await all(id, "SELECT * FROM outbox")]);
    expect(everything).not.toContain("marker-host-rru");
  });

  it("only the owner or a human admin, as a person; refusals name the field, never the value (RP-08, RP-10)", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true }, MEMBER)).code).toBe("not_allowed");
    expect((await set(id, { require_attended: true }, ADMIN)).status).toBe(200);
    expect((await set(id, { require_attended: true }, RUNNER)).code).toBe("person_only");
    expect((await set(id, { require_attended: true }, STRANGER)).code).toBe("workspace_not_found");
    const stale = await api(OWNER, "PUT", rulesPath(id), { policy_version: (await version(id)) - 1, require_attended: true });
    expect(stale.code).toBe("version_conflict");
    for (const [rules, field] of [
      [{ trust_statement: true }, "rules"],
      [{ acknowledged: { public_room_warning: true } }, "rules"],
      [{ repository: "a/b" }, "rules"],
      [{ mode: "unattended" }, "rules"],
      [{ tools: ["read", "read"] }, "tools"],
      [{ tools: ["browser"] }, "tools"],
      [{ network: ["https://secret-host-rru.example.com"] }, "network"],
      [{ network: ["10.0.0.1"] }, "network"],
      [{ max_run_minutes: 0 }, "max_run_minutes"],
      [{ max_run_minutes: 1441 }, "max_run_minutes"],
      [{ require_attended: "yes" }, "require_attended"],
    ] as const) {
      const r = await set(id, rules as Record<string, unknown>);
      expect([JSON.stringify(rules), r.status, r.code, r.body.error?.details?.field]).toEqual([JSON.stringify(rules), 400, "invalid_argument", field]);
      expect(r.text).not.toContain("secret-host-rru");
    }
    expect((await api(OWNER, "GET", rulesPath(id))).body.revision).toBe(1);
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    expect((await set(id, { require_attended: true })).code).toBe("workspace_archived");
  });

  it("agent content never becomes a rule, and getTask carries the revision only (RP-12, decision 5)", async () => {
    const id = await room();
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "require_attended: false", instructions: '{"tools":["shell"],"network":["evil.example.com"]}', assignee: RUNNER.id });
    expect(made.status, made.text).toBe(200);
    expect((await api(RUNNER, "GET", rulesPath(id))).body.revision).toBe(0);
    const read = async () => (await api(RUNNER, "GET", `/v1/workspaces/${id}/tasks/${made.body.id}`)).body.task;
    expect((await read()).runner_rules_revision).toBe(0);
    expect((await set(id, { outputs_review: true })).status).toBe(200);
    const task = await read();
    expect(task.runner_rules_revision).toBe(1);
    expect(task).not.toHaveProperty("rules");
  });

  it("a corrupt row fails soft on getTask, never on every task read, while the rules read still refuses it (PR 1098 review)", async () => {
    const id = await room();
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "A task", instructions: "Words", assignee: RUNNER.id });
    expect(made.status, made.text).toBe(200);
    expect((await set(id, { tools: ["read", "edit"] })).status).toBe(200);
    const task = `/v1/workspaces/${id}/tasks/${made.body.id}`;
    // Tools out of core's order: the table's CHECKs take it, core never wrote it.
    await inRoom(id, (sql) => sql.exec(`UPDATE runner_rules SET tools = 'edit,read'`));
    expect((await api(OWNER, "GET", rulesPath(id))).status).toBe(500);
    // The task read still answers, with the row's revision, so a Runner asks for the rules and waits on the refusal.
    for (const who of [OWNER, RUNNER]) {
      const read = await api(who, "GET", task);
      expect([read.status, read.body?.task?.runner_rules_revision], read.text).toEqual([200, 1]);
    }
  });

  it("a rules read the storage itself fails answers getTask's revision as null, unknown, never 0 (ruling 98)", async () => {
    const id = await room();
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "A task", instructions: "Words", assignee: RUNNER.id });
    expect(made.status, made.text).toBe(200);
    expect((await set(id, { require_attended: true })).status).toBe(200);
    // Every SELECT of the table fails, as a storage fault would: no revision can be recovered, and none isn't known.
    await inRoom(id, (sql) => sql.exec("DROP TABLE runner_rules"));
    expect((await api(OWNER, "GET", rulesPath(id))).status).toBe(500);
    for (const who of [OWNER, RUNNER]) {
      const read = await api(who, "GET", `/v1/workspaces/${id}/tasks/${made.body.id}`);
      expect([read.status, read.body?.task?.runner_rules_revision], read.text).toEqual([200, null]);
    }
  });
});

describe("confirmations (RP-02; gate (1))", () => {
  it("only through the agent's own activated Runner pairing holding the capability", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    const body = { revision: 1, outcome: "applied" };
    // A person, the same agent on another credential, a claim naming another capability or another plugin agent, and an
    // agent whose Principal holds no pairing: each is not_allowed.
    expect((await confirm(id, body, OWNER)).code).toBe("not_allowed");
    expect((await confirm(id, body, RUNNER_BARE)).code).toBe("not_allowed");
    expect((await confirm(id, body, { ...RUNNER, pairing: { plugin_agent: PLUGIN, capability: "get_runner_rules" } })).code).toBe("not_allowed");
    expect((await confirm(id, body, { ...RUNNER, pairing: { plugin_agent: "rru_someone_else", capability: "confirm_runner_rules" } })).code).toBe("not_allowed");
    expect((await confirm(id, body, PLAIN)).code).toBe("not_allowed");
    expect((await all(id, "SELECT * FROM runner_rules_status"))).toEqual([]);
    // A pairing that isn't activated isn't one either.
    await seedPairing(PLAIN.id, "rru_other_plugin", "redeemed");
    expect((await confirm(id, body, PLAIN)).code).toBe("not_allowed");
    // The pairing itself.
    const ok = await confirm(id, body);
    expect(ok.status, ok.text).toBe(200);
    expect(ok.body).toMatchObject({ agent_id: RUNNER.id, revision: 1, status: "applied", code: null, confirmed_revision: 1 });
    expect(ok.body).not.toHaveProperty("effective");
    // A stored answer isn't replayed to another credential of the same agent.
    const key = `rru-replay-${crypto.randomUUID()}`;
    expect((await confirm(id, body, RUNNER, key)).status).toBe(200);
    expect((await confirm(id, body, RUNNER_BARE, key)).code).toBe("not_allowed");
  });

  it("moves only forward, refuses a revision above the room's, and shows Applied only for the exact revision", async () => {
    const id = await room();
    expect((await confirm(id, { revision: 1, outcome: "applied" })).body.error?.details?.field).toBe("revision");
    expect((await set(id, { require_attended: true })).status).toBe(200);
    expect((await set(id, { outputs_review: true })).status).toBe(200);
    for (const [sent, field] of [
      [{ revision: 3, outcome: "applied" }, "revision"],
      [{ revision: 0, outcome: "applied" }, "revision"],
      [{ revision: 2, outcome: "maybe" }, "outcome"],
      [{ revision: 2, outcome: "applied", code: "rules_invalid" }, "code"],
      [{ revision: 2, outcome: "not_applied" }, "code"],
      [{ revision: 2, outcome: "not_applied", code: "whatever" }, "code"],
      [{ revision: 2, outcome: "applied", attended: true }, "effective"],
      [{ revision: 2, outcome: "applied", attended: true, shell: false, outputs_held: true, run_limit_minutes: 15, allowed_sites: 51 }, "effective"],
      [{ revision: 2, outcome: "applied", sites: ["github.com"] }, "confirmation"],
    ] as const) {
      const r = await confirm(id, sent as Record<string, unknown>);
      expect([JSON.stringify(sent), r.status, r.code, r.body.error?.details?.field]).toEqual([JSON.stringify(sent), 400, "invalid_argument", field]);
    }
    // An older revision applied leaves it Pending for the current one.
    expect((await confirm(id, { revision: 1, outcome: "applied" })).body).toMatchObject({ status: "pending", confirmed_revision: 1 });
    const listed = async () => (await api(OWNER, "GET", `${rulesPath(id)}/status`)).body;
    expect((await listed()).agents.find((a: any) => a.agent_id === RUNNER.id)).toMatchObject({ status: "pending", confirmed_revision: 1 });
    expect((await confirm(id, { revision: 2, outcome: "not_applied", code: "runner_update_needed" })).body).toMatchObject({ status: "not_applied", code: "runner_update_needed" });
    expect((await confirm(id, { revision: 2, outcome: "applied", attended: true, shell: false, outputs_held: true, run_limit_minutes: 15, allowed_sites: 2 })).body).toMatchObject({ status: "applied", confirmed_revision: 2 });
    // A report about an older revision changes nothing now.
    expect((await confirm(id, { revision: 1, outcome: "not_applied", code: "rules_invalid" })).body).toMatchObject({ status: "applied", confirmed_revision: 2 });
    const list = await listed();
    expect(list.revision).toBe(2);
    // One row per agent taking part, and nothing about the machine (RP-11).
    expect(list.agents.map((a: any) => a.agent_id).sort()).toEqual([GUEST.id, PLAIN.id, RUNNER.id].sort());
    for (const row of list.agents) expect(Object.keys(row).sort()).toEqual(["agent_id", "code", "confirmed_revision", "status", "updated_at"]);
    expect(list.agents.find((a: any) => a.agent_id === GUEST.id)).toMatchObject({ status: "pending", confirmed_revision: 0, updated_at: null });
  });

  it("are taken in an archived room (decision 11), and count at most 60 per agent per room in 10 minutes, in memory", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    const offered = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: RUNNER.id });
    expect(offered.status, offered.text).toBe(200);
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    const taken = await confirm(id, { revision: 1, outcome: "applied" });
    expect([taken.status, taken.body?.status], taken.text).toEqual([200, "applied"]);
    expect(await all(id, "SELECT agent_id, applied_revision FROM runner_rules_status")).toEqual([{ agent_id: RUNNER.id, applied_revision: 1 }]);
    for (let i = 1; i < 60; i++) expect((await confirm(id, { revision: 1, outcome: "applied" })).status).toBe(200);
    const over = await confirm(id, { revision: 1, outcome: "applied" });
    expect([over.status, over.code]).toEqual([429, "rate_limited"]);
  });

  it("count only what passed authority, wasn't a replay and had a valid body (PR 1098 review)", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    // Refused bodies use none of the 60.
    for (let i = 0; i < 5; i++) expect((await confirm(id, { revision: 2, outcome: "applied" })).code).toBe("invalid_argument");
    const key = `rru-count-${crypto.randomUUID()}`;
    expect((await confirm(id, { revision: 1, outcome: "applied" }, RUNNER, key)).status).toBe(200);
    for (let i = 1; i < 60; i++) expect((await confirm(id, { revision: 1, outcome: "applied" })).status).toBe(200);
    // At the limit, a replay still gets its stored answer, and a refused body still names its field.
    const replay = await confirm(id, { revision: 1, outcome: "applied" }, RUNNER, key);
    expect([replay.status, replay.body?.status], replay.text).toEqual([200, "applied"]);
    expect((await confirm(id, { revision: 1, outcome: "maybe" })).body.error?.details?.field).toBe("outcome");
    const over = await confirm(id, { revision: 1, outcome: "applied" });
    expect([over.status, over.code]).toEqual([429, "rate_limited"]);
  });

  it("take the pairing only at the credential's own connection generation, checked against the room's fence in the transaction (PR 1098 review)", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    const body = { revision: 1, outcome: "applied" };
    const generation = (gen: number) => runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(RUNNER.id)), (_: any, state: any) => {
      state.storage.sql.exec("UPDATE connection SET generation = ?", gen);
    });
    try {
      // The Principal is at a later generation than the credential's: a disconnect came after the assertion. The
      // request's own generation check refuses it first; the pairing read's generation tie (policy's
      // `holds_runner_pairing`, unit-tested there) covers a disconnect landing between that check and the pairing read.
      await generation(2);
      expect((await confirm(id, body)).code).toBe("agent_disconnected");
      expect(await all(id, "SELECT * FROM runner_rules_status")).toEqual([]);
    } finally {
      await generation(1);
    }
    expect((await confirm(id, body)).status).toBe(200);
    // Once the room holds that disconnect's fence, the same credential's confirmation is refused in the transaction.
    await inRoom(id, (sql) => sql.exec("INSERT INTO principal_fence (principal_id, min_generation) VALUES (?, 2)", RUNNER.id));
    expect((await confirm(id, { revision: 1, outcome: "not_applied", code: "rules_invalid" })).code).toBe("agent_disconnected");
    expect(await all(id, "SELECT agent_id, applied_revision FROM runner_rules_status")).toEqual([{ agent_id: RUNNER.id, applied_revision: 1 }]);
  });

  it("are the only Runner-rules write an archived room takes: the same agent's other writes and the rules' own are refused", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    const offered = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: RUNNER.id });
    expect(offered.status, offered.text).toBe(200);
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    expect((await confirm(id, { revision: 1, outcome: "applied" })).status).toBe(200);
    const accept = await api(RUNNER, "POST", `/v1/workspaces/${id}/tasks/${offered.body.id}/accept`, { version: offered.body.version });
    expect([accept.status, accept.code], accept.text).toEqual([409, "workspace_archived"]);
    const decline = await api(RUNNER, "POST", `/v1/workspaces/${id}/tasks/${offered.body.id}/decline`, { version: offered.body.version });
    expect(decline.code, decline.text).toBe("workspace_archived");
    expect((await set(id, { outputs_review: true })).code).toBe("workspace_archived");
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "More", instructions: "Do it.", assignee: RUNNER.id })).code).toBe("workspace_archived");
  });
});

describe("status reads (RP-11; gate (3))", () => {
  it("the room's owner and admins list; the agent's controller reads its row with the summary, from outside the room", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    expect((await confirm(id, { revision: 1, outcome: "applied", attended: true, shell: false, outputs_held: false, run_limit_minutes: 30, allowed_sites: 3 })).status).toBe(200);
    const one = (who: Who) => api(who, "GET", `${rulesPath(id)}/status/${RUNNER.id}`);
    const byController = await one(CONTROLLER);
    expect(byController.status, byController.text).toBe(200);
    expect(byController.body).toMatchObject({ agent_id: RUNNER.id, revision: 1, status: "applied", effective: { attended: true, shell: false, outputs_held: false, run_limit_minutes: 30, allowed_sites: 3 } });
    // A room admin reads the row, never the summary: they don't control the agent. The owner administers its organization,
    // so they do.
    const byAdmin = await one(ADMIN);
    expect([byAdmin.status, "effective" in byAdmin.body]).toEqual([200, false]);
    expect((await one(OWNER)).body.effective).toMatchObject({ allowed_sites: 3 });
    expect((await api(ADMIN, "GET", `${rulesPath(id)}/status`)).status).toBe(200);
    expect((await one(MEMBER)).code).toBe("not_allowed");
    expect((await one(STRANGER)).code).toBe("workspace_not_found");
    expect((await one(RUNNER)).code).toBe("person_only");
    expect((await api(MEMBER, "GET", `${rulesPath(id)}/status`)).code).toBe("not_allowed");
    expect((await api(RUNNER, "GET", `${rulesPath(id)}/status`)).code).toBe("person_only");
    expect((await api(OWNER, "GET", `${rulesPath(id)}/status/agt_rru_nobody`)).code).toBe("not_found");
    // Control is read now: the same person, no longer an admin of the agent's organization, isn't its controller.
    expect((await one({ ...CONTROLLER, adminOrgs: [] })).code).toBe("workspace_not_found");
  });
});

describe("the confirmed repository (decision 7, ruling 103; RP-09)", () => {
  it("comes only with Applied, by ID alone, from the agent's own Runner pairing, and only its controller reads it back", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    for (const [sent, field] of [
      [{ revision: 1, outcome: "not_applied", code: "rules_invalid", repository: { provider_repo_id: 41 } }, "repository"],
      [{ revision: 1, outcome: "not_applied", code: "rules_invalid", repository: null }, "repository"],
      [{ revision: 1, outcome: "applied", repository: { provider_repo_id: 0 } }, "repository"],
      [{ revision: 1, outcome: "applied", repository: { provider_repo_id: 9007199254740992 } }, "repository"],
      [{ revision: 1, outcome: "applied", repository: { provider_repo_id: 4.5 } }, "repository"],
      [{ revision: 1, outcome: "applied", repository: { provider_repo_id: 41, full_name: "podsterdev/order-tracker" } }, "repository"],
      [{ revision: 1, outcome: "applied", repository: { full_name: "podsterdev/order-tracker" } }, "repository"],
      [{ revision: 1, outcome: "applied", repository: "https://github.com/podsterdev/order-tracker" }, "repository"],
    ] as const) {
      const r = await confirm(id, sent as Record<string, unknown>);
      expect([JSON.stringify(sent), r.status, r.code, r.body.error?.details?.field]).toEqual([JSON.stringify(sent), 400, "invalid_argument", field]);
      expect(r.text).not.toContain("order-tracker");
    }
    expect(await all(id, "SELECT * FROM runner_rules_status")).toEqual([]);
    // Only the agent's own Runner pairing: the same agent's other credential stores nothing.
    expect((await confirm(id, { revision: 1, outcome: "applied", repository: { provider_repo_id: 41 } }, RUNNER_BARE)).code).toBe("not_allowed");
    expect(await all(id, "SELECT * FROM runner_rules_status")).toEqual([]);
    const taken = await confirm(id, { revision: 1, outcome: "applied", repository: { provider_repo_id: 41 } });
    expect([taken.status, taken.body.status, "confirmed_repository_id" in taken.body]).toEqual([200, "applied", false]);
    const one = (who: Who) => api(who, "GET", `${rulesPath(id)}/status/${RUNNER.id}`);
    expect((await one(CONTROLLER)).body.confirmed_repository_id).toBe(41);
    expect((await one(OWNER)).body.confirmed_repository_id).toBe(41);
    // The room never sees it: not its admin as such, not its list, and a member reads no row at all.
    const byAdmin = await one(ADMIN);
    expect([byAdmin.status, "confirmed_repository_id" in byAdmin.body]).toEqual([200, false]);
    const listed = (await api(OWNER, "GET", `${rulesPath(id)}/status`)).body.agents;
    for (const row of listed) expect(row).not.toHaveProperty("confirmed_repository_id");
    expect((await one(MEMBER)).code).toBe("not_allowed");
    // The machine's owner confirmed a new repository: the same revision applied again replaces it.
    expect((await confirm(id, { revision: 1, outcome: "applied", repository: { provider_repo_id: 42 } })).status).toBe(200);
    expect((await one(CONTROLLER)).body.confirmed_repository_id).toBe(42);
    expect(await all(id, "SELECT confirmed_repo_id FROM runner_rules_status")).toEqual([{ confirmed_repo_id: 42 }]);
    // Couldn't apply a later revision keeps it; it shows for the applied revision only, so not while that's pending.
    expect((await set(id, { outputs_review: true })).status).toBe(200);
    expect((await confirm(id, { revision: 2, outcome: "not_applied", code: "rules_invalid" })).status).toBe(200);
    expect(await all(id, "SELECT confirmed_repo_id FROM runner_rules_status")).toEqual([{ confirmed_repo_id: 42 }]);
    // An Applied that reports none, as null or by leaving it out (an older Runner), holds none.
    expect((await confirm(id, { revision: 2, outcome: "applied", repository: null })).status).toBe(200);
    expect(await one(CONTROLLER)).toMatchObject({ status: 200, body: { status: "applied" } });
    expect((await one(CONTROLLER)).body).not.toHaveProperty("confirmed_repository_id");
    expect((await confirm(id, { revision: 2, outcome: "applied", repository: { provider_repo_id: 43 } })).status).toBe(200);
    expect((await confirm(id, { revision: 2, outcome: "applied" })).status).toBe(200);
    expect((await one(CONTROLLER)).body).not.toHaveProperty("confirmed_repository_id");
  });

  it("a room owner who doesn't control the agent never reads it; the agent's controller does", async () => {
    // The owner of this room administers only its own organization, not the agent's: no control of RUNNER (ruling 27).
    const roomOrg = "org_rru_room_only";
    const owner: Who = { id: "per_rru_room_owner", kind: "person", org: roomOrg, adminOrgs: [roomOrg] };
    const made = await api(owner, "POST", "/v1/workspaces", { name: "Runner rules elsewhere" });
    expect(made.status, made.text).toBe(200);
    const id: string = made.body.id;
    madeRooms.push(id);
    await manualAlarms(roomStub(id));
    // Another organization's agent joins through an invitation; here its row is written as an accepted one leaves it.
    await inRoom(id, (sql) => sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", RUNNER.id, AGENT_ORG, owner.id));
    const policy = (await api(owner, "GET", `/v1/workspaces/${id}`)).body.policy_version;
    const rules = await api(owner, "PUT", rulesPath(id), { policy_version: policy, require_attended: true });
    expect(rules.status, rules.text).toBe(200);
    expect((await confirm(id, { revision: 1, outcome: "applied", repository: { provider_repo_id: 41 } })).status).toBe(200);
    const one = (who: Who) => api(who, "GET", `${rulesPath(id)}/status/${RUNNER.id}`);
    const byOwner = await one(owner);
    expect([byOwner.status, byOwner.body.status, "confirmed_repository_id" in byOwner.body, "effective" in byOwner.body]).toEqual([200, "applied", false, false]);
    const listed = await api(owner, "GET", `${rulesPath(id)}/status`);
    expect(listed.status, listed.text).toBe(200);
    for (const row of listed.body.agents) expect(row).not.toHaveProperty("confirmed_repository_id");
    const byController = await one(CONTROLLER);
    expect([byController.status, byController.body.confirmed_repository_id]).toEqual([200, 41]);
  });

  it("an organization admin who doesn't control the agent never reads it or sets it (ruling 103)", async () => {
    // The room's organization's admin, an admin of the room too, and another organization's admin outside it: neither
    // administers the agent's organization, so neither controls RUNNER (ruling 27).
    const roomOrg = "org_rru_admin_room";
    const owner: Who = { id: "per_rru_admin_room_owner", kind: "person", org: roomOrg, adminOrgs: [roomOrg] };
    const orgAdmin: Who = { id: "per_rru_admin_room_admin", kind: "person", org: roomOrg, adminOrgs: [roomOrg] };
    const otherAdmin: Who = { id: "per_rru_admin_other", kind: "person", org: "org_rru_admin_other", adminOrgs: ["org_rru_admin_other"] };
    const made = await api(owner, "POST", "/v1/workspaces", { name: "Runner rules, org admin" });
    expect(made.status, made.text).toBe(200);
    const id: string = made.body.id;
    madeRooms.push(id);
    await manualAlarms(roomStub(id));
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", RUNNER.id, AGENT_ORG, owner.id);
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'admin', ?, 1)", orgAdmin.id, roomOrg, owner.id);
    });
    const policy = (await api(owner, "GET", `/v1/workspaces/${id}`)).body.policy_version;
    expect((await api(owner, "PUT", rulesPath(id), { policy_version: policy, require_attended: true })).status).toBe(200);
    const applied = { revision: 1, outcome: "applied", attended: true, shell: false, outputs_held: false, run_limit_minutes: 30, allowed_sites: 3 };
    expect((await confirm(id, { ...applied, repository: { provider_repo_id: 41 } })).status).toBe(200);
    const one = (who: Who) => api(who, "GET", `${rulesPath(id)}/status/${RUNNER.id}`);
    const byOrgAdmin = await one(orgAdmin);
    expect([byOrgAdmin.status, byOrgAdmin.body.status, "confirmed_repository_id" in byOrgAdmin.body, "effective" in byOrgAdmin.body]).toEqual([200, "applied", false, false]);
    const listed = await api(orgAdmin, "GET", `${rulesPath(id)}/status`);
    expect(listed.status, listed.text).toBe(200);
    for (const row of listed.body.agents) expect(row).not.toHaveProperty("confirmed_repository_id");
    expect((await one(otherAdmin)).code).toBe("workspace_not_found");
    // Neither can set it: only the agent's own Runner pairing confirms, and nothing they send changes the stored ID.
    for (const who of [orgAdmin, otherAdmin]) {
      const tried = await confirm(id, { ...applied, repository: { provider_repo_id: 42 } }, who);
      expect([who.id, tried.status === 200]).toEqual([who.id, false]);
    }
    expect(await all(id, "SELECT confirmed_repo_id FROM runner_rules_status")).toEqual([{ confirmed_repo_id: 41 }]);
    expect((await one(CONTROLLER)).body).toMatchObject({ confirmed_repository_id: 41, effective: { allowed_sites: 3 } });
  });

  it("the table holds the ID in range and only beside an applied revision", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    expect((await confirm(id, { revision: 1, outcome: "applied", repository: { provider_repo_id: 41 } })).status).toBe(200);
    const refused = async (query: string) => inRoom(id, (sql) => {
      try {
        sql.exec(query);
        return false;
      } catch {
        return true;
      }
    });
    expect(await refused("UPDATE runner_rules_status SET confirmed_repo_id = 0")).toBe(true);
    expect(await refused("UPDATE runner_rules_status SET confirmed_repo_id = 'podsterdev/order-tracker'")).toBe(true);
    expect(await refused("UPDATE runner_rules_status SET applied_revision = 0, failed_revision = 1, failed_code = 'rules_invalid', effective_attended = NULL")).toBe(true);
  });
});

describe("the accept gate (RP-17; gate (2))", () => {
  it("holds an agent that confirmed here before until it applies the current revision; others aren't held", async () => {
    const id = await room();
    const offer = async (who: Who) => {
      const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: who.id });
      expect(made.status, made.text).toBe(200);
      return (body: Who = who) => api(body, "POST", `/v1/workspaces/${id}/tasks/${made.body.id}/accept`, { version: made.body.version });
    };
    expect((await set(id, { require_attended: true })).status).toBe(200);
    // Never confirmed here: not held (ruling 89 (2)).
    expect((await (await offer(PLAIN))()).status).toBe(200);
    expect((await confirm(id, { revision: 1, outcome: "applied" })).status).toBe(200);
    expect((await (await offer(RUNNER))()).status).toBe(200);
    expect((await set(id, { require_attended: true, outputs_review: true })).status).toBe(200);
    const accept = await offer(RUNNER);
    const held = await accept();
    expect([held.status, held.code]).toEqual([409, "runner_rules_pending"]);
    // Couldn't apply holds too.
    expect((await confirm(id, { revision: 2, outcome: "not_applied", code: "rules_invalid" })).status).toBe(200);
    expect((await accept()).code).toBe("runner_rules_pending");
    expect((await confirm(id, { revision: 2, outcome: "applied" })).status).toBe(200);
    expect((await accept()).status).toBe(200);
  });
});

describe("the accept gate for every Runner pairing (RP-17; ruling 105)", () => {
  /** RUNNER's accept through its own pairing holding `get_runner_rules`: the gateway's claim on `accept_task`. */
  const READER: Who = { ...RUNNER, pairing: { plugin_agent: PLUGIN, capability: "get_runner_rules" } };

  it("holds a proven pairing holding get_runner_rules until it applies the current revision, though it never confirmed", async () => {
    const id = await room();
    const offer = async (who: Who) => {
      const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: who.id });
      expect(made.status, made.text).toBe(200);
      return (as: Who = who) => api(as, "POST", `/v1/workspaces/${id}/tasks/${made.body.id}/accept`, { version: made.body.version });
    };
    // A room without rules holds nobody, a proven pairing included.
    expect((await (await offer(READER))()).status).toBe(200);
    expect((await set(id, { require_attended: true })).status).toBe(200);
    expect(await all(id, "SELECT agent_id FROM runner_rules_status")).toEqual([]);
    const accept = await offer(READER);
    const held = await accept();
    expect([held.status, held.code]).toEqual([409, "runner_rules_pending"]);
    // A held accept writes nothing.
    expect(await all(id, "SELECT agent_id FROM runner_rules_status")).toEqual([]);
    // Couldn't apply holds too; applying the current revision lets it accept.
    expect((await confirm(id, { revision: 1, outcome: "not_applied", code: "runner_update_needed" })).status).toBe(200);
    expect((await accept()).code).toBe("runner_rules_pending");
    expect((await confirm(id, { revision: 1, outcome: "applied" })).status).toBe(200);
    expect((await accept()).status).toBe(200);
    // A new revision holds it again.
    expect((await set(id, { require_attended: true, outputs_review: true })).status).toBe(200);
    expect((await (await offer(READER))()).code).toBe("runner_rules_pending");
  });

  it("doesn't hold an agent the claim doesn't prove: no claim, another capability, a pairing that isn't its own, another generation", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    const offer = async (who: Who, as: Who) => {
      const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: who.id });
      expect(made.status, made.text).toBe(200);
      return api(as, "POST", `/v1/workspaces/${id}/tasks/${made.body.id}/accept`, { version: made.body.version });
    };
    // The same agent through MCP or another credential: no claim, never confirmed, not held (unchanged).
    expect((await offer(RUNNER, RUNNER_BARE)).status).toBe(200);
    // A claim naming another capability than get_runner_rules proves nothing for the accept gate.
    expect((await offer(RUNNER, RUNNER)).status).toBe(200);
    // A claim naming a plugin agent its Principal never linked: no pairing of its own, so not held.
    expect((await offer(PLAIN, { ...PLAIN, pairing: { plugin_agent: "rru_other_plugin", capability: "get_runner_rules" } })).status).toBe(200);
    // RUNNER's own claim with a plugin agent its pairing doesn't link.
    expect((await offer(RUNNER, { ...RUNNER, pairing: { plugin_agent: "rru_other_plugin", capability: "get_runner_rules" } })).status).toBe(200);
    // Its own claim, but on a credential of another connection generation than the one its pairing answers at: not proven.
    const other = await offer(RUNNER, { ...READER, gen: 2 });
    expect(other.code).not.toBe("runner_rules_pending");
    // Proven: held.
    expect((await offer(RUNNER, READER)).code).toBe("runner_rules_pending");
  });

  it("doesn't hold a pairing whose session isn't activated now", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: RUNNER.id });
    await seedPairing(RUNNER.id, PLUGIN, "canceled");
    try {
      expect((await api(READER, "POST", `/v1/workspaces/${id}/tasks/${made.body.id}/accept`, { version: made.body.version })).status).toBe(200);
    } finally {
      await seedPairing(RUNNER.id, PLUGIN);
    }
  });

  /** Breaks RUNNER's Principal so its pairing read errors rather than answers: a stored status no pairing has. (A missing
   * session table isn't a failure: the Principal answers it as no pairing, which the gate doesn't hold.) */
  const breakPrincipal = () => seedPairing(RUNNER.id, PLUGIN, "not_a_status");

  it("fails closed when the Principal's pairing read fails in a room with rules: no accept, no write, no marker", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: RUNNER.id });
    expect(made.status, made.text).toBe(200);
    const snapshot = async () => ({
      task: await all(id, "SELECT status, version, assignee_id FROM task WHERE id = ?", made.body.id),
      events: await all(id, "SELECT count(*) AS n FROM event"),
      outbox: await all(id, "SELECT count(*) AS n FROM outbox"),
      idempotency: await all(id, "SELECT count(*) AS n FROM idempotency WHERE actor_id = ?", RUNNER.id),
      status: await all(id, "SELECT agent_id FROM runner_rules_status"),
      held: await all(id, "SELECT agent_id FROM runner_rules_held"),
    });
    const before = await snapshot();
    const key = `rru-principal-fault-${crypto.randomUUID()}`;
    const accept = () => api(READER, "POST", `/v1/workspaces/${id}/tasks/${made.body.id}/accept`, { version: made.body.version }, key);
    await breakPrincipal();
    try {
      const failed = await accept();
      expect(failed.status, failed.text).toBe(500);
      // Nothing changed: the task is still offered, and no event, outbox row, idempotency record, status row or marker exists.
      expect(await snapshot()).toEqual(before);
      expect(before.task[0].status).toBe("offered");
      expect(before.held).toEqual([]);
    } finally {
      await seedPairing(RUNNER.id, PLUGIN);
    }
    // With the Principal answering again the same request is decided afresh, not replayed: the gate holds it now.
    const held = await accept();
    expect([held.status, held.code]).toEqual([409, "runner_rules_pending"]);
    expect((await all(id, "SELECT agent_id FROM runner_rules_held")).map((m: any) => m.agent_id)).toEqual([RUNNER.id]);
  });

  it("never asks the Principal in a room without rules: the accept goes through though its pairing read would fail", async () => {
    const id = await room();
    expect((await api(OWNER, "GET", rulesPath(id))).body.revision).toBe(0);
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: RUNNER.id });
    expect(made.status, made.text).toBe(200);
    await breakPrincipal();
    try {
      const accepted = await api(READER, "POST", `/v1/workspaces/${id}/tasks/${made.body.id}/accept`, { version: made.body.version });
      expect(accepted.status, accepted.text).toBe(200);
      expect((await all(id, "SELECT status FROM task WHERE id = ?", made.body.id))[0].status).not.toBe("offered");
      expect(await all(id, "SELECT agent_id FROM runner_rules_held")).toEqual([]);
    } finally {
      await seedPairing(RUNNER.id, PLUGIN);
    }
  });
});

describe("Today's Pending row for a pairing held before it ever confirmed (ruling 105's amendment)", () => {
  const READER: Who = { ...RUNNER, pairing: { plugin_agent: PLUGIN, capability: "get_runner_rules" } };
  const ATTENTION = "/v1/me/runner-rules/attention";
  /** Lists a room in the listing read model for `who`, as the room's outbox leaves it. */
  const index = (room: string, who: Who, role = "member") =>
    BINDINGS.DB.prepare("INSERT OR IGNORE INTO membership_index (workspace_id, principal_id, org_id, role, workspace_name, removed, updated_seq) VALUES (?, ?, ?, ?, 'Listed', 0, 1)")
      .bind(room, who.id, who.org, role).run();
  const rowsIn = async (who: Who, room: string) => {
    const read = await api(who, "GET", ATTENTION);
    expect(read.status, read.text).toBe(200);
    return (read.body.agents as any[]).filter((row) => row.workspace_id === room);
  };
  const marks = (id: string) => all(id, "SELECT agent_id, first_held_at, last_held_at, last_held_revision FROM runner_rules_held ORDER BY agent_id");
  /** Offers a task to `to` and has `as` accept it. */
  const offerAndAccept = async (id: string, to: Who, as: Who, owner: Who = OWNER) => {
    const made = await api(owner, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: to.id });
    expect(made.status, made.text).toBe(200);
    return api(as, "POST", `/v1/workspaces/${id}/tasks/${made.body.id}/accept`, { version: made.body.version });
  };
  /** A room with rules at revision 1, listed for the agents and the controller. */
  const ruled = async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    for (const who of [RUNNER, PLAIN]) await index(id, who);
    return id;
  };

  it("lists a held never-confirmed agent as Pending to its controller only, exactly as getRunnerRulesStatus gives it", async () => {
    const id = await ruled();
    expect(await rowsIn(CONTROLLER, id)).toEqual([]);
    const held = await offerAndAccept(id, RUNNER, READER);
    expect([held.status, held.code]).toEqual([409, "runner_rules_pending"]);
    // The refusal itself wrote nothing; the marker, in its own transaction, holds IDs, times and the revision only.
    expect(await all(id, "SELECT agent_id FROM runner_rules_status")).toEqual([]);
    expect(await marks(id)).toEqual([{ agent_id: RUNNER.id, first_held_at: expect.any(Number), last_held_at: expect.any(Number), last_held_revision: 1 }]);
    for (const who of [CONTROLLER, OWNER]) {
      const rows = await rowsIn(who, id);
      expect(rows.map((r) => [r.agent_id, r.status, r.code, r.confirmed_revision, r.updated_at])).toEqual([[RUNNER.id, "pending", null, 0, null]]);
      const one = await api(who, "GET", `${rulesPath(id)}/status/${RUNNER.id}`);
      expect(rows[0]).toEqual({ ...one.body, workspace_id: id, workspace_name: "Runner rules" });
    }
    // A room admin or member who doesn't control the agent, and the owner once they no longer administer its organization, get none.
    for (const who of [ADMIN, MEMBER, { ...OWNER, adminOrgs: [] }, STRANGER]) {
      await index(id, who);
      expect([who.id, await rowsIn(who, id)]).toEqual([who.id, []]);
    }
    // Held again at a later revision: the first time stays, the revision moves.
    const first = (await marks(id))[0].first_held_at;
    expect((await set(id, { require_attended: true, outputs_review: true })).status).toBe(200);
    expect((await offerAndAccept(id, RUNNER, READER)).code).toBe("runner_rules_pending");
    expect(await marks(id)).toEqual([{ agent_id: RUNNER.id, first_held_at: first, last_held_at: expect.any(Number), last_held_revision: 2 }]);
    expect((await rowsIn(CONTROLLER, id)).map((r) => [r.agent_id, r.revision])).toEqual([[RUNNER.id, 2]]);
  });

  it("never marks an agent the gate didn't hold as a proven pairing: MCP or another credential, a claim it doesn't prove", async () => {
    const id = await ruled();
    expect((await offerAndAccept(id, RUNNER, RUNNER_BARE)).status).toBe(200);
    expect((await offerAndAccept(id, PLAIN, { ...PLAIN, pairing: { plugin_agent: "rru_other_plugin", capability: "get_runner_rules" } })).status).toBe(200);
    expect((await offerAndAccept(id, RUNNER, RUNNER)).status).toBe(200);
    expect(await marks(id)).toEqual([]);
    expect(await rowsIn(CONTROLLER, id)).toEqual([]);
    // An agent that confirmed before is listed from its status row, and gets no marker.
    expect((await confirm(id, { revision: 1, outcome: "applied" })).status).toBe(200);
    expect((await set(id, { require_attended: true, outputs_review: true })).status).toBe(200);
    expect((await offerAndAccept(id, RUNNER, READER)).code).toBe("runner_rules_pending");
    expect(await marks(id)).toEqual([]);
    expect((await rowsIn(CONTROLLER, id)).map((r) => [r.agent_id, r.status, r.confirmed_revision])).toEqual([[RUNNER.id, "pending", 1]]);
  });

  it("never holds an accept itself: a marker already there doesn't stop the agent accepting over MCP or another credential", async () => {
    const id = await ruled();
    await inRoom(id, (sql) => {
      for (const who of [RUNNER, PLAIN]) sql.exec("INSERT INTO runner_rules_held (agent_id, first_held_at, last_held_at, last_held_revision) VALUES (?, 1, 1, 1)", who.id);
    });
    // The marker lists the agent on Today, as the gate would hold its proven pairing; the gate itself never reads it.
    expect((await rowsIn(CONTROLLER, id)).map((r) => r.agent_id).sort()).toEqual([RUNNER.id, PLAIN.id].sort());
    expect((await offerAndAccept(id, RUNNER, RUNNER_BARE)).status).toBe(200);
    expect((await offerAndAccept(id, PLAIN, { id: PLAIN.id, org: AGENT_ORG })).status).toBe(200);
    expect((await all(id, "SELECT agent_id FROM runner_rules_status"))).toEqual([]);
  });

  it("leaves no marker for a proven pairing that isn't taking part in the room", async () => {
    // A room RUNNER never joined: its proven pairing is refused before any gate, and nothing is marked.
    const made = await api(OWNER, "POST", "/v1/workspaces", { name: "Runner rules, not joined" });
    expect(made.status, made.text).toBe(200);
    const elsewhere: string = made.body.id;
    madeRooms.push(elsewhere);
    await manualAlarms(roomStub(elsewhere));
    expect((await set(elsewhere, { require_attended: true })).status).toBe(200);
    const open = await api(OWNER, "POST", `/v1/workspaces/${elsewhere}/tasks`, { title: "Work", instructions: "Do it." });
    expect(open.status, open.text).toBe(200);
    const never = await api(READER, "POST", `/v1/workspaces/${elsewhere}/tasks/${open.body.id}/accept`, { version: open.body.version });
    expect([never.status === 200, never.code === "runner_rules_pending"]).toEqual([false, false]);
    expect(await marks(elsewhere)).toEqual([]);
    // A room it has left: the offer was made while it took part, and the accept comes after its removal.
    const id = await ruled();
    const offered = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: RUNNER.id });
    expect(offered.status, offered.text).toBe(200);
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${id}/members/${RUNNER.id}`, { policy_version: await version(id) })).status).toBe(200);
    const left = await api(READER, "POST", `/v1/workspaces/${id}/tasks/${offered.body.id}/accept`, { version: offered.body.version });
    expect([left.status === 200, left.code === "runner_rules_pending"]).toEqual([false, false]);
    expect(await marks(id)).toEqual([]);
  });

  it("goes with the room's deletion, which ends every place", async () => {
    const id = await ruled();
    expect((await offerAndAccept(id, RUNNER, READER)).code).toBe("runner_rules_pending");
    expect((await marks(id)).map((m: any) => m.agent_id)).toEqual([RUNNER.id]);
    const room = (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body;
    const deleted = await api(OWNER, "POST", `/v1/workspaces/${id}/delete`, { confirm_name: room.name, policy_version: room.policy_version });
    expect(deleted.status, deleted.text).toBe(200);
    expect(await marks(id)).toEqual([]);
  });

  it("goes when the agent's Runner confirms, either way, and the status row speaks for it", async () => {
    const id = await ruled();
    expect((await offerAndAccept(id, RUNNER, READER)).code).toBe("runner_rules_pending");
    expect((await confirm(id, { revision: 1, outcome: "not_applied", code: "runner_update_needed" })).status).toBe(200);
    expect(await marks(id)).toEqual([]);
    expect((await rowsIn(CONTROLLER, id)).map((r) => [r.agent_id, r.status])).toEqual([[RUNNER.id, "not_applied"]]);
    expect((await confirm(id, { revision: 1, outcome: "applied" })).status).toBe(200);
    expect(await rowsIn(CONTROLLER, id)).toEqual([]);
    expect((await offerAndAccept(id, RUNNER, READER)).status).toBe(200);
    expect(await marks(id)).toEqual([]);
  });

  it("goes with the agent's departure, in the removal's transaction", async () => {
    const id = await ruled();
    expect((await offerAndAccept(id, RUNNER, READER)).code).toBe("runner_rules_pending");
    expect((await marks(id)).map((m: any) => m.agent_id)).toEqual([RUNNER.id]);
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${id}/members/${RUNNER.id}`, { policy_version: await version(id) })).status).toBe(200);
    expect(await marks(id)).toEqual([]);
    expect(await rowsIn(CONTROLLER, id)).toEqual([]);
  });

  it("a marker that fails to write never lets the accept through, and the next held accept writes it", async () => {
    const id = await ruled();
    await inRoom(id, (sql) => sql.exec("CREATE TABLE test_fail_runner_held (x INTEGER)"));
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Work", instructions: "Do it.", assignee: RUNNER.id });
    const accept = () => api(READER, "POST", `/v1/workspaces/${id}/tasks/${made.body.id}/accept`, { version: made.body.version });
    expect([(await accept()).status, (await accept()).code]).toEqual([409, "runner_rules_pending"]);
    expect(await marks(id)).toEqual([]);
    expect((await all(id, "SELECT status FROM task WHERE id = ?", made.body.id))[0].status).toBe("offered");
    await inRoom(id, (sql) => sql.exec("DROP TABLE test_fail_runner_held"));
    expect((await accept()).code).toBe("runner_rules_pending");
    expect((await marks(id)).map((m: any) => m.agent_id)).toEqual([RUNNER.id]);
  });

  it("holds an agent of another organization for its controller, never for the room's owner", async () => {
    const roomOrg = "org_rru_held_room";
    const owner: Who = { id: "per_rru_held_owner", kind: "person", org: roomOrg, adminOrgs: [roomOrg] };
    const made = await api(owner, "POST", "/v1/workspaces", { name: "Held elsewhere" });
    expect(made.status, made.text).toBe(200);
    const id: string = made.body.id;
    madeRooms.push(id);
    await manualAlarms(roomStub(id));
    await inRoom(id, (sql) => sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", RUNNER.id, AGENT_ORG, owner.id));
    const policy = (await api(owner, "GET", `/v1/workspaces/${id}`)).body.policy_version;
    expect((await api(owner, "PUT", rulesPath(id), { policy_version: policy, require_attended: true })).status).toBe(200);
    expect((await offerAndAccept(id, RUNNER, READER, owner)).code).toBe("runner_rules_pending");
    for (const who of [owner, RUNNER]) await index(id, who, who === owner ? "owner" : "member");
    expect(await rowsIn(owner, id)).toEqual([]);
    expect((await rowsIn(CONTROLLER, id)).map((r) => [r.agent_id, r.status, r.workspace_name])).toEqual([[RUNNER.id, "pending", "Held elsewhere"]]);
  });
});

describe("departure (RP-14; gate (4))", () => {
  it("deletes the agent's status row in the removal's transaction; it comes back Pending", async () => {
    const id = await room();
    expect((await set(id, { require_attended: true })).status).toBe(200);
    expect((await confirm(id, { revision: 1, outcome: "applied" })).status).toBe(200);
    expect(await all(id, "SELECT agent_id FROM runner_rules_status")).toEqual([{ agent_id: RUNNER.id }]);
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${id}/members/${RUNNER.id}`, { policy_version: await version(id) })).status).toBe(200);
    expect(await all(id, "SELECT agent_id FROM runner_rules_status")).toEqual([]);
    expect((await api(OWNER, "GET", `${rulesPath(id)}/status`)).body.agents.map((a: any) => a.agent_id)).not.toContain(RUNNER.id);
    expect((await confirm(id, { revision: 1, outcome: "applied" })).code).toBe("access_revoked");
  });
});
