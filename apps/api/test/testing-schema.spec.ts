import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// The room's Testing tables (issue 976, docs/spec/TESTING.md section 9.1; slice T1): room step 108. Slice T4 writes them
// (testing-api.spec.ts); this holds that the step reaches a fresh room and a populated room made before it, once, leaving
// what the room held as it was; that it runs again safely over rows it holds; that a room whose migration fails keeps no
// part of it and answers nothing; and that its rows keep to the report's rules: exactly one target of the right shape, no
// preview for an agent, a tool and a run link only for an automated report, an erased report keeping no text, a blocked
// one carrying a note, and every item, piece of evidence and link naming a report and a task that exist.

const STEP = 108;
const BINDINGS = env as any;
let key: any;
const ORG = "org_tr_room";
const OWNER = { id: "per_TrOwner", org: ORG };
const TESTER = "per_TrTester";

async function assertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const get = async (path: string) => (await SELF.fetch(`https://api.internal${path}`, { headers: { "x-podster-assertion": await assertion() } })).status;

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const refuses = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

async function room() {
  const made = await SELF.fetch("https://api.internal/v1/workspaces", {
    method: "POST",
    headers: { "x-podster-assertion": await assertion(), "content-type": "application/json", "idempotency-key": `tr-key-${++counter}` },
    body: JSON.stringify({ name: "Testing schema" }),
  });
  expect(made.status).toBe(200);
  const id: string = ((await made.json()) as any).id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

const TASK = "tsk_tr_1";
const BUG = "tsk_tr_2";
const REPORT = `trp_${"ab".repeat(16)}`;
const RELEASE = `rel_${"ab".repeat(16)}`;
const BUILD = `bld_${"cd".repeat(16)}`;
const SHA = "e".repeat(40);
const HASH = "f".repeat(64);
const TABLES = ["testing_setting", "task_tester", "qa_report", "qa_report_item", "qa_report_evidence", "qa_report_task"];

/** Two tasks and a release, as a room before this step holds them. */
function seed(sql: any) {
  for (const task of [TASK, BUG]) {
    sql.exec(
      "INSERT INTO task (id, title, instructions, acceptance_criteria, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Task', 'x', '- It works', ?, ?, 'open', 1, 1, 1)",
      task, OWNER.id, OWNER.id);
  }
  sql.exec("INSERT INTO app_label (label, current, created_at) VALUES ('trlabel', 1, 1)");
  sql.exec("INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, requested_by, requested_at, updated_at) VALUES (?, ?, 'failed', 'trlabel', 1, 0, ?, 1, 1)", RELEASE, SHA, OWNER.id);
}

/** A person's manual report on a commit, with `extra` over it. */
function report(sql: any, extra: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: REPORT, task_id: TASK, task_version: 1, criteria_text: "- It works", criteria_sha256: HASH, reporter_id: TESTER, reporter_kind: "person",
    by_assignee: 0, method: "manual", overall: "pass", target_kind: "commit", commit_sha: SHA, commit_match: "submission", created_at: 10, ...extra,
  };
  const columns = Object.keys(row);
  sql.exec(`INSERT INTO qa_report (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...Object.values(row));
}

/** What each other target adds in place of the commit. */
const PREVIEW = { target_kind: "preview", release_id: RELEASE, build_id: BUILD, commit_sha: SHA, commit_match: null };
const RELEASED = { target_kind: "release", release_id: RELEASE, build_id: null, commit_sha: SHA, commit_match: null };
const SUBMISSION = { target_kind: "submission", submission_no: 2, commit_sha: null, commit_match: null };
const AUTOMATED = { method: "automated", tool_label: "vitest", run_link: "https://ci.example/run/1" };

const exists = (sql: any) => sql.exec(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN (${TABLES.map(() => "?").join(", ")})`, ...TABLES).one().n;
const tasks = (sql: any) => sql.exec("SELECT * FROM task ORDER BY id").toArray();
const counts = (sql: any) => Object.fromEntries(TABLES.map((t) => [t, sql.exec(`SELECT count(*) AS n FROM ${t}`).one().n]));
const dropAll = (sql: any) => { for (const t of [...TABLES].reverse()) sql.exec(`DROP TABLE ${t}`); };
const empty = Object.fromEntries(TABLES.map((t) => [t, 0]));

describe(`room schema step ${STEP}, Testing (TESTING.md section 9.1)`, () => {
  it("links createTask's from_report as a follow-up since slice T4, and refuses it while Testing is off with no task made", async () => {
    const id = await room();
    await inRoom(id, (sql) => { seed(sql); report(sql); });
    const create = async () => SELF.fetch(`https://api.internal/v1/workspaces/${id}/tasks`, {
      method: "POST",
      headers: { "x-podster-assertion": await assertion(), "content-type": "application/json", "idempotency-key": `tr-key-${++counter}` },
      body: JSON.stringify({ title: "Fix the Ready button", instructions: "It needs two taps.", follow_up_of: TASK, from_report: REPORT }),
    });
    const tasks = () => inRoom(id, (sql) => sql.exec("SELECT count(*) AS n FROM task").one().n);
    const before = await tasks();
    const off = await create();
    expect(off.status).toBe(409);
    expect(((await off.json()) as any).error.code).toBe("testing_off");
    expect(await tasks()).toBe(before);
    await inRoom(id, (sql) => sql.exec("INSERT INTO testing_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 1, ?, 1)", OWNER.id));
    const made = await create();
    expect(made.status).toBe(200);
    const task = ((await made.json()) as any);
    expect(JSON.stringify(task)).not.toContain(REPORT);
    expect(await inRoom(id, (sql) => sql.exec("SELECT report_id, task_id, relation FROM qa_report_task").toArray())).toEqual([{ report_id: REPORT, task_id: task.id, relation: "follow_up" }]);
  });

  it("is in a fresh room, empty", async () => {
    const id = await room();
    expect(await inRoom(id, (sql) => ({ exists: exists(sql), counts: counts(sql) }))).toEqual({ exists: TABLES.length, counts: empty });
  });

  it("reaches a populated room made before it once, leaves its tasks as they were, and runs again safely over rows it holds", async () => {
    const id = await room();
    const latest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      seed(sql);
      dropAll(sql);
      rewindTo(sql, STEP);
      return tasks(sql);
    });
    expect(await inRoom(id, exists)).toBe(0);
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), exists: exists(sql), tasks: tasks(sql), counts: counts(sql) })))
      .toEqual({ version: latest, exists: TABLES.length, tasks: before, counts: empty });
    // Once: the next request finds nothing due, and rows written now are still there after it.
    const rows = await inRoom(id, (sql) => {
      sql.exec("INSERT INTO testing_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 1, ?, 5)", OWNER.id);
      sql.exec("INSERT INTO task_tester (task_id, principal_id, named_by, named_at) VALUES (?, ?, ?, 5)", TASK, TESTER, OWNER.id);
      report(sql, { overall: "fail" });
      sql.exec("INSERT INTO qa_report_item (report_id, item_no, item_sha256, result, note) VALUES (?, 1, ?, 'failed', 'Ready needs two taps')", REPORT, HASH);
      sql.exec("INSERT INTO qa_report_evidence (report_id, seq, link) VALUES (?, 1, 'https://ci.example/run/1')", REPORT);
      sql.exec("INSERT INTO qa_report_task (report_id, task_id, relation, linked_by, linked_at) VALUES (?, ?, 'bug', ?, 11)", REPORT, BUG, TESTER);
      return Object.fromEntries(TABLES.map((t) => [t, sql.exec(`SELECT * FROM ${t}`).toArray()]));
    });
    expect(await get(`/v1/workspaces/${id}/tasks/${TASK}`)).toBe(200);
    expect(await inRoom(id, (sql) => Object.fromEntries(TABLES.map((t) => [t, sql.exec(`SELECT * FROM ${t}`).toArray()])))).toEqual(rows);
    // Again, over the rows it holds: kept whole.
    await inRoom(id, (sql) => rewindTo(sql, STEP));
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), rows: Object.fromEntries(TABLES.map((t) => [t, sql.exec(`SELECT * FROM ${t}`).toArray()])), tasks: tasks(sql) })))
      .toEqual({ version: latest, rows, tasks: before });
  });

  it("fails closed when the room's migration fails: no part of the step is kept, nothing is answered, and it applies once fixed", async () => {
    const id = await room();
    const latest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      seed(sql);
      dropAll(sql);
      rewindTo(sql, STEP);
      sql.exec("CREATE TABLE fail_migration (x INTEGER)");
      return tasks(sql);
    });
    expect(await get(`/v1/workspaces/${id}`)).toBe(500);
    expect(await get(`/v1/workspaces/${id}/tasks/${TASK}`)).toBe(500);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), exists: exists(sql), tasks: tasks(sql) })))
      .toEqual({ version: STEP - 1, exists: 0, tasks: before });
    await inRoom(id, (sql) => sql.exec("DROP TABLE fail_migration"));
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), exists: exists(sql), tasks: tasks(sql) })))
      .toEqual({ version: latest, exists: TABLES.length, tasks: before });
  });

  it("keeps a report to one target of its shape, its ID's form, the fixed results, and no text once erased", async () => {
    const id = await room();
    const result = await inRoom(id, (sql) => {
      seed(sql);
      // A refused insert keeps nothing, and an accepted one is taken away again, so each try starts from an empty table.
      const tries = (extra: Record<string, unknown>) => refuses(() => {
        report(sql, extra);
        sql.exec("DELETE FROM qa_report");
      });
      return {
        commit: tries({}),
        preview: tries(PREVIEW),
        release: tries(RELEASED),
        releaseWithBuild: tries({ ...RELEASED, build_id: BUILD }),
        submission: tries(SUBMISSION),
        noCriteria: tries({ criteria_text: null }),
        automated: tries(AUTOMATED),
        agentCommit: tries({ reporter_kind: "agent", ...AUTOMATED }),
        blockedWithNote: tries({ overall: "blocked", notes: "The preview didn't load." }),
        erased: tries({ erased_at: 20, erased_by: OWNER.id }),
        erasedBlocked: tries({ overall: "blocked", erased_at: 20, erased_by: OWNER.id }),
        // Refused.
        agentPreview: tries({ reporter_kind: "agent", ...PREVIEW }),
        previewWithoutBuild: tries({ ...PREVIEW, build_id: null }),
        previewWithoutRelease: tries({ ...PREVIEW, release_id: null }),
        previewWithMatch: tries({ ...PREVIEW, commit_match: "preview" }),
        releaseWithoutCommit: tries({ ...RELEASED, commit_sha: null }),
        unknownRelease: tries({ ...RELEASED, release_id: `rel_${"99".repeat(16)}` }),
        commitWithoutMatch: tries({ commit_match: null }),
        commitWithRelease: tries({ release_id: RELEASE }),
        commitWithSubmission: tries({ submission_no: 1 }),
        submissionWithCommit: tries({ ...SUBMISSION, commit_sha: SHA }),
        submissionWithoutNumber: tries({ ...SUBMISSION, submission_no: null }),
        zeroSubmission: tries({ ...SUBMISSION, submission_no: 0 }),
        shortSha: tries({ commit_sha: "e".repeat(39) }),
        upperSha: tries({ commit_sha: "E".repeat(40) }),
        badBuild: tries({ ...PREVIEW, build_id: `bld_${"CD".repeat(16)}` }),
        unknownMatch: tries({ commit_match: "branch" }),
        unknownTarget: tries({ target_kind: "latest" }),
        unknownTask: tries({ task_id: "tsk_tr_missing" }),
        badId: tries({ id: "trp_ABC" }),
        otherPrefix: tries({ id: `tsk_${"ab".repeat(16)}` }),
        zeroVersion: tries({ task_version: 0 }),
        badHash: tries({ criteria_sha256: "F".repeat(64) }),
        emptyCriteria: tries({ criteria_text: "" }),
        longCriteria: tries({ criteria_text: "x".repeat(16385) }),
        unknownKind: tries({ reporter_kind: "org" }),
        unknownMethod: tries({ method: "exploratory" }),
        unknownOverall: tries({ overall: "passed" }),
        flagNotBool: tries({ by_assignee: 2 }),
        toolOnManual: tries({ tool_label: "vitest" }),
        linkOnManual: tries({ run_link: "https://ci.example/run/1" }),
        longTool: tries({ ...AUTOMATED, tool_label: "t".repeat(65) }),
        httpLink: tries({ ...AUTOMATED, run_link: "http://ci.example/run/1" }),
        longNotes: tries({ notes: "n".repeat(4097) }),
        emptyNotes: tries({ notes: "" }),
        blockedWithoutNote: tries({ overall: "blocked" }),
        erasedWithNotes: tries({ notes: "kept", erased_at: 20, erased_by: OWNER.id }),
        erasedWithTool: tries({ ...AUTOMATED, run_link: null, erased_at: 20, erased_by: OWNER.id }),
        erasedWithoutWho: tries({ erased_at: 20 }),
        textTime: tries({ created_at: "now" }),
      };
    });
    expect(result).toEqual({
      commit: false, preview: false, release: false, releaseWithBuild: false, submission: false, noCriteria: false, automated: false,
      agentCommit: false, blockedWithNote: false, erased: false, erasedBlocked: false,
      agentPreview: true, previewWithoutBuild: true, previewWithoutRelease: true, previewWithMatch: true, releaseWithoutCommit: true,
      unknownRelease: true, commitWithoutMatch: true, commitWithRelease: true, commitWithSubmission: true, submissionWithCommit: true,
      submissionWithoutNumber: true, zeroSubmission: true, shortSha: true, upperSha: true, badBuild: true, unknownMatch: true,
      unknownTarget: true, unknownTask: true, badId: true, otherPrefix: true, zeroVersion: true, badHash: true, emptyCriteria: true,
      longCriteria: true, unknownKind: true, unknownMethod: true, unknownOverall: true, flagNotBool: true, toolOnManual: true,
      linkOnManual: true, longTool: true, httpLink: true, longNotes: true, emptyNotes: true, blockedWithoutNote: true,
      erasedWithNotes: true, erasedWithTool: true, erasedWithoutWho: true, textTime: true,
    });
  });

  it("keeps items, evidence, links, testers and the switch to their rules, each naming what exists", async () => {
    const id = await room();
    const result = await inRoom(id, (sql) => {
      seed(sql);
      report(sql, { overall: "fail" });
      const tries = (statement: string, ...bindings: unknown[]) => refuses(() => {
        sql.exec(statement, ...bindings);
        for (const t of ["qa_report_item", "qa_report_evidence", "qa_report_task", "task_tester", "testing_setting"]) sql.exec(`DELETE FROM ${t}`);
      });
      const item = (no: unknown, result: unknown, note: unknown = null, report: unknown = REPORT, hash: unknown = HASH) =>
        tries("INSERT INTO qa_report_item (report_id, item_no, item_sha256, result, note) VALUES (?, ?, ?, ?, ?)", report, no, hash, result, note);
      const evidence = (seq: unknown, asset: unknown, link: unknown) => tries("INSERT INTO qa_report_evidence (report_id, seq, asset_id, link) VALUES (?, ?, ?, ?)", REPORT, seq, asset, link);
      const link = (task: unknown, relation: unknown) => tries("INSERT INTO qa_report_task (report_id, task_id, relation, linked_by, linked_at) VALUES (?, ?, ?, ?, 1)", REPORT, task, relation, TESTER);
      const tester = (task: unknown, who: unknown) => tries("INSERT INTO task_tester (task_id, principal_id, named_by, named_at) VALUES (?, ?, ?, 1)", task, who, OWNER.id);
      const setting = (singleton: unknown, enabled: unknown) => tries("INSERT INTO testing_setting (singleton, enabled, changed_by, changed_at) VALUES (?, ?, ?, 1)", singleton, enabled, OWNER.id);
      return {
        passed: item(1, "passed"), failedWithNote: item(1, "failed", "Two taps"), notTested: item(50, "not_tested"),
        file: evidence(1, "ast_tr_1", null), url: evidence(15, null, "https://ci.example/run/1"),
        bug: link(BUG, "bug"), followUp: link(BUG, "follow_up"),
        named: tester(TASK, TESTER), on: setting(1, 1), off: setting(1, 0),
        // Refused.
        itemZero: item(0, "passed"), item51: item(51, "passed"), unknownResult: item(1, "pass"), longNote: item(1, "failed", "n".repeat(1025)),
        emptyNote: item(1, "failed", ""), unknownReport: item(1, "passed", null, `trp_${"99".repeat(16)}`), badItemHash: item(1, "passed", null, REPORT, "x"),
        neither: evidence(1, null, null), both: evidence(1, "ast_tr_1", "https://ci.example/run/1"), httpEvidence: evidence(1, null, "http://ci.example"),
        seq16: evidence(16, "ast_tr_1", null), seqZero: evidence(0, "ast_tr_1", null),
        unknownRelation: link(BUG, "duplicate"), unknownLinkedTask: link("tsk_tr_missing", "bug"),
        unknownTesterTask: tester("tsk_tr_missing", TESTER), emptyTester: tester(TASK, ""),
        secondSetting: setting(2, 1), settingNotBool: setting(1, 2),
      };
    });
    expect(result).toEqual({
      passed: false, failedWithNote: false, notTested: false, file: false, url: false, bug: false, followUp: false, named: false, on: false, off: false,
      itemZero: true, item51: true, unknownResult: true, longNote: true, emptyNote: true, unknownReport: true, badItemHash: true,
      neither: true, both: true, httpEvidence: true, seq16: true, seqZero: true, unknownRelation: true, unknownLinkedTask: true,
      unknownTesterTask: true, emptyTester: true, secondSetting: true, settingNotBool: true,
    });
    // One result an item, one row a tester, and one link a task.
    expect(await inRoom(id, (sql) => {
      sql.exec("INSERT INTO qa_report_item (report_id, item_no, item_sha256, result) VALUES (?, 1, ?, 'passed')", REPORT, HASH);
      sql.exec("INSERT INTO task_tester (task_id, principal_id, named_by, named_at) VALUES (?, ?, ?, 1)", TASK, TESTER, OWNER.id);
      sql.exec("INSERT INTO qa_report_task (report_id, task_id, relation, linked_by, linked_at) VALUES (?, ?, 'bug', ?, 1)", REPORT, BUG, TESTER);
      return [
        refuses(() => sql.exec("INSERT INTO qa_report_item (report_id, item_no, item_sha256, result) VALUES (?, 1, ?, 'failed')", REPORT, HASH)),
        refuses(() => sql.exec("INSERT INTO task_tester (task_id, principal_id, named_by, named_at) VALUES (?, ?, ?, 2)", TASK, TESTER, OWNER.id)),
        refuses(() => sql.exec("INSERT INTO qa_report_task (report_id, task_id, relation, linked_by, linked_at) VALUES (?, ?, 'follow_up', ?, 2)", REPORT, BUG, TESTER)),
      ];
    })).toEqual([true, true, true]);
  });
});
