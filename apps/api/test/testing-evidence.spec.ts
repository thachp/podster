import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";
import { rewindTo, schemaVersionOf, step } from "./schema-steps.ts";

// A test report's evidence files (docs/spec/TESTING.md sections 4 and 9.5, issue 976; slice T5): uploads made with
// `createUpload`'s `report_task_id`, bound to a report by `submitTestReport`'s `asset_ids`. Who may upload them, the limits,
// what a report may name, who sees a file before and after a report holds it (oversight included), that nothing is served
// before the scanner passes, that they're never input assets, idempotency, erasure, a dropped upload and the room step.
// The scanner isn't what's under test, so a file's state is set directly. Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

/** One clock reading signs each token: `iat` and `exp` come from the same `now`. `extra` adds gateway facts, such as `target_member`. */
async function assertion(who: Who, extra: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 }, ...extra };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string, extra?: object) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who, extra) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `tev-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray() as any[]);

const AGENT_ORG = "org_tev_agents";
const agents = {
  member: { id: "agt_tev_member", org: AGENT_ORG, kind: "agent" } as Who,
  guest: { id: "agt_tev_guest", org: AGENT_ORG, kind: "agent" } as Who,
};
/** An admin of the agents' organization, with no place in any room: read-only oversight of its agents. */
const overseer: Who = { id: "per_tev_overseer", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
const SHA = "a1".repeat(20);
const OTHER_SHA = "b2".repeat(20);
const CRITERIA = "- Orders save after a reload\n- The list shows newest first\n\nNotes outside the list aren't items.";
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; guest: Who; outsider: Who };
/** A room with a human admin, a person member, a person guest, a member agent and a guest agent. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_tev_${n}`;
  const owner: Who = { id: `per_tev_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Testing" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_tev_adm_${n}`, org };
  const member: Who = { id: `per_tev_mem_${n}`, org };
  const guest: Who = { id: `per_tev_gst_${n}`, org };
  const outsider: Who = { id: `per_tev_out_${n}`, org: `org_tev_out_${n}` };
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
  const registrar: Who = { id: "per_tev_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});


const BYTES = new TextEncoder().encode("evidence bytes\n".repeat(20));
const sha256 = async (data: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
const NAME = "ready-button-phone.png";
const startUpload = async (r: Room, who: Who, body: object, size = BYTES.length) =>
  api(who, "POST", path(r, "/uploads"), { name: NAME, size, sha256: await sha256(BYTES), ...body });
/** An evidence file for a report on the task, sent and then put in `state` directly. */
async function evidenceFile(r: Room, who: Who, taskId: string, state = "ready") {
  const made = await startUpload(r, who, { report_task_id: taskId });
  expect(made.status, made.text).toBe(200);
  const put = await SELF.fetch(`https://api.internal${made.body.upload_path}`, { method: "PUT", headers: { authorization: `Bearer ${made.body.token}` }, body: BYTES as any });
  expect(put.status).toBe(200);
  await put.text();
  await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET state = ? WHERE id = ?", state, made.body.id));
  return made.body.id as string;
}
/** An ordinary input asset, for a report to try to name. */
async function inputAsset(r: Room) {
  const made = await startUpload(r, r.owner, {});
  expect(made.status, made.text).toBe(200);
  const put = await SELF.fetch(`https://api.internal${made.body.upload_path}`, { method: "PUT", headers: { authorization: `Bearer ${made.body.token}` }, body: BYTES as any });
  await put.text();
  await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET state = 'ready' WHERE id = ?", made.body.id));
  return made.body.id as string;
}
const fileRead = (r: Room, who: Who, file: string) => api(who, "GET", path(r, `/files/${file}`));
const listedFiles = async (r: Room, who: Who) => ((await api(who, "GET", path(r, "/files"))).body.files as any[]).map((f) => f.id);
const refused = (res: { status: number; code?: string }) => [res.status, res.code];
const download = async (r: Room, who: Who, file: string) =>
  SELF.fetch(`https://api.internal/v1/files/${r.id}/${file}`, { headers: { "x-podster-assertion": await assertion(who) } });
/** A room with Testing on and a task with a submission on SHA. */
async function ready() {
  const r = await room();
  expect((await switchTesting(r, true)).status).toBe(200);
  const t = await task(r);
  await submitted(r, t.id);
  return { r, t };
}

describe("uploading a report's evidence", () => {
  it("is for whoever may report on the task now, while Testing is on and the task isn't canceled", async () => {
    const { r, t } = await ready();
    for (const who of [r.owner, r.admin, r.member, agents.member]) {
      expect((await startUpload(r, who, { report_task_id: t.id })).status, who.id).toBe(200);
    }
    // A guest who can't read the task doesn't learn it exists; an outsider doesn't learn the room does.
    expect(refused(await startUpload(r, r.guest, { report_task_id: t.id }))).toEqual([404, "task_not_found"]);
    expect(refused(await startUpload(r, agents.guest, { report_task_id: t.id }))).toEqual([404, "task_not_found"]);
    expect(refused(await startUpload(r, r.outsider, { report_task_id: t.id }))).toEqual([404, "workspace_not_found"]);
    expect(refused(await startUpload(r, r.member, { report_task_id: "tsk_unknown" }))).toEqual([404, "task_not_found"]);
    // A guest who reads the task as its requester, but isn't named, may not report, so may not upload for one.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET requester_id = ? WHERE id = ?", r.guest.id, t.id));
    expect(refused(await startUpload(r, r.guest, { report_task_id: t.id }))).toEqual([403, "not_allowed"]);
    // Named, a guest may, person or agent.
    expect((await testers(r, t.id, [r.guest.id, agents.guest.id])).status).toBe(200);
    expect((await startUpload(r, r.guest, { report_task_id: t.id })).status).toBe(200);
    expect((await startUpload(r, agents.guest, { report_task_id: t.id })).status).toBe(200);
    // One target only, and a string.
    expect(refused(await startUpload(r, r.member, { report_task_id: t.id, task_id: t.id }))).toEqual([400, "invalid_argument"]);
    expect(refused(await startUpload(r, r.member, { report_task_id: t.id, idea_id: "idea_x" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await startUpload(r, r.member, { report_task_id: 7 }))).toEqual([400, "invalid_argument"]);
    // Testing off, then a canceled task.
    expect((await switchTesting(r, false)).status).toBe(200);
    expect(refused(await startUpload(r, r.member, { report_task_id: t.id }))).toEqual([409, "testing_off"]);
    expect(refused(await startUpload(r, r.outsider, { report_task_id: t.id }))).toEqual([404, "workspace_not_found"]);
    expect((await switchTesting(r, true)).status).toBe(200);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET status = 'canceled' WHERE id = ?", t.id));
    expect(refused(await startUpload(r, r.member, { report_task_id: t.id }))).toEqual([409, "invalid_transition"]);
  });

  it("holds an uploader to 5 files and 100 MB for a task's next report, counting what may still arrive", async () => {
    const { r, t } = await ready();
    for (let i = 0; i < 5; i++) await evidenceFile(r, r.member, t.id);
    expect(refused(await startUpload(r, r.member, { report_task_id: t.id }))).toEqual([409, "limit_exceeded"]);
    // Another uploader, and another task, have their own allowance.
    expect((await startUpload(r, r.admin, { report_task_id: t.id })).status).toBe(200);
    const other = await task(r);
    const big = await startUpload(r, r.member, { report_task_id: other.id }, 100_000_000);
    expect(big.status, big.text).toBe(200);
    expect(refused(await startUpload(r, r.member, { report_task_id: other.id }, 1))).toEqual([409, "limit_exceeded"]);
    // An upload whose grant ended holds nothing; a blocked file doesn't count either.
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET upload_expires_at = 1 WHERE id = ?", big.body.id));
    expect((await startUpload(r, r.member, { report_task_id: other.id }, 1)).status).toBe(200);
    // One of the member's own five: the task also holds the admin's upload, which counts only toward the admin's allowance.
    const files = await all(r.id, "SELECT f.asset_id FROM qa_report_file f JOIN stored_object o ON o.id = f.asset_id WHERE f.task_id = ? AND o.uploaded_by = ?", t.id, r.member.id);
    expect(files).toHaveLength(5);
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET state = 'blocked' WHERE id = ?", files[0].asset_id));
    const freed = await startUpload(r, r.member, { report_task_id: t.id });
    expect(freed.status, freed.text).toBe(200);
  });
});

describe("filing a report with evidence files", () => {
  it("binds them in the submit, and shows them to the report's readers only, served once the scanner passes", async () => {
    const { r, t } = await ready();
    const clean = await evidenceFile(r, r.member, t.id);
    const scanning = await evidenceFile(r, r.member, t.id, "scanning");
    // Before a report holds them, only their uploader sees them, and they're no input asset: not listed, not linkable.
    expect((await fileRead(r, r.member, clean)).status).toBe(200);
    for (const who of [r.owner, r.admin, agents.member]) expect(refused(await fileRead(r, who, clean)), who.id).toEqual([404, "file_not_found"]);
    for (const who of [r.owner, r.member]) expect(await listedFiles(r, who), who.id).toEqual([]);
    expect(refused(await api(r.member, "POST", path(r, `/files/${clean}/links`), { task_id: t.id }))).toEqual([404, "file_not_found"]);
    const filed = await report(r, t.id, passing(t.version, { links: ["https://ci.example/run/1"], asset_ids: [clean, scanning] }));
    expect(filed.status, filed.text).toBe(200);
    expect(filed.body.files.map((f: any) => [f.id, f.name, f.state])).toEqual([[clean, NAME, "ready"], [scanning, NAME, "scanning"]]);
    // A file still scanning has no way to its bytes.
    expect(filed.body.files[0].download_path).toBe(`/v1/files/${r.id}/${clean}`);
    expect(filed.body.files[1].download_path).toBeNull();
    expect((await download(r, r.owner, scanning)).status).toBe(409);
    expect((await download(r, r.owner, clean)).status).toBe(200);
    expect(await all(r.id, "SELECT seq, asset_id, link FROM qa_report_evidence WHERE report_id = ? ORDER BY seq", filed.body.id)).toEqual([
      { seq: 1, asset_id: null, link: "https://ci.example/run/1" },
      { seq: 2, asset_id: clean, link: null },
      { seq: 3, asset_id: scanning, link: null },
    ]);
    // Whoever may read the report sees them; a guest who can't read the task doesn't, until named tester.
    for (const who of [r.owner, r.admin, r.member, agents.member]) {
      expect((await fileRead(r, who, clean)).status, who.id).toBe(200);
      const read = await api(who, "GET", path(r, `/tasks/${t.id}/test-reports/${filed.body.id}`));
      expect(read.body.files.map((f: any) => f.id), who.id).toEqual([clean, scanning]);
    }
    for (const who of [r.guest, agents.guest]) expect(refused(await fileRead(r, who, clean)), who.id).toEqual([404, "file_not_found"]);
    expect(refused(await fileRead(r, r.outsider, clean))).toEqual([404, "workspace_not_found"]);
    expect((await download(r, r.guest, clean)).status).toBe(404);
    expect((await testers(r, t.id, [r.guest.id])).status).toBe(200);
    expect((await fileRead(r, r.guest, clean)).status).toBe(200);
    expect((await api(r.guest, "GET", path(r, `/tasks/${t.id}/test-reports`))).body.reports[0].files.map((f: any) => f.id)).toEqual([clean, scanning]);
    // Still no input asset once bound, and the event names IDs only.
    expect(await listedFiles(r, r.owner)).toEqual([]);
    const events = JSON.stringify(await all(r.id, "SELECT * FROM event")) + JSON.stringify(await all(r.id, "SELECT * FROM audit_event"));
    expect(events).not.toContain(NAME);
  });

  it("lets an organization admin's oversight see its agent's evidence only where it sees the task, never through a tester row", async () => {
    const { r, t } = await ready();
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET assignee_id = ? WHERE id = ?", agents.member.id, t.id));
    const own = await evidenceFile(r, agents.member, t.id);
    const filed = await report(r, t.id, passing(t.version, { asset_ids: [own] }), agents.member);
    expect(filed.status, filed.text).toBe(200);
    const seen = await api(overseer, "GET", path(r, `/agents/${agents.member.id}/files/${own}`));
    expect(seen.status, seen.text).toBe(200);
    expect(seen.body).toEqual({ id: own, name: NAME, state: "ready" });
    const overseenReport = await api(overseer, "GET", path(r, `/agents/${agents.member.id}/tasks/${t.id}/test-reports/${filed.body.id}`));
    expect(overseenReport.status, overseenReport.text).toBe(200);
    expect(overseenReport.body.files).toEqual([{ id: own, name: NAME, state: "ready" }]);
    const overseenList = await api(overseer, "GET", path(r, `/agents/${agents.member.id}/tasks/${t.id}/test-reports`));
    expect(overseenList.body.reports[0].files).toEqual([{ id: own, name: NAME, state: "ready" }]);
    // A guest agent reading only as a named tester: its oversight sees nothing of the report's files.
    const other = await task(r);
    await submitted(r, other.id);
    expect((await testers(r, other.id, [agents.guest.id])).status).toBe(200);
    const named = await evidenceFile(r, agents.guest, other.id);
    expect((await report(r, other.id, passing(other.version + 1, { asset_ids: [named] }), agents.guest)).status).toBe(200);
    expect((await fileRead(r, agents.guest, named)).status).toBe(200);
    expect(refused(await api(overseer, "GET", path(r, `/agents/${agents.guest.id}/files/${named}`)))).toEqual([404, "file_not_found"]);
    // An unbound upload of its agent's is never shown to oversight either.
    const unbound = await evidenceFile(r, agents.member, t.id);
    expect(refused(await api(overseer, "GET", path(r, `/agents/${agents.member.id}/files/${unbound}`)))).toEqual([404, "file_not_found"]);
  });

  it("refuses a file that isn't the reporter's unbound, arrived upload for this task, and files nothing", async () => {
    const { r, t } = await ready();
    const other = await task(r);
    const theirs = await evidenceFile(r, r.admin, t.id);
    const elsewhere = await evidenceFile(r, r.member, other.id);
    const asset = await inputAsset(r);
    const arriving = (await startUpload(r, r.member, { report_task_id: t.id })).body.id as string;
    const blocked = await evidenceFile(r, r.member, t.id, "blocked");
    const removed = await evidenceFile(r, r.member, t.id, "removed");
    const mine = await evidenceFile(r, r.member, t.id);
    for (const [file, answer] of [
      [theirs, [404, "file_not_found"]], [elsewhere, [404, "file_not_found"]], [asset, [404, "file_not_found"]], ["obj_unknown", [404, "file_not_found"]],
      [arriving, [409, "file_not_available"]], [blocked, [409, "file_not_available"]], [removed, [409, "file_not_available"]],
    ] as const) {
      expect(refused(await report(r, t.id, passing(t.version, { asset_ids: [mine, file] }))), file).toEqual(answer);
    }
    expect(refused(await report(r, t.id, passing(t.version, { asset_ids: [mine, mine] })))).toEqual([400, "invalid_argument"]);
    expect(refused(await report(r, t.id, passing(t.version, { asset_ids: ["a", "b", "c", "d", "e", "f"] })))).toEqual([400, "invalid_argument"]);
    expect(refused(await report(r, t.id, passing(t.version, { asset_ids: [7] })))).toEqual([400, "invalid_argument"]);
    // The target is checked first; the files before the limits.
    expect(refused(await report(r, t.id, passing(t.version, { asset_ids: [theirs], target: { kind: "commit", commit_sha: OTHER_SHA } })))).toEqual([409, "version_unknown"]);
    expect(await all(r.id, "SELECT count(*) AS n FROM qa_report")).toEqual([{ n: 0 }]);
    expect(await all(r.id, "SELECT count(*) AS n FROM qa_report_file WHERE report_id IS NOT NULL")).toEqual([{ n: 0 }]);
    // A file one report holds is that report's for good.
    expect((await report(r, t.id, passing(t.version, { asset_ids: [mine] }))).status).toBe(200);
    expect(refused(await report(r, t.id, passing(t.version, { asset_ids: [mine] })))).toEqual([404, "file_not_found"]);
  });

  it("answers a retry with its first answer and binds each file once", async () => {
    const { r, t } = await ready();
    const file = await evidenceFile(r, r.member, t.id);
    const first = await report(r, t.id, passing(t.version, { asset_ids: [file] }), r.member, "tev-same");
    expect(first.status, first.text).toBe(200);
    const again = await report(r, t.id, passing(t.version, { asset_ids: [file] }), r.member, "tev-same");
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(first.body.id);
    expect(again.body.files.map((f: any) => f.id)).toEqual([file]);
    expect(await all(r.id, "SELECT count(*) AS n FROM qa_report")).toEqual([{ n: 1 }]);
    expect(await all(r.id, "SELECT report_id FROM qa_report_file WHERE asset_id = ?", file)).toEqual([{ report_id: first.body.id }]);
  });
});

describe("erasing a report with evidence files", () => {
  it("removes its files, empties their names, scrubs kept answers, and keeps them known as evidence", async () => {
    const { r, t } = await ready();
    const file = await evidenceFile(r, r.member, t.id);
    const filed = await report(r, t.id, passing(t.version, { asset_ids: [file] }), r.member, "tev-erase-submit");
    expect(filed.status, filed.text).toBe(200);
    const erased = await api(r.member, "POST", path(r, `/tasks/${t.id}/test-reports/${filed.body.id}/erase`), {});
    expect(erased.status, erased.text).toBe(200);
    expect(erased.body).toMatchObject({ erased: true, files: [], links: [] });
    expect(await all(r.id, "SELECT state, name, removed_by, purge_due_at IS NOT NULL AS purging FROM stored_object WHERE id = ?", file)).toEqual([
      { state: "removed", name: "", removed_by: r.member.id, purging: 1 },
    ]);
    expect(await all(r.id, "SELECT count(*) AS n FROM qa_report_evidence WHERE report_id = ?", filed.body.id)).toEqual([{ n: 0 }]);
    expect(await all(r.id, "SELECT asset_id, report_id FROM qa_report_file")).toEqual([{ asset_id: file, report_id: filed.body.id }]);
    const kept = (await all(r.id, "SELECT response_json FROM idempotency")).map((a: any) => a.response_json).join("");
    expect(kept).not.toContain(NAME);
    const replay = await report(r, t.id, passing(t.version, { asset_ids: [file] }), r.member, "tev-erase-submit");
    expect(replay.body).toMatchObject({ id: filed.body.id, erased: true, files: [] });
    expect((await download(r, r.owner, file)).status).toBe(410);
    expect(await listedFiles(r, r.owner)).toEqual([]);
    expect(refused(await api(r.owner, "POST", path(r, `/files/${file}/links`), { task_id: t.id }))).toEqual([404, "file_not_found"]);
  });

  it("forgets an evidence upload dropped before it finished, its name scrubbed", async () => {
    const { r, t } = await ready();
    const open = await startUpload(r, r.member, { report_task_id: t.id });
    expect(open.status, open.text).toBe(200);
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET upload_expires_at = ? WHERE id = ?", Date.now() - 2 * 60 * 60 * 1000, open.body.id));
    await alarmPass(stub(r.id));
    expect(await all(r.id, "SELECT id FROM stored_object WHERE id = ?", open.body.id)).toEqual([]);
    expect(await all(r.id, "SELECT asset_id FROM qa_report_file")).toEqual([]);
    const kept = (await all(r.id, "SELECT response_json FROM idempotency")).map((a: any) => a.response_json).join("");
    expect(kept).not.toContain(NAME);
    // The uploader leaving the room drops what they were still sending, and its row with it.
    const leaving = await startUpload(r, r.admin, { report_task_id: t.id });
    expect(leaving.status).toBe(200);
    expect((await api(r.owner, "DELETE", path(r, `/members/${r.admin.id}`), { policy_version: await policyVersion(r) })).status).toBe(200);
    expect(await all(r.id, "SELECT asset_id FROM qa_report_file")).toEqual([]);
  });
});

const removeFile = (r: Room, who: Who, file: string) => api(who, "POST", path(r, `/files/${file}/remove`), {});
const fileState = (r: Room, file: string) => all(r.id, "SELECT state, name, removed_by FROM stored_object WHERE id = ?", file);
const removedBySystem = [{ state: "removed", name: "", removed_by: "podster" }];

describe("removing evidence files (the security review of PR 1345)", () => {
  it("lets the uploader remove their own unfiled file, never a filed one, and keeps an unfiled one hidden from the owner", async () => {
    const { r, t } = await ready();
    const unfiled = await evidenceFile(r, r.member, t.id);
    // The owner can't see someone's unfiled upload, so can't remove it either.
    expect(refused(await fileRead(r, r.owner, unfiled))).toEqual([404, "file_not_found"]);
    expect(refused(await removeFile(r, r.owner, unfiled))).toEqual([404, "file_not_found"]);
    expect(refused(await removeFile(r, r.admin, unfiled))).toEqual([404, "file_not_found"]);
    const gone = await removeFile(r, r.member, unfiled);
    expect(gone.status, gone.text).toBe(200);
    expect(await fileState(r, unfiled)).toEqual([{ state: "removed", name: "", removed_by: r.member.id }]);
    const kept = (await all(r.id, "SELECT response_json FROM idempotency")).map((a: any) => a.response_json).join("");
    expect(kept).not.toContain(NAME);
    // An agent uploader may too.
    const agents_ = await evidenceFile(r, agents.member, t.id);
    expect((await removeFile(r, agents.member, agents_)).status).toBe(200);
    // Once a report holds it, it's the room's record: its uploader may not, the owner may.
    const filedFile = await evidenceFile(r, r.member, t.id);
    expect((await report(r, t.id, passing(t.version, { asset_ids: [filedFile] }))).status).toBe(200);
    expect(refused(await removeFile(r, r.member, filedFile))).toEqual([403, "not_allowed"]);
    expect((await removeFile(r, r.owner, filedFile)).status).toBe(200);
  });

  it("scrubs a file the owner removes from the reporter's kept answer, without erasing the report", async () => {
    const { r, t } = await ready();
    const first = await evidenceFile(r, r.member, t.id);
    const second = await evidenceFile(r, r.member, t.id);
    const filed = await report(r, t.id, passing(t.version, { asset_ids: [first, second] }), r.member, "tev-scrub-one");
    expect(filed.status, filed.text).toBe(200);
    expect((await removeFile(r, r.owner, first)).status).toBe(200);
    const replay = await report(r, t.id, passing(t.version, { asset_ids: [first, second] }), r.member, "tev-scrub-one");
    expect(replay.body.id).toBe(filed.body.id);
    expect(replay.body.files.map((f: any) => f.id)).toEqual([second]);
    expect(replay.body.erased).toBe(false);
    const read = await api(r.owner, "GET", path(r, `/tasks/${t.id}/test-reports/${filed.body.id}`));
    expect(read.body.files.map((f: any) => f.id)).toEqual([second]);
    expect(await fileState(r, first)).toEqual([{ state: "removed", name: "", removed_by: r.owner.id }]);
  });
});

describe("the sweep of unfiled evidence files (the security review of PR 1345)", () => {
  it("removes a canceled task's unfiled files at once, and leaves filed ones", async () => {
    const { r, t } = await ready();
    const unfiled = await evidenceFile(r, r.member, t.id, "scanning");
    const filedFile = await evidenceFile(r, r.member, t.id);
    expect((await report(r, t.id, passing(t.version, { asset_ids: [filedFile] }))).status).toBe(200);
    const read = await api(r.owner, "GET", path(r, `/tasks/${t.id}`));
    const canceled = await api(r.owner, "POST", path(r, `/tasks/${t.id}/cancel`), { version: read.body.task.version, reason: "Not needed" });
    expect(canceled.status, canceled.text).toBe(200);
    expect(await fileState(r, unfiled)).toEqual(removedBySystem);
    expect((await fileState(r, filedFile))[0].state).toBe("ready");
    const events = await all(r.id, "SELECT actor_id, reason FROM event WHERE type = 'object.removed'");
    expect(events).toEqual([{ actor_id: "podster", reason: null }]);
    // A task canceled another way is found by the alarm.
    const other = await task(r);
    const late = await evidenceFile(r, r.member, other.id);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET status = 'canceled' WHERE id = ?", other.id));
    await alarmPass(stub(r.id));
    expect(await fileState(r, late)).toEqual(removedBySystem);
  });

  it("removes the files of an uploader who leaves, or may no longer report on the task", async () => {
    const { r, t } = await ready();
    const admins = await evidenceFile(r, r.admin, t.id);
    const members = await evidenceFile(r, r.member, t.id);
    expect((await api(r.owner, "DELETE", path(r, `/members/${r.admin.id}`), { policy_version: await policyVersion(r) })).status).toBe(200);
    expect(await fileState(r, admins)).toEqual(removedBySystem);
    expect((await fileState(r, members))[0].state).toBe("ready");
    // A named guest taken off the task's testers loses what they hadn't filed.
    expect((await testers(r, t.id, [r.guest.id])).status).toBe(200);
    const guests = await evidenceFile(r, r.guest, t.id);
    expect((await testers(r, t.id, [])).status).toBe(200);
    expect(await fileState(r, guests)).toEqual(removedBySystem);
    // Lost access the room didn't see happen (here, a grant narrowed behind its back) isn't among the alarm's candidates,
    // which are read from the room's rows alone, so it waits for the week's window.
    await inRoom(r.id, (sql) => sql.exec("UPDATE access_grant SET tasks = 'own' WHERE principal_id = ?", r.member.id));
    await alarmPass(stub(r.id));
    expect((await fileState(r, members))[0].state).toBe("ready");
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET created_at = ? WHERE id = ?", Date.now() - 8 * 24 * 60 * 60 * 1000, members));
    await alarmPass(stub(r.id));
    expect(await fileState(r, members)).toEqual(removedBySystem);
  });

  it("removes an unfiled file 7 days after its upload, and not before", async () => {
    const { r, t } = await ready();
    const day = 24 * 60 * 60 * 1000;
    const fresh = await evidenceFile(r, r.member, t.id);
    const old = await evidenceFile(r, r.member, t.id);
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE stored_object SET created_at = ? WHERE id = ?", Date.now() - 8 * day, old);
      sql.exec("UPDATE stored_object SET created_at = ? WHERE id = ?", Date.now() - 6 * day, fresh);
    });
    await alarmPass(stub(r.id));
    expect(await fileState(r, old)).toEqual(removedBySystem);
    expect((await fileState(r, fresh))[0].state).toBe("ready");
  });

  it("has the alarm pick only files already due, so one not yet due isn't judged again each pass", async () => {
    const { r, t } = await ready();
    const day = 24 * 60 * 60 * 1000;
    const old = await evidenceFile(r, r.member, t.id);
    const fresh = await evidenceFile(r, r.member, t.id);
    // A test build fails any rule removal of a file whose ID holds `failrule` (removal.rs), so the alarm trying the fresh
    // file at all would log `storage.rule_removal_failed` for it.
    const trap = "obj_failrule_tev_fresh";
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE stored_object SET created_at = ? WHERE id = ?", Date.now() - 8 * day, old);
      sql.exec("UPDATE stored_object SET id = ?, created_at = ? WHERE id = ?", trap, Date.now() - 6 * day, fresh);
      sql.exec("UPDATE qa_report_file SET asset_id = ? WHERE asset_id = ?", trap, fresh);
    });
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    try {
      await alarmPass(stub(r.id));
    } finally {
      vi.restoreAllMocks();
    }
    expect(lines.filter((l) => l.includes("storage.rule_removal_failed"))).toEqual([]);
    expect(await fileState(r, old)).toEqual(removedBySystem);
    expect((await fileState(r, trap))[0].state).toBe("ready");
    // Once it's due, the alarm does try it, and the test build's failure shows that.
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET created_at = ? WHERE id = ?", Date.now() - 8 * day, trap));
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    try {
      await alarmPass(stub(r.id));
    } finally {
      vi.restoreAllMocks();
    }
    expect(lines.filter((l) => l.includes("storage.rule_removal_failed")).map((l) => JSON.parse(l).object)).toEqual([trap]);
    expect((await fileState(r, trap))[0].state).toBe("ready");
  });
});

const DAY = 24 * 60 * 60 * 1000;
const roomUsed = async (r: Room) => (await api(r.owner, "GET", path(r, "/files"))).body.quota.used as number;
const downloadRefusal = async (r: Room, who: Who, file: string) => {
  const res = await download(r, who, file);
  const text = await res.text();
  return [res.status, text ? JSON.parse(text)?.error?.code : undefined];
};
/** What each reader of the report sees of its files: id, state and whether there's a way to the bytes. */
const shownFiles = async (r: Room, who: Who, taskId: string, reportId: string) => {
  const read = await api(who, "GET", path(r, `/tasks/${taskId}/test-reports/${reportId}`));
  expect(read.status, read.text).toBe(200);
  return (read.body.files as any[]).map((f) => [f.id, f.state, f.download_path !== null]);
};

describe("a filed report's evidence file the scanner blocks or fails (TESTING.md, unverified as of 2026-12-25)", () => {
  it("shows a blocked file as blocked, never serves it, and the sweep removes it 7 days on while the report stays", async () => {
    const { r, t } = await ready();
    const clean = await evidenceFile(r, r.member, t.id);
    const doomed = await evidenceFile(r, r.member, t.id, "scanning");
    const filed = await report(r, t.id, passing(t.version, { asset_ids: [clean, doomed] }), r.member, "tev-blocked-submit");
    expect(filed.status, filed.text).toBe(200);
    // The scanner's verdict arrives after the report holds the file.
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET state = 'blocked', scanned_at = ? WHERE id = ?", Date.now(), doomed));
    for (const who of [r.owner, r.admin, r.member, agents.member]) {
      expect(await shownFiles(r, who, t.id, filed.body.id), who.id).toEqual([[clean, "ready", true], [doomed, "blocked", false]]);
      const read = await fileRead(r, who, doomed);
      expect([read.status, read.body.state, read.body.download_path], who.id).toEqual([200, "blocked", null]);
      expect(await downloadRefusal(r, who, doomed), who.id).toEqual([409, "file_not_available"]);
    }
    const listed = await api(r.owner, "GET", path(r, `/tasks/${t.id}/test-reports`));
    expect(listed.body.reports[0].files.map((f: any) => [f.id, f.state])).toEqual([[clean, "ready"], [doomed, "blocked"]]);
    // Oversight sees its name and status only, as for any file.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET assignee_id = ? WHERE id = ?", agents.member.id, t.id));
    const overseen = await api(overseer, "GET", path(r, `/agents/${agents.member.id}/tasks/${t.id}/test-reports/${filed.body.id}`));
    expect(overseen.status, overseen.text).toBe(200);
    expect(overseen.body.files).toEqual([{ id: clean, name: NAME, state: "ready" }, { id: doomed, name: NAME, state: "blocked" }]);
    // Its bytes still count toward the room's 5 GB until the sweep removes it.
    expect(await roomUsed(r)).toBe(2 * BYTES.length);
    // Not before 7 days from the verdict.
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET scanned_at = ? WHERE id = ?", Date.now() - 6 * DAY, doomed));
    await alarmPass(stub(r.id));
    expect((await fileState(r, doomed))[0].state).toBe("blocked");
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET scanned_at = ? WHERE id = ?", Date.now() - 8 * DAY, doomed));
    await alarmPass(stub(r.id));
    // Removed by the system with its name emptied, as every removed evidence file is (the security review of PR 1345).
    expect(await fileState(r, doomed)).toEqual(removedBySystem);
    expect((await fileState(r, clean))[0].state).toBe("ready");
    expect(await all(r.id, "SELECT asset_id, report_id FROM qa_report_file WHERE asset_id = ?", doomed)).toEqual([{ asset_id: doomed, report_id: filed.body.id }]);
    // The report stays, holding what's left.
    for (const who of [r.owner, r.member]) expect(await shownFiles(r, who, t.id, filed.body.id), who.id).toEqual([[clean, "ready", true]]);
    const after = await api(r.owner, "GET", path(r, `/tasks/${t.id}/test-reports/${filed.body.id}`));
    expect([after.body.erased, after.body.overall]).toEqual([false, "pass"]);
    expect(await downloadRefusal(r, r.owner, doomed)).toEqual([410, "file_removed"]);
    // Kept answers no longer name it: the reporter's replay loses it, and its upload answer's name is emptied.
    const replay = await report(r, t.id, passing(t.version, { asset_ids: [clean, doomed] }), r.member, "tev-blocked-submit");
    expect([replay.body.id, replay.body.files.map((f: any) => f.id)]).toEqual([filed.body.id, [clean]]);
    const uploadAnswer = await all(r.id, "SELECT json_extract(response_json, '$.name') AS name FROM idempotency WHERE json_valid(response_json) AND json_extract(response_json, '$.id') = ?", doomed);
    expect(uploadAnswer).toEqual([{ name: "" }]);
    expect(await roomUsed(r)).toBe(BYTES.length);
    expect(await all(r.id, "SELECT actor_id FROM event WHERE type = 'object.removed'")).toEqual([{ actor_id: "podster" }]);
  });

  it("fails a filed file whose scan ran out of time, never serves it, and the sweep removes it 7 days on while the report stays", async () => {
    const { r, t } = await ready();
    const stuck = await evidenceFile(r, r.member, t.id, "scanning");
    const filed = await report(r, t.id, passing(t.version, { asset_ids: [stuck] }));
    expect(filed.status, filed.text).toBe(200);
    // Its scan began two hours ago and no verdict came: the alarm fails it closed, and that's its verdict.
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET scanning_since = ? WHERE id = ?", Date.now() - 2 * 60 * 60 * 1000, stuck));
    await alarmPass(stub(r.id));
    const [row] = await all(r.id, "SELECT state, scanned_at IS NOT NULL AS judged FROM stored_object WHERE id = ?", stuck);
    expect(row).toEqual({ state: "failed", judged: 1 });
    for (const who of [r.owner, r.admin, r.member, agents.member]) {
      expect(await shownFiles(r, who, t.id, filed.body.id), who.id).toEqual([[stuck, "failed", false]]);
      expect(await downloadRefusal(r, who, stuck), who.id).toEqual([409, "file_not_available"]);
    }
    expect(await roomUsed(r)).toBe(BYTES.length);
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET scanned_at = ? WHERE id = ?", Date.now() - 6 * DAY, stuck));
    await alarmPass(stub(r.id));
    expect((await fileState(r, stuck))[0].state).toBe("failed");
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET scanned_at = ? WHERE id = ?", Date.now() - 8 * DAY, stuck));
    await alarmPass(stub(r.id));
    expect(await fileState(r, stuck)).toEqual(removedBySystem);
    expect(await shownFiles(r, r.owner, t.id, filed.body.id)).toEqual([]);
    expect((await api(r.owner, "GET", path(r, `/tasks/${t.id}/test-reports`))).body.reports.map((x: any) => x.id)).toEqual([filed.body.id]);
    expect(await downloadRefusal(r, r.owner, stuck)).toEqual([410, "file_removed"]);
    expect(await roomUsed(r)).toBe(0);
  });

  it("frees a slot of the uploader's 5 for a file that failed, as for one blocked, and a filed one never takes a slot", async () => {
    const { r, t } = await ready();
    const five: string[] = [];
    for (let i = 0; i < 5; i++) five.push(await evidenceFile(r, r.member, t.id));
    expect(refused(await startUpload(r, r.member, { report_task_id: t.id }))).toEqual([409, "limit_exceeded"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET state = 'failed', scanned_at = ? WHERE id = ?", Date.now(), five[0]));
    expect((await startUpload(r, r.member, { report_task_id: t.id })).status).toBe(200);
    // That new upload holds the freed slot while its grant lasts.
    expect(refused(await startUpload(r, r.member, { report_task_id: t.id }))).toEqual([409, "limit_exceeded"]);
    // A failed file can't be filed; filing the ready four frees their slots, and their later block doesn't change that.
    expect(refused(await report(r, t.id, passing(t.version, { asset_ids: [five[0]] })))).toEqual([409, "file_not_available"]);
    const filed = await report(r, t.id, passing(t.version, { asset_ids: five.slice(1) }));
    expect(filed.status, filed.text).toBe(200);
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET state = 'blocked', scanned_at = ? WHERE id = ?", Date.now(), five[1]));
    for (let i = 0; i < 4; i++) expect((await startUpload(r, r.member, { report_task_id: t.id })).status, `upload ${i}`).toBe(200);
    expect(refused(await startUpload(r, r.member, { report_task_id: t.id }))).toEqual([409, "limit_exceeded"]);
  });
});

describe("sending an evidence file's bytes", () => {
  it("is refused once the task is canceled or Testing is off mid-upload", async () => {
    const { r, t } = await ready();
    const put = async (made: any) => {
      const res = await SELF.fetch(`https://api.internal${made.body.upload_path}`, { method: "PUT", headers: { authorization: `Bearer ${made.body.token}` }, body: BYTES as any });
      const text = await res.text();
      return [res.status, text ? JSON.parse(text)?.error?.code : undefined];
    };
    const offMid = await startUpload(r, r.member, { report_task_id: t.id });
    expect((await switchTesting(r, false)).status).toBe(200);
    expect(await put(offMid)).toEqual([409, "testing_off"]);
    expect((await switchTesting(r, true)).status).toBe(200);
    const cancelMid = await startUpload(r, r.member, { report_task_id: t.id });
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET status = 'canceled' WHERE id = ?", t.id));
    expect(await put(cancelMid)).toEqual([409, "invalid_transition"]);
  });
});

const SIZE = 1_000_000;
const used = async (r: Room) => (await api(r.owner, "GET", path(r, "/files"))).body.quota.used as number;
const send = async (made: any) => {
  const res = await SELF.fetch(`https://api.internal${made.body.upload_path}`, { method: "PUT", headers: { authorization: `Bearer ${made.body.token}` }, body: BYTES as any });
  const text = await res.text();
  return [res.status, text ? JSON.parse(text)?.error?.code : undefined];
};
const reserve = async (r: Room, who: Who, taskId: string, size = SIZE) => {
  const made = await startUpload(r, who, { report_task_id: taskId }, size);
  expect(made.status, made.text).toBe(200);
  return made;
};

describe("unfinished evidence reservations (ruling 2026-12-23, after PR 1354's staging check)", () => {
  it("end at once when their task is canceled, giving their space back, and a later send is refused", async () => {
    const { r, t } = await ready();
    const before = await used(r);
    const made = await reserve(r, r.member, t.id);
    expect(await used(r)).toBe(before + SIZE);
    const read = await api(r.owner, "GET", path(r, `/tasks/${t.id}`));
    expect((await api(r.owner, "POST", path(r, `/tasks/${t.id}/cancel`), { version: read.body.task.version, reason: "Not needed" })).status).toBe(200);
    expect(await used(r)).toBe(before);
    expect(await all(r.id, "SELECT id FROM stored_object WHERE id = ?", made.body.id)).toEqual([]);
    expect(await all(r.id, "SELECT asset_id FROM qa_report_file WHERE asset_id = ?", made.body.id)).toEqual([]);
    expect(await all(r.id, "SELECT action, actor_id FROM audit_event WHERE target_id = ? AND action = 'object.upload_dropped'", made.body.id)).toEqual([{ action: "object.upload_dropped", actor_id: r.owner.id }]);
    expect(await send(made)).toEqual([404, "upload_not_found"]);
  });

  it("end at once when their uploader leaves or may no longer report on the task, and a later send is refused", async () => {
    const { r, t } = await ready();
    const before = await used(r);
    const admins = await reserve(r, r.admin, t.id);
    expect((await testers(r, t.id, [r.guest.id])).status).toBe(200);
    const guests = await reserve(r, r.guest, t.id);
    // The member's is the size of what's sent, so its send below can finish.
    const members = await reserve(r, r.member, t.id, BYTES.length);
    expect(await used(r)).toBe(before + 2 * SIZE + BYTES.length);
    // Departure.
    expect((await api(r.owner, "DELETE", path(r, `/members/${r.admin.id}`), { policy_version: await policyVersion(r) })).status).toBe(200);
    expect(await used(r)).toBe(before + SIZE + BYTES.length);
    expect(await send(admins)).toEqual([404, "upload_not_found"]);
    // Lost report rights: the guest is taken off the task's testers. The member, who still may, keeps theirs.
    expect((await testers(r, t.id, [])).status).toBe(200);
    expect(await used(r)).toBe(before + BYTES.length);
    expect(await send(guests)).toEqual([404, "upload_not_found"]);
    const sent = await send(members);
    expect(sent[0]).toBe(200);
  });
});

/** What a recorded role or access change leaves of an uploader's evidence: their stored unfiled file and their unfinished reservation. */
async function holdings(r: Room, who: Who, taskId: string) {
  const file = await evidenceFile(r, who, taskId);
  // The size of what's sent, so a send that's still allowed can finish.
  const pending = await reserve(r, who, taskId, BYTES.length);
  return { file, pending };
}
/** Their stored file was removed by the system, their reservation ended with its space freed, and a later send is refused. */
async function dropped(r: Room, held: { file: string; pending: any }) {
  expect(await fileState(r, held.file)).toEqual(removedBySystem);
  expect(await all(r.id, "SELECT id FROM stored_object WHERE id = ?", held.pending.body.id)).toEqual([]);
  expect(await all(r.id, "SELECT asset_id FROM qa_report_file WHERE asset_id = ?", held.pending.body.id)).toEqual([]);
  expect(await send(held.pending)).toEqual([404, "upload_not_found"]);
}
/** Their stored file is still there and their reservation can still be sent. */
async function kept(r: Room, held: { file: string; pending: any }) {
  expect((await fileState(r, held.file))[0].state).toBe("ready");
  expect((await send(held.pending))[0]).toBe(200);
}

describe("a recorded role or access change ends evidence its uploader may no longer report with (slice T5, PR 1356's gap)", () => {
  it("removes a person member's unfiled files and ends their reservations when they're made a guest", async () => {
    const { r, t } = await ready();
    const before = await used(r);
    const members = await holdings(r, r.member, t.id);
    const admins = await holdings(r, r.admin, t.id);
    expect(await used(r)).toBe(before + 4 * BYTES.length);
    const changed = await api(r.owner, "POST", path(r, `/members/${r.member.id}/role`), { role: "guest", policy_version: await policyVersion(r) }, undefined,
      { target_member: { person: r.member.id, orgs: { [r.member.org]: 1 } } });
    expect(changed.status, changed.text).toBe(200);
    // Both the removed file's space and the reservation's are back at once.
    expect(await used(r)).toBe(before + 2 * BYTES.length);
    await dropped(r, members);
    // The admin, who still may report, keeps theirs.
    await kept(r, admins);
  });

  it("removes an agent's unfiled files and ends its reservations when the access route narrows it off the task", async () => {
    const { r, t } = await ready();
    const before = await used(r);
    const agents_ = await holdings(r, agents.member, t.id);
    const members = await holdings(r, r.member, t.id);
    expect(await used(r)).toBe(before + 4 * BYTES.length);
    // Its own tasks only: it neither holds nor created this one, so it can't read it.
    const narrowed = await api(r.owner, "PUT", path(r, `/members/${agents.member.id}/access`), { scopes: { tasks: "own" }, policy_version: await policyVersion(r) });
    expect(narrowed.status, narrowed.text).toBe(200);
    expect(await used(r)).toBe(before + 2 * BYTES.length);
    await dropped(r, agents_);
    await kept(r, members);
  });

  it("removes an agent's unfiled files and ends its reservations when ending its claim returns it to guest", async () => {
    const { r, t } = await ready();
    const opening = await api(r.owner, "POST", path(r, "/roles"), { title: "Tester", responsibilities: "Checks it", capacity: 1, preset: "member", policy_version: await policyVersion(r) });
    expect(opening.status, opening.text).toBe(200);
    const roles = path(r, `/roles/${opening.body.id}`);
    expect((await api(r.owner, "POST", `${roles}/invites`, { principal_id: agents.guest.id, policy_version: await policyVersion(r) })).status).toBe(200);
    expect((await api(agents.guest, "POST", `${roles}/claim`, {})).status).toBe(200);
    const guests = await holdings(r, agents.guest, t.id);
    const members = await holdings(r, r.member, t.id);
    expect((await api(agents.guest, "POST", `${roles}/release`, {})).status).toBe(200);
    await dropped(r, guests);
    await kept(r, members);
  });

  it("removes a returning agent's leftover unfiled files and ends its reservations when it comes back narrowed", async () => {
    const { r, t } = await ready();
    // None of the room's own departures leaves these behind (they're removed as the agent goes), so the agent's place is
    // ended directly here, leaving its file and reservation, to see that coming back judges them again.
    const leave = () => inRoom(r.id, (sql) => sql.exec("UPDATE member SET revoked_at = ?, revocation_reason = 'owner_withdrawn' WHERE principal_id = ?", Date.now(), agents.member.id));
    const comeBack = async (role: string) => {
      const invited = await api(r.owner, "POST", path(r, "/invitations"), { role, invited_org_id: AGENT_ORG, policy_version: await policyVersion(r) });
      expect(invited.status, invited.text).toBe(200);
      const accepted = await api(overseer, "POST", "/v1/invitations/accept", { token: invited.body.token, org_id: AGENT_ORG, agents: [agents.member.id] });
      expect(accepted.status, accepted.text).toBe(200);
    };
    // Back as a member, it may still report, so it keeps what it had.
    const first = await holdings(r, agents.member, t.id);
    await leave();
    await comeBack("member");
    await kept(r, first);
    // Back as a guest, it can't read the task any more: everything of its own goes, the two files it kept the first time
    // too. Its first two (the second sent) leave as much space as the member's two now hold.
    const before = await used(r);
    const second = await holdings(r, agents.member, t.id);
    const members = await holdings(r, r.member, t.id);
    await leave();
    await comeBack("guest");
    expect(await used(r)).toBe(before);
    await dropped(r, second);
    for (const file of [first.file, first.pending.body.id]) expect(await fileState(r, file), file).toEqual(removedBySystem);
    await kept(r, members);
  });
});

describe("room step qa_report_file", () => {
  it("runs on a populated room, adds the empty table and keeps the reports as they were", async () => {
    const { r, t } = await ready();
    expect((await report(r, t.id, passing(t.version))).status).toBe(200);
    const newest = await inRoom(r.id, schemaVersionOf);
    const before = await inRoom(r.id, (sql) => {
      sql.exec("DROP TABLE qa_report_file");
      rewindTo(sql, step("qa_report_file"));
      return JSON.stringify(sql.exec("SELECT * FROM qa_report").toArray());
    });
    expect((await api(r.owner, "GET", path(r))).status).toBe(200);
    await inRoom(r.id, (sql) => {
      expect(schemaVersionOf(sql)).toBe(newest);
      expect(sql.exec("SELECT count(*) AS n FROM qa_report_file").one().n).toBe(0);
      expect(JSON.stringify(sql.exec("SELECT * FROM qa_report").toArray())).toBe(before);
    });
  });

  it("holds an asset ID, a task and an optional report, one row an asset", async () => {
    const { r, t } = await ready();
    const insert = (asset: unknown, taskId: unknown) =>
      inRoom(r.id, (sql) => {
        try {
          sql.exec("INSERT INTO qa_report_file (asset_id, task_id, report_id) VALUES (?, ?, NULL)", asset, taskId);
          return true;
        } catch {
          return false;
        }
      });
    expect(await insert("obj_tev_a", t.id)).toBe(true);
    expect(await insert("obj_tev_a", t.id)).toBe(false);
    expect(await insert("", t.id)).toBe(false);
    expect(await insert("a".repeat(129), t.id)).toBe(false);
    expect(await insert("obj_tev_b", null)).toBe(false);
  });
});

describe("logs and events while a report is filed, linked and erased (QA-07, docs/spec/TESTING.md T7)", () => {
  it("carry IDs and codes only, never the reporter's text, links or file name", async () => {
    const { r, t } = await ready();
    const bug = await task(r);
    // Each canary is unique to one field, so a failure names the field that leaked.
    const canary = {
      notes: "qa07canary-notes",
      item: "qa07canary-item-note",
      tool: "qa07canary-tool",
      run: "https://qa07canary-run.example/run/1",
      link: "https://qa07canary-link.example/trace",
      file: "qa07canary-file.png",
    };
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    let filedId: string;
    try {
      const made = await startUpload(r, r.member, { report_task_id: t.id, name: canary.file });
      expect(made.status, made.text).toBe(200);
      const put = await SELF.fetch(`https://api.internal${made.body.upload_path}`, { method: "PUT", headers: { authorization: `Bearer ${made.body.token}` }, body: BYTES as any });
      expect(put.status).toBe(200);
      await put.text();
      await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET state = 'ready' WHERE id = ?", made.body.id));
      const filed = await report(r, t.id, passing(t.version, {
        overall: "fail", results: [{ item_no: 1, result: "failed", note: canary.item }, { item_no: 2, result: "passed" }],
        method: "automated", tool_label: canary.tool, run_link: canary.run, notes: canary.notes, links: [canary.link], asset_ids: [made.body.id],
      }));
      expect(filed.status, filed.text).toBe(200);
      filedId = filed.body.id;
      expect(filed.body.files.map((f: any) => f.name)).toEqual([canary.file]);
      const linked = await api(r.member, "POST", path(r, `/tasks/${t.id}/test-reports/${filedId}/tasks`), { task_id: bug.id });
      expect(linked.status, linked.text).toBe(200);
      expect((await testers(r, t.id, [r.guest.id, agents.guest.id])).status).toBe(200);
      const erased = await api(r.owner, "POST", path(r, `/tasks/${t.id}/test-reports/${filedId}/erase`), {});
      expect(erased.status, erased.text).toBe(200);
      await alarmPass(stub(r.id));
    } finally {
      vi.restoreAllMocks();
    }
    // The run did log, so an empty capture can't pass for a clean one.
    expect(lines.length).toBeGreaterThan(0);
    const rows = {
      event: await all(r.id, "SELECT * FROM event"),
      audit_event: await all(r.id, "SELECT * FROM audit_event"),
      outbox: await all(r.id, "SELECT * FROM outbox"),
    };
    expect(rows.event.map((e) => e.type)).toEqual(expect.arrayContaining(["test_report.submitted", "test_report.linked", "test_report.erased"]));
    for (const value of Object.values(canary)) {
      expect(lines.filter((l) => l.includes(value)), `log line holding ${value}`).toEqual([]);
      for (const [table, found] of Object.entries(rows)) expect(JSON.stringify(found), `${table} holding ${value}`).not.toContain(value);
    }
  });
});
