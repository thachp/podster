/**
 * The person's own notifications (issue 790): mentions, review requests and approvals, kept 90 days. Apart from Today, the
 * short briefing, and a workroom's History, its whole log. Items are IDs only, and the API has already asked each room
 * whether this person may still see each one, so this only words and links what came back.
 */

import { pageHref } from "../w/[id]/ideas/model";

export type NotificationKind = "mention" | "review_request" | "approval" | PaymentNoticeKind | typeof WORK_LOG_REVIEW | IdeaNoticeKind | typeof TEST_REPORT;

/**
 * An agent's work-log draft waits for the person who controls it to check it before anyone else sees it (issue 980). The API
 * returns one only to that person, and only while the draft may still be shared; its link opens the task's Review work log
 * page (the demo's `#k-wlog`), and Today shows it as a card rather than an update.
 */
export const WORK_LOG_REVIEW = "work_log_review";

/**
 * A paid task's decisions for its payer (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 3, question 5): fund it, release
 * it, or a payment that didn't go through. The API returns one only to the record's payer, and only while it still applies.
 * Each names its task; none moves money, and its link only opens the task.
 */
export const PAYMENT_NOTICE_KINDS = ["payment_fund", "payment_release", "payment_failed"] as const;
export type PaymentNoticeKind = (typeof PAYMENT_NOTICE_KINDS)[number];
export const isPaymentNotice = (kind: string): kind is PaymentNoticeKind => (PAYMENT_NOTICE_KINDS as readonly string[]).includes(kind);

/** The demo's `payCard` kind line, for each payment notice. */
export const PAYMENT_HEADLINE: Record<PaymentNoticeKind, string> = {
  payment_fund: "Paid task · fund it before work starts",
  payment_release: "Paid task · work approved",
  payment_failed: "Paid task · payment didn't go through",
};

/**
 * Ideas (issue 919, IDEAS.md sections 11.3 and 11.5): a new idea for those who triage the room, and what became of one for
 * its sender. Each names its idea (`idea_id`), never a task, and the API shows `idea_submitted` only to someone who still
 * triages there and an outcome only to the sender while they may read it. Architect ruling 110: these show in Notifications
 * and the Sidebar's count, and the outcomes nowhere else; each link opens the idea on the room's Ideas page, which asks the
 * room again.
 */
export const IDEA_NOTICE_KINDS = ["idea_submitted", "idea_accepted", "idea_rejected", "idea_duplicate", "idea_reopened"] as const;
export type IdeaNoticeKind = (typeof IDEA_NOTICE_KINDS)[number];
export const isIdeaNotice = (kind: string): kind is IdeaNoticeKind => (IDEA_NOTICE_KINDS as readonly string[]).includes(kind);

/** What each Ideas notice says. An outcome is the sender's own idea; a new one names who sent it. */
const IDEA_HEADLINE: Record<Exclude<IdeaNoticeKind, "idea_submitted">, string> = {
  idea_accepted: "Your idea was accepted",
  idea_rejected: "Your idea was rejected",
  idea_duplicate: "Your idea was marked a duplicate",
  idea_reopened: "Your idea was reopened",
};

/**
 * Someone else filed a test report on a task the person asked for (issue 976, TESTING.md section 9.4). It names the task,
 * with the reporter as the actor, and no result: IDs only. The API shows it only while the person is still the task's
 * requester and may read its reports. Architect ruling 110: Notifications and the count show it, and Today as a neutral card
 * that isn't counted, since it asks for nothing.
 */
export const TEST_REPORT = "test_report";

/**
 * Every kind this page shows, and so the only kinds it asks the API for (`kinds`), so a page, Today's updates and the
 * Sidebar's count hold only these, and a later page means more of them. Since ruling 110 that's every kind the API has.
 * It narrows the person's own items and widens nothing.
 */
export const SHOWN_KINDS: readonly NotificationKind[] = ["mention", "review_request", "approval", WORK_LOG_REVIEW, ...PAYMENT_NOTICE_KINDS, ...IDEA_NOTICE_KINDS, TEST_REPORT];
/** The `kinds` query value every notifications read here sends. */
export const KINDS_PARAM = SHOWN_KINDS.join(",");

export type NotificationItem = {
  id: string;
  kind: NotificationKind;
  workspace_id: string;
  task_id: string | null;
  release_id: string | null;
  /** An Ideas notice's idea; null, or absent from an older answer, for every other kind. */
  idea_id?: string | null;
  actor_id: string;
  created_at: number;
  read: boolean;
  done: boolean;
};

export type NotificationPage = { items: NotificationItem[]; incomplete: boolean; next_before?: number };

export type NotificationView = "inbox" | "unread" | "done";

export const VIEWS: { view: NotificationView; label: string }[] = [
  { view: "inbox", label: "Inbox" },
  { view: "unread", label: "Unread" },
  { view: "done", label: "Done" },
];

/** A view from the address, which anyone can type: anything else is the inbox. */
export const viewOf = (value: unknown): NotificationView => (value === "unread" || value === "done" ? value : "inbox");

/** A cursor from the address: a positive whole number, or none. */
export const beforeOf = (value: unknown): number | null => (typeof value === "string" && /^[1-9]\d{0,15}$/.test(value) ? Number(value) : null);

/** Items a page shows. */
export const PAGE_SIZE = 20;
/** Reads one render makes at most, while a page comes back short with a cursor. */
export const MAX_READS = 3;

/** The gateway path for one page. */
export function pagePath(view: NotificationView, before: number | null) {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (view !== "inbox") query.set("view", view);
  if (before !== null) query.set("before", String(before));
  query.set("kinds", KINDS_PARAM);
  return `/api/v1/notifications?${query}`;
}

/** This page's address, for a view and an older page. */
export function hrefOf(view: NotificationView, before: number | null = null) {
  const query = new URLSearchParams();
  if (view !== "inbox") query.set("view", view);
  if (before !== null) query.set("before", String(before));
  const search = query.toString();
  return search ? `/notifications?${search}` : "/notifications";
}

/** Only kinds this page knows, with the IDs a link needs, are shown; anything else is left out rather than guessed at. */
export function shownItems(page: NotificationPage): NotificationItem[] {
  return page.items.filter((item) => SHOWN_KINDS.includes(item.kind) && (item.kind === "approval" ? !!item.release_id : isIdeaNotice(item.kind) ? !!item.idea_id : !!item.task_id));
}

/** The headline, in the demo's words where it has them ("Ready for you to check"). */
export function headlineOf(item: NotificationItem, actor: string) {
  switch (item.kind) {
    case "review_request":
      return "Ready for you to check";
    case "mention":
      return `${actor} mentioned you`;
    case "approval":
      return "A release waits for your approval";
    case WORK_LOG_REVIEW:
      return "A work log to check before it's shared";
    case TEST_REPORT:
      return `${actor} filed a test report`;
    case "idea_submitted":
      return `A new idea from ${actor}`;
    case "idea_accepted":
    case "idea_rejected":
    case "idea_duplicate":
    case "idea_reopened":
      return IDEA_HEADLINE[item.kind];
    default:
      return PAYMENT_HEADLINE[item.kind];
  }
}

/** Where the item leads, and what the link says. The room still decides what opens there. */
export function linkOf(item: NotificationItem): { href: string; label: string } {
  const room = `/w/${encodeURIComponent(item.workspace_id)}`;
  if (item.kind === "approval") return { href: `${room}/ship`, label: "Open Ship" };
  // An idea opens in the Ideas page's Sheet: a new one from the inbox, the sender's own under Your ideas.
  if (item.kind === "idea_submitted") return { href: pageHref(item.workspace_id, { idea: item.idea_id ?? null }), label: "Review idea" };
  if (isIdeaNotice(item.kind)) return { href: pageHref(item.workspace_id, { tab: "mine", idea: item.idea_id ?? null }), label: "Open your idea" };
  const task = `${room}/tasks/${encodeURIComponent(item.task_id ?? "")}`;
  if (isPaymentNotice(item.kind)) return { href: task, label: "Open" };
  if (item.kind === WORK_LOG_REVIEW) return { href: `${task}/work-log`, label: "Review work log" };
  if (item.kind === TEST_REPORT) return { href: task, label: "Open task" };
  return item.kind === "review_request" ? { href: task, label: "Review it" } : { href: task, label: "Open the task" };
}

/** What an empty view says. */
export function emptyOf(view: NotificationView) {
  switch (view) {
    case "unread":
      return "Nothing unread.";
    case "done":
      return "Nothing marked done in the last 90 days.";
    default:
      return "Nothing for you right now. Mentions, review requests, approvals, test reports and ideas show here.";
  }
}

/** What a mark answered, in words. Marking never changes the work, so a refusal changes nothing there either. */
export function explainMarkRefusal(status: number) {
  if (status === 429) return "Too many changes at once. Wait a moment and try again.";
  return "That didn't save. Nothing changed. Try again.";
}
