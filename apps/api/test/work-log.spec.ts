import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, expectNoAlarmSooner, manualAlarms, nextAlarm } from "./alarm";

// A submission's Agent work log (issue 980; AGENT-WORK-LOG.md): the submitting agent attaches a draft through
// `attachWorkLog`; only it and the person linked on its credential read the draft; the log's fields are closed; text
// with a hidden character or a secret is refused whole and kept nowhere; one log a submission, only while it's the latest
// and waiting for review; a review erases a draft; and no answer, event or replay record carries the text. The controller
// is told by a `work_log_review` notification, and edits, shares or omits the draft; a shared log is withdrawn by its
// controller or removed by the room's owner or a human admin, and ending one erases its text. Nothing here has run
// against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[]; linker?: string | null };
/** The person every test agent's credential names as its linker, unless a test names another (or none). */
const CONTROLLER_ID = "per_wlog_Controller";

async function assertion(who: Who) {
  // One clock reading for both times, so the token's life is exactly what it says.
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1, ...(who.linker === null ? {} : { linker: { person: who.linker ?? CONTROLLER_ID, since: 1 } }) }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `work-log-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const AGENT_ORG = "org_wlog_agents";
/** An admin of the agents' organization with no place in any room: registers them, and reads under oversight. */
const ORG_ADMIN: Who = { id: "per_wlog_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
const AGENT: Who = { id: "agt_wlog_coder", org: AGENT_ORG, kind: "agent" };
const OTHER_AGENT: Who = { id: "agt_wlog_other", org: AGENT_ORG, kind: "agent" };
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; member: Who; guest: Who; controller: Who; task: string };
/**
 * A room whose owner reviews a task the agent submitted (submission 1), with a person member who reads every submission,
 * a guest, and the agent's controller as a person member. Another agent is a member too.
 */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_wlog_${n}`;
  const owner: Who = { id: `per_wlog_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Customer order tracker" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const member: Who = { id: `per_wlog_mem_${n}`, org };
  const guest: Who = { id: `per_wlog_gst_${n}`, org };
  const controller: Who = { id: CONTROLLER_ID, org };
  const task = `tsk_wlog_${n}`;
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(member, "person", "member");
    grant(member, "all_create");
    add(controller, "person", "member");
    grant(controller, "all_create");
    add(guest, "person", "guest");
    for (const agent of [AGENT, OTHER_AGENT]) {
      add(agent, "agent", "member");
      grant(agent, "all_create");
    }
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, submission_no, created_at, updated_at) VALUES (?, 'Orders page', 'Show orders', ?, ?, ?, 'submitted', 3, 1, 1, 1)", task, owner.id, AGENT.id, owner.id);
    sql.exec("INSERT INTO submission (task_id, submission_no, task_version, note, submitted_by, submitted_org, created_at) VALUES (?, 1, 3, 'Done.', ?, ?, 2)", task, AGENT.id, AGENT.org);
  });
  return { id, owner, member, guest, controller, task };
}

const logPath = (r: Room, n: number | string = 1) => `/v1/workspaces/${r.id}/tasks/${r.task}/submissions/${n}/work-log`;
const LOG = {
  instructions: ["Follow the brief's order states."],
  choices: ["Kept orders in local storage, as the task said."],
  checked: ["Moved an order to Ready at phone width."],
  unverified: ["Didn't run the tests: Docker wasn't running."],
};
const attach = (r: Room, body: object = LOG, who: Who = AGENT, n: number | string = 1, idempotencyKey?: string) => api(who, "PUT", logPath(r, n), body, idempotencyKey);
const stored = (r: Room) => all(r.id, "SELECT * FROM submission_work_log");

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const agent of [AGENT, OTHER_AGENT]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(ORG_ADMIN) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("attaching a work log (attachWorkLog)", () => {
  it("stores the agent's draft, answers IDs only, and keeps the submission's commit and the controller", async () => {
    const r = await room();
    const done = await attach(r);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toEqual({ task_id: r.task, submission_no: 1, state: "draft", source: "mcp", version: 1 });
    const [row] = await stored(r);
    expect(row).toMatchObject({ source: "mcp", state: "draft", controller_id: CONTROLLER_ID, attached_by: AGENT.id, has_excerpts: 0, observed_json: null, excerpts_json: null });
    expect(JSON.parse(row.reported_json)).toEqual(LOG);
    // One ID-only event, about the controller and sent to them alone, and the stored replay answer has no text.
    expect(await all(r.id, "SELECT type, actor_id, subject_id, reason FROM event WHERE type LIKE '%work_log%'")).toEqual([
      { type: "submission.work_log_drafted", actor_id: AGENT.id, subject_id: CONTROLLER_ID, reason: null },
    ]);
    expect(await all(r.id, "SELECT o.recipient_principal_id AS who FROM outbox o JOIN event e ON e.id = o.event_id WHERE e.type LIKE '%work_log%'")).toEqual([{ who: CONTROLLER_ID }]);
    const replays = await all(r.id, "SELECT * FROM idempotency");
    expect(JSON.stringify(replays)).not.toContain("local storage");
  });

  it("answers a retried key as the first time, and refuses a second log for the same submission", async () => {
    const r = await room();
    const first = await attach(r, LOG, AGENT, 1, "wlog-same-key");
    expect((await attach(r, LOG, AGENT, 1, "wlog-same-key")).body).toEqual(first.body);
    expect(refused(await attach(r))).toEqual([409, "work_log_exists"]);
    expect(await stored(r)).toHaveLength(1);
  });

  it("is only the submitting agent's, and only with a person linked on its credential", async () => {
    const r = await room();
    expect(refused(await attach(r, LOG, OTHER_AGENT))).toEqual([403, "not_allowed"]);
    expect(refused(await attach(r, LOG, { ...AGENT, linker: null }))).toEqual([403, "not_allowed"]);
    // A person's PUT is the controller's edit of a draft: with none to edit, there's no log, whoever asks.
    for (const person of [r.owner, r.controller, r.member]) expect(refused(await attach(r, LOG, person)), person.id).toEqual([404, "work_log_not_found"]);
    // A submission that doesn't exist is answered as another's.
    expect(refused(await attach(r, LOG, AGENT, 2))).toEqual([403, "not_allowed"]);
    expect(refused(await attach(r, LOG, AGENT, "0"))).toEqual([400, "invalid_argument"]);
    expect(await stored(r)).toEqual([]);
  });

  it("refuses a log with a secret, a hidden character, an unknown field or no items, and keeps nothing of it", async () => {
    const r = await room();
    for (const text of ["Pushed with ghp_0123456789abcdefghijABCDEFGHIJ", "set password: hunter2hunter2", "used sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv"]) {
      expect(refused(await attach(r, { ...LOG, checked: [text] })), text).toEqual([422, "work_log_secret"]);
    }
    for (const body of [
      { ...LOG, choices: ["hid​den"] },
      { ...LOG, choices: ["two\nlines"] },
      { ...LOG, transcript: "everything" },
      { ...LOG, recorded: { commit_sha: "a".repeat(40) } },
      // The contract names `version` for the controller's edit alone: an agent's attach is refused it.
      { ...LOG, version: 1 },
      { reported: LOG },
      { instructions: [] },
      { ...LOG, checked: "not a list" },
      { ...LOG, checked: [7] },
      { ...LOG, unverified: Array.from({ length: 11 }, (_, i) => `item ${i}`) },
      { ...LOG, unverified: ["x".repeat(281)] },
    ]) expect(refused(await attach(r, body)), JSON.stringify(body).slice(0, 60)).toEqual([400, "invalid_argument"]);
    // Runner's observed part needs a proven Runner pairing (ruling 104; work-log-observed.spec.ts): refused by name here.
    expect(refused(await attach(r, { ...LOG, observed: { tools: [] } }))).toEqual([403, "not_allowed"]);
    // Prompt excerpts need their controller's opt-in, off by default (work-log-settings.spec.ts turns it on).
    expect(refused(await attach(r, { ...LOG, excerpts: ["Make it work offline."] }))).toEqual([403, "not_allowed"]);
    expect(await stored(r)).toEqual([]);
    expect((await attach(r)).status).toBe(200);
  });

  it("is closed once the submission is reviewed or isn't the latest, and a review erases a draft", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    const asked = await api(r.owner, "POST", `/v1/workspaces/${r.id}/tasks/${r.task}/request-changes`, { submission_no: 1, reason: "Make the buttons bigger." });
    expect(asked.status, asked.text).toBe(200);
    expect(await stored(r)).toEqual([]);
    expect(refused(await attach(r))).toEqual([409, "work_log_closed"]);
    expect(refused(await api(AGENT, "GET", logPath(r)))).toEqual([404, "work_log_not_found"]);
  });
});

describe("the submission's commit on the log", () => {
  it("is copied only when it's a full commit ID, and anything else is left out rather than failing", async () => {
    const r = await room();
    await inRoom(r.id, (sql) => sql.exec("UPDATE submission SET commit_sha = 'NOT-A-SHA' WHERE task_id = ?", r.task));
    const done = await attach(r);
    expect(done.status, done.text).toBe(200);
    expect((await stored(r))[0].commit_sha).toBeNull();
    const s = await room();
    await inRoom(s.id, (sql) => sql.exec("UPDATE submission SET commit_sha = ? WHERE task_id = ?", "ab".repeat(20), s.task));
    expect((await attach(s)).status).toBe(200);
    expect((await stored(s))[0].commit_sha).toBe("ab".repeat(20));
    expect((await api(AGENT, "GET", logPath(s))).body.recorded.commit_sha).toBe("ab".repeat(20));
  });
});

describe("reading a work log (getWorkLog)", () => {
  it("shows a draft to its agent and its controller only, with Podster's part derived from the submission", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    for (const reader of [AGENT, r.controller]) {
      const read = await api(reader, "GET", logPath(r));
      expect(read.status, read.text).toBe(200);
      expect(read.body).toMatchObject({
        state: "draft", source: "mcp", reported: LOG, observed: null, excerpts: null, shared_at: null, ended_at: null, version: 1,
        recorded: { submission_no: 1, task_version: 3, submitted_by: { id: AGENT.id, org: AGENT_ORG }, submitted_at: 2, commit_sha: null, no_code: false, connection: "mcp" },
      });
    }
    // The reviewer, the owner, a member who reads every submission and another agent are told there's none.
    for (const reader of [r.owner, r.member, OTHER_AGENT]) expect(refused(await api(reader, "GET", logPath(r))), reader.id).toEqual([404, "work_log_not_found"]);
    // A guest who can't read the task is told so, as getTask tells them.
    expect(refused(await api(r.guest, "GET", logPath(r)))).toEqual([404, "task_not_found"]);
  });

  it("answers one way for no log, a draft that isn't yours and a submission that doesn't exist", async () => {
    const r = await room();
    const none = await api(r.owner, "GET", logPath(r));
    expect((await attach(r)).status).toBe(200);
    const hidden = await api(r.owner, "GET", logPath(r));
    const missing = await api(r.owner, "GET", logPath(r, 9));
    expect([none.text, hidden.text, missing.text].every((t) => t === none.text)).toBe(true);
    expect(refused(none)).toEqual([404, "work_log_not_found"]);
  });

  it("never shows a draft to the agent's organization admin under oversight, and shows a shared one", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    const overseen = `/v1/workspaces/${r.id}/agents/${AGENT.id}/tasks/${r.task}/submissions/1/work-log`;
    expect(refused(await api(ORG_ADMIN, "GET", overseen))).toEqual([404, "work_log_not_found"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE submission_work_log SET state = 'shared', shared_by = ?, shared_at = 7, version = 2", CONTROLLER_ID));
    const read = await api(ORG_ADMIN, "GET", overseen);
    expect(read.status, read.text).toBe(200);
    expect(read.body).toMatchObject({ state: "shared", reported: LOG });
  });

  it("shows a shared log to whoever reads the submission, and an ended one as an ID-only line", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    // Sharing is a later slice's command; the row is moved by hand to read it as one would be.
    await inRoom(r.id, (sql) => sql.exec("UPDATE submission_work_log SET state = 'shared', shared_by = ?, shared_at = 7, version = 2", CONTROLLER_ID));
    for (const reader of [r.owner, r.member, AGENT]) expect((await api(reader, "GET", logPath(r))).body, reader.id).toMatchObject({ state: "shared", reported: LOG, shared_by: CONTROLLER_ID });
    // A guest who can't read the task doesn't read it.
    expect(refused(await api(r.guest, "GET", logPath(r)))).toEqual([404, "task_not_found"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE submission_work_log SET state = 'removed', reported_json = NULL, ended_by = ?, ended_at = 9, version = 3", r.owner.id));
    expect((await api(r.member, "GET", logPath(r))).body).toMatchObject({ state: "removed", reported: null, excerpts: null, ended_by: r.owner.id, ended_at: 9 });
  });
});

const read = (r: Room, who: Who) => api(who, "GET", logPath(r));
const move = (r: Room, who: Who, verb: string, version: number) => api(who, "POST", `${logPath(r)}/${verb}`, { version });
const edit = (r: Room, who: Who, body: object) => api(who, "PUT", logPath(r), body);
/** The work-log state `getTask` shows `who` on submission 1. */
const shownState = async (r: Room, who: Who) => {
  const task = await api(who, "GET", `/v1/workspaces/${r.id}/tasks/${r.task}`);
  expect(task.status, task.text).toBe(200);
  return task.body.submissions[0].work_log;
};
/** The work-log events `who` sees in the task's history. */
const seenEvents = async (r: Room, who: Who) =>
  ((await api(who, "GET", `/v1/workspaces/${r.id}/tasks/${r.task}`)).body.history as any[]).map((h) => h.type).filter((t: string) => t.includes("work_log"));
/** `who`'s work-log notifications from this room. */
const reviewNotices = async (r: Room, who: Who) => {
  await alarmPass(stub(r.id));
  const answer = await api(who, "GET", "/v1/notifications");
  expect(answer.status, answer.text).toBe(200);
  return (answer.body.items as any[]).filter((n) => n.kind === "work_log_review" && n.workspace_id === r.id).map((n) => n.task_id);
};

describe("the controller's review (issue 980, the share slice)", () => {
  it("tells the controller alone, shows a draft only to the agent and controller, and shares it at its version", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    expect(await reviewNotices(r, r.controller)).toEqual([r.task]);
    expect(await reviewNotices(r, r.owner)).toEqual([]);
    expect(await shownState(r, r.owner)).toEqual({ state: "none", source: null });
    expect(await shownState(r, r.controller)).toEqual({ state: "draft", source: "mcp" });
    expect(await shownState(r, AGENT)).toEqual({ state: "draft", source: "mcp" });
    expect(await seenEvents(r, r.owner)).toEqual([]);
    expect(await seenEvents(r, r.controller)).toEqual(["submission.work_log_drafted"]);
    // Nobody but the controller moves the draft; the owner and a member can't even see it, and the agent can't share it.
    for (const who of [r.owner, r.member]) expect(refused(await move(r, who, "share", 1)), who.id).toEqual([404, "work_log_not_found"]);
    expect(refused(await move(r, AGENT, "share", 1))).toEqual([403, "not_allowed"]);
    expect(refused(await move(r, r.controller, "share", 7))).toEqual([409, "version_conflict"]);
    expect(refused(await move(r, r.controller, "withdraw", 1))).toEqual([409, "invalid_transition"]);
    expect(refused(await api(r.controller, "POST", `${logPath(r)}/share`, { version: 1, note: "x" }))).toEqual([400, "invalid_argument"]);
    const shared = await move(r, r.controller, "share", 1);
    expect(shared.status, shared.text).toBe(200);
    expect(shared.body).toEqual({ task_id: r.task, submission_no: 1, state: "shared", version: 2 });
    expect((await read(r, r.owner)).body).toMatchObject({ state: "shared", reported: LOG, shared_by: CONTROLLER_ID, version: 2 });
    expect(await shownState(r, r.owner)).toEqual({ state: "shared", source: "mcp" });
    expect(await seenEvents(r, r.owner)).toEqual(["submission.work_log_shared"]);
    // Shared is final: no edit, no second share, and the review notification is gone.
    expect(refused(await edit(r, r.controller, { ...LOG, version: 2 }))).toEqual([409, "invalid_transition"]);
    expect(refused(await move(r, r.controller, "share", 2))).toEqual([409, "invalid_transition"]);
    expect(await reviewNotices(r, r.controller)).toEqual([]);
  });

  it("lets the controller edit a draft, checked whole, at its version", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    const changed = { ...LOG, choices: ["Kept orders in the key-value store."] };
    expect(refused(await edit(r, r.owner, { ...changed, version: 1 }))).toEqual([404, "work_log_not_found"]);
    // Closed bodies (architect 2026-12-13): someone who can't read the log is answered the same with a field it doesn't take.
    expect(refused(await edit(r, r.owner, { ...changed, transcript: "x", version: 1 }))).toEqual([404, "work_log_not_found"]);
    expect(refused(await edit(r, r.controller, { ...changed, version: 3 }))).toEqual([409, "version_conflict"]);
    expect(refused(await edit(r, r.controller, { ...changed, checked: ["used token abcdefghijklmnopqrstuvwxyz012345"], version: 1 }))).toEqual([422, "work_log_secret"]);
    expect(refused(await edit(r, r.controller, { ...changed, transcript: "x", version: 1 }))).toEqual([400, "invalid_argument"]);
    expect(refused(await edit(r, r.controller, { ...changed, excerpts: ["Keep it short."], version: 1 }))).toEqual([403, "not_allowed"]);
    const done = await edit(r, r.controller, { ...changed, version: 1 });
    expect(done.status, done.text).toBe(200);
    expect(done.body).toEqual({ task_id: r.task, submission_no: 1, state: "draft", version: 2 });
    expect((await read(r, AGENT)).body.reported).toEqual(changed);
    // An edit writes no event.
    expect((await all(r.id, "SELECT type FROM event WHERE type LIKE '%work_log%'")).map((e: any) => e.type)).toEqual(["submission.work_log_drafted"]);
  });

  it("omits a draft: its text is erased, nobody else learns it existed, and the submission shows none", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    const omitted = await move(r, r.controller, "omit", 1);
    expect(omitted.status, omitted.text).toBe(200);
    const [row] = await stored(r);
    expect(row).toMatchObject({ state: "omitted", reported_json: null, excerpts_json: null, observed_json: null, ended_by: CONTROLLER_ID, version: 2 });
    expect(refused(await read(r, r.owner))).toEqual([404, "work_log_not_found"]);
    expect(await shownState(r, r.owner)).toEqual({ state: "none", source: null });
    expect(await seenEvents(r, r.owner)).toEqual([]);
    expect(await all(r.id, "SELECT o.recipient_principal_id FROM outbox o JOIN event e ON e.id = o.event_id WHERE e.type = 'submission.work_log_omitted'")).toEqual([]);
    expect(refused(await attach(r))).toEqual([409, "work_log_exists"]);
    expect(await reviewNotices(r, r.controller)).toEqual([]);
  });

  it("is withdrawn by its controller or removed by the owner, at any time, erasing the text and keeping who did it", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    expect((await move(r, r.controller, "share", 1)).status).toBe(200);
    // The owner reviews; the shared log stays, and is still withdrawn or removed after review.
    const asked = await api(r.owner, "POST", `/v1/workspaces/${r.id}/tasks/${r.task}/request-changes`, { submission_no: 1, reason: "Bigger buttons." });
    expect(asked.status, asked.text).toBe(200);
    expect((await read(r, r.member)).body.state).toBe("shared");
    // Only the owner or a human admin removes; only the controller withdraws while it controls the agent.
    expect(refused(await move(r, r.member, "remove", 2))).toEqual([403, "not_allowed"]);
    expect(refused(await move(r, r.owner, "withdraw", 2))).toEqual([403, "not_allowed"]);
    expect(refused(await move(r, AGENT, "withdraw", 2))).toEqual([403, "not_allowed"]);
    const removed = await move(r, r.owner, "remove", 2);
    expect(removed.status, removed.text).toBe(200);
    expect((await read(r, r.member)).body).toMatchObject({ state: "removed", reported: null, ended_by: r.owner.id, version: 3 });
    expect((await stored(r))[0]).toMatchObject({ reported_json: null, excerpts_json: null });
    expect(refused(await move(r, r.controller, "withdraw", 3))).toEqual([409, "invalid_transition"]);
    expect(await seenEvents(r, r.member)).toEqual(["submission.work_log_shared", "submission.work_log_removed"]);

    const s = await room();
    expect((await attach(s)).status).toBe(200);
    expect((await move(s, s.controller, "share", 1)).status).toBe(200);
    const withdrawn = await move(s, s.controller, "withdraw", 2);
    expect(withdrawn.status, withdrawn.text).toBe(200);
    expect((await read(s, s.owner)).body).toMatchObject({ state: "withdrawn", reported: null, ended_by: CONTROLLER_ID });
    expect(await shownState(s, s.owner)).toEqual({ state: "withdrawn", source: "mcp" });
    // No event or replay answer ever held the text.
    expect(JSON.stringify(await all(s.id, "SELECT * FROM event WHERE type LIKE '%work_log%'"))).not.toContain("local storage");
    expect(JSON.stringify(await all(s.id, "SELECT * FROM idempotency"))).not.toContain("local storage");
  });
});

describe("a person's notification store takes the work-log kind", () => {
  const PRINCIPAL = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
  const inPrincipal = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(PRINCIPAL(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
  const PAYMENTS_SHAPE = `CREATE TABLE notice (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
    workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval', 'idea_submitted',
    'idea_accepted', 'idea_rejected', 'idea_duplicate', 'idea_reopened', 'payment_fund', 'payment_release',
    'payment_failed')), task_id TEXT,
    release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER, idea_id TEXT)`;
  const FIRST_SHAPE = `CREATE TABLE notice (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
    workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval')), task_id TEXT,
    release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER)`;

  for (const [name, shape, rows] of [
    ["the paid-task shape", PAYMENTS_SHAPE, [
      "INSERT INTO notice (seq, id, event_id, workspace_id, kind, task_id, actor_id, created_at, read_at, done_at) VALUES (7, 'ntf_m', 'evt_m', 'ws_wls', 'mention', 'tsk_a', 'per_x', NOW, 5, NULL)",
      "INSERT INTO notice (seq, id, event_id, workspace_id, kind, task_id, actor_id, created_at, read_at, done_at, idea_id) VALUES (9, 'ntf_i', 'evt_i', 'ws_wls', 'idea_submitted', NULL, 'per_y', NOW, NULL, 6, 'idea_1')",
      "INSERT INTO notice (seq, id, event_id, workspace_id, kind, task_id, actor_id, created_at) VALUES (12, 'ntf_p', 'evt_p', 'ws_wls', 'payment_fund', 'tsk_b', 'podster', NOW)",
    ]],
    ["the first shape", FIRST_SHAPE, [
      "INSERT INTO notice (seq, id, event_id, workspace_id, kind, task_id, actor_id, created_at, read_at, done_at) VALUES (7, 'ntf_m', 'evt_m', 'ws_wls', 'mention', 'tsk_a', 'per_x', NOW, 5, NULL)",
    ]],
  ] as const) {
    it(`after a read rebuilds ${name}, keeping every row, its seq and its marks`, async () => {
      const who: Who = { id: `per_WlsStore${++rooms}`, org: "org_wls_store" };
      const now = Date.now();
      await inPrincipal(who.id, (sql) => {
        sql.exec(shape);
        sql.exec("CREATE TABLE notice_idempotency (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, response_json TEXT NOT NULL, expires_at INTEGER NOT NULL)");
        for (const insert of rows) sql.exec(insert.replace("NOW", String(now)));
      });
      const before = await inPrincipal(who.id, (sql) => sql.exec("SELECT seq, id, kind, task_id, read_at, done_at FROM notice ORDER BY seq").toArray().map((r: any) => ({ ...r })));
      const listed = await api(who, "GET", "/v1/notifications");
      expect(listed.status, listed.text).toBe(200);
      const after = await inPrincipal(who.id, (sql) => ({
        shape: sql.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notice'").one().sql as string,
        rows: sql.exec("SELECT seq, id, kind, task_id, read_at, done_at FROM notice ORDER BY seq").toArray().map((r: any) => ({ ...r })),
        ideas: sql.exec("SELECT idea_id FROM notice WHERE id = 'ntf_i'").toArray().map((r: any) => r.idea_id),
        leftover: sql.exec("SELECT name FROM sqlite_master WHERE name = 'notice_next'").toArray().length,
      }));
      expect(after.shape).toContain("'work_log_review'");
      expect(after.shape).toContain("'payment_failed'");
      expect(after.rows).toEqual(before);
      expect(after.ideas).toEqual(name === "the paid-task shape" ? ["idea_1"] : []);
      expect(after.leftover).toBe(0);
      await inPrincipal(who.id, (sql) => sql.exec("INSERT INTO notice (id, event_id, workspace_id, kind, task_id, actor_id, created_at) VALUES ('ntf_w', 'evt_w', 'ws_wls', 'work_log_review', 'tsk_c', 'agt_x', ?)", now));
      // A second read changes nothing: the store is at the newest shape.
      expect((await api(who, "GET", "/v1/notifications")).status).toBe(200);
      expect(await inPrincipal(who.id, (sql) => sql.exec("SELECT count(*) AS n FROM notice").one().n)).toBe(rows.length + 1);
    });
  }
});

describe("the security review of PR 1025", () => {
  const setController = (r: Room, person: string | null) =>
    inRoom(r.id, (sql) => {
      sql.exec("DELETE FROM agent_controller WHERE agent_id = ?", AGENT.id);
      if (person !== null) sql.exec("INSERT INTO agent_controller (agent_id, person_id, since, recorded_at) VALUES (?, ?, 1, 1)", AGENT.id, person);
    });
  const policyVersion = async (r: Room) => (await api(r.owner, "GET", `/v1/workspaces/${r.id}`)).body.policy_version as number;
  const shareOne = async (r: Room) => {
    expect((await attach(r)).status).toBe(200);
    expect((await move(r, r.controller, "share", 1)).status).toBe(200);
  };

  it("withdraws and removes a shared log in an archived room (decision 93), and moves nothing else there", async () => {
    const r = await room();
    await shareOne(r);
    expect((await api(r.owner, "POST", `/v1/workspaces/${r.id}/archive`, { policy_version: await policyVersion(r) })).status).toBe(200);
    const removed = await move(r, r.owner, "remove", 2);
    expect(removed.status, removed.text).toBe(200);
    expect((await read(r, r.member)).body).toMatchObject({ state: "removed", reported: null });

    const s = await room();
    await shareOne(s);
    expect((await api(s.owner, "POST", `/v1/workspaces/${s.id}/archive`, { policy_version: await policyVersion(s) })).status).toBe(200);
    const withdrawn = await move(s, s.controller, "withdraw", 2);
    expect(withdrawn.status, withdrawn.text).toBe(200);
    expect((await read(s, s.owner)).body).toMatchObject({ state: "withdrawn", reported: null });

    // Sharing, leaving out and editing still stop in an archived room.
    const t = await room();
    expect((await attach(t)).status).toBe(200);
    expect((await api(t.owner, "POST", `/v1/workspaces/${t.id}/archive`, { policy_version: await policyVersion(t) })).status).toBe(200);
    for (const verb of ["share", "omit"]) expect(refused(await move(t, t.controller, verb, 1)), verb).toEqual([409, "workspace_archived"]);
    expect(refused(await edit(t, t.controller, { ...LOG, version: 1 }))).toEqual([409, "workspace_archived"]);
  });

  it("lets the agent's organization admin withdraw only when the record names another person as its controller", async () => {
    const r = await room();
    // The org admin is in the room, as a person member.
    await inRoom(r.id, (sql) => {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", ORG_ADMIN.id, ORG_ADMIN.org, r.owner.id);
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", ORG_ADMIN.id, r.owner.id);
    });
    await shareOne(r);
    // The record still names the controller, or is gone: no move, so the admin can't. (A record naming nobody can't be
    // stored, the table's check refuses it; policy's own test holds that it isn't a move either.)
    expect(refused(await move(r, ORG_ADMIN, "withdraw", 2))).toEqual([403, "not_allowed"]);
    await setController(r, null);
    expect(refused(await move(r, ORG_ADMIN, "withdraw", 2))).toEqual([403, "not_allowed"]);
    // The agent leaving the room isn't a move either.
    await setController(r, CONTROLLER_ID);
    await inRoom(r.id, (sql) => sql.exec("UPDATE member SET revoked_at = 1, revocation_reason = 'removed' WHERE principal_id = ?", AGENT.id));
    expect(refused(await move(r, ORG_ADMIN, "withdraw", 2))).toEqual([403, "not_allowed"]);
    // Another person now controls the agent: its organization's admin may take the log back.
    await setController(r, "per_wlog_NextController");
    const withdrawn = await move(r, ORG_ADMIN, "withdraw", 2);
    expect(withdrawn.status, withdrawn.text).toBe(200);
    expect((await stored(r))[0]).toMatchObject({ state: "withdrawn", reported_json: null, ended_by: ORG_ADMIN.id });
  });

  it("lets the controller share, leave out or edit only while the record still names them, and always withdraw", async () => {
    for (const current of ["per_wlog_NextController", null]) {
      const r = await room();
      expect((await attach(r)).status).toBe(200);
      await setController(r, current);
      for (const verb of ["share", "omit"]) expect(refused(await move(r, r.controller, verb, 1)), `${verb} ${current}`).toEqual([403, "not_allowed"]);
      expect(refused(await edit(r, r.controller, { ...LOG, version: 1 })), `edit ${current}`).toEqual([403, "not_allowed"]);
      expect((await stored(r))[0]).toMatchObject({ state: "draft", version: 1 });
    }
    const s = await room();
    await shareOne(s);
    await setController(s, "per_wlog_NextController");
    const withdrawn = await move(s, s.controller, "withdraw", 2);
    expect(withdrawn.status, withdrawn.text).toBe(200);
  });
});

describe("the staging check of the work log (PR 1036)", () => {
  /** A room whose task's reviewer is the other agent, a member, as staging's R was. */
  async function agentReviewed() {
    const r = await room();
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET reviewer_id = ? WHERE id = ?", OTHER_AGENT.id, r.task));
    return r;
  }
  const inbox = async (who: Who) => {
    const read = await api(who, "GET", "/v1/inbox?after=0&limit=50");
    expect(read.status, read.text).toBe(200);
    return read.body;
  };
  const types = (page: any, room: string) => (page.events as any[]).filter((e) => e.workspace_id === room).map((e) => e.type).filter((t: string) => t.includes("work_log"));

  it("sends shared, withdrawn and removed to the reviewer's inbox, as the contract says", async () => {
    const r = await agentReviewed();
    expect((await attach(r)).status).toBe(200);
    expect((await move(r, r.controller, "share", 1)).status).toBe(200);
    expect((await move(r, r.controller, "withdraw", 2)).status).toBe(200);
    const s = await agentReviewed();
    expect((await attach(s)).status).toBe(200);
    expect((await move(s, s.controller, "share", 1)).status).toBe(200);
    expect((await move(s, s.owner, "remove", 2)).status).toBe(200);
    for (const x of [r, s]) {
      await alarmPass(stub(x.id));
      await alarmPass(stub(x.id));
    }
    // The staging check saw only `shared` in its reviewer's inbox; the room records and delivers all three to the reviewer,
    // as `withdrawWorkLog` and `removeWorkLog` say, once its outbox is drained. The check read before delivery had run.
    const page = await inbox(OTHER_AGENT);
    expect(types(page, r.id)).toEqual(["submission.work_log_shared", "submission.work_log_withdrawn"]);
    expect(types(page, s.id)).toEqual(["submission.work_log_shared", "submission.work_log_removed"]);
    // Never a draft's events, and never anything but IDs.
    expect(JSON.stringify(page)).not.toContain("local storage");
  });

  it("hides a draft's events from the owner's room event history, which shows the shared log's", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    expect((await move(r, r.controller, "omit", 1)).status).toBe(200);
    const s = await room();
    expect((await attach(s)).status).toBe(200);
    expect((await move(s, s.controller, "share", 1)).status).toBe(200);
    const events = async (x: Room, who: Who) => {
      const read = await api(who, "GET", `/v1/workspaces/${x.id}/events?after=0`);
      expect(read.status, read.text).toBe(200);
      return (read.body.events as any[]).map((e) => e.type).filter((t: string) => t.includes("work_log"));
    };
    expect(await events(r, r.owner)).toEqual([]);
    expect(await events(s, s.owner)).toEqual(["submission.work_log_shared"]);
    // A human admin reads the same history, and sees no draft either.
    await inRoom(r.id, (sql) => sql.exec("UPDATE member SET role = 'admin' WHERE principal_id = ?", r.member.id));
    expect(await events(r, r.member)).toEqual([]);
  });
});

describe("the web follow-ups of PR 1033: offers, edit marks and checks on the read", () => {
  const setController = (r: Room, person: string | null) =>
    inRoom(r.id, (sql) => {
      sql.exec("DELETE FROM agent_controller WHERE agent_id = ?", AGENT.id);
      if (person !== null) sql.exec("INSERT INTO agent_controller (agent_id, person_id, since, recorded_at) VALUES (?, ?, 1, 1)", AGENT.id, person);
    });
  const NONE = { review: false, withdraw: false, remove: false };

  it("offers each reader only the moves policy would allow now, and nothing to an agent or under oversight", async () => {
    const r = await room();
    await inRoom(r.id, (sql) => {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", ORG_ADMIN.id, ORG_ADMIN.org, r.owner.id);
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", ORG_ADMIN.id, r.owner.id);
    });
    expect((await attach(r)).status).toBe(200);
    expect((await read(r, r.controller)).body.you).toEqual({ review: true, withdraw: false, remove: false });
    expect((await read(r, AGENT)).body.you).toEqual(NONE);
    // Control moved: the controller still reads the draft, but is offered nothing.
    await setController(r, "per_wlog_NextController");
    expect((await read(r, r.controller)).body).toMatchObject({ state: "draft", you: NONE });
    await setController(r, CONTROLLER_ID);
    expect((await move(r, r.controller, "share", 1)).status).toBe(200);
    expect((await read(r, r.controller)).body.you).toEqual({ review: false, withdraw: true, remove: false });
    expect((await read(r, r.owner)).body.you).toEqual({ review: false, withdraw: false, remove: true });
    expect((await read(r, r.member)).body.you).toEqual(NONE);
    expect((await read(r, ORG_ADMIN)).body.you).toEqual(NONE);
    // Someone else controls the agent now: its organization's admin is offered Withdraw, and the old controller keeps it.
    await setController(r, "per_wlog_NextController");
    expect((await read(r, ORG_ADMIN)).body.you).toEqual({ review: false, withdraw: true, remove: false });
    expect((await read(r, r.controller)).body.you).toEqual({ review: false, withdraw: true, remove: false });
    // Oversight (an admin outside the room, reading as the agent) is offered nothing, even once control moved.
    const s = await room();
    expect((await attach(s)).status).toBe(200);
    expect((await move(s, s.controller, "share", 1)).status).toBe(200);
    await setController(s, "per_wlog_NextController");
    const overseen = await api(ORG_ADMIN, "GET", `/v1/workspaces/${s.id}/agents/${AGENT.id}/tasks/${s.task}/submissions/1/work-log`);
    expect(overseen.status, overseen.text).toBe(200);
    expect(overseen.body.you).toEqual(NONE);
  });

  it("marks the items the controller changed, keeps them apart from the agent's lists, and erases them with the text", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    expect((await read(r, r.controller)).body.edited).toBeNull();
    // An agent can't send marks: the field is closed.
    const s = await room();
    expect(refused(await attach(s, { ...LOG, edited: { instructions: [true] } }))).toEqual([400, "invalid_argument"]);
    const changed = { ...LOG, choices: ["Kept orders in the key-value store."], checked: [...LOG.checked, "Read the page aloud."] };
    expect((await edit(r, r.controller, { ...changed, version: 1 })).status).toBe(200);
    const marks = { instructions: [false], choices: [true], checked: [false, true], unverified: [false] };
    expect((await read(r, r.controller)).body).toMatchObject({ reported: changed, edited: marks });
    // Removing an item afterwards marks nothing new and keeps the earlier marks with their items.
    expect((await edit(r, r.controller, { ...changed, checked: ["Read the page aloud."], version: 2 })).status).toBe(200);
    expect((await read(r, AGENT)).body.edited).toEqual({ ...marks, checked: [true] });
    expect((await move(r, r.controller, "share", 3)).status).toBe(200);
    expect((await read(r, r.owner)).body).toMatchObject({ state: "shared", edited: { choices: [true], checked: [true] } });
    expect((await move(r, r.owner, "remove", 4)).status).toBe(200);
    expect((await read(r, r.member)).body).toMatchObject({ state: "removed", reported: null, edited: null });
  });

  it("shows the submission commit's checks as last observed, only with managed repositories on, on a code task, to who sees its change, for that commit", async () => {
    const r = await room();
    const sha = "cd".repeat(20);
    await inRoom(r.id, (sql) => sql.exec("UPDATE submission SET commit_sha = ? WHERE task_id = ?", sha, r.task));
    expect((await attach(r)).status).toBe(200);
    expect((await move(r, r.controller, "share", 1)).status).toBe(200);
    // Not linked yet: a task with no repository has no checks.
    expect((await read(r, r.owner)).body.recorded.checks).toBeNull();
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE task SET has_linked_repository = 1 WHERE id = ?", r.task);
      sql.exec(
        "INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, observed_head_sha, checks_state, checks_json, checks_observed_at, created_at, updated_at) VALUES (?, 4242, 4, 1, ?, 'success', ?, 11, 1, 1)",
        r.task, sha, JSON.stringify({ sha, success: 14, failure: 0, pending: 0, names: ["not shown"] }),
      );
    });
    const checks = { state: "success", counts: { success: 14, failure: 0, pending: 0 }, observed_at: 11 };
    // Managed repositories switched off (every deployment's default, and getReleaseStatus doesn't exist then): no checks,
    // even with a stored observation of this commit.
    for (const reader of [r.owner, r.member, AGENT]) expect((await read(r, reader)).body.recorded.checks, reader.id).toBeNull();
    await inRoom(r.id, (sql) => sql.exec("CREATE TABLE IF NOT EXISTS test_managed_repositories_on (x INTEGER)"));
    for (const reader of [r.owner, r.member, AGENT]) expect((await read(r, reader)).body.recorded.checks, reader.id).toEqual(checks);
    // Podster's last observation was of another commit: nothing is claimed for this one.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_change SET checks_json = ? WHERE task_id = ?", JSON.stringify({ sha: "ef".repeat(20), success: 1, failure: 0, pending: 0 }), r.task));
    expect((await read(r, r.owner)).body.recorded.checks).toBeNull();
    // A no-code task has none.
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE task_change SET checks_json = ? WHERE task_id = ?", JSON.stringify({ sha, success: 14, failure: 0, pending: 0 }), r.task);
      sql.exec("INSERT INTO task_no_code (task_id) VALUES (?)", r.task);
    });
    expect((await read(r, r.owner)).body.recorded.checks).toBeNull();
  });
});

describe("the room's sweep of expired drafts (issue 980 follow-up)", () => {
  const WEEK = 7 * 24 * 60 * 60 * 1000;
  it("wakes the room at a draft's week's end, erases it then with no trace, and erases it once however often it runs", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    const [{ attached_at: attachedAt }] = await stored(r);
    // The room's alarm is set no later than the draft's week's end, so it goes even if nothing else happens in the room.
    await alarmPass(stub(r.id));
    const due = await nextAlarm(stub(r.id));
    expect(due).not.toBeNull();
    expect(due!).toBeLessThanOrEqual(attachedAt + WEEK);
    // Inside its week a pass keeps it.
    expect((await stored(r)).map((row: any) => row.state)).toEqual(["draft"]);
    expect(await shownState(r, r.controller)).toEqual({ state: "draft", source: "mcp" });
    // Its week ends: the pass erases the whole row, records no event, and the controller's notification goes.
    await inRoom(r.id, (sql) => sql.exec("UPDATE submission_work_log SET attached_at = ?", Date.now() - WEEK - 1000));
    const eventsBefore = await all(r.id, "SELECT id FROM event");
    await alarmPass(stub(r.id));
    expect(await stored(r)).toEqual([]);
    expect(await all(r.id, "SELECT id FROM event")).toEqual(eventsBefore);
    expect(await shownState(r, r.controller)).toEqual({ state: "none", source: null });
    expect(await shownState(r, AGENT)).toEqual({ state: "none", source: null });
    expect(await reviewNotices(r, r.controller)).toEqual([]);
    expect(refused(await read(r, r.controller))).toEqual([404, "work_log_not_found"]);
    // Running again erases nothing more and fails nothing, and with no draft left the sweep sets no wake of its own.
    await alarmPass(stub(r.id));
    expect(await stored(r)).toEqual([]);
    await expectNoAlarmSooner(stub(r.id), 60_000);
  });

  it("erases only what is due: a shared log and another room's fresh draft stay, and a draft left behind by a moved task goes", async () => {
    const r = await room();
    expect((await attach(r)).status).toBe(200);
    expect((await move(r, r.controller, "share", 1)).status).toBe(200);
    // A shared log is never a draft, however old.
    await inRoom(r.id, (sql) => sql.exec("UPDATE submission_work_log SET attached_at = ?", Date.now() - 2 * WEEK));
    await alarmPass(stub(r.id));
    expect((await stored(r)).map((row: any) => row.state)).toEqual(["shared"]);

    const s = await room();
    expect((await attach(s)).status).toBe(200);
    // A draft whose task moved on by a write that skipped `save_task`'s erase (here a direct one) goes too, inside its
    // week; the fresh draft of a task still waiting stays.
    const t = await room();
    expect((await attach(t)).status).toBe(200);
    await inRoom(t.id, (sql) => sql.exec("UPDATE task SET status = 'completed' WHERE id = ?", t.task));
    await alarmPass(stub(s.id));
    await alarmPass(stub(t.id));
    expect((await stored(s)).map((row: any) => row.state)).toEqual(["draft"]);
    expect(await stored(t)).toEqual([]);
  });
});
