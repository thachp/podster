import { generateKeypair, signHostJWT } from "@auth/agent";
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { capabilitiesFor } from "../src/capabilities";
import worker, { type Env, type RateLimit } from "../src/index";

// The sign-in and connect routes the gateway answers itself refuse a body field they don't name with `invalid_argument`
// (architect 2026-12-13), but only after their own checks: whoever those refuse gets the same answer with or without one,
// and a refused body changes nothing. The sign-in link's refusal is the same for every address.

const BASE = "https://gateway.test";
const APP = "https://app.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;

type Answer = { status: number; body: unknown; code?: string };
const answerOf = async (res: Response): Promise<Answer> => {
  const parsed = await res.json<any>();
  // Better Auth's own paths answer a limit as `{ error: "rate_limited" }`, everything else as `{ error: { code } }`.
  return { status: res.status, body: parsed, code: typeof parsed?.error === "string" ? parsed.error : parsed?.error?.code };
};

const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  call(path, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", origin: BASE, ...headers } });
/** The application host, as the web's service binding reaches it. */
const onApp = (path: string, init: RequestInit = {}, overrides: object = {}) => worker.fetch(new Request(APP + path, { redirect: "manual", ...init }), { ...e, APP_URL: APP, ...overrides } as never, ctx);

type Person = { cookie: string; org: string };
async function signUp(): Promise<Person> {
  const res = await post("/api/auth/sign-up/email", { email: `${unique("p")}@example.test`, password: "local-test-password-123", name: "Test person" });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const orgs = await (await call("/api/orgs", { headers: { cookie } })).json<any>();
  return { cookie, org: orgs.organizations[0].id };
}
async function newOrg(who: Person) {
  const res = await post("/api/orgs", { name: "Team" }, { cookie: who.cookie });
  expect(res.status).toBe(200);
  return (await res.json<{ id: string }>()).id;
}
/** An organization delete that holds it, as org-delete.ts writes one. */
async function holdForDelete(org: string, actor: string) {
  const now = Date.now();
  await e.DB.prepare("INSERT INTO org_deletion (org_id, actor_id, idempotency_key, state, created_at, updated_at) VALUES (?, ?, 'held', 'pending', ?, ?)").bind(org, actor, now, now).run();
}
const personOf = async (who: Person) => (await (await call("/api/v1/me", { headers: { cookie: who.cookie } })).json<{ id: string }>()).id;
const agentsOf = async (who: Person) => ((await (await call("/api/agents", { headers: { cookie: who.cookie } })).json<any>()).agents as { id: string }[]).map((a) => a.id).sort();

/** The same refusal, status, code and whole answer, for a body as it should be and the same body with a field it doesn't name. */
async function sameRefusal(send: (body: Record<string, unknown>) => Promise<Answer>, body: Record<string, unknown>, expected: [number, string]) {
  const plain = await send(body);
  const extra = await send({ ...body, invited_org_id: "org_other" });
  expect([plain.status, plain.code]).toEqual(expected);
  expect([extra.status, extra.code, extra.body]).toEqual([plain.status, plain.code, plain.body]);
}
/** A rate limit that refuses only keys starting with `prefix`. */
const refusing = (prefix: string): RateLimit => ({ limit: async ({ key }) => ({ success: !key.startsWith(prefix) }) });

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("a consent decision's closed body", () => {
  const VERIFIER = "local-test-verifier-".padEnd(64, "z");
  async function authorizeQuery() {
    const reg = await post("/oauth/register", { redirect_uris: ["https://client.test/cb"], client_name: "Test client", token_endpoint_auth_method: "none" });
    const { client_id } = await reg.json<{ client_id: string }>();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return `?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: "https://client.test/cb", scope: "mcp", code_challenge: challenge, code_challenge_method: "S256", state: "s" })}`;
  }
  const decide = (who: Person | null, { origin = APP, overrides = {} }: { origin?: string; overrides?: object } = {}) => async (body: Record<string, unknown>) =>
    answerOf(await onApp("/api/consent", { method: "POST", headers: { ...(who ? { cookie: who.cookie } : {}), origin, "content-type": "application/json" }, body: JSON.stringify(body) }, overrides));

  it("refuses an unnamed field on an approval someone may make, and connects nothing", async () => {
    const a = await signUp();
    const query = await authorizeQuery();
    const before = await agentsOf(a);
    for (const body of [{ decision: "approve", oauth_query: query, org_id: a.org, note: "x" }, { decision: "approve", oauth_query: query, org_id: a.org, invited_org_id: a.org }]) {
      const refused = await decide(a)(body);
      expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
    }
    expect(await agentsOf(a)).toEqual(before);
    const approved = await decide(a)({ decision: "approve", oauth_query: query, org_id: a.org, agent_name: "From the app" });
    expect(approved.status).toBe(200);
    expect((await agentsOf(a)).length).toBe(before.length + 1);
  });

  it("refuses an unnamed field on a decline, and sends the browser nowhere", async () => {
    const a = await signUp();
    const query = await authorizeQuery();
    const refused = await decide(a)({ decision: "decline", oauth_query: query, note: "x" });
    expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
    expect(refused.body).not.toHaveProperty("redirect_to");
    const declined = await decide(a)({ decision: "decline", oauth_query: query });
    expect(declined.status).toBe(200);
  });

  it("answers whoever its own checks refuse the same with or without an unnamed field", async () => {
    const [a, b] = [await signUp(), await signUp()];
    const query = await authorizeQuery();
    const before = await agentsOf(a);
    const approval = { decision: "approve", oauth_query: query, org_id: a.org };
    await sameRefusal(decide(null), approval, [401, "sign_in_required"]);
    await sameRefusal(decide(a, { origin: "https://elsewhere.test" }), approval, [403, "not_allowed"]);
    await sameRefusal(decide(a), { decision: "approve", org_id: a.org }, [400, "invalid_argument"]);
    await sameRefusal(decide(a), { oauth_query: query, org_id: a.org }, [400, "invalid_argument"]);
    await sameRefusal(decide(a), { decision: "decline", oauth_query: "?client_id=nope" }, [400, "invalid_request"]);
    await sameRefusal(decide(a), { ...approval, oauth_query: "?client_id=nope" }, [400, "invalid_request"]);
    await sameRefusal(decide(a), { ...approval, org_id: b.org }, [403, "not_allowed"]);
    await sameRefusal(decide(a), { ...approval, agent_name: "x".repeat(201) }, [400, "invalid_argument"]);
    await sameRefusal(decide(a), { ...approval, link_agent_id: "agt_nope" }, [403, "not_allowed"]);
    for (const [limit, prefix] of [["RL_SENSITIVE", "consent:"], ["RL_PERSON", "person:"]] as const) {
      await sameRefusal(decide(a, { overrides: { [limit]: refusing(prefix) } }), approval, [429, "rate_limited"]);
    }
    expect(await agentsOf(a)).toEqual(before);
  });

  it("answers a deleting organization, and a client already connected as another agent, the same either way", async () => {
    const a = await signUp();
    const team = await newOrg(a);
    const first = await authorizeQuery();
    expect((await decide(a)({ decision: "approve", oauth_query: first, org_id: team })).status).toBe(200);
    const before = await agentsOf(a);
    expect((await decide(a)({ decision: "approve", oauth_query: await authorizeQuery(), org_id: team })).status).toBe(200);
    const other = (await agentsOf(a)).find((id) => !before.includes(id));
    // The first client is connected already, as its own agent, so connecting it as the other one is refused.
    await sameRefusal(decide(a), { decision: "approve", oauth_query: first, org_id: team, link_agent_id: other }, [409, "already_linked"]);
    await holdForDelete(team, await personOf(a));
    await sameRefusal(decide(a), { decision: "approve", oauth_query: await authorizeQuery(), org_id: team }, [409, "organization_deleting"]);
  });
});

describe("an agent claim's closed body", () => {
  type Agent = { host: any; pluginId: string; userCode: string; hostId: string };
  async function registerAgent(previousHost?: any): Promise<Agent> {
    const host = previousHost ?? (await generateKeypair());
    const keypair = await generateKeypair();
    const jwt = await signHostJWT({ hostKeypair: host, audience: BASE, agentPublicKey: keypair.publicKey, hostName: "test-host" } as never);
    const res = await post("/api/auth/agent/register", { name: "agent", mode: "delegated", capabilities: capabilitiesFor(e).map((c) => c.name), preferred_method: "device_authorization" }, { authorization: `Bearer ${jwt}` });
    const registered = await res.json<any>();
    return { host, pluginId: registered.agent_id, userCode: registered.approval?.user_code, hostId: registered.host_id };
  }
  const fieldsFor = (who: Person, agent: Agent) => ({ agent_id: agent.pluginId, user_code: agent.userCode, org_id: who.org });
  const untouched = async (agent: Agent) => {
    expect(await e.DB.prepare("SELECT userId, status FROM agentHost WHERE id = ?").bind(agent.hostId).first()).toEqual({ userId: null, status: "pending" });
    expect(await e.DB.prepare("SELECT status FROM approvalRequest WHERE agentId = ?").bind(agent.pluginId).first()).toEqual({ status: "pending" });
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM identity_link WHERE external_id = ?").bind(agent.pluginId).first()).toEqual({ n: 0 });
  };
  /** `/claim` on the gateway's own host. */
  const claimHere = (who: Person | null, { origin = BASE }: { origin?: string } = {}) => async (body: Record<string, unknown>) =>
    answerOf(await call("/claim", { method: "POST", headers: { ...(who ? { cookie: who.cookie } : {}), origin, "content-type": "application/json" }, body: JSON.stringify(body) }));
  /** `/api/claim` on the application host. */
  const claimOnApp = (who: Person | null, { origin = APP, overrides = {} }: { origin?: string; overrides?: object } = {}) => async (body: Record<string, unknown>) =>
    answerOf(await onApp("/api/claim", { method: "POST", headers: { ...(who ? { cookie: who.cookie } : {}), origin, "content-type": "application/json" }, body: JSON.stringify(body) }, overrides));

  for (const [route, send] of [["/claim", claimHere], ["/api/claim", claimOnApp]] as const) {
    it(`${route}: refuses an unnamed field on a claim someone may make, before the host is claimed or the approval taken`, async () => {
      const a = await signUp();
      const agent = await registerAgent();
      const refused = await send(a)({ ...fieldsFor(a, agent), note: "x" });
      expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
      await untouched(agent);
      const claimed = await send(a)({ ...fieldsFor(a, agent), name: "Architect" });
      expect(claimed.status).toBe(200);
    });

    it(`${route}: answers whoever its own checks refuse the same with or without an unnamed field`, async () => {
      const [a, b] = [await signUp(), await signUp()];
      const agent = await registerAgent();
      const fields = fieldsFor(a, agent);
      await sameRefusal(send(null), fields, [401, "sign_in_required"]);
      await sameRefusal(send(a, { origin: "https://elsewhere.test" }), fields, [403, "not_allowed"]);
      await sameRefusal(send(a), { agent_id: agent.pluginId, org_id: a.org }, [400, "invalid_argument"]);
      await sameRefusal(send(a), { ...fields, org_id: b.org }, [403, "not_allowed"]);
      await sameRefusal(send(a), { ...fields, name: "x".repeat(201) }, [400, "invalid_argument"]);
      await sameRefusal(send(a), { ...fields, link_agent_id: "agt_nope" }, [403, "not_allowed"]);
      await sameRefusal(send(a), { ...fields, user_code: "AAAA-AAAA" }, [403, "not_allowed"]);
      await untouched(agent);
    });

    it(`${route}: answers a host someone else holds, an agent already linked and a deleting organization the same either way`, async () => {
      const [a, b] = [await signUp(), await signUp()];
      const first = await registerAgent();
      // Another agent on the same host, with its own live code, registered before `a` takes the host.
      const second = await registerAgent(first.host);
      expect(second.hostId).toBe(first.hostId);
      expect((await send(a)(fieldsFor(a, first))).status).toBe(200);
      // Already linked: the same agent again.
      await sameRefusal(send(a), fieldsFor(a, first), [403, "not_allowed"]);
      // Someone else claiming the second agent, on the host `a` now holds.
      await sameRefusal(send(b), fieldsFor(b, second), [403, "host_owned_by_another_person"]);
      expect(await e.DB.prepare("SELECT status FROM approvalRequest WHERE agentId = ?").bind(second.pluginId).first()).toEqual({ status: "pending" });
      // A delete holds the organization: nothing is claimed either way.
      const team = await newOrg(b);
      await holdForDelete(team, await personOf(b));
      const third = await registerAgent();
      await sameRefusal(send(b), { ...fieldsFor(b, third), org_id: team }, [409, "organization_deleting"]);
      await untouched(third);
    });
  }

  it("/api/claim: refuses an unnamed field on a decline, and keeps the claim limit's answer either way", async () => {
    const a = await signUp();
    const refused = await claimOnApp(a)({ decision: "decline", note: "x" });
    expect([refused.status, refused.code]).toEqual([400, "invalid_argument"]);
    expect(await claimOnApp(a)({ decision: "decline" })).toMatchObject({ status: 200, body: { declined: true } });
    const agent = await registerAgent();
    for (const [limit, prefix] of [["RL_SENSITIVE", "claim:"], ["RL_PERSON", "person:"]] as const) {
      await sameRefusal(claimOnApp(a, { overrides: { [limit]: refusing(prefix) } }), fieldsFor(a, agent), [429, "rate_limited"]);
      await sameRefusal(claimOnApp(a, { overrides: { [limit]: refusing(prefix) } }), { decision: "decline" }, [429, "rate_limited"]);
    }
    await untouched(agent);
  });

  it("/claim: refuses an unnamed field in the claim page's form too", async () => {
    const a = await signUp();
    const agent = await registerAgent();
    const form = (extra: Record<string, string>) => call("/claim", { method: "POST", headers: { cookie: a.cookie, origin: BASE, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ ...fieldsFor(a, agent), ...extra }) });
    expect((await form({ note: "x" })).status).toBe(400);
    await untouched(agent);
    expect((await form({})).status).toBe(200);
  });
});

describe("a sign-in link request's closed body", () => {
  /** Email sign-in on, a mailbox standing in for the binding, and a counter that records what it was asked to take. */
  function stack(waits: (name: string) => number = () => 0) {
    const sent: string[] = [];
    const taken: string[] = [];
    const pending: Promise<unknown>[] = [];
    const counter = { idFromName: (name: string) => name, get: (name: string) => ({ take: async () => (taken.push(name), waits(name)) }) };
    const deployed = { ...e, BASE_URL: BASE, APP_URL: APP, ENABLE_PASSWORD_SIGNIN: undefined, ENABLE_EMAIL_SIGNIN: "true", EMAIL_FROM: "sign-in@podster.dev", STRICT_COUNTER: counter, EMAIL: { send: async (message: { to: string }) => void sent.push(message.to) } };
    const work = { waitUntil: (p: Promise<unknown>) => void pending.push(p), passThroughOnException() {} };
    const ask = (origin = APP) => async (body: Record<string, unknown>) => {
      const res = await worker.fetch(new Request(`${APP}/api/auth/sign-in/magic-link`, { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body) }), deployed as never, work as never);
      await Promise.all(pending);
      return answerOf(res);
    };
    return { sent, taken, ask };
  }

  it("refuses an unnamed field the same for every address, and spends no address's or the total's allowance", async () => {
    const s = stack();
    const known = `${unique("known")}@example.com`;
    expect((await post("/api/auth/sign-up/email", { email: known, password: "local-test-password-123", name: "Known" })).status).toBe(200);
    // An address with an account, one without, one on the test domain and one at its own limit all answer alike.
    const atLimit = stack((name) => (name.startsWith("email-link-address:") ? 60 : 0));
    const answers = [];
    for (const [stackUsed, email] of [[s, known], [s, `${unique("fresh")}@example.com`], [s, `${unique("t")}@e2e.podster.invalid`], [atLimit, `${unique("busy")}@example.com`]] as const) {
      answers.push(await stackUsed.ask()({ email, next: "/w/ws_1", callbackURL: "https://evil.test" }));
    }
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect([answers[0].status, answers[0].code]).toEqual([400, "invalid_argument"]);
    expect(s.sent).toEqual([]);
    expect(atLimit.sent).toEqual([]);
    // The client's own limit counted it; no address's and not the total's.
    expect(s.taken.some((name) => name.startsWith("email-link-client:"))).toBe(true);
    for (const taken of [...s.taken, ...atLimit.taken]) expect(taken).not.toMatch(/^email-link-(address|all)/);
    // As it should be, it sends.
    const fresh = `${unique("ok")}@example.com`;
    expect(await s.ask()({ email: fresh, next: "/w/ws_1" })).toMatchObject({ status: 200, body: { status: true } });
    expect(s.sent).toEqual([fresh]);
  });

  it("answers whoever its own checks refuse the same with or without an unnamed field", async () => {
    const s = stack();
    const email = `${unique("p")}@example.com`;
    await sameRefusal(s.ask("https://elsewhere.test"), { email }, [403, "not_allowed"]);
    await sameRefusal(s.ask(), { email: "not an address" }, [400, "invalid_argument"]);
    await sameRefusal(s.ask(), { next: "/" }, [400, "invalid_argument"]);
    const limited = stack((name) => (name.startsWith("email-link-client:") ? 60 : 0));
    await sameRefusal(limited.ask(), { email }, [429, "rate_limited"]);
    expect([...s.sent, ...limited.sent]).toEqual([]);
  });
});

/** As `sameRefusal`, for a form: the same status, code and answer with or without a field the form doesn't name. */
async function sameFormRefusal(send: (fields: Record<string, string>) => Promise<Response>, fields: Record<string, string>, expected: [number, string]) {
  const plain = await answerOf(await send(fields));
  const extra = await answerOf(await send({ ...fields, invited_org_id: "org_other" }));
  expect([plain.status, plain.code]).toEqual(expected);
  expect([extra.status, extra.code, extra.body]).toEqual([plain.status, plain.code, plain.body]);
}
const onGateway = (path: string, init: RequestInit, overrides: object = {}) => worker.fetch(new Request(BASE + path, { redirect: "manual", ...init }), { ...e, ...overrides } as never, ctx);
const formInit = (fields: Record<string, string>, headers: Record<string, string> = {}): RequestInit => ({ method: "POST", headers: { origin: BASE, "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields) });

describe("the consent page's form is closed", () => {
  const VERIFIER = "local-test-verifier-".padEnd(64, "y");
  async function authorizeQuery() {
    const reg = await post("/oauth/register", { redirect_uris: ["https://client.test/cb"], client_name: "Form client", token_endpoint_auth_method: "none" });
    const { client_id } = await reg.json<{ client_id: string }>();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(VERIFIER));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return `?${new URLSearchParams({ response_type: "code", client_id, redirect_uri: "https://client.test/cb", scope: "mcp", code_challenge: challenge, code_challenge_method: "S256", state: "s" })}`;
  }
  const approve = (who: Person | null, { origin = BASE, overrides = {} }: { origin?: string; overrides?: object } = {}) => (fields: Record<string, string>) =>
    onGateway("/authorize", formInit(fields, { origin, ...(who ? { cookie: who.cookie } : {}) }), overrides);

  it("refuses a field the form doesn't name from someone who may approve, and connects nothing", async () => {
    const a = await signUp();
    const query = await authorizeQuery();
    const before = await agentsOf(a);
    for (const extra of [{ note: "x" }, { decision: "approve" }] as Record<string, string>[]) {
      const refused = await approve(a)({ oauth_query: query, org_id: a.org, agent_name: "Form agent", ...extra });
      expect([refused.status, (await answerOf(refused)).code]).toEqual([400, "invalid_argument"]);
    }
    expect(await agentsOf(a)).toEqual(before);
    const approved = await approve(a)({ oauth_query: query, org_id: a.org, agent_name: "Form agent", link_agent_id: "" });
    expect(approved.status).toBe(302);
    expect(new URL(approved.headers.get("location")!).searchParams.get("code")).toBeTruthy();
    expect((await agentsOf(a)).length).toBe(before.length + 1);
  });

  it("answers whoever its own checks refuse the same with or without one", async () => {
    const [a, b] = [await signUp(), await signUp()];
    const query = await authorizeQuery();
    const before = await agentsOf(a);
    const fields = { oauth_query: query, org_id: a.org };
    await sameFormRefusal(approve(null), fields, [401, "sign_in_required"]);
    await sameFormRefusal(approve(a, { origin: "https://elsewhere.test" }), fields, [403, "not_allowed"]);
    await sameFormRefusal(approve(a, { overrides: { RL_SENSITIVE: refusing("consent:") } }), fields, [429, "rate_limited"]);
    await sameFormRefusal(approve(a), { ...fields, oauth_query: "?client_id=nope" }, [400, "invalid_request"]);
    await sameFormRefusal(approve(a), { ...fields, org_id: b.org }, [403, "not_allowed"]);
    await sameFormRefusal(approve(a), { ...fields, agent_name: "x".repeat(201) }, [400, "invalid_argument"]);
    await sameFormRefusal(approve(a), { ...fields, link_agent_id: "agt_nope" }, [403, "not_allowed"]);
    expect(await agentsOf(a)).toEqual(before);
    const team = await newOrg(a);
    await holdForDelete(team, await personOf(a));
    await sameFormRefusal(approve(a), { oauth_query: await authorizeQuery(), org_id: team }, [409, "organization_deleting"]);
  });
});

describe("the sign-in page's form is closed", () => {
  const start = (fields: Record<string, string>, origin = BASE) => onGateway("/sign-in", formInit(fields, { origin }));

  it("refuses a field the form doesn't name before the provider's sign-in starts, so it sets no cookie", async () => {
    for (const extra of [{ note: "x" }, { callbackURL: "https://evil.test" }] as Record<string, string>[]) {
      const refused = await start({ provider: "github", next: "/claim?agent_id=a", ...extra });
      expect([refused.status, (await answerOf(refused)).code]).toEqual([400, "invalid_argument"]);
      expect(refused.headers.getSetCookie()).toEqual([]);
      expect(refused.headers.get("location")).toBeNull();
    }
    const started = await start({ provider: "github", next: "/claim?agent_id=a" });
    expect(started.status).toBe(302);
    expect(started.headers.getSetCookie().length).toBeGreaterThan(0);
  });

  it("answers what it refuses before then the same with or without one", async () => {
    await sameFormRefusal((fields) => start(fields, "https://elsewhere.test"), { provider: "github" }, [403, "not_allowed"]);
    await sameFormRefusal(start, { provider: "google" }, [400, "invalid_argument"]);
    await sameFormRefusal(start, { provider: "nope", next: "/" }, [400, "invalid_argument"]);
  });
});
