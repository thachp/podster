import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf, step } from "./schema-steps.ts";

// The room step `idea_rewards` (issue 919 phase 2, slice R3; IDEAS.md sections 7.3 to 7.6 and 11.1; decision 282): a room's
// funded rounds (`idea_round`) and each idea's reward (`idea_reward`). No route writes them yet; these hold the tables' own
// checks, which slices R6 and R7 rely on, and that the step runs on a populated room and leaves every row it already held
// as it was. The checks are looser than core's decisions: only core decides a move. The room's erasure is held by
// room-erase.spec.ts, which reads both tables from this step's file.

const BINDINGS = env as any;
let key: any;
const ORG = "org_irs_room";
const OWNER = { id: "per_IrsOwner", org: ORG };

async function assertion() {
  // One clock reading for the token's times.
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `irs-${crypto.randomUUID()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

async function room() {
  const made = await api("POST", "/v1/workspaces", { name: "Idea rewards step" });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

/** A room holding tasks, an edit and a message, as people's work would leave it. */
async function populated() {
  const id = await room();
  const tasks = `/v1/workspaces/${id}/tasks`;
  const first = await api("POST", tasks, { title: "Ship the parser", instructions: "Write it.", acceptance_criteria: "- Tests pass" });
  expect(first.status, first.text).toBe(200);
  const second = await api("POST", tasks, { title: "Second", instructions: "Ünïcode — kept byte for byte." });
  expect(second.status, second.text).toBe(200);
  const edited = await api("POST", `${tasks}/${first.body.id}/update`, { version: first.body.version, instructions: "Write it, properly." });
  expect(edited.status, edited.text).toBe(200);
  return id;
}

const NEW_TABLES = ["idea_reward", "idea_round"];

/** Every other table's values, column by column, each as its stored bytes and storage class, sorted. */
function everyRowAsStored(sql: any) {
  const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").toArray()
    .map((r: any) => r.name as string)
    .filter((name: string) => !/^(sqlite_|_cf_|test_|fail_migration)/.test(name) && name !== "schema_version" && !NEW_TABLES.includes(name));
  const out: Record<string, string[]> = {};
  for (const table of tables) {
    const columns = sql.exec(`SELECT name FROM pragma_table_info('${table}')`).toArray().map((r: any) => r.name as string);
    // Column by column, since one expression over a wide table passes SQLite's depth limit.
    for (const c of columns) {
      out[`${table}.${c}`] = sql.exec(`SELECT quote("${c}") || ':' || typeof("${c}") AS cell FROM "${table}"`).toArray().map((r: any) => r.cell as string).sort();
    }
  }
  return out;
}

type Row = Record<string, string | number | null>;

/** Inserts a row, answering whether the table took it. */
const insert = (id: string, table: string, row: Row) =>
  inRoom(id, (sql) => {
    const names = Object.keys(row);
    try {
      sql.exec(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, ...names.map((n) => row[n]));
      return true;
    } catch {
      return false;
    }
  });

const hex = (c: string) => c.repeat(32);
const ROUND_ID = `ird_${hex("a")}`;
const SENDER = "per_IrsSender";
/** A round its owner opened: Checkout open, nothing funded. */
const OPENED: Row = {
  id: ROUND_ID, funder_id: OWNER.id, base_minor: 1000, budget_minor: 10000, currency: "usd", payment_method: "card",
  status: "checkout_open", version: 1, checkout_session_id: "cs_test_1", opened_at: 1, updated_at: 1,
};
/** The same round, funded on Podster's read of a succeeded payment for exactly the budget. */
const FUNDED: Row = { ...OPENED, status: "funded", version: 2, funded_minor: 10000, received_minor: 10000, payment_intent_id: "pi_test_1", charge_id: "ch_test_1", funded_at: 2, closes_at: 2 + 30 * 86_400_000 };
/** A reward set aside from that round when a person's idea was sent. */
const SET_ASIDE: Row = {
  id: `irw_${hex("b")}`, idea_id: "idea_irs_1", round_id: ROUND_ID, payee_person_id: SENDER, line_state: "set_aside",
  shown_minor: 1000, currency: "usd", version: 1, created_at: 3, updated_at: 3,
};
/** That reward, promised at acceptance at a raised amount, waiting for an operator's confirm. */
const PROMISED: Row = { ...SET_ASIDE, line_state: "promised", final_minor: 2500, status: "committed", version: 2, committed_by: OWNER.id, committed_at: 4 };

/** A room holding a funded round and two ideas, one a person's and one an agent's, with no reward yet. */
async function funded() {
  const id = await room();
  expect(await insert(id, "idea_round", FUNDED)).toBe(true);
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO idea (id, number, title, description, status, submitter_id, version, created_at, updated_at) VALUES ('idea_irs_1', 1, 'A person''s idea', 'Text', 'new', ?, 1, 1, 1)", SENDER);
    sql.exec("INSERT INTO idea (id, number, title, description, status, submitter_id, version, created_at, updated_at) VALUES ('idea_irs_2', 2, 'An agent''s idea', 'Text', 'new', 'agt_irs_agent', 1, 1, 1)");
  });
  return id;
}

describe("room step idea_rewards", () => {
  it("runs on a populated room, makes both tables empty and leaves every row the room held as it was", async () => {
    const id = await populated();
    const newest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      for (const table of NEW_TABLES) sql.exec(`DROP TABLE ${table}`);
      rewindTo(sql, step("idea_rewards"));
      return everyRowAsStored(sql);
    });
    expect(before["task.id"]).toHaveLength(2);
    expect((await api("GET", `/v1/workspaces/${id}`)).status).toBe(200);
    await inRoom(id, (sql) => {
      expect(schemaVersionOf(sql)).toBe(newest);
      for (const table of NEW_TABLES) expect(sql.exec(`SELECT count(*) AS n FROM ${table}`).one().n, table).toBe(0);
      expect(everyRowAsStored(sql)).toEqual(before);
    });
  });

  it("holds a round to the Q6 figures, US dollars, no fee, a person funder and the card-or-ACH rule", async () => {
    const id = await room();
    expect(await insert(id, "idea_round", { ...OPENED, base_minor: 499 }), "base under 5 USD").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, base_minor: 10001 }), "base over 100 USD").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, budget_minor: 2499 }), "budget under 25 USD").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, budget_minor: 50001 }), "budget over 500 USD").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, base_minor: 5000, budget_minor: 4000 }), "base over budget").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, base_minor: 1000.5 }), "cents not whole").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, currency: "eur" })).toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, fee_minor: 1 }), "a Podster fee").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, funder_id: "agt_irs_agent" }), "an agent funder").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, payment_method: "us_bank_account" }), "ACH at or under 1,000 USD").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, id: "ird_short" })).toBe(false);
    expect(await insert(id, "idea_round", OPENED)).toBe(true);
  });

  it("holds a round funded only for exactly its budget, never promising or setting aside more", async () => {
    const id = await room();
    expect(await insert(id, "idea_round", { ...OPENED, funded_minor: 10000, funded_at: 2, closes_at: 3 }), "funded while Checkout is open").toBe(false);
    expect(await insert(id, "idea_round", { ...FUNDED, funded_minor: 9000 }), "funded for less than the budget").toBe(false);
    expect(await insert(id, "idea_round", { ...FUNDED, funded_minor: 0, funded_at: null, closes_at: null }), "funded with nothing").toBe(false);
    expect(await insert(id, "idea_round", { ...FUNDED, closes_at: null }), "funded with no 30-day close").toBe(false);
    expect(await insert(id, "idea_round", { ...FUNDED, committed_minor: 6000, reserved_minor: 5000 }), "more than funded").toBe(false);
    expect(await insert(id, "idea_round", { ...FUNDED, failure_code: "payment_failed" }), "a failure on a funded round").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, status: "expired" }), "expired with no reason").toBe(false);
    expect(await insert(id, "idea_round", { ...FUNDED, committed_minor: 6000, reserved_minor: 4000 })).toBe(true);
  });

  it("holds a closed round to its close, with nothing set aside, and its refund to the budget", async () => {
    const id = await room();
    const closed = { ...FUNDED, status: "closed", committed_minor: 3000, closed_at: 5, close_reason: "owner", refund_minor: 7000, refund_status: "requested", refund_id: "re_test_1" };
    expect(await insert(id, "idea_round", { ...closed, closed_at: null }), "closed with no time").toBe(false);
    expect(await insert(id, "idea_round", { ...closed, close_reason: null }), "closed with no reason").toBe(false);
    expect(await insert(id, "idea_round", { ...closed, reserved_minor: 1000 }), "set aside after close").toBe(false);
    expect(await insert(id, "idea_round", { ...closed, refund_minor: 0 }), "a refund status with nothing to refund").toBe(false);
    expect(await insert(id, "idea_round", { ...closed, refund_minor: 10001 }), "a refund over what was charged").toBe(false);
    expect(await insert(id, "idea_round", { ...FUNDED, received_minor: 9000 }), "funded with another amount charged").toBe(false);
    expect(await insert(id, "idea_round", { ...closed, close_reason: "admin" })).toBe(false);
    expect(await insert(id, "idea_round", { ...FUNDED, closed_at: 5, close_reason: "owner" }), "a close on a round still funded").toBe(false);
    expect(await insert(id, "idea_round", closed)).toBe(true);
  });

  it("refunds a payment held for review as Stripe charged it, over or under the budget (ruling 97)", async () => {
    const id = await room();
    const review = { ...OPENED, status: "needs_review", failure_code: "payment_amount_mismatch", payment_intent_id: "pi_test_1", charge_id: "ch_test_1" };
    expect(await insert(id, "idea_round", { ...review, received_minor: 12000, refund_minor: 12001, refund_status: "requested" }), "more than charged").toBe(false);
    expect(await insert(id, "idea_round", { ...review, received_minor: -1 })).toBe(false);
    expect(await insert(id, "idea_round", { ...review, received_minor: 12000, refund_minor: 12000, refund_status: "requested" }), "an overpayment").toBe(true);
    expect(await insert(id, "idea_round", { ...review, id: `ird_${hex("9")}`, received_minor: 8000, refund_minor: 8000, refund_status: "requested" }), "an underpayment").toBe(true);
  });

  it("holds one open round at a time", async () => {
    const id = await room();
    expect(await insert(id, "idea_round", OPENED)).toBe(true);
    expect(await insert(id, "idea_round", { ...FUNDED, id: `ird_${hex("c")}` }), "a second open round").toBe(false);
    expect(await insert(id, "idea_round", { ...OPENED, id: `ird_${hex("d")}`, status: "expired", failure_code: "checkout_expired" }), "an ended one beside it").toBe(true);
  });

  it("holds a reward for a person's idea only, at most one an idea, never lowered and never paid to who promised it", async () => {
    const id = await funded();
    expect(await insert(id, "idea_reward", { ...SET_ASIDE, idea_id: "idea_irs_2", payee_person_id: "agt_irs_agent" }), "an agent's idea").toBe(false);
    expect(await insert(id, "idea_reward", { ...SET_ASIDE, idea_id: "idea_irs_none" }), "an idea the room doesn't hold").toBe(false);
    expect(await insert(id, "idea_reward", { ...SET_ASIDE, round_id: `ird_${hex("e")}` }), "a round the room doesn't hold").toBe(false);
    expect(await insert(id, "idea_reward", { ...SET_ASIDE, shown_minor: 499 }), "under 5 USD").toBe(false);
    expect(await insert(id, "idea_reward", { ...SET_ASIDE, shown_minor: null }), "set aside with no amount").toBe(false);
    expect(await insert(id, "idea_reward", { ...SET_ASIDE, status: "committed" }), "a payout before it's promised").toBe(false);
    expect(await insert(id, "idea_reward", { ...PROMISED, final_minor: 900 }), "lowered at acceptance").toBe(false);
    expect(await insert(id, "idea_reward", { ...PROMISED, final_minor: 10001 }), "raised over 100 USD").toBe(false);
    expect(await insert(id, "idea_reward", { ...PROMISED, final_minor: null }), "promised with no amount").toBe(false);
    expect(await insert(id, "idea_reward", { ...PROMISED, status: null, committed_by: null, committed_at: null }), "promised with no record").toBe(false);
    expect(await insert(id, "idea_reward", { ...PROMISED, committed_by: SENDER }), "promised by its own payee").toBe(false);
    expect(await insert(id, "idea_reward", { ...PROMISED, committed_by: "agt_irs_agent" }), "promised by an agent").toBe(false);
    expect(await insert(id, "idea_reward", { ...PROMISED, status: "pending" }), "the neutral word is a view, never stored").toBe(false);
    expect(await insert(id, "idea_reward", PROMISED)).toBe(true);
    expect(await insert(id, "idea_reward", { ...SET_ASIDE, id: `irw_${hex("f")}` }), "a second reward for the idea").toBe(false);
  });

  it("takes a reward added at acceptance with no amount shown, and ties each payout state to its facts", async () => {
    const id = await funded();
    expect(await insert(id, "idea_reward", { ...PROMISED, shown_minor: null, final_minor: 500 })).toBe(true);
    const other = await funded();
    expect(await insert(other, "idea_reward", { ...PROMISED, status: "awaiting_payee" }), "waiting with no 60-day mark").toBe(false);
    expect(await insert(other, "idea_reward", { ...PROMISED, status: "transferred", release_confirmed_by: "per_IrsOperator", release_confirmed_at: 5 }), "transferred with no transfer").toBe(false);
    expect(await insert(other, "idea_reward", { ...PROMISED, status: "release_confirmed" }), "confirmed by nobody").toBe(false);
    expect(await insert(other, "idea_reward", { ...PROMISED, release_confirmed_by: SENDER, release_confirmed_at: 5, status: "release_confirmed" }), "confirmed by its payee").toBe(false);
    expect(await insert(other, "idea_reward", { ...PROMISED, status: "needs_review" }), "review with no reason").toBe(false);
    expect(await insert(other, "idea_reward", { ...PROMISED, review_reason: "payee_not_ready_sixty_days" }), "a reason outside review").toBe(false);
    expect(await insert(other, "idea_reward", { ...PROMISED, payout_status: "paid" }), "a payout before a transfer").toBe(false);
    expect(await insert(other, "idea_reward", { ...PROMISED, status: "refunded" }), "refunded with no refund").toBe(false);
    expect(await insert(other, "idea_reward", {
      ...PROMISED, status: "paid_out", release_confirmed_by: "per_IrsOperator", release_confirmed_at: 5, payee_account_id: "acct_test_1",
      transfer_id: "tr_test_1", transferred_at: 6, payout_status: "paid",
    })).toBe(true);
  });
});

// The room step `idea_reward_paid_out` ("Paid out" for idea rewards, IDEAS.md section 11.11): it rebuilds `idea_reward` to
// take the review reason `payout_unmatched_sixty_days`, and makes `idea_reward_payout_read`, due at once for every reward
// already `transferred`. A populated `idea_reward`, a row in every state and every review reason, comes through it byte for
// byte, its indexes made again, and again when it runs a second time.
describe("room step idea_reward_paid_out", () => {
  const OP = "per_IrsOperator";
  const CONFIRMED: Row = { release_confirmed_by: OP, release_confirmed_at: 5, payee_account_id: "acct_test_1" };
  const MOVED: Row = { ...CONFIRMED, transfer_id: "tr_test_1", transferred_at: 6 };
  /** One reward in each line state, payout state and review reason the step before this one takes. */
  const KINDS: Row[] = [
    { line_state: "set_aside" },
    { line_state: "released" },
    { line_state: "ended_with_round" },
    { line_state: "ended_on_reopen" },
    { ...PROMISED },
    { ...PROMISED, shown_minor: null, final_minor: 500 },
    { ...PROMISED, status: "awaiting_payee", payee_ready_by: 99 },
    { ...PROMISED, status: "release_confirmed", ...CONFIRMED },
    { ...PROMISED, status: "transferred", ...MOVED, payout_status: "pending" },
    { ...PROMISED, status: "transferred", ...MOVED, transferred_at: 7, payout_status: null },
    { ...PROMISED, status: "paid_out", ...MOVED, payout_status: "paid" },
    { ...PROMISED, status: "transfer_failed", ...CONFIRMED },
    { ...PROMISED, status: "needs_review", review_reason: "payee_not_ready_sixty_days", payee_ready_by: 99 },
    { ...PROMISED, status: "needs_review", review_reason: "payee_not_ready" },
    { ...PROMISED, status: "needs_review", review_reason: "transfer_outcome_unknown", ...CONFIRMED },
    { ...PROMISED, status: "needs_review", review_reason: "payment_failed_after_funding", refund_status: "failed" },
    { ...PROMISED, status: "refunded", refund_status: "requested" },
    { ...PROMISED, status: "refunded", refund_status: "refunded", refund_id: "re_test_1" },
  ];

  /** A funded room holding one reward of each kind, each on an idea of its own. */
  async function everyKind() {
    const id = await funded();
    for (const [n, kind] of KINDS.entries()) {
      const idea = `idea_irs_p${n}`;
      await inRoom(id, (sql) => sql.exec("INSERT INTO idea (id, number, title, description, status, submitter_id, version, created_at, updated_at) VALUES (?, ?, 'Idea', 'Text', 'new', ?, 1, 1, 1)", idea, 10 + n, SENDER));
      expect(await insert(id, "idea_reward", { ...SET_ASIDE, ...kind, id: `irw_${n.toString(16).padStart(32, "0")}`, idea_id: idea }), JSON.stringify(kind)).toBe(true);
    }
    return id;
  }
  const rewards = (sql: any) => {
    const columns = sql.exec("SELECT name FROM pragma_table_info('idea_reward')").toArray().map((r: any) => r.name as string);
    return sql.exec(`SELECT ${columns.map((c: string) => `quote("${c}") || ':' || typeof("${c}") AS "${c}"`).join(", ")} FROM idea_reward ORDER BY id`).toArray().map((r: any) => ({ ...r }));
  };
  const indexes = (sql: any) => sql.exec("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'idea_reward' AND name NOT LIKE 'sqlite_%' ORDER BY name").toArray().map((r: any) => r.name);
  /** Rewinds the room to just before the step, and lets its next request run it. */
  async function rerun(id: string) {
    await inRoom(id, (sql) => {
      sql.exec("DROP TABLE idea_reward_payout_read");
      rewindTo(sql, step("idea_reward_paid_out"));
    });
    expect((await api("GET", `/v1/workspaces/${id}`)).status).toBe(200);
  }

  it("keeps every reward and index, and makes each transferred one due a search", async () => {
    const id = await everyKind();
    const newest = await inRoom(id, schemaVersionOf);
    const [before, made] = await inRoom(id, (sql) => [rewards(sql), indexes(sql)]);
    expect(before).toHaveLength(KINDS.length);
    expect(made).toEqual(["idea_reward_by_payee", "idea_reward_by_round", "idea_reward_by_status"]);
    await rerun(id);
    await inRoom(id, (sql) => {
      expect(schemaVersionOf(sql)).toBe(newest);
      expect(rewards(sql)).toEqual(before);
      expect(indexes(sql)).toEqual(made);
      const due = sql.exec("SELECT reward_id, due_read_at, last_read_at FROM idea_reward_payout_read ORDER BY reward_id").toArray().map((r: any) => ({ ...r }));
      expect(due).toEqual([
        { reward_id: `irw_${(8).toString(16).padStart(32, "0")}`, due_read_at: 6, last_read_at: null },
        { reward_id: `irw_${(9).toString(16).padStart(32, "0")}`, due_read_at: 7, last_read_at: null },
      ]);
    });
  });

  it("takes payout_unmatched_sixty_days only for a reward that was transferred, and keeps it through a second run", async () => {
    const id = await everyKind();
    const idea = "idea_irs_unmatched";
    await inRoom(id, (sql) => sql.exec("INSERT INTO idea (id, number, title, description, status, submitter_id, version, created_at, updated_at) VALUES (?, 99, 'Idea', 'Text', 'new', ?, 1, 1, 1)", idea, SENDER));
    const unmatched = { ...SET_ASIDE, ...PROMISED, id: `irw_${hex("e")}`, idea_id: idea, status: "needs_review", review_reason: "payout_unmatched_sixty_days" };
    expect(await insert(id, "idea_reward", unmatched), "never transferred").toBe(false);
    expect(await insert(id, "idea_reward", { ...unmatched, review_reason: "something_else", ...MOVED }), "a reason core never writes").toBe(false);
    expect(await insert(id, "idea_reward", { ...unmatched, ...MOVED, payout_status: "failed" })).toBe(true);
    const before = await inRoom(id, rewards);
    await rerun(id);
    await inRoom(id, (sql) => {
      expect(rewards(sql)).toEqual(before);
      // Only the rewards still transferred are due; the one sent to review isn't.
      expect(sql.exec("SELECT count(*) AS n FROM idea_reward_payout_read").one().n).toBe(2);
    });
  });
});
