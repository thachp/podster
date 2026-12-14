import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// An agent's work-log settings (issue 980; AGENT-WORK-LOG.md sections 5 and 9, owner's Q1 of 2026-12-05): "share without
// review" and "prompt excerpts", both off by default, on the agent's own Principal. Only its controller (the person whose
// credential link the gateway states, still in its organization from before it) or an admin of its organization reads or
// sets them, never the agent. A room reads them from the agent's Principal when it attaches a log: excerpts only while on,
// at most 3 of 1 KB, always a draft; a log with none is shared at once while "share without review" is on. Nothing here
// has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; gen?: number; adminOrgs?: string[]; linker?: string; link?: { agent: string; since: number } };
const AGENT_ORG = "org_wls_agents";
const CONTROLLER_ID = "per_wls_Controller";
const ADMIN: Who = { id: "per_wls_admin", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: who.gen ?? 1, linker: { person: who.linker ?? CONTROLLER_ID, since: 10 } }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 }, ...(who.link ? { agent_link: who.link } : {}) };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `wls-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const workspace = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const all = (room: string, query: string, ...values: unknown[]) =>
  runInDurableObject(workspace(room), (_: any, state: any) => state.storage.sql.exec(query, ...values).toArray()) as Promise<any[]>;
const agentEvents = (agent: string) =>
  runInDurableObject(principal(agent), (_: any, state: any) => {
    const sql = state.storage.sql;
    // No owner command yet, no table: no event.
    if (!sql.exec("SELECT name FROM sqlite_master WHERE name = 'agent_event'").toArray().length) return [];
    return sql.exec("SELECT * FROM agent_event ORDER BY seq").toArray();
  }) as Promise<any[]>;

/** A newly registered agent of AGENT_ORG, its controller (a member of the organization, not an admin, holding the link) and a bystander. */
async function newAgent() {
  const id = `agt_wls_${++counter}_${crypto.randomUUID().slice(0, 8)}`;
  const made = await api(ADMIN, "PUT", `/v1/agents/${id}`, { org_id: AGENT_ORG, name: id });
  expect(made.status, made.text).toBe(200);
  const agent: Who = { id, org: AGENT_ORG, kind: "agent" };
  const controller: Who = { id: CONTROLLER_ID, org: AGENT_ORG, link: { agent: id, since: 10 } };
  return { agent, controller };
}
const settingsPath = (agent: Who) => `/v1/agents/${agent.id}/work-log-settings`;
const setSettings = (who: Who, agent: Who, body: object, idempotencyKey?: string) => api(who, "PUT", settingsPath(agent), body, idempotencyKey);
const ON = { share_without_review: true, prompt_excerpts: true };

const made: string[] = [];
type Room = { id: string; owner: Who; controller: Who; task: string };
/** A room whose owner reviews a task `agent` submitted (submission 1), with the agent's controller as a person member. */
async function room(agent: Who): Promise<Room> {
  const n = ++counter;
  const org = `org_wls_room_${n}`;
  const owner: Who = { id: `per_wls_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Customer order tracker" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(workspace(id));
  const controller: Who = { id: CONTROLLER_ID, org };
  const task = `tsk_wls_${n}`;
  await runInDurableObject(workspace(id), (_: any, state: any) => {
    const sql = state.storage.sql;
    const add = (who: Who, kind: string) => {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, 'member', ?, 1)", who.id, kind, who.org, owner.id);
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", who.id, owner.id);
    };
    add(controller, "person");
    add(agent, "agent");
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, submission_no, created_at, updated_at) VALUES (?, 'Staff notes', 'Write them', ?, ?, ?, 'submitted', 3, 1, 1, 1)", task, owner.id, agent.id, owner.id);
    sql.exec("INSERT INTO submission (task_id, submission_no, task_version, note, submitted_by, submitted_org, created_at) VALUES (?, 1, 3, 'Done.', ?, ?, 2)", task, agent.id, agent.org);
  });
  return { id, owner, controller, task };
}
const logPath = (r: Room) => `/v1/workspaces/${r.id}/tasks/${r.task}/submissions/1/work-log`;
const LOG = { instructions: ["Plain words, no screenshots."], checked: ["Followed each step on the preview."] };
const EXCERPTS = ["Keep it to one page.", "Don't mention the admin screens."];
const attach = (r: Room, agent: Who, body: object = LOG) => api(agent, "PUT", logPath(r), body);
const logEvents = (r: Room) => all(r.id, "SELECT type, actor_id, subject_id FROM event WHERE type LIKE '%work_log%'");

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(workspace(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("reading and setting an agent's work-log settings", () => {
  it("are off by default, and its controller and its organization's admins read and set them", async () => {
    const { agent, controller } = await newAgent();
    const first = await api(controller, "GET", settingsPath(agent));
    expect(first.status, first.text).toBe(200);
    expect(first.body).toEqual({ share_without_review: false, prompt_excerpts: false, runner_paired: false, set_by: null, set_at: null });
    const set = await setSettings(controller, agent, ON);
    expect(set.status, set.text).toBe(200);
    expect(set.body).toMatchObject({ ...ON, runner_paired: false, set_by: CONTROLLER_ID });
    expect((await api(ADMIN, "GET", settingsPath(agent))).body).toMatchObject({ ...ON, set_by: CONTROLLER_ID });
    const off = await setSettings(ADMIN, agent, { share_without_review: false, prompt_excerpts: true });
    expect(off.status, off.text).toBe(200);
    expect((await api(controller, "GET", settingsPath(agent))).body).toMatchObject({ share_without_review: false, prompt_excerpts: true, set_by: ADMIN.id });
    // One ID-only event per change, naming who: never a setting or its value.
    expect((await agentEvents(agent.id)).map((e) => [e.type, e.actor_id, e.reason])).toEqual([
      ["agent.work_log_settings_changed", CONTROLLER_ID, "owner.set"],
      ["agent.work_log_settings_changed", ADMIN.id, "owner.set"],
    ]);
  });

  it("refuses the agent itself, and answers anyone else as for an unknown agent", async () => {
    const { agent, controller } = await newAgent();
    expect(refused(await api(agent, "GET", settingsPath(agent)))).toEqual([403, "not_allowed"]);
    expect(refused(await setSettings(agent, agent, ON))).toEqual([403, "not_allowed"]);
    const member: Who = { id: "per_wls_member", org: AGENT_ORG };
    const outsider: Who = { id: "per_wls_outsider", org: "org_wls_elsewhere", adminOrgs: ["org_wls_elsewhere"] };
    // A link to another agent, or one made before joining the organization, isn't control of this one.
    const otherLink: Who = { ...controller, link: { agent: "agt_wls_someone_else", since: 10 } };
    const earlyLink: Who = { ...controller, link: { agent: agent.id, since: 0 } };
    for (const who of [member, outsider, otherLink, earlyLink]) {
      expect(refused(await api(who, "GET", settingsPath(agent))), who.id).toEqual([404, "agent_not_found"]);
      expect(refused(await setSettings(who, agent, ON)), who.id).toEqual([404, "agent_not_found"]);
    }
    expect((await api(ADMIN, "GET", settingsPath(agent))).body).toMatchObject({ share_without_review: false, prompt_excerpts: false, set_by: null });
    expect(await agentEvents(agent.id)).toEqual([]);
  });

  it("takes a closed, whole body, answers a retry the same, and writes nothing for what's already set", async () => {
    const { agent, controller } = await newAgent();
    for (const body of [{}, { share_without_review: true }, { ...ON, note: "x" }, { share_without_review: "yes", prompt_excerpts: false }]) {
      expect(refused(await setSettings(controller, agent, body)), JSON.stringify(body)).toEqual([400, "invalid_argument"]);
    }
    const first = await setSettings(controller, agent, ON, "wls-same");
    expect((await setSettings(controller, agent, ON, "wls-same")).body).toEqual(first.body);
    expect(refused(await setSettings(controller, agent, { ...ON, prompt_excerpts: false }, "wls-same"))).toEqual([422, "idempotency_mismatch"]);
    expect((await setSettings(controller, agent, ON)).status).toBe(200);
    expect(await agentEvents(agent.id)).toHaveLength(1);
  });

  it("can't change a disconnected agent's settings, and a disconnect clears them: both are off after a reconnect", async () => {
    const { agent, controller } = await newAgent();
    expect((await setSettings(controller, agent, ON)).status).toBe(200);
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`)).status).toBe(200);
    expect(refused(await setSettings(controller, agent, ON))).toEqual([403, "agent_disconnected"]);
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/reconnect`)).status).toBe(200);
    expect((await api(controller, "GET", settingsPath(agent))).body).toEqual({ share_without_review: false, prompt_excerpts: false, runner_paired: false, set_by: null, set_at: null });
    // Recorded as Podster's own change, IDs only.
    expect((await agentEvents(agent.id)).filter((e) => e.type === "agent.work_log_settings_changed").map((e) => [e.actor_id, e.reason])).toEqual([
      [CONTROLLER_ID, "owner.set"],
      ["system", "disconnect"],
    ]);
    // And a log it attaches now, with its new credential, waits for review, excerpts refused.
    const reconnected: Who = { ...agent, gen: (await api(ADMIN, "GET", `/v1/agents/${agent.id}`)).body.generation };
    const r = await room(reconnected);
    expect(refused(await attach(r, reconnected, { ...LOG, excerpts: EXCERPTS }))).toEqual([403, "not_allowed"]);
    expect((await attach(r, reconnected)).body).toMatchObject({ state: "draft" });
  });
});

describe("a room honours the agent's settings when it attaches a log", () => {
  it("refuses excerpts while they're off, and keeps nothing of the log", async () => {
    const { agent } = await newAgent();
    const r = await room(agent);
    expect(refused(await attach(r, agent, { ...LOG, excerpts: EXCERPTS }))).toEqual([403, "not_allowed"]);
    expect(await all(r.id, "SELECT * FROM submission_work_log")).toEqual([]);
  });

  it("takes at most 3 excerpts of 1 KB once they're on, always as a draft, and the controller may only leave them out", async () => {
    const { agent, controller } = await newAgent();
    expect((await setSettings(controller, agent, ON)).status).toBe(200);
    const r = await room(agent);
    for (const excerpts of [["a", "b", "c", "d"], ["x".repeat(1025)], [""], ["token ghp_abcdefghijklmnopqrstuvwxyz0123456789"]]) {
      const answer = await attach(r, agent, { ...LOG, excerpts });
      expect(answer.status, JSON.stringify(excerpts).slice(0, 40)).not.toBe(200);
    }
    expect(await all(r.id, "SELECT * FROM submission_work_log")).toEqual([]);
    const done = await attach(r, agent, { ...LOG, excerpts: EXCERPTS });
    expect(done.status, done.text).toBe(200);
    // With excerpts it waits for its controller even with share without review on.
    expect(done.body).toMatchObject({ state: "draft", version: 1 });
    const [row] = await all(r.id, "SELECT state, has_excerpts, excerpts_json FROM submission_work_log");
    expect(row).toMatchObject({ state: "draft", has_excerpts: 1 });
    expect(JSON.parse(row.excerpts_json)).toEqual(EXCERPTS);
    expect((await logEvents(r)).map((e) => e.type)).toEqual(["submission.work_log_drafted"]);
    expect((await api(r.controller, "GET", logPath(r))).body.excerpts).toEqual(EXCERPTS);
    // The owner, a reviewer, never sees the draft or its excerpts.
    expect(refused(await api(r.owner, "GET", logPath(r)))).toEqual([404, "work_log_not_found"]);

    // A person's words are never rewritten: the controller can't change, add or reorder one, only leave some out.
    for (const excerpts of [["Keep it to two pages."], [...EXCERPTS, "New."], [EXCERPTS[1], EXCERPTS[0]]]) {
      expect(refused(await api(r.controller, "PUT", logPath(r), { ...LOG, excerpts, version: 1 })), JSON.stringify(excerpts)).toEqual([403, "not_allowed"]);
    }
    const kept = await api(r.controller, "PUT", logPath(r), { ...LOG, excerpts: [EXCERPTS[1]], version: 1 });
    expect(kept.status, kept.text).toBe(200);
    const none = await api(r.controller, "PUT", logPath(r), { ...LOG, version: 2 });
    expect(none.status, none.text).toBe(200);
    expect(await all(r.id, "SELECT has_excerpts, excerpts_json FROM submission_work_log")).toEqual([{ has_excerpts: 0, excerpts_json: null }]);
    expect((await api(r.controller, "POST", `${logPath(r)}/share`, { version: 3 })).status).toBe(200);
    expect((await api(r.owner, "GET", logPath(r))).body).toMatchObject({ state: "shared", excerpts: null });
  });

  it("shares a log with no excerpts at once while share without review is on, and holds it for review while off", async () => {
    const { agent, controller } = await newAgent();
    expect((await setSettings(controller, agent, { share_without_review: true, prompt_excerpts: false })).status).toBe(200);
    const r = await room(agent);
    const done = await attach(r, agent);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ state: "shared", source: "mcp", version: 1 });
    expect(await all(r.id, "SELECT state, shared_by FROM submission_work_log")).toEqual([{ state: "shared", shared_by: agent.id }]);
    // No draft ever existed: the shared event goes to the reviewer and the controller, and no review is asked for.
    expect(await logEvents(r)).toEqual([{ type: "submission.work_log_shared", actor_id: agent.id, subject_id: CONTROLLER_ID }]);
    const told = await all(r.id, "SELECT o.recipient_principal_id AS who FROM outbox o JOIN event e ON e.id = o.event_id WHERE e.type LIKE '%work_log%' ORDER BY who");
    expect(told.map((t) => t.who).sort()).toEqual([CONTROLLER_ID, r.owner.id].sort());
    expect((await api(r.owner, "GET", logPath(r))).body).toMatchObject({ state: "shared", reported: LOG, shared_by: agent.id });
    // Shared is final, as any shared log, and its controller may still withdraw it.
    expect(refused(await api(r.controller, "PUT", logPath(r), { ...LOG, version: 1 }))).toEqual([409, "invalid_transition"]);
    expect((await api(r.controller, "POST", `${logPath(r)}/withdraw`, { version: 1 })).status).toBe(200);

    // Turned off, the next log waits for its controller again.
    expect((await setSettings(controller, agent, { share_without_review: false, prompt_excerpts: false })).status).toBe(200);
    const later = await room(agent);
    expect((await attach(later, agent)).body).toMatchObject({ state: "draft" });
    expect(refused(await api(later.owner, "GET", logPath(later)))).toEqual([404, "work_log_not_found"]);
  });

  it("checks the Runner pairing at attach: settings turned on before pairing never share a Runner-paired agent's log", async () => {
    const { agent, controller } = await newAgent();
    // Turned on while it's unpaired, which is allowed; then it becomes Runner-paired with the setting row left on.
    expect((await setSettings(controller, agent, ON)).status).toBe(200);
    await runInDurableObject(principal(agent.id), (_: any, state: any) => {
      const sql = state.storage.sql;
      sql.exec(`CREATE TABLE IF NOT EXISTS pairing_session (id INTEGER PRIMARY KEY CHECK (id = 1), agent_id TEXT NOT NULL, org_id TEXT NOT NULL,
        person_id TEXT NOT NULL, name TEXT NOT NULL, plugin_host_id TEXT NOT NULL, code_verifier TEXT NOT NULL, status TEXT NOT NULL,
        attempts INTEGER NOT NULL, key_thumbprint TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
      sql.exec("DELETE FROM pairing_session");
      sql.exec("INSERT INTO pairing_session VALUES (1, ?, ?, ?, 'runner', 'host_wls', 'v', 'activated', 0, 'thumb', 1, 9999999999999, 1)", agent.id, AGENT_ORG, CONTROLLER_ID);
    });
    expect((await api(controller, "GET", settingsPath(agent))).body).toMatchObject({ ...ON, runner_paired: true });
    const r = await room(agent);
    // Excerpts are refused and keep nothing; a plain log waits for its controller instead of being shared.
    expect(refused(await attach(r, agent, { ...LOG, excerpts: EXCERPTS }))).toEqual([403, "not_allowed"]);
    expect(await all(r.id, "SELECT * FROM submission_work_log")).toEqual([]);
    const done = await attach(r, agent);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ state: "draft", source: "mcp" });
    expect(await all(r.id, "SELECT state, shared_by, has_excerpts FROM submission_work_log")).toEqual([{ state: "draft", shared_by: null, has_excerpts: 0 }]);
    expect((await logEvents(r)).map((e) => e.type)).toEqual(["submission.work_log_drafted"]);
    expect(refused(await api(r.owner, "GET", logPath(r)))).toEqual([404, "work_log_not_found"]);
  });

  it("reads another agent's settings for nobody: one agent's opt-in never reaches another's log", async () => {
    const first = await newAgent();
    expect((await setSettings(first.controller, first.agent, ON)).status).toBe(200);
    const second = await newAgent();
    const r = await room(second.agent);
    expect((await attach(r, second.agent)).body).toMatchObject({ state: "draft" });
    const other = await room(second.agent);
    expect(refused(await attach(other, second.agent, { ...LOG, excerpts: EXCERPTS }))).toEqual([403, "not_allowed"]);
  });
});
