import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// PT-11, the kill switch mid-flight (issue 846, docs/spec/PAID-TASKS.md sections 5, 6 and 9; slice P8). This file's pool
// has `PAID_TASKS` off, as the top level does, and a test key. Records that were funded, released, confirmed and sent to review
// while the switch was on are written into the room as they would stand, since nothing can fund a task here. Then, with
// the switch off: new budgets, funding, releases, confirmations and a resume are refused (`payments_off`); reads, the
// operators' queue, nudges, the reconciliation reads, settling a transfer, refunds and (slice P8b) an operator's close
// keep working. Stripe's stand-in answers; no test reaches Stripe. operator-payments.spec.ts holds slice P8 with the switch on.

const BINDINGS = env as any;
let key: any;
const OP = "per_operator_one";
const LEDGER = "paid_tasks_ledger";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

async function assertion(id: string, org: string, admin: boolean) {
  // One clock reading for both times (PR 967).
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org, orgs: [org], admin_orgs: admin ? [org] : [], org_since: { [org]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${++counter}`;
async function api(who: { id: string; org: string; admin?: boolean }, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who.id, who.org, who.admin ?? false) };
  if (method !== "GET") headers["idempotency-key"] = `ks-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
async function nudge(object: string, type: string) {
  const event = { event_id: `evt_${unique()}`, event_type: type, object_id: object, account_id: null };
  const text = JSON.stringify(event);
  // One clock reading for both times (PR 967).
  const now = Math.floor(Date.now() / 1000);
  const signed = await new SignJWT({ kind: "provider_delivery", provider: "stripe", delivery: event.event_id, body_sha256: await sha256(text) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api").setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
  const res = await SELF.fetch("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "x-podster-assertion": signed, "content-type": "application/json" }, body: text });
  expect(res.status).toBe(202);
}
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];
const script = (what: "intent" | "charge", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const hex = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");

const rooms: string[] = [];
afterEach(async () => {
  for (const id of rooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("the switch in the Worker's configuration", () => {
  it("is on for staging alone, for slice P10, and off at the top level, which these tests run on", () => {
    // The owner, 2026-12-05: "turn on PAID_TASKS for staging". This reads the file: a variable set by hand wouldn't show here.
    const wrangler: string = BINDINGS.TEST_WRANGLER;
    const config = JSON.parse(wrangler.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.vars.PAID_TASKS).toBe("false");
    expect(Object.keys(config.env)).toContain("staging");
    for (const [name, environment] of Object.entries(config.env) as [string, any][]) expect(environment.vars?.PAID_TASKS, name).toBe(name === "staging" ? "true" : "false");
    expect(wrangler.match(/"PAID_TASKS"\s*:/g)).toHaveLength(1 + Object.keys(config.env).length);
    expect(BINDINGS.PAID_TASKS).toBe("false");
  });
});

describe("with PAID_TASKS off mid-flight (PT-11)", () => {
  it("refuses new money and releases, and keeps reads, the queue, nudges, reconciliation, settling and refunds working", async () => {
    const n = unique();
    const org = `org_ks_${n}`;
    const owner = { id: `per_KsOwner${n}`, org, admin: true };
    const payee = { id: `per_KsPayee${n}`, org };
    const created = await api(owner, "POST", "/v1/workspaces", { name: "Paid work, switched off" });
    expect(created.status, created.text).toBe(200);
    const room: string = created.body.id;
    rooms.push(room);
    await manualAlarms(stub(room));
    await inRoom(room, (sql) => {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", payee.id, org, owner.id);
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", payee.id, owner.id);
    });
    const task = async () => {
      const made = await api(owner, "POST", `/v1/workspaces/${room}/tasks`, { title: "Write the order page copy", instructions: "Write it.", assignee: payee.id });
      expect(made.status, made.text).toBe(200);
      return made.body.id as string;
    };
    // Four records as the switch found them: funded, released by the payer, confirmed with a transfer whose outcome is
    // unknown, and held for review.
    const [funded, released, confirmed, reviewed, unbudgeted] = [await task(), await task(), await task(), await task(), await task()];
    const pay = { funded: `pay_${hex()}`, released: `pay_${hex()}`, confirmed: `pay_${hex()}`, reviewed: `pay_${hex()}` };
    const intent = `pi_ks${n}`;
    const charge = `ch_ks${n}`;
    const account = `acct_ks${n}`;
    const now = Date.now();
    await inRoom(room, (sql) => {
      sql.exec("UPDATE task SET status = 'accepted' WHERE id IN (?, ?, ?, ?)", funded, released, confirmed, reviewed);
      const record = (id: string, taskId: string, status: string, extra: Record<string, unknown>) => {
        const fields = { id, task_id: taskId, payer_person_id: owner.id, payee_person_id: payee.id, amount_minor: 2500, currency: "usd", fee_minor: 0, status, version: 3, payee_account_id: account, funded_at: now - DAY, created_at: now - 2 * DAY, updated_at: now - DAY, ...extra };
        const names = Object.keys(fields);
        sql.exec(`INSERT INTO task_payment (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, ...Object.values(fields));
      };
      record(pay.funded, funded, "funded", { payment_intent_id: intent, charge_id: charge });
      record(pay.released, released, "release_approved", { release_approved_by: owner.id, release_approved_at: now - HOUR });
      record(pay.confirmed, confirmed, "release_confirmed", { release_approved_by: owner.id, release_approved_at: now - 3 * HOUR, release_confirmed_by: OP, release_confirmed_at: now - 2 * HOUR });
      record(pay.reviewed, reviewed, "needs_review", { review_reason: "funded_thirty_days", payment_intent_id: `${intent}r` });
      sql.exec("INSERT INTO task_payment_transfer (payment_id, attempt, first_called_at, outcome, updated_at) VALUES (?, 1, ?, 'unknown', ?)", pay.confirmed, now - 2 * HOUR, now - 2 * HOUR);
    });
    await runInDurableObject(principal(LEDGER), (_: any, state: any) => {
      state.storage.sql.exec(`CREATE TABLE IF NOT EXISTS payment_ledger (payment_id TEXT PRIMARY KEY CHECK (length(payment_id) = 36 AND substr(payment_id, 1, 4) = 'pay_'),
  workspace_id TEXT NOT NULL CHECK (length(workspace_id) BETWEEN 1 AND 128),
  payer_person_id TEXT NOT NULL CHECK (length(payer_person_id) BETWEEN 1 AND 128),
  payee_person_id TEXT NOT NULL CHECK (length(payee_person_id) BETWEEN 1 AND 128),
  amount_minor INTEGER NOT NULL CHECK (typeof(amount_minor) = 'integer' AND amount_minor > 0),
  open INTEGER NOT NULL CHECK (open IN (0, 1)),
  reserved_at INTEGER NOT NULL, closed_at INTEGER) WITHOUT ROWID`);
      for (const id of Object.values(pay)) {
        state.storage.sql.exec("INSERT INTO payment_ledger (payment_id, workspace_id, payer_person_id, payee_person_id, amount_minor, open, reserved_at, closed_at) VALUES (?, ?, ?, ?, 2500, 1, ?, NULL)", id, room, owner.id, payee.id, now - 2 * DAY);
      }
    });
    await BINDINGS.DB.prepare("INSERT INTO stripe_object_index (object_id, kind, workspace_id, task_id, created_at) VALUES (?, 'payment_intent', ?, ?, ?)").bind(intent, room, funded, now).run();
    await script("intent", { id: intent, status: "succeeded", latest_charge: charge, amount: 2500, currency: "usd" });
    await script("intent", { id: `${intent}r`, status: "succeeded", amount: 2500, currency: "usd" });
    await script("charge", { id: charge, disputed: false });
    const at = (t: string, tail = "") => `/v1/workspaces/${room}/tasks/${t}/payment${tail}`;
    const operator = { id: OP, org: "org_ks_ops" };

    // Refused: a new budget, funding, a release, a confirmation, and taking a record back to funded.
    expect(refused(await api(owner, "PUT", at(unbudgeted), { amount_minor: 2500, currency: "usd", version: null }))).toEqual([404, "payments_off"]);
    expect(refused(await api(owner, "POST", at(funded, "/checkout"), { version: 3 }))).toEqual([404, "payments_off"]);
    expect(refused(await api(owner, "POST", at(funded, "/release"), { version: 3 }))).toEqual([404, "payments_off"]);
    expect(refused(await api(operator, "POST", `/v1/operator/payments/${pay.released}/confirm`, { version: 3 }))).toEqual([404, "payments_off"]);
    expect(refused(await api(operator, "POST", `/v1/operator/payments/${pay.reviewed}/resume`, { version: 3, reason: "reviewed" }))).toEqual([404, "payments_off"]);
    expect((await stripeCalls("path=/v1/transfers")).filter((c) => c.method === "POST" && (c.idempotencyKey ?? "").includes(pay.released))).toEqual([]);
    expect((await stripeCalls("path=/v1/checkout/sessions")).filter((c) => (c.idempotencyKey ?? "").includes(pay.funded))).toEqual([]);

    // Kept: the record's read and the operators' queue.
    const read = await api(owner, "GET", at(funded));
    expect([read.status, read.body?.status], read.text).toEqual([200, "funded"]);
    // The panel's up-front read (slice P9b) keeps answering, and says new money can't go in.
    for (const t of [funded, unbudgeted]) {
      const upfront = await api(owner, "GET", at(t, "/readiness"));
      expect([upfront.status, upfront.body], upfront.text).toEqual([200, { switched_on: false, payee_ready: null }]);
    }
    // A budget on an offered task: with the switch off nothing can be funded, so the payee's readiness isn't said (PR 989's review).
    const budgeted = await task();
    await inRoom(room, (sql) => {
      sql.exec("INSERT INTO task_payment (id, task_id, payer_person_id, amount_minor, currency, fee_minor, status, version, created_at, updated_at) VALUES (?, ?, ?, 2500, 'usd', 0, 'budgeted', 1, ?, ?)", `pay_${hex()}`, budgeted, owner.id, now, now);
    });
    const upfront = await api(owner, "GET", at(budgeted, "/readiness"));
    expect([upfront.status, upfront.body], upfront.text).toEqual([200, { switched_on: false, payee_ready: null }]);
    const queue = await api(operator, "GET", "/v1/operator/payments");
    expect(queue.status, queue.text).toBe(200);
    const listed = queue.body.payments.filter((p: any) => p.workspace_id === room).map((p: any) => p.payment.status).sort();
    expect(listed).toEqual(["needs_review", "release_approved", "release_confirmed"]);

    // Kept: a nudge marks the record due, and the alarm's read reads Stripe and records what it finds.
    await script("charge", { id: charge, disputed: true });
    await nudge(intent, "payment_intent.succeeded");
    await alarmPass(stub(room));
    expect((await stripeCalls(`id=${intent}`)).length).toBeGreaterThan(0);
    const disputed = await inRoom(room, (sql) => ({ ...sql.exec("SELECT status, dispute_status, version FROM task_payment WHERE id = ?", pay.funded).one() }));
    expect([disputed.status, disputed.dispute_status]).toEqual(["disputed", "open"]);

    // Kept: settling a transfer whose outcome is unknown, which only records what Stripe holds (here, nothing).
    const settled = await api(operator, "POST", `/v1/operator/payments/${pay.confirmed}/settle-transfer`, { version: 3 });
    expect([settled.status, settled.body?.status], settled.text).toEqual([200, "transfer_failed"]);
    expect((await stripeCalls("path=/v1/transfers")).filter((c) => c.method === "POST" && (c.idempotencyKey ?? "").includes(pay.confirmed))).toEqual([]);

    // Kept: a refund, from the queue, of the record held for review.
    const refunded = await api(operator, "POST", `/v1/operator/payments/${pay.reviewed}/refund`, { version: 3 });
    expect([refunded.status, refunded.body?.status], refunded.text).toEqual([200, "refund_pending"]);
    expect((await stripeCalls("path=/v1/refunds")).filter((c) => (c.idempotencyKey ?? "").includes(pay.reviewed)).map((c) => c.idempotencyKey)).toEqual([`podster:${pay.reviewed}:refund_1`]);
    await alarmPass(stub(room));
    expect(await inRoom(room, (sql) => sql.exec("SELECT status FROM task_payment WHERE id = ?", pay.reviewed).one().status)).toBe("refunded");

    // Kept (slice P8b): an operator's close, which moves no money, reaches the room and decides there. A record that isn't
    // held for a reason only a close ends is refused by the room, not by the switch.
    const closed = await api(operator, "POST", `/v1/operator/payments/${pay.funded}/close`, { version: disputed.version, reason: "reviewed" });
    expect(refused(closed)).toEqual([409, "payment_locked"]);
  });
});
