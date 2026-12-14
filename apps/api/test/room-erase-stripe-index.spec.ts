import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// A deleted room's rows in D1's `stripe_object_index` (PAID-TASKS.md section 4.3; IDEAS.md) go with its erasure, 7 days on
// (decision 276; room_delete.rs `forget_stripe_objects`), found in PR 1180's security review. Until then a restore still
// finds them, so a nudge reaches the restored room. Another room's rows and a person's own (kind `account`) stay. A D1
// that doesn't answer holds the erasure back until it does.

const BINDINGS = env as any;
let key: any;
const ORG = "org_esi_room";
const OWNER = { id: "per_EsiOwner", org: ORG };
const OPERATOR = { id: "per_operator_one", org: "org_podster" };
const NAME = "Stripe index erase";
const DAY = 24 * 60 * 60 * 1000;

async function assertion(who: { id: string; org: string }, claims: object = {}) {
  const at = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: who.org, orgs: [who.org], admin_orgs: [who.org], org_since: { [who.org]: 1 }, ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(at).setExpirationTime(at + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${++counter}`;
async function api(who: { id: string; org: string }, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `esi-key-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
/** What the gateway sends for a verified Stripe delivery: the nudge, and an assertion for exactly that body. */
async function nudge(object: string) {
  const body = JSON.stringify({ event_id: `evt_${unique()}`, event_type: "checkout.session.completed", object_id: object, account_id: null });
  const parsed = JSON.parse(body);
  const at = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ kind: "provider_delivery", provider: "stripe", delivery: parsed.event_id, body_sha256: await sha256(body) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api")
    .setIssuedAt(at).setExpirationTime(at + 60).setJti(crypto.randomUUID()).sign(key);
  return SELF.fetch("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "content-type": "application/json", "x-podster-assertion": token }, body });
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (id: string, query: string, ...values: unknown[]) => inRoom(id, (sql) => sql.exec(query, ...values).toArray() as any[]);

const madeRooms: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

async function room() {
  const made = await api(OWNER, "POST", "/v1/workspaces", { name: NAME });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

const del = async (id: string) => {
  const version = (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version;
  const deleted = await api(OWNER, "POST", `/v1/workspaces/${id}/delete`, { policy_version: version, confirm_name: NAME });
  expect(deleted.status, deleted.text).toBe(200);
  await alarmPass(stub(id));
};

/** Stands the erasure's clock 7 days and a moment past the delete. */
const sevenDaysOn = async (id: string) => {
  const deletedAt = (await all(id, "SELECT deleted_at FROM room_deletion"))[0].deleted_at as number;
  await inRoom(id, (sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
    sql.exec("DELETE FROM test_deletion_now");
    sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deletedAt + 7 * DAY + 1);
  });
};
const erasedAt = async (id: string) => (await all(id, "SELECT erased_at FROM room_deletion"))[0]?.erased_at ?? null;

/** Writes rows to D1's index for `room`: one of each kind a room's objects take, then `extra` more checkout sessions. */
async function indexRoom(room: string, tag: string, extra = 0) {
  const rows: [string, string, string][] = [
    [`cs_test_${tag}`, "checkout_session", `tsk_${tag}`],
    [`pi_${tag}`, "payment_intent", `tsk_${tag}`],
    [`ch_${tag}`, "charge", `tsk_${tag}`],
    [`tr_${tag}`, "transfer", `tsk_${tag}`],
    [`pay_${tag}`, "payment", `tsk_${tag}`],
    [`cs_test_round_${tag}`, "idea_round", `ird_${tag}`],
    [`irw_${tag}`, "idea_reward", `ird_${tag}`],
    [`ird_${tag}`, "idea_round_record", `ird_${tag}`],
    [`acct_${tag}/irw_${tag}`, "idea_reward_payout", `irw_${tag}`],
    ...Array.from({ length: extra }, (_, n): [string, string, string] => [`cs_test_${tag}_${n}`, "checkout_session", `tsk_${tag}`]),
  ];
  const insert = "INSERT INTO stripe_object_index (object_id, kind, workspace_id, task_id, created_at) VALUES (?, ?, ?, ?, 1)";
  for (let at = 0; at < rows.length; at += 100) {
    await BINDINGS.DB.batch(rows.slice(at, at + 100).map(([object, kind, task]) => BINDINGS.DB.prepare(insert).bind(object, kind, room, task)));
  }
  return rows.length;
}
const indexedFor = async (room: string) =>
  ((await BINDINGS.DB.prepare("SELECT count(*) AS n FROM stripe_object_index WHERE workspace_id = ?").bind(room).first()) as { n: number }).n;
const accountRow = (object: string, person: string) =>
  BINDINGS.DB.prepare("INSERT INTO stripe_object_index (object_id, kind, person_id, created_at) VALUES (?, 'account', ?, 1)").bind(object, person).run();
const indexed = (object: string) => BINDINGS.DB.prepare("SELECT kind, workspace_id, task_id, person_id FROM stripe_object_index WHERE object_id = ?").bind(object).first();

describe("a deleted room's Stripe index rows", () => {
  it("stay while the room may be restored, and go with its erasure, in batches, leaving another room's and a person's own", async () => {
    const [id, other] = [await room(), await room()];
    const tag = unique();
    // More rows than one pass's first statement deletes, so the erasure deletes in batches.
    const written = await indexRoom(id, tag, 450);
    const otherWritten = await indexRoom(other, `${tag}o`);
    await accountRow(`acct_${tag}`, OWNER.id);

    await del(id);
    // Deleted and still restorable: nothing goes, through any number of passes.
    await alarmPass(stub(id));
    expect(await erasedAt(id)).toBeNull();
    expect(await indexedFor(id)).toBe(written);

    await sevenDaysOn(id);
    await alarmPass(stub(id));
    expect(await erasedAt(id)).not.toBeNull();
    expect(await indexedFor(id)).toBe(0);
    // Another room's rows, and the person's connected account, which names no room, stay.
    expect(await indexedFor(other)).toBe(otherWritten);
    expect(await indexed(`acct_${tag}`)).toEqual({ kind: "account", workspace_id: null, task_id: null, person_id: OWNER.id });
    expect((await api(OWNER, "GET", `/v1/workspaces/${other}`)).status).toBe(200);
  });

  it("hold the erasure back while D1 doesn't answer, and go once it does", async () => {
    const id = await room();
    const written = await indexRoom(id, unique());
    await del(id);
    await sevenDaysOn(id);
    await inRoom(id, (sql) => void sql.exec("CREATE TABLE test_stripe_index_down (x INTEGER)"));
    await alarmPass(stub(id));
    // Not erased with its rows still routed to it.
    expect(await erasedAt(id)).toBeNull();
    expect(await indexedFor(id)).toBe(written);
    expect((await all(id, "SELECT count(*) AS n FROM task"))[0].n).toBe(0);

    await inRoom(id, (sql) => void sql.exec("DROP TABLE test_stripe_index_down"));
    await alarmPass(stub(id));
    expect(await erasedAt(id)).not.toBeNull();
    expect(await indexedFor(id)).toBe(0);
  });

  it("still route a nudge to a room restored within its 7 days", async () => {
    const id = await room();
    const tag = unique();
    const written = await indexRoom(id, tag);
    await del(id);
    const restored = await api(OPERATOR, "POST", `/v1/moderation/workspaces/${id}/restore`, {});
    expect(restored.status, restored.text).toBe(200);
    await alarmPass(stub(id));
    expect(await indexedFor(id)).toBe(written);
    expect(await indexed(`cs_test_${tag}`)).toEqual({ kind: "checkout_session", workspace_id: id, task_id: `tsk_${tag}`, person_id: null });

    // A payment record for the indexed objects, written straight into the restored room as stripe-nudges.spec.ts does.
    const pay = `pay_${crypto.randomUUID().replaceAll("-", "")}`;
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Task', 'x', ?, ?, 'open', 1, 1, 1)", `tsk_${tag}`, OWNER.id, OWNER.id);
      sql.exec(
        `INSERT INTO task_payment (id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, checkout_session_id,
           payment_intent_id, charge_id, transfer_id, funded_at, created_at, updated_at) VALUES (?, ?, ?, 'per_EsiPayee', 2500, 'usd', 0, 'funded', 3, ?, ?, ?, ?, 5, 10, 20)`,
        pay, `tsk_${tag}`, OWNER.id, `cs_test_${tag}`, `pi_${tag}`, `ch_${tag}`, `tr_${tag}`);
    });
    expect((await all(id, "SELECT due_read_at FROM task_payment WHERE id = ?", pay))[0].due_read_at).toBeNull();
    expect((await nudge(`cs_test_${tag}`)).status).toBe(202);
    expect((await all(id, "SELECT due_read_at FROM task_payment WHERE id = ?", pay))[0].due_read_at).not.toBeNull();
  });
});

// PR 1201's review: the erasure's own transaction failing after the D1 delete, a Stripe nudge after erasure, and a room
// holding more rows than one pass deletes.
describe("a deleted room's Stripe index rows, past one pass", () => {
  it("are gone when the erasure fails after the D1 delete, and the next pass erases the room clean", async () => {
    const id = await room();
    await indexRoom(id, unique());
    await del(id);
    await sevenDaysOn(id);
    // The erasure's transaction aborts at its rename of the room, after the D1 delete has run.
    await inRoom(id, (sql) => void sql.exec("CREATE TRIGGER test_erase_held BEFORE UPDATE ON workspace BEGIN SELECT RAISE(ABORT, 'erasure held'); END"));
    await alarmPass(stub(id));
    expect(await erasedAt(id)).toBeNull();
    expect(await indexedFor(id)).toBe(0);
    expect((await all(id, "SELECT name FROM workspace"))[0].name).toBe(NAME);

    await inRoom(id, (sql) => void sql.exec("DROP TRIGGER test_erase_held"));
    await alarmPass(stub(id));
    expect(await erasedAt(id)).not.toBeNull();
    expect(await indexedFor(id)).toBe(0);
    expect((await all(id, "SELECT name FROM workspace"))[0].name).toBe("");
  });

  it("route no Stripe nudge after erasure: one for the room's objects finds no record", async () => {
    const id = await room();
    const tag = unique();
    await indexRoom(id, tag);
    await del(id);
    await sevenDaysOn(id);
    await alarmPass(stub(id));
    expect(await erasedAt(id)).not.toBeNull();
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    for (const object of [`cs_test_${tag}`, `pi_${tag}`, `ch_${tag}`]) expect((await nudge(object)).status).toBe(202);
    const routed = lines.filter((line) => line.includes('"stripe.nudge"')).map((line) => JSON.parse(line));
    expect(routed.map((line) => [line.room, line.outcome])).toEqual([[null, "no_record"], [null, "no_record"], [null, "no_record"]]);
    expect(lines.join("\n")).not.toContain(id);
  });

  it("go over several passes when the room holds more than one pass deletes, and the erasure waits for the last", async () => {
    const id = await room();
    // 2,109 rows: one pass deletes at most 2,000 (10 statements of 200).
    const written = await indexRoom(id, unique(), 2100);
    expect(written).toBeGreaterThan(2000);
    await del(id);
    await sevenDaysOn(id);
    await alarmPass(stub(id));
    expect(await erasedAt(id)).toBeNull();
    expect(await indexedFor(id)).toBe(written - 2000);

    await alarmPass(stub(id));
    expect(await erasedAt(id)).not.toBeNull();
    expect(await indexedFor(id)).toBe(0);
  });
});
