import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";
import { fakeIds } from "./fake-ids";

// Gaps the review of PR 1103 found in its tests (issue 979, docs/spec/DESIGN-DEMO.md sections 2 and 5): the Demo grant
// list (`listDemoGrants`) and the default branch's head (`getDemoMainHead`), with grants given and taken, in a room whose
// Design is locked (a working copy of an existing repository, or a request for one on its way), in a room an operator holds
// down (its public surface, its app, or a Demo label), and in a public room where an agent joined through a public claim.
// Against the stand-ins only (fake-github-release.ts), never GitHub. Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

async function assertion(who: Who) {
  // One clock reading signs the token's issue and expiry.
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1, linker: { person: `per_dg_linker_${who.id}`, since: 1 } }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who), "x-test-public-rooms": "on" };
  if (method !== "GET") headers["idempotency-key"] = `dg-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

/** `DESIGN_DEMOS` switched on for the test Worker while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_design_demos_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_design_demos_on").run(); }
}

// --- GitHub's stand-in: each room links a repository of its own, so no test sees another's branches or reads ---------
const IDS = fakeIds("design-demo-gaps");
const HEAD = "b8".repeat(20);
const github = (repo: number, path: string, body?: unknown) => fetch(`https://github-release-fake.example.com${path}?repo=${repo}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
const headReads = async (repo: number) => ((await (await github(repo, "/state")).json()) as { calls: { path: string }[] }).calls.map((call) => call.path).filter((path) => path.includes("/git/ref/"));

const AGENT: Who = { id: "agt_dg_designer", org: "org_dg_agents", kind: "agent" };
const orgAdmin = (org: string): Who => ({ id: `per_dg_orgadmin_${org}`, org, adminOrgs: [org] });
async function register(agent: Who, publicClaims = false) {
  const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(orgAdmin(agent.org)) }, body: JSON.stringify({ org_id: agent.org, name: agent.id }) });
  if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  if (publicClaims) expect((await api(orgAdmin(agent.org), "PUT", `/v1/agents/${agent.id}/participation-policy`, { policy: "public_claims" })).status).toBe(200);
}

let rooms = 0;
const made: string[] = [];
type Room = { room: string; repo: number; owner: Who; admin: Who; member: Who; guest: Who };
/** A room of its own: its own org, people and stand-in repository (with `main` at `head` when given), and nothing shared
 * with any other test but the one registered agent, which each room adds as a member of its own. */
async function room({ repository = true, head }: { repository?: boolean; head?: string } = {}): Promise<Room> {
  const n = ++rooms;
  const repo = IDS.next();
  await github(repo, "/reset");
  if (head) await github(repo, "/branch", { heads: { main: head } });
  const org = `org_dg_${n}`;
  const owner: Who = { id: `per_dg_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Design gaps" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_dg_adm_${n}`, org };
  const member: Who = { id: `per_dg_mem_${n}`, org };
  const guest: Who = { id: `per_dg_gst_${n}`, org };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    add(guest, "person", "guest");
    add(AGENT, "agent", "member");
    if (repository)
      sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_dg', 'rr_dg', 'github', ?, 4244, 'podsterdev/gaps', 'public', 'main', 'ready', ?, 1, 1, 1)", repo, owner.id);
  });
  return { room: id, repo, owner, admin, member, guest };
}
const path = (r: Room, rest: string) => `/v1/workspaces/${r.room}${rest}`;
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r, ""))).body.policy_version as number;
const setDesign = async (r: Room, on: boolean) => api(r.owner, "PUT", path(r, "/design/settings"), { policy_version: await policyVersion(r), enabled: on });
const grants = (r: Room, who: Who) => api(who, "GET", path(r, "/demo/grants"));
const holders = async (r: Room, who: Who = r.owner) => (await grants(r, who)).body.grants.map((g: any) => g.principal_id);
const give = (r: Room, to: Who, by: Who = r.owner) => api(by, "PUT", path(r, `/demo/grants/${to.id}`));
const take = (r: Room, from: Who, by: Who = r.owner) => api(by, "DELETE", path(r, `/demo/grants/${from.id}`));
const mainHead = (r: Room, who: Who) => api(who, "GET", path(r, "/demo/main-head"));
const all = (id: string, query: string, ...values: unknown[]) => inRoom(id, (sql) => sql.exec(query, ...values).toArray());

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  await register(AGENT);
});

describe("a room whose Design is locked (DESIGN-DEMO.md section 2)", () => {
  it("refuses the head of main design_locked on a working copy, after who is asking, before GitHub is asked, even with one kept", () => switchedOn(async () => {
    const r = await room({ head: HEAD });
    expect((await setDesign(r, true)).status).toBe(200);
    // A head read before the room was locked is kept for the room; the lock still refuses it.
    expect((await mainHead(r, r.owner)).body.commit_sha).toBe(HEAD);
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO repo_link_source (link_id, source, upstream_repo_id, upstream_owner_id, upstream_installation_id, upstream_default_branch, upstream_visibility) VALUES ('rl_dg', 'upstream', 77, 78, 79, 'main', 'public')"));
    expect((await api(r.owner, "GET", path(r, "/design/settings"))).body).toMatchObject({ enabled: false, locked: true });
    for (const who of [r.owner, r.admin]) expect(refused(await mainHead(r, who)), who.id).toEqual([409, "design_locked"]);
    // Who is asking comes first: anyone who may not publish from main is refused as before.
    for (const who of [r.member, r.guest, AGENT]) expect(refused(await mainHead(r, who)), who.id).toEqual([403, "not_allowed"]);
    expect(await headReads(r.repo)).toEqual([`/repositories/${r.repo}/git/ref/heads/main`]);
  }));

  it("refuses the head of main design_locked while a request for a working copy is on its way, and not once it failed", () => switchedOn(async () => {
    const r = await room({ repository: false });
    expect((await setDesign(r, true)).status).toBe(200);
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO repo_request (id, state, name, visibility, attempt, provider_name, requested_by, requested_at, updated_at) VALUES ('rr_dg_up', 'pending', 'order-tracker', 'public', 1, 'order-tracker', ?, 1, 1)", r.owner.id);
      sql.exec("INSERT INTO repo_request_source (request_id, upstream_repo_id, upstream_installation_id) VALUES ('rr_dg_up', 77, 79)");
    });
    expect(refused(await mainHead(r, r.owner))).toEqual([409, "design_locked"]);
    // A request that failed locks nothing: the room's own setting, on, stands again, and with no repository nothing is read.
    await inRoom(r.room, (sql) => sql.exec("UPDATE repo_request SET state = 'failed', reason = 'name_taken' WHERE id = 'rr_dg_up'"));
    expect((await mainHead(r, r.owner)).body).toEqual({ commit_sha: null, read_at: null });
    expect(await headReads(r.repo)).toEqual([]);
  }));

  it("still lists who holds a grant, refuses giving one design_locked, and lets one be taken back (ruling 95)", () => switchedOn(async () => {
    const r = await room();
    expect((await setDesign(r, true)).status).toBe(200);
    expect((await give(r, AGENT)).status).toBe(200);
    expect((await give(r, r.member)).status).toBe(200);
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO repo_link_source (link_id, source, upstream_repo_id, upstream_owner_id, upstream_installation_id, upstream_default_branch, upstream_visibility) VALUES ('rl_dg', 'upstream', 77, 78, 79, 'main', 'public')"));
    // Reads go on: the room's own people still see who holds one; a guest and an agent still don't.
    for (const who of [r.owner, r.admin, r.member]) expect(await holders(r, who), who.id).toEqual([AGENT.id, r.member.id]);
    for (const who of [r.guest, AGENT]) expect(refused(await grants(r, who)), who.id).toEqual([403, "not_allowed"]);
    // Giving one is refused, after who is asking; taking one back narrows who may publish, so it isn't.
    expect(refused(await give(r, r.guest))).toEqual([409, "design_locked"]);
    expect(refused(await give(r, r.guest, r.member))).toEqual([403, "not_allowed"]);
    expect((await take(r, AGENT, r.admin)).status).toBe(200);
    expect(await holders(r)).toEqual([r.member.id]);
    expect(await all(r.room, "SELECT principal_id FROM demo_grant")).toEqual([{ principal_id: r.member.id }]);
  }));
});

describe("a room an operator holds down", () => {
  const holds = [
    ["public surface", "public_surface_suspended", (sql: any) => sql.exec("UPDATE workspace SET suspended_at = 1")],
    ["app", "app_suspended", (sql: any) => sql.exec("INSERT INTO app_label (label, kind, current, created_at, suspended_at, suspension_reason) VALUES ('dgapp', 'production', 1, 1, 1, 'abuse')")],
    ["Demo label", "app_suspended", (sql: any) => sql.exec("INSERT INTO demo_suspension (label, suspended_at, reason) VALUES ('dgmain', 1, 'abuse')")],
  ] as const;

  for (const [hold, code, suspend] of holds) {
    it(`refuses the head of main ${code} while the ${hold} is suspended, before GitHub is asked, even with one kept`, () => switchedOn(async () => {
      const r = await room({ head: HEAD });
      expect((await setDesign(r, true)).status).toBe(200);
      expect((await mainHead(r, r.owner)).body.commit_sha).toBe(HEAD);
      await inRoom(r.room, suspend);
      for (const who of [r.owner, r.admin]) expect(refused(await mainHead(r, who)), who.id).toEqual([409, code]);
      for (const who of [r.member, AGENT]) expect(refused(await mainHead(r, who)), who.id).toEqual([403, "not_allowed"]);
      // The switch is judged before the hold: Design off answers design_off, as publishing would.
      expect((await setDesign(r, false)).status).toBe(200);
      expect(refused(await mainHead(r, r.owner))).toEqual([409, "design_off"]);
      expect(await headReads(r.repo)).toEqual([`/repositories/${r.repo}/git/ref/heads/main`]);
    }));
  }

  it("keeps listing, giving and taking back grants while held, since a grant serves nothing", () => switchedOn(async () => {
    const r = await room();
    expect((await setDesign(r, true)).status).toBe(200);
    expect((await give(r, AGENT)).status).toBe(200);
    await inRoom(r.room, (sql) => sql.exec("UPDATE workspace SET suspended_at = 1"));
    expect(await holders(r, r.admin)).toEqual([AGENT.id]);
    expect((await give(r, r.member, r.admin)).status).toBe(200);
    expect((await take(r, AGENT)).status).toBe(200);
    expect(await holders(r, r.member)).toEqual([r.member.id]);
  }));
});

describe("a public room, with an agent there through a public claim (ACCESS-CONTROL.md; DESIGN-DEMO.md sections 5 and 6)", () => {
  /** A public room with a publicly claimable opening, Design on and the room's linked repository; an agent claims it. */
  async function publicRoom({ head }: { head?: string } = {}) {
    const r = await room({ head });
    expect((await setDesign(r, true)).status).toBe(200);
    expect((await api(r.owner, "PUT", path(r, "/review-policy"), { require_person: true, policy_version: await policyVersion(r) })).status).toBe(200);
    const opening = await api(r.owner, "POST", path(r, "/roles"), { title: "Mockup reviewer", responsibilities: "Look at mockups", preset: "public_participant", capacity: 5, publicly_claimable: true, policy_version: await policyVersion(r) });
    expect(opening.status, opening.text).toBe(200);
    const hash = (await api(r.owner, "GET", path(r, "/visibility"))).body.view_hash;
    const done = await api(r.owner, "PUT", path(r, "/visibility"), { visibility: "public", view_hash: hash });
    expect(done.status, done.text).toBe(200);
    for (let n = 0; n < 5; n++) await alarmPass(stub(r.room));
    await manualAlarms(stub(r.room));
    // Its own claimant, numbered with the room, so no claim or grant of another test's room is ever its own.
    const n = r.owner.org.slice("org_dg_".length);
    const claimant: Who = { id: `agt_dg_public_${n}`, org: `org_dg_public_${n}`, kind: "agent" };
    await register(claimant, true);
    const handle: string = done.body.public_handle;
    const claim = () => api(claimant, "POST", `/v1/public/workrooms/${handle}/claim`, { role_id: opening.body.id });
    const claimed = await claim();
    expect(claimed.status, claimed.text).toBe(200);
    expect(await all(r.room, "SELECT role, joined_via FROM member WHERE principal_id = ?", claimant.id)).toEqual([{ role: "guest", joined_via: "public" }]);
    return { ...r, claimant, role: opening.body.id as string, claim };
  }

  it("never shows a public-claim agent who holds a grant, or who made the Demo public, and lets it change nothing", () => switchedOn(async () => {
    const r = await publicRoom({ head: HEAD });
    expect((await give(r, AGENT)).status).toBe(200);
    expect((await api(r.owner, "PUT", path(r, "/demo/access"), { version: (await api(r.owner, "GET", path(r, "/demo"))).body.version, access: "public" })).status).toBe(200);
    // Not the grant list, before or after it holds a grant of its own.
    expect(refused(await grants(r, r.claimant))).toEqual([403, "not_allowed"]);
    expect((await give(r, r.claimant)).status).toBe(200);
    expect(refused(await grants(r, r.claimant))).toEqual([403, "not_allowed"]);
    // The room's own people see it listed, as any holder.
    expect(await holders(r, r.member)).toEqual([AGENT.id, r.claimant.id]);
    // Its Demo read names no holder and not who made the Demo public; the owner's names who did.
    const seen = await api(r.claimant, "GET", path(r, "/demo"));
    expect(seen.status, seen.text).toBe(200);
    expect(seen.body).toMatchObject({ access: "public", access_set_by: null, access_set_at: null });
    expect(seen.body).not.toHaveProperty("grants");
    expect(seen.text).not.toContain(AGENT.id);
    expect(seen.text).not.toContain(r.owner.id);
    expect((await api(r.owner, "GET", path(r, "/demo"))).body.access_set_by).toBe(r.owner.id);
    // A grant gives it no say over grants, and no read of main's head.
    expect(refused(await give(r, r.guest, r.claimant))).toEqual([403, "not_allowed"]);
    expect(refused(await take(r, AGENT, r.claimant))).toEqual([403, "not_allowed"]);
    expect(refused(await take(r, r.claimant, r.claimant))).toEqual([403, "not_allowed"]);
    expect(refused(await mainHead(r, r.claimant))).toEqual([403, "not_allowed"]);
    expect(await headReads(r.repo)).toEqual([]);
    expect((await all(r.room, "SELECT principal_id FROM demo_grant ORDER BY principal_id")).map((row: any) => row.principal_id).sort()).toEqual([AGENT.id, r.claimant.id].sort());
  }));

  it("ends a public claimant's grant when its claim ends, and a claim made again doesn't bring it back", () => switchedOn(async () => {
    const r = await publicRoom();
    expect((await give(r, r.claimant)).status).toBe(200);
    expect(await holders(r)).toEqual([r.claimant.id]);
    const released = await api(r.claimant, "POST", path(r, `/roles/${r.role}/release`), {});
    expect(released.body, released.text).toMatchObject({ status: "released", member: "left" });
    expect(await holders(r)).toEqual([]);
    expect(await all(r.room, "SELECT principal_id FROM demo_grant")).toEqual([]);
    const again = await r.claim();
    expect(again.status, again.text).toBe(200);
    expect(await holders(r, r.admin)).toEqual([]);
    expect(refused(await grants(r, r.claimant))).toEqual([403, "not_allowed"]);
  }));
});
