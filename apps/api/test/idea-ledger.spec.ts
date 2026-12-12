import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";

// The pilot ledger's idea-reward side (issue 919 phase 2, slice R4; IDEAS.md section 7.6; the owner's Q6; ruling 97): across
// the pilot, at most 2,000 USD of idea-reward money funded and not yet transferred or refunded, held apart from paid
// tasks' 5,000 USD in the same deployment-wide object, in a table of its own. No route calls it yet (slice R6 reserves and
// settles rounds). This file's pool has `IDEA_REWARDS` and `PAID_TASKS` on with a test key; nothing else is switched on by
// it. The rule itself, switches and key included, is held by crates/core/tests/idea_ledger.rs.

const BINDINGS = env as any;
const LEDGER = "paid_tasks_ledger";
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const inPrincipal = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(principal(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const hex = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
const round = () => `ird_${hex()}`;
// A ledger object of the test's own, so one test's rounds never count against another's limit.
const ownLedger = () => `idea_ledger_test_${hex()}`;

async function call(ledger: string, path: "reserve" | "settle" | "rooms", body: unknown) {
  const res = await principal(ledger).fetch(`https://principal/internal/idea-ledger-${path}`, { method: "POST", body: JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}
const counted = (ledger: string) => inPrincipal(ledger, (sql) => sql.exec("SELECT round_id, workspace_id, reserved_minor, outstanding_minor, seq FROM idea_reward_ledger ORDER BY round_id").toArray().map((r: any) => ({ ...r })));

describe("idea-reward ledger", () => {
  it("reserves a round's budget within 2,000 USD across the pilot, counts a repeat once, and refuses past the limit", async () => {
    const ledger = ownLedger();
    const rounds = [round(), round(), round(), round()];
    for (const [i, id] of rounds.entries()) {
      const res = await call(ledger, "reserve", { round_id: id, workspace_id: `ws_room_${i}`, budget_minor: 50_000, seq: 1 });
      expect([res.status, res.body], res.text).toEqual([200, { reserved: true }]);
    }
    // The same reserve again is taken again, counted once.
    expect((await call(ledger, "reserve", { round_id: rounds[0], workspace_id: "ws_room_0", budget_minor: 50_000, seq: 1 })).body).toEqual({ reserved: true });
    expect((await counted(ledger)).reduce((sum: number, r: any) => sum + r.outstanding_minor, 0)).toBe(200_000);
    // The pilot is full: a fifth round, of the smallest budget, is refused with core's code.
    expect((await call(ledger, "reserve", { round_id: round(), workspace_id: "ws_room_9", budget_minor: 2_500, seq: 1 })).body).toEqual({ reserved: false, reason: "idea_rewards_limit" });
    // A budget outside the Q6 figures is refused before the limit.
    expect((await call(ledger, "reserve", { round_id: round(), workspace_id: "ws_room_9", budget_minor: 50_001, seq: 1 })).body).toEqual({ reserved: false, reason: "invalid_argument" });
    // A round settled to 0 (its Checkout expired) makes room for another.
    expect((await call(ledger, "settle", { round_id: rounds[1], workspace_id: "ws_room_1", outstanding_minor: 0, seq: 2 })).body).toEqual({ settled: true });
    expect((await call(ledger, "reserve", { round_id: round(), workspace_id: "ws_room_9", budget_minor: 50_000, seq: 1 })).body).toEqual({ reserved: true });
  });

  it("settles in the room's order: money leaving frees the limit, money back counts again whatever the limit says", async () => {
    const ledger = ownLedger();
    const [a, b] = [round(), round()];
    expect((await call(ledger, "reserve", { round_id: a, workspace_id: "ws_a", budget_minor: 50_000, seq: 1 })).body).toEqual({ reserved: true });
    // Rewards transferred and the rest refunded: the round counts what it still holds.
    expect((await call(ledger, "settle", { round_id: a, workspace_id: "ws_a", outstanding_minor: 20_000, seq: 3 })).body).toEqual({ settled: true });
    // A call the room made earlier, arriving late, changes nothing.
    expect((await call(ledger, "settle", { round_id: a, workspace_id: "ws_a", outstanding_minor: 40_000, seq: 2 })).body).toEqual({ settled: false, overtaken: true });
    expect((await call(ledger, "reserve", { round_id: a, workspace_id: "ws_a", budget_minor: 50_000, seq: 1 })).body).toEqual({ reserved: false, overtaken: true });
    expect((await counted(ledger)).map((r: any) => [r.outstanding_minor, r.seq])).toEqual([[20_000, 3]]);
    // Fill the pilot beside it, then a refund read as failed counts the money again, past the limit.
    for (let i = 0; i < 3; i++) {
      expect((await call(ledger, "reserve", { round_id: round(), workspace_id: `ws_fill_${i}`, budget_minor: 50_000, seq: 1 })).body).toEqual({ reserved: true });
    }
    expect((await call(ledger, "settle", { round_id: a, workspace_id: "ws_a", outstanding_minor: 50_000, seq: 4 })).body).toEqual({ settled: true });
    expect((await call(ledger, "reserve", { round_id: b, workspace_id: "ws_b", budget_minor: 2_500, seq: 1 })).body).toEqual({ reserved: false, reason: "idea_rewards_limit" });
    // What Stripe charged may be more than the budget; Podster holds it, so it counts.
    expect((await call(ledger, "settle", { round_id: a, workspace_id: "ws_a", outstanding_minor: 51_000, seq: 5 })).body).toEqual({ settled: true });
    expect((await counted(ledger)).find((r: any) => r.round_id === a).outstanding_minor).toBe(51_000);
  });

  it("keeps a settle that arrived before its reserve, so the late reserve is refused", async () => {
    const ledger = ownLedger();
    const id = round();
    expect((await call(ledger, "settle", { round_id: id, workspace_id: "ws_early", outstanding_minor: 0, seq: 2 })).body).toEqual({ settled: false, unknown: true });
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_early", budget_minor: 10_000, seq: 1 })).body).toEqual({ reserved: false, overtaken: true });
    expect(await counted(ledger)).toEqual([{ round_id: id, workspace_id: "ws_early", reserved_minor: 0, outstanding_minor: 0, seq: 2 }]);
    // A later reserve for the round, as a new Checkout, is a fresh one under the limit.
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_early", budget_minor: 10_000, seq: 3 })).body).toEqual({ reserved: true });
    expect((await counted(ledger))[0]).toMatchObject({ reserved_minor: 10_000, outstanding_minor: 10_000, seq: 3 });
  });

  it("never replaces a round that still counts money: a re-reserve is refused until the round settles to 0", async () => {
    const ledger = ownLedger();
    const id = round();
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_re", budget_minor: 50_000, seq: 1 })).body).toEqual({ reserved: true });
    // Settled up past the budget (Stripe charged more): a later reserve would drop money the round holds.
    expect((await call(ledger, "settle", { round_id: id, workspace_id: "ws_re", outstanding_minor: 51_000, seq: 2 })).body).toEqual({ settled: true });
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_re", budget_minor: 50_000, seq: 3 })).body).toEqual({ reserved: false, reason: "round_still_counting" });
    // Partly transferred: the same.
    expect((await call(ledger, "settle", { round_id: id, workspace_id: "ws_re", outstanding_minor: 20_000, seq: 4 })).body).toEqual({ settled: true });
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_re", budget_minor: 2_500, seq: 5 })).body).toEqual({ reserved: false, reason: "round_still_counting" });
    expect((await counted(ledger))[0]).toMatchObject({ reserved_minor: 50_000, outstanding_minor: 20_000, seq: 4 });
    // Settled to 0, a fresh reserve is taken.
    expect((await call(ledger, "settle", { round_id: id, workspace_id: "ws_re", outstanding_minor: 0, seq: 6 })).body).toEqual({ settled: true });
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_re", budget_minor: 10_000, seq: 7 })).body).toEqual({ reserved: true });
    expect((await counted(ledger))[0]).toMatchObject({ reserved_minor: 10_000, outstanding_minor: 10_000, seq: 7 });
  });

  it("takes a reserve again only under its own number: one after a settle back to exactly the budget is refused", async () => {
    const ledger = ownLedger();
    const id = round();
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_exact", budget_minor: 10_000, seq: 1 })).body).toEqual({ reserved: true });
    expect((await call(ledger, "settle", { round_id: id, workspace_id: "ws_exact", outstanding_minor: 10_000, seq: 2 })).body).toEqual({ settled: true });
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_exact", budget_minor: 10_000, seq: 3 })).body).toEqual({ reserved: false, reason: "round_still_counting" });
    expect(await counted(ledger)).toEqual([{ round_id: id, workspace_id: "ws_exact", reserved_minor: 10_000, outstanding_minor: 10_000, seq: 2 }]);
  });

  it("keeps the count of a settle that came first: a later reserve can't replace it", async () => {
    const ledger = ownLedger();
    const id = round();
    expect((await call(ledger, "settle", { round_id: id, workspace_id: "ws_first", outstanding_minor: 5_000, seq: 2 })).body).toEqual({ settled: false, unknown: true });
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_first", budget_minor: 10_000, seq: 3 })).body).toEqual({ reserved: false, reason: "round_still_counting" });
    expect(await counted(ledger)).toEqual([{ round_id: id, workspace_id: "ws_first", reserved_minor: 0, outstanding_minor: 5_000, seq: 2 }]);
  });

  it("refuses another room's round and malformed calls, changing nothing", async () => {
    const ledger = ownLedger();
    const id = round();
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_mine", budget_minor: 10_000, seq: 1 })).body).toEqual({ reserved: true });
    expect((await call(ledger, "settle", { round_id: id, workspace_id: "ws_other", outstanding_minor: 0, seq: 2 })).status).toBe(400);
    expect((await call(ledger, "reserve", { round_id: id, workspace_id: "ws_other", budget_minor: 10_000, seq: 2 })).status).toBe(400);
    for (const bad of [
      { round_id: `pay_${hex()}`, workspace_id: "ws_mine", budget_minor: 10_000, seq: 2 },
      { round_id: `ird_${hex().toUpperCase()}`, workspace_id: "ws_mine", budget_minor: 10_000, seq: 2 },
      { round_id: id, workspace_id: "", budget_minor: 10_000, seq: 2 },
      { round_id: id, workspace_id: "ws_mine", budget_minor: 10_000 },
      { round_id: id, workspace_id: "ws_mine", budget_minor: 10_000, seq: 0 },
      { round_id: id, workspace_id: "ws_mine", budget_minor: "10000", seq: 2 },
    ]) {
      expect((await call(ledger, "reserve", bad)).status, JSON.stringify(bad)).toBe(400);
    }
    for (const outstanding_minor of [-1, 100_000_001, "0"]) {
      expect((await call(ledger, "settle", { round_id: id, workspace_id: "ws_mine", outstanding_minor, seq: 2 })).status).toBe(400);
    }
    expect(await counted(ledger)).toEqual([{ round_id: id, workspace_id: "ws_mine", reserved_minor: 10_000, outstanding_minor: 10_000, seq: 1 }]);
  });

  it("lists the rooms holding a round that counts, or settled recently, for the operators' queue", async () => {
    const ledger = ownLedger();
    const [a, b, c] = [round(), round(), round()];
    await call(ledger, "reserve", { round_id: a, workspace_id: "ws_q_counting", budget_minor: 10_000, seq: 1 });
    await call(ledger, "reserve", { round_id: b, workspace_id: "ws_q_settled", budget_minor: 10_000, seq: 1 });
    await call(ledger, "settle", { round_id: b, workspace_id: "ws_q_settled", outstanding_minor: 0, seq: 2 });
    await call(ledger, "settle", { round_id: c, workspace_id: "ws_q_never", outstanding_minor: 0, seq: 1 });
    expect((await call(ledger, "rooms", {})).body).toEqual({ rooms: ["ws_q_counting", "ws_q_settled"] });
    // Settled more than 90 days ago: no longer asked.
    await inPrincipal(ledger, (sql) => sql.exec("UPDATE idea_reward_ledger SET settled_at = 1 WHERE round_id = ?", b));
    expect((await call(ledger, "rooms", {})).body).toEqual({ rooms: ["ws_q_counting"] });
  });

  it("adds its table beside paid tasks' in the one pilot ledger, leaving their rows and limits as they were", async () => {
    // Paid tasks' ledger as it stands before this slice: a reservation, made through its own route.
    const pay = `pay_${hex()}`;
    const paid = await principal(LEDGER).fetch("https://principal/internal/payment-ledger-reserve", { method: "POST", body: JSON.stringify({ payment_id: pay, workspace_id: "ws_paid", payer: "per_LedgerPayer", payee: "per_LedgerPayee", amount_minor: 4_000, seq: 1 }) });
    expect(await paid.json()).toEqual({ reserved: true });
    const before = await inPrincipal(LEDGER, (sql) => ({
      tables: sql.exec("SELECT type, name, sql FROM sqlite_master WHERE name LIKE 'payment_ledger%' ORDER BY name").toArray().map((r: any) => ({ ...r })),
      rows: sql.exec("SELECT * FROM payment_ledger ORDER BY payment_id").toArray().map((r: any) => ({ ...r })),
      seq: sql.exec("SELECT * FROM payment_ledger_seq ORDER BY payment_id").toArray().map((r: any) => ({ ...r })),
    }));
    const id = round();
    expect((await call(LEDGER, "reserve", { round_id: id, workspace_id: "ws_ideas", budget_minor: 50_000, seq: 1 })).body).toEqual({ reserved: true });
    // Twice: running the table's creation again changes nothing.
    expect((await call(LEDGER, "rooms", {})).status).toBe(200);
    const after = await inPrincipal(LEDGER, (sql) => ({
      tables: sql.exec("SELECT type, name, sql FROM sqlite_master WHERE name LIKE 'payment_ledger%' ORDER BY name").toArray().map((r: any) => ({ ...r })),
      rows: sql.exec("SELECT * FROM payment_ledger ORDER BY payment_id").toArray().map((r: any) => ({ ...r })),
      seq: sql.exec("SELECT * FROM payment_ledger_seq ORDER BY payment_id").toArray().map((r: any) => ({ ...r })),
    }));
    expect(after).toEqual(before);
    expect(before.rows.map((r: any) => r.payment_id)).toContain(pay);
    // Neither limit counts the other's money: paid tasks' reservation is in no idea-reward sum, and the idea round in no
    // paid-task one.
    expect((await counted(LEDGER)).filter((r: any) => r.round_id === id)).toEqual([{ round_id: id, workspace_id: "ws_ideas", reserved_minor: 50_000, outstanding_minor: 50_000, seq: 1 }]);
    expect(await inPrincipal(LEDGER, (sql) => sql.exec("SELECT count(*) AS n FROM payment_ledger WHERE workspace_id = 'ws_ideas'").one().n)).toBe(0);
    // A paid-task call never makes the idea-reward table: a ledger that only ever took paid tasks' calls holds none.
    const paidOnly = ownLedger();
    await principal(paidOnly).fetch("https://principal/internal/payment-ledger-reserve", { method: "POST", body: JSON.stringify({ payment_id: `pay_${hex()}`, workspace_id: "ws_paid", payer: "per_LedgerPayer", payee: "per_LedgerPayee", amount_minor: 4_000, seq: 1 }) });
    expect(await inPrincipal(paidOnly, (sql) => sql.exec("SELECT count(*) AS n FROM sqlite_master WHERE name LIKE 'idea_reward_ledger%'").one().n)).toBe(0);
  });
});
