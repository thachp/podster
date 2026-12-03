import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// The room's `task_payment` table (issue 846, docs/spec/PAID-TASKS.md section 4.1; slice P2b): room step 86. Nothing
// writes it until slice P5, so this holds only that the step reaches a fresh room and a populated room made before it,
// once, leaving what the room held as it was; that it runs again safely over a row it holds; that a room whose
// migration fails keeps no part of it and answers nothing; and that its rows keep to the record's rules.

const STEP = 86;
const BINDINGS = env as any;
let key: any;
const ORG = "org_tp_room";
const OWNER = { id: "per_TpOwner", org: ORG };
const PAYEE = "per_TpPayee";

async function assertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const get = async (path: string) => (await SELF.fetch(`https://api.internal${path}`, { headers: { "x-podster-assertion": await assertion() } })).status;

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const refuses = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };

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
    headers: { "x-podster-assertion": await assertion(), "content-type": "application/json", "idempotency-key": `tp-key-${++counter}` },
    body: JSON.stringify({ name: "Task payment schema" }),
  });
  expect(made.status).toBe(200);
  const id: string = ((await made.json()) as any).id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

const TASK = "tsk_tp_1";
const OTHER_TASK = "tsk_tp_2";
const PAY = `pay_${"ab".repeat(16)}`;

/** Two tasks, as a room before this step holds them. */
function seed(sql: any) {
  for (const task of [TASK, OTHER_TASK]) {
    sql.exec(
      "INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Task', 'x', ?, ?, 'open', 1, 1, 1)",
      task, OWNER.id, OWNER.id);
  }
}

/** A budgeted record, with `extra` over it. */
function payment(sql: any, extra: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: PAY, task_id: TASK, payer_person_id: OWNER.id, amount_minor: 2500, currency: "usd", fee_minor: 0, status: "budgeted",
    version: 1, created_at: 10, updated_at: 10, ...extra,
  };
  const columns = Object.keys(row);
  sql.exec(`INSERT INTO task_payment (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...Object.values(row));
}

/** What a funded record adds. */
const FUNDED = { status: "funded", payee_person_id: PAYEE, funded_at: 20, checkout_session_id: "cs_test_tp", payment_intent_id: "pi_tp", charge_id: "ch_tp", payee_account_id: "acct_tp" };
/** What the payer's approval adds, and then an operator's confirmation. */
const APPROVED = { ...FUNDED, release_approved_by: OWNER.id, release_approved_at: 30 };
const CONFIRMED = { ...APPROVED, release_confirmed_by: "per_TpOperator", release_confirmed_at: 35 };

const exists = (sql: any) => sql.exec("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'task_payment'").one().n === 1;
const tasks = (sql: any) => sql.exec("SELECT * FROM task ORDER BY id").toArray();

describe(`room schema step ${STEP}, task_payment (PAID-TASKS.md section 4.1)`, () => {
  it("is in a fresh room, empty", async () => {
    const id = await room();
    expect(await inRoom(id, (sql) => ({ exists: exists(sql), rows: sql.exec("SELECT count(*) AS n FROM task_payment").one().n }))).toEqual({ exists: true, rows: 0 });
  });

  it("reaches a populated room made before it once, leaves its tasks as they were, and runs again safely over a row it holds", async () => {
    const id = await room();
    const latest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      seed(sql);
      sql.exec("DROP TABLE task_payment");
      rewindTo(sql, STEP);
      return tasks(sql);
    });
    expect(await inRoom(id, exists)).toBe(false);
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), exists: exists(sql), tasks: tasks(sql), rows: sql.exec("SELECT count(*) AS n FROM task_payment").one().n })))
      .toEqual({ version: latest, exists: true, tasks: before, rows: 0 });
    // Once: the next request finds nothing due, and a row written now is still there after it.
    const rows = await inRoom(id, (sql) => { payment(sql, FUNDED); return sql.exec("SELECT * FROM task_payment").toArray(); });
    expect(await get(`/v1/workspaces/${id}/tasks/${TASK}`)).toBe(200);
    expect(await inRoom(id, (sql) => sql.exec("SELECT * FROM task_payment").toArray())).toEqual(rows);
    // Again, over the row it holds: kept whole.
    await inRoom(id, (sql) => rewindTo(sql, STEP));
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), rows: sql.exec("SELECT * FROM task_payment").toArray(), tasks: tasks(sql) })))
      .toEqual({ version: latest, rows, tasks: before });
  });

  it("fails closed when the room's migration fails: no part of the step is kept, nothing is answered, and it applies once fixed", async () => {
    const id = await room();
    const latest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      seed(sql);
      sql.exec("DROP TABLE task_payment");
      rewindTo(sql, STEP);
      sql.exec("CREATE TABLE fail_migration (x INTEGER)");
      return tasks(sql);
    });
    expect(await get(`/v1/workspaces/${id}`)).toBe(500);
    expect(await get(`/v1/workspaces/${id}/tasks/${TASK}`)).toBe(500);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), exists: exists(sql), tasks: tasks(sql) })))
      .toEqual({ version: STEP - 1, exists: false, tasks: before });
    await inRoom(id, (sql) => sql.exec("DROP TABLE fail_migration"));
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), exists: exists(sql), tasks: tasks(sql) })))
      .toEqual({ version: latest, exists: true, tasks: before });
  });

  it("keeps a record to one a task, its ID's form, US cents, the section 3.1 states, and the facts each state needs", async () => {
    const id = await room();
    const result = await inRoom(id, (sql) => {
      seed(sql);
      // A refused insert keeps nothing, and an accepted one is taken away again, so each try starts from an empty table.
      const tries = (extra: Record<string, unknown>) => refuses(() => {
        payment(sql, extra);
        sql.exec("DELETE FROM task_payment");
      });
      return {
        budgeted: tries({}),
        funded: tries(FUNDED),
        approved: tries({ ...APPROVED, status: "release_approved" }),
        confirmed: tries({ ...CONFIRMED, status: "release_confirmed" }),
        transferred: tries({ ...CONFIRMED, status: "transferred", transfer_id: "tr_tp", transferred_at: 40 }),
        paidOut: tries({ ...CONFIRMED, status: "paid_out", transfer_id: "tr_tp", transferred_at: 40, payout_status: "paid" }),
        transferFailed: tries({ ...CONFIRMED, status: "transfer_failed" }),
        review: tries({ ...FUNDED, status: "needs_review", review_reason: "payee_not_ready" }),
        refunded: tries({ ...FUNDED, status: "refunded", refund_status: "succeeded" }),
        disputed: tries({ ...FUNDED, status: "disputed", dispute_status: "open" }),
        fee: tries({ fee_minor: 1 }),
        approvedWithoutApproval: tries({ ...FUNDED, status: "release_approved" }),
        confirmedWithoutApproval: tries({ ...FUNDED, status: "release_confirmed", release_confirmed_by: "per_TpOperator", release_confirmed_at: 35 }),
        confirmedWithoutConfirmation: tries({ ...APPROVED, status: "release_confirmed" }),
        transferredWithoutConfirmation: tries({ ...APPROVED, status: "transferred", transfer_id: "tr_tp", transferred_at: 40 }),
        transferFailedWithoutConfirmation: tries({ ...APPROVED, status: "transfer_failed" }),
        transferredWithoutTime: tries({ ...CONFIRMED, status: "transferred", transfer_id: "tr_tp" }),
        paidOutWithoutTime: tries({ ...CONFIRMED, status: "paid_out", transfer_id: "tr_tp", payout_status: "paid" }),
        reviewUnfunded: tries({ status: "needs_review", review_reason: "payee_not_ready" }),
        reasonOutsideReview: tries({ ...FUNDED, review_reason: "payee_not_ready" }),
        unknownTask: tries({ task_id: "tsk_tp_missing" }),
        badId: tries({ id: "pay_ABC" }),
        upperHexId: tries({ id: `pay_${"AB".repeat(16)}` }),
        otherPrefix: tries({ id: `pyy_${"ab".repeat(16)}` }),
        zeroAmount: tries({ amount_minor: 0 }),
        realAmount: tries({ amount_minor: 25.5 }),
        textAmount: tries({ amount_minor: "lots" }),
        euro: tries({ currency: "eur" }),
        upperUsd: tries({ currency: "USD" }),
        negativeFee: tries({ fee_minor: -1 }),
        unknownState: tries({ status: "escrowed" }),
        zeroVersion: tries({ version: 0 }),
        selfPayment: tries({ ...FUNDED, payee_person_id: OWNER.id }),
        fundedWithoutTime: tries({ ...FUNDED, funded_at: null }),
        fundedWithoutPayee: tries({ ...FUNDED, payee_person_id: null }),
        budgetedButFunded: tries({ funded_at: 20 }),
        approvedWithoutTime: tries({ ...FUNDED, release_approved_by: OWNER.id }),
        confirmedWithoutWho: tries({ ...FUNDED, release_confirmed_at: 30 }),
        reviewWithoutReason: tries({ ...FUNDED, status: "needs_review" }),
        upperReason: tries({ ...FUNDED, status: "needs_review", review_reason: "Payee" }),
        unknownPayout: tries({ ...FUNDED, payout_status: "sent" }),
        unknownRefund: tries({ ...FUNDED, refund_status: "done" }),
        unknownDispute: tries({ ...FUNDED, dispute_status: "closed" }),
        emptyStripeId: tries({ checkout_session_id: "" }),
        longStripeId: tries({ checkout_session_id: "c".repeat(256) }),
        textTime: tries({ created_at: "now" }),
      };
    });
    expect(result).toEqual({
      budgeted: false, funded: false, approved: false, confirmed: false, transferred: false, paidOut: false, transferFailed: false,
      review: false, refunded: false, disputed: false,
      fee: true, approvedWithoutApproval: true, confirmedWithoutApproval: true, confirmedWithoutConfirmation: true,
      transferredWithoutConfirmation: true, transferFailedWithoutConfirmation: true, transferredWithoutTime: true,
      paidOutWithoutTime: true, reviewUnfunded: true, reasonOutsideReview: true,
      unknownTask: true, badId: true, upperHexId: true, otherPrefix: true, zeroAmount: true, realAmount: true, textAmount: true,
      euro: true, upperUsd: true, negativeFee: true, unknownState: true, zeroVersion: true, selfPayment: true,
      fundedWithoutTime: true, fundedWithoutPayee: true, budgetedButFunded: true, approvedWithoutTime: true, confirmedWithoutWho: true,
      reviewWithoutReason: true, upperReason: true, unknownPayout: true, unknownRefund: true, unknownDispute: true,
      emptyStripeId: true, longStripeId: true, textTime: true,
    });
    // One record a task.
    expect(await inRoom(id, (sql) => {
      payment(sql);
      return [refuses(() => payment(sql, { id: `pay_${"cd".repeat(16)}` })), refuses(() => payment(sql, { id: `pay_${"cd".repeat(16)}`, task_id: OTHER_TASK }))];
    })).toEqual([true, false]);
  });
});
