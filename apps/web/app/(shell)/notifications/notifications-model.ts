/**
 * The person's own notifications (issue 790): mentions, review requests and approvals, kept 90 days. Apart from Today, the
 * short briefing, and a workroom's History, its whole log. Items are IDs only, and the API has already asked each room
 * whether this person may still see each one, so this only words and links what came back.
 */

export type NotificationKind = "mention" | "review_request" | "approval";

export type NotificationItem = {
  id: string;
  kind: NotificationKind;
  workspace_id: string;
  task_id: string | null;
  release_id: string | null;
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
  return page.items.filter((item) => (item.kind === "approval" ? !!item.release_id : (item.kind === "mention" || item.kind === "review_request") && !!item.task_id));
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
  }
}

/** Where the item leads, and what the link says. The room still decides what opens there. */
export function linkOf(item: NotificationItem): { href: string; label: string } {
  const room = `/w/${encodeURIComponent(item.workspace_id)}`;
  if (item.kind === "approval") return { href: `${room}/ship`, label: "Open Ship" };
  const task = `${room}/tasks/${encodeURIComponent(item.task_id ?? "")}`;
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
      return "Nothing for you right now. Mentions, review requests and approvals show here.";
  }
}

/** What a mark answered, in words. Marking never changes the work, so a refusal changes nothing there either. */
export function explainMarkRefusal(status: number) {
  if (status === 429) return "Too many changes at once. Wait a moment and try again.";
  return "That didn't save. Nothing changed. Try again.";
}
