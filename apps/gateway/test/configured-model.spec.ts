// Configured model (CONFIGURED-MODEL.md; ruling 118), the gateway's part of slices C1 to C4: `set_configured_model` is
// listed and run only for a Runner pairing that holds it, only while RUNNER_CONFIGURED_MODEL is exactly "true", which is
// unset everywhere; never to MCP, A2A or any other Agent Auth client. Its call carries the pairing's plugin agent and
// capability to the API, whose agent Principal takes the report only through the agent's own activated pairing. The
// record is read back through getAgent by the organization's admins, and never through the agent directory. Driven
// through the gateway's own handler against the real API.
import { generateKeypair, signAgentJWT, signHostJWT } from "@auth/agent";
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { ConfiguredModelReporter, reportConfiguredModel } from "../../runner/src/core/configured-model";
import { pair, type PairingDeps } from "../../runner/src/core/pairing";
import { Poller } from "../../runner/src/core/poller";
import { MemoryStateStore } from "../../runner/src/core/state";
import { MemorySecretStore, RunnerStorage } from "../../runner/src/core/storage";
import { A2A_CAPABILITIES } from "../src/a2a/lifecycle";
import { CAPABILITIES, capabilitiesFor, toApiCall } from "../src/capabilities";
import { CONFIGURED_MODEL_CAPABILITIES, configuredModelSwitchedOn } from "../src/capabilities/configured-model";
import worker, { type Env } from "../src/index";
import { agentAuthCapabilities, executableFor, RUNNER_CAPABILITIES } from "../src/pairing";

const BASE = "https://gateway.test";
const NAME = "set_configured_model";
const tool = (name: string) => CAPABILITIES.find((c) => c.name === name)!;
const e = env as unknown as Env & { API_DB: D1Database; TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; TEST_WRANGLER: string };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

/** Its own client address, so the pairings here count against their own redeem limit, not the rest of the suite's. */
const fromOwnAddress = (request: Request) => {
  const own = new Request(request);
  own.headers.set("cf-connecting-ip", "203.0.113.118");
  return own;
};

/** The gateway with RUNNER_CONFIGURED_MODEL on or off (unset). */
const gateway = (on: boolean) => {
  const environment = { ...e, RUNNER_CONFIGURED_MODEL: on ? "true" : undefined } as Env;
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => worker.fetch(fromOwnAddress(new Request(input instanceof Request ? input : String(input), init)), environment as never, ctx)) as typeof globalThis.fetch;
  const call = (path: string, init: RequestInit = {}) => fetch(BASE + path, { redirect: "manual", ...init });
  return { environment, fetch, call };
};

type Person = { cookie: string; id: string; org: string };
async function signUp(g: ReturnType<typeof gateway>): Promise<Person> {
  const res = await g.call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `${unique("cfm")}@example.test`, password: "local-test-password-123", name: "Runner owner" }) });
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

/** The agent's Sheet read, `/api/agents/{agent}`, which the gateway answers with the API's `getAgent`, whole. */
async function sheet(g: ReturnType<typeof gateway>, who: Person, agent: string) {
  const res = await g.call(`/api/agents/${agent}`, { headers: { cookie: who.cookie, origin: BASE } });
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
  return { agent, plugin: record.plugin_agent_id as string, host: record.plugin_host_id as string, stored, deps };
}

/** A grant written here, active, for a client that never asked for the tool: Runner's own registration (C5) asks for it. */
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

const REPORT = { provider: "anthropic", model: "claude-haiku-5-5" };

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("set_configured_model's listing", () => {
  it("is in CAPABILITIES on the agent's own inbox route, and never in capabilitiesFor, which MCP and A2A read", () => {
    expect([...CONFIGURED_MODEL_CAPABILITIES]).toEqual([NAME]);
    expect(tool(NAME)).toMatchObject({ kind: "command", method: "PUT", path: "/v1/inbox/configured-model", idempotent: true });
    expect(Object.keys(tool(NAME).fields ?? {})).toEqual(["provider", "model", "version"]);
    for (const environment of [{}, { MANAGED_REPOSITORIES: "true" }, { RUNNER_CONFIGURED_MODEL: "true" }, { RUNNER_REFERENCES: "true", RUNNER_ROOM_RULES: "true", RUNNER_SITE_REQUESTS: "true", RUNNER_CONFIGURED_MODEL: "true" }]) {
      for (const options of [{}, { releases: true, appEnv: true, appServices: true, design: true }]) {
        expect(capabilitiesFor(environment, options).map((c) => c.name)).not.toContain(NAME);
      }
    }
    expect(A2A_CAPABILITIES as readonly string[]).not.toContain(NAME);
  });

  it("is appended to Runner's pairing list, and the plugin's list names it only while the switch is exactly \"true\"", () => {
    expect(RUNNER_CAPABILITIES.at(-1)).toBe(NAME);
    expect(agentAuthCapabilities({ RUNNER_CONFIGURED_MODEL: "true" }, {}, [NAME]).map((c) => c.name).at(-1)).toBe(NAME);
    // Named by nobody, the list is MCP's list.
    expect(agentAuthCapabilities({ RUNNER_CONFIGURED_MODEL: "true" }).map((c) => c.name)).toEqual(capabilitiesFor({}).map((c) => c.name));
    // No other Runner switch lists it, nor does this one list the others' tools.
    expect(agentAuthCapabilities({ RUNNER_REFERENCES: "true", RUNNER_ROOM_RULES: "true", RUNNER_SITE_REQUESTS: "true" }, {}, [NAME]).map((c) => c.name)).not.toContain(NAME);
    expect(agentAuthCapabilities({ RUNNER_CONFIGURED_MODEL: "true" }, {}, ["confirm_runner_rules"]).map((c) => c.name)).not.toContain("confirm_runner_rules");
    for (const value of [undefined, "", "1", "TRUE", "yes", " true"]) {
      expect(configuredModelSwitchedOn({ RUNNER_CONFIGURED_MODEL: value })).toBe(false);
      expect(agentAuthCapabilities({ RUNNER_CONFIGURED_MODEL: value }, {}, [NAME]).map((c) => c.name)).not.toContain(NAME);
    }
  });

  it("is on for staging only, exactly \"true\", and unset at the top level and in every other environment (ruling 119)", () => {
    const config = JSON.parse(e.TEST_WRANGLER.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.vars?.RUNNER_CONFIGURED_MODEL).toBeUndefined();
    expect(Object.keys(config.env ?? {})).toContain("staging");
    for (const [name, environment] of Object.entries<any>(config.env ?? {})) expect(environment.vars?.RUNNER_CONFIGURED_MODEL, name).toBe(name === "staging" ? "true" : undefined);
    expect(e.TEST_WRANGLER.match(/"RUNNER_CONFIGURED_MODEL"\s*:/g)).toHaveLength(1);
    expect(e.RUNNER_CONFIGURED_MODEL).toBeUndefined();
  });

  it("sends exactly the three fields, flat, with no idempotency key, and nothing else the model adds", () => {
    const call = toApiCall(tool(NAME), { ...REPORT, api_key: "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv" });
    expect(call).toMatchObject({ method: "PUT", path: "/v1/inbox/configured-model" });
    expect(call.idempotencyKey).toBeUndefined();
    expect(JSON.parse(call.body ?? "{}")).toEqual(REPORT);
    expect(JSON.parse(toApiCall(tool(NAME), {}).body ?? "null")).toEqual({});
  });
});

describe("with RUNNER_CONFIGURED_MODEL off", () => {
  it("nothing lists or runs it, a Runner pairing holding it included, and getAgent says Not reported", async () => {
    const off = gateway(false);
    const person = await signUp(off);
    const runner = await runnerPairing(off, person);
    const host = await e.DB.prepare(`SELECT defaultCapabilities FROM agentHost WHERE id = ?`).bind(runner.host).first<{ defaultCapabilities: string }>();
    expect(JSON.parse(host!.defaultCapabilities)).not.toContain(NAME);
    await grant(runner.plugin, [NAME]);
    const as = await asAgent(off, runner.stored.agentKeypair, runner.plugin);
    const listed = await as.listed();
    expect(listed).toContain("get_task");
    expect(listed).not.toContain(NAME);
    expect(await as.described(NAME)).toBe(404);
    const r = await as.execute(NAME, REPORT);
    expect([r.status, r.data]).toEqual([404, undefined]);
    expect(await executableFor(off.environment, runner.plugin, NAME, {}, [NAME])).toBeUndefined();
    const read = await sheet(off, person, runner.agent);
    expect([read.status, read.body?.configured_model]).toEqual([200, null]);
  });
});

describe("with RUNNER_CONFIGURED_MODEL on", () => {
  it("a Runner pairing that holds it reports, its organization's admin reads it on getAgent, and the directory never carries it", async () => {
    const on = gateway(true);
    const person = await signUp(on);
    const runner = await runnerPairing(on, person);
    // The pairing's host has it as a default while the switch is on.
    const host = await e.DB.prepare(`SELECT defaultCapabilities FROM agentHost WHERE id = ?`).bind(runner.host).first<{ defaultCapabilities: string }>();
    expect(JSON.parse(host!.defaultCapabilities)).toContain(NAME);
    // Runner's own registration asked for it, and the pairing holds it (C5).
    expect(runner.stored.capabilityGrants.filter((g) => g.capability === NAME).map((g) => g.status)).toEqual(["active"]);
    const as = await asAgent(on, runner.stored.agentKeypair, runner.plugin);
    expect(await as.listed()).toContain(NAME);
    expect(await as.described(NAME)).toBe(200);
    const reported = await as.execute(NAME, REPORT);
    expect(reported.status).toBe(200);
    expect(reported.data?.configured_model).toMatchObject({ ...REPORT, version: null, source: "runner" });
    const read = await sheet(on, person, runner.agent);
    expect(read.status, read.text).toBe(200);
    expect(read.body.configured_model).toMatchObject({ ...REPORT, version: null, source: "runner" });
    expect(typeof read.body.configured_model.reported_at).toBe("number");
    // The agent directory, which every member of the organization reads, never carries it.
    const directory = await on.call("/api/agents", { headers: { cookie: person.cookie } });
    const text = await directory.text();
    expect(directory.status).toBe(200);
    expect(JSON.parse(text).agents.some((a: { id: string }) => a.id === runner.agent)).toBe(true);
    expect(text).not.toContain("configured_model");
    expect(text).not.toContain(REPORT.model);
    // A value refused in the API comes back as its code; nothing changes.
    const secret = await as.execute(NAME, { provider: "anthropic", model: "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv" });
    expect([secret.status, secret.code]).toEqual([422, "configured_model_secret"]);
    const unknown = await as.execute(NAME, { provider: "other", model: "m" });
    expect([unknown.status, unknown.code]).toEqual([400, "invalid_argument"]);
    expect((await sheet(on, person, runner.agent)).body.configured_model).toMatchObject(REPORT);
    // An empty report clears it.
    const cleared = await as.execute(NAME, {});
    expect([cleared.status, cleared.data?.configured_model]).toEqual([200, null]);
    expect((await sheet(on, person, runner.agent)).body.configured_model).toBeNull();
  });

  it("C5: Runner's own report, through its own pairing, shows on getAgent once per adapter; an older pairing sends nothing", async () => {
    const on = gateway(true);
    const person = await signUp(on);
    const runner = await runnerPairing(on, person);
    const poller = await Poller.open({ ...runner.deps, intervalMs: 5_000, graceMs: 600_000 });
    expect(await poller.pollOnce()).toBe("ok");
    expect(await poller.granted()).toContain(NAME);
    const lines: string[] = [];
    let now = Date.now();
    const reporter = new ConfiguredModelReporter({ poller, clock: { now: () => now, idle: async () => undefined }, log: (at, outcome, fields) => void lines.push(JSON.stringify({ at, outcome, ...fields })) });
    expect(await reporter.pass("claude_agent_sdk")).toBe("reported");
    const first = (await sheet(on, person, runner.agent)).body.configured_model;
    expect(first).toMatchObject({ provider: "anthropic", model: "claude-haiku-5-5", version: null, source: "runner" });
    expect(await reporter.pass("claude_agent_sdk")).toBe("unchanged");
    now += 1;
    expect(await reporter.pass("openai_agents")).toBe("reported");
    expect((await sheet(on, person, runner.agent)).body.configured_model).toMatchObject({ provider: "openai", model: "gpt-6-luna", version: null, source: "runner" });
    expect(lines.map((l) => JSON.parse(l).outcome)).toEqual(["reported", "reported"]);
    expect(lines.join("\n")).not.toMatch(/haiku|luna|anthropic|openai/);

    // A pairing made while the switch was off registered without it, so Runner sends nothing and the Sheet says Not reported.
    const off = gateway(false);
    const older = await runnerPairing(off, person);
    expect(older.stored.capabilityGrants.map((g) => g.capability)).not.toContain(NAME);
    const olderPoller = await Poller.open({ ...older.deps, fetch: on.fetch, intervalMs: 5_000, graceMs: 600_000 });
    expect(await reportConfiguredModel(olderPoller, { provider: "anthropic", model: "claude-haiku-5-5" })).toEqual({ outcome: "pair_again" });
    expect((await sheet(on, person, older.agent)).body.configured_model).toBeNull();
  });

  it("a pairing made before the switch, which doesn't hold it, can't run it", async () => {
    const off = gateway(false);
    const person = await signUp(off);
    const runner = await runnerPairing(off, person);
    const on = gateway(true);
    const as = await asAgent(on, runner.stored.agentKeypair, runner.plugin);
    expect(await as.listed()).not.toContain(NAME);
    const r = await as.execute(NAME, REPORT);
    expect(r.status).not.toBe(200);
    expect((await sheet(on, person, runner.agent)).body.configured_model).toBeNull();
  });

  it("another Agent Auth client can't register the name, never sees it, and can't run it even holding a grant", async () => {
    const on = gateway(true);
    const person = await signUp(on);
    const refused = await otherClient(on, person, ["get_identity", NAME]);
    expect(refused.res.status).toBe(400);
    const other = await otherClient(on, person, ["get_identity", "get_task"]);
    expect(other.res.status).toBe(200);
    const claimed = await on.call("/claim", { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: person.cookie }, body: JSON.stringify({ agent_id: other.plugin, user_code: other.registered.approval?.user_code, org_id: person.org }) });
    const claimedText = await claimed.text();
    expect(claimed.status, claimedText).toBe(200);
    const agent = JSON.parse(claimedText).agent_id as string;
    await grant(other.plugin, [NAME]);
    const as = await asAgent(on, other.keypair, other.plugin);
    expect(await as.listed()).not.toContain(NAME);
    expect(await as.described(NAME)).toBe(404);
    const r = await as.execute(NAME, REPORT);
    expect([r.status, r.data]).toEqual([404, undefined]);
    // Were the list ever to name it for it, running it still needs a Runner pairing's host.
    expect(await executableFor(on.environment, other.plugin, NAME, {}, [NAME])).toBeUndefined();
    expect((await sheet(on, person, agent)).body.configured_model).toBeNull();
  });
});
