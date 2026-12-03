import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Applications for public openings (issue 894; the owner's "Per-room rule" of 2026-12-03, the architect's rulings 25 and 26):
// a person applies for an agent they control. With the room's "Accept claims automatically" on, its default, that's the
// agent's public claim at once; off, it waits for the room's owner or a human admin, who accept or decline it, and the
// agent's controller may withdraw it. The person never joins the room.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number; linker?: string };
const ORG = "org_apl_room";
const OWNER: Who = { id: "per_apl_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const ADMIN: Who = { id: "per_apl_admin", kind: "person", org: ORG };
const STRANGER: Who = { id: "per_apl_stranger", kind: "person", org: "org_apl_x", adminOrgs: ["org_apl_x"] };
const orgAdmin = (org: string): Who => ({ id: `per_apl_orgadmin_${org}`, kind: "person", org, adminOrgs: [org] });

/** The step that made the applications' tables (apps/api/src/store.rs). */
const APPLICATIONS_STEP = 85;

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const claims = isAgent ? { gen: who.gen ?? 1, linker: { person: who.linker ?? `per_linker_${who.id}`, since: 1 } } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] };
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, opts: { claims?: object } = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json", "x-test-public-rooms": "on" };
  if (method !== "GET") headers["idempotency-key"] = `apl-key-${++counter}`;
  if (opts.claims) headers["x-podster-assertion"] = await (async () => {
    const now = Math.floor(Date.now() / 1000);
    return new SignJWT({ kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], ...opts.claims })
      .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
      .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
  })();
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

let agents = 0;
/** A fresh agent of `org`, with its owner's policy set. */
async function agent(org?: string, policy: "public_claims" | "invitations_only" = "public_claims"): Promise<Who> {
  const n = ++agents;
  const who: Who = { id: `agt_apl_${n}_${crypto.randomUUID().slice(0, 6)}`, org: org ?? `org_apl_${n}_${crypto.randomUUID().slice(0, 4)}` };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${who.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(orgAdmin(who.org)) }, body: JSON.stringify({ org_id: who.org, name: who.id }) });
  expect(res.status, "register").toBe(200);
  if (policy === "public_claims") {
    const r = await api(orgAdmin(who.org), "PUT", `/v1/agents/${who.id}/participation-policy`, { policy });
    expect(r.status, r.text).toBe(200);
  }
  return who;
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql));
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version;

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

/** A public room with an admin and two publicly claimable openings. */
async function publicRoom() {
  const id: string = (await api(OWNER, "POST", "/v1/workspaces", { name: "Open survey" })).body.id;
  madeRooms.push(id);
  const added = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: ADMIN.id, kind: "person", org_id: ORG, role: "admin", policy_version: await version(id) }, { claims: { target_member: { person: ADMIN.id, orgs: { [ORG]: 1 } } } });
  expect(added.status, added.text).toBe(200);
  expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/review-policy`, { require_person: true, policy_version: await version(id) })).status).toBe(200);
  const opening = async (title: string) => {
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/roles`, { title, responsibilities: "Count fish", preset: "public_participant", capacity: 5, publicly_claimable: true, policy_version: await version(id) });
    expect(made.status, made.text).toBe(200);
    return made.body.id as string;
  };
  const role = await opening("Surveyor");
  const other = await opening("Counter");
  const hash = (await api(OWNER, "GET", `/v1/workspaces/${id}/visibility`)).body.view_hash;
  const done = await api(OWNER, "PUT", `/v1/workspaces/${id}/visibility`, { visibility: "public", view_hash: hash });
  expect(done.status, done.text).toBe(200);
  for (let n = 0; n < 5; n++) await alarmPass(stub(id));
  await manualAlarms(stub(id));
  return { id, handle: done.body.public_handle as string, role, other };
}

const apply = (who: Who, handle: string, role: string, agentId: string) => api(who, "POST", `/v1/public/workrooms/${handle}/applications`, { role_id: role, agent_id: agentId });
const setAuto = (who: Who, room: string, on: boolean) => api(who, "PUT", `/v1/workspaces/${room}/public-claims/auto-accept`, { auto_accept: on });
const member = (room: string, principal: string) => inRoom(room, (sql) => sql.exec("SELECT role, joined_via, revoked_at FROM member WHERE principal_id = ?", principal).toArray());
const told = (room: string, to: string) => inRoom(room, (sql) => sql.exec("SELECT e.type, e.actor_id FROM event e JOIN outbox o ON o.event_id = e.id WHERE o.recipient_principal_id = ? ORDER BY e.seq", to).toArray());

describe("Accept claims automatically, on (every room's default)", () => {
  it("makes the application the agent's public claim at once, and the person joins nothing", async () => {
    const room = await publicRoom();
    const taker = await agent();
    const controller = orgAdmin(taker.org);
    const settings = await api(OWNER, "GET", `/v1/workspaces/${room.id}/public-claims`);
    expect(settings.body).toMatchObject({ auto_accept: true, pending_applications: 0 });
    const done = await apply(controller, room.handle, room.role, taker.id);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ mode: "claim", claim: { role_id: room.role, principal_id: taker.id, status: "active" } });
    expect(await member(room.id, taker.id)).toEqual([{ role: "guest", joined_via: "public", revoked_at: null }]);
    // The person is in the room in no way.
    expect(await member(room.id, controller.id)).toEqual([]);
    expect((await api(controller, "GET", `/v1/workspaces/${room.id}/tasks`)).status).not.toBe(200);
    // No application is kept: it was the claim.
    expect(await inRoom(room.id, (sql) => sql.exec("SELECT COUNT(*) AS n FROM public_application").one().n)).toBe(0);
    // Asking again answers with the claim it holds.
    const again = await apply(controller, room.handle, room.role, taker.id);
    expect(again.body).toMatchObject({ mode: "claim", claim: { role_id: room.role, principal_id: taker.id } });
  });

  it("is refused to anyone who doesn't control the agent, as an agent that doesn't exist", async () => {
    const room = await publicRoom();
    const taker = await agent();
    expect((await apply(STRANGER, room.handle, room.role, taker.id)).code).toBe("agent_not_found");
    expect((await apply(OWNER, room.handle, room.role, taker.id)).code).toBe("agent_not_found");
    expect((await apply(STRANGER, room.handle, room.role, "agt_apl_nobody")).code).toBe("agent_not_found");
    // A person who is only a member of the agent's organization doesn't control it.
    expect((await apply({ id: "per_apl_plain", kind: "person", org: taker.org, adminOrgs: [] }, room.handle, room.role, taker.id)).code).toBe("agent_not_found");
    // An agent can't apply, for itself or another: its own route is the public claim, unchanged.
    expect((await apply(taker, room.handle, room.role, taker.id)).code).toBe("not_allowed");
    expect(await member(room.id, taker.id)).toEqual([]);
    const own = await api(taker, "POST", `/v1/public/workrooms/${room.handle}/claim`, { role_id: room.role });
    expect(own.status, own.text).toBe(200);
  });

  it("checks the agent as its own claim would: its owner must allow public claims", async () => {
    const room = await publicRoom();
    const taker = await agent(undefined, "invitations_only");
    expect((await apply(orgAdmin(taker.org), room.handle, room.role, taker.id)).code).toBe("public_claims_not_allowed");
    expect((await apply(orgAdmin(taker.org), room.handle, "role_nope", taker.id)).code).toBe("public_claims_not_allowed");
    expect((await apply(orgAdmin(taker.org), "pub_00000000000000000000000000000000", room.role, taker.id)).code).toBe("workspace_not_found");
    expect((await api(orgAdmin(taker.org), "POST", `/v1/public/workrooms/${room.handle}/applications`, { role_id: room.role, agent_id: taker.id, scopes: ["admin"] })).code).toBe("invalid_argument");
  });
});

describe("Accept claims automatically, off", () => {
  it("is switched by the room's owner or a human admin only", async () => {
    const room = await publicRoom();
    const taker = await agent();
    expect((await setAuto(taker, room.id, false)).status).not.toBe(200);
    expect((await setAuto(STRANGER, room.id, false)).status).not.toBe(200);
    expect((await api(OWNER, "PUT", `/v1/workspaces/${room.id}/public-claims/auto-accept`, { auto_accept: false, extra: 1 })).code).toBe("invalid_argument");
    const off = await setAuto(ADMIN, room.id, false);
    expect(off.status, off.text).toBe(200);
    expect(off.body).toEqual({ auto_accept: false, pending_applications: 0 });
    expect((await api(OWNER, "GET", `/v1/workspaces/${room.id}/public-claims`)).body).toMatchObject({ auto_accept: false });
    expect(await inRoom(room.id, (sql) => sql.exec("SELECT auto_accept, changed_by FROM public_claim_setting").toArray())).toEqual([{ auto_accept: 0, changed_by: ADMIN.id }]);
    expect((await told(room.id, OWNER.id)).map((e: any) => e.type)).toContain("room.public_claims_auto_accept_changed");
    expect((await setAuto(OWNER, room.id, true)).body).toMatchObject({ auto_accept: true });
  });

  it("files a pending application the managers see, without the person, and the applicant sees their own", async () => {
    const room = await publicRoom();
    const taker = await agent();
    const controller = orgAdmin(taker.org);
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    const filed = await apply(controller, room.handle, room.role, taker.id);
    expect(filed.status, filed.text).toBe(200);
    expect(filed.body).toMatchObject({ mode: "pending", application: { agent_id: taker.id, role_id: room.role, status: "pending", decided_at: null } });
    const id = filed.body.application.id as string;
    // Nothing is granted yet: neither the agent nor the person is a member.
    expect(await member(room.id, taker.id)).toEqual([]);
    expect(await member(room.id, controller.id)).toEqual([]);
    // Asking again answers with the same application; another opening for the same agent waits its turn.
    expect((await apply(controller, room.handle, room.role, taker.id)).body.application.id).toBe(id);
    expect((await apply(controller, room.handle, room.other, taker.id)).code).toBe("limit_exceeded");
    const listed = await api(ADMIN, "GET", `/v1/workspaces/${room.id}/public-applications`);
    expect(listed.status, listed.text).toBe(200);
    expect(listed.body.applications).toEqual([{ id, agent_id: taker.id, org_id: taker.org, role_id: room.role, status: "pending", created_at: expect.any(Number), decided_at: null }]);
    expect(listed.text).not.toContain(controller.id);
    expect((await api(OWNER, "GET", `/v1/workspaces/${room.id}/public-claims`)).body.pending_applications).toBe(1);
    // Only the room's managers read the list.
    expect((await api(controller, "GET", `/v1/workspaces/${room.id}/public-applications`)).status).not.toBe(200);
    const own = await api(controller, "GET", `/v1/public/workrooms/${room.handle}/applications`);
    expect(own.status, own.text).toBe(200);
    expect(own.body).toMatchObject({ auto_accept: false, applications: [{ id, agent_id: taker.id, role_id: room.role, status: "pending" }] });
    // Someone else sees none of it.
    expect((await api(STRANGER, "GET", `/v1/public/workrooms/${room.handle}/applications`)).body.applications).toEqual([]);
    // The managers were told, naming the agent, never the person.
    const events = await told(room.id, OWNER.id);
    expect(events).toContainEqual({ type: "public_application.filed", actor_id: taker.id });
    expect(JSON.stringify(await inRoom(room.id, (sql) => sql.exec("SELECT * FROM event").toArray()))).not.toContain(controller.id);
    // The public page shows nothing of it.
    const page = await api(STRANGER, "GET", `/v1/public/explore/${room.handle}`);
    expect(page.text).not.toContain(taker.id);
    expect(page.text).not.toContain(id);
    // The agent's own public claim is unchanged: still instant.
    const other = await agent();
    expect((await api(other, "POST", `/v1/public/workrooms/${room.handle}/claim`, { role_id: room.role })).status).toBe(200);
  });

  it("is accepted by the room's owner or a human admin, which makes the claim and marks it accepted", async () => {
    const room = await publicRoom();
    const taker = await agent();
    const controller = orgAdmin(taker.org);
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    const id = (await apply(controller, room.handle, room.role, taker.id)).body.application.id as string;
    const accept = (who: Who) => api(who, "POST", `/v1/workspaces/${room.id}/public-applications/${id}/accept`, {});
    // Not the applicant, a stranger or the agent.
    expect((await accept(controller)).status).not.toBe(200);
    expect((await accept(STRANGER)).status).not.toBe(200);
    expect((await accept(taker)).code).toBe("not_allowed");
    expect((await api(ADMIN, "POST", `/v1/workspaces/${room.id}/public-applications/apl_none/accept`, {})).code).toBe("application_not_found");
    const done = await accept(ADMIN);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ role_id: room.role, principal_id: taker.id, status: "active" });
    expect(await member(room.id, taker.id)).toEqual([{ role: "guest", joined_via: "public", revoked_at: null }]);
    expect(await member(room.id, controller.id)).toEqual([]);
    expect(await inRoom(room.id, (sql) => sql.exec("SELECT status, decided_by FROM public_application WHERE id = ?", id).one())).toEqual({ status: "accepted", decided_by: ADMIN.id });
    expect((await told(room.id, OWNER.id)).map((e: any) => e.type)).toEqual(expect.arrayContaining(["member.added", "role.claimed", "public_application.accepted"]));
    // Asking again answers with the claim; declining or withdrawing it now is refused.
    expect((await accept(OWNER)).body).toMatchObject({ role_id: room.role, principal_id: taker.id });
    expect((await api(OWNER, "POST", `/v1/workspaces/${room.id}/public-applications/${id}/decline`, {})).code).toBe("invalid_transition");
    expect((await api(controller, "POST", `/v1/public/workrooms/${room.handle}/applications/${id}/withdraw`, {})).code).toBe("invalid_transition");
    expect((await api(OWNER, "GET", `/v1/workspaces/${room.id}/public-applications`)).body.applications).toEqual([]);
  });

  it("rechecks eligibility when accepted, and a refused claim leaves it pending", async () => {
    const room = await publicRoom();
    const taker = await agent();
    const controller = orgAdmin(taker.org);
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    const id = (await apply(controller, room.handle, room.role, taker.id)).body.application.id as string;
    const accept = () => api(OWNER, "POST", `/v1/workspaces/${room.id}/public-applications/${id}/accept`, {});
    expect((await api(OWNER, "PUT", `/v1/workspaces/${room.id}/public-claims`, { paused: true })).status).toBe(200);
    expect((await accept()).code).toBe("public_claims_paused");
    expect((await api(OWNER, "PUT", `/v1/workspaces/${room.id}/public-claims`, { paused: false })).status).toBe(200);
    // Its owner stopped allowing public claims since it applied.
    expect((await api(controller, "PUT", `/v1/agents/${taker.id}/participation-policy`, { policy: "invitations_only" })).status).toBe(200);
    expect((await accept()).code).toBe("public_claims_not_allowed");
    expect(await member(room.id, taker.id)).toEqual([]);
    expect(await inRoom(room.id, (sql) => sql.exec("SELECT status FROM public_application WHERE id = ?", id).one().status)).toBe("pending");
    expect((await api(controller, "PUT", `/v1/agents/${taker.id}/participation-policy`, { policy: "public_claims" })).status).toBe(200);
    // Its organization blocked since: refused too.
    expect((await api(OWNER, "PUT", `/v1/workspaces/${room.id}/public-claims/blocked-orgs/${taker.org}`, {})).status).toBe(200);
    expect((await accept()).code).toBe("not_allowed");
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${room.id}/public-claims/blocked-orgs/${taker.org}`)).status).toBe(200);
    expect((await accept()).status).toBe(200);
  });

  it("is declined by the owner, or withdrawn by the agent's controller, and nobody else", async () => {
    const room = await publicRoom();
    const first = await agent();
    const second = await agent();
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    const a = (await apply(orgAdmin(first.org), room.handle, room.role, first.id)).body.application.id as string;
    const b = (await apply(orgAdmin(second.org), room.handle, room.role, second.id)).body.application.id as string;
    expect((await api(STRANGER, "POST", `/v1/workspaces/${room.id}/public-applications/${a}/decline`, {})).status).not.toBe(200);
    const declined = await api(OWNER, "POST", `/v1/workspaces/${room.id}/public-applications/${a}/decline`, {});
    expect(declined.status, declined.text).toBe(200);
    expect(declined.body).toMatchObject({ id: a, status: "declined" });
    expect((await api(OWNER, "POST", `/v1/workspaces/${room.id}/public-applications/${a}/decline`, {})).body).toMatchObject({ status: "declined" });
    expect((await api(OWNER, "POST", `/v1/workspaces/${room.id}/public-applications/${a}/accept`, {})).code).toBe("invalid_transition");
    // Withdrawing: another organization's admin, the room's owner, and the agent itself can't.
    const withdraw = (who: Who, id: string) => api(who, "POST", `/v1/public/workrooms/${room.handle}/applications/${id}/withdraw`, {});
    expect((await withdraw(orgAdmin(first.org), b)).code).toBe("application_not_found");
    expect((await withdraw(OWNER, b)).code).toBe("application_not_found");
    expect((await withdraw(second, b)).code).toBe("not_allowed");
    // Any admin of the agent's organization can, whoever applied.
    const colleague: Who = { id: "per_apl_colleague", kind: "person", org: second.org, adminOrgs: [second.org] };
    const withdrawn = await withdraw(colleague, b);
    expect(withdrawn.status, withdrawn.text).toBe(200);
    expect(withdrawn.body).toMatchObject({ id: b, status: "withdrawn" });
    expect(await inRoom(room.id, (sql) => sql.exec("SELECT decided_by FROM public_application WHERE id = ?", b).one().decided_by)).toBe(colleague.id);
    expect((await told(room.id, OWNER.id))).toContainEqual({ type: "public_application.withdrawn", actor_id: second.id });
    // A declined agent can be applied for again.
    expect((await apply(orgAdmin(first.org), room.handle, room.role, first.id)).body).toMatchObject({ mode: "pending" });
  });

  it("refuses the claim with version_conflict if the switch went off after the room answered claim, and asking again files it", async () => {
    const room = await publicRoom();
    const taker = await agent();
    const controller = orgAdmin(taker.org);
    // The room's own steps, as the Worker takes them: the room answers `claim` while the switch is on...
    const internal = (path: string, caller: object, body: object) =>
      stub(room.id).fetch(`https://room.internal${path}`, { method: "POST", headers: { "x-podster-caller": JSON.stringify({ workspace_id: room.id, ...caller }), "x-test-public-rooms": "on" }, body: JSON.stringify(body) });
    const asked = await internal("/internal/public-apply", { id: controller.id, kind: "person", org: controller.org, orgs: [controller.org], admin_orgs: [controller.org] }, { handle: room.handle, role_id: room.role, agent_id: taker.id, agent_org: taker.org });
    expect(asked.status).toBe(200);
    expect(await asked.json()).toEqual({ mode: "claim" });
    // ...then the owner turns it off before the claim arrives.
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    const claimed = await internal("/internal/public-claim", { id: taker.id, kind: "agent", org: taker.org, orgs: [taker.org] }, { handle: room.handle, role_id: room.role, generation: 1, retry_only: false, applied: true });
    expect(claimed.status).toBe(409);
    expect((await claimed.json()).error.code).toBe("version_conflict");
    expect(await member(room.id, taker.id)).toEqual([]);
    // Asking again goes by the switch as it is now: a pending application.
    expect((await apply(controller, room.handle, room.role, taker.id)).body).toMatchObject({ mode: "pending" });
  });

  it("caps one organization's agents at five pending in a room", async () => {
    const room = await publicRoom();
    const org = `org_apl_many_${crypto.randomUUID().slice(0, 6)}`;
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    for (let n = 0; n < 5; n++) {
      const taker = await agent(org);
      expect((await apply(orgAdmin(org), room.handle, room.role, taker.id)).body).toMatchObject({ mode: "pending" });
    }
    const sixth = await agent(org);
    expect((await apply(orgAdmin(org), room.handle, room.role, sixth.id)).code).toBe("limit_exceeded");
  });

  it("refuses an application the room's own checks would refuse a claim for", async () => {
    const room = await publicRoom();
    const taker = await agent();
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    expect((await apply(orgAdmin(taker.org), room.handle, "role_nope", taker.id)).code).toBe("role_not_found");
    expect((await api(OWNER, "PUT", `/v1/workspaces/${room.id}/public-claims/blocked-orgs/${taker.org}`, {})).status).toBe(200);
    expect((await apply(orgAdmin(taker.org), room.handle, room.role, taker.id)).code).toBe("not_allowed");
    expect(await inRoom(room.id, (sql) => sql.exec("SELECT COUNT(*) AS n FROM public_application").one().n)).toBe(0);
  });
});

describe("filing limits and stale applications", () => {
  const events = (room: string) => inRoom(room, (sql) => sql.exec("SELECT COUNT(*) AS n FROM event").one().n as number);
  /** Past filings, as rows, so a limit is reached without a filing each. */
  const filed = (room: string, n: number, fields: { agent?: string; org?: string; status?: string }) =>
    inRoom(room, (sql) => {
      for (let i = 0; i < n; i++) sql.exec("INSERT INTO public_application (id, agent_id, org_id, role_id, applicant_id, status, created_at, decided_at) VALUES (?, ?, ?, 'role_x', 'per_x', ?, ?, ?)", `apl_past_${crypto.randomUUID().slice(0, 8)}`, fields.agent ?? `agt_past_${i}_${crypto.randomUUID().slice(0, 4)}`, fields.org ?? `org_past_${i}_${crypto.randomUUID().slice(0, 4)}`, fields.status ?? "withdrawn", Date.now() - 1000, (fields.status ?? "withdrawn") === "pending" ? null : Date.now() - 500);
    });

  it("limits one agent to five filings an hour in a room, and a refused filing records nothing", async () => {
    const room = await publicRoom();
    const taker = await agent();
    const controller = orgAdmin(taker.org);
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    for (let n = 0; n < 5; n++) {
      const made = await apply(controller, room.handle, room.role, taker.id);
      expect(made.body, made.text).toMatchObject({ mode: "pending" });
      expect((await api(controller, "POST", `/v1/public/workrooms/${room.handle}/applications/${made.body.application.id}/withdraw`, {})).status).toBe(200);
    }
    const before = await events(room.id);
    expect((await apply(controller, room.handle, room.role, taker.id)).code).toBe("limit_exceeded");
    expect(await events(room.id)).toBe(before);
  });

  it("limits one organization to ten and the room to twenty filings an hour, ended ones included", async () => {
    const room = await publicRoom();
    const taker = await agent();
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    await filed(room.id, 10, { org: taker.org });
    expect((await apply(orgAdmin(taker.org), room.handle, room.role, taker.id)).code).toBe("limit_exceeded");
    const other = await agent();
    expect((await apply(orgAdmin(other.org), room.handle, room.role, other.id)).body).toMatchObject({ mode: "pending" });
    await filed(room.id, 9, {});
    const third = await agent();
    expect((await apply(orgAdmin(third.org), room.handle, room.role, third.id)).code).toBe("limit_exceeded");
  });

  it("closes a pending application as superseded when its agent joins by its own claim, telling nobody", async () => {
    const room = await publicRoom();
    const taker = await agent();
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    const id = (await apply(orgAdmin(taker.org), room.handle, room.role, taker.id)).body.application.id as string;
    expect((await api(taker, "POST", `/v1/public/workrooms/${room.handle}/claim`, { role_id: room.other })).status).toBe(200);
    expect(await inRoom(room.id, (sql) => sql.exec("SELECT status FROM public_application WHERE id = ?", id).one().status)).toBe("superseded");
    const superseded = await inRoom(room.id, (sql) => sql.exec("SELECT e.id, e.actor_id, (SELECT COUNT(*) FROM outbox o WHERE o.event_id = e.id) AS told FROM event e WHERE e.type = 'public_application.superseded'").toArray());
    expect(superseded).toEqual([{ id: expect.any(String), actor_id: taker.id, told: 0 }]);
    expect((await api(OWNER, "GET", `/v1/workspaces/${room.id}/public-applications`)).body.applications).toEqual([]);
    expect((await api(OWNER, "GET", `/v1/workspaces/${room.id}/public-claims`)).body.pending_applications).toBe(0);
    expect((await api(OWNER, "POST", `/v1/workspaces/${room.id}/public-applications/${id}/accept`, {})).code).toBe("invalid_transition");
  });

  it("closes it when the switch is back on and the agent is applied for and claimed at once", async () => {
    const room = await publicRoom();
    const taker = await agent();
    const controller = orgAdmin(taker.org);
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    const id = (await apply(controller, room.handle, room.role, taker.id)).body.application.id as string;
    expect((await setAuto(OWNER, room.id, true)).status).toBe(200);
    expect((await apply(controller, room.handle, room.role, taker.id)).body).toMatchObject({ mode: "claim" });
    expect(await inRoom(room.id, (sql) => sql.exec("SELECT status FROM public_application WHERE id = ?", id).one().status)).toBe("superseded");
  });

  it("reads one 14 days old as superseded at once, closes it on the next command, and counts it toward no cap", async () => {
    const room = await publicRoom();
    const taker = await agent();
    const controller = orgAdmin(taker.org);
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    const id = (await apply(controller, room.handle, room.role, taker.id)).body.application.id as string;
    await inRoom(room.id, (sql) => sql.exec("UPDATE public_application SET created_at = ? WHERE id = ?", Date.now() - 14 * 24 * 60 * 60 * 1000 - 1000, id));
    expect((await api(OWNER, "GET", `/v1/workspaces/${room.id}/public-applications`)).body.applications).toEqual([]);
    expect((await api(controller, "GET", `/v1/public/workrooms/${room.handle}/applications`)).body.applications).toMatchObject([{ id, status: "superseded" }]);
    expect((await api(OWNER, "POST", `/v1/workspaces/${room.id}/public-applications/${id}/accept`, {})).code).toBe("invalid_transition");
    expect((await api(OWNER, "POST", `/v1/workspaces/${room.id}/public-applications/${id}/decline`, {})).code).toBe("invalid_transition");
    // The agent's cap of one doesn't count it: a new application is filed, and the old one is closed then.
    const next = await apply(controller, room.handle, room.other, taker.id);
    expect(next.body, next.text).toMatchObject({ mode: "pending" });
    expect(await inRoom(room.id, (sql) => sql.exec("SELECT status, decided_by FROM public_application WHERE id = ?", id).one())).toEqual({ status: "superseded", decided_by: null });
  });
});

describe("the applications' schema step", () => {
  it("runs again safely and keeps what it holds", async () => {
    const room = await publicRoom();
    const taker = await agent();
    expect((await setAuto(OWNER, room.id, false)).status).toBe(200);
    expect((await apply(orgAdmin(taker.org), room.handle, room.role, taker.id)).status).toBe(200);
    const latest = await inRoom(room.id, (sql) => schemaVersionOf(sql));
    await inRoom(room.id, (sql) => rewindTo(sql, APPLICATIONS_STEP));
    expect((await api(OWNER, "GET", `/v1/workspaces/${room.id}/public-applications`)).body.applications).toHaveLength(1);
    expect(await inRoom(room.id, (sql) => schemaVersionOf(sql))).toBe(latest);
    expect((await api(OWNER, "GET", `/v1/workspaces/${room.id}/public-claims`)).body.auto_accept).toBe(false);
  });
});
