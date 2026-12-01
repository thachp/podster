import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

// Archiving an agent (issue 783, the architect's ruling 4 of 2026-12-01): on the agent's own Principal, a hide from its
// owner's default list. Only a disconnected agent, only by a person who administers its organization, with no effect on
// authority, the inbox or history. A restore, or a reconnect, puts it back.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const ORG = "org_aa";
const ADMIN: Who = { id: "per_aa_admin", kind: "person", org: ORG, adminOrgs: [ORG] };
const OTHER_ADMIN: Who = { id: "per_aa_other_admin", kind: "person", org: "org_aa_other", adminOrgs: ["org_aa_other"] };
const MEMBER: Who = { id: "per_aa_member", kind: "person", org: ORG, adminOrgs: [] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: who.gen ?? 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(who: Who, method: string, path: string, idempotencyKey?: string, body = "{}") {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  if (idempotencyKey !== undefined) headers["idempotency-key"] = idempotencyKey;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : body });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

let counter = 0;
async function newAgent(): Promise<Who> {
  const agent: Who = { id: `agt_aa_${++counter}_${crypto.randomUUID().slice(0, 8)}`, org: ORG };
  const res = await api(ADMIN, "PUT", `/v1/agents/${agent.id}`, undefined, JSON.stringify({ org_id: ORG, name: agent.id }));
  expect(res.status, res.text).toBe(200);
  return agent;
}

/** A registered agent whose disconnect has finished: it was in no room, so nothing is left to confirm it. */
async function disconnectedAgent(): Promise<Who> {
  const agent = await newAgent();
  const off = await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`);
  expect(off.status, off.text).toBe(200);
  expect(off.body.status).toBe("disconnected");
  return agent;
}

const stub = (agent: Who) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(agent.id));
const archive = (who: Who, agent: Who, idempotencyKey?: string) => api(who, "POST", `/v1/agents/${agent.id}/archive`, idempotencyKey);
const restore = (who: Who, agent: Who, idempotencyKey?: string) => api(who, "POST", `/v1/agents/${agent.id}/restore`, idempotencyKey);
const read = (agent: Who) => api(ADMIN, "GET", `/v1/agents/${agent.id}`);
const events = (agent: Who) =>
  runInDurableObject(stub(agent), (_: any, state: any) =>
    state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'agent_event'").toArray().length
      ? state.storage.sql.exec("SELECT type, actor_id, reason FROM agent_event ORDER BY seq").toArray().map((r: any) => ({ ...r }))
      : [],
  );

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("the default", () => {
  it("is not archived, and the read says so", async () => {
    const agent = await newAgent();
    expect((await read(agent)).body.archived_at).toBeNull();
  });
});

describe("archiving", () => {
  it("hides a disconnected agent, with one event, and leaves its connection as it was", async () => {
    const agent = await disconnectedAgent();
    const before = (await read(agent)).body;
    const done = await archive(ADMIN, agent);
    expect(done.status, done.text).toBe(200);
    expect(typeof done.body.archived_at).toBe("number");
    expect(done.body).toMatchObject({ id: agent.id, status: "disconnected", generation: before.generation });
    expect((await read(agent)).body.archived_at).toBe(done.body.archived_at);
    expect(await events(agent)).toEqual([{ type: "agent.archived", actor_id: ADMIN.id, reason: "owner.archived" }]);
  });

  it("is refused for a connected agent, which stays in the list", async () => {
    const agent = await newAgent();
    const refused = await archive(ADMIN, agent);
    expect(refused.status).toBe(409);
    expect(refused.code).toBe("invalid_transition");
    expect((await read(agent)).body.archived_at).toBeNull();
    expect(await events(agent)).toEqual([]);
  });

  it("is refused while a disconnect hasn't finished", async () => {
    const agent = await newAgent();
    // A room that never confirms keeps the disconnect going.
    const held = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}/disconnect`, {
      method: "POST",
      headers: { "x-podster-assertion": await assertion(ADMIN), "content-type": "application/json", "x-test-hold-fan-out": "hold" },
      body: "{}",
    });
    expect(held.status).toBe(200);
    expect(((await held.json()) as any).status).toBe("disconnecting");
    expect((await archive(ADMIN, agent)).code).toBe("invalid_transition");
    expect((await read(agent)).body.archived_at).toBeNull();
  });

  it("is only for a person who administers the agent's organization", async () => {
    // A disconnected agent is refused at the API's edge, so the agent's own ask is tried while it's connected.
    const connected = await newAgent();
    expect((await archive(connected, connected)).code).toBe("not_allowed");
    expect((await restore(connected, connected)).code).toBe("not_allowed");
    const agent = await disconnectedAgent();
    expect((await archive(agent, agent)).code).toBe("agent_disconnected");
    // Anyone else learns nothing about the agent, as for its other reads and commands.
    expect((await archive(OTHER_ADMIN, agent)).code).toBe("agent_not_found");
    expect((await archive(MEMBER, agent)).code).toBe("agent_not_found");
    expect((await restore(OTHER_ADMIN, agent)).code).toBe("agent_not_found");
    expect((await read(agent)).body.archived_at).toBeNull();
    expect(await events(agent)).toEqual([]);
  });

  it("again changes nothing, and a retry with the same key gets the first answer", async () => {
    const agent = await disconnectedAgent();
    const first = await archive(ADMIN, agent, "k-archive");
    expect(first.status, first.text).toBe(200);
    const retry = await archive(ADMIN, agent, "k-archive");
    expect(retry.body).toEqual(first.body);
    const again = await archive(ADMIN, agent);
    expect(again.body.archived_at).toBe(first.body.archived_at);
    expect(await events(agent)).toHaveLength(1);
    // The same key for the other command is refused, and changes nothing.
    expect((await restore(ADMIN, agent, "k-archive")).code).toBe("idempotency_mismatch");
    expect((await read(agent)).body.archived_at).toBe(first.body.archived_at);
  });

  it("keeps the inbox and its history", async () => {
    const agent = await newAgent();
    const delivered = await stub(agent).fetch("https://principal/internal/deliver", {
      method: "POST",
      body: JSON.stringify({ event_id: `evt_${agent.id}`, workspace_id: "ws_aa", type: "task.offered", actor_id: ADMIN.id, task_id: "tsk_aa", event_seq: 1 }),
    });
    expect(delivered.status).toBe(200);
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`)).body.status).toBe("disconnected");
    const inboxBefore = (await api(ADMIN, "GET", `/v1/agents/${agent.id}/inbox`)).body;
    expect((await archive(ADMIN, agent)).status).toBe(200);
    expect((await api(ADMIN, "GET", `/v1/agents/${agent.id}/inbox`)).body).toEqual(inboxBefore);
    expect(inboxBefore.events.map((e: any) => e.event_id)).toContain(`evt_${agent.id}`);
  });
});

describe("restoring", () => {
  it("puts it back without reconnecting it", async () => {
    const agent = await disconnectedAgent();
    await archive(ADMIN, agent);
    const back = await restore(ADMIN, agent);
    expect(back.status, back.text).toBe(200);
    expect(back.body).toMatchObject({ archived_at: null, status: "disconnected" });
    expect(await events(agent)).toEqual([
      { type: "agent.archived", actor_id: ADMIN.id, reason: "owner.archived" },
      { type: "agent.restored", actor_id: ADMIN.id, reason: "owner.restored" },
    ]);
  });

  it("is refused to the agent itself, and changes nothing for one not archived", async () => {
    const agent = await disconnectedAgent();
    await archive(ADMIN, agent);
    expect((await restore(agent, agent)).code).toBe("agent_disconnected");
    expect(typeof (await read(agent)).body.archived_at).toBe("number");
    const other = await disconnectedAgent();
    const unchanged = await restore(ADMIN, other);
    expect(unchanged.status, unchanged.text).toBe(200);
    expect(unchanged.body.archived_at).toBeNull();
    expect(await events(other)).toEqual([]);
  });

  it("happens with a reconnect, in the same transaction", async () => {
    const agent = await disconnectedAgent();
    await archive(ADMIN, agent);
    const on = await api(ADMIN, "POST", `/v1/agents/${agent.id}/reconnect`);
    expect(on.status, on.text).toBe(200);
    expect(on.body.status).toBe("active");
    expect((await read(agent)).body.archived_at).toBeNull();
    expect((await events(agent)).at(-1)).toEqual({ type: "agent.restored", actor_id: ADMIN.id, reason: "reconnected" });
  });
});
