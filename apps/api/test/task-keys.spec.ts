import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { rewindTo } from "./schema-steps.ts";

// Task keys (issue 793; the architect's ruling 7 of 2026-12-01): a key such as `CE-42` on every task, from the room's prefix,
// fixed with its first task, and a counter moved on in the transaction that makes the task. Room step 74 numbers a room's
// tasks made before it in the order they were made. A rename keeps every key. A key is on a read only where the task is.
// Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; adminOrgs?: string[] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `tk-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const refuses = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };

let rooms = 0;
const made: string[] = [];
type Room = { id: string; owner: Who; guest: Who };

async function room(name: string): Promise<Room> {
  const n = ++rooms;
  const org = `org_tk_${n}`;
  const owner: Who = { id: `per_tk_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const guest: Who = { id: `per_tk_guest_${n}`, org };
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'guest', ?, 1)", guest.id, org, owner.id);
    sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'own_create', 'all', 'all', 'when_named', ?, 1)", guest.id, owner.id);
  });
  return { id, owner, guest };
}

const path = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;
async function task(r: Room, who: Who = r.owner, title = "Fix the build") {
  const made = await api(who, "POST", path(r, "/tasks"), { title, instructions: "Make CI pass." });
  expect(made.status, made.text).toBe(200);
  return made.body as { id: string; key: string };
}
const listed = async (r: Room, who: Who = r.owner) =>
  ((await api(who, "GET", path(r, "/tasks"))).body.tasks as any[]).map((t) => [t.id, t.key]);
const planned = async (r: Room, who: Who = r.owner) =>
  ((await api(who, "GET", path(r, "/plan"))).body.tasks as any[]).map((t) => [t.id, t.key]);
const rename = async (r: Room, name: string) => {
  const version = (await api(r.owner, "GET", path(r))).body.policy_version;
  const renamed = await api(r.owner, "PUT", path(r, "/name"), { policy_version: version, name });
  expect(renamed.status, renamed.text).toBe(200);
};

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("task keys (issue 793)", () => {
  it("gives each new task the room's prefix and the next number, on create, get, list and plan", async () => {
    const r = await room("Customer Experience");
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_key_board").one().n)).toBe(0);
    const first = await task(r);
    const second = await task(r);
    expect([first.key, second.key]).toEqual(["CE-1", "CE-2"]);
    expect((await api(r.owner, "GET", path(r, `/tasks/${first.id}`))).body.task.key).toBe("CE-1");
    expect(await listed(r)).toEqual(expect.arrayContaining([[first.id, "CE-1"], [second.id, "CE-2"]]));
    expect(await planned(r)).toEqual(expect.arrayContaining([[first.id, "CE-1"], [second.id, "CE-2"]]));
    // A command's answer carries it too.
    const updated = await api(r.owner, "POST", path(r, `/tasks/${first.id}/update`), { version: 1, title: "Fix the build again" });
    expect(updated.status, updated.text).toBe(200);
    expect(updated.body.key).toBe("CE-1");
  });

  it("never gives a number twice, however many tasks are made at once, and never again after a task ends", async () => {
    const r = await room("Podster");
    const made = await Promise.all(Array.from({ length: 6 }, (_, i) => task(r, r.owner, `Task ${i}`)));
    const keys = made.map((t) => t.key).sort();
    expect(new Set(keys).size).toBe(6);
    expect(keys.every((k) => /^POD-[1-6]$/.test(k))).toBe(true);
    const canceled = await api(r.owner, "POST", path(r, `/tasks/${made[0].id}/cancel`), { version: 1, reason: "Not needed." });
    expect(canceled.status, canceled.text).toBe(200);
    expect((await task(r)).key).toBe("POD-7");
  });

  it("keeps every key and the prefix when the room is renamed, and refuses any change to the prefix", async () => {
    const r = await room("Customer Experience");
    const first = await task(r);
    await rename(r, "Growth Team");
    expect((await api(r.owner, "GET", path(r, `/tasks/${first.id}`))).body.task.key).toBe("CE-1");
    expect((await task(r)).key).toBe("CE-2");
    const tries = await inRoom(r.id, (sql) => ({
      change: refuses(() => sql.exec("UPDATE task_key_board SET prefix = 'GT'")),
      lower: refuses(() => sql.exec("INSERT INTO task_key_board (id, prefix, next_number) VALUES (2, 'ce', 1)")),
      second: refuses(() => sql.exec("INSERT INTO task_key_board (id, prefix, next_number) VALUES (2, 'GT', 1)")),
      reused: refuses(() => sql.exec("INSERT INTO task_key (task_id, number) SELECT id, 1 FROM task WHERE id <> ? LIMIT 1", first.id)),
      board: sql.exec("SELECT prefix, next_number FROM task_key_board").toArray(),
    }));
    expect(tries).toEqual({ change: true, lower: true, second: true, reused: true, board: [{ prefix: "CE", next_number: 3 }] });
  });

  it("takes the prefix from the name the room has when its first task is made", async () => {
    const r = await room("Scratch");
    await rename(r, "Checkout Flow");
    expect((await task(r)).key).toBe("CF-1");
  });

  it("shows a key only on tasks the reader may see", async () => {
    const r = await room("Customer Experience");
    const hidden = await task(r);
    const own = await task(r, r.guest);
    expect(await listed(r, r.guest)).toEqual([[own.id, "CE-2"]]);
    expect(await planned(r, r.guest)).toEqual([[own.id, "CE-2"]]);
    expect((await api(r.guest, "GET", path(r, `/tasks/${hidden.id}`))).status).not.toBe(200);
  });

  it("reads a task by its key exactly as by its ID, in its own room only (ruling 106)", async () => {
    const r = await room("Customer Experience");
    const hidden = await task(r);
    const own = await task(r, r.guest);
    const answer = async (who: Who, room: Room, target: string) => {
      const read = await api(who, "GET", path(room, `/tasks/${target}`));
      return { status: read.status, code: read.body?.error?.code ?? null };
    };
    // The owner reads the same task, with the same answer, by key as by ID.
    const byId = await api(r.owner, "GET", path(r, `/tasks/${hidden.id}`));
    const byKey = await api(r.owner, "GET", path(r, "/tasks/CE-1"));
    expect(byKey.status, byKey.text).toBe(200);
    expect(byKey.body).toEqual(byId.body);
    // A guest reads its own task by key, and gets for one it can't see what the ID gets.
    expect((await api(r.guest, "GET", path(r, "/tasks/CE-2"))).body.task.id).toBe(own.id);
    expect(await answer(r.guest, r, "CE-1")).toEqual(await answer(r.guest, r, hidden.id));
    expect((await answer(r.guest, r, "CE-1")).status).not.toBe(200);
    // Someone outside the room gets what an ID gets them.
    const stranger: Who = { id: "per_tk_stranger", org: "org_tk_stranger" };
    expect(await answer(stranger, r, "CE-1")).toEqual(await answer(stranger, r, hidden.id));
    expect((await answer(stranger, r, "CE-1")).status).not.toBe(200);
    // An unknown key answers as an unknown ID does: a number never given, a key that isn't this room's, or not quite a key.
    const unknown = await answer(r.owner, r, "tsk_never_made");
    expect(unknown.status).toBe(404);
    const other = await room("Growth Team");
    const theirs = await task(other);
    expect(theirs.key).toBe("GT-1");
    for (const target of ["CE-99", "GT-1", "ce-1", "CE-01", "CE-0"]) expect(await answer(r.owner, r, target), target).toEqual(unknown);
    // Only the task read itself takes a key: a route under it by key answers as an unknown ID there does.
    for (const tail of ["messages", "something"]) {
      const byKey = await answer(r.owner, r, `CE-1/${tail}`);
      expect([tail, byKey.status]).toEqual([tail, 404]);
      expect(byKey, tail).toEqual(await answer(r.owner, r, `tsk_never_made/${tail}`));
    }
    // Another room's CE-1 is its own task, read there.
    const twin = await room("Customer Experience");
    const twins = await task(twin);
    expect((await api(twin.owner, "GET", path(twin, "/tasks/CE-1"))).body.task.id).toBe(twins.id);
    expect(await answer(twin.owner, r, "CE-1")).toEqual(await answer(twin.owner, r, hidden.id));
  });

  it("step 74 numbers a room's earlier tasks in the order they were made, and runs again safely", async () => {
    const r = await room("Release Train");
    const tasks = [await task(r), await task(r), await task(r)];
    const latest = await inRoom(r.id, (sql) => sql.exec("SELECT version FROM schema_version").one().version as number);
    // The room as it was before step 74: no key tables, and the name changed since its tasks were made. Every step after
    // it (75, room tags, 76, decisions, and on) runs again safely too.
    await inRoom(r.id, (sql) => {
      sql.exec("DROP TABLE task_key");
      sql.exec("DROP TABLE task_key_board");
      sql.exec("UPDATE workspace SET name = 'Mobile App'");
      rewindTo(sql, 74);
    });
    expect((await api(r.owner, "GET", path(r))).status).toBe(200);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT version FROM schema_version").one().version)).toBe(latest);
    const keys = async () => Promise.all(tasks.map(async (t) => (await api(r.owner, "GET", path(r, `/tasks/${t.id}`))).body.task.key));
    expect(await keys()).toEqual(["MA-1", "MA-2", "MA-3"]);
    // Again, with a task the step hasn't numbered: it gets the next number, and nothing else moves.
    await inRoom(r.id, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_tk_unkeyed', 'Task', 'x', ?, ?, 'open', 1, 1, 1)", r.owner.id, r.owner.id);
      rewindTo(sql, 74);
    });
    expect((await api(r.owner, "GET", path(r))).status).toBe(200);
    expect(await keys()).toEqual(["MA-1", "MA-2", "MA-3"]);
    expect((await api(r.owner, "GET", path(r, "/tasks/tsk_tk_unkeyed"))).body.task.key).toBe("MA-4");
    expect((await task(r)).key).toBe("MA-5");
  });

  it("leaves a room with no tasks without a prefix after step 74", async () => {
    const r = await room("Quiet Room");
    await inRoom(r.id, (sql) => {
      sql.exec("DROP TABLE task_key");
      sql.exec("DROP TABLE task_key_board");
      rewindTo(sql, 74);
    });
    expect((await api(r.owner, "GET", path(r))).status).toBe(200);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_key_board").one().n)).toBe(0);
    expect((await task(r)).key).toBe("QR-1");
  });
});
