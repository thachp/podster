import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// Design and the Demo site, slice G4b-1 (issue 979, docs/spec/DESIGN-DEMO.md; rulings 71, 72 and 78): publishing a
// revision, making one current and retiring one record their requests and the Demo job's work, behind `DESIGN_DEMOS`; the
// job itself (GitHub reads, uploads to the Demo namespace) is slice G4b-2's, so nothing here reads GitHub or uploads, and
// served revisions are written directly. The design task's review approves the served draft its submission built, a
// Demo grant ends in its holder's departure's own transaction, the task read's design references follow the source task's
// visibility, and the owner and human admins are told of Demo events. Nothing here has run against staging.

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
  if (method !== "GET") headers["idempotency-key"] = `dsr-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());

/** `DESIGN_DEMOS` switched on for the test Worker while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_design_demos_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_design_demos_on").run(); }
}

const AGENT: Who = { id: "agt_dsr_designer", org: "org_dsr_agents", kind: "agent" };
const DOMAIN = "apps-test.example";
let rooms = 0;
const made: string[] = [];

type Room = { room: string; owner: Who; admin: Who; member: Who; guest: Who; outsider: Who };
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_dsr_${n}`;
  const owner: Who = { id: `per_dsr_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Design revisions" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_dsr_adm_${n}`, org };
  const member: Who = { id: `per_dsr_mem_${n}`, org };
  const guest: Who = { id: `per_dsr_gst_${n}`, org };
  const outsider: Who = { id: `per_dsr_out_${n}`, org: `org_dsr_out_${n}` };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    grant(member, "all_create");
    add(guest, "person", "guest");
    grant(guest, "own");
    add(AGENT, "agent", "member");
    grant(AGENT, "all_create");
    // A design task the agent was given, and one nobody limited sees.
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_dsr_design', 'Mock up checkout', 'x', ?, ?, ?, 'accepted', 4, 1, 1)", owner.id, AGENT.id, owner.id);
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_dsr_other', 'Build checkout', 'x', ?, ?, 'open', 2, 1, 1)", owner.id, owner.id);
  });
  return { room: id, owner, admin, member, guest, outsider };
}

const path = (r: Room, rest: string) => `/v1/workspaces/${r.room}${rest}`;
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const policyVersion = async (r: Room) => (await api(r.owner, "GET", `/v1/workspaces/${r.room}`)).body.policy_version as number;
const setDesign = async (r: Room, on: boolean, who: Who = r.owner) => api(who, "PUT", path(r, "/design/settings"), { policy_version: await policyVersion(r), enabled: on });
const demo = (r: Room, who: Who = r.owner) => api(who, "GET", path(r, "/demo"));
const setAccess = async (r: Room, access: string, who: Who = r.owner, version?: number) =>
  api(who, "PUT", path(r, "/demo/access"), { version: version ?? (await demo(r)).body.version, access });
const events = (r: Room, type: string) => all(r.room, "SELECT actor_id, task_id, subject_id FROM event WHERE type = ? ORDER BY seq", type);

const rev = (n: number) => `drv_${String(n).padStart(2, "0").repeat(16)}`;
const SHA = "ab".repeat(20);
const TREE = "cd".repeat(20);
const BLD = `bld_${"ef".repeat(16)}`;
/** A served draft's expiry, 30 days on, far from any test's clock. */
const FUTURE = 4_000_000_000_000;
/** Revisions as slice G4b's job would leave them: a served draft of the design task, an approved one, a draft of the hidden
 *  task, one of the default branch made current, and a failed one. */
async function revisions(r: Room) {
  await inRoom(r.room, (sql) => {
    const put = (id: string, label: string | null, task: string | null, source: string, state: string) =>
      sql.exec(`INSERT INTO demo_revision (id, commit_sha, mockup_tree_sha, build_id, label, task_id, submission_no, source, state, requested_by, requested_at, served_at, approved_at, failure_code, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, SHA, state === "failed" ? null : TREE, state === "failed" ? null : BLD, label ?? `dsrfail${id.slice(4, 8)}`, task, task ? 1 : null, source, state, AGENT.id,
        Number(id.slice(4, 6)), state === "failed" ? null : 5, state === "approved" ? 6 : null, state === "failed" ? "demo_path_outside" : null, source === "draft" && state === "served" ? FUTURE : null);
    put(rev(1), "dsrdraft", "tsk_dsr_design", "draft", "served");
    put(rev(2), "dsrapproved", "tsk_dsr_design", "draft", "approved");
    put(rev(3), "dsrhidden", "tsk_dsr_other", "draft", "served");
    put(rev(4), "dsrmain1", null, "default_branch", "served");
    put(rev(5), null, "tsk_dsr_design", "draft", "failed");
    sql.exec("INSERT INTO demo_config (singleton, access, main_label, current_revision_id, version, set_by, set_at) VALUES (1, 'room', 'dsrmain', ?, 1, ?, 1)", rev(4), r.owner.id);
  });
}

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_dsr_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

const publish = (r: Room, who: Who, body: unknown) => api(who, "POST", path(r, "/demo/revisions"), body);
const current = (r: Room, who: Who, id: string) => api(who, "POST", path(r, `/demo/revisions/${id}/current`));
const retire = (r: Room, who: Who, id: string) => api(who, "POST", path(r, `/demo/revisions/${id}/retire`));
const COMMIT = "12".repeat(20);
const told = (r: Room, type: string) => all(r.room, "SELECT o.recipient_principal_id AS who FROM outbox o JOIN event e ON e.id = o.event_id WHERE e.type = ? ORDER BY o.recipient_principal_id", type);
const grant = (r: Room, principal: string) => api(r.owner, "PUT", path(r, `/demo/grants/${principal}`));

describe("Design and the Demo site, slice G4b-1 (issue 979)", () => {
  it("answers publish, current and retire as unknown paths while DESIGN_DEMOS is off", async () => {
    const r = await room();
    expect(refused(await publish(r, r.owner, { default_branch_commit: COMMIT }))).toEqual([404, "not_found"]);
    expect(refused(await current(r, r.owner, rev(1)))).toEqual([404, "not_found"]);
    expect(refused(await retire(r, r.owner, rev(1)))).toEqual([404, "not_found"]);
  });

  it("publishes: the owner from the default branch; a grant holder only for their accepted task; records the job, no upload", () => switchedOn(async () => {
    const r = await room();
    expect(refused(await publish(r, r.owner, { default_branch_commit: COMMIT }))).toEqual([409, "design_off"]);
    await setDesign(r, true);
    const made = await publish(r, r.owner, { default_branch_commit: COMMIT });
    expect(made.status).toBe(200);
    expect(made.body.state).toBe("requested");
    const id = made.body.revision_id as string;
    expect(id).toMatch(/^drv_[0-9a-f]{32}$/);
    expect(await all(r.room, "SELECT source, state, commit_sha, task_id, requested_by FROM demo_revision WHERE id = ?", id)).toEqual([{ source: "default_branch", state: "requested", commit_sha: COMMIT, task_id: null, requested_by: r.owner.id }]);
    expect(await all(r.room, "SELECT kind, attempts FROM demo_job WHERE revision_id = ?", id)).toEqual([{ kind: "upload", attempts: 0 }]);
    // Told to the human admin, not to the owner who asked.
    expect(await told(r, "demo.revision_requested")).toEqual([{ who: r.admin.id }]);
    // A malformed commit, or both forms at once, or a folder: refused.
    for (const body of [{ default_branch_commit: "12".repeat(19) }, { default_branch_commit: "AB".repeat(20) }, { default_branch_commit: "ab".repeat(32) },
      { default_branch_commit: COMMIT, task_id: "tsk_dsr_design" }, { default_branch_commit: COMMIT, path: "site" }]) {
      expect(refused(await publish(r, r.owner, body)), JSON.stringify(body)).toEqual([400, "invalid_argument"]);
    }
    // The agent: assigned and accepted, but without a grant, refused; with one, a draft of its own task only.
    const draft = { task_id: "tsk_dsr_design", commit_sha: COMMIT };
    expect(refused(await publish(r, AGENT, draft))).toEqual([403, "not_allowed"]);
    await grant(r, AGENT.id);
    const agentDraft = await publish(r, AGENT, draft);
    expect([agentDraft.status, agentDraft.body.state]).toEqual([200, "requested"]);
    expect(await all(r.room, "SELECT source, task_id FROM demo_revision WHERE id = ?", agentDraft.body.revision_id)).toEqual([{ source: "draft", task_id: "tsk_dsr_design" }]);
    expect(refused(await publish(r, AGENT, { task_id: "tsk_dsr_other", commit_sha: COMMIT }))).toEqual([403, "not_allowed"]);
    expect(refused(await publish(r, AGENT, { default_branch_commit: COMMIT }))).toEqual([403, "not_allowed"]);
    // A member with no grant, and a guest who can't see the task.
    expect(refused(await publish(r, r.member, draft))).toEqual([403, "not_allowed"]);
    expect(refused(await publish(r, r.guest, draft))).toEqual([404, "task_not_found"]);
    // The reviewer of a waiting submission may publish exactly that submission's commit.
    await inRoom(r.room, (sql) => {
      sql.exec("UPDATE task SET status = 'submitted', reviewer_id = ?, submission_no = 1, submission_commit = ? WHERE id = 'tsk_dsr_other'", r.member.id, COMMIT);
      sql.exec("INSERT INTO submission (task_id, submission_no, task_version, commit_sha, submitted_by, submitted_org, created_at) VALUES ('tsk_dsr_other', 1, 2, ?, ?, ?, 1)", COMMIT, r.owner.id, r.owner.org);
    });
    expect(refused(await publish(r, r.member, { task_id: "tsk_dsr_other", commit_sha: "34".repeat(20) }))).toEqual([403, "not_allowed"]);
    const reviewed = await publish(r, r.member, { task_id: "tsk_dsr_other", commit_sha: COMMIT });
    expect(reviewed.status).toBe(200);
    expect(await all(r.room, "SELECT submission_no FROM demo_revision WHERE id = ?", reviewed.body.revision_id)).toEqual([{ submission_no: 1 }]);
    // Nothing went to GitHub or the content provider: every revision is still only asked for.
    expect(await all(r.room, "SELECT DISTINCT state FROM demo_revision")).toEqual([{ state: "requested" }]);
  }));

  it("holds the room's limits: 20 publishes a UTC day and 100 kept revisions", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    const now = Date.now();
    await inRoom(r.room, (sql) => {
      for (let n = 0; n < 20; n++) sql.exec("INSERT INTO demo_revision (id, commit_sha, label, source, state, requested_by, requested_at, failure_code) VALUES (?, ?, ?, 'default_branch', 'failed', ?, ?, 'demo_path_outside')", `drv_${(0xb000 + n).toString(16).repeat(8)}`, SHA, `dsrlim${n}`, r.owner.id, now - 1000);
    });
    expect(refused(await publish(r, r.owner, { default_branch_commit: COMMIT }))).toEqual([429, "demo_limit"]);
    await inRoom(r.room, (sql) => {
      sql.exec("UPDATE demo_revision SET requested_at = 1");
      for (let n = 20; n < 100; n++) sql.exec("INSERT INTO demo_revision (id, commit_sha, label, source, state, requested_by, requested_at) VALUES (?, ?, ?, 'default_branch', 'requested', ?, 1)", `drv_${(0xb000 + n).toString(16).repeat(8)}`, SHA, `dsrlim${n}`, r.owner.id);
    });
    // 80 kept (the 20 failed don't count): room for 20 more.
    await inRoom(r.room, (sql) => { for (let n = 100; n < 120; n++) sql.exec("INSERT INTO demo_revision (id, commit_sha, label, source, state, requested_by, requested_at) VALUES (?, ?, ?, 'default_branch', 'requested', ?, 1)", `drv_${(0xb000 + n).toString(16).repeat(8)}`, SHA, `dsrlim${n}`, r.owner.id); });
    expect(refused(await publish(r, r.owner, { default_branch_commit: COMMIT }))).toEqual([429, "demo_revisions_full"]);
  }));

  it("makes an approved or default-branch revision current by the job's switch, and retires one no task references", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    expect(refused(await current(r, r.owner, rev(1)))).toEqual([409, "invalid_transition"]);
    expect(refused(await current(r, r.owner, rev(5)))).toEqual([409, "invalid_transition"]);
    expect(refused(await current(r, r.owner, rev(9)))).toEqual([404, "demo_not_found"]);
    for (const who of [r.member, r.guest, AGENT]) expect(refused(await current(r, who, rev(2))), who.id).toEqual([403, "not_allowed"]);
    expect((await current(r, r.admin, rev(2))).body).toEqual({ revision_id: rev(2), state: "switching" });
    // The switch is the job's: the current revision changes only once it re-uploads with a matching build (G4b-2).
    expect((await demo(r)).body.current_revision_id).toBe(rev(4));
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_revision SET state = 'served', approved_at = NULL WHERE id = ?", rev(4)));
    expect((await current(r, r.owner, rev(4))).body).toEqual({ revision_id: rev(4), state: "current" });
    // A newer switch replaces the one waiting.
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_config SET current_revision_id = NULL"));
    await current(r, r.owner, rev(4));
    expect(await all(r.room, "SELECT revision_id FROM demo_job WHERE kind = 'current'")).toEqual([{ revision_id: rev(4) }]);
    // Retire: refused while a task references it, and for a revision that isn't served.
    await api(r.owner, "PUT", path(r, "/tasks/tsk_dsr_other/design-refs"), { version: 2, revision_ids: [rev(2)] });
    expect(refused(await retire(r, r.owner, rev(2)))).toEqual([409, "demo_revision_referenced"]);
    expect(refused(await retire(r, r.owner, rev(5)))).toEqual([409, "invalid_transition"]);
    expect(refused(await retire(r, r.member, rev(1)))).toEqual([403, "not_allowed"]);
    // Off, retiring still works: it's a takedown.
    await setDesign(r, false);
    expect(refused(await current(r, r.owner, rev(4)))).toEqual([409, "design_off"]);
    expect((await retire(r, r.owner, rev(4))).body).toEqual({ revision_id: rev(4), state: "retired" });
    expect(await all(r.room, "SELECT state, retired_by FROM demo_revision WHERE id = ?", rev(4))).toEqual([{ state: "retired", retired_by: r.owner.id }]);
    expect(await all(r.room, "SELECT kind FROM demo_job WHERE revision_id = ? ORDER BY kind", rev(4))).toEqual([{ kind: "retire" }]);
    expect(await told(r, "demo.revision_retired")).toEqual([{ who: r.admin.id }]);
  }));

  it("approves the served draft its verified submission built, and nothing else", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    // The design task, submitted with the draft's commit; and the other task's served draft at the same commit.
    await inRoom(r.room, (sql) => {
      sql.exec("UPDATE task SET status = 'submitted', submission_no = 1, submission_commit = ?, version = 5 WHERE id = 'tsk_dsr_design'", SHA);
      sql.exec("INSERT INTO submission (task_id, submission_no, task_version, commit_sha, submitted_by, submitted_org, created_at) VALUES ('tsk_dsr_design', 1, 5, ?, ?, ?, 1)", SHA, AGENT.id, AGENT.org);
    });
    const verified = await api(r.owner, "POST", path(r, "/tasks/tsk_dsr_design/verify"), { version: 5, submission_no: 1 });
    expect(verified.status).toBe(200);
    expect(await all(r.room, "SELECT id, state, expires_at, submission_no FROM demo_revision WHERE id IN (?, ?) ORDER BY id", rev(1), rev(3))).toEqual([
      { id: rev(1), state: "approved", expires_at: null, submission_no: 1 },
      { id: rev(3), state: "served", expires_at: FUTURE, submission_no: 1 },
    ]);
    expect(await told(r, "demo.revision_approved")).toEqual([{ who: AGENT.id }, { who: r.admin.id }].sort((a, b) => a.who.localeCompare(b.who)));
  }));

  it("never approves a draft whose 30 days have passed, even from its own task's review (L1)", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    await inRoom(r.room, (sql) => {
      // The design task's served draft expired yesterday (its expires_at is a past time).
      sql.exec("UPDATE demo_revision SET expires_at = ? WHERE id = ?", Date.now() - 86_400_000, rev(1));
      sql.exec("UPDATE task SET status = 'submitted', submission_no = 1, submission_commit = ?, version = 5 WHERE id = 'tsk_dsr_design'", SHA);
      sql.exec("INSERT INTO submission (task_id, submission_no, task_version, commit_sha, submitted_by, submitted_org, created_at) VALUES ('tsk_dsr_design', 1, 5, ?, ?, ?, 1)", SHA, AGENT.id, AGENT.org);
    });
    expect((await api(r.owner, "POST", path(r, "/tasks/tsk_dsr_design/verify"), { version: 5, submission_no: 1 })).status).toBe(200);
    expect(await all(r.room, "SELECT state FROM demo_revision WHERE id = ?", rev(1))).toEqual([{ state: "served" }]);
    expect(await events(r, "demo.revision_approved")).toEqual([]);
  }));

  it("ends a Demo grant in its holder's departure, so being added again doesn't bring it back", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await grant(r, AGENT.id);
    expect(await all(r.room, "SELECT principal_id FROM demo_grant")).toEqual([{ principal_id: AGENT.id }]);
    const removed = await api(r.owner, "DELETE", path(r, `/members/${AGENT.id}`), { policy_version: await policyVersion(r) });
    expect(removed.status).toBe(200);
    expect(await all(r.room, "SELECT count(*) AS n FROM demo_grant")).toEqual([{ n: 0 }]);
    // Added again: no grant, so publishing its accepted task's draft is refused.
    await inRoom(r.room, (sql) => {
      sql.exec("UPDATE member SET revoked_at = NULL, revocation_reason = NULL WHERE principal_id = ?", AGENT.id);
      sql.exec("UPDATE task SET assignee_id = ?, status = 'accepted' WHERE id = 'tsk_dsr_design'", AGENT.id);
    });
    expect(refused(await publish(r, AGENT, { task_id: "tsk_dsr_design", commit_sha: COMMIT }))).toEqual([403, "not_allowed"]);
  }));

  it("ends a person's Demo grant when they leave the room themselves, and it doesn't come back with them (L5)", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await grant(r, r.member.id);
    await inRoom(r.room, (sql) => sql.exec("UPDATE task SET assignee_id = ?, status = 'accepted' WHERE id = 'tsk_dsr_other'", r.member.id));
    // While it holds the grant and the task, the member may publish its draft.
    expect((await publish(r, r.member, { task_id: "tsk_dsr_other", commit_sha: COMMIT })).status).toBe(200);
    const left = await api(r.member, "POST", path(r, "/leave"), {});
    expect(left.status).toBe(200);
    expect(await all(r.room, "SELECT count(*) AS n FROM demo_grant")).toEqual([{ n: 0 }]);
    await inRoom(r.room, (sql) => {
      sql.exec("UPDATE member SET revoked_at = NULL, revocation_reason = NULL WHERE principal_id = ?", r.member.id);
      sql.exec("UPDATE task SET assignee_id = ?, status = 'accepted' WHERE id = 'tsk_dsr_other'", r.member.id);
    });
    expect(refused(await publish(r, r.member, { task_id: "tsk_dsr_other", commit_sha: COMMIT }))).toEqual([403, "not_allowed"]);
  }));

  it("names a task's design references only where the caller sees their source task, with no host", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_dsr_guest', 'Guest task', 'x', ?, ?, 'open', 1, 1, 1)", r.guest.id, r.owner.id));
    expect((await api(r.owner, "PUT", path(r, "/tasks/tsk_dsr_guest/design-refs"), { version: 1, revision_ids: [rev(2)] })).status).toBe(200);
    const owner = (await api(r.owner, "GET", path(r, "/tasks/tsk_dsr_guest"))).body;
    expect(owner.design_refs).toEqual([{ revision_id: rev(2), commit_sha: SHA, build_id: BLD, path: "mockup/" }]);
    // The guest reads its own task, but not the design task the revision came from.
    const guest = (await api(r.guest, "GET", path(r, "/tasks/tsk_dsr_guest"))).body;
    expect(guest.task.id).toBe("tsk_dsr_guest");
    expect(guest.design_refs).toBeUndefined();
    expect(JSON.stringify(owner)).not.toMatch(/dsr(approved|main)|apps-test/);
    // A default-branch revision (served, already reviewed as code) has no source task, so the guest sees it (L3). The first
    // link raised the task's version (PR 1094's review).
    expect((await api(r.owner, "PUT", path(r, "/tasks/tsk_dsr_guest/design-refs"), { version: 2, revision_ids: [rev(2), rev(4)] })).status).toBe(200);
    expect((await api(r.guest, "GET", path(r, "/tasks/tsk_dsr_guest"))).body.design_refs).toEqual([{ revision_id: rev(4), commit_sha: SHA, build_id: BLD, path: "mockup/" }]);
  }));

  it("leaves design references out of the task read while DESIGN_DEMOS is off (L3)", async () => {
    const r = await room();
    await switchedOn(async () => {
      await setDesign(r, true);
      await revisions(r);
      expect((await api(r.owner, "PUT", path(r, "/tasks/tsk_dsr_other/design-refs"), { version: 2, revision_ids: [rev(2)] })).status).toBe(200);
      expect((await api(r.owner, "GET", path(r, "/tasks/tsk_dsr_other"))).body.design_refs).toHaveLength(1);
    });
    expect((await api(r.owner, "GET", path(r, "/tasks/tsk_dsr_other"))).body.design_refs).toBeUndefined();
  });

  it("leaves nothing to upload or switch for a deleted room, and owes every live revision its takedown (M1)", () => switchedOn(async () => {
    const r = await room();
    await setDesign(r, true);
    await revisions(r);
    const asked = (await publish(r, r.owner, { default_branch_commit: COMMIT })).body.revision_id as string;
    expect((await current(r, r.owner, rev(2))).body.state).toBe("switching");
    expect(await all(r.room, "SELECT kind FROM demo_job ORDER BY kind")).toEqual([{ kind: "current" }, { kind: "upload" }]);
    const deleted = await api(r.owner, "POST", path(r, "/delete"), { policy_version: await policyVersion(r), confirm_name: "Design revisions" });
    expect(deleted.status).toBe(200);
    // No upload and no switch is left, so nothing can be uploaded for the deleted room.
    expect(await all(r.room, "SELECT count(*) AS n FROM demo_job WHERE kind IN ('upload', 'current')")).toEqual([{ n: 0 }]);
    // Every live revision (served or approved) is retired, each with its takedown owed; the one only asked for failed.
    expect(await all(r.room, "SELECT revision_id FROM demo_job WHERE kind = 'retire' ORDER BY revision_id")).toEqual([rev(1), rev(2), rev(3), rev(4)].map((id) => ({ revision_id: id })));
    expect(await all(r.room, "SELECT state, failure_code FROM demo_revision WHERE id = ?", asked)).toEqual([{ state: "failed", failure_code: "room_deleted" }]);
    expect(await all(r.room, "SELECT DISTINCT state FROM demo_revision WHERE id IN (?, ?, ?, ?)", rev(1), rev(2), rev(3), rev(4))).toEqual([{ state: "retired" }]);
    expect(await all(r.room, "SELECT current_revision_id FROM demo_config")).toEqual([{ current_revision_id: null }]);
  }));

  it("tells the gateway whether Design's routes are answered, apart from release", async () => {
    const read = async () => (await (await SELF.fetch("https://api.internal/release-routes")).json() as any).design;
    expect(await read()).toBe(false);
    expect(await switchedOn(read)).toBe(true);
  });
});
