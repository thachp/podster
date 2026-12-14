import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";
import { fakeIds } from "./fake-ids.ts";

// Issue 835, slice R5 (docs/spec/RELEASE-BRANCHES.md 3.4 and 4.2, spike R1): the room's owner or a human admin promotes the
// Preview branch into the room's separate Release branch, and the room's job opens and merges the promotion's pull request
// with the merge App and reads the merge back. Against the fake GitHub, which merges only a commit the merge App marked
// and, for a pull request between two of the repository's branches, moves the base branch to a new merge commit whose
// parents are the base's head and the pull request's head. Nothing here reaches GitHub.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const IDS = fakeIds("release-promotion");
let REPO_ID = 0;
/** The Release branch's start, and the Preview branch's newest merge before the one a test promotes. */
const START = "5b".repeat(20);
/** A newer merge on the Preview branch, the one a test promotes. */
const NEWER = "6c".repeat(20);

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
  if (method !== "GET") headers["idempotency-key"] = `pm-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const fake = (path: string, body: object) => fetch(`https://github-fake.example.com${path}`, { method: "POST", body: JSON.stringify(body) });
type MergeCall = { method: string; path: string; status: number; body: any; permissions: Record<string, string> };
const mergeCalls = async () => (await (await fetch(`https://github-fake.example.com/merge-calls?repo=${REPO_ID}`)).json()) as { calls: MergeCall[]; statuses: { sha: string; context: string }[]; pulls: Record<string, any> };
const readyReads = async () => ((await (await fetch(`https://github-fake.example.com/ready-reads?repo=${REPO_ID}`)).json()) as { reads: { path: string }[] }).reads.map((r) => r.path);
/** Live tokens on this test's repository: the provisioning App's, and the merge App's. Every pass gives both back. */
const liveTokens = async () => {
  const ready = (await (await fetch(`https://github-fake.example.com/ready-reads?repo=${REPO_ID}`)).json()) as { live: number };
  const merge = (await (await fetch(`https://github-fake.example.com/agent-tokens?repo=${REPO_ID}`)).json()) as { live: boolean }[];
  return ready.live + merge.filter((t) => t.live).length;
};

async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_releases_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_releases_on").run(); }
}

const AGENT: Who = { id: "agt_pm_agent", org: "org_pm_agents", kind: "agent" };
const made: string[] = [];
let rooms = 0;
type Room = { room: string; owner: Who; admin: Who; member: Who };

/**
 * A public room with release on at version 3, a ready managed repository on `main` whose two rulesets cover a separate
 * Release branch `release`, set up and ready, which starts at START; and a newer merge, NEWER, on the Preview branch, which
 * GitHub's `main` is at.
 */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_pm_${n}`;
  const owner: Who = { id: `per_pm_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Promotions" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_pm_adm_${n}`, org };
  const member: Who = { id: `per_pm_mem_${n}`, org };
  await inRoom(id, (sql) => {
    sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `pub_${crypto.randomUUID().replace(/-/g, "")}`);
    sql.exec("CREATE TABLE test_managed_repositories_on (x INTEGER)");
    sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
    for (const [who, role] of [[member, "member"], [admin, "admin"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, org, role, owner.id);
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", AGENT.id, AGENT.org, owner.id);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podster-test-org/shop', 'public', 'main', 'ready', ?, ?, ?, ?)", REPO_ID, owner.id, Date.now(), Date.now(), Date.now());
    sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 3, 1, ?, 1, 1)", owner.id);
    for (const [task, title] of [["tsk_pm_1", "Spanish"], ["tsk_pm_2", "Khmer"]]) sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, ?, 'x', ?, ?, 'completed', 1, 1, 1)", task, title, owner.id, admin.id);
    for (const role of ["preview", "release"]) sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES (?, ?, 'merge', 'tsk_pm_1', 1)", role, START);
    // The separate Release branch, set up and read back ready by slice R4's job.
    sql.exec("INSERT INTO release_branches (singleton, release_branch, state, set_by, set_at) VALUES (1, 'release', 'ready', ?, 2)", owner.id);
    sql.exec("INSERT INTO release_branch_setup (singleton, covered, moving, releasing, start_sha, passes, updated_at) VALUES (1, 'release', 0, 'release', ?, 0, 2)", START);
    sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, recorded_at) VALUES ('release', ?, 'start', 2)", START);
    // Khmer merged afterwards: a Preview branch move only.
    sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES ('preview', ?, 'merge', 'tsk_pm_2', 3)", NEWER);
  });
  return { room: id, owner, admin, member };
}

const promote = (r: Room, body: object = { expected_sha: NEWER }, who = r.owner) => switchedOn(() => api(who, "POST", `/v1/workspaces/${r.room}/release-promotions`, body));
const list = (r: Room, who = r.owner) => switchedOn(() => api(who, "GET", `/v1/workspaces/${r.room}/release-promotions`));
const promotion = async (r: Room) => (await all(r.room, "SELECT p.state, p.reason, p.merge_sha, p.pr_number, j.called_at IS NOT NULL AS called, j.next_at IS NOT NULL AS owed FROM release_promotion p JOIN release_promotion_job j ON j.promotion_id = p.id"))[0];
const releaseMoves = (r: Room) => all(r.room, "SELECT sha, kind, promotion_id IS NOT NULL AS promoted FROM release_branch_move WHERE branch_role = 'release' ORDER BY seq");
const events = (r: Room) => all(r.room, "SELECT type, actor_id, reason FROM event WHERE type LIKE 'release_promotion.%' ORDER BY seq");
/** Makes the room's promotion job due now, then runs one alarm pass, with release switched on. */
const jobPass = async (r: Room) => {
  await inRoom(r.room, (sql) => sql.exec("UPDATE release_promotion_job SET next_at = 0 WHERE next_at IS NOT NULL"));
  await switchedOn(() => alarmPass(stub(r.room)));
};
const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const finding = (r: Room) => runInDurableObject(moderation(), (_: any, state: any) => state.storage.sql.exec("SELECT code, subject FROM takedown_finding WHERE code = 'release_branch_unexpected' AND subject = ?", r.room).toArray()) as Promise<unknown[]>;
const writes = async () => (await mergeCalls()).calls.filter((c) => c.method !== "GET");

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_pm_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

beforeEach(async () => {
  REPO_ID = IDS.next();
  await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: START } });
  await fake("/ready-repo", { id: REPO_ID, rulesets: "covering" });
});

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

describe("a promotion into the separate Release branch (issue 835, slice R5)", () => {
  it("opens, marks and merges the promotion's pull request, reads the merge back, and makes its merge commit the candidate", async () => {
    const r = await room();
    const asked = await promote(r);
    expect(asked.status, asked.text).toBe(200);
    expect(asked.body).toMatchObject({ expected_sha: NEWER, merge_sha: null, pr_number: null, state: "pending", reason: null, requested_by: r.owner.id });
    expect(asked.body.id).toMatch(/^prm_[0-9a-f]{32}$/);
    // The command asks GitHub nothing: the job does.
    expect((await mergeCalls()).calls).toEqual([]);
    expect(await readyReads()).toEqual([]);
    await jobPass(r);
    const after = await promotion(r);
    expect(after).toMatchObject({ state: "merged", reason: null, called: 1, owed: 0 });
    const merged = after.merge_sha as string;
    expect(merged).toMatch(/^[0-9a-f]{40}$/);
    // The pull request: opened by the merge App from the Preview branch into the Release branch, never anything else.
    const calls = await mergeCalls();
    const opened = calls.calls.filter((c) => c.method === "POST" && c.path.endsWith("/pulls"));
    expect(opened.map((c) => [c.status, c.body.base, c.body.head, c.body.maintainer_can_modify])).toEqual([[201, "release", "main", false]]);
    expect(after.pr_number).toBe(Number(Object.keys(calls.pulls)[0]));
    // Marked at exactly the commit promoted, then merged there with the merge method.
    expect(calls.statuses).toEqual([{ sha: NEWER, state: "success", context: "podster/review" }]);
    const merges = calls.calls.filter((c) => c.method === "PUT" && c.path.endsWith("/merge"));
    expect(merges.map((c) => [c.status, c.body.sha, c.body.merge_method])).toEqual([[200, NEWER, "merge"]]);
    // Podster's own title and message, whatever the pull request says (ruling 46).
    expect(merges[0].body.commit_title).toBe(`Podster promotion ${asked.body.id}`);
    expect(merges[0].body.commit_message).toBe("Merged by Podster's merge App: a person promoted the Preview branch at this pull request's head.");
    // The Release branch's newest move is the merge commit, the room's candidate from now on.
    expect(await releaseMoves(r)).toEqual([
      { sha: START, kind: "merge", promoted: 0 },
      { sha: START, kind: "start", promoted: 0 },
      { sha: merged, kind: "promotion", promoted: 1 },
    ]);
    // Told to the people who manage the room, by ID and reason only: never a branch name or a commit.
    expect(await events(r)).toEqual([
      { type: "release_promotion.requested", actor_id: r.owner.id, reason: null },
      { type: "release_promotion.merged", actor_id: "system", reason: null },
    ]);
    const stored = JSON.stringify(await all(r.room, "SELECT * FROM event WHERE type LIKE 'release_promotion.%'"));
    for (const secret of ["release\"", "main\"", NEWER, merged, START]) expect(stored).not.toContain(secret);
    // The provisioning App read the protections back first, and every token was given back.
    expect(await readyReads()).toContain(`/repositories/${REPO_ID}/rulesets/2`);
    expect(await liveTokens()).toBe(0);
    // Listed, newest first, to the room's people who aren't guests.
    const listed = await list(r, r.member);
    expect(listed.status, listed.text).toBe(200);
    expect(listed.body.promotions).toEqual([expect.objectContaining({ id: asked.body.id, state: "merged", merge_sha: merged })]);
    // A second promotion of the same commit: the Release branch already holds it.
    const again = await promote(r);
    expect([again.status, again.code]).toEqual([409, "promotion_up_to_date"]);
  });

  it("is the owner's and human admins', as people: never an agent or a member", async () => {
    const r = await room();
    for (const who of [r.member, AGENT]) {
      const refused = await promote(r, { expected_sha: NEWER }, who);
      expect([refused.status, refused.code], who.id).toEqual([403, "not_allowed"]);
      // Closed bodies (architect 2026-12-13): the same answer with a field the route doesn't take.
      const extra = await promote(r, { expected_sha: NEWER, bogus: true }, who);
      expect([extra.status, extra.code], who.id).toEqual([403, "not_allowed"]);
    }
    const listed = await list(r, AGENT);
    expect(listed.code).toBe("not_allowed");
    const byAdmin = await promote(r, { expected_sha: NEWER }, r.admin);
    expect([byAdmin.status, byAdmin.body.state]).toEqual([200, "pending"]);
    // One promotion at a time.
    const second = await promote(r);
    expect([second.status, second.code]).toEqual([409, "promotion_in_flight"]);
  });

  it("refuses on the room's rows alone, asking GitHub nothing", async () => {
    const r = await room();
    for (const body of [{}, { expected_sha: NEWER.toUpperCase() }, { expected_sha: NEWER, extra: 1 }, { expected_sha: "6c6c" }]) {
      const bad = await promote(r, body);
      expect([bad.status, bad.code], JSON.stringify(body)).toEqual([400, "invalid_argument"]);
    }
    // Not the Preview branch's head the room recorded: an older merge, or a commit the room never recorded.
    const older = await promote(r, { expected_sha: START });
    expect([older.status, older.code]).toEqual([409, "promotion_source_moved"]);
    const unknown = await promote(r, { expected_sha: "7d".repeat(20) });
    expect([unknown.status, unknown.code]).toEqual([409, "promotion_source_moved"]);
    // Ship off refuses it, after who is asking.
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1)", r.owner.id));
    const off = await promote(r);
    expect([off.status, off.code]).toEqual([409, "ship_off"]);
    await inRoom(r.room, (sql) => sql.exec("DELETE FROM ship_setting"));
    // A setup running, then releases from the Preview branch itself.
    await inRoom(r.room, (sql) => sql.exec("UPDATE release_branches SET state = 'setting_up'"));
    const setting = await promote(r);
    expect([setting.status, setting.code]).toEqual([409, "branch_setup_in_flight"]);
    await inRoom(r.room, (sql) => {
      sql.exec("UPDATE release_branches SET state = 'ready', release_branch = NULL");
      sql.exec("UPDATE release_branch_setup SET releasing = NULL");
    });
    const same = await promote(r);
    expect([same.status, same.code]).toEqual([409, "release_branch_same"]);
    expect((await mergeCalls()).calls).toEqual([]);
    expect(await readyReads()).toEqual([]);
    expect(await all(r.room, "SELECT count(*) AS n FROM release_promotion")).toEqual([{ n: 0 }]);
  });

  it("refuses a promotion whose source task's review doesn't meet the room's reviewer rule now (ruling 46)", async () => {
    const r = await room();
    // Khmer's merge was reviewed by an agent; the room now requires a person reviewer.
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES ('tsk_pm_2', ?, 9, 1, 'succeeded', ?, 3, 3, ?, 1, 1)", REPO_ID, NEWER, AGENT.id);
      sql.exec("UPDATE workspace SET require_person_review = 1");
    });
    const refused = await promote(r);
    expect([refused.status, refused.code]).toEqual([409, "reviewer_rule_changed"]);
    expect((await mergeCalls()).calls).toEqual([]);
    // A person reviewer meets it.
    await inRoom(r.room, (sql) => sql.exec("UPDATE task_change SET reviewer_id = ? WHERE task_id = 'tsk_pm_2'", r.admin.id));
    expect((await promote(r)).status).toBe(200);
  });

  it("holds the reviewer rule only when every confirmed merge of the promoted commit had a person reviewer, not the first the rows give (953 delta review)", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_pm_3', 'Again', 'x', ?, ?, 'completed', 1, 1, 1)", r.owner.id, r.admin.id);
      // Two confirmed merges name the same commit: the first a person reviewed, the second an agent.
      sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES ('tsk_pm_2', ?, 9, 1, 'succeeded', ?, 3, 3, ?, 1, 1)", REPO_ID, NEWER, r.admin.id);
      sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES ('tsk_pm_3', ?, 10, 1, 'succeeded', ?, 3, 3, ?, 1, 1)", REPO_ID, NEWER, AGENT.id);
      sql.exec("UPDATE workspace SET require_person_review = 1");
    });
    const refused = await promote(r);
    expect([refused.status, refused.code]).toEqual([409, "reviewer_rule_changed"]);
    expect((await mergeCalls()).calls).toEqual([]);
    await inRoom(r.room, (sql) => sql.exec("UPDATE task_change SET reviewer_id = ? WHERE task_id = 'tsk_pm_3'", r.admin.id));
    expect((await promote(r)).status).toBe(200);
  });

  it("doesn't adopt an open pull request of the same branch names from another owner: the search names the owner, and the job opens its own", async () => {
    const r = await room();
    // A fork's `main` into `release`, open and newest: `head=<owner>:main` leaves it out, as GitHub does.
    await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: START }, pulls: { "300": { head_sha: NEWER, base_sha: START, base_ref: "release", head_ref: "main", head_owner: "someone-else", head_repo: 424242 } } });
    expect((await promote(r)).status).toBe(200);
    await jobPass(r);
    const after = await promotion(r);
    expect(after).toMatchObject({ state: "merged" });
    expect(after.pr_number).not.toBe(300);
    expect((await mergeCalls()).calls.filter((c) => c.method === "POST" && c.path.endsWith("/pulls"))).toHaveLength(1);
  });

  it("refuses release_branch_unexpected when GitHub's Release branch isn't the head the room recorded, merging nothing", async () => {
    const r = await room();
    // Written around the rules, or left uncovered for a while by a failed move of the rulesets (the review of PR 940).
    await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: "8f".repeat(20) } });
    expect((await promote(r)).status).toBe(200);
    await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "failed", reason: "release_branch_unexpected", called: 0, owed: 0 });
    expect(await writes()).toEqual([]);
    // Operators are told, by the room's ID, as a release's check tells them (ruling 46).
    expect(await finding(r)).toEqual([{ code: "release_branch_unexpected", subject: r.room }]);
    expect((await releaseMoves(r)).at(-1)).toEqual({ sha: START, kind: "start", promoted: 0 });
    expect(await events(r)).toEqual([
      { type: "release_promotion.requested", actor_id: r.owner.id, reason: null },
      { type: "release_promotion.failed", actor_id: "system", reason: "release_branch_unexpected" },
    ]);
    expect(await liveTokens()).toBe(0);
  });

  it("ends promotion_source_moved when the Preview branch moved on GitHub, merging nothing", async () => {
    const r = await room();
    await fake("/agent-repo", { id: REPO_ID, refs: { main: "9a".repeat(20), release: START } });
    expect((await promote(r)).status).toBe(200);
    await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "failed", reason: "promotion_source_moved" });
    expect(await writes()).toEqual([]);
  });

  it("ends room_not_ready, degrading the link, when the protections don't read back as set", async () => {
    const r = await room();
    expect((await promote(r)).status).toBe(200);
    await fake("/ready-repo", { id: REPO_ID, rulesets: "ready" });
    await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "failed", reason: "room_not_ready" });
    expect((await all(r.room, "SELECT status FROM repo_link"))[0]).toEqual({ status: "degraded" });
    expect(await writes()).toEqual([]);
    expect(await liveTokens()).toBe(0);
  });

  it("ends release_config_changed when the configuration moved since it was asked for", async () => {
    const r = await room();
    expect((await promote(r)).status).toBe(200);
    await inRoom(r.room, (sql) => sql.exec("UPDATE release_config SET version = version + 1"));
    await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "failed", reason: "release_config_changed" });
    expect((await mergeCalls()).calls).toEqual([]);
    expect(await readyReads()).toEqual([]);
  });

  it("records a refused merge as not merged, and the candidate stays where it was", async () => {
    const r = await room();
    await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: START }, merge: "refuse" });
    expect((await promote(r)).status).toBe(200);
    await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "failed", reason: "promotion_not_merged", called: 1 });
    expect((await releaseMoves(r)).at(-1)).toEqual({ sha: START, kind: "start", promoted: 0 });
    expect(await liveTokens()).toBe(0);
  });

  it("reads a merge whose answer was lost, and records it merged only from the read", async () => {
    const r = await room();
    await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: START }, merge: "lost" });
    expect((await promote(r)).status).toBe(200);
    await jobPass(r);
    const after = await promotion(r);
    expect(after).toMatchObject({ state: "merged", called: 1 });
    expect((await releaseMoves(r)).at(-1)).toEqual({ sha: after.merge_sha, kind: "promotion", promoted: 1 });
  });

  it("leaves an outcome it can't read unknown, calls nothing again, and never records it merged", async () => {
    const r = await room();
    // The merge answers 500 and merges nothing; then nothing about the commit can be read.
    await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: START }, merge: "error" });
    expect((await promote(r)).status).toBe(200);
    await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "outcome_unknown", called: 1, owed: 1 });
    // While it's unsettled, another promotion is refused.
    const second = await promote(r);
    expect([second.status, second.code]).toEqual([409, "promotion_in_flight"]);
    // The next pass only reads: the pull request is still open after the call, so it wasn't merged.
    await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "failed", reason: "promotion_not_merged" });
    expect((await mergeCalls()).calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect((await releaseMoves(r)).at(-1)).toEqual({ sha: START, kind: "start", promoted: 0 });
    expect(await liveTokens()).toBe(0);
  });

  it("finds a pull request an earlier pass opened rather than opening a second, past a page of agents' pull requests into the branch", async () => {
    const r = await room();
    // Thirty newer pull requests into the Release branch from agents' task branches: a search by base alone would see only
    // them. The search names the head too, `<owner>:main` (ruling 46).
    const crowd: Record<string, object> = {};
    for (let n = 0; n < 30; n++) crowd[String(200 + n)] = { head_sha: "9d".repeat(20), base_sha: START, base_ref: "release", head_ref: `podster/tsk_${n}` };
    await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: START }, pulls: { ...crowd, "77": { head_sha: NEWER, base_sha: START, base_ref: "release", head_ref: "main" } } });
    expect((await promote(r)).status).toBe(200);
    await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "merged", pr_number: 77 });
    expect((await mergeCalls()).calls.filter((c) => c.method === "POST" && c.path.endsWith("/pulls"))).toEqual([]);
  });

  it("records a merge the job gave up reading only when a person asks it to read again and the read proves it, calling nothing again (recheckReleasePromotion)", async () => {
    const r = await room();
    // The merge lands on GitHub, but its answer is lost and the commit can't be read back: the job gives up, unknown.
    await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: START }, merge: "lost", commitRead: 503 });
    const asked = await promote(r);
    expect(asked.status).toBe(200);
    const id: string = asked.body.id;
    for (let pass = 0; pass < 12 && (await promotion(r)).owed; pass++) await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "outcome_unknown", called: 1, owed: 0 });
    expect((await releaseMoves(r)).at(-1)).toEqual({ sha: START, kind: "start", promoted: 0 });
    const recheck = (who: Who, which = id, body: object = {}) => switchedOn(() => api(who, "POST", `/v1/workspaces/${r.room}/release-promotions/${which}/recheck`, body));
    // Who: the promotion's people only.
    for (const who of [r.member, AGENT]) {
      expect((await recheck(who)).status).toBe(403);
      expect((await recheck(who, id, { force: true })).status).toBe(403);
    }
    expect((await recheck(r.owner, `prm_${"0".repeat(32)}`)).status).toBe(404);
    expect((await recheck(r.owner, id, { force: true })).code).toBe("invalid_argument");
    // Still unreadable: one more read, then given up again, never merged.
    const again = await recheck(r.owner);
    expect([again.status, again.body.state]).toEqual([200, "outcome_unknown"]);
    expect(await promotion(r)).toMatchObject({ state: "outcome_unknown", owed: 1 });
    // While it's being read, it isn't stranded.
    expect((await recheck(r.admin)).code).toBe("promotion_not_unknown");
    for (let pass = 0; pass < 3 && (await promotion(r)).owed; pass++) await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "outcome_unknown", owed: 0 });
    // Readable now: the read proves the merge, and the room records it as the candidate.
    await fake("/agent-repo", { id: REPO_ID, commitRead: 200 });
    expect((await recheck(r.admin)).status).toBe(200);
    await jobPass(r);
    const after = await promotion(r);
    expect(after).toMatchObject({ state: "merged", called: 1, owed: 0 });
    expect((await releaseMoves(r)).at(-1)).toEqual({ sha: after.merge_sha, kind: "promotion", promoted: 1 });
    expect((await mergeCalls()).calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect((await events(r)).map((e: any) => e.type)).toEqual(["release_promotion.requested", "release_promotion.merged"]);
    expect(await all(r.room, "SELECT actor_id FROM audit_event WHERE action = 'release_promotion.rechecked' ORDER BY created_at, rowid")).toEqual([{ actor_id: r.owner.id }, { actor_id: r.admin.id }]);
    // Settled: nothing more to read.
    expect((await recheck(r.owner)).code).toBe("promotion_not_unknown");
    expect(await liveTokens()).toBe(0);
  });

  /** A promotion whose merge was called and whose job gave up reading it: `outcome_unknown`, nothing owed. Its ID. */
  const strand = async (r: Room) => {
    await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: START }, merge: "lost", commitRead: 503 });
    const asked = await promote(r);
    expect(asked.status).toBe(200);
    for (let pass = 0; pass < 12 && (await promotion(r)).owed; pass++) await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "outcome_unknown", called: 1, owed: 0 });
    return asked.body.id as string;
  };
  const recheckOf = (r: Room, id: string) => switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.room}/release-promotions/${id}/recheck`, {}));

  it("refuses a recheck while another promotion is on its way, reviving nothing (965 review)", async () => {
    const r = await room();
    const id = await strand(r);
    // The stranded one isn't on its way, so another may be asked for; while it is pending, the stranded one stays as it is.
    const other = await promote(r);
    expect(other.status, other.text).toBe(200);
    const refused = await recheckOf(r, id);
    expect([refused.status, refused.code]).toEqual([409, "promotion_in_flight"]);
    expect(await all(r.room, "SELECT state, j.next_at IS NULL AS idle FROM release_promotion p JOIN release_promotion_job j ON j.promotion_id = p.id WHERE p.id = ?", id)).toEqual([{ state: "outcome_unknown", idle: 1 }]);
    expect(await all(r.room, "SELECT count(*) AS n FROM audit_event WHERE action = 'release_promotion.rechecked'")).toEqual([{ n: 0 }]);
  });

  it("ends a stranded promotion release_config_changed instead of reading it again when the configuration moved (965 review)", async () => {
    const r = await room();
    const id = await strand(r);
    await fake("/agent-repo", { id: REPO_ID, commitRead: 200 });
    await inRoom(r.room, (sql) => sql.exec("UPDATE release_config SET version = version + 1"));
    const reads = (await mergeCalls()).calls.length;
    const ended = await recheckOf(r, id);
    expect([ended.status, ended.body.state, ended.body.reason]).toEqual([200, "failed", "release_config_changed"]);
    expect(await promotion(r)).toMatchObject({ state: "failed", reason: "release_config_changed", owed: 0 });
    await jobPass(r);
    expect((await mergeCalls()).calls.length).toBe(reads);
    expect((await releaseMoves(r)).at(-1)).toEqual({ sha: START, kind: "start", promoted: 0 });
    expect((await events(r)).map((e: any) => [e.type, e.reason])).toEqual([["release_promotion.requested", null], ["release_promotion.failed", "release_config_changed"]]);
  });

  it("waits while GitHub can't answer, and ends promotion_unavailable after the last pass, calling nothing", async () => {
    const r = await room();
    await fake("/agent-repo", { id: REPO_ID, refs: { main: NEWER, release: START }, refRead: 503 });
    expect((await promote(r)).status).toBe(200);
    for (let pass = 0; pass < 6; pass++) {
      await jobPass(r);
      expect((await promotion(r)).state, `pass ${pass}`).toBe("pending");
    }
    await jobPass(r);
    expect(await promotion(r)).toMatchObject({ state: "failed", reason: "promotion_unavailable", called: 0, owed: 0 });
    expect(await writes()).toEqual([]);
    expect(await liveTokens()).toBe(0);
  });
});
