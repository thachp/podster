import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";
import { fakeIds } from "./fake-ids.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Issue 835, slice R4 (docs/spec/RELEASE-BRANCHES.md 2 and 3.4, spike R1): the room's owner or a human admin sets a
// separate Release branch with `PUT release-config`, and the room's setup job protects and creates it. Against the fake
// GitHub, which decides a ref's creation as R1 saw GitHub decide it: only the merge App, only at a commit it marked
// `podster/review`, and only past both rulesets. Nothing here reaches GitHub.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const IDS = fakeIds("release-branches");
let REPO_ID = 0;
/** The newest merge the room recorded, and the default branch's head at the fake. */
const START = "5a".repeat(20);

async function assertion(who: Who) {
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
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who), "x-test-public-rooms": "on" };
  if (method !== "GET") headers["idempotency-key"] = `bx-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const fake = (path: string, body: object) => fetch(`https://github-fake.example.com${path}`, { method: "POST", body: JSON.stringify(body) });
const mergeCalls = async () => (await (await fetch(`https://github-fake.example.com/merge-calls?repo=${REPO_ID}`)).json()) as { calls: { method: string; path: string; status: number }[]; statuses: { sha: string; context: string }[] };
const readyReads = async () => ((await (await fetch(`https://github-fake.example.com/ready-reads?repo=${REPO_ID}`)).json()) as { reads: { path: string }[] }).reads.map((r) => r.path);

async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_releases_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_releases_on").run(); }
}

const AGENT: Who = { id: "agt_bx_agent", org: "org_bx_agents", kind: "agent" };
const made: string[] = [];
let rooms = 0;
type Room = { room: string; owner: Who; admin: Who; member: Who };

/**
 * A public room with release on at version 3, a ready managed repository with ADR 0009's two rulesets, and one merge the
 * room confirmed and recorded on both branches, at the default branch's head.
 */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_bx_${n}`;
  const owner: Who = { id: `per_bx_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Release branches" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_bx_adm_${n}`, org };
  const member: Who = { id: `per_bx_mem_${n}`, org };
  await inRoom(id, (sql) => {
    sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `pub_${crypto.randomUUID().replace(/-/g, "")}`);
    sql.exec("CREATE TABLE test_managed_repositories_on (x INTEGER)");
    sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
    for (const [who, role] of [[member, "member"], [admin, "admin"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, org, role, owner.id);
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", AGENT.id, AGENT.org, owner.id);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podster-test-org/shop', 'public', 'main', 'ready', ?, ?, ?, ?)", REPO_ID, owner.id, Date.now(), Date.now(), Date.now());
    sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 3, 1, ?, 1, 1)", owner.id);
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_bx_1', 'Spanish', 'x', ?, ?, 'completed', 1, 1, 1)", owner.id, admin.id);
    for (const role of ["preview", "release"]) sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES (?, ?, 'merge', 'tsk_bx_1', 1)", role, START);
  });
  return { room: id, owner, admin, member };
}

const path = (r: Room) => `/v1/workspaces/${r.room}/release-config`;
const get = (r: Room, who = r.owner) => api(who, "GET", path(r));
const put = (r: Room, body: object, who = r.owner) => api(who, "PUT", path(r), body);
const setBranch = async (r: Room, branch: string | null, who = r.owner) => {
  const version = (await get(r)).body.version;
  return put(r, { enabled: true, expected_version: version, release_branch: branch }, who);
};
const branches = async (r: Room) => {
  const { release_branch, branches_state, branches_reason, version } = (await get(r)).body;
  return { release_branch, branches_state, branches_reason, version };
};
const moves = (r: Room) => all(r.room, "SELECT branch_role, sha, kind FROM release_branch_move ORDER BY seq");
const branchEvents = (r: Room) => all(r.room, "SELECT type, actor_id, reason, new_status FROM event WHERE type LIKE 'release_branches.%' ORDER BY seq");
/** Every ruleset the provisioning App rewrote on this test's repository. */
const covering = async (_: Room) => (await readyReads()).filter((p) => p.startsWith("PUT "));

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_bx_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

beforeEach(async () => {
  REPO_ID = IDS.next();
  await fake("/agent-repo", { id: REPO_ID, refs: { main: START } });
  await fake("/ready-repo", { id: REPO_ID, rulesets: "ready" });
});

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

describe("a separate Release branch (issue 835, slice R4)", () => {
  it("is protected, marked, created and read back by its setup, and then releases come from it", async () => {
    const r = await room();
    await switchedOn(async () => {
      const set = await setBranch(r, "release");
      expect(set.status, set.text).toBe(200);
      expect(set.body).toMatchObject({ preview_branch: "main", release_branch: "release", branches_state: "setting_up", branches_reason: null, version: 4 });
      // Nothing on GitHub changes in the request: the job does it.
      expect(await covering(r)).toEqual([]);
      await alarmPass(stub(r.room));
      expect(await branches(r)).toEqual({ release_branch: "release", branches_state: "ready", branches_reason: null, version: 4 });
    });
    // Both rulesets were rewritten by the provisioning App, then the merge App marked the start and created the branch.
    expect(await covering(r)).toEqual([`PUT /repositories/${REPO_ID}/rulesets/1`, `PUT /repositories/${REPO_ID}/rulesets/2`]);
    const merge = await mergeCalls();
    expect(merge.statuses).toEqual([{ sha: START, state: "success", context: "podster/review" }]);
    expect(merge.calls.filter((c) => c.method === "POST" && c.path.endsWith("/git/refs")).map((c) => c.status)).toEqual([201]);
    // The branch's start is the Release branch's first move: the candidate's head from now on.
    expect(await moves(r)).toEqual([
      { branch_role: "preview", sha: START, kind: "merge" },
      { branch_role: "release", sha: START, kind: "merge" },
      { branch_role: "release", sha: START, kind: "start" },
    ]);
    // Told to the people who manage the room, by reason and state only: never the branch's name.
    expect(await branchEvents(r)).toEqual([
      { type: "release_branches.changed", actor_id: r.owner.id, reason: null, new_status: "setting_up" },
      { type: "release_branches.ready", actor_id: "system", reason: null, new_status: null },
    ]);
    const stored = JSON.stringify(await all(r.room, "SELECT * FROM event WHERE type LIKE 'release_branches.%'")) + JSON.stringify(await all(r.room, "SELECT * FROM audit_event"));
    expect(stored).not.toMatch(/"release"/);
    // The repository still reads back ready, now on the default branch and the Release branch: the daily read and a
    // merge's read take the extended `podster-update` as the update ruleset, not as a working copy's.
    await inRoom(r.room, (sql) => {
      sql.exec("CREATE TABLE test_readiness_schedule (x INTEGER)");
      sql.exec("UPDATE repo_link SET verified_at = ?", Date.now() - 2 * 24 * 60 * 60 * 1000);
    });
    const before = (await readyReads()).length;
    await alarmPass(stub(r.room));
    expect((await readyReads()).slice(before)).toContain(`/repositories/${REPO_ID}/rulesets/2`);
    expect(await all(r.room, "SELECT status, status_reason FROM repo_link")).toEqual([{ status: "ready", status_reason: null }]);
    expect(await all(r.room, "SELECT count(*) AS n FROM repo_read WHERE caller = 'readiness'")).toEqual([{ n: 1 }]);
  });

  it("is set by the owner and human admins only, and its name reaches nobody else", async () => {
    const r = await room();
    await switchedOn(async () => {
      for (const who of [r.member, AGENT]) {
        const refused = await put(r, { enabled: true, expected_version: 3, release_branch: "release" }, who);
        expect(refused.code, who.id).toBe("not_allowed");
        expect(refused.text, who.id).not.toContain("release_branch");
      }
      const byAdmin = await setBranch(r, "release", r.admin);
      expect([byAdmin.status, byAdmin.body.branches_state]).toEqual([200, "setting_up"]);
      for (const who of [r.member, AGENT]) {
        const read = await get(r, who);
        expect(read.code, who.id).toBe("not_allowed");
        expect(read.text, who.id).not.toContain("release");
      }
    });
  });

  it("refuses a name GitHub already has, a bad name, the Preview branch, and a change with switching on or off", async () => {
    const r = await room();
    await fake("/agent-repo", { id: REPO_ID, refs: { main: START, production: "7b".repeat(20) } });
    await switchedOn(async () => {
      const taken = await setBranch(r, "production");
      expect([taken.status, taken.code]).toEqual([409, "release_branch_exists"]);
      for (const name of ["podster/release", "-x", "a..b", "x".repeat(101), 7]) {
        const bad = await put(r, { enabled: true, expected_version: 3, release_branch: name });
        expect([bad.status, bad.code], String(name)).toEqual([400, "invalid_argument"]);
      }
      const same = await setBranch(r, "main");
      expect([same.status, same.code]).toEqual([400, "invalid_argument"]);
      const withOff = await put(r, { enabled: false, expected_version: 3, release_branch: "release" });
      expect([withOff.status, withOff.code]).toEqual([400, "invalid_argument"]);
      expect(await branches(r)).toEqual({ release_branch: null, branches_state: "ready", branches_reason: null, version: 3 });
    });
    expect(await covering(r)).toEqual([]);
    expect(await branchEvents(r)).toEqual([]);
  });

  it("refuses every change while its setup runs, going back included, and allows going back once it's done", async () => {
    const r = await room();
    await switchedOn(async () => {
      expect((await setBranch(r, "release")).status).toBe(200);
      for (const asked of ["prod", null]) {
        const refused = await setBranch(r, asked);
        expect([refused.status, refused.code], String(asked)).toEqual([409, "branch_setup_in_flight"]);
      }
      // The same name again is no change.
      expect((await setBranch(r, "release")).body).toMatchObject({ branches_state: "setting_up", version: 4 });
      await alarmPass(stub(r.room));
      expect((await branches(r)).branches_state).toBe("ready");
      // Going back: releases come from the Preview branch's newest move again, and the version goes up.
      const back = await setBranch(r, null);
      expect(back.status, back.text).toBe(200);
      expect(back.body).toMatchObject({ release_branch: null, branches_state: "ready", version: 5 });
    });
    expect((await moves(r)).at(-1)).toEqual({ branch_role: "release", sha: START, kind: "merge" });
    // The separate branch is left on GitHub, still protected: nothing was deleted, and the rulesets weren't touched again.
    expect((await mergeCalls()).calls.filter((c) => c.method === "DELETE")).toEqual([]);
    expect((await covering(r)).length).toBe(2);
    expect(await inRoom(r.room, (sql) => sql.exec("SELECT covered, moving FROM release_branch_setup").one())).toEqual({ covered: "release", moving: 0 });
  });

  it("fails with a reason when the Preview branch isn't where the room left it, and starts again on the same name", async () => {
    const r = await room();
    await fake("/agent-repo", { id: REPO_ID, refs: { main: "9c".repeat(20) } });
    await switchedOn(async () => {
      expect((await setBranch(r, "release")).status).toBe(200);
      await alarmPass(stub(r.room));
      expect(await branches(r)).toEqual({ release_branch: "release", branches_state: "failed", branches_reason: "preview_branch_unexpected", version: 4 });
      expect((await mergeCalls()).statuses).toEqual([]);
      // Fixed on GitHub's side, the same name sets it up again, and this time it's ready.
      await fake("/agent-repo", { id: REPO_ID, refs: { main: START } });
      const retry = await setBranch(r, "release");
      expect(retry.body).toMatchObject({ branches_state: "setting_up", branches_reason: null, version: 5 });
      await alarmPass(stub(r.room));
      expect((await branches(r)).branches_state).toBe("ready");
    });
    expect((await branchEvents(r)).map((e: any) => [e.type, e.reason])).toEqual([
      ["release_branches.changed", null],
      ["release_branches.failed", "preview_branch_unexpected"],
      ["release_branches.changed", null],
      ["release_branches.ready", null],
    ]);
  });

  it("never creates the branch at a commit the merge App didn't mark, as GitHub's review rule refuses it", async () => {
    const r = await room();
    // GitHub says the status was set, and it isn't: the creation is refused, with no reason given, and the branch isn't there.
    await fake("/agent-repo", { id: REPO_ID, refs: { main: START }, status: "drop" });
    await switchedOn(async () => {
      expect((await setBranch(r, "release")).status).toBe(200);
      await alarmPass(stub(r.room));
      expect(await branches(r)).toMatchObject({ branches_state: "failed", branches_reason: "branch_create_refused" });
    });
    const refs = (await mergeCalls()).calls.filter((c) => c.path.includes("/git/ref"));
    expect(refs.filter((c) => c.method === "POST").map((c) => c.status)).toEqual([422]);
    // The rulesets it moved stay moved, and the link still reads back ready on them.
    expect((await covering(r)).length).toBe(2);
    expect(await all(r.room, "SELECT status FROM repo_link")).toEqual([{ status: "ready" }]);
  });

  it("fails as no reviewed build when the room has no merge to start from", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => sql.exec("DELETE FROM release_branch_move"));
    await switchedOn(async () => {
      expect((await setBranch(r, "release")).status).toBe(200);
      await alarmPass(stub(r.room));
      expect(await branches(r)).toMatchObject({ branches_state: "failed", branches_reason: "no_reviewed_build" });
    });
  });

  it("isn't offered in a room on a working copy, where release is off", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO repo_link_source (link_id, source, upstream_repo_id, upstream_owner_id, upstream_installation_id, upstream_default_branch, upstream_visibility) VALUES ('rl_1', 'upstream', 1, 1, 1, 'main', 'public')"));
    await switchedOn(async () => {
      const refused = await setBranch(r, "release");
      expect([refused.status, refused.code]).toEqual([409, "release_off"]);
    });
  });

  it("gets its setup table when the room runs step 90, and runs it again keeping what it holds", async () => {
    const r = await room();
    const newest = await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO release_branch_setup (singleton, covered, moving, passes, updated_at) VALUES (1, 'release', 0, 0, 1)");
      const version = schemaVersionOf(sql);
      rewindTo(sql, 90);
      return version;
    });
    await switchedOn(async () => {
      expect((await get(r)).status).toBe(200);
    });
    expect(await inRoom(r.room, (sql) => [schemaVersionOf(sql), sql.exec("SELECT covered FROM release_branch_setup").one().covered])).toEqual([newest, "release"]);
    await inRoom(r.room, (sql) => {
      const refused = (query: string, ...values: unknown[]) => expect(() => sql.exec(query, ...values), query).toThrow();
      refused("UPDATE release_branch_setup SET moving = 2");
      refused("UPDATE release_branch_setup SET covered_before = 'old', moving = 0");
      refused("UPDATE release_branch_setup SET covered = ?", "r".repeat(101));
      refused("INSERT INTO release_branch_setup (singleton, moving, passes, updated_at) VALUES (2, 0, 0, 1)");
    });
  });
});
