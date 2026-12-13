import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundSignal, setUrl } from "@/test/next-navigation";
import type { TaskPayment } from "../../w/[id]/tasks/payment-model";
import { offersFor, waitingFor, type OperatorPayment } from "./payments-model";

const OPERATOR = "per_Op";
const state = vi.hoisted(() => ({ reply: null as unknown, asked: [] as string[], identity: true }));
vi.mock("@/lib/gateway/server", () => ({
  gatewayQuery: async (path: string) => {
    state.asked.push(path);
    return state.reply;
  },
  getIdentity: async () => (state.identity ? { ok: true, data: { id: "per_Op", org_id: "org_o", orgs: [], admin_orgs: [], inbox_unread: 0 } } : { ok: false, status: 500, code: "gateway_unavailable" }),
}));

const { default: PaymentsToCheck } = await import("./page");

const payment = (over: Partial<TaskPayment> = {}): TaskPayment => ({ id: `pay_${"1".repeat(32)}`, task_id: "tsk_9", status: "release_approved", version: 7, amount_minor: 25000, currency: "usd", fee_minor: 0, payment_method: "card", payer_id: "per_Payer", payee_id: "per_Payee", payee_agent_id: null, prospective_payee_id: null, funded_at: 1, failure_code: null, release_approved_by: "per_Payer", release_approved_at: 2, release_confirmed_by: null, release_confirmed_at: null, transferred_at: null, payout_status: null, refund_status: null, dispute_status: null, review_reason: null, created_at: 1, updated_at: Date.now() - 2 * 3_600_000, ...over });
const item = (over: Partial<TaskPayment> = {}, cause: string | null = null): OperatorPayment => ({ workspace_id: "ws_abc", payment: payment(over), review_cause: cause, stripe: { payment_intent_id: "pi_3Tq8x", charge_id: "ch_3Tq8x", transfer_id: null, payee_account_id: "acct_1Pz" } });
const show = async (params: Record<string, string> = {}) => render((await PaymentsToCheck({ searchParams: Promise.resolve(params) })) as ReactElement);

type Call = { url: string; method: string; body: unknown; key: string | null };
let sent: Call[];
let answer: () => Response;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  setUrl("/moderation/payments");
  state.asked.length = 0;
  state.identity = true;
  state.reply = { ok: true, data: { payments: [item()], next_cursor: null } };
  sent = [];
  answer = () => json(200, payment({ status: "transferred", version: 8 }));
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    sent.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(String(init.body)) : undefined, key: new Headers(init.headers).get("idempotency-key") });
    return answer();
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("Payments to check", () => {
  it.each([404, 403, 401, 500])("isn't there unless the read proved an operator, so a %i is not found too", async (status) => {
    state.reply = { ok: false, status, code: "not_found" };
    await expect(PaymentsToCheck({ searchParams: Promise.resolve({}) })).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("isn't there when the operator's own ID can't be read, so it never offers their own records", async () => {
    state.identity = false;
    await expect(PaymentsToCheck({ searchParams: Promise.resolve({}) })).rejects.toBeInstanceOf(NotFoundSignal);
  });

  it("disables the row's buttons while a send is in flight, so a double click transfers once", async () => {
    let release: (response: Response) => void = () => undefined;
    answer = () => new Promise<Response>((resolve) => (release = resolve)) as unknown as Response;
    await show();
    const row = screen.getAllByRole("row")[1];
    await userEvent.click(within(row).getByRole("button", { name: "Confirm release" }));
    const confirm = within(row).getByRole("button", { name: "Confirm and transfer" });
    await userEvent.dblClick(confirm);
    expect(confirm).toBeDisabled();
    expect(within(row).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(sent).toHaveLength(1);
    release(json(200, payment({ status: "transferred" })));
    expect(await within(row).findByText("Confirmed. Podster created the transfer.")).toBeInTheDocument();
  });

  it("sits beside Reports, and lists each payment by ID, amount and Stripe ID only", async () => {
    await show();
    expect(state.asked).toEqual(["/api/v1/operator/payments"]);
    const tabs = screen.getByRole("navigation", { name: "Operators" });
    expect(within(tabs).getByRole("link", { name: "Reports" })).toHaveAttribute("href", "/moderation");
    expect(within(tabs).getByRole("link", { name: "Payments to check" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("heading", { level: 1, name: "Payments to check" })).toBeInTheDocument();
    expect(screen.getByText("Test mode")).toBeInTheDocument();
    const row = screen.getAllByRole("row")[1];
    expect(row).toHaveTextContent(`pay_${"1".repeat(32)}`);
    expect(row).toHaveTextContent("ws_abc · tsk_9");
    expect(row).toHaveTextContent("pi_3Tq8x · ch_3Tq8x");
    expect(row).toHaveTextContent("$250.00");
    expect(row).toHaveTextContent("Released · waiting for Podster");
    expect(row).toHaveTextContent("Payer released it. Confirm to transfer.");
    expect(row).toHaveTextContent("2 hr");
    expect(row).not.toHaveTextContent("Set aside");
  });

  it("says under its state when a record was set aside from its task, so an operator tells it from the task's current one", async () => {
    state.reply = { ok: true, data: { payments: [item({ status: "needs_review", review_reason: "refund_failed", retired_at: Date.now() - 3 * 86_400_000 })], next_cursor: null } };
    await show();
    const state_ = within(screen.getAllByRole("row")[1]).getAllByRole("cell")[2];
    expect(state_).toHaveTextContent("Set aside from its task 3 days ago, after a refund before acceptance. The task carries a newer record.");
  });

  it("asks before the transfer, in one line in the row, then confirms with the record's version and a key", async () => {
    await show();
    const row = screen.getAllByRole("row")[1];
    await userEvent.click(within(row).getByRole("button", { name: "Confirm release" }));
    expect(row).toHaveTextContent("Transfer $250.00 to the payee's Stripe account? Podster checks the payment and the payee's account with Stripe first.");
    expect(sent).toEqual([]);
    await userEvent.click(within(row).getByRole("button", { name: "Confirm and transfer" }));
    expect(await within(row).findByText("Confirmed. Podster created the transfer.")).toBeInTheDocument();
    expect(sent[0]).toMatchObject({ url: `/api/v1/operator/payments/pay_${"1".repeat(32)}/confirm`, method: "POST", body: { version: 7 } });
    expect(sent[0].key).toBeTruthy();
  });

  it("says a payee who isn't ready leaves it here for review", async () => {
    answer = () => json(200, payment({ status: "needs_review", review_reason: "payee_not_ready" }));
    await show();
    const row = screen.getAllByRole("row")[1];
    await userEvent.click(within(row).getByRole("button", { name: "Confirm release" }));
    await userEvent.click(within(row).getByRole("button", { name: "Confirm and transfer" }));
    expect(await within(row).findByText("Not transferred: the payee isn't ready. It stays here for review.")).toBeInTheDocument();
  });

  it("says Stripe couldn't be reached on a 502, and Try again repeats the same attempt", async () => {
    answer = () => json(502, { error: { code: "provider_unavailable", message: "provider_unavailable" } });
    await show();
    const row = screen.getAllByRole("row")[1];
    await userEvent.click(within(row).getByRole("button", { name: "Confirm release" }));
    await userEvent.click(within(row).getByRole("button", { name: "Confirm and transfer" }));
    expect(await within(row).findByText(/Couldn't reach Stripe. Nothing moved twice./)).toBeInTheDocument();
    await userEvent.click(within(row).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].key).toBe(sent[0].key);
  });

  it("asks before the remainder refund, saying the amount comes from Stripe's charge and is checked again, then sends it with the version and a key", async () => {
    state.reply = { ok: true, data: { payments: [item({ status: "needs_review", review_reason: "dispute_lost", dispute_status: "lost", amount_minor: 9000 })], next_cursor: null } };
    let release: (response: Response) => void = () => undefined;
    answer = () => new Promise<Response>((resolve) => (release = resolve)) as unknown as Response;
    await show();
    const row = screen.getAllByRole("row")[1];
    expect(row).toHaveTextContent("Podster lost a payment dispute on this charge. Check in Stripe what it took back, and whether a transfer was made.");
    expect(row).not.toHaveTextContent("Nothing was transferred");
    expect(within(row).queryByRole("button", { name: "Refund" })).toBeNull();
    expect(within(row).getByRole("button", { name: "Close as refunded" })).toBeInTheDocument();
    expect(row).toHaveTextContent("Close fits when the lost disputes cover the charge; Refund the rest when they don't.");
    await userEvent.click(within(row).getByRole("button", { name: "Refund the rest" }));
    expect(row).toHaveTextContent("Refund the payer what's left of the $90.00 charge: the charge less the lost dispute and any earlier refunds. The amount comes from Stripe's charge when you send, and Podster checks it again first. Nothing is transferred.");
    expect(sent).toEqual([]);
    const confirm = within(row).getByRole("button", { name: "Refund the rest" });
    await userEvent.dblClick(confirm);
    expect(confirm).toBeDisabled();
    expect(within(row).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ url: `/api/v1/operator/payments/pay_${"1".repeat(32)}/refund-remainder`, method: "POST", body: { version: 7 } });
    expect(sent[0].key).toBeTruthy();
    release(json(200, payment({ status: "refund_pending", refund_status: "pending", dispute_status: "lost", version: 8 })));
    expect(await within(row).findByText("Refund of the rest asked for. Podster shows Refunded once Stripe shows the payer has all their money back.")).toBeInTheDocument();
  });

  it("says a refused remainder refund moved nothing", async () => {
    state.reply = { ok: true, data: { payments: [item({ status: "needs_review", review_reason: "refund_failed", dispute_status: "lost" })], next_cursor: null } };
    answer = () => json(409, { error: { code: "payment_locked", message: "payment_locked" } });
    await show();
    const row = screen.getAllByRole("row")[1];
    await userEvent.click(within(row).getByRole("button", { name: "Refund the rest" }));
    await userEvent.click(within(row).getByRole("button", { name: "Refund the rest" }));
    expect(await within(row).findByText("This payment can't take that in its state now. Nothing moved.")).toBeInTheDocument();
    expect(row).not.toHaveTextContent("Close fits when");
  });

  it("says a remainder refund refused as transfer_unclear moved nothing", async () => {
    state.reply = { ok: true, data: { payments: [item({ status: "needs_review", review_reason: "refund_failed", dispute_status: "lost" })], next_cursor: null } };
    answer = () => json(409, { error: { code: "transfer_unclear", message: "transfer_unclear" } });
    await show();
    const row = screen.getAllByRole("row")[1];
    await userEvent.click(within(row).getByRole("button", { name: "Refund the rest" }));
    await userEvent.click(within(row).getByRole("button", { name: "Refund the rest" }));
    expect(await within(row).findByText(/Stripe's record of the transfer isn't clear yet. Nothing changed./)).toBeInTheDocument();
  });

  it("offers an operator who is the payee of a lost-dispute record no remainder refund", async () => {
    state.reply = { ok: true, data: { payments: [item({ status: "needs_review", review_reason: "dispute_lost", dispute_status: "lost", payee_id: OPERATOR })], next_cursor: null } };
    await show();
    const row = screen.getAllByRole("row")[1];
    expect(row).toHaveTextContent("You're its payee. Another operator confirms it.");
    expect(within(row).queryByRole("button")).toBeNull();
    expect(row).not.toHaveTextContent("Close fits when");
  });

  it("offers an operator who is the payer or payee nothing, and says another operator confirms it", async () => {
    state.reply = { ok: true, data: { payments: [item({ payee_id: OPERATOR })], next_cursor: null } };
    await show();
    const row = screen.getAllByRole("row")[1];
    expect(row).toHaveTextContent("You're its payee. Another operator confirms it.");
    expect(within(row).queryByRole("button")).toBeNull();
  });

  it("shows a review's code with its plain line and a fixed-host Stripe link, and resumes only with a reason", async () => {
    state.reply = { ok: true, data: { payments: [item({ status: "needs_review", review_reason: "unreviewed_fourteen_days" })], next_cursor: "c_2" } };
    answer = () => json(200, payment({ status: "funded" }));
    await show();
    const row = screen.getAllByRole("row")[1];
    expect(row).toHaveTextContent("unreviewed_fourteen_days");
    expect(row).toHaveTextContent("Not reviewed within 14 days of the submission.");
    expect(within(row).getByRole("link", { name: "Open in Stripe ↗" })).toHaveAttribute("href", "https://dashboard.stripe.com/test/payments/pi_3Tq8x");
    await userEvent.click(within(row).getByRole("button", { name: "Back to funded" }));
    const confirm = within(row).getByRole("button", { name: "Back to funded" });
    expect(confirm).toBeDisabled();
    await userEvent.selectOptions(within(row).getByLabelText("Reason"), "reviewed");
    await userEvent.click(confirm);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: `/api/v1/operator/payments/pay_${"1".repeat(32)}/resume`, body: { version: 7, reason: "reviewed" } });
    expect(screen.getByRole("link", { name: "More payments" })).toHaveAttribute("href", "/moderation/payments?cursor=c_2");
  });

  it("adds a person by ID and sets a flag with a reason, but never offers the operator's own", async () => {
    answer = () => json(200, { person_id: "per_Sam", approved: true, reason: "pilot_invite", at: 1 });
    await show();
    const people = screen.getByRole("region", { name: "People in the pilot" });
    await userEvent.type(within(people).getByLabelText("Person ID"), "not-a-person");
    await userEvent.click(within(people).getByRole("button", { name: "Add" }));
    expect(within(people).getByRole("alert")).toHaveTextContent("That isn't a person's ID.");
    await userEvent.clear(within(people).getByLabelText("Person ID"));
    await userEvent.type(within(people).getByLabelText("Person ID"), "per_Sam");
    await userEvent.click(within(people).getByRole("button", { name: "Add" }));
    await userEvent.selectOptions(within(people).getByLabelText("Reason for payouts"), "pilot_invite");
    await userEvent.click(within(people).getAllByRole("button", { name: "Approve" })[0]);
    expect(await within(people).findByText("Payouts: approved")).toBeInTheDocument();
    expect(sent[0]).toMatchObject({ url: "/api/v1/operator/people/per_Sam/payouts", body: { approved: true, reason: "pilot_invite" } });
    await userEvent.type(within(people).getByLabelText("Person ID"), OPERATOR);
    await userEvent.click(within(people).getByRole("button", { name: "Add" }));
    expect(people).toHaveTextContent("You. Another operator changes your flags.");
  });

  it("has no axe violations", async () => {
    const { container } = await show();
    const results = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});

describe("what a row offers", () => {
  it("never offers a refund or a resume where the money is in doubt, and settles an unknown transfer", () => {
    const doubt = offersFor(item({ status: "needs_review", review_reason: "transfer_outcome_unknown" }, "payment_failed_after_funding"), OPERATOR).map((offer) => offer.action);
    expect(doubt).toEqual(["settle"]);
    expect(offersFor(item({ status: "needs_review", review_reason: "refunded_outside_podster" }), OPERATOR).map((offer) => offer.action)).toEqual(["close"]);
    expect(offersFor(item({ status: "needs_review", review_reason: "payee_control_changed" }), OPERATOR).map((offer) => offer.action)).toEqual(["refund"]);
    // A transfer whose payout never matched ("Paid out"): the money left Podster, so nothing is offered; operators look in Stripe.
    expect(offersFor(item({ status: "needs_review", review_reason: "payout_unmatched_sixty_days" }), OPERATOR)).toEqual([]);
    expect(offersFor(item({ status: "transfer_failed" }), OPERATOR).map((offer) => offer.label)).toEqual(["Retry transfer", "Refund"]);
    expect(offersFor(item({ status: "release_confirmed" }), OPERATOR).map((offer) => offer.label)).toEqual(["Confirm again", "Settle from Stripe"]);
    expect(offersFor(item({ status: "disputed" }), OPERATOR)).toEqual([]);
    // A dispute recorded lost (slice P8c): never a refund in full, which the API refuses, but the remainder refund where no
    // transfer was made. A lost dispute is still the close's too, for when the disputes cover the whole charge.
    expect(offersFor(item({ status: "needs_review", review_reason: "refund_failed", dispute_status: "lost" }), OPERATOR).map((offer) => offer.action)).toEqual(["remainder"]);
    expect(offersFor(item({ status: "needs_review", review_reason: "refund_failed" }), OPERATOR).map((offer) => offer.action)).toEqual(["refund"]);
    expect(offersFor(item({ status: "needs_review", review_reason: "dispute_lost", dispute_status: "lost" }), OPERATOR).map((offer) => offer.action)).toEqual(["remainder", "close"]);
  });

  it("offers the remainder refund only in review, with a dispute recorded lost, no transfer and no refund under way", () => {
    const offers = (over: Partial<TaskPayment>, stripe: Partial<OperatorPayment["stripe"]> = {}) => {
      const base = item({ status: "needs_review", review_reason: "dispute_lost", dispute_status: "lost", ...over });
      return offersFor({ ...base, stripe: { ...base.stripe, ...stripe } }, OPERATOR).map((offer) => offer.action);
    };
    for (const reason of ["dispute_lost", "refunded_outside_podster", "refund_failed", "refund_failed_after_success"]) expect(offers({ review_reason: reason })).toContain("remainder");
    expect(offers({ review_reason: "refund_outcome_unknown" })).not.toContain("remainder");
    expect(offers({ review_reason: "transfer_outcome_unknown" })).not.toContain("remainder");
    expect(offers({ review_reason: "payee_not_ready" })).not.toContain("remainder");
    expect(offers({ dispute_status: "won" })).not.toContain("remainder");
    expect(offers({ dispute_status: "open" })).not.toContain("remainder");
    expect(offers({ dispute_status: null })).not.toContain("remainder");
    expect(offers({ transferred_at: 5 })).not.toContain("remainder");
    expect(offers({}, { transfer_id: "tr_1Pz" })).not.toContain("remainder");
    expect(offers({ refund_status: "pending" })).not.toContain("remainder");
    expect(offers({ refund_status: "failed" })).toContain("remainder");
    expect(offersFor(item({ status: "refund_pending", review_reason: null, dispute_status: "lost" }), OPERATOR)).toEqual([]);
    expect(offersFor(item({ status: "needs_review", review_reason: "dispute_lost", dispute_status: "lost", payer_id: OPERATOR }), OPERATOR)).toEqual([]);
  });

  it("says how long it's waited", () => {
    expect(waitingFor(0, 30_000)).toBe("just now");
    expect(waitingFor(0, 40 * 60_000)).toBe("40 min");
    expect(waitingFor(0, 26 * 3_600_000)).toBe("1 day");
  });
});
