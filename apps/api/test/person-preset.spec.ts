import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";

// A person member's preset through setMemberAccess (the architect's ruling 114 of 2026-12-15): the owner and human admins set
// Member or Coordinator, preset only; members, guests, Coordinators and agents can't; nobody changes their own; guests, admins
// and the owner are never the target; updateMember still resets to the role's own scopes. A person made Coordinator this way
// then triages an idea and archives a completed task through the existing routes. Amended after security review: a person here
// from another organization is refused whatever preset is asked; a Coordinator whose organization membership lapsed or began
// again is refused at the door; and one removed and added again comes back as a plain Member. Nothing here has run on staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const facts = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT({ ...facts, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, claims?: object) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who, claims) };
  if (method !== "GET") headers["idempotency-key"] = `pp-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

// One organization for the rooms and the agent, so the agent is added directly rather than invited.
const AGENT_ORG = "org_pp";
const agent: Who = { id: "agt_pp_member", org: AGENT_ORG, kind: "agent" };
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; other: Who; guest: Who };
const path = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r))).body.policy_version as number;
const must = async (who: Who, method: string, p: string, body?: unknown, claims?: object) => {
  const res = await api(who, method, p, body, claims);
  if (res.status !== 200) throw new Error(`${method} ${p}: ${res.status} ${res.text}`);
  return res.body;
};

/** A room whose people and agent all came in through the members route: an admin, two members, a guest and an agent member. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = AGENT_ORG;
  const owner: Who = { id: `per_pp_owner_${n}`, org, adminOrgs: [org] };
  const id: string = (await must(owner, "POST", "/v1/workspaces", { name: "Customer order tracker" })).id;
  made.push(id);
  await manualAlarms(stub(id));
  const r: Room = { id, owner, admin: { id: `per_pp_adm_${n}`, org }, member: { id: `per_pp_mem_${n}`, org }, other: { id: `per_pp_oth_${n}`, org }, guest: { id: `per_pp_gst_${n}`, org } };
  for (const [who, role] of [[r.admin, "admin"], [r.member, "member"], [r.other, "member"], [r.guest, "guest"]] as const) {
    await must(owner, "POST", path(r, "/members"), { principal_id: who.id, kind: "person", org_id: org, role, policy_version: await policyVersion(r) }, { target_member: { person: who.id, orgs: { [org]: 1 } } });
  }
  await must(owner, "POST", path(r, "/members"), { principal_id: agent.id, kind: "agent", org_id: AGENT_ORG, role: "member", policy_version: await policyVersion(r) });
  return r;
}

const setPreset = async (r: Room, target: Who, preset: string, who: Who = r.owner, extra: object = {}) =>
  api(who, "PUT", path(r, `/members/${target.id}/access`), { policy_version: await policyVersion(r), preset, ...extra });
const read = (r: Room, id: string) => api(r.owner, "GET", path(r, `/ideas/${id}`));
const granted = async (r: Room, who: Who) => (await all(r.id, "SELECT tasks FROM access_grant WHERE principal_id = ?", who.id))[0]?.tasks;

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_pp_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
  if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
});

describe("a person member's preset (ruling 114)", () => {
  it("the owner and a human admin set and clear Coordinator, with the same audit row and an ID-only event", async () => {
    const r = await room();
    expect(await granted(r, r.member)).toBe("all_create");
    const set = await setPreset(r, r.member, "coordinator");
    expect(set.status, set.text).toBe(200);
    expect(set.body).toMatchObject({ principal_id: r.member.id, role: "member", access: { preset: "coordinator", tasks: "coordinate" } });
    expect(await granted(r, r.member)).toBe("coordinate");
    const back = await setPreset(r, r.member, "member", r.admin);
    expect(back.status, back.text).toBe(200);
    expect(back.body).toMatchObject({ role: "member", access: { preset: "member", tasks: "all_create" } });
    expect(await all(r.id, "SELECT role FROM member WHERE principal_id = ?", r.member.id)).toEqual([{ role: "member" }]);
    const audits = await all(r.id, "SELECT actor_id, prior_json, new_json FROM audit_event WHERE action = 'member.access_changed' AND target_id = ? ORDER BY rowid", r.member.id);
    expect(audits.map((a: any) => [a.actor_id, JSON.parse(a.prior_json).access.preset, JSON.parse(a.new_json).access.preset])).toEqual([
      [r.owner.id, "member", "coordinator"],
      [r.admin.id, "coordinator", "member"],
    ]);
    const events = await all(r.id, "SELECT reason FROM event WHERE type = 'member.access_changed'");
    expect(events).toHaveLength(2);
    // Saving what's already there writes nothing.
    expect((await setPreset(r, r.member, "member")).status).toBe(200);
    expect(await all(r.id, "SELECT count(*) AS n FROM audit_event WHERE action = 'member.access_changed'")).toEqual([{ n: 2 }]);
  });

  it("refuses members, guests, Coordinators and agents as callers", async () => {
    const r = await room();
    expect((await setPreset(r, r.other, "coordinator")).status).toBe(200);
    for (const who of [r.member, r.guest, r.other, agent]) {
      expect(refused(await setPreset(r, r.member, "coordinator", who)), who.id).toEqual([403, "not_allowed"]);
    }
    expect(await granted(r, r.member)).toBe("all_create");
  });

  it("never on oneself, the owner, a guest or an admin, and preset only (the owner has no member row: invalid_argument)", async () => {
    const r = await room();
    expect(refused(await setPreset(r, r.admin, "coordinator", r.admin))).toEqual([403, "not_allowed"]);
    expect(refused(await setPreset(r, r.admin, "coordinator"))).toEqual([403, "not_allowed"]);
    expect(refused(await setPreset(r, r.guest, "coordinator"))).toEqual([403, "not_allowed"]);
    expect(refused(await setPreset(r, r.guest, "member"))).toEqual([403, "not_allowed"]);
    expect(refused(await setPreset(r, r.owner, "member", r.admin))).toEqual([400, "invalid_argument"]);
    for (const preset of ["guest", "public_participant"]) expect(refused(await setPreset(r, r.member, preset)), preset).toEqual([400, "invalid_argument"]);
    expect(refused(await setPreset(r, r.member, "coordinator", r.owner, { scopes: { review: "none" } }))).toEqual([400, "invalid_argument"]);
    const scopesOnly = await api(r.owner, "PUT", path(r, `/members/${r.member.id}/access`), { policy_version: await policyVersion(r), scopes: { tasks: "coordinate" } });
    expect(refused(scopesOnly)).toEqual([400, "invalid_argument"]);
    expect(await granted(r, r.member)).toBe("all_create");
    expect(await granted(r, r.guest)).not.toBe("coordinate");
    expect(await all(r.id, "SELECT count(*) AS n FROM audit_event WHERE action = 'member.access_changed'")).toEqual([{ n: 0 }]);
  });

  it("changing the role through updateMember resets to the role's own scopes", async () => {
    const r = await room();
    expect((await setPreset(r, r.member, "coordinator")).status).toBe(200);
    const role = async (to: string) => api(r.owner, "POST", path(r, `/members/${r.member.id}/role`), { role: to, policy_version: await policyVersion(r) }, { target_member: { person: r.member.id, orgs: { [r.member.org]: 1 } } });
    expect((await role("guest")).status).toBe(200);
    expect(await granted(r, r.member)).toBe("own");
    expect((await role("member")).status).toBe(200);
    expect(await granted(r, r.member)).toBe("all_create");
  });

  it("a person made Coordinator here triages an idea and archives a completed task", async () => {
    const r = await room();
    const on = await api(r.owner, "PUT", path(r, "/ideas/settings"), { policy_version: await policyVersion(r), enabled: true, monthly_limit: 3 });
    expect(on.status, on.text).toBe(200);
    const idea = await must(r.other, "POST", path(r, "/ideas"), { title: "Search orders by name", description: "A search box at the top." });
    const task = await must(r.owner, "POST", path(r, "/tasks"), { title: "Ship the order page", instructions: "Build it.", assignee: agent.id });
    const at = (tail: string) => path(r, `/tasks/${task.id}${tail}`);
    const accepted = await must(agent, "POST", at("/accept"), { version: task.version });
    const submitted = await must(agent, "POST", at("/submit"), { version: accepted.version, note: "Done" });
    const done = await must(r.owner, "POST", at("/verify"), { submission_no: submitted.submission_no });
    expect(done.status).toBe("completed");
    // A plain member may do neither.
    expect(refused(await api(r.member, "POST", path(r, `/ideas/${idea.id}/reject`), { version: idea.version }))).toEqual([403, "not_allowed"]);
    expect(refused(await api(r.member, "POST", at("/archive"), { version: done.version }))).toEqual([403, "not_allowed"]);
    expect((await setPreset(r, r.member, "coordinator")).status).toBe(200);
    const rejected = await api(r.member, "POST", path(r, `/ideas/${idea.id}/reject`), { version: idea.version });
    expect(rejected.status, rejected.text).toBe(200);
    const archived = await api(r.member, "POST", at("/archive"), { version: done.version });
    expect(archived.status, archived.text).toBe(200);
    expect(typeof archived.body.archived_at).toBe("number");
  });
  it("refuses a person here from another organization, Coordinator or Member (ruling 114, amended)", async () => {
    const r = await room();
    const visitorOrg = `org_pp_visitors_${rooms}`;
    const visitor: Who = { id: `per_pp_vis_${rooms}`, org: visitorOrg };
    const email = `visitor${rooms}@example.com`;
    const invited = await api(r.owner, "POST", path(r, "/invitations"), { policy_version: await policyVersion(r), role: "member", invitee: { kind: "person", email } });
    expect(invited.status, invited.text).toBe(200);
    const joined = await api(visitor, "POST", "/v1/invitations/accept", { token: invited.body.token, org_id: visitorOrg }, { verified_email: email });
    expect(joined.status, joined.text).toBe(200);
    await alarmPass(stub(r.id));
    expect(await all(r.id, "SELECT role, org_id FROM member WHERE principal_id = ? AND revoked_at IS NULL", visitor.id)).toEqual([{ role: "member", org_id: visitorOrg }]);
    const before = await granted(r, visitor);
    for (const preset of ["coordinator", "member"]) {
      for (const who of [r.owner, r.admin]) expect(refused(await setPreset(r, visitor, preset, who)), `${preset} by ${who.id}`).toEqual([403, "not_allowed"]);
    }
    expect(await granted(r, visitor)).toBe(before);
    expect(await all(r.id, "SELECT count(*) AS n FROM audit_event WHERE action = 'member.access_changed'")).toEqual([{ n: 0 }]);
  });

  it("refuses a Coordinator at the door once their organization membership lapsed or began again after their row", async () => {
    const r = await room();
    const on = await api(r.owner, "PUT", path(r, "/ideas/settings"), { policy_version: await policyVersion(r), enabled: true, monthly_limit: 3 });
    expect(on.status, on.text).toBe(200);
    const idea = await must(r.other, "POST", path(r, "/ideas"), { title: "Search orders by name", description: "A search box at the top." });
    expect((await setPreset(r, r.member, "coordinator")).status).toBe(200);
    const reject = (claims?: object) => api(r.member, "POST", path(r, `/ideas/${idea.id}/reject`), { version: idea.version }, claims);
    // Left the organization: no longer in it at all.
    expect(refused(await reject({ org: "org_pp_elsewhere", orgs: ["org_pp_elsewhere"], org_since: { org_pp_elsewhere: 1 } }))).toEqual([404, "workspace_not_found"]);
    // Rejoined: the membership began after the row, so the row's role, and its preset, ended when they left.
    expect(refused(await reject({ org_since: { [r.member.org]: 4102444800000 } }))).toEqual([404, "workspace_not_found"]);
    expect((await read(r, idea.id)).body.status).toBe("new");
    // The same person on their current membership still may.
    const rejected = await reject();
    expect(rejected.status, rejected.text).toBe(200);
  });

  it("brings a removed Coordinator back as a plain Member", async () => {
    const r = await room();
    expect((await setPreset(r, r.member, "coordinator")).status).toBe(200);
    expect(await granted(r, r.member)).toBe("coordinate");
    const removed = await api(r.owner, "DELETE", path(r, `/members/${r.member.id}`), { policy_version: await policyVersion(r) });
    expect(removed.status, removed.text).toBe(200);
    await must(r.owner, "POST", path(r, "/members"), { principal_id: r.member.id, kind: "person", org_id: r.member.org, role: "member", policy_version: await policyVersion(r) }, { target_member: { person: r.member.id, orgs: { [r.member.org]: 1 } } });
    expect(await granted(r, r.member)).toBe("all_create");
    const me = await api(r.member, "GET", path(r));
    expect(me.status, me.text).toBe(200);
  });
});
