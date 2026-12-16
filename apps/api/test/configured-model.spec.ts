import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

// An agent's configured model (CONFIGURED-MODEL.md; the architect's ruling 118), on its own Principal: what its Runner says
// it's set up to use. Reported only through the agent's own Runner pairing (the gateway's `runner_pairing` claim naming
// `set_configured_model`, checked against the Principal's pairing now, before the body is read); refused for MCP, A2A, any
// other Agent Auth client, another agent and a person; closed and bounded; read back only by getAgent's readers; cleared by
// a disconnect. Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Pairing = { plugin_agent: string; capability: string };
type Who = { id: string; org: string; kind?: "agent" | "person"; adminOrgs?: string[]; orgs?: string[]; gen?: number; pairing?: Pairing; agentLink?: { agent: string; since: number } };
const ORG = "org_cfm";
const ADMIN: Who = { id: "per_cfm_Admin", kind: "person", org: ORG, adminOrgs: [ORG] };
/** A member of the agent's organization who doesn't administer it. */
const MEMBER: Who = { id: "per_cfm_member", kind: "person", org: ORG, adminOrgs: [] };
const OTHER_ADMIN: Who = { id: "per_cfm_other_admin", kind: "person", org: "org_cfm_other", adminOrgs: ["org_cfm_other"] };
const CAPABILITY = "set_configured_model";
const REPORT = { provider: "anthropic", model: "claude-haiku-5-5" };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const claims = isAgent
    ? { kind: "agent", org: who.org, gen: who.gen ?? 1, linker: { person: ADMIN.id, since: 1 }, ...(who.pairing ? { runner_pairing: who.pairing } : {}) }
    : { kind: "person", org: who.org, orgs: who.orgs ?? [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 }, ...(who.agentLink ? { agent_link: who.agentLink } : {}) };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(who: Who, method: string, path: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.internal${path}`, {
    method,
    headers: { "x-podster-assertion": await assertion(who), "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));

/** Gives an agent's Principal an activated Runner pairing linking `plugin`, as the pairing's confirmation leaves it. */
async function seedPairing(agent: string, plugin: string) {
  await runInDurableObject(principal(agent), (_: any, state: any) => {
    const sql = state.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS pairing_session (id INTEGER PRIMARY KEY CHECK (id = 1), agent_id TEXT NOT NULL, org_id TEXT NOT NULL,
      person_id TEXT NOT NULL, name TEXT NOT NULL, plugin_host_id TEXT NOT NULL, code_verifier TEXT NOT NULL, status TEXT NOT NULL,
      attempts INTEGER NOT NULL, key_thumbprint TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    sql.exec("CREATE TABLE IF NOT EXISTS pairing_link (id INTEGER PRIMARY KEY CHECK (id = 1), plugin_agent_id TEXT NOT NULL, linked_at INTEGER NOT NULL)");
    sql.exec("DELETE FROM pairing_session");
    sql.exec("DELETE FROM pairing_link");
    sql.exec("INSERT INTO pairing_session VALUES (1, ?, ?, ?, 'runner', 'host_cfm', 'v', 'activated', 0, 'thumb', 1, 9999999999999, 1)", agent, ORG, ADMIN.id);
    sql.exec("INSERT INTO pairing_link VALUES (1, ?, 1)", plugin);
  });
}

let counter = 0;
/** A registered agent of ORG, with the Runner pairing `who.pairing` names unless `paired` is false. */
async function newAgent(paired = true): Promise<{ runner: Who; bare: Who; plugin: string }> {
  const n = ++counter;
  const id = `agt_cfm_${n}_${crypto.randomUUID().slice(0, 8)}`;
  const plugin = `cfm_plugin_${n}`;
  const res = await api(ADMIN, "PUT", `/v1/agents/${id}`, { org_id: ORG, name: id });
  expect(res.status, res.text).toBe(200);
  if (paired) await seedPairing(id, plugin);
  return { runner: { id, org: ORG, kind: "agent", pairing: { plugin_agent: plugin, capability: CAPABILITY } }, bare: { id, org: ORG, kind: "agent" }, plugin };
}

const report = (who: Who, body: unknown) => api(who, "PUT", "/v1/inbox/configured-model", body);
const getAgent = (who: Who, agent: string) => api(who, "GET", `/v1/agents/${agent}`);
const stored = (agent: string) =>
  runInDurableObject(principal(agent), (_: any, state: any) => {
    const sql = state.storage.sql;
    const has = (t: string) => sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", t).toArray().length > 0;
    return {
      rows: has("agent_configured_model") ? sql.exec("SELECT * FROM agent_configured_model").toArray() : [],
      events: has("agent_event") ? sql.exec("SELECT type, actor_id, reason FROM agent_event WHERE type = 'agent.configured_model_set' ORDER BY seq").toArray() : [],
    };
  }) as Promise<{ rows: any[]; events: any[] }>;
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("reporting through the agent's own Runner pairing", () => {
  it("is Not reported (null) until the Runner reports", async () => {
    const { runner } = await newAgent();
    expect((await getAgent(runner, runner.id)).body.configured_model).toBeNull();
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toBeNull();
  });

  it("stores the report, labelled runner with the server's times, for the agent and its organization's admins, and records an ID-only event", async () => {
    const { runner } = await newAgent();
    const set = await report(runner, REPORT);
    expect(set.status, set.text).toBe(200);
    expect(set.body.configured_model).toMatchObject({ ...REPORT, version: null, source: "runner" });
    expect(set.body.configured_model.reported_at).toBe(set.body.configured_model.changed_at);
    expect(Object.keys(set.body.configured_model).sort()).toEqual(["changed_at", "model", "provider", "reported_at", "source", "version"]);
    expect((await getAgent(runner, runner.id)).body.configured_model).toEqual(set.body.configured_model);
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toEqual(set.body.configured_model);
    const { events } = await stored(runner.id);
    expect(events).toEqual([{ type: "agent.configured_model_set", actor_id: runner.id, reason: "agent.reported" }]);
    // The event holds IDs and codes only, never the values.
    expect(JSON.stringify(events)).not.toContain(REPORT.model);
    expect(JSON.stringify(events)).not.toContain(REPORT.provider);
  });

  it("takes a version, and a report that differs is a change", async () => {
    const { runner } = await newAgent();
    await report(runner, REPORT);
    const versioned = await report(runner, { ...REPORT, version: "2026-11-01" });
    expect(versioned.body.configured_model).toMatchObject({ ...REPORT, version: "2026-11-01" });
    const other = await report(runner, { provider: "openai", model: "gpt-6-luna" });
    expect(other.body.configured_model).toMatchObject({ provider: "openai", model: "gpt-6-luna", version: null });
    expect((await stored(runner.id)).events).toHaveLength(3);
  });

  it("is safe to retry: the same report again changes nothing within a minute and records no event", async () => {
    const { runner } = await newAgent();
    const first = await report(runner, REPORT);
    const again = await report(runner, { model: REPORT.model, provider: REPORT.provider });
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect((await stored(runner.id)).events).toHaveLength(1);
    expect((await stored(runner.id)).rows).toHaveLength(1);
  });

  it("clears the record on an empty report, with an event, so Not reported comes back", async () => {
    const { runner } = await newAgent();
    await report(runner, REPORT);
    const cleared = await report(runner, {});
    expect([cleared.status, cleared.body.configured_model]).toEqual([200, null]);
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toBeNull();
    const { rows, events } = await stored(runner.id);
    expect(rows).toEqual([]);
    expect(events.map((e) => e.reason)).toEqual(["agent.reported", "agent.cleared"]);
  });

  it("records at most 6 change events an hour; past that the record still changes, with no event (review low of PR 1283)", async () => {
    const { runner } = await newAgent();
    const OTHER = { provider: "openai", model: "gpt-6-luna" };
    for (let i = 0; i < 9; i++) expect((await report(runner, i % 2 === 0 ? REPORT : OTHER)).status).toBe(200);
    // The ninth report (REPORT) still took: the record is what was last reported.
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toMatchObject({ ...REPORT, version: null });
    expect((await stored(runner.id)).events).toHaveLength(6);
    // Events older than the hour no longer count.
    await runInDurableObject(principal(runner.id), (_: any, state: any) => {
      state.storage.sql.exec("UPDATE agent_event SET created_at = created_at - 3600001 WHERE type = 'agent.configured_model_set'");
    });
    expect((await report(runner, OTHER)).status).toBe(200);
    expect((await stored(runner.id)).events).toHaveLength(7);
  });
});

describe("who may report", () => {
  it("refuses the same agent through MCP or A2A (no claim) with not_allowed before the body is read", async () => {
    const { runner, bare } = await newAgent();
    for (const body of [REPORT, "not json", { provider: "other" }]) expect(refused(await report(bare, body))).toEqual([403, "not_allowed"]);
    expect((await stored(runner.id)).rows).toEqual([]);
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toBeNull();
  });

  it("refuses a claim for another capability, a plugin agent the pairing never linked, and an agent with no pairing", async () => {
    const { runner, plugin } = await newAgent();
    const otherCapability = { ...runner, pairing: { plugin_agent: plugin, capability: "attach_work_log" } };
    const otherClient = { ...runner, pairing: { plugin_agent: "cfm_someone_else", capability: CAPABILITY } };
    for (const who of [otherCapability, otherClient]) expect(refused(await report(who, REPORT))).toEqual([403, "not_allowed"]);
    const unpaired = await newAgent(false);
    expect(refused(await report(unpaired.runner, REPORT))).toEqual([403, "not_allowed"]);
    // Another agent naming this agent's plugin agent reports only to its own Principal, whose pairing links nothing.
    const forged = { ...unpaired.runner, pairing: { plugin_agent: plugin, capability: CAPABILITY } };
    expect(refused(await report(forged, REPORT))).toEqual([403, "not_allowed"]);
    expect((await stored(runner.id)).rows).toEqual([]);
    expect((await stored(unpaired.runner.id)).rows).toEqual([]);
  });

  it("refuses a pairing that isn't activated now", async () => {
    const { runner } = await newAgent();
    await runInDurableObject(principal(runner.id), (_: any, state: any) => state.storage.sql.exec("UPDATE pairing_session SET status = 'redeemed'"));
    expect(refused(await report(runner, REPORT))).toEqual([403, "not_allowed"]);
  });

  it("is never a person's: even its organization's admin gets not_found", async () => {
    const { runner } = await newAgent();
    expect(refused(await report(ADMIN, REPORT))).toEqual([404, "not_found"]);
    expect((await api(ADMIN, "PUT", `/v1/agents/${runner.id}/configured-model`, REPORT)).status).toBe(404);
    expect((await stored(runner.id)).rows).toEqual([]);
  });
});

describe("what a report may hold", () => {
  it("refuses an unknown provider, a bad or over-long value, a part without what it needs, a null and any other field", async () => {
    const { runner } = await newAgent();
    await report(runner, REPORT);
    const bodies: unknown[] = [
      { provider: "other", model: "m" },
      { provider: "Anthropic", model: "m" },
      { provider: "anthropic", model: "two words" },
      { provider: "anthropic", model: "slash/model" },
      { provider: "anthropic", model: "zero​width" },
      { provider: "anthropic", model: "m".repeat(101) },
      { provider: "anthropic", model: "" },
      { provider: "anthropic", model: "m", version: "v".repeat(33) },
      { provider: "anthropic", model: "m", version: "a:b" },
      { model: "claude-haiku-5-5" },
      { provider: "anthropic" },
      { version: "1" },
      { provider: "anthropic", model: null },
      { provider: "anthropic", model: 7 },
      { ...REPORT, api_key: "x" },
      { ...REPORT, source: "person" },
      [],
      "not json",
    ];
    for (const body of bodies) {
      const res = await report(runner, body);
      expect([JSON.stringify(body), res.status, res.code]).toEqual([JSON.stringify(body), 400, "invalid_argument"]);
    }
    // The longest values pass.
    expect((await report(runner, { provider: "openai", model: "m".repeat(100), version: "v".repeat(32) })).status).toBe(200);
    expect((await stored(runner.id)).events).toHaveLength(2);
  });

  it("refuses a secret's shape with configured_model_secret, keeps nothing of it and leaves the record as it was", async () => {
    const { runner } = await newAgent();
    await report(runner, REPORT);
    for (const body of [{ provider: "anthropic", model: "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv" }, { ...REPORT, version: "AKIAIOSFODNN7EXAMPLE" }]) {
      expect(refused(await report(runner, body))).toEqual([422, "configured_model_secret"]);
    }
    const { rows, events } = await stored(runner.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ provider: "anthropic", model: REPORT.model, version: null, source: "runner" });
    expect(events).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("sk-ant");
  });
});

describe("who reads it", () => {
  it("is getAgent's readers only: a member who isn't an admin, the owner who linked it, and another organization's admin read nothing", async () => {
    const { runner } = await newAgent();
    await report(runner, REPORT);
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toMatchObject(REPORT);
    expect(refused(await getAgent(MEMBER, runner.id))).toEqual([404, "agent_not_found"]);
    expect(refused(await getAgent(OTHER_ADMIN, runner.id))).toEqual([404, "agent_not_found"]);
    const owner: Who = { ...MEMBER, id: "per_cfm_owner", agentLink: { agent: runner.id, since: 2 } };
    const read = await getAgent(owner, runner.id);
    expect(refused(read)).toEqual([404, "agent_not_found"]);
    expect(read.text).not.toContain(REPORT.model);
    // Another agent of the same organization.
    const other = await newAgent();
    expect(refused(await getAgent(other.runner, runner.id))).toEqual([404, "agent_not_found"]);
  });

  it("grants nothing: the agent's identity is otherwise unchanged", async () => {
    const { runner } = await newAgent();
    const steady = ({ last_seen_at, presence, configured_model, ...rest }: any) => rest;
    const before = (await getAgent(ADMIN, runner.id)).body;
    await report(runner, REPORT);
    const after = (await getAgent(ADMIN, runner.id)).body;
    expect(steady(after)).toEqual(steady(before));
  });
});

describe("disconnecting", () => {
  it("clears the record, refuses the old credential, and a reconnect is Not reported until its Runner reports again", async () => {
    const { runner } = await newAgent();
    await report(runner, REPORT);
    expect((await api(ADMIN, "POST", `/v1/agents/${runner.id}/disconnect`)).status).toBe(200);
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toBeNull();
    expect((await stored(runner.id)).rows).toEqual([]);
    expect((await report(runner, REPORT)).status).not.toBe(200);
    const back = await api(ADMIN, "POST", `/v1/agents/${runner.id}/reconnect`);
    expect(back.status, back.text).toBe(200);
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toBeNull();
    const fresh = { ...runner, gen: back.body.generation };
    expect((await report(fresh, REPORT)).body.configured_model).toMatchObject(REPORT);
  });

  it("never shows a record from an earlier connection generation, even if one were left behind", async () => {
    const { runner } = await newAgent();
    await report(runner, REPORT);
    await runInDurableObject(principal(runner.id), (_: any, state: any) => state.storage.sql.exec("UPDATE agent_configured_model SET generation = generation - 1"));
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toBeNull();
    // The same values again are a change: the hidden record is no prior.
    const again = await report(runner, REPORT);
    expect(again.body.configured_model).toMatchObject(REPORT);
    expect((await stored(runner.id)).events).toHaveLength(2);
  });
});

describe("an unreadable stored row (review L-2, ruling 119)", () => {
  /** Leaves a row only a broken write could: the table remade without its CHECKs, holding a provider outside the set. */
  const corrupt = (agent: string) =>
    runInDurableObject(principal(agent), (_: any, state: any) => {
      const sql = state.storage.sql;
      sql.exec("DROP TABLE IF EXISTS agent_configured_model");
      sql.exec(`CREATE TABLE agent_configured_model (id INTEGER PRIMARY KEY, provider TEXT, model TEXT, version TEXT, source TEXT,
        generation INTEGER, reported_at INTEGER, changed_at INTEGER)`);
      sql.exec("INSERT INTO agent_configured_model VALUES (1, 'other', 'm', NULL, 'runner', 1, 1, 1)");
    });

  it("never fails getAgent or the agent's own get_identity: the field is left out, never null, and the rest answers", async () => {
    const { runner } = await newAgent();
    await report(runner, REPORT);
    const before = (await getAgent(ADMIN, runner.id)).body;
    await corrupt(runner.id);
    const read = await getAgent(ADMIN, runner.id);
    expect(read.status, read.text).toBe(200);
    // Left out, which the web shows as Couldn't load; null would claim Not reported.
    expect(Object.hasOwn(read.body, "configured_model")).toBe(false);
    const { configured_model, last_seen_at, presence, ...rest } = before;
    const { last_seen_at: _l, presence: _p, ...after } = read.body;
    expect(after).toEqual(rest);
    // Runner's start reads get_identity (GET /v1/me) and needs its id and org_id: it still opens.
    const me = await api(runner, "GET", "/v1/me");
    expect([me.status, me.body?.id, me.body?.org_id, me.body?.paired], me.text).toEqual([200, runner.id, ORG, true]);
    expect(Object.hasOwn(me.body, "configured_model")).toBe(false);
    expect((await getAgent(runner, runner.id)).status).toBe(200);
  });

  it("is no prior to a report: the agent's Runner replaces it, or clears it with an empty report", async () => {
    const { runner } = await newAgent();
    await corrupt(runner.id);
    const set = await report(runner, REPORT);
    expect(set.status, set.text).toBe(200);
    expect(set.body.configured_model).toMatchObject({ ...REPORT, version: null, source: "runner" });
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toMatchObject(REPORT);
    expect((await stored(runner.id)).events.map((e) => e.reason)).toEqual(["agent.reported"]);
    await corrupt(runner.id);
    const cleared = await report(runner, {});
    expect([cleared.status, cleared.body?.configured_model], cleared.text).toEqual([200, null]);
    expect((await stored(runner.id)).rows).toEqual([]);
    expect((await getAgent(ADMIN, runner.id)).body.configured_model).toBeNull();
  });
});
