// Runner's reference reads (issue 1029, rollout step 5): listed and run only for a Runner pairing that holds them, and
// only while RUNNER_REFERENCES is on, never to MCP, A2A or any other Agent Auth client. Driven through the gateway's own
// handler with the switch set per test, against the real API.
import { generateKeypair, signAgentJWT, signHostJWT } from "@auth/agent";
import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, SignJWT } from "jose";
import { env } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { pair, type PairingDeps } from "../../runner/src/core/pairing";
import { MemoryStateStore } from "../../runner/src/core/state";
import { MemorySecretStore, RunnerStorage } from "../../runner/src/core/storage";
import { capabilitiesFor } from "../src/capabilities";
import { REFERENCES_CAPABILITIES } from "../src/capabilities/references";
import worker, { type Env } from "../src/index";
import { agentAuthCapabilities, executableFor, RUNNER_CAPABILITIES } from "../src/pairing";

const BASE = "https://gateway.test";
const NAMES = ["list_task_references", "read_task_reference"];
const e = env as unknown as Env & { API_DB: D1Database; TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; TEST_WRANGLER: string };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

/** Its own client address, so the pairings here count against their own redeem limit, not the rest of the suite's. */
const fromOwnAddress = (request: Request) => {
  const own = new Request(request);
  own.headers.set("cf-connecting-ip", "203.0.113.130");
  return own;
};

/** The gateway with RUNNER_REFERENCES on or off (unset); `reached`, when given, gets the path of every request it sends the API. */
const gateway = (on: boolean, reached?: string[]) => {
  const api: Fetcher = reached ? ({ fetch: (input: RequestInfo | URL, init?: RequestInit) => { const request = new Request(input instanceof Request ? input : String(input), init); reached.push(new URL(request.url).pathname); return e.API.fetch(request); } } as unknown as Fetcher) : e.API;
  const environment = { ...e, API: api, RUNNER_REFERENCES: on ? "true" : undefined } as Env;
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => worker.fetch(fromOwnAddress(new Request(input instanceof Request ? input : String(input), init)), environment as never, ctx)) as typeof globalThis.fetch;
  const call = (path: string, init: RequestInit = {}) => fetch(BASE + path, { redirect: "manual", ...init });
  return { environment, fetch, call };
};

type Person = { cookie: string; id: string; org: string };
async function signUp(g: ReturnType<typeof gateway>): Promise<Person> {
  const res = await g.call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `${unique("rr")}@example.test`, password: "local-test-password-123", name: "Runner owner" }) });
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
  return { agent, plugin: record.plugin_agent_id as string, host: record.plugin_host_id as string, state, secrets, stored };
}

const grants = async (plugin: string) =>
  (await e.DB.prepare(`SELECT capability FROM agentCapabilityGrant WHERE agentId = ? AND status = 'active'`).bind(plugin).all<{ capability: string }>()).results.map((r) => r.capability);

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
  const listed = async (query = "") => {
    const res = await g.call(`/api/auth/capability/list?limit=500${query ? `&query=${encodeURIComponent(query)}` : ""}`, { headers: { authorization: `Bearer ${await token()}` } });
    expect(res.status).toBe(200);
    return ((await res.json<any>()).capabilities as { name: string }[]).map((c) => c.name);
  };
  /** Every page of the listing at `limit` a page, by the plugin's cursor. */
  const page = async (limit: number) => {
    const pages: string[][] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 50; i++) {
      const res = await g.call(`/api/auth/capability/list?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`, { headers: { authorization: `Bearer ${await token()}` } });
      const body = await res.json<any>();
      pages.push((body.capabilities as { name: string }[]).map((c) => c.name));
      if (!body.has_more) break;
      cursor = body.next_cursor ?? String(limit * (i + 1));
    }
    return pages;
  };
  const described = async (name: string) => (await g.call(`/api/auth/capability/describe?name=${name}`, { headers: { authorization: `Bearer ${await token()}` } })).status;
  const execute = async (capability: string, args: unknown) => {
    const res = await g.call("/api/auth/capability/execute", { method: "POST", headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${await token([capability])}` }, body: JSON.stringify({ capability, arguments: args }) });
    const parsed = await res.json<any>().catch(() => null);
    return { status: res.status, code: parsed?.code ?? parsed?.message, data: parsed?.data };
  };
  return { listed, described, execute, page };
}

/** A room with the agent in it and a task it has accepted, so the reads would answer it. */
async function runningTask(g: ReturnType<typeof gateway>, person: Person, agent: string, accept: (args: Record<string, unknown>) => Promise<unknown>) {
  const room = (await dash(g, person, "POST", "/v1/workspaces", { name: "References room" })).body.id as string;
  const version = (await dash(g, person, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  expect((await dash(g, person, "POST", `/v1/workspaces/${room}/members`, { principal_id: agent, kind: "agent", org_id: person.org, role: "member", policy_version: version })).status).toBe(200);
  const made = await dash(g, person, "POST", `/v1/workspaces/${room}/tasks`, { title: "Read the brief", instructions: "Follow the Brief.", assignee: agent });
  expect(made.status, made.text).toBe(200);
  await accept({ workspace_id: room, task_id: made.body.id, version: made.body.version, idempotency_key: crypto.randomUUID() });
  return { room, task: made.body.id as string };
}

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("the reference reads' listing", () => {
  it("are appended to Runner's pairing list, and never in capabilitiesFor, which MCP and A2A read", () => {
    // The Runner rules tools and the site request (issue 1046) come after them.
    expect(RUNNER_CAPABILITIES.slice(-7, -5)).toEqual(NAMES);
    expect([...REFERENCES_CAPABILITIES].sort()).toEqual(NAMES);
    for (const environment of [{}, { MANAGED_REPOSITORIES: "true" }, { RUNNER_REFERENCES: "true" }, { MANAGED_REPOSITORIES: "true", RUNNER_REFERENCES: "true" }]) {
      const options = { releases: true, appEnv: true, appServices: true, design: true };
      for (const name of NAMES) expect(capabilitiesFor(environment, options).map((c) => c.name)).not.toContain(name);
    }
    // The plugin's list for a request names them only while the switch is on, and only those the caller holds.
    expect(agentAuthCapabilities({ RUNNER_REFERENCES: "true" }, {}, NAMES).map((c) => c.name).slice(-2)).toEqual(NAMES);
    expect(agentAuthCapabilities({ RUNNER_REFERENCES: "true" }, {}, ["read_task_reference"]).map((c) => c.name).slice(-1)).toEqual(["read_task_reference"]);
    expect(agentAuthCapabilities({ RUNNER_REFERENCES: "true" }).map((c) => c.name)).toEqual(capabilitiesFor({}).map((c) => c.name));
    // Only exactly "true" switches it on.
    for (const value of [undefined, "", "1", "TRUE", "yes", " true"]) for (const name of NAMES) expect(agentAuthCapabilities({ RUNNER_REFERENCES: value }, {}, NAMES).map((c) => c.name)).not.toContain(name);
  });

  it("is switched on for staging alone, to exactly \"true\", and is unset at the top level, which these tests run on", () => {
    // Ruling 86 (issue 1029): on for staging once rollout step 6's security review passed. Production needs its own yes.
    // This reads the file: a variable set by hand wouldn't show here.
    const config = JSON.parse(e.TEST_WRANGLER.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.vars?.RUNNER_REFERENCES).toBeUndefined();
    expect(Object.keys(config.env ?? {})).toContain("staging");
    for (const [name, environment] of Object.entries<any>(config.env ?? {})) expect(environment.vars?.RUNNER_REFERENCES, name).toBe(name === "staging" ? "true" : undefined);
    expect(e.TEST_WRANGLER.match(/"RUNNER_REFERENCES"\s*:/g)).toHaveLength(1);
    expect(e.RUNNER_REFERENCES).toBeUndefined();
  });
});

describe("with RUNNER_REFERENCES off", () => {
  it("nothing lists or runs them, a Runner pairing included", async () => {
    const off = gateway(false);
    const person = await signUp(off);
    const runner = await runnerPairing(off, person);
    // Runner asked for them, was refused, and paired without them.
    for (const name of NAMES) expect(await grants(runner.plugin)).not.toContain(name);
    expect(await grants(runner.plugin)).toContain("submit_idea");
    const host = await e.DB.prepare(`SELECT defaultCapabilities FROM agentHost WHERE id = ?`).bind(runner.host).first<{ defaultCapabilities: string }>();
    for (const name of NAMES) expect(JSON.parse(host!.defaultCapabilities)).not.toContain(name);
    const as = await asAgent(off, runner.stored.agentKeypair, runner.plugin);
    const listed = await as.listed();
    expect(listed).toContain("get_task");
    for (const name of NAMES) {
      expect(listed).not.toContain(name);
      expect(await as.described(name)).toBe(404);
    }
    const { room, task } = await runningTask(off, person, runner.agent, async (args) => expect((await as.execute("accept_task", args)).status).toBe(200));
    for (const name of NAMES) {
      const r = await as.execute(name, { workspace_id: room, task_id: task, ref: "brief" });
      expect([name, r.status, r.data]).toEqual([name, 404, undefined]);
    }
    expect(await executableFor(off.environment, runner.plugin, "list_task_references", {})).toBeUndefined();
    // An agent can't get them either: the plugin doesn't know the names.
    const other = await otherClient(off, person, ["get_identity", ...NAMES]);
    expect(other.res.status).toBe(400);
  });
});

describe("with RUNNER_REFERENCES on", () => {
  it("a Runner pairing that holds them is shown them and runs them against the room", async () => {
    const on = gateway(true);
    const person = await signUp(on);
    const runner = await runnerPairing(on, person);
    for (const name of NAMES) expect(await grants(runner.plugin)).toContain(name);
    const as = await asAgent(on, runner.stored.agentKeypair, runner.plugin);
    const listed = await as.listed();
    for (const name of NAMES) {
      expect(listed).toContain(name);
      expect(await as.described(name)).toBe(200);
    }
    // Delta review of PR 1059: a host found by its token's `iss` only, as the plugin finds one, never by the header's `kid`.
    // Another host signing with this pairing's kid in its header, under its own issuer, can't register naming the reads.
    const kid = (await e.DB.prepare(`SELECT kid FROM agentHost WHERE id = ?`).bind(runner.host).first<{ kid: string | null }>())?.kid;
    expect(typeof kid).toBe("string");
    const borrowed = await generateKeypair();
    const own = await calculateJwkThumbprint(borrowed.publicKey as never, "sha256");
    // Signed as the plugin's own client signs a host token, but with the pairing's kid in the header.
    const jwt = await new SignJWT({ host_public_key: borrowed.publicKey, agent_public_key: (await generateKeypair()).publicKey, host_name: unique("borrowed") })
      .setProtectedHeader({ alg: "EdDSA", typ: "host+jwt", kid: kid! })
      .setIssuer(own)
      .setSubject(own)
      .setAudience(BASE)
      .setIssuedAt()
      .setExpirationTime("60s")
      .setJti(crypto.randomUUID())
      .sign(await importJWK(borrowed.privateKey as never, "EdDSA"));
    expect(decodeProtectedHeader(jwt).kid).toBe(kid);
    const register = (capabilities: string[]) => on.call("/api/auth/agent/register", { method: "POST", headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${jwt}` }, body: JSON.stringify({ name: "agent", mode: "delegated", capabilities, preferred_method: "device_authorization" }) });
    const borrowedTry = await register(["get_identity", ...NAMES]);
    expect([borrowedTry.status, JSON.stringify(await borrowedTry.json<any>())]).toEqual([400, expect.stringContaining("invalid_capabilities")]);
    // The same host, naming none of them, registers: only the reads were unknown to it.
    const plain = await new SignJWT({ host_public_key: borrowed.publicKey, agent_public_key: (await generateKeypair()).publicKey, host_name: unique("borrowed") })
      .setProtectedHeader({ alg: "EdDSA", typ: "host+jwt", kid: kid! })
      .setIssuer(own)
      .setSubject(own)
      .setAudience(BASE)
      .setIssuedAt()
      .setExpirationTime("60s")
      .setJti(crypto.randomUUID())
      .sign(await importJWK(borrowed.privateKey as never, "EdDSA"));
    const plainTry = await on.call("/api/auth/agent/register", { method: "POST", headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${plain}` }, body: JSON.stringify({ name: "agent", mode: "delegated", capabilities: ["get_identity"], preferred_method: "device_authorization" }) });
    expect(plainTry.status, await plainTry.text()).toBe(200);
    // The plugin's own search finds them for it.
    expect(await as.listed("list_task_references")).toContain("list_task_references");
    const { room, task } = await runningTask(on, person, runner.agent, async (args) => expect((await as.execute("accept_task", args)).status).toBe(200));
    const scope = await as.execute("list_task_references", { workspace_id: room, task_id: task });
    expect(scope.status).toBe(200);
    expect(scope.data.entries.map((x: { ref: string }) => x.ref)).toEqual([`task:${task}`, "thread", "brief"]);
    const brief = await as.execute("read_task_reference", { workspace_id: room, task_id: task, ref: "brief" });
    expect([brief.status, brief.data.kind]).toEqual([200, "brief"]);
  });

  it("another Agent Auth client can't register the names, never sees them, and can't run them even holding a grant", async () => {
    const on = gateway(true);
    const off = gateway(false);
    const person = await signUp(on);
    // Naming them is refused as it is with the switch off: for this client the plugin doesn't know them.
    const refused = await otherClient(on, person, ["get_identity", ...NAMES]);
    expect(refused.res.status).toBe(400);
    const other = await otherClient(on, person, ["get_identity", "get_task", "accept_task"]);
    expect(other.res.status).toBe(200);
    const claimed = await on.call("/claim", { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: person.cookie }, body: JSON.stringify({ agent_id: other.plugin, user_code: other.registered.approval?.user_code, org_id: person.org }) });
    const claimedText = await claimed.text();
    expect(claimed.status, claimedText).toBe(200);
    const agent = JSON.parse(claimedText).agent_id as string;
    // Grants it could only have by some other way: written here, active.
    const now = new Date().toISOString();
    for (const name of NAMES) await e.DB.prepare(`INSERT INTO agentCapabilityGrant (id, agentId, capability, createdAt, updatedAt, status) VALUES (?, ?, ?, ?, ?, 'active')`).bind(crypto.randomUUID(), other.plugin, name, now, now).run();
    for (const name of NAMES) expect(await grants(other.plugin)).toContain(name);
    const as = await asAgent(on, other.keypair, other.plugin);
    const listed = await as.listed();
    expect(listed).toContain("get_task");
    for (const name of NAMES) {
      expect(listed).not.toContain(name);
      expect(await as.described(name)).toBe(404);
    }
    const { room, task } = await runningTask(on, person, agent, async (args) => expect((await as.execute("accept_task", args)).status).toBe(200));
    for (const name of NAMES) {
      const r = await as.execute(name, { workspace_id: room, task_id: task, ref: "brief" });
      expect([name, r.status, r.data]).toEqual([name, 404, undefined]);
    }
    // And were the list ever to name them for it, running one still needs a Runner pairing's host.
    expect(await executableFor(on.environment, other.plugin, "read_task_reference", {}, NAMES)).toBeUndefined();

    // Review L2 of PR 1059: for this client the switch changes nothing: the plugin's own search, descriptions and pages.
    const asOff = await asAgent(off, other.keypair, other.plugin);
    for (const query of ["", "task", "references", "read task", "list_task_references", "/task_ref/", "get_*", "decision"]) expect([query, await as.listed(query)]).toEqual([query, await asOff.listed(query)]);
    for (const name of ["get_task", "get_decision", ...NAMES]) expect([name, await as.described(name)]).toEqual([name, await asOff.described(name)]);
    expect(await as.page(10)).toEqual(await asOff.page(10));
    // Signed out, the same.
    const anonymous = async (g: ReturnType<typeof gateway>) => {
      const res = await g.call("/api/auth/capability/list?limit=500");
      expect(res.status).toBe(200);
      return ((await res.json<any>()).capabilities as { name: string }[]).map((c) => c.name);
    };
    const shown = await anonymous(on);
    expect(shown).toContain("get_task");
    for (const name of NAMES) expect(shown).not.toContain(name);
    expect(shown).toEqual(await anonymous(off));
  });

  it("a Runner pairing whose reference grants were revoked is refused them before the API is asked (RF-06)", async () => {
    const reached: string[] = [];
    const on = gateway(true, reached);
    const person = await signUp(on);
    const runner = await runnerPairing(on, person);
    const as = await asAgent(on, runner.stored.agentKeypair, runner.plugin);
    const { room, task } = await runningTask(on, person, runner.agent, async (args) => expect((await as.execute("accept_task", args)).status).toBe(200));
    const toReferences = () => reached.filter((path) => path.endsWith("/references") || path.includes("/references/"));
    const brief = await as.execute("read_task_reference", { workspace_id: room, task_id: task, ref: "brief" });
    expect([brief.status, brief.data?.kind]).toEqual([200, "brief"]);
    expect(toReferences()).toEqual([`/v1/workspaces/${room}/tasks/${task}/references/brief`]);
    // Its two reference grants end; the pairing and its other grants stay.
    const now = new Date().toISOString();
    for (const name of NAMES) await e.DB.prepare(`UPDATE agentCapabilityGrant SET status = 'revoked', updatedAt = ? WHERE agentId = ? AND capability = ?`).bind(now, runner.plugin, name).run();
    for (const name of NAMES) expect(await grants(runner.plugin)).not.toContain(name);
    reached.length = 0;
    const listed = await as.listed();
    expect(listed).toContain("get_task");
    for (const name of NAMES) {
      expect(listed).not.toContain(name);
      expect(await as.described(name)).toBe(404);
      const r = await as.execute(name, { workspace_id: room, task_id: task, ref: "brief" });
      expect([name, r.status, r.data]).toEqual([name, 404, undefined]);
    }
    // pairing.ts's referencesHeldBy reads active grants only, so the plugin's list for this request lacks them and the
    // plugin refuses before onExecute runs: the API's routes are never asked.
    expect(toReferences()).toEqual([]);
    const still = await as.execute("get_task", { workspace_id: room, task_id: task });
    expect(still.status).toBe(200);
  });
});
