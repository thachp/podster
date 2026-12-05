import { describe, expect, it } from "vitest";
import { paidWorkOf, payeeWord, type PaidWork } from "./paid-work-model";

const task = (status: NonNullable<PaidWork["task"]>["status"]) => ({ key: "CO-1", title: "T", status, workspace_name: "Room" });
const word = (status: PaidWork["status"], over: Partial<PaidWork> = {}, payer: string | null = "Elena Lopez") => payeeWord({ status, payout_status: null, task: task("accepted"), ...over }, payer);

describe("Paid work (issue 846, slice P9b)", () => {
  it("words each record as section 6's table does, with Transferred never called final", () => {
    expect(word("budgeted")).toBe("Not funded yet");
    expect(word("checkout_open")).toBe("Not funded yet");
    expect(word("funded", { task: task("offered") })).toBe("Funded · not accepted yet");
    expect(word("funded", { task: task("open") })).toBe("Funded · not accepted yet");
    expect(word("funded", { task: task("accepted") })).toBe("Funded · in progress");
    expect(word("funded", { task: task("submitted") })).toBe("Funded · in progress");
    expect(word("funded", { task: task("completed") })).toBe("Approved · waiting for Elena to release");
    expect(word("funded", { task: task("completed") }, null)).toBe("Approved · waiting for the payer to release");
    expect(word("funded", { task: null })).toBe("Funded");
    expect(word("release_approved")).toBe("Released · waiting for Podster");
    expect(word("release_confirmed")).toBe("Confirmed · sending");
    expect(word("transferred")).toBe("Transferred");
    expect(word("transferred", { payout_status: "failed" })).toBe("Payout failed: update your bank details in Stripe");
    expect(word("paid_out")).toBe("Paid out");
    expect(word("refund_pending")).toBe("Refund pending");
    expect(word("refunded")).toBe("Refunded");
    expect(word("disputed")).toBe("Held · payment dispute");
    expect(word("transfer_failed")).toBe("Transfer failed · Podster's operators are on it");
    expect(word("needs_review")).toBe("With Podster's operators");
  });

  it("keeps only rows of the contract's shape, and refuses another shape outright", () => {
    const good = { payment_id: "pay_1", workspace_id: "ws_1", task_id: "tsk_1", status: "funded", amount_minor: 100, currency: "usd", payer_id: "per_p", funded_at: 1, transferred_at: null, payout_status: null, task: null };
    expect(paidWorkOf({ payments: [good, { ...good, status: "escrow" }, { ...good, amount_minor: "1" }, null], incomplete: false })).toEqual({ items: [good], incomplete: false });
    expect(paidWorkOf({ payments: "x" })).toBeNull();
    // A row whose task the payee can't read comes with no payer (PR 989's review), and is still shown.
    const unreadable = { ...good, payer_id: null, task: null };
    expect(paidWorkOf({ payments: [unreadable], incomplete: false })).toEqual({ items: [unreadable], incomplete: false });
    expect(paidWorkOf(null)).toBeNull();
  });
});
