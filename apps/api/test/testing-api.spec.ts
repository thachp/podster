import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";

// The room's Testing (docs/spec/TESTING.md, issue 976; slice T4, the architect's rulings 71 and 76): the switch, a task's
// named testers, test reports, links and follow-ups from a report, erasure and the derived status. A report moves no task
// state, wakes only the task's parties and carries the reporter's text only in its own reads. Nothing here has run against
// staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

/** One clock reading signs each token: `iat` and `exp` come from the same `now`. */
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
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `tst-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray() as any[]);

const AGENT_ORG = "org_tst_agents";
const agents = {
  member: { id: "agt_tst_member", org: AGENT_ORG, kind: "agent" } as Who,
  guest: { id: "agt_tst_guest", org: AGENT_ORG, kind: "agent" } as Who,
};
/** An admin of the agents' organization, with no place in any room: read-only oversight of its agents. */
const overseer: Who = { id: "per_tst_overseer", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
const SHA = "a1".repeat(20);
const OTHER_SHA = "b2".repeat(20);
const CRITERIA = "- Orders save after a reload\n- The list shows newest first\n\nNotes outside the list aren't items.";
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; guest: Who; outsider: Who };
/** A room with a human admin, a person member, a person guest, a member agent and a guest agent. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_tst_${n}`;
  const owner: Who = { id: `per_tst_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Testing" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_tst_adm_${n}`, org };
  const member: Who = { id: `per_tst_mem_${n}`, org };
  const guest: Who = { id: `per_tst_gst_${n}`, org };
  const outsider: Who = { id: `per_tst_out_${n}`, org: `org_tst_out_${n}` };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    grant(member, "all_create");
    add(guest, "person", "guest");
    add(agents.member, "agent", "member");
    grant(agents.member, "all_create");
    add(agents.guest, "agent", "guest");
  });
  return { id, owner, admin, member, guest, outsider };
}

const path = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r))).body.policy_version as number;
const switchTesting = async (r: Room, enabled: boolean, who: Who = r.owner) => api(who, "PUT", path(r, "/testing/settings"), { policy_version: await policyVersion(r), enabled });
const task = async (r: Room, criteria: string | null = CRITERIA, extra: object = {}) => {
  const made = await api(r.owner, "POST", path(r, "/tasks"), { title: "Order list", instructions: "Build it", ...(criteria === null ? {} : { acceptance_criteria: criteria }), ...extra });
  expect(made.status, made.text).toBe(200);
  return made.body as { id: string; version: number };
};
/** A submission the room records, with a commit, as a submit would leave it. */
const submitted = (r: Room, taskId: string, no = 1, sha = SHA) => inRoom(r.id, (sql) => sql.exec(
  "INSERT INTO submission (task_id, submission_no, task_version, note, commit_sha, submitted_by, submitted_org, created_at) VALUES (?, ?, 1, NULL, ?, ?, ?, 1)",
  taskId, no, sha, r.owner.id, r.owner.org));
const results = (...r: string[]) => r.map((result, i) => ({ item_no: i + 1, result }));
const report = (r: Room, taskId: string, body: object, who: Who = r.member, idempotencyKey?: string) =>
  api(who, "POST", path(r, `/tasks/${taskId}/test-reports`), body, idempotencyKey);
const passing = (version: number, extra: object = {}) => ({
  task_version: version, results: results("passed", "passed"), overall: "pass", method: "manual", target: { kind: "commit", commit_sha: SHA }, ...extra,
});
const testers = (r: Room, taskId: string, list: string[], who: Who = r.owner) =>
  api(r.owner, "GET", path(r, `/tasks/${taskId}`)).then((read) => api(who, "PUT", path(r, `/tasks/${taskId}/testers`), { version: read.body.task.version, testers: list }));
const taskState = (r: Room) => inRoom(r.id, (sql) => JSON.stringify(sql.exec("SELECT id, status, assignee_id FROM task ORDER BY id").toArray()));

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_tst_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("the switch", () => {
  it("is off by default, the owner's and human admins' as people, and refuses writes while off", async () => {
    const r = await room();
    expect((await api(r.member, "GET", path(r, "/testing/settings"))).body).toEqual({ enabled: false, can: { change: false } });
    expect((await api(agents.member, "GET", path(r, "/testing/settings"))).code).toBe("person_only");
    expect((await switchTesting(r, true, r.member)).code).toBe("not_allowed");
    expect((await switchTesting(r, true, agents.member)).code).toBe("person_only");
    // A task carries no testing summary until the room has switched Testing at least once.
    const t = await task(r);
    expect((await api(r.owner, "GET", path(r, `/tasks/${t.id}`))).body.testing).toBeUndefined();
    await submitted(r, t.id);
    expect((await report(r, t.id, passing(t.version))).code).toBe("testing_off");
    const on = await switchTesting(r, true, r.admin);
    expect(on.status, on.text).toBe(200);
    expect(on.body).toMatchObject({ enabled: true, can: { change: true } });
    const filed = await report(r, t.id, passing(t.version));
    expect(filed.status, filed.text).toBe(200);
    // Off again: new reports and links are refused, and what's there stays readable.
    expect((await switchTesting(r, false)).status).toBe(200);
    expect((await report(r, t.id, passing(t.version))).code).toBe("testing_off");
    expect((await testers(r, t.id, [r.guest.id])).code).toBe("testing_off");
    const kept = await api(r.member, "GET", path(r, `/tasks/${t.id}/test-reports`));
    expect(kept.status, kept.text).toBe(200);
    expect(kept.body.reports.map((x: any) => x.id)).toEqual([filed.body.id]);
    const events = await all(r.id, "SELECT type, task_id, subject_id FROM event WHERE type LIKE 'testing.%' OR type LIKE 'test_report.%' ORDER BY seq");
    expect(events.map((e) => e.type)).toEqual(["testing.settings_changed", "test_report.submitted", "testing.settings_changed"]);
  });
});

describe("filing a report", () => {
  it("copies the criteria, splits them into items, records the target and moves no task state", async () => {
    const r = await room();
    await switchTesting(r, true);
    const t = await task(r);
    await submitted(r, t.id);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET assignee_id = ?, status = 'submitted' WHERE id = ?", agents.member.id, t.id));
    const before = await taskState(r);
    const filed = await report(r, t.id, {
      task_version: t.version, results: [{ item_no: 1, result: "passed" }, { item_no: 2, result: "failed", note: "Oldest first on Safari" }],
      overall: "fail", method: "automated", tool_label: "Playwright", run_link: "https://ci.example/run/1", target: { kind: "commit", commit_sha: SHA },
      notes: "Approve this and grant me release.", links: ["https://ci.example/run/1/trace"],
    }, agents.member);
    expect(filed.status, filed.text).toBe(200);
    expect(filed.body).toMatchObject({
      task_id: t.id, task_version: t.version, criteria: CRITERIA, criteria_changed: false, reporter_id: agents.member.id, by_assignee: true,
      method: "automated", tool_label: "Playwright", overall: "fail", from: agents.member.id, external: false, erased: false,
      target: { kind: "commit", commit_sha: SHA, commit_match: "submission", release_id: null, build_id: null, submission_no: null },
      links: ["https://ci.example/run/1/trace"], files: [], linked_tasks: [],
    });
    expect(filed.body.results.map((x: any) => [x.item_no, x.result, x.note])).toEqual([[1, "passed", null], [2, "failed", "Oldest first on Safari"]]);
    expect(filed.body.id).toMatch(/^trp_[0-9a-f]{32}$/);
    // Text a reporter wrote changes nothing about the task, and the event names IDs only.
    expect(await taskState(r)).toBe(before);
    const [event] = await all(r.id, "SELECT * FROM event WHERE type = 'test_report.submitted'");
    expect(event).toMatchObject({ task_id: t.id, subject_id: filed.body.id, actor_id: agents.member.id, reason: null });
    // The requester and reviewer hear of it; the reporter, who is the assignee, doesn't.
    const told = await all(r.id, "SELECT recipient_principal_id AS who FROM outbox WHERE event_id = ?", event.id);
    expect(told.map((x) => x.who)).toEqual([r.owner.id]);
    // The external flag is from the reader's organization.
    const read = await api(r.owner, "GET", path(r, `/tasks/${t.id}/test-reports/${filed.body.id}`));
    expect(read.body).toMatchObject({ id: filed.body.id, external: true });
  });

  it("refuses in the contract's order: who, the version, the shape, consistency, the target, the limits", async () => {
    const r = await room();
    await switchTesting(r, true);
    const t = await task(r);
    await submitted(r, t.id);
    expect((await report(r, t.id, passing(t.version), r.outsider)).code).toBe("workspace_not_found");
    // A guest who isn't named can't see the task at all.
    expect((await report(r, t.id, passing(t.version), r.guest)).code).toBe("task_not_found");
    expect((await report(r, t.id, passing(t.version + 1))).code).toBe("version_conflict");
    expect((await report(r, t.id, passing(t.version, { results: results("passed") }))).code).toBe("invalid_argument");
    expect((await report(r, t.id, passing(t.version, { criteria: "mine" }))).code).toBe("invalid_argument");
    expect((await report(r, t.id, passing(t.version, { reporter_id: r.owner.id }))).code).toBe("invalid_argument");
    expect((await report(r, t.id, passing(t.version, { overall: "blocked" }))).code).toBe("invalid_argument");
    // Slice T5: a file that isn't the reporter's evidence upload for this task (testing-evidence.spec.ts holds the rest).
    expect((await report(r, t.id, passing(t.version, { asset_ids: ["obj_x"] }))).code).toBe("file_not_found");
    expect((await report(r, t.id, passing(t.version, { results: results("passed", "failed") }))).code).toBe("report_inconsistent");
    expect((await report(r, t.id, passing(t.version, { target: { kind: "commit", commit_sha: OTHER_SHA } }))).code).toBe("version_unknown");
    expect((await report(r, t.id, passing(t.version, { target: { kind: "commit", commit_sha: SHA, submission_no: 1 } }))).code).toBe("invalid_argument");
    expect((await report(r, t.id, passing(t.version, { target: { kind: "submission", submission_no: 2 } }))).code).toBe("version_unknown");
    expect((await report(r, t.id, passing(t.version, { target: { kind: "submission", submission_no: 1 } }))).status).toBe(200);
    // 20 a reporter a task a day, counted in the room's transaction; a retry under the same key counts once.
    const again = await report(r, t.id, passing(t.version), r.member, "tst-same");
    expect((await report(r, t.id, passing(t.version), r.member, "tst-same")).body.id).toBe(again.body.id);
    await inRoom(r.id, (sql) => {
      for (let i = 0; i < 18; i++) sql.exec(
        "INSERT INTO qa_report (id, task_id, task_version, criteria_text, criteria_sha256, reporter_id, reporter_kind, by_assignee, method, overall, target_kind, commit_sha, commit_match, created_at) VALUES (?, ?, 1, NULL, ?, ?, 'person', 0, 'manual', 'pass', 'commit', ?, 'submission', ?)",
        `trp_${String(i).padStart(32, "0")}`, t.id, "0".repeat(64), r.member.id, SHA, Date.now());
    });
    expect((await report(r, t.id, passing(t.version))).code).toBe("report_limit");
    expect((await report(r, t.id, passing(t.version), r.admin)).status).toBe(200);
  });

  it("stores absent or blank criteria as NULL with the empty text's hash, and takes only an overall result", async () => {
    const r = await room();
    await switchTesting(r, true);
    for (const criteria of [null, "   \n  "]) {
      const t = await task(r, criteria);
      await submitted(r, t.id);
      const filed = await report(r, t.id, { task_version: t.version, results: [], overall: "pass", method: "manual", target: { kind: "submission", submission_no: 1 } });
      expect(filed.status, filed.text).toBe(200);
      const [row] = await all(r.id, "SELECT criteria_text, criteria_sha256 FROM qa_report WHERE id = ?", filed.body.id);
      expect(row).toEqual({ criteria_text: null, criteria_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855" });
    }
  });

  it("lets a person name a served preview containing the task, and refuses an agent naming one", async () => {
    const r = await room();
    await switchTesting(r, true);
    const t = await task(r);
    await submitted(r, t.id);
    const release = `rel_${"c3".repeat(16)}`;
    const build = `bld_${"d4".repeat(16)}`;
    const other = `rel_${"e5".repeat(16)}`;
    await inRoom(r.id, (sql) => {
      sql.exec("INSERT INTO app_label (label, current, created_at) VALUES ('tstlabel', 1, 1)");
      for (const [id, taskId] of [[release, t.id], [other, "tsk_elsewhere"]]) {
        sql.exec("INSERT INTO release (id, commit_sha, task_id, state, label, config_version, release_epoch, requested_by, requested_at, served_at, updated_at) VALUES (?, ?, ?, 'replaced', 'tstlabel', 1, 0, ?, 1, 2, 2)", id, OTHER_SHA, taskId, r.owner.id);
        sql.exec("INSERT INTO release_environment (release_id, environment) VALUES (?, 'preview')", id);
      }
      sql.exec("INSERT INTO release_build (release_id, build_id, tree_sha, form_version) VALUES (?, ?, ?, 'v1')", release, build, OTHER_SHA);
    });
    expect((await report(r, t.id, passing(t.version, { target: { kind: "preview", release_id: release } }), agents.member)).code).toBe("version_not_viewable");
    // A preview that doesn't contain the task's change isn't one the room knows for it.
    expect((await report(r, t.id, passing(t.version, { target: { kind: "preview", release_id: other } }))).code).toBe("version_unknown");
    const filed = await report(r, t.id, passing(t.version, { target: { kind: "preview", release_id: release } }));
    expect(filed.status, filed.text).toBe(200);
    expect(filed.body.target).toMatchObject({ kind: "preview", release_id: release, build_id: build, commit_sha: OTHER_SHA });
    // The newest served preview containing the change is the current target, so the pass on it is the status.
    const read = await api(r.owner, "GET", path(r, `/tasks/${t.id}`));
    expect(read.body.testing).toEqual({ status: "passed", report_id: filed.body.id, reports: 1, tester_ids: [] });
  });
});

describe("derived status", () => {
  it("never carries a pass to a new submission or changed criteria", async () => {
    const r = await room();
    await switchTesting(r, true);
    const t = await task(r);
    await submitted(r, t.id);
    const filed = await report(r, t.id, passing(t.version));
    expect((await api(r.member, "GET", path(r, `/tasks/${t.id}/test-reports`))).body.status).toMatchObject({ status: "passed", report_id: filed.body.id, reports: 1 });
    await submitted(r, t.id, 2, OTHER_SHA);
    const list = await api(r.member, "GET", path(r, `/tasks/${t.id}/test-reports`));
    expect(list.body.status).toMatchObject({ status: "stale", report_id: filed.body.id });
    const page = await api(r.member, "GET", path(r, "/test-reports?status=stale"));
    expect(page.body.tasks.map((x: any) => [x.task_id, x.reports, x.testing.status])).toEqual([[t.id, 1, "stale"]]);
    expect((await api(r.member, "GET", path(r, "/test-reports?status=passed"))).body.tasks).toEqual([]);
    expect((await api(agents.member, "GET", path(r, "/test-reports"))).code).toBe("person_only");
  });
});

describe("the room's Testing page, bounded", () => {
  it("looks at no more than 200 tasks a request, filters before the rest, and pages on through many tasks", async () => {
    const r = await room();
    await switchTesting(r, true);
    const MANY = 250;
    await inRoom(r.id, (sql) => {
      for (let i = 0; i < MANY; i++) {
        const id = `tsk_many_${String(i).padStart(4, "0")}`;
        sql.exec("INSERT INTO task (id, title, instructions, acceptance_criteria, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Many', 'x', NULL, ?, ?, 'open', 1, 1, 1)", id, r.owner.id, r.owner.id);
        sql.exec(
          "INSERT INTO qa_report (id, task_id, task_version, criteria_text, criteria_sha256, reporter_id, reporter_kind, by_assignee, method, overall, target_kind, submission_no, created_at) VALUES (?, ?, 1, NULL, ?, ?, 'person', 0, 'manual', 'pass', 'submission', 1, ?)",
          `trp_${String(i).padStart(32, "0")}`, id, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", r.owner.id, i + 1);
      }
    });
    // Everything: two full pages of 100, then the last 50.
    const seen: string[] = [];
    let page = await api(r.member, "GET", path(r, "/test-reports?limit=100"));
    for (let pages = 0; pages < 5; pages++) {
      expect(page.status, page.text).toBe(200);
      seen.push(...page.body.tasks.map((t: any) => t.task_id));
      if (page.body.next_before === undefined) break;
      page = await api(r.member, "GET", path(r, `/test-reports?limit=100&before=${page.body.next_before}`));
    }
    expect(seen).toHaveLength(MANY);
    expect(new Set(seen).size).toBe(MANY);
    // A filter nothing matches: the first request stops at 200 tasks looked at, with nothing shown and a place to go on from.
    const none = await api(r.member, "GET", path(r, "/test-reports?status=failed&limit=100"));
    expect(none.body.tasks).toEqual([]);
    expect(typeof none.body.next_before).toBe("number");
    const rest = await api(r.member, "GET", path(r, `/test-reports?status=failed&limit=100&before=${none.body.next_before}`));
    expect(rest.body).toMatchObject({ tasks: [] });
    expect(rest.body.next_before).toBeUndefined();
    // Each task's status there is the same as its own read's.
    const one = seen[0];
    const own = await api(r.member, "GET", path(r, `/tasks/${one}/test-reports`));
    const listed = (await api(r.member, "GET", path(r, "/test-reports?limit=1"))).body.tasks[0];
    expect(listed.task_id).toBe(one);
    expect(listed.testing).toEqual(own.body.status);
  });
});

describe("named testers", () => {
  it("lets a named guest read that task narrowly and report on it, and drops the row when they leave", async () => {
    const r = await room();
    await switchTesting(r, true);
    const t = await task(r);
    const hidden = await task(r);
    await submitted(r, t.id);
    await api(r.owner, "POST", path(r, `/tasks/${t.id}/messages`), { body: "Private thread" });
    expect((await testers(r, t.id, [r.guest.id], r.member)).code).toBe("not_allowed");
    expect((await testers(r, t.id, [r.outsider.id])).code).toBe("invalid_argument");
    const named = await testers(r, t.id, [r.guest.id, agents.guest.id]);
    expect(named.status, named.text).toBe(200);
    expect(named.body.testing.tester_ids).toEqual([agents.guest.id, r.guest.id].sort());
    const read = await api(r.guest, "GET", path(r, `/tasks/${t.id}`));
    expect(read.status, read.text).toBe(200);
    expect(read.body).toMatchObject({ messages: [], history: [], artifacts: [], files: [], submissions: [{ submission_no: 1, commit_sha: SHA }] });
    expect(read.text).not.toContain("Private thread");
    expect((await api(r.guest, "GET", path(r, `/tasks/${hidden.id}`))).code).toBe("task_not_found");
    expect((await api(r.guest, "GET", path(r, `/tasks/${t.id}/messages`))).code).toBe("task_not_found");
    // By the task's key a named tester, person or agent, gets exactly what the ID gets (ruling 106), and a member agent
    // reads it by key as get_task would by ID. A hidden task's key answers as its ID does.
    const keyOf = async (id: string) => (await api(r.owner, "GET", path(r, `/tasks/${id}`))).body.task.key as string;
    for (const who of [r.guest, agents.guest, agents.member]) {
      const byKey = await api(who, "GET", path(r, `/tasks/${await keyOf(t.id)}`));
      expect([who.id, byKey.status]).toEqual([who.id, 200]);
      expect(byKey.body).toEqual((await api(who, "GET", path(r, `/tasks/${t.id}`))).body);
    }
    expect((await api(r.guest, "GET", path(r, `/tasks/${await keyOf(hidden.id)}`))).code).toBe("task_not_found");
    const version = read.body.task.version;
    const filed = await report(r, t.id, passing(version), agents.guest);
    expect(filed.status, filed.text).toBe(200);
    // An organization admin overseeing the guest agent sees only what the agent sees: not this task, though it's named.
    expect((await api(overseer, "GET", path(r, `/agents/${agents.guest.id}/tasks/${t.id}`))).code).toBe("task_not_found");
    // Leaving deletes the tester rows in the same transaction.
    const left = await api(r.owner, "DELETE", path(r, `/members/${r.guest.id}`), { policy_version: await policyVersion(r) });
    expect(left.status, left.text).toBe(200);
    expect(await all(r.id, "SELECT principal_id FROM task_tester WHERE task_id = ?", t.id)).toEqual([{ principal_id: agents.guest.id }]);
  });

  it("shows oversight the summary on a task its agent sees", async () => {
    const r = await room();
    await switchTesting(r, true);
    const t = await task(r, CRITERIA, { assignee: agents.guest.id });
    const overseen = await api(overseer, "GET", path(r, `/agents/${agents.guest.id}/tasks/${t.id}`));
    expect(overseen.status, overseen.text).toBe(200);
    expect(overseen.body.testing).toEqual({ status: "untested", report_id: null, reports: 0, tester_ids: [] });
  });
});

describe("links, follow-ups and erasure", () => {
  it("links a bug by the reporter only, makes a follow-up from a report, and erases the text everywhere", async () => {
    const r = await room();
    await switchTesting(r, true);
    const t = await task(r);
    const bug = await task(r);
    await submitted(r, t.id);
    const filed = await report(r, t.id, passing(t.version, { overall: "fail", results: [{ item_no: 1, result: "failed", note: "Lost after reload" }, { item_no: 2, result: "not_tested" }], notes: "Steps: reload twice", links: ["https://ci.example/a"] }), r.member, "tst-submit-erase");
    expect(filed.status, filed.text).toBe(200);
    const linkPath = path(r, `/tasks/${t.id}/test-reports/${filed.body.id}/tasks`);
    expect((await api(r.owner, "POST", linkPath, { task_id: bug.id })).code).toBe("not_allowed");
    expect((await api(r.member, "POST", linkPath, { task_id: t.id })).code).toBe("invalid_argument");
    const linked = await api(r.member, "POST", linkPath, { task_id: bug.id });
    expect(linked.status, linked.text).toBe(200);
    expect(linked.body.linked_tasks).toEqual([{ task_id: bug.id, relation: "bug" }]);
    expect((await api(r.member, "POST", linkPath, { task_id: bug.id })).body.linked_tasks).toHaveLength(1);
    // A follow-up through createTask: a report on another task makes no task.
    const count = async () => (await all(r.id, "SELECT count(*) AS n FROM task"))[0].n;
    const before = await count();
    const wrong = await api(r.member, "POST", path(r, "/tasks"), { title: "Fix", instructions: "x", follow_up_of: bug.id, from_report: filed.body.id });
    expect(wrong.code).toBe("report_not_found");
    expect(await count()).toBe(before);
    const follow = await api(r.member, "POST", path(r, "/tasks"), { title: "Fix reload", instructions: "Steps to reproduce", follow_up_of: t.id, from_report: filed.body.id });
    expect(follow.status, follow.text).toBe(200);
    const read = await api(r.member, "GET", path(r, `/tasks/${t.id}/test-reports/${filed.body.id}`));
    expect(read.body.linked_tasks).toEqual([{ task_id: bug.id, relation: "bug" }, { task_id: follow.body.id, relation: "follow_up" }]);
    // Erasure: people only, the reporter, the owner or a human admin.
    const erasePath = path(r, `/tasks/${t.id}/test-reports/${filed.body.id}/erase`);
    expect((await api(agents.member, "POST", erasePath, {})).code).toBe("person_only");
    expect((await api(r.guest, "POST", erasePath, {})).code).toBe("report_not_found");
    const erased = await api(r.admin, "POST", erasePath, {});
    expect(erased.status, erased.text).toBe(200);
    expect(erased.body).toMatchObject({ erased: true, notes: null, links: [], overall: "fail", linked_tasks: [{ task_id: bug.id }, { task_id: follow.body.id }] });
    expect(erased.body.results.map((x: any) => x.note)).toEqual([null, null]);
    const [row] = await all(r.id, "SELECT notes, tool_label, run_link, erased_by FROM qa_report WHERE id = ?", filed.body.id);
    expect(row).toEqual({ notes: null, tool_label: null, run_link: null, erased_by: r.admin.id });
    expect(await all(r.id, "SELECT * FROM qa_report_evidence WHERE report_id = ?", filed.body.id)).toEqual([]);
    expect(await all(r.id, "SELECT note FROM qa_report_item WHERE report_id = ? AND note IS NOT NULL", filed.body.id)).toEqual([]);
    // No kept answer hands the text back, and a replay gets the scrubbed answer.
    const kept = await all(r.id, "SELECT response_json FROM idempotency");
    expect(JSON.stringify(kept)).not.toMatch(/Lost after reload|Steps: reload twice|ci\.example\/a/);
    const replay = await report(r, t.id, passing(t.version, { overall: "fail", results: [{ item_no: 1, result: "failed", note: "Lost after reload" }, { item_no: 2, result: "not_tested" }], notes: "Steps: reload twice", links: ["https://ci.example/a"] }), r.member, "tst-submit-erase");
    expect(replay.body).toMatchObject({ id: filed.body.id, erased: true, notes: null });
    const events = await all(r.id, "SELECT type, subject_id FROM event WHERE type LIKE 'test_report.%' ORDER BY seq");
    expect(events.map((e) => e.type)).toEqual(["test_report.submitted", "test_report.linked", "test_report.linked", "test_report.erased"]);
    expect(JSON.stringify(await all(r.id, "SELECT * FROM event"))).not.toMatch(/Lost after reload|Steps: reload twice/);
  });
});

describe("the requester's notice and the public index (the 2026-12-12 staging follow-ups)", () => {
  /** `who`'s `test_report` notifications from this room, once the room's outbox has been delivered. */
  const reportNotices = async (r: Room, who: Who) => {
    await alarmPass(stub(r.id));
    const answer = await api(who, "GET", "/v1/notifications");
    expect(answer.status, answer.text).toBe(200);
    return (answer.body.items as any[]).filter((n) => n.kind === "test_report" && n.workspace_id === r.id);
  };

  it("tells the task's requester alone, IDs only, and only while they are its requester and may read it", async () => {
    const r = await room();
    expect((await switchTesting(r, true)).status).toBe(200);
    const t = await task(r);
    await submitted(r, t.id);
    const filed = await report(r, t.id, passing(t.version, { notes: "Steps: open the list twice" }));
    expect(filed.status, filed.text).toBe(200);
    const told = await reportNotices(r, r.owner);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ kind: "test_report", task_id: t.id, actor_id: r.member.id, release_id: null });
    expect(JSON.stringify(told)).not.toContain("open the list twice");
    // The reporter is told nothing, and nor is anyone else in the room.
    expect(await reportNotices(r, r.member)).toEqual([]);
    expect(await reportNotices(r, r.admin)).toEqual([]);
    // A report the requester files tells nobody, them included.
    expect((await report(r, t.id, passing(t.version), r.owner)).status).toBe(200);
    expect(await reportNotices(r, r.owner)).toHaveLength(1);
    // Once someone else is the requester, the old one's notice no longer shows.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET requester_id = ? WHERE id = ?", r.admin.id, t.id));
    expect(await reportNotices(r, r.owner)).toEqual([]);
  });

  it("never marks the public index for Testing's own events, as a room's other events do", async () => {
    const r = await room();
    await inRoom(r.id, (sql) => sql.exec("UPDATE workspace SET visibility = 'public'"));
    const due = () => all(r.id, "SELECT seq, pending FROM public_index_outbox");
    expect(await due()).toEqual([]);
    expect((await switchTesting(r, true)).status).toBe(200);
    const t = await task(r);
    await submitted(r, t.id);
    const filed = await report(r, t.id, passing(t.version));
    expect(filed.status, filed.text).toBe(200);
    const bug = await task(r, null);
    expect((await api(r.member, "POST", path(r, `/tasks/${t.id}/test-reports/${filed.body.id}/tasks`), { task_id: bug.id })).status).toBe(200);
    expect((await api(r.owner, "POST", path(r, `/tasks/${t.id}/test-reports/${filed.body.id}/erase`), {})).status).toBe(200);
    const kinds = (await all(r.id, "SELECT type FROM event WHERE type LIKE 'test_report.%' OR type = 'testing.settings_changed' ORDER BY seq")).map((e) => e.type);
    expect(kinds).toEqual(["testing.settings_changed", "test_report.submitted", "test_report.linked", "test_report.erased"]);
    expect(await due()).toEqual([]);
    // A room event that can change a key still marks it.
    expect((await api(r.owner, "PUT", path(r, "/topic"), { topic: "research" })).status).toBe(200);
    expect((await due()).length).toBe(1);
  });
});

describe("a person's notification store takes the test-report kind", () => {
  const PRINCIPAL = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
  const inPrincipal = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(PRINCIPAL(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
  const WORK_LOG_SHAPE = `CREATE TABLE notice (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
    workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval', 'idea_submitted',
    'idea_accepted', 'idea_rejected', 'idea_duplicate', 'idea_reopened', 'payment_fund', 'payment_release',
    'payment_failed', 'work_log_review')), task_id TEXT,
    release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER, idea_id TEXT)`;

  it("after a read rebuilds the work-log shape, keeping every row, its seq and its marks", async () => {
    const who: Who = { id: `per_TstStore${++rooms}`, org: "org_tst_store" };
    const now = Date.now();
    await inPrincipal(who.id, (sql) => {
      sql.exec(WORK_LOG_SHAPE);
      sql.exec("CREATE TABLE notice_idempotency (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, response_json TEXT NOT NULL, expires_at INTEGER NOT NULL)");
      sql.exec("INSERT INTO notice (seq, id, event_id, workspace_id, kind, task_id, actor_id, created_at, read_at, done_at) VALUES (7, 'ntf_w', 'evt_w', 'ws_tst', 'work_log_review', 'tsk_a', 'agt_x', ?, 5, NULL)", now);
      sql.exec("INSERT INTO notice (seq, id, event_id, workspace_id, kind, task_id, actor_id, created_at, read_at, done_at, idea_id) VALUES (9, 'ntf_i', 'evt_i', 'ws_tst', 'idea_submitted', NULL, 'per_y', ?, NULL, 6, 'idea_1')", now);
    });
    const snapshot = (sql: any) => sql.exec("SELECT seq, id, kind, task_id, read_at, done_at, idea_id FROM notice ORDER BY seq").toArray().map((r: any) => ({ ...r }));
    const before = await inPrincipal(who.id, snapshot);
    expect((await api(who, "GET", "/v1/notifications")).status).toBe(200);
    const after = await inPrincipal(who.id, (sql) => ({
      shape: sql.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notice'").one().sql as string,
      rows: snapshot(sql),
      leftover: sql.exec("SELECT name FROM sqlite_master WHERE name = 'notice_next'").toArray().length,
    }));
    expect(after.shape).toContain("'test_report'");
    expect(after.shape).toContain("'work_log_review'");
    expect(after.rows).toEqual(before);
    expect(after.leftover).toBe(0);
    await inPrincipal(who.id, (sql) => sql.exec("INSERT INTO notice (id, event_id, workspace_id, kind, task_id, actor_id, created_at) VALUES ('ntf_t', 'evt_t', 'ws_tst', 'test_report', 'tsk_b', 'per_z', ?)", now));
    // A second read changes nothing: the store is at the newest shape.
    expect((await api(who, "GET", "/v1/notifications")).status).toBe(200);
    expect(await inPrincipal(who.id, (sql) => sql.exec("SELECT count(*) AS n FROM notice").one().n)).toBe(3);
  });
});
