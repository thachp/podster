import { usd, type TaskPayment } from "../../w/[id]/tasks/payment-model";

/**
 * "Payments to check", the operators' queue of paid tasks (issue 846, slice P9; PAID-TASKS-SCREENS.md section 7). IDs,
 * amounts and Stripe IDs only: never a name, an email or the work itself. What's offered is a hint from the record; Rust
 * decides each action again.
 */

/** `OperatorPayment`: one record, its room, and the Stripe IDs to find it in Stripe's Dashboard. */
export type OperatorPayment = {
  workspace_id: string;
  payment: TaskPayment;
  review_cause: string | null;
  stripe: { payment_intent_id: string | null; charge_id: string | null; transfer_id: string | null; payee_account_id: string | null };
};
export type OperatorPaymentList = { payments: OperatorPayment[]; next_cursor: string | null };

/** The queue's own cursor is opaque. Only what could be one is passed on; anything else starts from the top. */
export const CURSOR = /^[A-Za-z0-9_.~=-]{1,512}$/;
export const PAYMENT_ID = /^pay_[0-9a-f]{32}$/;
export const PERSON_ID = /^per_[A-Za-z0-9_-]{1,64}$/;

/** The demo's OPS_WHY: why a record in review is here, as one plain line after its code. */
export const OPS_WHY: Record<string, string> = {
  unreviewed_fourteen_days: "Not reviewed within 14 days of the submission.",
  funded_thirty_days: "Funded 30 days ago with no release or refund.",
  canceled_after_accept: "The payer cancelled after the agent accepted.",
  payee_not_ready: "The payee wasn't ready at transfer. Wait or refund.",
  approval_revoked: "The payee's approval was cleared after funding. Wait or refund.",
  payment_failed_after_funding: "Stripe reports the charge failed after funding. Check it in Stripe.",
  payment_amount_mismatch: "The charge doesn't match the budget. Check it in Stripe.",
  transfer_outcome_unknown: "A transfer may or may not exist. Check Stripe before anything else.",
  payee_control_changed: "The agent left or changed hands after funding. Refund.",
  dispute_lost: "Podster lost a payment dispute on this charge. Check in Stripe what it took back, and whether a transfer was made.",
  payout_unmatched_sixty_days: "Transferred 60 days ago, and no paid payout to the payee's bank carries it. Check the payee's payouts in Stripe.",
};

/** Why it's here, as a plain line. A review's code is shown beside it by the page. */
export function whyHere(item: OperatorPayment) {
  const { payment } = item;
  switch (payment.status) {
    case "release_approved":
      return "Payer released it. Confirm to transfer.";
    case "release_confirmed":
      return "Podster didn't hear back from Stripe about the transfer. Confirming again repeats the same transfer, never a second one.";
    case "transfer_failed":
      return "Stripe refused the transfer. Retry or refund.";
    case "disputed":
      return "Payment dispute open. Answer it in Stripe.";
    case "needs_review":
      return OPS_WHY[payment.review_reason ?? ""] ?? "Refund now, or leave it for review. Paying from review comes later.";
    default:
      return payment.dispute_status === "open" ? "Payment dispute open. Answer it in Stripe." : "";
  }
}

/** Causes that put the money in doubt: never taken back to funded (P8's resume refuses them). */
const MONEY_IN_DOUBT = new Set(["payment_failed_after_funding", "payment_amount_mismatch", "transfer_outcome_unknown", "refund_outcome_unknown", "refund_failed", "refunded_outside_podster", "refund_failed_after_success", "dispute_lost", "paid_after_close", "payout_unmatched_sixty_days"]);
/** Reasons an operator's refund refuses: an operator settles these in Stripe's Dashboard. */
const NO_REFUND = new Set(["payment_failed_after_funding", "payment_amount_mismatch", "transfer_outcome_unknown", "refund_outcome_unknown", "refunded_outside_podster", "dispute_lost", "payout_unmatched_sixty_days"]);
/** What a close can end, by its reason (P8b). A transfer whose outcome is unknown is settled first. */
const CLOSABLE = new Set(["refunded_outside_podster", "payment_failed_after_funding", "payment_amount_mismatch", "dispute_lost"]);

/**
 * What a remainder refund can take (slice P8c, ruling 68): a record in review, held for one of these, with a dispute recorded
 * lost. `refund_outcome_unknown` stays out: its attempt is still open.
 */
const REMAINDER_REASONS = new Set(["dispute_lost", "refunded_outside_podster", "refund_failed", "refund_failed_after_success"]);

/**
 * Whether the record might take a remainder refund: in review for one of those reasons, a dispute recorded lost, no transfer
 * made or held in Stripe's IDs, and no refund of Podster's under way. A hint only: Rust reads Stripe and decides. The queue's read
 * doesn't say whether a transfer attempt's outcome is unknown beyond `transfer_outcome_unknown`, or when a refused transfer was
 * last tried, so Rust's `transfer_unclear` (an hour after a refused attempt) is learned from its refusal.
 */
export function mayRefundRemainder(item: OperatorPayment) {
  const { payment } = item;
  return payment.status === "needs_review" && REMAINDER_REASONS.has(payment.review_reason ?? "") && payment.dispute_status === "lost" && payment.transferred_at === null && item.stripe.transfer_id === null && payment.refund_status !== "pending";
}

/** Whether the operator is this record's payer or payee: then another operator acts on it. */
export const ownPart = (payment: Pick<TaskPayment, "payer_id" | "payee_id">, me: string): "payer" | "payee" | null => (payment.payer_id === me ? "payer" : payment.payee_id === me ? "payee" : null);

export type OperatorAction = "confirm" | "refund" | "remainder" | "settle" | "resume" | "close";
export type Offer = { action: OperatorAction; label: string; primary: boolean };

/**
 * What the row offers, from the record. The server checks every rule again: a button here is only that the record might
 * allow it. Open in Stripe is a link, not an action, and the page adds it where there's a PaymentIntent to find.
 */
export function offersFor(item: OperatorPayment, me: string): Offer[] {
  const { payment } = item;
  const reason = payment.review_reason ?? "";
  const cause = item.review_cause ?? "";
  if (ownPart(payment, me)) return [];
  switch (payment.status) {
    case "release_approved":
      return [{ action: "confirm", label: "Confirm release", primary: true }, { action: "refund", label: "Refund", primary: false }];
    case "release_confirmed":
      return [{ action: "confirm", label: "Confirm again", primary: false }, { action: "settle", label: "Settle from Stripe", primary: false }];
    case "transfer_failed":
      return [{ action: "confirm", label: "Retry transfer", primary: false }, { action: "refund", label: "Refund", primary: false }];
    case "needs_review": {
      const offers: Offer[] = [];
      if (reason === "transfer_outcome_unknown") offers.push({ action: "settle", label: "Settle from Stripe", primary: false });
      if (mayRefundRemainder(item)) offers.push({ action: "remainder", label: "Refund the rest", primary: false });
      if (!NO_REFUND.has(reason) && !NO_REFUND.has(cause) && payment.refund_status !== "pending" && payment.dispute_status !== "open" && payment.dispute_status !== "lost") offers.push({ action: "refund", label: "Refund", primary: false });
      if (!MONEY_IN_DOUBT.has(reason) && !MONEY_IN_DOUBT.has(cause) && reason !== "payee_control_changed" && payment.refund_status === null && payment.dispute_status !== "open" && payment.dispute_status !== "lost") offers.push({ action: "resume", label: "Back to funded", primary: false });
      if (CLOSABLE.has(reason) && payment.dispute_status !== "open") offers.push({ action: "close", label: "Close as refunded", primary: false });
      return offers;
    }
    default:
      return [];
  }
}

/** Under a record that offers both: which one fits (ruling 69). Rust refuses the other. */
export const PICK_HINT = "Close fits when the lost disputes cover the charge; Refund the rest when they don't.";
export const needsPickHint = (offers: Offer[]) => offers.some((offer) => offer.action === "remainder") && offers.some((offer) => offer.action === "close");

export const RESUME_REASONS = ["payee_ready", "reviewed", "requested", "dispute_won", "other"] as const;
export const CLOSE_REASONS = ["reviewed", "loss_absorbed", "other"] as const;
export const FLAG_REASONS = ["pilot_invite", "reviewed", "requested", "fraud_suspected", "dispute", "pilot_ended", "other"] as const;

/** The inline confirm's one line, before anything is sent. The amount comes from the record, never anything else. */
export function confirmLine(action: OperatorAction, amount: number) {
  switch (action) {
    case "confirm":
      return `Transfer ${usd(amount)} to the payee's Stripe account? Podster checks the payment and the payee's account with Stripe first.`;
    case "refund":
      return `Refund ${usd(amount)} to the payer in full? Podster asks Stripe for one refund, and nothing else moves.`;
    case "remainder":
      return `Refund the payer what's left of the ${usd(amount)} charge: the charge less the lost dispute and any earlier refunds. The amount comes from Stripe's charge when you send, and Podster checks it again first. Nothing is transferred.`;
    case "settle":
      return "Record what Stripe holds for this transfer? Podster reads Stripe's list. Nothing is sent, reversed or refunded.";
    case "resume":
      return "Take it back to funded? The payer can release it again. Nothing moves now.";
    case "close":
      return "Close it as refunded? Podster checks that Stripe shows the payer has their money back. Nothing moves.";
  }
}

export const CONFIRM_BUTTON: Record<OperatorAction, string> = { confirm: "Confirm and transfer", refund: "Refund in full", remainder: "Refund the rest", settle: "Settle from Stripe", resume: "Back to funded", close: "Close as refunded" };

/** What the operator sees after the server answered, from the record it answered. */
export function saidAfter(action: OperatorAction, record: Pick<TaskPayment, "status">) {
  switch (action) {
    case "confirm":
      switch (record.status) {
        case "transferred":
          return "Confirmed. Podster created the transfer.";
        case "needs_review":
          return "Not transferred: the payee isn't ready. It stays here for review.";
        case "transfer_failed":
          return "Stripe refused the transfer. Nothing moved.";
        case "disputed":
          return "A payment dispute holds it. Nothing was transferred.";
        default:
          return "Confirmed. Podster is sending it.";
      }
    case "refund":
      return "Refund asked for. Podster shows Refunded once Stripe confirms.";
    case "remainder":
      return record.status === "refunded" ? "Refunded the rest. Stripe shows the payer has all their money back." : record.status === "needs_review" ? "Stripe didn't take the refund. Nothing moved, and it stays here for review." : "Refund of the rest asked for. Podster shows Refunded once Stripe shows the payer has all their money back.";
    case "settle":
      return record.status === "transferred" ? "Settled: Stripe holds the transfer, so it's recorded as transferred." : record.status === "transfer_failed" ? "Settled: Stripe holds no transfer, so it can be tried again." : "Settled. What Stripe holds is recorded, and it stays here for review.";
    case "resume":
      return "Back to funded. The payer releases it from here.";
    case "close":
      return "Closed as refunded. Nothing moved.";
  }
}

export const STRIPE_DOWN = "Couldn't reach Stripe. Nothing moved twice. Try again later.";

export function explainOperatorPaymentRefusal(code: string, status: number) {
  if (status === 429) return "Too many requests. Wait a minute and try again. Nothing changed.";
  switch (code) {
    case "payment_not_funded":
      return "Stripe hasn't confirmed the payment yet. Nothing moved.";
    case "payments_off":
      return "Paid tasks are switched off, so confirmations wait.";
    case "self_review":
      return "You're its payer or payee. Another operator confirms it.";
    case "payment_locked":
      return "This payment can't take that in its state now. Nothing moved.";
    case "transfer_unclear":
      return "Stripe's record of the transfer isn't clear yet. Nothing changed. Wait an hour and try again, or settle it in Stripe's Dashboard.";
    case "not_found":
      return "That payment isn't in the queue any more. Nothing changed.";
    case "not_allowed":
      return "Only another operator can change your own flags. Nothing changed.";
    case "invalid_argument":
      return "Check what you entered and try again. Nothing changed.";
    default:
      return "That didn't work, and nothing changed.";
  }
}

/** How long it's waited since it last changed, as the demo's Waiting column says it. */
export function waitingFor(updatedAt: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - updatedAt) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day" : `${days} days`;
}

/**
 * Under a record's state, for a record set aside from its task (`retired_at`, PAID-TASKS.md section 3.6): the task's own reads
 * show only the record it carries now, so an operator needs to tell this older funding from the task's current one. Null for
 * the record the task carries.
 */
export function setAsideLine(retiredAt: number | null | undefined, now: number) {
  if (typeof retiredAt !== "number") return null;
  const waited = waitingFor(retiredAt, now);
  return `Set aside from its task ${waited === "just now" ? waited : `${waited} ago`}, after a refund before acceptance. The task carries a newer record.`;
}

/**
 * Open in Stripe ↗: Stripe's test-mode Dashboard on a fixed host, built from the row's PaymentIntent ID, checked against the
 * contract's pattern. Never a URL the API or an agent supplied.
 */
export function stripeDashboardUrl(item: OperatorPayment) {
  const id = item.stripe.payment_intent_id;
  return id && /^pi_[A-Za-z0-9_]{1,250}$/.test(id) ? `https://dashboard.stripe.com/test/payments/${id}` : null;
}

/** Beside Reports in the operators' area (decision 283, question 7). Only for operators: anyone else finds no page here. */
export const operatorTabs = (current: "reports" | "payments") => [
  { href: "/moderation", label: "Reports", current: current === "reports" },
  { href: "/moderation/payments", label: "Payments to check", current: current === "payments" },
];
