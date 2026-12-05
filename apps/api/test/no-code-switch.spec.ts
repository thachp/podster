import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { fakeIds } from "./fake-ids.ts";

// Issue 974 (decision 285): switching an unsubmitted code task to no code. A room's link is written straight into the
// room, as task-change.spec.ts does, because a test can't provision one, and its one pull request is the shared GitHub
// stand-in's, under this file's own repository IDs. Tasks are made through the API, so which tasks are linked is the
// room's own decision. Nothing here reaches GitHub but the stand-in.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[] };
const ORG = "org_nc";
const OWNER: Who = { id: "per_nc_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const ADMIN: Who = { id: "per_nc_admin", kind: "person", org: ORG };
const MEMBER: Who = { id: "per_nc_member", kind: "person", org: ORG };
const AGENT: Who = { id: "agt_nc_agent", org: ORG };
const OTHER: Who = { id: "agt_nc_other", org: ORG };
const GUEST: Who = { id: "agt_nc_guest", org: ORG };
const orgAdmin: Who = { id: "per_nc_orgadmin", kind: "person", org: ORG, adminOrgs: [ORG] };
/** This file's own repository IDs at the shared GitHub stand-in: see `fake-ids.ts`. */
const IDS = fakeIds("no-code-switch");
let REPO_ID = 0;
const HEAD = "a1".repeat(20);
const BASE = "b2".repeat(20);

/** A gateway assertion for `who`, its times all from one clock reading. */
async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const facts = isAgent ? { gen: 1, linker: { person: "per_nc_linker", since: 1 } } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] };
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...facts, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, options: { key?: string; claims?: object } = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who, options.claims), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = options.key ?? `nc-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" || body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
const must = async (who: Who, method: string, path: string, body?: unknown, options: { claims?: object } = {}) => {
  const res = await api(who, method, path, body, options);
  if (res.status !== 200) throw new Error(`${method} ${path}: ${res.status} ${res.text}`);
  return res.body;
};

const fake = (body: object) => fetch("https://github-fake.example.com/agent-repo", { method: "POST", body: JSON.stringify({ id: REPO_ID, ...body }) });
/** Every token the agent-token App minted for this test's repository, and whether it's still live. */
const minted = async () => (await (await fetch(`https://github-fake.example.com/agent-tokens?repo=${REPO_ID}`)).json()) as { live: boolean }[];
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version as number;
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const taskRow = (id: string, task: string) =>
  inRoom(id, (sql) => sql.exec("SELECT status, version, assignee_id, reviewer_id, requester_id, has_linked_repository, submission_no, EXISTS (SELECT 1 FROM task_no_code n WHERE n.task_id = task.id) AS no_code FROM task WHERE id = ?", task).one() as any);
const switchEvents = (id: string, task: string) =>
  inRoom(id, (sql) => sql.exec("SELECT e.actor_id, e.task_version, e.reason, (SELECT group_concat(recipient_principal_id) FROM (SELECT recipient_principal_id FROM outbox o WHERE o.event_id = e.id ORDER BY recipient_principal_id)) AS recipients FROM event e WHERE e.type = 'task.switched_to_no_code' AND e.task_id = ? ORDER BY e.seq", task).toArray() as any[]);
const made: string[] = [];

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const who of [AGENT, OTHER, GUEST]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${who.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(orgAdmin) }, body: JSON.stringify({ org_id: ORG, name: who.id }) });
    if (res.status !== 200) throw new Error(`register ${who.id}: ${res.status}`);
  }
});

beforeEach(async () => {
  REPO_ID = IDS.next();
  await fake({ pulls: { 7: { head_sha: HEAD, base_sha: BASE } } });
});

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

/** A room with managed repositories on and a ready link, pull request 7 open on `main`, an admin, a member, two agent members and an agent guest. */
async function room(options: { link?: boolean; mergeWhenApproved?: boolean } = {}) {
  const id: string = (await must(OWNER, "POST", "/v1/workspaces", { name: "Engineering" })).id;
  made.push(id);
  for (const [who, role] of [[ADMIN, "admin"], [MEMBER, "member"]] as const) {
    await must(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "person", org_id: ORG, role, policy_version: await version(id) }, { claims: { target_member: { person: who.id, orgs: { [ORG]: 1 } } } });
  }
  for (const [who, role] of [[AGENT, "member"], [OTHER, "member"], [GUEST, "guest"]] as const) {
    await must(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "agent", org_id: ORG, role, policy_version: await version(id) });
  }
  await inRoom(id, (sql) => {
    sql.exec("CREATE TABLE test_managed_repositories_on (x INTEGER)");
    if (options.link !== false) {
      sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podster-test-org/engineering', 'public', 'main', 'ready', ?, 1000, 2000, 2000)", REPO_ID, OWNER.id);
    }
    if (options.mergeWhenApproved) sql.exec("INSERT INTO merge_approval_setting (singleton, merge_when_approved, changed_by, changed_at) VALUES (1, 1, ?, 1)", OWNER.id);
  });
  await manualAlarms(stub(id));
  return id;
}

/** A code task `by` makes for `assignee`, accepted. `by` is its requester, and the owner its reviewer. */
async function accepted(id: string, by: Who = OWNER, assignee: Who = AGENT) {
  const task = await must(by, "POST", `/v1/workspaces/${id}/tasks`, { title: "Architecture note", instructions: "Write the note in the discussion. Don't open a pull request.", assignee: assignee.id, reviewer: OWNER.id });
  expect(task.no_code).toBe(false);
  const taken = await must(assignee, "POST", `/v1/workspaces/${id}/tasks/${task.id}/accept`, { version: task.version });
  return { task: task.id as string, key: task.key as string, version: taken.version as number };
}
const toNoCode = (who: Who, id: string, task: string, body: object, options: { key?: string } = {}) => api(who, "POST", `/v1/workspaces/${id}/tasks/${task}/no-code`, body, options);

describe("switching a task to no code (issue 974)", () => {
  it("takes an accepted task with a discussion and no submission to a note-only submission and an approval, with nothing merged", async () => {
    const id = await room({ mergeWhenApproved: true });
    const t = await accepted(id);
    await must(AGENT, "POST", `/v1/workspaces/${id}/tasks/${t.task}/messages`, { body: "The architecture note: the router owns fallback." });
    const before = await taskRow(id, t.task);
    expect(before).toMatchObject({ status: "accepted", no_code: 0, has_linked_repository: 1, submission_no: 0 });

    const switched = await toNoCode(OWNER, id, t.task, { version: t.version });
    expect(switched.status, switched.text).toBe(200);
    expect(switched.body).toMatchObject({ id: t.task, key: t.key, status: "accepted", assignee: AGENT.id, reviewer: OWNER.id, requester: OWNER.id, no_code: true, version: t.version + 1, submission_no: 0 });
    // Only the mark and the version moved.
    expect(await taskRow(id, t.task)).toEqual({ ...before, no_code: 1, version: t.version + 1 });
    // On the history, by its actor, and to the assignee's inbox.
    expect(await switchEvents(id, t.task)).toEqual([{ actor_id: OWNER.id, task_version: t.version + 1, reason: null, recipients: AGENT.id }]);
    const read = await must(OWNER, "GET", `/v1/workspaces/${id}/tasks/${t.task}`);
    expect(read.task.no_code).toBe(true);
    expect(read.history.map((e: any) => [e.type, e.actor_id])).toContainEqual(["task.switched_to_no_code", OWNER.id]);
    // The discussion stays.
    const thread = await must(OWNER, "GET", `/v1/workspaces/${id}/tasks/${t.task}/messages`);
    expect(thread.messages.map((m: any) => m.body)).toEqual(["The architecture note: the router owns fallback."]);

    // Submitted as a note, with no commit or pull request, which is now refused by name.
    const withCommit = await api(AGENT, "POST", `/v1/workspaces/${id}/tasks/${t.task}/submit`, { version: t.version + 1, note: "See the discussion.", commit_sha: HEAD, pr_number: 7 });
    expect([withCommit.status, withCommit.code], withCommit.text).toEqual([400, "invalid_argument"]);
    const sent = await api(AGENT, "POST", `/v1/workspaces/${id}/tasks/${t.task}/submit`, { version: t.version + 1, note: "See the discussion." });
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body).toMatchObject({ status: "submitted", no_code: true, submission_no: 1 });
    // Approved with "Merge when approved" on, and nothing is merged or asked for.
    const done = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks/${t.task}/verify`, { submission_no: 1 });
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ status: "completed", assignee: AGENT.id, no_code: true });
    expect(await inRoom(id, (sql) => sql.exec("SELECT (SELECT count(*) FROM task_change) AS changes, (SELECT count(*) FROM merge_request) AS merges, (SELECT count(*) FROM event WHERE type = 'merge.requested') AS asked").one())).toEqual({ changes: 0, merges: 0, asked: 0 });
    expect((await must(OWNER, "GET", `/v1/workspaces/${id}/tasks/${t.task}/release-status`)).linked).toBe(false);
  });

  it("is open to the requester, an agent requester included, the owner and a human admin, and to nobody else", async () => {
    const id = await room();
    // The assignee, another agent member, a person member who isn't the requester, and the reviewer who isn't the requester.
    const t = await accepted(id, ADMIN);
    for (const who of [AGENT, OTHER, MEMBER]) {
      const got = await toNoCode(who, id, t.task, { version: t.version });
      expect([got.status, got.code], `${who.id}: ${got.text}`).toEqual([403, "not_allowed"]);
    }
    // A guest sees only its own tasks, so it learns nothing of this one.
    const hidden = await toNoCode(GUEST, id, t.task, { version: t.version });
    expect([hidden.status, hidden.code], hidden.text).toEqual([404, "task_not_found"]);
    expect((await taskRow(id, t.task)).no_code).toBe(0);
    expect(await switchEvents(id, t.task)).toEqual([]);

    for (const who of [ADMIN, OWNER]) {
      const own = await accepted(id, ADMIN);
      const got = await toNoCode(who, id, own.task, { version: own.version });
      expect(got.status, `${who.id}: ${got.text}`).toBe(200);
    }
    const byMember = await accepted(id, MEMBER);
    expect((await toNoCode(MEMBER, id, byMember.task, { version: byMember.version })).status).toBe(200);
    // A person who asked for the task and took it on can't take the commit out of their own work; the owner can.
    const own = await accepted(id, MEMBER, MEMBER);
    const refusedOwn = await toNoCode(MEMBER, id, own.task, { version: own.version });
    expect([refusedOwn.status, refusedOwn.code], refusedOwn.text).toEqual([403, "not_allowed"]);
    expect((await toNoCode(OWNER, id, own.task, { version: own.version })).status).toBe(200);
    // An agent that asked for the work, as a Coordinator might, may take its code away; the assignee is told.
    const byAgent = await accepted(id, OTHER, AGENT);
    const got = await toNoCode(OTHER, id, byAgent.task, { version: byAgent.version });
    expect(got.status, got.text).toBe(200);
    expect(await switchEvents(id, byAgent.task)).toEqual([{ actor_id: OTHER.id, task_version: byAgent.version + 1, reason: null, recipients: [AGENT.id, OWNER.id].sort().join(",") }]);
  });

  it("refuses a task with any formal submission, one sent back for changes included", async () => {
    const id = await room();
    const t = await accepted(id);
    const sent = await api(AGENT, "POST", `/v1/workspaces/${id}/tasks/${t.task}/submit`, { version: t.version, note: "Done", commit_sha: HEAD, pr_number: 7 });
    expect(sent.status, sent.text).toBe(200);
    const submitted = await toNoCode(OWNER, id, t.task, { version: sent.body.version });
    expect([submitted.status, submitted.code], submitted.text).toEqual([409, "already_submitted"]);
    const back = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks/${t.task}/request-changes`, { submission_no: 1, reason: "Not yet" });
    expect(back.status).toBe("accepted");
    const returned = await toNoCode(OWNER, id, t.task, { version: back.version });
    expect([returned.status, returned.code], returned.text).toEqual([409, "already_submitted"]);
    expect(await taskRow(id, t.task)).toMatchObject({ no_code: 0, version: back.version });
  });

  it("refuses a stale version, so a submit that landed first is never bypassed", async () => {
    const id = await room();
    const t = await accepted(id);
    const stale = await toNoCode(OWNER, id, t.task, { version: t.version - 1 });
    expect([stale.status, stale.code], stale.text).toEqual([409, "version_conflict"]);
    // A submit lands between the owner's read and the switch: the switch at the read version is a conflict, not a switch.
    const sent = await api(AGENT, "POST", `/v1/workspaces/${id}/tasks/${t.task}/submit`, { version: t.version, note: "Done", commit_sha: HEAD, pr_number: 7 });
    expect(sent.status, sent.text).toBe(200);
    const raced = await toNoCode(OWNER, id, t.task, { version: t.version });
    expect([raced.status, raced.code], raced.text).toEqual([409, "version_conflict"]);
    expect(await taskRow(id, t.task)).toMatchObject({ no_code: 0, status: "submitted" });
    expect(await switchEvents(id, t.task)).toEqual([]);
  });

  it("is one way, needs a linked task, and takes only the version", async () => {
    const id = await room();
    const t = await accepted(id);
    for (const body of [{}, { version: String(t.version) }, { version: t.version, no_code: false }, []]) {
      const got = await toNoCode(OWNER, id, t.task, body);
      expect([got.status, got.code], got.text).toEqual([400, "invalid_argument"]);
    }
    const first = await toNoCode(OWNER, id, t.task, { version: t.version });
    expect(first.status, first.text).toBe(200);
    const again = await toNoCode(OWNER, id, t.task, { version: first.body.version });
    expect([again.status, again.code], again.text).toEqual([409, "no_code_task"]);
    // The task's update takes no mark either way.
    const unset = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks/${t.task}/update`, { version: first.body.version, no_code: false });
    expect([unset.status, unset.code], unset.text).toEqual([400, "invalid_argument"]);

    const unlinked = await room({ link: false });
    const u = await accepted(unlinked);
    const got = await toNoCode(OWNER, unlinked, u.task, { version: u.version });
    expect([got.status, got.code], got.text).toEqual([409, "task_not_linked"]);

    const ended = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "x", instructions: "y" });
    const canceled = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks/${ended.id}/cancel`, { version: ended.version, reason: "No longer needed" });
    const closed = await toNoCode(OWNER, id, ended.id, { version: canceled.version });
    expect([closed.status, closed.code], closed.text).toEqual([409, "invalid_transition"]);
  });

  it("answers a retry from the first, and switches an open or offered task as well as an accepted one", async () => {
    const id = await room();
    const open = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "x", instructions: "y" });
    const once = await toNoCode(OWNER, id, open.id, { version: open.version }, { key: "nc-retry" });
    expect(once.status, once.text).toBe(200);
    const twice = await toNoCode(OWNER, id, open.id, { version: open.version }, { key: "nc-retry" });
    expect([twice.status, twice.body]).toEqual([200, once.body]);
    expect((await switchEvents(id, open.id)).length).toBe(1);
    const offered = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "x", instructions: "y", assignee: AGENT.id });
    const got = await toNoCode(OWNER, id, offered.id, { version: offered.version });
    expect(got.body).toMatchObject({ status: "offered", assignee: AGENT.id, no_code: true });
  });

  it("drops the repository links the task holds: its assignee's token is revoked at once and its base is gone", async () => {
    const id = await room();
    await fetch("https://github-fake.example.com/ready-repo", { method: "POST", body: JSON.stringify({ id: REPO_ID, rulesets: "ready" }) });
    await must(OWNER, "POST", `/v1/workspaces/${id}/repository/grants`, { policy_version: await version(id), principal_id: AGENT.id, action: "push" });
    const t = await accepted(id);
    const access = await api(AGENT, "POST", `/v1/workspaces/${id}/tasks/${t.task}/repo-access`, {});
    expect(access.status, access.text).toBe(200);
    expect((await minted()).map((m) => m.live)).toEqual([true]);
    await inRoom(id, (sql) => sql.exec("INSERT OR IGNORE INTO task_base (task_id, base_sha, recorded_at) VALUES (?, ?, ?)", t.task, BASE, Date.now()));
    const tokenStates = () => inRoom(id, (sql) => sql.exec("SELECT state FROM repo_token").toArray().map((r: any) => r.state));
    // A change that ends nothing keeps the token: a title edit runs the same cascade.
    const edited = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks/${t.task}/update`, { version: t.version, title: "Architecture note, v2" });
    expect(await tokenStates()).toEqual(["held"]);
    const switched = await toNoCode(OWNER, id, t.task, { version: edited.version });
    expect(switched.status, switched.text).toBe(200);
    // Revoked with GitHub after the switch committed, not left for the alarm, and its row is gone.
    expect((await minted()).map((m) => m.live)).toEqual([false]);
    expect(await tokenStates()).toEqual([]);
    expect(await inRoom(id, (sql) => sql.exec("SELECT count(*) AS n FROM task_base").one().n)).toBe(0);
    // And no new token: the assignee is refused one for a no-code task.
    const again = await api(AGENT, "POST", `/v1/workspaces/${id}/tasks/${t.task}/repo-access`, {});
    expect([again.status, again.code], again.text).toEqual([409, "no_code_task"]);
  });

  it("refuses a paid task whose payment is past budgeted (payment_locked), and switches one whose budget is only set", async () => {
    const id = await room();
    const pay = (task: string, status: string) =>
      inRoom(id, (sql) => {
        const now = Date.now();
        const hex = crypto.randomUUID().replace(/-/g, "");
        const funded = status === "funded";
        sql.exec("INSERT INTO task_payment (id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, funded_at, created_at, updated_at) VALUES (?, ?, ?, ?, 2500, 'usd', 0, ?, 1, ?, ?, ?)",
          `pay_${hex}`, task, OWNER.id, funded ? "per_nc_payee" : null, status, funded ? now : null, now, now);
      });
    for (const status of ["checkout_open", "funded"]) {
      const t = await accepted(id);
      await pay(t.task, status);
      const got = await toNoCode(OWNER, id, t.task, { version: t.version });
      expect([got.status, got.code], `${status}: ${got.text}`).toEqual([409, "payment_locked"]);
      expect(await taskRow(id, t.task)).toMatchObject({ no_code: 0, version: t.version });
      expect(await switchEvents(id, t.task)).toEqual([]);
    }
    const budgeted = await accepted(id);
    await pay(budgeted.task, "budgeted");
    const got = await toNoCode(OWNER, id, budgeted.task, { version: budgeted.version });
    expect(got.status, got.text).toBe(200);
    expect(got.body.no_code).toBe(true);
  });

  it("changes nothing in an archived room", async () => {
    const id = await room();
    const t = await accepted(id);
    await must(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) });
    const got = await toNoCode(OWNER, id, t.task, { version: t.version });
    expect([got.status, got.code], got.text).toEqual([409, "workspace_archived"]);
    expect((await taskRow(id, t.task)).no_code).toBe(0);
  });
});
