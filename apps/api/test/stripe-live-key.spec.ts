import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms, nextAlarm } from "./alarm.ts";

// A key that isn't a restricted test key refuses everything (issue 846, docs/spec/PAID-TASKS.md section 4.5; slice P3).
// This file's pool holds a made-up live key, `rk_live_…` (vitest.config.ts), where every other file's holds a test one:
// the nudge route answers `payments_off` once the assertion and the body check out, a record already due is never read,
// the alarm isn't woken for it, and the client makes no write. Stripe's stand-in records every call it gets, so "no
// call" is seen, not assumed. The pure guard's every other shape of key (none, `sk_…`, padded) is in
// crates/egress/src/stripe.rs.

const BINDINGS = env as any;
let key: any;
const ORG = "org_slk_room";
const OWNER = "per_SlkOwner";

const signed = (claims: object) => {
  const at = Math.floor(Date.now() / 1000);
  return new SignJWT({ ...claims }).setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api").setIssuedAt(at).setExpirationTime(at + 60).setJti(crypto.randomUUID());
};
const person = () => signed({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } }).setSubject(OWNER).sign(key);
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("a live key", () => {
  it("refuses every nudge, reads nothing and writes nothing", async () => {
    const made = await SELF.fetch("https://api.internal/v1/workspaces", {
      method: "POST",
      headers: { "x-podster-assertion": await person(), "content-type": "application/json", "idempotency-key": "slk-key-1" },
      body: JSON.stringify({ name: "Live key" }),
    });
    expect(made.status).toBe(200);
    const id: string = ((await made.json()) as any).id;
    madeRooms.push(id);
    await manualAlarms(stub(id));
    const pay = `pay_${"cd".repeat(16)}`;
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_slk', 'Task', 'x', ?, ?, 'open', 1, 1, 1)", OWNER, OWNER);
      sql.exec(
        `INSERT INTO task_payment (id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, checkout_session_id,
           payment_intent_id, funded_at, due_read_at, created_at, updated_at) VALUES (?, 'tsk_slk', ?, 'per_SlkPayee', 2500, 'usd', 0, 'funded', 2, 'cs_test_slk', 'pi_slk', 20, 1, 10, 20)`,
        pay, OWNER);
    });
    await BINDINGS.DB.prepare("INSERT INTO stripe_object_index (object_id, kind, workspace_id, task_id, created_at) VALUES ('cs_test_slk', 'checkout_session', ?, 'tsk_slk', 1)").bind(id).run();

    const nudge = JSON.stringify({ event_id: "evt_slk1", event_type: "checkout.session.completed", object_id: "cs_test_slk", account_id: null });
    const assertion = await signed({ kind: "provider_delivery", provider: "stripe", delivery: "evt_slk1", body_sha256: await sha256(nudge) }).sign(key);
    const answer = await SELF.fetch("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "x-podster-assertion": assertion, "content-type": "application/json" }, body: nudge });
    expect([answer.status, ((await answer.json()) as any).error?.code]).toEqual([404, "payments_off"]);
    // The assertion is still checked first: a caller without it learns nothing about the key.
    const bare = await SELF.fetch("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "content-type": "application/json" }, body: nudge });
    expect(((await bare.json()) as any).error?.code).toBe("invalid_assertion");

    // A record already due isn't read, and the room's alarm isn't set for it.
    await alarmPass(stub(id));
    expect(await stripeCalls("id=cs_test_slk")).toEqual([]);
    expect(await stripeCalls("id=pi_slk")).toEqual([]);
    expect(await nextAlarm(stub(id))).toBeNull();
    const row = await inRoom(id, (sql) => sql.exec("SELECT due_read_at, last_read_at FROM task_payment WHERE id = ?", pay).toArray()[0] as any);
    expect(row).toEqual({ due_read_at: 1, last_read_at: null });

    // The client makes no write either.
    const write = await SELF.fetch("https://api.internal/test/stripe-write", { method: "POST", body: JSON.stringify({ path: "/v1/transfers", record: pay, step: "transfer", fields: [] }) });
    expect(((await write.json()) as any).failure).toBe("payments_off");
    // The stand-in is shared with the other projects' files, which do write: only this record's calls count.
    expect((await stripeCalls("path=/v1/transfers")).filter((c) => c.idempotencyKey?.includes(pay) || c.body.includes(pay))).toEqual([]);
  });

  it("answers payments_off on every payout route, an operator's included, and makes nothing (slice P4)", async () => {
    const someone = `per_Slk${Date.now().toString(36)}`;
    const as = (id: string) => signed({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [], org_since: { [ORG]: 1 } }).setSubject(id).sign(key);
    for (const [who, method, path, body] of [
      [someone, "GET", "/v1/me/payouts", undefined],
      [someone, "POST", "/v1/me/payouts/onboarding", undefined],
      ["per_operator_one", "POST", `/v1/operator/people/${someone}/payouts`, { approved: true, reason: "pilot_invite" }],
      ["per_operator_one", "POST", `/v1/operator/people/${someone}/payer`, { approved: true, reason: "pilot_invite" }],
    ] as const) {
      const answer = await SELF.fetch(`https://api.internal${path}`, {
        method,
        headers: { "x-podster-assertion": await as(who), "content-type": "application/json", "idempotency-key": `slk-${path}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      expect([answer.status, ((await answer.json()) as any).error?.code], path).toEqual([404, "payments_off"]);
    }
    const tables = await runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(someone)), (_: any, state: any) =>
      state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray().map((r: any) => r.name));
    expect(tables).not.toContain("payout_account");
    expect((await stripeCalls("path=/v1/accounts")).filter((c) => (c.idempotencyKey ?? "").includes(someone))).toEqual([]);
  });

  it("answers payments_off on every task payment route, the read included, and makes nothing (slice P5)", async () => {
    const call = async (method: string, path: string, body?: unknown) => {
      const answer = await SELF.fetch(`https://api.internal${path}`, {
        method,
        headers: { "x-podster-assertion": await person(), "content-type": "application/json", "idempotency-key": `slk-${method}-${path}-${Date.now()}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await answer.text();
      return { status: answer.status, body: text ? JSON.parse(text) : null };
    };
    const room = await call("POST", "/v1/workspaces", { name: "Live key payments" });
    expect(room.status).toBe(200);
    madeRooms.push(room.body.id);
    await manualAlarms(stub(room.body.id));
    const task = await call("POST", `/v1/workspaces/${room.body.id}/tasks`, { title: "Paid", instructions: "x" });
    expect(task.status).toBe(200);
    const at = (tail: string) => `/v1/workspaces/${room.body.id}/tasks/${task.body.id}/payment${tail}`;
    for (const [method, path, body] of [
      ["GET", at(""), undefined],
      ["PUT", at(""), { amount_minor: 2500, currency: "usd", version: null }],
      ["DELETE", at(""), { version: 1 }],
      ["POST", at("/checkout"), { version: 1 }],
      ["POST", at("/release"), { version: 1 }],
      // Slice P7: a refund too.
      ["POST", at("/refund"), { version: 1 }],
    ] as const) {
      const answer = await call(method, path, body);
      expect([answer.status, answer.body?.error?.code], `${method} ${path}`).toEqual([404, "payments_off"]);
    }
    expect(await inRoom(room.body.id, (sql) => sql.exec("SELECT count(*) AS n FROM task_payment").one().n)).toBe(0);
  });

  it("answers payments_off to an operator's confirmation of a release, and makes no transfer (slice P6)", async () => {
    const pay = `pay_${"ef".repeat(16)}`;
    const operator = await signed({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [], org_since: { [ORG]: 1 } }).setSubject("per_operator_one").sign(key);
    const answer = await SELF.fetch(`https://api.internal/v1/operator/payments/${pay}/confirm`, {
      method: "POST",
      headers: { "x-podster-assertion": operator, "content-type": "application/json", "idempotency-key": "slk-confirm" },
      body: JSON.stringify({ version: 1 }),
    });
    expect([answer.status, ((await answer.json()) as any).error?.code]).toEqual([404, "payments_off"]);
    expect((await stripeCalls("path=/v1/transfers")).filter((c) => (c.body ?? "").includes(pay))).toEqual([]);
  });

  it("never searches a transferred idea reward's payout, however long it's been due (IDEAS.md section 11.11)", async () => {
    const made = await SELF.fetch("https://api.internal/v1/workspaces", {
      method: "POST",
      headers: { "x-podster-assertion": await person(), "content-type": "application/json", "idempotency-key": `slk-reward-${Date.now()}` },
      body: JSON.stringify({ name: "Live key rewards" }),
    });
    expect(made.status).toBe(200);
    const id: string = ((await made.json()) as any).id;
    madeRooms.push(id);
    await manualAlarms(stub(id));
    const round = `ird_${"5".repeat(32)}`;
    const reward = `irw_${"6".repeat(32)}`;
    const transfer = "tr_SlkReward";
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO idea (id, number, title, description, status, submitter_id, version, created_at, updated_at) VALUES ('idea_slk_1', 1, 'Idea', 'Text', 'new', 'per_SlkSender', 1, 1, 1)");
      sql.exec(
        `INSERT INTO idea_round (id, funder_id, base_minor, budget_minor, currency, payment_method, status, version, funded_minor, committed_minor, received_minor, checkout_session_id, payment_intent_id, charge_id, opened_at, funded_at, closes_at, updated_at)
           VALUES (?, ?, 1000, 2500, 'usd', 'card', 'funded', 2, 2500, 1000, 2500, 'cs_test_slkr', 'pi_slkr', 'ch_slkr', 1, 2, 9999999999999, 2)`, round, OWNER);
      sql.exec(
        `INSERT INTO idea_reward (id, idea_id, round_id, payee_person_id, line_state, shown_minor, final_minor, currency, status, version, committed_by, committed_at, release_confirmed_by, release_confirmed_at, payee_account_id, transfer_id, transferred_at, created_at, updated_at)
           VALUES (?, 'idea_slk_1', ?, 'per_SlkSender', 'promised', 1000, 1000, 'usd', 'transferred', 4, ?, 2, 'per_operator_one', 3, 'acct_SlkPayee', ?, 3, 1, 3)`, reward, round, OWNER, transfer);
      sql.exec("INSERT INTO idea_reward_payout_read (reward_id, due_read_at) VALUES (?, 1)", reward);
    });
    await alarmPass(stub(id));
    expect(await stripeCalls(`id=${transfer}`)).toEqual([]);
    expect((await stripeCalls("path=/v1/payouts")).filter((c) => c.account === "acct_SlkPayee")).toEqual([]);
    const after = await inRoom(id, (sql) => ({
      read: { ...sql.exec("SELECT due_read_at, last_read_at FROM idea_reward_payout_read WHERE reward_id = ?", reward).one() },
      reward: { ...sql.exec("SELECT status, version, payout_status FROM idea_reward WHERE id = ?", reward).one() },
    }));
    expect(after).toEqual({ read: { due_read_at: 1, last_read_at: null }, reward: { status: "transferred", version: 4, payout_status: null } });
  });
});
