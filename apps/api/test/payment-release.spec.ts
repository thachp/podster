import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Releasing a funded task's payment and the transfer (issue 846, docs/spec/PAID-TASKS.md sections 2.3, 3.5 and 4.4; slice
// P6). This file's pool switches `PAID_TASKS` on (vitest.config.ts). Stripe's stand-in (test/fake-stripe.ts) makes the
// Checkout Sessions and transfers and answers the reads a test scripts, and records every call, so "nothing was sent" is
// seen, not assumed. No test reaches Stripe.
//
// - The payer approves a release only of a task completed by an approval of its exact submission, independent of the
//   payee (PT-07); an owner or admin who isn't the payer can't; an agent never can.
// - An operator, never the payer or the payee, confirms; only then is the transfer made, with `source_transaction`, once
//   the charge and the payee's account are read again (PT-03; ruling 43).
// - One transfer however often it's asked (PT-13); a refused transfer is `transfer_failed`, tried again only by an
//   operator as a new attempt (PT-09); an unknown outcome repeats the same attempt.
// - Transferred is not paid out. Logs and events carry IDs only (PT-12).
// - Paid out ("Paid out", PT-01's last step): a transferred record becomes `paid_out` only once Podster finds the transfer's
//   payment in a payout of the payee's own account that Stripe reports `paid`, reading that account's payouts and their
//   balance transactions with `Stripe-Account`. A failed payout is followed to the payout that carries its money back.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OP: Who = { id: "per_operator_one", org: "org_pr_ops" };
const OP_TWO: Who = { id: "per_operator_two", org: "org_pr_ops" };
const AGENT_ORG = "org_pr_agents";
const AGENT: Who = { id: "agt_pr_member", org: AGENT_ORG, kind: "agent" };
const COORDINATOR: Who = { id: "agt_pr_coord", org: AGENT_ORG, kind: "agent" };
const READY = { country: "US", transfers: "active", currently_due: [], past_due: [], disabled_reason: null };
const RESTRICTED = { country: "US", transfers: "inactive", currently_due: ["external_account"], past_due: ["external_account"], disabled_reason: "requirements.past_due" };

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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `pr-key-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];
const script = (what: "session" | "intent" | "account" | "charge", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const fault = (id: string, kind: string, times = 1) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, kind, times }) });
const releaseHeld = (id: string) => fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id, all: true }) });
const transferRow = (r: { id: string }, pay: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT attempt, outcome FROM task_payment_transfer WHERE payment_id = ?", pay).toArray()[0] }) as any);
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const form = (call: { body: string }) => Object.fromEntries(new URLSearchParams(call.body));

async function nudge(object: string, type: string, account: string | null = null) {
  const event = { event_id: `evt_${unique()}`, event_type: type, object_id: object, account_id: account };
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
  const registrar: Who = { id: "per_pr_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of [AGENT, COORDINATOR]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

const flag = (person: string, which: "payouts" | "payer", approved = true) =>
  api(OP, "POST", `/v1/operator/people/${person}/${which}`, { approved, reason: "pilot_invite" });

/** A person an operator approved for payouts, whose account Podster read as ready. Answers them and their account. */
async function readyPayee(org: string): Promise<{ who: Who; account: string }> {
  const who: Who = { id: `per_PrPayee${unique()}`, org };
  touched.push(who.id);
  expect((await flag(who.id, "payouts")).status).toBe(200);
  expect((await api(who, "POST", "/v1/me/payouts/onboarding")).status).toBe(200);
  const account = await runInDurableObject(principal(who.id), (_: any, state: any) => state.storage.sql.exec("SELECT stripe_account_id FROM payout_account").one().stripe_account_id as string);
  await script("account", { id: account, ...READY });
  const standing = await api(who, "GET", "/v1/me/payouts");
  expect(standing.body.readiness, standing.text).toBe("ready");
  return { who, account };
}

type Room = { id: string; owner: Who; admin: Who; member: Who; payee: Who; account: string; ledger: string };
/** A private room whose owner an operator approved as a payer, with a human admin, a member, a ready payee and the agents. */
async function room(): Promise<Room> {
  const n = unique();
  const org = `org_pr_${n}`;
  const owner: Who = { id: `per_PrOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Paid release" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  expect((await flag(owner.id, "payer")).status).toBe(200);
  const admin: Who = { id: `per_PrAdmin${n}`, org };
  const member: Who = { id: `per_PrMember${n}`, org };
  const { who: payee, account } = await readyPayee(org);
  const ledger = `pr_ledger_${n}`;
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
    add(AGENT, "agent", "member");
    grant(AGENT, "all_create");
    add(COORDINATOR, "agent", "member");
    grant(COORDINATOR, "coordinate");
    sql.exec("CREATE TABLE test_payment_ledger (name TEXT)");
    sql.exec("INSERT INTO test_payment_ledger (name) VALUES (?)", ledger);
  });
  touched.push(ledger);
  return { id, owner, admin, member, payee, account, ledger };
}

const at = (r: Room, tail: string) => `/v1/workspaces/${r.id}${tail}`;
const row = (r: Room, task: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM task_payment WHERE task_id = ?", task).toArray()[0] }) as any);
const transfers = async (pay: string) => (await stripeCalls("path=/v1/transfers")).filter((c) => (c.idempotencyKey ?? "").includes(pay));
const indexed = async (object: string) => BINDINGS.DB.prepare("SELECT kind, workspace_id, task_id FROM stripe_object_index WHERE object_id = ?").bind(object).first();
const release = (r: Room, task: string, version: number, who: Who = r.owner, idempotencyKey?: string) =>
  api(who, "POST", at(r, `/tasks/${task}/payment/release`), { version }, idempotencyKey);
const confirm = (pay: string, version: number, who: Who = OP, idempotencyKey?: string) =>
  api(who, "POST", `/v1/operator/payments/${pay}/confirm`, { version }, idempotencyKey);

type Funded = { task: string; pay: string; intent: string; charge: string };
/** A no-code task offered to the payee, budgeted and funded by a card payment Podster read as succeeded, then accepted. */
async function funded(r: Room, amount = 2500): Promise<Funded> {
  const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Write the order page copy", instructions: "Write it.", assignee: r.payee.id, reviewer: r.admin.id });
  expect([made.status, made.body?.status], made.text).toEqual([200, "offered"]);
  const task = made.body.id as string;
  const set = await api(r.owner, "PUT", at(r, `/tasks/${task}/payment`), { amount_minor: amount, currency: "usd", version: null });
  expect(set.status, set.text).toBe(200);
  const open = await api(r.owner, "POST", at(r, `/tasks/${task}/payment/checkout`), { version: set.body.version });
  expect(open.status, open.text).toBe(200);
  const session = (await row(r, task)).checkout_session_id as string;
  const intent = `pi_pr${unique()}`;
  const charge = `ch_pr${unique()}`;
  await script("session", { id: session, status: "complete", payment_intent: intent });
  await script("intent", { id: intent, status: "succeeded", latest_charge: charge, amount, currency: "usd" });
  await nudge(session, "checkout.session.completed");
  await alarmPass(stub(r.id));
  expect((await row(r, task)).status).toBe("funded");
  const accepted = await api(r.payee, "POST", at(r, `/tasks/${task}/accept`), { version: made.body.version });
  expect(accepted.status, accepted.text).toBe(200);
  return { task, pay: set.body.id as string, intent, charge };
}

/** The payee submits, and `reviewer` approves submission 1. */
async function completed(r: Room, f: Funded, reviewer: Who = r.admin) {
  const now = await api(r.payee, "GET", at(r, `/tasks/${f.task}`));
  const submitted = await api(r.payee, "POST", at(r, `/tasks/${f.task}/submit`), { version: now.body.task.version, note: "Done." });
  expect(submitted.status, submitted.text).toBe(200);
  const verified = await api(reviewer, "POST", at(r, `/tasks/${f.task}/verify`), { submission_no: 1 });
  expect([verified.status, verified.body?.status], verified.text).toEqual([200, "completed"]);
}

/** A funded, completed task whose release the payer approved. */
async function approved(r: Room, amount = 2500) {
  const f = await funded(r, amount);
  await completed(r, f);
  const asked = await release(r, f.task, (await row(r, f.task)).version);
  expect([asked.status, asked.body?.status], asked.text).toEqual([200, "release_approved"]);
  return { ...f, version: asked.body.version as number };
}

describe("the payer's release", () => {
  it("is refused to an agent, to anyone but the payer, before completion, and at another version", async () => {
    const r = await room();
    const f = await funded(r);
    const version = (await row(r, f.task)).version;
    for (const agent of [AGENT, COORDINATOR]) expect(refused(await release(r, f.task, version, agent))).toEqual([403, "person_only"]);
    // An owner or admin who isn't the payer can't release someone else's money; the payer here is the owner.
    expect(refused(await release(r, f.task, version, r.admin))).toEqual([403, "not_allowed"]);
    expect(refused(await release(r, f.task, version, r.payee))).toEqual([403, "not_allowed"]);
    // PT-07: before the work is approved.
    expect(refused(await release(r, f.task, version))).toEqual([409, "release_not_reviewed"]);
    await completed(r, f);
    expect(refused(await release(r, f.task, version + 1))).toEqual([409, "version_conflict"]);
    // Nothing was approved, and nothing went to Stripe.
    expect((await row(r, f.task)).status).toBe("funded");
    expect(await transfers(f.pay)).toEqual([]);
  });

  it("is refused when the payee, or an agent the payee controls, or someone nobody can name, approved the work (PT-07)", async () => {
    const r = await room();
    const f = await funded(r);
    await completed(r, f);
    const version = (await row(r, f.task)).version;
    // The room's record of the approval names the admin, who controls themself.
    const review = await inRoom(r.id, (sql) => ({ ...sql.exec("SELECT submission_no, reviewer_id, reviewer_person FROM task_payment_review WHERE payment_id = ?", f.pay).one() }));
    expect(review).toEqual({ submission_no: 1, reviewer_id: r.admin.id, reviewer_person: r.admin.id });
    // Each case as the room would have recorded it (no route lets the payee review their own work here).
    for (const [reviewer, person] of [[r.payee.id, r.payee.id], [AGENT.id, r.payee.id], [AGENT.id, null]] as const) {
      await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_review SET reviewer_id = ?, reviewer_person = ? WHERE payment_id = ?", reviewer, person, f.pay));
      expect(refused(await release(r, f.task, version)), `${reviewer} ${person}`).toEqual([403, "self_review"]);
    }
    // A task approved before the room kept the record: nothing is guessed.
    await inRoom(r.id, (sql) => sql.exec("DELETE FROM task_payment_review WHERE payment_id = ?", f.pay));
    expect(refused(await release(r, f.task, version))).toEqual([409, "release_not_reviewed"]);
    expect((await row(r, f.task)).status).toBe("funded");
  });

  it("approves an independently reviewed task, moves no money, indexes the record for an operator, and replays its answer", async () => {
    const r = await room();
    const f = await funded(r);
    await completed(r, f);
    const version = (await row(r, f.task)).version;
    const asked = `pr-release-${unique()}`;
    const done = await release(r, f.task, version, r.owner, asked);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ status: "release_approved", release_approved_by: r.owner.id, release_confirmed_by: null, transferred_at: null });
    expect(await indexed(f.pay)).toEqual({ kind: "payment", workspace_id: r.id, task_id: f.task });
    const again = await release(r, f.task, version, r.owner, asked);
    expect([again.status, again.body]).toEqual([200, done.body]);
    expect(refused(await release(r, f.task, done.body.version))).toEqual([409, "payment_locked"]);
    expect(await transfers(f.pay)).toEqual([]);
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id FROM event WHERE type = 'payment.release_approved'").toArray().map((e: any) => ({ ...e })));
    expect(events).toEqual([{ actor_id: r.owner.id, subject_id: r.owner.id }]);
  });
});

describe("an operator's confirmation", () => {
  it("is for operators only, never the payer or payee, and answers anyone else as a route that doesn't exist", async () => {
    const r = await room();
    const a = await approved(r);
    expect(refused(await confirm(a.pay, a.version, AGENT))).toEqual([403, "person_only"]);
    for (const who of [r.owner, r.admin, r.payee, r.member]) expect(refused(await confirm(a.pay, a.version, who)), who.id).toEqual([404, "not_found"]);
    expect(refused(await confirm(`pay_${"0".repeat(32)}`, a.version))).toEqual([404, "not_found"]);
    expect(refused(await confirm("pay_nothex", a.version))).toEqual([404, "not_found"]);
    expect(refused(await confirm(a.pay, a.version + 1))).toEqual([409, "version_conflict"]);
    // An operator who is the payee can't confirm their own payment, and one who pays can't confirm theirs.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET payee_person_id = ? WHERE id = ?", OP.id, a.pay));
    expect(refused(await confirm(a.pay, a.version))).toEqual([403, "self_review"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET payee_person_id = ?, payer_person_id = ? WHERE id = ?", r.payee.id, OP.id, a.pay));
    expect(refused(await confirm(a.pay, a.version))).toEqual([403, "self_review"]);
    expect(await transfers(a.pay)).toEqual([]);
    expect((await row(r, a.task)).status).toBe("release_approved");
  });

  it("re-reads the charge and the payee, makes one transfer from the charge to the locked account, and shows Transferred, not Paid out", async () => {
    const r = await room();
    // An amount no ID is likely to hold, so the log check below means something.
    const a = await approved(r, 31_337);
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    const accountReads = (await stripeCalls(`id=${r.account}`)).length;
    const asked = `pr-confirm-${unique()}`;
    const done = await confirm(a.pay, a.version, OP, asked);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ status: "transferred", release_confirmed_by: OP.id, payout_status: null, review_reason: null });
    expect(done.body.transferred_at).toBeGreaterThan(0);
    // The payee's account was read from Stripe for this transfer, and the PaymentIntent too.
    expect((await stripeCalls(`id=${r.account}`)).length).toBeGreaterThan(accountReads);
    expect((await stripeCalls(`id=${a.intent}`)).length).toBeGreaterThan(0);
    const [made] = await transfers(a.pay);
    expect(made.idempotencyKey).toBe(`podster:${a.pay}:transfer_1`);
    expect(form(made)).toEqual({ amount: "31337", currency: "usd", destination: r.account, source_transaction: a.charge, transfer_group: a.pay });
    const held = await row(r, a.task);
    expect(held.transfer_id).toMatch(/^tr_Fake/);
    expect(await indexed(held.transfer_id)).toMatchObject({ kind: "transfer", task_id: a.task });
    // PT-13: the same key answers what it committed; a new key finds nothing to confirm. One transfer either way.
    const again = await confirm(a.pay, a.version, OP, asked);
    expect([again.status, again.body]).toEqual([200, done.body]);
    expect(refused(await confirm(a.pay, done.body.version, OP_TWO))).toEqual([409, "payment_locked"]);
    expect(await transfers(a.pay)).toHaveLength(1);
    // Released: the record's place in the pilot's ledger is closed.
    const open = await runInDurableObject(principal(r.ledger), (_: any, state: any) => state.storage.sql.exec("SELECT open FROM payment_ledger WHERE payment_id = ?", a.pay).one().open);
    expect(open).toBe(0);
    // The payer and the payee read Transferred; nothing says paid out.
    for (const who of [r.owner, r.payee]) expect((await api(who, "GET", at(r, `/tasks/${a.task}/payment`))).body).toMatchObject({ status: "transferred", payout_status: null });
    const types = await inRoom(r.id, (sql) => sql.exec("SELECT type, actor_id, subject_id FROM event WHERE type IN ('payment.release_confirmed', 'payment.transferred') ORDER BY created_at, type").toArray().map((e: any) => ({ ...e })));
    expect(types).toEqual([
      { type: "payment.release_confirmed", actor_id: OP.id, subject_id: r.owner.id },
      { type: "payment.transferred", actor_id: OP.id, subject_id: r.owner.id },
    ]);
    // PT-12: IDs and codes only.
    const joined = lines.join("\n");
    expect(joined).toContain(a.pay);
    for (const secret of ["31337", r.account, a.charge, held.transfer_id]) expect(joined).not.toContain(secret);
    // The task's other readers learn only that it's paid and funded.
    expect((await api(r.member, "GET", at(r, `/tasks/${a.task}`))).body.payment).toEqual({ paid: true, funded: true });
  });

  it("sends the record to review, payee unchanged and nothing transferred, when readiness is lost or approval revoked (PT-03)", async () => {
    const r = await room();
    const a = await approved(r);
    await script("account", { id: r.account, ...RESTRICTED });
    const lost = await confirm(a.pay, a.version);
    expect(lost.status, lost.text).toBe(200);
    expect(lost.body).toMatchObject({ status: "needs_review", review_reason: "payee_not_ready", payee_id: r.payee.id });
    expect(await transfers(a.pay)).toEqual([]);
    expect(refused(await confirm(a.pay, lost.body.version))).toEqual([409, "payment_locked"]);

    const s = await room();
    const b = await approved(s);
    expect((await flag(s.payee.id, "payouts", false)).status).toBe(200);
    const revoked = await confirm(b.pay, b.version);
    expect(revoked.body).toMatchObject({ status: "needs_review", review_reason: "payee_not_ready", payee_id: s.payee.id });
    expect(await transfers(b.pay)).toEqual([]);
  });

  it("transfers nothing until the charge has succeeded (ruling 43)", async () => {
    const r = await room();
    const a = await approved(r);
    // Still processing, as an ACH debit would be: nothing moves and nothing changes.
    await script("intent", { id: a.intent, status: "processing" });
    expect(refused(await confirm(a.pay, a.version))).toEqual([409, "payment_not_funded"]);
    expect((await row(r, a.task)).status).toBe("release_approved");
    // The debit failed after all: operator review.
    await script("intent", { id: a.intent, status: "requires_payment_method" });
    const failed = await confirm(a.pay, a.version);
    expect(failed.body).toMatchObject({ status: "needs_review", review_reason: "payment_failed_after_funding" });
    expect(await transfers(a.pay)).toEqual([]);
  });

  it("leaves transfer_failed when Stripe refuses, and only an operator's confirm tries again, as a new attempt (PT-09)", async () => {
    const r = await room();
    const a = await approved(r);
    await fault(`podster:${a.pay}:transfer_1`, "declined");
    const failed = await confirm(a.pay, a.version);
    expect(failed.status, failed.text).toBe(200);
    expect(failed.body).toMatchObject({ status: "transfer_failed", transferred_at: null });
    expect((await row(r, a.task)).transfer_id).toBeNull();
    const told = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id FROM event WHERE type = 'payment.transfer_failed'").toArray().map((e: any) => ({ ...e })));
    expect(told).toEqual([{ actor_id: OP.id, subject_id: r.owner.id }]);
    // Nothing tries again by itself.
    await alarmPass(stub(r.id));
    expect((await row(r, a.task)).status).toBe("transfer_failed");
    // The payer can't; another operator can.
    expect(refused(await release(r, a.task, failed.body.version))).toEqual([409, "payment_locked"]);
    const retried = await confirm(a.pay, failed.body.version, OP_TWO);
    expect(retried.status, retried.text).toBe(200);
    expect(retried.body.status).toBe("transferred");
    expect((await transfers(a.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${a.pay}:transfer_1`, `podster:${a.pay}:transfer_2`]);
  });

  it("repeats the same attempt after an unknown outcome, so a retry makes no second transfer", async () => {
    const r = await room();
    const a = await approved(r);
    await fault(`podster:${a.pay}:transfer_1`, "status");
    const unknown = await confirm(a.pay, a.version);
    expect(refused(unknown)).toEqual([502, "provider_unavailable"]);
    const held = await row(r, a.task);
    expect([held.status, held.transfer_id]).toEqual(["release_confirmed", null]);
    const again = await confirm(a.pay, held.version);
    expect(again.status, again.text).toBe(200);
    expect(again.body.status).toBe("transferred");
    expect((await transfers(a.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${a.pay}:transfer_1`, `podster:${a.pay}:transfer_1`]);
  });

  it("sends an attempt whose outcome stayed unknown past Stripe's key window to review, and asks Stripe nothing", async () => {
    const r = await room();
    const a = await approved(r);
    await fault(`podster:${a.pay}:transfer_1`, "status");
    expect(refused(await confirm(a.pay, a.version))).toEqual([502, "provider_unavailable"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment_transfer SET first_called_at = first_called_at - ? WHERE payment_id = ?", 23 * 60 * 60 * 1000, a.pay));
    // Only this record's calls count: other files in this pool call the stand-in at the same time.
    const own = async () => (await stripeCalls("")).filter((c) => [a.intent, r.account].includes(c.id) || (c.idempotencyKey ?? "").includes(a.pay)).length;
    const calls = await own();
    const settled = await confirm(a.pay, (await row(r, a.task)).version);
    expect(settled.status, settled.text).toBe(200);
    expect(settled.body).toMatchObject({ status: "needs_review", review_reason: "transfer_outcome_unknown" });
    expect(await own()).toBe(calls);
  });

  it("treats a 400 idempotency_error as unknown, never a refusal, and repeats the same attempt", async () => {
    const r = await room();
    const a = await approved(r);
    await fault(`podster:${a.pay}:transfer_1`, "idempotency");
    expect(refused(await confirm(a.pay, a.version))).toEqual([502, "provider_unavailable"]);
    const held = await row(r, a.task);
    expect(held.status).toBe("release_confirmed");
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "unknown" });
    const again = await confirm(a.pay, held.version);
    expect(again.body.status, again.text).toBe("transferred");
    expect((await transfers(a.pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${a.pay}:transfer_1`, `podster:${a.pay}:transfer_1`]);
  });
});

describe("a transfer attempt whose outcome isn't known (PR 956's review)", () => {
  it("makes a confirm's review the transfer's, keeping the attempt and its key", async () => {
    const r = await room();
    const a = await approved(r);
    await fault(`podster:${a.pay}:transfer_1`, "status");
    expect(refused(await confirm(a.pay, a.version))).toEqual([502, "provider_unavailable"]);
    // The charge now reads as failed: on its own that's payment_failed_after_funding, but a transfer may exist.
    await script("intent", { id: a.intent, status: "requires_payment_method" });
    const reviewed = await confirm(a.pay, (await row(r, a.task)).version);
    expect(reviewed.status, reviewed.text).toBe(200);
    expect(reviewed.body).toMatchObject({ status: "needs_review", review_reason: "transfer_outcome_unknown" });
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "unknown" });
  });

  it("makes the hourly read's review the transfer's too, keeping the attempt and its key", async () => {
    const r = await room();
    const a = await approved(r);
    await fault(`podster:${a.pay}:transfer_1`, "status");
    expect(refused(await confirm(a.pay, a.version))).toEqual([502, "provider_unavailable"]);
    await script("intent", { id: a.intent, status: "requires_payment_method" });
    await nudge(a.intent, "payment_intent.payment_failed");
    await alarmPass(stub(r.id));
    const held = await row(r, a.task);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "transfer_outcome_unknown"]);
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "unknown" });
  });

  it("records a transfer made while a read moved the record to review, and leaves it in review", async () => {
    const r = await room();
    const a = await approved(r);
    const stripeKey = `podster:${a.pay}:transfer_1`;
    await fault(stripeKey, "hold");
    const pending = confirm(a.pay, a.version);
    await vi.waitFor(async () => expect(await transfers(a.pay)).toHaveLength(1), { timeout: 15_000, interval: 25 });
    // While Stripe answers, the hourly read finds the charge failed and moves the record.
    await script("intent", { id: a.intent, status: "requires_payment_method" });
    await nudge(a.intent, "payment_intent.payment_failed");
    await alarmPass(stub(r.id));
    expect((await row(r, a.task)).status).toBe("needs_review");
    await releaseHeld(stripeKey);
    const answer = await pending;
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).toMatchObject({ status: "needs_review", review_reason: "transfer_outcome_unknown", transferred_at: null });
    const held = await row(r, a.task);
    expect(held.transfer_id).toMatch(/^tr_Fake/);
    expect(await transferRow(r, a.pay)).toEqual({ attempt: 1, outcome: "created" });
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id FROM event WHERE type = 'payment.transferred'").toArray().map((e: any) => e.actor_id));
    expect(events).toEqual([OP.id]);
    // Still the operator's to settle: no second confirm moves it, and the ledger keeps counting it.
    expect(refused(await confirm(a.pay, held.version))).toEqual([409, "payment_locked"]);
    const open = await runInDurableObject(principal(r.ledger), (_: any, state: any) => state.storage.sql.exec("SELECT open FROM payment_ledger WHERE payment_id = ?", a.pay).one().open);
    expect(open).toBe(1);
  });
});

describe("Paid out: the payee's bank payout (PT-01)", () => {
  const nowSeconds = () => Math.floor(Date.now() / 1000);
  const payout = (id: string, state: { account: string; status: string; automatic?: boolean; created?: number; carries?: string[] }) =>
    fetch("https://stripe-fake.example.com/payout", { method: "POST", body: JSON.stringify({ id, created: nowSeconds(), ...state }) });
  /** A transferred task, and the payment its transfer made on the payee's account, which the payee's payouts carry. */
  async function transferred(r: Room) {
    const a = await approved(r);
    const done = await confirm(a.pay, a.version);
    expect([done.status, done.body?.status], done.text).toEqual([200, "transferred"]);
    const held = await row(r, a.task);
    // The transfer's next read is due within the six hours a record holding money is read again in.
    expect(held.due_read_at).toBeGreaterThan(Date.now());
    expect(held.due_read_at).toBeLessThanOrEqual(Date.now() + 6 * 60 * 60 * 1000);
    return { ...a, transfer: held.transfer_id as string, payment: `py_Fake${(held.transfer_id as string).slice(7)}` };
  }
  const readNow = (r: Room, pay: string) => inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET due_read_at = 1 WHERE id = ?", pay));
  const paidOutEvents = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id FROM event WHERE type = 'payment.paid_out'").toArray().map((e: any) => ({ ...e })));

  it("waits on a pending payout, then a payout nudge makes the record paid_out once the payout is paid, with an ID-only event", async () => {
    const r = await room();
    const t = await transferred(r);
    const po = `po_pr${unique()}`;
    await payout(po, { account: r.account, status: "pending", carries: [`py_other${unique()}`, t.payment] });
    // Another account's payout, carrying the same ID, is never read for this payee.
    await payout(`po_pr${unique()}`, { account: `acct_other${unique()}`, status: "paid", carries: [t.payment] });
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    let held = await row(r, t.task);
    expect([held.status, held.payout_status]).toEqual(["transferred", "pending"]);
    // Every payout read was on the payee's own account, with the header, and nothing was written.
    const payoutCalls = [...(await stripeCalls("path=/v1/payouts")), ...(await stripeCalls("path=/v1/balance_transactions"))].filter((c) => c.account === r.account);
    expect(payoutCalls.length).toBeGreaterThanOrEqual(2);
    expect(payoutCalls.every((c) => c.method === "GET" && c.keyed && c.idempotencyKey === null)).toBe(true);
    expect(await paidOutEvents(r)).toEqual([]);
    // Stripe pays it out; its nudge names the payout and the payee's account, and the payee's paid work routes it here.
    await payout(po, { account: r.account, status: "paid" });
    await nudge(po, "payout.paid", r.account);
    expect((await row(r, t.task)).due_read_at).toBeLessThanOrEqual(Date.now());
    await alarmPass(stub(r.id));
    held = await row(r, t.task);
    expect([held.status, held.payout_status]).toEqual(["paid_out", "paid"]);
    expect(await paidOutEvents(r)).toEqual([{ actor_id: "podster", subject_id: r.owner.id }]);
    // Final: nothing reads it again, and the payer and the payee both read Paid out.
    expect(held.due_read_at).toBeNull();
    for (const who of [r.owner, r.payee]) expect((await api(who, "GET", at(r, `/tasks/${t.task}/payment`))).body).toMatchObject({ status: "paid_out", payout_status: "paid" });
    const work = await api(r.payee, "GET", "/v1/me/payments");
    expect(work.body.payments.find((p: any) => p.payment_id === t.pay)).toMatchObject({ status: "paid_out", payout_status: "paid" });
    // A late nudge or read changes nothing.
    await nudge(po, "payout.updated", r.account);
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect((await row(r, t.task)).version).toBe(held.version);
    // IDs and codes only.
    const joined = lines.join("\n");
    expect(joined).toContain(t.pay);
    for (const secret of [r.account, po, t.payment, t.transfer]) expect(joined).not.toContain(secret);
  });

  it("follows a failed payout's money to the payout that carries it back, and shows the failure until then", async () => {
    const r = await room();
    const t = await transferred(r);
    const failed = `po_pr${unique()}`;
    await payout(failed, { account: r.account, status: "failed", created: nowSeconds() - 60, carries: [t.payment] });
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect(await row(r, t.task)).toMatchObject({ status: "transferred", payout_status: "failed" });
    const work = await api(r.payee, "GET", "/v1/me/payments");
    expect(work.body.payments.find((p: any) => p.payment_id === t.pay)).toMatchObject({ status: "transferred", payout_status: "failed" });
    // The next payout carries the failed one's money back to the bank.
    await payout(`po_pr${unique()}`, { account: r.account, status: "paid", carries: [failed] });
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect(await row(r, t.task)).toMatchObject({ status: "paid_out", payout_status: "paid" });
  });

  it("never matches a payout by time alone, passes over a manual one, and stops at a list it can't read whole", async () => {
    const r = await room();
    const t = await transferred(r);
    // Paid, but carrying other money; a manual payout, whose transactions Stripe doesn't list; a payout made long before.
    await payout(`po_pr${unique()}`, { account: r.account, status: "paid", carries: [`py_other${unique()}`] });
    const manual = `po_pr${unique()}`;
    await payout(manual, { account: r.account, status: "paid", automatic: false, carries: [t.payment] });
    await payout(`po_pr${unique()}`, { account: r.account, status: "paid", created: nowSeconds() - 30 * 24 * 3600, carries: [t.payment] });
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect(await row(r, t.task)).toMatchObject({ status: "transferred", payout_status: null });
    expect(await stripeCalls(`path=/v1/balance_transactions`).then((calls) => calls.filter((c) => c.query.includes(manual)))).toEqual([]);
    // A payout whose list says there's more, and doesn't hold the money, stops the search: the paid one after it isn't
    // taken until a read sees the whole of the earlier one.
    const more = `po_pr${unique()}`;
    await payout(more, { account: r.account, status: "pending", created: nowSeconds() + 1, carries: [] });
    await payout(`po_pr${unique()}`, { account: r.account, status: "paid", created: nowSeconds() + 2, carries: [t.payment] });
    await fault(more, "more");
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect(await row(r, t.task)).toMatchObject({ status: "transferred", payout_status: null });
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect(await row(r, t.task)).toMatchObject({ status: "paid_out", payout_status: "paid" });
  });

  it("lets a failed payout read change nothing else, and keeps an open dispute's record from going final", async () => {
    const r = await room();
    const t = await transferred(r);
    await payout(`po_pr${unique()}`, { account: r.account, status: "paid", carries: [t.payment] });
    // Stripe refuses the payout list (a key without the connected-account permission): the rest of the read settles.
    await fault(r.account, "permission");
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    let held = await row(r, t.task);
    expect([held.status, held.payout_status]).toEqual(["transferred", null]);
    expect(held.last_read_at).toBeGreaterThan(1);
    expect(held.due_read_at).toBeGreaterThan(Date.now());
    // A dispute recorded open: the paid payout is recorded, and the record stays transferred, not final.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET dispute_status = 'open' WHERE id = ?", t.pay));
    await script("charge", { id: t.charge, disputed: true });
    await fetch("https://stripe-fake.example.com/dispute", { method: "POST", body: JSON.stringify({ id: `dp_pr${unique()}`, charge: t.charge, payment_intent: t.intent, status: "needs_response" }) });
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    held = await row(r, t.task);
    expect([held.status, held.payout_status, held.dispute_status]).toEqual(["transferred", "paid", "open"]);
    expect(await paidOutEvents(r)).toEqual([]);
  });

  const capture = () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    return lines;
  };
  const payoutOf = (lines: string[], pay: string) => lines.filter((l) => l.includes('"payments.read"') && l.includes(pay)).map((l) => JSON.parse(l).payout);
  const payoutLists = async (account: string) => (await stripeCalls("path=/v1/payouts")).filter((c) => c.account === account);
  const balanceLists = async (account: string) => (await stripeCalls("path=/v1/balance_transactions")).filter((c) => c.account === account);

  it("pages the payee's payouts with starting_after to find an older payout (PR 1171's review)", async () => {
    const r = await room();
    const t = await transferred(r);
    const base = nowSeconds();
    // Twelve automatic payouts: the oldest carries the transfer, so it's on the second page of ten.
    await payout(`po_pr${unique()}`, { account: r.account, status: "paid", created: base, carries: [t.payment] });
    for (let i = 1; i <= 11; i++) await payout(`po_pr${unique()}`, { account: r.account, status: "paid", created: base + i, carries: [`py_other${unique()}`] });
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect(await row(r, t.task)).toMatchObject({ status: "paid_out", payout_status: "paid" });
    const pages = await payoutLists(r.account);
    expect(pages.map((c) => c.query.includes("starting_after=po_"))).toEqual([false, true]);
  });

  it("is unclear, and moves nothing, with more than five pages of payouts or more than ten payouts to list", async () => {
    const r = await room();
    const t = await transferred(r);
    const base = nowSeconds();
    // Eleven payouts, one page and a bit: the oldest ten carry nothing, so the eleventh, which carries it, is past the cap.
    for (let i = 0; i < 10; i++) await payout(`po_pr${unique()}`, { account: r.account, status: "paid", created: base + i, carries: [`py_other${unique()}`] });
    await payout(`po_pr${unique()}`, { account: r.account, status: "paid", created: base + 10, carries: [t.payment] });
    let lines = capture();
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect(await row(r, t.task)).toMatchObject({ status: "transferred", payout_status: null });
    expect(payoutOf(lines, t.pay)).toEqual(["unclear"]);
    expect(await balanceLists(r.account)).toHaveLength(10);
    vi.restoreAllMocks();
    // Fifty-one payouts: more than five pages of ten, so no payout's transactions are listed at all.
    const second = await room();
    const u = await transferred(second);
    await payout(`po_pr${unique()}`, { account: second.account, status: "paid", created: base, carries: [u.payment] });
    for (let i = 1; i <= 50; i++) await payout(`po_pr${unique()}`, { account: second.account, status: "paid", created: base + i, carries: [] });
    lines = capture();
    await readNow(second, u.pay);
    await alarmPass(stub(second.id));
    expect(await row(second, u.task)).toMatchObject({ status: "transferred", payout_status: null });
    expect(payoutOf(lines, u.pay)).toEqual(["unclear"]);
    expect(await payoutLists(second.account)).toHaveLength(5);
    expect(await balanceLists(second.account)).toEqual([]);
  });

  it("sends a record transferred sixty days with no paid payout to operators, and stops reading it on a schedule", async () => {
    const r = await room();
    const t = await transferred(r);
    const sixtyOneDays = 61 * 24 * 60 * 60 * 1000;
    // A failed payout carried it, and nothing carried it back since.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET transferred_at = ? WHERE id = ?", Date.now() - sixtyOneDays, t.pay));
    await payout(`po_pr${unique()}`, { account: r.account, status: "failed", created: nowSeconds() - 50 * 24 * 3600, carries: [t.payment] });
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    const held = await row(r, t.task);
    expect([held.status, held.review_reason, held.payout_status, held.due_read_at]).toEqual(["needs_review", "payout_unmatched_sixty_days", "failed", null]);
    expect(held.transfer_id).toBe(t.transfer);
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id FROM event WHERE type = 'payment.needs_review'").toArray().map((e: any) => ({ ...e })));
    expect(events).toEqual([{ actor_id: "podster", subject_id: r.owner.id }]);
    // Operators' actions find a record through the pilot's ledger, which this file's rooms keep apart, so the refusal of a
    // resume or refund is core's (`NEVER_RESUMED`, `transfer_may_exist`), tested there and in the web's offers.
    // A later read (a nudge's) leaves it where it is, and sets no schedule.
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    const again = await row(r, t.task);
    expect([again.status, again.version, again.due_read_at]).toEqual(["needs_review", held.version, null]);
  });

  it("searches nothing when the transfer read doesn't name the locked account, or names no destination payment", async () => {
    const r = await room();
    const t = await transferred(r);
    await payout(`po_pr${unique()}`, { account: r.account, status: "paid", carries: [t.payment] });
    // transfer_mismatch: the record's locked account isn't the transfer's destination.
    const other = `acct_moved${unique()}`;
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET payee_account_id = ? WHERE id = ?", other, t.pay));
    let lines = capture();
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect(await row(r, t.task)).toMatchObject({ status: "transferred", payout_status: null });
    expect(payoutOf(lines, t.pay)).toEqual(["transfer_mismatch"]);
    expect([...(await payoutLists(r.account)), ...(await payoutLists(other))]).toEqual([]);
    vi.restoreAllMocks();
    // no_destination_payment: the transfer as Stripe holds it names no payment on the account.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET payee_account_id = ? WHERE id = ?", r.account, t.pay));
    await fetch("https://stripe-fake.example.com/transfer", { method: "POST", body: JSON.stringify({ key: `podster:${t.pay}:transfer_1`, id: t.transfer, amount: 2500, currency: "usd", destination: r.account, source_transaction: t.charge, transfer_group: t.pay }) });
    lines = capture();
    await readNow(r, t.pay);
    await alarmPass(stub(r.id));
    expect(await row(r, t.task)).toMatchObject({ status: "transferred", payout_status: null });
    expect(payoutOf(lines, t.pay)).toEqual(["no_destination_payment"]);
    expect(await payoutLists(r.account)).toEqual([]);
  });

  it("never marks a record in another room due, whatever the payee's index names", async () => {
    const a = await room();
    const ta = await transferred(a);
    const b = await room();
    const tb = await transferred(b);
    // Room B's record is locked to room A's payee account, and A's payee index names B's record under room A, not B.
    await inRoom(b.id, (sql) => sql.exec("UPDATE task_payment SET payee_account_id = ? WHERE id = ?", a.account, tb.pay));
    await runInDurableObject(principal(a.payee.id), (_: any, state: any) => {
      state.storage.sql.exec("DELETE FROM paid_work");
      state.storage.sql.exec("INSERT INTO paid_work (payment_id, workspace_id, task_id, added_at) VALUES (?, ?, ?, ?)", tb.pay, a.id, ta.task, Date.now());
    });
    const [beforeA, beforeB] = [(await row(a, ta.task)).due_read_at, (await row(b, tb.task)).due_read_at];
    await nudge(`po_pr${unique()}`, "payout.paid", a.account);
    expect((await row(a, ta.task)).due_read_at).toBe(beforeA);
    expect((await row(b, tb.task)).due_read_at).toBe(beforeB);
  });

  it("drops a payout nudge for an account nobody holds, and one whose account isn't the record's", async () => {
    const r = await room();
    const t = await transferred(r);
    const before = (await row(r, t.task)).due_read_at;
    await nudge(`po_pr${unique()}`, "payout.paid", `acct_nobody${unique()}`);
    expect((await row(r, t.task)).due_read_at).toBe(before);
    // The payee's account is the record's; a record locked to another account isn't marked.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET payee_account_id = ? WHERE id = ?", `acct_moved${unique()}`, t.pay));
    await nudge(`po_pr${unique()}`, "payout.paid", r.account);
    expect((await row(r, t.task)).due_read_at).toBe(before);
  });
});

describe("closed bodies (architect 2026-12-13)", () => {
  it("the payer's release and an operator's confirm refuse an unnamed field only to someone who may act, before Stripe", async () => {
    const r = await room();
    const f = await funded(r);
    await completed(r, f);
    const version = (await row(r, f.task)).version;
    const extra = { bogus: true };
    const path = at(r, `/tasks/${f.task}/payment/release`);
    // The admin isn't the payer: the same answer, extra field or not.
    const plain = await api(r.admin, "POST", path, { version });
    expect(refused(plain)).toEqual([403, "not_allowed"]);
    expect(refused(await api(r.admin, "POST", path, { version, ...extra }))).toEqual(refused(plain));
    // The payer's extra field is refused, and the record is neither approved nor indexed for an operator.
    expect(refused(await api(r.owner, "POST", path, { version, ...extra }))).toEqual([400, "invalid_argument"]);
    expect((await row(r, f.task)).status).toBe("funded");
    expect(await indexed(f.pay)).toBeNull();
    const asked = await release(r, f.task, version);
    expect([asked.status, asked.body?.status], asked.text).toEqual([200, "release_approved"]);

    // An operator's confirm: anyone else is answered as a route that doesn't exist, extra field or not.
    const confirmPath = `/v1/operator/payments/${f.pay}/confirm`;
    for (const body of [{ version: asked.body.version }, { version: asked.body.version, ...extra }]) {
      expect(refused(await api(r.member, "POST", confirmPath, body))).toEqual([404, "not_found"]);
    }
    expect(refused(await api(OP, "POST", confirmPath, { version: asked.body.version, ...extra }))).toEqual([400, "invalid_argument"]);
    expect(await transfers(f.pay)).toEqual([]);
    expect((await row(r, f.task)).status).toBe("release_approved");
  });
});
