import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// The payment reads the web's screens use (issue 846, slice P9b; docs/spec/PAID-TASKS-SCREENS.md sections 3, 5 and 6, and
// the owner's answers to its questions 4 to 6). This file's pool switches `PAID_TASKS` on (vitest.config.ts). Stripe's
// stand-in (test/fake-stripe.ts) makes the Checkout Sessions, accounts and login links and answers the reads a test
// scripts, and records every call, so "nothing was sent" is seen, not assumed. No test reaches Stripe.
//
// - The task list carries the same `{ paid, funded }` as get_task, to the same readers, and nothing in a public room.
// - The panel's up-front read says whether new money may go in, to those the panel is for, and whether the payee is ready,
//   to the payer alone. Everyone else learns nothing.
// - A payee's paid work comes from an ID-only index in their own object, written before Checkout commits, and each entry
//   is rechecked with its room: shown only while the record pays them, the task only while they may read it.
// - The payer's Today notifications: fund it, release it, and a failed debit. ID-only, the payer's alone, and shown only
//   while they still ask for something the payer can do.
// - A ready payee's Express Dashboard login link: theirs alone, fresh, never for anyone not ready.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OP: Who = { id: "per_operator_one", org: "org_p9b_ops" };
const AGENT_ORG = "org_p9b_agents";
const AGENT: Who = { id: "agt_p9b_member", org: AGENT_ORG, kind: "agent" };
const READY = { country: "US", transfers: "active", currently_due: [], past_due: [], disabled_reason: null };

async function assertion(who: Who) {
  // One clock reading for `iat` and `exp`: two can fall either side of a second, a 61-second lifetime the API refuses.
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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `p9b-key-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const inPrincipal = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(principal(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];
const script = (what: "session" | "intent" | "account", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const fault = (id: string, kind: string, times = 1) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, kind, times }) });
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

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
  const registrar: Who = { id: "per_p9b_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

const flag = (person: string, which: "payouts" | "payer", approved = true) =>
  api(OP, "POST", `/v1/operator/people/${person}/${which}`, { approved, reason: "pilot_invite" });

/** A person an operator approved for payouts, whose account Podster read as ready. Answers them and their account. */
async function readyPayee(org: string, prefix = "Payee"): Promise<{ who: Who; account: string }> {
  const who: Who = { id: `per_P9b${prefix}${unique()}`, org };
  touched.push(who.id);
  expect((await flag(who.id, "payouts")).status).toBe(200);
  expect((await api(who, "POST", "/v1/me/payouts/onboarding")).status).toBe(200);
  const account = await inPrincipal(who.id, (sql) => sql.exec("SELECT stripe_account_id FROM payout_account").one().stripe_account_id as string);
  await script("account", { id: account, ...READY });
  const standing = await api(who, "GET", "/v1/me/payouts");
  expect(standing.body.readiness, standing.text).toBe("ready");
  return { who, account };
}

type Room = { id: string; owner: Who; admin: Who; member: Who; payee: Who; stranger: Who; account: string };
/** A private room whose owner an operator approved as a payer, with a human admin, a member, a ready payee, a person who
 * isn't approved for payouts, and an agent. */
async function room(opts: { maxBudget?: number; pilotLedger?: boolean } = {}): Promise<Room> {
  const n = unique();
  const org = `org_p9b_${n}`;
  const owner: Who = { id: `per_P9bOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Customer order tracker" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  expect((await flag(owner.id, "payer")).status).toBe(200);
  const admin: Who = { id: `per_P9bAdmin${n}`, org };
  const member: Who = { id: `per_P9bMember${n}`, org };
  const stranger: Who = { id: `per_P9bStranger${n}`, org };
  touched.push(admin.id, member.id, stranger.id);
  const { who: payee, account } = await readyPayee(org);
  const ledger = `p9b_ledger_${n}`;
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(admin, "person", "admin");
    for (const person of [member, payee, stranger]) {
      add(person, "person", "member");
      grant(person, "all_create");
    }
    add(AGENT, "agent", "member");
    grant(AGENT, "all_create");
    // The pilot's own ledger when a test says so (slice P8c's fill of the paid work index reads it); otherwise the room's own.
    if (!opts.pilotLedger) {
      sql.exec("CREATE TABLE test_payment_ledger (name TEXT)");
      sql.exec("INSERT INTO test_payment_ledger (name) VALUES (?)", ledger);
    }
    if (opts.maxBudget) {
      sql.exec("CREATE TABLE test_paid_tasks_max_budget (amount INTEGER)");
      sql.exec("INSERT INTO test_paid_tasks_max_budget (amount) VALUES (?)", opts.maxBudget);
    }
  });
  touched.push(ledger);
  return { id, owner, admin, member, payee, stranger, account };
}

const at = (r: Room, tail: string) => `/v1/workspaces/${r.id}${tail}`;
const row = (r: Room, task: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM task_payment WHERE task_id = ?", task).toArray()[0] }) as any);
const makePublic = (r: Room) => inRoom(r.id, (sql) => sql.exec("UPDATE workspace SET visibility = 'public'"));
const readiness = (r: Room, task: string, who: Who) => api(who, "GET", at(r, `/tasks/${task}/payment/readiness`));
const paidWork = (who: Who) => api(who, "GET", "/v1/me/payments");
const notices = async (who: Who) => {
  const answer = await api(who, "GET", "/v1/notifications");
  expect(answer.status, answer.text).toBe(200);
  return answer.body.items.filter((n: any) => String(n.kind).startsWith("payment_")).map((n: any) => ({ kind: n.kind, task_id: n.task_id, actor_id: n.actor_id }));
};

/** A no-code task offered to `to`, by the owner. */
async function offered(r: Room, to: Who = r.payee) {
  const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Show order totals per day", instructions: "Add it.", assignee: to.id, reviewer: r.admin.id });
  expect([made.status, made.body?.status], made.text).toEqual([200, "offered"]);
  return made.body as { id: string; version: number };
}

async function budget(r: Room, task: string, amount = 2500) {
  const set = await api(r.owner, "PUT", at(r, `/tasks/${task}/payment`), { amount_minor: amount, currency: "usd", version: null });
  expect(set.status, set.text).toBe(200);
  return set.body as { id: string; version: number };
}

type Funded = { task: string; version: number; pay: string; session: string };
/** A task offered to the payee, budgeted, with Checkout open. */
async function opened(r: Room, amount = 2500): Promise<Funded> {
  const task = await offered(r);
  const set = await budget(r, task.id, amount);
  const open = await api(r.owner, "POST", at(r, `/tasks/${task.id}/payment/checkout`), { version: set.version });
  expect(open.status, open.text).toBe(200);
  return { task: task.id, version: task.version, pay: set.id, session: (await row(r, task.id)).checkout_session_id as string };
}

/** The same, funded by a card payment Podster read as succeeded. */
async function funded(r: Room, amount = 2500): Promise<Funded> {
  const f = await opened(r, amount);
  const intent = `pi_p9b${unique()}`;
  await script("session", { id: f.session, status: "complete", payment_intent: intent });
  await script("intent", { id: intent, status: "succeeded", latest_charge: `ch_p9b${unique()}`, amount, currency: "usd" });
  await nudge(f.session, "checkout.session.completed");
  await alarmPass(stub(r.id));
  expect((await row(r, f.task)).status).toBe("funded");
  return f;
}

describe("the task list's payment (the Board's tag)", () => {
  it("carries get_task's two flags for each task, to every reader, an agent included, and only those", async () => {
    const r = await room();
    const f = await funded(r);
    const plain = await api(r.owner, "POST", at(r, "/tasks"), { title: "Unpaid", instructions: "x" });
    expect(plain.status, plain.text).toBe(200);
    for (const who of [r.owner, r.member, r.payee, AGENT]) {
      const list = await api(who, "GET", at(r, "/tasks"));
      expect(list.status, list.text).toBe(200);
      const byId = Object.fromEntries(list.body.tasks.map((t: any) => [t.id, t.payment]));
      const single = await api(who, "GET", at(r, `/tasks/${f.task}`));
      expect(byId[f.task]).toEqual(single.body.payment);
      expect(byId[f.task]).toEqual({ paid: true, funded: true });
      if (plain.body.id in byId) expect(byId[plain.body.id]).toEqual({ paid: false, funded: false });
      // Never an amount, a payer, a payee or a Stripe ID.
      expect(JSON.stringify(list.body)).not.toMatch(/amount_minor|payer|payee|cs_test|acct_/);
    }
  });

  it("is absent in a public room, for every reader", async () => {
    const r = await room();
    const task = await offered(r);
    await makePublic(r);
    for (const who of [r.owner, r.member, AGENT]) {
      const list = await api(who, "GET", at(r, "/tasks"));
      expect(list.status, list.text).toBe(200);
      const found = list.body.tasks.find((t: any) => t.id === task.id);
      expect(found).toBeDefined();
      expect("payment" in found).toBe(false);
    }
  });
});

describe("the panel's up-front read", () => {
  it("tells the payer whether new money may go in and whether the payee is ready, and others only what they'd learn", async () => {
    const r = await room();
    const ready = await offered(r);
    await budget(r, ready.id);
    expect((await readiness(r, ready.id, r.owner)).body).toEqual({ switched_on: true, payee_ready: true });
    // The admin sees the whole record, and isn't the payer: no readiness of someone else's payee.
    expect((await readiness(r, ready.id, r.admin)).body).toEqual({ switched_on: true, payee_ready: null });
    // The would-be payee isn't locked before Checkout, so doesn't see the record yet, and learns nothing here.
    expect(refused(await readiness(r, ready.id, r.payee))).toEqual([403, "not_allowed"]);
    expect(refused(await readiness(r, ready.id, r.member))).toEqual([403, "not_allowed"]);
    expect(refused(await readiness(r, ready.id, AGENT))).toEqual([403, "person_only"]);
    // A payee who isn't approved for payouts isn't ready, and the read never says why.
    const notReady = await offered(r, r.stranger);
    await budget(r, notReady.id);
    const answer = await readiness(r, notReady.id, r.owner);
    expect(answer.body).toEqual({ switched_on: true, payee_ready: false });
    // An agent the room never saw anyone control isn't either (slice P5b).
    const agentTask = await offered(r, AGENT);
    await budget(r, agentTask.id);
    expect((await readiness(r, agentTask.id, r.owner)).body).toEqual({ switched_on: true, payee_ready: false });
    // Nothing is read from Stripe for it.
    const before = (await stripeCalls(`id=${r.account}`)).length;
    await readiness(r, ready.id, r.owner);
    expect((await stripeCalls(`id=${r.account}`)).length).toBe(before);
  });

  it("gives payee_ready only while funding could be done now: the task offered, switched on and private", async () => {
    const r = await room();
    const task = await offered(r);
    await budget(r, task.id);
    expect((await readiness(r, task.id, r.owner)).body).toEqual({ switched_on: true, payee_ready: true });
    // Accepted, as a task can be while unfunded only in a test's own writing: no longer offered, so nothing to fund.
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET status = 'accepted' WHERE id = ?", task.id));
    expect((await readiness(r, task.id, r.owner)).body).toEqual({ switched_on: true, payee_ready: null });
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET status = 'offered' WHERE id = ?", task.id));
    // In a public room new money can't go in, so readiness isn't said either.
    await makePublic(r);
    expect((await readiness(r, task.id, r.owner)).body).toEqual({ switched_on: false, payee_ready: null });
  });

  it("answers anyone who may set a budget while there's no record, and refuses others, as not found in a public room", async () => {
    const r = await room();
    const task = await offered(r);
    expect((await readiness(r, task.id, r.owner)).body).toEqual({ switched_on: true, payee_ready: null });
    expect((await readiness(r, task.id, r.admin)).body).toEqual({ switched_on: true, payee_ready: null });
    expect(refused(await readiness(r, task.id, r.member))).toEqual([403, "not_allowed"]);
    expect(refused(await api(r.owner, "GET", at(r, "/tasks/tsk_missing/payment/readiness")))).toEqual([404, "task_not_found"]);
    await makePublic(r);
    // New money doesn't go in in a public room, so it's switched off there.
    expect((await readiness(r, task.id, r.owner)).body).toEqual({ switched_on: false, payee_ready: null });
    expect(refused(await readiness(r, task.id, r.member))).toEqual([404, "not_found"]);
  });
});

describe("a payee's paid work", () => {
  it("lists a funded record for its payee from their own index, rechecked with its room, and nobody else's", async () => {
    const r = await room();
    const f = await funded(r);
    // The index holds IDs only.
    const index = await inPrincipal(r.payee.id, (sql) => sql.exec("SELECT * FROM paid_work").toArray().map((x: any) => ({ ...x })));
    expect(index.map(({ added_at, ...rest }: any) => rest)).toEqual([{ payment_id: f.pay, workspace_id: r.id, task_id: f.task }]);
    const work = await paidWork(r.payee);
    expect(work.status, work.text).toBe(200);
    expect(work.body.incomplete).toBe(false);
    expect(work.body.payments).toHaveLength(1);
    const [item] = work.body.payments;
    expect(item).toMatchObject({ payment_id: f.pay, workspace_id: r.id, task_id: f.task, status: "funded", amount_minor: 2500, currency: "usd", payer_id: r.owner.id, transferred_at: null, payout_status: null });
    expect(item.funded_at).toBeGreaterThan(0);
    expect(item.task).toMatchObject({ title: "Show order totals per day", status: "offered", workspace_name: "Customer order tracker" });
    expect(Object.keys(item).sort()).toEqual(["amount_minor", "currency", "funded_at", "payer_id", "payment_id", "payout_status", "status", "task", "task_id", "transferred_at", "workspace_id"]);
    expect(JSON.stringify(work.body)).not.toMatch(/cs_test|pi_|ch_|acct_|https?:/);
    // The payer, a member and someone with no place anywhere have none.
    for (const who of [r.owner, r.member, { id: `per_P9bNobody${unique()}`, org: "org_p9b_none" }]) {
      const theirs = await paidWork(who);
      expect([theirs.status, theirs.body.payments], theirs.text).toEqual([200, []]);
    }
    expect(refused(await paidWork(AGENT))).toEqual([403, "person_only"]);
  });

  it("leaves out an entry whose record doesn't pay the caller, and one whose room is gone", async () => {
    const r = await room();
    const f = await funded(r);
    // Someone else's index naming this record, as a row written for a checkout that didn't lock them would.
    await api(r.member, "GET", "/v1/me/payments");
    await inPrincipal(r.member.id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS paid_work_owner (id INTEGER PRIMARY KEY CHECK (id = 1), person_id TEXT NOT NULL)");
      sql.exec("INSERT OR IGNORE INTO paid_work_owner (id, person_id) VALUES (1, ?)", r.member.id);
      sql.exec("CREATE TABLE IF NOT EXISTS paid_work (payment_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, task_id TEXT NOT NULL, added_at INTEGER NOT NULL) WITHOUT ROWID");
      sql.exec("INSERT INTO paid_work (payment_id, workspace_id, task_id, added_at) VALUES (?, ?, ?, 1)", f.pay, r.id, f.task);
      sql.exec("INSERT INTO paid_work (payment_id, workspace_id, task_id, added_at) VALUES (?, ?, ?, 2)", `pay_${"0".repeat(32)}`, `ws_p9b_gone_${unique()}`, "tsk_gone");
    });
    const theirs = await paidWork(r.member);
    expect([theirs.status, theirs.body], theirs.text).toEqual([200, { payments: [], incomplete: false, next_before: null }]);
  });

  it("keeps the entry for a payee who can't read the task here, without the task", async () => {
    const r = await room();
    const f = await funded(r);
    await inRoom(r.id, (sql) => {
      sql.exec("DELETE FROM access_grant WHERE principal_id = ?", r.payee.id);
      sql.exec("DELETE FROM member WHERE principal_id = ?", r.payee.id);
    });
    const work = await paidWork(r.payee);
    expect(work.status, work.text).toBe(200);
    expect(work.body.payments).toHaveLength(1);
    // Who pays is said only with the task (PR 989's review).
    expect(work.body.payments[0]).toMatchObject({ payment_id: f.pay, status: "funded", task: null, payer_id: null });
    expect(JSON.stringify(work.body)).not.toContain(r.owner.id);
  });
});

describe("a payee's paid work past one page", () => {
  const hex = (n: number) => n.toString(16).padStart(32, "0");
  const list = (who: Who, before?: unknown) =>
    principal(who.id).fetch("https://principal/internal/paid-work-list", { method: "POST", body: JSON.stringify({ person: who.id, before: before ?? null }) }).then(async (res: Response) => ({ status: res.status, body: (await res.json()) as any }));

  it("pages the person's index newest first by (added_at, payment_id), 50 a page, never repeating or skipping a row", async () => {
    const r = await room();
    const f = await funded(r);
    // 120 more rows naming a room that's gone, older than the funded one; 30 of them share one time, to cross a tie.
    const gone = `ws_p9b_gone_${unique()}`;
    await inPrincipal(r.payee.id, (sql) => {
      for (let i = 0; i < 120; i++) sql.exec("INSERT INTO paid_work (payment_id, workspace_id, task_id, added_at) VALUES (?, ?, ?, ?)", `pay_${hex(i + 1)}`, gone, `tsk_old${i}`, i < 30 ? 5 : 10 + i);
    });
    const expected = await inPrincipal(r.payee.id, (sql) => sql.exec("SELECT payment_id FROM paid_work ORDER BY added_at DESC, payment_id DESC").toArray().map((x: any) => x.payment_id as string));
    expect(expected).toHaveLength(121);
    expect(expected[0]).toBe(f.pay);
    const seen: string[] = [];
    let before: string | null = null;
    let pages = 0;
    do {
      const page: { status: number; body: any } = await list(r.payee, before);
      expect(page.status).toBe(200);
      expect(page.body.items.length).toBeLessThanOrEqual(50);
      for (const item of page.body.items) expect(Object.keys(item).sort()).toEqual(["payment_id", "task_id", "workspace_id"]);
      seen.push(...page.body.items.map((x: any) => x.payment_id));
      before = page.body.next_before;
      pages++;
    } while (before !== null && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(expected);
    // A cursor it didn't make is refused.
    for (const bad of ["5", `5_pay_${"A".repeat(32)}`, `x_pay_${hex(1)}`, `5_pay_${hex(1)}_more`, 7]) expect((await list(r.payee, bad)).status, String(bad)).toBe(400);
  });

  it("answers next_before on GET /v1/me/payments from the index's page, so a page rooms left out still leads on", async () => {
    const r = await room();
    const f = await funded(r);
    const gone = `ws_p9b_gone_${unique()}`;
    // 60 newer rows than the funded one, all naming a room that's gone: the first page shows none of them.
    await inPrincipal(r.payee.id, (sql) => {
      for (let i = 0; i < 60; i++) sql.exec("INSERT INTO paid_work (payment_id, workspace_id, task_id, added_at) VALUES (?, ?, ?, ?)", `pay_${hex(i + 1)}`, gone, `tsk_new${i}`, Date.now() + 1_000 + i);
    });
    const first = await paidWork(r.payee);
    expect(first.status, first.text).toBe(200);
    expect(first.body.payments).toEqual([]);
    expect(first.body.incomplete).toBe(false);
    expect(first.body.next_before).toMatch(/^[0-9]{1,16}_pay_[0-9a-f]{32}$/);
    const second = await api(r.payee, "GET", `/v1/me/payments?before=${encodeURIComponent(first.body.next_before)}`);
    expect(second.status, second.text).toBe(200);
    expect(second.body.payments.map((p: any) => [p.payment_id, p.status])).toEqual([[f.pay, "funded"]]);
    expect(second.body.next_before).toBeNull();
    for (const bad of ["", "nope", `1_pay_${"Z".repeat(32)}`]) expect(refused(await api(r.payee, "GET", `/v1/me/payments?before=${encodeURIComponent(bad)}`)), bad).toEqual([400, "invalid_argument"]);
    expect(refused(await api(AGENT, "GET", `/v1/me/payments?before=${encodeURIComponent(first.body.next_before)}`))).toEqual([403, "person_only"]);
  });
});

describe("a payee's paid work from before the index was kept (slice P8c)", () => {
  const LEDGER = "paid_tasks_ledger";
  const forget = (who: Who) => inPrincipal(who.id, (sql) => {
    sql.exec("DELETE FROM paid_work");
    sql.exec("DROP TABLE IF EXISTS paid_work_backfill");
  });
  const indexOf = (who: Who) => inPrincipal(who.id, (sql) => sql.exec("SELECT payment_id, workspace_id, task_id, added_at FROM paid_work ORDER BY payment_id").toArray().map((x: any) => ({ ...x })));
  const filled = (who: Who) => inPrincipal(who.id, (sql) => sql.exec("SELECT count(*) AS n FROM sqlite_master WHERE name = 'paid_work_backfill'").one().n === 1 && sql.exec("SELECT count(*) AS n FROM paid_work_backfill").one().n === 1);

  it("fills the index once, on the first read, from the pilot's ledger and each record's room, IDs only", async () => {
    const r = await room({ pilotLedger: true });
    const f = await funded(r);
    const reserved = await runInDurableObject(principal(LEDGER), (_: any, state: any) => state.storage.sql.exec("SELECT reserved_at FROM payment_ledger WHERE payment_id = ?", f.pay).one().reserved_at as number);
    // As a record locked before P9b kept the index: the payee's object holds no row for it, and was never filled.
    await forget(r.payee);
    // A reservation naming the payee for a record this room doesn't hold for them: the room answers nothing of it.
    const stray = `pay_${"5".repeat(32)}`;
    const res = await principal(LEDGER).fetch("https://principal/internal/payment-ledger-reserve", { method: "POST", body: JSON.stringify({ payment_id: stray, workspace_id: r.id, payer: r.owner.id, payee: r.payee.id, amount_minor: 1000 }) });
    expect(res.status).toBe(200);
    const work = await paidWork(r.payee);
    expect(work.status, work.text).toBe(200);
    expect(work.body.incomplete).toBe(false);
    expect(work.body.payments.map((p: any) => [p.payment_id, p.status])).toEqual([[f.pay, "funded"]]);
    expect(await indexOf(r.payee)).toEqual([{ payment_id: f.pay, workspace_id: r.id, task_id: f.task, added_at: reserved }]);
    expect(await filled(r.payee)).toBe(true);
    // Once: an index filled isn't filled again, so a row gone since stays gone.
    await inPrincipal(r.payee.id, (sql) => sql.exec("DELETE FROM paid_work"));
    const again = await paidWork(r.payee);
    expect([again.status, again.body], again.text).toEqual([200, { payments: [], incomplete: false, next_before: null }]);
    expect(await indexOf(r.payee)).toEqual([]);
    // The payer, whom the ledger names as payer only, gets nothing of it; nor does an agent.
    const payer = await paidWork(r.owner);
    expect([payer.status, payer.body.payments], payer.text).toEqual([200, []]);
    expect(await indexOf(r.owner)).toEqual([]);
    expect(refused(await paidWork(AGENT))).toEqual([403, "person_only"]);
  });

  it("leaves the index unfilled while a record's room is deleted but not yet erased, and says the answer is incomplete", async () => {
    const r = await room({ pilotLedger: true });
    const f = await funded(r);
    await forget(r.payee);
    // Another room of the payer's, deleted: within its 7 days it may be restored, so it can't say it holds nothing.
    const gone = await api(r.owner, "POST", "/v1/workspaces", { name: "Old tracker" });
    expect(gone.status, gone.text).toBe(200);
    madeRooms.push(gone.body.id);
    await manualAlarms(stub(gone.body.id));
    const read = await api(r.owner, "GET", `/v1/workspaces/${gone.body.id}`);
    const deleted = await api(r.owner, "POST", `/v1/workspaces/${gone.body.id}/delete`, { policy_version: read.body.policy_version, confirm_name: "Old tracker" });
    expect(deleted.status, deleted.text).toBe(200);
    const res = await principal(LEDGER).fetch("https://principal/internal/payment-ledger-reserve", { method: "POST", body: JSON.stringify({ payment_id: `pay_${"6".repeat(32)}`, workspace_id: gone.body.id, payer: r.owner.id, payee: r.payee.id, amount_minor: 1000 }) });
    expect(res.status).toBe(200);
    const work = await paidWork(r.payee);
    expect(work.status, work.text).toBe(200);
    expect(work.body.incomplete).toBe(true);
    // What the live room answered is added; the index isn't marked filled, so the next read tries again.
    expect(work.body.payments.map((p: any) => p.payment_id)).toEqual([f.pay]);
    expect(await filled(r.payee)).toBe(false);
    expect((await paidWork(r.payee)).body.incomplete).toBe(true);
    // Once the deleted room is erased it holds no record, and the fill completes.
    await inRoom(gone.body.id, (sql) => sql.exec("UPDATE room_deletion SET erased_at = ?", Date.now()));
    expect((await paidWork(r.payee)).body.incomplete).toBe(false);
    expect(await filled(r.payee)).toBe(true);
  });
});

describe("the payer's Today notifications", () => {
  it("asks the payer, and only the payer, to fund an offered budget, and stops once Checkout opens", async () => {
    const r = await room();
    const task = await offered(r);
    const set = await budget(r, task.id);
    await alarmPass(stub(r.id));
    expect(await notices(r.owner)).toEqual([{ kind: "payment_fund", task_id: task.id, actor_id: "podster" }]);
    for (const who of [r.admin, r.member, r.payee]) expect(await notices(who)).toEqual([]);
    const told = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id, task_id FROM event WHERE type = 'payment.fund_due'").toArray().map((e: any) => ({ ...e })));
    expect(told).toEqual([{ actor_id: "podster", subject_id: r.owner.id, task_id: task.id }]);
    const open = await api(r.owner, "POST", at(r, `/tasks/${task.id}/payment/checkout`), { version: set.version });
    expect(open.status, open.text).toBe(200);
    expect(await notices(r.owner)).toEqual([]);
  });

  it("asks when a budgeted task is offered later, and not for a task nobody is offered", async () => {
    const r = await room();
    const made = await api(r.owner, "POST", at(r, "/tasks"), { title: "Later", instructions: "x", reviewer: r.admin.id });
    expect(made.status, made.text).toBe(200);
    await budget(r, made.body.id);
    await alarmPass(stub(r.id));
    expect(await notices(r.owner)).toEqual([]);
    const assigned = await api(r.owner, "POST", at(r, `/tasks/${made.body.id}/assign`), { assignee: r.payee.id, version: made.body.version });
    expect(assigned.status, assigned.text).toBe(200);
    await alarmPass(stub(r.id));
    expect(await notices(r.owner)).toEqual([{ kind: "payment_fund", task_id: made.body.id, actor_id: "podster" }]);
  });

  it("stops asking to fund a budgeted offer once the task is taken back to open (TASK-UNASSIGN.md section 5)", async () => {
    const r = await room();
    const task = await offered(r);
    await budget(r, task.id);
    await alarmPass(stub(r.id));
    expect(await notices(r.owner)).toEqual([{ kind: "payment_fund", task_id: task.id, actor_id: "podster" }]);
    const back = await api(r.owner, "POST", at(r, `/tasks/${task.id}/unassign`), { version: task.version });
    expect([back.status, back.body?.status, back.body?.assignee], back.text).toEqual([200, "open", null]);
    // Its budget is untouched, and the notice is rechecked at read: nobody is offered the task, so there is nothing to fund.
    expect((await row(r, task.id)).status).toBe("budgeted");
    await alarmPass(stub(r.id));
    expect(await notices(r.owner)).toEqual([]);
    const fundDue = () => inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM event WHERE type = 'payment.fund_due' AND task_id = ?", task.id).one().n as number);
    expect(await fundDue()).toBe(1);
    // Offered again, the payer is asked again. The first notice is rechecked too and shows again beside the new one, as after
    // any re-offer (a decline and a new assign do the same); only that they show, and only as this task's, is checked here.
    const again = await api(r.owner, "POST", at(r, `/tasks/${task.id}/assign`), { assignee: r.payee.id, version: back.body.version });
    expect(again.status, again.text).toBe(200);
    await alarmPass(stub(r.id));
    expect(await fundDue()).toBe(2);
    const shown = await notices(r.owner);
    expect(shown.length).toBeGreaterThan(0);
    for (const notice of shown) expect(notice).toEqual({ kind: "payment_fund", task_id: task.id, actor_id: "podster" });
  });

  it("asks the payer to release once funded work is approved, and stops once they do", async () => {
    const r = await room();
    const f = await funded(r);
    const accepted = await api(r.payee, "POST", at(r, `/tasks/${f.task}/accept`), { version: f.version });
    expect(accepted.status, accepted.text).toBe(200);
    const now = await api(r.payee, "GET", at(r, `/tasks/${f.task}`));
    expect((await api(r.payee, "POST", at(r, `/tasks/${f.task}/submit`), { version: now.body.task.version, note: "Done." })).status).toBe(200);
    expect((await api(r.admin, "POST", at(r, `/tasks/${f.task}/verify`), { submission_no: 1 })).status).toBe(200);
    await alarmPass(stub(r.id));
    expect(await notices(r.owner)).toEqual([{ kind: "payment_release", task_id: f.task, actor_id: "podster" }]);
    for (const who of [r.admin, r.member, r.payee]) expect(await notices(who)).toEqual([]);
    const asked = await api(r.owner, "POST", at(r, `/tasks/${f.task}/payment/release`), { version: (await row(r, f.task)).version });
    expect([asked.status, asked.body?.status], asked.text).toEqual([200, "release_approved"]);
    expect(await notices(r.owner)).toEqual([]);
  });

  it("tells the payer a debit didn't go through, until they fund it again", async () => {
    const r = await room({ maxBudget: 200_000 });
    const f = await opened(r, 150_000);
    const intent = `pi_p9bach${unique()}`;
    await script("session", { id: f.session, status: "complete", payment_intent: intent });
    await script("intent", { id: intent, status: "processing", latest_charge: null, amount: 150_000, currency: "usd" });
    await nudge(f.session, "checkout.session.completed");
    await alarmPass(stub(r.id));
    await script("intent", { id: intent, status: "requires_payment_method" });
    await nudge(intent, "payment_intent.payment_failed");
    await alarmPass(stub(r.id));
    await alarmPass(stub(r.id));
    const failed = (await api(r.owner, "GET", at(r, `/tasks/${f.task}/payment`))).body;
    expect([failed.status, failed.failure_code]).toEqual(["checkout_open", "payment_failed"]);
    expect(await notices(r.owner)).toEqual([{ kind: "payment_failed", task_id: f.task, actor_id: "podster" }]);
    expect(await notices(r.admin)).toEqual([]);
    const again = await api(r.owner, "POST", at(r, `/tasks/${f.task}/payment/checkout`), { version: failed.version });
    expect(again.status, again.text).toBe(200);
    expect(await notices(r.owner)).toEqual([]);
  });
});

describe("the payer's fund notice, once per offer", () => {
  // Each offer of a budgeted task makes a new `payment.fund_due`, and only the task's newest still shows: a re-offer asks the
  // payer once, never once per offer the task has had.
  const fundDue = (r: Room, task: string) =>
    inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM event WHERE type = 'payment.fund_due' AND task_id = ?", task).one().n as number);
  const asked = (task: string) => [{ kind: "payment_fund", task_id: task, actor_id: "podster" }];

  it("shows one notice for a task offered again after an unassign, and one for the same offer read twice", async () => {
    const r = await room();
    const task = await offered(r);
    await budget(r, task.id);
    await alarmPass(stub(r.id));
    expect(await notices(r.owner)).toEqual(asked(task.id));
    expect(await notices(r.owner)).toEqual(asked(task.id));
    // The event an item is rechecked against is the Worker's alone, never in the answer.
    const raw = await api(r.owner, "GET", "/v1/notifications");
    for (const item of raw.body.items) expect(item).not.toHaveProperty("event_id");
    const back = await api(r.owner, "POST", at(r, `/tasks/${task.id}/unassign`), { version: task.version });
    expect([back.status, back.body?.status], back.text).toEqual([200, "open"]);
    const again = await api(r.owner, "POST", at(r, `/tasks/${task.id}/assign`), { assignee: r.payee.id, version: back.body.version });
    expect(again.status, again.text).toBe(200);
    await alarmPass(stub(r.id));
    expect(await fundDue(r, task.id)).toBe(2);
    expect(await notices(r.owner)).toEqual(asked(task.id));
    expect(await notices(r.owner)).toEqual(asked(task.id));
    for (const who of [r.admin, r.member, r.payee]) expect(await notices(who)).toEqual([]);
  });

  it("shows one notice for a task the payee declined and the owner offered again", async () => {
    const r = await room();
    const task = await offered(r);
    await budget(r, task.id);
    await alarmPass(stub(r.id));
    const declined = await api(r.payee, "POST", at(r, `/tasks/${task.id}/decline`), { version: task.version, reason: "Not now." });
    expect([declined.status, declined.body?.status], declined.text).toEqual([200, "open"]);
    const again = await api(r.owner, "POST", at(r, `/tasks/${task.id}/assign`), { assignee: r.member.id, version: declined.body.version });
    expect(again.status, again.text).toBe(200);
    await alarmPass(stub(r.id));
    expect(await fundDue(r, task.id)).toBe(2);
    expect(await notices(r.owner)).toEqual(asked(task.id));
  });

  it("leaves another task's notice as it was when one task is offered again", async () => {
    const r = await room();
    const first = await offered(r);
    await budget(r, first.id);
    const second = await offered(r);
    await budget(r, second.id);
    await alarmPass(stub(r.id));
    const both = await notices(r.owner);
    expect(both).toHaveLength(2);
    expect(both).toEqual(expect.arrayContaining([...asked(first.id), ...asked(second.id)]));
    const back = await api(r.owner, "POST", at(r, `/tasks/${first.id}/unassign`), { version: first.version });
    expect(back.status, back.text).toBe(200);
    expect(await notices(r.owner)).toEqual(asked(second.id));
    const again = await api(r.owner, "POST", at(r, `/tasks/${first.id}/assign`), { assignee: r.payee.id, version: back.body.version });
    expect(again.status, again.text).toBe(200);
    await alarmPass(stub(r.id));
    const after = await notices(r.owner);
    expect(after).toHaveLength(2);
    expect(after).toEqual(expect.arrayContaining([...asked(first.id), ...asked(second.id)]));
  });
});

describe("a person's notification store", () => {
  // The store's check names its kinds, and SQLite can't change a check in place, so an older store is rebuilt the first
  // time it's read, keeping every row, its `seq` and its marks. Forward-only: nothing goes back to an older check.
  const IDEAS_SHAPE = `CREATE TABLE notice (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
    workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval', 'idea_submitted',
    'idea_accepted', 'idea_rejected', 'idea_duplicate', 'idea_reopened')), task_id TEXT,
    release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER, idea_id TEXT)`;
  const FIRST_SHAPE = `CREATE TABLE notice (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, event_id TEXT UNIQUE NOT NULL,
    workspace_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('mention', 'review_request', 'approval')), task_id TEXT,
    release_id TEXT, actor_id TEXT NOT NULL, created_at INTEGER NOT NULL, read_at INTEGER, done_at INTEGER)`;

  for (const [name, shape] of [["the Ideas shape", IDEAS_SHAPE], ["the first shape", FIRST_SHAPE]] as const) {
    it(`takes the paid-task kinds after a read rebuilds ${name}, keeping its rows and marks`, async () => {
      const who: Who = { id: `per_P9bStore${unique()}`, org: "org_p9b_store" };
      touched.push(who.id);
      await inPrincipal(who.id, (sql) => {
        sql.exec(shape);
        sql.exec("CREATE TABLE notice_idempotency (key TEXT PRIMARY KEY, request_hash TEXT NOT NULL, response_json TEXT NOT NULL, expires_at INTEGER NOT NULL)");
        sql.exec("INSERT INTO notice (seq, id, event_id, workspace_id, kind, task_id, actor_id, created_at, read_at) VALUES (7, 'ntf_old', 'evt_old', 'ws_p9b_store', 'mention', 'tsk_old', 'per_someone', ?, 5)", Date.now());
      });
      const read = await api(who, "GET", "/v1/notifications");
      expect(read.status, read.text).toBe(200);
      const after = await inPrincipal(who.id, (sql) => ({
        shape: sql.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notice'").one().sql as string,
        rows: sql.exec("SELECT seq, id, kind, task_id, read_at, idea_id FROM notice").toArray().map((r: any) => ({ ...r })),
        leftover: sql.exec("SELECT name FROM sqlite_master WHERE name = 'notice_next'").toArray().length,
      }));
      expect(after.shape).toContain("'payment_failed'");
      expect(after.rows).toEqual([{ seq: 7, id: "ntf_old", kind: "mention", task_id: "tsk_old", read_at: 5, idea_id: null }]);
      expect(after.leftover).toBe(0);
      await inPrincipal(who.id, (sql) => {
        for (const kind of ["payment_fund", "payment_release", "payment_failed"]) {
          sql.exec("INSERT INTO notice (id, event_id, workspace_id, kind, task_id, actor_id, created_at) VALUES (?, ?, 'ws_p9b_store', ?, 'tsk_new', 'podster', 1)", `ntf_${kind}`, `evt_${kind}`, kind);
        }
      });
    });
  }
});

describe("a ready payee's Express Dashboard link", () => {
  const dashboard = (who: Who, body?: unknown, idempotencyKey?: string) => api(who, "POST", "/v1/me/payouts/dashboard", body, idempotencyKey);

  it("is a fresh login link for the person's own ready account, the same for a retry under one key", async () => {
    const { who, account } = await readyPayee(`org_p9b_dash_${unique()}`, "Dash");
    const keyed = `p9b-dash-${unique()}`;
    const first = await dashboard(who, undefined, keyed);
    expect(first.status, first.text).toBe(200);
    expect(Object.keys(first.body)).toEqual(["url"]);
    expect(first.body.url).toMatch(/^https:\/\/connect\.stripe\.com\/express\//);
    const calls = await stripeCalls(`path=/v1/accounts/${account}/login_links`);
    expect(calls).toHaveLength(1);
    expect(calls[0].idempotencyKey).toMatch(new RegExp(`^podster:${who.id}:dash_[0-9a-f]{24}$`));
    expect((await dashboard(who, {}, keyed)).body.url).toBe(first.body.url);
    // A new key, a new link.
    expect((await dashboard(who)).body.url).not.toBe(first.body.url);
  });

  it("is refused to anyone not ready, to an agent and to a body with fields, before Stripe is asked", async () => {
    const notApproved: Who = { id: `per_P9bNo${unique()}`, org: "org_p9b_no" };
    touched.push(notApproved.id);
    expect(refused(await dashboard(notApproved))).toEqual([409, "payee_not_ready"]);
    // Approved, with an account Stripe hasn't finished checking.
    const pending: Who = { id: `per_P9bPending${unique()}`, org: "org_p9b_no" };
    touched.push(pending.id);
    expect((await flag(pending.id, "payouts")).status).toBe(200);
    expect((await api(pending, "POST", "/v1/me/payouts/onboarding")).status).toBe(200);
    const account = await inPrincipal(pending.id, (sql) => sql.exec("SELECT stripe_account_id FROM payout_account").one().stripe_account_id as string);
    expect(refused(await dashboard(pending))).toEqual([409, "payee_not_ready"]);
    // Ready, then cleared by an operator.
    const { who: cleared, account: clearedAccount } = await readyPayee(`org_p9b_cleared_${unique()}`, "Cleared");
    expect((await flag(cleared.id, "payouts", false)).status).toBe(200);
    expect(refused(await dashboard(cleared))).toEqual([409, "payee_not_ready"]);
    expect(refused(await dashboard(AGENT))).toEqual([403, "person_only"]);
    const { who: ready, account: readyAccount } = await readyPayee(`org_p9b_body_${unique()}`, "Body");
    expect(refused(await dashboard(ready, { account: "acct_other" }))).toEqual([400, "invalid_argument"]);
    for (const acct of [account, clearedAccount, readyAccount]) expect(await stripeCalls(`path=/v1/accounts/${acct}/login_links`)).toEqual([]);
  });

  it("answers provider_unavailable when Stripe gives no usable answer, and hands out nothing", async () => {
    const { who } = await readyPayee(`org_p9b_fail_${unique()}`, "Fail");
    for (const kind of ["status", "other_id", "wrong_object"]) {
      const keyed = `p9b-fail-${kind}-${unique()}`;
      const digest = await sha256(`payout-dashboard\u0000${keyed}`);
      await fault(`podster:${who.id}:dash_${digest.slice(0, 24)}`, kind);
      const answer = await dashboard(who, undefined, keyed);
      expect(refused(answer), kind).toEqual([502, "provider_unavailable"]);
      expect(answer.text).not.toMatch(/stripe\.com|evil/);
    }
  });
});
