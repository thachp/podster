import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { recordMerges, syncBranch } from "./release-moves";
import { fakeIds } from "./fake-ids";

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

const REPO_ID = fakeIds("release-branch-check").id(0);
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
    expect(answer.body.error.details).toEqual({ candidate_sha: KHMER, reason: "newer_build" });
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

describe("bookkeeping before the rows' decision (the 944 delta review)", () => {
  it("ends a release past its upload's hour before deciding, so a request for its commit reads GitHub once and is accepted, not answered 503 every time", async () => {
    const r = await room();
    const old = `rel_${"7e".repeat(16)}`;
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO app_label (label, current, created_at) VALUES ('rbstalerbstalerbstalerbst', 1, 1)");
      sql.exec(`INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, upload_started_at, updated_at)
        VALUES (?, ?, 'uploading', 'rbstalerbstalerbstalerbst', 3, 2, 'tsk_rb_khmer', ?, ?, ?, 1, ?, 1, ?, ?)`, old, KHMER, `rbstalerbstalerbstalerbst.${old}`, old, r.requester.id, r.owner.id, T - 2 * 60 * 60 * 1000, T - 2 * 60 * 60 * 1000);
    });
    const answer = await ask(r);
    expect(answer.status, answer.text).toBe(200);
    expect(await refs()).toEqual([`/repositories/${REPO_ID}/git/ref/heads/main`]);
    expect(await all(r.room, "SELECT state, failure_code FROM release WHERE id = ?", old)).toEqual([{ state: "failed", failure_code: "release_upload_expired" }]);
  });
});

describe("no reads for a request the rows refuse (the security review of PR 944, F1)", () => {
  const askKeyed = (r: Room, key: string, sha = KHMER) => switchedOn(async () => {
    const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(r.requester), "idempotency-key": key };
    const res = await SELF.fetch(`https://api.internal/v1/workspaces/${r.room}/releases`, { method: "POST", headers, body: JSON.stringify({ task_id: "tsk_rb_khmer", commit_sha: sha }) });
    return { status: res.status, body: (await res.json()) as any };
  });

  it("spends no read on a commit already pending, past the day's limit, or a replay of a stored answer", async () => {
    const r = await room();
    const first = await askKeyed(r, "rb-f1-first");
    expect(first.status).toBe(200);
    const spent = (await refs()).length;
    // Pending: the same commit already awaits approval.
    const pending = await ask(r);
    expect([pending.status, pending.body?.error?.code]).toEqual([409, "release_pending"]);
    expect((await refs()).length).toBe(spent);
    // A replay of the first, under its key: its stored answer, and GitHub isn't asked.
    const again = await askKeyed(r, "rb-f1-first");
    expect([again.status, again.body.id]).toEqual([200, first.body.id]);
    expect((await refs()).length).toBe(spent);
    // Past the day's 20 asks.
    const limited = await room();
    await inRoom(limited.room, (sql) => {
      sql.exec("INSERT OR IGNORE INTO app_label (label, current, created_at) VALUES ('rblimitrblimitrblimitrbli', 1, 1)");
      for (let i = 0; i < 20; i++) sql.exec("INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, requested_by, requested_at, declined_by, declined_at, updated_at) VALUES (?, ?, 'declined', 'rblimitrblimitrblimitrbli', 3, 2, 'tsk_rb_spanish', ?, ?, ?, ?, ?)", `rel_${i.toString(16).padStart(2, "0").repeat(16)}`, SPANISH, limited.requester.id, T, limited.owner.id, T, T);
    });
    const over = await ask(limited);
    expect([over.status, over.code]).toEqual([429, "release_limit"]);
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
      branch: "main", sha: KHMER, preview_sha: KHMER, task_id: "tsk_rb_khmer", task_ids_since_live: ["tsk_rb_khmer"], live_task_ids: ["tsk_rb_spanish"], live_release_id: `rel_${"9d".repeat(16)}`,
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

  it("reuses a request's compare and doesn't compare again, and keeps an unread answer a while (F2)", async () => {
    const r = await room();
    await live(r, SPANISH);
    await syncBranch(r.room);
    expect((await ask(r)).status).toBe(200);
    const compared = (await compares()).length;
    expect((await candidate(r)).body.state).toBe("ready");
    expect((await compares()).length).toBe(compared);

    const down = await room();
    await github("/fault", { ref: 500 });
    try {
      expect((await candidate(down)).body.state).toBe("unverified");
      const asked = (await refs()).length;
      expect((await candidate(down)).body.state).toBe("unverified");
      expect((await refs()).length).toBe(asked);
    } finally {
      await github("/fault", {});
    }
  });

  // What the live release carries (live_task_ids, for Ship's step 1; the review of PR 984).
  it("names a carried task only to whoever is shown its change", async () => {
    const r = await room();
    await live(r, KHMER);
    expect((await candidate(r)).body.live_task_ids).toEqual(["tsk_rb_khmer", "tsk_rb_spanish"]);
    // The member has no access grant and is no party to either task: shown neither change, named neither.
    expect((await candidate(r, r.member)).body.live_task_ids).toEqual([]);
    await inRoom(r.room, (sql) => sql.exec("UPDATE task SET assignee_id = ? WHERE id = 'tsk_rb_khmer'", r.member.id));
    expect((await candidate(r, r.member)).body.live_task_ids).toEqual(["tsk_rb_khmer"]);
  });

  it("leaves out an ambiguous move before what's live came from, and names none when that move is the ambiguous one", async () => {
    const r = await room();
    await live(r, KHMER);
    await inRoom(r.room, (sql) => sql.exec("UPDATE release_branch_move SET kind = 'ambiguous', sha = NULL WHERE branch_role = 'preview' AND task_id = 'tsk_rb_spanish'"));
    expect((await candidate(r)).body.live_task_ids).toEqual(["tsk_rb_khmer"]);
    await inRoom(r.room, (sql) => sql.exec("UPDATE release_branch_move SET kind = 'ambiguous', sha = NULL WHERE branch_role = 'preview' AND task_id = 'tsk_rb_khmer'"));
    expect((await candidate(r)).body.live_task_ids).toEqual([]);
  });

  it("after a go-back, names only the merges up to the commit gone back to", async () => {
    const r = await room();
    const LABEL = "rblabelrblabelrblabelrblab";
    const [first, second, back] = ["01", "02", "03"].map((n) => `rel_${n.repeat(16)}`);
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO app_label (label, current, created_at) VALUES (?, 1, 1)", LABEL);
      const insert = `INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, served_at, finished_at, updated_at)
        VALUES (?, ?, ?, ?, 3, 2, ?, ?, ?, ?, 1, ?, 1, 1, ?, 1)`;
      sql.exec(insert, first, SPANISH, "replaced", LABEL, "tsk_rb_spanish", `${LABEL}.${first}`, first, r.requester.id, r.owner.id, 2);
      sql.exec(insert, second, KHMER, "replaced", LABEL, "tsk_rb_khmer", `${LABEL}.${second}`, second, r.requester.id, r.owner.id, 3);
      sql.exec(insert, back, SPANISH, "served", LABEL, "tsk_rb_spanish", `${LABEL}.${first}`, first, r.requester.id, r.owner.id, null);
      sql.exec("INSERT INTO release_rollback (release_id, rollback_to) VALUES (?, ?)", back, first);
    });
    const read = await candidate(r);
    expect([read.body.live_release_id, read.body.live_task_ids]).toEqual([back, ["tsk_rb_spanish"]]);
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

describe("an approval reads GitHub only for a release awaiting approval with Ship on (F3)", () => {
  it("reads nothing for a release already declined, or while Ship is off", async () => {
    const r = await room();
    const asked = await ask(r);
    expect(asked.status).toBe(200);
    const spent = (await refs()).length;
    await inRoom(r.room, (sql) => void sql.exec("UPDATE release SET state = 'declined', declined_by = ?, declined_at = 1 WHERE id = ?", r.owner.id, asked.body.id));
    const declined = await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.room}/releases/${asked.body.id}/approve`));
    expect(declined.code).toBe("invalid_transition");
    expect((await refs()).length).toBe(spent);
    const off = await room();
    const waiting = await ask(off);
    const before = (await refs()).length;
    await inRoom(off.room, (sql) => void sql.exec("INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1)", off.owner.id));
    const refused = await switchedOn(() => api(off.owner, "POST", `/v1/workspaces/${off.room}/releases/${waiting.body.id}/approve`));
    expect(refused.code).toBe("ship_off");
    expect((await refs()).length).toBe(before);
  });
});

describe("a request naming the Release branch's head (issue 835, slice R5; the design's 3.1)", () => {
  const askHead = (r: Room, expected: string, who: Who = r.requester, extra: object = {}) =>
    switchedOn(() => api(who, "POST", `/v1/workspaces/${r.room}/releases`, { candidate: "release_branch_head", expected_sha: expected, ...extra }));
  const PROMOTED = "d4".repeat(20);
  const PROMOTION = `prm_${"4".repeat(32)}`;
  /** A separate Release branch started at Khmer's merge, then a promotion whose merge commit is the branch's head. */
  const promoted = async (r: Room) => {
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO release_branches (singleton, release_branch, state, set_by, set_at) VALUES (1, 'release', 'ready', ?, 2)", r.owner.id);
      sql.exec("INSERT INTO release_branch_setup (singleton, covered, moving, releasing, start_sha, passes, updated_at) VALUES (1, 'release', 0, 'release', ?, 0, 2)", KHMER);
      sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, recorded_at) VALUES ('release', ?, 'start', 3)", KHMER);
      sql.exec("INSERT INTO release_promotion (id, expected_sha, pr_number, merge_sha, state, requested_by, requested_at, updated_at) VALUES (?, ?, 5, ?, 'merged', ?, 4, 4)", PROMOTION, KHMER, PROMOTED, r.owner.id);
      sql.exec("INSERT INTO release_promotion_job (promotion_id, provider_repo_id, config_version, release_before, passes, updated_at) VALUES (?, ?, 3, ?, 0, 4)", PROMOTION, REPO_ID, KHMER);
      sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, promotion_id, recorded_at) VALUES ('release', ?, 'promotion', ?, 4)", PROMOTED, PROMOTION);
    });
    await syncBranch(r.room);
  };

  it("records the head the person saw, its task named when it is a task's merge", async () => {
    const r = await room();
    const answer = await askHead(r, KHMER);
    expect(answer.status, answer.text).toBe(200);
    expect(await all(r.room, "SELECT task_id, commit_sha FROM release WHERE id = ?", answer.body.id)).toEqual([{ task_id: "tsk_rb_khmer", commit_sha: KHMER }]);
    expect(await refs()).toEqual([`/repositories/${REPO_ID}/git/ref/heads/main`]);
  });

  it("refuses a head that moved on the room's rows alone, naming the head, and a body mixing the two forms", async () => {
    const r = await room();
    const before = await written(r);
    const stale = await askHead(r, SPANISH);
    expect([stale.status, stale.code, stale.body.error.details?.candidate_sha]).toEqual([409, "release_candidate_stale", KHMER]);
    for (const extra of [{ task_id: "tsk_rb_khmer" }, { commit_sha: KHMER }]) {
      const mixed = await askHead(r, KHMER, r.requester, extra);
      expect([mixed.status, mixed.code], JSON.stringify(extra)).toEqual([400, "invalid_argument"]);
    }
    const wrong = await switchedOn(() => api(r.requester, "POST", `/v1/workspaces/${r.room}/releases`, { candidate: "preview_branch_head", expected_sha: KHMER }));
    expect([wrong.status, wrong.code]).toEqual([400, "invalid_argument"]);
    expect(await calls()).toEqual([]);
    expect(await written(r)).toBe(before);
  });

  it("releases a promotion's merge commit, which no task names, and refuses the Preview branch's head", async () => {
    const r = await room();
    await promoted(r);
    // Khmer's merge is still on the Preview branch, but the Release branch moved past it: stale, naming the promotion.
    const byTask = await ask(r);
    expect([byTask.status, byTask.code, byTask.body.error.details]).toEqual([409, "release_candidate_stale", { candidate_sha: PROMOTED, reason: "newer_build" }]);
    const answer = await askHead(r, PROMOTED);
    expect(answer.status, answer.text).toBe(200);
    expect(await all(r.room, "SELECT task_id, commit_sha FROM release WHERE id = ?", answer.body.id)).toEqual([{ task_id: null, commit_sha: PROMOTED }]);
    expect(await refs()).toEqual([`/repositories/${REPO_ID}/git/ref/heads/release`]);
    // The candidate read names it, with Khmer's task among those it holds, and the branch it comes from.
    const read = await candidate(r);
    expect(read.body).toMatchObject({ branch: "release", sha: PROMOTED, preview_sha: KHMER, task_id: null, state: "ready" });
    expect(read.body.task_ids_since_live).toEqual(["tsk_rb_khmer", "tsk_rb_spanish"]);
    // Its approval's recheck takes the promotion's record as the commit's, in a room requiring a person reviewer too.
    await inRoom(r.room, (sql) => sql.exec("UPDATE workspace SET require_person_review = 1"));
    const approved = await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.room}/releases/${answer.body.id}/approve`));
    expect(approved.status, approved.text).toBe(200);
    expect(approved.body).toMatchObject({ commit_sha: PROMOTED, state: "queued", failure_code: null });
  });

  it("doesn't let a promotion launder a task whose review the room's rule no longer accepts (ruling 46)", async () => {
    // A private room with person review off; an agent reviewed Khmer; Khmer merged and was promoted. Then the room was made
    // public, which turns person review on.
    const r = await room();
    await inRoom(r.room, (sql) => sql.exec("UPDATE task_change SET reviewer_id = 'agt_rb_reviewer' WHERE task_id = 'tsk_rb_khmer'"));
    await promoted(r);
    const before = await askHead(r, PROMOTED);
    expect(before.status, before.text).toBe(200);
    await inRoom(r.room, (sql) => sql.exec("UPDATE workspace SET require_person_review = 1"));
    // Its approval's recheck ends the waiting release, by the task form's own code.
    const approved = await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.room}/releases/${before.body.id}/approve`));
    expect(approved.body).toMatchObject({ state: "failed", failure_code: "reviewer_rule_changed" });
    // And a new request is refused, asking GitHub nothing more.
    const spent = (await refs()).length;
    const again = await askHead(r, PROMOTED);
    expect([again.status, again.code]).toEqual([409, "reviewer_rule_changed"]);
    expect((await refs()).length).toBe(spent);
  });

  it("refuses a head that isn't Podster's", async () => {
    const r = await room();
    await promoted(r);
    await inRoom(r.room, (sql) => sql.exec("UPDATE release_promotion SET state = 'failed', merge_sha = NULL, reason = 'promotion_not_merged'"));
    const answer = await askHead(r, PROMOTED);
    expect([answer.status, answer.code]).toEqual([409, "commit_not_releasable"]);
    expect(await calls()).toEqual([]);
  });
});

// Issue 951: on staging, with "Merge when approved" on, a person approved a task and Podster merged it, but a release of
// that merge was refused `release_candidate_stale`, naming an older merge. The room had a separate Release branch, set up
// at the older merge, and the approved merge was on the Preview branch only, as the design says; the answer just didn't
// say so. And an approval completes the task before the room's job has read its merge back, so a request in that window
// was refused as never releasable.
describe("a release of an approved merge, confirmed or not yet (issue 951)", () => {
  const FRENCH = "e5".repeat(20);
  const PROMOTED = "f6".repeat(20);
  const PROMOTION = `prm_${"6".repeat(32)}`;
  /** A third task, French, approved, whose merge Podster asked for and hasn't confirmed: its merge state and nothing else. */
  const approvedFrench = (r: Room, state: "requested" | "outcome_unknown") => inRoom(r.room, (sql) => {
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_rb_french', 'French', 'x', ?, ?, 'completed', 1, 1, 1)", r.requester.id, r.admin.id);
    sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_called_at, reviewer_id, created_at, updated_at) VALUES ('tsk_rb_french', ?, 11, 1, ?, 3, ?, 1, 1)", REPO_ID, state, r.admin.id);
  });
  /** The room's job confirms French's merge: what `finish_succeeded` records, and the move it writes. */
  const confirmFrench = async (r: Room) => {
    await inRoom(r.room, (sql) => {
      sql.exec("UPDATE task_change SET merge_state = 'succeeded', merge_sha = ?, merge_finished_at = 4 WHERE task_id = 'tsk_rb_french'", FRENCH);
      recordMerges(sql);
    });
    await syncBranch(r.room);
  };
  const askFrench = (r: Room) => ask(r, FRENCH, "tsk_rb_french");

  for (const state of ["requested", "outcome_unknown"] as const) {
    it(`answers merge_not_confirmed while the merge is ${state}, writing nothing and asking GitHub nothing`, async () => {
      const r = await room();
      await approvedFrench(r, state);
      const before = await written(r);
      const answer = await askFrench(r);
      expect(refused(answer)).toEqual([409, "merge_not_confirmed"]);
      expect(await calls()).toEqual([]);
      expect(await written(r)).toBe(before);
      // The candidate is still the newest confirmed merge, and the read says so.
      expect((await candidate(r)).body).toMatchObject({ sha: KHMER, task_id: "tsk_rb_khmer" });
    });
  }

  it("makes the confirmed merge the candidate at once, and a request for it waits for a person's approval", async () => {
    const r = await room();
    await approvedFrench(r, "requested");
    expect(refused(await askFrench(r))).toEqual([409, "merge_not_confirmed"]);
    await confirmFrench(r);
    // No hourly or daily read is needed: the confirmation's own move is the candidate.
    expect((await candidate(r)).body).toMatchObject({ sha: FRENCH, task_id: "tsk_rb_french", state: "ready" });
    const asked = await askFrench(r);
    expect(asked.status, asked.text).toBe(200);
    expect(asked.body).toMatchObject({ commit_sha: FRENCH, state: "awaiting_approval", approved_by: null });
    // Nothing is queued, uploaded or served until a person approves it.
    expect(await all(r.room, "SELECT state, approved_by FROM release")).toEqual([{ state: "awaiting_approval", approved_by: null }]);
    // An older merge, and a commit no task of the room names, are still refused.
    const older = await ask(r);
    expect([older.status, older.code, older.body.error.details]).toEqual([409, "release_candidate_stale", { candidate_sha: FRENCH, reason: "newer_build" }]);
    const unrelated = await ask(r, ELSEWHERE, "tsk_rb_french");
    expect(refused(unrelated)).toEqual([409, "commit_not_releasable"]);
  });

  it("says not_promoted for a confirmed merge the separate Release branch hasn't taken in, and names the branch's head", async () => {
    const r = await room();
    // The staging room: the Release branch set up at Khmer's merge, then French approved and merged on the Preview branch.
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO release_branches (singleton, release_branch, state, set_by, set_at) VALUES (1, 'release', 'ready', ?, 2)", r.owner.id);
      sql.exec("INSERT INTO release_branch_setup (singleton, covered, moving, releasing, start_sha, passes, updated_at) VALUES (1, 'release', 0, 'release', ?, 0, 2)", KHMER);
      sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, recorded_at) VALUES ('release', ?, 'start', 3)", KHMER);
    });
    await approvedFrench(r, "requested");
    await confirmFrench(r);
    await inRoom(r.room, (sql) => sql.exec("DELETE FROM release_branch_move WHERE branch_role = 'release' AND task_id = 'tsk_rb_french'"));
    await syncBranch(r.room);
    const before = await written(r);
    const byTask = await askFrench(r);
    expect([byTask.status, byTask.code, byTask.body.error.details]).toEqual([409, "release_candidate_stale", { candidate_sha: KHMER, reason: "not_promoted" }]);
    const byHead = await switchedOn(() => api(r.requester, "POST", `/v1/workspaces/${r.room}/releases`, { candidate: "release_branch_head", expected_sha: FRENCH }));
    expect([byHead.status, byHead.code, byHead.body.error.details]).toEqual([409, "release_candidate_stale", { candidate_sha: KHMER, reason: "not_promoted" }]);
    // Spanish is on the Release branch already, under Khmer: a newer build is there.
    expect((await ask(r, SPANISH, "tsk_rb_spanish")).body.error.details).toEqual({ candidate_sha: KHMER, reason: "newer_build" });
    expect(await calls()).toEqual([]);
    expect(await written(r)).toBe(before);
    // The candidate read shows both heads, so Ship can offer to promote.
    expect((await candidate(r)).body).toMatchObject({ branch: "release", sha: KHMER, preview_sha: FRENCH });

    // Once a promotion has carried French, its merge commit is the candidate, and French's own merge is an older build.
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO release_promotion (id, expected_sha, pr_number, merge_sha, state, requested_by, requested_at, updated_at) VALUES (?, ?, 12, ?, 'merged', ?, 5, 5)", PROMOTION, FRENCH, PROMOTED, r.owner.id);
      sql.exec("INSERT INTO release_promotion_job (promotion_id, provider_repo_id, config_version, release_before, passes, updated_at) VALUES (?, ?, 3, ?, 0, 5)", PROMOTION, REPO_ID, KHMER);
      sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, promotion_id, recorded_at) VALUES ('release', ?, 'promotion', ?, 5)", PROMOTED, PROMOTION);
    });
    await syncBranch(r.room);
    expect((await askFrench(r)).body.error.details).toEqual({ candidate_sha: PROMOTED, reason: "newer_build" });
    const promoted = await switchedOn(() => api(r.requester, "POST", `/v1/workspaces/${r.room}/releases`, { candidate: "release_branch_head", expected_sha: PROMOTED }));
    expect(promoted.status, promoted.text).toBe(200);
    expect(promoted.body.state).toBe("awaiting_approval");

    // What's live carries, for Ship's step 1 (issue 951's staging check): once the promotion that took French in is live,
    // French, Khmer and Spanish; with the branch's start live instead, French, merged on the Preview branch after it and
    // not promoted, isn't carried.
    expect((await candidate(r)).body.live_task_ids).toEqual([]);
    await inRoom(r.room, (sql) => sql.exec("UPDATE release SET state = 'served', script_name = label || '.' || id, script_release_id = id, approved_by = ?, approved_at = 6 WHERE id = ?", r.owner.id, promoted.body.id));
    expect((await candidate(r)).body.live_task_ids).toEqual(["tsk_rb_french", "tsk_rb_khmer", "tsk_rb_spanish"]);
    await inRoom(r.room, (sql) => sql.exec("UPDATE release SET commit_sha = ? WHERE id = ?", KHMER, promoted.body.id));
    expect((await candidate(r)).body.live_task_ids).toEqual(["tsk_rb_khmer", "tsk_rb_spanish"]);
  });

  it("says head_unknown, naming no candidate, while the room's newest move names no head", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES ('preview', NULL, 'ambiguous', 'tsk_rb_khmer', 9), ('release', NULL, 'ambiguous', 'tsk_rb_khmer', 9)"));
    const answer = await ask(r);
    expect([answer.status, answer.code, answer.body.error.details]).toEqual([409, "release_candidate_stale", { reason: "head_unknown" }]);
  });
});
