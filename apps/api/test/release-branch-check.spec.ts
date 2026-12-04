import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { recordMerges, syncBranch } from "./release-moves";

// Issue 835, slice R3 (docs/spec/RELEASE-BRANCHES.md 3.1 to 3.3 and 4.2): GitHub's own word on the Release branch at a
// request, and the room's release candidate read (`getReleaseCandidate`). The room's rows say which commit is the
// branch's head; GitHub is read, with the release App's read-only token, to confirm it and to ask whether the candidate
// holds the live release's commit. A read that can't be made fails closed. The approval's and commit live's reads are
// `release-approval.spec.ts`'s and `release-commit.spec.ts`'s.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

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
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `rb-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inModeration = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_releases_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_releases_on").run(); }
}

const REPO_ID = 987650835;
/** GitHub's stand-in for this file's repository alone. */
const github = (path: string, body?: unknown) => fetch(`https://github-release-fake.example.com${path}?repo=${REPO_ID}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
const calls = async () => ((await (await github("/state")).json()) as { calls: { path: string }[] }).calls.map((call) => call.path);
const refs = async () => (await calls()).filter((path) => path.includes("/git/ref/"));
const compares = async () => (await calls()).filter((path) => path.includes("/compare/"));

const SPANISH = "a1".repeat(20);
const KHMER = "b2".repeat(20);
const ELSEWHERE = "c3".repeat(20);
const T = 1_800_000_000_000;
let rooms = 0;
const made: string[] = [];

type Room = { room: string; owner: Who; admin: Who; member: Who; guest: Who; requester: Who };
/**
 * A public room where a release may be asked for: release on, a ready repository on `main`, a member holding a `deploy`
 * grant, and two completed tasks merged in order, Spanish then Khmer, so Khmer's merge is the candidate. GitHub's
 * stand-in agrees with the room's record unless a test says otherwise. The room's provider is switched off.
 */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_rb_${n}`;
  const owner: Who = { id: `per_rb_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Release branch" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  const requester: Who = { id: `per_rb_req_${n}`, org };
  const admin: Who = { id: `per_rb_adm_${n}`, org };
  const member: Who = { id: `per_rb_mem_${n}`, org };
  const guest: Who = { id: `per_rb_guest_${n}`, org };
  await inRoom(id, (sql) => {
    for (const [who, role] of [[requester, "member"], [admin, "admin"], [member, "member"], [guest, "guest"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, org, role, owner.id);
    sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `rb-${n}`);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podsterx/branch', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO_ID, owner.id);
    sql.exec("INSERT INTO provider_grant (id, principal_id, provider, provider_repo_id, action, delegated_by, created_at) VALUES ('pgr_rb', ?, 'github', ?, 'deploy', ?, 1)", requester.id, REPO_ID, owner.id);
    for (const [task, sha, at] of [["tsk_rb_spanish", SPANISH, 1], ["tsk_rb_khmer", KHMER, 2]] as const) {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Ship it', 'x', ?, ?, 'completed', 1, 1, 1)", task, requester.id, admin.id);
      sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES (?, ?, ?, 1, 'succeeded', ?, ?, ?, ?, 1, 1)", task, REPO_ID, at + 6, sha, at, at, admin.id);
      recordMerges(sql);
    }
    sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 3, 2, ?, 1, 1)", owner.id);
    sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
  });
  await github("/reset");
  await syncBranch(id);
  await manualAlarms(stub(id));
  return { room: id, owner, admin, member, guest, requester };
}

const ask = (r: Room, sha = KHMER, task = "tsk_rb_khmer") => switchedOn(() => api(r.requester, "POST", `/v1/workspaces/${r.room}/releases`, { task_id: task, commit_sha: sha }));
const candidate = (r: Room, who: Who = r.owner) => switchedOn(() => api(who, "GET", `/v1/workspaces/${r.room}/release-candidate`));
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const written = (r: Room) => inRoom(r.room, (sql) => JSON.stringify(["release", "release_candidate", "audit_event", "event", "outbox"].map((table) => sql.exec(`SELECT * FROM ${table}`).toArray())));
const finding = (r: Room) => inModeration((sql) => sql.exec("SELECT code, subject, detail FROM takedown_finding WHERE code = 'release_branch_unexpected' AND subject = ?", r.room).toArray());
/** A production release of `sha`, live now under a production label, as the job leaves one. */
const live = (r: Room, sha: string) => inRoom(r.room, (sql) => {
  sql.exec("INSERT INTO app_label (label, current, created_at) VALUES ('rblabelrblabelrblabelrblab', 1, 1)");
  const id = `rel_${"9d".repeat(16)}`;
  sql.exec(`INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, updated_at)
    VALUES (?, ?, 'served', 'rblabelrblabelrblabelrblab', 3, 2, 'tsk_rb_spanish', ?, ?, ?, 1, ?, 1, 1)`, id, sha, `rblabelrblabelrblabelrblab.${id}`, id, r.requester.id, r.owner.id);
});

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("a request, confirmed on GitHub (issue 835, slice R3)", () => {
  it("records the candidate it was decided on when GitHub's head is the room's, reading the head once and comparing nothing with nothing live", async () => {
    const r = await room();
    const answer = await ask(r);
    expect(answer.status, answer.text).toBe(200);
    expect(await all(r.room, "SELECT release_id, candidate_sha, branch_role, live_release_id, contains_live, checked_at FROM release_candidate")).toEqual([
      { release_id: answer.body.id, candidate_sha: KHMER, branch_role: "release", live_release_id: null, contains_live: null, checked_at: T },
    ]);
    expect(await refs()).toEqual([`/repositories/${REPO_ID}/git/ref/heads/main`]);
    expect(await compares()).toEqual([]);
    // The token was revoked, and asked for this repository and to read only.
    const state = (await (await github("/state")).json()) as any;
    expect(state.tokens).toEqual([{ repo: REPO_ID, permissions: { contents: "read", metadata: "read" }, revoked: true }]);
  });

  it("refuses an older merge on the room's rows alone, asking GitHub nothing (RB-01)", async () => {
    const r = await room();
    const before = await written(r);
    const answer = await ask(r, SPANISH, "tsk_rb_spanish");
    expect(refused(answer)).toEqual([409, "release_candidate_stale"]);
    expect(answer.body.error.details).toEqual({ candidate_sha: KHMER });
    expect(await calls()).toEqual([]);
    expect(await written(r)).toBe(before);
  });

  it("refuses release_branch_unexpected when GitHub's head isn't where Podster left it, or the branch is gone, writing nothing and telling operators", async () => {
    for (const head of [ELSEWHERE, null]) {
      const r = await room();
      await github("/branch", { heads: { main: head } });
      const before = await written(r);
      expect(refused(await ask(r))).toEqual([409, "release_branch_unexpected"]);
      expect(await written(r)).toBe(before);
      expect(await finding(r)).toEqual([{ code: "release_branch_unexpected", subject: r.room, detail: null }]);
    }
  });

  it("answers release_branch_unverified, telling nobody, while one of the room's merges is in flight and GitHub moved first", async () => {
    const r = await room();
    await github("/branch", { heads: { main: ELSEWHERE } });
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_rb_flight', 'Ship it', 'x', ?, ?, 'review', 1, 1, 1)", r.requester.id, r.admin.id);
      sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_called_at, created_at, updated_at) VALUES ('tsk_rb_flight', ?, 20, 1, 'requested', 3, 1, 1)", REPO_ID);
    });
    expect(refused(await ask(r))).toEqual([503, "release_branch_unverified"]);
    expect(await finding(r)).toEqual([]);
  });

  it("fails closed as release_branch_unverified when GitHub doesn't answer as a ref, writing nothing", async () => {
    for (const fault of [500, 403, "not_a_commit"]) {
      const r = await room();
      await github("/fault", { ref: fault });
      const before = await written(r);
      expect(refused(await ask(r)), String(fault)).toEqual([503, "release_branch_unverified"]);
      expect(await written(r)).toBe(before);
      expect(await finding(r)).toEqual([]);
      await github("/fault", {});
    }
  });

  it("compares the live release's commit with the candidate: one it holds is recorded, one it doesn't is release_would_discard_live (RB-05)", async () => {
    const holds = await room();
    await live(holds, SPANISH);
    await syncBranch(holds.room);
    const asked = await ask(holds);
    expect(asked.status, asked.text).toBe(200);
    expect(await compares()).toEqual([`/repositories/${REPO_ID}/compare/${SPANISH}...${KHMER}?per_page=1`]);
    expect(await all(holds.room, "SELECT live_release_id, contains_live FROM release_candidate")).toEqual([{ live_release_id: `rel_${"9d".repeat(16)}`, contains_live: 1 }]);

    const lacks = await room();
    await live(lacks, ELSEWHERE);
    // GitHub knows both commits, and neither holds the other.
    await github("/branch", { history: { [ELSEWHERE]: [], [KHMER]: [SPANISH] } });
    const before = await written(lacks);
    expect(refused(await ask(lacks))).toEqual([409, "release_would_discard_live"]);
    expect(await written(lacks)).toBe(before);
    // A compare GitHub can't answer decides nothing.
    await github("/fault", { compare: 502 });
    expect(refused(await ask(lacks))).toEqual([503, "release_branch_unverified"]);
    await github("/fault", {});
  });

  it("holds a rollback to none of it, and reads nothing for one", async () => {
    const r = await room();
    await live(r, SPANISH);
    await github("/branch", { heads: { main: ELSEWHERE } });
    const answer = await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.room}/releases/rel_${"9d".repeat(16)}/rollback`, {}));
    // Whatever a rollback answers of its own, it isn't a branch refusal, and GitHub's branch wasn't read.
    expect(["release_branch_unexpected", "release_branch_unverified", "release_would_discard_live"]).not.toContain(answer.code);
    expect(await refs()).toEqual([]);
  });
});

describe("the release candidate read (getReleaseCandidate)", () => {
  it("names the branch, the room's head, its task and the tasks since the live release, ready once GitHub agrees", async () => {
    const r = await room();
    await live(r, SPANISH);
    await syncBranch(r.room);
    const read = await candidate(r);
    expect(read.status, read.text).toBe(200);
    expect(read.body).toEqual({
      branch: "main", sha: KHMER, task_id: "tsk_rb_khmer", task_ids_since_live: ["tsk_rb_khmer"], live_release_id: `rel_${"9d".repeat(16)}`,
      verified_at: expect.any(Number), state: "ready",
    });
    // Kept a while for the room: a second read asks GitHub nothing more.
    const asked = (await refs()).length;
    expect((await candidate(r, r.admin)).body.state).toBe("ready");
    expect((await refs()).length).toBe(asked);
  });

  it("says unexpected, would_discard_live or unverified by what GitHub said, never failing the read", async () => {
    const elsewhere = await room();
    await github("/branch", { heads: { main: ELSEWHERE } });
    expect((await candidate(elsewhere)).body).toMatchObject({ sha: KHMER, state: "unexpected" });

    const discards = await room();
    await live(discards, ELSEWHERE);
    await github("/branch", { history: { [ELSEWHERE]: [], [KHMER]: [SPANISH] } });
    expect((await candidate(discards)).body).toMatchObject({ state: "would_discard_live" });

    const unread = await room();
    await github("/fault", { ref: 500 });
    expect((await candidate(unread)).body).toMatchObject({ sha: KHMER, verified_at: null, state: "unverified" });
    await github("/fault", {});
  });

  it("is for a person in the room who isn't a guest, refusing anyone else before GitHub is read", async () => {
    const r = await room();
    expect(refused(await candidate(r, r.guest))).toEqual([403, "not_allowed"]);
    expect(refused(await candidate(r, { id: "per_rb_outsider", org: "org_rb_outside" }))).toEqual([404, "workspace_not_found"]);
    expect(await calls()).toEqual([]);
    // A member is shown the tasks whose change they are shown; the read is theirs too.
    expect((await candidate(r, r.member)).status).toBe(200);
  });

  it("isn't there while release is switched off", async () => {
    const r = await room();
    const answer = await api(r.owner, "GET", `/v1/workspaces/${r.room}/release-candidate`);
    expect(answer.status).toBe(404);
    expect(await calls()).toEqual([]);
  });
});
