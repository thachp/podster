import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";
import { fakeIds } from "./fake-ids.ts";

// Issue 741, slice E6: keeping a working copy up to date with the person's own repository. `accept_task` on a linked task
// queues a sync and records the task's base; a ready link is also synced once a day. The merge App calls `merge-upstream`
// on the copy with a token narrowed to it and to Contents write, and never force-updates: a copy that has diverged
// degrades the link `sync_diverged`, and a fast-forward GitHub refused (E10's finding on staging, 2026-12-02: a copy's review
// ruleset refused the merge App) degrades it `sync_refused`. Every GitHub call lands on test/fake-github-upstream.ts, so
// nothing reaches GitHub.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[] };
const IDS = fakeIds("existing-repo-sync");
const DAY = 24 * 60 * 60 * 1000;
/** A copy's rulesets as setup makes them: the update ruleset, `podster/pr/*`'s, and F-6's three (ruling 130). */
const COPY_RULESETS = ["podster-update", "podster-pr", "podster-branches", "podster-tasks", "podster-tags"];
const HOUR = 60 * 60 * 1000;
// Listed in the test configuration's OPERATORS.
const OPERATOR: Who = { id: "per_operator_one", kind: "person", org: "org_operators" };
const FORKED = "ab".repeat(20);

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
  if (method !== "GET") headers["idempotency-key"] = `es-key-${++counter}`;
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
const rowsOf = (id: string, table: string) => inRoom(id, (sql) => sql.exec(`SELECT * FROM ${table}`).toArray());
const control = async (path: string, body?: unknown) => (await fetch(`https://github-upstream-fake.example.com${path}`, { method: "POST", body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
type Seen = { calls: { method: string; path: string; body: any; who: string }[]; forks: any[]; live: string[] };
const seen = (upstream: number) => control(`/state?upstream=${upstream}`) as Promise<Seen>;
const syncCalls = async (upstream: number) => (await seen(upstream)).calls.filter((c) => c.who === "sync");

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});
const made: string[] = [];
afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

/** Has the room's own passes write its listing, so the API knows the organization has a room, as the caps need. */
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
  const org = `org_es_${++orgs}_${crypto.randomUUID().slice(0, 8)}`;
  const owner: Who = { id: `per_es_owner_${orgs}_${crypto.randomUUID().slice(0, 6)}`, kind: "person", org, adminOrgs: [org] };
  const agent: Who = { id: `agt_es_${orgs}_${crypto.randomUUID().slice(0, 6)}`, org };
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
    const [request] = await rowsOf(r.id, "repo_request");
    if (request?.state !== "pending") break;
    await inRoom(r.id, (sql) => sql.exec("UPDATE repo_request SET job_not_before = NULL"));
  }
  const [link] = await rowsOf(r.id, "repo_link");
  if (link?.status !== "ready") throw new Error("the copy wasn't linked");
  const fork = (await seen(upstream.id)).forks[0];
  return { upstream, fork, link };
}

/** A task assigned to the room's agent, made while the link is ready, so it is linked; accepted unless asked not to. */
async function task(r: Room, accept = true) {
  const made = await must(r.owner, "POST", `/v1/workspaces/${r.id}/tasks`, { title: "Code", instructions: "Change the code", assignee: r.agent.id });
  const [row] = await inRoom(r.id, (sql) => sql.exec("SELECT has_linked_repository FROM task WHERE id = ?", made.id).toArray());
  expect(row.has_linked_repository).toBe(1);
  if (accept) await must(r.agent, "POST", `/v1/workspaces/${r.id}/tasks/${made.id}/accept`, { version: made.version });
  return made.id as string;
}
const sourceRow = async (r: Room) => (await rowsOf(r.id, "repo_link_source"))[0];
const bases = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT task_id, base_sha FROM task_base ORDER BY task_id").toArray());
const repository = async (r: Room) => (await must(r.owner, "GET", `/v1/workspaces/${r.id}/repository`)).repository;
/** Every call that could move or rewrite a branch, by any App, on this upstream's network, but `merge-upstream` itself. */
const forced = (s: Seen) => s.calls.filter((c) => /\/git\/|\/branches\/[^/]+\/rename|\/merges$/.test(c.path) || (c.method !== "GET" && /\/branches\//.test(c.path)) || c.body?.force === true);

describe("syncing a working copy", () => {
  it("records the fork's head as the first sync, then syncs at accept and records the task's base", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    // The fork counts as the first sync, and the room's read says when it was.
    const first = await sourceRow(r);
    expect(first).toMatchObject({ last_synced_sha: FORKED, synced_at: expect.any(Number) });
    expect((await repository(r)).synced_at).toBe(first.synced_at);
    // Nothing is due yet: no task, and the daily sync is a day off.
    await alarmPass(stub(r.id));
    expect(await syncCalls(upstream.id)).toEqual([]);

    // A commit lands upstream; then a linked task is accepted. Its base is owed until the alarm after the command.
    const pushed = "12".repeat(20);
    await control("/push", { upstream: upstream.id, sha: pushed });
    const id = await task(r);
    expect(await bases(r)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await bases(r)).toEqual([{ task_id: id, base_sha: pushed }]);
    const after = await sourceRow(r);
    expect(after.last_synced_sha).toBe(pushed);
    expect(after.synced_at).toBeGreaterThanOrEqual(first.synced_at);
    expect((await repository(r)).synced_at).toBe(after.synced_at);
    // The merge App, narrowed to the copy and to Contents write, fast-forwarded it and read its head; its token is gone.
    expect(await syncCalls(upstream.id)).toEqual([
      { method: "POST", path: "/app/installations/:id/access_tokens", body: { repository_ids: [fork.id], permissions: { contents: "write", metadata: "read" } }, who: "sync" },
      { method: "POST", path: "/repositories/:fork/merge-upstream", body: { branch: "main" }, who: "sync" },
      { method: "GET", path: "/repositories/:fork/branches/main", body: null, who: "sync" },
    ]);
    const state = await seen(upstream.id);
    expect(state.forks[0].head).toBe(pushed);
    expect(state.live).toEqual([]);
    expect(forced(state)).toEqual([]);
    // Counted against the repository's hourly read cap, under its own caller.
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT kind, caller FROM repo_read WHERE caller = 'sync'").toArray())).toEqual([{ kind: "job", caller: "sync" }]);
    // One base a task: another pass syncs nothing more and leaves it as it is.
    await alarmPass(stub(r.id));
    expect(await syncCalls(upstream.id)).toHaveLength(3);
    expect(await bases(r)).toEqual([{ task_id: id, base_sha: pushed }]);
    // A task not yet accepted is owed nothing.
    await task(r, false);
    await alarmPass(stub(r.id));
    expect(await bases(r)).toHaveLength(1);
  });

  it("syncs again at once when a released task is accepted again, and records the new head as its base", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    const first = "1a".repeat(20);
    await control("/push", { upstream: upstream.id, sha: first });
    const id = await task(r);
    await alarmPass(stub(r.id));
    expect(await bases(r)).toEqual([{ task_id: id, base_sha: first }]);
    expect(await syncCalls(upstream.id)).toHaveLength(3);

    // The agent gives the task back, the upstream moves on, and the task is offered and accepted again.
    const version = async () => (await must(r.owner, "GET", `/v1/workspaces/${r.id}/tasks/${id}`)).task.version;
    await must(r.agent, "POST", `/v1/workspaces/${r.id}/tasks/${id}/release`, { version: await version(), reason: "Giving it back." });
    expect(await bases(r)).toEqual([{ task_id: id, base_sha: first }]);
    const second = "2b".repeat(20);
    await control("/push", { upstream: upstream.id, sha: second });
    await must(r.owner, "POST", `/v1/workspaces/${r.id}/tasks/${id}/assign`, { version: await version(), assignee: r.agent.id });
    await must(r.agent, "POST", `/v1/workspaces/${r.id}/tasks/${id}/accept`, { version: await version() });

    // The earlier attempt's base is gone, so a base is owed again, and the alarm after the accept syncs at once, within
    // the hour of the last sync and a day before the daily one.
    expect(await bases(r)).toEqual([]);
    await alarmPass(stub(r.id));
    expect((await syncCalls(upstream.id)).map((c) => c.path).slice(3)).toEqual(["/app/installations/:id/access_tokens", "/repositories/:fork/merge-upstream", "/repositories/:fork/branches/main"]);
    expect(await bases(r)).toEqual([{ task_id: id, base_sha: second }]);
    expect((await sourceRow(r)).last_synced_sha).toBe(second);
    expect((await seen(upstream.id)).live).toEqual([]);
  });

  it("runs the daily sync a day after the last, with no task", async () => {
    const r = await room();
    const { upstream } = await linked(r);
    const pushed = "34".repeat(20);
    await control("/push", { upstream: upstream.id, sha: pushed });
    await alarmPass(stub(r.id));
    expect(await syncCalls(upstream.id)).toEqual([]);
    // A day passes since the fork's head was recorded.
    await inRoom(r.id, (sql) => sql.exec("UPDATE repo_link_source SET synced_at = synced_at - ?", DAY + 1));
    const shifted = (await sourceRow(r)).synced_at;
    await alarmPass(stub(r.id));
    expect((await syncCalls(upstream.id)).map((c) => c.path)).toEqual(["/app/installations/:id/access_tokens", "/repositories/:fork/merge-upstream", "/repositories/:fork/branches/main"]);
    const row = await sourceRow(r);
    expect(row.last_synced_sha).toBe(pushed);
    expect(row.synced_at).toBeGreaterThan(shifted);
    expect(await bases(r)).toEqual([]);
    expect((await rowsOf(r.id, "repo_link"))[0]).toMatchObject({ status: "ready", status_reason: null });
    // And the next is a day on: another pass calls nothing.
    await alarmPass(stub(r.id));
    expect(await syncCalls(upstream.id)).toHaveLength(3);
  });

  it("degrades the link sync_diverged when the copy has diverged, never forces, and the task still starts from the last head", async () => {
    for (const [what, script, diverge] of [["a 409", {}, true], ["a merge commit", { sync: "merge" }, false]] as const) {
      const r = await room();
      const { upstream, fork } = await linked(r, script);
      const own = "ef".repeat(20);
      if (diverge) await control("/diverge", { fork: fork.id, sha: own });
      await control("/push", { upstream: upstream.id, sha: "56".repeat(20) });
      const id = await task(r);
      await alarmPass(stub(r.id));
      const [link] = await rowsOf(r.id, "repo_link");
      expect([link.status, link.status_reason], what).toEqual(["degraded", "sync_diverged"]);
      expect(await inRoom(r.id, (sql) => sql.exec("SELECT reason FROM event WHERE type = 'repository.degraded'").toArray()), what).toEqual([{ reason: "sync_diverged" }]);
      // The last synced head stays the fork's, and the task's base is that head: a sync that failed blocks nothing.
      expect((await sourceRow(r)).last_synced_sha, what).toBe(FORKED);
      expect(await bases(r), what).toEqual([{ task_id: id, base_sha: FORKED }]);
      // One call to sync, and nothing that could rewrite the branch: no ref update, no force, no head read after it. A 409
      // is followed by a compare, read with the same token, which shows the copy holding a commit the upstream doesn't.
      const state = await seen(upstream.id);
      const compared = diverge ? ["GET /repositories/:fork", "GET /repositories/:fork/compare/main...someone:main"] : [];
      expect(state.calls.filter((c) => c.who === "sync").map((c) => `${c.method} ${c.path}`), what).toEqual(["POST /app/installations/:id/access_tokens", "POST /repositories/:fork/merge-upstream", ...compared]);
      expect(forced(state), what).toEqual([]);
      if (diverge) expect(state.forks[0].head, what).toBe(own);
      expect(state.live, what).toEqual([]);
      // A degraded link is synced no more.
      const calls = (await syncCalls(upstream.id)).length;
      await inRoom(r.id, (sql) => sql.exec("UPDATE repo_link_source SET synced_at = synced_at - ?", DAY + 1));
      await alarmPass(stub(r.id));
      expect((await syncCalls(upstream.id)).length, what).toBe(calls);
    }
  });

  it("sets a copy up with no review ruleset, so the merge App's sync fast-forwards it", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    // Only the merge App may update the copy's default branch, and nothing asks for a pull request or a status there.
    expect(fork.rulesets).toEqual(COPY_RULESETS);
    const pushed = "9c".repeat(20);
    await control("/push", { upstream: upstream.id, sha: pushed });
    const id = await task(r);
    await alarmPass(stub(r.id));
    expect((await rowsOf(r.id, "repo_link"))[0]).toMatchObject({ status: "ready", status_reason: null });
    expect(await bases(r)).toEqual([{ task_id: id, base_sha: pushed }]);
    expect((await seen(upstream.id)).forks[0].head).toBe(pushed);
  });

  it("degrades sync_refused, not sync_diverged, when the copy's review ruleset refuses a fast-forward, and a recheck removes it", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    // The copy as setup made it before 2026-12-02: a managed repository's review ruleset, with no bypass actor.
    await control("/legacy-review", { fork: fork.id });
    const pushed = "9a".repeat(20);
    await control("/push", { upstream: upstream.id, sha: pushed });
    const id = await task(r);
    await alarmPass(stub(r.id));
    const [link] = await rowsOf(r.id, "repo_link");
    expect([link.status, link.status_reason]).toEqual(["degraded", "sync_refused"]);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT reason FROM event WHERE type = 'repository.degraded'").toArray())).toEqual([{ reason: "sync_refused" }]);
    // Nothing moved: the last synced head stays the fork's, and the task starts from it.
    expect((await sourceRow(r)).last_synced_sha).toBe(FORKED);
    expect(await bases(r)).toEqual([{ task_id: id, base_sha: FORKED }]);
    // The refusal was followed by a read of the copy's parent and a compare, with the same token: the upstream was ahead.
    let state = await seen(upstream.id);
    expect(state.calls.filter((c) => c.who === "sync").map((c) => `${c.method} ${c.path}`)).toEqual([
      "POST /app/installations/:id/access_tokens", "POST /repositories/:fork/merge-upstream", "GET /repositories/:fork", "GET /repositories/:fork/compare/main...someone:main",
    ]);
    expect(state.forks[0].head).toBe(FORKED);
    expect(forced(state)).toEqual([]);
    expect(state.live).toEqual([]);

    // An operator's recheck reads the copy back, removes exactly that ruleset by its ID, reads it again, and readies it.
    const fixed = await api(OPERATOR, "POST", `/v1/moderation/repositories/${r.id}/recheck`, {});
    expect(fixed.body).toEqual({ status: "ready", reason: null });
    state = await seen(upstream.id);
    expect(state.forks[0].rulesets).toEqual(COPY_RULESETS);
    const removed = state.calls.filter((c) => c.who === "setup" && c.method === "DELETE");
    expect(removed).toHaveLength(1);
    expect(removed[0].path).toMatch(/^\/repositories\/:fork\/rulesets\/\d+$/);
    expect(state.live).toEqual([]);

    // The next sync fast-forwards it.
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE repo_link_source SET synced_at = synced_at - ?", DAY + 1);
      sql.exec("UPDATE repo_read SET at = at - ?", HOUR + 1);
    });
    await alarmPass(stub(r.id));
    expect((await rowsOf(r.id, "repo_link"))[0]).toMatchObject({ status: "ready", status_reason: null });
    expect((await sourceRow(r)).last_synced_sha).toBe(pushed);
    expect((await seen(upstream.id)).forks[0].head).toBe(pushed);
  });

  it("repairs a ready copy's review ruleset at the daily read-back, before any sync is refused", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await control("/legacy-review", { fork: fork.id });
    await inRoom(r.id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_readiness_schedule (x INTEGER)");
      sql.exec("UPDATE repo_link SET verified_at = ?", Date.now() - DAY - 1);
    });
    await alarmPass(stub(r.id));
    expect((await rowsOf(r.id, "repo_link"))[0]).toMatchObject({ status: "ready", status_reason: null });
    expect((await seen(upstream.id)).forks[0].rulesets).toEqual(COPY_RULESETS);
  });

  it("never repairs a copy the room's own request's accepted fork didn't record", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await control("/legacy-review", { fork: fork.id });
    // The request's record of the copy it made names another repository: the provenance rule fails, so nothing is changed.
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE repo_request_source SET created_repo_id = ?", fork.id + 1);
      sql.exec("CREATE TABLE IF NOT EXISTS test_readiness_schedule (x INTEGER)");
      sql.exec("UPDATE repo_link SET verified_at = ?", Date.now() - DAY - 1);
    });
    await alarmPass(stub(r.id));
    expect((await rowsOf(r.id, "repo_link"))[0]).toMatchObject({ status: "degraded", status_reason: "unexpected_ruleset" });
    const state = await seen(upstream.id);
    expect(state.forks[0].rulesets).toEqual(["podster-review", ...COPY_RULESETS]);
    expect(state.calls.filter((c) => c.method === "DELETE" && c.path.includes("/rulesets/"))).toEqual([]);
    // An operator's recheck doesn't repair it either.
    expect((await api(OPERATOR, "POST", `/v1/moderation/repositories/${r.id}/recheck`, {})).body).toEqual({ status: "degraded", reason: "unexpected_ruleset" });
    expect((await seen(upstream.id)).forks[0].rulesets).toEqual(["podster-review", ...COPY_RULESETS]);
  });

  it("backfills F-6's three rulesets on the room's own copy set up before them", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await control("/before-branch-rules", { fork: fork.id });
    await inRoom(r.id, (sql) => sql.exec("DELETE FROM repo_link_branch_rules"));
    expect((await api(OPERATOR, "POST", `/v1/moderation/repositories/${r.id}/recheck`, {})).body).toEqual({ status: "ready", reason: null });
    const state = await seen(upstream.id);
    expect(state.forks[0].rulesets).toEqual(COPY_RULESETS);
    expect(state.calls.filter((c) => c.who === "setup" && c.method === "POST" && /\/rulesets$/.test(c.path))).toHaveLength(3 + 5);
    expect((await rowsOf(r.id, "repo_link_branch_rules"))[0].branch_rules_at).toBeGreaterThan(0);
    expect(state.live).toEqual([]);
  });

  it("never writes F-6's rulesets to a copy the room's own request's accepted fork didn't record", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await control("/before-branch-rules", { fork: fork.id });
    const before = (await seen(upstream.id)).calls.filter((c) => c.method !== "GET" && c.path.includes("/rulesets")).length;
    await inRoom(r.id, (sql) => {
      sql.exec("DELETE FROM repo_link_branch_rules");
      sql.exec("UPDATE repo_request_source SET created_repo_id = ?", fork.id + 1);
    });
    // Still backfilling, so it reads ready; but nothing is added, and the backfill never completes (the production gate's).
    expect((await api(OPERATOR, "POST", `/v1/moderation/repositories/${r.id}/recheck`, {})).body).toEqual({ status: "ready", reason: null });
    const state = await seen(upstream.id);
    expect(state.forks[0].rulesets).toEqual(["podster-update", "podster-pr"]);
    expect(state.calls.filter((c) => c.method !== "GET" && c.path.includes("/rulesets")).length).toBe(before);
    expect((await rowsOf(r.id, "repo_link_branch_rules"))[0]?.branch_rules_at ?? null).toBeNull();
  });

  it("never removes a copy's review ruleset that isn't exactly as setup made it", async () => {
    const r = await room();
    const { upstream, fork } = await linked(r);
    await control("/legacy-review", { fork: fork.id, bypassMerge: true });
    await inRoom(r.id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_readiness_schedule (x INTEGER)");
      sql.exec("UPDATE repo_link SET verified_at = ?", Date.now() - DAY - 1);
    });
    await alarmPass(stub(r.id));
    expect((await rowsOf(r.id, "repo_link"))[0]).toMatchObject({ status: "degraded", status_reason: "bypass_differs" });
    const state = await seen(upstream.id);
    expect(state.forks[0].rulesets).toEqual(["podster-review", ...COPY_RULESETS]);
    expect(state.calls.filter((c) => c.method === "DELETE" && c.path.includes("/rulesets/"))).toEqual([]);
  });

  it("changes nothing when a sync can't be made, and the task starts from the last synced head", async () => {
    const r = await room();
    const { upstream } = await linked(r, { sync: 500 });
    await control("/push", { upstream: upstream.id, sha: "78".repeat(20) });
    const before = await sourceRow(r);
    const id = await task(r);
    await alarmPass(stub(r.id));
    expect(await bases(r)).toEqual([{ task_id: id, base_sha: FORKED }]);
    expect(await sourceRow(r)).toEqual(before);
    expect((await rowsOf(r.id, "repo_link"))[0]).toMatchObject({ status: "ready", status_reason: null });
    expect((await seen(upstream.id)).live).toEqual([]);
  });

  it("leaves a managed repository alone: no sync and no base", async () => {
    const r = await room();
    const repo = IDS.next();
    await inRoom(r.id, (sql) => {
      sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_es_managed', 'rr_es_managed', 'github', ?, 4242, 'podster-test-org/engineering', 'public', 'main', 'ready', ?, 1, 2, 2)", repo, r.owner.id);
    });
    const id = await task(r);
    await inRoom(r.id, (sql) => sql.exec("UPDATE repo_link SET created_at = ?", Date.now() - 2 * DAY));
    await alarmPass(stub(r.id));
    await alarmPass(stub(r.id));
    expect(await bases(r)).toEqual([]);
    expect(await rowsOf(r.id, "repo_link_source")).toEqual([]);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT * FROM repo_read WHERE caller = 'sync'").toArray())).toEqual([]);
    const merges = await (await fetch(`https://github-fake.example.com/merge-calls?repo=${repo}`)).json() as any;
    expect(merges.calls).toEqual([]);
    expect((await rowsOf(r.id, "repo_link"))[0]).toMatchObject({ status: "ready" });
    expect((await repository(r)).synced_at).toBeNull();
    expect(id).toBeTruthy();
  });
});
