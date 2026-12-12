import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// An organization's invitation bound to one agent (issue 887, phase 2; the architect's rulings of 2026-12-03). The room's
// manager names the agent by an ID they already know. Only an admin of that agent's organization may see what the link
// offers or accept it, and only for that agent. A wrong agent, a wider choice, or anyone else gets the same `not_allowed`
// a missing or disconnected agent gets, so agent IDs can't be probed through the link.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; orgs?: string[]; adminOrgs?: string[] };
const ROOM_ORG = "org_ai_room";
const B = "org_ai_b";
const C = "org_ai_c";
const OWNER: Who = { id: "per_AiOwner", kind: "person", org: ROOM_ORG, adminOrgs: [ROOM_ORG] };
const ADMIN_B: Who = { id: "per_AiAdminB", kind: "person", org: B, adminOrgs: [B] };
// The agent's owner who isn't an admin of its organization.
const MEMBER_B: Who = { id: "per_AiMemberB", kind: "person", org: B };
const ADMIN_C: Who = { id: "per_AiAdminC", kind: "person", org: C, adminOrgs: [C] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const orgs = who.orgs ?? [who.org];
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: 1 } : { orgs, admin_orgs: who.adminOrgs ?? [], org_since: Object.fromEntries(orgs.map((o) => [o, 1])) }) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `ai-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

async function room() {
  const made = await api(OWNER, "POST", "/v1/workspaces", { name: "Agent invitations" });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version as number;

let agents = 0;
/** A fresh agent of `org`, registered by its admin. */
async function agentOf(org: string): Promise<Who> {
  const who: Who = { id: `agt_ai_${++agents}_${crypto.randomUUID().slice(0, 6)}`, org };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${who.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion({ id: `per_reg_${org}`, kind: "person", org, adminOrgs: [org] }) }, body: JSON.stringify({ org_id: org, name: who.id }) });
  expect(res.status, "register").toBe(200);
  return who;
}

const invite = async (id: string, agent: string, extra: object = {}) =>
  api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { policy_version: await version(id), invitee: { kind: "agent", agent_id: agent }, ...extra });
const preview = (who: Who, token: string) => api(who, "POST", "/v1/invitations/preview", { token });
const accept = (who: Who, token: string, org: string, chosen: string[]) => api(who, "POST", "/v1/invitations/accept", { token, org_id: org, agents: chosen });
const memberRow = (id: string, principal: string) => inRoom(id, (sql) => sql.exec("SELECT kind, org_id, role, revoked_at FROM member WHERE principal_id = ?", principal).toArray()[0] as any);
/** Every event the room holds, as text, to show no agent ID from an invitation reached one. */
const events = (id: string) => inRoom(id, (sql) => JSON.stringify(sql.exec("SELECT * FROM event").toArray()));

describe("an invitation bound to one agent", () => {
  it("is made by the room's manager with an ID they know, listed to them with that ID, and audited by ID only", async () => {
    const id = await room();
    const agent = await agentOf(B);
    const made = await invite(id, agent.id, { role: "member" });
    expect(made.status, made.text).toBe(200);
    expect(made.body).toMatchObject({ invitee_kind: "agent", agent_id: agent.id, role: "member", token: expect.stringMatching(/^inv_/) });
    const listed = (await api(OWNER, "GET", `/v1/workspaces/${id}/invitations`)).body.invitations;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: made.body.id, invitee_kind: "agent", invitee_agent_id: agent.id, invitee_email: null, invited_org_id: null });
    // An ID that is nobody's answers the same: the room looks nothing up.
    const ghost = await invite(id, "agt_ai_nobody");
    expect([ghost.status, ghost.body.invitee_kind]).toEqual([200, "agent"]);
    const audited = await inRoom(id, (sql) => sql.exec("SELECT new_json FROM audit_event WHERE action = 'invitation.created' AND target_id = ?", made.body.id).one().new_json);
    expect(JSON.parse(audited)).toEqual({ invitee_kind: "agent", agent_id: agent.id, role: "member", invited_org_id: null, work_role_id: null });
    expect(await events(id)).not.toContain(agent.id);
    // A person who isn't a manager can't make one.
    const stranger = await api(ADMIN_B, "POST", `/v1/workspaces/${id}/invitations`, { policy_version: await version(id), invitee: { kind: "agent", agent_id: agent.id } });
    expect(stranger.status).not.toBe(200);
    // The body must name an agent and nothing else.
    for (const invitee of [{ kind: "agent" }, { kind: "agent", agent_id: "not an id" }, { kind: "agent", agent_id: agent.id, email: "x@example.com" }]) {
      expect((await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { policy_version: await version(id), invitee })).code, JSON.stringify(invitee)).toBe("invalid_argument");
    }
  });

  it("shows what it offers only to people of the agent's organization, and only for that organization", async () => {
    const id = await room();
    const agent = await agentOf(B);
    const { token } = (await invite(id, agent.id)).body;
    const shown = await preview(ADMIN_B, token);
    expect(shown.status, shown.text).toBe(200);
    expect(shown.body).toMatchObject({ workspace_id: id, invitee_kind: "agent", agent_id: agent.id, invited_org_id: B, role: "guest" });
    // The agent's owner who isn't an admin sees it too, and is told to ask an admin; only an admin accepts.
    expect((await preview(MEMBER_B, token)).status).toBe(200);
    // Anyone else learns nothing, as from any bad link.
    expect((await preview(ADMIN_C, token)).code).toBe("invitation_not_found");
    expect((await preview(OWNER, token)).code).toBe("invitation_not_found");
    // A link naming another organization than the agent's shows nothing to anyone.
    const crossed = (await invite(id, (await agentOf(B)).id, { invited_org_id: C })).body.token;
    expect((await preview(ADMIN_B, crossed)).code).toBe("invitation_not_found");
    expect((await preview(ADMIN_C, crossed)).code).toBe("invitation_not_found");
    // A link to an ID that is nobody's shows nothing either.
    const ghost = (await invite(id, "agt_ai_ghost")).body.token;
    expect((await preview(ADMIN_B, ghost)).code).toBe("invitation_not_found");
  });

  it("is accepted only by an admin of the agent's organization, for that agent alone; everything else is the same not_allowed", async () => {
    const id = await room();
    const [agent, sibling, elsewhere] = [await agentOf(B), await agentOf(B), await agentOf(C)];
    const { token } = (await invite(id, agent.id)).body;
    const refusals = [
      // Another agent of the same organization, or the agent with another.
      await accept(ADMIN_B, token, B, [sibling.id]),
      await accept(ADMIN_B, token, B, [agent.id, sibling.id]),
      // The agent's owner who isn't an admin.
      await accept(MEMBER_B, token, B, [agent.id]),
      // An admin of another organization, naming the bound agent or their own.
      await accept(ADMIN_C, token, C, [agent.id]),
      await accept(ADMIN_C, token, C, [elsewhere.id]),
      // An ID that is nobody's.
      await accept(ADMIN_B, token, B, ["agt_ai_nobody"]),
    ];
    expect(refusals.map((r) => [r.status, r.code])).toEqual(refusals.map(() => [403, "not_allowed"]));
    for (const who of [sibling, elsewhere]) expect(await memberRow(id, who.id)).toBeUndefined();
    // The invitation is still open after all of that.
    const done = await accept(ADMIN_B, token, B, [agent.id]);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toEqual({ status: "accepted", agents: [agent.id] });
    expect(await memberRow(id, agent.id)).toMatchObject({ kind: "agent", org_id: B, role: "guest", revoked_at: null });
    // Used once.
    expect((await accept(ADMIN_B, token, B, [sibling.id])).code).toBe("invitation_not_found");
  });

  it("answers an empty or too-large choice with the same 400 whether or not the link is bound to an agent", async () => {
    const id = await room();
    const agent = await agentOf(B);
    const bound = (await invite(id, agent.id)).body.token;
    const unbound = (await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { policy_version: await version(id), invited_org_id: B })).body.token;
    const many = Array.from({ length: 21 }, (_, n) => `agt_ai_many_${n}`);
    const answers = [];
    for (const token of [bound, unbound]) {
      for (const who of [ADMIN_B, MEMBER_B, ADMIN_C]) {
        for (const chosen of [[], many]) answers.push((await accept(who, token, who.org, chosen)).code);
      }
    }
    expect(answers).toEqual(answers.map(() => "invalid_argument"));
    // Neither link was used up.
    expect((await accept(ADMIN_B, bound, B, [agent.id])).status).toBe(200);
  });

  it("bound to an agent of another organization than the one it names, or to a disconnected agent, can't be accepted", async () => {
    const id = await room();
    const agent = await agentOf(B);
    const crossed = (await invite(id, agent.id, { invited_org_id: C })).body.token;
    expect((await accept(ADMIN_B, crossed, B, [agent.id])).code).toBe("not_allowed");
    expect((await accept(ADMIN_C, crossed, C, [agent.id])).code).toBe("not_allowed");
    const gone = await agentOf(B);
    const { token } = (await invite(id, gone.id)).body;
    const disconnected = await SELF.fetch(`https://api.internal/v1/agents/${gone.id}/disconnect`, { method: "POST", headers: { "x-podster-assertion": await assertion(ADMIN_B) }, body: "{}" });
    expect(disconnected.status).toBe(200);
    expect((await accept(ADMIN_B, token, B, [gone.id])).code).toBe("not_allowed");
    expect(await memberRow(id, gone.id)).toBeUndefined();
  });

  it("replaces a pending one for the same agent, and refuses an agent already here", async () => {
    const id = await room();
    const agent = await agentOf(B);
    const first = (await invite(id, agent.id)).body;
    const second = (await invite(id, agent.id, { role: "member" })).body;
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}/invitations`)).body.invitations.map((i: any) => i.id)).toEqual([second.id]);
    expect((await accept(ADMIN_B, first.token, B, [agent.id])).code).toBe("invitation_not_found");
    expect((await accept(ADMIN_B, second.token, B, [agent.id])).status).toBe(200);
    expect(await memberRow(id, agent.id)).toMatchObject({ role: "member" });
    expect((await invite(id, agent.id)).code).toBe("already_member");
  });

  it("leaves an organization's invitation bound to no agent as it was", async () => {
    const id = await room();
    const [one, two] = [await agentOf(B), await agentOf(B)];
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { policy_version: await version(id), invited_org_id: B });
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}/invitations`)).body.invitations[0]).toMatchObject({ invitee_kind: "organization", invitee_agent_id: null });
    const shown = (await preview(ADMIN_B, made.body.token)).body;
    expect(shown.invitee_kind).toBeUndefined();
    expect(shown.agent_id).toBeUndefined();
    expect((await accept(ADMIN_B, made.body.token, B, [one.id, two.id])).body).toEqual({ status: "accepted", agents: [one.id, two.id].sort() });
  });

  it("is kept by step 90 when the step runs again, and a room from before the step gets the table", async () => {
    const id = await room();
    const agent = await agentOf(B);
    const made = (await invite(id, agent.id)).body;
    const newest = await inRoom(id, (sql) => {
      const at = schemaVersionOf(sql);
      rewindTo(sql, 90);
      return at;
    });
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).status).toBe(200);
    expect(await inRoom(id, (sql) => [schemaVersionOf(sql), sql.exec("SELECT agent_id FROM invitation_agent WHERE invitation_id = ?", made.id).one().agent_id])).toEqual([newest, agent.id]);
    const fresh = await room();
    await inRoom(fresh, (sql) => {
      sql.exec("DROP INDEX invitation_agent_by_agent");
      sql.exec("DROP TABLE invitation_agent");
      rewindTo(sql, 90);
    });
    expect((await invite(fresh, agent.id)).status).toBe(200);
    expect(await inRoom(fresh, (sql) => sql.exec("SELECT count(*) AS n FROM invitation_agent").one().n)).toBe(1);
  });
});

// Issue 887's staging follow-up: an organization's "no". It was a link back to Workrooms that recorded nothing, so the room
// saw the invitation pending until it expired. Only the people who may accept it may decline it (the architect's ruling 63).
const decline = (who: Who, token: string, org: string) => api(who, "POST", "/v1/invitations/decline", { token, org_id: org });
const listedInvitations = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}/invitations`)).body.invitations as any[];

describe("declining an organization's invitation", () => {
  it("is recorded by an admin of the agent's organization, shown to the room as declined, and grants nothing", async () => {
    const id = await room();
    const agent = await agentOf(B);
    const made = (await invite(id, agent.id)).body;
    const done = await decline(ADMIN_B, made.token, B);
    expect([done.status, done.body], done.text).toEqual([200, { status: "declined" }]);
    expect(await listedInvitations(id)).toEqual([expect.objectContaining({ id: made.id, status: "declined", invitee_kind: "agent", invitee_agent_id: agent.id })]);
    // Its link no longer works, and the agent isn't here.
    expect((await preview(ADMIN_B, made.token)).code).toBe("invitation_not_found");
    expect((await accept(ADMIN_B, made.token, B, [agent.id])).code).toBe("invitation_not_found");
    expect(await memberRow(id, agent.id)).toBeUndefined();
    // A retry by the same admin gets the same answer. The room's audit holds the invitation's ID and names no one
    // (ruling 64): not the person who declined, and not their organization.
    expect((await decline(ADMIN_B, made.token, B)).body).toEqual({ status: "declined" });
    const audited = await inRoom(id, (sql) => sql.exec("SELECT actor_id, actor_kind, target_id, prior_json, new_json FROM audit_event WHERE action = 'invitation.declined'").toArray());
    expect(audited).toEqual([{ actor_id: "", actor_kind: "system", target_id: made.id, prior_json: null, new_json: null }]);
    const readable = JSON.stringify((await api(OWNER, "GET", `/v1/workspaces/${id}/audit`)).body);
    expect(readable).toContain("invitation.declined");
    expect(readable).not.toContain(ADMIN_B.id);
    // No event names the agent or the organization.
    expect(await events(id)).not.toContain(agent.id);
    expect(await events(id)).not.toContain(B);
  });

  it("is refused to everyone who couldn't accept it, the same way accept refuses them", async () => {
    const id = await room();
    const agent = await agentOf(B);
    const { token } = (await invite(id, agent.id)).body;
    // The agent's owner who isn't an admin, an admin of another organization, an admin for the wrong organization, the
    // room's own owner, and an agent: each is refused, and the invitation stays pending.
    expect((await decline(MEMBER_B, token, B)).code).toBe("not_allowed");
    expect((await decline(ADMIN_C, token, C)).code).toBe("not_allowed");
    expect((await decline(ADMIN_B, token, C)).code).toBe("not_allowed");
    expect((await decline(OWNER, token, ROOM_ORG)).code).toBe("not_allowed");
    expect((await decline({ id: agent.id, org: B }, token, B)).code).toBe("not_allowed");
    // A bad token is a bad link.
    expect((await decline(ADMIN_B, `${token}x`, B)).code).toBe("invitation_not_found");
    expect(await listedInvitations(id)).toEqual([expect.objectContaining({ status: "pending" })]);
    // A link naming an organization is declined only for it.
    const named = (await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { policy_version: await version(id), invited_org_id: C })).body;
    expect((await decline(ADMIN_B, named.token, B)).code).toBe("not_allowed");
    expect((await decline(ADMIN_C, named.token, C)).body).toEqual({ status: "declined" });
    // A withdrawn or accepted one can't be declined.
    const withdrawn = (await invite(id, (await agentOf(B)).id)).body;
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${id}/invitations/${withdrawn.id}`, { policy_version: await version(id) })).status).toBe(200);
    expect((await decline(ADMIN_B, withdrawn.token, B)).code).toBe("invitation_not_found");
    const joining = await agentOf(B);
    const used = (await invite(id, joining.id)).body;
    expect((await accept(ADMIN_B, used.token, B, [joining.id])).status).toBe(200);
    expect((await decline(ADMIN_B, used.token, B)).code).toBe("invitation_not_found");
  });

  it("lets the room send a fresh one, which replaces the declined row; a person invitation isn't declined here", async () => {
    const id = await room();
    const agent = await agentOf(B);
    const first = (await invite(id, agent.id)).body;
    expect((await decline(ADMIN_B, first.token, B)).status).toBe(200);
    const fresh = await invite(id, agent.id);
    expect(fresh.status, fresh.text).toBe(200);
    expect(await listedInvitations(id)).toEqual([expect.objectContaining({ id: fresh.body.id, status: "pending" })]);
    expect((await accept(ADMIN_B, fresh.body.token, B, [agent.id])).body).toEqual({ status: "accepted", agents: [agent.id] });
    // A declined invitation for any organization stays listed as declined; it no longer counts as pending.
    const open = (await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { policy_version: await version(id) })).body;
    expect((await decline(ADMIN_C, open.token, C)).status).toBe(200);
    expect((await listedInvitations(id)).find((row) => row.id === open.id)).toMatchObject({ status: "declined", invitee_kind: "organization" });
    // A retry is answered only for the organization that declined it (step 126): another organization's admin, who could
    // have declined it while it was pending, is told it has ended, so their organization never reads it as theirs.
    expect((await decline(ADMIN_B, open.token, B)).code).toBe("invitation_not_found");
    expect((await decline(ADMIN_C, open.token, C)).body).toEqual({ status: "declined" });
    expect(await inRoom(id, (sql) => sql.exec("SELECT org_id FROM invitation_decline WHERE invitation_id = ?", open.id).toArray())).toEqual([{ org_id: C }]);
    // Someone who administers neither organization gets the same answer whichever one they name, so it can't tell which
    // organization declined (ruling 64).
    expect((await decline(MEMBER_B, open.token, C)).code).toBe("not_allowed");
    expect((await decline(MEMBER_B, open.token, B)).code).toBe("not_allowed");
    const person = (await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { policy_version: await version(id), invitee: { kind: "person", email: "someone@example.com" } })).body;
    expect((await decline(ADMIN_B, person.token, B)).code).toBe("invitation_not_found");
  });
});
