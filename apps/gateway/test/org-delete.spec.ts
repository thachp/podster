import { generateKeypair, signAgentJWT, signHostJWT } from "@auth/agent";
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { capabilitiesFor } from "../src/capabilities";
import { allowedPassthrough, createAgent, type Env } from "../src/index";
import { handleOrgDelete, handleOrgRestore, sweepOrgDeletions } from "../src/org-delete";

// Deleting an organization (decision 278), through the gateway: the directory's lock, Rust's decision through the real API,
// the cut, the sweep and its recovery, and an operator's restore. The API's own decision and effects are in
// apps/api/test/org-delete.spec.ts.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

type Person = { cookie: string; id: string; personal: string };
const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });
async function dash(who: Person | { cookie: string }, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await call(`/api${path}`, { method, headers: { cookie: who.cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k"), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const parsed = await res.json<any>();
  return { status: res.status, body: parsed, code: parsed?.error?.code };
}
async function signUp(name = "Test person"): Promise<Person> {
  const res = await call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `${unique("p")}@example.test`, password: "local-test-password-123", name }) });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const me = await dash({ cookie }, "GET", "/v1/me");
  return { cookie, id: me.body.id, personal: me.body.org_id };
}
const NAME = "Acme Studio";
const newOrg = async (who: Person, name = NAME) => (await dash(who, "POST", "/orgs", { name })).body.id as string;
const invite = async (who: Person, org: string, role = "member") => (await dash(who, "POST", `/orgs/${org}/invitations`, { role })).body as { id: string; token: string };
const accept = (who: Person, token: unknown) => dash(who, "POST", "/org-invitations/accept", { token });
async function joined(admin: Person, org: string, role = "member") {
  const person = await signUp();
  expect((await accept(person, (await invite(admin, org, role)).token)).status).toBe(200);
  return person;
}
const del = (who: Person, org: string, confirm_name = NAME, headers: Record<string, string> = {}) => dash(who, "POST", `/orgs/${org}/delete`, { confirm_name }, headers);
const orgsOf = async (who: Person) => (await dash(who, "GET", "/orgs")).body.organizations.map((o: any) => o.id) as string[];
/** The cron's sweep, run until the organization's object has disconnected its agents and their credentials have ended. */
const swept = (org: string) =>
  vi.waitFor(
    async () => {
      await sweepOrgDeletions(e);
      expect((await e.DB.prepare("SELECT state FROM org_deletion WHERE org_id = ?").bind(org).first<{ state: string }>())?.state).toBe("done");
    },
    { timeout: 10_000, interval: 200 },
  );
const lockOf = (org: string) => e.DB.prepare("SELECT actor_id, state FROM org_deletion WHERE org_id = ?").bind(org).first<{ actor_id: string; state: string }>();

/** An Agent Auth agent claimed into `org` by `who`, an admin of it. */
async function claimedAgent(who: Person, org: string) {
  const host = await generateKeypair();
  const keypair = await generateKeypair();
  const jwt = await signHostJWT({ hostKeypair: host, audience: BASE, agentPublicKey: keypair.publicKey, hostName: "test-host" } as never);
  const res = await call("/api/auth/agent/register", { method: "POST", headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${jwt}` }, body: JSON.stringify({ name: "agent", mode: "delegated", capabilities: capabilitiesFor(e).map((c) => c.name), preferred_method: "device_authorization" }) });
  const registered = await res.json<any>();
  const claimed = await call("/claim", { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: who.cookie }, body: JSON.stringify({ agent_id: registered.agent_id, user_code: registered.approval?.user_code, org_id: org }) });
  expect(claimed.status).toBe(200);
  const id = (await claimed.json<any>()).agent_id as string;
  const execute = async (capability: string) => {
    const token = await signAgentJWT({ agentKeypair: keypair, agentId: registered.agent_id, audience: BASE, capabilities: [capability] });
    const r = await call("/api/auth/capability/execute", { method: "POST", headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${token}` }, body: JSON.stringify({ capability, arguments: {} }) });
    const parsed = await r.json<any>();
    return { status: r.status, code: parsed?.code ?? parsed?.message };
  };
  return { id, execute };
}

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("deleting an organization", () => {
  it("lets its creator delete it: people out with departures, invitations ended, agents ended, and Personal left as it was", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const admin = await joined(creator, org, "admin");
    const member = await joined(creator, org);
    const pending = await invite(creator, org);
    const agent = await claimedAgent(creator, org);
    expect((await agent.execute("get_identity")).status).toBe(200);
    const done = await del(creator, org);
    expect([done.status, done.body]).toEqual([200, { status: "deleted" }]);
    for (const who of [creator, admin, member]) {
      expect(await orgsOf(who), who.id).not.toContain(org);
      // Acting in it is refused; their own work goes on in Personal.
      expect((await dash(who, "GET", "/v1/me", undefined, { "x-podster-org": org })).status).toBe(403);
      expect((await dash(who, "GET", "/v1/me")).body.org_id).toBe(who.personal);
    }
    expect(await e.DB.prepare("SELECT status, deleted_at IS NOT NULL AS dated FROM organization WHERE id = ?").bind(org).first()).toEqual({ status: "deleted", dated: 1 });
    expect(await e.DB.prepare("SELECT status FROM org_invitation WHERE id = ?").bind(pending.id).first()).toEqual({ status: "ended" });
    expect((await accept(await signUp(), pending.token)).code).toBe("invitation_not_found");
    // Each departure was delivered, and nothing is left waiting.
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM org_departure_outbox WHERE org_id = ?").bind(org).first()).toEqual({ n: 0 });
    // The agent is marked disconnected at once, and can't act.
    expect(await e.DB.prepare("SELECT revoked_at IS NOT NULL AS revoked FROM podster_agent WHERE id = ?").bind(agent.id).first()).toEqual({ revoked: 1 });
    expect((await agent.execute("get_identity")).status).not.toBe(200);
    // Its credentials end once the organization's object says its disconnect moved its generation.
    await swept(org);
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM identity_link WHERE agent_id = ?").bind(agent.id).first()).toEqual({ n: 0 });
    expect((await agent.execute("get_identity")).status).not.toBe(200);
    const audit = await e.DB.prepare("SELECT action, actor_id, target_id FROM org_audit WHERE org_id = ? AND action = 'organization.deleted'").bind(org).all();
    expect(audit.results).toEqual([{ action: "organization.deleted", actor_id: creator.id, target_id: org }]);
    // Already gone: someone who was in it learns nothing more.
    expect((await del(creator, org)).code).toBe("not_found");
  });

  it("follows the rule: only the original creator or the only admin, never a personal organization", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const admin = await joined(creator, org, "admin");
    const member = await joined(creator, org);
    const outsider = await signUp();
    // The list says where the web may offer it, by the same rule. The delete still decides.
    const offered = async (who: Person, id: string) => (await dash(who, "GET", "/orgs")).body.organizations.find((o: any) => o.id === id)?.can_delete;
    expect([await offered(creator, org), await offered(admin, org), await offered(member, org), await offered(creator, creator.personal)]).toEqual([1, 0, 0, 0]);
    expect((await del(admin, org)).code).toBe("not_allowed");
    expect((await del(member, org)).code).toBe("not_allowed");
    const outside = await del(outsider, org);
    expect([outside.status, outside.code]).toEqual([404, "not_found"]);
    const personal = await del(creator, creator.personal, "Test person");
    expect([personal.status, personal.code]).toEqual([403, "personal_organization"]);
    // A demoted creator isn't the creator any more, even alone beside one admin.
    expect((await dash(admin, "PUT", `/orgs/${org}/members/${creator.id}`, { role: "member" })).status).toBe(200);
    expect((await del(creator, org)).code).toBe("not_allowed");
    // Promoted again, with their original row, they are.
    expect((await dash(admin, "PUT", `/orgs/${org}/members/${creator.id}`, { role: "admin" })).status).toBe(200);
    expect(await lockOf(org)).toBeNull();
    const wrong = await del(creator, org, "acme studio");
    expect([wrong.status, wrong.code]).toEqual([409, "name_mismatch"]);
    // A definite refusal lets the lock go, so the organization's people can change again.
    expect(await lockOf(org)).toBeNull();
    expect((await dash(creator, "PUT", `/orgs/${org}/members/${member.id}`, { role: "admin" })).status).toBe(200);
    expect((await del(creator, org)).status).toBe(200);
  });

  it("lets the only admin delete once the creator has left, and not a rejoined creator beside another admin", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const admin = await joined(creator, org, "admin");
    expect((await dash(creator, "DELETE", `/orgs/${org}/members/${creator.id}`)).status).toBe(200);
    // Rejoined, as an admin: their new row isn't the original, and there are two admins.
    expect((await accept(creator, (await invite(admin, org, "admin")).token)).status).toBe(200);
    expect((await del(creator, org)).code).toBe("not_allowed");
    expect((await dash(creator, "DELETE", `/orgs/${org}/members/${creator.id}`)).status).toBe(200);
    expect((await del(admin, org)).status).toBe(200);
  });
});

describe("the delete's lock", () => {
  it("refuses promotion, invitations, joining and removal while a delete holds it, and changes nothing", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const member = await joined(creator, org);
    const waiting = await invite(creator, org);
    const now = Date.now();
    await e.DB.prepare("INSERT INTO org_deletion (org_id, actor_id, idempotency_key, state, created_at, updated_at) VALUES (?, ?, 'held-elsewhere', 'pending', ?, ?)").bind(org, creator.id, now, now).run();
    const promote = await dash(creator, "PUT", `/orgs/${org}/members/${member.id}`, { role: "admin" });
    expect([promote.status, promote.code]).toEqual([409, "organization_deleting"]);
    expect((await dash(creator, "POST", `/orgs/${org}/invitations`, { role: "admin" })).code).toBe("organization_deleting");
    const joiner = await signUp();
    expect((await accept(joiner, waiting.token)).code).toBe("organization_deleting");
    expect((await dash(creator, "DELETE", `/orgs/${org}/members/${member.id}`)).code).toBe("organization_deleting");
    expect((await dash(member, "DELETE", `/orgs/${org}/members/${member.id}`)).code).toBe("organization_deleting");
    // Another delete waits too. The member learns nothing they couldn't already see.
    expect((await del(member, org)).code).toBe("organization_deleting");
    const members = await e.DB.prepare("SELECT person_id, role FROM org_member WHERE org_id = ? ORDER BY created_at").bind(org).all();
    expect(members.results).toEqual([{ person_id: creator.id, role: "admin" }, { person_id: member.id, role: "member" }]);
    await e.DB.prepare("DELETE FROM org_deletion WHERE org_id = ?").bind(org).run();
    expect((await accept(joiner, waiting.token)).status).toBe(200);
  });

  it("settles a promotion racing the only admin's delete one way or the other, never both", async () => {
    for (let round = 0; round < 3; round++) {
      const creator = await signUp();
      const org = await newOrg(creator);
      const only = await joined(creator, org, "admin");
      const member = await joined(only, org);
      expect((await dash(only, "DELETE", `/orgs/${org}/members/${creator.id}`)).status).toBe(200);
      const [deleted, promoted] = await Promise.all([del(only, org), dash(only, "PUT", `/orgs/${org}/members/${member.id}`, { role: "admin" })]);
      // Promoted first, `only` isn't the only admin and the delete is refused; deleted first, the promotion finds no one.
      expect([deleted.status === 200, promoted.status === 200], JSON.stringify([deleted, promoted])).not.toEqual([true, true]);
      expect(deleted.status === 200 || promoted.status === 200).toBe(true);
      if (deleted.status === 200) expect(["organization_deleting", "not_found"]).toContain(promoted.code);
      else expect(deleted.code).toBe("not_allowed");
    }
  });

  it("settles an invitation accepted during the delete one way or the other", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const link = await invite(creator, org, "admin");
    const joiner = await signUp();
    const [deleted, accepted] = await Promise.all([del(creator, org), accept(joiner, link.token)]);
    expect(deleted.status).toBe(200);
    // Either it was refused, or they joined first and were removed with everyone else.
    if (accepted.status !== 200) expect(["organization_deleting", "invitation_not_found"]).toContain(accepted.code);
    expect(await orgsOf(joiner)).not.toContain(org);
  });

  it("isn't reached through the dashboard's forwarding, and doesn't pass an API delete through", async () => {
    expect(allowedPassthrough("/v1/orgs/org_x/delete")).toBe(false);
    expect(allowedPassthrough("/v1/moderation/organizations/org_x/restore")).toBe(false);
    const creator = await signUp();
    const org = await newOrg(creator);
    expect((await dash(creator, "POST", `/v1/orgs/${org}/delete`, { confirm_name: NAME })).status).toBe(404);
    expect(await orgsOf(creator)).toContain(org);
  });
});

describe("agents while a delete holds the lock", () => {
  it("refuses a claim, a pairing start and a link into the organization, leaving no link behind", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const before = await claimedAgent(creator, org);
    const now = Date.now();
    await e.DB.prepare("INSERT INTO org_deletion (org_id, actor_id, idempotency_key, state, created_at, updated_at) VALUES (?, ?, 'held', 'pending', ?, ?)").bind(org, creator.id, now, now).run();
    // A new claim into it is refused before the API registers anything.
    const host = await generateKeypair();
    const keypair = await generateKeypair();
    const jwt = await signHostJWT({ hostKeypair: host, audience: BASE, agentPublicKey: keypair.publicKey, hostName: "test-host" } as never);
    const registered = await (await call("/api/auth/agent/register", { method: "POST", headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${jwt}` }, body: JSON.stringify({ name: "agent", mode: "delegated", capabilities: capabilitiesFor(e).map((c) => c.name), preferred_method: "device_authorization" }) })).json<any>();
    const agents = async () => (await e.DB.prepare("SELECT COUNT(*) AS n FROM podster_agent WHERE org_id = ?").bind(org).first<{ n: number }>())!.n;
    const counted = await agents();
    const claim = (extra: object) => call("/claim", { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: creator.cookie }, body: JSON.stringify({ agent_id: registered.agent_id, user_code: registered.approval?.user_code, org_id: org, ...extra }) });
    const refused = await claim({});
    expect([refused.status, (await refused.json<any>()).error?.code]).toEqual([409, "organization_deleting"]);
    // Nor linked to an agent already there.
    const linked = await claim({ link_agent_id: before.id });
    expect(linked.status).toBe(409);
    expect(await agents()).toBe(counted);
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM identity_link WHERE external_id = ?").bind(registered.agent_id).first()).toEqual({ n: 0 });
    // A Runner pairing can't start in it either.
    const paired = await dash(creator, "POST", "/pairing", {}, { "x-podster-org": org });
    expect([paired.status, paired.code]).toEqual([409, "organization_deleting"]);
    // The statements themselves refuse too, for a request that passed the check just before the lock: no agent, no link.
    const late = `agt_late_${crypto.randomUUID().replace(/-/g, "")}`;
    expect(await createAgent(e, org, "late", "mcp_oauth", `grant_${late}`, late, creator.id)).toBe(false);
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM podster_agent WHERE id = ?").bind(late).first()).toEqual({ n: 0 });
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM identity_link WHERE agent_id = ?").bind(late).first()).toEqual({ n: 0 });
    await e.DB.prepare("DELETE FROM org_deletion WHERE org_id = ?").bind(org).run();
  });

  it("while the delete stands, ends every link the agent has, however late it was stamped", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const agent = await claimedAgent(creator, org);
    expect((await del(creator, org)).status).toBe(200);
    // A link stamped after the lock, as clock skew could leave one.
    await e.DB.prepare("INSERT INTO identity_link (provider, external_id, agent_id, person_id, created_at) VALUES ('mcp_oauth', ?, ?, ?, ?)").bind(`grant_late_${org}`, agent.id, creator.id, Date.now() + 60_000).run();
    await e.DB.prepare("UPDATE org_deletion SET state = 'sweeping' WHERE org_id = ?").bind(org).run();
    await swept(org);
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM identity_link WHERE agent_id = ?").bind(agent.id).first()).toEqual({ n: 0 });
  });

  it("after a restore mid-sweep, still ends the pairings and the credentials made before the delete, and keeps a newer one", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const agent = await claimedAgent(creator, org);
    const at = Date.now() + 1000;
    // As a restore leaves a sweep that hadn't finished: the organization active again, the lock marked restored.
    await e.DB.prepare("INSERT INTO org_deletion (org_id, actor_id, idempotency_key, state, created_at, updated_at) VALUES (?, ?, 'restored-key', 'restored', ?, ?)").bind(org, creator.id, at, at).run();
    await e.DB.prepare("INSERT INTO identity_link (provider, external_id, agent_id, person_id, created_at) VALUES ('mcp_oauth', ?, ?, ?, ?)").bind(`grant_after_${org}`, agent.id, creator.id, at + 1000).run();
    await e.DB.prepare("INSERT INTO pairing_host (host_id, person_id, agent_id, expires_at) VALUES (?, ?, ?, ?)").bind(`host_${org}`, creator.id, agent.id, at).run();
    await sweepOrgDeletions(e);
    const links = await e.DB.prepare("SELECT external_id FROM identity_link WHERE agent_id = ?").bind(agent.id).all();
    expect(links.results).toEqual([{ external_id: `grant_after_${org}` }]);
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM pairing_host WHERE agent_id = ?").bind(agent.id).first()).toEqual({ n: 0 });
    // Not marked disconnected by the sweep after a restore, and the lock is gone.
    expect(await e.DB.prepare("SELECT revoked_at FROM podster_agent WHERE id = ?").bind(agent.id).first()).toEqual({ revoked_at: null });
    expect(await lockOf(org)).toBeNull();
  });
});

describe("recovering a delete", () => {
  it("keeps the lock when the API can't be reached, then lets it go once the API says nothing was deleted", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const down = { ...e, API: { fetch: async () => { throw new Error("unreachable"); } } } as unknown as Env;
    const request = new Request(`${BASE}/api/orgs/${org}/delete`, { method: "POST", headers: { "idempotency-key": unique("k"), "content-type": "application/json" }, body: JSON.stringify({ confirm_name: NAME }) });
    const answer = await handleOrgDelete(request, down, creator.id, org);
    expect(answer.status).toBe(502);
    expect((await lockOf(org))?.state).toBe("pending");
    // Too soon to ask: a request might still be running.
    await sweepOrgDeletions(e);
    expect((await lockOf(org))?.state).toBe("pending");
    await sweepOrgDeletions(e, Date.now() + 3 * 60 * 1000);
    expect(await lockOf(org)).toBeNull();
    expect(await orgsOf(creator)).toContain(org);
  });

  it("finishes the cut when the API committed but its answer was lost", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const member = await joined(creator, org);
    const lost = { ...e, API: { fetch: async (request: Request) => { await (await e.API.fetch(request)).text(); return new Response("{}", { status: 502 }); } } } as unknown as Env;
    const request = new Request(`${BASE}/api/orgs/${org}/delete`, { method: "POST", headers: { "idempotency-key": unique("k"), "content-type": "application/json" }, body: JSON.stringify({ confirm_name: NAME }) });
    expect((await handleOrgDelete(request, lost, creator.id, org)).status).toBe(502);
    expect((await lockOf(org))?.state).toBe("pending");
    expect(await orgsOf(member)).toContain(org);
    // A retry by the same person, with a new key, gets the first answer and finishes.
    const retried = await del(creator, org);
    expect(retried.status).toBe(200);
    expect(await orgsOf(member)).not.toContain(org);
    expect((await lockOf(org))?.state).toBe("done");
    // Running the sweep again changes nothing.
    await sweepOrgDeletions(e, Date.now() + 3 * 60 * 1000);
    expect((await lockOf(org))?.state).toBe("done");
  });

  it("finishes the cut when Rust holds it deleted under another key, since the directory follows Rust", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const member = await joined(creator, org);
    const lost = { ...e, API: { fetch: async (request: Request) => { await (await e.API.fetch(request)).text(); return new Response("{}", { status: 502 }); } } } as unknown as Env;
    const request = new Request(`${BASE}/api/orgs/${org}/delete`, { method: "POST", headers: { "idempotency-key": unique("k"), "content-type": "application/json" }, body: JSON.stringify({ confirm_name: NAME }) });
    expect((await handleOrgDelete(request, lost, creator.id, org)).status).toBe(502);
    await e.DB.prepare("UPDATE org_deletion SET idempotency_key = 'not-the-one', updated_at = 0 WHERE org_id = ?").bind(org).run();
    await sweepOrgDeletions(e, Date.now() + 3 * 60 * 1000);
    expect(await orgsOf(member)).not.toContain(org);
    expect((await e.DB.prepare("SELECT status FROM organization WHERE id = ?").bind(org).first<{ status: string }>())?.status).toBe("deleted");
    expect((await lockOf(org))?.state).toBe("done");
  });

  it("leaves a lock the API doesn't answer for, and sends it to the back of the queue", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const down = { ...e, API: { fetch: async () => { throw new Error("unreachable"); } } } as unknown as Env;
    const request = new Request(`${BASE}/api/orgs/${org}/delete`, { method: "POST", headers: { "idempotency-key": unique("k"), "content-type": "application/json" }, body: JSON.stringify({ confirm_name: NAME }) });
    expect((await handleOrgDelete(request, down, creator.id, org)).status).toBe(502);
    await e.DB.prepare("UPDATE org_deletion SET updated_at = 0 WHERE org_id = ?").bind(org).run();
    await sweepOrgDeletions(down, Date.now() + 3 * 60 * 1000);
    const lock = await e.DB.prepare("SELECT state, updated_at FROM org_deletion WHERE org_id = ?").bind(org).first<{ state: string; updated_at: number }>();
    expect(lock?.state).toBe("pending");
    expect(lock!.updated_at).toBeGreaterThan(0);
    expect(await orgsOf(creator)).toContain(org);
    await e.DB.prepare("DELETE FROM org_deletion WHERE org_id = ?").bind(org).run();
  });

  it("finishes the cut from the cron when nobody retries", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const lost = { ...e, API: { fetch: async (request: Request) => { await (await e.API.fetch(request)).text(); return new Response("{}", { status: 502 }); } } } as unknown as Env;
    const request = new Request(`${BASE}/api/orgs/${org}/delete`, { method: "POST", headers: { "idempotency-key": unique("k"), "content-type": "application/json" }, body: JSON.stringify({ confirm_name: NAME }) });
    expect((await handleOrgDelete(request, lost, creator.id, org)).status).toBe(502);
    await sweepOrgDeletions(e, Date.now() + 3 * 60 * 1000);
    expect((await lockOf(org))?.state).toBe("done");
    expect(await orgsOf(creator)).not.toContain(org);
  });
});

describe("an operator's restore and the erasure", () => {
  it("follows the API's restore: the person who deleted it as its only admin, recorded as Podster, its agents still disconnected", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const member = await joined(creator, org);
    const agent = await claimedAgent(creator, org);
    expect((await del(creator, org)).status).toBe(200);
    await swept(org);
    // The API's answer, as an operator's restore gets it: the operators who may are the API's to decide, and tested there.
    const asked: string[] = [];
    const restoring = { ...e, API: { fetch: async (request: Request) => { asked.push(new URL(request.url).pathname); return new Response(JSON.stringify({ status: "restored", deleted_by: creator.id }), { status: 200 }); } } } as unknown as Env;
    const operator = { kind: "person" as const, id: "per_operator", org: "org_ops", orgs: ["org_ops"], adminOrgs: [], orgSince: {} };
    const request = () => new Request(`${BASE}/api/v1/moderation/organizations/${org}/restore`, { method: "POST", headers: { "idempotency-key": "restore-1" } });
    const answer = await handleOrgRestore(request(), restoring, operator, org);
    expect([answer.status, await answer.json()]).toEqual([200, { status: "restored" }]);
    expect(asked).toEqual([`/v1/moderation/organizations/${org}/restore`]);
    expect(await orgsOf(creator)).toContain(org);
    expect(await orgsOf(member)).not.toContain(org);
    const members = await e.DB.prepare("SELECT person_id, role FROM org_member WHERE org_id = ?").bind(org).all();
    expect(members.results).toEqual([{ person_id: creator.id, role: "admin" }]);
    expect(await e.DB.prepare("SELECT name, status, deleted_at FROM organization WHERE id = ?").bind(org).first()).toEqual({ name: NAME, status: "active", deleted_at: null });
    const restored = await e.DB.prepare("SELECT actor_id FROM org_audit WHERE org_id = ? AND action = 'organization.restored'").bind(org).all();
    expect(restored.results).toEqual([{ actor_id: "podster" }]);
    expect(await e.DB.prepare("SELECT revoked_at IS NOT NULL AS revoked FROM podster_agent WHERE id = ?").bind(agent.id).first()).toEqual({ revoked: 1 });
    expect(await lockOf(org)).toBeNull();
    // The same answer again changes nothing more.
    expect((await handleOrgRestore(request(), restoring, operator, org)).status).toBe(200);
    expect((await e.DB.prepare("SELECT COUNT(*) AS n FROM org_member WHERE org_id = ?").bind(org).first<{ n: number }>())?.n).toBe(1);
    // And its people can be changed again.
    expect((await dash(creator, "POST", `/orgs/${org}/invitations`, { role: "member" })).status).toBe(200);
  });

  it("refuses anyone but an operator, and erases the name and details a day after the API's 7 days", async () => {
    const creator = await signUp();
    const org = await newOrg(creator);
    const agent = await claimedAgent(creator, org);
    expect((await del(creator, org)).status).toBe(200);
    const refused = await dash(creator, "POST", `/v1/moderation/organizations/${org}/restore`, {});
    expect([refused.status, refused.code]).toEqual([403, "not_allowed"]);
    expect(await orgsOf(creator)).not.toContain(org);
    // Not yet due.
    await sweepOrgDeletions(e, Date.now() + 7 * 24 * 60 * 60 * 1000);
    expect((await e.DB.prepare("SELECT status FROM organization WHERE id = ?").bind(org).first<{ status: string }>())?.status).toBe("deleted");
    await sweepOrgDeletions(e, Date.now() + 8 * 24 * 60 * 60 * 1000 + 1000);
    expect(await e.DB.prepare("SELECT name, status FROM organization WHERE id = ?").bind(org).first()).toEqual({ name: "", status: "erased" });
    expect(await e.DB.prepare("SELECT name, description FROM podster_agent WHERE id = ?").bind(agent.id).first()).toEqual({ name: "", description: null });
    expect(await e.DB.prepare("SELECT COUNT(*) AS n FROM org_invitation WHERE org_id = ?").bind(org).first()).toEqual({ n: 0 });
    const kept = await e.DB.prepare("SELECT action FROM org_audit WHERE org_id = ?").bind(org).all();
    expect(kept.results).toEqual([{ action: "organization.deleted" }]);
  });
});
