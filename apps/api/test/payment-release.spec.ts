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
const script = (what: "session" | "intent" | "account", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const fault = (id: string, kind: string, times = 1) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, kind, times }) });
const releaseHeld = (id: string) => fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id, all: true }) });
const transferRow = (r: { id: string }, pay: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT attempt, outcome FROM task_payment_transfer WHERE payment_id = ?", pay).toArray()[0] }) as any);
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
