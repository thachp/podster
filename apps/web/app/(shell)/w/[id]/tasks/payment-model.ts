/**
 * Paid tasks' screens (issue 846, slice P9; docs/spec/PAID-TASKS-SCREENS.md, decision 283). What the API answers and the
 * accepted wording for it. Nothing here decides anything: Rust does, and a screen shows the server's answer. Every sentence is
 * a fixed string with, at most, an amount from the record and a display name in body text. A task's title never appears
 * here, so agent-written text can't reach a money control or a confirmation.
 */

export const PAYMENT_STATUSES = ["budgeted", "checkout_open", "funded", "release_approved", "release_confirmed", "transferred", "paid_out", "refund_pending", "refunded", "disputed", "transfer_failed", "needs_review"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

/** `TaskPayment`, the whole record, for its payer, its payee, the room's owner and human admins, and operators. IDs, never names. */
export type TaskPayment = {
  id: string;
  task_id: string;
  status: PaymentStatus;
  version: number;
  amount_minor: number;
  currency: "usd";
  fee_minor: number;
  payment_method: "card" | "us_bank_account";
  payer_id: string;
  payee_id: string | null;
  payee_agent_id: string | null;
  prospective_payee_id: string | null;
  funded_at: number | null;
  failure_code: "payment_failed" | null;
  release_approved_by: string | null;
  release_approved_at: number | null;
  release_confirmed_by: string | null;
  release_confirmed_at: number | null;
  transferred_at: number | null;
  payout_status: string | null;
  refund_status: string | null;
  dispute_status: "open" | "won" | "lost" | null;
  review_reason: string | null;
  created_at: number;
  updated_at: number;
  /** When the record was set aside from its task after a refund before acceptance (PR 1157), or null for the record the task carries. Absent from an API older than that. */
  retired_at?: number | null;
};

/** `TaskPaymentSummary`: all anyone else who may read the task sees. */
export type TaskPaymentSummary = { paid: boolean; funded: boolean };

/** `PayoutStanding`: the signed-in person's own standing. States only. */
export type PayoutStanding = { payouts_approved: boolean; paid_tasks_payer: boolean; readiness: "none" | "pending" | "ready" | "restricted" };

/**
 * `TaskPaymentReadiness` (slice P9b): whether paid tasks are switched on here (`PAID_TASKS` on and the room private), and, for
 * the record's payer while it can still be funded, whether the person who'd be paid is approved and ready. No more than a
 * refusal would have said, so the panel can say it before the click instead of after.
 */
export type TaskPaymentReadiness = { switched_on: boolean; payee_ready: boolean | null };

export const isReadiness = (value: unknown): value is TaskPaymentReadiness =>
  typeof value === "object" && value !== null && typeof (value as TaskPaymentReadiness).switched_on === "boolean" && [true, false, null].includes((value as TaskPaymentReadiness).payee_ready);

/**
 * What the readiness read tells the panel up front, in the same terms a refusal teaches it: switched off, or a payee who
 * isn't ready. Null when the read didn't answer, or said nothing the panel doesn't already show; a refusal still teaches it.
 */
export function upfrontOf(readiness: TaskPaymentReadiness | null): Learned {
  if (!readiness) return null;
  if (!readiness.switched_on) return "off";
  if (readiness.payee_ready === false) return "payee_not_ready";
  return null;
}

/** A whole record, told from the two-flag summary the same read gives everyone else. */
export const isRecord = (value: unknown): value is TaskPayment =>
  typeof value === "object" && value !== null && typeof (value as TaskPayment).id === "string" && typeof (value as TaskPayment).version === "number" && (PAYMENT_STATUSES as readonly string[]).includes((value as TaskPayment).status);

/** `$120.00`, from US cents. USD only, so no currency code. */
export const usd = (minor: number) => `$${(minor / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The pilot's budget range, in cents (P5's `paid_tasks_limit`). */
export const MIN_BUDGET = 1000;
export const MAX_BUDGET = 50000;
/** Over this, Checkout takes a bank debit (ACH) and never a card (decision 281). */
export const CARD_LIMIT = 100000;

/** What a person typed, in cents, or null when it isn't an amount. "$120", "120.5" and "1,200" all read. */
export function parseBudget(text: string): number | null {
  const cleaned = text.replace(/[$,\s]/g, "");
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}
export const inRange = (cents: number | null) => cents !== null && cents >= MIN_BUDGET && cents <= MAX_BUDGET;

export const TEST_MODE_TITLE = "Stripe test mode: test cards only, no real money moves";

/** The demo's PAY_LABEL: the Payment property's words for the payer, the room's owner and admins, and the payee. */
export const PAY_LABEL: Record<PaymentStatus, string> = {
  budgeted: "Budget set · not funded",
  checkout_open: "Waiting for Stripe",
  funded: "Funded",
  release_approved: "Released · waiting for Podster",
  release_confirmed: "Confirmed · sending",
  transferred: "Transferred",
  paid_out: "Paid out",
  refund_pending: "Refund pending",
  refunded: "Refunded",
  disputed: "Held · payment dispute",
  transfer_failed: "Transfer failed",
  needs_review: "With Podster's operators",
};

export const paymentFailed = (record: Pick<TaskPayment, "status" | "failure_code">) => record.status === "checkout_open" && record.failure_code === "payment_failed";
export const payLabel = (record: Pick<TaskPayment, "status" | "failure_code">) => (paymentFailed(record) ? "Payment didn't go through" : PAY_LABEL[record.status]);
/** What a member, a guest or a coordinator sees: whether it's paid and funded, nothing more. */
export const summaryLabel = (summary: TaskPaymentSummary) => `Paid · ${summary.funded ? "funded" : "not funded"}`;

export const PAY_STEPS = ["Budget", "Funded", "Work approved", "You release", "Podster confirms", "Transferred", "Paid out"] as const;

/**
 * Where the seven-step strip is: steps before `at` are done, `now` is the current one, or -1 when none is. Transferred leaves
 * Paid out grey (decision 283, question 2) until Podster reads the payee's bank payout as paid and the record is `paid_out`.
 * Null for the states with no strip.
 */
export function stepsAt(status: PaymentStatus, taskStatus: string): { at: number; now: number } | null {
  const at = ({ budgeted: 0, checkout_open: 0, funded: taskStatus === "completed" ? 2 : 1, release_approved: 3, release_confirmed: 5, transferred: 6, paid_out: 7 } as Partial<Record<PaymentStatus, number>>)[status];
  if (at === undefined) return null;
  return { at, now: status === "transferred" || status === "paid_out" ? -1 : at };
}

/** Names the panel's sentences use. Display names only, already made plain; never a task title. */
export type PanelNames = {
  /** Who pays, for the read-only panel and the "{payer} pays" row. */
  payer: string;
  /** Who'd be paid: the locked payee, or who would be if it were funded now. Null when nobody can be named yet. */
  payee: string | null;
  /** The assignee, a person or an agent, for state text. "it" while nobody is assigned. */
  assignee: string;
  /** The assignee in a confirmation, where an agent's own name never goes: "The agent" for an agent. */
  assigneeInConfirm: string;
  /** Whether the assignee is an agent. */
  agentAssignee: boolean;
  /** Who approved the work, for the release step: "You", a display name, or null when the read doesn't say. */
  approver: string | null;
  /** The approver in a confirmation: "You", a person's name, or "An agent". */
  approverInConfirm: string | null;
};

/** The demo's PAY_WHY: why it's with Podster's operators, in the payer's words. */
export function reviewSentence(reason: string | null, names: Pick<PanelNames, "payee" | "assignee">) {
  const payee = names.payee ?? "the payee";
  switch (reason) {
    case "canceled_after_accept":
      return `You cancelled after ${names.assignee} accepted it, so Podster's operators review it. For now they can refund you in full; paying ${payee} from review comes later. Nothing happens on its own.`;
    case "payee_not_ready":
      return `${payee}'s payouts weren't ready when Podster went to transfer. Podster's operators review it: they can wait for ${payee} to fix it or refund you in full. The money never goes to anyone else.`;
    case "unreviewed_fourteen_days":
      return "Nobody reviewed the submission within 14 days. Podster's operators decide. Money is never released on its own.";
    case "funded_thirty_days":
      return "It was funded 30 days ago without a release or a refund. Podster's operators decide.";
    case "approval_revoked":
      return `${payee} isn't approved to be paid any more, so nothing was sent. Podster's operators review it: they can wait or refund you in full. The money never goes to anyone else.`;
    case "payment_failed_after_funding":
      return `Stripe says your payment didn't go through after all. Nothing was sent to ${payee}. Podster's operators look at it.`;
    case "payment_amount_mismatch":
      return "Stripe's record of your payment doesn't match the budget, so it wasn't counted as funded. Nothing was sent to anyone. Podster's operators look at it.";
    case "transfer_outcome_unknown":
      return `Podster couldn't confirm with Stripe whether the transfer to ${payee} went through. Podster's operators check it in Stripe. Nothing is sent twice.`;
    case "payout_unmatched_sixty_days":
      return `It was transferred to ${payee}'s Stripe account 60 days ago, and Podster hasn't seen it reach ${payee}'s bank. Podster's operators check it in Stripe.`;
    case "payee_control_changed":
      return `${names.assignee} left the workroom or isn't run by ${payee} any more, so nothing was sent. Podster's operators refund you in full. The money never goes to anyone else.`;
    default:
      return "Podster's operators are looking at it.";
  }
}

/** A confirm step the payer opened in the panel, or the budget form. Only one at a time. */
export type Ask = "budget" | "fund" | "remove" | "refund" | "cancel" | "release" | null;

/**
 * What a refusal taught the panel, or the readiness read said up front (slice P9b): the kill switch is off, the payee isn't
 * ready, or the release was refused for its review, which no read says. It changes what's offered until the record is read
 * again for a new version. The server decides again.
 */
export type Learned = "off" | "payee_not_ready" | "self_review" | "release_not_reviewed" | null;

export type PanelAction = "add" | "fund" | "change" | "remove" | "refund" | "cancel" | "release" | "checkout" | "confirm-remove" | "confirm-refund" | "confirm-cancel" | "confirm-release" | "back";
export type ActionView = { action: PanelAction; label: string; kind: "need" | "plain" | "ghost" };

/** One state of the panel: the strip, the amounts list, the sentences, a fine-print line, and the buttons. */
export type PanelView = {
  steps: { at: number; now: number } | null;
  amounts: boolean;
  text: string[];
  fine: string | null;
  actions: ActionView[];
};

const CARD_FUND = "You pay on Stripe's own page with a Stripe test card. Podster never sees your card. The task is funded once Podster reads the payment from Stripe.";
const BANK_FUND = "You pay on Stripe's own page by bank debit (ACH) from a test bank account. Podster never sees your bank details. A bank debit takes about 4 business days, and the task is funded only once it succeeds.";
export const SWITCHED_OFF = "Paid tasks are switched off on this Podster for now.";
export const INVITE_ONLY_PAYER = "Paid tasks are invite-only while Podster tries them. A Podster operator approves who can fund tasks.";
const CHECKOUT: ActionView = { action: "checkout", label: "Continue to Stripe Checkout ↗", kind: "need" };

const isBank = (record: Pick<TaskPayment, "payment_method" | "amount_minor">) => record.payment_method === "us_bank_account" || record.amount_minor > CARD_LIMIT;

/** A payee who isn't ready, as Checkout's `payee_not_ready` says it. Which of the two reasons isn't in the answer. */
export function notReadySentence(names: Pick<PanelNames, "payee" | "assignee" | "agentAssignee">) {
  if (names.payee === null) return names.agentAssignee ? `Podster can't tell who runs ${names.assignee} yet: it hasn't done anything in this workroom. You can fund it once it has.` : "The person doing it can't be paid yet. You can fund it once they're ready.";
  return `${names.payee} can't be paid yet: a Podster operator hasn't approved ${names.payee} for payouts, or ${names.payee} hasn't finished setting up payouts with Stripe. You can fund it once ${names.payee} is ready.`;
}

const fundedLine = (on: string | null) => (on ? `Funded ${on}.` : "Funded.");

/** Whether a task counts as accepted for the panel: anything past the offer. A refund before acceptance is the payer's own. */
const accepted = (taskStatus: string) => taskStatus === "accepted" || taskStatus === "submitted" || taskStatus === "completed";

/**
 * The payer's panel for a record (section 3 and 4 of the design). `ask` is the confirm the payer opened. The read-only panel
 * for an owner or admin who isn't the payer is this with every action removed (the architect's clarification of 2026-12-04).
 */
export function payerView(record: TaskPayment, taskStatus: string, names: PanelNames, ask: Ask, learned: Learned, fundedOn: string | null): PanelView {
  const steps = stepsAt(record.status, taskStatus);
  const amount = usd(record.amount_minor);
  const bank = isBank(record);
  const view = (text: string[], actions: ActionView[] = [], options: { amounts?: boolean; fine?: string | null; steps?: boolean } = {}): PanelView => ({ steps: options.steps === false ? null : steps, amounts: options.amounts ?? false, text, fine: options.fine ?? null, actions });
  const fundConfirm = () => view([bank ? BANK_FUND : CARD_FUND], [CHECKOUT, { action: "back", label: "Cancel", kind: "ghost" }], { amounts: true, fine: "Test mode: no real money moves." });
  const removeConfirm = () => view([`Remove the ${amount} budget? Nothing was paid, and the task stays as it is.`], [{ action: "confirm-remove", label: "Remove budget", kind: "need" }, { action: "back", label: "Keep it", kind: "ghost" }]);
  const disputed = () => view([`${bank ? "A bank dispute" : "A card dispute"} holds this payment. Podster's operators answer it in Stripe. Nothing can be released while it's open.`], [], { steps: false });

  if (record.status === "budgeted") {
    if (ask === "fund" && taskStatus === "offered" && learned === null && record.prospective_payee_id !== null) return fundConfirm();
    if (ask === "remove") return removeConfirm();
    const change: ActionView[] = learned === "off" ? [] : [{ action: "change", label: "Change budget", kind: "ghost" }];
    const remove: ActionView = { action: "remove", label: "Remove", kind: "ghost" };
    if (taskStatus !== "offered") return view(["Assign it next. Then fund it: nobody can start a paid task before it's funded."], [...change, remove], { amounts: true });
    if (learned === "off") return view([`Paid tasks are switched off on this Podster for now, so it can't be funded. ${names.assignee} can't start it.`], [remove], { amounts: true });
    if (learned === "payee_not_ready" || record.prospective_payee_id === null) return view([notReadySentence(names)], [...change, remove], { amounts: true });
    return view([`Offered to ${names.assignee}. It can't accept until you fund it.`], [{ action: "fund", label: `Fund ${amount}…`, kind: "need" }, ...change, remove], { amounts: true });
  }
  if (paymentFailed(record)) {
    if (ask === "remove") return removeConfirm();
    if (ask === "fund" && learned === null) return fundConfirm();
    return view(["Your payment didn't go through, so nothing was paid and the task isn't funded. You can try again or remove the budget."], [...(learned === null ? [{ action: "fund", label: "Fund again…", kind: "need" } as ActionView] : []), { action: "remove", label: "Remove", kind: "ghost" }]);
  }
  if (record.status === "checkout_open") {
    return view([bank ? `If you've paid by bank debit, it's processing. That usually takes about 4 business days. The task is funded once it succeeds, and ${names.assignee} can't start before then.` : "Stripe's Checkout page is open in another tab. Coming back from it isn't enough: the task is funded only when Podster reads the payment from Stripe itself."], [{ ...CHECKOUT, kind: "plain" }]);
  }
  if (record.status === "funded" && record.dispute_status === "open") return disputed();
  if (record.status === "funded" && !accepted(taskStatus)) {
    if (ask === "refund") return view([`Cancel and refund ${amount}? ${names.assigneeInConfirm} hasn't accepted it, so you get it all back ${bank ? "to your bank account" : "on your card"}, and the task stays on the Board unpaid.`], [{ action: "confirm-refund", label: "Cancel and refund", kind: "need" }, { action: "back", label: "Keep it", kind: "ghost" }]);
    return view([`${fundedLine(fundedOn)} The amount and who's paid are locked. ${names.assignee} can accept it now. If it doesn't within 7 days, you're refunded in full.`], [{ action: "refund", label: "Cancel and refund…", kind: "ghost" }], { amounts: true });
  }
  if (record.status === "funded" && taskStatus !== "completed") {
    if (ask === "cancel") return view([`Cancel it? ${names.assigneeInConfirm} already accepted, so nothing is refunded or paid on its own: Podster's operators review it and can refund you in full. Paying ${names.payee ?? "the payee"} from review comes later.`], [{ action: "confirm-cancel", label: "Cancel and ask Podster", kind: "need" }, { action: "back", label: "Keep it", kind: "ghost" }]);
    return view([`${fundedLine(fundedOn)} ${names.assignee} accepted it and is working. Asking for changes never moves money.`], [{ action: "cancel", label: "Cancel task…", kind: "ghost" }], { amounts: true });
  }
  if (record.status === "funded") {
    const payee = names.payee ?? "the payee";
    if (learned === "self_review") return { ...view([`${payee} approved this work and is the one being paid, so it can't be released. Ask someone else to review it first.`]), fine: "A payee's own review never releases money, in any workroom." };
    if (learned === "release_not_reviewed") return view(["This work was approved before Podster recorded reviews for payments, so it can't be released from here. Ask for changes and approve the new submission, or ask Podster's operators."]);
    if (learned === "off") return view(["You approved the work. Paid tasks are switched off on this Podster for now, so releases wait. Nothing is lost."]);
    if (ask === "release") return view([`Release ${amount} to ${payee}? ${names.approverInConfirm ?? "Someone"} approved the work, not ${payee}. A Podster operator confirms it before anything moves.`], [{ action: "confirm-release", label: "Release payment", kind: "need" }, { action: "back", label: "Not yet", kind: "ghost" }]);
    const approved = names.approver === null || names.approver === "You" ? "You approved the work." : `${names.approver} approved the work.`;
    return view([`${approved} Release the payment when you're happy. If nobody decides within 14 days of the submission, Podster's operators review it. Money is never released on its own.`], [{ action: "release", label: "Accept work and release payment…", kind: "need" }]);
  }
  const payee = names.payee ?? "the payee";
  switch (record.status) {
    case "release_approved":
      return view([`You released ${amount} to ${payee}. A Podster operator confirms it, then Podster sends it to ${payee}'s Stripe account.`]);
    case "release_confirmed":
      return view([`A Podster operator confirmed it. Podster is sending it to ${payee}'s Stripe account.`]);
    case "transferred":
      return view([`Transferred to ${payee}'s Stripe account${record.transferred_at !== null ? ` on ${dayOf(record.transferred_at)}` : ""}. ${payee} sees the bank payout in Stripe.`]);
    case "paid_out":
      return view([`Paid out: ${amount} reached ${payee}'s bank.`]);
    case "refund_pending":
      return view([`Refund of ${amount} pending. It shows Refunded once Podster reads the refund from Stripe.`], [], { steps: false });
    case "refunded":
      return view([`Refunded in full: ${amount} ${bank ? "back to the bank account you paid from" : "back on the card you paid with"}. This task isn't paid any more.`], [], { steps: false });
    case "disputed":
      return disputed();
    case "transfer_failed":
      return view([`The transfer to ${payee} failed. Podster's operators are on it, and only they can try again.`], [], { steps: false });
    case "needs_review":
      return view([reviewSentence(record.review_reason, names)], [], { steps: false });
    default:
      return view([]);
  }
}

/** The read-only panel: the payer's sentence for the state, no buttons, and "{payer} pays". */
export const readOnlyView = (record: TaskPayment, taskStatus: string, names: PanelNames, fundedOn: string | null, learned: Learned = null): PanelView => ({ ...payerView(record, taskStatus, names, null, learned, fundedOn), actions: [] });

export const readOnlyLine = (payer: string) => `${payer} is paying for this task. Only ${payer} can fund or release it.`;

/** A day such as "Dec 4", in one fixed locale so a test and a person read the same thing. */
export const dayOf = (at: number) => new Date(at).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** What a refusal means on the task's panel (section 8). `payee_not_ready` and the release refusals are said by the panel's state. */
export function explainPaymentRefusal(code: string, status: number, context: { payer: string; payee: string | null; amountOutOfRange?: boolean }) {
  if (status === 429 && code !== "paid_tasks_limit") return "Too many requests. Wait a minute and try again. Nothing changed.";
  switch (code) {
    case "payments_off":
      return SWITCHED_OFF;
    case "payer_not_approved":
      return INVITE_ONLY_PAYER;
    case "self_payment":
      return "You can't pay yourself for a task. Offer it to someone else, or ask another approved payer to fund it.";
    case "paid_tasks_limit":
      return context.amountOutOfRange ? "Pick an amount from $10 to $500." : "This is over one of the pilot's limits, so it can't be funded right now. Nothing was paid.";
    case "payment_locked":
      return `This task's payment is locked${context.payee ? ` to ${context.payee}` : ""} while checkout is open or it's funded. Cancel it first to change it.`;
    case "not_allowed":
      return `Only ${context.payer}, who paid for this task, can do this. Nothing changed.`;
    case "standing_unknown":
    case "provider_unavailable":
      return PROVIDER_UNAVAILABLE;
    case "payee_not_ready":
      return "The person who'd be paid isn't ready for payouts yet. Nothing was paid.";
    case "self_review":
      return "The payee approved this work, so it can't be released. Nothing moved.";
    case "release_not_reviewed":
      return "This work's approval wasn't recorded for payments, so it can't be released. Nothing moved.";
    case "not_found":
    case "task_not_found":
      return "This payment isn't there any more. Nothing changed.";
    case "invalid_argument":
      return "Check the amount and try again. Nothing changed.";
    default:
      return "That didn't work, and nothing changed.";
  }
}

export const PROVIDER_UNAVAILABLE = "Couldn't reach Stripe just now. Nothing changed. Try again in a minute.";
export const VERSION_CONFLICT = "This payment changed while you were looking. Nothing was done.";

/** Stripe's hosted pages, as the contract's patterns allow. Anything else is never opened. */
export const CHECKOUT_URL = /^https:\/\/checkout\.stripe\.com\//;
export const ONBOARDING_URL = /^https:\/\/connect\.stripe\.com\//;
/** A ready payee's fresh Express Dashboard login link (slice P9b): Stripe's Express Dashboard only. */
export const DASHBOARD_URL = /^https:\/\/connect\.stripe\.com\/express\//;
