// Runner rules (issue 1046, RUNNER-POLICY.md; ruling 89), the server slice: the two tools are listed and run only for a
// Runner pairing that holds them, only while RUNNER_ROOM_RULES is exactly "true", which is unset everywhere; never to MCP,
// A2A or any other Agent Auth client. A confirmation carries the pairing's plugin agent and capability to the API, which
// takes it only through the agent's own activated pairing (gate (1)). Driven through the gateway's own handler against the
// real API.
import { generateKeypair, signAgentJWT, signHostJWT } from "@auth/agent";
import { env } from "cloudflare:test";
import { decodeJwt } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { pair, type PairingDeps } from "../../runner/src/core/pairing";
import { MemoryStateStore } from "../../runner/src/core/state";
import { MemorySecretStore, RunnerStorage } from "../../runner/src/core/storage";
import { A2A_CAPABILITIES } from "../src/a2a/lifecycle";
import { mintAssertion } from "../src/assertion";
import { CAPABILITIES, capabilitiesFor, inputSchema, toApiCall } from "../src/capabilities";
import { RUNNER_RULES_CAPABILITIES, RUNNER_SITE_CAPABILITIES, runnerRulesSwitchedOn, siteRequestsSwitchedOn } from "../src/capabilities/runner-rules";
import worker, { type Env, withoutSiteRequests } from "../src/index";
import { agentAuthCapabilities, executableFor, RUNNER_CAPABILITIES } from "../src/pairing";

const BASE = "https://gateway.test";
const NAMES = ["get_runner_rules", "confirm_runner_rules"];
const tool = (name: string) => CAPABILITIES.find((c) => c.name === name)!;
const e = env as unknown as Env & { API_DB: D1Database; TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; TEST_WRANGLER: string };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

/** Its own client address, so the pairings here count against their own redeem limit, not the rest of the suite's. */
const fromOwnAddress = (request: Request) => {
  const own = new Request(request);
  own.headers.set("cf-connecting-ip", "203.0.113.146");
  return own;
};

/** The gateway with RUNNER_ROOM_RULES on or off (unset), and RUNNER_SITE_REQUESTS likewise (off unless asked). */
const gateway = (on: boolean, sites = false) => {
  const environment = { ...e, RUNNER_ROOM_RULES: on ? "true" : undefined, RUNNER_SITE_REQUESTS: sites ? "true" : undefined } as Env;
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => worker.fetch(fromOwnAddress(new Request(input instanceof Request ? input : String(input), init)), environment as never, ctx)) as typeof globalThis.fetch;
  const call = (path: string, init: RequestInit = {}) => fetch(BASE + path, { redirect: "manual", ...init });
  return { environment, fetch, call };
};

type Person = { cookie: string; id: string; org: string };
async function signUp(g: ReturnType<typeof gateway>): Promise<Person> {
  const res = await g.call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `${unique("rrl")}@example.test`, password: "local-test-password-123", name: "Runner owner" }) });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const me = await dash(g, { cookie } as Person, "GET", "/v1/me");
  return { cookie, id: me.body.id, org: me.body.org_id };
}
async function dash(g: ReturnType<typeof gateway>, who: Person, method: string, path: string, body?: unknown) {
  const key: Record<string, string> = (method === "POST" || method === "PUT") && path.startsWith("/v1/") ? { "idempotency-key": crypto.randomUUID() } : {};
  const res = await g.call(`/api${path}`, { method, headers: { cookie: who.cookie, origin: BASE, "content-type": "application/json", ...key }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

/** A Runner pairing made from the machine through `g`, confirmed by its person. */
async function runnerPairing(g: ReturnType<typeof gateway>, person: Person) {
  const started = await dash(g, person, "POST", "/pairing", { name: "Laptop runner" });
  expect(started.status, started.text).toBe(200);
  const agent = started.body.agent_id as string;
  const state = new MemoryStateStore();
  const secrets = new MemorySecretStore();
  let confirmed = false;
  const deps: PairingDeps = {
    origin: BASE,
    fetch: g.fetch,
    secrets,
    state,
    clock: {
      now: () => Date.now(),
      idle: async () => {
        if (confirmed) return;
        const session = await dash(g, person, "GET", `/pairing/${agent}`);
        if (!session.body.runner_ready) return;
        expect((await dash(g, person, "POST", `/pairing/${agent}/activate`, { key_thumbprint: session.body.key_thumbprint })).status).toBe(200);
        confirmed = true;
      },
    },
    log: () => undefined,
    consent: async () => true,
    notify: () => undefined,
  };
  expect((await pair(deps, { agentId: agent, code: started.body.code })).outcome).toBe("connected");
  const record = await state.load();
  const stored = (await new RunnerStorage(secrets).getAgentConnection(record.plugin_agent_id as string))!;
  return { agent, plugin: record.plugin_agent_id as string, host: record.plugin_host_id as string, stored };
}

const grants = async (plugin: string) =>
  (await e.DB.prepare(`SELECT capability FROM agentCapabilityGrant WHERE agentId = ? AND status = 'active'`).bind(plugin).all<{ capability: string }>()).results.map((r) => r.capability);
/** Grants written here, active, as a Runner that asks for the tools will hold them; Runner's own slice asks for them. */
async function grant(plugin: string, names: string[]) {
  const now = new Date().toISOString();
  for (const name of names) await e.DB.prepare(`INSERT INTO agentCapabilityGrant (id, agentId, capability, createdAt, updatedAt, status) VALUES (?, ?, ?, ?, ?, 'active')`).bind(crypto.randomUUID(), plugin, name, now, now).run();
}

/** An Agent Auth client of its own, not a Runner pairing: a dynamic host, claimed by its person. */
async function otherClient(g: ReturnType<typeof gateway>, person: Person, capabilities: string[]) {
  const host = await generateKeypair();
  const keypair = await generateKeypair();
  const jwt = await signHostJWT({ hostKeypair: host, audience: BASE, agentPublicKey: keypair.publicKey, hostName: unique("other") } as never);
  const res = await g.call("/api/auth/agent/register", { method: "POST", headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${jwt}` }, body: JSON.stringify({ name: "agent", mode: "delegated", capabilities, preferred_method: "device_authorization" }) });
  const registered = await res.json<any>();
  return { res, registered, keypair, plugin: registered.agent_id as string };
}

/** What `/capability/list` and `/capability/describe` show this plugin agent, and what `execute` answers it. */
async function asAgent(g: ReturnType<typeof gateway>, keypair: any, plugin: string) {
  const token = async (capabilities: string[] = ["get_identity"]) => signAgentJWT({ agentKeypair: keypair, agentId: plugin, audience: BASE, capabilities });
  const listed = async () => {
    const res = await g.call(`/api/auth/capability/list?limit=500`, { headers: { authorization: `Bearer ${await token()}` } });
    expect(res.status).toBe(200);
    return ((await res.json<any>()).capabilities as { name: string }[]).map((c) => c.name);
  };
  const described = async (name: string) => (await g.call(`/api/auth/capability/describe?name=${name}`, { headers: { authorization: `Bearer ${await token()}` } })).status;
  const execute = async (capability: string, args: unknown) => {
    const res = await g.call("/api/auth/capability/execute", { method: "POST", headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${await token([capability])}` }, body: JSON.stringify({ capability, arguments: args }) });
    const parsed = await res.json<any>().catch(() => null);
    return { status: res.status, code: parsed?.code ?? parsed?.message, data: parsed?.data };
  };
  return { listed, described, execute };
}

/** A room with the agent taking part, and rules at revision 1. */
async function roomWithRules(g: ReturnType<typeof gateway>, person: Person, agent: string) {
  const room = (await dash(g, person, "POST", "/v1/workspaces", { name: "Rules room" })).body.id as string;
  const version = (await dash(g, person, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  expect((await dash(g, person, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent, kind: "agent", org_id: person.org, role: "member", policy_version: version })).status).toBe(200);
  const now = (await dash(g, person, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  const set = await dash(g, person, "PUT", `/v1/workspaces/${room}/runner-rules`, { policy_version: now, require_attended: true });
  expect([set.status, set.body?.revision], set.text).toEqual([200, 1]);
  return room;
}

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("the Runner rules tools' listing", () => {
  it("are in CAPABILITIES on the room's own routes, and never in capabilitiesFor, which MCP and A2A read", () => {
    expect([...RUNNER_RULES_CAPABILITIES].sort()).toEqual([...NAMES].sort());
    expect(tool("get_runner_rules")).toMatchObject({ kind: "query", method: "GET", path: "/v1/workspaces/{workspace_id}/runner-rules" });
    expect(tool("confirm_runner_rules")).toMatchObject({ kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/runner-rules/confirmations" });
    for (const name of NAMES) expect(tool(name).description, name).toMatch(/only ever narrow/);
    for (const environment of [{}, { MANAGED_REPOSITORIES: "true" }, { RUNNER_ROOM_RULES: "true" }, { RUNNER_REFERENCES: "true", RUNNER_ROOM_RULES: "true" }]) {
      for (const options of [{}, { releases: true, appEnv: true, appServices: true, design: true }]) {
        for (const name of NAMES) expect(capabilitiesFor(environment, options).map((c) => c.name)).not.toContain(name);
      }
    }
    for (const name of NAMES) expect(A2A_CAPABILITIES as readonly string[], name).not.toContain(name);
  });

  it("are appended to Runner's pairing list, and the plugin's list names them only while the switch is exactly \"true\"", () => {
    expect(RUNNER_CAPABILITIES.slice(-5, -3)).toEqual(NAMES);
    expect(agentAuthCapabilities({ RUNNER_ROOM_RULES: "true" }, {}, NAMES).map((c) => c.name).slice(-2).sort()).toEqual([...NAMES].sort());
    expect(agentAuthCapabilities({ RUNNER_ROOM_RULES: "true" }, {}, ["get_runner_rules"]).map((c) => c.name).slice(-1)).toEqual(["get_runner_rules"]);
    expect(agentAuthCapabilities({ RUNNER_ROOM_RULES: "true" }).map((c) => c.name)).toEqual(capabilitiesFor({}).map((c) => c.name));
    // RUNNER_REFERENCES doesn't switch these on, nor this switch the reference reads.
    for (const name of NAMES) expect(agentAuthCapabilities({ RUNNER_REFERENCES: "true" }, {}, NAMES).map((c) => c.name)).not.toContain(name);
    expect(agentAuthCapabilities({ RUNNER_ROOM_RULES: "true" }, {}, ["read_task_reference"]).map((c) => c.name)).not.toContain("read_task_reference");
    for (const value of [undefined, "", "1", "TRUE", "yes", " true"]) {
      expect(runnerRulesSwitchedOn({ RUNNER_ROOM_RULES: value })).toBe(false);
      for (const name of NAMES) expect(agentAuthCapabilities({ RUNNER_ROOM_RULES: value }, {}, NAMES).map((c) => c.name)).not.toContain(name);
    }
  });

  it("is exactly \"true\" for staging, and unset at the top level and in every other environment", () => {
    // Ruling 113 (issue 1046): on for staging once the whole feature's security review came back clean with lows.
    // Production needs its own yes. This reads the file: a variable set by hand wouldn't show here.
    const config = JSON.parse(e.TEST_WRANGLER.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.vars?.RUNNER_ROOM_RULES).toBeUndefined();
    expect(Object.keys(config.env ?? {})).toContain("staging");
    for (const [name, environment] of Object.entries<any>(config.env ?? {})) expect(environment.vars?.RUNNER_ROOM_RULES, name).toBe(name === "staging" ? "true" : undefined);
    expect(e.TEST_WRANGLER.match(/"RUNNER_ROOM_RULES"\s*:/g)).toHaveLength(1);
    expect(e.RUNNER_ROOM_RULES).toBeUndefined();
  });

  it("send a confirmation's summary flat in the body, never a site's name", () => {
    const call = toApiCall(tool("confirm_runner_rules"), { workspace_id: "ws_1", idempotency_key: "k1", revision: 3, outcome: "applied", attended: true, shell: false, outputs_held: true, run_limit_minutes: 15, allowed_sites: 2, sites: ["github.com"] });
    expect(call).toMatchObject({ method: "POST", path: "/v1/workspaces/ws_1/runner-rules/confirmations", idempotencyKey: "k1" });
    expect(JSON.parse(call.body ?? "{}")).toEqual({ revision: 3, outcome: "applied", attended: true, shell: false, outputs_held: true, run_limit_minutes: 15, allowed_sites: 2 });
  });

  it("send the confirmed repository as its ID alone, or null, and refuse a name beside it (ruling 103)", () => {
    const body = (args: Record<string, unknown>) => JSON.parse(toApiCall(tool("confirm_runner_rules"), { workspace_id: "ws_1", idempotency_key: "k1", revision: 3, outcome: "applied", ...args }).body ?? "{}");
    expect(body({ repository: { provider_repo_id: 42 } })).toEqual({ revision: 3, outcome: "applied", repository: { provider_repo_id: 42 } });
    expect(body({ repository: null })).toEqual({ revision: 3, outcome: "applied", repository: null });
    const schema = inputSchema(tool("confirm_runner_rules"));
    const base = { workspace_id: "ws_1", idempotency_key: "k1", revision: 3, outcome: "applied" };
    expect(schema.safeParse({ ...base, repository: { provider_repo_id: 42 } }).success).toBe(true);
    expect(schema.safeParse({ ...base, repository: null }).success).toBe(true);
    expect(schema.safeParse({ ...base, repository: { provider_repo_id: 42, full_name: "o/r" } }).success).toBe(false);
    expect(schema.safeParse({ ...base, repository: "https://github.com/o/r" }).success).toBe(false);
  });

  it("carry the pairing's plugin agent and capability in the API's assertion only when set, for an agent", async () => {
    const jwk = e.ASSERTION_SIGNING_JWK;
    const plain = decodeJwt(await mintAssertion({ kind: "agent", id: "agt_1", org: "org_1", generation: 1 }, jwk));
    expect(plain).not.toHaveProperty("runner_pairing");
    const paired = decodeJwt(await mintAssertion({ kind: "agent", id: "agt_1", org: "org_1", generation: 1, runnerPairing: { plugin_agent: "pa_1", capability: "confirm_runner_rules" } }, jwk));
    expect(paired.runner_pairing).toEqual({ plugin_agent: "pa_1", capability: "confirm_runner_rules" });
  });
});

describe("with RUNNER_ROOM_RULES off", () => {
  it("nothing lists or runs them, a Runner pairing holding them included", async () => {
    const off = gateway(false);
    const person = await signUp(off);
    const runner = await runnerPairing(off, person);
    const host = await e.DB.prepare(`SELECT defaultCapabilities FROM agentHost WHERE id = ?`).bind(runner.host).first<{ defaultCapabilities: string }>();
    for (const name of NAMES) expect(JSON.parse(host!.defaultCapabilities)).not.toContain(name);
    await grant(runner.plugin, NAMES);
    const as = await asAgent(off, runner.stored.agentKeypair, runner.plugin);
    const listed = await as.listed();
    expect(listed).toContain("get_task");
    for (const name of NAMES) {
      expect(listed).not.toContain(name);
      expect(await as.described(name)).toBe(404);
    }
    // The rules are set through a gateway with the switch on: off, people's routes answer 404 too (below).
    const room = await roomWithRules(gateway(true), person, runner.agent);
    for (const name of NAMES) {
      const r = await as.execute(name, { workspace_id: room, revision: 1, outcome: "applied", idempotency_key: crypto.randomUUID() });
      expect([name, r.status, r.data]).toEqual([name, 404, undefined]);
    }
    expect(await executableFor(off.environment, runner.plugin, "confirm_runner_rules", {}, NAMES)).toBeUndefined();
  });

  it("people's routes answer 404 not_found before the API, so the web says they aren't available here yet", async () => {
    const off = gateway(false);
    const person = await signUp(off);
    const room = (await dash(off, person, "POST", "/v1/workspaces", { name: "Rules room" })).body.id as string;
    const version = (await dash(off, person, "GET", `/v1/workspaces/${room}`)).body.policy_version;
    const asked = [
      ["GET", `/v1/workspaces/${room}/runner-rules`, undefined],
      ["PUT", `/v1/workspaces/${room}/runner-rules`, { policy_version: version, require_attended: true }],
      ["GET", `/v1/workspaces/${room}/runner-rules/status`, undefined],
      ["GET", `/v1/workspaces/${room}/runner-rules/status/agt_none`, undefined],
      ["GET", "/v1/me/runner-rules/attention", undefined],
    ] as const;
    for (const [method, path, body] of asked) {
      const r = await dash(off, person, method, path, body);
      expect([method, path, r.status, r.body?.error?.code]).toEqual([method, path, 404, "not_found"]);
    }
    // Nothing was set: the same read through a gateway with the switch on answers revision 0.
    const on = await dash(gateway(true), person, "GET", `/v1/workspaces/${room}/runner-rules`);
    expect([on.status, on.body?.revision]).toEqual([200, 0]);
    // Today's read across rooms reaches the API with the switch on, and lists nothing for a room without rules.
    const attention = await dash(gateway(true), person, "GET", "/v1/me/runner-rules/attention");
    expect([attention.status, attention.body?.agents, attention.body?.incomplete]).toEqual([200, [], false]);
  });
});

describe("with RUNNER_ROOM_RULES on", () => {
  it("a Runner pairing that holds them reads the rules and confirms a revision for itself", async () => {
    const on = gateway(true);
    const person = await signUp(on);
    const runner = await runnerPairing(on, person);
    // The pairing's host has them as defaults while the switch is on.
    const host = await e.DB.prepare(`SELECT defaultCapabilities FROM agentHost WHERE id = ?`).bind(runner.host).first<{ defaultCapabilities: string }>();
    for (const name of NAMES) expect(JSON.parse(host!.defaultCapabilities)).toContain(name);
    await grant(runner.plugin, NAMES);
    for (const name of NAMES) expect(await grants(runner.plugin)).toContain(name);
    const as = await asAgent(on, runner.stored.agentKeypair, runner.plugin);
    const listed = await as.listed();
    for (const name of NAMES) {
      expect(listed).toContain(name);
      expect(await as.described(name)).toBe(200);
    }
    const room = await roomWithRules(on, person, runner.agent);
    const read = await as.execute("get_runner_rules", { workspace_id: room });
    expect([read.status, read.data?.revision, read.data?.rules?.require_attended]).toEqual([200, 1, true]);
    const confirmed = await as.execute("confirm_runner_rules", { workspace_id: room, revision: 1, outcome: "applied", idempotency_key: crypto.randomUUID() });
    expect([confirmed.status, confirmed.data?.status, confirmed.data?.confirmed_revision]).toEqual([200, "applied", 1]);
    expect(confirmed.data).not.toHaveProperty("confirmed_repository_id");
    const status = await dash(on, person, "GET", `/v1/workspaces/${room}/runner-rules/status`);
    expect(status.body.agents).toEqual([expect.objectContaining({ agent_id: runner.agent, status: "applied" })]);
    // Ruling 103: the same revision applied again carries the repository its machine confirmed; only the controller reads it.
    const again = await as.execute("confirm_runner_rules", { workspace_id: room, revision: 1, outcome: "applied", repository: { provider_repo_id: 4242 }, idempotency_key: crypto.randomUUID() });
    expect([again.status, again.data?.status]).toEqual([200, "applied"]);
    const one = await dash(on, person, "GET", `/v1/workspaces/${room}/runner-rules/status/${runner.agent}`);
    expect([one.status, one.body?.confirmed_repository_id]).toEqual([200, 4242]);
    const listedAgain = await dash(on, person, "GET", `/v1/workspaces/${room}/runner-rules/status`);
    expect(listedAgain.body.agents[0]).not.toHaveProperty("confirmed_repository_id");
  });

  // RP-17 extended (ruling 105): `accept_task` from a pairing holding `get_runner_rules` carries the claim, and the API holds
  // the accept until the agent applies the current revision, even before its first confirmation in the room.
  it("holds a pairing holding get_runner_rules at accept until it confirms, even never having confirmed there", async () => {
    const on = gateway(true);
    const person = await signUp(on);
    const runner = await runnerPairing(on, person);
    await grant(runner.plugin, NAMES);
    const as = await asAgent(on, runner.stored.agentKeypair, runner.plugin);
    const room = await roomWithRules(on, person, runner.agent);
    const offer = async () => {
      const task = await dash(on, person, "POST", `/v1/workspaces/${room}/tasks`, { title: "Fix the parser", instructions: "Do it.", assignee: runner.agent });
      expect(task.status, task.text).toBe(200);
      return () => as.execute("accept_task", { workspace_id: room, task_id: task.body.id, version: task.body.version, idempotency_key: crypto.randomUUID() });
    };
    const accept = await offer();
    expect((await accept()).code).toBe("runner_rules_pending");
    expect((await dash(on, person, "GET", `/v1/workspaces/${room}/runner-rules/status`)).body.agents).toEqual([expect.objectContaining({ agent_id: runner.agent, status: "pending" })]);
    const confirmed = await as.execute("confirm_runner_rules", { workspace_id: room, revision: 1, outcome: "applied", idempotency_key: crypto.randomUUID() });
    expect(confirmed.status).toBe(200);
    expect((await accept()).status).toBe(200);
    // A room without rules holds nobody.
    const plain = (await dash(on, person, "POST", "/v1/workspaces", { name: "No rules" })).body.id as string;
    const version = (await dash(on, person, "GET", `/v1/workspaces/${plain}`)).body.policy_version;
    expect((await dash(on, person, "POST", `/v1/workspaces/${plain}/members`, { principal_id: runner.agent, kind: "agent", org_id: person.org, role: "member", policy_version: version })).status).toBe(200);
    const task = await dash(on, person, "POST", `/v1/workspaces/${plain}/tasks`, { title: "Fix the parser", instructions: "Do it.", assignee: runner.agent });
    expect((await as.execute("accept_task", { workspace_id: plain, task_id: task.body.id, version: task.body.version, idempotency_key: crypto.randomUUID() })).status).toBe(200);
  });

  it("doesn't hold a pairing without get_runner_rules, nor any pairing while the switch is off (ruling 105)", async () => {
    const on = gateway(true);
    const person = await signUp(on);
    const runner = await runnerPairing(on, person);
    // Grants written as an older pairing holds them: none of the rules tools.
    await e.DB.prepare(`DELETE FROM agentCapabilityGrant WHERE agentId = ? AND capability IN ('get_runner_rules', 'confirm_runner_rules')`).bind(runner.plugin).run();
    expect(await grants(runner.plugin)).not.toContain("get_runner_rules");
    const as = await asAgent(on, runner.stored.agentKeypair, runner.plugin);
    const room = await roomWithRules(on, person, runner.agent);
    const offered = async () => {
      const task = await dash(on, person, "POST", `/v1/workspaces/${room}/tasks`, { title: "Fix the parser", instructions: "Do it.", assignee: runner.agent });
      expect(task.status, task.text).toBe(200);
      return { workspace_id: room, task_id: task.body.id, version: task.body.version, idempotency_key: crypto.randomUUID() };
    };
    const older = await as.execute("accept_task", await offered());
    expect([older.status, older.code]).toEqual([200, undefined]);
    // Holding it, but through a gateway with the switch off: no claim, so not held.
    await grant(runner.plugin, ["get_runner_rules"]);
    const off = await asAgent(gateway(false), runner.stored.agentKeypair, runner.plugin);
    expect((await off.execute("accept_task", await offered())).status).toBe(200);
    // And with it on, the same pairing is held.
    expect((await as.execute("accept_task", await offered())).code).toBe("runner_rules_pending");
  });

  it("another Agent Auth client can't register the names, never sees them, and can't run them even holding a grant", async () => {
    const on = gateway(true);
    const person = await signUp(on);
    const refused = await otherClient(on, person, ["get_identity", ...NAMES]);
    expect(refused.res.status).toBe(400);
    const other = await otherClient(on, person, ["get_identity", "get_task"]);
    expect(other.res.status).toBe(200);
    const claimed = await on.call("/claim", { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: person.cookie }, body: JSON.stringify({ agent_id: other.plugin, user_code: other.registered.approval?.user_code, org_id: person.org }) });
    const claimedText = await claimed.text();
    expect(claimed.status, claimedText).toBe(200);
    const agent = JSON.parse(claimedText).agent_id as string;
    await grant(other.plugin, NAMES);
    const as = await asAgent(on, other.keypair, other.plugin);
    const listed = await as.listed();
    expect(listed).toContain("get_task");
    for (const name of NAMES) {
      expect(listed).not.toContain(name);
      expect(await as.described(name)).toBe(404);
    }
    const room = await roomWithRules(on, person, agent);
    for (const name of NAMES) {
      const r = await as.execute(name, { workspace_id: room, revision: 1, outcome: "applied", idempotency_key: crypto.randomUUID() });
      expect([name, r.status, r.data]).toEqual([name, 404, undefined]);
    }
    // Were the list ever to name them for it, running one still needs a Runner pairing's host.
    expect(await executableFor(on.environment, other.plugin, "confirm_runner_rules", {}, NAMES)).toBeUndefined();
  });
});

// Site requests (issue 1046, RUNNER-POLICY.md section 12; ruling 101), the server slice: Runner's `request_runner_site` is
// listed and run only for a Runner pairing that holds it, only while RUNNER_SITE_REQUESTS is exactly "true", which is unset
// everywhere; people's decline route answers 404 and Today's attention read carries no site requests while it's off.
const SITE = "request_runner_site";
const CLOSE = "close_runner_site_request";
const HOST = "registry.npmjs.org";

/** A room with the agent taking part and a task it has accepted. */
async function roomWithAcceptedTask(g: ReturnType<typeof gateway>, person: Person, agent: string, as: Awaited<ReturnType<typeof asAgent>>) {
  const room = (await dash(g, person, "POST", "/v1/workspaces", { name: "Sites room" })).body.id as string;
  const version = (await dash(g, person, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  expect((await dash(g, person, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent, kind: "agent", org_id: person.org, role: "member", policy_version: version })).status).toBe(200);
  const task = await dash(g, person, "POST", `/v1/workspaces/${room}/tasks`, { title: "Install the parser", instructions: "Do it.", assignee: agent });
  expect(task.status, task.text).toBe(200);
  const accepted = await as.execute("accept_task", { workspace_id: room, task_id: task.body.id, version: task.body.version, idempotency_key: crypto.randomUUID() });
  expect(accepted.status).toBe(200);
  return { room, task: task.body.id as string };
}
const siteArgs = (room: string, task: string) => ({ workspace_id: room, task_id: task, run_id: crypto.randomUUID(), host: HOST, room_lists: "no_limit", idempotency_key: crypto.randomUUID() });

describe("the site request tool's listing", () => {
  it("is in CAPABILITIES on the room's own route, never in capabilitiesFor or A2A, and appended last to Runner's pairing list", () => {
    expect([...RUNNER_SITE_CAPABILITIES]).toEqual([SITE, CLOSE]);
    expect(tool(SITE)).toMatchObject({ kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/runner-site-requests" });
    expect(tool(SITE).description).toMatch(/no Allow/);
    expect(tool(CLOSE)).toMatchObject({ kind: "command", method: "POST", path: "/v1/workspaces/{workspace_id}/runner-site-requests/{request_id}/close" });
    expect(tool(CLOSE).description).toMatch(/no Allow/);
    for (const environment of [{ MANAGED_REPOSITORIES: "true" }, { MANAGED_REPOSITORIES: "true", RUNNER_SITE_REQUESTS: "true" }, { RUNNER_ROOM_RULES: "true", RUNNER_SITE_REQUESTS: "true", RUNNER_REFERENCES: "true" }] as { MANAGED_REPOSITORIES?: string }[]) {
      for (const name of [SITE, CLOSE]) expect(capabilitiesFor(environment, { releases: true, appEnv: true, appServices: true, design: true }).map((c) => c.name)).not.toContain(name);
    }
    for (const name of [SITE, CLOSE]) expect(A2A_CAPABILITIES as readonly string[]).not.toContain(name);
    expect(RUNNER_CAPABILITIES.slice(-3, -1)).toEqual([SITE, CLOSE]);
    expect(agentAuthCapabilities({ RUNNER_SITE_REQUESTS: "true" }, {}, [SITE, CLOSE]).map((c) => c.name).slice(-2)).toEqual([SITE, CLOSE]);
    expect(agentAuthCapabilities({ RUNNER_SITE_REQUESTS: "true" }).map((c) => c.name)).toEqual(capabilitiesFor({}).map((c) => c.name));
    // RUNNER_ROOM_RULES doesn't switch it on.
    expect(agentAuthCapabilities({ RUNNER_ROOM_RULES: "true" }, {}, [SITE, CLOSE]).map((c) => c.name)).not.toContain(SITE);
    expect(agentAuthCapabilities({ RUNNER_ROOM_RULES: "true" }, {}, [SITE, CLOSE]).map((c) => c.name)).not.toContain(CLOSE);
    for (const value of [undefined, "", "1", "TRUE", "yes", " true"]) {
      expect(siteRequestsSwitchedOn({ RUNNER_SITE_REQUESTS: value })).toBe(false);
      for (const name of [SITE, CLOSE]) expect(agentAuthCapabilities({ RUNNER_SITE_REQUESTS: value }, {}, [SITE, CLOSE]).map((c) => c.name)).not.toContain(name);
    }
  });

  it("sends exactly the request's four fields, and is exactly \"true\" for staging, unset at the top level and in every other environment", () => {
    const call = toApiCall(tool(SITE), { workspace_id: "ws_1", idempotency_key: "k1", task_id: "tsk_1", run_id: "r", host: HOST, room_lists: "listed", reason: "free text" });
    expect(call).toMatchObject({ method: "POST", path: "/v1/workspaces/ws_1/runner-site-requests", idempotencyKey: "k1" });
    expect(JSON.parse(call.body ?? "{}")).toEqual({ task_id: "tsk_1", run_id: "r", host: HOST, room_lists: "listed" });
    const close = toApiCall(tool(CLOSE), { workspace_id: "ws_1", idempotency_key: "k2", request_id: "srq_1", outcome: "added_once", host: HOST });
    expect(close).toMatchObject({ method: "POST", path: "/v1/workspaces/ws_1/runner-site-requests/srq_1/close", idempotencyKey: "k2" });
    expect(JSON.parse(close.body ?? "{}")).toEqual({ outcome: "added_once" });
    const config = JSON.parse(e.TEST_WRANGLER.replace(/^\s*\/\/.*$/gm, ""));
    // Ruling 113 (issue 1046): on for staging alone; production needs its own yes.
    expect(config.vars?.RUNNER_SITE_REQUESTS).toBeUndefined();
    expect(Object.keys(config.env ?? {})).toContain("staging");
    for (const [name, environment] of Object.entries<any>(config.env ?? {})) expect(environment.vars?.RUNNER_SITE_REQUESTS, name).toBe(name === "staging" ? "true" : undefined);
    expect(e.TEST_WRANGLER.match(/"RUNNER_SITE_REQUESTS"\s*:/g)).toHaveLength(1);
    expect((e as Env).RUNNER_SITE_REQUESTS).toBeUndefined();
  });

  it("empties only the attention read's site requests while off", () => {
    expect(withoutSiteRequests({ agents: [1], site_requests: [{ host: HOST }], site_requests_left_out: 7, truncated: false })).toEqual({ agents: [1], site_requests: [], site_requests_left_out: 0, truncated: false });
    for (const other of [null, [], "x", { error: { code: "person_only" } }]) expect(withoutSiteRequests(other)).toEqual(other);
  });

  // PR 1199's review: through the route, the switch off zeroes the count of what's left out as well as the rows, whatever
  // the API answered; on, both pass as the API answered them.
  it("off, Today's attention read through the gateway carries no rows and a count of 0, whatever the API counted", async () => {
    const counted = { workspace_id: "ws_rrl_counted", agent_id: "agt_rrl_counted", request_id: `srq_${"c".repeat(32)}`, task_id: "tsk_rrl_counted", task_title: null, host: HOST, room_lists: "listed", created_at: 1, expires_at: 2 };
    // The real API, with the attention read's answer standing as a room over the cap would leave it.
    const API = {
      fetch: async (request: Request) => {
        const response = await e.API.fetch(request);
        if (new URL(request.url).pathname !== "/v1/me/runner-rules/attention" || !response.ok) return response;
        return Response.json({ ...(await response.json() as object), site_requests: [counted], site_requests_left_out: 7 });
      },
    } as unknown as Fetcher;
    const through = (sites: boolean) => {
      const environment = { ...gateway(true, sites).environment, API } as Env;
      const call = (path: string, init: RequestInit = {}) => worker.fetch(fromOwnAddress(new Request(BASE + path, { redirect: "manual", ...init })), environment as never, ctx);
      return { ...gateway(true, sites), environment, call };
    };
    const person = await signUp(gateway(true, true));
    const on = await dash(through(true), person, "GET", "/v1/me/runner-rules/attention");
    expect([on.status, on.body?.site_requests, on.body?.site_requests_left_out], on.text).toEqual([200, [counted], 7]);
    const off = await dash(through(false), person, "GET", "/v1/me/runner-rules/attention");
    expect([off.status, off.body?.site_requests, off.body?.site_requests_left_out, off.body?.agents], off.text).toEqual([200, [], 0, on.body.agents]);
  });
});

describe("site requests through a Runner pairing", () => {
  it("with the switch on, the pairing files one, its controller sees it on Today and declines it; off, nothing reaches them", async () => {
    const on = gateway(true, true);
    const person = await signUp(on);
    const runner = await runnerPairing(on, person);
    const host = await e.DB.prepare(`SELECT defaultCapabilities FROM agentHost WHERE id = ?`).bind(runner.host).first<{ defaultCapabilities: string }>();
    expect(JSON.parse(host!.defaultCapabilities)).toEqual(expect.arrayContaining([SITE, CLOSE]));
    await grant(runner.plugin, [SITE, CLOSE]);
    const as = await asAgent(on, runner.stored.agentKeypair, runner.plugin);
    expect(await as.listed()).toEqual(expect.arrayContaining([SITE, CLOSE]));
    const { room, task } = await roomWithAcceptedTask(on, person, runner.agent, as);
    const filed = await as.execute(SITE, siteArgs(room, task));
    expect([filed.status, filed.data?.state], JSON.stringify(filed)).toEqual([200, "open"]);
    const request = filed.data.request_id as string;
    expect(request).toMatch(/^srq_[0-9a-f]{32}$/);
    // Its controller (the person, an admin of the agent's organization) sees it, with the host and the task's title, once
    // the listing read model names the room (the room's outbox writes it after the agent joins).
    await vi.waitFor(async () => expect(await e.API_DB.prepare("SELECT 1 FROM membership_index WHERE workspace_id = ? AND principal_id = ? AND removed = 0").bind(room, runner.agent).first()).toBeTruthy(), { timeout: 5000 });
    const today = await dash(on, person, "GET", "/v1/me/runner-rules/attention");
    expect(today.body.site_requests).toEqual([expect.objectContaining({ workspace_id: room, agent_id: runner.agent, request_id: request, task_id: task, task_title: "Install the parser", host: HOST, room_lists: "no_limit" })]);
    // The switch off: the same read carries none, the decline answers 404, and the pairing can't run the tool.
    const off = gateway(true, false);
    expect((await dash(off, person, "GET", "/v1/me/runner-rules/attention")).body.site_requests).toEqual([]);
    const refused = await dash(off, person, "POST", `/v1/workspaces/${room}/runner-site-requests/${request}/decline`, {});
    expect([refused.status, refused.body?.error?.code]).toEqual([404, "not_found"]);
    const asOff = await asAgent(off, runner.stored.agentKeypair, runner.plugin);
    expect(await asOff.listed()).not.toContain(SITE);
    expect((await asOff.execute(SITE, siteArgs(room, task))).status).toBe(404);
    // On, the controller's Leave it out closes it, and the host is then refused for this agent.
    const declined = await dash(on, person, "POST", `/v1/workspaces/${room}/runner-site-requests/${request}/decline`, {});
    expect([declined.status, declined.body?.state], declined.text).toEqual([200, "declined"]);
    expect((await dash(on, person, "GET", "/v1/me/runner-rules/attention")).body.site_requests).toEqual([]);
    const again = await as.execute(SITE, siteArgs(room, task));
    expect([again.status, again.code]).toEqual([409, "site_request_declined"]);
    // Runner's close of a request its controller already declined answers that, unchanged.
    const late = await as.execute(CLOSE, { workspace_id: room, request_id: request, outcome: "added", idempotency_key: crypto.randomUUID() });
    expect([late.status, late.data?.state], JSON.stringify(late)).toEqual([200, "declined"]);
  });

  it("the pairing closes its own request with its owner's answer, which leaves Today; off, it can't", async () => {
    const on = gateway(true, true);
    const person = await signUp(on);
    const runner = await runnerPairing(on, person);
    await grant(runner.plugin, [SITE, CLOSE]);
    const as = await asAgent(on, runner.stored.agentKeypair, runner.plugin);
    const { room, task } = await roomWithAcceptedTask(on, person, runner.agent, as);
    const filed = await as.execute(SITE, siteArgs(room, task));
    expect(filed.status, JSON.stringify(filed)).toBe(200);
    const request = filed.data.request_id as string;
    const asOff = await asAgent(gateway(true, false), runner.stored.agentKeypair, runner.plugin);
    expect(await asOff.listed()).not.toContain(CLOSE);
    expect((await asOff.execute(CLOSE, { workspace_id: room, request_id: request, outcome: "added", idempotency_key: crypto.randomUUID() })).status).toBe(404);
    const closed = await as.execute(CLOSE, { workspace_id: room, request_id: request, outcome: "added_once", idempotency_key: crypto.randomUUID() });
    expect([closed.status, closed.data], JSON.stringify(closed)).toEqual([200, { request_id: request, state: "added_once" }]);
    expect((await dash(on, person, "GET", "/v1/me/runner-rules/attention")).body.site_requests).toEqual([]);
  });

  it("another Agent Auth client can't register the name, never sees it, and can't run it even holding a grant", async () => {
    const on = gateway(true, true);
    const person = await signUp(on);
    expect((await otherClient(on, person, ["get_identity", SITE])).res.status).toBe(400);
    const other = await otherClient(on, person, ["get_identity", "get_task"]);
    const claimed = await on.call("/claim", { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: person.cookie }, body: JSON.stringify({ agent_id: other.plugin, user_code: other.registered.approval?.user_code, org_id: person.org }) });
    expect(claimed.status).toBe(200);
    await grant(other.plugin, [SITE]);
    const as = await asAgent(on, other.keypair, other.plugin);
    expect(await as.listed()).not.toContain(SITE);
    expect(await as.described(SITE)).toBe(404);
    expect((await as.execute(SITE, siteArgs("ws_none", "tsk_none"))).status).toBe(404);
    expect(await executableFor(on.environment, other.plugin, SITE, {}, [SITE])).toBeUndefined();
    expect((await otherClient(on, person, ["get_identity", CLOSE])).res.status).toBe(400);
    await grant(other.plugin, [CLOSE]);
    expect(await as.described(CLOSE)).toBe(404);
    expect((await as.execute(CLOSE, { workspace_id: "ws_none", request_id: "srq_none", outcome: "added", idempotency_key: crypto.randomUUID() })).status).toBe(404);
    expect(await executableFor(on.environment, other.plugin, CLOSE, {}, [CLOSE])).toBeUndefined();
  });
});
