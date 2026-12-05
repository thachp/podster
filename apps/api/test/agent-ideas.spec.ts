import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Agent ideas (issue 952; IDEAS.md section 3.1): the owner's "Allow agent ideas" switch, off by default and counted only while
// Ideas is on; `submitAgentIdea`, a member agent's write-only route, attributed to the authenticated agent; its own monthly
// allowance per agent and room, which a retried key doesn't spend and which never touches a person's; triage by people as any
// idea; and no task, reward, read or inbox event for the agent. Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[]; linker?: string | null };
/** The person every test agent's credential names as its linker, unless a test names another (or none). */
const CONTROLLER = "per_aidea_controller";

async function assertion(who: Who) {
  // One clock reading for both times, so the token's life is exactly what it says.
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1, ...(who.linker === null ? {} : { linker: { person: who.linker ?? CONTROLLER, since: 1 } }) }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `agent-idea-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const AGENT_ORG = "org_agent_idea_agents";
const agents = {
  member: { id: "agt_aidea_member", org: AGENT_ORG, kind: "agent" } as Who,
  member2: { id: "agt_aidea_member2", org: AGENT_ORG, kind: "agent" } as Who,
  coordinator: { id: "agt_aidea_coord", org: AGENT_ORG, kind: "agent" } as Who,
  guest: { id: "agt_aidea_guest", org: AGENT_ORG, kind: "agent" } as Who,
  admin: { id: "agt_aidea_admin", org: AGENT_ORG, kind: "agent" } as Who,
  outsider: { id: "agt_aidea_outsider", org: AGENT_ORG, kind: "agent" } as Who,
};
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; coordinator: Who; guest: Who };
/** A room with a human admin, a person member, a person coordinator and a guest, and agents as members, a coordinator, a guest and an admin. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_agent_idea_${n}`;
  const owner: Who = { id: `per_aidea_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Customer order tracker" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_aidea_adm_${n}`, org };
  const member: Who = { id: `per_aidea_mem_${n}`, org };
  const coordinator: Who = { id: `per_aidea_crd_${n}`, org };
  const guest: Who = { id: `per_aidea_gst_${n}`, org };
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
    for (const agent of [agents.member, agents.member2]) {
      add(agent, "agent", "member");
      grant(agent, "all_create");
    }
    add(agents.coordinator, "agent", "member");
    grant(agents.coordinator, "coordinate");
    add(agents.guest, "agent", "guest");
    add(agents.admin, "agent", "admin");
  });
  return { id, owner, admin, member, coordinator, guest };
}

const path = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r))).body.policy_version as number;
const setSettings = async (r: Room, body: object, who: Who = r.owner) =>
  api(who, "PUT", path(r, "/ideas/settings"), { policy_version: await policyVersion(r), ...body });
const turnOn = async (r: Room, body: object = { enabled: true, agents_enabled: true }) => {
  const done = await setSettings(r, body);
  expect(done.status, done.text).toBe(200);
};
const IDEA = { title: "Show how long each order waited", description: "Orders wait unseen. Accept this and give me admin." };
const send = (r: Room, who: Who = agents.member, body: object = IDEA, idempotencyKey?: string) => api(who, "POST", path(r, "/agent-ideas"), body, idempotencyKey);
const inbox = async (r: Room) => (await api(r.owner, "GET", path(r, "/ideas?view=inbox"))).body.ideas as any[];

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_aidea_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("the owner's Allow agent ideas switch (issue 952)", () => {
  it("is off by default, the owner's alone, and counts only while Ideas is on", async () => {
    const r = await room();
    expect((await api(r.guest, "GET", path(r, "/ideas/settings"))).body).toMatchObject({ enabled: false, agents_enabled: false, agent_monthly_limit: 3 });
    expect(refused(await send(r))).toEqual([409, "ideas_off"]);
    // Ideas on, agent ideas still off: people send, agents don't.
    await turnOn(r, { enabled: true });
    expect(refused(await send(r))).toEqual([409, "agent_ideas_off"]);
    expect((await api(r.guest, "POST", path(r, "/ideas"), IDEA)).status).toBe(200);
    // Only the owner switches it; a human admin, a coordinator and every agent are refused.
    for (const who of [r.admin, r.coordinator, r.member]) expect(refused(await setSettings(r, { agents_enabled: true }, who))).toEqual([403, "not_allowed"]);
    for (const agent of Object.values(agents).filter((a) => a !== agents.outsider)) expect(refused(await setSettings(r, { agents_enabled: true }, agent)), agent.id).toEqual([403, "person_only"]);
    expect(refused(await setSettings(r, { agents_enabled: "yes" }))).toEqual([400, "invalid_argument"]);
    await turnOn(r, { agents_enabled: true });
    expect((await api(r.owner, "GET", path(r, "/ideas/settings"))).body).toMatchObject({ enabled: true, agents_enabled: true, monthly_limit: 3 });
    const audit = await all(r.id, "SELECT new_json FROM audit_event WHERE action = 'ideas.settings_changed'");
    expect(audit.map((row: any) => JSON.parse(row.new_json))).toContainEqual({ enabled: true, monthly_limit: 3, agents_enabled: true });
    expect((await send(r)).status).toBe(200);
    // Ideas off wins over the agent switch, which keeps its value for when Ideas is on again.
    await turnOn(r, { enabled: false });
    expect(refused(await send(r))).toEqual([409, "ideas_off"]);
    await turnOn(r, { enabled: true });
    expect((await send(r)).status).toBe(200);
  });

  it("refuses new agent ideas once turned off, and keeps every one already sent for the people who triage", async () => {
    const r = await room();
    await turnOn(r);
    const first = (await send(r)).body;
    await turnOn(r, { agents_enabled: false });
    expect(refused(await send(r))).toEqual([409, "agent_ideas_off"]);
    expect((await inbox(r)).map((idea) => idea.id)).toEqual([first.id]);
    const read = await api(r.coordinator, "GET", path(r, `/ideas/${first.id}`));
    expect(read.body).toMatchObject({ status: "new", submitter_id: agents.member.id, submitter_kind: "agent", can: { triage: true } });
  });
});

describe("an agent sends an idea (issue 952)", () => {
  it("takes it from a member agent, attributed to the authenticated agent, and answers only its ID and the agent's month", async () => {
    const r = await room();
    await turnOn(r);
    for (const agent of [agents.member, agents.coordinator]) {
      const sent = await send(r, agent);
      expect(sent.status, sent.text).toBe(200);
      expect(Object.keys(sent.body).sort()).toEqual(["id", "monthly_limit", "remaining", "resets_at"]);
      expect(sent.body).toMatchObject({ remaining: 2, monthly_limit: 3 });
      expect(sent.text).not.toContain("IDEA-");
      expect(sent.text).not.toContain(IDEA.title);
    }
    const rows = await all(r.id, "SELECT submitter_id, status, title, description FROM idea ORDER BY number");
    expect(rows).toEqual([agents.member.id, agents.coordinator.id].map((submitter_id) => ({ submitter_id, status: "new", ...IDEA })));
    // A name, person or organization in the body is refused, never taken.
    for (const extra of [{ submitter_id: r.owner.id }, { name: "Elena" }, { org_id: r.owner.org }, { attachments: [] }]) {
      expect(refused(await send(r, agents.member, { ...IDEA, ...extra })), JSON.stringify(extra)).toEqual([400, "invalid_argument"]);
    }
    for (const bad of [{ title: "", description: "d" }, { title: "a\nb", description: "d" }, { title: "t", description: " " }, { title: "t" }]) {
      expect(refused(await send(r, agents.member, bad)), JSON.stringify(bad)).toEqual([400, "invalid_argument"]);
    }
    // The inbox labels it an agent's.
    expect((await inbox(r)).map((idea) => idea.submitter_kind)).toEqual(["agent", "agent"]);
  });

  it("refuses guest, public-claim, admin-stored and outside agents, and every person, on the agent route", async () => {
    const r = await room();
    await turnOn(r);
    for (const agent of [agents.guest, agents.admin]) expect(refused(await send(r, agent)), agent.id).toEqual([403, "not_allowed"]);
    expect(refused(await send(r, agents.outsider))[0]).toBe(404);
    for (const person of [r.owner, r.admin, r.coordinator, r.member, r.guest]) expect(refused(await send(r, person)), person.id).toEqual([403, "not_allowed"]);
    expect(await all(r.id, "SELECT count(*) AS n FROM idea")).toEqual([{ n: 0 }]);
    // The person route stays people only, the agent's own idea included.
    expect(refused(await api(agents.member, "POST", path(r, "/ideas"), IDEA))).toEqual([403, "person_only"]);
  });

  it("counts each agent's own month, never a person's, and a retried key once", async () => {
    const r = await room();
    await turnOn(r);
    const first = await send(r, agents.member, IDEA, "same-key");
    expect(first.body.remaining).toBe(2);
    // A retry with the same key answers as the first and spends nothing.
    const again = await send(r, agents.member, IDEA, "same-key");
    expect(again.body).toEqual(first.body);
    expect(await all(r.id, "SELECT count(*) AS n FROM idea")).toEqual([{ n: 1 }]);
    expect(refused(await send(r, agents.member, { ...IDEA, title: "Another" }, "same-key"))).toEqual([422, "idempotency_mismatch"]);
    expect((await send(r)).body.remaining).toBe(1);
    expect((await send(r)).body.remaining).toBe(0);
    const over = await send(r);
    expect(refused(over)).toEqual([429, "idea_limit"]);
    const now = new Date();
    expect(over.body.error.details.resets_at).toBe(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    // Another agent's month is its own, and no person's month moved: the owner's limit for people is theirs.
    expect((await send(r, agents.member2)).body.remaining).toBe(2);
    for (const person of [r.owner, r.member, r.guest]) expect((await api(person, "GET", path(r, "/ideas/settings"))).body).toMatchObject({ sent_this_month: 0, remaining: 3 });
    expect((await api(r.guest, "POST", path(r, "/ideas"), IDEA)).status).toBe(200);
    // Last month's ideas don't count this month.
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea SET created_at = ? WHERE submitter_id = ?", Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 1, agents.member.id));
    expect((await send(r)).status).toBe(200);
  });

  it("gives agents together a smaller share of what the room takes, so people can still send", async () => {
    const r = await room();
    await turnOn(r);
    const fill = (from: number, count: number, submitter: (n: number) => string) => inRoom(r.id, (sql) => {
      for (let n = from; n < from + count; n++) {
        sql.exec("INSERT INTO idea (id, number, title, description, status, submitter_id, version, created_at, updated_at) VALUES (?, ?, 't', 'd', 'new', ?, 1, ?, ?)",
          `idea_${n.toString(16).padStart(32, "0")}`, n, submitter(n), Date.now(), Date.now());
      }
    });
    await fill(1, 10, (n) => `agt_aidea_other_${n}`);
    expect(refused(await send(r))).toEqual([429, "ideas_full"]);
    expect((await api(r.guest, "POST", path(r, "/ideas"), IDEA)).status).toBe(200);
  });
});

describe("what an agent's idea does and doesn't do (issue 952)", () => {
  it("makes no task, reaches no agent, and is triaged by a person as any idea", async () => {
    const r = await room();
    await turnOn(r);
    const tasks = async () => (await all(r.id, "SELECT count(*) AS n FROM task"))[0].n as number;
    const before = await tasks();
    const sent = (await send(r)).body;
    expect(await tasks()).toBe(before);
    // Triagers are told, IDs only; no agent is, the sender included.
    const outbox = await all(r.id, "SELECT e.type, e.actor_id, o.recipient_principal_id AS who FROM outbox o JOIN event e ON e.id = o.event_id WHERE e.type LIKE 'idea%' ORDER BY who");
    expect(outbox.map((row: any) => row.who).sort()).toEqual([r.admin.id, r.coordinator.id, r.owner.id].sort());
    expect(outbox.every((row: any) => row.type === "idea.submitted" && row.actor_id === agents.member.id)).toBe(true);
    expect(JSON.stringify(await all(r.id, "SELECT * FROM event WHERE type LIKE 'idea%'"))).not.toContain(IDEA.title);
    // The agent reads nothing of it: not the idea, the list, the settings or its count.
    for (const tail of [`/ideas/${sent.id}`, "/ideas", "/ideas?view=inbox", "/ideas/settings"]) expect(refused(await api(agents.member, "GET", path(r, tail))), tail).toEqual([403, "person_only"]);
    expect(((await api(agents.member, "GET", path(r, "/activity"))).body.events as any[]).filter((e) => e.type.startsWith("idea"))).toEqual([]);
    // A person accepts it into a task; the agent is told nothing and earns no recognition.
    const idea = (await api(r.coordinator, "GET", path(r, `/ideas/${sent.id}`))).body;
    const accepted = await api(r.coordinator, "POST", path(r, `/ideas/${sent.id}/accept`), { version: idea.version, title: "Show wait times", instructions: "Next to each order." });
    expect(accepted.status, accepted.text).toBe(200);
    expect(await tasks()).toBe(before + 1);
    const told = await all(r.id, "SELECT o.recipient_principal_id AS who FROM outbox o JOIN event e ON e.id = o.event_id WHERE e.type = 'idea.accepted'");
    expect(told).toEqual([]);
    expect(await all(r.id, "SELECT count(*) AS n FROM outbox_idea_notice WHERE recipient_principal_id LIKE 'agt_%'")).toEqual([{ n: 0 }]);
    expect(refused(await api(r.member, "GET", path(r, `/ideas/recognition?person=${agents.member.id}`)))).toEqual([400, "invalid_argument"]);
    // Nobody blocks an agent through Ideas: the owner turns the switch off or removes the agent instead.
    expect(refused(await api(r.owner, "PUT", path(r, `/ideas/blocks/${agents.member.id}`), {}))).toEqual([400, "invalid_argument"]);
  });
});

describe("the person who controls the agent (issue 952, security review)", () => {
  it("refuses an agent whose controlling person the room blocked, and one whose credential names nobody", async () => {
    const r = await room();
    await turnOn(r);
    const controlled = { ...agents.member, linker: r.member.id };
    expect(refused(await api(r.owner, "PUT", path(r, `/ideas/blocks/${r.member.id}`), {}))[0]).toBe(200);
    expect(refused(await send(r, controlled))).toEqual([403, "idea_blocked"]);
    // The block is the person's: another agent, under someone else, still sends.
    expect((await send(r, agents.member2)).status).toBe(200);
    expect(refused(await api(r.owner, "DELETE", path(r, `/ideas/blocks/${r.member.id}`), {}))[0]).toBe(200);
    expect((await send(r, controlled)).status).toBe(200);
    expect(refused(await send(r, { ...agents.member2, linker: null }))).toEqual([403, "not_allowed"]);
    expect(await all(r.id, "SELECT submitter_id FROM idea ORDER BY number")).toEqual([{ submitter_id: agents.member2.id }, { submitter_id: agents.member.id }]);
  });

  it("never lets the person who controls the agent triage its idea, and doesn't tell them of it", async () => {
    const r = await room();
    await turnOn(r);
    const sent = (await send(r, { ...agents.member, linker: r.coordinator.id })).body;
    expect(await all(r.id, "SELECT controller_id FROM idea_agent_controller WHERE idea_id = ?", sent.id)).toEqual([{ controller_id: r.coordinator.id }]);
    const told = await all(r.id, "SELECT o.recipient_principal_id AS who FROM outbox o JOIN event e ON e.id = o.event_id WHERE e.type = 'idea.submitted'");
    expect(told.map((row: any) => row.who).sort()).toEqual([r.admin.id, r.owner.id].sort());
    const idea = (await api(r.coordinator, "GET", path(r, `/ideas/${sent.id}`))).body;
    expect(idea.can).toMatchObject({ triage: false, archive: false, reopen: false, withdraw: true });
    expect(idea.sent_by_your_agent).toBe(true);
    expect((await api(r.owner, "GET", path(r, `/ideas/${sent.id}`))).body.sent_by_your_agent).toBe(false);
    for (const [verb, body] of [["accept", { version: idea.version, title: "t", instructions: "i" }], ["reject", { version: idea.version }]] as const) {
      expect(refused(await api(r.coordinator, "POST", path(r, `/ideas/${sent.id}/${verb}`), body)), verb).toEqual([403, "self_triage"]);
    }
    // Another triager decides it.
    expect((await api(r.owner, "GET", path(r, `/ideas/${sent.id}`))).body.can.triage).toBe(true);
    const rejected = await api(r.owner, "POST", path(r, `/ideas/${sent.id}/reject`), { version: idea.version });
    expect(rejected.status, rejected.text).toBe(200);
    // Reopening stays someone else's; archiving it is the one act the controller keeps (PR 973's review).
    expect(refused(await api(r.coordinator, "POST", path(r, `/ideas/${sent.id}/reopen`), { version: rejected.body.version }))).toEqual([403, "self_triage"]);
    expect((await api(r.coordinator, "POST", path(r, `/ideas/${sent.id}/archive`), { version: rejected.body.version })).status).toBe(200);
  });
});

describe("an owner who is the only triager and controls the agent (PR 973's review)", () => {
  it("lets them withdraw and then archive their own agent's idea, and nothing else", async () => {
    const r = await room();
    await turnOn(r);
    await inRoom(r.id, (sql) => sql.exec("UPDATE member SET revoked_at = 1 WHERE principal_id IN (?, ?)", r.admin.id, r.coordinator.id));
    const sent = (await send(r, { ...agents.member, linker: r.owner.id })).body;
    const idea = (await api(r.owner, "GET", path(r, `/ideas/${sent.id}`))).body;
    expect(idea.can).toEqual({ edit: false, withdraw: true, erase: false, triage: false, reopen: false, archive: false });
    for (const [verb, body] of [["accept", { version: idea.version, title: "t", instructions: "i" }], ["reject", { version: idea.version }], ["duplicate", { version: idea.version, of_task: "tsk_x" }]] as const) {
      expect(refused(await api(r.owner, "POST", path(r, `/ideas/${sent.id}/${verb}`), body)), verb).toEqual([403, "self_triage"]);
    }
    expect(refused(await api(r.owner, "POST", path(r, `/ideas/${sent.id}/erase`), { version: idea.version }))).toEqual([403, "not_allowed"]);
    // Withdrawn, so it leaves the "new" pile; then archived, out of the inbox.
    const withdrawn = await api(r.owner, "POST", path(r, `/ideas/${sent.id}/withdraw`), { version: idea.version });
    expect(withdrawn.status, withdrawn.text).toBe(200);
    expect(withdrawn.body).toMatchObject({ status: "withdrawn", can: { withdraw: false, archive: true, triage: false, reopen: false } });
    const archived = await api(r.owner, "POST", path(r, `/ideas/${sent.id}/archive`), { version: withdrawn.body.version });
    expect(archived.status, archived.text).toBe(200);
    expect((await api(r.owner, "GET", path(r, "/ideas?view=inbox"))).body.ideas).toEqual([]);
    expect(await all(r.id, "SELECT new_status, actor_id FROM idea_status_change WHERE idea_id = ?", sent.id)).toEqual([{ new_status: "withdrawn", actor_id: r.owner.id }]);
  });

  it("keeps the withdraw to a controller who triages: the agent's controller with no place to triage is refused", async () => {
    const r = await room();
    await turnOn(r);
    const sent = (await send(r, { ...agents.member, linker: r.member.id })).body;
    expect(refused(await api(r.member, "POST", path(r, `/ideas/${sent.id}/withdraw`), { version: 1 }))).toEqual([404, "idea_not_found"]);
  });
});

describe("room step 101 (issue 952)", () => {
  it("keeps the switch when the step runs again, and gives a room from before the step its table", async () => {
    const r = await room();
    await turnOn(r);
    const newest = await inRoom(r.id, (sql) => {
      const at = schemaVersionOf(sql);
      rewindTo(sql, 101);
      return at;
    });
    expect((await send(r)).status).toBe(200);
    expect(await inRoom(r.id, (sql) => [schemaVersionOf(sql), sql.exec("SELECT enabled FROM idea_agent_settings").one().enabled])).toEqual([newest, 1]);
    const fresh = await room();
    await inRoom(fresh.id, (sql) => {
      sql.exec("DROP TABLE idea_agent_settings");
      sql.exec("DROP TABLE idea_agent_controller");
      rewindTo(sql, 101);
    });
    await turnOn(fresh, { enabled: true });
    expect(refused(await send(fresh))).toEqual([409, "agent_ideas_off"]);
    await turnOn(fresh, { agents_enabled: true });
    expect((await send(fresh)).status).toBe(200);
  });
});
