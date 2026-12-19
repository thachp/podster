import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// Issue 523: the room read's `setup`, the facts a Runner's starter run policy is made from: the room's ID, its organization
// and its linked repository's full name and numeric ID, or null. Only for an agent that could receive a grant here. Links
// are written straight into the room, as the grant tests do.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[] };
const ORG = "org_sf";
const OTHER_ORG = "org_sf_other";
const OWNER: Who = { id: "per_sf_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const AGENT: Who = { id: "agt_sf_agent", org: ORG };
const GUEST_AGENT: Who = { id: "agt_sf_guest", org: ORG };
const PUBLIC_AGENT: Who = { id: "agt_sf_public", org: ORG };
const EXTERNAL_AGENT: Who = { id: "agt_sf_external", org: OTHER_ORG };
const orgAdmin = (org: string): Who => ({ id: `per_sf_admin_${org}`, kind: "person", org, adminOrgs: [org] });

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
  if (method !== "GET") headers["idempotency-key"] = `sf-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const who of [AGENT, GUEST_AGENT, PUBLIC_AGENT, EXTERNAL_AGENT]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${who.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(orgAdmin(who.org)) }, body: JSON.stringify({ org_id: who.org, name: who.id }) });
    if (res.status !== 200) throw new Error(`register ${who.id}: ${res.status}`);
  }
});

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version as number;

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

const REPO_ID = 4815162342;

/** A room with its owner, a member agent, a guest agent, an agent that joined by a public claim and another organization's agent. */
async function room(options: { managed?: boolean } = {}) {
  const id: string = (await api(OWNER, "POST", "/v1/workspaces", { name: "Setup facts" })).body.id;
  madeRooms.push(id);
  for (const [who, role] of [[AGENT, "member"], [GUEST_AGENT, "guest"], [PUBLIC_AGENT, "guest"]] as const) {
    const made = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "agent", org_id: ORG, role, policy_version: await version(id) });
    expect(made.status, `add ${who.id}: ${made.text}`).toBe(200);
  }
  const invite = await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { role: "guest", invited_org_id: OTHER_ORG, policy_version: await version(id) });
  expect(invite.status, invite.text).toBe(200);
  const accepted = await api(orgAdmin(OTHER_ORG), "POST", "/v1/invitations/accept", { token: invite.body.token, org_id: OTHER_ORG, agents: [EXTERNAL_AGENT.id] });
  expect(accepted.status, accepted.text).toBe(200);
  await inRoom(id, (sql) => {
    sql.exec("UPDATE member SET joined_via = 'public' WHERE principal_id = ?", PUBLIC_AGENT.id);
    if (options.managed !== false) sql.exec("CREATE TABLE test_managed_repositories_on (x INTEGER)");
  });
  await manualAlarms(stub(id));
  return id;
}

const link = (id: string, repoId = REPO_ID, name = "podsterx/engineering") => inRoom(id, (sql) => {
  sql.exec("DELETE FROM repo_link");
  sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, ?, 'public', 'main', 'ready', ?, 1000, 2000, 2000)", repoId, name, OWNER.id);
});
const unlink = (id: string) => inRoom(id, (sql) => void sql.exec("DELETE FROM repo_link"));
const give = async (id: string, who: Who, action: "push" | "merge" = "push") => {
  const given = await api(OWNER, "POST", `/v1/workspaces/${id}/repository/grants`, { policy_version: await version(id), principal_id: who.id, action });
  expect(given.status, given.text).toBe(200);
  return given.body;
};
const setup = async (who: Who, id: string) => {
  const read = await api(who, "GET", `/v1/workspaces/${id}`);
  expect(read.status, read.text).toBe(200);
  return read.body.setup;
};
const REPO = { full_name: "podsterx/engineering", provider_repo_id: REPO_ID };

describe("the room read's setup facts", () => {
  it("tells an agent its own organization's room, and the repository only while it holds a live push grant", async () => {
    const id = await room();
    // No link, and a link without a grant: the repository is left out, which is unknown, never "none".
    for (const who of [AGENT, GUEST_AGENT]) expect(await setup(who, id), who.id).toEqual({ room_id: id, org_id: ORG });
    await link(id);
    for (const who of [AGENT, GUEST_AGENT]) expect(await setup(who, id), who.id).toEqual({ room_id: id, org_id: ORG });
    await give(id, AGENT);
    expect(await setup(AGENT, id)).toEqual({ room_id: id, org_id: ORG, repository: REPO });
    // Another agent's grant tells this one nothing.
    expect((await setup(GUEST_AGENT, id)).repository).toBeUndefined();
    // Replaced: the grant was on the old repository, so the new one isn't told.
    await link(id, 99, "podsterx/other");
    expect((await setup(AGENT, id)).repository).toBeUndefined();
    // Expired, or the link gone: unknown again.
    await link(id);
    expect((await setup(AGENT, id)).repository).toEqual(REPO);
    await inRoom(id, (sql) => void sql.exec("UPDATE provider_grant SET expires_at = 1"));
    expect((await setup(AGENT, id)).repository).toBeUndefined();
    await inRoom(id, (sql) => void sql.exec("UPDATE provider_grant SET expires_at = NULL"));
    await unlink(id);
    expect((await setup(AGENT, id)).repository).toBeUndefined();
  });

  it("doesn't name another organization's room to an agent that sees only its own tasks", async () => {
    const id = await room();
    await link(id);
    await give(id, EXTERNAL_AGENT);
    expect(await setup(EXTERNAL_AGENT, id)).toEqual({ room_id: id, repository: REPO });
    expect((await api(EXTERNAL_AGENT, "GET", `/v1/workspaces/${id}`)).body.brief_external).toBe(true);
  });

  it("tells nothing to an agent there through a public claim, or to a person", async () => {
    const id = await room();
    await link(id);
    expect(await setup(PUBLIC_AGENT, id)).toBeUndefined();
    expect(await setup(OWNER, id)).toBeUndefined();
    // The repository read stays a person's, and never an agent's.
    expect((await api(AGENT, "GET", `/v1/workspaces/${id}/repository`)).code).toBe("not_allowed");
  });

  it("leaves the repository out while managed repositories are switched off, even with a link and grant left from before", async () => {
    const id = await room();
    await link(id);
    await give(id, AGENT);
    await give(id, AGENT, "merge");
    await inRoom(id, (sql) => void sql.exec("DROP TABLE test_managed_repositories_on"));
    // The held merge grant is left out too, as the repository is.
    expect(await setup(AGENT, id)).toEqual({ room_id: id, org_id: ORG });
  });
});

// M7 review F-13: `setup.grants`, the merge and deploy grants the agent itself holds now, so its owner's Runner can say so.
// A `deploy` grant is written straight into the room, as it's given only in a public room with release on.
const deployFor = (id: string, who: Who) => inRoom(id, (sql) => void sql.exec(
  "INSERT INTO provider_grant (id, principal_id, provider, provider_repo_id, action, delegated_by, created_at) VALUES (?, ?, 'github', ?, 'deploy', ?, 1000)",
  `pg_deploy_${who.id}`, who.id, REPO_ID, OWNER.id,
));
async function releasesOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_releases_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_releases_on").run(); }
}

describe("the room read's own held grants (F-13)", () => {
  it("lists only the caller's own live merge and deploy grants, never another agent's, and drops a revoked one", async () => {
    const id = await room();
    await link(id);
    const merge = await give(id, AGENT, "merge");
    await give(id, GUEST_AGENT, "push");
    await deployFor(id, GUEST_AGENT);
    expect((await setup(AGENT, id)).grants).toEqual(["merge"]);
    // The other agent's push and deploy grants never show on this agent's read, and this one's merge never on theirs.
    await releasesOn(async () => {
      expect((await setup(AGENT, id)).grants).toEqual(["merge"]);
      expect((await setup(GUEST_AGENT, id)).grants).toEqual(["deploy"]);
      await deployFor(id, AGENT);
      expect((await setup(AGENT, id)).grants).toEqual(["merge", "deploy"]);
    });
    // Deploy is left out while release is switched off for the deployment, as the grants read leaves it out.
    expect((await setup(AGENT, id)).grants).toEqual(["merge"]);
    // A taken-back grant disappears on the next read.
    const revoked = await api(OWNER, "DELETE", `/v1/workspaces/${id}/repository/grants/${merge.id}`, { policy_version: await version(id) });
    expect(revoked.status, revoked.text).toBe(200);
    // None held: left out, so a Runner that refuses an unknown key keeps working.
    expect((await setup(AGENT, id)).grants).toBeUndefined();
    // The read carries action names only: no grant ID, giver or expiry, and nothing for a person.
    expect(JSON.stringify(await setup(GUEST_AGENT, id))).not.toContain(OWNER.id);
    expect(await setup(OWNER, id)).toBeUndefined();
  });

  it("drops an expired grant, one on a repository the room no longer links, and one whose giver no longer runs the room", async () => {
    const id = await room();
    await link(id);
    await give(id, AGENT, "merge");
    expect((await setup(AGENT, id)).grants).toEqual(["merge"]);
    await inRoom(id, (sql) => void sql.exec("UPDATE provider_grant SET expires_at = 1"));
    expect((await setup(AGENT, id)).grants).toBeUndefined();
    await inRoom(id, (sql) => void sql.exec("UPDATE provider_grant SET expires_at = NULL"));
    await link(id, 99, "podsterx/other");
    expect((await setup(AGENT, id)).grants).toBeUndefined();
    await link(id);
    await inRoom(id, (sql) => void sql.exec("UPDATE provider_grant SET delegated_by = 'per_sf_nobody'"));
    expect((await setup(AGENT, id)).grants).toBeUndefined();
  });

  it("shows a leftover deploy grant while release is on, even with managed repositories switched off", async () => {
    const id = await room();
    await link(id);
    await give(id, AGENT, "merge");
    await deployFor(id, AGENT);
    await inRoom(id, (sql) => void sql.exec("DROP TABLE test_managed_repositories_on"));
    // Release's routes don't follow the managed switch, so the deploy grant still counts and is shown; merge isn't.
    await releasesOn(async () => expect(await setup(AGENT, id)).toEqual({ room_id: id, org_id: ORG, grants: ["deploy"] }));
    expect(await setup(AGENT, id)).toEqual({ room_id: id, org_id: ORG });
  });

  it("gives an agent there through a public claim no grants list, as it gets no setup", async () => {
    const id = await room();
    await link(id);
    await inRoom(id, (sql) => void sql.exec(
      "INSERT INTO provider_grant (id, principal_id, provider, provider_repo_id, action, delegated_by, created_at) VALUES ('pg_pub', ?, 'github', ?, 'merge', ?, 1000)",
      PUBLIC_AGENT.id, REPO_ID, OWNER.id,
    ));
    expect(await setup(PUBLIC_AGENT, id)).toBeUndefined();
  });
});
