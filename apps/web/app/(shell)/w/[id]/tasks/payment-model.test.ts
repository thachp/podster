import { describe, expect, it } from "vitest";
import { DASHBOARD_URL, explainPaymentRefusal, inRange, isReadiness, isRecord, upfrontOf, parseBudget, payerView, payLabel, readOnlyView, reviewSentence, stepsAt, summaryLabel, usd, type PanelNames, type TaskPayment } from "./payment-model";

const record = (over: Partial<TaskPayment> = {}): TaskPayment => ({
  id: `pay_${"a".repeat(32)}`,
  task_id: "tsk_1",
  status: "budgeted",
  version: 3,
  amount_minor: 12000,
  currency: "usd",
  fee_minor: 0,
  payment_method: "card",
  payer_id: "per_Payer",
  payee_id: null,
  payee_agent_id: null,
  prospective_payee_id: "per_Sam",
  funded_at: null,
  failure_code: null,
  release_approved_by: null,
  release_approved_at: null,
  release_confirmed_by: null,
  release_confirmed_at: null,
  transferred_at: null,
  payout_status: null,
  refund_status: null,
  dispute_status: null,
  review_reason: null,
  created_at: 1,
  updated_at: 2,
  ...over,
});

const NAMES: PanelNames = { payer: "Elena Lopez", payee: "Sam Rivera", assignee: "Coding Agent", assigneeInConfirm: "The agent", agentAssignee: true, approver: "You", approverInConfirm: "You" };
const labels = (view: ReturnType<typeof payerView>) => view.actions.map((action) => action.label);
const words = (view: ReturnType<typeof payerView>) => view.text.join(" ");

describe("money words", () => {
  it("shows US cents as dollars with two decimals and no currency code", () => {
    expect(usd(12000)).toBe("$120.00");
    expect(usd(1050)).toBe("$10.50");
    expect(usd(150000)).toBe("$1,500.00");
  });

  it("reads a typed budget in cents, and the pilot's range is $10 to $500", () => {
    expect(parseBudget("$120")).toBe(12000);
    expect(parseBudget("12.5")).toBe(1250);
    expect(parseBudget("abc")).toBeNull();
    expect(parseBudget("1.234")).toBeNull();
    expect(inRange(parseBudget("9.99"))).toBe(false);
    expect(inRange(parseBudget("10"))).toBe(true);
    expect(inRange(parseBudget("500"))).toBe(true);
    expect(inRange(parseBudget("500.01"))).toBe(false);
  });

  it("tells a whole record from the two-flag summary", () => {
    expect(isRecord(record())).toBe(true);
    expect(isRecord({ paid: true, funded: false })).toBe(false);
  });

  it("labels a failed debit apart from waiting for Stripe, and the summary only says paid and funded", () => {
    expect(payLabel(record({ status: "checkout_open" }))).toBe("Waiting for Stripe");
    expect(payLabel(record({ status: "checkout_open", failure_code: "payment_failed" }))).toBe("Payment didn't go through");
    expect(payLabel(record({ status: "disputed" }))).toBe("Held · payment dispute");
    expect(summaryLabel({ paid: true, funded: true })).toBe("Paid · funded");
    expect(summaryLabel({ paid: true, funded: false })).toBe("Paid · not funded");
  });
});

describe("the steps strip", () => {
  it("keeps Paid out grey after Transferred, and never calls Transferred final", () => {
    expect(stepsAt("transferred", "completed")).toEqual({ at: 6, now: -1 });
    expect(stepsAt("funded", "accepted")).toEqual({ at: 1, now: 1 });
    expect(stepsAt("funded", "completed")).toEqual({ at: 2, now: 2 });
    expect(stepsAt("release_confirmed", "completed")).toEqual({ at: 5, now: 5 });
    expect(stepsAt("needs_review", "completed")).toBeNull();
  });
});

describe("the payer's panel", () => {
  it("asks to assign before funding, and offers Fund only once offered to someone it can name", () => {
    expect(words(payerView(record(), "open", NAMES, null, null, null))).toBe("Assign it next. Then fund it: nobody can start a paid task before it's funded.");
    const offered = payerView(record(), "offered", NAMES, null, null, null);
    expect(words(offered)).toBe("Offered to Coding Agent. It can't accept until you fund it.");
    expect(labels(offered)).toEqual(["Fund $120.00…", "Change budget", "Remove"]);
    expect(offered.actions[0].kind).toBe("need");
  });

  it("won't offer Fund for an agent the room hasn't seen working (P5b: no prospective payee)", () => {
    const view = payerView(record({ prospective_payee_id: null }), "offered", { ...NAMES, payee: null }, null, null, null);
    expect(words(view)).toBe("Podster can't tell who runs Coding Agent yet: it hasn't done anything in this workroom. You can fund it once it has.");
    expect(labels(view)).toEqual(["Change budget", "Remove"]);
  });

  it("after the kill switch's refusal, offers only Remove", () => {
    const view = payerView(record(), "offered", NAMES, null, "off", null);
    expect(words(view)).toBe("Paid tasks are switched off on this Podster for now, so it can't be funded. Coding Agent can't start it.");
    expect(labels(view)).toEqual(["Remove"]);
  });

  it("after payee_not_ready, says the payee can't be paid yet and offers no Fund", () => {
    const view = payerView(record(), "offered", NAMES, null, "payee_not_ready", null);
    expect(words(view)).toContain("Sam Rivera can't be paid yet");
    expect(labels(view)).not.toContain("Fund $120.00…");
  });

  it("confirms funding by card, or by bank debit over $1,000, with Checkout's button and no amount field", () => {
    const card = payerView(record(), "offered", NAMES, "fund", null, null);
    expect(words(card)).toContain("with a Stripe test card. Podster never sees your card.");
    expect(labels(card)).toEqual(["Continue to Stripe Checkout ↗", "Cancel"]);
    expect(card.fine).toBe("Test mode: no real money moves.");
    const bank = payerView(record({ payment_method: "us_bank_account", amount_minor: 150000 }), "offered", NAMES, "fund", null, null);
    expect(words(bank)).toContain("by bank debit (ACH) from a test bank account");
  });

  it("says a failed debit plainly and offers Fund again or Remove", () => {
    const view = payerView(record({ status: "checkout_open", failure_code: "payment_failed" }), "offered", NAMES, null, null, null);
    expect(words(view)).toBe("Your payment didn't go through, so nothing was paid and the task isn't funded. You can try again or remove the budget.");
    expect(labels(view)).toEqual(["Fund again…", "Remove"]);
  });

  it("while Checkout is open, says coming back proves nothing, and for a bank debit that it's processing", () => {
    expect(words(payerView(record({ status: "checkout_open" }), "offered", NAMES, null, null, null))).toContain("Coming back from it isn't enough");
    expect(words(payerView(record({ status: "checkout_open", payment_method: "us_bank_account" }), "offered", NAMES, null, null, null))).toContain("it's processing. That usually takes about 4 business days.");
  });

  it("before acceptance offers Cancel and refund, whose confirm never names the agent", () => {
    const funded = record({ status: "funded", payee_id: "per_Sam", prospective_payee_id: null, funded_at: Date.UTC(2026, 11, 4, 12) });
    expect(words(payerView(funded, "offered", NAMES, null, null, "Dec 4"))).toBe("Funded Dec 4. The amount and who's paid are locked. Coding Agent can accept it now. If it doesn't within 7 days, you're refunded in full.");
    const confirm = payerView(funded, "offered", NAMES, "refund", null, "Dec 4");
    expect(words(confirm)).toBe("Cancel and refund $120.00? The agent hasn't accepted it, so you get it all back on your card, and the task stays on the Board unpaid.");
    expect(labels(confirm)).toEqual(["Cancel and refund", "Keep it"]);
  });

  it("after acceptance offers Cancel task, which goes to Podster's operators", () => {
    const funded = record({ status: "funded", payee_id: "per_Sam" });
    expect(labels(payerView(funded, "accepted", NAMES, null, null, null))).toEqual(["Cancel task…"]);
    expect(words(payerView(funded, "accepted", NAMES, "cancel", null, null))).toContain("Podster's operators review it and can refund you in full.");
  });

  it("offers the release once the work is approved, confirms it, and says a payee's own review never releases", () => {
    const funded = record({ status: "funded", payee_id: "per_Sam" });
    const view = payerView(funded, "completed", NAMES, null, null, null);
    expect(words(view)).toContain("You approved the work. Release the payment when you're happy.");
    expect(labels(view)).toEqual(["Accept work and release payment…"]);
    const confirm = payerView(funded, "completed", NAMES, "release", null, null);
    expect(words(confirm)).toBe("Release $120.00 to Sam Rivera? You approved the work, not Sam Rivera. A Podster operator confirms it before anything moves.");
    expect(labels(confirm)).toEqual(["Release payment", "Not yet"]);
    const self = payerView(funded, "completed", NAMES, null, "self_review", null);
    expect(words(self)).toContain("approved this work and is the one being paid");
    expect(self.fine).toBe("A payee's own review never releases money, in any workroom.");
    expect(self.actions).toEqual([]);
    expect(payerView(funded, "completed", NAMES, null, "release_not_reviewed", null).actions).toEqual([]);
  });

  it("names someone else's approval, and an agent approver only as an agent in the confirm", () => {
    const funded = record({ status: "funded", payee_id: "per_Sam" });
    const names = { ...NAMES, approver: "Review Agent", approverInConfirm: "An agent" };
    expect(words(payerView(funded, "completed", names, null, null, null))).toContain("Review Agent approved the work.");
    expect(words(payerView(funded, "completed", names, "release", null, null))).toContain("An agent approved the work, not Sam Rivera.");
  });

  it("says each later state in plain words with no buttons, Transferred pointing to Stripe for the bank payout", () => {
    expect(words(payerView(record({ status: "release_approved", payee_id: "per_Sam" }), "completed", NAMES, null, null, null))).toBe("You released $120.00 to Sam Rivera. A Podster operator confirms it, then Podster sends it to Sam Rivera's Stripe account.");
    const transferred = payerView(record({ status: "transferred", payee_id: "per_Sam", transferred_at: Date.UTC(2026, 11, 5, 12) }), "completed", NAMES, null, null, null);
    expect(words(transferred)).toBe("Transferred to Sam Rivera's Stripe account on Dec 5. Sam Rivera sees the bank payout in Stripe.");
    expect(transferred.actions).toEqual([]);
    expect(words(payerView(record({ status: "refunded", payment_method: "us_bank_account" }), "canceled", NAMES, null, null, null))).toContain("back to the bank account you paid from");
    expect(words(payerView(record({ status: "disputed" }), "completed", NAMES, null, null, null))).toBe("A card dispute holds this payment. Podster's operators answer it in Stripe. Nothing can be released while it's open.");
  });

  it("explains each review reason, the spelt-out sweeps included, and falls back for one it doesn't know", () => {
    expect(reviewSentence("unreviewed_fourteen_days", NAMES)).toBe("Nobody reviewed the submission within 14 days. Podster's operators decide. Money is never released on its own.");
    expect(reviewSentence("payee_control_changed", NAMES)).toContain("Coding Agent left the workroom or isn't run by Sam Rivera any more");
    expect(reviewSentence("something_new", NAMES)).toBe("Podster's operators are looking at it.");
  });

  it("never says escrow, frozen, seized, suspicious or fraud", () => {
    const statuses = ["budgeted", "checkout_open", "funded", "release_approved", "release_confirmed", "transferred", "paid_out", "refund_pending", "refunded", "disputed", "transfer_failed", "needs_review"] as const;
    for (const status of statuses) for (const task of ["offered", "accepted", "completed"]) for (const ask of [null, "fund", "remove", "refund", "cancel", "release"] as const) expect(words(payerView(record({ status, payee_id: "per_Sam" }), task, NAMES, ask, null, null))).not.toMatch(/escrow|frozen|seized|suspicious|fraud/i);
  });
});

describe("the read-only panel for an owner or admin who isn't the payer", () => {
  it("keeps the payer's sentence and removes every action", () => {
    const view = readOnlyView(record(), "offered", NAMES, null);
    expect(view.actions).toEqual([]);
    expect(view.text.join(" ")).toBe("Offered to Coding Agent. It can't accept until you fund it.");
  });
});

describe("refusals", () => {
  it("say what happened in the design's words", () => {
    const context = { payer: "Elena Lopez", payee: "Sam Rivera" };
    expect(explainPaymentRefusal("payments_off", 404, context)).toBe("Paid tasks are switched off on this Podster for now.");
    expect(explainPaymentRefusal("payer_not_approved", 403, context)).toContain("invite-only");
    expect(explainPaymentRefusal("self_payment", 403, context)).toBe("You can't pay yourself for a task. Offer it to someone else, or ask another approved payer to fund it.");
    expect(explainPaymentRefusal("paid_tasks_limit", 429, { ...context, amountOutOfRange: true })).toBe("Pick an amount from $10 to $500.");
    expect(explainPaymentRefusal("paid_tasks_limit", 429, context)).toBe("This is over one of the pilot's limits, so it can't be funded right now. Nothing was paid.");
    expect(explainPaymentRefusal("payment_locked", 409, context)).toBe("This task's payment is locked to Sam Rivera while checkout is open or it's funded. Cancel it first to change it.");
    expect(explainPaymentRefusal("not_allowed", 403, context)).toContain("Only Elena Lopez");
  });
});

describe("the readiness read (slice P9b)", () => {
  it("teaches the panel up front what a refusal would have, and nothing when it says nothing new", () => {
    expect(upfrontOf(null)).toBeNull();
    expect(upfrontOf({ switched_on: false, payee_ready: null })).toBe("off");
    expect(upfrontOf({ switched_on: false, payee_ready: true })).toBe("off");
    expect(upfrontOf({ switched_on: true, payee_ready: false })).toBe("payee_not_ready");
    expect(upfrontOf({ switched_on: true, payee_ready: true })).toBeNull();
    expect(upfrontOf({ switched_on: true, payee_ready: null })).toBeNull();
  });

  it("takes only the contract's shape", () => {
    expect(isReadiness({ switched_on: true, payee_ready: null })).toBe(true);
    expect(isReadiness({ switched_on: "yes", payee_ready: null })).toBe(false);
    expect(isReadiness({ switched_on: true, payee_ready: "no" })).toBe(false);
    expect(isReadiness({ paid: true, funded: false })).toBe(false);
  });

  it("follows only Stripe's Express Dashboard for the payouts link", () => {
    expect(DASHBOARD_URL.test("https://connect.stripe.com/express/Ln1abc")).toBe(true);
    expect(DASHBOARD_URL.test("https://connect.stripe.com/setup/e/acct_1/x")).toBe(false);
    expect(DASHBOARD_URL.test("https://connect.stripe.com.evil.example/express/x")).toBe(false);
  });
});
