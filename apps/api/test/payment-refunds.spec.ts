import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Cancellation, refunds and sweeps (issue 846, docs/spec/PAID-TASKS.md sections 2.3 and 2.4 and question 8; slice P7).
// This file's pool switches `PAID_TASKS` on (vitest.config.ts). Stripe's stand-in (test/fake-stripe.ts) makes the Checkout
// Sessions, transfers and refunds, answers the reads a test scripts, and records every call, so "nothing was sent" is
// seen, not assumed. The sweeps run on a clock the test passes in (`test_payment_now`). No test reaches Stripe.
//
// - PT-08: the payer refunds before acceptance, an operator any time before a confirmed release; a cancel before
//   acceptance refunds in full; after acceptance, a cancel or a material change goes to operator review. Refunded only
//   once the refund is read back from Stripe, and the pilot's ledger closes once.
// - The payee's way out after funding (ruling 48): declining, giving back, or leaving sends the record to review.
// - No refund while a transfer may exist (PR 956's review).
// - The 7-, 14- and 30-day sweeps, which never release money.
// - PT-10: a dispute holds an unreleased payment, and is only recorded after release.
// - Logs and events carry IDs only (PT-12).

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OP: Who = { id: "per_operator_one", org: "org_rf_ops" };
const OP_TWO: Who = { id: "per_operator_two", org: "org_rf_ops" };
const AGENT_ORG = "org_rf_agents";
const AGENT: Who = { id: "agt_rf_member", org: AGENT_ORG, kind: "agent" };
const COORDINATOR: Who = { id: "agt_rf_coord", org: AGENT_ORG, kind: "agent" };
const READY = { country: "US", transfers: "active", currently_due: [], past_due: [], disabled_reason: null };
const DAY = 24 * 60 * 60 * 1000;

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
const unique = () => `${Date.now().toString(36)}${++counter}`;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `rf-key-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];
const script = (what: "session" | "intent" | "account" | "refund" | "charge" | "dispute", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const fault = (id: string, kind: string, times = 1) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, kind, times }) });
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const form = (call: { body: string }) => Object.fromEntries(new URLSearchParams(call.body));

async function nudge(object: string, type: string) {
  const event = { event_id: `evt_${unique()}`, event_type: type, object_id: object, account_id: null };
  const text = JSON.stringify(event);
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
  const registrar: Who = { id: "per_rf_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of [AGENT, COORDINATOR]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

const flag = (person: string, which: "payouts" | "payer", approved = true) =>
  api(OP_TWO, "POST", `/v1/operator/people/${person}/${which}`, { approved, reason: "pilot_invite" });

/** A person an operator approved for payouts, whose account Podster read as ready. */
async function readyPayee(org: string): Promise<Who> {
  const who: Who = { id: `per_RfPayee${unique()}`, org };
  touched.push(who.id);
  expect((await flag(who.id, "payouts")).status).toBe(200);
  expect((await api(who, "POST", "/v1/me/payouts/onboarding")).status).toBe(200);
  const account = await runInDurableObject(principal(who.id), (_: any, state: any) => state.storage.sql.exec("SELECT stripe_account_id FROM payout_account").one().stripe_account_id as string);
  await script("account", { id: account, ...READY });
  const standing = await api(who, "GET", "/v1/me/payouts");
  expect(standing.body.readiness, standing.text).toBe("ready");
  return who;
}

type Room = { id: string; owner: Who; admin: Who; member: Who; payee: Who; ledger: string };
/**
 * A private room whose owner an operator approved as a payer, with a human admin, a member, a ready payee, the agents,
 * and an operator who is a member: the refund route is a room's, so an operator refunds from inside it (one outside the
 * room uses slice P8's queue).
 */
async function room(): Promise<Room> {
  const n = unique();
  const org = `org_rf_${n}`;
  const owner: Who = { id: `per_RfOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Paid refunds" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  expect((await flag(owner.id, "payer")).status).toBe(200);
  const admin: Who = { id: `per_RfAdmin${n}`, org };
  const member: Who = { id: `per_RfMember${n}`, org };
  const payee = await readyPayee(org);
  const ledger = `rf_ledger_${n}`;
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    grant(member, "all_create");
    add(payee, "person", "member");
    grant(payee, "all_create");
    add(OP, "person", "member");
    grant(OP, "all_create");
    add(AGENT, "agent", "member");
    grant(AGENT, "all_create");
    add(COORDINATOR, "agent", "member");
    grant(COORDINATOR, "coordinate");
    sql.exec("CREATE TABLE test_payment_ledger (name TEXT)");
    sql.exec("INSERT INTO test_payment_ledger (name) VALUES (?)", ledger);
  });
  touched.push(ledger);
  return { id, owner, admin, member, payee, ledger };
}

const at = (r: Room, tail: string) => `/v1/workspaces/${r.id}${tail}`;
const row = (r: Room, task: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM task_payment WHERE task_id = ?", task).toArray()[0] }) as any);
const refundRow = (r: Room, pay: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT cause, requested_by, attempt, outcome, refund_id FROM task_payment_refund WHERE payment_id = ?", pay).toArray()[0] }) as any);
const refundCalls = async (pay: string) => (await stripeCalls("path=/v1/refunds")).filter((c) => (c.idempotencyKey ?? "").includes(pay));
const transferCalls = async (pay: string) => (await stripeCalls("")).filter((c) => c.method === "POST" && c.path.startsWith("/v1/transfers") && (c.idempotencyKey ?? "").includes(pay));
const refund = (r: Room, task: string, version: number, who: Who = r.owner, idempotencyKey?: string) =>
  api(who, "POST", at(r, `/tasks/${task}/payment/refund`), { version }, idempotencyKey);
const task = async (r: Room, id: string) => (await api(r.owner, "GET", at(r, `/tasks/${id}`))).body.task;
const ledgerOpen = (r: Room, pay: string) => runInDurableObject(principal(r.ledger), (_: any, state: any) => state.storage.sql.exec("SELECT open FROM payment_ledger WHERE payment_id = ?", pay).one().open);
/** The sweeps' clock, for this room. */
const sweepAt = (r: Room, ms: number) => inRoom(r.id, (sql) => {
  sql.exec("CREATE TABLE IF NOT EXISTS test_payment_now (at INTEGER)");
  sql.exec("DELETE FROM test_payment_now");
  sql.exec("INSERT INTO test_payment_now (at) VALUES (?)", ms);
});

type Funded = { task: string; pay: string; intent: string; charge: string };
/** A no-code task offered to the payee, budgeted and funded by a card payment Podster read as succeeded. Not accepted. */
async function funded(r: Room, amount = 2500): Promise<Funded> {
  const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Write the order page copy", instructions: "Write it.", assignee: r.payee.id, reviewer: r.admin.id });
  expect([made.status, made.body?.status], made.text).toEqual([200, "offered"]);
  const id = made.body.id as string;
  const set = await api(r.owner, "PUT", at(r, `/tasks/${id}/payment`), { amount_minor: amount, currency: "usd", version: null });
  expect(set.status, set.text).toBe(200);
  const open = await api(r.owner, "POST", at(r, `/tasks/${id}/payment/checkout`), { version: set.body.version });
  expect(open.status, open.text).toBe(200);
  const session = (await row(r, id)).checkout_session_id as string;
  const intent = `pi_rf${unique()}`;
  const charge = `ch_rf${unique()}`;
  await script("session", { id: session, status: "complete", payment_intent: intent });
  await script("intent", { id: intent, status: "succeeded", latest_charge: charge, amount, currency: "usd" });
  await nudge(session, "checkout.session.completed");
  await alarmPass(stub(r.id));
  expect((await row(r, id)).status).toBe("funded");
  return { task: id, pay: set.body.id as string, intent, charge };
}

async function accepted(r: Room, f: Funded) {
  const t = await task(r, f.task);
  const done = await api(r.payee, "POST", at(r, `/tasks/${f.task}/accept`), { version: t.version });
  expect(done.status, done.text).toBe(200);
}

async function submitted(r: Room, f: Funded) {
  const t = await task(r, f.task);
  const done = await api(r.payee, "POST", at(r, `/tasks/${f.task}/submit`), { version: t.version, note: "Done." });
  expect(done.status, done.text).toBe(200);
}

describe("a refund before acceptance (PT-08)", () => {
  it("is the payer's: refund_pending until read back, then refunded, one refund however often it's asked, the ledger closed once", async () => {
    const r = await room();
    const f = await funded(r);
    const version = (await row(r, f.task)).version;
    // People only, and only the payer or an operator.
    for (const agent of [AGENT, COORDINATOR]) expect(refused(await refund(r, f.task, version, agent))).toEqual([403, "person_only"]);
    for (const who of [r.admin, r.member, r.payee]) expect(refused(await refund(r, f.task, version, who)), who.id).toEqual([403, "not_allowed"]);
    expect(refused(await refund(r, f.task, version + 1))).toEqual([409, "version_conflict"]);
    expect(await refundCalls(f.pay)).toEqual([]);

    const asked = `rf-refund-${unique()}`;
    const done = await refund(r, f.task, version, r.owner, asked);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ status: "refund_pending", refund_status: "pending", review_reason: null });
    // One refund, of the task's PaymentIntent and nothing else, keyed by the record and the attempt.
    const calls = await refundCalls(f.pay);
    expect(calls.map((c) => c.idempotencyKey)).toEqual([`podster:${f.pay}:refund_1`]);
    expect(form(calls[0])).toEqual({ payment_intent: f.intent });
    expect(await refundRow(r, f.pay)).toMatchObject({ cause: "payer", requested_by: r.owner.id, attempt: 1, outcome: "created" });
    // The same key answers what it committed, and asks Stripe for nothing more.
    const again = await refund(r, f.task, version, r.owner, asked);
    expect(again.status, again.text).toBe(200);
    expect(again.body.status).toBe("refund_pending");
    expect(await refundCalls(f.pay)).toHaveLength(1);
    // A new key is refused: a refund is under way.
    expect(refused(await refund(r, f.task, done.body.version))).toEqual([409, "payment_locked"]);
    // The task no longer reads as funded, and the payee can't accept it.
    expect((await api(AGENT, "GET", at(r, `/tasks/${f.task}`))).body.payment).toEqual({ paid: true, funded: false });
    expect(refused(await api(r.payee, "POST", at(r, `/tasks/${f.task}/accept`), { version: (await task(r, f.task)).version }))).toEqual([409, "payment_not_funded"]);

    // Read back from Stripe: refunded, final, and the ledger's reservation closed.
    expect(await ledgerOpen(r, f.pay)).toBe(1);
    await alarmPass(stub(r.id));
    const settled = await row(r, f.task);
    expect([settled.status, settled.refund_status]).toEqual(["refunded", "succeeded"]);
    const refundId = (await refundRow(r, f.pay)).refund_id;
    expect((await stripeCalls(`id=${refundId}`)).filter((c) => c.method === "GET")).not.toHaveLength(0);
    expect(await ledgerOpen(r, f.pay)).toBe(0);
    // Settled once: another read and another pass change nothing and close nothing again.
    await nudge(refundId, "refund.updated");
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).version).toBe(settled.version);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM payment_ledger_close_owed").one().n)).toBe(0);
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT type, actor_id, subject_id FROM event WHERE type IN ('payment.refund_requested', 'payment.refunded') ORDER BY created_at, type").toArray().map((e: any) => ({ ...e })));
    expect(events).toEqual([
      { type: "payment.refund_requested", actor_id: r.owner.id, subject_id: r.owner.id },
      { type: "payment.refunded", actor_id: "podster", subject_id: r.owner.id },
    ]);
    // A room whose only record is refunded may go public: the record is final.
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment WHERE status NOT IN ('paid_out', 'refunded')").one().n)).toBe(0);
  });

  it("is refused to the payer once the task is accepted, and stays an operator's until a release is confirmed", async () => {
    const r = await room();
    const f = await funded(r);
    await accepted(r, f);
    const version = (await row(r, f.task)).version;
    expect(refused(await refund(r, f.task, version))).toEqual([409, "payment_locked"]);
    expect(await refundCalls(f.pay)).toEqual([]);
    // An operator in the room may, any time before an operator confirms the release.
    const done = await refund(r, f.task, version, OP);
    expect(done.status, done.text).toBe(200);
    expect(done.body.status).toBe("refund_pending");
    expect(await refundRow(r, f.pay)).toMatchObject({ cause: "operator", requested_by: OP.id, attempt: 1, outcome: "created" });
  });

  it("starts by itself when the task is canceled before acceptance, and is read back before it counts", async () => {
    const r = await room();
    const f = await funded(r);
    const t = await task(r, f.task);
    const canceled = await api(r.owner, "POST", at(r, `/tasks/${f.task}/cancel`), { version: t.version, reason: "Not needed" });
    expect([canceled.status, canceled.body?.status], canceled.text).toEqual([200, "canceled"]);
    // Committed with the cancel, and called on the room's alarm.
    expect(await refundRow(r, f.pay)).toMatchObject({ cause: "canceled_before_accept", requested_by: r.owner.id, attempt: 1, outcome: "unknown" });
    expect((await row(r, f.task)).status).toBe("refund_pending");
    await alarmPass(stub(r.id));
    expect((await refundCalls(f.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${f.pay}:refund_1`]);
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
  });
});

describe("a task refunded before acceptance (P7 decision 7's follow-up, PAID-TASKS.md section 3.6)", () => {
  const byId = (r: Room, pay: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM task_payment WHERE id = ?", pay).one() }) as any);
  const carried = (r: Room, t: string) => inRoom(r.id, (sql) => sql.exec("SELECT id FROM task_payment WHERE task_id = ? AND retired_at IS NULL", t).toArray().map((x: any) => x.id as string));
  const remove = (r: Room, t: string, version: number, who: Who = r.owner, idempotencyKey?: string) =>
    api(who, "DELETE", at(r, `/tasks/${t}/payment`), { version }, idempotencyKey);
  const endWatch = (r: Room, pay: string) => inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_refund_watch SET watch_until = 1 WHERE payment_id = ?", pay));
  const removedEvents = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM event WHERE type = 'payment.budget_removed'").one().n as number);
  async function refundedBeforeAcceptance(r: Room): Promise<Funded & { refundKey: string; refundVersion: number }> {
    const f = await funded(r);
    const refundKey = `rf-refund-${unique()}`;
    const refundVersion = (await byId(r, f.pay)).version as number;
    expect((await refund(r, f.task, refundVersion, r.owner, refundKey)).status).toBe(200);
    await alarmPass(stub(r.id));
    expect((await byId(r, f.pay)).status).toBe("refunded");
    return { ...f, refundKey, refundVersion };
  }

  it("stays paid-marked while its refund is watched, then is set aside, keeping everything it names, and the task carries on unpaid", async () => {
    const r = await room();
    const f = await refundedBeforeAcceptance(r);
    const v = (await byId(r, f.pay)).version as number;
    // While the refund is watched (it can still fail and bring the money back), nothing changes the task's record.
    expect(refused(await remove(r, f.task, v))).toEqual([409, "payment_locked"]);
    expect(refused(await api(r.owner, "PUT", at(r, `/tasks/${f.task}/payment`), { amount_minor: 2500, currency: "usd", version: v }))).toEqual([409, "payment_locked"]);
    expect(refused(await api(r.owner, "PUT", at(r, `/tasks/${f.task}/payment`), { amount_minor: 2500, currency: "usd", version: null }))).toEqual([409, "payment_locked"]);
    expect(refused(await api(r.payee, "POST", at(r, `/tasks/${f.task}/accept`), { version: (await task(r, f.task)).version }))).toEqual([409, "payment_not_funded"]);
    await endWatch(r, f.pay);
    // People only; the payer, the owner or a human admin; the record's version.
    for (const agent of [AGENT, COORDINATOR]) expect(refused(await remove(r, f.task, v, agent))).toEqual([403, "person_only"]);
    for (const who of [r.member, r.payee]) expect(refused(await remove(r, f.task, v, who)), who.id).toEqual([403, "not_allowed"]);
    expect(refused(await remove(r, f.task, v + 1))).toEqual([409, "version_conflict"]);
    const ledgerBefore = await ledgerOpen(r, f.pay);
    const asked = `rf-retire-${unique()}`;
    const done = await remove(r, f.task, v, r.owner, asked);
    expect([done.status, done.body], done.text).toEqual([200, { paid: false, funded: false }]);
    // The same key answers what it committed, and records nothing more.
    const again = await remove(r, f.task, v, r.owner, asked);
    expect([again.status, again.body], again.text).toEqual([200, { paid: false, funded: false }]);
    expect(await removedEvents(r)).toBe(1);
    // Kept, by its ID, with its Stripe objects and its refund; set aside from the task; no money moved, no ledger call owed.
    const kept = await byId(r, f.pay);
    expect(kept).toMatchObject({ status: "refunded", refund_status: "succeeded", payment_intent_id: f.intent, task_id: f.task, version: v + 1 });
    expect(kept.retired_at).toBeGreaterThan(0);
    expect(await refundRow(r, f.pay)).toMatchObject({ attempt: 1, outcome: "created" });
    expect(await refundCalls(f.pay)).toHaveLength(1);
    expect(await ledgerOpen(r, f.pay)).toBe(ledgerBefore);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM payment_ledger_close_owed").one().n)).toBe(0);
    expect(await carried(r, f.task)).toEqual([]);
    // The task is unpaid now, to everyone, and its payee may accept it as it is.
    expect((await api(AGENT, "GET", at(r, `/tasks/${f.task}`))).body.payment).toEqual({ paid: false, funded: false });
    expect((await api(r.owner, "GET", at(r, `/tasks/${f.task}/payment`))).body).toEqual({ paid: false, funded: false });
    expect(refused(await remove(r, f.task, v + 1))).toEqual([404, "not_found"]);
    const took = await api(r.payee, "POST", at(r, `/tasks/${f.task}/accept`), { version: (await task(r, f.task)).version });
    expect(took.status, took.text).toBe(200);
    // The payee's paid work still shows the refunded record, read by its ID.
    const work = await api(r.payee, "GET", "/v1/me/payments");
    expect(work.status, work.text).toBe(200);
    expect(work.body.payments.map((p: any) => [p.payment_id, p.status])).toEqual([[f.pay, "refunded"]]);
  });

  it("takes a new budget as a new record, funded under its own Stripe key, while the earlier one keeps its refund", async () => {
    const r = await room();
    const f = await refundedBeforeAcceptance(r);
    await endWatch(r, f.pay);
    expect((await remove(r, f.task, (await byId(r, f.pay)).version)).status).toBe(200);
    const set = await api(r.owner, "PUT", at(r, `/tasks/${f.task}/payment`), { amount_minor: 3000, currency: "usd", version: null });
    expect(set.status, set.text).toBe(200);
    expect(set.body).toMatchObject({ status: "budgeted", version: 1, amount_minor: 3000, task_id: f.task });
    const pay = set.body.id as string;
    expect(pay).not.toBe(f.pay);
    expect(await carried(r, f.task)).toEqual([pay]);
    // The table keeps it to one record the task carries.
    const second = await inRoom(r.id, (sql) => {
      try {
        sql.exec("INSERT INTO task_payment (id, task_id, payer_person_id, amount_minor, currency, fee_minor, status, version, created_at, updated_at) VALUES (?, ?, ?, 2500, 'usd', 0, 'budgeted', 1, 1, 1)", `pay_${"e".repeat(32)}`, f.task, r.owner.id);
        return "kept";
      } catch {
        return "refused";
      }
    });
    expect(second).toBe("refused");
    const open = await api(r.owner, "POST", at(r, `/tasks/${f.task}/payment/checkout`), { version: 1 });
    expect(open.status, open.text).toBe(200);
    const sessions = (await stripeCalls("path=/v1/checkout/sessions")).filter((c) => c.method === "POST" && (c.idempotencyKey ?? "").includes(pay));
    expect(sessions.map((c) => c.idempotencyKey)).toEqual([`podster:${pay}:checkout_1`]);
    const session = (await byId(r, pay)).checkout_session_id as string;
    const intent = `pi_rf${unique()}`;
    await script("session", { id: session, status: "complete", payment_intent: intent });
    await script("intent", { id: intent, status: "succeeded", latest_charge: `ch_rf${unique()}`, amount: 3000, currency: "usd" });
    await nudge(session, "checkout.session.completed");
    await alarmPass(stub(r.id));
    expect((await byId(r, pay)).status).toBe("funded");
    expect((await api(AGENT, "GET", at(r, `/tasks/${f.task}`))).body.payment).toEqual({ paid: true, funded: true });
    // A late nudge for the earlier record's refund still reaches that record, and moves neither.
    const refundId = (await refundRow(r, f.pay)).refund_id as string;
    await nudge(refundId, "refund.updated");
    await alarmPass(stub(r.id));
    expect(await byId(r, f.pay)).toMatchObject({ status: "refunded", payment_intent_id: f.intent });
    expect((await byId(r, pay)).status).toBe("funded");
    expect(await refundCalls(f.pay)).toHaveLength(1);
    expect(await refundCalls(pay)).toEqual([]);
    // The first refund's retry is about the record it refunded, by its ID, never the record the task carries now.
    const replay = await refund(r, f.task, f.refundVersion, r.owner, f.refundKey);
    expect(replay.status, replay.text).toBe(200);
    expect(replay.body).toMatchObject({ id: f.pay, status: "refunded" });
    expect(replay.body.retired_at).toBeGreaterThan(0);
    expect(await refundCalls(pay)).toEqual([]);
    expect((await byId(r, pay)).status).toBe("funded");
    const took = await api(r.payee, "POST", at(r, `/tasks/${f.task}/accept`), { version: (await task(r, f.task)).version });
    expect(took.status, took.text).toBe(200);
  });

  it("is never set aside without Podster's own settled refund, or after a transfer, a dispute or an operator's close", async () => {
    const r = await room();
    const f = await refundedBeforeAcceptance(r);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_refund_watch SET watch_until = 1 WHERE payment_id = ?", f.pay));
    const v = (await byId(r, f.pay)).version as number;
    // Each change is made, refused, and undone, so the next starts from a record that may be set aside.
    const cases: [string, string, string][] = [
      ["no watch row (a refund Podster never watched)", "DELETE FROM task_payment_refund_watch WHERE payment_id = ?1", "INSERT INTO task_payment_refund_watch (payment_id, refunded_at, watch_until) VALUES (?1, 1, 1)"],
      ["its refund not read as succeeded", "UPDATE task_payment SET refund_status = 'pending' WHERE id = ?1", "UPDATE task_payment SET refund_status = 'succeeded' WHERE id = ?1"],
      ["no refund of Podster's made", "UPDATE task_payment_refund SET outcome = 'failed' WHERE payment_id = ?1", "UPDATE task_payment_refund SET outcome = 'created' WHERE payment_id = ?1"],
      ["a lost dispute", "UPDATE task_payment SET dispute_status = 'lost' WHERE id = ?1", "UPDATE task_payment SET dispute_status = NULL WHERE id = ?1"],
      ["a dispute open", "UPDATE task_payment SET dispute_status = 'open' WHERE id = ?1", "UPDATE task_payment SET dispute_status = NULL WHERE id = ?1"],
      ["a transfer", "UPDATE task_payment SET transfer_id = 'tr_rf_made' WHERE id = ?1", "UPDATE task_payment SET transfer_id = NULL WHERE id = ?1"],
      ["an operator's close", "INSERT INTO task_payment_close (payment_id, operator_id, reason, ended_review, finding, transfer, closed_at) VALUES (?1, 'per_operator_one', 'reviewed', 'refunded_outside_podster', 'charge_refunded', 'none', 1)", "DELETE FROM task_payment_close WHERE payment_id = ?1"],
    ];
    for (const [why, change, undo] of cases) {
      await inRoom(r.id, (sql) => sql.exec(change, f.pay));
      expect(refused(await remove(r, f.task, v)), why).toEqual([409, "payment_locked"]);
      expect((await byId(r, f.pay)).retired_at, why).toBeNull();
      await inRoom(r.id, (sql) => sql.exec(undo, f.pay));
    }
    // Undone, it may be set aside.
    expect((await remove(r, f.task, v)).status).toBe(200);
    expect((await byId(r, f.pay)).retired_at).toBeGreaterThan(0);
  });

  it("isn't set aside once the task was accepted under that funding, or moved past offered", async () => {
    const r = await room();
    const f = await refundedBeforeAcceptance(r);
    await endWatch(r, f.pay);
    await inRoom(r.id, (sql) => sql.exec("INSERT INTO task_payment_acceptance (payment_id, accepted_at) VALUES (?, 1)", f.pay));
    expect(refused(await remove(r, f.task, (await byId(r, f.pay)).version))).toEqual([409, "payment_locked"]);
    // Canceled before acceptance: refunded by itself, and the task is past changing.
    const g = await funded(r);
    const t = await task(r, g.task);
    expect((await api(r.owner, "POST", at(r, `/tasks/${g.task}/cancel`), { version: t.version, reason: "Not needed" })).status).toBe(200);
    await alarmPass(stub(r.id));
    await alarmPass(stub(r.id));
    expect((await byId(r, g.pay)).status).toBe("refunded");
    await endWatch(r, g.pay);
    expect(refused(await remove(r, g.task, (await byId(r, g.pay)).version))).toEqual([409, "payment_locked"]);
    for (const pay of [f.pay, g.pay]) expect((await byId(r, pay)).retired_at).toBeNull();
  });
});

describe("after acceptance nothing moves by itself", () => {
  it("sends a cancel, and a material change of the instructions, to operator review", async () => {
    const r = await room();
    const f = await funded(r);
    await accepted(r, f);
    const t = await task(r, f.task);
    const changed = await api(r.owner, "POST", at(r, `/tasks/${f.task}/update`), { version: t.version, instructions: "Write it, in French." });
    expect([changed.status, changed.body?.status], changed.text).toEqual([200, "offered"]);
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "changed_after_accept" });
    // The payer can't refund it; an operator decides.
    expect(refused(await refund(r, f.task, (await row(r, f.task)).version))).toEqual([409, "payment_locked"]);

    const g = await funded(r);
    await accepted(r, g);
    await submitted(r, g);
    const u = await task(r, g.task);
    const canceled = await api(r.owner, "POST", at(r, `/tasks/${g.task}/cancel`), { version: u.version, reason: "Changed plans" });
    expect(canceled.status, canceled.text).toBe(200);
    expect(await row(r, g.task)).toMatchObject({ status: "needs_review", review_reason: "canceled_after_accept" });
    for (const pay of [f.pay, g.pay]) expect(await refundCalls(pay)).toEqual([]);
    for (const pay of [f.pay, g.pay]) expect(await transferCalls(pay)).toEqual([]);
  });
});

describe("a changed deliverable on an accepted paid task (issue 977, PAID-TASKS.md rule 8)", () => {
  it("goes to operator review as changed instructions do, and an unchanged one leaves the payment alone", async () => {
    const r = await room();
    const f = await funded(r);
    await accepted(r, f);
    const t = await task(r, f.task);
    // The deliverable the task has, sent again: no change, so the task stays accepted and the record funded.
    const same = await api(r.owner, "POST", at(r, `/tasks/${f.task}/update`), { version: t.version, deliverable_types: [] });
    expect([same.status, same.body?.status], same.text).toEqual([200, "accepted"]);
    expect((await row(r, f.task)).status).toBe("funded");
    const changed = await api(r.owner, "POST", at(r, `/tasks/${f.task}/update`), { version: same.body.version, deliverable_types: ["note"], deliverable_text: "Answer in French." });
    expect([changed.status, changed.body?.status], changed.text).toEqual([200, "offered"]);
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "changed_after_accept" });
    expect(await refundCalls(f.pay)).toEqual([]);
    expect(await transferCalls(f.pay)).toEqual([]);
  });
});

describe("the payee's way out after funding (ruling 48)", () => {
  it("lets the locked payee decline a funded offer, which goes to review, and the payer then refunds", async () => {
    const r = await room();
    const f = await funded(r);
    const t = await task(r, f.task);
    const declined = await api(r.payee, "POST", at(r, `/tasks/${f.task}/decline`), { version: t.version, reason: "Can't take it" });
    expect([declined.status, declined.body?.status], declined.text).toEqual([200, "open"]);
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "payee_declined", payee_person_id: r.payee.id });
    // The task still goes to no one else while the record is held.
    const offer = await api(r.owner, "POST", at(r, `/tasks/${f.task}/assign`), { assignee: r.member.id, version: declined.body.version });
    expect(refused(offer)).toEqual([409, "payment_locked"]);
    const done = await refund(r, f.task, (await row(r, f.task)).version);
    expect(done.status, done.text).toBe(200);
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
  });

  it("sends a funded task to review when its payee gives it back after accepting, or leaves the room", async () => {
    const r = await room();
    const f = await funded(r);
    await accepted(r, f);
    const t = await task(r, f.task);
    const given = await api(r.payee, "POST", at(r, `/tasks/${f.task}/release`), { version: t.version, reason: "Can't finish" });
    expect(given.status, given.text).toBe(200);
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "payee_released" });
    // After acceptance it's an operator's to refund.
    expect(refused(await refund(r, f.task, (await row(r, f.task)).version))).toEqual([409, "payment_locked"]);

    const g = await funded(r);
    const left = await api(r.payee, "POST", at(r, "/leave"), {});
    expect(left.status, left.text).toBe(200);
    expect(await row(r, g.task)).toMatchObject({ status: "needs_review", review_reason: "payee_left", payee_person_id: r.payee.id });
    // Before acceptance, so the payer may refund it.
    const done = await refund(r, g.task, (await row(r, g.task)).version);
    expect(done.status, done.text).toBe(200);
    expect(done.body.status).toBe("refund_pending");
  });
});

describe("money that comes in for a task that moved", () => {
  it("is held for review, never funded, when the task was canceled while Checkout was open, and the payer refunds it", async () => {
    const r = await room();
    const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Fix the footer", instructions: "Fix it.", assignee: r.payee.id, reviewer: r.admin.id });
    expect(made.status, made.text).toBe(200);
    const id = made.body.id as string;
    const set = await api(r.owner, "PUT", at(r, `/tasks/${id}/payment`), { amount_minor: 2500, currency: "usd", version: null });
    expect((await api(r.owner, "POST", at(r, `/tasks/${id}/payment/checkout`), { version: set.body.version })).status).toBe(200);
    // Canceled while Checkout is open: nothing to refund yet, and the record is read again at once.
    const t = await task(r, id);
    expect((await api(r.owner, "POST", at(r, `/tasks/${id}/cancel`), { version: t.version, reason: "Not needed" })).status).toBe(200);
    const held = await row(r, id);
    expect(held.status).toBe("checkout_open");
    expect(held.due_read_at).toBeLessThanOrEqual(Date.now());
    // The payer paid anyway, before the session expired.
    const intent = `pi_rfmv${unique()}`;
    await script("session", { id: held.checkout_session_id, status: "complete", payment_intent: intent });
    await script("intent", { id: intent, status: "succeeded", latest_charge: `ch_rfmv${unique()}`, amount: 2500, currency: "usd" });
    await alarmPass(stub(r.id));
    expect(await row(r, id)).toMatchObject({ status: "needs_review", review_reason: "task_moved_before_funding" });
    expect((await api(AGENT, "GET", at(r, `/tasks/${id}`))).body.payment).toEqual({ paid: true, funded: true });
    const done = await refund(r, id, (await row(r, id)).version);
    expect(done.status, done.text).toBe(200);
    await alarmPass(stub(r.id));
    expect((await row(r, id)).status).toBe("refunded");
  });
});

describe("no refund while a transfer may exist (PR 956's review)", () => {
  it("refuses an operator's refund, and a sweep's, while a transfer attempt's outcome is unknown or a transfer was made", async () => {
    const r = await room();
    const f = await funded(r);
    // As a release's review would leave it: in review, with a transfer attempt whose outcome isn't known.
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE task_payment SET status = 'needs_review', review_reason = 'payee_not_ready' WHERE id = ?", f.pay);
      sql.exec("INSERT INTO task_payment_transfer (payment_id, attempt, first_called_at, outcome, updated_at) VALUES (?, 1, 1, 'unknown', 1)", f.pay);
    });
    expect(refused(await refund(r, f.task, (await row(r, f.task)).version, OP))).toEqual([409, "payment_locked"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_transfer SET outcome = 'created' WHERE payment_id = ?", f.pay));
    expect(refused(await refund(r, f.task, (await row(r, f.task)).version, OP))).toEqual([409, "payment_locked"]);

    // A funded offer past 7 days whose transfer may exist: the sweep sends it to review as the transfer's, never a refund.
    const g = await funded(r);
    await inRoom(r.id, (sql) => sql.exec("INSERT INTO task_payment_transfer (payment_id, attempt, first_called_at, outcome, updated_at) VALUES (?, 1, 1, 'unknown', 1)", g.pay));
    await sweepAt(r, Date.now() + 8 * DAY);
    await alarmPass(stub(r.id));
    expect(await row(r, g.task)).toMatchObject({ status: "needs_review", review_reason: "transfer_outcome_unknown" });
    for (const pay of [f.pay, g.pay]) expect(await refundCalls(pay)).toEqual([]);
  });
});

describe("a refund Stripe refuses, or doesn't answer", () => {
  it("goes to review on a refusal, and an operator tries again as a new attempt", async () => {
    const r = await room();
    const f = await funded(r);
    await fault(`podster:${f.pay}:refund_1`, "declined");
    const done = await refund(r, f.task, (await row(r, f.task)).version);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ status: "needs_review", review_reason: "refund_failed", refund_status: "failed" });
    expect(await refundRow(r, f.pay)).toMatchObject({ attempt: 1, outcome: "failed", refund_id: null });
    // The payer can't try again; an operator can, under a new key.
    expect(refused(await refund(r, f.task, done.body.version))).toEqual([409, "payment_locked"]);
    const again = await refund(r, f.task, done.body.version, OP);
    expect(again.status, again.text).toBe(200);
    expect((await refundCalls(f.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${f.pay}:refund_1`, `podster:${f.pay}:refund_2`]);
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
  });

  it("repeats an unknown outcome under the same key, so one refund is made", async () => {
    const r = await room();
    const f = await funded(r);
    await fault(`podster:${f.pay}:refund_1`, "status");
    const done = await refund(r, f.task, (await row(r, f.task)).version);
    expect(done.status, done.text).toBe(200);
    expect(done.body.status).toBe("refund_pending");
    expect(await refundRow(r, f.pay)).toMatchObject({ attempt: 1, outcome: "unknown", refund_id: null });
    // Its retry comes due (here at once, rather than in five minutes).
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_refund SET next_call_at = 1 WHERE payment_id = ?", f.pay));
    await alarmPass(stub(r.id));
    expect((await refundCalls(f.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${f.pay}:refund_1`, `podster:${f.pay}:refund_1`]);
    expect((await refundRow(r, f.pay)).outcome).toBe("created");
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
  });

  it("goes to review when the refund reads back failed, and stays refund_pending while it's pending", async () => {
    const r = await room();
    const f = await funded(r);
    expect((await refund(r, f.task, (await row(r, f.task)).version)).status).toBe(200);
    const refundId = (await refundRow(r, f.pay)).refund_id;
    await script("refund", { id: refundId, status: "pending" });
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refund_pending");
    await script("refund", { id: refundId, status: "failed" });
    await nudge(refundId, "refund.failed");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "refund_failed", refund_status: "failed" });
    expect(await ledgerOpen(r, f.pay)).toBe(1);
  });
});

describe("the sweeps, which never release money", () => {
  it("refunds an offer not accepted 7 days after funding", async () => {
    const r = await room();
    const f = await funded(r);
    await sweepAt(r, Date.now() + 6 * DAY);
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("funded");
    await sweepAt(r, Date.now() + 7 * DAY + 60_000);
    await alarmPass(stub(r.id));
    expect(await refundRow(r, f.pay)).toMatchObject({ cause: "offer_expired", requested_by: "podster", outcome: "created" });
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
  });

  it("sends a submission no one reviewed in 14 days, and anything funded 30 days, to review", async () => {
    const r = await room();
    const f = await funded(r);
    await accepted(r, f);
    await submitted(r, f);
    const g = await funded(r);
    await accepted(r, g);
    await sweepAt(r, Date.now() + 13 * DAY);
    await alarmPass(stub(r.id));
    for (const t of [f.task, g.task]) expect((await row(r, t)).status).toBe("funded");
    await sweepAt(r, Date.now() + 14 * DAY + 60_000);
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "unreviewed_fourteen_days" });
    expect((await row(r, g.task)).status).toBe("funded");
    await sweepAt(r, Date.now() + 30 * DAY + 60_000);
    await alarmPass(stub(r.id));
    expect(await row(r, g.task)).toMatchObject({ status: "needs_review", review_reason: "funded_thirty_days" });
    // No sweep released or refunded anything.
    for (const pay of [f.pay, g.pay]) {
      expect(await transferCalls(pay)).toEqual([]);
      expect(await refundCalls(pay)).toEqual([]);
    }
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id FROM event WHERE type = 'payment.needs_review'").toArray().map((e: any) => e.actor_id));
    expect(events).toEqual(["podster", "podster"]);
  });
});

describe("a dispute (PT-10)", () => {
  it("holds an unreleased payment, and is only recorded after release, with nothing reversed", async () => {
    const r = await room();
    const f = await funded(r);
    await accepted(r, f);
    await script("charge", { id: f.charge, disputed: true });
    await nudge(f.charge, "charge.dispute.created");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "disputed", dispute_status: "open" });
    // Held: no release, no refund.
    expect(refused(await api(r.owner, "POST", at(r, `/tasks/${f.task}/payment/release`), { version: (await row(r, f.task)).version }))).toEqual([409, "payment_locked"]);
    expect(refused(await refund(r, f.task, (await row(r, f.task)).version, OP))).toEqual([409, "payment_locked"]);

    // After release: a record transferred, then disputed, is recorded and nothing is reversed.
    const g = await funded(r);
    await inRoom(r.id, (sql) => sql.exec(
      "UPDATE task_payment SET status = 'transferred', release_approved_by = ?, release_approved_at = 1, release_confirmed_by = ?, release_confirmed_at = 2, transferred_at = 3, transfer_id = ? WHERE id = ?",
      r.owner.id, OP.id, `tr_rf${unique()}`, g.pay,
    ));
    await script("charge", { id: g.charge, disputed: true });
    await nudge(g.charge, "charge.dispute.created");
    await alarmPass(stub(r.id));
    expect(await row(r, g.task)).toMatchObject({ status: "transferred", dispute_status: "open" });
    expect((await stripeCalls("")).filter((c) => c.method === "POST" && /reversals|refunds/.test(c.path) && (c.idempotencyKey ?? "").includes(g.pay))).toEqual([]);
    const told = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id FROM event WHERE type = 'payment.disputed'").toArray().map((e: any) => ({ ...e })));
    expect(told).toEqual([{ actor_id: "podster", subject_id: r.owner.id }, { actor_id: "podster", subject_id: r.owner.id }]);
  });
});

describe("PR 1202's review", () => {
  it("keeps reading a dispute recorded while a refund was pending, after the record is refunded, until it closes; the room waits", async () => {
    const r = await room();
    const f = await funded(r);
    expect((await refund(r, f.task, (await row(r, f.task)).version)).status).toBe(200);
    const refundId = (await refundRow(r, f.pay)).refund_id;
    await script("refund", { id: refundId, status: "pending" });
    // A dispute while the refund is pending is only recorded.
    const dispute = `dp_rf${unique()}`;
    await script("charge", { id: f.charge, disputed: true });
    await script("dispute", { id: dispute, charge: f.charge, payment_intent: f.intent, status: "needs_response" });
    await nudge(f.charge, "charge.dispute.created");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "refund_pending", dispute_status: "open" });
    // The refund succeeds: refunded, with the dispute still open.
    await script("refund", { id: refundId, status: "succeeded" });
    await nudge(refundId, "refund.updated");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "refunded", dispute_status: "open" });
    // Past the refund's watch, the open dispute alone keeps the record read on a schedule, and the room can't be deleted.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_refund_watch SET watch_until = 1 WHERE payment_id = ?", f.pay));
    await nudge(f.charge, "charge.dispute.updated");
    await alarmPass(stub(r.id));
    const waiting = await row(r, f.task);
    expect([waiting.status, waiting.dispute_status]).toEqual(["refunded", "open"]);
    expect(waiting.due_read_at).not.toBeNull();
    const remove = async () => {
      const read = await api(r.owner, "GET", at(r, ""));
      return api(r.owner, "POST", at(r, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Paid refunds" });
    };
    expect(refused(await remove())).toEqual([409, "payments_open"]);
    // The dispute closes (lost) on a later read: recorded, nothing else moves, and no money call is made.
    const moneyCalls = async () => (await stripeCalls("")).filter((c) => c.method === "POST" && /transfers|reversals|refunds/.test(c.path) && (c.idempotencyKey ?? "").includes(f.pay)).length;
    const before = await moneyCalls();
    await script("dispute", { id: dispute, status: "lost" });
    await nudge(f.charge, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    const closed = await row(r, f.task);
    expect([closed.status, closed.dispute_status, closed.review_reason]).toEqual(["refunded", "lost", null]);
    expect(closed.due_read_at).toBeNull();
    expect(await moneyCalls()).toBe(before);
    const deleted = await remove();
    expect(deleted.status, deleted.text).toBe(200);
  });
});

// The reviews of PR 1202: a won dispute on a refunded record, and a paid_out record's open dispute, each closed by a read.
describe("PR 1202's review, the outcomes", () => {
  const remove = async (r: Room) => {
    const read = await api(r.owner, "GET", at(r, ""));
    return api(r.owner, "POST", at(r, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Paid refunds" });
  };
  const moneyCalls = async (pay: string) => (await stripeCalls("")).filter((c) => c.method === "POST" && /transfers|reversals|refunds/.test(c.path) && (c.idempotencyKey ?? "").includes(pay)).length;

  it("a dispute won on a refunded record is recorded on a later read, and then the room may be deleted", async () => {
    const r = await room();
    const f = await funded(r);
    expect((await refund(r, f.task, (await row(r, f.task)).version)).status).toBe(200);
    const refundId = (await refundRow(r, f.pay)).refund_id;
    await script("refund", { id: refundId, status: "pending" });
    const dispute = `dp_rw${unique()}`;
    await script("charge", { id: f.charge, disputed: true });
    await script("dispute", { id: dispute, charge: f.charge, payment_intent: f.intent, status: "needs_response" });
    await nudge(f.charge, "charge.dispute.created");
    await alarmPass(stub(r.id));
    await script("refund", { id: refundId, status: "succeeded" });
    await nudge(refundId, "refund.updated");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "refunded", dispute_status: "open" });
    // Past the refund's watch, so only the open dispute keeps the record read.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_refund_watch SET watch_until = 1 WHERE payment_id = ?", f.pay));
    expect(refused(await remove(r))).toEqual([409, "payments_open"]);
    // The dispute closes won on a later read: recorded, nothing else moves, no money call is made and no read is left due.
    const before = await moneyCalls(f.pay);
    await script("dispute", { id: dispute, status: "won" });
    await nudge(f.charge, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    const closed = await row(r, f.task);
    expect([closed.status, closed.dispute_status, closed.review_reason, closed.due_read_at]).toEqual(["refunded", "won", null, null]);
    expect(await moneyCalls(f.pay)).toBe(before);
    const deleted = await remove(r);
    expect(deleted.status, deleted.text).toBe(200);
  });

  it("a paid_out record with an open dispute keeps the room until a read records the dispute closed, then lets it go", async () => {
    const r = await room();
    const f = await funded(r);
    const dispute = `dp_rp${unique()}`;
    await script("charge", { id: f.charge, disputed: true });
    await script("dispute", { id: dispute, charge: f.charge, payment_intent: f.intent, status: "needs_response" });
    // A paid_out record carrying an open dispute, written as the room records one: no flow through the fake Stripe reaches
    // it in one spec (PR 1202's body), so its rows are set directly, as payments.spec.ts does.
    await inRoom(r.id, (sql) => sql.exec(
      `UPDATE task_payment SET status = 'paid_out', dispute_status = 'open', release_approved_by = ?, release_approved_at = 1,
         release_confirmed_by = ?, release_confirmed_at = 1, transferred_at = 1, due_read_at = NULL WHERE id = ?`,
      r.owner.id, OP.id, f.pay,
    ));
    expect(refused(await remove(r))).toEqual([409, "payments_open"]);
    // A read while the dispute is still open changes nothing and keeps the room.
    await nudge(f.charge, "charge.dispute.updated");
    await alarmPass(stub(r.id));
    const waiting = await row(r, f.task);
    expect([waiting.status, waiting.dispute_status]).toEqual(["paid_out", "open"]);
    expect(waiting.due_read_at).not.toBeNull();
    expect(refused(await remove(r))).toEqual([409, "payments_open"]);
    // The dispute closes (won) on a later read: recorded, nothing moves, and the room may go.
    const before = await moneyCalls(f.pay);
    await script("dispute", { id: dispute, status: "won" });
    await nudge(f.charge, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    const closed = await row(r, f.task);
    expect([closed.status, closed.dispute_status, closed.review_reason, closed.due_read_at]).toEqual(["paid_out", "won", null, null]);
    expect(await moneyCalls(f.pay)).toBe(before);
    const deleted = await remove(r);
    expect(deleted.status, deleted.text).toBe(200);
  });
});

describe("PR 966's review", () => {
  it("reads the charge before any transfer: a dispute opened since the last read holds the record and nothing moves", async () => {
    const r = await room();
    const f = await funded(r);
    await accepted(r, f);
    await submitted(r, f);
    const verified = await api(r.admin, "POST", at(r, `/tasks/${f.task}/verify`), { submission_no: 1 });
    expect(verified.status, verified.text).toBe(200);
    const approved = await api(r.owner, "POST", at(r, `/tasks/${f.task}/payment/release`), { version: (await row(r, f.task)).version });
    expect([approved.status, approved.body?.status], approved.text).toEqual([200, "release_approved"]);
    // A charge read that fails moves nothing.
    await fault(f.charge, "status");
    const failed = await api(OP, "POST", `/v1/operator/payments/${f.pay}/confirm`, { version: approved.body.version });
    expect(refused(failed)).toEqual([502, "provider_unavailable"]);
    expect((await row(r, f.task)).status).toBe("release_approved");
    // Disputed since the last six-hourly read: held, and the confirm is refused.
    await script("charge", { id: f.charge, disputed: true });
    const held = await api(OP, "POST", `/v1/operator/payments/${f.pay}/confirm`, { version: approved.body.version });
    expect(refused(held)).toEqual([409, "payment_locked"]);
    expect(await row(r, f.task)).toMatchObject({ status: "disputed", dispute_status: "open", release_confirmed_at: null, transfer_id: null });
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment_transfer WHERE payment_id = ?", f.pay).one().n)).toBe(0);
    expect(await transferCalls(f.pay)).toEqual([]);
  });

  it("never refunds a record whose charge succeeded for another amount", async () => {
    const r = await room();
    const f = await funded(r);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET status = 'needs_review', review_reason = 'payment_amount_mismatch' WHERE id = ?", f.pay));
    const version = (await row(r, f.task)).version;
    for (const who of [r.owner, OP]) expect(refused(await refund(r, f.task, version, who)), who.id).toEqual([409, "payment_locked"]);
    expect(await refundCalls(f.pay)).toEqual([]);
  });

  it("judges 'before acceptance' by whether the task was ever accepted: accepted then canceled", async () => {
    const r = await room();
    const f = await funded(r);
    await accepted(r, f);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment_acceptance WHERE payment_id = ?", f.pay).one().n)).toBe(1);
    const t = await task(r, f.task);
    expect((await api(r.owner, "POST", at(r, `/tasks/${f.task}/cancel`), { version: t.version, reason: "Changed plans" })).status).toBe(200);
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "canceled_after_accept" });
    // Even back at `funded` (as an operator's later move would leave it), the task reads `canceled` but was accepted.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET status = 'funded', review_reason = NULL WHERE id = ?", f.pay));
    expect(refused(await refund(r, f.task, (await row(r, f.task)).version))).toEqual([409, "payment_locked"]);
    expect(await refundCalls(f.pay)).toEqual([]);
  });

  it("judges 'before acceptance' by whether the task was ever accepted: given back and offered again", async () => {
    const r = await room();
    const f = await funded(r);
    await accepted(r, f);
    const t = await task(r, f.task);
    expect((await api(r.payee, "POST", at(r, `/tasks/${f.task}/release`), { version: t.version, reason: "Back later" })).status).toBe(200);
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "payee_released" });
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET status = 'funded', review_reason = NULL WHERE id = ?", f.pay));
    const u = await task(r, f.task);
    const offered = await api(r.owner, "POST", at(r, `/tasks/${f.task}/assign`), { assignee: r.payee.id, version: u.version });
    expect([offered.status, offered.body?.status], offered.text).toEqual([200, "offered"]);
    // The payer can't refund it, and the 7-day sweep doesn't: it was accepted once.
    expect(refused(await refund(r, f.task, (await row(r, f.task)).version))).toEqual([409, "payment_locked"]);
    await sweepAt(r, Date.now() + 8 * DAY);
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("funded");
    expect(await refundCalls(f.pay)).toEqual([]);
  });

  it("keeps an earlier attempt and its refund's ID when a new attempt replaces it", async () => {
    const r = await room();
    const f = await funded(r);
    expect((await refund(r, f.task, (await row(r, f.task)).version)).status).toBe(200);
    const first = (await refundRow(r, f.pay)).refund_id;
    await script("refund", { id: first, status: "failed" });
    await nudge(first, "refund.failed");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "refund_failed" });
    expect((await refund(r, f.task, (await row(r, f.task)).version, OP)).status).toBe(200);
    expect(await refundRow(r, f.pay)).toMatchObject({ attempt: 2, outcome: "created" });
    const kept = await inRoom(r.id, (sql) => sql.exec("SELECT attempt, outcome, refund_id FROM task_payment_refund_earlier WHERE payment_id = ?", f.pay).toArray().map((e: any) => ({ ...e })));
    expect(kept).toEqual([{ attempt: 1, outcome: "failed", refund_id: first }]);
  });
});

describe("logs and events (PT-12)", () => {
  it("carry IDs and codes only", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    const r = await room();
    // An amount no ID is likely to hold, so the check below means something.
    const f = await funded(r, 31_337);
    expect((await refund(r, f.task, (await row(r, f.task)).version)).status).toBe(200);
    await alarmPass(stub(r.id));
    const refundId = (await refundRow(r, f.pay)).refund_id;
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT * FROM event WHERE type LIKE 'payment.%'").toArray().map((e: any) => JSON.stringify(e)));
    // The amount as a number of its own, never digits inside a random hex ID (evt_…31337…).
    const amount = /(?<!\w)31337(?!\w)/;
    expect(["evt_ab31337cd", "rel_31337ab"].filter((text) => amount.test(text))).toEqual([]);
    expect(['"amount":31337', "amount=31337 usd"].every((text) => amount.test(text))).toBe(true);
    for (const text of [...lines, ...events]) {
      expect(text).not.toMatch(amount);
      expect(text).not.toContain(refundId);
      expect(text).not.toContain(f.intent);
      expect(text).not.toContain("rk_test");
    }
  });
});

describe("closed bodies (architect 2026-12-13)", () => {
  it("a refund refuses an unnamed field only to someone who may refund, before Stripe or the ledger", async () => {
    const r = await room();
    const f = await funded(r);
    const version = (await row(r, f.task)).version;
    const path = at(r, `/tasks/${f.task}/payment/refund`);
    const extra = { bogus: true };
    // Anyone but the payer or an operator: the same answer, extra field or not.
    for (const who of [r.admin, r.member, r.payee]) {
      const plain = await api(who, "POST", path, { version });
      expect(refused(plain), who.id).toEqual([403, "not_allowed"]);
      expect(refused(await api(who, "POST", path, { version, ...extra })), who.id).toEqual(refused(plain));
    }
    // The payer's extra field is refused: no refund asked of Stripe, no refund row, the record and its ledger place as they were.
    expect(refused(await api(r.owner, "POST", path, { version, ...extra }))).toEqual([400, "invalid_argument"]);
    expect(await refundCalls(f.pay)).toEqual([]);
    expect(await refundRow(r, f.pay)).toEqual({});
    expect((await row(r, f.task))).toMatchObject({ status: "funded", version });
    expect(await ledgerOpen(r, f.pay)).toBe(1);
    const done = await refund(r, f.task, version);
    expect([done.status, done.body?.status], done.text).toEqual([200, "refund_pending"]);
  });
});
