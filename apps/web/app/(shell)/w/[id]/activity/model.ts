import { eventLabel } from "./event-labels";

export const eventsText = (count: number) => `${count} ${count === 1 ? "event" : "events"}`;

/** The words after the actor's name. A type this page doesn't know says "made a change", and the row shows the type under Technical details. */
export const eventVerb = eventLabel;

const AUDIT_ACTIONS: Record<string, string> = {
  "workspace.created": "Created this workroom",
  "workspace.renamed": "Renamed this workroom",
  "workspace.archived": "Archived this workroom",
  "workspace.unarchived": "Brought this workroom back",
  "workspace.brief_changed": "Changed the goal or context of",
  "workspace.tags_changed": "Changed the tags of",
  "workspace.plan_start_changed": "Changed the planning start of",
  "object.upload_created": "Started uploading a file to",
  "object.stored": "Uploaded a file to",
  "object.upload_dropped": "Dropped an unfinished upload, as its uploader could no longer upload, in",
  "object.scan_recorded": "Recorded a file's scan result in",
  "object.scan_expired": "Ended a file's scan, with no result in time, in",
  "object.removed": "Removed a file from",
  "object.upload_abandoned": "Cleared an unfinished upload from",
  "workspace.review_policy_changed": "Changed whether a person must review in",
  "owner.transferred": "Transferred ownership to",
  "owner.recovered": "Named as new owner",
  "owner.left_organization": "Recorded that the owner left:",
  "member.added": "Added",
  "member.revoked": "Revoked",
  "member.removal_recorded": "Recorded a removal of",
  "member.removal_cleared": "Cleared the removal of",
  "member.role_changed": "Changed the role of",
  "member.access_changed": "Changed the access of",
  "role.created": "Created role opening",
  "role.updated": "Changed role opening",
  "role.closed": "Closed role opening",
  "role.invited": "Invited to a role opening:",
  "role.invite_withdrawn": "Withdrew a role invite from",
  "role.invite_declined": "Turned down a role invite:",
  "role.claimed": "Claimed a role opening:",
  "role.claim_ended": "Ended a claim on a role opening:",
  "member.owner_consented": "Consented to the return of",
  "invitation.created": "Created invitation",
  "invitation.withdrawn": "Withdrew invitation",
  "output.defined": "Defined an expected output:",
  "output.updated": "Renamed an expected output:",
  "output.removed": "Removed an expected output:",
  "task.output_changed": "Changed the expected output of",
};

export const auditAction = (action: string) => AUDIT_ACTIONS[action] ?? action;

/** An ID from a URL, kept only if it could be one, so a typed URL can't reach the API as anything else. */
export const safeId = (value: string | string[] | undefined) => (typeof value === "string" && /^[\w-]{1,128}$/.test(value) ? value : null);

export const pageAfter = (value: string | string[] | undefined) => (typeof value === "string" && /^\d{1,15}$/.test(value) ? Number(value) : 0);

/** A room's own changes have no target to show, and "workspace" is an internal word. */
export const auditTarget = (action: string, target: string) => (action.startsWith("workspace.") ? null : target);

/** History's two layouts: what happened, and who works with whom. Anything else in a URL is the first. */
export type HistoryView = "list" | "map";
export const historyViewOf = (value: string | string[] | undefined): HistoryView => (value === "map" ? "map" : "list");

/** What "Show" narrows the feed to. The room's API has no such filter, so it narrows the pages this viewer has loaded. */
export type HistoryShow = "all" | "tasks" | "releases" | "team";
export const HISTORY_SHOW: { value: HistoryShow; label: string }[] = [
  { value: "all", label: "Everything" },
  { value: "tasks", label: "Tasks" },
  { value: "releases", label: "Releases" },
  { value: "team", label: "Team" },
];
export const historyShowOf = (value: string | string[] | null | undefined): HistoryShow => (HISTORY_SHOW.some((choice) => choice.value === value) ? (value as HistoryShow) : "all");

/** By the event type's own prefix, which is the API's constant, never anyone's words. A type in none of these shows under Everything only. */
const SHOW_PREFIXES: Record<Exclude<HistoryShow, "all">, string[]> = {
  tasks: ["task.", "merge.", "task_change.", "upstream_pr."],
  releases: ["release.", "preview.", "app.", "app_env.", "app_hostname.", "preview_hostname."],
  team: ["member.", "role.", "owner.", "invitation.", "relationship."],
};
export const inShow = (type: string, show: HistoryShow) => show === "all" || SHOW_PREFIXES[show].some((prefix) => type.startsWith(prefix));

/** Words for what "Show" kept, for empty and loaded lines. */
export const SHOW_NOUN: Record<Exclude<HistoryShow, "all">, string> = { tasks: "task events", releases: "release events", team: "team events" };

/** "1 release event", "2 release events", or plain events for Everything. */
export const showText = (count: number, show: HistoryShow) => (show === "all" ? eventsText(count) : `${count} ${count === 1 ? SHOW_NOUN[show].replace(/s$/, "") : SHOW_NOUN[show]}`);

const DAY = 86_400_000;
const LATER = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
const OLDER = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** The UTC day an event falls on. The server doesn't know the reader's zone, and the page must render the same on both sides. */
export const dayOf = (at: number) => Math.floor(at / DAY);

/** A day's heading, in UTC: Today, Yesterday, a weekday and date this year, or a date with its year. */
export function dayLabel(at: number, now: number) {
  const days = dayOf(now) - dayOf(at);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return new Date(at).getUTCFullYear() === new Date(now).getUTCFullYear() ? LATER.format(at) : OLDER.format(at);
}

/** Events in the order given, cut into runs by UTC day. */
export function byDay<T extends { created_at: number }>(events: T[]) {
  const days: { day: number; events: T[] }[] = [];
  for (const event of events) {
    const day = dayOf(event.created_at);
    const last = days.at(-1);
    if (last && last.day === day) last.events.push(event);
    else days.push({ day, events: [event] });
  }
  return days;
}
