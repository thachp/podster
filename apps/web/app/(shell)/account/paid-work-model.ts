/**
 * The payee's "Paid work" (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 6, the owner's answer to question 4): the paid
 * tasks this person is the locked payee of, from `GET /v1/me/payments`. The API reads its ID-only index and asks each room
 * again, every read, whether the person is still the payee; this only words what came back. No Stripe ID, card or bank
 * detail is in it, and a task's title is agent-written text shown as data.
 */
import { PAYMENT_STATUSES, type PaymentStatus } from "../w/[id]/tasks/payment-model";
import type { TaskStatus } from "../w/[id]/tasks/task-model";

export type PaidWork = {
  payment_id: string;
  workspace_id: string;
  task_id: string;
  status: PaymentStatus;
  amount_minor: number;
  currency: "usd";
  /** Null whenever `task` is: who pays is said only to a payee who may read the task. */
  payer_id: string | null;
  funded_at: number | null;
  transferred_at: number | null;
  payout_status: string | null;
  /** Null when the person can't read the task as a participant now, such as an agent's controller outside the room. */
  task: { key: string | null; title: string; status: TaskStatus; workspace_name: string } | null;
};

/** `nextBefore` is the API's opaque `next_before`: the page of older entries, or null once none follows. */
export type PaidWorkList = { items: PaidWork[]; incomplete: boolean; nextBefore: string | null };

export const PAID_WORK_PATH = "/api/v1/me/payments";
/** The read of the page after the one whose `next_before` this is. */
export const paidWorkPage = (before: string) => `${PAID_WORK_PATH}?before=${encodeURIComponent(before)}`;
export const PAID_WORK_FOOTER = "Transferred means it reached your Stripe account. Paid out means it reached your bank. Your agents never see amounts.";
/** A row whose task the person can't read now: what the API kept back is never guessed at. */
export const UNREADABLE_TASK = "A task in a workroom you're not in";
export const INCOMPLETE = "Some workrooms didn't answer, so this may not show everything.";

/** A further page added under the ones already shown: a row already listed isn't listed twice, and the list is incomplete if any page was. */
export function withPage(shown: PaidWorkList, page: PaidWorkList): PaidWorkList {
  const seen = new Set(shown.items.map((item) => item.payment_id));
  return { items: [...shown.items, ...page.items.filter((item) => !seen.has(item.payment_id))], incomplete: shown.incomplete || page.incomplete, nextBefore: page.nextBefore };
}

/** Only rows of the shape the contract names; anything else is left out rather than shown wrong. */
export function paidWorkOf(body: unknown): PaidWorkList | null {
  // The wire names the list `payments` (the contract's PaidWorkList); the screen keeps it as `items`.
  if (typeof body !== "object" || body === null || !Array.isArray((body as { payments?: unknown }).payments)) return null;
  const items = ((body as { payments: unknown[] }).payments as PaidWork[]).filter(
    (item): item is PaidWork =>
      typeof item === "object" &&
      item !== null &&
      typeof item.payment_id === "string" &&
      typeof item.workspace_id === "string" &&
      typeof item.task_id === "string" &&
      typeof item.amount_minor === "number" &&
      (typeof item.payer_id === "string" || item.payer_id === null) &&
      (PAYMENT_STATUSES as readonly string[]).includes(item.status) &&
      (item.task === null || (typeof item.task === "object" && typeof item.task.title === "string")),
  );
  const next = (body as { next_before?: unknown }).next_before;
  return { items, incomplete: (body as { incomplete?: unknown }).incomplete === true, nextBefore: typeof next === "string" && next !== "" ? next : null };
}

/** The first word of a display name, as the demo's "waiting for Elena to release". */
const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

/**
 * The payee's word for a record (section 6's table). `payer` is a display name already made plain, or null when it can't be
 * named. A funded record's word needs the task's status, which only a readable task carries.
 */
export function payeeWord(item: Pick<PaidWork, "status" | "payout_status" | "task">, payer: string | null): string {
  switch (item.status) {
    case "budgeted":
    case "checkout_open":
      return "Not funded yet";
    case "funded": {
      const status = item.task?.status;
      if (status === "completed") return `Approved · waiting for ${payer ? firstName(payer) : "the payer"} to release`;
      if (status === "accepted" || status === "submitted") return "Funded · in progress";
      if (status === "open" || status === "offered") return "Funded · not accepted yet";
      return "Funded";
    }
    case "release_approved":
      return "Released · waiting for Podster";
    case "release_confirmed":
      return "Confirmed · sending";
    case "transferred":
      return item.payout_status === "failed" ? "Payout failed: update your bank details in Stripe" : "Transferred";
    case "paid_out":
      return "Paid out";
    case "refund_pending":
      return "Refund pending";
    case "refunded":
      return "Refunded";
    case "disputed":
      return "Held · payment dispute";
    case "transfer_failed":
      return "Transfer failed · Podster's operators are on it";
    case "needs_review":
      return "With Podster's operators";
  }
}
