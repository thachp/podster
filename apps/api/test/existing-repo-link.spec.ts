import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";
import { fakeIds } from "./fake-ids.ts";

// Issue 741, slice E5: linking a room to a working copy of a person's own GitHub repository. The link command, then the
// provisioning job's upstream steps: read the upstream again with the upstream App, fork it with the fork App, wait for
// the copy, check its parent, set it up and link it, or delete the copy when it fails. Every GitHub call lands on
// test/fake-github-upstream.ts, so nothing here or in CI reaches GitHub.

const BINDINGS = env as any;
const GH = JSON.parse(BINDINGS.TEST_FAKE_GITHUB) as { orgLogin: string; orgId: number };
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const IDS = fakeIds("existing-repo-link");

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: who.gen ?? 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }), ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, options: { key?: string; claims?: object } = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who, options.claims), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = options.key ?? `el-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const rowsOf = (id: string, table: string) => inRoom(id, (sql) => sql.exec(`SELECT * FROM ${table}`).toArray());
const control = async (path: string, body?: unknown) => (await fetch(`https://github-upstream-fake.example.com${path}`, { method: "POST", body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
type Seen = { calls: { method: string; path: string; body: any; who: string }[]; forks: any[]; live: string[] };
const seen = (upstream: number) => control(`/state?upstream=${upstream}`) as Promise<Seen>;

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});
const made: string[] = [];
afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

/**
 * Has the room's own passes write its listing, so the API knows the organization has a room, as the caps need. Each pass
 * is the room's whole alarm run, so this waits on the room's own work, never on a timer.
 */
async function known(org: string, id: string) {
  for (let i = 0; i < 10; i++) {
    if (await BINDINGS.DB.prepare("SELECT 1 FROM membership_index WHERE org_id = ? LIMIT 1").bind(org).first()) return;
    await alarmPass(stub(id));
  }
  throw new Error("the organization never showed in the listing");
}

/** Switches for one room: managed repositories, existing repositories, and the fork App by name (`FORK_APP`). */
async function switches(id: string, options: { existing?: boolean; forkApp?: string | null } = {}) {
  await inRoom(id, (sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_managed_repositories_on (x INTEGER)");
    if (options.existing !== false) sql.exec("CREATE TABLE IF NOT EXISTS test_existing_repositories_on (x INTEGER)");
    if (options.forkApp !== null) {
      sql.exec("CREATE TABLE IF NOT EXISTS test_fork_app (name TEXT)");
      sql.exec("INSERT INTO test_fork_app VALUES (?)", options.forkApp ?? "provisioning");
    }
  });
}

let orgs = 0;
async function room(options: { existing?: boolean; forkApp?: string | null } = {}) {
  const org = `org_el_${++orgs}_${crypto.randomUUID().slice(0, 8)}`;
  const owner: Who = { id: `per_el_owner_${orgs}_${crypto.randomUUID().slice(0, 6)}`, kind: "person", org, adminOrgs: [org] };
  const id: string = (await api(owner, "POST", "/v1/workspaces", { name: "Engineering" })).body.id;
  made.push(id);
  await manualAlarms(stub(id));
  await switches(id, options);
  await known(org, id);
  return { id, org, owner };
}
async function roomOf(owner: Who, options: { existing?: boolean; forkApp?: string | null } = {}) {
  const id: string = (await api(owner, "POST", "/v1/workspaces", { name: "Engineering" })).body.id;
  made.push(id);
  await manualAlarms(stub(id));
  await switches(id, options);
  return { id, org: owner.org, owner };
}

/** A public upstream of the test's own, reached by an installation of its own, scripted as `upstream` says. */
async function upstream(patch: Record<string, unknown> = {}) {
  const id = IDS.next();
  const installation = IDS.next();
  await control("/upstream", { id, installation, ...patch });
  return { id, installation };
}
const claimFor = (u: { id: number; installation: number }) => ({ upstream_link: { installation_id: u.installation, upstream_repo_id: u.id } });
const bodyFor = (u: { id: number; installation: number }) => ({ upstream_repo_id: u.id, installation_id: u.installation });
const link = (r: { id: string; owner: Who }, u: { id: number; installation: number }, options: { key?: string; claims?: object } = {}) =>
  api(r.owner, "POST", `/v1/workspaces/${r.id}/repository/link`, bodyFor(u), { claims: claimFor(u), ...options });
const read = async (r: { id: string; owner: Who }) => (await api(r.owner, "GET", `/v1/workspaces/${r.id}/repository`)).body;

/** Runs the job until the request leaves `pending`, taking away each wait it leaves behind, as a minute passing would. */
async function settle(r: { id: string }, passes = 6) {
  for (let i = 0; i < passes; i++) {
    await alarmPass(stub(r.id));
    const [request] = await rowsOf(r.id, "repo_request");
    if (request?.state !== "pending") return request;
    await inRoom(r.id, (sql) => sql.exec("UPDATE repo_request SET job_not_before = NULL"));
  }
  return (await rowsOf(r.id, "repo_request"))[0];
}

describe("linking an existing repository: the command", () => {
  it("records a pending upstream request, counted, and answers as the read does", async () => {
    const r = await room();
    const u = await upstream();
    const asked = await link(r, u);
    expect(asked.status, asked.text).toBe(200);
    expect(asked.body.request).toMatchObject({ state: "pending", source: "upstream", name: `copy-${u.id}`, visibility: "public", requested_by: r.owner.id, attempts_left: 5 });
    expect(asked.body.repository).toBeNull();
    expect(await rowsOf(r.id, "repo_request_source")).toEqual([{ request_id: asked.body.request.id, upstream_repo_id: u.id, upstream_installation_id: u.installation, upstream_full_name: null, created_repo_id: null, delete_attempts: 0, delete_next_at: null }]);
    // Recorded with its audit entry and event, and nothing went to GitHub: the command calls nothing.
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT action, new_json FROM audit_event WHERE action LIKE 'repository.%'").toArray())).toEqual([
      { action: "repository.requested", new_json: JSON.stringify({ source: "upstream", upstream_repo_id: u.id }) },
    ]);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT type FROM event WHERE type LIKE 'repository.%'").toArray().map((e: any) => e.type))).toEqual(["repository.requested"]);
    expect((await seen(u.id)).calls).toEqual([]);
    // One request a room, whichever its source.
    const again = await link(r, u);
    expect([again.status, again.code]).toEqual([409, "repo_request_exists"]);
    const managed = await api(r.owner, "POST", `/v1/workspaces/${r.id}/repository`, { name: "engineering", visibility: "public" });
    expect([managed.status, managed.code]).toEqual([409, "repo_request_exists"]);
  });

  it("refuses upstream_link_unverified without the gateway's claim, or with other IDs, and records nothing", async () => {
    const r = await room();
    const u = await upstream();
    const other = await upstream();
    const cases: [string, object][] = [
      ["no claim, as the passthrough sends", {}],
      ["another installation", { upstream_link: { installation_id: other.installation, upstream_repo_id: u.id } }],
      ["another repository", { upstream_link: { installation_id: u.installation, upstream_repo_id: other.id } }],
    ];
    for (const [what, claims] of cases) {
      const refused = await link(r, u, { claims });
      expect([refused.status, refused.code], what).toEqual([403, "upstream_link_unverified"]);
    }
    expect(await rowsOf(r.id, "repo_request")).toEqual([]);
    expect(await rowsOf(r.id, "repo_request_source")).toEqual([]);
    // A body with anything else, or IDs that aren't positive integers, is refused before the claim is looked at.
    for (const body of [{ ...bodyFor(u), name: "x" }, { upstream_repo_id: u.id }, { upstream_repo_id: String(u.id), installation_id: u.installation }, { upstream_repo_id: 0, installation_id: u.installation }]) {
      const bad = await api(r.owner, "POST", `/v1/workspaces/${r.id}/repository/link`, body, { claims: claimFor(u) });
      expect([bad.status, bad.code], JSON.stringify(body)).toEqual([400, "invalid_argument"]);
    }
  });

  it("is a person's who runs the room, and answers as a missing route while either switch is off", async () => {
    const r = await room();
    const u = await upstream();
    const member: Who = { id: `per_el_member_${crypto.randomUUID().slice(0, 6)}`, kind: "person", org: r.org, adminOrgs: [] };
    const policy = (await api(r.owner, "GET", `/v1/workspaces/${r.id}`)).body.policy_version;
    expect((await api(r.owner, "POST", `/v1/workspaces/${r.id}/members`, { principal_id: member.id, kind: "person", org_id: r.org, role: "member", policy_version: policy }, { claims: { target_member: { person: member.id, orgs: { [r.org]: 1 } } } })).status).toBe(200);
    const byMember = await api(member, "POST", `/v1/workspaces/${r.id}/repository/link`, bodyFor(u), { claims: claimFor(u) });
    expect([byMember.status, byMember.code]).toEqual([403, "not_allowed"]);
    const off = await roomOf(r.owner, { existing: false });
    const refused = await link(off, u);
    expect([refused.status, refused.code]).toEqual([404, "not_found"]);
    expect(await rowsOf(off.id, "repo_request")).toEqual([]);
  });

  it("replays a stored answer only with the same claim", async () => {
    const r = await room();
    const u = await upstream();
    const first = await link(r, u, { key: "el-replay" });
    expect(first.status, first.text).toBe(200);
    const replay = await link(r, u, { key: "el-replay" });
    expect([replay.status, replay.body]).toEqual([200, first.body]);
    expect(await rowsOf(r.id, "repo_request")).toHaveLength(1);
    const unclaimed = await link(r, u, { key: "el-replay", claims: {} });
    expect([unclaimed.status, unclaimed.code]).toEqual([403, "upstream_link_unverified"]);
  });

  it("shares decision 194's five-in-24-hours counter with new repositories", async () => {
    const first = await room();
    const rooms = [first];
    for (let i = 1; i < 6; i++) rooms.push(await roomOf(first.owner));
    // Four new repositories and one link take the organization's five places.
    for (let i = 0; i < 4; i++) {
      const asked = await api(first.owner, "POST", `/v1/workspaces/${rooms[i].id}/repository`, { name: `many-${i}`, visibility: "public" });
      expect(asked.status, asked.text).toBe(200);
    }
    const fifth = await link(rooms[4], await upstream());
    expect(fifth.status, fifth.text).toBe(200);
    const sixth = await link(rooms[5], await upstream());
    expect([sixth.status, sixth.code]).toEqual([429, "repository_request_limit"]);
    expect(await rowsOf(rooms[5].id, "repo_request")).toEqual([]);
  });
});

describe("linking an existing repository: the job", () => {
  it("rereads the upstream, forks it, waits, checks its parent, sets the copy up and links it ready", async () => {
    const r = await room();
    const u = await upstream({ script: { readyAfter: 1 } });
    expect((await link(r, u)).status).toBe(200);
    // The first run forks, and finds the copy without its commit yet: it waits, with the run given back.
    await alarmPass(stub(r.id));
    expect((await rowsOf(r.id, "repo_request"))[0]).toMatchObject({ state: "pending", runs: 0, job_failures: 1 });
    const ended = await settle(r);
    expect(ended).toMatchObject({ state: "ready", reason: null });
    const state = await seen(u.id);
    expect(state.forks).toHaveLength(1);
    const fork = state.forks[0];
    // Forked by ID with the fork App's token, into the configured organization, with only the default branch, under a
    // name made from the upstream's with a suffix the server made for that attempt alone.
    expect(fork.name).toMatch(new RegExp(`^app-${u.id}-[0-9a-f]{6}$`));
    const forked = state.calls.filter((c) => c.who === "fork");
    expect(forked).toEqual([{ method: "POST", path: "/repositories/:upstream/forks", body: { organization: GH.orgLogin, name: fork.name, default_branch_only: true }, who: "fork" }]);
    // Before forking, the upstream's forks were listed, to find none of Podster's organization's.
    expect(state.calls.filter((c) => c.path === "/repositories/:upstream/forks" && c.method === "GET")).toHaveLength(1);
    // The one copy this request may ever delete is the one its own accepted fork recorded.
    expect((await rowsOf(r.id, "repo_request_source"))[0]).toMatchObject({ created_repo_id: fork.id, delete_attempts: 0, delete_next_at: null });
    // The upstream was read again with the upstream App's token, narrowed to it and to Contents and Metadata read, every run.
    const upstreamMints = state.calls.filter((c) => c.who === "upstream" && c.path.endsWith("access_tokens"));
    expect(upstreamMints.length).toBe(2);
    for (const mint of upstreamMints) expect(mint.body).toEqual({ repository_ids: [u.id], permissions: { contents: "read", metadata: "read" } });
    // Set up as a managed repository, with its settings set and a copy's rulesets: the update ruleset and the
    // `podster/pr/*` one, and no review ruleset, which would refuse the merge App's sync (2026-12-02). Nothing committed.
    // Then F-6's three (ruling 130): no write outside `podster/<task>`, no force-push or delete of one, and no tag.
    expect(fork).toMatchObject({ deleted: false, actionsEnabled: false, rulesets: ["podster-update", "podster-pr", "podster-branches", "podster-tasks", "podster-tags"] });
    expect(fork.settings).toEqual({ has_issues: false, has_wiki: false, has_projects: false, has_discussions: false, allow_auto_merge: false, delete_branch_on_merge: false });
    expect(state.calls.some((c) => c.path.includes("/contents"))).toBe(false);
    // Every token this job held was revoked.
    expect(state.live).toEqual([]);
    // The read says where it came from, and what the upstream is, for display.
    const after = await read(r);
    expect(after.request).toMatchObject({ state: "ready", source: "upstream", name: `app-${u.id}` });
    expect(after.repository).toMatchObject({ provider_repo_id: fork.id, full_name: `${GH.orgLogin}/${fork.name}`, visibility: "public", status: "ready", source: "upstream", upstream_full_name: `someone/app-${u.id}`, upstream_visibility: "public" });
    expect(await rowsOf(r.id, "repo_link_source")).toEqual([{ link_id: after.repository.id, source: "upstream", upstream_repo_id: u.id, upstream_owner_id: 31337, upstream_installation_id: u.installation, upstream_default_branch: "main", upstream_visibility: "public", last_synced_sha: "ab".repeat(20), synced_at: expect.any(Number) }]);
    // The fork counts as the first sync (slice E6): its head is recorded, and the read says when.
    expect(after.repository.synced_at).toBe((await rowsOf(r.id, "repo_link_source"))[0].synced_at);
  });

  it("ends private_upstream_not_supported for a private upstream, and forks nothing", async () => {
    const r = await room();
    const u = await upstream({ private: true });
    expect((await link(r, u)).status).toBe(200);
    expect(await settle(r)).toMatchObject({ state: "failed", reason: "private_upstream_not_supported" });
    const state = await seen(u.id);
    expect(state.forks).toEqual([]);
    expect(state.calls.filter((c) => c.who !== "upstream")).toEqual([]);
    expect(state.live).toEqual([]);
    expect(await rowsOf(r.id, "repo_link")).toEqual([]);
  });

  it("refuses an upstream that's archived, a fork, too large or empty, or out of the installation's reach, each by its reason", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ archived: true }, "upstream_archived"],
      [{ fork: true }, "upstream_is_fork"],
      [{ size: 1024 * 1024 + 1 }, "repository_too_large"],
      [{ hasCommit: false }, "upstream_empty"],
      [{ access: 403 }, "upstream_access_lost"],
    ];
    for (const [patch, reason] of cases) {
      const r = await room();
      const u = await upstream(patch);
      expect((await link(r, u)).status).toBe(200);
      expect(await settle(r), reason).toMatchObject({ state: "failed", reason });
      expect((await seen(u.id)).forks, reason).toEqual([]);
    }
  });

  it("ends fork_app_not_configured while no fork App is named, and asks GitHub nothing", async () => {
    for (const forkApp of [null, "merge"]) {
      const r = await room({ forkApp });
      const u = await upstream();
      expect((await link(r, u)).status).toBe(200);
      expect(await settle(r), String(forkApp)).toMatchObject({ state: "failed", reason: "fork_app_not_configured" });
      expect((await seen(u.id)).calls, String(forkApp)).toEqual([]);
    }
  });

  it("names the provisioning App as the fork App, and switches existing repositories on, for staging alone", () => {
    // This reads the configuration file. A variable or secret set on the deployed Worker by hand wouldn't show here.
    const wrangler: string = BINDINGS.TEST_WRANGLER;
    const config = JSON.parse(wrangler.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.env.staging.vars.FORK_APP).toBe("provisioning");
    expect(Object.keys(config.vars ?? {})).not.toContain("FORK_APP");
    for (const [name, environment] of Object.entries(config.env) as [string, any][]) if (name !== "staging") expect(Object.keys(environment.vars ?? {}), name).not.toContain("FORK_APP");
    expect(wrangler.match(/"FORK_APP"\s*:/g)).toHaveLength(1);
    // Question 11, decided 2026-11-30: on for staging alone, for E10. The upstream App's ID and key are secrets the owner sets.
    expect(config.env.staging.vars.EXISTING_REPOSITORIES).toBe("true");
    expect(Object.keys(config.vars ?? {})).not.toContain("EXISTING_REPOSITORIES");
    for (const [name, environment] of Object.entries(config.env) as [string, any][]) if (name !== "staging") expect(Object.keys(environment.vars ?? {}), name).not.toContain("EXISTING_REPOSITORIES");
    expect(wrangler.match(/"EXISTING_REPOSITORIES"\s*:/g)).toHaveLength(1);
    expect(config.env.staging.vars.REPOSITORY_REQUESTERS).toBe("operators,test-people");
    expect(wrangler).not.toMatch(/"GITHUB_UPSTREAM_[A-Z_]*"\s*:/);
    expect(BINDINGS.FORK_APP).toBeUndefined();
  });

  it("deletes the copy it made when the request fails after the fork, and keeps nothing", async () => {
    const cases: [Record<string, unknown>, string][] = [
      [{ parent: IDS.next() }, "wrong_repository"],
      [{ private: true }, "network_changed"],
      [{ ruleset: 403 }, "setup_call_failed"],
    ];
    for (const [script, reason] of cases) {
      const r = await room();
      const u = await upstream({ script });
      expect((await link(r, u)).status).toBe(200);
      expect(await settle(r), reason).toMatchObject({ state: "failed", reason, provider_repo_id: null });
      const state = await seen(u.id);
      expect(state.forks.map((f) => f.deleted), reason).toEqual([true]);
      expect(state.calls.filter((c) => c.method === "DELETE" && c.path === "/repositories/:fork"), reason).toHaveLength(1);
      expect(state.live, reason).toEqual([]);
      expect(await rowsOf(r.id, "repo_link"), reason).toEqual([]);
    }
  });

  it("keeps the copy's ID when it can't be deleted, and tries the delete again later", async () => {
    const r = await room();
    // The delete's token is refused (`422`), which says nothing definite about the copy: it isn't taken as deleted.
    const u = await upstream({ script: { ruleset: 403, refuseMintAfter: 1 } });
    expect((await link(r, u)).status).toBe(200);
    const ended = await settle(r);
    const fork = (await seen(u.id)).forks[0];
    expect(ended).toMatchObject({ state: "failed", reason: "setup_call_failed", provider_repo_id: fork.id });
    expect(fork.deleted).toBe(false);
    const source = (await rowsOf(r.id, "repo_request_source"))[0];
    expect(source).toMatchObject({ created_repo_id: fork.id, delete_attempts: 1 });
    expect(source.delete_next_at).toBeGreaterThan(0);
    // Once it's due and GitHub answers again, the alarm deletes it and the request holds no copy.
    await control("/upstream", { id: u.id, installation: u.installation, script: { refuseMintAfter: 0 } });
    await inRoom(r.id, (sql) => sql.exec("UPDATE repo_request_source SET delete_next_at = 1"));
    await alarmPass(stub(r.id));
    expect((await seen(u.id)).forks.map((f) => f.deleted)).toEqual([true]);
    expect((await rowsOf(r.id, "repo_request"))[0]).toMatchObject({ state: "failed", provider_repo_id: null });
    expect((await rowsOf(r.id, "repo_request_source"))[0]).toMatchObject({ delete_attempts: 0, delete_next_at: null });
  });

  it("never forks when Podster's organization already holds a fork of the network, and leaves that one alone", async () => {
    const u = await upstream();
    const first = await room();
    expect((await link(first, u)).status).toBe(200);
    expect(await settle(first)).toMatchObject({ state: "ready" });
    const theirs = (await seen(u.id)).forks[0];
    const second = await room();
    expect((await link(second, u)).status).toBe(200);
    expect(await settle(second)).toMatchObject({ state: "failed", reason: "fork_exists", provider_repo_id: null });
    const state = await seen(u.id);
    // No second fork call, the first room's copy untouched, nothing deleted, and nothing recorded as the second's.
    expect(state.calls.filter((c) => c.who === "fork")).toHaveLength(1);
    expect(state.calls.filter((c) => c.method === "DELETE" && c.path === "/repositories/:fork")).toEqual([]);
    expect(state.forks).toEqual([theirs]);
    expect((await rowsOf(second.id, "repo_request_source"))[0]).toMatchObject({ created_repo_id: null });
  });

  it("never adopts the existing fork GitHub answers a fork call with, even under the very name asked for", async () => {
    for (const existingName of [false, true]) {
      // The list misses the existing fork, so the fork call goes out, and GitHub answers with that fork.
      const u = await upstream();
      const first = await room();
      expect((await link(first, u)).status).toBe(200);
      expect(await settle(first)).toMatchObject({ state: "ready" });
      const theirs = (await seen(u.id)).forks[0];
      // Made well before the second room's attempt, as another room's copy would be.
      await control("/age", { fork: theirs.id, ms: 60_000 });
      await control("/upstream", { id: u.id, installation: u.installation, script: { hideForks: true, existingName } });
      const second = await room();
      expect((await link(second, u)).status).toBe(200);
      expect(await settle(second), String(existingName)).toMatchObject({ state: "failed", reason: "fork_exists", provider_repo_id: null });
      const state = await seen(u.id);
      expect(state.calls.filter((c) => c.who === "fork"), String(existingName)).toHaveLength(2);
      // Never recorded, never set up again, never deleted: the first room's copy is as it was.
      expect(state.calls.filter((c) => c.method === "DELETE" && c.path === "/repositories/:fork"), String(existingName)).toEqual([]);
      expect(state.forks.map((f) => [f.id, f.deleted]), String(existingName)).toEqual([[theirs.id, false]]);
      expect((await rowsOf(second.id, "repo_request_source"))[0], String(existingName)).toMatchObject({ created_repo_id: null });
      expect(await rowsOf(second.id, "repo_link"), String(existingName)).toEqual([]);
    }
  });

  it("ends fork_check_incomplete when the upstream has more forks than it reads, and forks nothing", async () => {
    const r = await room();
    const u = await upstream({ script: { manyForks: true } });
    expect((await link(r, u)).status).toBe(200);
    expect(await settle(r)).toMatchObject({ state: "failed", reason: "fork_check_incomplete" });
    const state = await seen(u.id);
    expect(state.calls.filter((c) => c.who === "fork")).toEqual([]);
    expect(state.calls.filter((c) => c.path === "/repositories/:upstream/forks")).toHaveLength(10);
  });

  it("ends fork_not_allowed when GitHub refuses the fork by policy, and uncertain when its answer is lost", async () => {
    const r = await room();
    const u = await upstream({ script: { fork: "not_allowed" } });
    expect((await link(r, u)).status).toBe(200);
    expect(await settle(r)).toMatchObject({ state: "failed", reason: "fork_not_allowed", provider_repo_id: null });
    const lost = await room();
    const v = await upstream({ script: { fork: "lost" } });
    expect((await link(lost, v)).status).toBe(200);
    expect(await settle(lost)).toMatchObject({ state: "uncertain", reason: "creation_outcome_unknown", provider_repo_id: null });
    // A fork whose answer was lost is nobody's to delete or adopt by name.
    expect((await seen(v.id)).forks.map((f) => f.deleted)).toEqual([false]);
  });
});

// EXISTING-REPO.md section 3, "Try again" and "Use a new repository instead" after a request failed (the architect's ruling
// of 2026-12-01): a request that ended `failed`, holding no copy and with no linked repository or copy being retired, gives
// way to a new link or a new managed request, which replaces it and counts again. Anything else still blocks.
describe("asking again after a failed request", () => {
  const managed = (r: { id: string; owner: Who }, name = "engineering") =>
    api(r.owner, "POST", `/v1/workspaces/${r.id}/repository`, { name, visibility: "public" });
  const audits = (id: string) => inRoom(id, (sql) => sql.exec("SELECT action, target_id, prior_json, new_json FROM audit_event WHERE action LIKE 'repository.%' ORDER BY seq").toArray());

  it("accepts a link to another repository, then a new managed one, each replacing the failed request and keeping its history", async () => {
    const r = await room({ forkApp: null });
    const u = await upstream();
    const first = await link(r, u);
    expect(first.status, first.text).toBe(200);
    expect(await settle(r)).toMatchObject({ state: "failed", reason: "fork_app_not_configured" });

    const v = await upstream();
    const relinked = await link(r, v);
    expect(relinked.status, relinked.text).toBe(200);
    expect(relinked.body.request).toMatchObject({ state: "pending", source: "upstream", name: `copy-${v.id}`, attempts_left: 5 });
    expect(relinked.body.request.id).not.toBe(first.body.request.id);
    expect((await rowsOf(r.id, "repo_request")).map((q: any) => q.id)).toEqual([relinked.body.request.id]);
    expect(await rowsOf(r.id, "repo_request_source")).toMatchObject([{ request_id: relinked.body.request.id, upstream_repo_id: v.id }]);
    // The failed request's history stays: what it was, by its ID, and its own entries and events.
    const replaced = (await audits(r.id)).find((a: any) => a.action === "repository.request_replaced");
    expect(replaced).toMatchObject({ target_id: first.body.request.id, new_json: JSON.stringify({ replaced_by: relinked.body.request.id }) });
    expect(JSON.parse(replaced.prior_json)).toMatchObject({ state: "failed", reason: "fork_app_not_configured", source: "upstream", upstream_repo_id: u.id, created_repo_id: null });
    expect((await audits(r.id)).filter((a: any) => a.action === "repository.requested").map((a: any) => a.target_id)).toEqual([first.body.request.id, relinked.body.request.id]);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT type FROM event WHERE type LIKE 'repository.%' ORDER BY seq").toArray().map((e: any) => e.type))).toEqual([
      "repository.requested", "repository.setup_failed", "repository.requested",
    ]);

    // That one fails too, and a new managed repository is accepted in its place.
    expect(await settle(r)).toMatchObject({ state: "failed", reason: "fork_app_not_configured" });
    const asked = await managed(r);
    expect(asked.status, asked.text).toBe(200);
    expect(asked.body.request).toMatchObject({ state: "pending", source: "managed", name: "engineering" });
    expect(await rowsOf(r.id, "repo_request_source")).toEqual([]);
    expect((await audits(r.id)).filter((a: any) => a.action === "repository.request_replaced").map((a: any) => a.target_id)).toEqual([first.body.request.id, relinked.body.request.id]);
  });

  it("counts the new request again on decision 194's counter, and never gives the failed one's place back", async () => {
    const first = await room();
    const rooms = [first];
    for (let i = 1; i < 5; i++) rooms.push(await roomOf(first.owner, { forkApp: i === 4 ? null : "provisioning" }));
    for (let i = 0; i < 4; i++) expect((await managed(rooms[i], `many-${i}`)).status).toBe(200);
    // The fifth place is a link that fails.
    const failing = rooms[4];
    const asked = await link(failing, await upstream());
    expect(asked.status, asked.text).toBe(200);
    expect(await settle(failing)).toMatchObject({ state: "failed", reason: "fork_app_not_configured" });
    // Asking again in that room is a sixth request: refused at the cap, and the failed request stays as it was.
    const relink = await link(failing, await upstream());
    expect([relink.status, relink.code]).toEqual([429, "repository_request_limit"]);
    const instead = await managed(failing);
    expect([instead.status, instead.code]).toEqual([429, "repository_request_limit"]);
    expect(await rowsOf(failing.id, "repo_request")).toMatchObject([{ id: asked.body.request.id, state: "failed" }]);
    expect((await audits(failing.id)).map((a: any) => a.action)).toEqual(["repository.requested"]);
  });

  it("still refuses while the request is pending, ready or uncertain", async () => {
    const r = await room();
    const u = await upstream();
    expect((await link(r, u)).status).toBe(200);
    for (const state of ["pending", "ready", "uncertain"]) {
      await inRoom(r.id, (sql) => sql.exec("UPDATE repo_request SET state = ?", state));
      const again = await link(r, await upstream());
      expect([again.status, again.code], state).toEqual([409, "repo_request_exists"]);
      const instead = await managed(r);
      expect([instead.status, instead.code], state).toEqual([409, "repo_request_exists"]);
    }
    expect(await rowsOf(r.id, "repo_request")).toHaveLength(1);
  });

  it("still refuses while the failed request holds a copy awaiting its delete, or a copy is being retired, and accepts once that ends", async () => {
    const r = await room();
    const u = await upstream({ script: { ruleset: 403, refuseMintAfter: 1 } });
    expect((await link(r, u)).status).toBe(200);
    const fork = await settle(r).then(async (ended) => {
      const made = (await seen(u.id)).forks[0];
      expect(ended).toMatchObject({ state: "failed", reason: "setup_call_failed", provider_repo_id: made.id });
      return made;
    });
    for (const asked of [await link(r, await upstream()), await managed(r)]) expect([asked.status, asked.code]).toEqual([409, "repo_request_exists"]);
    // The copy is deleted: the request holds none, but a copy's retirement that hasn't ended still blocks.
    await control("/upstream", { id: u.id, installation: u.installation, script: { refuseMintAfter: 0 } });
    await inRoom(r.id, (sql) => sql.exec("UPDATE repo_request_source SET delete_next_at = 1"));
    await alarmPass(stub(r.id));
    expect((await rowsOf(r.id, "repo_request"))[0]).toMatchObject({ state: "failed", provider_repo_id: null });
    await inRoom(r.id, (sql) => sql.exec("INSERT INTO copy_retirement (copy_id, created_repo_id, cause, state, since) VALUES (?, ?, 'upstream_gone', 'archived', 1)", fork.id, fork.id));
    const retiring = await link(r, await upstream());
    expect([retiring.status, retiring.code]).toEqual([409, "repo_request_exists"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE copy_retirement SET state = 'deleted', ended_at = 2"));
    const relinked = await link(r, await upstream());
    expect(relinked.status, relinked.text).toBe(200);
    expect(relinked.body.request).toMatchObject({ state: "pending", source: "upstream" });
  });
});
