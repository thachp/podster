import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { fakeIds } from "./fake-ids";

// Two Design reads owed by the review of PR 1090 (issue 979, docs/spec/DESIGN-DEMO.md sections 4 and 5): who holds a Demo
// grant (`listDemoGrants`), for the room's own people, and the default branch's head for Publish from main
// (`getDemoMainHead`), for who may publish from main, refused by the rows before GitHub is asked, reserved from the read
// budget and kept per room so page views can't drain it. Against the stand-ins only (fake-github-release.ts), never
// GitHub. Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

async function assertion(who: Who) {
  // One clock reading signs the token's issue and expiry.
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `dr-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

/** `DESIGN_DEMOS` switched on for the test Worker while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_design_demos_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_design_demos_on").run(); }
}

// --- GitHub's stand-in, this file's own repository -------------------------------------------------------------------
const IDS = fakeIds("design-demo-reads");
const REPO = IDS.id(0);
const HEAD = "a7".repeat(20);
const github = (path: string, body?: unknown) => fetch(`https://github-release-fake.example.com${path}?repo=${REPO}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
const headReads = async () => ((await (await github("/state")).json()) as { calls: { path: string }[] }).calls.map((call) => call.path).filter((path) => path.includes("/git/ref/"));

const AGENT: Who = { id: "agt_dr_designer", org: "org_dr_agents", kind: "agent" };
let rooms = 0;
const made: string[] = [];
type Room = { room: string; owner: Who; admin: Who; member: Who; guest: Who };
async function room({ repository = true } = {}): Promise<Room> {
  const n = ++rooms;
  const org = `org_dr_${n}`;
  const owner: Who = { id: `per_dr_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Design reads" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_dr_adm_${n}`, org };
  const member: Who = { id: `per_dr_mem_${n}`, org };
  const guest: Who = { id: `per_dr_gst_${n}`, org };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    add(guest, "person", "guest");
    add(AGENT, "agent", "member");
    if (repository)
      sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_dr', 'rr_dr', 'github', ?, 4243, 'podsterdev/reads', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO, owner.id);
  });
  return { room: id, owner, admin, member, guest };
}
const path = (r: Room, rest: string) => `/v1/workspaces/${r.room}${rest}`;
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r, ""))).body.policy_version as number;
const setDesign = async (r: Room, on: boolean) => expect((await api(r.owner, "PUT", path(r, "/design/settings"), { policy_version: await policyVersion(r), enabled: on })).status).toBe(200);
const grants = (r: Room, who: Who) => api(who, "GET", path(r, "/demo/grants"));
const mainHead = (r: Room, who: Who) => api(who, "GET", path(r, "/demo/main-head"));

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_dr_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

describe("who holds a Demo grant (listDemoGrants)", () => {
  it("answers as an unknown path while DESIGN_DEMOS is off", async () => {
    const r = await room();
    expect(refused(await grants(r, r.owner))).toEqual([404, "not_found"]);
  });

  it("lists holders, who gave each and when, to the owner, admins and members; never to a guest or an agent", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    expect((await grants(r, r.owner)).body).toEqual({ grants: [] });
    expect((await api(r.owner, "PUT", path(r, `/demo/grants/${AGENT.id}`))).status).toBe(200);
    expect((await api(r.admin, "PUT", path(r, `/demo/grants/${r.member.id}`))).status).toBe(200);
    for (const who of [r.owner, r.admin, r.member]) {
      const answer = await grants(r, who);
      expect(answer.status, who.id).toBe(200);
      expect(answer.body.grants.map((g: any) => [g.principal_id, g.granted_by])).toEqual([[AGENT.id, r.owner.id], [r.member.id, r.admin.id]]);
      expect(Object.keys(answer.body.grants[0]).sort()).toEqual(["granted_at", "granted_by", "principal_id"]);
    }
    expect(refused(await grants(r, r.guest))).toEqual([403, "not_allowed"]);
    expect(refused(await grants(r, AGENT))).toEqual([403, "not_allowed"]);
  }));

  it("is still listed while Design is off, where taking one back stays allowed (ruling 95), and leaves out a holder who left", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    expect((await api(r.owner, "PUT", path(r, `/demo/grants/${AGENT.id}`))).status).toBe(200);
    expect((await api(r.owner, "PUT", path(r, `/demo/grants/${r.member.id}`))).status).toBe(200);
    await setDesign(r, false);
    expect((await grants(r, r.admin)).body.grants.map((g: any) => g.principal_id)).toEqual([AGENT.id, r.member.id]);
    // A row left behind by a departure (the departure itself drops it) is never listed.
    await inRoom(r.room, (sql) => sql.exec("UPDATE member SET revoked_at = 2 WHERE principal_id = ?", AGENT.id));
    expect((await grants(r, r.owner)).body.grants.map((g: any) => g.principal_id)).toEqual([r.member.id]);
  }));
});

describe("the default branch's head (getDemoMainHead)", () => {
  it("answers as an unknown path while DESIGN_DEMOS is off", async () => {
    const r = await room();
    expect(refused(await mainHead(r, r.owner))).toEqual([404, "not_found"]);
  });

  it("refuses anyone who may not publish from main, and Design off, before GitHub is asked", () => switchedOn(async () => {
    await github("/reset");
    await github("/branch", { heads: { main: HEAD } });
    const r = await room();
    expect(refused(await mainHead(r, r.owner))).toEqual([409, "design_off"]);
    await setDesign(r, true);
    for (const who of [r.member, r.guest, AGENT]) expect(refused(await mainHead(r, who)), who.id).toEqual([403, "not_allowed"]);
    expect(await headReads()).toEqual([]);
  }));

  it("names the head for the owner and an admin, read once and then kept for the room", () => switchedOn(async () => {
    await github("/reset");
    await github("/branch", { heads: { main: HEAD } });
    const r = await room();
    await setDesign(r, true);
    const first = await mainHead(r, r.owner);
    expect(first.status).toBe(200);
    expect(first.body.commit_sha).toBe(HEAD);
    expect(typeof first.body.read_at).toBe("number");
    expect(Object.keys(first.body).sort()).toEqual(["commit_sha", "read_at"]);
    const again = await mainHead(r, r.admin);
    expect(again.body).toEqual(first.body);
    expect(await headReads()).toEqual([`/repositories/${REPO}/git/ref/heads/main`]);
  }));

  it("answers null, reading nothing, in a room without a ready repository", () => switchedOn(async () => {
    await github("/reset");
    const r = await room({ repository: false });
    await setDesign(r, true);
    expect((await mainHead(r, r.owner)).body).toEqual({ commit_sha: null, read_at: null });
    expect(await headReads()).toEqual([]);
  }));

  it("answers null when the branch isn't there, or GitHub doesn't answer", () => switchedOn(async () => {
    await github("/reset");
    const r = await room();
    await setDesign(r, true);
    expect((await mainHead(r, r.owner)).body).toEqual({ commit_sha: null, read_at: null });
    await github("/reset");
    await github("/branch", { heads: { main: HEAD } });
    await github("/fault", { ref: 502 });
    const other = await room();
    await setDesign(other, true);
    expect((await mainHead(other, other.owner)).body).toEqual({ commit_sha: null, read_at: null });
  }));
});
