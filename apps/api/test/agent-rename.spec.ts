import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

// Renaming an agent (issue 847, the architect's ruling 11 of 2026-12-02): on the agent's own Principal, the display name
// only. Only a person who administers its organization, the rule disconnect and archive use. Names needn't be unique, a
// name is checked for length and characters, and the event it records holds IDs only.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const ORG = "org_ar";
const ADMIN: Who = { id: "per_ar_admin", kind: "person", org: ORG, adminOrgs: [ORG] };
const OTHER_ADMIN: Who = { id: "per_ar_other_admin", kind: "person", org: "org_ar_other", adminOrgs: ["org_ar_other"] };
const MEMBER: Who = { id: "per_ar_member", kind: "person", org: ORG, adminOrgs: [] };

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
  const agent: Who = { id: `agt_ar_${++counter}_${crypto.randomUUID().slice(0, 8)}`, org: ORG };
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
const rename = (who: Who, agent: Who, name: unknown, idempotencyKey?: string) => api(who, "POST", `/v1/agents/${agent.id}/rename`, idempotencyKey, JSON.stringify({ name }));
const archive = (who: Who, agent: Who, idempotencyKey?: string) => api(who, "POST", `/v1/agents/${agent.id}/archive`, idempotencyKey);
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

const RENAMED = { type: "agent.renamed", actor_id: ADMIN.id, reason: "owner.renamed" };

describe("renaming", () => {
  it("changes the name only, with one ID-only event", async () => {
    const agent = await newAgent();
    const before = (await read(agent)).body;
    const done = await rename(ADMIN, agent, "  Gigi  ");
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ id: agent.id, org_id: ORG, name: "Gigi", status: "active", generation: before.generation, archived_at: null, name_seq: 1 });
    expect((await read(agent)).body).toMatchObject({ ...before, name: "Gigi" });
    expect(await events(agent)).toEqual([RENAMED]);
    // Neither name is kept in the event.
    const raw = await runInDurableObject(stub(agent), (_: any, state: any) => JSON.stringify(state.storage.sql.exec("SELECT * FROM agent_event").toArray()));
    expect(raw).not.toContain("Gigi");
    expect(raw).not.toContain(agent.id);
  });

  it("lets two agents share a name, and a swapped pair be put right in any order", async () => {
    const [hari, gigi] = [await newAgent(), await newAgent()];
    expect((await rename(ADMIN, hari, "Gigi")).status).toBe(200);
    expect((await rename(ADMIN, gigi, "Gigi")).status).toBe(200);
    expect((await rename(ADMIN, hari, "Hari")).status).toBe(200);
    expect([(await read(hari)).body.name, (await read(gigi)).body.name]).toEqual(["Hari", "Gigi"]);
  });

  it("works for a disconnected or archived agent, and keeps it so", async () => {
    const agent = await disconnectedAgent();
    expect((await archive(ADMIN, agent)).status).toBe(200);
    const done = await rename(ADMIN, agent, "Old helper");
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ name: "Old helper", status: "disconnected" });
    expect(typeof done.body.archived_at).toBe("number");
  });

  it("is only for a person who administers the agent's organization", async () => {
    const agent = await newAgent();
    const before = (await read(agent)).body.name;
    expect((await rename(agent, agent, "Self")).code).toBe("not_allowed");
    // Anyone else learns nothing about the agent, as for its other reads and commands.
    expect((await rename(OTHER_ADMIN, agent, "Theirs")).code).toBe("agent_not_found");
    expect((await rename(MEMBER, agent, "Mine")).code).toBe("agent_not_found");
    expect((await read(agent)).body.name).toBe(before);
    expect(await events(agent)).toEqual([]);
  });

  it("refuses a name that's empty, too long, not a string or holds a control or direction override", async () => {
    const agent = await newAgent();
    const before = (await read(agent)).body.name;
    for (const name of ["", "  ", "a".repeat(201), "\u30A8".repeat(67), "Ha\nri", "Ha\u0000ri", "Ha\u2028ri", "Hari\u202E", "Ha\u200Bri", "Ha\uFEFFri", "Ha\u061Cri", "\u200D", "\u3164", 7, null, undefined]) {
      const refused = await rename(ADMIN, agent, name);
      expect([refused.status, refused.code], JSON.stringify(name)).toEqual([400, "invalid_argument"]);
    }
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/rename`, undefined, "not json")).code).toBe("invalid_argument");
    expect((await rename(ADMIN, agent, "a".repeat(200))).status).toBe(200);
    expect((await read(agent)).body.name).toBe("a".repeat(200));
    expect(before).not.toBe("a".repeat(200));
  });

  it("writes nothing for the name it has, and a retry with the same key gets the first answer", async () => {
    const agent = await newAgent();
    const first = await rename(ADMIN, agent, "Gigi", "k-rename");
    expect(first.status, first.text).toBe(200);
    expect((await rename(ADMIN, agent, "Gigi", "k-rename")).body).toEqual(first.body);
    const again = await rename(ADMIN, agent, " Gigi ");
    expect(again.body.name_seq).toBe(1);
    expect(await events(agent)).toEqual([RENAMED]);
    // The same key for another name, or for another command, is refused, and changes nothing.
    expect((await rename(ADMIN, agent, "Other", "k-rename")).code).toBe("idempotency_mismatch");
    expect((await archive(ADMIN, agent, "k-rename")).code).toBe("idempotency_mismatch");
    expect((await read(agent)).body.name).toBe("Gigi");
  });

  it("keeps the inbox", async () => {
    const agent = await newAgent();
    const delivered = await stub(agent).fetch("https://principal/internal/deliver", {
      method: "POST",
      body: JSON.stringify({ event_id: `evt_${agent.id}`, workspace_id: "ws_ar", type: "task.offered", actor_id: ADMIN.id, task_id: "tsk_ar", event_seq: 1 }),
    });
    expect(delivered.status).toBe(200);
    const inboxBefore = (await api(ADMIN, "GET", `/v1/agents/${agent.id}/inbox`)).body;
    expect((await rename(ADMIN, agent, "Renamed")).status).toBe(200);
    expect((await api(ADMIN, "GET", `/v1/agents/${agent.id}/inbox`)).body).toEqual(inboxBefore);
    expect(inboxBefore.events.map((e: any) => e.event_id)).toContain(`evt_${agent.id}`);
  });
});
