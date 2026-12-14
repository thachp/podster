// An agent's work-log settings (issue 980, AGENT-WORK-LOG.md section 5), through the real gateway and API: its controller,
// the person who linked its credential, reads and sets them without being an admin, as its organization's admins do; the
// gateway states the link from its own rows, and the agent's Principal decides. Prompt excerpts are MCP only, so a
// Runner-paired agent can't have them.
import { AgentAuthClient, generateKeypair, MemoryStorage, signHostJWT, type Keypair } from "@auth/agent";
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { type Env } from "../src/index";

const BASE = "https://gateway.test";
const e = env as unknown as Env & { API_DB: D1Database; TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;
const network = () => `10.${(counter >> 8) & 255}.${counter++ & 255}.${Math.floor(Math.random() * 250) + 1}`;

type Person = { cookie: string; id: string; personal: string };
const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });
async function dash(who: { cookie: string }, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await call(`/api${path}`, { method, headers: { cookie: who.cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k"), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
async function signUp(name: string): Promise<Person> {
  const res = await call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `${unique("p")}@example.test`, password: "local-test-password-123", name }) });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const me = await dash({ cookie }, "GET", "/v1/me");
  return { cookie, id: me.body.id, personal: me.body.org_id };
}
const newOrg = async (who: Person, name: string) => (await dash(who, "POST", "/orgs", { name })).body.id as string;
/** A new person who joins `org` with `role` through its admin's invitation. */
async function joined(admin: Person, org: string, role: string, name: string) {
  const person = await signUp(name);
  const made = await dash(admin, "POST", `/orgs/${org}/invitations`, { role });
  expect(made.status, made.text).toBe(200);
  expect((await dash(person, "POST", "/org-invitations/accept", { token: made.body.token })).status).toBe(200);
  return person;
}
const setRole = (admin: Person, org: string, person: Person, role: string) => dash(admin, "PUT", `/orgs/${org}/members/${person.id}`, { role });

/** Runner, holding only its key, registers its one agent on the session's host with the pinned client. */
async function runnerAgent(key: Keypair, name: string) {
  const storage = new MemoryStorage();
  await storage.setHostIdentity({ keypair: key, createdAt: Date.now() });
  const client = new AgentAuthClient({ storage, urls: [BASE], fetch: (input, init) => SELF.fetch(new Request(input as RequestInfo, init)), hostName: "runner" });
  await client.init();
  await client.connectAgent({ provider: BASE, capabilities: ["get_identity"], mode: "delegated", preferredMethod: "device_authorization", name });
  return client;
}

/** An agent of `org` paired end to end through Runner pairing by `who`, who links its credential. */
async function pairedAgent(who: Person, org: string, name: string) {
  const as = { "x-podster-org": org };
  const started = await dash(who, "POST", "/pairing", { name }, as);
  expect(started.status, started.text).toBe(200);
  const agent = started.body.agent_id as string;
  const key = await generateKeypair();
  const jwt = await signHostJWT({ hostKeypair: key, audience: BASE, issuer: agent } as never);
  const redeemed = await call(`/pairing/${agent}/redeem`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": network(), authorization: `Bearer ${jwt}` }, body: JSON.stringify({ code: started.body.code }) });
  expect(redeemed.status).toBe(200);
  const client = await runnerAgent(key, name);
  const activated = await dash(who, "POST", `/pairing/${agent}/activate`, { key_thumbprint: key.publicKey.kid }, as);
  expect(activated.status, activated.text).toBe(200);
  client.destroy();
  return agent;
}

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("an agent's work-log settings, through the gateway", () => {
  it("are its controller's and its admins', off by default, and never a bystander's", async () => {
    const admin = await signUp("W admin");
    const org = await newOrg(admin, "Org W");
    const controller = await joined(admin, org, "admin", "W controller");
    const agent = await pairedAgent(controller, org, "W1");
    // The controller stays its controller after they stop being an admin.
    expect((await setRole(admin, org, controller, "member")).status).toBe(200);
    const path = `/agents/${agent}/work-log-settings`;

    const first = await dash(controller, "GET", path);
    expect(first.status, first.text).toBe(200);
    expect(first.body).toEqual({ share_without_review: false, prompt_excerpts: false, runner_paired: true, set_by: null, set_at: null });

    // Neither can be turned on for a Runner-paired agent, by anyone (architect 2026-12-14): Runner never quotes a person,
    // and its sharing follows its owner's review on their machine. Setting both off is the controller's and the admins'.
    for (const body of [{ share_without_review: true, prompt_excerpts: false }, { share_without_review: false, prompt_excerpts: true }]) {
      expect((await dash(controller, "PUT", path, body)).code).toBe("not_allowed");
      expect((await dash(admin, "PUT", path, body)).code).toBe("not_allowed");
    }
    const off = await dash(controller, "PUT", path, { share_without_review: false, prompt_excerpts: false });
    expect(off.status, off.text).toBe(200);
    expect(off.body).toMatchObject({ share_without_review: false, prompt_excerpts: false, set_by: null });
    // A closed body.
    expect((await dash(controller, "PUT", path, { share_without_review: false, prompt_excerpts: false, extra: 1 })).code).toBe("invalid_argument");

    // Another member, who linked nothing, gets what anyone outside would, and can't state a link through the API's route.
    const bystander = await joined(admin, org, "member", "W bystander");
    expect((await dash(bystander, "GET", path)).code).toBe("agent_not_found");
    expect((await dash(bystander, "PUT", path, { share_without_review: false, prompt_excerpts: false })).code).toBe("agent_not_found");
    expect((await dash(controller, "PUT", `/v1${path}`, { share_without_review: false, prompt_excerpts: false })).status).toBe(404);
    expect((await dash(admin, "GET", path)).body).toMatchObject({ share_without_review: false, prompt_excerpts: false });
  });
});
