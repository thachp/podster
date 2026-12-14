import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Rounds of idea rewards (issue 919 phase 2, slice R6; IDEAS.md sections 7.3, 7.4, 7.6 and 10; the owner's Q2, Q3 and Q6;
// the ACH rule of 2026-12-04; ruling 97). This file's pool has `IDEA_REWARDS` and `PAID_TASKS` on with a made-up test key;
// nothing else is switched on by it, and Stripe is test/fake-stripe.ts. It holds: people only, the owner alone funds; every
// check, then the pilot ledger's reserve, before anything goes to Stripe; funded only on Podster's read of a succeeded
// payment for exactly the budget; an expired Checkout and a mismatched amount; one open round a room; the owner's close
// with one partial refund `requested` until Stripe says `refunded`, and the ledger settled in the room's order; the Send
// form's offer; `payments_open` while a round holds the room; and Stripe's nudges for a round's own objects, routed by
// `stripe_object_index` to the room, which only brings the round's read forward. The rules themselves are
// crates/core/tests/idea_rewards.rs.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OP = "per_operator_one";
const AGENT_ORG = "org_ir_agents";
const AGENT: Who = { id: "agt_ir_member", org: AGENT_ORG, kind: "agent" };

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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `ir-key-${unique()}`;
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
const script = (what: "session" | "intent" | "refund", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Sends what the gateway would for a verified Stripe event: its ID, type and object, and nothing else. */
async function nudge(object: string, type: string, eventId = `evt_${unique()}`) {
  const event = { event_id: eventId, event_type: type, object_id: object, account_id: null };
  const text = JSON.stringify(event);
  const now = Math.floor(Date.now() / 1000);
  const signed = await new SignJWT({ kind: "provider_delivery", provider: "stripe", delivery: event.event_id, body_sha256: await sha256(text) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api").setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
  const res = await SELF.fetch("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "x-podster-assertion": signed, "content-type": "application/json" }, body: text });
  expect(res.status).toBe(202);
}
const indexed = async (object: string) => (await BINDINGS.DB.prepare("SELECT kind, workspace_id, task_id, person_id FROM stripe_object_index WHERE object_id = ?").bind(object).first()) as any;

const madeRooms: string[] = [];
const touched: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
  for (const id of touched.splice(0)) await alarmQuiet(principal(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_ir_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

type Room = { id: string; owner: Who; admin: Who; member: Who; ledger: string };
const at = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;

/** A private room with Ideas on, whose owner an operator approved as a payer, a human admin, a member and an agent. Its
 * pilot ledger is its own (test builds only), so no other test's rounds count against its limit. */
async function room(opts: { payer?: boolean } = {}): Promise<Room> {
  const n = unique();
  const org = `org_ir_${n}`;
  const owner: Who = { id: `per_IrOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Idea rounds" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  if (opts.payer !== false) {
    const flagged = await api({ id: OP, org: "org_ir_ops" }, "POST", `/v1/operator/people/${owner.id}/payer`, { approved: true, reason: "pilot_invite" });
    expect(flagged.status, flagged.text).toBe(200);
  }
  const admin: Who = { id: `per_IrAdmin${n}`, org };
  const member: Who = { id: `per_IrMember${n}`, org };
  const ledger = `ir_ledger_${n}`;
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    add(AGENT, "agent", "member");
    sql.exec("CREATE TABLE test_payment_ledger (name TEXT)");
    sql.exec("INSERT INTO test_payment_ledger (name) VALUES (?)", ledger);
  });
  const r = { id, owner, admin, member, ledger };
  const policy = (await api(owner, "GET", at(r))).body.policy_version;
  const on = await api(owner, "PUT", at(r, "/ideas/settings"), { policy_version: policy, enabled: true });
  expect(on.status, on.text).toBe(200);
  return r;
}

const open = (r: Room, body: object = { base_minor: 1_000, budget_minor: 10_000, currency: "usd" }, key?: string) => api(r.owner, "POST", at(r, "/ideas/rounds"), body, key);
const roundRow = (r: Room, id: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM idea_round WHERE id = ?", id).one() })) as Promise<any>;
const upkeep = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT * FROM idea_round_upkeep ORDER BY round_id").toArray().map((x: any) => ({ ...x }))) as Promise<any[]>;
const counted = (r: Room) => inPrincipal(r.ledger, (sql) => sql.exec("SELECT round_id, outstanding_minor, seq FROM idea_reward_ledger ORDER BY round_id").toArray().map((x: any) => ({ ...x })));
/** Makes the round's work due now, then runs one alarm pass. */
async function pass(r: Room) {
  await inRoom(r.id, (sql) => sql.exec("UPDATE idea_round_upkeep SET due_read_at = 0 WHERE due_read_at IS NOT NULL"));
  await alarmPass(stub(r.id));
}
/** Opens a round and has Stripe report it paid for `amount` (the budget by default), then reads it on the alarm. */
async function funded(r: Room, received = 10_000) {
  const opened = await open(r);
  expect(opened.status, opened.text).toBe(200);
  const round = opened.body.round.id as string;
  const session = (await roundRow(r, round)).checkout_session_id as string;
  const intent = `pi_IrFake${unique()}`;
  // Asked for the budget; what Stripe charged is `amount_received`, which alone decides (ruling 97).
  await script("intent", { id: intent, status: "succeeded", amount: 10_000, amount_received: received, currency: "usd", latest_charge: `ch_IrFake${unique()}` });
  await script("session", { id: session, status: "complete", payment_intent: intent });
  await pass(r);
  return { round, intent, session };
}

describe("rounds of idea rewards", () => {
  it("is the owner's alone, as a person: agents, admins and members are refused before anything moves", async () => {
    const r = await room();
    expect(refused(await api(AGENT, "POST", at(r, "/ideas/rounds"), { base_minor: 1_000, budget_minor: 10_000, currency: "usd" }))).toEqual([403, "person_only"]);
    expect(refused(await api(AGENT, "GET", at(r, "/ideas/rewards")))).toEqual([403, "person_only"]);
    expect(refused(await api(AGENT, "GET", at(r, "/ideas/rewards/offer")))).toEqual([403, "person_only"]);
    expect(refused(await api(r.admin, "POST", at(r, "/ideas/rounds"), { base_minor: 1_000, budget_minor: 10_000, currency: "usd" }))).toEqual([403, "not_allowed"]);
    expect(refused(await api(r.admin, "GET", at(r, "/ideas/rewards")))).toEqual([403, "not_allowed"]);
    expect(refused(await api(r.member, "GET", at(r, "/ideas/rewards")))).toEqual([403, "not_allowed"]);
    // Outside the Q6 figures, and the ledger is never asked.
    expect(refused(await open(r, { base_minor: 400, budget_minor: 10_000, currency: "usd" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await open(r, { base_minor: 1_000, budget_minor: 50_001, currency: "usd" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await open(r, { base_minor: 1_000, budget_minor: 10_000, currency: "eur" }))).toEqual([400, "invalid_argument"]);
    expect(await upkeep(r)).toEqual([]);
    const page = await api(r.owner, "GET", at(r, "/ideas/rewards"));
    expect(page.status, page.text).toBe(200);
    expect(page.body).toEqual({ switched_on: true, round: null, ended_rounds: [], owed: [], can: { open: true, close: false } });
  });

  it("refuses an owner who isn't an approved payer, and the pilot's limit, before anything goes to Stripe", async () => {
    const unapproved = await room({ payer: false });
    expect(refused(await open(unapproved))).toEqual([403, "payer_not_approved"]);
    const r = await room();
    // The pilot's ledger is full of other rooms' rounds.
    for (let i = 0; i < 4; i++) {
      const filler = `ird_${crypto.randomUUID().replaceAll("-", "")}`;
      const res = await principal(r.ledger).fetch("https://principal/internal/idea-ledger-reserve", { method: "POST", body: JSON.stringify({ round_id: filler, workspace_id: `ws_fill_${i}`, budget_minor: 50_000, seq: 1 }) });
      expect((await res.json() as any).reserved).toBe(true);
    }
    expect(refused(await open(r))).toEqual([429, "idea_rewards_limit"]);
    // Nothing was committed or kept, and nothing reached Stripe.
    expect(await upkeep(r)).toEqual([]);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM idea_round").one().n)).toBe(0);
  });

  it("opens one round, reserves its budget, and funds it only on Podster's read of a succeeded payment for exactly the budget", async () => {
    const r = await room();
    const key = `ir-open-${unique()}`;
    const opened = await open(r, undefined, key);
    expect(opened.status, opened.text).toBe(200);
    expect(opened.body.url).toMatch(/^https:\/\/checkout\.stripe\.com\//);
    const round = opened.body.round;
    expect(round).toMatchObject({ status: "checkout_open", version: 1, funder_id: r.owner.id, base_minor: 1_000, budget_minor: 10_000, payment_method: "card", funded_minor: 0, available_minor: 0, fee_minor: 0 });
    // The URL is a bearer link: never kept by the room.
    expect(JSON.stringify(await inRoom(r.id, (sql) => sql.exec("SELECT response_json FROM idempotency").toArray()))).not.toContain("checkout.stripe.com");
    // One session, keyed by the round's own ID, with the round as its transfer group.
    const made = (await stripeCalls(`path=${encodeURIComponent("/v1/checkout/sessions")}`)).filter((c) => c.idempotencyKey === `podster:${round.id}:checkout`);
    expect(made).toHaveLength(1);
    expect(new URLSearchParams(made[0].body).get("payment_intent_data[transfer_group]")).toBe(round.id);
    expect(new URLSearchParams(made[0].body).get("line_items[0][price_data][product_data][name]")).toBe("Podster idea rewards");
    expect(await counted(r)).toEqual([{ round_id: round.id, outstanding_minor: 10_000, seq: 1 }]);
    // The same key answers the same session, and reserves nothing again.
    const again = await open(r, undefined, key);
    expect([again.status, again.body.round.id, again.body.url]).toEqual([200, round.id, opened.body.url]);
    expect(await counted(r)).toHaveLength(1);
    // One open round a room.
    expect(refused(await open(r))).toEqual([409, "payment_locked"]);
    // Coming back from Checkout proves nothing: a complete session with no payment yet stays checkout_open.
    const session = (await roundRow(r, round.id)).checkout_session_id;
    await script("session", { id: session, status: "complete", payment_intent: null });
    await pass(r);
    expect((await roundRow(r, round.id)).status).toBe("checkout_open");
    const intent = `pi_IrFake${unique()}`;
    await script("intent", { id: intent, status: "processing", amount: 10_000, amount_received: 0, currency: "usd" });
    await script("session", { id: session, status: "complete", payment_intent: intent });
    await pass(r);
    expect((await roundRow(r, round.id)).status).toBe("checkout_open");
    await script("intent", { id: intent, status: "succeeded", amount_received: 10_000 });
    await pass(r);
    const row = await roundRow(r, round.id);
    expect(row).toMatchObject({ status: "funded", funded_minor: 10_000, received_minor: 10_000, payment_intent_id: intent });
    expect(row.closes_at - row.funded_at).toBe(30 * 24 * 60 * 60 * 1000);
    const page = await api(r.owner, "GET", at(r, "/ideas/rewards"));
    expect(page.body.round).toMatchObject({ id: round.id, status: "funded", available_minor: 10_000 });
    expect(page.body.can).toEqual({ open: false, close: true });
    // The Send form: a member is offered the base reward; the owner and a human admin never are.
    expect((await api(r.member, "GET", at(r, "/ideas/rewards/offer"))).body).toEqual({ state: "offered", amount_minor: 1_000, currency: "usd" });
    expect((await api(r.owner, "GET", at(r, "/ideas/rewards/offer"))).body).toEqual({ state: "not_eligible", amount_minor: null, currency: "usd" });
    expect((await api(r.admin, "GET", at(r, "/ideas/rewards/offer"))).body.state).toBe("not_eligible");
    // The funded event reaches history, IDs only, no amount.
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT type, actor_id, subject_id FROM event WHERE type LIKE 'idea_round.%' ORDER BY seq").toArray().map((e: any) => ({ ...e })));
    expect(events.map((e: any) => e.type)).toEqual(["idea_round.opened", "idea_round.funded"]);
    expect(events.every((e: any) => e.subject_id === r.owner.id)).toBe(true);
  });

  it("keeps the room from going away while a round holds it, and closes with one partial refund requested until Stripe confirms it", async () => {
    const r = await room();
    const { round, intent } = await funded(r);
    const read = await api(r.owner, "GET", at(r));
    const deleted = await api(r.owner, "POST", at(r, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Idea rounds" });
    expect(refused(deleted)).toEqual([409, "payments_open"]);
    // The owner's close, at the round's version. A pending refund stays requested.
    const refundKey = `podster:${round}:refund`;
    expect(refused(await api(r.owner, "POST", at(r, `/ideas/rounds/${round}/close`), { version: 1 }))).toEqual([409, "version_conflict"]);
    expect(refused(await api(r.admin, "POST", at(r, `/ideas/rounds/${round}/close`), { version: 2 }))).toEqual([403, "not_allowed"]);
    const closed = await api(r.owner, "POST", at(r, `/ideas/rounds/${round}/close`), { version: 2 });
    expect(closed.status, closed.text).toBe(200);
    const asked = (await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => c.idempotencyKey === refundKey);
    expect(asked).toHaveLength(1);
    expect(Object.fromEntries(new URLSearchParams(asked[0].body))).toEqual({ payment_intent: intent, amount: "10000" });
    // The stand-in makes a test card's refund succeed at once, so the answer already says refunded.
    expect(closed.body).toMatchObject({ status: "closed", close_reason: "owner", refund_minor: 10_000, refund_status: "refunded", reserved_minor: 0 });
    // The ledger is told the round holds nothing now, in the room's order.
    expect(await counted(r)).toEqual([{ round_id: round, outstanding_minor: 0, seq: 2 }]);
    expect((await upkeep(r))[0]).toMatchObject({ owed_seq: null, ledger_seq: 2 });
    const page = await api(r.owner, "GET", at(r, "/ideas/rewards"));
    expect(page.body.round).toBe(null);
    expect(page.body.ended_rounds.map((x: any) => [x.id, x.refund_status])).toEqual([[round, "refunded"]]);
    // Nothing holds the room any more.
    const again = await api(r.owner, "GET", at(r));
    expect((await api(r.owner, "POST", at(r, "/delete"), { policy_version: again.body.policy_version, confirm_name: "Idea rounds" })).status).toBe(200);
  });

  it("asks a refund Stripe hasn't settled again on the alarm, and a refused one is failed for operators", async () => {
    const r = await room();
    const { round } = await funded(r);
    const refundKey = `podster:${round}:refund`;
    await fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id: refundKey, times: 1, kind: "status" }) });
    const closed = await api(r.owner, "POST", at(r, `/ideas/rounds/${round}/close`), { version: 2 });
    expect(closed.body).toMatchObject({ status: "closed", refund_status: "requested" });
    // Still counted while only requested, and still holding the room.
    expect((await counted(r))[0].outstanding_minor).toBe(10_000);
    await pass(r);
    expect((await roundRow(r, round)).refund_status).toBe("refunded");
    expect((await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => c.idempotencyKey === refundKey)).toHaveLength(2);

    const other = await room();
    const second = await funded(other);
    await fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id: `podster:${second.round}:refund`, times: 1, kind: "declined" }) });
    const refusedClose = await api(other.owner, "POST", at(other, `/ideas/rounds/${second.round}/close`), { version: 2 });
    expect(refusedClose.body).toMatchObject({ status: "closed", refund_status: "failed" });
    expect((await counted(other))[0].outstanding_minor).toBe(10_000);
    const read = await api(other.owner, "GET", at(other));
    expect(refused(await api(other.owner, "POST", at(other, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Idea rounds" }))).toEqual([409, "payments_open"]);
  });

  it("closes itself 30 days after funding", async () => {
    const r = await room();
    const { round } = await funded(r);
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_round SET closes_at = 1 WHERE id = ?", round));
    await pass(r);
    expect(await roundRow(r, round)).toMatchObject({ status: "closed", close_reason: "thirty_days" });
    // Its refund is due at once, not backed off as if the pass had failed.
    const [row] = await upkeep(r);
    expect(row.read_failures).toBe(0);
    expect(row.due_read_at).toBeLessThanOrEqual(Date.now());
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id FROM event WHERE type = 'idea_round.closed'").toArray().map((e: any) => e.actor_id));
    expect(events).toEqual(["podster"]);
  });

  it("expires a round whose Checkout expired unpaid, and holds a payment for another amount for operators", async () => {
    const r = await room();
    const opened = await open(r);
    const round = opened.body.round.id;
    await script("session", { id: (await roundRow(r, round)).checkout_session_id, status: "expired", payment_intent: null });
    await pass(r);
    expect(await roundRow(r, round)).toMatchObject({ status: "expired", failure_code: "checkout_expired", funded_minor: 0 });
    expect(await counted(r)).toEqual([{ round_id: round, outstanding_minor: 0, seq: 2 }]);
    // Expired holds nothing, and another round may open.
    expect((await open(r)).status).toBe(200);

    const other = await room();
    // Asked for the budget, charged another amount: held, counted as charged.
    const { round: held } = await funded(other, 12_000);
    expect(await roundRow(other, held)).toMatchObject({ status: "needs_review", failure_code: "payment_amount_mismatch", received_minor: 12_000, funded_minor: 0 });
    // Counted as Stripe charged it, over the budget (ruling 97), and the room is held for operators.
    expect(await counted(other)).toEqual([{ round_id: held, outstanding_minor: 12_000, seq: 2 }]);
    const read = await api(other.owner, "GET", at(other));
    expect(refused(await api(other.owner, "POST", at(other, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Idea rounds" }))).toEqual([409, "payments_open"]);
    expect((await api(other.owner, "GET", at(other, "/ideas/rewards"))).body.ended_rounds.map((x: any) => x.status)).toEqual(["needs_review"]);
  });

  it("settles a reserve whose round never committed back to 0", async () => {
    const r = await room();
    // A reserve whose open was cut off before its commit: its round ID written down, counted in the ledger, no round.
    const orphan = `ird_${crypto.randomUUID().replaceAll("-", "")}`;
    await inRoom(r.id, (sql) => sql.exec("INSERT INTO idea_round_upkeep (round_id, ledger, ledger_seq, created_at) VALUES (?, ?, 1, 1)", orphan, r.ledger));
    await principal(r.ledger).fetch("https://principal/internal/idea-ledger-reserve", { method: "POST", body: JSON.stringify({ round_id: orphan, workspace_id: r.id, budget_minor: 10_000, seq: 1 }) });
    const read = await api(r.owner, "GET", at(r));
    expect(refused(await api(r.owner, "POST", at(r, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Idea rounds" }))).toEqual([409, "payments_open"]);
    await alarmPass(stub(r.id));
    expect(await counted(r)).toEqual([{ round_id: orphan, outstanding_minor: 0, seq: 2 }]);
    expect(await upkeep(r)).toEqual([]);
  });

  it("schedules a committed round's read in the open's own transaction, and the alarm makes a Checkout the request never made", async () => {
    const r = await room();
    // The open's create is held at Stripe (any round's key in this room, once: other files open rounds at the same time):
    // the round is committed and its read already scheduled while the request waits.
    const scripted = await fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id: "podster:ird_*", within: r.id, times: 1, kind: "hold" }) });
    expect(scripted.status).toBe(200);
    const opening = open(r);
    // Wait for the create to reach Stripe, so the commit has run.
    await vi.waitFor(async () => {
      const [made] = await upkeep(r);
      const asked = await stripeCalls(`path=${encodeURIComponent("/v1/checkout/sessions")}`);
      expect(asked.some((c) => c.idempotencyKey === `podster:${made?.round_id}:checkout`)).toBe(true);
    }, { timeout: 15_000, interval: 25 });
    const [row] = await upkeep(r);
    expect(row.due_read_at, "scheduled by the commit, before Stripe answered").toBeGreaterThan(0);
    const round = row.round_id as string;
    expect(await roundRow(r, round)).toMatchObject({ status: "checkout_open", checkout_session_id: null });
    // As if the request never came back: the alarm asks Stripe again under the same key and keeps the session.
    await pass(r);
    const session = (await roundRow(r, round)).checkout_session_id;
    expect(session).toMatch(/^cs_/);
    await fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id: `podster:${round}:checkout`, all: true }) });
    // The request's own answer names the same session, so its URL is handed out.
    expect((await opening).status).toBe(200);
    await script("session", { id: session, status: "expired", payment_intent: null });
    await pass(r);
    expect(await roundRow(r, round)).toMatchObject({ status: "expired", failure_code: "checkout_expired" });
  });

  it("never resends a refund past the time Stripe keeps its key: an unknown outcome goes to operators as failed", async () => {
    const r = await room();
    const { round } = await funded(r);
    const refundKey = `podster:${round}:refund`;
    await fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id: refundKey, times: 1, kind: "status" }) });
    const closed = await api(r.owner, "POST", at(r, `/ideas/rounds/${round}/close`), { version: 2 });
    expect(closed.body).toMatchObject({ refund_status: "requested" });
    expect((await upkeep(r))[0].refund_first_called_at).toBeGreaterThan(0);
    // 23 hours on, the outcome still unknown: not sent again.
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_round_upkeep SET refund_first_called_at = 1"));
    await pass(r);
    expect((await roundRow(r, round)).refund_status).toBe("failed");
    expect((await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => c.idempotencyKey === refundKey)).toHaveLength(1);
    // Still counted, and the room still held.
    expect((await counted(r))[0].outstanding_minor).toBe(10_000);
  });

  it("backs a pass that errors off instead of running it again at once", async () => {
    const r = await room();
    const { round } = await funded(r);
    // The 30-day close errors inside its transaction (a table it writes is gone), so nothing moves.
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE idea_round SET closes_at = 1 WHERE id = ?", round);
      sql.exec("ALTER TABLE idea_reward RENAME TO idea_reward_gone");
    });
    const started = Date.now();
    await pass(r);
    const [row] = await upkeep(r);
    expect((await roundRow(r, round)).status).toBe("funded");
    expect(row.read_failures).toBe(1);
    expect(row.due_read_at).toBeGreaterThanOrEqual(started + 5 * 60 * 1000 - 1000);
    await inRoom(r.id, (sql) => sql.exec("ALTER TABLE idea_reward_gone RENAME TO idea_reward"));
  });
});

describe("Stripe nudges for a round's own objects (slice R6, item 3)", () => {
  /** Puts the round's next read an hour off, as the room's own schedule would after a read. */
  const later = (r: Room) => inRoom(r.id, (sql) => sql.exec("UPDATE idea_round_upkeep SET due_read_at = ?, read_failures = 0 WHERE due_read_at IS NOT NULL", Date.now() + 60 * 60 * 1000));
  const due = async (r: Room) => (await upkeep(r))[0].due_read_at as number | null;

  it("routes a nudge for the round's Checkout to its room, which reads Stripe and funds it; the payment, charge and refund route too", async () => {
    const r = await room();
    const opened = await open(r);
    const round = opened.body.round.id as string;
    const session = (await roundRow(r, round)).checkout_session_id as string;
    // Indexed by the room before it kept the session: the round's ID in the index's task column, under its own kind.
    expect(await indexed(session)).toEqual({ kind: "idea_round", workspace_id: r.id, task_id: round, person_id: null });
    const intent = `pi_IrNudge${unique()}`;
    const charge = `ch_IrNudge${unique()}`;
    await script("intent", { id: intent, status: "succeeded", amount: 10_000, amount_received: 10_000, currency: "usd", latest_charge: charge });
    await script("session", { id: session, status: "complete", payment_intent: intent });
    await later(r);
    // The alarm alone, without the nudge, reads nothing yet.
    await alarmPass(stub(r.id));
    expect((await roundRow(r, round)).status).toBe("checkout_open");
    const before = Date.now();
    await nudge(session, "checkout.session.completed");
    const marked = await due(r);
    expect(marked).toBeGreaterThanOrEqual(before - 1);
    expect(marked).toBeLessThanOrEqual(Date.now());
    await alarmPass(stub(r.id));
    expect(await roundRow(r, round)).toMatchObject({ status: "funded", funded_minor: 10_000, payment_intent_id: intent, charge_id: charge });
    expect(await indexed(intent)).toEqual({ kind: "idea_round", workspace_id: r.id, task_id: round, person_id: null });
    expect(await indexed(charge)).toEqual({ kind: "idea_round", workspace_id: r.id, task_id: round, person_id: null });
    // A funded round reads nothing from Stripe until its close: a nudge for its payment leaves it alone.
    const scheduled = await due(r);
    await nudge(intent, "payment_intent.succeeded");
    expect(await due(r)).toBe(scheduled);

    // Closed with its refund's outcome unknown: a nudge for the round's charge has the refund read now.
    const refundKey = `podster:${round}:refund`;
    await fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id: refundKey, times: 1, kind: "status" }) });
    const closed = await api(r.owner, "POST", at(r, `/ideas/rounds/${round}/close`), { version: 2 });
    expect(closed.body).toMatchObject({ status: "closed", refund_status: "requested" });
    await later(r);
    await nudge(charge, "charge.refunded");
    expect(await due(r)).toBeLessThanOrEqual(Date.now());
    await alarmPass(stub(r.id));
    const refunded = await roundRow(r, round);
    expect(refunded.refund_status).toBe("refunded");
    expect(await indexed(refunded.refund_id)).toEqual({ kind: "idea_round", workspace_id: r.id, task_id: round, person_id: null });
    expect(await counted(r)).toEqual([{ round_id: round, outstanding_minor: 0, seq: 2 }]);
  });

  it("does nothing twice for a delivery that comes again", async () => {
    const r = await room();
    const opened = await open(r);
    const round = opened.body.round.id as string;
    const session = (await roundRow(r, round)).checkout_session_id as string;
    const intent = `pi_IrTwice${unique()}`;
    await script("intent", { id: intent, status: "succeeded", amount: 10_000, amount_received: 10_000, currency: "usd", latest_charge: `ch_IrTwice${unique()}` });
    await script("session", { id: session, status: "complete", payment_intent: intent });
    await later(r);
    const event = `evt_IrTwice${unique()}`;
    await nudge(session, "checkout.session.completed", event);
    const first = await due(r);
    // The same delivery again before the read: the round stays due. An already-due time moves by a millisecond at least
    // (slice R7, as a task's payment's does), so a read under way when it lands doesn't settle the round, but never past now.
    await nudge(session, "checkout.session.completed", event);
    const second = await due(r);
    expect(second).toBeGreaterThan(first);
    expect(second).toBeLessThanOrEqual(Date.now() + 1);
    await alarmPass(stub(r.id));
    expect((await roundRow(r, round)).status).toBe("funded");
    const after = { row: await roundRow(r, round), upkeep: await upkeep(r), ledger: await counted(r) };
    // And again once it's funded: nothing moves, no second event, the ledger untouched.
    await nudge(session, "checkout.session.completed", event);
    await alarmPass(stub(r.id));
    expect({ row: await roundRow(r, round), upkeep: await upkeep(r), ledger: await counted(r) }).toEqual(after);
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT type FROM event WHERE type LIKE 'idea_round.%' ORDER BY seq").toArray().map((e: any) => e.type));
    expect(events).toEqual(["idea_round.opened", "idea_round.funded"]);
  });

  it("leaves rounds alone for an object that isn't the round's own, another room's, or indexed under another kind", async () => {
    const a = await room();
    const b = await room();
    const roundA = (await open(a)).body.round.id as string;
    const roundB = (await open(b)).body.round.id as string;
    const sessionA = (await roundRow(a, roundA)).checkout_session_id as string;
    await later(a);
    await later(b);
    const [dueA, dueB] = [await due(a), await due(b)];
    // An object never indexed is dropped.
    await nudge(`cs_test_IrNobody${unique()}`, "checkout.session.completed");
    // A row naming the room and its round, for an object the round doesn't hold: the room checks and drops it.
    const stray = `cs_test_IrStray${unique()}`;
    await BINDINGS.DB.prepare("INSERT INTO stripe_object_index (object_id, kind, workspace_id, task_id, created_at) VALUES (?, 'idea_round', ?, ?, 1)").bind(stray, a.id, roundA).run();
    await nudge(stray, "checkout.session.completed");
    // A's own session, indexed to another room's round: that room holds no such object.
    await BINDINGS.DB.prepare("UPDATE stripe_object_index SET workspace_id = ?, task_id = ? WHERE object_id = ?").bind(b.id, roundB, sessionA).run();
    await nudge(sessionA, "checkout.session.completed");
    // And under a task's kind, naming A's round as if it were a task: a task's record is looked for, and none is there.
    await BINDINGS.DB.prepare("UPDATE stripe_object_index SET kind = 'checkout_session', workspace_id = ?, task_id = ? WHERE object_id = ?").bind(a.id, roundA, sessionA).run();
    await nudge(sessionA, "checkout.session.completed");
    // An event type no room acts on.
    await BINDINGS.DB.prepare("UPDATE stripe_object_index SET kind = 'idea_round' WHERE object_id = ?").bind(sessionA).run();
    await nudge(sessionA, "customer.created");
    expect([await due(a), await due(b)]).toEqual([dueA, dueB]);
    expect([(await roundRow(a, roundA)).status, (await roundRow(b, roundB)).status]).toEqual(["checkout_open", "checkout_open"]);
  });

  it("settles nothing from a read a nudge landed during: the round stays due, and the next pass settles it once", async () => {
    const fault = (id: string) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, times: 1, kind: "hold" }) });
    const release = (id: string) => fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id, all: true }) });
    const events = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT type FROM event WHERE type LIKE 'idea_round.%' ORDER BY seq").toArray().map((e: any) => e.type));
    const WAIT = { timeout: 15_000, interval: 25 };

    // Funding: the pass's read of the PaymentIntent is held, having found it succeeded; Stripe nudges meanwhile.
    const r = await room();
    const round = (await open(r)).body.round.id as string;
    const session = (await roundRow(r, round)).checkout_session_id as string;
    const intent = `pi_IrMidRead${unique()}`;
    await script("intent", { id: intent, status: "succeeded", amount: 10_000, amount_received: 10_000, currency: "usd", latest_charge: `ch_IrMidRead${unique()}` });
    await script("session", { id: session, status: "complete", payment_intent: intent });
    await fault(intent);
    const intentReads = async () => (await stripeCalls(`id=${intent}`)).filter((c) => c.path === `/v1/payment_intents/${intent}`).length;
    const reading = pass(r);
    await vi.waitFor(async () => expect(await intentReads()).toBe(1), WAIT);
    await nudge(session, "checkout.session.completed");
    const nudged = await due(r);
    expect(nudged).toBeGreaterThan(0);
    await release(intent);
    await reading;
    // Nothing written from that read: still waiting, nothing learned or counted, still due as the nudge left it.
    expect(await roundRow(r, round)).toMatchObject({ status: "checkout_open", funded_minor: 0, payment_intent_id: null, charge_id: null });
    expect((await upkeep(r))[0]).toMatchObject({ due_read_at: nudged, read_failures: 0 });
    expect(await events(r)).toEqual(["idea_round.opened"]);
    // The next pass reads again and funds it, once.
    await alarmPass(stub(r.id));
    expect(await roundRow(r, round)).toMatchObject({ status: "funded", funded_minor: 10_000, payment_intent_id: intent });
    expect(await intentReads()).toBe(2);
    await alarmPass(stub(r.id));
    expect(await events(r)).toEqual(["idea_round.opened", "idea_round.funded"]);

    // A refund: its outcome unknown at the close, the pass's replay of the create is held while Stripe nudges.
    const s = await room();
    const f = await funded(s);
    const refundKey = `podster:${f.round}:refund`;
    await fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id: refundKey, times: 1, kind: "status" }) });
    const closed = await api(s.owner, "POST", at(s, `/ideas/rounds/${f.round}/close`), { version: 2 });
    expect(closed.body).toMatchObject({ status: "closed", refund_status: "requested" });
    const settledBefore = await counted(s);
    await fault(refundKey);
    const refundCalls = async () => (await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => c.idempotencyKey === refundKey).length;
    const refunding = pass(s);
    await vi.waitFor(async () => expect(await refundCalls()).toBe(2), WAIT);
    await nudge(f.intent, "payment_intent.succeeded");
    const nudgedRefund = await due(s);
    await release(refundKey);
    await refunding;
    // The refund Stripe made is kept, so it's never asked for again, but no outcome is settled from that answer.
    const kept = await roundRow(s, f.round);
    expect(kept.refund_status).toBe("requested");
    expect(kept.refund_id).toMatch(/^re_/);
    expect((await upkeep(s))[0].due_read_at).toBe(nudgedRefund);
    expect(await counted(s)).toEqual(settledBefore);
    await alarmPass(stub(s.id));
    expect((await roundRow(s, f.round)).refund_status).toBe("refunded");
    expect(await refundCalls()).toBe(2);
    expect(await counted(s)).toEqual([{ round_id: f.round, outstanding_minor: 0, seq: 2 }]);
  });

  it("settles nothing from a backing-off round's retry read a nudge landed during, and settles it once on the next pass", async () => {
    const r = await room();
    const round = (await open(r)).body.round.id as string;
    const session = (await roundRow(r, round)).checkout_session_id as string;
    const intent = `pi_IrBackOff${unique()}`;
    await script("intent", { id: intent, status: "succeeded", amount: 10_000, amount_received: 10_000, currency: "usd", latest_charge: `ch_IrBackOff${unique()}` });
    await script("session", { id: session, status: "complete", payment_intent: intent });
    // Backing off after three failed reads, its retry now due.
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_round_upkeep SET due_read_at = 0, read_failures = 3"));
    await fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id: intent, times: 1, kind: "hold" }) });
    const intentReads = async () => (await stripeCalls(`id=${intent}`)).filter((c) => c.path === `/v1/payment_intents/${intent}`).length;
    const reading = alarmPass(stub(r.id));
    await vi.waitFor(async () => expect(await intentReads()).toBe(1), { timeout: 15_000, interval: 25 });
    await nudge(session, "checkout.session.completed");
    const nudged = await due(r);
    expect(nudged).toBeGreaterThan(0);
    await fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id: intent, all: true }) });
    await reading;
    expect(await roundRow(r, round)).toMatchObject({ status: "checkout_open", funded_minor: 0, payment_intent_id: null });
    expect((await upkeep(r))[0].due_read_at).toBe(nudged);
    await alarmPass(stub(r.id));
    expect(await roundRow(r, round)).toMatchObject({ status: "funded", funded_minor: 10_000 });
    expect((await upkeep(r))[0].read_failures).toBe(0);
    const events = await inRoom(r.id, (sql) => sql.exec("SELECT type FROM event WHERE type LIKE 'idea_round.%' ORDER BY seq").toArray().map((e: any) => e.type));
    expect(events).toEqual(["idea_round.opened", "idea_round.funded"]);
  });

  it("keeps a round backing off after failed reads on its back-off", async () => {
    const r = await room();
    const round = (await open(r)).body.round.id as string;
    const session = (await roundRow(r, round)).checkout_session_id as string;
    const backOff = Date.now() + 5 * 60 * 1000;
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_round_upkeep SET due_read_at = ?, read_failures = 3", backOff));
    await nudge(session, "checkout.session.completed");
    expect(await due(r)).toBe(backOff);
  });
});


describe("closed bodies (architect 2026-12-13)", () => {
  it("opening and closing a round, and the operators' reward and round actions, refuse an unnamed field only to someone who may act", async () => {
    const r = await room();
    const extra = { bogus: true };
    const body = { base_minor: 1_000, budget_minor: 10_000, currency: "usd" };
    // The admin may not open one: the same answer, extra field or not.
    for (const sent of [body, { ...body, ...extra }]) expect(refused(await api(r.admin, "POST", at(r, "/ideas/rounds"), sent))).toEqual([403, "not_allowed"]);
    // The owner's extra field is refused before the ledger or Stripe: no round, no upkeep, no reserve.
    expect(refused(await open(r, { ...body, ...extra }))).toEqual([400, "invalid_argument"]);
    expect(await upkeep(r)).toEqual([]);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM idea_round").one().n)).toBe(0);
    expect(await inPrincipal(r.ledger, (sql) => sql.exec("SELECT name FROM sqlite_master WHERE name = 'idea_reward_ledger'").toArray().length === 0 ? 0 : sql.exec("SELECT count(*) AS n FROM idea_reward_ledger").one().n)).toBe(0);

    // Closing: the admin is refused either way; the owner's extra field is refused, and no refund is asked for.
    const { round } = await funded(r);
    const close = at(r, `/ideas/rounds/${round}/close`);
    for (const sent of [{ version: 2 }, { version: 2, ...extra }]) expect(refused(await api(r.admin, "POST", close, sent))).toEqual([403, "not_allowed"]);
    expect(refused(await api(r.owner, "POST", close, { version: 2, ...extra }))).toEqual([400, "invalid_argument"]);
    expect((await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => c.idempotencyKey === `podster:${round}:refund`)).toEqual([]);
    expect((await roundRow(r, round)).version).toBe(2);

    // An operator's confirm or refund: anyone else is answered as a route that doesn't exist, extra field or not, and an
    // operator's extra field is refused before the room is asked.
    const reward = `irw_${"0".repeat(32)}`;
    for (const path of [`/v1/operator/idea-rewards/${reward}/confirm`, `/v1/operator/idea-rewards/${reward}/refund`, `/v1/operator/idea-rounds/${round}/refund`]) {
      for (const sent of [{ version: 2 }, { version: 2, ...extra }]) expect(refused(await api(r.owner, "POST", path, sent)), path).toEqual([404, "not_found"]);
      expect(refused(await api({ id: OP, org: "org_ir_ops" }, "POST", path, { version: 2, ...extra })), path).toEqual([400, "invalid_argument"]);
    }
    expect((await roundRow(r, round)).version).toBe(2);
    expect((await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => c.idempotencyKey === `podster:${round}:refund`)).toEqual([]);
  });
});
