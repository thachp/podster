import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo } from "./schema-steps.ts";

// Slice P8b (issue 846, docs/spec/PAID-TASKS.md sections 2.4 and 2.5): what must hold before P10 switches paid tasks on.
// This file's pool switches `PAID_TASKS` on (vitest.config.ts). Stripe's stand-in (test/fake-stripe.ts) answers the reads
// and lists a test scripts and records every call, so "nothing was sent" is seen, not assumed. No test reaches Stripe.
// These rooms keep the pilot's own ledger, as operator-payments.spec.ts's do: the operators' actions find rooms through it.
//
// - An operator's close of a record held in review by design: a transfer made from a charge refunded in the Dashboard or
//   charged back by a lost dispute, and a debit that failed after funding with no transfer. It moves no money, ends the
//   review as `refunded` (final), closes the ledger place once, and refuses whatever Stripe's read doesn't support.
// - An operator's refund of a `transfer_failed` record, once Stripe's whole list of its transfers shows none.
// - The ledger applies a record's calls in the room's order: a close overtaken by a reopen changes nothing there.
// - P10's gate: no funded or reviewed record whose task was accepted lacks the acceptance fact (step 102's backfill).

/** Room step 102 (apps/api/src/store.rs): the step this slice adds. */
const P8B_STEP = 102;
/** Room step 105: the step slice P8c adds, its remainder refunds. */
const P8C_STEP = 105;
//   past its deadline each go to review.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OP: Who = { id: "per_operator_one", org: "org_pc_ops" };
const OP_TWO: Who = { id: "per_operator_two", org: "org_pc_ops" };
const AGENT_ORG = "org_pc_agents";
const AGENT: Who = { id: "agt_pc_member", org: AGENT_ORG, kind: "agent" };
const COORDINATOR: Who = { id: "agt_pc_coord", org: AGENT_ORG, kind: "agent" };
const READY = { country: "US", transfers: "active", currently_due: [], past_due: [], disabled_reason: null };
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const LEDGER = "paid_tasks_ledger";

async function assertion(who: Who) {
  // One clock reading for both times (PR 967).
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${++counter}`;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `pc-key-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];
const script = (what: "session" | "intent" | "account" | "refund" | "charge" | "dispute" | "transfer", state: object) =>
  fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const release = (id: string, all = false) => fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id, all }) });
const fault = (id: string, kind: string, times = 1) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, kind, times }) });
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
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

const madeRooms: string[] = [];
const touched: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
  for (const id of touched.splice(0)) await alarmQuiet(principal(id));
  vi.restoreAllMocks();
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_pc_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of [AGENT, COORDINATOR]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

const flag = (person: string, which: "payouts" | "payer", approved = true) =>
  api(OP, "POST", `/v1/operator/people/${person}/${which}`, { approved, reason: "pilot_invite" });

async function readyPayee(org: string): Promise<{ who: Who; account: string }> {
  const who: Who = { id: `per_PcPayee${unique()}`, org };
  touched.push(who.id);
  expect((await flag(who.id, "payouts")).status).toBe(200);
  expect((await api(who, "POST", "/v1/me/payouts/onboarding")).status).toBe(200);
  const account = await runInDurableObject(principal(who.id), (_: any, state: any) => state.storage.sql.exec("SELECT stripe_account_id FROM payout_account").one().stripe_account_id as string);
  await script("account", { id: account, ...READY });
  const standing = await api(who, "GET", "/v1/me/payouts");
  expect(standing.body.readiness, standing.text).toBe("ready");
  return { who, account };
}

type Room = { id: string; owner: Who; admin: Who; payee: Who; account: string };
/** A private room whose owner an operator approved as a payer, with a human admin, a ready payee and the agents. No operator is in it. */
async function room(): Promise<Room> {
  const n = unique();
  const org = `org_pc_${n}`;
  const owner: Who = { id: `per_PcOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Paid closes" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  expect((await flag(owner.id, "payer")).status).toBe(200);
  const admin: Who = { id: `per_PcAdmin${n}`, org };
  const { who: payee, account } = await readyPayee(org);
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    add(payee, "person", "member");
    grant(payee, "all_create");
    add(AGENT, "agent", "member");
    grant(AGENT, "all_create");
    add(COORDINATOR, "agent", "member");
    grant(COORDINATOR, "coordinate");
  });
  return { id, owner, admin, payee, account };
}

const at = (r: Room, tail: string) => `/v1/workspaces/${r.id}${tail}`;
const row = (r: Room, task: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM task_payment WHERE task_id = ?", task).toArray()[0] }) as any);
const ledgerOpen = (pay: string) => runInDurableObject(principal(LEDGER), (_: any, state: any) => state.storage.sql.exec("SELECT open FROM payment_ledger WHERE payment_id = ?", pay).one().open);
const transferRow = (r: Room, pay: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT attempt, outcome FROM task_payment_transfer WHERE payment_id = ?", pay).toArray()[0] }) as any);
const transferPosts = async (pay: string) => (await stripeCalls("path=/v1/transfers")).filter((c) => c.method === "POST" && (c.idempotencyKey ?? "").includes(pay));
const refundPosts = async (pay: string) => (await stripeCalls("path=/v1/refunds")).filter((c) => (c.idempotencyKey ?? "").includes(pay));
const events = (r: Room, type: string) => inRoom(r.id, (sql) => sql.exec("SELECT actor_id FROM event WHERE type = ?", type).toArray().map((e: any) => e.actor_id as string));
const queue = (who: Who = OP, cursor?: string) => api(who, "GET", `/v1/operator/payments${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`);
const ours = async (pay: string) => (await queue()).body.payments.find((p: any) => p.payment.id === pay);
const action = (pay: string, what: "settle-transfer" | "resume" | "refund" | "close", body: object, who: Who = OP, idempotencyKey?: string) =>
  api(who, "POST", `/v1/operator/payments/${pay}/${what}`, body, idempotencyKey);
const confirm = (pay: string, version: number, who: Who = OP) => api(who, "POST", `/v1/operator/payments/${pay}/confirm`, { version });
/** The record's transfer attempt, last sent `ms` ago. */
const quietFor = (r: Room, pay: string, ms: number) => inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_transfer SET updated_at = updated_at - ?, first_called_at = first_called_at - ? WHERE payment_id = ?", ms, ms, pay));
const sweepAt = (r: Room, ms: number) => inRoom(r.id, (sql) => {
  sql.exec("CREATE TABLE IF NOT EXISTS test_payment_now (at INTEGER)");
  sql.exec("DELETE FROM test_payment_now");
  sql.exec("INSERT INTO test_payment_now (at) VALUES (?)", ms);
});

type Funded = { task: string; pay: string; intent: string; charge: string };
/** A no-code task offered to the payee, funded by a card payment Podster read as succeeded, then accepted unless `accept` is false. */
async function funded(r: Room, amount = 2500, accept = true): Promise<Funded> {
  const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Write the order page copy", instructions: "Write it.", assignee: r.payee.id, reviewer: r.admin.id });
  expect([made.status, made.body?.status], made.text).toEqual([200, "offered"]);
  const task = made.body.id as string;
  const set = await api(r.owner, "PUT", at(r, `/tasks/${task}/payment`), { amount_minor: amount, currency: "usd", version: null });
  expect(set.status, set.text).toBe(200);
  const open = await api(r.owner, "POST", at(r, `/tasks/${task}/payment/checkout`), { version: set.body.version });
  expect(open.status, open.text).toBe(200);
  const session = (await row(r, task)).checkout_session_id as string;
  const intent = `pi_pc${unique()}`;
  const charge = `ch_pc${unique()}`;
  await script("session", { id: session, status: "complete", payment_intent: intent });
  await script("intent", { id: intent, status: "succeeded", latest_charge: charge, amount, currency: "usd" });
  await nudge(session, "checkout.session.completed");
  await alarmPass(stub(r.id));
  expect((await row(r, task)).status).toBe("funded");
  if (accept) {
    const accepted = await api(r.payee, "POST", at(r, `/tasks/${task}/accept`), { version: made.body.version });
    expect(accepted.status, accepted.text).toBe(200);
  }
  return { task, pay: set.body.id as string, intent, charge };
}

async function completed(r: Room, f: Funded) {
  const now = await api(r.payee, "GET", at(r, `/tasks/${f.task}`));
  const submitted = await api(r.payee, "POST", at(r, `/tasks/${f.task}/submit`), { version: now.body.task.version, note: "Done." });
  expect(submitted.status, submitted.text).toBe(200);
  const verified = await api(r.admin, "POST", at(r, `/tasks/${f.task}/verify`), { submission_no: 1 });
  expect([verified.status, verified.body?.status], verified.text).toEqual([200, "completed"]);
}

/** A funded, completed task whose release the payer approved. */
async function approved(r: Room) {
  const f = await funded(r);
  await completed(r, f);
  const asked = await api(r.owner, "POST", at(r, `/tasks/${f.task}/payment/release`), { version: (await row(r, f.task)).version });
  expect([asked.status, asked.body?.status], asked.text).toEqual([200, "release_approved"]);
  return { ...f, version: asked.body.version as number };
}

/** An approved release whose confirm's transfer call ended with no answer. `lost` makes the transfer; `status` makes none. */
async function unknownTransfer(r: Room, made: "lost" | "status") {
  const a = await approved(r);
  await fault(`podster:${a.pay}:transfer_1`, made);
  expect(refused(await confirm(a.pay, a.version))).toEqual([502, "provider_unavailable"]);
  expect((await row(r, a.task)).status).toBe("release_confirmed");
  return a;
}

/** An operator's close, with a reason code. */
const close = (pay: string, version: number, reason = "reviewed", who: Who = OP, idempotencyKey?: string) =>
  action(pay, "close", { version, reason }, who, idempotencyKey);
const closeRow = (r: Room, pay: string) => inRoom(r.id, (sql) => sql.exec("SELECT operator_id, reason, ended_review, finding, transfer FROM task_payment_close WHERE payment_id = ?", pay).toArray().map((x: any) => ({ ...x })));
const causeCount = (r: Room, pay: string) => inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment_review_cause WHERE payment_id = ?", pay).one().n);
/** The latest number the ledger applied for a record. */
const ledgerSeq = (pay: string) => runInDurableObject(principal(LEDGER), (_: any, state: any) => state.storage.sql.exec("SELECT seq FROM payment_ledger_seq WHERE payment_id = ?", pay).one().seq as number);
/** A call to the pilot's ledger as a room makes one. */
async function ledgerCall(path: string, body: object) {
  const res = await principal(LEDGER).fetch(`https://principal/internal/${path}`, { method: "POST", body: JSON.stringify(body) });
  expect(res.status).toBe(200);
  return res.json();
}
/** The record's PaymentIntent cancels Podster sent (slice P8b). */
const cancels = async (intent: string) => (await stripeCalls(`path=/v1/payment_intents/${intent}/cancel`)).filter((c) => c.method === "POST");
/** A charge refunded in full in Stripe's Dashboard, by one refund in `status`. */
async function dashboardRefund(charge: string, status: string) {
  const refund = `re_pc${unique()}`;
  await script("charge", { id: charge, amount: 2500, amount_refunded: 2500, refunded: true, status: "succeeded" });
  await script("refund", { id: refund, charge, status, amount: 2500 });
  return refund;
}
/** A funded record whose debit Stripe then reports failed: `needs_review`, `payment_failed_after_funding`, no transfer. */
async function failedAfterFunding(r: Room) {
  const f = await funded(r);
  await script("intent", { id: f.intent, status: "requires_payment_method" });
  await nudge(f.intent, "payment_intent.payment_failed");
  await alarmPass(stub(r.id));
  const held = await row(r, f.task);
  expect([held.status, held.review_reason]).toEqual(["needs_review", "payment_failed_after_funding"]);
  return { ...f, version: held.version as number };
}

describe("an operator's close", () => {
  it("closes a transfer made from a charge refunded in Stripe's Dashboard: final, the ledger closed once, nothing sent", async () => {
    const r = await room();
    const a = await approved(r);
    const done = await confirm(a.pay, a.version);
    expect(done.body?.status, done.text).toBe("transferred");
    const refund = await dashboardRefund(a.charge, "pending");
    await nudge(a.charge, "charge.refunded");
    await alarmPass(stub(r.id));
    const held = await row(r, a.task);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "transfer_outcome_unknown"]);
    expect((await ours(a.pay))?.review_cause).toBe("refunded_outside_podster");
    // Operators only, people only, a known reason and the current version.
    for (const agent of [AGENT, COORDINATOR]) expect(refused(await close(a.pay, held.version, "reviewed", agent))).toEqual([403, "person_only"]);
    for (const who of [r.owner, r.admin, r.payee]) expect(refused(await close(a.pay, held.version, "reviewed", who)), who.id).toEqual([404, "not_found"]);
    for (const body of [{ version: held.version }, { version: held.version, reason: "because" }, { version: held.version, reason: "reviewed", extra: 1 }]) {
      expect(refused(await action(a.pay, "close", body)), JSON.stringify(body)).toEqual([400, "invalid_argument"]);
    }
    expect(refused(await close(a.pay, held.version + 1))).toEqual([409, "version_conflict"]);
    // The Dashboard's refund is still pending, so Stripe doesn't yet show the payer's money back: nothing changes.
    expect(refused(await close(a.pay, held.version))).toEqual([409, "payment_locked"]);
    expect((await row(r, a.task)).version).toBe(held.version);
    expect(await closeRow(r, a.pay)).toEqual([]);
    await script("refund", { id: refund, status: "succeeded" });
    const asked = `pc-close-${unique()}`;
    const closed = await close(a.pay, held.version, "loss_absorbed", OP, asked);
    expect(closed.status, closed.text).toBe(200);
    expect(closed.body).toMatchObject({ status: "refunded", review_reason: null, funded_at: expect.any(Number) });
    const after = await row(r, a.task);
    // The transfer stays where it is: Podster absorbs the loss (section 2.4).
    expect([after.transfer_id, after.due_read_at]).toEqual([held.transfer_id, null]);
    expect(await closeRow(r, a.pay)).toEqual([{ operator_id: OP.id, reason: "loss_absorbed", ended_review: "refunded_outside_podster", finding: "charge_refunded", transfer: "made" }]);
    expect(await causeCount(r, a.pay)).toBe(0);
    expect(await events(r, "payment.closed")).toEqual([OP.id]);
    // The same key answers what it committed; another close finds nothing to close.
    expect((await close(a.pay, held.version, "loss_absorbed", OP, asked)).body.status).toBe("refunded");
    expect(refused(await close(a.pay, after.version))).toEqual([409, "payment_locked"]);
    // Nothing moved: the one transfer the confirm made, and no refund of Podster's.
    expect(await transferPosts(a.pay)).toHaveLength(1);
    expect(await refundPosts(a.pay)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(0);
    expect(await ours(a.pay)).toBeUndefined();
    // Final: the room may be deleted now.
    const read = await api(r.owner, "GET", at(r, ""));
    const deleted = await api(r.owner, "POST", at(r, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Paid closes" });
    expect(deleted.status, deleted.text).toBe(200);
  });

  it("closes a debit that failed after funding with no transfer, once the charge reads failed, and closes the ledger", async () => {
    const r = await room();
    const f = await failedAfterFunding(r);
    // Neither a resume nor a refund ends this review, as before.
    expect(refused(await action(f.pay, "refund", { version: f.version }))).toEqual([409, "payment_locked"]);
    // The charge doesn't say it failed: refused, nothing changes.
    await script("charge", { id: f.charge, amount: 2500, status: "pending" });
    expect(refused(await close(f.pay, f.version))).toEqual([409, "payment_locked"]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(1);
    expect(await cancels(f.intent)).toEqual([]);
    await script("charge", { id: f.charge, status: "failed" });
    // Its PaymentIntent still `requires_payment_method`, so it could be confirmed later: it's canceled first. A cancel that
    // fails answers provider_unavailable and changes nothing.
    await fault(`podster:${f.pay}:cancel_intent`, "status");
    expect(refused(await close(f.pay, f.version))).toEqual([502, "provider_unavailable"]);
    expect([(await row(r, f.task)).status, (await row(r, f.task)).version]).toEqual(["needs_review", f.version]);
    expect(await closeRow(r, f.pay)).toEqual([]);
    const closed = await close(f.pay, f.version);
    expect(closed.status, closed.text).toBe(200);
    expect(closed.body).toMatchObject({ status: "refunded", review_reason: null, transferred_at: null });
    // Canceled under the record's key, the same key both times, and read back as canceled before the close.
    expect((await cancels(f.intent)).map((c) => c.idempotencyKey)).toEqual([`podster:${f.pay}:cancel_intent`, `podster:${f.pay}:cancel_intent`]);
    expect(await closeRow(r, f.pay)).toEqual([{ operator_id: OP.id, reason: "reviewed", ended_review: "payment_failed_after_funding", finding: "payment_failed", transfer: "none" }]);
    expect(await transferPosts(f.pay)).toEqual([]);
    expect(await refundPosts(f.pay)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
    // Everyone who may read the task sees it isn't funded.
    expect((await api(r.payee, "GET", at(r, `/tasks/${f.task}`))).body.payment).toEqual({ paid: true, funded: false });
  });

  it("refuses when Stripe holds a transfer the record doesn't, and a record held for anything else", async () => {
    const r = await room();
    const f = await failedAfterFunding(r);
    await script("charge", { id: f.charge, amount: 2500, status: "failed" });
    await script("transfer", { key: `by-hand-${f.pay}`, id: `tr_pc${unique()}`, amount: 2500, currency: "usd", destination: r.account, source_transaction: f.charge, transfer_group: f.pay });
    expect(refused(await close(f.pay, f.version))).toEqual([409, "transfer_unclear"]);
    // Nothing was canceled for a close Stripe's list doesn't support.
    expect(await cancels(f.intent)).toEqual([]);
    const after = await row(r, f.task);
    expect([after.status, after.review_reason, after.version]).toEqual(["needs_review", "payment_failed_after_funding", f.version]);
    expect(await closeRow(r, f.pay)).toEqual([]);
    // A record held for a review a resume or a refund ends is never closed, and nothing is asked of Stripe for it.
    const other = await funded(r);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET funded_at = funded_at - ? WHERE id = ?", 31 * DAY, other.pay));
    await sweepAt(r, Date.now());
    await alarmPass(stub(r.id));
    const held = await row(r, other.task);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "funded_thirty_days"]);
    const before = (await stripeCalls(`id=${other.charge}`)).length;
    expect(refused(await close(other.pay, held.version))).toEqual([409, "payment_locked"]);
    expect((await stripeCalls(`id=${other.charge}`)).length).toBe(before);
  });

  it("closes a transfer made from a charge the payer took back by a lost dispute, once no dispute on it is open", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "lost");
    const dispute = `dp_pc${unique()}`;
    await script("charge", { id: a.charge, disputed: true, amount: 2500, status: "succeeded" });
    await script("dispute", { id: dispute, charge: a.charge, payment_intent: a.intent, status: "lost", amount: 1500 });
    await nudge(dispute, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    await quietFor(r, a.pay, 2 * HOUR);
    const settled = await action(a.pay, "settle-transfer", { version: (await row(r, a.task)).version });
    expect(settled.body, settled.text).toMatchObject({ status: "needs_review", review_reason: "dispute_lost" });
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(1);
    // A lost dispute for part of the charge (1500 of 2500) gives the payer only that part back: refused, nothing changes.
    expect(refused(await close(a.pay, settled.body.version))).toEqual([409, "payment_locked"]);
    expect(await closeRow(r, a.pay)).toEqual([]);
    expect((await row(r, a.task)).version).toBe(settled.body.version);
    // A second dispute on the charge, for the rest, still open: refused.
    const second = `dp_pc${unique()}`;
    await script("dispute", { id: second, charge: a.charge, payment_intent: a.intent, status: "needs_response", amount: 1000 });
    expect(refused(await close(a.pay, settled.body.version))).toEqual([409, "payment_locked"]);
    await script("dispute", { id: second, status: "lost" });
    const closed = await close(a.pay, settled.body.version, "loss_absorbed");
    expect(closed.status, closed.text).toBe(200);
    expect(closed.body).toMatchObject({ status: "refunded", review_reason: null, dispute_status: "lost" });
    expect(await closeRow(r, a.pay)).toEqual([{ operator_id: OP.id, reason: "loss_absorbed", ended_review: "dispute_lost", finding: "dispute_lost", transfer: "made" }]);
    expect(await transferPosts(a.pay)).toHaveLength(1);
    expect(await refundPosts(a.pay)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(0);
  });
});

describe("an operator's refund of a transfer_failed record", () => {
  /** A release an operator confirmed whose transfer Stripe refused. */
  async function transferFailed(r: Room) {
    const a = await approved(r);
    await fault(`podster:${a.pay}:transfer_1`, "declined");
    const failed = await confirm(a.pay, a.version);
    expect(failed.body?.status, failed.text).toBe("transfer_failed");
    return { ...a, version: failed.body.version as number };
  }

  it("refunds by P7's rules once Stripe's whole list shows no transfer, and closes the ledger", async () => {
    const r = await room();
    const a = await transferFailed(r);
    // The payer's own route stays closed after a confirmed release.
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${a.task}/payment/refund`), { version: a.version }))).toEqual([409, "payment_locked"]);
    // Too soon after the refused call.
    expect(refused(await action(a.pay, "refund", { version: a.version }))).toEqual([409, "transfer_unclear"]);
    await quietFor(r, a.pay, 2 * HOUR);
    expect(refused(await action(a.pay, "refund", { version: a.version + 1 }))).toEqual([409, "version_conflict"]);
    // A list that fails changes nothing.
    await fault(a.pay, "status");
    expect(refused(await action(a.pay, "refund", { version: a.version }))).toEqual([502, "provider_unavailable"]);
    expect(await refundPosts(a.pay)).toEqual([]);
    const done = await action(a.pay, "refund", { version: a.version });
    expect([done.status, done.body?.status], done.text).toEqual([200, "refund_pending"]);
    expect((await refundPosts(a.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${a.pay}:refund_1`]);
    const cause = await inRoom(r.id, (sql) => sql.exec("SELECT cause, requested_by FROM task_payment_refund WHERE payment_id = ?", a.pay).one());
    expect({ ...cause }).toEqual({ cause: "operator", requested_by: OP.id });
    await alarmPass(stub(r.id));
    expect((await row(r, a.task)).status).toBe("refunded");
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(0);
    expect(await transferPosts(a.pay)).toHaveLength(1);
  });

  it("refuses when Stripe's list holds a transfer, and sends no refund", async () => {
    const r = await room();
    const a = await transferFailed(r);
    await quietFor(r, a.pay, 2 * HOUR);
    await script("transfer", { key: `by-hand-${a.pay}`, id: `tr_pc${unique()}`, amount: 2500, currency: "usd", destination: r.account, source_transaction: a.charge, transfer_group: a.pay });
    expect(refused(await action(a.pay, "refund", { version: a.version }))).toEqual([409, "transfer_unclear"]);
    const after = await row(r, a.task);
    expect([after.status, after.version]).toEqual(["transfer_failed", a.version]);
    expect(await refundPosts(a.pay)).toEqual([]);
  });
});

describe("the ledger's order", () => {
  it("leaves the reservation open when a close sent before a reopen reaches the ledger after it", async () => {
    const r = await room();
    const f = await funded(r);
    const asked = await action(f.pay, "refund", { version: (await row(r, f.task)).version });
    expect([asked.status, asked.body?.status], asked.text).toEqual([200, "refund_pending"]);
    const refund = (await inRoom(r.id, (sql) => sql.exec("SELECT refund_id FROM task_payment_refund WHERE payment_id = ?", f.pay).one())).refund_id as string;
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
    const closedAt = await ledgerSeq(f.pay);
    // The refund then fails: the money is Podster's again, and the room reopens the reservation, numbered after the close.
    await script("refund", { id: refund, status: "failed" });
    await nudge(refund, "refund.failed");
    await alarmPass(stub(r.id));
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(1);
    const reopenedAt = await ledgerSeq(f.pay);
    expect(reopenedAt).toBeGreaterThan(closedAt);
    // The race: an overlapping pass sent the close, and it reaches the ledger only now. Overtaken, it changes nothing.
    expect(await ledgerCall("payment-ledger-close", { payment_id: f.pay, seq: closedAt })).toEqual({ closed: false, overtaken: true });
    // Nor does a close with no number, as one sent before the ledger kept them would be.
    expect(await ledgerCall("payment-ledger-close", { payment_id: f.pay })).toEqual({ closed: false, overtaken: true });
    expect(await ledgerOpen(f.pay)).toBe(1);
    expect(await ledgerSeq(f.pay)).toBe(reopenedAt);
    // The room owes the ledger nothing more for it.
    const owed = await inRoom(r.id, (sql) => ({
      closes: sql.exec("SELECT count(*) AS n FROM payment_ledger_close_owed WHERE payment_id = ?", f.pay).one().n,
      reopens: sql.exec("SELECT count(*) AS n FROM payment_ledger_reopen_owed WHERE payment_id = ?", f.pay).one().n,
      order: { ...sql.exec("SELECT last_seq, owed_seq FROM payment_ledger_order WHERE payment_id = ?", f.pay).one() },
    }));
    expect(owed).toEqual({ closes: 0, reopens: 0, order: { last_seq: reopenedAt, owed_seq: null } });
  });

  it("numbers the reserve at checkout, and refuses a reserve or close overtaken at the ledger", async () => {
    const r = await room();
    const f = await funded(r);
    // The reserve at checkout was numbered: the ledger holds the room's number for the record.
    const reserved = await ledgerSeq(f.pay);
    expect(reserved).toBeGreaterThanOrEqual(1);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT last_seq FROM payment_ledger_order WHERE payment_id = ?", f.pay).one().last_seq)).toBe(reserved);
    // A later close applies; an earlier one after it doesn't; an overtaken reserve is refused, which fails closed.
    expect(await ledgerCall("payment-ledger-close", { payment_id: f.pay, seq: reserved + 5 })).toEqual({ closed: true });
    expect(await ledgerCall("payment-ledger-reopen", { payment_id: f.pay, seq: reserved + 4 })).toEqual({ reopened: false, overtaken: true });
    expect(await ledgerOpen(f.pay)).toBe(0);
    const late = await ledgerCall("payment-ledger-reserve", { payment_id: f.pay, workspace_id: r.id, payer: r.owner.id, payee: r.payee.id, amount_minor: 2500, seq: reserved + 1 });
    expect(late).toEqual({ reserved: false });
    expect(await ledgerOpen(f.pay)).toBe(0);
    // A reopen carrying a later number applies.
    expect(await ledgerCall("payment-ledger-reopen", { payment_id: f.pay, seq: reserved + 6 })).toEqual({ reopened: true });
    expect(await ledgerOpen(f.pay)).toBe(1);
  });
});

describe("P10's gate: the acceptance fact", () => {
  it("gives a funded record whose task was accepted the fact it lacks, and none to one never accepted", async () => {
    const r = await room();
    const accepted = await funded(r);
    // Funded and offered, never accepted.
    const offered = await funded(r, 2500, false);
    expect((await row(r, offered.task)).status).toBe("funded");
    // As a record from before step 99 would be: accepted, with no fact.
    const event = await inRoom(r.id, (sql) => {
      sql.exec("DELETE FROM task_payment_acceptance WHERE payment_id = ?", accepted.pay);
      return sql.exec("SELECT min(created_at) AS at FROM event WHERE task_id = ? AND type = 'task.accepted'", accepted.task).one().at as number;
    });
    await inRoom(r.id, (sql) => rewindTo(sql, P8B_STEP));
    expect((await api(r.owner, "GET", at(r, ""))).status).toBe(200);
    const facts = await inRoom(r.id, (sql) => sql.exec("SELECT payment_id, accepted_at FROM task_payment_acceptance").toArray().map((x: any) => ({ ...x })));
    expect(facts).toEqual([{ payment_id: accepted.pay, accepted_at: event }]);
    // The gate itself: no funded or reviewed record whose task the room's events show accepted under its funding lacks it.
    const missing = await inRoom(r.id, (sql) => sql.exec(`SELECT count(*) AS n FROM task_payment p WHERE p.status IN ('funded', 'needs_review')
      AND EXISTS (SELECT 1 FROM event e WHERE e.task_id = p.task_id AND e.type = 'task.accepted' AND e.created_at >= p.funded_at)
      AND NOT EXISTS (SELECT 1 FROM task_payment_acceptance a WHERE a.payment_id = p.id)`).one().n);
    expect(missing).toBe(0);
    // Running the step again changes nothing.
    await inRoom(r.id, (sql) => rewindTo(sql, P8B_STEP));
    expect((await api(r.owner, "GET", at(r, ""))).status).toBe(200);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment_acceptance").one().n)).toBe(1);
  });
});

describe("money after a close", () => {
  it("sends a record closed as a failed debit back to review if its PaymentIntent reads succeeded, and counts it again", async () => {
    const r = await room();
    const f = await failedAfterFunding(r);
    await script("charge", { id: f.charge, amount: 2500, status: "failed" });
    const closed = await close(f.pay, f.version);
    expect(closed.body?.status, closed.text).toBe("refunded");
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
    // A canceled PaymentIntent can't be paid; were money to arrive all the same, the next read notices it.
    await script("intent", { id: f.intent, status: "succeeded" });
    await nudge(f.intent, "payment_intent.succeeded");
    await alarmPass(stub(r.id));
    const held = await row(r, f.task);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "paid_after_close"]);
    expect(await events(r, "payment.needs_review")).toContain("podster");
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(1);
    // It's on the queue, never resumed or closed again; an operator may refund it.
    expect((await ours(f.pay))?.payment.review_reason).toBe("paid_after_close");
    expect(refused(await close(f.pay, held.version))).toEqual([409, "payment_locked"]);
    expect(refused(await action(f.pay, "resume", { version: held.version, reason: "reviewed" }))).toEqual([409, "payment_locked"]);
    // A record closed as a Dashboard refund isn't touched by a read: its PaymentIntent succeeded long before.
    const a = await approved(r);
    expect((await confirm(a.pay, a.version)).body?.status).toBe("transferred");
    await dashboardRefund(a.charge, "succeeded");
    await nudge(a.charge, "charge.refunded");
    await alarmPass(stub(r.id));
    const reviewed = await row(r, a.task);
    expect((await close(a.pay, reviewed.version)).body?.status).toBe("refunded");
    await nudge(a.intent, "payment_intent.succeeded");
    await alarmPass(stub(r.id));
    expect((await row(r, a.task)).status).toBe("refunded");
  });
});

describe("a lost dispute for part of the charge (P8's own accounting)", () => {
  it("sends a record before any transfer to review for dispute_lost, refunds nothing, and keeps its ledger place", async () => {
    const r = await room();
    const f = await funded(r);
    const dispute = `dp_pc${unique()}`;
    await script("charge", { id: f.charge, disputed: true, amount: 2500 });
    await script("dispute", { id: dispute, charge: f.charge, payment_intent: f.intent, status: "needs_response", amount: 1000 });
    await nudge(dispute, "charge.dispute.created");
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("disputed");
    await script("dispute", { id: dispute, status: "lost" });
    await nudge(dispute, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    // Only 1000 of 2500 went back to the payer: not refund accounting.
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "dispute_lost", dispute_status: "lost" });
    expect(await refundPosts(f.pay)).toEqual([]);
    expect(await transferPosts(f.pay)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(1);
    // It's on the operators' queue, held for the lost dispute.
    expect((await ours(f.pay))?.payment.review_reason).toBe("dispute_lost");
  });

  it("keeps a record with no transfer in review when settling finds none, and the lost amount doesn't cover the charge", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "status");
    const dispute = `dp_pc${unique()}`;
    await script("charge", { id: a.charge, disputed: true, amount: 2500 });
    await script("dispute", { id: dispute, charge: a.charge, payment_intent: a.intent, status: "lost", amount: 1000 });
    await nudge(dispute, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    const held = await row(r, a.task);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "transfer_outcome_unknown"]);
    expect((await ours(a.pay))?.review_cause).toBe("dispute_lost");
    await quietFor(r, a.pay, 2 * HOUR);
    const settled = await action(a.pay, "settle-transfer", { version: held.version });
    expect(settled.status, settled.text).toBe(200);
    // None made is recorded; the partial lost dispute keeps it in review, never refunded.
    expect(settled.body).toMatchObject({ status: "needs_review", review_reason: "dispute_lost", transferred_at: null });
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "failed" });
    expect(await refundPosts(a.pay)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(1);
  });
});

// Slice P8c (issue 846, PAID-TASKS.md section 2.4): what must hold before P10 beyond P8b. An operator's refund of what a
// partly lost dispute left the payer short, on a record with no transfer, and a close of a record with no transfer held
// for a charge refunded in Stripe's Dashboard or one for another amount.

/** The record's remainder refunds kept beside their attempts (room step 105). */
const remainderRows = (r: Room, pay: string) => inRoom(r.id, (sql) => sql.exec("SELECT attempt, operator_id, charge_minor, lost_minor, refunded_minor, amount_minor FROM task_payment_remainder WHERE payment_id = ? ORDER BY attempt", pay).toArray().map((x: any) => ({ ...x })));
const remainder = (pay: string, version: number, who: Who = OP, idempotencyKey?: string) =>
  api(who, "POST", `/v1/operator/payments/${pay}/refund-remainder`, { version }, idempotencyKey);
/** A funded, accepted record whose charge a dispute took back 1000 of 2500 of: `needs_review`, `dispute_lost`, no transfer. */
async function partlyLost(r: Room) {
  const f = await funded(r);
  const dispute = `dp_pc${unique()}`;
  await script("charge", { id: f.charge, disputed: true, amount: 2500, currency: "usd", status: "succeeded" });
  await script("dispute", { id: dispute, charge: f.charge, payment_intent: f.intent, status: "needs_response", amount: 1000 });
  await nudge(dispute, "charge.dispute.created");
  await alarmPass(stub(r.id));
  await script("dispute", { id: dispute, status: "lost" });
  await nudge(dispute, "charge.dispute.closed");
  await alarmPass(stub(r.id));
  const held = await row(r, f.task);
  expect([held.status, held.review_reason, held.dispute_status, held.transfer_id]).toEqual(["needs_review", "dispute_lost", "lost", null]);
  return { ...f, dispute, version: held.version as number };
}

describe("an operator's refund of a partly lost dispute's remainder", () => {
  it("refunds only what neither the lost dispute nor an earlier refund covers, then ends refunded once Stripe shows the payer whole", async () => {
    const r = await room();
    const f = await partlyLost(r);
    // Neither a full refund nor a close ends this review.
    expect(refused(await action(f.pay, "refund", { version: f.version }))).toEqual([409, "payment_locked"]);
    expect(refused(await close(f.pay, f.version))).toEqual([409, "payment_locked"]);
    // Operators only, people only, exactly the version.
    for (const agent of [AGENT, COORDINATOR]) expect(refused(await remainder(f.pay, f.version, agent))).toEqual([403, "person_only"]);
    for (const who of [r.owner, r.admin, r.payee]) expect(refused(await remainder(f.pay, f.version, who)), who.id).toEqual([404, "not_found"]);
    for (const body of [{}, { version: f.version, reason: "reviewed" }]) {
      expect(refused(await api(OP, "POST", `/v1/operator/payments/${f.pay}/refund-remainder`, body)), JSON.stringify(body)).toEqual([400, "invalid_argument"]);
    }
    expect(refused(await remainder(f.pay, f.version + 1))).toEqual([409, "version_conflict"]);
    // A refund made in Stripe's Dashboard, still pending: Stripe doesn't settle what the payer holds, so nothing is sent.
    const outside = `re_pc${unique()}`;
    await script("charge", { id: f.charge, amount_refunded: 500 });
    await script("refund", { id: outside, charge: f.charge, status: "pending", amount: 500 });
    expect(refused(await remainder(f.pay, f.version))).toEqual([409, "payment_locked"]);
    expect(await refundPosts(f.pay)).toEqual([]);
    // A second dispute on the charge, still open: refused too.
    const second = `dp_pc${unique()}`;
    await script("refund", { id: outside, status: "succeeded" });
    await script("dispute", { id: second, charge: f.charge, payment_intent: f.intent, status: "needs_response", amount: 200 });
    expect(refused(await remainder(f.pay, f.version))).toEqual([409, "payment_locked"]);
    await script("dispute", { id: second, status: "won" });
    // The room's read sees the Dashboard's refund: the record is held for it now, and the remainder is still what's left.
    await nudge(f.charge, "charge.refunded");
    await alarmPass(stub(r.id));
    const held = await row(r, f.task);
    expect([held.status, held.review_reason, held.dispute_status]).toEqual(["needs_review", "refunded_outside_podster", "lost"]);
    expect(await ledgerOpen(f.pay)).toBe(1);
    const asked = `pc-remainder-${unique()}`;
    const started = await remainder(f.pay, held.version, OP, asked);
    expect(started.status, started.text).toBe(200);
    expect(started.body).toMatchObject({ status: "refund_pending", refund_status: "pending", review_reason: null });
    // One refund of 2500 - 1000 - 500, of the task's PaymentIntent, under the record's first refund key.
    const posts = await refundPosts(f.pay);
    expect(posts.map((c) => c.idempotencyKey)).toEqual([`podster:${f.pay}:refund_1`]);
    expect(Object.fromEntries(new URLSearchParams(posts[0].body))).toEqual({ payment_intent: f.intent, amount: "1000" });
    expect(await remainderRows(r, f.pay)).toEqual([{ attempt: 1, operator_id: OP.id, charge_minor: 2500, lost_minor: 1000, refunded_minor: 500, amount_minor: 1000 }]);
    expect(await events(r, "payment.refund_requested")).toEqual([OP.id]);
    // The same key answers what it committed; a second ask finds a refund under way.
    expect((await remainder(f.pay, held.version, OP, asked)).body.status).toBe("refund_pending");
    expect(refused(await remainder(f.pay, (await row(r, f.task)).version))).toEqual([409, "payment_locked"]);
    expect(await refundPosts(f.pay)).toHaveLength(1);
    // Read back as succeeded, with the charge showing the payer whole: refunded, final, the ledger closed once.
    await alarmPass(stub(r.id));
    const after = await row(r, f.task);
    expect([after.status, after.refund_status, after.dispute_status, after.transfer_id]).toEqual(["refunded", "succeeded", "lost", null]);
    expect(await events(r, "payment.refunded")).toEqual(["podster"]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
    expect(await ours(f.pay)).toBeUndefined();
    expect(await transferPosts(f.pay)).toEqual([]);
    // Final: the room may be deleted now.
    const read = await api(r.owner, "GET", at(r, ""));
    const deleted = await api(r.owner, "POST", at(r, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Paid closes" });
    expect(deleted.status, deleted.text).toBe(200);
  });

  it("tries again as a new attempt after Stripe refuses, never in full, and waits until the charge shows the payer whole", async () => {
    const r = await room();
    const f = await partlyLost(r);
    await fault(`podster:${f.pay}:refund_1`, "declined");
    const first = await remainder(f.pay, f.version);
    expect(first.status, first.text).toBe(200);
    const failed = await row(r, f.task);
    expect([failed.status, failed.review_reason, failed.refund_status]).toEqual(["needs_review", "refund_failed", "failed"]);
    // A full refund of a charge the payer took some of back is never made, by anyone.
    expect(refused(await action(f.pay, "refund", { version: failed.version }))).toEqual([409, "payment_locked"]);
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${f.task}/payment/refund`), { version: failed.version }))).toEqual([409, "payment_locked"]);
    const again = await remainder(f.pay, failed.version);
    expect(again.status, again.text).toBe(200);
    expect((await refundPosts(f.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${f.pay}:refund_1`, `podster:${f.pay}:refund_2`]);
    expect((await remainderRows(r, f.pay)).map((x: any) => [x.attempt, x.amount_minor])).toEqual([[1, 1500], [2, 1500]]);
    // Stripe's charge doesn't yet show the refund: the record waits, still counted, and is read again.
    await script("charge", { id: f.charge, amount_refunded: 0 });
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refund_pending");
    expect(await ledgerOpen(f.pay)).toBe(1);
    await script("charge", { id: f.charge, amount_refunded: 1500 });
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET due_read_at = 1 WHERE id = ?", f.pay));
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
    // Step 105 runs again safely, keeping what it holds.
    await inRoom(r.id, (sql) => rewindTo(sql, P8C_STEP));
    expect((await api(r.owner, "GET", at(r, ""))).status).toBe(200);
    expect(await remainderRows(r, f.pay)).toHaveLength(2);
  });

  it("refuses when Stripe holds a transfer for the record, and a record held for anything else, sending nothing", async () => {
    const r = await room();
    const f = await partlyLost(r);
    await script("transfer", { key: `by-hand-${f.pay}`, id: `tr_pc${unique()}`, amount: 2500, currency: "usd", destination: r.account, source_transaction: f.charge, transfer_group: f.pay });
    expect(refused(await remainder(f.pay, f.version))).toEqual([409, "transfer_unclear"]);
    expect([(await row(r, f.task)).status, (await row(r, f.task)).version]).toEqual(["needs_review", f.version]);
    // No lost dispute: a debit that failed after funding is a close's, never a remainder's.
    const g = await failedAfterFunding(r);
    expect(refused(await remainder(g.pay, g.version))).toEqual([409, "payment_locked"]);
    expect(await refundPosts(f.pay)).toEqual([]);
    expect(await refundPosts(g.pay)).toEqual([]);
    expect(await remainderRows(r, f.pay)).toEqual([]);
  });
});

describe("a remainder's refund and what changes around it (PR 990's security review)", () => {
  it("leaves a refund that failed out of the sums, as Stripe leaves it out of amount_refunded", async () => {
    const r = await room();
    const f = await partlyLost(r);
    // A refund made in Stripe's Dashboard that failed: still listed, refunded nothing.
    await script("refund", { id: `re_pc${unique()}`, charge: f.charge, status: "failed", amount: 700 });
    const started = await remainder(f.pay, f.version);
    expect(started.status, started.text).toBe(200);
    expect(Object.fromEntries(new URLSearchParams((await refundPosts(f.pay))[0].body))).toEqual({ payment_intent: f.intent, amount: "1500" });
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
  });

  it("lets the attempt go uncalled when the charge's refunds change before the call, and answers payment_locked", async () => {
    const r = await room();
    const f = await partlyLost(r);
    // The remainder's own read of the charge is held; a refund in Stripe's Dashboard lands meanwhile, after that read.
    const reads = async () => (await stripeCalls(`id=${f.charge}`)).filter((c) => c.path === `/v1/charges/${f.charge}`).length;
    const before = await reads();
    await fault(f.charge, "hold");
    const asking = remainder(f.pay, f.version);
    await vi.waitFor(async () => expect(await reads()).toBeGreaterThan(before), { timeout: 10_000 });
    await script("charge", { id: f.charge, amount_refunded: 400 });
    await release(f.charge);
    expect(refused(await asking)).toEqual([409, "payment_locked"]);
    // Nothing was sent; the attempt made nothing, and the record waits for an operator who reads Stripe afresh.
    expect(await refundPosts(f.pay)).toEqual([]);
    const held = await row(r, f.task);
    expect([held.status, held.review_reason, held.refund_status]).toEqual(["needs_review", "refund_failed", "failed"]);
    expect(await remainderRows(r, f.pay)).toEqual([{ attempt: 1, operator_id: OP.id, charge_minor: 2500, lost_minor: 1000, refunded_minor: 0, amount_minor: 1500 }]);
    expect(await ledgerOpen(f.pay)).toBe(1);
  });

  it("replays an attempt of unknown outcome only while the charge says what it said, and otherwise holds it for review", async () => {
    const r = await room();
    const kept = await partlyLost(r);
    const moved = await partlyLost(r);
    for (const f of [kept, moved]) {
      await fault(`podster:${f.pay}:refund_1`, "status");
      expect((await remainder(f.pay, f.version)).status).toBe(200);
      expect((await row(r, f.task)).status).toBe("refund_pending");
    }
    // A refund in Stripe's Dashboard on one of them while the outcome isn't known.
    await script("charge", { id: moved.charge, amount_refunded: 300 });
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_refund SET next_call_at = 1"));
    await alarmPass(stub(r.id));
    // Unchanged: replayed under the same key, made, read back, refunded.
    expect((await refundPosts(kept.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${kept.pay}:refund_1`, `podster:${kept.pay}:refund_1`]);
    await alarmPass(stub(r.id));
    expect((await row(r, kept.task)).status).toBe("refunded");
    // Changed: no replay, since the first call may have made a refund; held for review.
    expect(await refundPosts(moved.pay)).toHaveLength(1);
    const held = await row(r, moved.task);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "refund_outcome_unknown"]);
    expect(refused(await remainder(moved.pay, held.version))).toEqual([409, "payment_locked"]);
  });

  it("opens a lost dispute again when a new dispute opens on the charge, refusing the remainder and a close", async () => {
    const r = await room();
    const f = await partlyLost(r);
    const second = `dp_pc${unique()}`;
    await script("dispute", { id: second, charge: f.charge, payment_intent: f.intent, status: "needs_response", amount: 500 });
    await nudge(second, "charge.dispute.created");
    await alarmPass(stub(r.id));
    const held = await row(r, f.task);
    expect([held.status, held.dispute_status]).toEqual(["needs_review", "open"]);
    expect(await events(r, "payment.disputed")).toHaveLength(2);
    expect(refused(await remainder(f.pay, held.version))).toEqual([409, "payment_locked"]);
    expect(refused(await close(f.pay, held.version))).toEqual([409, "payment_locked"]);
    expect(await refundPosts(f.pay)).toEqual([]);
  });
});

describe("a close with no transfer made (slice P8c)", () => {
  it("closes a record held for a charge refunded in Stripe's Dashboard once every refund settled, moving nothing", async () => {
    const r = await room();
    const f = await funded(r);
    const refund = await dashboardRefund(f.charge, "pending");
    await nudge(f.charge, "charge.refunded");
    await alarmPass(stub(r.id));
    const held = await row(r, f.task);
    expect([held.status, held.review_reason, held.transfer_id]).toEqual(["needs_review", "refunded_outside_podster", null]);
    // Still pending at Stripe: refused, nothing changes.
    expect(refused(await close(f.pay, held.version))).toEqual([409, "payment_locked"]);
    await script("refund", { id: refund, status: "succeeded" });
    const closed = await close(f.pay, held.version, "reviewed");
    expect(closed.status, closed.text).toBe(200);
    expect(closed.body).toMatchObject({ status: "refunded", review_reason: null, transferred_at: null });
    expect(await closeRow(r, f.pay)).toEqual([{ operator_id: OP.id, reason: "reviewed", ended_review: "refunded_outside_podster", finding: "charge_refunded", transfer: "none" }]);
    expect(await refundPosts(f.pay)).toEqual([]);
    expect(await transferPosts(f.pay)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
  });

  it("closes a record held for a lost dispute only once the lost amounts and settled refunds cover the whole charge", async () => {
    const r = await room();
    const f = await partlyLost(r);
    // 1000 of 2500 lost: the payer isn't whole, refused, nothing changes.
    expect(refused(await close(f.pay, f.version))).toEqual([409, "payment_locked"]);
    // The rest refunded in Stripe's Dashboard, still pending: refused.
    const outside = `re_pc${unique()}`;
    await script("charge", { id: f.charge, amount_refunded: 1500 });
    await script("refund", { id: outside, charge: f.charge, status: "pending", amount: 1500 });
    expect(refused(await close(f.pay, f.version))).toEqual([409, "payment_locked"]);
    expect([(await row(r, f.task)).status, (await row(r, f.task)).version]).toEqual(["needs_review", f.version]);
    await script("refund", { id: outside, status: "succeeded" });
    const closed = await close(f.pay, f.version, "reviewed");
    expect(closed.status, closed.text).toBe(200);
    expect(closed.body).toMatchObject({ status: "refunded", review_reason: null, dispute_status: "lost", transferred_at: null });
    expect(await closeRow(r, f.pay)).toEqual([{ operator_id: OP.id, reason: "reviewed", ended_review: "dispute_lost", finding: "dispute_lost", transfer: "none" }]);
    expect(await refundPosts(f.pay)).toEqual([]);
    expect(await transferPosts(f.pay)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
  });

  it("closes a record whose charge was for another amount once Stripe shows it refunded in full", async () => {
    const r = await room();
    const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Write the order page copy", instructions: "Write it.", assignee: r.payee.id, reviewer: r.admin.id });
    expect(made.status, made.text).toBe(200);
    const task = made.body.id as string;
    const set = await api(r.owner, "PUT", at(r, `/tasks/${task}/payment`), { amount_minor: 2500, currency: "usd", version: null });
    const open = await api(r.owner, "POST", at(r, `/tasks/${task}/payment/checkout`), { version: set.body.version });
    expect(open.status, open.text).toBe(200);
    const session = (await row(r, task)).checkout_session_id as string;
    const intent = `pi_pc${unique()}`;
    const charge = `ch_pc${unique()}`;
    await script("session", { id: session, status: "complete", payment_intent: intent });
    await script("intent", { id: intent, status: "succeeded", latest_charge: charge, amount: 2600, currency: "usd" });
    await nudge(session, "checkout.session.completed");
    await alarmPass(stub(r.id));
    const held = await row(r, task);
    expect([held.status, held.review_reason, held.transfer_id]).toEqual(["needs_review", "payment_amount_mismatch", null]);
    const pay = set.body.id as string;
    // Not refunded: refused.
    await script("charge", { id: charge, amount: 2600, status: "succeeded" });
    expect(refused(await close(pay, held.version))).toEqual([409, "payment_locked"]);
    await script("charge", { id: charge, amount_refunded: 2600, refunded: true });
    await script("refund", { id: `re_pc${unique()}`, charge, status: "succeeded", amount: 2600 });
    const closed = await close(pay, held.version, "other");
    expect(closed.status, closed.text).toBe(200);
    expect(await closeRow(r, pay)).toEqual([{ operator_id: OP.id, reason: "other", ended_review: "payment_amount_mismatch", finding: "charge_refunded", transfer: "none" }]);
    expect(await refundPosts(pay)).toEqual([]);
  });
});
