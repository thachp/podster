import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// Issue 867: the room read's roster names the agents it already shows, by `display_name` beside the stable `principal_id`.
// The name is read at the time of the read from the agent's own Principal, where a rename writes it, and only the caller's
// own organization's agents are named, as Team names them. The rows themselves don't change: a roster limited to the
// caller's own row stays that one row.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[] };
const ORG = "org_rn";
const OTHER_ORG = "org_rn_other";
const OWNER: Who = { id: "per_rn_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const BUILDER: Who = { id: "agt_rn_builder", org: ORG };
const REVIEWER: Who = { id: "agt_rn_reviewer", org: ORG };
const GUEST: Who = { id: "agt_rn_guest", org: ORG };
const EXTERNAL: Who = { id: "agt_rn_external", org: OTHER_ORG };
const orgAdmin = (org: string): Who => ({ id: `per_rn_admin_${org}`, kind: "person", org, adminOrgs: [org] });
const AGENTS = [BUILDER, REVIEWER, GUEST, EXTERNAL];

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `rn-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

/** Renamed by an admin of its organization, as the web's rename does. */
async function rename(agent: Who, name: string) {
  const done = await api(orgAdmin(agent.org), "POST", `/v1/agents/${agent.id}/rename`, { name });
  expect(done.status, done.text).toBe(200);
  expect(done.body.name).toBe(name);
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const who of AGENTS) {
    const res = await api(orgAdmin(who.org), "PUT", `/v1/agents/${who.id}`, { org_id: who.org, name: `${who.id} at first` });
    if (res.status !== 200) throw new Error(`register ${who.id}: ${res.status}`);
  }
});

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const principalStub = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version as number;

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

/** A room with its owner, two member agents, a guest agent and another organization's agent, invited as a guest. */
async function room() {
  const id: string = (await api(OWNER, "POST", "/v1/workspaces", { name: "Roster names" })).body.id;
  madeRooms.push(id);
  for (const [who, role] of [[BUILDER, "member"], [REVIEWER, "member"], [GUEST, "guest"]] as const) {
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "agent", org_id: ORG, role, policy_version: await version(id) });
    expect(made.status, `add ${who.id}: ${made.text}`).toBe(200);
  }
  const invite = await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { role: "guest", invited_org_id: OTHER_ORG, policy_version: await version(id) });
  expect(invite.status, invite.text).toBe(200);
  const accepted = await api(orgAdmin(OTHER_ORG), "POST", "/v1/invitations/accept", { token: invite.body.token, org_id: OTHER_ORG, agents: [EXTERNAL.id] });
  expect(accepted.status, accepted.text).toBe(200);
  await manualAlarms(stub(id));
  return id;
}

type Row = { principal_id: string; kind: string; display_name?: unknown };
async function roster(who: Who, id: string): Promise<Row[]> {
  const read = await api(who, "GET", `/v1/workspaces/${id}`);
  expect(read.status, read.text).toBe(200);
  return read.body.members;
}
const names = (rows: Row[]) => Object.fromEntries(rows.map((row) => [row.principal_id, row.display_name]));

describe("agents' display names on the roster", () => {
  it("names the caller's own organization's agents it already shows, and not another organization's agent", async () => {
    await rename(BUILDER, "Builder");
    await rename(REVIEWER, "Reviewer");
    const id = await room();
    const rows = await roster(BUILDER, id);
    expect(rows.map((row) => row.principal_id).sort()).toEqual([BUILDER.id, REVIEWER.id, GUEST.id, EXTERNAL.id].sort());
    expect(names(rows)).toEqual({ [BUILDER.id]: "Builder", [REVIEWER.id]: "Reviewer", [GUEST.id]: `${GUEST.id} at first`, [EXTERNAL.id]: undefined });
    // The fields that were there before are all still there.
    for (const row of rows) expect(Object.keys(row)).toEqual(expect.arrayContaining(["principal_id", "kind", "org_id", "role", "guest_can_create"]));
    // A person of the room's organization reads the same names, the rule Team uses.
    expect(names(await roster(OWNER, id))).toEqual(names(rows));
  });

  it("shows a rename on the next read, under the same ID, and keeps no copy in the room", async () => {
    const id = await room();
    await rename(REVIEWER, "Code reviewer");
    const before = (await roster(BUILDER, id)).find((row) => row.principal_id === REVIEWER.id);
    expect(before?.display_name).toBe("Code reviewer");
    await rename(REVIEWER, "Security reviewer");
    const after = (await roster(BUILDER, id)).find((row) => row.principal_id === REVIEWER.id);
    expect(after).toEqual({ ...before, display_name: "Security reviewer" });
    // Read from the agent's own Principal each time: the room holds no name to go stale.
    const kept = await inRoom(id, (sql) => JSON.stringify(sql.exec("SELECT * FROM member").toArray()));
    for (const name of ["Code reviewer", "Security reviewer"]) expect(kept).not.toContain(name);
  });

  it("adds no row to a roster limited to the caller's own row", async () => {
    const id = await room();
    for (const who of [GUEST, EXTERNAL]) {
      const rows = await roster(who, id);
      expect(rows.map((row) => row.principal_id), who.id).toEqual([who.id]);
    }
    expect((await roster(GUEST, id))[0].display_name).toBe(`${GUEST.id} at first`);
    // Another organization's agent is named only to its own organization.
    expect((await roster(EXTERNAL, id))[0].display_name).toBe(`${EXTERNAL.id} at first`);
    const body = JSON.stringify((await api(GUEST, "GET", `/v1/workspaces/${id}`)).body);
    for (const other of ["Builder", "Reviewer", BUILDER.id, REVIEWER.id, EXTERNAL.id]) expect(body).not.toContain(other);
  });

  it("leaves the name out, as unknown, for an agent whose Principal has no connection", async () => {
    const id = await room();
    const ghost = "agt_rn_ghost";
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) SELECT ?, 'agent', ?, 'member', added_by, added_at FROM member WHERE principal_id = ?", ghost, ORG, BUILDER.id);
    });
    const rows = await roster(OWNER, id);
    expect(rows.find((row) => row.principal_id === ghost)).toBeDefined();
    expect(rows.find((row) => row.principal_id === ghost)?.display_name).toBeUndefined();
    expect(rows.find((row) => row.principal_id === BUILDER.id)?.display_name).toBeTypeOf("string");
  });

  it("leaves out a name the rename's own check would refuse, such as one with a bidi or control character", async () => {
    const id = await room();
    const agents = [] as Who[];
    for (const name of ["Ha\u202eri", "Line\nbreak", "\u200b\u200d", "a".repeat(201)]) {
      const agent: Who = { id: `agt_rn_bad_${agents.length}_${crypto.randomUUID().slice(0, 8)}`, org: ORG };
      expect((await api(orgAdmin(ORG), "PUT", `/v1/agents/${agent.id}`, { org_id: ORG, name: "Fine" })).status).toBe(200);
      // As a registration or pairing could have left it: neither runs the rename's check.
      await runInDurableObject(principalStub(agent.id), (_: any, state: any) => void state.storage.sql.exec("UPDATE connection SET name = ?", name));
      const added = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: agent.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id) });
      expect(added.status, added.text).toBe(200);
      agents.push(agent);
    }
    const rows = await roster(BUILDER, id);
    for (const agent of agents) {
      const row = rows.find((r) => r.principal_id === agent.id);
      expect(row, agent.id).toBeDefined();
      expect(row?.display_name, agent.id).toBeUndefined();
    }
    expect(rows.find((row) => row.principal_id === BUILDER.id)?.display_name).toBeTypeOf("string");
  });

  it("leaves out a name whose Principal answers for another organization than the room's row", async () => {
    const id = await room();
    const agent: Who = { id: `agt_rn_moved_${crypto.randomUUID().slice(0, 8)}`, org: ORG };
    expect((await api(orgAdmin(ORG), "PUT", `/v1/agents/${agent.id}`, { org_id: ORG, name: "Moved" })).status).toBe(200);
    const added = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: agent.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id) });
    expect(added.status, added.text).toBe(200);
    expect((await roster(BUILDER, id)).find((row) => row.principal_id === agent.id)?.display_name).toBe("Moved");
    await runInDurableObject(principalStub(agent.id), (_: any, state: any) => void state.storage.sql.exec("UPDATE connection SET org_id = ?", OTHER_ORG));
    expect((await roster(BUILDER, id)).find((row) => row.principal_id === agent.id)?.display_name).toBeUndefined();
  });

  it("keeps the names that came back in time and leaves out a slow Principal's, without waiting for it", async () => {
    const id = await room();
    // The test build's Principal for an `agt_slow_name_` agent takes 5 s to answer the name read; the roster waits about 1 s.
    const slow: Who = { id: `agt_slow_name_${crypto.randomUUID().slice(0, 8)}`, org: ORG };
    expect((await api(orgAdmin(ORG), "PUT", `/v1/agents/${slow.id}`, { org_id: ORG, name: "Slow" })).status).toBe(200);
    const added = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: slow.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id) });
    expect(added.status, added.text).toBe(200);
    // Without the deadline the read would wait for the slow answer and name it, so its name being left out shows the deadline held.
    const rows = await roster(BUILDER, id);
    expect(rows.find((row) => row.principal_id === slow.id)).toBeDefined();
    expect(rows.find((row) => row.principal_id === slow.id)?.display_name).toBeUndefined();
    expect(rows.find((row) => row.principal_id === REVIEWER.id)?.display_name).toBeTypeOf("string");
    expect(rows.find((row) => row.principal_id === GUEST.id)?.display_name).toBeTypeOf("string");
  });
});
