import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Funding a paid task through Checkout (issue 846, docs/spec/PAID-TASKS.md sections 2.3, 2.5 and 4.4; slice P5, with the
// owner's ACH decision of 2026-12-04, ruling 43). This file's pool switches `PAID_TASKS` on (vitest.config.ts). Stripe's
// stand-in (test/fake-stripe.ts) makes the Checkout Sessions and answers the reads a test scripts, and records every call,
// so "nothing was sent" is seen, not assumed. No test reaches Stripe.
//
// - People only: an agent, a coordinator included, is `person_only` on every payment route.
// - A budget is the owner's, a human admin's or a person requester's, who holds `paid_tasks_payer`, within 10 to 500 USD.
// - Checkout is the payer's, on an offered task whose payee is another person, approved and ready, within the pilot's
//   limits; every refusal comes before anything is sent to Stripe. A retry makes one session (PT-13).
// - Card for $1,000 or less, ACH Direct Debit over it. Funded only on Podster's own read of a succeeded PaymentIntent:
//   coming back proves nothing, and a debit `processing` isn't funded. A failure after processing reopens Checkout with
//   `payment_failed` and tells the payer, by ID. `accept_task` refuses `payment_not_funded` until funded.
// - A room with a record that isn't final isn't deleted (`payments_open`). Logs and events carry IDs only (PT-12).

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OP = "per_operator_one";
const AGENT_ORG = "org_pm_agents";
const AGENT: Who = { id: "agt_pm_member", org: AGENT_ORG, kind: "agent" };
const COORDINATOR: Who = { id: "agt_pm_coord", org: AGENT_ORG, kind: "agent" };
const READY = { country: "US", transfers: "active", currently_due: [], past_due: [], disabled_reason: null };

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
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string, publicRooms = false) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (publicRooms) headers["x-test-public-rooms"] = "on";
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `pm-key-${unique()}`;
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
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Sends what the gateway would for a verified Stripe event: its ID, type and object, and nothing else. */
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
  const registrar: Who = { id: "per_pm_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of [AGENT, COORDINATOR]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

const flag = (person: string, which: "payouts" | "payer", approved = true) =>
  api({ id: OP, org: "org_pm_ops" }, "POST", `/v1/operator/people/${person}/${which}`, { approved, reason: "pilot_invite" });

/** A person an operator approved for payouts, whose account Podster read as ready. */
async function readyPayee(org: string): Promise<Who> {
  const who: Who = { id: `per_PmPayee${unique()}`, org };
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
 * A private room whose owner an operator approved as a payer, with a human admin, a plain member, a ready payee, and the
 * agents. The pilot's ledger is the room's own, and its largest budget can be raised, both test builds only.
 */
async function room(opts: { maxBudget?: number } = {}): Promise<Room> {
  const n = unique();
  const org = `org_pm_${n}`;
  const owner: Who = { id: `per_PmOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Paid work" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  expect((await flag(owner.id, "payer")).status).toBe(200);
  const admin: Who = { id: `per_PmAdmin${n}`, org };
  const member: Who = { id: `per_PmMember${n}`, org };
  const payee = await readyPayee(org);
  const ledger = `pm_ledger_${n}`;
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
    if (opts.maxBudget) {
      sql.exec("CREATE TABLE test_paid_tasks_max_budget (amount INTEGER)");
      sql.exec("INSERT INTO test_paid_tasks_max_budget (amount) VALUES (?)", opts.maxBudget);
    }
  });
  touched.push(ledger);
  return { id, owner, admin, member, payee, ledger };
}

const at = (r: Room, tail: string) => `/v1/workspaces/${r.id}${tail}`;
/** A task offered to `assignee` by the owner. */
async function offered(r: Room, assignee: string = r.payee.id) {
  const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Build the order page", instructions: "Build it.", assignee, reviewer: r.admin.id });
  expect([made.status, made.body?.status], made.text).toEqual([200, "offered"]);
  return made.body as { id: string; version: number };
}
const budget = (r: Room, task: string, amount_minor: number, version: number | null = null, who: Who = r.owner, currency = "usd") =>
  api(who, "PUT", at(r, `/tasks/${task}/payment`), { amount_minor, currency, version });
const checkout = (r: Room, task: string, version: number, who: Who = r.owner, idempotencyKey?: string) =>
  api(who, "POST", at(r, `/tasks/${task}/payment/checkout`), { version }, idempotencyKey);
const payment = (r: Room, task: string, who: Who = r.owner) => api(who, "GET", at(r, `/tasks/${task}/payment`));
const accept = (r: Room, task: { id: string; version: number }) => api(r.payee, "POST", at(r, `/tasks/${task.id}/accept`), { version: task.version });
const row = (r: Room, task: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT p.*, f.checkout_attempt, f.failure_code FROM task_payment p LEFT JOIN task_payment_funding f ON f.payment_id = p.id WHERE p.task_id = ?", task).toArray()[0] }) as any);
/** The creates sent under the record's Checkout attempt (step 112). */
const calls = (r: Room, pay: string) => inRoom(r.id, (sql) => {
  const found = sql.exec("SELECT attempt, sent, refused FROM task_payment_checkout_call WHERE payment_id = ?", pay).toArray()[0];
  return found ? { ...found } : null;
});
const sessionCalls = async (pay: string) => (await stripeCalls("path=/v1/checkout/sessions")).filter((c) => (c.idempotencyKey ?? "").includes(pay));
const form = (call: { body: string }) => Object.fromEntries(new URLSearchParams(call.body));
/** The event IDs of `type` the person's inbox holds. */
const inbox = (person: string, type: string) => runInDurableObject(principal(person), (_: any, state: any) => {
  const sql = state.storage.sql;
  if (sql.exec("SELECT name FROM sqlite_master WHERE name = 'inbox_event'").toArray().length === 0) return [];
  return sql.exec("SELECT event_id FROM inbox_event WHERE type = ?", type).toArray().map((r: any) => r.event_id as string);
});
const indexed = async (object: string) => BINDINGS.DB.prepare("SELECT kind, workspace_id, task_id FROM stripe_object_index WHERE object_id = ?").bind(object).first();

/** A budgeted task with Checkout open: the record, its session and the answer. */
async function opened(r: Room, amount = 2500) {
  const task = await offered(r);
  const set = await budget(r, task.id, amount);
  expect(set.status, set.text).toBe(200);
  const open = await checkout(r, task.id, set.body.version);
  expect(open.status, open.text).toBe(200);
  const held = await row(r, task.id);
  return { task, open, pay: held.id as string, session: held.checkout_session_id as string };
}

/** What Stripe would say after the payer paid: the session complete, its PaymentIntent in `intent` state. */
async function paid(session: string, intent: string, status: string, amount: number, charge: string | null = null) {
  await script("session", { id: session, status: "complete", payment_intent: intent });
  await script("intent", { id: intent, status, latest_charge: charge, amount, currency: "usd" });
}

describe("an agent", () => {
  it("is person_only on every payment route, a coordinator included, and learns only paid and funded from get_task", async () => {
    const r = await room();
    const task = await offered(r, AGENT.id);
    expect((await budget(r, task.id, 2500)).status).toBe(200);
    for (const agent of [AGENT, COORDINATOR]) {
      for (const [method, tail, body] of [
        ["GET", "", undefined],
        ["PUT", "", { amount_minor: 2500, currency: "usd", version: null }],
        ["DELETE", "", { version: 1 }],
        ["POST", "/checkout", { version: 1 }],
      ] as const) {
        expect(refused(await api(agent, method, at(r, `/tasks/${task.id}/payment${tail}`), body)), `${agent.id} ${method} ${tail}`).toEqual([403, "person_only"]);
      }
    }
    const read = await api(AGENT, "GET", at(r, `/tasks/${task.id}`));
    expect(read.body.payment).toEqual({ paid: true, funded: false });
    // The payment's events name the payer: no agent sees them.
    expect(read.body.history.map((h: any) => h.type)).not.toContain("payment.budget_set");
  });
});

describe("a budget", () => {
  it("is set by a payer an operator approved, within the pilot's limits, in USD, and changed only with its version", async () => {
    const r = await room();
    const task = await offered(r);
    expect(refused(await budget(r, task.id, 2500, null, r.member))).toEqual([403, "not_allowed"]);
    // The admin may be a payer here, but no operator approved them.
    expect(refused(await budget(r, task.id, 2500, null, r.admin))).toEqual([403, "payer_not_approved"]);
    expect(refused(await budget(r, task.id, 999))).toEqual([429, "paid_tasks_limit"]);
    expect(refused(await budget(r, task.id, 50_001))).toEqual([429, "paid_tasks_limit"]);
    expect(refused(await budget(r, task.id, 2500, null, r.owner, "eur"))).toEqual([400, "invalid_argument"]);
    const set = await budget(r, task.id, 2500);
    expect(set.status, set.text).toBe(200);
    expect(set.body).toMatchObject({ status: "budgeted", version: 1, amount_minor: 2500, currency: "usd", fee_minor: 0, payment_method: "card", payer_id: r.owner.id, payee_id: null, funded_at: null, failure_code: null });
    expect(set.body.id).toMatch(/^pay_[0-9a-f]{32}$/);
    expect(refused(await budget(r, task.id, 3000))).toEqual([409, "version_conflict"]);
    const changed = await budget(r, task.id, 3000, 1);
    expect([changed.status, changed.body.amount_minor, changed.body.version]).toEqual([200, 3000, 2]);
    // The whole record for its people; whether it's paid and funded for anyone else who reads the task.
    expect((await payment(r, task.id)).body.amount_minor).toBe(3000);
    expect((await payment(r, task.id, r.member)).body).toEqual({ paid: true, funded: false });
    expect((await api(r.member, "GET", at(r, `/tasks/${task.id}`))).body.payment).toEqual({ paid: true, funded: false });
    // Nothing went to Stripe for a budget.
    expect(await sessionCalls(set.body.id)).toEqual([]);
  });

  it("is removed while nobody is paying it, and the room can't be deleted while a record isn't final", async () => {
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    const read = await api(r.owner, "GET", at(r, ""));
    const deleted = await api(r.owner, "POST", at(r, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Paid work" });
    expect(refused(deleted)).toEqual([409, "payments_open"]);
    // Nor does it go public: an unfunded budget is removed first.
    expect((await api(r.owner, "PUT", at(r, "/review-policy"), { require_person: true, policy_version: read.body.policy_version })).status).toBe(200);
    const hash = (await api(r.owner, "GET", at(r, "/visibility"), undefined, undefined, true)).body.view_hash;
    expect(refused(await api(r.owner, "PUT", at(r, "/visibility"), { visibility: "public", view_hash: hash }, undefined, true))).toEqual([409, "payments_open"]);
    expect(refused(await api(r.member, "DELETE", at(r, `/tasks/${task.id}/payment`), { version: 1 }))).toEqual([403, "not_allowed"]);
    const removed = await api(r.owner, "DELETE", at(r, `/tasks/${task.id}/payment`), { version: set.body.version });
    expect([removed.status, removed.body]).toEqual([200, { paid: false, funded: false }]);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment_funding").one().n)).toBe(0);
    expect((await payment(r, task.id)).body).toEqual({ paid: false, funded: false });
  });
});

describe("a dispute (the architect's ruling of 2026-12-13, PR 1201's review)", () => {
  /** The task's record as a final one, `paid_out` or `refunded`, carrying `dispute`: as the room records them, by its rows. */
  const finalWith = (r: Room, task: string, status: "paid_out" | "refunded", dispute: string | null) =>
    inRoom(r.id, (sql) => {
      sql.exec(
        `UPDATE task_payment SET status = ?, dispute_status = ?, payee_person_id = ?, funded_at = 1, release_approved_by = ?, release_approved_at = 1,
           release_confirmed_by = ?, release_confirmed_at = 1, transferred_at = 1, due_read_at = NULL WHERE task_id = ?`,
        status, dispute, r.payee.id, r.owner.id, OP, task,
      );
    });
  const remove = async (r: Room) => {
    const read = await api(r.owner, "GET", at(r, ""));
    return api(r.owner, "POST", at(r, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Paid work" });
  };

  it("open keeps the room from being deleted, even on a paid_out record, and a won one lets it go", async () => {
    const r = await room();
    const task = await offered(r);
    expect((await budget(r, task.id, 2500)).status).toBe(200);
    await finalWith(r, task.id, "paid_out", "open");
    const deleted = await remove(r);
    expect(refused(deleted)).toEqual([409, "payments_open"]);
    // Nothing was written: the room is still here.
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT status FROM workspace").one().status)).not.toBe("deleted");
    await finalWith(r, task.id, "paid_out", "won");
    const gone = await remove(r);
    expect(gone.status, gone.text).toBe(200);
  });

  it("open keeps it on a refunded record too, and a lost one lets it go", async () => {
    const r = await room();
    const task = await offered(r);
    expect((await budget(r, task.id, 2500)).status).toBe(200);
    await finalWith(r, task.id, "refunded", "open");
    expect(refused(await remove(r))).toEqual([409, "payments_open"]);
    await finalWith(r, task.id, "refunded", "lost");
    expect((await remove(r)).status).toBe(200);
  });
});

describe("checkout", () => {
  it("refuses, before anything is sent to Stripe, anyone but the payer, a self-payment, an agent's task, a payee not ready and a payer not approved", async () => {
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    expect(refused(await checkout(r, task.id, set.body.version, r.admin))).toEqual([403, "not_allowed"]);
    expect(refused(await checkout(r, task.id, 9))).toEqual([409, "version_conflict"]);
    // The owner offered the task to themself: payer and payee would be one person.
    const own = await offered(r, r.owner.id);
    const ownSet = await budget(r, own.id, 2500);
    expect(refused(await checkout(r, own.id, ownSet.body.version))).toEqual([403, "self_payment"]);
    // Offered to an agent: the room holds no person to pay before the agent acts.
    const agents = await offered(r, AGENT.id);
    const agentSet = await budget(r, agents.id, 2500);
    expect(refused(await checkout(r, agents.id, agentSet.body.version))).toEqual([409, "payee_not_ready"]);
    // A payee whose approval an operator cleared.
    expect((await flag(r.payee.id, "payouts", false)).status).toBe(200);
    expect(refused(await checkout(r, task.id, set.body.version))).toEqual([409, "payee_not_ready"]);
    expect((await flag(r.payee.id, "payouts", true)).status).toBe(200);
    // A payer whose flag an operator cleared.
    expect((await flag(r.owner.id, "payer", false)).status).toBe(200);
    expect(refused(await checkout(r, task.id, set.body.version))).toEqual([403, "payer_not_approved"]);
    for (const pay of [set.body.id, ownSet.body.id, agentSet.body.id]) expect(await sessionCalls(pay)).toEqual([]);
    expect((await row(r, task.id)).status).toBe("budgeted");
  });

  it("holds the pilot's limits in its ledger: a fourth funding in a day is refused before Stripe", async () => {
    const r = await room();
    for (let i = 0; i < 3; i++) expect((await opened(r)).open.status).toBe(200);
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    expect(refused(await checkout(r, task.id, set.body.version))).toEqual([429, "paid_tasks_limit"]);
    expect(await sessionCalls(set.body.id)).toEqual([]);
    expect((await row(r, task.id)).status).toBe("budgeted");
  });

  it("pays $1,000 or less by card, locks the payee, makes one session per attempt however often it's asked, and isn't funded on return", async () => {
    // $1,000 exactly, the most a card pays: over the pilot's 500 USD, so this room's largest budget is raised (test builds only).
    const r = await room({ maxBudget: 200_000 });
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    const task = await offered(r);
    const set = await budget(r, task.id, 100_000);
    const asked = `pm-checkout-${unique()}`;
    const open = await checkout(r, task.id, set.body.version, r.owner, asked);
    expect(open.status, open.text).toBe(200);
    expect(open.body.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect(open.body.expires_at).toBe(2_000_000_000_000);
    expect(open.body.payment).toMatchObject({ status: "checkout_open", payment_method: "card", payee_id: r.payee.id, funded_at: null });
    const pay = set.body.id;
    const [made] = await sessionCalls(pay);
    expect(made.idempotencyKey).toBe(`podster:${pay}:checkout_1`);
    expect(form(made)).toMatchObject({
      mode: "payment", "line_items[0][price_data][currency]": "usd", "line_items[0][price_data][unit_amount]": "100000",
      "allowed_payment_method_types[0]": "card", "payment_intent_data[transfer_group]": pay, "line_items[0][price_data][product_data][name]": "Podster task",
    });
    // The same key, and a new one while the session is open: the same session, and no second one made.
    const again = await checkout(r, task.id, set.body.version, r.owner, asked);
    expect([again.status, again.body.url]).toEqual([200, open.body.url]);
    const fresh = await checkout(r, task.id, open.body.payment.version);
    expect([fresh.status, fresh.body.url]).toEqual([200, open.body.url]);
    expect(await sessionCalls(pay)).toHaveLength(1);
    const held = await row(r, task.id);
    expect(await indexed(held.checkout_session_id)).toEqual({ kind: "checkout_session", workspace_id: r.id, task_id: task.id });
    // Locked: the budget can't change and the task can't be accepted.
    expect(refused(await budget(r, task.id, 3000, held.version))).toEqual([409, "payment_locked"]);
    expect(refused(await api(r.owner, "DELETE", at(r, `/tasks/${task.id}/payment`), { version: held.version }))).toEqual([409, "payment_locked"]);
    expect(refused(await accept(r, task))).toEqual([409, "payment_not_funded"]);
    // Coming back without paying: a read says the session is open, and nothing moves.
    await nudge(held.checkout_session_id, "checkout.session.completed");
    await alarmPass(stub(r.id));
    expect((await row(r, task.id)).status).toBe("checkout_open");
    // Paid: the session completes and the PaymentIntent succeeds. Funded only on that read.
    await paid(held.checkout_session_id, `pi_pm${unique()}`, "succeeded", 100_000, `ch_pm${unique()}`);
    await nudge(held.checkout_session_id, "checkout.session.completed");
    await alarmPass(stub(r.id));
    const funded = await row(r, task.id);
    expect(funded.status).toBe("funded");
    expect(funded.funded_at).toBeGreaterThan(0);
    expect(await indexed(funded.payment_intent_id)).toMatchObject({ kind: "payment_intent", task_id: task.id });
    expect(await indexed(funded.charge_id)).toMatchObject({ kind: "charge", task_id: task.id });
    expect((await api(r.member, "GET", at(r, `/tasks/${task.id}`))).body.payment).toEqual({ paid: true, funded: true });
    expect((await accept(r, task)).status).toBe(200);
    // The payer heard of it, by ID. No log line or event carries the URL or the amount.
    const funding = await inRoom(r.id, (sql) => sql.exec("SELECT id, actor_id, subject_id FROM event WHERE type = 'payment.funded'").toArray().map((e: any) => ({ ...e })));
    expect(funding.map(({ id, ...rest }: any) => rest)).toEqual([{ actor_id: "podster", subject_id: r.owner.id }]);
    await alarmPass(stub(r.id));
    expect(await inbox(r.owner.id, "payment.funded")).toEqual([funding[0].id]);
    const joined = lines.join("\n");
    expect(joined).not.toContain("checkout.stripe.com");
    // The amount as a number of its own, never digits inside a random hex ID (pay_…100000…).
    expect(["pay_a100000b", "evt_1000000"].filter((text) => /(?<!\w)100000(?!\w)/.test(text))).toEqual([]);
    expect(joined).not.toMatch(/(?<!\w)100000(?!\w)/);
    expect(joined).toContain(pay);
  });

  it("starts again after a session expires unpaid", async () => {
    const r = await room();
    const { task, pay, session } = await opened(r);
    await script("session", { id: session, status: "expired" });
    await nudge(session, "checkout.session.expired");
    await alarmPass(stub(r.id));
    const back = await row(r, task.id);
    expect([back.status, back.checkout_session_id, back.payee_person_id]).toEqual(["budgeted", null, null]);
    const again = await checkout(r, task.id, back.version);
    expect(again.status, again.text).toBe(200);
    expect((await sessionCalls(pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${pay}:checkout_1`, `podster:${pay}:checkout_2`]);
  });
});

describe("ACH Direct Debit over $1,000 (ruling 43)", () => {
  it("is the one method offered, stays unfunded while processing, and is funded once it succeeds", async () => {
    const r = await room({ maxBudget: 200_000 });
    const { task, open, pay, session } = await opened(r, 150_000);
    expect(open.body.payment.payment_method).toBe("us_bank_account");
    expect(form((await sessionCalls(pay))[0])["allowed_payment_method_types[0]"]).toBe("us_bank_account");
    const intent = `pi_pmach${unique()}`;
    await paid(session, intent, "processing", 150_000);
    await nudge(session, "checkout.session.completed");
    await alarmPass(stub(r.id));
    const processing = await row(r, task.id);
    expect([processing.status, processing.funded_at, processing.payment_intent_id]).toEqual(["checkout_open", null, intent]);
    // Still read again on a schedule while it waits on the bank.
    expect(processing.due_read_at).toBeGreaterThan(Date.now());
    expect(refused(await accept(r, task))).toEqual([409, "payment_not_funded"]);
    expect((await api(r.member, "GET", at(r, `/tasks/${task.id}`))).body.payment).toEqual({ paid: true, funded: false });
    // Days later the debit settles.
    await script("intent", { id: intent, status: "succeeded", latest_charge: `py_pm${unique()}` });
    await nudge(intent, "payment_intent.succeeded");
    await alarmPass(stub(r.id));
    expect((await row(r, task.id)).status).toBe("funded");
    expect((await accept(r, task)).status).toBe(200);
  });

  it("goes back to checkout_open with payment_failed when the debit fails after processing, tells the payer, and opens a new session", async () => {
    const r = await room({ maxBudget: 200_000 });
    const { task, pay, session } = await opened(r, 150_000);
    const intent = `pi_pmfail${unique()}`;
    await paid(session, intent, "processing", 150_000);
    await nudge(session, "checkout.session.completed");
    await alarmPass(stub(r.id));
    expect((await row(r, task.id)).status).toBe("checkout_open");
    await script("intent", { id: intent, status: "requires_payment_method" });
    await nudge(intent, "payment_intent.payment_failed");
    await alarmPass(stub(r.id));
    const failed = await row(r, task.id);
    expect([failed.status, failed.failure_code, failed.checkout_session_id, failed.payment_intent_id, failed.funded_at]).toEqual(["checkout_open", "payment_failed", null, null, null]);
    expect((await payment(r, task.id)).body).toMatchObject({ status: "checkout_open", failure_code: "payment_failed" });
    expect(refused(await accept(r, task))).toEqual([409, "payment_not_funded"]);
    const told = await inRoom(r.id, (sql) => sql.exec("SELECT id, actor_id, subject_id, reason FROM event WHERE type = 'payment.failed'").toArray().map((e: any) => ({ ...e })));
    expect(told.map(({ id, ...rest }: any) => rest)).toEqual([{ actor_id: "podster", subject_id: r.owner.id, reason: null }]);
    await alarmPass(stub(r.id));
    expect(await inbox(r.owner.id, "payment.failed")).toEqual([told[0].id]);
    // The payer opens Checkout again: a new attempt, a new session; the failure code is cleared.
    const again = await checkout(r, task.id, failed.version);
    expect(again.status, again.text).toBe(200);
    expect(again.body.payment.failure_code).toBeNull();
    expect((await sessionCalls(pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${pay}:checkout_1`, `podster:${pay}:checkout_2`]);
  });
});

describe("PR 955's security review", () => {
  const fault = (id: string, kind: string, times = 1) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, kind, times }) });
  const release = (id: string) => fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id, all: true }) });
  const until = async (check: () => Promise<boolean>) => { await vi.waitFor(async () => expect(await check()).toBe(true), { timeout: 15_000, interval: 25 }); };

  it("M1: a budget whose session is being made can't be removed, and a session no record holds is never handed out", async () => {
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    const pay = set.body.id as string;
    const stripeKey = `podster:${pay}:checkout_1`;
    await fault(stripeKey, "hold");
    const pending = checkout(r, task.id, set.body.version);
    await until(async () => (await sessionCalls(pay)).length === 1);
    // While Stripe makes the session: `checkout_open`, no session, no failure. Removing it would orphan the session.
    const held = await row(r, task.id);
    expect([held.status, held.checkout_session_id, held.failure_code]).toEqual(["checkout_open", null, null]);
    expect(refused(await api(r.owner, "DELETE", at(r, `/tasks/${task.id}/payment`), { version: held.version }))).toEqual([409, "payment_locked"]);
    // The record moves on anyway while Stripe answers (here by hand, as no route can): nothing holds the session.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task_payment SET status = 'budgeted', payee_person_id = NULL, payee_account_id = NULL WHERE id = ?", pay));
    await release(stripeKey);
    const answer = await pending;
    expect(refused(answer)).toEqual([409, "payment_locked"]);
    expect(answer.text).not.toContain("checkout.stripe.com");
    expect((await row(r, task.id)).checkout_session_id).toBeNull();
    // The session Stripe made is expired, keyed by the record and its attempt.
    expect((await stripeCalls("")).filter((c) => c.idempotencyKey === `podster:${pay}:expire_1`)).toHaveLength(1);
  });

  it("a session Stripe refuses as invalid moves the record to its next attempt, and the next checkout makes it under a new key", async () => {
    // P10's staging run: Stripe's `endive` refused the session's create with a 400 (`payment_method_types`). A 400 is a
    // definite refusal that made nothing, so the record moves on to its next attempt: the payer's next checkout asks under
    // a new key, which a later change to the create can't turn into an `idempotency_error`. The stand-in refuses the
    // removed parameter as Stripe does, so a regression fails every checkout here rather than on staging.
    const oldShape = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { authorization: `Bearer ${BINDINGS.STRIPE_API_KEY}`, "idempotency-key": `podster:pay_oldshape${unique()}:checkout_1`, "content-type": "application/x-www-form-urlencoded" },
      body: "mode=payment&payment_method_types%5B0%5D=card",
    });
    expect([oldShape.status, ((await oldShape.json()) as any).error.param]).toEqual([400, "payment_method_types"]);
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    const pay = set.body.id as string;
    await fault(`podster:${pay}:checkout_1`, "invalid");
    const first = await checkout(r, task.id, set.body.version);
    expect(refused(first)).toEqual([502, "provider_unavailable"]);
    expect(first.text).not.toContain("payment_method_types");
    const stuck = await row(r, task.id);
    expect([stuck.status, stuck.checkout_session_id, stuck.failure_code, stuck.checkout_attempt]).toEqual(["checkout_open", null, null, 2]);
    expect(await calls(r, pay)).toEqual({ attempt: 2, sent: 0, refused: 0 });
    const again = await checkout(r, task.id, stuck.version);
    expect(again.status, again.text).toBe(200);
    expect(again.body.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const made = await sessionCalls(pay);
    expect(made.map((c) => c.idempotencyKey)).toEqual([`podster:${pay}:checkout_1`, `podster:${pay}:checkout_2`]);
    expect(made.every((c) => form(c)["allowed_payment_method_types[0]"] === "card" && !("payment_method_types[0]" in form(c)))).toBe(true);
    const held = await row(r, task.id);
    expect([held.status, held.checkout_attempt, typeof held.checkout_session_id]).toEqual(["checkout_open", 2, "string"]);
    expect(await calls(r, pay)).toEqual({ attempt: 2, sent: 1, refused: 0 });
  });

  it("a create whose outcome is unknown (a 5xx) keeps its key: the retry asks under the same one and gets one session", async () => {
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    const pay = set.body.id as string;
    const stripeKey = `podster:${pay}:checkout_1`;
    await fault(stripeKey, "status");
    expect(refused(await checkout(r, task.id, set.body.version))).toEqual([502, "provider_unavailable"]);
    const stuck = await row(r, task.id);
    expect([stuck.status, stuck.checkout_session_id, stuck.checkout_attempt]).toEqual(["checkout_open", null, 1]);
    expect(await calls(r, pay)).toEqual({ attempt: 1, sent: 1, refused: 0 });
    // A session may be being made, or may have been: the record can't be removed.
    expect(refused(await api(r.owner, "DELETE", at(r, `/tasks/${task.id}/payment`), { version: stuck.version }))).toEqual([409, "payment_locked"]);
    const again = await checkout(r, task.id, stuck.version);
    expect(again.status, again.text).toBe(200);
    expect((await sessionCalls(pay)).map((c) => c.idempotencyKey)).toEqual([stripeKey, stripeKey]);
    expect((await row(r, task.id)).checkout_attempt).toBe(1);
  });

  it("an idempotency_error moves the record to a new key at once, so a record held by one is unstuck by one checkout", async () => {
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    const pay = set.body.id as string;
    await fault(`podster:${pay}:checkout_1`, "idempotency");
    const open = await checkout(r, task.id, set.body.version);
    expect(open.status, open.text).toBe(200);
    expect(open.body.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    expect((await sessionCalls(pay)).map((c) => c.idempotencyKey)).toEqual([`podster:${pay}:checkout_1`, `podster:${pay}:checkout_2`]);
    const held = await row(r, task.id);
    expect([held.status, held.checkout_attempt, typeof held.checkout_session_id]).toEqual(["checkout_open", 2, "string"]);
    // An idempotency_error on the new key too: the record is left on its next attempt, nothing sent, and the payer's next
    // checkout asks under that one.
    const r2 = await room();
    const task2 = await offered(r2);
    const set2 = await budget(r2, task2.id, 2500);
    const pay2 = set2.body.id as string;
    await fault(`podster:${pay2}:checkout_1`, "idempotency");
    await fault(`podster:${pay2}:checkout_2`, "idempotency");
    expect(refused(await checkout(r2, task2.id, set2.body.version))).toEqual([502, "provider_unavailable"]);
    const stuck = await row(r2, task2.id);
    expect([stuck.status, stuck.checkout_session_id, stuck.checkout_attempt]).toEqual(["checkout_open", null, 3]);
    const again = await checkout(r2, task2.id, stuck.version);
    expect(again.status, again.text).toBe(200);
    expect((await sessionCalls(pay2)).map((c) => c.idempotencyKey)).toEqual([1, 2, 3].map((n) => `podster:${pay2}:checkout_${n}`));
  });

  it("an idempotency_error after an unknown outcome keeps the key, so a funding never has two sessions", async () => {
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    const pay = set.body.id as string;
    const stripeKey = `podster:${pay}:checkout_1`;
    // The first create's outcome is unknown (it may have made a session); then the key is refused as reused.
    await fault(stripeKey, "status");
    expect(refused(await checkout(r, task.id, set.body.version))).toEqual([502, "provider_unavailable"]);
    await fault(stripeKey, "idempotency");
    const second = await checkout(r, task.id, (await row(r, task.id)).version);
    expect(refused(second)).toEqual([502, "provider_unavailable"]);
    const stuck = await row(r, task.id);
    expect([stuck.status, stuck.checkout_session_id, stuck.checkout_attempt]).toEqual(["checkout_open", null, 1]);
    expect(await calls(r, pay)).toEqual({ attempt: 1, sent: 2, refused: 1 });
    expect((await sessionCalls(pay)).map((c) => c.idempotencyKey)).toEqual([stripeKey, stripeKey]);
    expect(refused(await api(r.owner, "DELETE", at(r, `/tasks/${task.id}/payment`), { version: stuck.version }))).toEqual([409, "payment_locked"]);
  });

  it("a record stuck before step 112 moves on with its next checkout, and one refused definitely can be removed", async () => {
    // P10's staging records: `checkout_open`, no session, attempt 1, and no row of creates, as before step 112; Stripe
    // answers the old key with `idempotency_error` since PR 1032 changed the create.
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    const pay = set.body.id as string;
    await fault(`podster:${pay}:checkout_1`, "status");
    expect(refused(await checkout(r, task.id, set.body.version))).toEqual([502, "provider_unavailable"]);
    await inRoom(r.id, (sql) => sql.exec("DELETE FROM task_payment_checkout_call WHERE payment_id = ?", pay));
    // Before its next checkout it can't be removed: nothing says no create is being made.
    const stuck = await row(r, task.id);
    expect(refused(await api(r.owner, "DELETE", at(r, `/tasks/${task.id}/payment`), { version: stuck.version }))).toEqual([409, "payment_locked"]);
    await fault(`podster:${pay}:checkout_1`, "idempotency");
    const open = await checkout(r, task.id, stuck.version);
    expect(open.status, open.text).toBe(200);
    expect((await sessionCalls(pay)).map((c) => c.idempotencyKey).slice(-2)).toEqual([`podster:${pay}:checkout_1`, `podster:${pay}:checkout_2`]);
    // A record whose every create was refused, with nothing sent since, holds nothing at Stripe: its payer removes it.
    const r2 = await room();
    const task2 = await offered(r2);
    const set2 = await budget(r2, task2.id, 2500);
    const pay2 = set2.body.id as string;
    await fault(`podster:${pay2}:checkout_1`, "invalid");
    expect(refused(await checkout(r2, task2.id, set2.body.version))).toEqual([502, "provider_unavailable"]);
    const refusedRow = await row(r2, task2.id);
    const removed = await api(r2.owner, "DELETE", at(r2, `/tasks/${task2.id}/payment`), { version: refusedRow.version });
    expect([removed.status, removed.body], removed.text).toEqual([200, { paid: false, funded: false }]);
    expect(await inRoom(r2.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment_checkout_call").one().n)).toBe(0);
  });

  it("M2: while Checkout is open or the task is funded, only the locked payee accepts and the task goes to no one else", async () => {
    const r = await room();
    const { task, session } = await opened(r);
    // Offered to someone else, or given back: refused while Checkout is open.
    const offer = (to: string, version: number) => api(r.owner, "POST", at(r, `/tasks/${task.id}/assign`), { assignee: to, version });
    expect(refused(await offer(r.member.id, task.version))).toEqual([409, "payment_locked"]);
    expect(refused(await api(r.payee, "POST", at(r, `/tasks/${task.id}/decline`), { version: task.version, reason: "Not now" }))).toEqual([409, "payment_locked"]);
    await paid(session, `pi_pmlock${unique()}`, "succeeded", 2500, `ch_pmlock${unique()}`);
    await nudge(session, "checkout.session.completed");
    await alarmPass(stub(r.id));
    expect((await row(r, task.id)).status).toBe("funded");
    expect(refused(await offer(r.member.id, task.version))).toEqual([409, "payment_locked"]);
    expect(refused(await offer(AGENT.id, task.version))).toEqual([409, "payment_locked"]);
    // Someone other than the locked payee holding the offer (as no route can now make it) can't accept it.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET assignee_id = ? WHERE id = ?", r.member.id, task.id));
    expect(refused(await api(r.member, "POST", at(r, `/tasks/${task.id}/accept`), { version: task.version }))).toEqual([409, "payment_locked"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET assignee_id = ? WHERE id = ?", r.payee.id, task.id));
    expect((await accept(r, task)).status).toBe(200);
    expect((await row(r, task.id)).payee_person_id).toBe(r.payee.id);
  });

  it("L1: a retried checkout checks the rows again before Stripe, and a task no longer offered is refused", async () => {
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id, 2500);
    const asked = `pm-replay-${unique()}`;
    expect((await checkout(r, task.id, set.body.version, r.owner, asked)).status).toBe(200);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET status = 'canceled' WHERE id = ?", task.id));
    // Only this record's calls count: other files in this pool call the stand-in at the same time.
    const session = (await row(r, task.id)).checkout_session_id;
    const own = async () => (await stripeCalls("")).filter((c) => c.id === session || (c.idempotencyKey ?? "").includes(set.body.id)).length;
    const reads = await own();
    expect(refused(await checkout(r, task.id, set.body.version, r.owner, asked))).toEqual([409, "payment_locked"]);
    expect(await own()).toBe(reads);
  });

  it("L3: a PaymentIntent that succeeded for another amount is never funded, and goes to operator review", async () => {
    const r = await room();
    const { task, session } = await opened(r);
    await paid(session, `pi_pmamt${unique()}`, "succeeded", 2499, `ch_pmamt${unique()}`);
    await nudge(session, "checkout.session.completed");
    await alarmPass(stub(r.id));
    const held = await row(r, task.id);
    expect([held.status, held.review_reason]).toEqual(["needs_review", "payment_amount_mismatch"]);
    expect((await api(r.member, "GET", at(r, `/tasks/${task.id}`))).body.payment).toEqual({ paid: true, funded: false });
    expect(refused(await accept(r, task))).toEqual([409, "payment_not_funded"]);
  });

  it("L2: a removal and an expiry owe the ledger a close in their own transaction, and it's gone once the ledger confirms", async () => {
    const r = await room();
    const owed = () => inRoom(r.id, (sql) => sql.exec("SELECT payment_id FROM payment_ledger_close_owed").toArray().map((x: any) => x.payment_id));
    const ledger = (pay: string) => runInDurableObject(principal(r.ledger), (_: any, state: any) => state.storage.sql.exec("SELECT open FROM payment_ledger WHERE payment_id = ?", pay).toArray()[0]?.open);
    const { task, pay, session } = await opened(r);
    expect(await ledger(pay)).toBe(1);
    await script("session", { id: session, status: "expired" });
    await nudge(session, "checkout.session.expired");
    await alarmPass(stub(r.id));
    expect(await owed()).toEqual([]);
    expect(await ledger(pay)).toBe(0);
    const again = await checkout(r, task.id, (await row(r, task.id)).version);
    expect(again.status, again.text).toBe(200);
    expect(await ledger(pay)).toBe(1);
  });
});

describe("closed bodies (architect 2026-12-13)", () => {
  it("a budget, its removal and checkout refuse an unnamed field only to someone who may act, before Stripe or the ledger", async () => {
    const r = await room();
    const task = await offered(r);
    const path = at(r, `/tasks/${task.id}/payment`);
    const extra = { bogus: true };
    /** Someone who may not act is answered the same, extra field or not. */
    const same = async (who: Who, method: string, tail: string, body: object) => {
      const plain = await api(who, method, `${path}${tail}`, body);
      const more = await api(who, method, `${path}${tail}`, { ...body, ...extra });
      expect(plain.status, plain.text).toBeGreaterThanOrEqual(400);
      expect(plain.code).not.toBe("invalid_argument");
      expect(refused(more), more.text).toEqual(refused(plain));
    };
    const ledgerRows = (pay: string) => runInDurableObject(principal(r.ledger), (_: any, state: any) => {
      const sql = state.storage.sql;
      if (sql.exec("SELECT name FROM sqlite_master WHERE name = 'payment_ledger'").toArray().length === 0) return 0;
      return sql.exec("SELECT count(*) AS n FROM payment_ledger WHERE payment_id = ?", pay).one().n as number;
    });

    // A budget: a member may not set one; the payer's extra field is refused and nothing is kept.
    const body = { amount_minor: 2500, currency: "usd", version: null };
    await same(r.member, "PUT", "", body);
    expect(refused(await api(r.owner, "PUT", path, { ...body, ...extra }))).toEqual([400, "invalid_argument"]);
    expect(await row(r, task.id)).toEqual({});
    const set = await budget(r, task.id, 2500);
    expect(set.status, set.text).toBe(200);

    // Checkout: the admin isn't the payer; the payer's extra field is refused before Stripe, the payee's index or the ledger.
    await same(r.admin, "POST", "/checkout", { version: set.body.version });
    expect(refused(await api(r.owner, "POST", `${path}/checkout`, { version: set.body.version, ...extra }))).toEqual([400, "invalid_argument"]);
    expect(await sessionCalls(set.body.id)).toEqual([]);
    expect(await ledgerRows(set.body.id)).toBe(0);
    expect(await stripeCalls(`id=${set.body.id}`)).toEqual([]);
    const kept = await row(r, task.id);
    expect([kept.status, kept.version]).toEqual(["budgeted", set.body.version]);

    // Removal: a member may not remove it; the payer's extra field is refused and the record stays.
    await same(r.member, "DELETE", "", { version: set.body.version });
    expect(refused(await api(r.owner, "DELETE", path, { version: set.body.version, ...extra }))).toEqual([400, "invalid_argument"]);
    expect((await row(r, task.id)).version).toBe(set.body.version);
    // With no record there's nothing to remove, extra field or not.
    const other = await offered(r);
    const bare = await api(r.owner, "DELETE", at(r, `/tasks/${other.id}/payment`), { version: 1 });
    expect(refused(await api(r.owner, "DELETE", at(r, `/tasks/${other.id}/payment`), { version: 1, ...extra }))).toEqual(refused(bare));
    expect(bare.code).not.toBe("invalid_argument");

    // The named fields still go through, and only then is Stripe asked.
    const open = await checkout(r, task.id, set.body.version);
    expect(open.status, open.text).toBe(200);
    expect(await ledgerRows(set.body.id)).toBe(1);
  });
});
