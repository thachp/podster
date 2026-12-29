import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";

// A task's Deliverable and the room's "Require a deliverable on new tasks" (docs/spec/DELIVERABLES.md, issue 977; slice V3,
// the architect's ruling 81): create and update through core, every task read, the refusals, a corrupt row failing
// closed, the switch and who may flip it, a new room's default, provenance and the switch's event. Nothing here has run
// against staging.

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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `dlv-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, details: parsed?.error?.details, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray() as any[]);

const AGENT_ORG = "org_dlv_agents";
const agents = {
  member: { id: "agt_dlv_member", org: AGENT_ORG, kind: "agent" } as Who,
  coordinator: { id: "agt_dlv_coord", org: AGENT_ORG, kind: "agent" } as Who,
};
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; admin: Who; member: Who; coordinator: Who };
/** A room with a human admin, a person member, a person Coordinator, a member agent and a Coordinator agent. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_dlv_${n}`;
  const owner: Who = { id: `per_dlv_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Deliverables" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_dlv_adm_${n}`, org };
  const member: Who = { id: `per_dlv_mem_${n}`, org };
  const coordinator: Who = { id: `per_dlv_crd_${n}`, org };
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
    add(agents.member, "agent", "member");
    grant(agents.member, "all_create");
    add(agents.coordinator, "agent", "member");
    grant(agents.coordinator, "coordinate");
  });
  return { id, owner, admin, member, coordinator };
}

const path = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r))).body.policy_version as number;
const settings = (r: Room, who: Who = r.owner) => api(who, "GET", path(r, "/deliverables/settings"));
const flip = async (r: Room, enabled: boolean, who: Who = r.owner) =>
  api(who, "PUT", path(r, "/deliverables/settings"), { policy_version: await policyVersion(r), enabled });
const require_ = async (r: Room) => {
  const on = await flip(r, true);
  expect(on.status, on.text).toBe(200);
};
const create = (r: Room, extra: object = {}, who: Who = r.owner) =>
  api(who, "POST", path(r, "/tasks"), { title: "Plan the order search", instructions: "Write it up.", ...extra });
const made_ = async (r: Room, extra: object = {}, who: Who = r.owner) => {
  const done = await create(r, extra, who);
  expect(done.status, done.text).toBe(200);
  return done.body as { id: string; version: number; status: string; deliverable_types: string[]; deliverable_text: string | null };
};
const read = async (r: Room, task: string, who: Who = r.owner) => (await api(who, "GET", path(r, `/tasks/${task}`))).body;
const update = (r: Room, task: string, body: object, who: Who = r.owner) => api(who, "POST", path(r, `/tasks/${task}/update`), body);
const refusal = (res: { status: number; code?: string; details?: any }) => [res.status, res.code, res.details?.field, res.details?.rule];
const events = (r: Room, type: string) => all(r.id, "SELECT * FROM event WHERE type = ? ORDER BY seq", type);

/** New rooms start requiring a deliverable while `run` runs, as `NEW_ROOMS_REQUIRE_DELIVERABLES=true` would have them. */
async function newRoomsRequire<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_new_rooms_require_deliverables (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_new_rooms_require_deliverables").run(); }
}

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_dlv_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("the room's switch", () => {
  it("is the owner's and human admins' as people; members, Coordinators and agents can't flip it", async () => {
    const r = await room();
    // Off where the deployment doesn't start new rooms on, as in a room made before deliverables.
    expect((await settings(r, r.member)).body).toEqual({ enabled: false, can: { change: false } });
    expect((await settings(r, r.coordinator)).body).toEqual({ enabled: false, can: { change: false } });
    const owner = await settings(r);
    expect(owner.body).toMatchObject({ enabled: false, can: { change: true } });
    expect(typeof owner.body.policy_version).toBe("number");
    for (const agent of Object.values(agents)) {
      expect((await settings(r, agent)).code).toBe("person_only");
      expect(refusal(await flip(r, true, agent))).toEqual([403, "person_only", undefined, undefined]);
    }
    expect(refusal(await flip(r, true, r.member))).toEqual([403, "not_allowed", undefined, undefined]);
    expect(refusal(await flip(r, true, r.coordinator))).toEqual([403, "not_allowed", undefined, undefined]);
    // Someone outside the room learns nothing.
    expect((await settings(r, { id: "per_dlv_outsider", org: "org_dlv_outside" })).status).toBe(404);
    expect(await events(r, "deliverables.settings_changed")).toEqual([]);

    const before = await policyVersion(r);
    const on = await flip(r, true, r.admin);
    expect(on.status, on.text).toBe(200);
    expect(on.body).toMatchObject({ enabled: true, can: { change: true } });
    expect(await policyVersion(r)).toBe(before + 1);
    // Saving what's there changes nothing: no new version and no event.
    expect((await flip(r, true)).status).toBe(200);
    expect(await policyVersion(r)).toBe(before + 1);
    const off = await flip(r, false);
    expect(off.body).toMatchObject({ enabled: false });
    // One ID-only event a change, notifying nobody.
    const recorded = await events(r, "deliverables.settings_changed");
    expect(recorded.map((e) => [e.actor_id, e.task_id, e.reason])).toEqual([[r.admin.id, null, null], [r.owner.id, null, null]]);
    expect(await all(r.id, "SELECT * FROM outbox WHERE event_id IN (SELECT id FROM event WHERE type = 'deliverables.settings_changed')")).toEqual([]);
    expect((await all(r.id, "SELECT required, changed_by FROM deliverable_setting"))).toEqual([{ required: 0, changed_by: r.owner.id }]);
  });

  it("refuses a stale policy version and fields it doesn't take", async () => {
    const r = await room();
    const stale = await api(r.owner, "PUT", path(r, "/deliverables/settings"), { policy_version: (await policyVersion(r)) - 1, enabled: true });
    expect(stale.code).toBe("version_conflict");
    const extra = await api(r.owner, "PUT", path(r, "/deliverables/settings"), { policy_version: await policyVersion(r), enabled: true, default_types: ["note"] });
    expect(extra.code).toBe("invalid_argument");
    expect((await settings(r)).body.enabled).toBe(false);
  });

  it("starts new rooms on for staging alone, to exactly \"true\", and is unset at the top level, which these tests run on", () => {
    // Ruling 81's addendum (2026-12-06): set once Runner's pre-release read a deliverable and the web could write one. This
    // reads the file: a variable set by hand wouldn't show here.
    const wrangler: string = BINDINGS.TEST_WRANGLER;
    const config = JSON.parse(wrangler.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.env.staging.vars.NEW_ROOMS_REQUIRE_DELIVERABLES).toBe("true");
    expect(Object.keys(config.vars ?? {})).not.toContain("NEW_ROOMS_REQUIRE_DELIVERABLES");
    for (const [name, environment] of Object.entries(config.env) as [string, any][]) if (name !== "staging") expect(Object.keys(environment.vars ?? {}), name).not.toContain("NEW_ROOMS_REQUIRE_DELIVERABLES");
    expect(wrangler.match(/"NEW_ROOMS_REQUIRE_DELIVERABLES"\s*:/g)).toHaveLength(1);
    expect(BINDINGS.NEW_ROOMS_REQUIRE_DELIVERABLES).toBeUndefined();
  });
  it("starts a new room on, naming its creator, while the deployment says so, and never touches an existing task", async () => {
    const before = await room();
    const old = await made_(before);
    const r = await newRoomsRequire(room);
    expect((await settings(r)).body).toMatchObject({ enabled: true });
    expect(await all(r.id, "SELECT required, changed_by FROM deliverable_setting")).toEqual([{ required: 1, changed_by: r.owner.id }]);
    // A room made before stays off.
    expect((await settings(before)).body.enabled).toBe(false);
    // Turning a room on leaves its tasks without a deliverable as they were, and they keep working.
    await require_(before);
    const task = await read(before, old.id);
    expect([task.task.deliverable_types, task.task.deliverable_text]).toEqual([[], null]);
    const edited = await update(before, old.id, { version: old.version, title: "Plan the order search, v2" });
    expect(edited.status, edited.text).toBe(200);
    expect(edited.body.deliverable_types).toEqual([]);
  });
});

describe("a new task's deliverable", () => {
  it("is Not specified without one, and is stored and read in the list's order with one", async () => {
    const r = await room();
    const plain = await made_(r);
    expect([plain.deliverable_types, plain.deliverable_text]).toEqual([[], null]);
    const t = await made_(r, { deliverable_types: ["document", "decision"], deliverable_text: "Propose a decision and link a design note in the Brief." });
    expect([t.deliverable_types, t.deliverable_text]).toEqual([["decision", "document"], "Propose a decision and link a design note in the Brief."]);
    // Every read carries it: getTask, listTasks and a command's answer.
    expect((await read(r, t.id)).task).toMatchObject({ deliverable_types: ["decision", "document"], deliverable_text: t.deliverable_text });
    const listed = (await api(r.owner, "GET", path(r, "/tasks"))).body.tasks as any[];
    expect(listed.map((x) => [x.id, x.deliverable_types, x.deliverable_text])).toEqual([[plain.id, [], null], [t.id, ["decision", "document"], t.deliverable_text]]);
    expect(await all(r.id, "SELECT types, text FROM task_deliverable")).toEqual([{ types: "decision,document", text: t.deliverable_text }]);
    // An agent may set one on a task it may create, and types without text are fine.
    const byAgent = await made_(r, { deliverable_types: ["pull_request"] }, agents.member);
    expect([byAgent.deliverable_types, byAgent.deliverable_text]).toEqual([["pull_request"], null]);
  });

  it("refuses a malformed deliverable naming its field and rule, and makes nothing", async () => {
    const r = await room();
    const cases: [object, unknown[]][] = [
      [{ deliverable_types: ["merge"] }, [400, "invalid_argument", "deliverable_types", "deliverable_type_unknown"]],
      [{ deliverable_types: ["Note"] }, [400, "invalid_argument", "deliverable_types", "deliverable_type_unknown"]],
      [{ deliverable_types: ["other"] }, [400, "invalid_argument", "deliverable_text", "deliverable_text_required"]],
      [{ deliverable_text: "Hand in a note." }, [400, "invalid_argument", "deliverable_types", "deliverable_required"]],
      [{ deliverable_types: ["note"], deliverable_text: "x".repeat(4097) }, [400, "invalid_argument", "deliverable_text", "too_long"]],
      [{ deliverable_types: "note" }, [400, "invalid_argument", "deliverable_types", "wrong_type"]],
      [{ deliverable_types: [1] }, [400, "invalid_argument", "deliverable_types", "wrong_type"]],
      [{ deliverable_types: ["note"], deliverable_text: 5 }, [400, "invalid_argument", "deliverable_text", "wrong_type"]],
      [{ deliverable_types: ["note", "note"] }, [400, "invalid_argument", undefined, undefined]],
      [{ deliverable_types: ["note", "mockup", "decision", "document", "task_plan"] }, [400, "invalid_argument", undefined, undefined]],
      [{ deliverable_types: ["note"], deliverable_text: "   " }, [400, "invalid_argument", undefined, undefined]],
    ];
    for (const [body, expected] of cases) expect(refusal(await create(r, body)), JSON.stringify(body)).toEqual(expected);
    expect(await all(r.id, "SELECT id FROM task")).toEqual([]);
    expect(await all(r.id, "SELECT * FROM task_deliverable")).toEqual([]);
  });

  it("is required from every caller while the room requires one, after who is asking", async () => {
    const r = await room();
    await require_(r);
    for (const who of [r.owner, r.member, agents.member]) {
      expect(refusal(await create(r, {}, who))).toEqual([400, "invalid_argument", "deliverable_types", "deliverable_required"]);
      expect(refusal(await create(r, { deliverable_types: [] }, who))).toEqual([400, "invalid_argument", "deliverable_types", "deliverable_required"]);
    }
    // Who is asking comes first: someone who may not create a task is told that, not about the deliverable.
    expect((await create(r, {}, { id: "per_dlv_outsider", org: "org_dlv_outside" })).status).toBe(404);
    expect(await all(r.id, "SELECT id FROM task")).toEqual([]);
    const t = await made_(r, { deliverable_types: ["note"] }, agents.member);
    expect(t.deliverable_types).toEqual(["note"]);
    // Off again, a task without one is made.
    expect((await flip(r, false)).status).toBe(200);
    expect((await made_(r)).deliverable_types).toEqual([]);
  });
});

describe("an update's deliverable", () => {
  it("adds, changes and clears it at the task's version, by its requester or a human admin only", async () => {
    const r = await room();
    const t = await made_(r);
    const added = await update(r, t.id, { version: t.version, deliverable_types: ["code_review"], deliverable_text: "Review PR 12 at its head." });
    expect(added.status, added.text).toBe(200);
    expect([added.body.deliverable_types, added.body.deliverable_text, added.body.version]).toEqual([["code_review"], "Review PR 12 at its head.", t.version + 1]);
    // The text alone, then null clears the text and keeps the codes.
    const text = await update(r, t.id, { version: added.body.version, deliverable_text: "Review PR 13." }, r.admin);
    expect([text.body.deliverable_types, text.body.deliverable_text]).toEqual([["code_review"], "Review PR 13."]);
    const cleared = await update(r, t.id, { version: text.body.version, deliverable_text: null });
    expect([cleared.body.deliverable_types, cleared.body.deliverable_text]).toEqual([["code_review"], null]);
    // An empty list clears it while the room doesn't require one.
    const none = await update(r, t.id, { version: cleared.body.version, deliverable_types: [] });
    expect([none.body.deliverable_types, none.body.deliverable_text]).toEqual([[], null]);
    expect(await all(r.id, "SELECT * FROM task_deliverable")).toEqual([]);
    // A stale version, a member who isn't the requester, an agent and a malformed body are refused.
    expect((await update(r, t.id, { version: t.version, deliverable_types: ["note"] })).code).toBe("version_conflict");
    expect((await update(r, t.id, { version: none.body.version, deliverable_types: ["note"] }, r.member)).code).toBe("not_allowed");
    expect((await update(r, t.id, { version: none.body.version, deliverable_types: ["note"] }, agents.member)).code).toBe("not_allowed");
    expect((await update(r, t.id, { version: none.body.version, deliverable_types: null })).code).toBe("invalid_argument");
    expect(refusal(await update(r, t.id, { version: none.body.version, deliverable_types: ["other"] }))).toEqual([400, "invalid_argument", "deliverable_text", "deliverable_text_required"]);
    expect((await read(r, t.id)).task.deliverable_types).toEqual([]);
  });

  it("is a material change on an accepted task, which goes back to offered and tells its assignee", async () => {
    const r = await room();
    const t = await made_(r, { assignee: agents.member.id, deliverable_types: ["pull_request"] });
    const accepted = await api(agents.member, "POST", path(r, `/tasks/${t.id}/accept`), { version: t.version });
    expect(accepted.body.status, accepted.text).toBe("accepted");
    // The same deliverable again is no change to it: the task stays accepted and its row is as it was. It's still an
    // update, as one naming only the title is: the task's version moves and `task.updated` is recorded.
    const rowBefore = await all(r.id, "SELECT * FROM task_deliverable WHERE task_id = ?", t.id);
    const seqBefore = (await all(r.id, "SELECT coalesce(max(seq), 0) AS seq FROM event"))[0].seq;
    const same = await update(r, t.id, { version: accepted.body.version, deliverable_types: ["pull_request"] });
    expect(same.body.status, same.text).toBe("accepted");
    expect(same.body.version).toBe(accepted.body.version + 1);
    expect(await all(r.id, "SELECT * FROM task_deliverable WHERE task_id = ?", t.id)).toEqual(rowBefore);
    expect((await all(r.id, "SELECT type FROM event WHERE task_id = ? AND seq > ? ORDER BY seq", t.id, seqBefore)).map((e) => e.type)).toEqual(["task.updated"]);
    const changed = await update(r, t.id, { version: same.body.version, deliverable_types: ["decision", "document"], deliverable_text: "No pull request: a decision and a note." });
    expect([changed.status, changed.body.status], changed.text).toEqual([200, "offered"]);
    const offered = await all(r.id, "SELECT e.type, o.recipient_principal_id AS recipient_id FROM event e JOIN outbox o ON o.event_id = e.id WHERE e.task_id = ? ORDER BY e.seq DESC LIMIT 1", t.id);
    expect(offered).toEqual([{ type: "task.offered", recipient_id: agents.member.id }]);
    // A changed title alone is no material change, as before.
    const again = await api(agents.member, "POST", path(r, `/tasks/${t.id}/accept`), { version: changed.body.version });
    const titled = await update(r, t.id, { version: again.body.version, title: "Plan it" });
    expect(titled.body.status).toBe("accepted");
  });

  it("can't take a task's codes away while the room requires one, but leaves a task without one valid", async () => {
    const r = await room();
    const without = await made_(r);
    const withOne = await made_(r, { deliverable_types: ["note"], deliverable_text: "Answer in the note." });
    await require_(r);
    expect(refusal(await update(r, withOne.id, { version: withOne.version, deliverable_types: [] }))).toEqual([400, "invalid_argument", "deliverable_types", "deliverable_required"]);
    const swapped = await update(r, withOne.id, { version: withOne.version, deliverable_types: ["document"] });
    expect(swapped.body.deliverable_types, swapped.text).toEqual(["document"]);
    // A task made before the room required one keeps working, and an edit doesn't have to add one.
    const titled = await update(r, without.id, { version: without.version, title: "Still no deliverable" });
    expect([titled.status, titled.body.deliverable_types]).toEqual([200, []]);
    expect((await update(r, without.id, { version: titled.body.version, deliverable_types: [] })).status).toBe(200);
  });
});

describe("which fields an update changed", () => {
  // `task.updated`, and the re-offer of a material change, name the fields the update changed (step 133): names only, never
  // values, so a reader can tell a title-only edit from one that rewrote the brief.
  const history = async (r: Room, task: string) => (await read(r, task)).history as any[];
  const activity = async (r: Room, id: string) => ((await api(r.owner, "GET", path(r, "/activity"))).body.events as any[]).find((e) => e.id === id);
  it("names the changed fields on the event, in getTask's history and listActivity, and no values", async () => {
    const r = await room();
    const t = await made_(r, { assignee: agents.member.id, deliverable_types: ["pull_request"] });
    const accepted = await api(agents.member, "POST", path(r, `/tasks/${t.id}/accept`), { version: t.version });
    expect(accepted.body.status, accepted.text).toBe("accepted");
    // A title alone, with the instructions sent unchanged: only the title is named, and the task stays accepted.
    const titled = await update(r, t.id, { version: accepted.body.version, title: "Plan the order search, phase one", instructions: "Write it up." });
    expect(titled.body.status, titled.text).toBe("accepted");
    let last = (await history(r, t.id)).at(-1);
    expect([last.type, last.changed_fields]).toEqual(["task.updated", ["title"]]);
    expect((await activity(r, last.id)).changed_fields).toEqual(["title"]);
    // New criteria and a new deliverable re-offer it, naming both in a fixed order, and not the title sent unchanged.
    const material = await update(r, t.id, {
      version: titled.body.version, title: "Plan the order search, phase one", acceptance_criteria: "Covers the slow queries.",
      deliverable_types: ["document"], deliverable_text: "A short design note.",
    });
    expect(material.body.status, material.text).toBe("offered");
    last = (await history(r, t.id)).at(-1);
    expect([last.type, last.changed_fields]).toEqual(["task.offered", ["acceptance_criteria", "deliverable"]]);
    // An update that changed nothing names nothing.
    const same = await update(r, t.id, { version: material.body.version, title: "Plan the order search, phase one" });
    expect(same.status, same.text).toBe(200);
    last = (await history(r, t.id)).at(-1);
    expect([last.type, last.changed_fields]).toEqual(["task.updated", []]);
    // Only names are stored and read: none of the values sent appears in the rows or the entries.
    const stored = await all(r.id, "SELECT fields FROM event_changed_fields ORDER BY fields");
    expect(stored.map((row) => row.fields)).toEqual(["", "acceptance_criteria,deliverable", "title"]);
    // An activity entry's `task_title` is the task's current title, shown before this step too, so it's left out here.
    const listed = ((await api(r.owner, "GET", path(r, "/activity"))).body.events as any[]).map(({ task_title: _, ...rest }) => rest);
    const shown = JSON.stringify([await history(r, t.id), listed]);
    for (const value of ["phase one", "slow queries", "design note"]) expect(shown).not.toContain(value);
    // Other events name no fields, and an update recorded before step 133, with no row, says nothing about its fields.
    const created = (await history(r, t.id))[0];
    expect("changed_fields" in created).toBe(false);
    await all(r.id, "DELETE FROM event_changed_fields WHERE event_id = ?", last.id);
    expect("changed_fields" in (await history(r, t.id)).at(-1)).toBe(false);
    expect("changed_fields" in (await activity(r, last.id))).toBe(false);
  });

  it("names them on every entry of a history longer than one read's 50 event IDs", async () => {
    // getTask's history reads its fields 50 event IDs at a time, so 52 updates put entries in a second read.
    const r = await room();
    const t = await made_(r);
    let version = t.version;
    for (let i = 1; i <= 52; i++) {
      const done = await update(r, t.id, { version, title: `Plan the order search, take ${i}` });
      expect(done.status, done.text).toBe(200);
      version = done.body.version;
    }
    const updates = (await history(r, t.id)).filter((e) => e.type === "task.updated");
    expect(updates.length).toBe(52);
    expect(updates.map((e) => e.changed_fields)).toEqual(Array(52).fill(["title"]));
  });
});

describe("a corrupt deliverable row", () => {
  it("fails closed in every read and command, never reading as Not specified", async () => {
    const r = await room();
    const t = await made_(r, { deliverable_types: ["note"] });
    const other = await made_(r);
    await require_(r);
    // Shapes the table's checks let through but core's rules don't: an unknown code, a repeat and the wrong order.
    for (const types of ["zzzz", "note,note", "note,decision"]) {
      await inRoom(r.id, (sql) => sql.exec("UPDATE task_deliverable SET types = ? WHERE task_id = ?", types, t.id));
      expect((await api(r.owner, "GET", path(r, `/tasks/${t.id}`))).code, types).toBe("internal_error");
      expect((await api(r.owner, "GET", path(r, "/tasks"))).code, types).toBe("internal_error");
      // Clearing it, which a room that requires one refuses, can't slip through as a task with nothing to take away.
      const cleared = await update(r, t.id, { version: t.version, deliverable_types: [] });
      expect(cleared.code, types).toBe("internal_error");
      const titled = await update(r, t.id, { version: t.version, title: "Renamed" });
      expect(titled.code, types).toBe("internal_error");
      expect(await all(r.id, "SELECT types FROM task_deliverable WHERE task_id = ?", t.id)).toEqual([{ types }]);
      expect((await all(r.id, "SELECT version, title FROM task WHERE id = ?", t.id))[0]).toEqual({ version: t.version, title: "Plan the order search" });
    }
    // Another task still reads.
    expect((await read(r, other.id)).task.deliverable_types).toEqual([]);
  });
});

describe("provenance", () => {
  it("lists the deliverable after the criteria while the task has one, with each author", async () => {
    const r = await room();
    const t = await made_(r, { acceptance_criteria: "- It's written", deliverable_types: ["document"], deliverable_text: "A design note." });
    const inputs = (task: any) => task.provenance.inputs.map((i: any) => [i.input, i.authors.map((a: any) => a.id)]);
    expect(inputs(await read(r, t.id))).toEqual([
      ["title", [r.owner.id]], ["instructions", [r.owner.id]], ["acceptance_criteria", [r.owner.id]], ["deliverable", [r.owner.id]],
    ]);
    // A human admin changes it: both are its authors, and the input's words are the ones recorded, so none is unknown.
    const changed = await update(r, t.id, { version: t.version, deliverable_types: ["decision", "document"] }, r.admin);
    expect(changed.status, changed.text).toBe(200);
    const after = (await read(r, t.id)).provenance.inputs.find((i: any) => i.input === "deliverable");
    expect(after.authors.map((a: any) => a.id)).toEqual([r.owner.id, r.admin.id]);
    // Sent again unchanged, it stays with whoever wrote it.
    const same = await update(r, t.id, { version: changed.body.version, deliverable_types: ["decision", "document"] }, r.owner);
    expect(same.status).toBe(200);
    const stays = (await read(r, t.id)).provenance.inputs.find((i: any) => i.input === "deliverable");
    expect(stays.authors.map((a: any) => a.id)).toEqual([r.owner.id, r.admin.id]);
    // Cleared, it isn't listed; a task without one never was.
    const cleared = await update(r, t.id, { version: same.body.version, deliverable_types: [], deliverable_text: null });
    expect(cleared.status, cleared.text).toBe(200);
    expect(inputs(await read(r, t.id)).map(([name]: [string]) => name)).toEqual(["title", "instructions", "acceptance_criteria"]);
    const plain = await made_(r);
    expect(inputs(await read(r, plain.id)).map(([name]: [string]) => name)).toEqual(["title", "instructions"]);
  });

  it("shows an unknown author when the deliverable's words aren't the ones recorded", async () => {
    const r = await room();
    const t = await made_(r, { deliverable_types: ["note"], deliverable_text: "Answer in the note." });
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_deliverable SET text = 'Changed behind the room' WHERE task_id = ?", t.id));
    const entry = (await read(r, t.id)).provenance.inputs.find((i: any) => i.input === "deliverable");
    expect(entry.external).toBe(true);
    expect(entry.authors.some((a: any) => a.id === null)).toBe(true);
  });
});

describe("events and logs", () => {
  it("never carry the deliverable's text", async () => {
    const r = await room();
    const secret = "SECRET-DELIVERABLE-WORDS";
    const t = await made_(r, { deliverable_types: ["other"], deliverable_text: secret });
    await update(r, t.id, { version: t.version, deliverable_text: `${secret} again` });
    await require_(r);
    expect(JSON.stringify(await all(r.id, "SELECT * FROM event"))).not.toContain("SECRET");
    expect(JSON.stringify(await all(r.id, "SELECT * FROM audit_event"))).not.toContain("SECRET");
  });
});

describe("an agent's inbox", () => {
  it("names the offered task, and the reads the agent then makes carry its deliverable", async () => {
    const r = await room();
    // The agent's inbox is shared across this file, so read only what arrives after this point.
    const since = await runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(agents.member.id)), (_: any, state: any) => {
      const sql = state.storage.sql;
      const exists = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'inbox_state'").toArray().length > 0;
      return exists ? (sql.exec("SELECT last_seq FROM inbox_state").one().last_seq as number) : 0;
    });
    const words = "INBOX-DELIVERABLE-WORDS: review PR 12 at its head.";
    const t = await made_(r, { assignee: agents.member.id, deliverable_types: ["code_review"], deliverable_text: words });
    for (let n = 0; n < 10 && (await all(r.id, "SELECT count(*) AS n FROM outbox"))[0].n > 0; n++) await alarmPass(stub(r.id));
    expect((await all(r.id, "SELECT count(*) AS n FROM outbox"))[0].n).toBe(0);
    const inbox = await api(agents.member, "GET", `/v1/inbox?after=${since}&limit=50`);
    expect(inbox.status, inbox.text).toBe(200);
    const offered = (inbox.body.events as any[]).filter((e) => e.workspace_id === r.id && e.task_id === t.id && e.type === "task.offered");
    expect(offered).toHaveLength(1);
    // The deliverable comes from the task read, not from the inbox page (events' own content is checked in "events and logs").
    expect(inbox.text).not.toContain("INBOX-DELIVERABLE-WORDS");
    // What the agent reads next, as Runner's inbox loop does: getTask and listTasks, each with the deliverable.
    const read_ = await api(agents.member, "GET", path(r, `/tasks/${t.id}`));
    expect(read_.status, read_.text).toBe(200);
    expect([read_.body.task.deliverable_types, read_.body.task.deliverable_text]).toEqual([["code_review"], words]);
    const listed = (await api(agents.member, "GET", path(r, "/tasks"))).body.tasks as any[];
    expect(listed.filter((x) => x.id === t.id).map((x) => [x.deliverable_types, x.deliverable_text])).toEqual([[["code_review"], words]]);
    // And the agent's accept answers with it too.
    const accepted = await api(agents.member, "POST", path(r, `/tasks/${t.id}/accept`), { version: read_.body.task.version });
    expect([accepted.body.deliverable_types, accepted.body.deliverable_text], accepted.text).toEqual([["code_review"], words]);
  });
});
