import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Operators' handling of idea rewards (issue 919 phase 2, slice R7; IDEAS.md sections 7.5 and 11.10; the owner's Q4 and
// Q6; rulings 92 and 97). This file's pool has `IDEA_REWARDS` and `PAID_TASKS` on with a made-up test key, and Stripe is
// test/fake-stripe.ts. Its rooms keep the pilot's own ledger, as operator-payments.spec.ts's do, since the queue asks the
// rooms that ledger names, and each round is the smallest the Q6 figures allow. It holds: people only, operators only;
// the queue, which writes the routing index its commands use; a confirm that reads the payee's readiness again and
// transfers once, from the round's own charge; a refused, an unknown and a given-up attempt; the 60-day review and a
// reward's refund to the funder; a round's refund and its retry under a key of its own; a charge held after a Stripe
// nudge about a dispute or a Dashboard refund; a held refund re-indexed on its next read; and "Paid out" (section 11.11):
// a transferred reward searched for in the payee's payouts, by paid tasks' own search, until a paid one makes it final. The
// rules themselves are crates/core/tests/idea_rewards.rs.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OP: Who = { id: "per_operator_one", org: "org_irp_ops" };
const OP_TWO: Who = { id: "per_operator_two", org: "org_irp_ops" };
const AGENT: Who = { id: "agt_irp_member", org: "org_irp_agents", kind: "agent" };
const READY = { country: "US", transfers: "active", currently_due: [], past_due: [], disabled_reason: null };
const LEDGER = "paid_tasks_ledger";
const HOUR = 60 * 60 * 1000;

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
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `irp-key-${unique()}`;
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
const script = (what: "session" | "intent" | "account" | "charge" | "dispute" | "refund" | "fault", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

/** Sends what the gateway would for a verified Stripe event: its ID, type and object, and nothing else. */
async function nudge(object: string, type: string, account: string | null = null) {
  const event = { event_id: `evt_${unique()}`, event_type: type, object_id: object, account_id: account };
  const text = JSON.stringify(event);
  const now = Math.floor(Date.now() / 1000);
  const signed = await new SignJWT({ kind: "provider_delivery", provider: "stripe", delivery: event.event_id, body_sha256: await sha256(text) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api").setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
  const res = await SELF.fetch("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "x-podster-assertion": signed, "content-type": "application/json" }, body: text });
  expect(res.status).toBe(202);
}
const indexed = async (object: string) => (await BINDINGS.DB.prepare("SELECT kind, workspace_id, task_id FROM stripe_object_index WHERE object_id = ?").bind(object).first()) as any;

const madeRooms: string[] = [];
const touched: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
  for (const id of touched.splice(0)) await alarmQuiet(principal(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_irp_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

type Room = { id: string; owner: Who; coordinator: Who; round: string; intent: string; charge: string };
const at = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;

/** A private room with Ideas on, on the pilot's own ledger, whose owner an operator approved as a payer, with a person
 * Coordinator who triages, and a funded round of 25 USD with a base reward of 10 USD. */
async function room(): Promise<Room> {
  const n = unique();
  const org = `org_irp_${n}`;
  const owner: Who = { id: `per_IrpOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Reward payouts" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  expect((await api(OP, "POST", `/v1/operator/people/${owner.id}/payer`, { approved: true, reason: "pilot_invite" })).status).toBe(200);
  const coordinator: Who = { id: `per_IrpCoord${n}`, org };
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", coordinator.id, org, owner.id);
    sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'coordinate', 'all', 'all', 'when_named', ?, 1)", coordinator.id, owner.id);
  });
  const policy = (await api(owner, "GET", `/v1/workspaces/${id}`)).body.policy_version;
  expect((await api(owner, "PUT", `/v1/workspaces/${id}/ideas/settings`, { policy_version: policy, enabled: true, monthly_limit: 20 })).status).toBe(200);
  const opened = await api(owner, "POST", `/v1/workspaces/${id}/ideas/rounds`, { base_minor: 1_000, budget_minor: 2_500, currency: "usd" });
  expect(opened.status, opened.text).toBe(200);
  const round = opened.body.round.id as string;
  const session = (await roundRow({ id } as Room, round)).checkout_session_id as string;
  const intent = `pi_IrpFake${unique()}`;
  const charge = `ch_IrpFake${unique()}`;
  await script("intent", { id: intent, status: "succeeded", amount: 2_500, amount_received: 2_500, currency: "usd", latest_charge: charge });
  await script("session", { id: session, status: "complete", payment_intent: intent });
  await pass({ id } as Room);
  expect((await roundRow({ id } as Room, round)).status).toBe("funded");
  return { id, owner, coordinator, round, intent, charge };
}

const roundRow = (r: Room, id: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM idea_round WHERE id = ?", id).one() })) as Promise<any>;
const rewardRow = (r: Room, id: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM idea_reward WHERE id = ?", id).one() })) as Promise<any>;
const counted = (round: string) => inPrincipal(LEDGER, (sql) => sql.exec("SELECT outstanding_minor FROM idea_reward_ledger WHERE round_id = ?", round).one().outstanding_minor as number);
/** Makes the room's round work and reward refunds due now, then runs one alarm pass. */
async function pass(r: Room) {
  await inRoom(r.id, (sql) => {
    sql.exec("UPDATE idea_round_upkeep SET due_read_at = 0 WHERE due_read_at IS NOT NULL");
    sql.exec("UPDATE idea_reward_refund SET due_read_at = 0 WHERE due_read_at IS NOT NULL");
  });
  await alarmPass(stub(r.id));
}

/** A person in the room who sends ideas, approved for payouts and Stripe-ready unless `ready` is false. */
async function sender(r: Room, opts: { ready?: boolean; id?: string } = {}): Promise<{ who: Who; account: string }> {
  const who: Who = { id: opts.id ?? `per_IrpSender${unique()}`, org: r.owner.org };
  touched.push(who.id);
  expect((await api(OP, "POST", `/v1/operator/people/${who.id}/payouts`, { approved: true, reason: "pilot_invite" })).status).toBe(200);
  expect((await api(who, "POST", "/v1/me/payouts/onboarding")).status).toBe(200);
  const account = await inPrincipal(who.id, (sql) => sql.exec("SELECT stripe_account_id FROM payout_account").one().stripe_account_id as string);
  if (opts.ready !== false) {
    await script("account", { id: account, ...READY });
    expect((await api(who, "GET", "/v1/me/payouts")).body.readiness).toBe("ready");
  }
  await inRoom(r.id, (sql) => sql.exec("INSERT OR IGNORE INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", who.id, who.org, r.owner.id));
  return { who, account };
}

/** An idea `who` sends while the round covers it, accepted by the owner: its promised reward, as the owner sees it. */
async function promised(r: Room, who: Who, reward_minor?: number) {
  const idea = (await api(who, "POST", at(r, "/ideas"), { title: `Idea ${unique()}`, description: "Make the order list filter by status." })).body;
  expect(idea.reward?.state, JSON.stringify(idea)).toBe("set_aside");
  const accepted = await api(r.owner, "POST", at(r, `/ideas/${idea.id}/accept`), { version: idea.version, title: "Filter orders", instructions: "Add a status filter.", ...(reward_minor ? { reward_minor } : {}) });
  expect(accepted.status, accepted.text).toBe(200);
  return { idea: idea.id as string, reward: accepted.body.reward.reward };
}

const queue = (who: Who = OP, cursor?: string) => api(who, "GET", `/v1/operator/idea-rewards${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`);
/** Reads the queue, which writes the routing index its commands use, and answers this reward's or round's item. */
async function listed(id: string) {
  const read = await queue();
  expect(read.status, read.text).toBe(200);
  return read.body.rewards.find((x: any) => x.reward.id === id) ?? read.body.rounds.find((x: any) => x.round.id === id);
}
const confirm = (reward: string, version: number, who: Who = OP, idempotencyKey?: string) => api(who, "POST", `/v1/operator/idea-rewards/${reward}/confirm`, { version }, idempotencyKey);
const transfers = async (reward: string) => (await stripeCalls(`path=${encodeURIComponent("/v1/transfers")}`)).filter((c) => (c.idempotencyKey ?? "").startsWith(`podster:${reward}:`));

describe("operators' idea-reward routes", () => {
  it("are people's and operators' only, and route only what the queue listed", async () => {
    const r = await room();
    const { who } = await sender(r);
    const { reward } = await promised(r, who);
    for (const call of [() => queue(AGENT), () => confirm(reward.id, 1, AGENT), () => api(AGENT, "POST", `/v1/operator/idea-rewards/${reward.id}/refund`, { version: 1 }), () => api(AGENT, "POST", `/v1/operator/idea-rounds/${r.round}/refund`, { version: 1 })]) {
      expect(refused(await call())).toEqual([403, "person_only"]);
    }
    for (const person of [r.owner, r.coordinator, who]) {
      expect(refused(await queue(person)), person.id).toEqual([404, "not_found"]);
      expect(refused(await confirm(reward.id, reward.version, person)), person.id).toEqual([404, "not_found"]);
    }
    // A reward the queue never listed has no route yet.
    expect(await indexed(reward.id)).toBeNull();
    expect(refused(await confirm(reward.id, reward.version))).toEqual([404, "not_found"]);
    for (const bad of ["x", `1.pay_${"ab".repeat(16)}`, "-1.irw_x"]) expect(refused(await queue(OP, bad)), bad).toEqual([400, "invalid_argument"]);
    expect(refused(await confirm(`irw_${"0".repeat(32)}`, 1))).toEqual([404, "not_found"]);
    expect(refused(await confirm("irw_nothex", 1))).toEqual([404, "not_found"]);
    // Listed, it's indexed under its room and round, and an operator sees it whole with the Stripe IDs to find it.
    const item = await listed(reward.id);
    expect(item).toMatchObject({ workspace_id: r.id, reward: { id: reward.id, status: "committed", version: reward.version, round_id: r.round }, stripe: { payment_intent_id: r.intent, charge_id: r.charge, transfer_id: null, refund_id: null } });
    expect(await indexed(reward.id)).toEqual({ kind: "idea_reward", workspace_id: r.id, task_id: r.round });
    expect(refused(await confirm(reward.id, reward.version + 1))).toEqual([409, "version_conflict"]);
    expect(refused(await api(OP, "POST", `/v1/operator/idea-rewards/${reward.id}/confirm`, { version: reward.version, extra: 1 }))).toEqual([400, "invalid_argument"]);
  });

  it("transfers once, from the round's own charge, to the payee read ready inside the confirm", async () => {
    const r = await room();
    const { who, account } = await sender(r);
    const { idea, reward } = await promised(r, who, 1_500);
    await listed(reward.id);
    const key = `irp-confirm-${unique()}`;
    const done = await confirm(reward.id, reward.version, OP, key);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toMatchObject({ id: reward.id, status: "transferred", final_minor: 1_500 });
    const made = await transfers(reward.id);
    expect(made).toHaveLength(1);
    expect(made[0].idempotencyKey).toBe(`podster:${reward.id}:transfer_1`);
    const asked = new URLSearchParams(made[0].body);
    expect(Object.fromEntries(asked)).toEqual({ amount: "1500", currency: "usd", destination: account, source_transaction: r.charge, transfer_group: r.round });
    // The same key answers what it committed, and nothing is sent again; another confirm is locked.
    const again = await confirm(reward.id, reward.version, OP, key);
    expect([again.status, again.body.status]).toEqual([200, "transferred"]);
    expect(await transfers(reward.id)).toHaveLength(1);
    expect(refused(await confirm(reward.id, done.body.version))).toEqual([409, "payment_locked"]);
    // The pilot's ledger counts what's left of the round's charge.
    await alarmPass(stub(r.id));
    expect(await counted(r.round)).toBe(1_000);
    // A Coordinator still sees only `transferred`, never the payout's detail (ruling 92).
    const seen = (await api(r.coordinator, "GET", at(r, `/ideas/${idea}`))).body.reward.reward;
    expect(seen).toMatchObject({ status: "transferred", version: null, release_confirmed_at: null, payout_status: null });
    // History carries ID-only reward events, subject the payee, shown to the owner but not the Coordinator.
    const types = (await inRoom(r.id, (sql) => sql.exec("SELECT type, subject_id FROM event WHERE type LIKE 'idea_reward.%' ORDER BY created_at").toArray().map((x: any) => ({ ...x })))) as any[];
    expect(types).toEqual([{ type: "idea_reward.release_confirmed", subject_id: who.id }, { type: "idea_reward.transferred", subject_id: who.id }]);
  });

  it("reads readiness again inside the confirm: a payee no longer ready waits, and is paid once ready", async () => {
    const r = await room();
    const { who, account } = await sender(r);
    const { reward } = await promised(r, who);
    expect(reward.status).toBe("committed");
    await listed(reward.id);
    // Ready at acceptance, not now: the confirm's own read decides, and nothing is sent.
    await script("account", { id: account, transfers: "inactive" });
    const waiting = await confirm(reward.id, reward.version);
    expect(waiting.status, waiting.text).toBe(200);
    expect(waiting.body).toMatchObject({ status: "awaiting_payee" });
    expect(waiting.body.payee_ready_by - (await rewardRow(r, reward.id)).committed_at).toBe(60 * 24 * HOUR);
    expect(await transfers(reward.id)).toHaveLength(0);
    // Once ready, a confirm from `awaiting_payee` transfers.
    await script("account", { id: account, ...READY });
    const paid = await confirm(reward.id, waiting.body.version);
    expect([paid.status, paid.body.status]).toEqual([200, "transferred"]);
  });

  it("refuses a charge that hasn't succeeded, an operator who is the payee, and an attempt Stripe refused or lost goes on under the right key", async () => {
    const r = await room();
    const { who: payeeOperator } = await sender(r, { id: OP_TWO.id });
    const own = (await promised(r, payeeOperator)).reward;
    const { who } = await sender(r);
    const { reward } = await promised(r, who);
    await listed(reward.id);
    await listed(own.id);
    expect(refused(await confirm(own.id, own.version, OP_TWO))).toEqual([403, "self_review"]);
    // The PaymentIntent no longer reads succeeded: nothing moves.
    await script("intent", { id: r.intent, status: "requires_payment_method" });
    expect(refused(await confirm(reward.id, reward.version))).toEqual([409, "payment_not_funded"]);
    expect((await rewardRow(r, reward.id)).status).toBe("committed");
    await script("intent", { id: r.intent, status: "succeeded" });
    // Refused: transfer_failed, and the retry is attempt 2.
    await script("fault", { id: `podster:${reward.id}:transfer_1`, times: 1, kind: "declined" });
    const failed = await confirm(reward.id, reward.version);
    expect([failed.status, failed.body.status]).toEqual([200, "transfer_failed"]);
    // Attempt 2's answer is lost: unknown, and confirming again repeats attempt 2's key.
    await script("fault", { id: `podster:${reward.id}:transfer_2`, times: 1, kind: "lost" });
    expect(refused(await confirm(reward.id, failed.body.version))).toEqual([502, "provider_unavailable"]);
    const row = await rewardRow(r, reward.id);
    expect(row.status).toBe("release_confirmed");
    const repeated = await confirm(reward.id, row.version);
    expect([repeated.status, repeated.body.status]).toEqual([200, "transferred"]);
    expect((await transfers(reward.id)).map((c) => c.idempotencyKey)).toEqual([`podster:${reward.id}:transfer_1`, `podster:${reward.id}:transfer_2`, `podster:${reward.id}:transfer_2`]);
  });

  it("sends an unknown attempt to review past 23 hours instead of sending it again", async () => {
    const r = await room();
    const { who } = await sender(r);
    const { reward } = await promised(r, who);
    await listed(reward.id);
    await script("fault", { id: `podster:${reward.id}:transfer_1`, times: 1, kind: "status" });
    expect(refused(await confirm(reward.id, reward.version))).toEqual([502, "provider_unavailable"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_reward_transfer SET first_called_at = first_called_at - ? WHERE reward_id = ?", 23 * HOUR, reward.id));
    const row = await rewardRow(r, reward.id);
    const review = await confirm(reward.id, row.version);
    expect(review.body).toMatchObject({ status: "needs_review", review_reason: "transfer_outcome_unknown" });
    expect(await transfers(reward.id)).toHaveLength(1);
  });

  it("reviews a payee not ready after 60 days, and refunds that reward to the funder once, read back from Stripe", async () => {
    const r = await room();
    const { who } = await sender(r, { ready: false });
    const { idea, reward } = await promised(r, who);
    expect(reward.status).toBe("awaiting_payee");
    // A reward still waiting isn't refunded.
    await listed(reward.id);
    expect(refused(await api(OP, "POST", `/v1/operator/idea-rewards/${reward.id}/refund`, { version: reward.version }))).toEqual([409, "payment_locked"]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_reward SET payee_ready_by = 1 WHERE id = ?", reward.id));
    await pass(r);
    const reviewed = await rewardRow(r, reward.id);
    expect([reviewed.status, reviewed.review_reason]).toEqual(["needs_review", "payee_not_ready_sixty_days"]);
    // A refund made in Stripe's Dashboard first: Podster won't refund the funder twice.
    await script("charge", { id: r.charge, amount_refunded: 1_000 });
    expect(refused(await api(OP, "POST", `/v1/operator/idea-rewards/${reward.id}/refund`, { version: reviewed.version }))).toEqual([409, "payment_locked"]);
    expect((await listed(r.round))?.hold).toBe("refunded_outside_podster");
    await script("charge", { id: r.charge, amount_refunded: 0 });
    const refund = await api(OP, "POST", `/v1/operator/idea-rewards/${reward.id}/refund`, { version: reviewed.version });
    expect(refund.status, refund.text).toBe(200);
    expect(refund.body).toMatchObject({ status: "refunded", refund_status: "refunded" });
    const asked = (await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => c.idempotencyKey === `podster:${reward.id}:refund`);
    expect(asked).toHaveLength(1);
    expect(Object.fromEntries(new URLSearchParams(asked[0].body))).toEqual({ payment_intent: r.intent, amount: "1000" });
    await alarmPass(stub(r.id));
    expect(await counted(r.round)).toBe(1_500);
    // The Coordinator sees `ended`, never why (ruling 97).
    expect((await api(r.coordinator, "GET", at(r, `/ideas/${idea}`))).body.reward.reward).toMatchObject({ status: "ended", review_reason: null, refund_status: null });
  });

  it("settles no reward refund outcome from a read a nudge landed during: it stays due, and the next pass settles it once", async () => {
    const r = await room();
    const { who } = await sender(r, { ready: false });
    const { reward } = await promised(r, who);
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_reward SET payee_ready_by = 1 WHERE id = ?", reward.id));
    await pass(r);
    const reviewed = await rewardRow(r, reward.id);
    expect(reviewed.status).toBe("needs_review");
    // The fake names a refund after its key, so the refund this reward's create makes is scripted still pending.
    const key = `podster:${reward.id}:refund`;
    const refundId = `re_Fake${[...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)))].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    await script("refund", { id: refundId, status: "pending" });
    await listed(reward.id);
    const asked = await api(OP, "POST", `/v1/operator/idea-rewards/${reward.id}/refund`, { version: reviewed.version });
    expect(asked.status, asked.text).toBe(200);
    expect(asked.body).toMatchObject({ status: "refunded", refund_status: "requested" });
    expect((await rewardRow(r, reward.id)).refund_id).toBe(refundId);
    const before = await counted(r.round);
    const due = async () => (await inRoom(r.id, (sql) => sql.exec("SELECT due_read_at FROM idea_reward_refund WHERE reward_id = ?", reward.id).one().due_read_at)) as number | null;
    const refundEvents = () => inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM event WHERE type = 'idea_reward.refunded'").one().n as number);
    const eventsBefore = await refundEvents();
    // Stripe has made it; the pass's read is held, having found it succeeded, and Stripe nudges about it meanwhile.
    await script("refund", { id: refundId, status: "succeeded" });
    const refundReads = async () => (await stripeCalls(`id=${refundId}`)).filter((c) => c.path === `/v1/refunds/${refundId}`).length;
    const readsBefore = await refundReads();
    await script("fault", { id: refundId, kind: "hold", times: 1 });
    const reading = pass(r);
    await vi.waitFor(async () => expect(await refundReads()).toBe(readsBefore + 1), { timeout: 15_000, interval: 25 });
    await nudge(refundId, "refund.updated");
    const nudged = await due();
    expect(nudged).toBeGreaterThan(0);
    await fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id: refundId, all: true }) });
    await reading;
    // No outcome written from that read: still requested, nothing counted, still due as the nudge left it.
    expect(await rewardRow(r, reward.id)).toMatchObject({ status: "refunded", refund_status: "requested", refund_id: refundId });
    expect(await due()).toBe(nudged);
    expect(await counted(r.round)).toBe(before);
    expect(await refundEvents()).toBe(eventsBefore);
    // The next pass reads it again and settles it, once; a pass after that reads nothing more.
    await alarmPass(stub(r.id));
    expect((await rewardRow(r, reward.id)).refund_status).toBe("refunded");
    expect(await due()).toBeNull();
    expect(await refundReads()).toBe(readsBefore + 2);
    await alarmPass(stub(r.id));
    expect(await refundReads()).toBe(readsBefore + 2);
    expect(await counted(r.round)).toBe(1_500);
    expect(await refundEvents()).toBe(eventsBefore);
    expect((await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => c.idempotencyKey === key)).toHaveLength(1);
  });

  it("refunds a round held for review, and retries a refused round refund under a key of its own, re-indexing a held refund", async () => {
    const r = await room();
    // A closed round whose refund Stripe refused.
    await script("fault", { id: `podster:${r.round}:refund`, times: 1, kind: "declined" });
    const version = (await roundRow(r, r.round)).version;
    const closed = await api(r.owner, "POST", at(r, `/ideas/rounds/${r.round}/close`), { version });
    expect(closed.status, closed.text).toBe(200);
    expect((await roundRow(r, r.round)).refund_status).toBe("failed");
    const item = await listed(r.round);
    expect(item).toMatchObject({ workspace_id: r.id, round: { id: r.round, refund_status: "failed" }, hold: null, stripe: { payment_intent_id: r.intent, charge_id: r.charge } });
    expect(await indexed(r.round)).toEqual({ kind: "idea_round_record", workspace_id: r.id, task_id: r.round });
    expect(refused(await api(r.owner, "POST", `/v1/operator/idea-rounds/${r.round}/refund`, { version: item.round.version }))).toEqual([404, "not_found"]);
    // The retry stays pending, so the room keeps reading it.
    const retried = await api(OP, "POST", `/v1/operator/idea-rounds/${r.round}/refund`, { version: item.round.version });
    expect(retried.status, retried.text).toBe(200);
    expect(retried.body).toMatchObject({ status: "closed", refund_status: "refunded" });
    const keys = (await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => (c.idempotencyKey ?? "").startsWith(`podster:${r.round}:`)).map((c) => c.idempotencyKey);
    expect(keys).toEqual([`podster:${r.round}:refund`, `podster:${r.round}:refund_2`]);
    expect(refused(await api(OP, "POST", `/v1/operator/idea-rounds/${r.round}/refund`, { version: retried.body.version }))).toEqual([409, "payment_locked"]);
    // The retry closed nothing new: one `idea_round.closed`, the owner's.
    const closes = await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM event WHERE type = 'idea_round.closed'").one().n);
    expect(closes).toBe(1);
  });

  it("reads the charge again just before a refund's first create, so a Dashboard refund made meanwhile is never refunded twice", async () => {
    const r = await room();
    // The owner's close asks for 25 USD back, but the charge can't be read then, so nothing is created yet.
    await script("fault", { id: r.charge, times: 1, kind: "status" });
    const version = (await roundRow(r, r.round)).version;
    expect((await api(r.owner, "POST", at(r, `/ideas/rounds/${r.round}/close`), { version })).status).toBe(200);
    expect((await roundRow(r, r.round)).refund_status).toBe("requested");
    const refunds = async () => (await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter((c) => (c.idempotencyKey ?? "").startsWith(`podster:${r.round}:`));
    expect(await refunds()).toHaveLength(0);
    // Meanwhile the funder is refunded the same amount in Stripe's Dashboard. The alarm's create reads the charge first.
    await script("charge", { id: r.charge, amount_refunded: 2_500 });
    await pass(r);
    expect(await refunds()).toHaveLength(0);
    expect((await roundRow(r, r.round)).refund_status).toBe("failed");
    expect((await listed(r.round))?.hold).toBe("refunded_outside_podster");
  });

  it("re-indexes a requested refund on its next read when its index write was lost", async () => {
    const r = await room();
    const version = (await roundRow(r, r.round)).version;
    expect((await api(r.owner, "POST", at(r, `/ideas/rounds/${r.round}/close`), { version })).status).toBe(200);
    const refund = (await roundRow(r, r.round)).refund_id as string;
    expect(refund).toMatch(/^re_/);
    // Stripe still has it pending; its index row is gone.
    await script("refund", { id: refund, status: "pending" });
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE idea_round SET refund_status = 'requested' WHERE id = ?", r.round);
      sql.exec("UPDATE idea_round_upkeep SET due_read_at = 0 WHERE round_id = ?", r.round);
    });
    await BINDINGS.DB.prepare("DELETE FROM stripe_object_index WHERE object_id = ?").bind(refund).run();
    await pass(r);
    expect(await indexed(refund)).toEqual({ kind: "idea_round", workspace_id: r.id, task_id: r.round });
  });

  it("holds a funded round's charge after a nudge about a dispute, refuses transfers from it, and lifts the hold once it's won", async () => {
    const r = await room();
    const { who } = await sender(r);
    const { reward } = await promised(r, who);
    await listed(reward.id);
    const dispute = `dp_IrpFake${unique()}`;
    await script("dispute", { id: dispute, charge: r.charge, payment_intent: r.intent, status: "needs_response" });
    await script("charge", { id: r.charge, disputed: true });
    await nudge(dispute, "charge.dispute.created");
    expect((await inRoom(r.id, (sql) => sql.exec("SELECT read_owed FROM idea_round_hold WHERE round_id = ?", r.round).one().read_owed))).toBe(1);
    await pass(r);
    expect((await listed(r.round))?.hold).toBe("dispute");
    expect(refused(await confirm(reward.id, reward.version))).toEqual([409, "payment_locked"]);
    expect(await transfers(reward.id)).toHaveLength(0);
    // Won: Stripe keeps the charge disputed, but nothing is held.
    await script("dispute", { id: dispute, status: "won" });
    await nudge(dispute, "charge.dispute.closed");
    await pass(r);
    expect(await listed(r.round)).toBeUndefined();
    const paid = await confirm(reward.id, reward.version);
    expect([paid.status, paid.body.status]).toEqual([200, "transferred"]);
  });

  it("refuses transfers while a charge read is owed, and records no hold from a charge read a dispute nudge landed during (PR 1213)", async () => {
    const r = await room();
    const { who } = await sender(r);
    const { reward } = await promised(r, who);
    await listed(reward.id);
    const hold = () => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT reason, read_owed FROM idea_round_hold WHERE round_id = ?", r.round).one() })) as Promise<any>;
    // A nudge about the charge owes a read of it. Until that read is recorded, no transfer goes out.
    await nudge(r.charge, "charge.refund.updated");
    expect(await hold()).toEqual({ reason: null, read_owed: 1 });
    expect(refused(await confirm(reward.id, reward.version))).toEqual([409, "payment_locked"]);
    expect(await transfers(reward.id)).toHaveLength(0);
    // The pass's read of the charge is held, having found nothing; a dispute opens and Stripe nudges meanwhile.
    const chargeReads = async () => (await stripeCalls(`id=${r.charge}`)).filter((c) => c.path === `/v1/charges/${r.charge}`).length;
    const before = await chargeReads();
    await script("fault", { id: r.charge, kind: "hold", times: 1 });
    const reading = pass(r);
    await vi.waitFor(async () => expect(await chargeReads()).toBe(before + 1), { timeout: 15_000, interval: 25 });
    const dispute = `dp_IrpMid${unique()}`;
    await script("dispute", { id: dispute, charge: r.charge, payment_intent: r.intent, status: "needs_response" });
    await script("charge", { id: r.charge, disputed: true });
    await nudge(dispute, "charge.dispute.created");
    await fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id: r.charge, all: true }) });
    await reading;
    // The stale "nothing held" read is not recorded: the read stays owed, and transfers stay refused.
    expect(await hold()).toEqual({ reason: null, read_owed: 1 });
    expect(refused(await confirm(reward.id, reward.version))).toEqual([409, "payment_locked"]);
    // The next pass reads the charge again and holds it for the dispute.
    await alarmPass(stub(r.id));
    expect(await hold()).toEqual({ reason: "dispute", read_owed: 0 });
    expect(await chargeReads()).toBe(before + 2);
    expect(refused(await confirm(reward.id, reward.version))).toEqual([409, "payment_locked"]);
    expect(await transfers(reward.id)).toHaveLength(0);
  });

  it("lets an operator read a held round's charge now: a failed read keeps the hold and the owed read, a good one records what Stripe shows, and nothing moves", async () => {
    const r = await room();
    const { who } = await sender(r);
    const { reward } = await promised(r, who);
    await listed(reward.id);
    const hold = () => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT reason, read_owed FROM idea_round_hold WHERE round_id = ?", r.round).one() })) as Promise<any>;
    const readCharge = (version: number, who: Who = OP, idempotencyKey?: string) => api(who, "POST", `/v1/operator/idea-rounds/${r.round}/read-charge`, { version }, idempotencyKey);
    const lifts = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id, reason, task_id FROM event WHERE type = 'idea_round.hold_lifted' ORDER BY seq").toArray().map((e) => ({ ...e })));
    const ours = (c: any) => [r.round, reward.id].some((id) => (c.idempotencyKey ?? "").startsWith(`podster:${id}:`));
    const moneyCalls = async () => (await stripeCalls(`path=${encodeURIComponent("/v1/transfers")}`)).filter(ours).length + (await stripeCalls(`path=${encodeURIComponent("/v1/refunds")}`)).filter(ours).length;
    // A dispute opens and Stripe nudges: a read of the charge is owed, and the queue lists the round for it.
    const dispute = `dp_IrpRead${unique()}`;
    await script("dispute", { id: dispute, charge: r.charge, payment_intent: r.intent, status: "needs_response" });
    await script("charge", { id: r.charge, disputed: true });
    await nudge(dispute, "charge.dispute.created");
    expect(await hold()).toEqual({ reason: null, read_owed: 1 });
    const item = await listed(r.round);
    expect(item).toMatchObject({ workspace_id: r.id, hold: null, charge_read_owed: true, round: { id: r.round, status: "funded" } });
    const version = item.round.version as number;
    // Only operators, people, at the round's version, with a closed body.
    expect(refused(await readCharge(version, AGENT))).toEqual([403, "person_only"]);
    for (const person of [r.owner, r.coordinator, who]) expect(refused(await readCharge(version, person)), person.id).toEqual([404, "not_found"]);
    expect(refused(await readCharge(version + 1))).toEqual([409, "version_conflict"]);
    expect(refused(await api(OP, "POST", `/v1/operator/idea-rounds/${r.round}/read-charge`, { version, extra: 1 }))).toEqual([400, "invalid_argument"]);
    expect(refused(await api(OP, "POST", `/v1/operator/idea-rounds/ird_${"0".repeat(32)}/read-charge`, { version: 1 }))).toEqual([404, "not_found"]);
    expect(await hold()).toEqual({ reason: null, read_owed: 1 });
    const money = await moneyCalls();
    // A read that fails changes nothing: the read stays owed, and no transfer goes out.
    await script("fault", { id: r.charge, kind: "status", times: 1 });
    expect(refused(await readCharge(version))).toEqual([502, "provider_unavailable"]);
    expect(await hold()).toEqual({ reason: null, read_owed: 1 });
    expect(refused(await confirm(reward.id, reward.version))).toEqual([409, "payment_locked"]);
    // Refused and failed reads record no event.
    expect(await lifts(r)).toEqual([]);
    // A good read records the open dispute as the hold, with nothing owed after; transfers stay refused.
    const held = await readCharge(version);
    expect(held.status, held.text).toBe(200);
    expect(held.body).toMatchObject({ workspace_id: r.id, hold: "dispute", charge_read_owed: false, round: { id: r.round, version }, stripe: { charge_id: r.charge } });
    expect(held.body.kind).toBeUndefined();
    expect(await hold()).toEqual({ reason: "dispute", read_owed: 0 });
    expect(refused(await confirm(reward.id, reward.version))).toEqual([409, "payment_locked"]);
    // A read that keeps the round held (owed a read, now held for the dispute) lifts nothing and records no event.
    expect(await lifts(r)).toEqual([]);
    // The dispute is won in Stripe and no nudge comes: a stale hold no longer waits for one. A failed read keeps it.
    await script("dispute", { id: dispute, status: "won" });
    await script("fault", { id: r.charge, kind: "status", times: 1 });
    expect(refused(await readCharge(version))).toEqual([502, "provider_unavailable"]);
    expect(await hold()).toEqual({ reason: "dispute", read_owed: 0 });
    const lifted = await readCharge(version);
    expect([lifted.status, lifted.body.hold, lifted.body.charge_read_owed]).toEqual([200, null, false]);
    expect(await hold()).toEqual({ reason: null, read_owed: 0 });
    // The read that lifted the hold records exactly one ID-only event: the operator, the round and the hold it lifted.
    expect(await lifts(r)).toEqual([{ actor_id: OP.id, subject_id: r.round, reason: "dispute", task_id: null }]);
    // The reads moved no money and left the round's version where it was.
    expect(await moneyCalls()).toBe(money);
    expect((await roundRow(r, r.round)).version).toBe(version);
    // Nothing held now: off the queue, and another read is refused before Stripe is asked.
    expect(await listed(r.round)).toBeUndefined();
    const reads = (await stripeCalls(`id=${r.charge}`)).length;
    expect(refused(await readCharge(version))).toEqual([409, "payment_locked"]);
    expect((await stripeCalls(`id=${r.charge}`)).length).toBe(reads);
    expect(await lifts(r)).toHaveLength(1);
    // A transfer is confirmed again once the hold is lifted.
    const paid = await confirm(reward.id, reward.version);
    expect([paid.status, paid.body.status]).toEqual([200, "transferred"]);
  });

  it("records a Dashboard refund an operator's read finds, and records nothing from a read a nudge overtook", async () => {
    const r = await room();
    const { who } = await sender(r);
    const { reward } = await promised(r, who);
    await listed(reward.id);
    const hold = () => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT reason, read_owed FROM idea_round_hold WHERE round_id = ?", r.round).one() })) as Promise<any>;
    const readCharge = (version: number, idempotencyKey?: string) => api(OP, "POST", `/v1/operator/idea-rounds/${r.round}/read-charge`, { version }, idempotencyKey);
    await nudge(r.charge, "charge.refund.updated");
    const version = (await listed(r.round)).round.version as number;
    // The operator's read is held at Stripe; a dispute opens and Stripe nudges meanwhile.
    const chargeReads = async () => (await stripeCalls(`id=${r.charge}`)).filter((c) => c.path === `/v1/charges/${r.charge}`).length;
    const before = await chargeReads();
    await script("fault", { id: r.charge, kind: "hold", times: 1 });
    const key = `irp-key-${unique()}`;
    const reading = readCharge(version, key);
    await vi.waitFor(async () => expect(await chargeReads()).toBe(before + 1), { timeout: 15_000, interval: 25 });
    const dispute = `dp_IrpOver${unique()}`;
    await script("dispute", { id: dispute, charge: r.charge, payment_intent: r.intent, status: "needs_response" });
    await script("charge", { id: r.charge, disputed: true });
    await nudge(dispute, "charge.dispute.created");
    await fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id: r.charge, all: true }) });
    const overtaken = await reading;
    // The stale "nothing held" read is not recorded: the read stays owed, and the answer says so.
    expect([overtaken.status, overtaken.body.hold, overtaken.body.charge_read_owed]).toEqual([200, null, true]);
    expect(await hold()).toEqual({ reason: null, read_owed: 1 });
    // Asking again under the same key reads again, since nothing was kept under it, and records the dispute.
    const again = await readCharge(version, key);
    expect([again.status, again.body.hold, again.body.charge_read_owed]).toEqual([200, "dispute", false]);
    expect(await chargeReads()).toBe(before + 2);
    // The same key now answers what it recorded, without asking Stripe.
    expect((await readCharge(version, key)).body.hold).toBe("dispute");
    expect(await chargeReads()).toBe(before + 2);
    // Won, then refunded in Stripe's Dashboard: the next read holds it for that.
    await script("dispute", { id: dispute, status: "won" });
    await script("charge", { id: r.charge, disputed: false, amount_refunded: 500 });
    const dashboard = await readCharge(version);
    expect([dashboard.status, dashboard.body.hold]).toEqual([200, "refunded_outside_podster"]);
    expect(await hold()).toEqual({ reason: "refunded_outside_podster", read_owed: 0 });
    expect(refused(await confirm(reward.id, reward.version))).toEqual([409, "payment_locked"]);
    expect(await transfers(reward.id)).toHaveLength(0);
    // None of these reads lifted the hold (overtaken, owed to held, held for another reason), so none recorded an event.
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM event WHERE type = 'idea_round.hold_lifted'").one().n)).toBe(0);
    // The Dashboard refund fails in Stripe, so the charge shows nothing refunded: the next read lifts the hold, recording
    // the one ID-only event with the hold it lifted.
    await script("charge", { id: r.charge, disputed: false, amount_refunded: 0 });
    const cleared = await readCharge(version);
    expect([cleared.status, cleared.body.hold, cleared.body.charge_read_owed], cleared.text).toEqual([200, null, false]);
    expect(await hold()).toEqual({ reason: null, read_owed: 0 });
    const lifted = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id, reason, task_id FROM event WHERE type = 'idea_round.hold_lifted'").toArray().map((e) => ({ ...e })));
    expect(lifted).toEqual([{ actor_id: OP.id, subject_id: r.round, reason: "refunded_outside_podster", task_id: null }]);
  });

  it("records nothing from an operator's read the round's version moved during, and keeps nothing under its key (1224 review)", async () => {
    const r = await room();
    const hold = () => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT reason, read_owed, updated_at FROM idea_round_hold WHERE round_id = ?", r.round).one() })) as Promise<any>;
    const lifts = () => inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id, reason FROM event WHERE type = 'idea_round.hold_lifted'").toArray().map((e) => ({ ...e })));
    const readCharge = (version: number, idempotencyKey?: string) => api(OP, "POST", `/v1/operator/idea-rounds/${r.round}/read-charge`, { version }, idempotencyKey);
    const chargeReads = async () => (await stripeCalls(`id=${r.charge}`)).filter((c) => c.path === `/v1/charges/${r.charge}`).length;
    await nudge(r.charge, "charge.refund.updated");
    const version = (await listed(r.round)).round.version as number;
    const owed = await hold();
    expect(owed).toMatchObject({ reason: null, read_owed: 1 });
    // The operator's read is held at Stripe, which shows nothing held; meanwhile the round's version moves, and nothing
    // else does: the hold row and the round's due time stay as they were, so only the version check can catch it.
    const before = await chargeReads();
    await script("fault", { id: r.charge, kind: "hold", times: 1 });
    const key = `irp-key-${unique()}`;
    const reading = readCharge(version, key);
    await vi.waitFor(async () => expect(await chargeReads()).toBe(before + 1), { timeout: 15_000, interval: 25 });
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_round SET version = version + 1 WHERE id = ?", r.round));
    await fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id: r.charge, all: true }) });
    const overtaken = await reading;
    // The answer shows the round as it is now, its read still owed; the hold row is untouched and no lift is recorded.
    expect([overtaken.status, overtaken.body.hold, overtaken.body.charge_read_owed], overtaken.text).toEqual([200, null, true]);
    expect(overtaken.body.round).toMatchObject({ id: r.round, version: version + 1 });
    expect(await hold()).toEqual(owed);
    expect(await lifts()).toEqual([]);
    // The old version is refused before Stripe is asked.
    expect(refused(await readCharge(version))).toEqual([409, "version_conflict"]);
    expect(await chargeReads()).toBe(before + 1);
    // Nothing was kept under the key: asking again under it, at the new version, reads again and lifts the owed read.
    const again = await readCharge(version + 1, key);
    expect([again.status, again.body.hold, again.body.charge_read_owed], again.text).toEqual([200, null, false]);
    expect(await chargeReads()).toBe(before + 2);
    expect(await hold()).toMatchObject({ reason: null, read_owed: 0 });
    expect(await lifts()).toEqual([{ actor_id: OP.id, subject_id: r.round, reason: "read_owed" }]);
  });

  it("records nothing from an operator's read that another operator's read overtook, and keeps the one lift it made", async () => {
    const r = await room();
    const lifts = () => inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id, reason FROM event WHERE type = 'idea_round.hold_lifted'").toArray().map((e) => ({ ...e })));
    const readCharge = (who: Who, version: number) => api(who, "POST", `/v1/operator/idea-rounds/${r.round}/read-charge`, { version });
    const chargeReads = async () => (await stripeCalls(`id=${r.charge}`)).filter((c) => c.path === `/v1/charges/${r.charge}`).length;
    await nudge(r.charge, "charge.refund.updated");
    const version = (await listed(r.round)).round.version as number;
    // OP's read is held at Stripe; OP_TWO reads meanwhile, and its read lifts the owed read.
    const before = await chargeReads();
    await script("fault", { id: r.charge, kind: "hold", times: 1 });
    const reading = readCharge(OP, version);
    await vi.waitFor(async () => expect(await chargeReads()).toBe(before + 1), { timeout: 15_000, interval: 25 });
    const second = await readCharge(OP_TWO, version);
    expect([second.status, second.body.hold, second.body.charge_read_owed], second.text).toEqual([200, null, false]);
    await fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id: r.charge, all: true }) });
    // OP's read was overtaken: it answers the round as OP_TWO left it and records nothing, so the one lift names OP_TWO.
    const first = await reading;
    expect([first.status, first.body.hold, first.body.charge_read_owed], first.text).toEqual([200, null, false]);
    expect(await lifts()).toEqual([{ actor_id: OP_TWO.id, subject_id: r.round, reason: "read_owed" }]);
  });

  it("refuses an operator's read of a round they funded before Stripe is asked, and lets another operator read it", async () => {
    const r = await room();
    // The round's funder is also an operator.
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_round SET funder_id = ? WHERE id = ?", OP.id, r.round));
    await nudge(r.charge, "charge.refund.updated");
    const version = (await listed(r.round)).round.version as number;
    const chargeReads = async () => (await stripeCalls(`id=${r.charge}`)).length;
    const before = await chargeReads();
    expect(refused(await api(OP, "POST", `/v1/operator/idea-rounds/${r.round}/read-charge`, { version }))).toEqual([403, "self_review"]);
    expect(await chargeReads()).toBe(before);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT read_owed FROM idea_round_hold WHERE round_id = ?", r.round).one().read_owed)).toBe(1);
    const read = await api(OP_TWO, "POST", `/v1/operator/idea-rounds/${r.round}/read-charge`, { version });
    expect([read.status, read.body.hold, read.body.charge_read_owed], read.text).toEqual([200, null, false]);
    expect(await chargeReads()).toBe(before + 1);
    // Clearing an owed read with nothing held lifts it: one event, naming the operator who read, never the refused one.
    const lifted = await inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id, reason FROM event WHERE type = 'idea_round.hold_lifted'").toArray().map((e) => ({ ...e })));
    expect(lifted).toEqual([{ actor_id: OP_TWO.id, subject_id: r.round, reason: "read_owed" }]);
  });

  it("records idea_round.closed only when an operator's refund closes a round in review, never for a retry that leaves it there", async () => {
    const closes = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM event WHERE type = 'idea_round.closed'").one().n as number);
    // A round in review whose earlier refund Stripe refused: the retry asks again and the round stays in review.
    const failed = await room();
    await inRoom(failed.id, (sql) => sql.exec("UPDATE idea_round SET status = 'needs_review', failure_code = 'rewards_off', refund_status = 'failed', refund_minor = 2500, closed_at = NULL, close_reason = NULL WHERE id = ?", failed.round));
    const retried = await api(OP, "POST", `/v1/operator/idea-rounds/${failed.round}/refund`, { version: (await listed(failed.round)).round.version });
    expect(retried.status, retried.text).toBe(200);
    expect(retried.body.status).toBe("needs_review");
    expect(await closes(failed)).toBe(0);
    // A round in review with no refund yet: the operator's refund closes it, and records one close.
    const held = await room();
    await inRoom(held.id, (sql) => sql.exec("UPDATE idea_round SET status = 'needs_review', failure_code = 'rewards_off', refund_status = NULL, refund_minor = 0, closed_at = NULL, close_reason = NULL WHERE id = ?", held.round));
    const refunded = await api(OP, "POST", `/v1/operator/idea-rounds/${held.round}/refund`, { version: (await listed(held.round)).round.version });
    expect(refunded.status, refunded.text).toBe(200);
    expect(refunded.body).toMatchObject({ status: "closed", close_reason: "operator_refund" });
    expect(await closes(held)).toBe(1);
  });
});

describe("Paid out: a transferred reward's payout (IDEAS.md section 11.11)", () => {
  const nowSeconds = () => Math.floor(Date.now() / 1000);
  const payout = (id: string, state: { account: string; status: string; automatic?: boolean; created?: number; carries?: string[] }) =>
    fetch("https://stripe-fake.example.com/payout", { method: "POST", body: JSON.stringify({ id, created: nowSeconds(), ...state }) });
  const readRow = (r: Room, reward: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM idea_reward_payout_read WHERE reward_id = ?", reward).one() })) as Promise<any>;
  const searchNow = (r: Room, reward: string) => inRoom(r.id, (sql) => sql.exec("UPDATE idea_reward_payout_read SET due_read_at = 1 WHERE reward_id = ?", reward));
  const rewardEvents = (r: Room, type: string) => inRoom(r.id, (sql) => sql.exec("SELECT actor_id, subject_id FROM event WHERE type = ?", type).toArray().map((e: any) => ({ ...e }))) as Promise<any[]>;
  /** A reward an operator confirmed, so it's `transferred` to the sender's account, and the payment its transfer made there. */
  async function transferredReward(r: Room) {
    const { who, account } = await sender(r);
    const { idea, reward } = await promised(r, who);
    await listed(reward.id);
    const done = await confirm(reward.id, reward.version);
    expect([done.status, done.body?.status], done.text).toEqual([200, "transferred"]);
    const row = await rewardRow(r, reward.id);
    return { who, account, idea, reward: reward.id as string, transfer: row.transfer_id as string, payment: `py_Fake${(row.transfer_id as string).slice(7)}` };
  }
  const capture = () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    return lines;
  };
  afterEach(() => vi.restoreAllMocks());

  it("searches within six hours, records a pending payout, and a payout nudge makes the reward paid_out once Stripe pays it", async () => {
    const r = await room();
    const t = await transferredReward(r);
    // The first search is due within six hours, and the payout nudges' route names the account, the room and the reward.
    const first = await readRow(r, t.reward);
    expect(first.due_read_at).toBeGreaterThan(Date.now());
    expect(first.due_read_at).toBeLessThanOrEqual(Date.now() + 6 * HOUR);
    expect(await indexed(`${t.account}/${t.reward}`)).toEqual({ kind: "idea_reward_payout", workspace_id: r.id, task_id: t.reward });
    const po = `po_irp${unique()}`;
    await payout(po, { account: t.account, status: "pending", carries: [`py_other${unique()}`, t.payment] });
    // Another account's paid payout, carrying the same ID, is never read for this payee.
    await payout(`po_irp${unique()}`, { account: `acct_other${unique()}`, status: "paid", carries: [t.payment] });
    const lines = capture();
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    expect(await rewardRow(r, t.reward)).toMatchObject({ status: "transferred", payout_status: "pending" });
    const reads = [...(await stripeCalls("path=/v1/payouts")), ...(await stripeCalls("path=/v1/balance_transactions"))].filter((c) => c.account === t.account);
    expect(reads.length).toBeGreaterThanOrEqual(2);
    expect(reads.every((c) => c.method === "GET" && c.keyed && c.idempotencyKey === null)).toBe(true);
    expect(await rewardEvents(r, "idea_reward.paid_out")).toEqual([]);
    // Stripe pays it out; its nudge names the payout and the account, and the reward's own index row routes it here.
    await payout(po, { account: t.account, status: "paid" });
    await nudge(po, "payout.paid", t.account);
    expect((await readRow(r, t.reward)).due_read_at).toBeLessThanOrEqual(Date.now());
    await alarmPass(stub(r.id));
    const held = await rewardRow(r, t.reward);
    expect([held.status, held.payout_status]).toEqual(["paid_out", "paid"]);
    expect(await rewardEvents(r, "idea_reward.paid_out")).toEqual([{ actor_id: "podster", subject_id: t.who.id }]);
    expect((await readRow(r, t.reward)).due_read_at).toBeNull();
    // The payee and the owner see Paid out; a Coordinator still sees only `transferred` (ruling 92).
    for (const who of [t.who, r.owner]) expect((await api(who, "GET", at(r, `/ideas/${t.idea}`))).body.reward.reward, who.id).toMatchObject({ status: "paid_out", payout_status: "paid" });
    expect((await api(r.coordinator, "GET", at(r, `/ideas/${t.idea}`))).body.reward.reward).toMatchObject({ status: "transferred", payout_status: null });
    // Final: a late nudge or search changes nothing.
    await nudge(po, "payout.updated", t.account);
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    expect((await rewardRow(r, t.reward)).version).toBe(held.version);
    // IDs and codes only.
    const joined = lines.join("\n");
    expect(joined).toContain(t.reward);
    for (const secret of [t.account, po, t.payment, t.transfer]) expect(joined).not.toContain(secret);
  });

  it("follows a failed payout's money to the payout that carries it back, and passes over a manual one", async () => {
    const r = await room();
    const t = await transferredReward(r);
    const failed = `po_irp${unique()}`;
    await payout(failed, { account: t.account, status: "failed", created: nowSeconds() - 60, carries: [t.payment] });
    const manual = `po_irp${unique()}`;
    await payout(manual, { account: t.account, status: "paid", automatic: false, carries: [t.payment] });
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    expect(await rewardRow(r, t.reward)).toMatchObject({ status: "transferred", payout_status: "failed" });
    expect((await stripeCalls("path=/v1/balance_transactions")).filter((c) => c.query.includes(manual))).toEqual([]);
    // Until then the next search waits its six hours.
    expect((await readRow(r, t.reward)).due_read_at).toBeGreaterThan(Date.now());
    await payout(`po_irp${unique()}`, { account: t.account, status: "paid", carries: [failed] });
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    expect(await rewardRow(r, t.reward)).toMatchObject({ status: "paid_out", payout_status: "paid" });
  });

  it("keeps a paid reward transferred while its round's charge is held for a dispute", async () => {
    const r = await room();
    const t = await transferredReward(r);
    await payout(`po_irp${unique()}`, { account: t.account, status: "paid", carries: [t.payment] });
    await inRoom(r.id, (sql) => sql.exec("INSERT INTO idea_round_hold (round_id, reason, read_owed, read_at, updated_at) VALUES (?, 'dispute', 0, 1, 1) ON CONFLICT (round_id) DO UPDATE SET reason = 'dispute', read_owed = 0", r.round));
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    expect(await rewardRow(r, t.reward)).toMatchObject({ status: "transferred", payout_status: "paid" });
    expect(await rewardEvents(r, "idea_reward.paid_out")).toEqual([]);
    // The hold lifted: the next search makes it final.
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_round_hold SET reason = NULL WHERE round_id = ?", r.round));
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    expect(await rewardRow(r, t.reward)).toMatchObject({ status: "paid_out", payout_status: "paid" });
  });

  it("sends a reward transferred sixty days with no paid payout to operators, who can't refund or transfer it, and stops searching", async () => {
    const r = await room();
    const t = await transferredReward(r);
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_reward SET transferred_at = ? WHERE id = ?", Date.now() - 61 * 24 * HOUR, t.reward));
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    const held = await rewardRow(r, t.reward);
    expect([held.status, held.review_reason, held.transfer_id]).toEqual(["needs_review", "payout_unmatched_sixty_days", t.transfer]);
    expect((await readRow(r, t.reward)).due_read_at).toBeNull();
    expect(await rewardEvents(r, "idea_reward.needs_review")).toEqual([{ actor_id: "podster", subject_id: t.who.id }]);
    // On the operators' queue; its money left Podster, so neither a refund nor a transfer is possible.
    expect((await listed(t.reward))?.reward).toMatchObject({ status: "needs_review", review_reason: "payout_unmatched_sixty_days" });
    expect(refused(await api(OP, "POST", `/v1/operator/idea-rewards/${t.reward}/refund`, { version: held.version }))).toEqual([409, "payment_locked"]);
    expect(refused(await confirm(t.reward, held.version))).toEqual([409, "payment_locked"]);
    // A nudge doesn't search it again.
    await nudge(`po_irp${unique()}`, "payout.paid", t.account);
    expect((await readRow(r, t.reward)).due_read_at).toBeNull();
  });

  it("marks due only a room's own reward transferred to the nudge's account, whatever the index names", async () => {
    const a = await room();
    const ta = await transferredReward(a);
    const b = await room();
    const tb = await transferredReward(b);
    // A row naming B's reward under room A, and one naming A's reward under B's account: neither room marks anything.
    await BINDINGS.DB.prepare("INSERT INTO stripe_object_index (object_id, kind, workspace_id, task_id, created_at) VALUES (?, 'idea_reward_payout', ?, ?, ?)").bind(`${ta.account}/${tb.reward}`, a.id, tb.reward, Date.now()).run();
    await BINDINGS.DB.prepare("INSERT INTO stripe_object_index (object_id, kind, workspace_id, task_id, created_at) VALUES (?, 'idea_reward_payout', ?, ?, ?)").bind(`${tb.account}/${ta.reward}`, a.id, ta.reward, Date.now()).run();
    await inRoom(a.id, (sql) => sql.exec("UPDATE idea_reward SET payee_account_id = ? WHERE id = ?", `acct_moved${unique()}`, ta.reward));
    const [beforeA, beforeB] = [(await readRow(a, ta.reward)).due_read_at, (await readRow(b, tb.reward)).due_read_at];
    await nudge(`po_irp${unique()}`, "payout.paid", ta.account);
    await nudge(`po_irp${unique()}`, "payout.paid", tb.account);
    expect((await readRow(a, ta.reward)).due_read_at).toBe(beforeA);
    // B's own row still routes B's reward.
    expect((await readRow(b, tb.reward)).due_read_at).toBeLessThanOrEqual(Date.now());
    expect(beforeB).toBeGreaterThan(Date.now());
    // An account nobody holds routes nowhere: no room is asked, and no reward moves.
    const dueB = (await readRow(b, tb.reward)).due_read_at;
    const lines = capture();
    const nobody = `po_irp${unique()}`;
    await nudge(nobody, "payout.paid", `acct_nobody${unique()}`);
    const routed = lines.filter((l) => l.includes('"stripe.nudge"')).map((l) => JSON.parse(l));
    expect(routed.map((l) => [l.room, l.outcome])).toEqual([[null, "no_record"]]);
    expect((await readRow(a, ta.reward)).due_read_at).toBe(beforeA);
    expect((await readRow(b, tb.reward)).due_read_at).toBe(dueB);
  });

  it("keeps a paid reward transferred while a dispute nudge's charge read is still owed, even when that read fails (review L1)", async () => {
    const r = await room();
    const t = await transferredReward(r);
    await payout(`po_irp${unique()}`, { account: t.account, status: "paid", carries: [t.payment] });
    const dispute = `dp_IrpFake${unique()}`;
    await script("dispute", { id: dispute, charge: r.charge, payment_intent: r.intent, status: "needs_response" });
    await script("charge", { id: r.charge, disputed: true });
    await nudge(dispute, "charge.dispute.created");
    const owed = () => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT reason, read_owed FROM idea_round_hold WHERE round_id = ?", r.round).one() })) as Promise<any>;
    expect(await owed()).toEqual({ reason: null, read_owed: 1 });
    // The charge can't be read, so the owed read stays owed, and the paid payout is only recorded.
    await script("fault", { id: r.charge, kind: "status", times: 20 });
    await pass(r);
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    expect(await owed()).toEqual({ reason: null, read_owed: 1 });
    expect(await rewardRow(r, t.reward)).toMatchObject({ status: "transferred", payout_status: "paid" });
    expect(await rewardEvents(r, "idea_reward.paid_out")).toEqual([]);
    // Nor does sixty days send it to review while the read is owed.
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_reward SET transferred_at = ?, payout_status = NULL WHERE id = ?", Date.now() - 61 * 24 * HOUR, t.reward));
    await payout(`po_irp${unique()}`, { account: t.account, status: "pending", carries: [`py_other${unique()}`] });
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    expect((await rewardRow(r, t.reward)).status).toBe("transferred");
  });

  it("applies the sixty-day rule when the transfer itself can't be read (review L2)", async () => {
    const r = await room();
    const t = await transferredReward(r);
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_reward SET transferred_at = ? WHERE id = ?", Date.now() - 61 * 24 * HOUR, t.reward));
    await script("fault", { id: t.transfer, kind: "status", times: 5 });
    const lines = capture();
    await searchNow(r, t.reward);
    await alarmPass(stub(r.id));
    const codes = lines.filter((l) => l.includes('"idea_rewards.payout"') && l.includes(t.reward)).map((l) => JSON.parse(l).outcome);
    expect(codes).toEqual(["transfer_unread"]);
    expect(await rewardRow(r, t.reward)).toMatchObject({ status: "needs_review", review_reason: "payout_unmatched_sixty_days", payout_status: null });
    expect((await readRow(r, t.reward)).due_read_at).toBeNull();
    // Younger than sixty days, a failed transfer read moves nothing and waits its six hours.
    const young = await room();
    const u = await transferredReward(young);
    await script("fault", { id: u.transfer, kind: "status", times: 5 });
    await searchNow(young, u.reward);
    await alarmPass(stub(young.id));
    expect(await rewardRow(young, u.reward)).toMatchObject({ status: "transferred", payout_status: null });
    expect((await readRow(young, u.reward)).due_read_at).toBeGreaterThan(Date.now());
  });

  it("takes from a payout nudge only its own transferred rewards, at most 50, for payout events it acts on", async () => {
    const a = await room();
    const ta = await transferredReward(a);
    const b = await room();
    const tb = await transferredReward(b);
    const ask = async (id: string, body: object) => {
      const res = await stub(id).fetch(new Request("https://workspace.internal/internal/stripe-nudge", { method: "POST", body: JSON.stringify({ event_id: `evt_${unique()}`, object_id: `po_irp${unique()}`, ...body }) }));
      const text = await res.text();
      return { status: res.status, outcome: text ? JSON.parse(text).outcome : undefined, code: text ? JSON.parse(text).error?.code : undefined };
    };
    const before = (await readRow(a, ta.reward)).due_read_at;
    // More than 50 named: refused, nothing marked.
    const many = [ta.reward, ...Array.from({ length: 50 }, (_, i) => `irw_${i.toString(16).padStart(32, "0")}`)];
    expect(await ask(a.id, { event_type: "payout.paid", payout_account: ta.account, reward_ids: many })).toMatchObject({ status: 400, code: "invalid_argument" });
    // A payout event the room doesn't act on, and an event that isn't a payout's.
    expect((await ask(a.id, { event_type: "payout.reconciliation_completed", payout_account: ta.account, reward_ids: [ta.reward] })).outcome).toBe("event_not_used");
    expect((await ask(a.id, { event_type: "transfer.created", payout_account: ta.account, reward_ids: [ta.reward] })).outcome).toBe("event_not_used");
    // Another room's reward, even with its own account: nothing here.
    expect((await ask(a.id, { event_type: "payout.paid", payout_account: tb.account, reward_ids: [tb.reward] })).outcome).toBe("no_record");
    expect((await readRow(a, ta.reward)).due_read_at).toBe(before);
    expect((await readRow(b, tb.reward)).due_read_at).toBeGreaterThan(Date.now());
    // Exactly 50, its own among them: marked.
    expect((await ask(a.id, { event_type: "payout.paid", payout_account: ta.account, reward_ids: many.slice(0, 50) })).outcome).toBe("marked_due");
    expect((await readRow(a, ta.reward)).due_read_at).toBeLessThanOrEqual(Date.now());
  });
});
