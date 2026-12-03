import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// D1's `stripe_object_index` (issue 846, docs/spec/PAID-TASKS.md section 4.3; slice P2a): the table a Stripe nudge is
// routed by. Nothing writes or reads it until slices P3 to P6, so this holds only that the migration makes it, with the
// checks its rows need, and that a row in it authorizes nothing: a room's object naming a person outside the room, or a
// person's object naming the room, gives that person no read of the room or its task.

const BINDINGS = env as any;
let key: any;
const ORG = "org_soi_room";
const OWNER = { id: "per_SoiOwner", org: ORG };
const OUTSIDER = { id: "per_SoiOutsider", org: "org_soi_other" };
const TASK = "tsk_soi_1";

async function assertion(who: { id: string; org: string }, admin = false) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: who.org, orgs: [who.org], admin_orgs: admin ? [who.org] : [], org_since: { [who.org]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

const get = async (who: { id: string; org: string }, path: string) =>
  (await SELF.fetch(`https://api.internal${path}`, { headers: { "x-podster-assertion": await assertion(who, who === OWNER) } })).status;

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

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
    headers: { "x-podster-assertion": await assertion(OWNER, true), "content-type": "application/json", "idempotency-key": "soi-key-1" },
    body: JSON.stringify({ name: "Stripe object index" }),
  });
  expect(made.status).toBe(200);
  const id: string = ((await made.json()) as any).id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  await inRoom(id, (sql) => sql.exec(
    "INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Task', 'x', ?, ?, 'open', 1, 1, 1)",
    TASK, OWNER.id, OWNER.id));
  return id;
}

const insert = (row: Record<string, unknown>) => {
  const columns = Object.keys(row);
  return BINDINGS.DB.prepare(`INSERT INTO stripe_object_index (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).bind(...Object.values(row)).run();
};
const refused = async (row: Record<string, unknown>) => {
  try { await insert(row); return false; } catch { return true; }
};

describe("D1 migration 0013, stripe_object_index (PAID-TASKS.md section 4.3)", () => {
  it("makes the table, empty, with only IDs, a kind and a time", async () => {
    const columns = (await BINDINGS.DB.prepare("SELECT name, pk, \"notnull\" FROM pragma_table_info('stripe_object_index') ORDER BY cid").all()).results;
    expect(columns).toEqual([
      { name: "object_id", pk: 1, notnull: 1 },
      { name: "kind", pk: 0, notnull: 1 },
      { name: "workspace_id", pk: 0, notnull: 0 },
      { name: "task_id", pk: 0, notnull: 0 },
      { name: "person_id", pk: 0, notnull: 0 },
      { name: "created_at", pk: 0, notnull: 1 },
    ]);
    expect(await BINDINGS.DB.prepare("SELECT count(*) AS n FROM stripe_object_index").first()).toEqual({ n: 0 });
  });

  it("keeps a room's object to its room and task, a person's to the person, one row an object, and a kind to a code", async () => {
    const at = 1_700_000_000_000;
    const room = { object_id: "cs_test_soi_1", kind: "checkout_session", workspace_id: "ws_soi_1", task_id: TASK, created_at: at };
    const person = { object_id: "acct_soi_1", kind: "account", person_id: OUTSIDER.id, created_at: at };
    expect({
      room: await refused(room),
      person: await refused(person),
      again: await refused({ ...room, kind: "transfer" }),
      roomWithoutTask: await refused({ ...room, object_id: "x1", task_id: null }),
      taskWithoutRoom: await refused({ ...room, object_id: "x2", workspace_id: null }),
      roomAndPerson: await refused({ ...room, object_id: "x3", person_id: OUTSIDER.id }),
      neither: await refused({ object_id: "x4", kind: "transfer", created_at: at }),
      upperKind: await refused({ ...room, object_id: "x5", kind: "Transfer" }),
      spacedKind: await refused({ ...room, object_id: "x6", kind: "transfer group" }),
      emptyKind: await refused({ ...room, object_id: "x7", kind: "" }),
      longKind: await refused({ ...room, object_id: "x8", kind: "k".repeat(33) }),
      emptyObject: await refused({ ...room, object_id: "" }),
      longObject: await refused({ ...room, object_id: "o".repeat(256) }),
      textTime: await refused({ ...room, object_id: "x9", created_at: "soon" }),
      noTime: await refused({ object_id: "x10", kind: "transfer", workspace_id: "ws_soi_1", task_id: TASK }),
    }).toEqual({
      room: false, person: false, again: true, roomWithoutTask: true, taskWithoutRoom: true, roomAndPerson: true, neither: true,
      upperKind: true, spacedKind: true, emptyKind: true, longKind: true, emptyObject: true, longObject: true, textTime: true, noTime: true,
    });
    expect((await BINDINGS.DB.prepare("SELECT object_id FROM stripe_object_index ORDER BY object_id").all()).results)
      .toEqual([{ object_id: "acct_soi_1" }, { object_id: "cs_test_soi_1" }]);
    await BINDINGS.DB.prepare("DELETE FROM stripe_object_index").run();
  });

  it("authorizes nothing: a row naming an outsider, or naming the room for them, gives them no read of the room or its task", async () => {
    const id = await room();
    expect(await get(OWNER, `/v1/workspaces/${id}/tasks/${TASK}`)).toBe(200);
    const before = [await get(OUTSIDER, `/v1/workspaces/${id}`), await get(OUTSIDER, `/v1/workspaces/${id}/tasks/${TASK}`)];
    expect(before.every((status) => status === 403 || status === 404)).toBe(true);
    await insert({ object_id: "cs_test_soi_auth", kind: "checkout_session", workspace_id: id, task_id: TASK, created_at: 1 });
    await insert({ object_id: "acct_soi_auth", kind: "account", person_id: OUTSIDER.id, created_at: 1 });
    expect([await get(OUTSIDER, `/v1/workspaces/${id}`), await get(OUTSIDER, `/v1/workspaces/${id}/tasks/${TASK}`)]).toEqual(before);
    await BINDINGS.DB.prepare("DELETE FROM stripe_object_index").run();
  });
});
