import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Operator controls (issue 846, docs/spec/PAID-TASKS.md sections 2.4, 3.5 and 6; slice P8). This file's pool switches
// `PAID_TASKS` on (vitest.config.ts); payment-kill-switch.spec.ts holds PT-11 with it off. Stripe's stand-in
// (test/fake-stripe.ts) makes the Checkout Sessions, transfers and refunds, answers the reads and lists a test scripts, and
// records every call, so "nothing was sent" is seen, not assumed. No test reaches Stripe.
//
// Unlike the other payment files, these rooms keep the pilot's own ledger, not one each: the operators' queue and P8's
// actions find rooms through it. Every person here is new to each test, so the ledger's limits never bind.
//
// - The queue: operators only, everyone else a route that doesn't exist; oldest first; the cause kept beside
//   `transfer_outcome_unknown`; a confirmed release whose transfer is unknown and whose charge was then disputed.
// - Settling a transfer whose outcome is unknown: one found is recorded and closes the ledger once; none found goes back
//   to a retry under a new attempt; anything else, or a call too recent, changes nothing.
// - Disputes: a `dp_` nudge is routed by its charge; won goes to review and back to funded only by an operator; lost is
//   refund accounting only; the gate before a transfer reads the dispute's status, not the charge's flag.
// - An operator's way from review back to funded, with a reason, and an operator's refund from outside the room.
// - Reconciliation: a charge refunded in Stripe's Dashboard, a refund that fails after it succeeded, and a refund pending
//   past its deadline each go to review.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OP: Who = { id: "per_operator_one", org: "org_op_ops" };
const OP_TWO: Who = { id: "per_operator_two", org: "org_op_ops" };
const AGENT_ORG = "org_op_agents";
const AGENT: Who = { id: "agt_op_member", org: AGENT_ORG, kind: "agent" };
const COORDINATOR: Who = { id: "agt_op_coord", org: AGENT_ORG, kind: "agent" };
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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `op-key-${unique()}`;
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
  const registrar: Who = { id: "per_op_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of [AGENT, COORDINATOR]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

const flag = (person: string, which: "payouts" | "payer", approved = true) =>
  api(OP, "POST", `/v1/operator/people/${person}/${which}`, { approved, reason: "pilot_invite" });

async function readyPayee(org: string): Promise<{ who: Who; account: string }> {
  const who: Who = { id: `per_OpPayee${unique()}`, org };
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
  const org = `org_op_${n}`;
  const owner: Who = { id: `per_OpOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Paid operators" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  expect((await flag(owner.id, "payer")).status).toBe(200);
  const admin: Who = { id: `per_OpAdmin${n}`, org };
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
const action = (pay: string, what: "settle-transfer" | "resume" | "refund", body: object, who: Who = OP, idempotencyKey?: string) =>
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
/** A no-code task offered to the payee, funded by a card payment Podster read as succeeded, then accepted (unless `accept` is false). */
async function funded(r: Room, amount = 2500, accept = true): Promise<Funded> {
  const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Write the order page copy", instructions: "Write it.", assignee: r.payee.id, reviewer: r.admin.id });
  expect([made.status, made.body?.status], made.text).toEqual([200, "offered"]);
  const task = made.body.id as string;
  const set = await api(r.owner, "PUT", at(r, `/tasks/${task}/payment`), { amount_minor: amount, currency: "usd", version: null });
  expect(set.status, set.text).toBe(200);
  const open = await api(r.owner, "POST", at(r, `/tasks/${task}/payment/checkout`), { version: set.body.version });
  expect(open.status, open.text).toBe(200);
  const session = (await row(r, task)).checkout_session_id as string;
  const intent = `pi_op${unique()}`;
  const charge = `ch_op${unique()}`;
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

describe("the operators' queue", () => {
  it("is for operators only, and answers anyone else as a route that doesn't exist", async () => {
    for (const agent of [AGENT, COORDINATOR]) expect(refused(await queue(agent))).toEqual([403, "person_only"]);
    const r = await room();
    for (const who of [r.owner, r.admin, r.payee]) expect(refused(await queue(who)), who.id).toEqual([404, "not_found"]);
    const read = await queue(OP);
    expect(read.status, read.text).toBe(200);
    expect(Array.isArray(read.body.payments)).toBe(true);
    for (const bad of ["x", "1.pay_x", `-1.pay_${"ab".repeat(16)}`]) expect(refused(await queue(OP, bad)), bad).toEqual([400, "invalid_argument"]);
    // P8's actions are operators' too, and an agent is refused first.
    const pay = `pay_${"ab".repeat(16)}`;
    for (const what of ["settle-transfer", "resume", "refund"] as const) {
      expect(refused(await action(pay, what, { version: 1 }, AGENT))).toEqual([403, "person_only"]);
      expect(refused(await action(pay, what, { version: 1 }, r.owner))).toEqual([404, "not_found"]);
    }
    // An operator naming a record no ledger holds learns only that it isn't there.
    expect(refused(await action(pay, "settle-transfer", { version: 1 }))).toEqual([404, "not_found"]);
  });

  it("lists a release awaiting a confirm with its room and Stripe IDs, oldest first, and leaves a funded record out", async () => {
    const r = await room();
    const a = await approved(r);
    const plain = await funded(r);
    const item = await ours(a.pay);
    expect(item).toEqual({
      workspace_id: r.id,
      payment: expect.objectContaining({ id: a.pay, status: "release_approved", amount_minor: 2500 }),
      stripe: { payment_intent_id: a.intent, charge_id: a.charge, transfer_id: null, payee_account_id: r.account },
      review_cause: null,
    });
    expect(await ours(plain.pay)).toBeUndefined();
    // A cursor at this record starts after it.
    const after = await queue(OP, `${(await row(r, a.task)).updated_at}.${a.pay}`);
    expect(after.status, after.text).toBe(200);
    expect(after.body.payments.some((p: any) => p.payment.id === a.pay)).toBe(false);
    const all = (await queue()).body.payments.map((p: any) => p.payment.updated_at);
    expect(all).toEqual([...all].sort((x: number, y: number) => x - y));
  });

  it("lists a confirmed release whose transfer is unknown and whose charge was then disputed (P7's review)", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "status");
    await script("charge", { id: a.charge, disputed: true });
    await script("dispute", { id: `dp_op${unique()}`, charge: a.charge, payment_intent: a.intent, status: "needs_response" });
    await nudge(a.charge, "charge.dispute.created");
    await alarmPass(stub(r.id));
    const held = await row(r, a.task);
    expect([held.status, held.dispute_status]).toEqual(["release_confirmed", "open"]);
    const item = await ours(a.pay);
    expect(item?.payment).toMatchObject({ status: "release_confirmed", dispute_status: "open" });
  });
});

describe("settling a transfer whose outcome is unknown", () => {
  it("records the one transfer Stripe made, as transferred, and closes the ledger once", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "lost");
    // Too soon after the call: a call still under way could make one after the listing.
    expect(refused(await action(a.pay, "settle-transfer", { version: (await row(r, a.task)).version }))).toEqual([409, "transfer_unclear"]);
    await quietFor(r, a.pay, 2 * HOUR);
    const version = (await row(r, a.task)).version;
    // Never the payer's or payee's operator: none of them is one here, so a wrong version shows the row checks run.
    expect(refused(await action(a.pay, "settle-transfer", { version: version + 1 }))).toEqual([409, "version_conflict"]);
    const asked = `op-settle-${unique()}`;
    const settled = await action(a.pay, "settle-transfer", { version }, OP, asked);
    expect(settled.status, settled.text).toBe(200);
    expect(settled.body).toMatchObject({ status: "transferred", review_reason: null });
    expect(settled.body.transferred_at).toEqual(expect.any(Number));
    const held = await row(r, a.task);
    expect(held.transfer_id).toMatch(/^tr_Fake/);
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "created" });
    expect(await events(r, "payment.transferred")).toEqual([OP.id]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(0);
    // The same key answers what it committed; a new one finds nothing to settle. No transfer was asked for again.
    expect((await action(a.pay, "settle-transfer", { version }, OP, asked)).body.status).toBe("transferred");
    expect(refused(await action(a.pay, "settle-transfer", { version: held.version }))).toEqual([409, "payment_locked"]);
    expect(await transferPosts(a.pay)).toHaveLength(1);
    expect(await ours(a.pay)).toBeUndefined();
  });

  it("records that Stripe holds none for a record held for a failed charge, and keeps it in review for that cause", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "status");
    // The charge then reads as failed: payment_failed_after_funding, but a transfer may exist, so the reason is the transfer's.
    await script("intent", { id: a.intent, status: "requires_payment_method" });
    await nudge(a.intent, "payment_intent.payment_failed");
    await alarmPass(stub(r.id));
    expect((await row(r, a.task)).review_reason).toBe("transfer_outcome_unknown");
    const item = await ours(a.pay);
    expect(item).toMatchObject({ payment: { status: "needs_review", review_reason: "transfer_outcome_unknown" }, review_cause: "payment_failed_after_funding" });
    await quietFor(r, a.pay, 2 * HOUR);
    const settled = await action(a.pay, "settle-transfer", { version: (await row(r, a.task)).version }, OP_TWO);
    expect(settled.status, settled.text).toBe(200);
    // The transfer is settled (none was made); the failed charge still holds the record in review (PR 970's review).
    expect(settled.body).toMatchObject({ status: "needs_review", review_reason: "payment_failed_after_funding", transferred_at: null });
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "failed" });
    expect(await events(r, "payment.transfer_failed")).toEqual([OP_TWO.id]);
    // No confirm moves it now, and nothing more was asked of Stripe.
    expect(refused(await confirm(a.pay, settled.body.version))).toEqual([409, "payment_locked"]);
    expect(await transferPosts(a.pay)).toHaveLength(1);
  });

  it("changes nothing when Stripe's list isn't exactly none or exactly the one asked for", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "lost");
    await script("transfer", { key: `by-hand-${a.pay}`, id: `tr_op${unique()}`, amount: 2500, currency: "usd", destination: r.account, source_transaction: a.charge, transfer_group: a.pay });
    await quietFor(r, a.pay, 2 * HOUR);
    const before = await row(r, a.task);
    expect(refused(await action(a.pay, "settle-transfer", { version: before.version }))).toEqual([409, "transfer_unclear"]);
    const after = await row(r, a.task);
    expect([after.status, after.version, after.transfer_id]).toEqual(["release_confirmed", before.version, null]);
    expect(await ledgerOpen(a.pay)).toBe(1);
  });
});

describe("a transfer retried after settling", () => {
  it("uses a new attempt's key", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "status");
    await quietFor(r, a.pay, 2 * HOUR);
    const settled = await action(a.pay, "settle-transfer", { version: (await row(r, a.task)).version });
    expect(settled.body.status, settled.text).toBe("transfer_failed");
    const retried = await confirm(a.pay, settled.body.version);
    expect(retried.body.status, retried.text).toBe("transferred");
    expect((await transferPosts(a.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${a.pay}:transfer_1`, `podster:${a.pay}:transfer_2`]);
  });
});

describe("disputes", () => {
  it("routes a dispute's nudge by its charge, and holds the payment before release", async () => {
    const r = await room();
    const f = await funded(r);
    const dispute = `dp_op${unique()}`;
    await script("charge", { id: f.charge, disputed: true });
    await script("dispute", { id: dispute, charge: f.charge, payment_intent: f.intent, status: "needs_response" });
    await nudge(dispute, "charge.dispute.created");
    // Podster read the dispute itself, for its charge, and the nudge reached the room.
    expect((await stripeCalls(`id=${dispute}`)).map((c) => c.path)).toEqual([`/v1/disputes/${dispute}`]);
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "disputed", dispute_status: "open" });
    // A dispute Podster can't place goes nowhere: no index names its charge.
    const stray = `dp_op${unique()}`;
    await script("dispute", { id: stray, charge: `ch_op${unique()}`, status: "needs_response" });
    await nudge(stray, "charge.dispute.created");
  });

  it("sends a won dispute to review, back to funded only by an operator, and lets the transfer through on the dispute's status", async () => {
    const r = await room();
    const f = await funded(r);
    const dispute = `dp_op${unique()}`;
    await script("charge", { id: f.charge, disputed: true });
    await script("dispute", { id: dispute, charge: f.charge, payment_intent: f.intent, status: "under_review" });
    await nudge(dispute, "charge.dispute.created");
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("disputed");
    // Won: the charge stays `disputed`, as Stripe's does.
    await script("dispute", { id: dispute, status: "won" });
    await nudge(dispute, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    const won = await row(r, f.task);
    expect([won.status, won.review_reason, won.dispute_status]).toEqual(["needs_review", "dispute_won", "won"]);
    expect(await events(r, "payment.dispute_closed")).toEqual(["podster"]);
    // Back to funded, by an operator, with a reason.
    const resumed = await action(f.pay, "resume", { version: won.version, reason: "dispute_won" });
    expect(resumed.status, resumed.text).toBe(200);
    expect(resumed.body).toMatchObject({ status: "funded", review_reason: null, dispute_status: "won" });
    const kept = await inRoom(r.id, (sql) => sql.exec("SELECT operator_id, reason, ended_review FROM task_payment_resume WHERE payment_id = ?", f.pay).toArray().map((x: any) => ({ ...x })));
    expect(kept).toEqual([{ operator_id: OP.id, reason: "dispute_won", ended_review: "dispute_won" }]);
    expect(await events(r, "payment.resumed")).toEqual([OP.id]);
    // The gate before the transfer reads the dispute's status: won, so the transfer is made.
    await completed(r, f);
    const asked = await api(r.owner, "POST", at(r, `/tasks/${f.task}/payment/release`), { version: (await row(r, f.task)).version });
    expect(asked.body?.status, asked.text).toBe("release_approved");
    const done = await confirm(f.pay, asked.body.version);
    expect(done.body?.status, done.text).toBe("transferred");
  });

  it("makes a lost dispute before release refund accounting only: refunded, the ledger closed, nothing asked of Stripe", async () => {
    const r = await room();
    const f = await funded(r);
    const dispute = `dp_op${unique()}`;
    // For the whole charge: a lost dispute for part of it isn't refund accounting (slice P8b).
    await script("charge", { id: f.charge, disputed: true, amount: 2500 });
    await script("dispute", { id: dispute, charge: f.charge, payment_intent: f.intent, status: "needs_response", amount: 2500 });
    await nudge(dispute, "charge.dispute.created");
    await alarmPass(stub(r.id));
    await script("dispute", { id: dispute, status: "lost" });
    await nudge(dispute, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "refunded", dispute_status: "lost", review_reason: null });
    expect(await refundPosts(f.pay)).toEqual([]);
    expect(await transferPosts(f.pay)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
  });
});

describe("back to funded", () => {
  it("is an operator's, with a reason, from a review that doesn't put the money in doubt, and restarts the sweeps' clock", async () => {
    const r = await room();
    const f = await funded(r);
    // Funded 31 days ago: the 30-day sweep sends it to review.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET funded_at = funded_at - ? WHERE id = ?", 31 * DAY, f.pay));
    await sweepAt(r, Date.now());
    await alarmPass(stub(r.id));
    const held = await row(r, f.task);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "funded_thirty_days"]);
    for (const agent of [AGENT, COORDINATOR]) expect(refused(await action(f.pay, "resume", { version: held.version, reason: "reviewed" }, agent))).toEqual([403, "person_only"]);
    expect(refused(await action(f.pay, "resume", { version: held.version, reason: "reviewed" }, r.owner))).toEqual([404, "not_found"]);
    for (const body of [{ version: held.version }, { version: held.version, reason: "because" }, { version: held.version, reason: "reviewed", extra: 1 }]) {
      expect(refused(await action(f.pay, "resume", body)), JSON.stringify(body)).toEqual([400, "invalid_argument"]);
    }
    expect(refused(await action(f.pay, "resume", { version: held.version + 1, reason: "reviewed" }))).toEqual([409, "version_conflict"]);
    const resumed = await action(f.pay, "resume", { version: held.version, reason: "reviewed" });
    expect(resumed.status, resumed.text).toBe(200);
    expect(resumed.body).toMatchObject({ status: "funded", review_reason: null });
    // The sweep counts from the resume now, not from funding 31 days ago.
    await sweepAt(r, Date.now() + DAY);
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("funded");
  });

  it("is refused for a record set aside from its task, whose refund then failed: in review under its own event, set aside in the queue (PAID-TASKS.md section 3.6)", async () => {
    const r = await room();
    // Refunded before acceptance: only such a record is ever set aside.
    const f = await funded(r, 2500, false);
    await operatorRefund(r, f);
    const refund = (await inRoom(r.id, (sql) => sql.exec("SELECT refund_id FROM task_payment_refund WHERE payment_id = ?", f.pay).one())).refund_id as string;
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
    // Its watch over, the payer sets it aside: the task carries no record now.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_refund_watch SET watch_until = 1 WHERE payment_id = ?", f.pay));
    const removed = await api(r.owner, "DELETE", at(r, `/tasks/${f.task}/payment`), { version: (await row(r, f.task)).version });
    expect([removed.status, removed.body], removed.text).toEqual([200, { paid: false, funded: false }]);
    // A late nudge finds its refund failed after all: the money is Podster's again, and an operator decides.
    await script("refund", { id: refund, status: "failed" });
    await nudge(refund, "refund.failed");
    await alarmPass(stub(r.id));
    const held = await inRoom(r.id, (sql) => ({ ...sql.exec("SELECT status, review_reason, retired_at, version FROM task_payment WHERE id = ?", f.pay).one() }) as any);
    expect(held).toMatchObject({ status: "needs_review", review_reason: "refund_failed_after_success" });
    expect(held.retired_at).toBeGreaterThan(0);
    expect(await events(r, "payment.set_aside_needs_review")).toEqual(["podster"]);
    expect(await events(r, "payment.needs_review")).toEqual([]);
    // The queue says it's the set-aside funding.
    const item = await ours(f.pay);
    expect(item.payment).toMatchObject({ id: f.pay, status: "needs_review" });
    expect(item.payment.retired_at).toBe(held.retired_at);
    // Never funded again: it ends refunded or closed.
    expect(refused(await action(f.pay, "resume", { version: held.version, reason: "reviewed" }))).toEqual([409, "payment_locked"]);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT status FROM task_payment WHERE id = ?", f.pay).one().status)).toBe("needs_review");
    expect((await api(AGENT, "GET", at(r, `/tasks/${f.task}`))).body.payment).toEqual({ paid: false, funded: false });
  });

  it("is refused once the charge was refunded in Stripe's Dashboard, and for a review that puts the money in doubt", async () => {
    const r = await room();
    const f = await funded(r);
    await script("charge", { id: f.charge, amount_refunded: 2500 });
    await nudge(f.charge, "charge.refunded");
    await alarmPass(stub(r.id));
    const held = await row(r, f.task);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "refunded_outside_podster"]);
    expect(await events(r, "payment.needs_review")).toEqual(["podster"]);
    expect(refused(await action(f.pay, "resume", { version: held.version, reason: "reviewed" }))).toEqual([409, "payment_locked"]);
    // Nor refunded again through Podster: Stripe would refuse a charge already refunded.
    expect(refused(await action(f.pay, "refund", { version: held.version }))).toEqual([409, "payment_locked"]);
    expect(await refundPosts(f.pay)).toEqual([]);
    // Noticed once: another read changes nothing.
    await nudge(f.charge, "charge.refunded");
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).version).toBe(held.version);
  });
});

describe("an operator's refund from the queue", () => {
  it("refunds a funded record from outside the room, read back from Stripe", async () => {
    const r = await room();
    const f = await funded(r);
    const version = (await row(r, f.task)).version;
    // The operator isn't in the room: the room's own route is closed to them.
    const inside = await api(OP, "POST", at(r, `/tasks/${f.task}/payment/refund`), { version });
    expect(inside.status, inside.text).not.toBe(200);
    expect(await refundPosts(f.pay)).toEqual([]);
    const done = await action(f.pay, "refund", { version });
    expect(done.status, done.text).toBe(200);
    expect(done.body.status).toBe("refund_pending");
    expect((await refundPosts(f.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${f.pay}:refund_1`]);
    const cause = await inRoom(r.id, (sql) => sql.exec("SELECT cause, requested_by FROM task_payment_refund WHERE payment_id = ?", f.pay).one());
    expect({ ...cause }).toEqual({ cause: "operator", requested_by: OP.id });
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
  });
});

describe("reconciliation", () => {
  it("sends a release whose charge was refunded in the Dashboard to review at the confirm, and transfers nothing", async () => {
    const r = await room();
    const a = await approved(r);
    await script("charge", { id: a.charge, amount_refunded: 1000 });
    const reviewed = await confirm(a.pay, a.version);
    expect(reviewed.status, reviewed.text).toBe(200);
    expect(reviewed.body).toMatchObject({ status: "needs_review", review_reason: "refunded_outside_podster" });
    expect(await transferPosts(a.pay)).toEqual([]);
  });

  it("notices a refund that fails after it succeeded, and counts the money in the ledger again", async () => {
    const r = await room();
    const f = await funded(r);
    await operatorRefund(r, f);
    const refund = (await inRoom(r.id, (sql) => sql.exec("SELECT refund_id FROM task_payment_refund WHERE payment_id = ?", f.pay).one())).refund_id as string;
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
    const watch = await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment_refund_watch WHERE payment_id = ?", f.pay).one().n);
    expect(watch).toBe(1);
    // Still read while watched.
    expect((await row(r, f.task)).due_read_at).toEqual(expect.any(Number));
    await script("refund", { id: refund, status: "failed" });
    await nudge(refund, "refund.failed");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "refund_failed_after_success", refund_status: "failed" });
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(1);
    // An operator may refund it again, as a new attempt.
    const again = await action(f.pay, "refund", { version: (await row(r, f.task)).version });
    expect(again.status, again.text).toBe(200);
    expect((await refundPosts(f.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${f.pay}:refund_1`, `podster:${f.pay}:refund_2`]);
  });

  it("sends a refund pending past its deadline to review, and settles it if it succeeds after", async () => {
    const r = await room();
    const f = await funded(r);
    await operatorRefund(r, f);
    const refund = (await inRoom(r.id, (sql) => sql.exec("SELECT refund_id FROM task_payment_refund WHERE payment_id = ?", f.pay).one())).refund_id as string;
    await script("refund", { id: refund, status: "pending" });
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_refund SET requested_at = requested_at - ? WHERE payment_id = ?", 11 * DAY, f.pay));
    await sweepAt(r, Date.now());
    await alarmPass(stub(r.id));
    const held = await row(r, f.task);
    expect([held.status, held.review_reason, held.refund_status]).toEqual(["needs_review", "refund_pending_too_long", "pending"]);
    // No second refund while the first may still settle.
    expect(refused(await action(f.pay, "refund", { version: held.version }))).toEqual([409, "payment_locked"]);
    await script("refund", { id: refund, status: "succeeded" });
    await nudge(refund, "refund.updated");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "refunded", refund_status: "succeeded", review_reason: null });
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
  });
});

/** An operator refunds a funded, accepted record from the queue: the refund is asked for at once, and read back later. */
async function operatorRefund(r: Room, f: Funded) {
  const done = await action(f.pay, "refund", { version: (await row(r, f.task)).version });
  expect([done.status, done.body?.status], done.text).toEqual([200, "refund_pending"]);
}

describe("PR 970's review", () => {
  it("refuses to settle a record whose transfer is known, after a Dashboard refund, and changes nothing", async () => {
    const r = await room();
    const a = await approved(r);
    const done = await confirm(a.pay, a.version);
    expect(done.body?.status, done.text).toBe("transferred");
    await script("charge", { id: a.charge, amount_refunded: 2500 });
    await nudge(a.charge, "charge.refunded");
    await alarmPass(stub(r.id));
    const held = await row(r, a.task);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "transfer_outcome_unknown"]);
    expect((await ours(a.pay))?.review_cause).toBe("refunded_outside_podster");
    await quietFor(r, a.pay, 2 * HOUR);
    expect(refused(await action(a.pay, "settle-transfer", { version: held.version }))).toEqual([409, "payment_locked"]);
    const after = await row(r, a.task);
    expect([after.status, after.review_reason, after.version]).toEqual(["needs_review", "transfer_outcome_unknown", held.version]);
    expect((await ours(a.pay))?.review_cause).toBe("refunded_outside_podster");
  });

  it("records a transfer found for a record held for a lost dispute, and keeps it in review with that cause", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "lost");
    const dispute = `dp_op${unique()}`;
    await script("charge", { id: a.charge, disputed: true });
    await script("dispute", { id: dispute, charge: a.charge, payment_intent: a.intent, status: "lost" });
    await nudge(dispute, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    const held = await row(r, a.task);
    expect([held.status, held.review_reason, held.dispute_status]).toEqual(["needs_review", "transfer_outcome_unknown", "lost"]);
    expect((await ours(a.pay))?.review_cause).toBe("dispute_lost");
    await quietFor(r, a.pay, 2 * HOUR);
    const settled = await action(a.pay, "settle-transfer", { version: held.version });
    expect(settled.status, settled.text).toBe(200);
    expect(settled.body).toMatchObject({ status: "needs_review", review_reason: "dispute_lost", transferred_at: null });
    expect((await row(r, a.task)).transfer_id).toMatch(/^tr_Fake/);
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "created" });
    expect((await ours(a.pay))?.review_cause).toBe("dispute_lost");
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(1);
  });

  it("refuses 'none found' for a record that holds a transfer", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "status");
    await quietFor(r, a.pay, 2 * HOUR);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET transfer_id = ? WHERE id = ?", `tr_op${unique()}`, a.pay));
    const before = await row(r, a.task);
    expect(refused(await action(a.pay, "settle-transfer", { version: before.version }))).toEqual([409, "transfer_unclear"]);
    const after = await row(r, a.task);
    expect([after.status, after.version]).toEqual(["release_confirmed", before.version]);
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "unknown" });
  });

  it("still reopens the ledger when a close reached it but its answer was lost", async () => {
    const r = await room();
    const f = await funded(r);
    await operatorRefund(r, f);
    const refund = (await inRoom(r.id, (sql) => sql.exec("SELECT refund_id FROM task_payment_refund WHERE payment_id = ?", f.pay).one())).refund_id as string;
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("refunded");
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(0);
    // The close reached the ledger, but the room never heard: it still owes it.
    await inRoom(r.id, (sql) => sql.exec("INSERT OR REPLACE INTO payment_ledger_close_owed (payment_id, ledger, next_attempt_at) VALUES (?, ?, ?)", f.pay, LEDGER, Date.now() + DAY));
    await script("refund", { id: refund, status: "failed" });
    await nudge(refund, "refund.failed");
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).review_reason).toBe("refund_failed_after_success");
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(f.pay)).toBe(1);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM payment_ledger_close_owed WHERE payment_id = ?", f.pay).one().n)).toBe(0);
  });

  it("reads a page of disputes that says there are more as open", async () => {
    const r = await room();
    const f = await funded(r);
    const dispute = `dp_op${unique()}`;
    await script("charge", { id: f.charge, disputed: true });
    await script("dispute", { id: dispute, charge: f.charge, payment_intent: f.intent, status: "needs_response" });
    await nudge(dispute, "charge.dispute.created");
    await alarmPass(stub(r.id));
    expect((await row(r, f.task)).status).toBe("disputed");
    await script("dispute", { id: dispute, status: "won" });
    // Scripted by the charge's ID, which the charge's own read meets first: two, so the list's answer is the second.
    await fault(f.charge, "more", 2);
    await nudge(dispute, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "disputed", dispute_status: "open" });
    // The whole list, next time: won.
    await nudge(dispute, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    expect(await row(r, f.task)).toMatchObject({ status: "needs_review", review_reason: "dispute_won", dispute_status: "won" });
  });
});

describe("PR 970's delta review", () => {
  it("settles to transferred a record held for a harmless cause, payee_not_ready, and closes the ledger", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "lost");
    // The payee turns restricted; confirming again repeats the attempt, finds them not ready, and holds it for review.
    await script("account", { id: r.account, country: "US", transfers: "inactive", currently_due: ["external_account"], past_due: ["external_account"], disabled_reason: "requirements.past_due" });
    const again = await confirm(a.pay, (await row(r, a.task)).version);
    expect(again.status, again.text).toBe(200);
    expect(again.body).toMatchObject({ status: "needs_review", review_reason: "transfer_outcome_unknown" });
    expect((await ours(a.pay))?.review_cause).toBe("payee_not_ready");
    await quietFor(r, a.pay, 2 * HOUR);
    const settled = await action(a.pay, "settle-transfer", { version: (await row(r, a.task)).version });
    expect(settled.status, settled.text).toBe(200);
    expect(settled.body).toMatchObject({ status: "transferred", review_reason: null });
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment_review_cause WHERE payment_id = ?", a.pay).one().n)).toBe(0);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(0);
  });

  it("settles to transferred a record held with the cause dispute_won, and closes the ledger", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "lost");
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE task_payment SET status = 'needs_review', review_reason = 'transfer_outcome_unknown', dispute_status = 'won', version = version + 1 WHERE id = ?", a.pay);
      sql.exec("INSERT INTO task_payment_review_cause (payment_id, cause, set_at) VALUES (?, 'dispute_won', 1)", a.pay);
    });
    await quietFor(r, a.pay, 2 * HOUR);
    const settled = await action(a.pay, "settle-transfer", { version: (await row(r, a.task)).version });
    expect(settled.status, settled.text).toBe(200);
    expect(settled.body).toMatchObject({ status: "transferred", review_reason: null });
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(0);
  });

  it("makes a lost dispute with no transfer refund accounting: refunded, the ledger closed, nothing asked of Stripe", async () => {
    const r = await room();
    const a = await unknownTransfer(r, "status");
    const dispute = `dp_op${unique()}`;
    await script("charge", { id: a.charge, disputed: true, amount: 2500 });
    await script("dispute", { id: dispute, charge: a.charge, payment_intent: a.intent, status: "lost", amount: 2500 });
    await nudge(dispute, "charge.dispute.closed");
    await alarmPass(stub(r.id));
    const held = await row(r, a.task);
    expect([held.status, held.review_reason, held.dispute_status]).toEqual(["needs_review", "transfer_outcome_unknown", "lost"]);
    expect((await ours(a.pay))?.review_cause).toBe("dispute_lost");
    await quietFor(r, a.pay, 2 * HOUR);
    const settled = await action(a.pay, "settle-transfer", { version: held.version });
    expect(settled.status, settled.text).toBe(200);
    expect(settled.body).toMatchObject({ status: "refunded", review_reason: null, dispute_status: "lost", transferred_at: null });
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "failed" });
    expect(await refundPosts(a.pay)).toEqual([]);
    await alarmPass(stub(r.id));
    expect(await ledgerOpen(a.pay)).toBe(0);
  });
});

describe("closed bodies (architect 2026-12-13)", () => {
  it("every operator action on a record refuses an unnamed field only to an operator, before Stripe, the ledger or the room", async () => {
    const r = await room();
    const f = await funded(r);
    const before = await row(r, f.task);
    const extra = { bogus: true };
    const actions: [string, object][] = [
      ["settle-transfer", { version: before.version }],
      ["resume", { version: before.version, reason: "reviewed" }],
      ["refund", { version: before.version }],
      ["close", { version: before.version, reason: "other" }],
      ["refund-remainder", { version: before.version }],
    ];
    for (const [segment, body] of actions) {
      const path = `/v1/operator/payments/${f.pay}/${segment}`;
      // Anyone but an operator is answered as a route that doesn't exist, extra field or not.
      for (const sent of [body, { ...body, ...extra }]) expect(refused(await api(r.owner, "POST", path, sent)), segment).toEqual([404, "not_found"]);
      expect(refused(await api(OP, "POST", path, { ...body, ...extra })), segment).toEqual([400, "invalid_argument"]);
    }
    expect(await refundPosts(f.pay)).toEqual([]);
    expect(await transferPosts(f.pay)).toEqual([]);
    expect(await ledgerOpen(f.pay)).toBe(1);
    const after = await row(r, f.task);
    expect([after.status, after.version, after.review_reason]).toEqual([before.status, before.version, before.review_reason]);
  });
});
