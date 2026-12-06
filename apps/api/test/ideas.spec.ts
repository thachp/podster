import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// The room's Ideas (docs/spec/IDEAS.md phase 1, issue 919; the architect's rulings 33 and 35): the owner's switch and monthly
// limit, any person sending, triage by the owner, human admins and person Coordinators (accept into a new or existing task in
// one transaction, reject, duplicate, reopen, archive), the sender's edit, withdraw and erase, blocks, and agents refused
// `person_only` on every route. Events carry IDs only and reach no agent. Nothing here has run against staging.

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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `idea-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const AGENT_ORG = "org_idea_agents";
const agents = {
  member: { id: "agt_idea_member", org: AGENT_ORG, kind: "agent" } as Who,
  coordinator: { id: "agt_idea_coord", org: AGENT_ORG, kind: "agent" } as Who,
  admin: { id: "agt_idea_admin", org: AGENT_ORG, kind: "agent" } as Who,
};
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; coordinator: Who; guest: Who; guest2: Who };
/** A room with a human admin, a member, a person coordinator and two guests, and agents as a member, a coordinator and an admin. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_idea_${n}`;
  const owner: Who = { id: `per_idea_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Customer order tracker" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_idea_adm_${n}`, org };
  const member: Who = { id: `per_idea_mem_${n}`, org };
  const coordinator: Who = { id: `per_idea_crd_${n}`, org };
  const guest: Who = { id: `per_idea_gst_${n}`, org };
  const guest2: Who = { id: `per_idea_gs2_${n}`, org };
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
    add(guest2, "person", "guest");
    add(agents.member, "agent", "member");
    grant(agents.member, "all_create");
    add(agents.coordinator, "agent", "member");
    grant(agents.coordinator, "coordinate");
    add(agents.admin, "agent", "admin");
  });
  return { id, owner, admin, member, coordinator, guest, guest2 };
}

const path = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r))).body.policy_version as number;
const setSettings = async (r: Room, body: object, who: Who = r.owner) =>
  api(who, "PUT", path(r, "/ideas/settings"), { policy_version: await policyVersion(r), ...body });
const turnOn = async (r: Room, monthly_limit = 3) => {
  const done = await setSettings(r, { enabled: true, monthly_limit });
  expect(done.status, done.text).toBe(200);
};
const submit = (r: Room, who: Who, body: object = { title: "Search orders by name", description: "A search box at the top would save a minute." }) =>
  api(who, "POST", path(r, "/ideas"), body);
const read = (r: Room, id: string, who: Who = r.owner) => api(who, "GET", path(r, `/ideas/${id}`));
const act = (r: Room, id: string, verb: string, body: object, who: Who = r.owner, idempotencyKey?: string) =>
  api(who, "POST", path(r, `/ideas/${id}/${verb}`), body, idempotencyKey);
const sent = async (r: Room, who: Who = r.guest) => {
  const done = await submit(r, who);
  expect(done.status, done.text).toBe(200);
  return done.body;
};

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_idea_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("the switch and sending (IDEAS.md sections 2 and 3)", () => {
  it("is off by default, the owner's alone to turn on, and refuses ideas while off", async () => {
    const r = await room();
    const settings = await api(r.guest, "GET", path(r, "/ideas/settings"));
    expect(settings.status).toBe(200);
    expect(settings.body).toMatchObject({ enabled: false, monthly_limit: 3, remaining: 3, blocked: false, can: { submit: false, triage: false, switch: false, block: false } });
    expect(settings.body.blocks).toBeUndefined();
    expect(refused(await submit(r, r.guest))).toEqual([409, "ideas_off"]);
    for (const who of [r.admin, r.coordinator, r.member, r.guest]) expect(refused(await setSettings(r, { enabled: true }, who))).toEqual([403, "not_allowed"]);
    expect(refused(await api(r.owner, "PUT", path(r, "/ideas/settings"), { policy_version: (await policyVersion(r)) - 1, enabled: true }))).toEqual([409, "version_conflict"]);
    for (const bad of [{}, { monthly_limit: 0 }, { monthly_limit: 21 }, { enabled: "yes" }, { enabled: true, extra: 1 }]) {
      expect(refused(await setSettings(r, bad)), JSON.stringify(bad)).toEqual([400, "invalid_argument"]);
    }
    await turnOn(r, 2);
    const owner = await api(r.owner, "GET", path(r, "/ideas/settings"));
    expect(owner.body).toMatchObject({ enabled: true, monthly_limit: 2, can: { switch: true, block: true, triage: true } });
    expect(owner.body.policy_version).toBe(await policyVersion(r));
    expect(await all(r.id, "SELECT action, target_id FROM audit_event WHERE action = 'ideas.settings_changed'")).toEqual([{ action: "ideas.settings_changed", target_id: "workspace" }]);
    // Off again: nothing goes, triage still works, and on again brings back the same ideas.
    const idea = await sent(r);
    await setSettings(r, { enabled: false });
    expect(refused(await submit(r, r.member))).toEqual([409, "ideas_off"]);
    const rejected = await act(r, idea.id, "reject", { version: idea.version });
    expect(rejected.status, rejected.text).toBe(200);
    await setSettings(r, { enabled: true });
    expect((await api(r.owner, "GET", path(r, "/ideas?view=inbox"))).body.ideas.map((i: any) => i.id)).toEqual([idea.id]);
  });

  it("takes ideas from every person in the room, guests included, and validates the fields", async () => {
    const r = await room();
    await turnOn(r, 5);
    for (const who of [r.owner, r.admin, r.member, r.coordinator, r.guest]) {
      const done = await submit(r, who);
      expect(done.status, done.text).toBe(200);
      expect(done.body).toMatchObject({ status: "new", version: 1, submitter_id: who.id });
    }
    const keys = (await api(r.owner, "GET", path(r, "/ideas?view=inbox"))).body.ideas.map((i: any) => i.key);
    expect(keys).toEqual(["IDEA-0005", "IDEA-0004", "IDEA-0003", "IDEA-0002", "IDEA-0001"]);
    for (const bad of [
      { title: "  ", description: "x" },
      { title: "x", description: "  " },
      { title: "a\nb", description: "x" },
      { title: "x".repeat(121), description: "x" },
      { title: "x", description: "x".repeat(8193) },
      { title: "x" },
      { title: "x", description: "x", reward: 5 },
    ]) {
      expect(refused(await submit(r, r.guest2, bad)), JSON.stringify(bad)).toEqual([400, "invalid_argument"]);
    }
    const trimmed = await submit(r, r.guest2, { title: "  Waiting time  ", description: "  **25 min** next to each order  " });
    expect(trimmed.body).toMatchObject({ title: "Waiting time", description: "**25 min** next to each order" });
  });

  it("counts a person's month in the room, whatever became of their ideas, and resets with the calendar month", async () => {
    const r = await room();
    await turnOn(r, 3);
    const first = await sent(r);
    await sent(r);
    const third = await sent(r);
    await act(r, first.id, "withdraw", { version: first.version }, r.guest);
    await act(r, third.id, "erase", { version: third.version }, r.guest);
    const fourth = await submit(r, r.guest);
    expect(refused(fourth)).toEqual([429, "idea_limit"]);
    const now = new Date();
    expect(fourth.body.error.details.resets_at).toBe(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    expect((await api(r.guest, "GET", path(r, "/ideas/settings"))).body).toMatchObject({ sent_this_month: 3, remaining: 0, can: { submit: false } });
    // Another person's month is their own.
    expect((await submit(r, r.guest2)).status).toBe(200);
    // Last month's ideas don't count this month.
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea SET created_at = ? WHERE submitter_id = ?", Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 1, r.guest.id));
    expect((await submit(r, r.guest)).status).toBe(200);
    // A higher limit applies from the next idea.
    expect((await api(r.guest2, "GET", path(r, "/ideas/settings"))).body.remaining).toBe(2);
  });

  it("caps what one room takes in an hour", async () => {
    const r = await room();
    await turnOn(r, 20);
    await inRoom(r.id, (sql) => {
      for (let n = 1; n <= 30; n++) {
        sql.exec("INSERT INTO idea (id, number, title, description, status, submitter_id, version, created_at, updated_at) VALUES (?, ?, 't', 'd', 'new', ?, 1, ?, ?)",
          `idea_${n.toString(16).padStart(32, "0")}`, n, `per_idea_someone_${n}`, Date.now(), Date.now());
      }
    });
    expect(refused(await submit(r, r.guest))).toEqual([429, "ideas_full"]);
  });
});

describe("who reads an idea (IDEAS.md section 4)", () => {
  it("shows an idea to its sender and to triagers, and to nobody else", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    for (const who of [r.owner, r.admin, r.coordinator, r.guest]) {
      const seen = await read(r, idea.id, who);
      expect(seen.status, who.id).toBe(200);
      expect(seen.body.title).toBe("Search orders by name");
    }
    for (const who of [r.member, r.guest2]) expect(refused(await read(r, idea.id, who))).toEqual([404, "idea_not_found"]);
    expect(refused(await read(r, "idea_0000000000000000000000000000ffff", r.owner))).toEqual([404, "idea_not_found"]);
    expect(refused(await read(r, "not an id", r.owner))).toEqual([404, "idea_not_found"]);
    // Lists: one's own, and the inbox only for triagers.
    expect((await api(r.guest, "GET", path(r, "/ideas"))).body.ideas.map((i: any) => i.id)).toEqual([idea.id]);
    expect((await api(r.member, "GET", path(r, "/ideas?view=mine"))).body.ideas).toEqual([]);
    for (const who of [r.member, r.guest]) {
      expect(refused(await api(who, "GET", path(r, "/ideas?view=inbox")))).toEqual([403, "not_allowed"]);
      expect(refused(await api(who, "GET", path(r, "/ideas?view=archived")))).toEqual([403, "not_allowed"]);
    }
    expect(refused(await api(r.owner, "GET", path(r, "/ideas?view=all")))).toEqual([400, "invalid_argument"]);
    // Someone outside the room learns nothing of it.
    const outsider: Who = { id: "per_idea_outsider", org: "org_idea_elsewhere" };
    expect(refused(await read(r, idea.id, outsider))).toEqual([404, "workspace_not_found"]);
  });

  it("pages the inbox newest first", async () => {
    const r = await room();
    await turnOn(r, 20);
    for (let n = 0; n < 5; n++) await sent(r, n % 2 ? r.member : r.guest);
    const first = await api(r.owner, "GET", path(r, "/ideas?view=inbox&limit=2"));
    expect(first.body.ideas.map((i: any) => i.key)).toEqual(["IDEA-0005", "IDEA-0004"]);
    expect(first.body.next_before).toBe(4);
    const last = await api(r.owner, "GET", path(r, "/ideas?view=inbox&limit=2&before=2"));
    expect(last.body.ideas.map((i: any) => i.key)).toEqual(["IDEA-0001"]);
    expect(last.body.next_before).toBeNull();
    expect(refused(await api(r.owner, "GET", path(r, "/ideas?view=inbox&limit=101")))).toEqual([400, "invalid_argument"]);
  });
});

describe("agents (IDEAS.md sections 3 and 4; ID-06)", () => {
  it("refuses every agent person_only on every Ideas route, and changes nothing", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    const before = await inRoom(r.id, (sql) => JSON.stringify([
      sql.exec("SELECT * FROM idea").toArray(), sql.exec("SELECT * FROM idea_block").toArray(), sql.exec("SELECT * FROM idea_settings").toArray(),
      sql.exec("SELECT count(*) AS n FROM task").one().n,
    ]));
    const version = { version: idea.version };
    for (const agent of Object.values(agents)) {
      const calls = [
        api(agent, "GET", path(r, "/ideas")),
        api(agent, "GET", path(r, "/ideas?view=inbox")),
        api(agent, "GET", path(r, "/ideas/settings")),
        api(agent, "GET", path(r, `/ideas/recognition?person=${r.guest.id}`)),
        api(agent, "GET", path(r, `/ideas/${idea.id}`)),
        api(agent, "PUT", path(r, "/ideas/settings"), { policy_version: await policyVersion(r), enabled: false }),
        submit(r, agent),
        act(r, idea.id, "update", { ...version, title: "Mine now" }, agent),
        act(r, idea.id, "accept", { ...version, title: "t", instructions: "i" }, agent),
        act(r, idea.id, "reject", version, agent),
        act(r, idea.id, "duplicate", { ...version, of_idea: idea.id }, agent),
        act(r, idea.id, "reopen", version, agent),
        act(r, idea.id, "archive", version, agent),
        act(r, idea.id, "restore", version, agent),
        act(r, idea.id, "withdraw", version, agent),
        act(r, idea.id, "erase", version, agent),
        api(agent, "PUT", path(r, `/ideas/blocks/${r.guest.id}`), {}),
        api(agent, "DELETE", path(r, `/ideas/blocks/${r.guest.id}`), {}),
      ];
      for (const answer of await Promise.all(calls)) expect(refused(answer), `${agent.id}: ${answer.text}`).toEqual([403, "person_only"]);
    }
    const after = await inRoom(r.id, (sql) => JSON.stringify([
      sql.exec("SELECT * FROM idea").toArray(), sql.exec("SELECT * FROM idea_block").toArray(), sql.exec("SELECT * FROM idea_settings").toArray(),
      sql.exec("SELECT count(*) AS n FROM task").one().n,
    ]));
    expect(after).toBe(before);
  });

  it("keeps idea events out of agents' and non-triagers' history, and out of every agent's inbox", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r, r.member);
    await act(r, idea.id, "accept", { version: idea.version, title: "Search", instructions: "Add a search box." }, r.coordinator);
    const types = async (who: Who) => ((await api(who, "GET", path(r, "/activity"))).body.events as any[]).map((e) => e.type);
    for (const who of [...Object.values(agents), r.member, r.guest]) {
      expect((await types(who)).filter((t) => t.startsWith("idea")), who.id).toEqual([]);
    }
    expect(await types(r.owner)).toEqual(expect.arrayContaining(["ideas.settings_changed", "idea.submitted", "idea.accepted"]));
    expect(await types(r.coordinator)).toEqual(expect.arrayContaining(["idea.submitted", "idea.accepted"]));
    const outbox = await all(r.id, "SELECT e.type, o.recipient_principal_id AS who FROM outbox o JOIN event e ON e.id = o.event_id WHERE e.type LIKE 'idea%' ORDER BY e.seq, who");
    expect(outbox.some((row: any) => row.who.startsWith("agt_"))).toBe(false);
    expect(outbox.filter((row: any) => row.type === "idea.submitted").map((row: any) => row.who).sort())
      .toEqual([r.admin.id, r.coordinator.id, r.owner.id].sort());
    expect(outbox.filter((row: any) => row.type === "idea.accepted").map((row: any) => row.who)).toEqual([r.member.id]);
    // IDs only: the idea's text is in no event, and no idea event names a task.
    const events = await all(r.id, "SELECT * FROM event WHERE type LIKE 'idea%'");
    expect(JSON.stringify(events)).not.toContain("Search orders");
    expect(events.every((e: any) => e.task_id === null)).toBe(true);
    expect(events.filter((e: any) => e.type !== "ideas.settings_changed").every((e: any) => e.subject_id === idea.id)).toBe(true);
  });
});

describe("triage (IDEAS.md sections 5 and 6)", () => {
  it("accepts into a new task in one transaction, unassigned, in no cycle, requested by the triager", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    const tasksBefore = (await all(r.id, "SELECT count(*) AS n FROM task"))[0].n;
    expect(refused(await act(r, idea.id, "accept", { version: idea.version, title: "Search" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await act(r, idea.id, "accept", { version: idea.version, title: "S", instructions: "I", task_id: "tsk_x" }))).toEqual([400, "invalid_argument"]);
    const accepted = await act(r, idea.id, "accept", { version: idea.version, title: "Search orders by customer name", instructions: "Add a search box above the order list." }, r.coordinator);
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.body).toMatchObject({ status: "accepted", version: 2 });
    expect(accepted.body.task.title).toBe("Search orders by customer name");
    expect(accepted.body.history).toEqual([expect.objectContaining({ from: "new", to: "accepted", actor_id: r.coordinator.id })]);
    expect((await all(r.id, "SELECT count(*) AS n FROM task"))[0].n).toBe(tasksBefore + 1);
    const task = { body: (await api(r.owner, "GET", path(r, `/tasks/${accepted.body.task.id}`))).body.task };
    expect(task.body).toMatchObject({ requester: r.coordinator.id, assignee: null, status: "open", from_ideas: [idea.id] });
    expect(task.body.cycle_id ?? null).toBeNull();
    // An agent sees the link as an ID, and nothing of who sent it.
    const seen = await api(agents.member, "GET", path(r, `/tasks/${accepted.body.task.id}`));
    expect(seen.body.task.from_ideas).toEqual([idea.id]);
    expect(seen.text).not.toContain(r.guest.id);
    // The sender sees the task they can't otherwise see as null, and their idea as accepted.
    const own = await read(r, idea.id, r.guest);
    expect(own.body).toMatchObject({ status: "accepted", task: null, can: { edit: false, withdraw: false, erase: true, triage: false } });
    expect(own.body.history[0].actor_id).toBeNull();
    // Accepted is final.
    const again: Record<string, object> = {
      accept: { version: 2, title: "t", instructions: "i" },
      reject: { version: 2 },
      duplicate: { version: 2, of_task: accepted.body.task.id },
    };
    for (const [verb, body] of Object.entries(again)) expect(refused(await act(r, idea.id, verb, body)), verb).toEqual([409, "already_triaged"]);
    expect(refused(await act(r, idea.id, "reopen", { version: 2 }))).toEqual([409, "invalid_transition"]);
  });

  it("lets one of two triagers win the same accept (ID-04), and fails the task with the idea", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    const body = { version: idea.version, title: "Search", instructions: "Add a search box." };
    const [a, b] = await Promise.all([act(r, idea.id, "accept", body, r.owner), act(r, idea.id, "accept", body, r.admin)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    expect([a.code, b.code]).toContain("version_conflict");
    expect(await all(r.id, "SELECT count(*) AS n FROM task_from_idea")).toEqual([{ n: 1 }]);
    expect(await all(r.id, "SELECT count(*) AS n FROM task")).toEqual([{ n: 1 }]);
    // A task the room can't make leaves the idea new: the two commit together or not at all.
    const other = await sent(r, r.guest2);
    const tooLong = await act(r, other.id, "accept", { version: other.version, title: "x".repeat(600), instructions: "i" });
    expect(tooLong.status).toBe(400);
    expect(await all(r.id, "SELECT status, version FROM idea WHERE id = ?", other.id)).toEqual([{ status: "new", version: 1 }]);
    expect(await all(r.id, "SELECT count(*) AS n FROM task")).toEqual([{ n: 1 }]);
  });

  it("accepts into an existing task the triager can see, and not a closed one", async () => {
    const r = await room();
    await turnOn(r, 5);
    const made = await api(r.owner, "POST", path(r, "/tasks"), { title: "Order search", instructions: "Planned already." });
    expect(made.status, made.text).toBe(200);
    const idea = await sent(r);
    expect(refused(await act(r, idea.id, "accept", { version: idea.version, task_id: "tsk_00000000000000000000000000000000" }))).toEqual([404, "task_not_found"]);
    const linked = await act(r, idea.id, "accept", { version: idea.version, task_id: made.body.id });
    expect(linked.status, linked.text).toBe(200);
    expect(linked.body.task.id).toBe(made.body.id);
    expect(await all(r.id, "SELECT count(*) AS n FROM task")).toEqual([{ n: 1 }]);
    const second = await sent(r, r.guest2);
    expect((await act(r, second.id, "accept", { version: 1, task_id: made.body.id })).status).toBe(200);
    expect((await api(r.owner, "GET", path(r, `/tasks/${made.body.id}`))).body.task.from_ideas).toEqual([idea.id, second.id]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET status = 'canceled' WHERE id = ?", made.body.id));
    const third = await sent(r, r.member);
    expect(refused(await act(r, third.id, "accept", { version: 1, task_id: made.body.id }))).toEqual([409, "task_closed"]);
  });

  it("rejects with a reason, marks duplicates, reopens, and never triages one's own idea", async () => {
    const r = await room();
    await turnOn(r, 5);
    const idea = await sent(r);
    expect(refused(await act(r, idea.id, "reject", { version: idea.version, reason: "a\nb" }))).toEqual([400, "invalid_argument"]);
    const rejected = await act(r, idea.id, "reject", { version: idea.version, reason: "  Not this season  " });
    expect(rejected.body).toMatchObject({ status: "rejected", reject_reason: "Not this season" });
    expect((await read(r, idea.id, r.guest)).body.reject_reason).toBe("Not this season");
    const reopened = await act(r, idea.id, "reopen", { version: rejected.body.version });
    expect(reopened.body).toMatchObject({ status: "new", reject_reason: null });
    const other = await sent(r, r.guest2);
    for (const bad of [{}, { of_idea: idea.id, of_task: "tsk_x" }, { of_idea: other.id }]) {
      expect(refused(await act(r, other.id, "duplicate", { version: other.version, ...bad })), JSON.stringify(bad)).toEqual([400, "invalid_argument"]);
    }
    const duplicate = await act(r, other.id, "duplicate", { version: other.version, of_idea: idea.id });
    expect(duplicate.body).toMatchObject({ status: "duplicate", duplicate_of: { kind: "idea", id: idea.id, key: idea.key } });
    // The sender can't read the other person's idea, so they're told only that it was another idea.
    expect((await read(r, other.id, r.guest2)).body.duplicate_of).toEqual({ kind: "idea", id: null, key: null, title: null });
    // A triager's own idea is someone else's to triage.
    const mine = await sent(r, r.coordinator);
    expect(refused(await act(r, mine.id, "reject", { version: 1 }, r.coordinator))).toEqual([403, "self_triage"]);
    expect((await act(r, mine.id, "reject", { version: 1 }, r.admin)).status).toBe(200);
    // People who don't triage are refused before the idea is looked up.
    for (const who of [r.member, r.guest]) {
      expect(refused(await act(r, idea.id, "reject", { version: 3 }, who))).toEqual([403, "not_allowed"]);
      expect(refused(await act(r, "idea_0000000000000000000000000000ffff", "accept", { version: 1 }, who))).toEqual([403, "not_allowed"]);
    }
    expect(refused(await act(r, idea.id, "reject", { version: 1 }))).toEqual([409, "version_conflict"]);
  });

  it("archives only what isn't new, freezes it, and restores it as it was", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    expect(refused(await act(r, idea.id, "archive", { version: 1 }))).toEqual([409, "invalid_transition"]);
    const rejected = await act(r, idea.id, "reject", { version: 1 });
    const archived = await act(r, idea.id, "archive", { version: rejected.body.version }, r.coordinator);
    expect(archived.body).toMatchObject({ status: "rejected", archived_by: r.coordinator.id });
    expect((await api(r.owner, "GET", path(r, "/ideas?view=inbox"))).body.ideas).toEqual([]);
    expect((await api(r.owner, "GET", path(r, "/ideas?view=archived"))).body.ideas.map((i: any) => i.id)).toEqual([idea.id]);
    expect(refused(await act(r, idea.id, "reopen", { version: archived.body.version }))).toEqual([409, "invalid_transition"]);
    expect((await read(r, idea.id, r.guest)).body.archived_by).toBeNull();
    const restored = await act(r, idea.id, "restore", { version: archived.body.version });
    // A triager never archives or restores their own idea, as for every other triage act (review L1).
    const mine = await sent(r, r.coordinator);
    const rejectedMine = await act(r, mine.id, "reject", { version: 1 }, r.admin);
    expect(rejectedMine.body.can.archive).toBe(true);
    expect((await read(r, mine.id, r.coordinator)).body.can.archive).toBe(false);
    expect(refused(await act(r, mine.id, "archive", { version: rejectedMine.body.version }, r.coordinator))).toEqual([403, "self_triage"]);
    const archivedMine = await act(r, mine.id, "archive", { version: rejectedMine.body.version }, r.admin);
    expect(archivedMine.status, archivedMine.text).toBe(200);
    expect(refused(await act(r, mine.id, "restore", { version: archivedMine.body.version }, r.coordinator))).toEqual([403, "self_triage"]);
    expect(restored.body).toMatchObject({ status: "rejected", archived_at: null });
    expect((await act(r, idea.id, "reopen", { version: restored.body.version })).status).toBe(200);
  });
});

describe("the sender's own idea (IDEAS.md sections 3, 5 and 10)", () => {
  it("edits only while new, withdraws, and erases to an ID-only row", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    expect(refused(await act(r, idea.id, "update", { version: 1, title: "Mine" }, r.owner))).toEqual([403, "not_allowed"]);
    expect(refused(await act(r, idea.id, "update", { version: 1, title: "Mine" }, r.guest2))).toEqual([404, "idea_not_found"]);
    expect(refused(await act(r, idea.id, "update", { version: 1 }, r.guest))).toEqual([400, "invalid_argument"]);
    const edited = await act(r, idea.id, "update", { version: 1, title: "Search by customer" }, r.guest);
    expect(edited.body).toMatchObject({ title: "Search by customer", version: 2 });
    const same = await act(r, idea.id, "update", { version: 2, title: "Search by customer" }, r.guest);
    expect(same.body.version).toBe(2);
    const withdrawn = await act(r, idea.id, "withdraw", { version: 2 }, r.guest);
    expect(withdrawn.body.status).toBe("withdrawn");
    expect(refused(await act(r, idea.id, "update", { version: 3, title: "Again" }, r.guest))).toEqual([409, "invalid_transition"]);
    // Erasing a triaged idea keeps its status, history and task, and empties its text.
    const second = await sent(r);
    const accepted = await act(r, second.id, "accept", { version: 1, title: "Kept task title", instructions: "Kept instructions" });
    const erased = await act(r, second.id, "erase", { version: accepted.body.version }, r.guest);
    expect(erased.status, erased.text).toBe(200);
    expect(erased.body).toMatchObject({ status: "accepted", title: null, description: null, erased: true });
    expect(await all(r.id, "SELECT title, description, status FROM idea WHERE id = ?", second.id)).toEqual([{ title: null, description: null, status: "accepted" }]);
    expect((await api(r.owner, "GET", path(r, `/tasks/${accepted.body.task.id}`))).body.task.title).toBe("Kept task title");
    expect(refused(await act(r, second.id, "erase", { version: erased.body.version }, r.guest))).toEqual([409, "invalid_transition"]);
    // Erasing a new idea withdraws it too.
    const third = await sent(r);
    expect((await act(r, third.id, "erase", { version: 1 }, r.guest)).body).toMatchObject({ status: "withdrawn", erased: true });
    expect(refused(await act(r, third.id, "accept", { version: 2, title: "t", instructions: "i" }))).toEqual([409, "invalid_transition"]);
  });

  it("scrubs the idea's text from every kept answer, so a replay after erasure hands none of it back (review M1)", async () => {
    const r = await room();
    await turnOn(r, 5);
    const body = { title: "Search orders by name", description: "A search box at the top would save a minute." };
    const submitted = await api(r.guest, "POST", path(r, "/ideas"), body, "m1-submit");
    expect(submitted.status, submitted.text).toBe(200);
    const id = submitted.body.id;
    const edited = await api(r.guest, "POST", path(r, `/ideas/${id}/update`), { version: 1, description: "A search box, please." }, "m1-update");
    expect(edited.status, edited.text).toBe(200);
    const acceptBody = { version: 2, title: "Customer search", instructions: "Add a search box above the order list." };
    const accepted = await api(r.coordinator, "POST", path(r, `/ideas/${id}/accept`), acceptBody, "m1-accept");
    expect(accepted.status, accepted.text).toBe(200);
    const archived = await api(r.owner, "POST", path(r, `/ideas/${id}/archive`), { version: 3 }, "m1-archive");
    expect(archived.status, archived.text).toBe(200);
    // Another idea marked a duplicate of this one keeps the target's title in its answer until the erasure.
    const other = (await submit(r, r.guest2, { title: "Find a customer fast", description: "Same thing, different words." })).body;
    const duplicate = await api(r.admin, "POST", path(r, `/ideas/${other.id}/duplicate`), { version: 1, of_idea: id }, "m1-duplicate");
    expect(duplicate.body.duplicate_of.title).toBe("Search orders by name");
    expect((await act(r, id, "erase", { version: 4 }, r.guest)).status).toBe(200);
    const kept = JSON.stringify(await all(r.id, "SELECT response_json FROM idempotency"));
    expect(kept).not.toContain("Search orders");
    expect(kept).not.toContain("search box");
    // Each replay gets its first answer, with no title or description, and runs nothing again.
    const ideasBefore = (await all(r.id, "SELECT count(*) AS n FROM idea"))[0].n;
    const replays = [
      await api(r.guest, "POST", path(r, "/ideas"), body, "m1-submit"),
      await api(r.guest, "POST", path(r, `/ideas/${id}/update`), { version: 1, description: "A search box, please." }, "m1-update"),
      await api(r.coordinator, "POST", path(r, `/ideas/${id}/accept`), acceptBody, "m1-accept"),
      await api(r.owner, "POST", path(r, `/ideas/${id}/archive`), { version: 3 }, "m1-archive"),
    ];
    for (const replay of replays) {
      expect(replay.status, replay.text).toBe(200);
      expect(replay.body).toMatchObject({ id, title: null, description: null, erased: true });
    }
    expect(replays[0].body.version).toBe(1);
    const dup = await api(r.admin, "POST", path(r, `/ideas/${other.id}/duplicate`), { version: 1, of_idea: id }, "m1-duplicate");
    expect(dup.body.duplicate_of).toMatchObject({ id, title: null });
    expect(dup.body.title).toBe("Find a customer fast");
    expect((await all(r.id, "SELECT count(*) AS n FROM idea"))[0].n).toBe(ideasBefore);
  });

  it("lets a sender erase in an archived room", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    expect((await api(r.owner, "POST", path(r, "/archive"), { policy_version: await policyVersion(r) })).status).toBe(200);
    expect(refused(await submit(r, r.guest2))).toEqual([409, "workspace_archived"]);
    expect((await act(r, idea.id, "erase", { version: 1 }, r.guest)).status).toBe(200);
  });
});

describe("blocks (IDEAS.md section 8; ruling 35)", () => {
  it("lets the owner or a human admin block a sender, never the owner or a human admin", async () => {
    const r = await room();
    await turnOn(r);
    const block = (target: string, who: Who = r.admin, method = "PUT") => api(who, method, path(r, `/ideas/blocks/${target}`), {});
    for (const who of [r.coordinator, r.member, r.guest]) expect(refused(await block(r.guest2.id, who))).toEqual([403, "not_allowed"]);
    expect(refused(await block(r.owner.id))).toEqual([403, "not_allowed"]);
    expect(refused(await block(r.admin.id, r.owner))).toEqual([403, "not_allowed"]);
    expect(refused(await block(agents.member.id))).toEqual([400, "invalid_argument"]);
    const done = await block(r.guest.id);
    expect(done.body).toEqual({ person_id: r.guest.id, blocked: true });
    expect(refused(await submit(r, r.guest))).toEqual([403, "idea_blocked"]);
    expect((await api(r.guest, "GET", path(r, "/ideas/settings"))).body).toMatchObject({ blocked: true, can: { submit: false } });
    expect((await api(r.owner, "GET", path(r, "/ideas/settings"))).body.blocks).toEqual([expect.objectContaining({ person_id: r.guest.id, blocked_by: r.admin.id })]);
    expect((await block(r.guest.id)).status).toBe(200);
    expect(await all(r.id, "SELECT count(*) AS n FROM audit_event WHERE action = 'idea.blocked'")).toEqual([{ n: 1 }]);
    // Someone with no place here may be blocked, so the block outlives a departure.
    expect((await block("per_idea_someone_gone")).status).toBe(200);
    // A block left on someone who becomes an admin doesn't apply to them.
    await inRoom(r.id, (sql) => sql.exec("UPDATE member SET role = 'admin' WHERE principal_id = ?", r.guest.id));
    expect((await submit(r, r.guest)).status).toBe(200);
    // A stale block on someone now an admin can still be lifted (review L2), and blocking them anew can't.
    expect(refused(await block(r.guest.id, r.owner))).toEqual([403, "not_allowed"]);
    expect((await block(r.guest.id, r.owner, "DELETE")).body).toEqual({ person_id: r.guest.id, blocked: false });
    expect(await all(r.id, "SELECT count(*) AS n FROM idea_block WHERE person_id = ?", r.guest.id)).toEqual([{ n: 0 }]);
    expect((await block(r.guest.id, r.owner, "DELETE")).body).toEqual({ person_id: r.guest.id, blocked: false });
    await inRoom(r.id, (sql) => sql.exec("UPDATE member SET role = 'guest' WHERE principal_id = ?", r.guest.id));
    expect((await block(r.guest.id)).body).toEqual({ person_id: r.guest.id, blocked: true });
    expect((await block(r.guest.id, r.owner, "DELETE")).body).toEqual({ person_id: r.guest.id, blocked: false });
    expect((await submit(r, r.guest)).status).toBe(200);
  });
});

describe("recognition (IDEAS.md section 7.1; rulings 33 and 35)", () => {
  it("shows a person's accepted ideas to people in this room only, counts and times only", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    await sent(r);
    await act(r, idea.id, "accept", { version: 1, title: "Search", instructions: "Add a search box." });
    const seen = await api(r.guest2, "GET", path(r, `/ideas/recognition?person=${r.guest.id}`));
    expect(seen.status, seen.text).toBe(200);
    expect(seen.body.person_id).toBe(r.guest.id);
    expect(seen.body.accepted).toBe(1);
    expect(seen.body.accepted_at).toHaveLength(1);
    expect(seen.text).not.toContain("Search");
    expect(refused(await api(r.guest2, "GET", path(r, "/ideas/recognition")))).toEqual([400, "invalid_argument"]);
    const outsider: Who = { id: "per_idea_outsider_2", org: "org_idea_elsewhere" };
    expect(refused(await api(outsider, "GET", path(r, `/ideas/recognition?person=${r.guest.id}`)))).toEqual([404, "workspace_not_found"]);
  });
});

describe("room step 93 (IDEAS.md section 11.4)", () => {
  it("keeps ideas when the step runs again, and gives a room from before the step its tables", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    const newest = await inRoom(r.id, (sql) => {
      const at = schemaVersionOf(sql);
      rewindTo(sql, 93);
      return at;
    });
    expect((await read(r, idea.id)).status).toBe(200);
    expect(await inRoom(r.id, (sql) => [schemaVersionOf(sql), sql.exec("SELECT count(*) AS n FROM idea").one().n, sql.exec("SELECT enabled FROM idea_settings").one().enabled]))
      .toEqual([newest, 1, 1]);
    const fresh = await room();
    await inRoom(fresh.id, (sql) => {
      for (const index of ["task_from_idea_by_task", "idea_status_change_by_idea", "idea_by_submitter", "idea_by_status", "idea_by_created"]) sql.exec(`DROP INDEX ${index}`);
      for (const table of ["task_from_idea", "idea_attachment", "idea_status_change", "idea_block", "idea", "idea_settings"]) sql.exec(`DROP TABLE ${table}`);
      rewindTo(sql, 93);
    });
    await turnOn(fresh);
    expect((await submit(fresh, fresh.guest)).status).toBe(200);
  });
});

describe("room step 95 (IDEAS.md section 11.5)", () => {
  it("keeps pending Ideas notices when the step runs again, and gives a room from before the step its table", async () => {
    const r = await room();
    await turnOn(r);
    await sent(r);
    const pending = (sql: any) => sql.exec("SELECT count(*) AS n FROM outbox_idea_notice WHERE kind = 'idea_submitted'").one().n as number;
    const before = await inRoom(r.id, (sql) => [schemaVersionOf(sql), pending(sql)]);
    expect(before[1]).toBe(3);
    await inRoom(r.id, (sql) => rewindTo(sql, 95));
    expect((await api(r.owner, "GET", path(r, "/ideas/settings"))).status).toBe(200);
    expect(await inRoom(r.id, (sql) => [schemaVersionOf(sql), pending(sql)])).toEqual(before);
    const fresh = await room();
    await inRoom(fresh.id, (sql) => {
      sql.exec("DROP TABLE outbox_idea_notice");
      rewindTo(sql, 95);
    });
    await turnOn(fresh);
    expect((await submit(fresh, fresh.guest)).status).toBe(200);
    expect(await inRoom(fresh.id, pending)).toBe(3);
  });
});

// Slice I5: an idea's files, through the room's own upload, scan and download path, and the Ideas kinds of a person's
// notifications (IDEAS.md sections 3, 6, 10 and 11.3).
const bytes = new TextEncoder().encode("screenshot bytes\n".repeat(20));
const sha256 = async (data: Uint8Array) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))].map((b) => b.toString(16).padStart(2, "0")).join("");
const startUpload = async (r: Room, who: Who, body: object) =>
  api(who, "POST", path(r, "/uploads"), { name: "stuck-here.png", size: bytes.length, sha256: await sha256(bytes), ...body });
/** One of an idea's files, sent and then made `ready` directly: the scanner isn't what's under test. */
async function ideaFile(r: Room, who: Who, idea: string, state = "ready") {
  const made = await startUpload(r, who, { idea_id: idea });
  expect(made.status, made.text).toBe(200);
  const put = await SELF.fetch(`https://api.internal${made.body.upload_path}`, { method: "PUT", headers: { authorization: `Bearer ${made.body.token}` }, body: bytes as any });
  expect(put.status).toBe(200);
  await put.text();
  await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET state = ? WHERE id = ?", state, made.body.id));
  return made.body.id as string;
}
const fileRead = (r: Room, who: Who, file: string) => api(who, "GET", path(r, `/files/${file}`));
const listedFiles = async (r: Room, who: Who) => ((await api(who, "GET", path(r, "/files"))).body.files as any[]).map((f) => f.id);

describe("an idea's files (slice I5)", () => {
  it("are its sender's to add while new, seen only by the idea's readers until accepted into a task", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    const first = await ideaFile(r, r.guest, idea.id);
    const second = await ideaFile(r, r.guest, idea.id);
    // Only its sender, a person: an agent is person_only, a triager not_allowed, another person idea_not_found.
    expect(refused(await startUpload(r, agents.member, { idea_id: idea.id }))).toEqual([403, "person_only"]);
    expect(refused(await startUpload(r, r.owner, { idea_id: idea.id }))).toEqual([403, "not_allowed"]);
    expect(refused(await startUpload(r, r.guest2, { idea_id: idea.id }))).toEqual([404, "idea_not_found"]);
    expect(refused(await startUpload(r, r.guest, { idea_id: idea.id, task_id: "tsk_x" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await startUpload(r, r.guest, { idea_id: 7 }))).toEqual([400, "invalid_argument"]);
    // The idea's readers see them; nobody else does, a member and an agent who see the whole room included.
    const seen = await read(r, idea.id, r.guest);
    expect(seen.body.attachments.map((f: any) => [f.id, f.name, f.state])).toEqual([[first, "stuck-here.png", "ready"], [second, "stuck-here.png", "ready"]]);
    expect(seen.body.attachments[0].download_path).toBe(`/v1/files/${r.id}/${first}`);
    for (const who of [r.owner, r.admin, r.coordinator]) expect((await fileRead(r, who, first)).status).toBe(200);
    for (const who of [r.member, r.guest2, agents.member, agents.admin, agents.coordinator]) {
      expect(refused(await fileRead(r, who, first)), who.id).toEqual([404, "file_not_found"]);
      expect(await listedFiles(r, who), who.id).toEqual([]);
    }
    // Not an input asset: the triager's file list leaves it out, and linkFile can't make it one.
    expect(await listedFiles(r, r.owner)).toEqual([]);
    const other = await api(r.owner, "POST", path(r, "/tasks"), { title: "Other", instructions: "x" });
    expect(refused(await api(r.owner, "POST", path(r, `/files/${first}/links`), { task_id: other.body.id }))).toEqual([404, "file_not_found"]);
    // Three at most.
    await ideaFile(r, r.guest, idea.id);
    expect(refused(await startUpload(r, r.guest, { idea_id: idea.id }))).toEqual([409, "limit_exceeded"]);
    // Accepting links only the ticked file to the new task: now whoever sees that task sees it, and the other stays the idea's.
    const accepted = await act(r, idea.id, "accept", { version: seen.body.version, title: "Search orders", instructions: "Add a search box", attachments: [first] });
    expect(accepted.status, accepted.text).toBe(200);
    const task = accepted.body.task.id;
    expect(await all(r.id, "SELECT object_id FROM asset_link WHERE task_id = ?", task)).toEqual([{ object_id: first }]);
    for (const who of [r.member, agents.member]) {
      expect((await fileRead(r, who, first)).body.linked_tasks, who.id).toEqual([task]);
      expect(refused(await fileRead(r, who, second)), who.id).toEqual([404, "file_not_found"]);
      expect(await listedFiles(r, who), who.id).toEqual([first]);
    }
    // Once triaged, no more files.
    expect(refused(await startUpload(r, r.guest, { idea_id: idea.id }))).toEqual([409, "already_triaged"]);
  });

  it("refuses a tick that isn't the idea's file or isn't available, and makes nothing", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    const other = await sent(r, r.guest2);
    const theirs = await ideaFile(r, r.guest2, other.id);
    const uploading = (await startUpload(r, r.guest, { idea_id: idea.id })).body.id;
    const blocked = await ideaFile(r, r.guest, idea.id, "blocked");
    const fields = { version: 1, title: "Search orders", instructions: "Add a search box" };
    expect(refused(await act(r, idea.id, "accept", { ...fields, attachments: [theirs] }))).toEqual([404, "file_not_found"]);
    expect(refused(await act(r, idea.id, "accept", { ...fields, attachments: [uploading] }))).toEqual([409, "file_not_available"]);
    expect(refused(await act(r, idea.id, "accept", { ...fields, attachments: [blocked] }))).toEqual([409, "file_not_available"]);
    expect(refused(await act(r, idea.id, "accept", { ...fields, attachments: [blocked, blocked] }))).toEqual([400, "invalid_argument"]);
    expect(refused(await act(r, idea.id, "accept", { ...fields, attachments: "x" }))).toEqual([400, "invalid_argument"]);
    expect((await read(r, idea.id)).body.status).toBe("new");
    expect(await all(r.id, "SELECT id FROM task")).toEqual([]);
  });

  it("are taken off by their sender while new, and go with the idea's erasure, names scrubbed from kept answers", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    const kept = await startUpload(r, r.guest, { idea_id: idea.id });
    expect(kept.status).toBe(200);
    const first = await ideaFile(r, r.guest, idea.id);
    const second = await ideaFile(r, r.guest, idea.id);
    expect(refused(await api(r.owner, "DELETE", path(r, `/ideas/${idea.id}/attachments/${first}`)))).toEqual([403, "not_allowed"]);
    expect(refused(await api(agents.member, "DELETE", path(r, `/ideas/${idea.id}/attachments/${first}`)))).toEqual([403, "person_only"]);
    const other = await sent(r, r.guest2);
    expect(refused(await api(r.guest2, "DELETE", path(r, `/ideas/${other.id}/attachments/${first}`)))).toEqual([404, "file_not_found"]);
    const off = await api(r.guest, "DELETE", path(r, `/ideas/${idea.id}/attachments/${first}`));
    expect(off.status, off.text).toBe(200);
    expect(off.body.attachments.map((f: any) => f.id).sort()).toEqual([kept.body.id, second].sort());
    expect(await all(r.id, "SELECT state, name FROM stored_object WHERE id = ?", first)).toEqual([{ state: "removed", name: "" }]);
    // Taken off, it frees its place among the three.
    await ideaFile(r, r.guest, idea.id);
    // Erasure takes every file, and scrubs their names from what a replay would answer.
    const erased = await act(r, idea.id, "erase", { version: (await read(r, idea.id, r.guest)).body.version }, r.guest);
    expect(erased.status, erased.text).toBe(200);
    expect(erased.body.attachments).toEqual([]);
    expect(await all(r.id, "SELECT count(*) AS n FROM stored_object o JOIN idea_attachment a ON a.asset_id = o.id WHERE a.idea_id = ? AND (o.state <> 'removed' OR o.name <> '')", idea.id)).toEqual([{ n: 0 }]);
    const answers = await all(r.id, "SELECT response_json FROM idempotency");
    expect(answers.map((a: any) => a.response_json).join("")).not.toContain("stuck-here.png");
    // An erased idea's files stay known as the idea's, so none of them turns into an input asset.
    expect(await listedFiles(r, r.owner)).toEqual([]);
  });
});

describe("an idea's files whose upload never finished, and kept answers (review of PR 948)", () => {
  const keptAbout = (r: Room, id: string) => all(r.id, "SELECT response_json FROM idempotency WHERE json_extract(response_json, '$.id') = ?", id);

  it("lets the sender erase an idea whose upload was dropped as abandoned, leaving no name anywhere", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    const ready = await ideaFile(r, r.guest, idea.id);
    const open = await startUpload(r, r.guest, { idea_id: idea.id });
    expect(open.status, open.text).toBe(200);
    // An hour past its grant and more: the room's sweep drops the row, and the idea no longer names it.
    await inRoom(r.id, (sql) => sql.exec("UPDATE stored_object SET upload_expires_at = ? WHERE id = ?", Date.now() - 2 * 60 * 60 * 1000, open.body.id));
    await alarmPass(stub(r.id));
    expect(await all(r.id, "SELECT id FROM stored_object WHERE id = ?", open.body.id)).toEqual([]);
    expect(await all(r.id, "SELECT asset_id FROM idea_attachment WHERE idea_id = ?", idea.id)).toEqual([{ asset_id: ready }]);
    // A row left from before this fix, with no file under it, doesn't stop the erasure either.
    const orphan = await startUpload(r, r.guest, { idea_id: idea.id });
    await inRoom(r.id, (sql) => sql.exec("DELETE FROM stored_object WHERE id = ?", orphan.body.id));
    const erased = await act(r, idea.id, "erase", { version: 1 }, r.guest);
    expect(erased.status, erased.text).toBe(200);
    expect(erased.body.attachments).toEqual([]);
    expect(await all(r.id, "SELECT asset_id FROM idea_attachment WHERE idea_id = ?", idea.id)).toEqual([{ asset_id: ready }]);
    const kept = (await all(r.id, "SELECT response_json FROM idempotency")).map((a: any) => a.response_json).join("");
    expect(kept).not.toContain("stuck-here.png");
    expect(await all(r.id, "SELECT count(*) AS n FROM stored_object WHERE name = 'stuck-here.png'")).toEqual([{ n: 0 }]);
  });

  it("takes a removed file out of every kept answer about its idea", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    const first = await ideaFile(r, r.guest, idea.id);
    const second = await ideaFile(r, r.guest, idea.id);
    const edited = await act(r, idea.id, "update", { version: 1, title: "Search orders by customer name" }, r.guest);
    expect(edited.body.attachments.map((f: any) => f.id)).toEqual([first, second]);
    const off = await api(r.guest, "DELETE", path(r, `/ideas/${idea.id}/attachments/${first}`));
    expect(off.status, off.text).toBe(200);
    const answers = (await keptAbout(r, idea.id)).map((a: any) => JSON.parse(a.response_json));
    expect(answers.length).toBeGreaterThan(1);
    for (const answer of answers) {
      expect((answer.attachments as any[]).map((f) => f.id)).not.toContain(first);
    }
    expect(answers.some((answer) => (answer.attachments as any[]).some((f) => f.id === second))).toBe(true);
    expect((await keptAbout(r, first)).map((a: any) => JSON.parse(a.response_json).name)).toEqual([""]);
  });
});

describe("Ideas notifications (slice I5, IDEAS.md section 11.3)", () => {
  const notices = async (r: Room, who: Who) => {
    const answer = await api(who, "GET", "/v1/notifications");
    expect(answer.status, answer.text).toBe(200);
    return (answer.body.items as any[]).filter((i) => i.workspace_id === r.id).map((i) => [i.kind, i.idea_id, i.task_id]);
  };
  it("tells triagers of a new idea and its sender what became of it, IDs only, rechecked at read", async () => {
    const r = await room();
    await turnOn(r);
    const idea = await sent(r);
    await alarmPass(stub(r.id));
    for (const who of [r.owner, r.admin, r.coordinator]) expect(await notices(r, who), who.id).toEqual([["idea_submitted", idea.id, null]]);
    for (const who of [r.member, r.guest, r.guest2]) expect(await notices(r, who), who.id).toEqual([]);
    expect(await all(r.id, "SELECT count(*) AS n FROM outbox_idea_notice")).toEqual([{ n: 0 }]);
    const rejected = await act(r, idea.id, "reject", { version: 1, reason: "Not now" });
    expect(rejected.status, rejected.text).toBe(200);
    const reopened = await act(r, idea.id, "reopen", { version: 2 }, r.admin);
    expect(reopened.status, reopened.text).toBe(200);
    const accepted = await act(r, idea.id, "accept", { version: 3, title: "Search", instructions: "Add it" }, r.coordinator);
    expect(accepted.status, accepted.text).toBe(200);
    await alarmPass(stub(r.id));
    expect(await notices(r, r.guest)).toEqual([["idea_accepted", idea.id, null], ["idea_reopened", idea.id, null], ["idea_rejected", idea.id, null]]);
    // No item names a title or reason, and no agent has a notification store.
    expect(JSON.stringify((await api(r.guest, "GET", "/v1/notifications")).body)).not.toContain("Not now");
    expect((await api(agents.coordinator, "GET", "/v1/notifications")).code).toBe("not_allowed");
    // Rechecked at read: a Coordinator made a plain member no longer sees the new-idea item.
    await inRoom(r.id, (sql) => sql.exec("UPDATE access_grant SET tasks = 'all_create' WHERE principal_id = ?", r.coordinator.id));
    expect(await notices(r, r.coordinator)).toEqual([]);
    expect(await notices(r, r.owner)).toEqual([["idea_submitted", idea.id, null]]);
  });

  it("brings an older notification store to the new shape, keeping its items, their order and marks", async () => {
    const who: Who = { id: "per_idea_old_store", org: "org_idea_old" };
    const principal = BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(who.id));
    await runInDurableObject(principal, (_: any, state: any) => {
      state.storage.sql.exec(`CREATE TABLE notice (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
        workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval')), task_id TEXT,
        release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER)`);
      state.storage.sql.exec("INSERT INTO notice (seq, id, event_id, workspace_id, kind, task_id, actor_id, created_at, read_at) VALUES (41, 'ntf_old', 'evt_old', 'ws_old', 'mention', 'tsk_old', 'per_x', ?, ?)", Date.now(), Date.now());
    });
    const res = await principal.fetch("https://principal/internal/deliver", { method: "POST", body: JSON.stringify({ event_id: "evt_idea_new", event_seq: 1, workspace_id: "ws_old", type: "idea.submitted", actor_id: "per_x", task_id: null, subject_id: "idea_0123", created_at: Date.now(), notice: "idea_submitted" }) });
    expect(res.status).toBe(200);
    await res.text();
    const rows = await runInDurableObject(principal, (_: any, state: any) => state.storage.sql.exec("SELECT seq, id, kind, task_id, idea_id, read_at IS NOT NULL AS read FROM notice ORDER BY seq").toArray());
    expect(rows).toEqual([
      { seq: 41, id: "ntf_old", kind: "mention", task_id: "tsk_old", idea_id: null, read: 1 },
      { seq: 42, id: expect.any(String), kind: "idea_submitted", task_id: null, idea_id: "idea_0123", read: 0 },
    ]);
  });
});

describe("accepting into a new task in a room that requires a deliverable (issue 977)", () => {
  it("passes the triager's deliverable to createTask's path, which refuses the accept without one and makes nothing", async () => {
    const r = await room();
    await turnOn(r);
    const required = await api(r.owner, "PUT", path(r, "/deliverables/settings"), { policy_version: await policyVersion(r), enabled: true });
    expect(required.status, required.text).toBe(200);
    const idea = await sent(r);
    const without = await act(r, idea.id, "accept", { version: 1, title: "Customer search", instructions: "Add a search box." });
    expect([without.status, without.code, without.body?.error?.details?.rule], without.text).toEqual([400, "invalid_argument", "deliverable_required"]);
    expect((await read(r, idea.id)).body.status).toBe("new");
    expect(await all(r.id, "SELECT id FROM task")).toEqual([]);
    // With task_id, the new task's fields, the deliverable included, are refused.
    const mixed = await act(r, idea.id, "accept", { version: 1, task_id: "tsk_x", deliverable_types: ["note"] });
    expect(mixed.code).toBe("invalid_argument");
    const accepted = await act(r, idea.id, "accept", { version: 1, title: "Customer search", instructions: "Add a search box.", deliverable_types: ["pull_request"], deliverable_text: "A pull request with the box." });
    expect(accepted.status, accepted.text).toBe(200);
    const task = (await all(r.id, "SELECT id FROM task"))[0].id;
    const made = await api(r.owner, "GET", path(r, `/tasks/${task}`));
    expect([made.body.task.deliverable_types, made.body.task.deliverable_text]).toEqual([["pull_request"], "A pull request with the box."]);
  });
});
