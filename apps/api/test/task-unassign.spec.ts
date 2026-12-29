import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Taking a task back from its assignee (TASK-UNASSIGN.md, the architect's ruling 132): `POST tasks/{t}/unassign` with
// `{version}`. Rooms and tasks are made through the API; an A2A attempt's send and a payment record are written straight
// into the room, since a test can't reach a remote agent or Stripe. Nothing here leaves the test runtime.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[] };
const ORG = "org_un";
const OWNER: Who = { id: "per_un_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const ADMIN: Who = { id: "per_un_admin", kind: "person", org: ORG };
const MEMBER: Who = { id: "per_un_member", kind: "person", org: ORG };
const DOER: Who = { id: "per_un_doer", kind: "person", org: ORG };
const AGENT: Who = { id: "agt_un_agent", org: ORG };
const OTHER: Who = { id: "agt_un_other", org: ORG };
const orgAdmin: Who = { id: "per_un_orgadmin", kind: "person", org: ORG, adminOrgs: [ORG] };

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const facts = isAgent ? { gen: 1, linker: { person: "per_un_linker", since: 1 } } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] };
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...facts, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, options: { key?: string | null; claims?: object } = {}) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who, options.claims), "content-type": "application/json" };
  if (method !== "GET" && options.key !== null) headers["idempotency-key"] = options.key ?? `un-key-${++counter}`;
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

const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version as number;
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const taskRow = (id: string, task: string) => inRoom(id, (sql) => sql.exec("SELECT status, version, assignee_id FROM task WHERE id = ?", task).one() as any);
/** Every `task.unassigned` event on the task, with who its outbox rows are for. */
const unassignedEvents = (id: string, task: string) =>
  inRoom(id, (sql) => sql.exec("SELECT e.id, e.type, e.actor_id, e.task_id, e.reason, e.prior_status, e.new_status, e.task_version, (SELECT group_concat(recipient_principal_id) FROM (SELECT recipient_principal_id FROM outbox o WHERE o.event_id = e.id ORDER BY recipient_principal_id)) AS recipients FROM event e WHERE e.type = 'task.unassigned' AND e.task_id = ? ORDER BY e.seq", task).toArray() as any[]);
const made: string[] = [];

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const who of [AGENT, OTHER]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${who.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(orgAdmin) }, body: JSON.stringify({ org_id: ORG, name: who.id }) });
    if (res.status !== 200) throw new Error(`register ${who.id}: ${res.status}`);
  }
});

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

/** A room with an admin, two people members and two agent members. */
async function room() {
  const id: string = (await must(OWNER, "POST", "/v1/workspaces", { name: "Engineering" })).id;
  made.push(id);
  for (const [who, role] of [[ADMIN, "admin"], [MEMBER, "member"], [DOER, "member"]] as const) {
    await must(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "person", org_id: ORG, role, policy_version: await version(id) }, { claims: { target_member: { person: who.id, orgs: { [ORG]: 1 } } } });
  }
  for (const who of [AGENT, OTHER]) {
    await must(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id) });
  }
  await manualAlarms(stub(id));
  return id;
}

/** A task `by` asks for, offered to `assignee`, and accepted by it when `accept` is set. The owner reviews. */
async function task(id: string, options: { by?: Who; assignee?: Who; accept?: boolean } = {}) {
  const { by = OWNER, assignee = AGENT, accept = false } = options;
  const made = await must(by, "POST", `/v1/workspaces/${id}/tasks`, { title: "Fix the parser", instructions: "Make the failing test pass.", assignee: assignee.id, reviewer: by === OWNER ? ADMIN.id : OWNER.id });
  if (!accept) return { task: made.id as string, version: made.version as number };
  const taken = await must(assignee, "POST", `/v1/workspaces/${id}/tasks/${made.id}/accept`, { version: made.version });
  return { task: made.id as string, version: taken.version as number };
}
const unassign = (who: Who, id: string, t: string, body: object, options: { key?: string | null } = {}) => api(who, "POST", `/v1/workspaces/${id}/tasks/${t}/unassign`, body, options);

/** Runs the room's alarm until its outbox is empty, so the inboxes hold what delivery produced. */
async function drain(id: string) {
  const left = () => inRoom(id, (sql) => sql.exec("SELECT count(*) AS n FROM outbox").one().n as number);
  for (let i = 0; i < 100 && (await left()) > 0; i++) {
    await inRoom(id, (sql) => void sql.exec("UPDATE outbox SET next_attempt_at = 0"));
    await alarmPass(stub(id));
  }
  expect(await left()).toBe(0);
}

describe("taking a task back from its assignee (ruling 132)", () => {
  it("takes offered and accepted tasks back to open with nobody, for the requester, the owner and a human admin", async () => {
    const id = await room();
    for (const [who, accept] of [[OWNER, false], [OWNER, true], [ADMIN, true], [MEMBER, true]] as const) {
      const t = await task(id, { by: who === ADMIN ? OWNER : who, accept });
      const got = await unassign(who, id, t.task, { version: t.version });
      expect(got.status, `${who.id} ${accept}: ${got.text}`).toBe(200);
      expect(got.body).toMatchObject({ id: t.task, status: "open", assignee: null, version: t.version + 1 });
      expect(await taskRow(id, t.task)).toMatchObject({ status: "open", assignee_id: null, version: t.version + 1 });
    }
  });

  it("records one ID-only task.unassigned event for the former assignee and the requester, delivered to the agent's inbox", async () => {
    const id = await room();
    const t = await task(id, { by: MEMBER, accept: true });
    expect((await unassign(ADMIN, id, t.task, { version: t.version })).status).toBe(200);
    const events = await unassignedEvents(id, t.task);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ actor_id: ADMIN.id, task_id: t.task, reason: null, prior_status: "accepted", new_status: "open", task_version: t.version + 1 });
    expect(events[0].recipients).toBe([AGENT.id, MEMBER.id].sort().join(","));
    await drain(id);
    const inbox = (await api(AGENT, "GET", "/v1/inbox?limit=50")).body;
    const delivered = inbox.events.filter((e: any) => e.type === "task.unassigned" && e.task_id === t.task);
    expect(delivered).toHaveLength(1);
    expect(Object.keys(delivered[0]).sort()).toEqual(["actor_id", "created_at", "event_id", "seq", "task_id", "type", "workspace_id"]);
    expect(delivered[0]).toMatchObject({ workspace_id: id, task_id: t.task, actor_id: ADMIN.id });
    expect(JSON.stringify(delivered)).not.toContain("Fix the parser");
  });

  it("never tells the actor: the requester taking back its own offer tells only the former assignee", async () => {
    const id = await room();
    const t = await task(id);
    expect((await unassign(OWNER, id, t.task, { version: t.version })).status).toBe(200);
    expect((await unassignedEvents(id, t.task))[0].recipients).toBe(AGENT.id);
  });

  it("lets an agent requester take back its offer, and refuses accepted work as person_only", async () => {
    const id = await room();
    const offered = await task(id, { by: AGENT, assignee: OTHER });
    const got = await unassign(AGENT, id, offered.task, { version: offered.version });
    expect(got.status, got.text).toBe(200);
    expect(got.body).toMatchObject({ status: "open", assignee: null });
    const accepted = await task(id, { by: AGENT, assignee: OTHER, accept: true });
    const refused = await unassign(AGENT, id, accepted.task, { version: accepted.version });
    expect([refused.status, refused.code], refused.text).toEqual([403, "person_only"]);
    expect(await taskRow(id, accepted.task)).toMatchObject({ status: "accepted", assignee_id: OTHER.id, version: accepted.version });
    expect(await unassignedEvents(id, accepted.task)).toEqual([]);
  });

  it("refuses the assignee itself, even as its requester, and anyone who isn't the requester or an owner or admin", async () => {
    const id = await room();
    // A person offered a task by the agent that asked for it: the agent can't take it back from itself.
    const own = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Self", instructions: "x", reviewer: OWNER.id });
    const reassigned = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks/${own.id}/set-requester`, { version: own.version, requester: AGENT.id });
    const offered = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks/${own.id}/assign`, { version: reassigned.version, assignee: AGENT.id });
    const self = await unassign(AGENT, id, own.id, { version: offered.version });
    expect([self.status, self.code], self.text).toEqual([403, "not_allowed"]);
    const t = await task(id, { accept: true });
    for (const who of [AGENT, OTHER, MEMBER, DOER]) {
      const got = await unassign(who, id, t.task, { version: t.version });
      expect([got.status, got.code], `${who.id}: ${got.text}`).toEqual([403, "not_allowed"]);
    }
    expect(await taskRow(id, t.task)).toMatchObject({ status: "accepted", assignee_id: AGENT.id, version: t.version });
  });

  it("refuses open, submitted and finished tasks as invalid_transition and a stale version as version_conflict", async () => {
    const id = await room();
    const open = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Open", instructions: "x", reviewer: ADMIN.id });
    const openGot = await unassign(OWNER, id, open.id, { version: open.version });
    expect([openGot.status, openGot.code], openGot.text).toEqual([409, "invalid_transition"]);
    const t = await task(id, { assignee: DOER, accept: true });
    const submitted = await must(DOER, "POST", `/v1/workspaces/${id}/tasks/${t.task}/submit`, { version: t.version, note: "Done." });
    const subGot = await unassign(OWNER, id, t.task, { version: submitted.version });
    expect([subGot.status, subGot.code], subGot.text).toEqual([409, "invalid_transition"]);
    const c = await task(id);
    const canceled = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks/${c.task}/cancel`, { version: c.version, reason: "Not needed." });
    const canGot = await unassign(OWNER, id, c.task, { version: canceled.version });
    expect([canGot.status, canGot.code], canGot.text).toEqual([409, "invalid_transition"]);
    const s = await task(id, { accept: true });
    const stale = await unassign(OWNER, id, s.task, { version: s.version - 1 });
    expect([stale.status, stale.code], stale.text).toEqual([409, "version_conflict"]);
    expect(await taskRow(id, s.task)).toMatchObject({ status: "accepted", assignee_id: AGENT.id });
  });

  it("takes a closed body, and answers a retry with its first answer once", async () => {
    const id = await room();
    const t = await task(id, { accept: true });
    const extra = await unassign(OWNER, id, t.task, { version: t.version, reason: "No." });
    expect([extra.status, extra.code], extra.text).toEqual([400, "invalid_argument"]);
    const keyless = await unassign(OWNER, id, t.task, { version: t.version }, { key: null });
    expect([keyless.status, keyless.code], keyless.text).toEqual([400, "idempotency_key_required"]);
    const first = await unassign(OWNER, id, t.task, { version: t.version }, { key: "un-retry" });
    expect(first.status, first.text).toBe(200);
    const again = await unassign(OWNER, id, t.task, { version: t.version }, { key: "un-retry" });
    expect(again.status, again.text).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(await unassignedEvents(id, t.task)).toHaveLength(1);
    const other = await unassign(OWNER, id, t.task, { version: t.version + 1 }, { key: "un-retry" });
    expect([other.status, other.code], other.text).toEqual([422, "idempotency_mismatch"]);
  });

  it("tells the former assignee's remote A2A task to cancel, and ends its specialist choice", async () => {
    const id = await room();
    const t = await task(id, { accept: true });
    // The offer's attempt as if it was sent and is being read; another agent's is left alone.
    await inRoom(id, (sql) => {
      sql.exec("UPDATE a2a_attempt SET state = 'sent', remote_task_id = 'rt_un_1', reading_ended = 0 WHERE task_id = ? AND agent_id = ?", t.task, AGENT.id);
      sql.exec("INSERT INTO a2a_attempt (id, task_id, agent_id, offer_id, state, next_queue_at, created_at, updated_at, remote_task_id, reading_ended) VALUES ('att_un_other', ?, ?, 'evt_x', 'sent', 0, 0, 0, 'rt_un_2', 0)", t.task, OTHER.id);
      sql.exec("INSERT INTO task_specialist (task_id, assignee_id, specialist, set_by, set_at) VALUES (?, ?, 'auto', ?, 1)", t.task, AGENT.id, OWNER.id);
    });
    expect(await inRoom(id, (sql) => sql.exec("SELECT count(*) AS n FROM a2a_attempt WHERE task_id = ? AND agent_id = ?", t.task, AGENT.id).one().n)).toBe(1);
    expect((await unassign(OWNER, id, t.task, { version: t.version })).status).toBe(200);
    const attempts = await inRoom(id, (sql) => sql.exec("SELECT agent_id, cancel_state, reading_ended, read_ended_reason FROM a2a_attempt WHERE task_id = ? ORDER BY agent_id", t.task).toArray() as any[]);
    expect(attempts).toEqual([
      { agent_id: AGENT.id, cancel_state: "due", reading_ended: 1, read_ended_reason: "task_unassigned" },
      { agent_id: OTHER.id, cancel_state: null, reading_ended: 0, read_ended_reason: null },
    ]);
    expect(await inRoom(id, (sql) => sql.exec("SELECT count(*) AS n FROM task_specialist WHERE task_id = ?", t.task).one().n)).toBe(0);
  });

  it("never sends a queued, unsent A2A offer to the former assignee, even once the task is offered to it again", async () => {
    const id = await room();
    // An agent of its own, with an endpoint, so the send path runs to the room's check (TASK-UNASSIGN.md section 12).
    const remote: Who = { id: `agt_un_a2a_${crypto.randomUUID().slice(0, 8)}`, org: ORG };
    const registered = await SELF.fetch(`https://api.internal/v1/agents/${remote.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(orgAdmin) }, body: JSON.stringify({ org_id: ORG, name: remote.id }) });
    expect(registered.status).toBe(200);
    await must(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: remote.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id) });
    const url = `https://a2a-out.example.com/a2a/un-${crypto.randomUUID().slice(0, 8)}`;
    await must(remote, "PUT", "/v1/inbox/a2a-endpoint", { url, token: "tok_un_secret.1" });
    const attempts = (t: string) => inRoom(id, (sql) => sql.exec("SELECT id, agent_id, offer_id, state, ended_reason FROM a2a_attempt WHERE task_id = ? ORDER BY created_at, id", t).toArray().map((r: any) => ({ ...r })) as any[]);
    const consume = async (attempt: any) => {
      const res = await SELF.fetch("https://api.internal/test/consume-a2a", { method: "POST", body: JSON.stringify({ ws: id, attempt: attempt.id, agent: attempt.agent_id }) });
      expect(res.status).toBe(200);
      return ((await res.json()) as any).outcome;
    };
    const sent = async () => ((await (await fetch("https://hook-log.example.com/")).json()) as any[]).filter((r) => `https://${r.host}${r.path}` === url);

    const t = await task(id, { assignee: remote });
    const [queued, ...none] = await attempts(t.task);
    expect(none).toEqual([]);
    expect(queued).toMatchObject({ agent_id: remote.id, state: "queued" });
    const back = await unassign(OWNER, id, t.task, { version: t.version });
    expect(back.status, back.text).toBe(200);
    // Offered to the same agent again: a new offer and a new attempt, so the old one's offer has moved on.
    const again = await must(OWNER, "POST", `/v1/workspaces/${id}/tasks/${t.task}/assign`, { version: back.body.version, assignee: remote.id });
    expect(again.status).toBe("offered");
    const [, fresh] = await attempts(t.task);
    expect(fresh).toMatchObject({ agent_id: remote.id, state: "queued" });
    expect(fresh.offer_id).not.toBe(queued.offer_id);
    expect(await consume(queued)).toBe("ack");
    expect((await attempts(t.task))[0]).toMatchObject({ id: queued.id, state: "stopped", ended_reason: "offer_moved_on" });
    expect(await sent()).toEqual([]);
    // And while the task stays open with nobody, an attempt left queued from before sends nothing either.
    const lone = await task(id, { assignee: remote });
    const [left] = await attempts(lone.task);
    expect((await unassign(OWNER, id, lone.task, { version: lone.version })).status).toBe(200);
    expect(await consume(left)).toBe("ack");
    expect((await attempts(lone.task))[0]).toMatchObject({ state: "stopped", ended_reason: "offer_moved_on" });
    expect(await sent()).toEqual([]);
    // The new offer itself does send: the endpoint works, so the nothing above was the room's check.
    expect(await consume(fresh)).toBe("ack");
    expect(await sent()).toHaveLength(1);
  });

  it("refuses a paid task whose payee is locked (payment_locked), and takes back one whose budget is only set", async () => {
    const id = await room();
    const pay = (t: string, status: string) =>
      inRoom(id, (sql) => {
        const now = Date.now();
        const hex = crypto.randomUUID().replace(/-/g, "");
        const funded = status === "funded";
        sql.exec("INSERT INTO task_payment (id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, funded_at, created_at, updated_at) VALUES (?, ?, ?, ?, 2500, 'usd', 0, ?, 1, ?, ?, ?)",
          `pay_${hex}`, t, OWNER.id, status === "budgeted" ? null : DOER.id, status, funded ? now : null, now, now);
      });
    for (const [status, accept] of [["checkout_open", false], ["funded", false], ["funded", true]] as const) {
      const t = await task(id, { assignee: DOER });
      await pay(t.task, status);
      let v = t.version;
      if (accept) v = (await must(DOER, "POST", `/v1/workspaces/${id}/tasks/${t.task}/accept`, { version: v })).version;
      const got = await unassign(OWNER, id, t.task, { version: v });
      expect([got.status, got.code], `${status}: ${got.text}`).toEqual([409, "payment_locked"]);
      expect(await taskRow(id, t.task)).toMatchObject({ assignee_id: DOER.id, version: v });
      expect(await unassignedEvents(id, t.task)).toEqual([]);
    }
    const budgeted = await task(id, { assignee: DOER });
    await pay(budgeted.task, "budgeted");
    const got = await unassign(OWNER, id, budgeted.task, { version: budgeted.version });
    expect(got.status, got.text).toBe(200);
    expect(got.body).toMatchObject({ status: "open", assignee: null });
  });

  it("changes nothing in an archived room", async () => {
    const id = await room();
    const t = await task(id, { accept: true });
    await must(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) });
    const got = await unassign(OWNER, id, t.task, { version: t.version });
    expect([got.status, got.code], got.text).toEqual([409, "workspace_archived"]);
    expect(await taskRow(id, t.task)).toMatchObject({ status: "accepted", assignee_id: AGENT.id });
  });
});
