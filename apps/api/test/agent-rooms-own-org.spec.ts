import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";

// `own_org` on the rows of `GET /v1/agents/{agent}/rooms` and `GET /v1/oversight/rooms`: whether the agent's own
// organization owns the room. Oversight isn't for those rooms, so the web hides its link there instead of reaching
// not-found. It's a yes or no from the listing read model, and it must agree with what oversight itself decides from the
// room's state. It never names the room's organization (UI-07). Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; orgs?: string[]; adminOrgs?: string[] };

const run = crypto.randomUUID().replaceAll("-", "").slice(0, 8);
const ORG_A = `org_ro_a_${run}`;
const ORG_B = `org_ro_b_${run}`;
const admin = (org: string, id = `per_ro_admin_${org}`): Who => ({ id, kind: "person", org, orgs: [org], adminOrgs: [org] });
const OWNER = admin(ORG_A, `per_ro_owner_${run}`);

async function assertion(who: Who, extra: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "person"
    ? { kind: "person", org: who.org, orgs: who.orgs ?? [who.org], admin_orgs: who.adminOrgs ?? [], org_since: Object.fromEntries((who.orgs ?? [who.org]).map((o) => [o, 1])), ...extra }
    : { kind: "agent", org: who.org, gen: 1 };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let keys = 0;
/** `naming` is the person the gateway's directory says belongs to ORG_A, as it states when a room adds or names one. */
async function api(who: Who, method: string, path: string, body?: unknown, naming?: string) {
  const extra = naming ? { target_member: { person: naming, orgs: { [ORG_A]: 1 } } } : {};
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who, extra) };
  if (method !== "GET") headers["idempotency-key"] = `ro-key-${run}-${++keys}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const made: string[] = [];
afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

let counter = 0;
async function newAgent(org: string): Promise<Who> {
  const agent: Who = { id: `agt_ro_${run}_${++counter}`, org };
  const res = await api(admin(org), "PUT", `/v1/agents/${agent.id}`, { org_id: org, name: agent.id });
  expect(res.status, res.text).toBe(200);
  return agent;
}
const policyVersion = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version;

/** A room of ORG_A with one of ORG_A's agents as a member and one of ORG_B's admitted by invitation, its listing written. */
async function scene() {
  const created = await api(OWNER, "POST", "/v1/workspaces", { name: "Billing v2" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const own = await newAgent(ORG_A);
  const external = await newAgent(ORG_B);
  const added = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: own.id, kind: "agent", org_id: ORG_A, role: "member", policy_version: await policyVersion(id) });
  expect(added.status, added.text).toBe(200);
  const invite = await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { role: "guest", invited_org_id: ORG_B, policy_version: await policyVersion(id) });
  expect(invite.status, invite.text).toBe(200);
  const accepted = await api(admin(ORG_B), "POST", "/v1/invitations/accept", { token: invite.body.token, org_id: ORG_B, agents: [external.id] });
  expect(accepted.status, accepted.text).toBe(200);
  await alarmPass(stub(id));
  return { id, own, external };
}

const agentRow = async (who: Who, agent: Who, id: string) => (await api(who, "GET", `/v1/agents/${agent.id}/rooms`)).body.rooms.find((r: any) => r.workspace_id === id);
const oversightRows = async (who: Who, id: string) => (await api(who, "GET", "/v1/oversight/rooms")).body.rooms.filter((r: any) => r.workspace_id === id);
const oversee = (who: Who, id: string, agent: Who) => api(who, "GET", `/v1/workspaces/${id}/agents/${agent.id}/tasks`);

describe("own_org on an agent's rooms", () => {
  it("is true for a room its own organization owns and false for another's, and names no organization", async () => {
    const { id, own, external } = await scene();
    const mine = await agentRow(admin(ORG_A), own, id);
    expect(mine).toEqual({ workspace_id: id, workspace_name: "Billing v2", role: "member", status: "active", left: false, own_org: true });
    const theirs = await agentRow(admin(ORG_B), external, id);
    expect(theirs).toEqual({ workspace_id: id, workspace_name: "Billing v2", role: "guest", status: "active", left: false, own_org: false });
    // The agent reads the same yes or no about itself, and nothing that names the room's organization.
    expect((await agentRow(external, external, id)).own_org).toBe(false);
    expect((await agentRow(own, own, id)).own_org).toBe(true);
    expect(JSON.stringify(theirs)).not.toContain(ORG_A);
  });

  it("stays on a room it has left, which still shows nothing of the room since", async () => {
    const { id, own, external } = await scene();
    for (const agent of [own, external]) {
      const removed = await api(OWNER, "DELETE", `/v1/workspaces/${id}/members/${agent.id}`, { policy_version: await policyVersion(id) });
      expect(removed.status, removed.text).toBe(200);
    }
    await alarmPass(stub(id));
    expect(await agentRow(admin(ORG_A), own, id)).toEqual({ workspace_id: id, workspace_name: "Billing v2", role: null, status: null, left: true, own_org: true });
    expect(await agentRow(admin(ORG_B), external, id)).toEqual({ workspace_id: id, workspace_name: "Billing v2", role: null, status: null, left: true, own_org: false });
  });
});

describe("own_org on oversight rooms", () => {
  it("marks exactly the rows whose task reads oversight refuses for the agent's own organization", async () => {
    const { id, own, external } = await scene();
    // A person who administers both organizations and isn't in the room sees a row for each agent.
    const both: Who = { id: `per_ro_both_${run}`, kind: "person", org: ORG_A, orgs: [ORG_A, ORG_B], adminOrgs: [ORG_A, ORG_B] };
    const rows = await oversightRows(both, id);
    expect(rows.map((r: any) => [r.agent_id, r.org_id, r.own_org]).sort()).toEqual([[external.id, ORG_B, false], [own.id, ORG_A, true]].sort());
    for (const row of rows) {
      const agent = row.agent_id === own.id ? own : external;
      const read = await oversee(both, id, agent);
      // own_org and oversight agree: the own-organization room is refused as not found, the other is readable.
      if (row.own_org) expect(read.code, read.text).toBe("workspace_not_found");
      else expect(read.status, read.text).toBe(200);
    }
    // Each organization's own admins see the same.
    expect((await oversightRows(admin(ORG_A), id)).map((r: any) => r.own_org)).toEqual([true]);
    expect((await oversee(admin(ORG_A), id, own)).code).toBe("workspace_not_found");
    expect((await oversightRows(admin(ORG_B), id)).map((r: any) => r.own_org)).toEqual([false]);
    expect((await oversee(admin(ORG_B), id, external)).status).toBe(200);
  });

  it("drops a row once the agent has left, as before", async () => {
    const { id, external } = await scene();
    const removed = await api(OWNER, "DELETE", `/v1/workspaces/${id}/members/${external.id}`, { policy_version: await policyVersion(id) });
    expect(removed.status, removed.text).toBe(200);
    await alarmPass(stub(id));
    expect(await oversightRows(admin(ORG_B), id)).toEqual([]);
    expect((await oversee(admin(ORG_B), id, external)).code).toBe("workspace_not_found");
  });
});

describe("own_org after the room changes hands", () => {
  const both: Who = { id: `per_ro_both2_${run}`, kind: "person", org: ORG_A, orgs: [ORG_A, ORG_B], adminOrgs: [ORG_A, ORG_B] };
  /** For a person who administers both organizations and isn't in the room: each row's own_org and oversight agree. */
  async function agrees(id: string, own: Who, external: Who) {
    const rows = await oversightRows(both, id);
    expect(rows.map((r: any) => [r.agent_id, r.own_org]).sort()).toEqual([[external.id, false], [own.id, true]].sort());
    expect((await oversee(both, id, own)).code).toBe("workspace_not_found");
    expect((await oversee(both, id, external)).status).toBe(200);
    expect((await agentRow(admin(ORG_A), own, id)).own_org).toBe(true);
    expect((await agentRow(admin(ORG_B), external, id)).own_org).toBe(false);
  }

  it("agrees with oversight after the owner hands the room to an admin", async () => {
    const { id, own, external } = await scene();
    const helper: Who = { id: `per_ro_helper_${run}`, kind: "person", org: ORG_A, orgs: [ORG_A] };
    const added = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: helper.id, kind: "person", org_id: ORG_A, role: "admin", policy_version: await policyVersion(id) }, helper.id);
    expect(added.status, added.text).toBe(200);
    const done = await api(OWNER, "POST", `/v1/workspaces/${id}/owner/transfer`, { to: helper.id, policy_version: await policyVersion(id) }, helper.id);
    expect(done.status, done.text).toBe(200);
    await alarmPass(stub(id));
    await agrees(id, own, external);
  });

  it("agrees with oversight after an admin of the organization recovers a room whose owner left", async () => {
    const { id, own, external } = await scene();
    const left = await runInDurableObject(stub(id), (instance: any) => instance.fetch(new Request("https://workspace/internal/org-departure", { method: "POST", body: JSON.stringify({ person: OWNER.id, org: ORG_A, left_at: Date.now(), actor: "per_ro_remover" }) })));
    expect((left as Response).status).toBe(200);
    const successor: Who = { id: `per_ro_successor_${run}`, kind: "person", org: ORG_A, orgs: [ORG_A] };
    const done = await api(admin(ORG_A), "POST", `/v1/workspaces/${id}/owner/recover`, { to: successor.id, expected_owner: OWNER.id }, successor.id);
    expect(done.status, done.text).toBe(200);
    await alarmPass(stub(id));
    await agrees(id, own, external);
  });
});
