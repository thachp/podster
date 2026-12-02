import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

// Last seen (issue 841, the architect's ruling 14 of 2026-12-02): a request made with the agent's own credential is a
// check-in, kept on its Principal at most once a minute. It's stale after three missed one-minute check-ins, and only a
// person who administers the agent's organization sees it. A person's request is never a check-in.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const ORG = "org_ls";
const ADMIN: Who = { id: "per_ls_admin", kind: "person", org: ORG, adminOrgs: [ORG] };
const OTHER_ADMIN: Who = { id: "per_ls_other_admin", kind: "person", org: "org_ls_other", adminOrgs: ["org_ls_other"] };
const MEMBER: Who = { id: "per_ls_member", kind: "person", org: ORG, adminOrgs: [] };
const MINUTE = 60_000;

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: who.gen ?? 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(who: Who, method: string, path: string, body = "{}") {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : body });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

let counter = 0;
async function newAgent(): Promise<Who> {
  const agent: Who = { id: `agt_ls_${++counter}_${crypto.randomUUID().slice(0, 8)}`, org: ORG };
  const res = await api(ADMIN, "PUT", `/v1/agents/${agent.id}`, JSON.stringify({ org_id: ORG, name: agent.id }));
  expect(res.status, res.text).toBe(200);
  return agent;
}

const stub = (agent: Who) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(agent.id));
/** What the Principal keeps, read straight from its storage: null when it has never written one. */
const kept = (agent: Who) =>
  runInDurableObject(stub(agent), (_: any, state: any) =>
    state.storage.sql.exec("SELECT name FROM sqlite_master WHERE name = 'presence'").toArray().length
      ? (state.storage.sql.exec("SELECT last_seen_at FROM presence").toArray()[0]?.last_seen_at ?? null)
      : null,
  ) as Promise<number | null>;
/** Moves the kept check-in, as time passing would. */
const setKept = (agent: Who, at: number) =>
  runInDurableObject(stub(agent), (_: any, state: any) => {
    state.storage.sql.exec("UPDATE presence SET last_seen_at = ?", at);
  });
const read = (who: Who, agent: Who) => api(who, "GET", `/v1/agents/${agent.id}`);
/** A Runner's inbox poll. */
const poll = (agent: Who) => api(agent, "GET", "/v1/inbox");

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("never seen", () => {
  it("is null and 'never' for an agent that has made no request of its own, pairing or registration included", async () => {
    const agent = await newAgent();
    const res = await read(ADMIN, agent);
    expect(res.status, res.text).toBe(200);
    expect(res.body.last_seen_at).toBeNull();
    expect(res.body.presence).toBe("never");
    expect(await kept(agent)).toBeNull();
  });
});

describe("what counts as a check-in", () => {
  it("is the agent's own request, such as an inbox poll", async () => {
    const agent = await newAgent();
    const before = Date.now();
    const polled = await poll(agent);
    expect(polled.status, polled.text).toBe(200);
    const at = await kept(agent);
    expect(at).not.toBeNull();
    expect(at!).toBeGreaterThanOrEqual(before - 1000);
    const res = await read(ADMIN, agent);
    expect(res.body.last_seen_at).toBe(at);
    expect(res.body.presence).toBe("recent");
  });

  it("is any other request the agent makes with its own credential too, such as reading itself", async () => {
    const agent = await newAgent();
    expect((await api(agent, "GET", `/v1/agents/${agent.id}`)).status).toBe(200);
    expect(await kept(agent)).not.toBeNull();
  });

  it("is never a person's request about the agent: its admin's reads of it, its inbox or its rooms", async () => {
    const agent = await newAgent();
    expect((await read(ADMIN, agent)).status).toBe(200);
    expect((await api(ADMIN, "GET", `/v1/agents/${agent.id}/inbox`)).status).toBe(200);
    expect((await api(ADMIN, "GET", `/v1/agents/${agent.id}/participation-policy`)).status).toBe(200);
    expect(await kept(agent)).toBeNull();
    expect((await read(ADMIN, agent)).body.presence).toBe("never");
  });

  it("is never a request the connection check refuses", async () => {
    const agent = await newAgent();
    // An assertion from an older generation is refused before anything else.
    const stale = await api({ ...agent, gen: 7 }, "GET", "/v1/inbox");
    expect(stale.status).not.toBe(200);
    expect(await kept(agent)).toBeNull();
    // Nor once the agent is disconnected.
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`)).status).toBe(200);
    expect((await poll(agent)).status).not.toBe(200);
    expect(await kept(agent)).toBeNull();
  });
});

describe("the write throttle", () => {
  it("writes at most once a minute, however often the agent polls", async () => {
    const agent = await newAgent();
    await poll(agent);
    const earlier = Date.now() - 30_000;
    await setKept(agent, earlier);
    await poll(agent);
    await poll(agent);
    expect(await kept(agent)).toBe(earlier);
  });

  it("writes again once a minute has passed", async () => {
    const agent = await newAgent();
    await poll(agent);
    const earlier = Date.now() - MINUTE - 1000;
    await setKept(agent, earlier);
    const before = Date.now();
    await poll(agent);
    expect(await kept(agent)).toBeGreaterThanOrEqual(before - 1000);
  });

  it("never moves the kept time back from a clock behind it", async () => {
    const agent = await newAgent();
    await poll(agent);
    const ahead = Date.now() + 10 * MINUTE;
    await setKept(agent, ahead);
    await poll(agent);
    expect(await kept(agent)).toBe(ahead);
  });
});

describe("stale", () => {
  it("is recent within three missed one-minute check-ins, and stale after", async () => {
    const agent = await newAgent();
    await poll(agent);
    await setKept(agent, Date.now() - 2 * MINUTE);
    expect((await read(ADMIN, agent)).body.presence).toBe("recent");
    await setKept(agent, Date.now() - 3 * MINUTE - 5000);
    const res = await read(ADMIN, agent);
    expect(res.body.presence).toBe("stale");
    // Stale says nothing about access: the agent is still connected, and its next request is a check-in again.
    expect(res.body.status).toBe("active");
    expect((await poll(agent)).status).toBe(200);
    expect((await read(ADMIN, agent)).body.presence).toBe("recent");
  });
});

describe("who sees it", () => {
  it("is a person who administers the agent's organization", async () => {
    const agent = await newAgent();
    await poll(agent);
    const res = await read(ADMIN, agent);
    expect(typeof res.body.last_seen_at).toBe("number");
    expect(res.body.presence).toBe("recent");
  });

  it("is not a member who doesn't administer it, or another organization's admin: the agent isn't found", async () => {
    const agent = await newAgent();
    await poll(agent);
    for (const who of [MEMBER, OTHER_ADMIN]) {
      const res = await read(who, agent);
      expect(res.status).toBe(404);
      expect(res.text).not.toContain("last_seen_at");
      expect(res.text).not.toContain("presence");
    }
  });

  it("is not the agent itself, which reads the rest of its own identity", async () => {
    const agent = await newAgent();
    const res = await api(agent, "GET", `/v1/agents/${agent.id}`);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(agent.id);
    expect(res.body).not.toHaveProperty("last_seen_at");
    expect(res.body).not.toHaveProperty("presence");
  });

  it("stays after a disconnect, as history, and its admin still sees it", async () => {
    const agent = await newAgent();
    await poll(agent);
    const at = await kept(agent);
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`)).status).toBe(200);
    const res = await read(ADMIN, agent);
    expect(res.body.status).toBe("disconnected");
    expect(res.body.last_seen_at).toBe(at);
  });
});
