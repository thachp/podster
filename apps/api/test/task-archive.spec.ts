import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// Archiving a completed task (issue 833, the architect's ruling 13 of 2026-12-02): completing, archiving, leaving the default
// list when asked, restoring to Completed; who may (the owner, human admins and person Coordinators, never an agent); keys,
// links, dependencies and history kept; no outbox row. Nothing here has run against staging.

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
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `arc-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const AGENT_ORG = "org_arc_agents";
const agents = {
  member: { id: "agt_arc_member", org: AGENT_ORG, kind: "agent" } as Who,
  coordinator: { id: "agt_arc_coord", org: AGENT_ORG, kind: "agent" } as Who,
  admin: { id: "agt_arc_admin", org: AGENT_ORG, kind: "agent" } as Who,
};
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; coordinator: Who; guest: Who };
/** A room with a human admin, a member, a person coordinator and a guest, and agents as a member, a coordinator and an admin. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_arc_${n}`;
  const owner: Who = { id: `per_arc_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Archive Board" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_arc_adm_${n}`, org };
  const member: Who = { id: `per_arc_mem_${n}`, org };
  const coordinator: Who = { id: `per_arc_crd_${n}`, org };
  const guest: Who = { id: `per_arc_gst_${n}`, org };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    grant(member, "all_create");
    add(coordinator, "person", "member");
    grant(coordinator, "coordinate");
    add(guest, "person", "guest");
    add(agents.member, "agent", "member");
    grant(agents.member, "all_create");
    add(agents.coordinator, "agent", "member");
    grant(agents.coordinator, "coordinate");
    add(agents.admin, "agent", "admin");
  });
  return { id, owner, admin, member, coordinator, guest };
}

const path = (r: Room | string, tail = "") => `/v1/workspaces/${typeof r === "string" ? r : r.id}${tail}`;
const tasks = (r: Room, query = "", who: Who = r.owner) => api(who, "GET", path(r, `/tasks${query}`));
const archive = (r: Room, id: string, version: number, who: Who = r.owner, idempotencyKey?: string) => api(who, "POST", path(r, `/tasks/${id}/archive`), { version }, idempotencyKey);
const restore = (r: Room, id: string, version: number, who: Who = r.owner) => api(who, "POST", path(r, `/tasks/${id}/restore`), { version });
const ids = (answer: { body: any }) => answer.body.tasks.map((t: any) => t.id);
const outbox = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM outbox").one().n as number);

/** A task offered to the member agent, accepted, submitted and verified by the owner: completed. */
async function completed(r: Room, title = "Ship the order page") {
  const made = await api(r.owner, "POST", path(r, "/tasks"), { title, instructions: "Build it.", assignee: agents.member.id });
  expect(made.status, made.text).toBe(200);
  const at = (tail: string) => path(r, `/tasks/${made.body.id}${tail}`);
  const accepted = await api(agents.member, "POST", at("/accept"), { version: made.body.version });
  expect(accepted.status, accepted.text).toBe(200);
  const submitted = await api(agents.member, "POST", at("/submit"), { version: accepted.body.version, note: "Done" });
  expect(submitted.status, submitted.text).toBe(200);
  const done = await api(r.owner, "POST", at("/verify"), { submission_no: submitted.body.submission_no });
  expect([done.status, done.body.status], done.text).toEqual([200, "completed"]);
  return done.body;
}

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_arc_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("archiving and restoring a completed task", () => {
  it("archives a completed task, leaves it out of the default list when asked, and restores it to Completed", async () => {
    const r = await room();
    const task = await completed(r);
    const other = await api(r.owner, "POST", path(r, "/tasks"), { title: "Still open", instructions: "Later." });
    const before = await outbox(r);
    const archived = await archive(r, task.id, task.version);
    expect(archived.status, archived.text).toBe(200);
    // Still completed, with its key, at the next version.
    expect(archived.body).toMatchObject({ id: task.id, key: task.key, status: "completed", version: task.version + 1 });
    expect(typeof archived.body.archived_at).toBe("number");
    // Left out when asked, kept by default, and alone when only archived tasks are asked for.
    expect(ids(await tasks(r, "?archived=exclude"))).toEqual([other.body.id]);
    expect(ids(await tasks(r))).toEqual([task.id, other.body.id]);
    expect(ids(await tasks(r, "?archived=include"))).toEqual([task.id, other.body.id]);
    const only = await tasks(r, "?archived=only&order=newest");
    expect(ids(only)).toEqual([task.id]);
    expect(only.body.tasks[0]).toMatchObject({ key: task.key, status: "completed", archived_at: archived.body.archived_at });
    expect((await tasks(r)).body.tasks.find((t: any) => t.id === other.body.id).archived_at).toBeNull();
    // Reachable by its link, saying so, with its submission and history.
    const read = await api(r.owner, "GET", path(r, `/tasks/${task.id}`));
    expect(read.body.task).toMatchObject({ status: "completed", key: task.key, archived_at: archived.body.archived_at });
    expect(read.body.submissions).toHaveLength(1);
    expect(read.body.history.map((e: any) => e.type)).toContain("task.archived");
    // An archive writes no outbox row, so it wakes and notifies nobody.
    expect(await outbox(r)).toBe(before);

    const restored = await restore(r, task.id, archived.body.version);
    expect(restored.status, restored.text).toBe(200);
    expect(restored.body).toMatchObject({ status: "completed", key: task.key, version: task.version + 2, archived_at: null });
    expect(ids(await tasks(r, "?archived=exclude"))).toEqual([task.id, other.body.id]);
    expect(ids(await tasks(r, "?archived=only"))).toEqual([]);
    const history = (await api(r.owner, "GET", path(r, `/tasks/${task.id}`))).body.history;
    expect(history.filter((e: any) => e.type.startsWith("task.archived") || e.type === "task.restored").map((e: any) => [e.type, e.actor_id, e.reason])).toEqual([
      ["task.archived", r.owner.id, null],
      ["task.restored", r.owner.id, null],
    ]);
    expect(await outbox(r)).toBe(before);
    // Nothing was deleted: the task and its submission are still there.
    expect(await all(r.id, "SELECT count(*) AS n FROM submission WHERE task_id = ?", task.id)).toEqual([{ n: 1 }]);
  });

  it("archives only a completed task that isn't archived, restores only an archived one, and binds to the version read", async () => {
    const r = await room();
    const open = await api(r.owner, "POST", path(r, "/tasks"), { title: "Open", instructions: "Not done." });
    expect(refused(await archive(r, open.body.id, open.body.version))).toEqual([409, "invalid_transition"]);
    const canceled = await api(r.owner, "POST", path(r, `/tasks/${open.body.id}/cancel`), { version: open.body.version, reason: "No longer needed" });
    expect(canceled.status, canceled.text).toBe(200);
    expect(refused(await archive(r, open.body.id, canceled.body.version))).toEqual([409, "invalid_transition"]);
    const task = await completed(r);
    expect(refused(await restore(r, task.id, task.version))).toEqual([409, "invalid_transition"]);
    expect(refused(await archive(r, task.id, task.version - 1))).toEqual([409, "version_conflict"]);
    const done = await archive(r, task.id, task.version);
    expect(done.status, done.text).toBe(200);
    expect(refused(await archive(r, task.id, done.body.version))).toEqual([409, "invalid_transition"]);
    expect(refused(await restore(r, task.id, task.version))).toEqual([409, "version_conflict"]);
    expect(refused(await api(r.owner, "POST", path(r, `/tasks/${task.id}/archive`), { version: done.body.version, why: "x" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await api(r.owner, "POST", path(r, `/tasks/${task.id}/restore`), {}))).toEqual([400, "invalid_argument"]);
    expect(refused(await tasks(r, "?archived=yes"))).toEqual([400, "invalid_argument"]);
    expect(refused(await archive(r, "tsk_nothing_here", 1))).toEqual([404, "task_not_found"]);
  });

  it("is for the owner, human admins and person Coordinators, never an agent", async () => {
    const r = await room();
    const task = await completed(r);
    // Refused for an agent whatever its role or preset, and for a person who doesn't manage the board.
    for (const who of [agents.member, agents.coordinator, r.member]) {
      expect(refused(await archive(r, task.id, task.version, who)), who.id).toEqual([403, "not_allowed"]);
    }
    // An agent admin holds a guest's scope, and a guest sees only their own tasks: the task doesn't exist for either.
    for (const who of [agents.admin, r.guest]) {
      expect(refused(await archive(r, task.id, task.version, who)), who.id).toEqual([404, "task_not_found"]);
    }
    let version = task.version;
    for (const who of [r.admin, r.coordinator, r.owner]) {
      const archived = await archive(r, task.id, version, who);
      expect(archived.status, `${who.id} ${archived.text}`).toBe(200);
      expect(refused(await restore(r, task.id, archived.body.version, agents.member))).toEqual([403, "not_allowed"]);
      expect(refused(await restore(r, task.id, archived.body.version, agents.admin))).toEqual([404, "task_not_found"]);
      const restored = await restore(r, task.id, archived.body.version, who);
      expect(restored.status, `${who.id} ${restored.text}`).toBe(200);
      version = restored.body.version;
    }
  });

  it("answers a retry from the first only while the caller may still archive", async () => {
    const r = await room();
    const task = await completed(r);
    const first = await archive(r, task.id, task.version, r.coordinator, "arc-retry");
    expect(first.status, first.text).toBe(200);
    const again = await archive(r, task.id, task.version, r.coordinator, "arc-retry");
    expect(again.body).toEqual(first.body);
    // The coordinator loses the preset: the stored answer is no longer theirs.
    await inRoom(r.id, (sql) => sql.exec("UPDATE access_grant SET tasks = 'all_create' WHERE principal_id = ?", r.coordinator.id));
    expect(refused(await archive(r, task.id, task.version, r.coordinator, "arc-retry"))).toEqual([403, "not_allowed"]);
  });

  it("answers a retry from the first only while the caller can still see the task, refusing as the live command does", async () => {
    const r = await room();
    const task = await completed(r);
    const first = await archive(r, task.id, task.version, r.coordinator, "arc-sight");
    expect(first.status, first.text).toBe(200);
    // Narrowed to their own tasks, and party to none of this one: the task no longer exists for them, live or on a retry.
    await inRoom(r.id, (sql) => sql.exec("UPDATE access_grant SET tasks = 'own' WHERE principal_id = ?", r.coordinator.id));
    expect(refused(await restore(r, task.id, first.body.version, r.coordinator))).toEqual([404, "task_not_found"]);
    expect(refused(await archive(r, task.id, task.version, r.coordinator, "arc-sight"))).toEqual([404, "task_not_found"]);
  });

  it("keeps an archived task visible to agents that could see it, and in the plan and its dependencies", async () => {
    const r = await room();
    const task = await completed(r);
    const next = await api(r.owner, "POST", path(r, "/tasks"), { title: "Follow-on", instructions: "After it." });
    const plan = await api(r.owner, "GET", path(r, "/plan"));
    const linked = await api(r.owner, "PUT", path(r, `/tasks/${next.body.id}/plan`), { plan_revision: plan.body.plan_revision, predecessors: [task.id] });
    expect(linked.status, linked.text).toBe(200);
    const archived = await archive(r, task.id, task.version);
    expect(archived.status, archived.text).toBe(200);
    // The agent that did the work still lists and reads it, as before it was archived.
    expect(ids(await tasks(r, "", agents.member))).toContain(task.id);
    const read = await api(agents.member, "GET", path(r, `/tasks/${task.id}`));
    expect(read.status, read.text).toBe(200);
    expect(read.body.task).toMatchObject({ status: "completed", archived_at: archived.body.archived_at });
    // The plan still resolves it and its edge.
    const after = await api(r.owner, "GET", path(r, "/plan"));
    expect(after.body.tasks.map((t: any) => t.id)).toContain(task.id);
    expect(after.body.edges).toContainEqual({ predecessor: task.id, successor: next.body.id });
    // Someone who can't see the task still can't, archived or not.
    expect(refused(await api(r.guest, "GET", path(r, `/tasks/${task.id}`)))).toEqual([404, "task_not_found"]);
    expect(ids(await tasks(r, "?archived=only", r.guest))).toEqual([]);
  });

  it("records who archived it, and is refused in an archived room", async () => {
    const r = await room();
    const task = await completed(r);
    expect((await archive(r, task.id, task.version)).status).toBe(200);
    expect(await all(r.id, "SELECT task_id, archived_by FROM task_archive")).toEqual([{ task_id: task.id, archived_by: r.owner.id }]);
    const policy = (await api(r.owner, "GET", path(r))).body.policy_version;
    const roomArchived = await api(r.owner, "POST", path(r, "/archive"), { policy_version: policy });
    expect(roomArchived.status, roomArchived.text).toBe(200);
    expect(refused(await restore(r, task.id, task.version + 1))).toEqual([409, "workspace_archived"]);
  });
});
