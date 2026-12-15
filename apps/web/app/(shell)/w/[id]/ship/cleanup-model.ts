import type { AppServices, Environment, StorageCleanup } from "./services-model";

/**
 * The owner's cleanup window on a full managed database (issue 892; rulings 93 and 99 with its per-environment amendment;
 * MANAGED-SERVICES.md section 6 and MANAGED-SERVICES-BUILD.md section 15; apps/demo `svcFullNote()`). Display only: the room
 * decides every start again, in its order (archived, then suspended, then too soon), and Ship off isn't a refusal.
 */

export const ENVIRONMENTS: Environment[] = ["production", "preview"];
/** The demo's `SVC_SITE`: each site in a sentence. */
export const SITE: Record<Environment, string> = { production: "the live site", preview: "the previews" };
/** The demo's `SVC_ENVS[i][0]`: whose storage it is. */
const WHOSE: Record<Environment, string> = { production: "live site's", preview: "previews'" };
/** A person's next window may start a day after their last one on that environment (core's `CLEANUP_EVERY_MS`). */
export const CLEANUP_EVERY_MS = 24 * 60 * 60 * 1000;

/** Why a window can't open now, the server's order: archived, then suspended (known only from a refusal), then too soon. */
export type CleanupBlock = { kind: "archived" } | { kind: "suspended" } | { kind: "too_soon"; next: number };

/**
 * One environment's note: nothing; a window open (shown until it ends, even once the database has shrunk); or full, with why
 * a window can't open, or none. `full` names the databases at the cap, the app's `STORE` first.
 */
export type CleanupSide = { kind: "none" } | { kind: "open"; endsAt: number; full: string[] } | { kind: "full"; full: string[]; block: CleanupBlock | null };

/** The databases at the cap on that environment, its store first; disconnected ones count, as the content Worker counts them. */
export function fullOn(services: AppServices, environment: Environment): string[] {
  const full: string[] = [];
  if (services.store?.[environment]?.full === true) full.push("STORE");
  for (const service of services.services) if (service[environment].storage?.full === true) full.push(service.binding);
  return full;
}

/** The later of two kept windows for one environment: a start's answer the page's read hasn't caught up with yet. */
export function laterWindow(read: StorageCleanup | null, answered: StorageCleanup | null): StorageCleanup | null {
  if (answered === null) return read;
  if (read === null) return answered;
  return answered.started_at > read.started_at ? answered : read;
}

/**
 * Where one environment stands for this viewer. `retryAfter` is a refusal's `details.retry_after`, for an environment whose
 * current label has no kept window (a new preview slot) but whose day isn't over; `suspended` is an `app_suspended` refusal.
 */
export function cleanupSide({ services, environment, window, now, manages, archived, suspended, retryAfter }: { services: AppServices; environment: Environment; window: StorageCleanup | null; now: number; manages: boolean; archived: boolean; suspended: boolean; retryAfter: number | null }): CleanupSide {
  const full = fullOn(services, environment);
  if (window !== null && window.open && window.ends_at > now) return { kind: "open", endsAt: window.ends_at, full };
  if (full.length === 0) return { kind: "none" };
  if (!manages) return { kind: "full", full, block: null };
  if (archived) return { kind: "full", full, block: { kind: "archived" } };
  if (suspended) return { kind: "full", full, block: { kind: "suspended" } };
  const next = Math.max(window?.next_start_at ?? 0, retryAfter ?? 0);
  if (next > now) return { kind: "full", full, block: { kind: "too_soon", next } };
  return { kind: "full", full, block: null };
}

/** The demo's `svcMB`. */
export const megabytes = (bytes: number) => `${bytes >= 10e6 ? Math.round(bytes / 1e6) : Math.round(bytes / 1e5) / 10} MB`;

const dayNumber = (ms: number, timeZone: string | undefined) => {
  const parts = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "numeric", day: "numeric", timeZone }).formatToParts(new Date(ms));
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return Date.UTC(part("year"), part("month") - 1, part("day")) / 86_400_000;
};

/** "2:47 PM", in the viewer's own time once the page runs in their browser, and in UTC, said so, before then. */
export function clock(ms: number, timeZone: string | undefined): string {
  const text = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone }).format(new Date(ms));
  return timeZone === "UTC" ? `${text} UTC` : text;
}

/** "9:15 AM today", "9:15 AM tomorrow", "9:15 AM yesterday", or "9:15 AM on Dec 14". */
export function clockDay(ms: number, now: number, timeZone: string | undefined): string {
  const days = dayNumber(ms, timeZone) - dayNumber(now, timeZone);
  const day = days === 0 ? "today" : days === 1 ? "tomorrow" : days === -1 ? "yesterday" : `on ${new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone }).format(new Date(ms))}`;
  return `${clock(ms, timeZone)} ${day}`;
}

/** "ORDERS has reached 500 MB", "STORE and ORDERS have reached 500 MB". */
export const reached = (full: string[], cap: number) => `${full.join(" and ")} ${full.length === 1 ? "has" : "have"} reached ${megabytes(cap)}`;

/** The demo's words for each part of the note. `where` is the site's host where the page knows it. */
export const cleanupWords = {
  fullTitle: (environment: Environment) => `The ${WHOSE[environment]} storage is full`,
  fullBody: (what: string, where: string, suspended: boolean) =>
    `${what}, so the app on ${where} is paused until space is freed: every request that runs its code is refused, reads as well as writes, whichever database they'd use. ${suspended ? "Nothing is deleted." : "Static sites aren't affected, and nothing is deleted."} The app's own deletes need its code to run, so it can't make room itself.`,
  fullTail: (manages: boolean, blocked: boolean) => (!manages ? "The owner and admins can open a 30-minute cleanup window; members and agents can't." : blocked ? "" : "Open a 30-minute cleanup window so the app can delete data."),
  control: "Open a 30-minute cleanup window",
  askTitle: (environment: Environment) => `Open a 30-minute cleanup window on ${SITE[environment]}?`,
  askBody: (where: string) => `The app on ${where} runs again for 30 minutes, so it can delete data. Then Podster reads the site's size again, and if it's still full, the app is paused again. You can do this once a day for each site. Changes reach the site within about a minute.`,
  askGo: "Open cleanup window",
  openTitle: (environment: Environment, until: string) => `Cleanup window open on ${SITE[environment]} until ${until}`,
  openBody: (what: string | null, where: string, until: string) => `${what ? `${what}. ` : ""}Until ${until} the app on ${where} runs again, so it can delete data. Within about a minute of then, Podster reads its size again: if it's still full, the app is paused again.`,
  openMember: "Members and agents can't open one.",
  started: (environment: Environment, until: string) => `Cleanup window open on ${SITE[environment]} until ${until}. The app runs again within about a minute.`,
  archived: "A cleanup window can't open while the workroom is archived.",
  archivedLink: "Unarchive in Settings",
  suspended: "A cleanup window can't open while Podster's operators have the app suspended. Ask them about the suspension.",
  /** `last` is the next start less a day, the last start a person made on that environment; an operator's window doesn't count. */
  tooSoon: (environment: Environment, last: string, next: string) =>
    `The owner or an admin last opened a cleanup window on ${SITE[environment]} at ${last}, and they can open one once a day for each site; windows Podster's operators open don't count. You can open the next at ${next}. If it can't wait, Podster's operators can open one.`,
};

/** Where the site's app runs, in a sentence: the live site's own address where the page knows it. */
export const whereOf = (environment: Environment, liveHost: string | null) => (environment === "preview" ? "the preview host" : (liveHost ?? "the live site"));

/** What a refusal the note doesn't show as its own state means, in words. Each changes nothing, and says so. */
export function explainCleanupRefusal(environment: Environment, code: string, status: number): string {
  switch (code) {
    case "storage_not_full":
      return `The ${WHOSE[environment]} storage isn't full now, so no cleanup window opened. Nothing changed.`;
    case "not_allowed":
    case "not_a_participant":
      return "You can't open a cleanup window now: only the workroom's owner and admins can, while their place in their organization holds. Nothing changed.";
    case "standing_unknown":
      return "Podster couldn't check your place in your organization just now. Nothing changed. Try again in a minute.";
    case "not_found":
      return status === 404 ? "Cleanup windows aren't available on this Podster deployment. Nothing changed." : "Podster didn't open a cleanup window. Nothing changed.";
    default:
      return "Podster didn't open a cleanup window. Nothing changed.";
  }
}

/** The refusals the note shows as its own state, in place of the control, rather than as a message. */
export const SHOWN_AS_STATE = new Set(["workspace_archived", "app_suspended", "storage_cleanup_too_soon"]);

/** A too-soon refusal's `details.retry_after`, when the next may start, or null. */
export const retryAfterOf = (details: Record<string, unknown> | undefined): number | null => (details && typeof details.retry_after === "number" && Number.isFinite(details.retry_after) ? details.retry_after : null);
