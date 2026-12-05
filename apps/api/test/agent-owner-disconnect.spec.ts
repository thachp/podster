import { env, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

// An agent's owner disconnects it without being an admin (issue 887's staging follow-up). ACCESS-CONTROL.md gives a global
// disconnect to the agent's owner or an admin of its organization. The gateway states, from its own rows, that a person
// linked one of the agent's credentials and when (`agent_link`); the agent's Principal checks that it names this agent and
// that they're still in its organization on a membership from before that link, and decides. Nothing else is widened:
// reading, reconnecting, archiving and renaming stay with admins.

const BINDINGS = env as any;
let key: any;
const ORG = "org_aod";
type Who = { id: string; kind?: "agent" | "person"; org: string; orgs?: string[]; adminOrgs?: string[]; since?: number; link?: { agent: string; since: number } };
const ADMIN: Who = { id: "per_aod_admin", kind: "person", org: ORG, adminOrgs: [ORG] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const orgs = who.orgs ?? [who.org];
  const person = { orgs, admin_orgs: who.adminOrgs ?? [], org_since: Object.fromEntries(orgs.map((o) => [o, who.since ?? 1])), ...(who.link ? { agent_link: who.link } : {}) };
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: 1 } : person) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(who: Who, method: string, path: string, body = "{}") {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json", "idempotency-key": crypto.randomUUID() };
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : body });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

let counter = 0;
async function newAgent(): Promise<string> {
  const agent = `agt_aod_${++counter}_${crypto.randomUUID().slice(0, 8)}`;
  const res = await api(ADMIN, "PUT", `/v1/agents/${agent}`, JSON.stringify({ org_id: ORG, name: agent }));
  expect(res.status, res.text).toBe(200);
  return agent;
}

/** A member of the organization who isn't an admin, holding a link to `agent` made at time 10. */
const owner = (agent: string, extra: Partial<Who> = {}): Who => ({ id: "per_aod_owner", kind: "person", org: ORG, adminOrgs: [], since: 5, link: { agent, since: 10 }, ...extra });
const disconnect = (who: Who, agent: string) => api(who, "POST", `/v1/agents/${agent}/disconnect`);
const status = async (agent: string) => (await api(ADMIN, "GET", `/v1/agents/${agent}`)).body.status as string;

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("an agent's owner who isn't an admin", () => {
  it("disconnects their own agent", async () => {
    const agent = await newAgent();
    const off = await disconnect(owner(agent), agent);
    expect(off.status, off.text).toBe(200);
    expect(off.body).toMatchObject({ id: agent, status: "disconnected" });
    expect(await status(agent)).toBe("disconnected");
  });

  it("can't do anything else with it: read, reconnect, archive or rename", async () => {
    const agent = await newAgent();
    expect((await api(owner(agent), "GET", `/v1/agents/${agent}`)).code).toBe("agent_not_found");
    expect((await disconnect(owner(agent), agent)).status).toBe(200);
    for (const verb of ["reconnect", "archive", "restore", "rename"]) {
      const refused = await api(owner(agent), "POST", `/v1/agents/${agent}/${verb}`, JSON.stringify({ name: "x" }));
      expect(refused.code, verb).toBe("agent_not_found");
    }
    expect(await status(agent)).toBe("disconnected");
  });

  it("is refused without a link to this agent, outside its organization, or on a membership newer than the link", async () => {
    const agent = await newAgent();
    const other = await newAgent();
    const member: Who = { id: "per_aod_member", kind: "person", org: ORG, adminOrgs: [] };
    for (const [label, who] of [
      ["no link", member],
      ["a link to another agent", owner(other)],
      ["left the organization", owner(agent, { org: "org_aod_elsewhere", orgs: ["org_aod_elsewhere"] })],
      ["rejoined after the link", owner(agent, { since: 11 })],
    ] as const) {
      expect((await disconnect(who, agent)).code, label).toBe("agent_not_found");
    }
    // An agent's credential never carries a person's link, and the agent doesn't disconnect itself.
    expect((await disconnect({ id: agent, org: ORG }, agent)).status).not.toBe(200);
    expect(await status(agent)).toBe("active");
  });
});
