import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import worker, { verifiedEmailFor, type Env } from "../src/index";
import { CONFIGURED_BASE_URL, testPeopleAdmitted } from "../src/test-people";

// A person invitation (decision 241, CROSS-ORG-PEOPLE.md), through the real gateway and API: the gateway states the
// signed-in person's email on the preview and accept routes only when Better Auth's row marks it verified, and the API
// decides. A test person's address is sent only where the deployment admits test people.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

type Person = { cookie: string; id: string; personal: string; email: string };
const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });
async function dash(who: { cookie: string }, method: string, path: string, body?: unknown) {
  const res = await call(`/api${path}`, { method, headers: { cookie: who.cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k") }, body: body === undefined ? undefined : JSON.stringify(body) });
  const parsed = await res.json<any>();
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}
async function signUp(name = "Test person"): Promise<Person> {
  const email = `${unique("p")}@example.test`;
  const res = await call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email, password: "local-test-password-123", name }) });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const me = await dash({ cookie }, "GET", "/v1/me");
  return { cookie, id: me.body.id, personal: me.body.org_id, email };
}
const userId = (who: Person) => who.id.slice("per_".length);
const verify = (who: Person) => e.DB.prepare(`UPDATE "user" SET emailVerified = 1 WHERE id = ?`).bind(userId(who)).run();

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

async function invited(owner: Person, email: string) {
  const room = (await dash(owner, "POST", "/v1/workspaces", { name: "Independent Creator Demo" })).body.id as string;
  const version = (await dash(owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
  const made = await dash(owner, "POST", `/v1/workspaces/${room}/invitations`, { policy_version: version, invitee: { kind: "person", email: email.toUpperCase() } });
  expect(made.status, JSON.stringify(made.body)).toBe(200);
  return { room, token: made.body.token as string };
}

describe("a person invitation through the gateway", () => {
  it("is refused to an unverified email, then previewed and accepted once Better Auth's row says it's verified", async () => {
    const [owner, long] = [await signUp("Owner"), await signUp("Long")];
    const { room, token } = await invited(owner, long.email);
    for (const path of ["/v1/invitations/preview", "/v1/invitations/accept"]) {
      const refused = await dash(long, "POST", path, { token, org_id: long.personal });
      expect([refused.status, refused.code], path).toEqual([404, "invitation_not_found"]);
    }
    await verify(long);
    const preview = await dash(long, "POST", "/v1/invitations/preview", { token });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ workspace_id: room, invitee_kind: "person", role: "guest", orgs: [long.personal], invited_by: owner.id, invited_by_name: "Owner" });
    // The inviter's name only: no address of anyone's.
    expect(JSON.stringify(preview.body)).not.toContain("@example.test");
    // Someone else holding the link, verified, learns nothing.
    const other = await signUp("Forwarded to");
    await verify(other);
    expect((await dash(other, "POST", "/v1/invitations/preview", { token })).code).toBe("invitation_not_found");
    const accepted = await dash(long, "POST", "/v1/invitations/accept", { token, org_id: long.personal });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect((await dash(long, "GET", `/v1/workspaces/${room}`)).status).toBe(200);
    // Used: a second accept by anyone else is the same as a bad link.
    expect((await dash(other, "POST", "/v1/invitations/accept", { token, org_id: other.personal })).code).toBe("invitation_not_found");
    expect((await dash(long, "POST", `/v1/workspaces/${room}/leave`, {})).status).toBe(200);
    expect((await dash(long, "GET", `/v1/workspaces/${room}`)).code).toBe("access_revoked");
  });

  it("states a test person's address only where the deployment admits test people", async () => {
    const id = `e2e_${crypto.randomUUID().replaceAll("-", "")}`;
    const email = `${unique("t")}@e2e.podster.invalid`;
    await e.DB.prepare(`INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, 'Test', ?, 0, ?, ?)`).bind(id, email, Date.now(), Date.now()).run();
    expect(await verifiedEmailFor(e, id)).toBeUndefined();
    const admitted = { ...e, ENABLE_E2E_SIGNUP: "true", BASE_URL: "https://gateway-staging.podster.dev", E2E_SIGNUP_SECRET: "s".repeat(32) };
    expect(await verifiedEmailFor(admitted, id)).toBe(email);
    // Without the secret, or anywhere but staging's gateway, it isn't.
    expect(await verifiedEmailFor({ ...admitted, E2E_SIGNUP_SECRET: undefined }, id)).toBeUndefined();
    expect(await verifiedEmailFor({ ...admitted, BASE_URL: BASE }, id)).toBeUndefined();
    // Marked verified makes no difference to a test address outside such a deployment.
    await e.DB.prepare(`UPDATE "user" SET emailVerified = 1 WHERE id = ?`).bind(id).run();
    expect(await verifiedEmailFor(e, id)).toBeUndefined();
    expect(await verifiedEmailFor(e, "no-such-user")).toBeUndefined();
  });
});

// PR 1361's staging run: a test person's invitation never showed "Join workroom" on app-staging, because the application
// host's requests carry APP_URL as BASE_URL and admission read that. Admission is decided from the gateway's own
// configured origin, so the host a request names can't change it.
describe("a test person's invitation through either host", () => {
  const GATEWAY = "https://gateway-staging.podster.dev";
  const APP = "https://app-staging.podster.dev";
  const PRODUCTION = { BASE_URL: "https://gateway.podster.dev", APP_URL: "https://app.podster.dev" };
  const SECRET = "local-test-only-e2e-secret-0123456789";
  const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
  const unlimited = { idFromName: (name: string) => name, get: () => ({ take: async () => 0 }) };
  /** What staging's config gives the gateway. */
  const staging = { ...e, BASE_URL: GATEWAY, APP_URL: APP, ENABLE_PASSWORD_SIGNIN: undefined, ENABLE_E2E_SIGNUP: "true", E2E_SIGNUP_SECRET: SECRET, STRICT_COUNTER: unlimited };
  /** The same switch and secret with production's origins: test people must never be admitted there. */
  const production = { ...staging, ...PRODUCTION };
  const send = (env: object, url: string, init: RequestInit = {}) => worker.fetch(new Request(url, { redirect: "manual", ...init }), env as never, ctx);
  async function testPerson() {
    const res = await send(staging, `${GATEWAY}/api/auth/sign-up/e2e`, { method: "POST", headers: { authorization: `Bearer ${SECRET}` } });
    expect(res.status).toBe(200);
    const { email } = await res.json<{ email: string }>();
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    const me = await (await send(staging, `${APP}/api/v1/me`, { headers: { cookie } })).json<any>();
    return { cookie, email, id: me.id as string, personal: me.org_id as string };
  }
  async function ask(env: object, host: string, who: { cookie: string }, method: string, path: string, body?: unknown, origin = host) {
    const res = await send(env, `${host}/api${path}`, { method, headers: { cookie: who.cookie, origin, "content-type": "application/json", "idempotency-key": unique("k") }, body: body === undefined ? undefined : JSON.stringify(body) });
    const parsed = await res.json<any>().catch(() => null);
    return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
  }
  async function invitedTestPerson() {
    const [owner, invitee] = [await testPerson(), await testPerson()];
    const room = (await ask(staging, APP, owner, "POST", "/v1/workspaces", { name: "Independent Creator Demo" })).body.id as string;
    const version = (await ask(staging, APP, owner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
    const made = await ask(staging, APP, owner, "POST", `/v1/workspaces/${room}/invitations`, { policy_version: version, invitee: { kind: "person", email: invitee.email } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    return { room, invitee, token: made.body.token as string };
  }

  it("is previewed and accepted through the application host on staging's config", async () => {
    const { room, invitee, token } = await invitedTestPerson();
    const preview = await ask(staging, APP, invitee, "POST", "/v1/invitations/preview", { token });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ workspace_id: room, invitee_kind: "person" });
    const accepted = await ask(staging, APP, invitee, "POST", "/v1/invitations/accept", { token, org_id: invitee.personal });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    expect((await ask(staging, APP, invitee, "GET", `/v1/workspaces/${room}`)).status).toBe(200);
  });

  it("is previewed through the staging gateway's own host as before", async () => {
    const { room, invitee, token } = await invitedTestPerson();
    const preview = await ask(staging, GATEWAY, invitee, "POST", "/v1/invitations/preview", { token });
    expect(preview.status, JSON.stringify(preview.body)).toBe(200);
    expect(preview.body).toMatchObject({ workspace_id: room });
  });

  /** The env with its directory database recording each statement, to see that a request reached `verifiedEmailFor`. */
  function recording(env: typeof staging) {
    const statements: string[] = [];
    const DB = new Proxy(e.DB, {
      get(target, key) {
        if (key === "prepare") return (sql: string) => (statements.push(sql), target.prepare(sql));
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    return { env: { ...env, DB }, statements };
  }
  const EMAIL_READ = `SELECT email, emailVerified FROM "user" WHERE id = ?`;

  it("is never admitted on production's config, whichever host a request names", async () => {
    const { invitee, token } = await invitedTestPerson();
    const tries = [["/v1/invitations/preview", { token }], ["/v1/invitations/accept", { token, org_id: invitee.personal }]] as const;
    /** Each try passes the origin check and reaches `verifiedEmailFor`, so the refusal is admission's, not anything before it. */
    async function refusedByAdmission(env: typeof staging, host: string, origin: string) {
      const watched = recording(env);
      for (const [path, body] of tries) {
        watched.statements.length = 0;
        const refused = await ask(watched.env, host, invitee, "POST", path, body, origin);
        expect([refused.status, refused.code], `${host}${path}`).toEqual([404, "invitation_not_found"]);
        expect(watched.statements, `${host}${path}`).toContain(EMAIL_READ);
      }
    }
    // Production's application host.
    await refusedByAdmission(production, PRODUCTION.APP_URL, PRODUCTION.APP_URL);
    // Production's gateway host, and staging's two names sent to production's deployment as a forged Host would arrive,
    // each with the origin production's gateway accepts.
    for (const host of [PRODUCTION.BASE_URL, APP, GATEWAY]) await refusedByAdmission(production, host, PRODUCTION.BASE_URL);
    // An application host configured as staging's gateway name doesn't make a production gateway admit them either.
    await refusedByAdmission({ ...production, APP_URL: GATEWAY }, GATEWAY, GATEWAY);
  });
});

describe("testPeopleAdmitted", () => {
  const STAGING = "https://gateway-staging.podster.dev";
  const admitted = { ...e, ENABLE_E2E_SIGNUP: "true", BASE_URL: STAGING, E2E_SIGNUP_SECRET: "s".repeat(32) } as Env;

  it("reads the configured origin when it's kept, and BASE_URL when it isn't", () => {
    expect(testPeopleAdmitted(admitted)).toBe(true);
    // The application host's env: APP_URL in BASE_URL, staging's gateway kept under the symbol.
    expect(testPeopleAdmitted({ ...admitted, BASE_URL: "https://app-staging.podster.dev", [CONFIGURED_BASE_URL]: STAGING })).toBe(true);
    // The symbol wins over BASE_URL either way it mismatches.
    expect(testPeopleAdmitted({ ...admitted, [CONFIGURED_BASE_URL]: "https://gateway.podster.dev" })).toBe(false);
    expect(testPeopleAdmitted({ ...admitted, BASE_URL: "https://app.podster.dev", [CONFIGURED_BASE_URL]: "https://gateway.podster.dev" })).toBe(false);
  });

  it("needs the switch, staging's exact origin and a long enough secret", () => {
    expect(testPeopleAdmitted({ ...admitted, ENABLE_E2E_SIGNUP: undefined })).toBe(false);
    expect(testPeopleAdmitted({ ...admitted, ENABLE_E2E_SIGNUP: "1" })).toBe(false);
    for (const origin of ["https://gateway.podster.dev", `${STAGING}.evil.test`, "http://gateway-staging.podster.dev", "https://gateway.test"]) {
      expect(testPeopleAdmitted({ ...admitted, BASE_URL: origin }), origin).toBe(false);
      expect(testPeopleAdmitted({ ...admitted, BASE_URL: "https://app-staging.podster.dev", [CONFIGURED_BASE_URL]: origin }), origin).toBe(false);
    }
    // The path doesn't matter, only the origin.
    expect(testPeopleAdmitted({ ...admitted, BASE_URL: `${STAGING}/` })).toBe(true);
    expect(testPeopleAdmitted({ ...admitted, E2E_SIGNUP_SECRET: undefined })).toBe(false);
    expect(testPeopleAdmitted({ ...admitted, E2E_SIGNUP_SECRET: "" })).toBe(false);
    expect(testPeopleAdmitted({ ...admitted, E2E_SIGNUP_SECRET: "s".repeat(31) })).toBe(false);
  });
});
