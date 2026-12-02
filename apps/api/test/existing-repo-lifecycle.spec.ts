import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";
import { fakeIds } from "./fake-ids.ts";

// Issue 741, slice E8: revoke, delete and archive for a room linked to a person's own GitHub repository (EXISTING-REPO.md
// section 7). Once a day the room reads the person's repository again by its ID with the upstream App's token: access
// lost or the repository gone suspends the link, revokes agents' tokens and archives the copy, which is deleted 7 days on
// unless access comes back; archived or a visibility change degrades it; a renamed default branch is followed. Deleting
// the room archives the copy and deletes it when the room's 7 days end; restoring the room brings it back. Only the copy
// the room's own request made is ever touched. Every GitHub call lands on test/fake-github-upstream.ts.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[] };
const IDS = fakeIds("existing-repo-lifecycle");
const DAY = 24 * 60 * 60 * 1000;
const WEEK = 7 * DAY;
const FORKED = "ab".repeat(20);
// Listed in the test configuration's OPERATORS.
const OPERATOR = "per_operator_one";

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }), ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, options: { claims?: object } = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who, options.claims), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `ec-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
const must = async (who: Who, method: string, path: string, body?: unknown, options: { claims?: object } = {}) => {
  const res = await api(who, method, path, body, options);
  if (res.status !== 200) throw new Error(`${method} ${path}: ${res.status} ${res.text}`);
  return res.body;
};

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const rowsOf = (id: string, sql: string, ...bindings: unknown[]) => inRoom(id, (db) => db.exec(sql, ...bindings).toArray() as any[]);
const control = async (path: string, body?: unknown) => (await fetch(`https://github-upstream-fake.example.com${path}`, { method: "POST", body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
type Call = { method: string; path: string; body: any; who: string };
type Seen = { calls: Call[]; forks: any[]; pulls: any[]; live: string[] };
const seen = (upstream: number) => control(`/state?upstream=${upstream}`) as Promise<Seen>;
/** Every call that writes anything on the person's own repository. Never one, in any test here. */
const upstreamWrites = (s: Seen) => s.calls.filter((c) => c.who === "upstream" && c.method !== "GET" && !c.path.startsWith("/app/"));
/** The provisioning App's calls that archive, unarchive or delete the copy. */
const retireCalls = (s: Seen) => s.calls.filter((c) => c.who === "setup" && ((c.method === "PATCH" && "archived" in (c.body ?? {})) || c.method === "DELETE")).map((c) => c.method === "DELETE" ? "delete" : c.body.archived ? "archive" : "unarchive");

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});
const made: string[] = [];
afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

async function known(org: string, id: string) {
  for (let i = 0; i < 10; i++) {
    if (await BINDINGS.DB.prepare("SELECT 1 FROM membership_index WHERE org_id = ? LIMIT 1").bind(org).first()) return;
    await alarmPass(stub(id));
  }
  throw new Error("the organization never showed in the listing");
}

let orgs = 0;
/** A room with both switches on, the provisioning App as the fork App, and an agent of the organization's as a member. */
async function room() {
  const org = `org_ec_${++orgs}_${crypto.randomUUID().slice(0, 8)}`;
  const owner: Who = { id: `per_ec_owner_${orgs}_${crypto.randomUUID().slice(0, 6)}`, kind: "person", org, adminOrgs: [org] };
  const agent: Who = { id: `agt_ec_${orgs}_${crypto.randomUUID().slice(0, 6)}`, org };
  const registered = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(owner) }, body: JSON.stringify({ org_id: org, name: agent.id }) });
  if (registered.status !== 200) throw new Error(`register ${agent.id}: ${registered.status}`);
  const id: string = (await must(owner, "POST", "/v1/workspaces", { name: "Engineering" })).id;
  made.push(id);
  await manualAlarms(stub(id));
  await inRoom(id, (sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_managed_repositories_on (x INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS test_existing_repositories_on (x INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS test_fork_app (name TEXT)");
    sql.exec("INSERT INTO test_fork_app VALUES ('provisioning')");
  });
  const policy = (await must(owner, "GET", `/v1/workspaces/${id}`)).policy_version;
  await must(owner, "POST", `/v1/workspaces/${id}/members`, { principal_id: agent.id, kind: "agent", org_id: org, role: "member", policy_version: policy });
  await known(org, id);
  return { id, org, owner, agent };
}
type Room = Awaited<ReturnType<typeof room>>;

/** A public upstream of the test's own, linked to the room through the E5 job, and the copy it made. */
async function linked(r: Room, script: Record<string, unknown> = {}) {
  const upstream = { id: IDS.next(), installation: IDS.next() };
  await control("/upstream", { ...upstream, script });
  const asked = await api(r.owner, "POST", `/v1/workspaces/${r.id}/repository/link`, { upstream_repo_id: upstream.id, installation_id: upstream.installation }, { claims: { upstream_link: { installation_id: upstream.installation, upstream_repo_id: upstream.id } } });
  if (asked.status !== 200) throw new Error(`link: ${asked.status} ${asked.text}`);
  for (let i = 0; i < 6; i++) {
    await alarmPass(stub(r.id));
    const [request] = await rowsOf(r.id, "SELECT state FROM repo_request");
    if (request?.state !== "pending") break;
    await rowsOf(r.id, "UPDATE repo_request SET job_not_before = NULL");
  }
  const [link] = await rowsOf(r.id, "SELECT status FROM repo_link");
  if (link?.status !== "ready") throw new Error("the copy wasn't linked");
  const fork = (await seen(upstream.id)).forks[0];
  return { upstream, fork };
}

/** Changes the person's repository on GitHub, as its owner would. */
const upstreamIs = (upstream: { id: number; installation: number }, change: Record<string, unknown>) => control("/upstream", { ...upstream, ...change });
/** Makes the daily read of the person's repository due now, as a day passing would. */
const readDue = (r: Room) => rowsOf(r.id, "UPDATE repo_link SET created_at = created_at - ?", DAY + 1)
  .then(() => rowsOf(r.id, "UPDATE upstream_check SET checked_at = checked_at - ?", DAY + 1))
  .then(() => rowsOf(r.id, "DELETE FROM repo_read WHERE caller = 'upstream_read'"));
const link = async (r: Room) => (await rowsOf(r.id, "SELECT status, status_reason, default_branch FROM repo_link"))[0];
const retirement = async (r: Room) => (await rowsOf(r.id, "SELECT copy_id, cause, state, delete_attempts AS attempts, archived_at IS NOT NULL AS archived, ended_at IS NOT NULL AS ended FROM copy_retirement"));
const events = (r: Room) => rowsOf(r.id, "SELECT type, reason FROM event WHERE type LIKE 'repository.%' AND type NOT IN ('repository.requested', 'repository.ready') ORDER BY seq");
const routing = async (copy: number) => BINDINGS.DB.prepare("SELECT workspace_id, upstream_repo_id, upstream_installation_id FROM repo_room_index WHERE provider = 'github' AND provider_repo_id = ?").bind(copy).first();
const forkOf = async (upstream: number) => (await seen(upstream)).forks[0];
/** A token an agent holds on the copy, as a mint leaves it. */
const heldToken = (r: Room, copy: number) => rowsOf(r.id, "INSERT INTO repo_token (id, agent_id, task_id, grant_id, provider_repo_id, state, expires_at, created_at, issued_at) VALUES (?, ?, 'tsk_ec_none', 'grt_ec_none', ?, 'held', ?, ?, ?)",
  `rtk_ec_${crypto.randomUUID().slice(0, 8)}`, r.agent.id, copy, Date.now() + 3_600_000, Date.now(), Date.now());

describe("the person's repository changes on GitHub", () => {
  it("writes the upstream's IDs to D1's routing once the copy is linked", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await alarmPass(stub(r.id));
    expect(await routing(fork.id)).toEqual({ workspace_id: r.id, upstream_repo_id: upstream.id, upstream_installation_id: upstream.installation });
    // Nothing read the person's repository since the link: the daily read is a day off.
    expect(await rowsOf(r.id, "SELECT * FROM repo_read WHERE caller = 'upstream_read'")).toEqual([]);
  });

  it("reads it once a day by its ID, and a rename or transfer that still resolves changes nothing but the name shown", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    const before = (await seen(upstream.id)).calls.length;
    await upstreamIs(upstream, { name: "renamed-app" });
    await readDue(r);
    await alarmPass(stub(r.id));
    const s = await seen(upstream.id);
    // A token narrowed to the repository and to Contents and Metadata read, the read by ID and of its default branch, the token given back.
    expect(s.calls.slice(before).map((c) => `${c.method} ${c.path}`)).toEqual(["POST /app/installations/:id/access_tokens", "GET /repositories/:upstream", "GET /repositories/:upstream/branches/main"]);
    expect(s.calls[before].body).toEqual({ repository_ids: [upstream.id], permissions: { contents: "read", metadata: "read" } });
    expect(s.live).toEqual([]);
    expect(await link(r)).toEqual({ status: "ready", status_reason: null, default_branch: "main" });
    expect((await must(r.owner, "GET", `/v1/workspaces/${r.id}/repository`)).repository.upstream_full_name).toBe("someone/renamed-app");
    expect(await rowsOf(r.id, "SELECT kind, caller FROM repo_read WHERE caller = 'upstream_read'")).toEqual([{ kind: "job", caller: "upstream_read" }]);
    // And the next is a day on.
    await alarmPass(stub(r.id));
    expect((await seen(upstream.id)).calls.length).toBe(s.calls.length);
    expect(upstreamWrites(await seen(upstream.id))).toEqual([]);
  });

  it("suspends the link when access is lost, revokes agents' tokens, archives the copy and deletes it 7 days on", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await alarmPass(stub(r.id));
    await heldToken(r, fork.id);
    await upstreamIs(upstream, { access: 404 });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "upstream_access_lost" });
    expect(await events(r)).toEqual([{ type: "repository.suspended", reason: "upstream_access_lost" }]);
    expect(await rowsOf(r.id, "SELECT state FROM repo_token")).not.toContainEqual({ state: "held" });
    // Archived in the same pass, by the provisioning App on the copy alone.
    expect(await retirement(r)).toEqual([{ copy_id: fork.id, cause: "upstream_access_lost", state: "archived", attempts: 0, archived: 1, ended: 0 }]);
    expect(retireCalls(await seen(upstream.id))).toEqual(["archive"]);
    expect((await forkOf(upstream.id)).archived).toBe(true);
    const shown = (await must(r.owner, "GET", `/v1/workspaces/${r.id}/repository`)).repository;
    const [{ archived_at }] = await rowsOf(r.id, "SELECT archived_at FROM copy_retirement");
    expect(shown.copy_delete_at).toBe(archived_at + WEEK);
    // Nothing more is read, synced or deleted before the 7 days end.
    const calls = (await seen(upstream.id)).calls.length;
    await rowsOf(r.id, "UPDATE repo_link_source SET synced_at = synced_at - ?", DAY + 1);
    await alarmPass(stub(r.id));
    expect((await seen(upstream.id)).calls.length).toBe(calls);
    // 7 days on, it's deleted, and its D1 routing cleared.
    await rowsOf(r.id, "UPDATE copy_retirement SET archived_at = archived_at - ?", WEEK);
    await alarmPass(stub(r.id));
    expect(retireCalls(await seen(upstream.id))).toEqual(["archive", "delete"]);
    expect((await forkOf(upstream.id)).deleted).toBe(true);
    expect(await retirement(r)).toEqual([{ copy_id: fork.id, cause: "upstream_access_lost", state: "deleted", attempts: 0, archived: 1, ended: 1 }]);
    expect(await routing(fork.id)).toEqual({ workspace_id: r.id, upstream_repo_id: null, upstream_installation_id: null });
    expect((await must(r.owner, "GET", `/v1/workspaces/${r.id}/repository`)).repository.copy_delete_at).toBeNull();
    // Never anything written to the person's repository, and the link stays suspended.
    expect(upstreamWrites(await seen(upstream.id))).toEqual([]);
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "upstream_access_lost" });
    expect((await seen(upstream.id)).live).toEqual([]);
    // With the copy gone, nothing more is read: no daily read could bring it back.
    const after = (await seen(upstream.id)).calls.length;
    await readDue(r);
    await alarmPass(stub(r.id));
    expect((await seen(upstream.id)).calls.length).toBe(after);
  });

  it("unarchives the copy, reads it back and makes the link ready again when access comes back within 7 days", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    await upstreamIs(upstream, { access: 403 });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "upstream_access_lost" });
    expect((await forkOf(upstream.id)).archived).toBe(true);
    await upstreamIs(upstream, { access: 0 });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "ready", status_reason: null });
    expect((await forkOf(upstream.id)).archived).toBe(false);
    expect(retireCalls(await seen(upstream.id))).toEqual(["archive", "unarchive"]);
    expect(await retirement(r)).toEqual([]);
    expect((await events(r)).map((e) => e.type)).toEqual(["repository.suspended", "repository.ready_again"]);
    expect((await must(r.owner, "GET", `/v1/workspaces/${r.id}/repository`)).repository.copy_delete_at).toBeNull();
  });

  it("archives the copy again when access is lost while it's being unarchived, and caps the unarchive's tries", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await upstreamIs(upstream, { access: 404 });
    await readDue(r);
    await alarmPass(stub(r.id));
    // Access comes back, but the unarchive fails: the copy stays owed its unarchive.
    await upstreamIs(upstream, { access: 0, script: { archive: 500 } });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toMatchObject([{ state: "unarchiving" }]);
    expect(await rowsOf(r.id, "SELECT archive_attempts, delete_attempts FROM copy_retirement")).toEqual([{ archive_attempts: 1, delete_attempts: 0 }]);
    // Access lost again before it went through: archived again, and its 7 days start over.
    await upstreamIs(upstream, { access: 404, script: { archive: 200 } });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toMatchObject([{ copy_id: fork.id, state: "archived", attempts: 0 }]);
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "upstream_access_lost" });
    // Back once more, and the unarchive keeps failing: after its last try the copy is left archived and the link suspended.
    await upstreamIs(upstream, { access: 0, script: { archive: 500 } });
    await readDue(r);
    await alarmPass(stub(r.id));
    await rowsOf(r.id, "UPDATE copy_retirement SET archive_attempts = 11, next_at = NULL");
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toMatchObject([{ state: "archived", attempts: 0 }]);
    expect(await rowsOf(r.id, "SELECT archive_attempts FROM copy_retirement")).toEqual([{ archive_attempts: 0 }]);
    expect(await link(r)).toMatchObject({ status: "suspended" });
  });

  it("suspends the link only after two looks a minute apart find the repository gone", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await upstreamIs(upstream, { gone: true });
    await readDue(r);
    await alarmPass(stub(r.id));
    // One look: a sighting, and nothing else.
    expect(await link(r)).toMatchObject({ status: "ready" });
    expect(await rowsOf(r.id, "SELECT gone_seen_at IS NOT NULL AS seen FROM upstream_check")).toEqual([{ seen: 1 }]);
    expect(await retirement(r)).toEqual([]);
    // A minute on, the second look.
    await rowsOf(r.id, "UPDATE upstream_check SET gone_seen_at = gone_seen_at - 61000");
    await rowsOf(r.id, "DELETE FROM repo_read WHERE caller = 'upstream_read'");
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "upstream_gone" });
    expect(await retirement(r)).toMatchObject([{ copy_id: fork.id, cause: "upstream_gone", state: "archived" }]);
  });

  it("forgets a sighting of it gone when the next look finds it", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    await upstreamIs(upstream, { gone: true });
    await readDue(r);
    await alarmPass(stub(r.id));
    await upstreamIs(upstream, { gone: false });
    await rowsOf(r.id, "UPDATE upstream_check SET gone_seen_at = gone_seen_at - 61000");
    await rowsOf(r.id, "DELETE FROM repo_read WHERE caller = 'upstream_read'");
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "ready" });
    expect(await rowsOf(r.id, "SELECT gone_seen_at FROM upstream_check")).toEqual([{ gone_seen_at: null }]);
  });

  it("degrades the link upstream_archived while it's archived, never touching the copy, and restores it once unarchived", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    await upstreamIs(upstream, { archived: true });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "degraded", status_reason: "upstream_archived" });
    expect(retireCalls(await seen(upstream.id))).toEqual([]);
    expect(await retirement(r)).toEqual([]);
    // Still archived the next day: still degraded.
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "degraded", status_reason: "upstream_archived" });
    await upstreamIs(upstream, { archived: false });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "ready", status_reason: null });
    expect((await events(r)).map((e) => [e.type, e.reason])).toEqual([["repository.degraded", "upstream_archived"], ["repository.ready_again", null]]);
  });

  it("degrades the link network_changed when the repository's visibility changes, and no read restores it", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    await upstreamIs(upstream, { private: true });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "degraded", status_reason: "network_changed" });
    await upstreamIs(upstream, { private: false });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "degraded", status_reason: "network_changed" });
    expect(retireCalls(await seen(upstream.id))).toEqual([]);
  });

  it("follows a renamed default branch: a sync that finds the copy's branch gone upstream reads first, and never degrades", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await upstreamIs(upstream, { defaultBranch: "trunk" });
    const pushed = "12".repeat(20);
    await control("/push", { upstream: upstream.id, sha: pushed });
    // A linked task accepted: the sync's `merge-upstream` on `main` is refused, the upstream is read, and the copy follows.
    const task = await must(r.owner, "POST", `/v1/workspaces/${r.id}/tasks`, { title: "Code", instructions: "Change the code", assignee: r.agent.id });
    await must(r.agent, "POST", `/v1/workspaces/${r.id}/tasks/${task.id}/accept`, { version: task.version });
    await alarmPass(stub(r.id));
    expect(await link(r)).toEqual({ status: "ready", status_reason: null, default_branch: "trunk" });
    expect(await rowsOf(r.id, "SELECT upstream_default_branch FROM repo_link_source")).toEqual([{ upstream_default_branch: "trunk" }]);
    const copy = await forkOf(upstream.id);
    expect(copy.defaultBranch).toBe("trunk");
    // Made at the copy's last synced head, by the merge App.
    expect(copy.head).toBe(FORKED);
    const s = await seen(upstream.id);
    // The old default branch, at the last synced head, is gone too, removed by the App that made the new one.
    expect(copy.refs).toEqual({});
    expect(s.calls.filter((c) => c.method === "DELETE" && c.path.startsWith("/repositories/:fork/git/refs/")).map((c) => c.who)).toEqual(["send"]);
    expect(s.calls.filter((c) => c.path === "/repositories/:fork/git/refs").map((c) => c.body)).toEqual([{ ref: "refs/heads/trunk", sha: FORKED }]);
    expect(s.calls.filter((c) => c.who === "setup" && c.method === "PATCH").map((c) => c.body)).toContainEqual({ default_branch: "trunk" });
    expect(s.live).toEqual([]);
    // The task started from the last synced head; the next sync is of `trunk`, and fast-forwards.
    expect(await rowsOf(r.id, "SELECT base_sha FROM task_base")).toEqual([{ base_sha: FORKED }]);
    await rowsOf(r.id, "UPDATE repo_link_source SET synced_at = synced_at - ?", DAY + 1);
    await rowsOf(r.id, "DELETE FROM repo_read");
    await alarmPass(stub(r.id));
    const synced = (await seen(upstream.id)).calls.filter((c) => c.path === "/repositories/:fork/merge-upstream").map((c) => c.body.branch);
    expect(synced).toEqual(["main", "trunk"]);
    expect((await forkOf(upstream.id)).head).toBe(pushed);
    expect(await link(r)).toMatchObject({ status: "ready", default_branch: "trunk" });
    // The copy reads back right on its new default branch.
    await rowsOf(r.id, "CREATE TABLE IF NOT EXISTS test_readiness_schedule (x INTEGER)");
    await rowsOf(r.id, "UPDATE repo_link SET verified_at = verified_at - ?", DAY + 1);
    await rowsOf(r.id, "DELETE FROM repo_read");
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "ready", status_reason: null });
    expect(upstreamWrites(await seen(upstream.id))).toEqual([]);
    expect(fork.id).toBe(copy.id);
  });

  it("follows a rename the daily read finds, and keeps the old default branch when it isn't at the last synced head", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    // Something put a commit on the copy's default branch that no sync did.
    await control("/diverge", { fork: fork.id, sha: "ef".repeat(20) });
    await upstreamIs(upstream, { defaultBranch: "trunk" });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "ready", default_branch: "trunk" });
    const copy = await forkOf(upstream.id);
    expect(copy.defaultBranch).toBe("trunk");
    expect(copy.head).toBe(FORKED);
    // Left as it is: never deleted, since it holds a commit Podster's sync didn't put there.
    expect(copy.refs).toEqual({ main: "ef".repeat(20) });
    expect((await seen(upstream.id)).calls.filter((c) => c.method === "DELETE" && c.path.startsWith("/repositories/:fork/git/refs/"))).toEqual([]);
  });

  it("follows a rename the daily read finds, and degrades rather than adopt a branch of that name at another commit", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await upstreamIs(upstream, { defaultBranch: "develop" });
    await control("/ref", { fork: fork.id, branch: "develop", sha: "cd".repeat(20) });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toEqual({ status: "degraded", status_reason: "default_branch_changed", default_branch: "main" });
    expect((await forkOf(upstream.id)).defaultBranch).toBe("main");
    expect((await seen(upstream.id)).calls.filter((c) => c.who === "setup" && c.method === "PATCH" && "default_branch" in (c.body ?? {}))).toEqual([]);
  });
});

describe("deleting the copy", () => {
  it("never archives or deletes a copy the room's own request didn't make", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await rowsOf(r.id, "UPDATE repo_request_source SET created_repo_id = NULL");
    await upstreamIs(upstream, { access: 404 });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "upstream_access_lost" });
    expect(await retirement(r)).toEqual([]);
    // A retirement recorded for it anyway is refused at the call, from the request's own row.
    await rowsOf(r.id, "INSERT INTO copy_retirement (copy_id, created_repo_id, cause, state, since, archived_at) VALUES (?, ?, 'upstream_access_lost', 'archived', 1, 1)", fork.id, fork.id);
    await alarmPass(stub(r.id));
    expect(retireCalls(await seen(upstream.id))).toEqual([]);
    expect((await forkOf(upstream.id)).deleted).toBe(false);
    // Failing closed: left for an operator, and never tried again.
    expect(await retirement(r)).toMatchObject([{ state: "needs_operator", ended: 1 }]);
  });

  it("ends an archive the provenance check refuses for an operator, rather than trying it again", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r, { archive: 500 });
    await upstreamIs(upstream, { access: 404 });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toMatchObject([{ copy_id: fork.id, state: "archiving" }]);
    const archives = retireCalls(await seen(upstream.id)).length;
    // Its record of the created copy is gone: the archive is never sent, and the retirement ends for an operator.
    await rowsOf(r.id, "UPDATE copy_retirement SET created_repo_id = NULL, next_at = NULL");
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toMatchObject([{ state: "needs_operator", ended: 1 }]);
    expect(await rowsOf(r.id, "SELECT next_at FROM copy_retirement")).toEqual([{ next_at: null }]);
    await alarmPass(stub(r.id));
    expect(retireCalls(await seen(upstream.id)).length).toBe(archives);
  });

  it("stops a delete that keeps failing after a bounded number of tries, and leaves it for an operator", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r, { remove: 403 });
    await upstreamIs(upstream, { access: 404 });
    await readDue(r);
    await alarmPass(stub(r.id));
    await rowsOf(r.id, "UPDATE copy_retirement SET archived_at = archived_at - ?", WEEK);
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toMatchObject([{ state: "archived", attempts: 1 }]);
    const [{ next_at }] = await rowsOf(r.id, "SELECT next_at FROM copy_retirement");
    expect(next_at).toBeGreaterThan(0);
    // The eleventh failed try in a row, then the twelfth, which is the last.
    await rowsOf(r.id, "UPDATE copy_retirement SET delete_attempts = 10, next_at = NULL");
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toMatchObject([{ state: "archived", attempts: 11 }]);
    await rowsOf(r.id, "UPDATE copy_retirement SET next_at = NULL");
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toEqual([{ copy_id: fork.id, cause: "upstream_access_lost", state: "needs_operator", attempts: 12, archived: 1, ended: 1 }]);
    const deletes = retireCalls(await seen(upstream.id)).filter((c) => c === "delete").length;
    expect(deletes).toBe(3);
    // Nothing more is tried, and the routing is cleared, since the link has ended.
    await alarmPass(stub(r.id));
    expect(retireCalls(await seen(upstream.id)).filter((c) => c === "delete").length).toBe(deletes);
    expect(await routing(fork.id)).toMatchObject({ upstream_repo_id: null, upstream_installation_id: null });
  });

  it("stops a failed setup's delete after a bounded number of tries too", async () => {
    const r = await room();
    const upstream = { id: IDS.next(), installation: IDS.next() };
    // A copy whose parent isn't the upstream fails setup, and its delete is refused every time.
    await control("/upstream", { ...upstream, script: { parent: IDS.next(), remove: 403 } });
    await must(r.owner, "POST", `/v1/workspaces/${r.id}/repository/link`, { upstream_repo_id: upstream.id, installation_id: upstream.installation }, { claims: { upstream_link: { installation_id: upstream.installation, upstream_repo_id: upstream.id } } });
    for (let i = 0; i < 6; i++) {
      await alarmPass(stub(r.id));
      const [pending] = await rowsOf(r.id, "SELECT state FROM repo_request");
      if (pending?.state !== "pending") break;
      await rowsOf(r.id, "UPDATE repo_request SET job_not_before = NULL");
    }
    const [request] = await rowsOf(r.id, "SELECT r.state, s.delete_attempts, s.delete_next_at IS NOT NULL AS owed FROM repo_request r JOIN repo_request_source s ON s.request_id = r.id");
    expect(request).toEqual({ state: "failed", delete_attempts: 1, owed: 1 });
    await rowsOf(r.id, "UPDATE repo_request_source SET delete_attempts = 11, delete_next_at = 0");
    await alarmPass(stub(r.id));
    expect(await rowsOf(r.id, "SELECT delete_attempts, delete_next_at FROM repo_request_source")).toEqual([{ delete_attempts: 12, delete_next_at: null }]);
    const deletes = (await seen(upstream.id)).calls.filter((c) => c.method === "DELETE" && c.who === "setup").length;
    await alarmPass(stub(r.id));
    expect((await seen(upstream.id)).calls.filter((c) => c.method === "DELETE" && c.who === "setup").length).toBe(deletes);
    expect((await forkOf(upstream.id)).deleted).toBe(false);
  });
});

describe("the room is deleted", () => {
  const version = async (r: Room) => (await must(r.owner, "GET", `/v1/workspaces/${r.id}`)).policy_version as number;
  const remove = async (r: Room) => must(r.owner, "POST", `/v1/workspaces/${r.id}/delete`, { policy_version: await version(r), confirm_name: "Engineering" });

  it("suspends the link room_deleted, archives the copy, clears the routing, and deletes the copy once the room is erased", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await alarmPass(stub(r.id));
    expect(await routing(fork.id)).toMatchObject({ upstream_repo_id: upstream.id });
    await remove(r);
    // In the delete's own transaction.
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "room_deleted" });
    expect(await retirement(r)).toMatchObject([{ copy_id: fork.id, cause: "room_deleted", state: "archiving" }]);
    // The created copy's ID is on the retirement's own row, for the delete after the erasure.
    expect(await rowsOf(r.id, "SELECT created_repo_id FROM copy_retirement")).toEqual([{ created_repo_id: fork.id }]);
    await alarmPass(stub(r.id));
    expect((await forkOf(upstream.id)).archived).toBe(true);
    expect(await retirement(r)).toMatchObject([{ state: "archived" }]);
    expect(await routing(fork.id)).toEqual({ workspace_id: r.id, upstream_repo_id: null, upstream_installation_id: null });
    // Archived for good long before the room's 7 days end: not deleted until they do.
    await rowsOf(r.id, "UPDATE copy_retirement SET archived_at = archived_at - ?", 2 * WEEK);
    await alarmPass(stub(r.id));
    expect(retireCalls(await seen(upstream.id))).toEqual(["archive"]);
    // The room's 7 days end: its repository's rows are erased, and the copy deleted.
    const [{ deleted_at }] = await rowsOf(r.id, "SELECT deleted_at FROM room_deletion");
    await inRoom(r.id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deleted_at + WEEK);
    });
    await alarmPass(stub(r.id));
    for (const table of ["repo_request", "repo_request_attempt", "repo_request_source", "repo_link", "repo_link_source", "upstream_check"]) {
      expect(await rowsOf(r.id, `SELECT * FROM ${table}`), table).toEqual([]);
    }
    expect((await forkOf(upstream.id)).deleted).toBe(true);
    expect(retireCalls(await seen(upstream.id))).toEqual(["archive", "delete"]);
    expect(await retirement(r)).toMatchObject([{ copy_id: fork.id, cause: "room_deleted", state: "deleted", ended: 1 }]);
    // The person's repository and their pull requests are theirs: nothing was written or closed there.
    expect(upstreamWrites(await seen(upstream.id))).toEqual([]);
  });

  it("never deletes after the erasure when the retirement's own record doesn't name the copy, and leaves it for an operator", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await remove(r);
    await alarmPass(stub(r.id));
    await rowsOf(r.id, "UPDATE copy_retirement SET created_repo_id = NULL");
    const [{ deleted_at }] = await rowsOf(r.id, "SELECT deleted_at FROM room_deletion");
    await inRoom(r.id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deleted_at + WEEK);
    });
    await alarmPass(stub(r.id));
    // Erased, and the request's row with it: nothing else names the copy, so nothing is deleted.
    expect(await rowsOf(r.id, "SELECT * FROM repo_request_source")).toEqual([]);
    expect(retireCalls(await seen(upstream.id))).toEqual(["archive"]);
    expect((await forkOf(upstream.id)).deleted).toBe(false);
    expect(await retirement(r)).toMatchObject([{ copy_id: fork.id, state: "needs_operator", ended: 1 }]);
  });

  it("archives the copy of a link an operator's takedown suspended, and keeps the takedown on restore", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await rowsOf(r.id, "UPDATE repo_link SET status = 'suspended', status_reason = 'operator_takedown'");
    await remove(r);
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "operator_takedown" });
    expect(await retirement(r)).toMatchObject([{ copy_id: fork.id, cause: "room_deleted", state: "archiving" }]);
    await alarmPass(stub(r.id));
    expect((await forkOf(upstream.id)).archived).toBe(true);
    const restored = await stub(r.id).fetch("https://do/internal/operator-room-restore", { method: "POST", body: JSON.stringify({ operator: OPERATOR, key: `ec-restore-${crypto.randomUUID()}` }) });
    expect(restored.status).toBe(200);
    await alarmPass(stub(r.id));
    // The takedown stands, and its copy stays archived for the operator.
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "operator_takedown" });
    expect(retireCalls(await seen(upstream.id))).toEqual(["archive"]);
  });

  it("makes a retirement that was unarchiving the room's, and never unarchives a deleted room's copy or readies its link", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await upstreamIs(upstream, { access: 404 });
    await readDue(r);
    await alarmPass(stub(r.id));
    // Access comes back, and the unarchive is under way when the room is deleted.
    await upstreamIs(upstream, { access: 0, script: { archive: 500 } });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toMatchObject([{ state: "unarchiving" }]);
    await upstreamIs(upstream, { script: { archive: 200 } });
    await remove(r);
    expect(await retirement(r)).toMatchObject([{ copy_id: fork.id, cause: "room_deleted", state: "archiving" }]);
    await alarmPass(stub(r.id));
    expect((await forkOf(upstream.id)).archived).toBe(true);
    expect(await retirement(r)).toMatchObject([{ state: "archived" }]);
    // Even a row that says unarchiving is never unarchived while the room is deleted, and the link is never ready.
    const unarchives = retireCalls(await seen(upstream.id)).filter((c) => c === "unarchive").length;
    await rowsOf(r.id, "UPDATE copy_retirement SET state = 'unarchiving', next_at = NULL");
    await alarmPass(stub(r.id));
    expect(retireCalls(await seen(upstream.id)).filter((c) => c === "unarchive").length).toBe(unarchives);
    expect((await forkOf(upstream.id)).archived).toBe(true);
    expect(await link(r)).toMatchObject({ status: "suspended" });
  });

  it("leaves a restored room's copy for an operator when its unarchive keeps failing, rather than archived for ever", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await remove(r);
    await alarmPass(stub(r.id));
    await upstreamIs(upstream, { script: { archive: 500 } });
    const restored = await stub(r.id).fetch("https://do/internal/operator-room-restore", { method: "POST", body: JSON.stringify({ operator: OPERATOR, key: `ec-restore-${crypto.randomUUID()}` }) });
    expect(restored.status).toBe(200);
    await alarmPass(stub(r.id));
    expect(await rowsOf(r.id, "SELECT state, archive_attempts FROM copy_retirement")).toEqual([{ state: "unarchiving", archive_attempts: 1 }]);
    await rowsOf(r.id, "UPDATE copy_retirement SET archive_attempts = 11, next_at = NULL");
    await alarmPass(stub(r.id));
    expect(await retirement(r)).toMatchObject([{ copy_id: fork.id, cause: "room_deleted", state: "needs_operator", ended: 1 }]);
    expect(await link(r)).toMatchObject({ status: "suspended", status_reason: "room_deleted" });
    const calls = retireCalls(await seen(upstream.id)).length;
    await alarmPass(stub(r.id));
    expect(retireCalls(await seen(upstream.id)).length).toBe(calls);
  });

  it("brings the copy back with the room: unarchived, read back, ready and routed again", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await alarmPass(stub(r.id));
    await remove(r);
    await alarmPass(stub(r.id));
    expect((await forkOf(upstream.id)).archived).toBe(true);
    const restored = await stub(r.id).fetch("https://do/internal/operator-room-restore", { method: "POST", body: JSON.stringify({ operator: OPERATOR, key: `ec-restore-${crypto.randomUUID()}` }) });
    expect(restored.status).toBe(200);
    expect(await retirement(r)).toMatchObject([{ state: "unarchiving" }]);
    await alarmPass(stub(r.id));
    expect((await forkOf(upstream.id)).archived).toBe(false);
    expect(await link(r)).toMatchObject({ status: "ready", status_reason: null });
    expect(await retirement(r)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await routing(fork.id)).toEqual({ workspace_id: r.id, upstream_repo_id: upstream.id, upstream_installation_id: upstream.installation });
    expect(retireCalls(await seen(upstream.id))).toEqual(["archive", "unarchive"]);
  });
});
