import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, clearAlarm, manualAlarms, runAlarm } from "./alarm.ts";
import { fakeIds } from "./fake-ids.ts";

// Issue 741, slice E7: "Send to GitHub". In a room whose link is a working copy of the person's own repository,
// `merge_task` keeps its rules and its job sends rather than merges: the merge App makes `podster/pr/<task_id>` on the copy
// at the reviewed commit, the upstream App opens a pull request from it on the person's repository, and Podster reads it
// back as merged, closed or open. Every GitHub call lands on test/fake-github-upstream.ts (the copy, the person's
// repository) and test/fake-github.ts (the copy's own pull request, read by the agent-token App), so nothing reaches GitHub.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; linker?: string };
const IDS = fakeIds("existing-repo-send");
const HOUR = 60 * 60 * 1000;
const HEAD = "a1".repeat(20);
const BASE = "b2".repeat(20);
const OTHER = "c3".repeat(20);

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const facts = isAgent ? { gen: 1, ...(who.linker ? { linker: { person: who.linker, since: 1 } } : {}) } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] };
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...facts, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, options: { claims?: object } = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who, options.claims), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `en-key-${++counter}`;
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
type Seen = { calls: { method: string; path: string; body: any; who: string }[]; forks: any[]; pulls: any[]; live: string[] };
const seen = (upstream: number) => control(`/state?upstream=${upstream}`) as Promise<Seen>;
/** The calls that write anything on the person's repository: only ever the one pull request. */
const upstreamWrites = (s: Seen) => s.calls.filter((c) => c.who === "upstream" && c.method !== "GET" && !c.path.startsWith("/app/"));
const version = async (r: Room) => (await must(r.owner, "GET", `/v1/workspaces/${r.id}`)).policy_version as number;
const events = (r: Room) => rowsOf(r.id, "SELECT type, actor_id, subject_id, task_id, reason FROM event WHERE type LIKE 'merge.%' OR type LIKE 'upstream_pr.%' ORDER BY seq");

/** One pass of the room's alarm, the merge job's due now and its hold taken off, with no runtime alarm in between. */
const pass = (r: Room) =>
  runInDurableObject(stub(r.id), async (instance: any, state: any) => {
    const sql = state.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS test_merge_dies (at TEXT)");
    sql.exec("DELETE FROM test_merge_dies WHERE at = 'start'");
    sql.exec("UPDATE task_change SET merge_next_at = 0 WHERE merge_state IN ('requested', 'outcome_unknown')");
    await clearAlarm(state);
    await runAlarm(instance, state);
  });
const hold = (r: Room) => rowsOf(r.id, "CREATE TABLE IF NOT EXISTS test_merge_dies (at TEXT)").then(() => rowsOf(r.id, "INSERT INTO test_merge_dies (at) VALUES ('start')"));
const dies = (r: Room, at: string | null) =>
  inRoom(r.id, (sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_merge_dies (at TEXT)");
    sql.exec("DELETE FROM test_merge_dies WHERE at <> 'start'");
    if (at) sql.exec("INSERT INTO test_merge_dies (at) VALUES (?)", at);
  });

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
/**
 * A room with managed repositories on, existing repositories on unless asked otherwise, the provisioning App as the fork
 * App; an agent linked by a person who isn't in the room, and a person who holds no agent and will hold the merge grant.
 */
async function room(options: { existing?: boolean; mergeWhenApproved?: boolean } = {}) {
  const org = `org_en_${++orgs}_${crypto.randomUUID().slice(0, 8)}`;
  const owner: Who = { id: `per_en_owner_${orgs}_${crypto.randomUUID().slice(0, 6)}`, kind: "person", org, adminOrgs: [org] };
  const merger: Who = { id: `per_en_merger_${orgs}_${crypto.randomUUID().slice(0, 6)}`, kind: "person", org };
  const agent: Who = { id: `agt_en_${orgs}_${crypto.randomUUID().slice(0, 6)}`, org, linker: `per_en_linker_${orgs}` };
  const registered = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(owner) }, body: JSON.stringify({ org_id: org, name: agent.id }) });
  if (registered.status !== 200) throw new Error(`register ${agent.id}: ${registered.status}`);
  const id: string = (await must(owner, "POST", "/v1/workspaces", { name: "Engineering" })).id;
  made.push(id);
  await manualAlarms(stub(id));
  await inRoom(id, (sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_managed_repositories_on (x INTEGER)");
    if (options.existing !== false) sql.exec("CREATE TABLE IF NOT EXISTS test_existing_repositories_on (x INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS test_fork_app (name TEXT)");
    sql.exec("INSERT INTO test_fork_app VALUES ('provisioning')");
    // "Merge when approved" is on by default on a working copy (2026-12-03), and the owner approves here. These tests send
    // by hand, so it's off, as its owner may set it; the one test of sending on approval turns it back on.
    if (!options.mergeWhenApproved) sql.exec("INSERT INTO merge_approval_setting (singleton, merge_when_approved, changed_by, changed_at) VALUES (1, 0, ?, 1)", owner.id);
  });
  const r = { id, org, owner, merger, agent };
  await must(owner, "POST", `/v1/workspaces/${id}/members`, { principal_id: agent.id, kind: "agent", org_id: org, role: "member", policy_version: await version(r) });
  await must(owner, "POST", `/v1/workspaces/${id}/members`, { principal_id: merger.id, kind: "person", org_id: org, role: "member", policy_version: await version(r) }, { claims: { target_member: { person: merger.id, orgs: { [org]: 1 } } } });
  await known(org, id);
  return r;
}
type Room = Awaited<ReturnType<typeof room>>;

/** A public upstream of the test's own, linked through the E5 job, and the copy it made. */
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
  // The copy's own pull request 7, which the agent opened from its task branch, as the agent-token App reads it.
  await fetch("https://github-fake.example.com/agent-repo", { method: "POST", body: JSON.stringify({ id: fork.id, pulls: { 7: { head_sha: HEAD, base_sha: BASE } } }) });
  return { upstream, fork };
}

/** A linked task the agent submitted at `HEAD` on the copy's pull request 7, approved by the owner, and a merge grant for the merger. */
async function approved(r: Room, title = "Code") {
  const task = await must(r.owner, "POST", `/v1/workspaces/${r.id}/tasks`, { title, instructions: "Change the code", assignee: r.agent.id });
  const accepted = await must(r.agent, "POST", `/v1/workspaces/${r.id}/tasks/${task.id}/accept`, { version: task.version });
  await must(r.agent, "POST", `/v1/workspaces/${r.id}/tasks/${task.id}/submit`, { version: accepted.version, note: "Done", commit_sha: HEAD, pr_number: 7 });
  await must(r.owner, "POST", `/v1/workspaces/${r.id}/tasks/${task.id}/verify`, { submission_no: 1, commit_sha: HEAD });
  const grant = (await must(r.owner, "POST", `/v1/workspaces/${r.id}/repository/grants`, { policy_version: await version(r), principal_id: r.merger.id, action: "merge" })).id as string;
  // The accept's sync and the reads for the submission and the approval are done before the send.
  await alarmPass(stub(r.id));
  await hold(r);
  return { task: task.id as string, grant };
}
const send = (r: Room, task: string) => api(r.merger, "POST", `/v1/workspaces/${r.id}/tasks/${task}/merge`, { submission_no: 1, commit_sha: HEAD });
const change = async (r: Room, task: string) => (await rowsOf(r.id, "SELECT merge_state, merge_reason FROM task_change WHERE task_id = ?", task))[0];
const sent = (r: Room) => rowsOf(r.id, "SELECT task_id, submission_no, pr_number, commit_sha, state, opened_at, observed_at FROM upstream_pr");
const repository = (r: Room) => must(r.owner, "GET", `/v1/workspaces/${r.id}/repository`);
/** Makes an open pull request's hourly read due now, as an hour passing would. */
const readDue = (r: Room) => rowsOf(r.id, "UPDATE upstream_pr SET observed_at = observed_at - ?, opened_at = opened_at - ?", HOUR + 1, HOUR + 1).then(() => rowsOf(r.id, "DELETE FROM repo_read WHERE caller = 'upstream_pr'"));
const readCalls = async (upstream: number) => (await seen(upstream)).calls.filter((c) => c.who === "upstream" && /^\/repositories\/:upstream\/pulls\/\d+$/.test(c.path));

describe("sending a reviewed commit to the person's repository", () => {
  it("makes the branch at the reviewed commit, opens one pull request with the upstream App, and records it", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    const { task } = await approved(r);
    const asked = await send(r, task);
    expect(asked.status, asked.text).toBe(200);
    expect(asked.body).toMatchObject({ task_id: task, merge_state: "requested", commit_sha: HEAD });
    const before = (await seen(upstream.id)).calls.length;
    await pass(r);

    const state = await seen(upstream.id);
    const calls = state.calls.slice(before);
    // The merge App, narrowed to the copy and to Contents write, read the branch and made it at the reviewed commit.
    const branch = `podster/pr/${task}`;
    expect(calls.filter((c) => c.who === "send")).toEqual([
      // The ref's name goes as one percent-encoded part of the path.
      { method: "GET", path: `/repositories/:fork/git/ref/${encodeURIComponent(`heads/${branch}`)}`, body: null, who: "send" },
      { method: "POST", path: "/repositories/:fork/git/refs", body: { ref: `refs/heads/${branch}`, sha: HEAD }, who: "send" },
    ]);
    expect(calls.filter((c) => c.who === "sync" && c.path.startsWith("/app/")).map((c) => c.body)).toEqual([
      { repository_ids: [fork.id], permissions: { contents: "write", metadata: "read" } },
    ]);
    expect(state.forks[0].refs).toEqual({ [branch]: HEAD });
    // The upstream App, narrowed to the person's repository and to Pull requests write, read it, listed by head, and
    // opened one pull request, from the copy's branch into the default branch, that the person's maintainers can't edit.
    const mints = calls.filter((c) => c.who === "upstream" && c.path.startsWith("/app/"));
    expect(mints.map((c) => c.body)).toEqual([{ repository_ids: [upstream.id], permissions: { metadata: "read", pull_requests: "write" } }]);
    expect(upstreamWrites({ ...state, calls })).toEqual([
      { method: "POST", path: "/repositories/:upstream/pulls", who: "upstream", body: { title: "Code", body: expect.any(String), head: `podster-test-org:${branch}`, base: "main", maintainer_can_modify: false } },
    ]);
    expect(state.pulls).toHaveLength(1);
    const [pull] = state.pulls;
    expect(pull).toMatchObject({ head: { sha: HEAD, repo: { id: fork.id } }, base: { ref: "main" }, maintainer_can_modify: false, state: "open" });
    expect(pull.body).toContain("Sent from Podster");
    // Nothing was merged, on the copy or anywhere, and no token is left.
    expect(state.calls.some((c) => /\/merge$|\/merges$/.test(c.path) || c.body?.force === true)).toBe(false);
    expect(state.live).toEqual([]);
    expect((await (await fetch(`https://github-fake.example.com/merge-calls?repo=${fork.id}`)).json() as any).calls.filter((c: any) => c.method === "PUT")).toEqual([]);

    // Recorded: the pull request, the merge as sent, and `upstream_pr.opened` after `merge.requested`.
    const rows = await sent(r);
    expect(rows).toEqual([{ task_id: task, submission_no: 1, pr_number: pull.number, commit_sha: HEAD, state: "open", opened_at: expect.any(Number), observed_at: rows[0].opened_at }]);
    expect(await change(r, task)).toEqual({ merge_state: "sent", merge_reason: null });
    expect((await events(r)).map((e) => [e.type, e.task_id])).toEqual([["merge.requested", task], ["upstream_pr.opened", task]]);
    expect((await repository(r)).upstream_pull_requests).toEqual(rows);

    // Final for the task: another pass does nothing, and another send is refused.
    await pass(r);
    expect((await seen(upstream.id)).pulls).toHaveLength(1);
    const again = await send(r, task);
    expect([again.status, again.code]).toEqual([409, "already_sent_upstream"]);
  });

  it("sends on the owner's approval when Merge when approved is on, its default here, with no grant (2026-12-03)", async () => {
    const r = await room({ mergeWhenApproved: true });
    await linked(r);
    expect((await must(r.owner, "GET", `/v1/workspaces/${r.id}`)).merge_when_approved).toBe(true);
    const task = await must(r.owner, "POST", `/v1/workspaces/${r.id}/tasks`, { title: "Code", instructions: "Change the code", assignee: r.agent.id });
    const accepted = await must(r.agent, "POST", `/v1/workspaces/${r.id}/tasks/${task.id}/accept`, { version: task.version });
    await must(r.agent, "POST", `/v1/workspaces/${r.id}/tasks/${task.id}/submit`, { version: accepted.version, note: "Done", commit_sha: HEAD, pr_number: 7 });
    await alarmPass(stub(r.id));
    await hold(r);
    // The owner holds no merge grant: owning the room is enough, and the approval asks for the send in its own command.
    await must(r.owner, "POST", `/v1/workspaces/${r.id}/tasks/${task.id}/verify`, { submission_no: 1, commit_sha: HEAD });
    expect(await change(r, task.id)).toEqual({ merge_state: "requested", merge_reason: null });
    await pass(r);
    expect(await change(r, task.id)).toEqual({ merge_state: "sent", merge_reason: null });
    expect((await events(r)).map((e) => [e.type, e.task_id])).toEqual([["merge.requested", task.id], ["upstream_pr.opened", task.id]]);
  });

  it("makes every @ and # in the task's title inert, and caps it", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    const { task } = await approved(r, `Fix @alice's bug for @org/team, closes #12 and GH-7, see https://github.com/acme/app/issues/3 and HTTPS://GitHub.com/acme/app/pull/4 ${"x".repeat(300)}`);
    expect((await send(r, task)).status).toBe(200);
    await pass(r);
    const [pull] = (await seen(upstream.id)).pulls;
    expect(pull.title).not.toMatch(/[@#]/);
    expect(pull.title).not.toMatch(/gh-7/i);
    // A GitHub issue or pull request URL would cross-reference that issue: it isn't one GitHub links any more.
    expect(pull.title).not.toMatch(/github\.com/i);
    expect(pull.title).toContain("github\uFF0Ecom/acme/app/issues/3");
    expect(pull.title).toContain("＠alice");
    expect(pull.title).toContain("＃12");
    expect([...pull.title].length).toBeLessThanOrEqual(120);
    expect(pull.body).not.toMatch(/[@#]/);
  });

  it("ends commit_changed when the branch is already at another commit, and moves nothing", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    const { task } = await approved(r);
    await control("/ref", { fork: fork.id, branch: `podster/pr/${task}`, sha: OTHER });
    expect((await send(r, task)).status).toBe(200);
    await pass(r);
    expect(await change(r, task)).toEqual({ merge_state: "failed", merge_reason: "commit_changed" });
    const state = await seen(upstream.id);
    expect(state.forks[0].refs).toEqual({ [`podster/pr/${task}`]: OTHER });
    expect(state.calls.filter((c) => c.who === "send").map((c) => c.method)).toEqual(["GET"]);
    expect(state.pulls).toEqual([]);
    expect(upstreamWrites(state)).toEqual([]);
    expect(await sent(r)).toEqual([]);
    expect((await events(r)).map((e) => [e.type, e.reason])).toEqual([["merge.requested", null], ["merge.failed", "commit_changed"]]);
    // The way on is a follow-up task, never another send of this one.
    const again = await send(r, task);
    expect([again.status, again.code]).toEqual([409, "commit_changed"]);
  });

  it("rechecks authority before sending: a grant revoked after the branch was made opens nothing", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    const { task, grant } = await approved(r);
    expect((await send(r, task)).status).toBe(200);
    // The first pass dies after it made the branch.
    await dies(r, "after_send_branch");
    await pass(r);
    expect((await seen(upstream.id)).forks[0].refs).toEqual({ [`podster/pr/${task}`]: HEAD });
    expect(await change(r, task)).toEqual({ merge_state: "requested", merge_reason: null });
    await dies(r, null);
    await must(r.owner, "DELETE", `/v1/workspaces/${r.id}/repository/grants/${grant}`, { policy_version: await version(r) });
    await pass(r);
    expect(await change(r, task)).toEqual({ merge_state: "failed", merge_reason: "grant_required" });
    const state = await seen(upstream.id);
    expect(state.pulls).toEqual([]);
    expect(upstreamWrites(state)).toEqual([]);
    expect(state.calls.some((c) => c.who === "upstream" && c.path.startsWith("/app/") && c.body?.permissions?.pull_requests)).toBe(false);
    expect(await sent(r)).toEqual([]);
  });

  it("finds a pull request an earlier pass opened, by its head, and never opens a second", async () => {
    const r = await room();
    const { upstream } = await linked(r, { open: "lost" });
    const { task } = await approved(r);
    expect((await send(r, task)).status).toBe(200);
    // GitHub made it, and the answer was lost: nothing is recorded yet.
    await pass(r);
    expect(await change(r, task)).toEqual({ merge_state: "requested", merge_reason: null });
    expect((await seen(upstream.id)).pulls).toHaveLength(1);
    await pass(r);
    const state = await seen(upstream.id);
    expect(state.pulls).toHaveLength(1);
    expect(upstreamWrites(state)).toHaveLength(1);
    expect((await sent(r)).map((row) => row.pr_number)).toEqual([state.pulls[0].number]);
    expect(await change(r, task)).toEqual({ merge_state: "sent", merge_reason: null });
  });

  it("never adopts a pull request from the send's head that someone else opened, and opens none beside it", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    const { task } = await approved(r);
    const branch = `podster/pr/${task}`;
    // The branch is public on the copy, so anyone may open a pull request from it on the public upstream first.
    await control("/ref", { fork: fork.id, branch, sha: HEAD });
    await control("/foreign-pull", { upstream: upstream.id, head: `podster-test-org:${branch}`, ref: branch, sha: HEAD, login: "mallory", type: "User" });
    expect((await send(r, task)).status).toBe(200);
    await pass(r);
    expect(await change(r, task)).toEqual({ merge_state: "failed", merge_reason: "upstream_pr_conflict" });
    expect((await events(r)).map((e) => [e.type, e.reason])).toEqual([["merge.requested", null], ["merge.failed", "upstream_pr_conflict"]]);
    const state = await seen(upstream.id);
    expect(state.pulls).toHaveLength(1);
    expect(upstreamWrites(state)).toEqual([]);
    expect(await sent(r)).toEqual([]);
  });

  it("never adopts one from the same head at the same commit whose own branch isn't the send's", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    const { task } = await approved(r);
    const branch = `podster/pr/${task}`;
    await control("/ref", { fork: fork.id, branch, sha: HEAD });
    // Listed under the send's head, by the App's own bot even, but naming another branch at the reviewed commit.
    await control("/foreign-pull", { upstream: upstream.id, head: `podster-test-org:${branch}`, ref: "podster/pr/tsk_someone_else", sha: HEAD, login: "podster-test-upstream[bot]", type: "Bot" });
    expect((await send(r, task)).status).toBe(200);
    await pass(r);
    expect(await change(r, task)).toEqual({ merge_state: "failed", merge_reason: "upstream_pr_conflict" });
    const state = await seen(upstream.id);
    expect(state.pulls).toHaveLength(1);
    expect(upstreamWrites(state)).toEqual([]);
    expect(await sent(r)).toEqual([]);
  });

  it("ends upstream_archived when the person's repository is archived, and writes nothing there", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    const { task } = await approved(r);
    await control("/upstream", { id: upstream.id, installation: upstream.installation, archived: true });
    expect((await send(r, task)).status).toBe(200);
    await pass(r);
    expect(await change(r, task)).toEqual({ merge_state: "failed", merge_reason: "upstream_archived" });
    expect(upstreamWrites(await seen(upstream.id))).toEqual([]);
    // And the link degrades with it (slice E8), so nothing more is sent until a read finds it unarchived.
    expect(await rowsOf(r.id, "SELECT status, status_reason FROM repo_link")).toEqual([{ status: "degraded", status_reason: "upstream_archived" }]);
  });

  it("ends upstream_access_lost when the installation no longer reaches the person's repository, and suspends the link", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    const { task } = await approved(r);
    await control("/upstream", { id: upstream.id, installation: upstream.installation, access: 404 });
    expect((await send(r, task)).status).toBe(200);
    await pass(r);
    expect(await change(r, task)).toEqual({ merge_state: "failed", merge_reason: "upstream_access_lost" });
    // Suspended, and the copy archived (slice E8); nothing was written to the person's repository.
    expect(await rowsOf(r.id, "SELECT status, status_reason FROM repo_link")).toEqual([{ status: "suspended", status_reason: "upstream_access_lost" }]);
    expect(await rowsOf(r.id, "SELECT cause, state FROM copy_retirement")).toEqual([{ cause: "upstream_access_lost", state: "archived" }]);
    expect(upstreamWrites(await seen(upstream.id))).toEqual([]);
  });

  it("ends upstream_gone when the person's repository is gone, and counts it as a first look only", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    const { task } = await approved(r);
    await control("/upstream", { id: upstream.id, installation: upstream.installation, gone: true });
    expect((await send(r, task)).status).toBe(200);
    await pass(r);
    expect(await change(r, task)).toEqual({ merge_state: "failed", merge_reason: "upstream_gone" });
    // Gone takes two looks a minute apart (slice E8): the send's is the first, and the link stays as it was.
    expect(await rowsOf(r.id, "SELECT status FROM repo_link")).toEqual([{ status: "ready" }]);
    expect(await rowsOf(r.id, "SELECT gone_seen_at IS NOT NULL AS seen FROM upstream_check")).toEqual([{ seen: 1 }]);
  });

  it("ends existing_repositories_off with the switch off, and neither sends nor merges", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    const { task } = await approved(r);
    expect((await send(r, task)).status).toBe(200);
    await rowsOf(r.id, "DROP TABLE test_existing_repositories_on");
    await pass(r);
    expect(await change(r, task)).toEqual({ merge_state: "failed", merge_reason: "existing_repositories_off" });
    const state = await seen(upstream.id);
    expect(state.calls.filter((c) => c.who === "send")).toEqual([]);
    expect(upstreamWrites(state)).toEqual([]);
    expect((await (await fetch(`https://github-fake.example.com/merge-calls?repo=${fork.id}`)).json() as any).calls).toEqual([]);
  });
});

describe("observing a sent pull request", () => {
  async function sentRoom() {
    const r = await room();
    const linkedTo = await linked(r);
    const { task } = await approved(r);
    expect((await send(r, task)).status).toBe(200);
    await pass(r);
    const [row] = await sent(r);
    expect(row.state).toBe("open");
    return { r, task, ...linkedTo, number: row.pr_number as number };
  }

  it("reads an open one again after an hour, with a token that can only read pull requests, and records the time", async () => {
    const { r, upstream } = await sentRoom();
    // Not due yet.
    await alarmPass(stub(r.id));
    expect(await readCalls(upstream.id)).toEqual([]);
    await readDue(r);
    const [before] = await sent(r);
    await alarmPass(stub(r.id));
    expect(await readCalls(upstream.id)).toHaveLength(1);
    const mints = (await seen(upstream.id)).calls.filter((c) => c.who === "upstream" && c.path.startsWith("/app/"));
    expect(mints.at(-1)?.body.permissions).toEqual({ metadata: "read", pull_requests: "read" });
    const [after] = await sent(r);
    expect(after.state).toBe("open");
    expect(after.observed_at).toBeGreaterThan(before.observed_at);
    expect(await rowsOf(r.id, "SELECT kind, caller FROM repo_read WHERE caller = 'upstream_pr'")).toEqual([{ kind: "job", caller: "upstream_pr" }]);
    expect((await seen(upstream.id)).live).toEqual([]);
  });

  it("records merged when the person merges it on GitHub, and reads it no more", async () => {
    const { r, upstream, number, task } = await sentRoom();
    await control("/pull-state", { upstream: upstream.id, number, state: "merged" });
    await readDue(r);
    await alarmPass(stub(r.id));
    const [row] = await sent(r);
    expect(row.state).toBe("merged");
    expect((await events(r)).map((e) => [e.type, e.task_id])).toEqual([["merge.requested", task], ["upstream_pr.opened", task], ["upstream_pr.merged", task]]);
    expect((await repository(r)).upstream_pull_requests).toEqual([row]);
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await readCalls(upstream.id)).toHaveLength(1);
  });

  it("records closed, which is final: a reopened pull request isn't followed, and the task can't be sent again", async () => {
    const { r, upstream, number, task } = await sentRoom();
    await control("/pull-state", { upstream: upstream.id, number, state: "closed" });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect((await sent(r))[0].state).toBe("closed");
    expect((await events(r)).map((e) => e.type)).toEqual(["merge.requested", "upstream_pr.opened", "upstream_pr.closed"]);
    // Reopened on GitHub: Podster doesn't read it again, and its record stays closed.
    await control("/pull-state", { upstream: upstream.id, number, state: "open" });
    await readDue(r);
    await alarmPass(stub(r.id));
    expect(await readCalls(upstream.id)).toHaveLength(1);
    expect((await sent(r))[0].state).toBe("closed");
    const again = await send(r, task);
    expect([again.status, again.code]).toEqual([409, "already_sent_upstream"]);
  });
});

describe("a managed repository", () => {
  it("still merges as before with existing repositories on: no branch, no pull request upstream, no record", async () => {
    const r = await room();
    const repo = IDS.next();
    await fetch("https://github-fake.example.com/agent-repo", { method: "POST", body: JSON.stringify({ id: repo, pulls: { 7: { head_sha: HEAD, base_sha: BASE } } }) });
    await fetch("https://github-fake.example.com/ready-repo", { method: "POST", body: JSON.stringify({ id: repo }) });
    await inRoom(r.id, (sql) => {
      sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_en_managed', 'rr_en_managed', 'github', ?, 4242, 'podster-test-org/engineering', 'public', 'main', 'ready', ?, 1000, 2000, 2000)", repo, r.owner.id);
    });
    const { task } = await approved(r);
    expect((await send(r, task)).status).toBe(200);
    await pass(r);
    const github = (await (await fetch(`https://github-fake.example.com/merge-calls?repo=${repo}`)).json()) as any;
    expect(github.calls.filter((c: any) => c.method === "PUT")).toHaveLength(1);
    expect(await change(r, task)).toEqual({ merge_state: "succeeded", merge_reason: null });
    expect((await events(r)).map((e) => e.type)).toEqual(["merge.requested", "merge.succeeded"]);
    expect(await sent(r)).toEqual([]);
    expect((await repository(r)).upstream_pull_requests).toEqual([]);
  });
});
