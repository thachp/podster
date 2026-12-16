import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

// An agent's advertised specialists (issue 749, slice 2; docs/spec/RUNNER-DEEP-AGENTS.md section 4, answers A2 and A5): the
// role catalog IDs its Runner can run, set by the agent itself on its Principal. A statement, never a grant.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const ORG = "org_sp";
const ADMIN: Who = { id: "per_sp_admin", kind: "person", org: ORG, adminOrgs: [ORG] };
const OTHER_ADMIN: Who = { id: "per_sp_other_admin", kind: "person", org: "org_sp_other", adminOrgs: ["org_sp_other"] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const facts = isAgent ? { gen: who.gen ?? 1, linker: { person: ADMIN.id, since: 1 } } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...facts })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(who: Who, method: string, path: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.internal${path}`, {
    method,
    headers: { "x-podster-assertion": await assertion(who), "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

let counter = 0;
async function newAgent(): Promise<Who> {
  const agent: Who = { id: `agt_sp_${++counter}_${crypto.randomUUID().slice(0, 8)}`, org: ORG };
  const res = await api(ADMIN, "PUT", `/v1/agents/${agent.id}`, { org_id: ORG, name: agent.id });
  expect(res.status, res.text).toBe(200);
  return agent;
}

const stub = (agent: Who) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(agent.id));
const events = (agent: Who) =>
  runInDurableObject(stub(agent), (_: any, state: any) => {
    const sql = state.storage.sql;
    const exists = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'agent_event'").toArray().length > 0;
    return exists ? sql.exec("SELECT type, actor_id, reason FROM agent_event WHERE type = 'agent.specialists_set'").toArray() : [];
  });
const advertise = (agent: Who, body: unknown) => api(agent, "PUT", "/v1/inbox/specialists", body);
const identity = async (who: Who, agent: Who) => (await api(who, "GET", `/v1/agents/${agent.id}`)).body;

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("advertising specialists", () => {
  it("advertises nothing by default", async () => {
    const agent = await newAgent();
    expect((await identity(agent, agent)).specialists).toEqual([]);
    expect((await identity(ADMIN, agent)).specialists).toEqual([]);
  });

  it("stores the agent's own list in catalog order, shows it to the agent and its organization's admins, and records an ID-only event", async () => {
    const agent = await newAgent();
    const set = await advertise(agent, { specialists: ["full_stack_engineer", "product_manager"] });
    expect(set.status, set.text).toBe(200);
    expect(set.body.specialists).toEqual(["product_manager", "full_stack_engineer"]);
    expect(typeof set.body.set_at).toBe("number");
    expect((await identity(agent, agent)).specialists).toEqual(["product_manager", "full_stack_engineer"]);
    expect((await identity(ADMIN, agent)).specialists).toEqual(["product_manager", "full_stack_engineer"]);
    // Another organization's admin can't read the agent at all.
    expect((await api(OTHER_ADMIN, "GET", `/v1/agents/${agent.id}`)).code).toBe("agent_not_found");
    const recorded = await events(agent);
    expect(recorded).toEqual([{ type: "agent.specialists_set", actor_id: agent.id, reason: "agent.advertised" }]);
    // The event holds IDs and codes only, never the list.
    expect(JSON.stringify(recorded)).not.toContain("product_manager");
  });

  it("records at most 6 change events an hour; past that the list still changes, with no event (review low of PR 1283)", async () => {
    const agent = await newAgent();
    const lists = [["product_manager"], ["full_stack_engineer"]];
    for (let i = 0; i < 9; i++) expect((await advertise(agent, { specialists: lists[i % 2] })).status).toBe(200);
    expect((await identity(ADMIN, agent)).specialists).toEqual(["product_manager"]);
    expect(await events(agent)).toHaveLength(6);
  });

  it("replaces the whole list, is safe to retry, and an empty list advertises nothing", async () => {
    const agent = await newAgent();
    await advertise(agent, { specialists: ["product_manager", "full_stack_engineer"] });
    const again = await advertise(agent, { specialists: ["full_stack_engineer", "product_manager"] });
    expect(again.body.specialists).toEqual(["product_manager", "full_stack_engineer"]);
    // The same set again writes nothing new.
    expect(await events(agent)).toHaveLength(1);
    expect((await advertise(agent, { specialists: ["full_stack_engineer"] })).body.specialists).toEqual(["full_stack_engineer"]);
    expect((await advertise(agent, { specialists: [] })).body.specialists).toEqual([]);
    expect((await identity(ADMIN, agent)).specialists).toEqual([]);
    expect(await events(agent)).toHaveLength(3);
  });

  it("refuses an ID the catalog doesn't offer, a label, Auto and a near miss with catalog_id_unknown, and stores nothing", async () => {
    const agent = await newAgent();
    await advertise(agent, { specialists: ["product_manager"] });
    for (const id of ["pastry_chef", "Product manager", "PRODUCT_MANAGER", "auto", "general-purpose", "product_manager "]) {
      const res = await advertise(agent, { specialists: ["full_stack_engineer", id] });
      expect([id, res.status, res.code]).toEqual([id, 400, "catalog_id_unknown"]);
    }
    expect((await identity(ADMIN, agent)).specialists).toEqual(["product_manager"]);
  });

  it("refuses a malformed body with invalid_argument", async () => {
    const agent = await newAgent();
    const catalog = ["product_manager", "full_stack_engineer", "frontend_engineer", "backend_engineer", "architect", "qa", "code_reviewer", "ui_ux_designer", "system_designer", "devops_release", "security_reviewer", "mobile_engineer", "data_engineer", "technical_writer"];
    expect((await advertise(agent, { specialists: catalog })).body.specialists).toEqual(catalog);
    for (const body of [{}, { specialists: "product_manager" }, { specialists: [1] }, { specialists: [null] }, { specialists: ["qa", "qa"] }, { specialists: [...catalog, "qa"] }, { specialists: [], preset: "coordinator" }, "not json", []]) {
      const res = await advertise(agent, body);
      expect([JSON.stringify(body), res.status, res.code]).toEqual([JSON.stringify(body), 400, "invalid_argument"]);
    }
    expect((await identity(ADMIN, agent)).specialists).toEqual(catalog);
  });

  it("is the agent's own: a person, even its organization's admin, can't set it", async () => {
    const agent = await newAgent();
    expect((await api(ADMIN, "PUT", "/v1/inbox/specialists", { specialists: ["qa"] })).code).toBe("not_found");
    expect((await api(ADMIN, "PUT", `/v1/agents/${agent.id}/specialists`, { specialists: ["qa"] })).status).toBe(404);
    expect((await identity(ADMIN, agent)).specialists).toEqual([]);
  });

  it("grants nothing: the agent's connection and identity are otherwise unchanged", async () => {
    const agent = await newAgent();
    const before = await identity(ADMIN, agent);
    await advertise(agent, { specialists: ["product_manager"] });
    const after = await identity(ADMIN, agent);
    // Last seen moves with the agent's own request (issue 841), so it's left out of the comparison.
    const steady = ({ last_seen_at, presence, ...rest }: any) => rest;
    expect(steady({ ...after, specialists: [] })).toEqual(steady(before));
  });
});

describe("disconnecting", () => {
  it("clears the list, refuses the old credential, and a reconnect advertises nothing", async () => {
    const agent = await newAgent();
    await advertise(agent, { specialists: ["product_manager"] });
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`)).status).toBe(200);
    expect((await identity(ADMIN, agent)).specialists).toEqual([]);
    expect((await advertise(agent, { specialists: ["qa"] })).status).not.toBe(200);
    const back = await api(ADMIN, "POST", `/v1/agents/${agent.id}/reconnect`);
    expect(back.status, back.text).toBe(200);
    expect((await identity(ADMIN, agent)).specialists).toEqual([]);
    const fresh = { ...agent, gen: back.body.generation };
    expect((await advertise(fresh, { specialists: ["qa"] })).body.specialists).toEqual(["qa"]);
  });
});
