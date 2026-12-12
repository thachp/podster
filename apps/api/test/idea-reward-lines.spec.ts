import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// Each idea's reward line (issue 919 phase 2, slice R6's second half; IDEAS.md sections 7.2, 7.4 and 7.5; the owner's Q3
// and Q6; decision 282; rulings 92 and 97). This file's pool has `IDEA_REWARDS` and `PAID_TASKS` on with a made-up test key,
// and Stripe is test/fake-stripe.ts. It holds: a person's idea sets the round's reward aside as it's sent, the owner's and a
// human admin's never do, and sending never stops when money runs short; reject, duplicate, withdraw and an erase of a new
// idea give it back; a reopen takes it again only while the same round covers it; accept promises it at the amount shown
// or raised, never lowered, within what's left, and of two accepts on the last of it one wins; a sender since made an admin
// is never paid; every move, replayed under its key, moves nothing twice; and ruling 92's view of the payout on `getIdea`.
// The rules themselves are crates/core/tests/idea_rewards.rs.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OP = "per_operator_one";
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
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `irl-key-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const script = (what: "session" | "intent" | "account", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];

const madeRooms: string[] = [];
const touched: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
  for (const id of touched.splice(0)) await alarmQuiet(principal(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

type Room = { id: string; owner: Who; admin: Who; member: Who; other: Who; coordinator: Who; ledger: string };
const at = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;

/** A private room with Ideas on, whose owner an operator approved as a payer, with a human admin, two members who send
 * ideas, and a person Coordinator who triages. Its pilot ledger is its own. */
async function room(): Promise<Room> {
  const n = unique();
  const org = `org_irl_${n}`;
  const owner: Who = { id: `per_IrlOwner${n}`, org, adminOrgs: [org] };
  touched.push(owner.id);
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Reward lines" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  const flagged = await api({ id: OP, org: "org_irl_ops" }, "POST", `/v1/operator/people/${owner.id}/payer`, { approved: true, reason: "pilot_invite" });
  expect(flagged.status, flagged.text).toBe(200);
  const admin: Who = { id: `per_IrlAdmin${n}`, org };
  const member: Who = { id: `per_IrlMember${n}`, org };
  const other: Who = { id: `per_IrlOther${n}`, org };
  const coordinator: Who = { id: `per_IrlCoord${n}`, org };
  touched.push(member.id, other.id);
  const ledger = `irl_ledger_${n}`;
  await inRoom(id, (sql) => {
    const add = (who: Who, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, who.org, role, owner.id);
    add(admin, "admin");
    add(member, "member");
    add(other, "member");
    add(coordinator, "member");
    sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'coordinate', 'all', 'all', 'when_named', ?, 1)", coordinator.id, owner.id);
    sql.exec("CREATE TABLE test_payment_ledger (name TEXT)");
    sql.exec("INSERT INTO test_payment_ledger (name) VALUES (?)", ledger);
  });
  const r = { id, owner, admin, member, other, coordinator, ledger };
  const policy = (await api(owner, "GET", at(r))).body.policy_version;
  const on = await api(owner, "PUT", at(r, "/ideas/settings"), { policy_version: policy, enabled: true, monthly_limit: 20 });
  expect(on.status, on.text).toBe(200);
  return r;
}

/** Opens a round of `budget` with a base reward of 10 USD and has Stripe report it paid, then reads it on the alarm. */
async function funded(r: Room, budget = 10_000) {
  const opened = await api(r.owner, "POST", at(r, "/ideas/rounds"), { base_minor: 1_000, budget_minor: budget, currency: "usd" });
  expect(opened.status, opened.text).toBe(200);
  const round = opened.body.round.id as string;
  const session = (await roundRow(r, round)).checkout_session_id as string;
  const intent = `pi_IrlFake${unique()}`;
  await script("intent", { id: intent, status: "succeeded", amount: budget, amount_received: budget, currency: "usd", latest_charge: `ch_IrlFake${unique()}` });
  await script("session", { id: session, status: "complete", payment_intent: intent });
  await inRoom(r.id, (sql) => sql.exec("UPDATE idea_round_upkeep SET due_read_at = 0 WHERE due_read_at IS NOT NULL"));
  await alarmPass(stub(r.id));
  expect((await roundRow(r, round)).status).toBe("funded");
  return round;
}

const roundRow = (r: Room, id: string) => inRoom(r.id, (sql) => ({ ...sql.exec("SELECT * FROM idea_round WHERE id = ?", id).one() })) as Promise<any>;
const counts = async (r: Room, id: string) => {
  const row = await roundRow(r, id);
  return { reserved: row.reserved_minor, committed: row.committed_minor, version: row.version };
};
const lines = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT idea_id, line_state, shown_minor, final_minor, status FROM idea_reward ORDER BY created_at, id").toArray().map((x: any) => ({ ...x }))) as Promise<any[]>;
const send = (r: Room, who: Who, key?: string, title = `Idea ${unique()}`) => api(who, "POST", at(r, "/ideas"), { title, description: "Make the order list filter by status." }, key);
const newTask = { title: "Filter orders by status", instructions: "Add a status filter to the order list." };

describe("idea reward lines", () => {
  it("sets the round's reward aside as a person's idea is sent, once a key, and never for the owner or a human admin", async () => {
    const r = await room();
    const round = await funded(r);
    const key = `irl-send-${unique()}`;
    const sent = await send(r, r.member, key, "Filter by status");
    expect(sent.status, sent.text).toBe(200);
    expect(sent.body.reward).toEqual({ state: "set_aside", shown_minor: 1_000, currency: "usd", round_id: round, reward: null });
    expect(await counts(r, round)).toEqual({ reserved: 1_000, committed: 0, version: 2 });
    // The same key answers the same idea and sets nothing aside again.
    const again = await send(r, r.member, key, "Filter by status");
    expect([again.status, again.body.id, again.body.reward]).toEqual([200, sent.body.id, sent.body.reward]);
    expect((await counts(r, round)).reserved).toBe(1_000);
    expect(await lines(r)).toHaveLength(1);
    // The owner and a human admin control the money: their ideas go with no reward.
    for (const who of [r.owner, r.admin]) {
      const theirs = await send(r, who);
      expect(theirs.status, theirs.text).toBe(200);
      expect(theirs.body.reward).toBeUndefined();
    }
    expect((await counts(r, round)).reserved).toBe(1_000);
    // The owner's page shows it set aside, and what's left.
    expect((await api(r.owner, "GET", at(r, "/ideas/rewards"))).body.round).toMatchObject({ reserved_minor: 1_000, committed_minor: 0, available_minor: 9_000 });
  });

  it("pauses rewards when what's left can't cover one, without stopping ideas", async () => {
    const r = await room();
    const round = await funded(r, 2_500);
    expect((await send(r, r.member)).body.reward.state).toBe("set_aside");
    expect((await send(r, r.other)).body.reward.state).toBe("set_aside");
    // 500 left: the next idea still goes, with none.
    const third = await send(r, r.member);
    expect(third.status, third.text).toBe(200);
    expect(third.body.reward).toBeUndefined();
    expect((await api(r.member, "GET", at(r, "/ideas/rewards/offer"))).body.state).toBe("paused");
    expect(await counts(r, round)).toMatchObject({ reserved: 2_000, committed: 0 });
  });

  it("gives a reward back on reject, duplicate, withdraw and an erase of a new idea, and takes it again on reopen", async () => {
    const r = await room();
    const round = await funded(r);
    const a = (await send(r, r.member)).body;
    const b = (await send(r, r.member)).body;
    const c = (await send(r, r.other)).body;
    const d = (await send(r, r.other)).body;
    expect((await counts(r, round)).reserved).toBe(4_000);

    const rejectKey = `irl-reject-${unique()}`;
    const rejected = await api(r.owner, "POST", at(r, `/ideas/${a.id}/reject`), { version: a.version, reason: "Not now" }, rejectKey);
    expect(rejected.status, rejected.text).toBe(200);
    expect(rejected.body.reward.state).toBe("released");
    expect((await counts(r, round)).reserved).toBe(3_000);
    // Replayed: the first answer, and nothing given back twice.
    const replay = await api(r.owner, "POST", at(r, `/ideas/${a.id}/reject`), { version: a.version, reason: "Not now" }, rejectKey);
    expect([replay.status, replay.body.reward.state]).toEqual([200, "released"]);
    expect((await counts(r, round)).reserved).toBe(3_000);

    const dup = await api(r.coordinator, "POST", at(r, `/ideas/${b.id}/duplicate`), { version: b.version, of_idea: c.id });
    expect(dup.status, dup.text).toBe(200);
    expect(dup.body.reward.state).toBe("released");
    const withdrawn = await api(r.other, "POST", at(r, `/ideas/${c.id}/withdraw`), { version: c.version });
    expect(withdrawn.body.reward.state).toBe("released");
    const erased = await api(r.other, "POST", at(r, `/ideas/${d.id}/erase`), { version: d.version });
    expect(erased.status, erased.text).toBe(200);
    expect(erased.body.reward.state).toBe("released");
    expect((await counts(r, round)).reserved).toBe(0);

    // A reopen takes it back while the same round covers it, once a key.
    const reopenKey = `irl-reopen-${unique()}`;
    const reopened = await api(r.owner, "POST", at(r, `/ideas/${a.id}/reopen`), { version: rejected.body.version }, reopenKey);
    expect(reopened.status, reopened.text).toBe(200);
    expect(reopened.body.reward).toMatchObject({ state: "set_aside", shown_minor: 1_000 });
    expect((await counts(r, round)).reserved).toBe(1_000);
    const reopenAgain = await api(r.owner, "POST", at(r, `/ideas/${a.id}/reopen`), { version: rejected.body.version }, reopenKey);
    expect([reopenAgain.status, reopenAgain.body.reward.state]).toEqual([200, "set_aside"]);
    expect((await counts(r, round)).reserved).toBe(1_000);
    // The round's version never moves for a line, so the owner's close isn't refused for it.
    expect((await counts(r, round)).version).toBe(2);
  });

  it("promises a reward at accept, shown or raised, never lowered, within what's left; one of two accepts on the last of it wins", async () => {
    const r = await room();
    const round = await funded(r, 2_500);
    const a = (await send(r, r.member)).body;
    const b = (await send(r, r.other)).body;
    // Lowered is refused, and so is a raise past what's left (500).
    expect(refused(await api(r.owner, "POST", at(r, `/ideas/${a.id}/accept`), { version: a.version, ...newTask, reward_minor: 900 }))).toEqual([400, "invalid_argument"]);
    expect(refused(await api(r.owner, "POST", at(r, `/ideas/${a.id}/accept`), { version: a.version, ...newTask, reward_minor: 1_600 }))).toEqual([409, "reward_budget_short"]);
    expect(refused(await api(r.owner, "POST", at(r, `/ideas/${a.id}/accept`), { version: a.version, ...newTask, reward_minor: "1500" }))).toEqual([400, "invalid_argument"]);
    // Nothing was made by a refused accept.
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_from_idea").one().n)).toBe(0);
    const acceptKey = `irl-accept-${unique()}`;
    const accepted = await api(r.owner, "POST", at(r, `/ideas/${a.id}/accept`), { version: a.version, ...newTask, reward_minor: 1_500 }, acceptKey);
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.body.reward).toMatchObject({ state: "promised", shown_minor: 1_000, round_id: round });
    expect(accepted.body.reward.reward).toMatchObject({ idea_id: a.id, idea_key: a.key, round_id: round, payee_id: r.member.id, final_minor: 1_500, shown_minor: 1_000, committed_by: r.owner.id, currency: "usd" });
    expect(await counts(r, round)).toMatchObject({ reserved: 1_000, committed: 1_500 });
    // Replayed: the first answer, and nothing promised twice.
    const replay = await api(r.owner, "POST", at(r, `/ideas/${a.id}/accept`), { version: a.version, ...newTask, reward_minor: 1_500 }, acceptKey);
    expect([replay.status, replay.body.reward.reward.id]).toEqual([200, accepted.body.reward.reward.id]);
    expect(await counts(r, round)).toMatchObject({ reserved: 1_000, committed: 1_500 });
    // Nothing is left to raise b: a raise is short, the shown amount is promised.
    expect(refused(await api(r.coordinator, "POST", at(r, `/ideas/${b.id}/accept`), { version: b.version, ...newTask, reward_minor: 1_100 }))).toEqual([409, "reward_budget_short"]);
    const plain = await api(r.coordinator, "POST", at(r, `/ideas/${b.id}/accept`), { version: b.version, ...newTask });
    expect(plain.status, plain.text).toBe(200);
    expect(plain.body.reward.reward.final_minor).toBe(1_000);
    expect(await counts(r, round)).toMatchObject({ reserved: 0, committed: 2_500 });
    // A promised reward not yet paid out holds the room.
    const read = await api(r.owner, "GET", at(r));
    expect(refused(await api(r.owner, "POST", at(r, "/delete"), { policy_version: read.body.policy_version, confirm_name: "Reward lines" }))).toEqual([409, "payments_open"]);
  });

  it("shows the payout whole to the payee, the owner and human admins, and only pending to a Coordinator (ruling 92)", async () => {
    const r = await room();
    await funded(r);
    const a = (await send(r, r.member)).body;
    const accepted = await api(r.coordinator, "POST", at(r, `/ideas/${a.id}/accept`), { version: a.version, ...newTask });
    expect(accepted.status, accepted.text).toBe(200);
    // The member isn't set up for payouts: the promise waits for them, 60 days.
    const row = (await lines(r))[0];
    expect(row).toMatchObject({ line_state: "promised", status: "awaiting_payee" });
    for (const who of [r.member, r.owner, r.admin]) {
      const seen = (await api(who, "GET", at(r, `/ideas/${a.id}`))).body.reward.reward;
      expect(seen.status, who.id).toBe("awaiting_payee");
      expect(seen.payee_ready_by - seen.committed_at).toBe(60 * 24 * 60 * 60 * 1000);
    }
    // The Coordinator who accepted it sees a neutral pending and nothing of the payee's readiness.
    const coordinatorView = (await api(r.coordinator, "GET", at(r, `/ideas/${a.id}`))).body.reward.reward;
    expect(coordinatorView).toMatchObject({ status: "pending", payee_ready_by: null, payout_status: null, review_reason: null, refund_status: null });
    expect(accepted.body.reward.reward.status).toBe("pending");
    // Nothing that moves with the payout reaches them: as if an operator had confirmed it (slice R7 writes these), the
    // payee sees the confirm and the reward's version, the Coordinator neither.
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_reward SET release_confirmed_by = ?, release_confirmed_at = 7, version = 5 WHERE idea_id = ?", OP, a.id));
    const payeeView = (await api(r.member, "GET", at(r, `/ideas/${a.id}`))).body.reward.reward;
    expect(payeeView).toMatchObject({ status: "awaiting_payee", version: 5, release_confirmed_at: 7 });
    const hidden = (await api(r.coordinator, "GET", at(r, `/ideas/${a.id}`))).body.reward.reward;
    expect(hidden).toMatchObject({ status: "pending", version: null, release_confirmed_at: null, transferred_at: null, payee_ready_by: null });
    // Once transferred, the Coordinator sees that and when, and still not the version or the confirm.
    await inRoom(r.id, (sql) => sql.exec("UPDATE idea_reward SET status = 'transferred', payee_ready_by = NULL, transfer_id = 'tr_IrlFake', transferred_at = 9 WHERE idea_id = ?", a.id));
    const sent = (await api(r.coordinator, "GET", at(r, `/ideas/${a.id}`))).body.reward.reward;
    expect(sent).toMatchObject({ status: "transferred", transferred_at: 9, version: null, release_confirmed_at: null });
    // Another member who can't read the idea learns nothing.
    expect(refused(await api(r.other, "GET", at(r, `/ideas/${a.id}`)))).toEqual([404, "idea_not_found"]);
  });

  it("commits at once for a sender who is approved for payouts and Stripe-ready", async () => {
    const r = await room();
    await funded(r);
    const payee: Who = { id: `per_IrlPayee${unique()}`, org: r.member.org };
    touched.push(payee.id);
    expect((await api({ id: OP, org: "org_irl_ops" }, "POST", `/v1/operator/people/${payee.id}/payouts`, { approved: true, reason: "pilot_invite" })).status).toBe(200);
    expect((await api(payee, "POST", "/v1/me/payouts/onboarding")).status).toBe(200);
    const account = await runInDurableObject(principal(payee.id), (_: any, state: any) => state.storage.sql.exec("SELECT stripe_account_id FROM payout_account").one().stripe_account_id as string);
    await script("account", { id: account, ...READY });
    expect((await api(payee, "GET", "/v1/me/payouts")).body.readiness).toBe("ready");
    await inRoom(r.id, (sql) => sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", payee.id, payee.org, r.owner.id));
    const idea = (await send(r, payee)).body;
    const accepted = await api(r.owner, "POST", at(r, `/ideas/${idea.id}/accept`), { version: idea.version, ...newTask });
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.body.reward.reward).toMatchObject({ status: "committed", payee_ready_by: null });
  });

  it("never pays a sender since made a human admin: their reward goes back and the idea is accepted with none", async () => {
    const r = await room();
    const round = await funded(r);
    const a = (await send(r, r.member)).body;
    await inRoom(r.id, (sql) => sql.exec("UPDATE member SET role = 'admin' WHERE principal_id = ?", r.member.id));
    expect(refused(await api(r.owner, "POST", at(r, `/ideas/${a.id}/accept`), { version: a.version, ...newTask, reward_minor: 1_500 }))).toEqual([403, "reward_not_eligible"]);
    const accepted = await api(r.owner, "POST", at(r, `/ideas/${a.id}/accept`), { version: a.version, ...newTask });
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.body.status).toBe("accepted");
    expect(accepted.body.reward).toMatchObject({ state: "released", reward: null });
    expect(await counts(r, round)).toMatchObject({ reserved: 0, committed: 0 });
  });

  it("ends lines with the round, reopens with none after, and refuses a reward on an idea sent with none", async () => {
    const r = await room();
    const round = await funded(r);
    const a = (await send(r, r.member)).body;
    const b = (await send(r, r.other)).body;
    const rejected = await api(r.owner, "POST", at(r, `/ideas/${b.id}/reject`), { version: b.version });
    expect(rejected.body.reward.state).toBe("released");
    const closed = await api(r.owner, "POST", at(r, `/ideas/rounds/${round}/close`), { version: 2 });
    expect(closed.status, closed.text).toBe(200);
    expect((await api(r.member, "GET", at(r, `/ideas/${a.id}`))).body.reward.state).toBe("ended_with_round");
    // Accepting it now pays nothing.
    const accepted = await api(r.owner, "POST", at(r, `/ideas/${a.id}/accept`), { version: a.version, ...newTask });
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.body.reward).toMatchObject({ state: "ended_with_round", reward: null });
    // b reopens with none, and with no round open nothing can be added.
    const reopened = await api(r.owner, "POST", at(r, `/ideas/${b.id}/reopen`), { version: rejected.body.version });
    expect(reopened.body.reward.state).toBe("ended_on_reopen");
    expect(refused(await api(r.owner, "POST", at(r, `/ideas/${b.id}/accept`), { version: reopened.body.version, ...newTask, reward_minor: 1_000 }))).toEqual([409, "reward_budget_short"]);
    // An idea sent with none is locked at zero.
    const none = (await send(r, r.member)).body;
    expect(none.reward).toBeUndefined();
    expect(refused(await api(r.owner, "POST", at(r, `/ideas/${none.id}/accept`), { version: none.version, ...newTask, reward_minor: 1_000 }))).toEqual([400, "invalid_argument"]);
  });

  it("adds a reward to an idea that reopened with none from the open round", async () => {
    const r = await room();
    const first = await funded(r);
    const b = (await send(r, r.other)).body;
    const rejected = await api(r.owner, "POST", at(r, `/ideas/${b.id}/reject`), { version: b.version });
    expect((await api(r.owner, "POST", at(r, `/ideas/rounds/${first}/close`), { version: 2 })).status).toBe(200);
    const reopened = await api(r.owner, "POST", at(r, `/ideas/${b.id}/reopen`), { version: rejected.body.version });
    expect(reopened.body.reward.state).toBe("ended_on_reopen");
    const second = await funded(r);
    const accepted = await api(r.owner, "POST", at(r, `/ideas/${b.id}/accept`), { version: reopened.body.version, ...newTask, reward_minor: 2_000 });
    expect(accepted.status, accepted.text).toBe(200);
    expect(accepted.body.reward).toMatchObject({ state: "promised", shown_minor: null, round_id: second });
    expect(accepted.body.reward.reward).toMatchObject({ final_minor: 2_000, shown_minor: null, round_id: second });
    expect(await counts(r, second)).toMatchObject({ reserved: 0, committed: 2_000 });
    expect(await counts(r, first)).toMatchObject({ reserved: 0, committed: 0 });
  });
});
