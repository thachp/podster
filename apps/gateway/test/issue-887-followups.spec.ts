// Issue 887's staging follow-ups (docs/887-staging-check.md), through the real gateway and API: an agent's owner who is
// no longer an admin disconnects it, the invitation page names its inviter, and an organization declines an invitation.
import { AgentAuthClient, generateKeypair, MemoryStorage, signHostJWT, type Keypair } from "@auth/agent";
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { agentLinkOf, type Env } from "../src/index";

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

const revokedAt = async (agent: string) => (await e.DB.prepare(`SELECT revoked_at FROM podster_agent WHERE id = ?`).bind(agent).first<{ revoked_at: number | null }>())?.revoked_at ?? null;

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("an agent's owner who is no longer an admin", () => {
  it("disconnects their own agent, and only that; another member and a former member can't", async () => {
    const admin = await signUp("B admin");
    const org = await newOrg(admin, "Org B");
    const ownerOf = await joined(admin, org, "admin", "B member");
    const agent = await pairedAgent(ownerOf, org, "B3");
    expect((await setRole(admin, org, ownerOf, "member")).status).toBe(200);
    // The directory states the link from its own rows, for this person and this agent only.
    expect(await agentLinkOf(e, ownerOf.id, agent)).toEqual({ agent, since: expect.any(Number) });
    expect(await agentLinkOf(e, admin.id, agent)).toBeUndefined();

    // Another member, who linked nothing, gets what anyone outside would.
    const bystander = await joined(admin, org, "member", "Bystander");
    // The directory's display-only flag (ruling 69) says the same, to each person about themselves only.
    const linked = async (who: Person) => ((await (await call("/api/agents", { headers: { cookie: who.cookie } })).json<any>()).agents as { id: string; linked_by_you: unknown }[]).find((row) => row.id === agent)?.linked_by_you;
    expect(await linked(ownerOf)).toBe(true);
    expect(await linked(admin)).toBe(false);
    expect(await linked(bystander)).toBe(false);
    expect((await dash(bystander, "POST", `/agents/${agent}/disconnect`)).code).toBe("agent_not_found");
    // The owner still can't read it or reconnect it: only the disconnect is theirs.
    expect((await dash(ownerOf, "GET", `/agents/${agent}`)).code).toBe("agent_not_found");
    // A person can't state a link themselves: the API's own agent routes aren't forwarded.
    expect((await dash(ownerOf, "POST", `/v1/agents/${agent}/disconnect`)).status).toBe(404);

    const off = await dash(ownerOf, "POST", `/agents/${agent}/disconnect`);
    expect(off.status, off.text).toBe(200);
    expect(off.body).toMatchObject({ id: agent, status: "disconnected" });
    expect(await revokedAt(agent)).not.toBeNull();
    expect((await dash(ownerOf, "POST", `/agents/${agent}/reconnect`)).code).toBe("agent_not_found");
    expect((await dash(admin, "GET", `/agents/${agent}`)).body.status).toBe("disconnected");
    // Disconnecting ends the link, so the flag goes with it.
    expect(await linked(ownerOf)).toBe(false);
  });

  it("can't disconnect it after leaving the organization", async () => {
    const admin = await signUp("B admin");
    const org = await newOrg(admin, "Org B");
    const ownerOf = await joined(admin, org, "admin", "B member");
    const agent = await pairedAgent(ownerOf, org, "B4");
    expect((await dash(admin, "DELETE", `/orgs/${org}/members/${ownerOf.id}`)).status).toBe(200);
    expect(await agentLinkOf(e, ownerOf.id, agent)).toBeUndefined();
    expect((await dash(ownerOf, "POST", `/agents/${agent}/disconnect`, undefined, { "x-podster-org": ownerOf.personal })).code).toBe("agent_not_found");
    expect(await revokedAt(agent)).toBeNull();
  });
});

describe("an organization's invitation, through the gateway", () => {
  async function invited(roomOwner: Person, body: Record<string, unknown>) {
    const room = (await dash(roomOwner, "POST", "/v1/workspaces", { name: "Cross-org room" })).body.id as string;
    const version = (await dash(roomOwner, "GET", `/v1/workspaces/${room}`)).body.policy_version;
    const made = await dash(roomOwner, "POST", `/v1/workspaces/${room}/invitations`, { policy_version: version, ...body });
    expect(made.status, made.text).toBe(200);
    return { room, id: made.body.id as string, token: made.body.token as string };
  }

  it("names its inviter on a link for one organization or one agent, never on a link for any organization", async () => {
    const roomOwner = await signUp("Priya Shah");
    const admin = await signUp("B admin");
    const org = await newOrg(admin, "Org B");
    const agent = await pairedAgent(admin, org, "B1");
    const bound = await invited(roomOwner, { invitee: { kind: "agent", agent_id: agent } });
    const shown = await dash(admin, "POST", "/v1/invitations/preview", { token: bound.token });
    expect(shown.status, shown.text).toBe(200);
    expect(shown.body).toMatchObject({ invitee_kind: "agent", invited_by: roomOwner.id, invited_by_name: "Priya Shah" });
    const named = await invited(roomOwner, { invited_org_id: org });
    expect((await dash(admin, "POST", "/v1/invitations/preview", { token: named.token })).body).toMatchObject({ invited_by_name: "Priya Shah" });
    // A link any organization's admin may hold says nothing more than its inviter's ID.
    const open = await invited(roomOwner, {});
    const anyone = await dash(admin, "POST", "/v1/invitations/preview", { token: open.token });
    expect(anyone.status).toBe(200);
    expect(anyone.body.invited_by_name).toBeNull();
  });

  it("is declined by the agent's organization's admin, shows declined on the room's list, and a fresh one can be sent", async () => {
    const roomOwner = await signUp("Room owner");
    const admin = await signUp("B admin");
    const org = await newOrg(admin, "Org B");
    const agent = await pairedAgent(admin, org, "B2");
    const first = await invited(roomOwner, { invitee: { kind: "agent", agent_id: agent } });
    const done = await dash(admin, "POST", "/v1/invitations/decline", { token: first.token, org_id: org });
    expect([done.status, done.body], done.text).toEqual([200, { status: "declined" }]);
    const listed = (await dash(roomOwner, "GET", `/v1/workspaces/${first.room}/invitations`)).body.invitations;
    expect(listed).toEqual([expect.objectContaining({ id: first.id, status: "declined", invitee_agent_id: agent })]);
    expect((await dash(admin, "POST", "/v1/invitations/accept", { token: first.token, org_id: org, agents: [agent] })).code).toBe("invitation_not_found");
    const version = (await dash(roomOwner, "GET", `/v1/workspaces/${first.room}`)).body.policy_version;
    const again = await dash(roomOwner, "POST", `/v1/workspaces/${first.room}/invitations`, { policy_version: version, invitee: { kind: "agent", agent_id: agent } });
    expect(again.status, again.text).toBe(200);
    expect((await dash(roomOwner, "GET", `/v1/workspaces/${first.room}/invitations`)).body.invitations).toEqual([expect.objectContaining({ id: again.body.id, status: "pending" })]);
  });

  it("records the decline in the declining organization's own audit log, naming its admin by ID, once", async () => {
    const roomOwner = await signUp("Room owner");
    const admin = await signUp("B admin");
    const org = await newOrg(admin, "Org B");
    const member = await joined(admin, org, "member", "B member");
    const agent = await pairedAgent(admin, org, "B3");
    const sent = await invited(roomOwner, { invitee: { kind: "agent", agent_id: agent } });
    const declines = async () => (await dash(admin, "GET", `/orgs/${org}/audit`)).body.entries.filter((entry: { action: string }) => entry.action === "workroom_invitation.declined");
    // Someone who may not decline it records nothing.
    expect((await dash(member, "POST", "/v1/invitations/decline", { token: sent.token, org_id: org })).code).toBe("not_allowed");
    expect(await declines()).toEqual([]);
    expect((await dash(admin, "POST", "/v1/invitations/decline", { token: sent.token, org_id: org })).body).toEqual({ status: "declined" });
    const recorded = await declines();
    expect(recorded).toEqual([{ id: expect.stringMatching(/^oau_/), actor_id: admin.id, action: "workroom_invitation.declined", target_id: sent.id, role: null, created_at: expect.any(Number) }]);
    // A retry the API answers the same way records nothing new.
    expect((await dash(admin, "POST", "/v1/invitations/decline", { token: sent.token, org_id: org })).body).toEqual({ status: "declined" });
    expect(await declines()).toEqual(recorded);
    // The room's own audit still names no one (ruling 64), and the room owner's organization records nothing.
    expect((await dash(roomOwner, "GET", `/orgs/${roomOwner.personal}/audit`)).body.entries.filter((entry: { action: string }) => entry.action === "workroom_invitation.declined")).toEqual([]);
  });

  it("records a link for any organization as declined only by the organization that declined it", async () => {
    const roomOwner = await signUp("Room owner");
    const adminB = await signUp("B admin");
    const orgB = await newOrg(adminB, "Org B");
    const adminC = await signUp("C admin");
    const orgC = await newOrg(adminC, "Org C");
    const open = await invited(roomOwner, {});
    const declines = async (who: Person, org: string) => (await dash(who, "GET", `/orgs/${org}/audit`)).body.entries.filter((entry: { action: string }) => entry.action === "workroom_invitation.declined");
    expect((await dash(adminB, "POST", "/v1/invitations/decline", { token: open.token, org_id: orgB })).body).toEqual({ status: "declined" });
    // Another organization's admin, who could have declined it while it was pending, gets no 200 and no row.
    expect((await dash(adminC, "POST", "/v1/invitations/decline", { token: open.token, org_id: orgC })).code).toBe("invitation_not_found");
    expect(await declines(adminC, orgC)).toEqual([]);
    expect(await declines(adminB, orgB)).toEqual([expect.objectContaining({ actor_id: adminB.id, target_id: open.id })]);
  });
});
