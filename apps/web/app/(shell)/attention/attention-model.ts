import type { Task } from "../w/[id]/tasks/task-model";

export type InboxEvent = { seq: number; event_id: string; workspace_id: string; type: string; task_id: string | null; actor_id: string | null; created_at: number };
export type Inbox = { events: InboxEvent[]; acked_seq: number; unread: number; dropped: number };
export type RoomEntry = { workspace_id: string; workspace_name: string; role: string; status?: string | null };

export type ReviewItem = { workspace: string; workspaceName: string; task: Task };

/**
 * A release awaiting a person's approval, as `listReleaseApprovals` gives it (M6 step 10(b)). IDs, a commit and a time
 * only. M8 step 9 adds, for a release made from a preview, the preview release, its exact build, when that build reached
 * the preview, its storage warning, whether the preview now shows another build, and Podster's fixed words for both
 * (`podster_core::preview_build`). Each is null for a release not made from one, and absent from an older answer.
 */
export type ReleaseApproval = {
  id: string;
  task_id: string | null;
  commit_sha: string;
  state: "awaiting_approval";
  requested_by: string;
  requested_at: number;
  from_preview?: string | null;
  build_id?: string | null;
  preview_served_at?: number | null;
  storage_warning?: boolean | null;
  preview_replaced?: boolean | null;
  preview_notice?: string | null;
  storage_notice?: string | null;
  /**
   * Decision 277: the app variables' version the release was asked under, which approving sends back, and what differs
   * from the live release by name; a rollback's also names the version it goes back to. Absent from an older answer.
   */
  env_version?: number;
  env_static?: boolean | null;
  env_changes?: { added: string[]; changed: string[]; removed: string[] } | null;
  rollback_env_version?: number | null;
  rollback_env?: { names: string[]; changed_since: string[]; removed_since: string[]; added_since: string[] } | null;
  /** Issue 892, slice 2 (decision 279): the managed services' version the release was asked under, which approving sends back. */
  services_version?: number;
  /**
   * Issue 892 (decision 279): which databases what would go live is bound to that the live release isn't, and the other way
   * round, by binding name only; `services_switch` true for a rollback that, by the room's rows now, switches back to the
   * kept script, so the names are what that script had (slice 4). Absent from an older answer.
   */
  services_changes?: { added: string[]; removed: string[]; repointed?: string[]; not_ready?: string[] } | null;
  services_switch?: boolean;
};

/**
 * What approving sends: the build for a release made from a preview, and the app variables' and managed services' versions
 * where the answer names them.
 */
export function approvalBody(release: ReleaseApproval): { build?: string; env_version?: number; services_version?: number } | undefined {
  const build = approvalBuild(release);
  const body = {
    ...(build !== null ? { build } : {}),
    ...(typeof release.env_version === "number" ? { env_version: release.env_version } : {}),
    ...(typeof release.services_version === "number" ? { services_version: release.services_version } : {}),
  };
  return Object.keys(body).length > 0 ? body : undefined;
}

const list = (names: string[]) => names.join(", ");

/**
 * What the release's app variables will be, in words, or null when there's nothing to say (decision 277). Names only,
 * never a value. A release known to be static gets none. A rollback that switches to the kept script serves the values
 * that release had, so it is described by those; one that uploads again gets today's, as any release does.
 */
export function envChangeWords(release: ReleaseApproval): string | null {
  if (release.env_static === true) return "App variables: none. A static site gets no variables.";
  const kept = release.rollback_env;
  if (kept) {
    const since = [
      kept.changed_since.length ? `${list(kept.changed_since)} changed since` : null,
      kept.removed_since.length ? `${list(kept.removed_since)} removed since` : null,
      kept.added_since.length ? `${list(kept.added_since)} added since, which it won't get` : null,
    ].filter(Boolean);
    const had = kept.names.length ? `the variables that release had: ${list(kept.names)}` : "that release's variables, which were none";
    return `App variables: going back restores ${had}${since.length ? ` (${since.join("; ")})` : ""}. If Podster has to upload it again, it gets today's variables instead.`;
  }
  const changes = release.env_changes;
  if (!changes) return null;
  const parts = [
    changes.added.length ? `adds ${list(changes.added)}` : null,
    changes.changed.length ? `changes ${list(changes.changed)}` : null,
    changes.removed.length ? `removes ${list(changes.removed)}` : null,
  ].filter(Boolean);
  if (!parts.length) return null;
  return `App variables: this release ${parts.join("; ")}${release.env_static === false ? "" : ", if it carries code; a static site gets none"}.`;
}

/**
 * What the release's managed databases will be, in words, or null when nothing changes (decision 279), as apps/demo's
 * approval dialog says it. Binding names only. A rollback that switches back to the kept script binds what that release
 * had; if Podster has to upload it again, it binds today's databases, as any release does.
 */
export function servicesChangeWords(release: ReleaseApproval): string | null {
  const changes = release.services_changes;
  const repointed = changes?.repointed ?? [];
  const notReady = changes?.not_ready ?? [];
  if (!changes || (!changes.added.length && !changes.removed.length && !repointed.length && !notReady.length)) return null;
  const parts = [changes.added.length ? `connects ${changes.added.join(" and ")}` : null, changes.removed.length ? `disconnects ${changes.removed.join(" and ")}` : null].filter(Boolean);
  // A binding whose database changed under the same name, as a rename swap does (the review of PR 1018, item 1).
  const moved = repointed.length ? `${repointed.join(" and ")} now ${repointed.length === 1 ? "points" : "point"} to a different database` : null;
  if (release.services_switch === true) {
    // A switch binds only databases its release recorded, so the server never names one not ready here.
    const what = [parts.length ? `going back ${parts.join("; ")}, to bind what that release had` : "going back binds what that release had", moved].filter(Boolean).join("; ");
    return `Databases: ${what}. If Podster has to upload it again, it binds today's databases instead.`;
  }
  const codeOnly = release.env_static !== false;
  const what = [parts.length ? `this release ${parts.join("; ")}` : null, moved].filter(Boolean).join("; ");
  const changed = what ? `${what}${codeOnly ? ", if it carries code; a static site gets none" : ""}.` : null;
  // A name with no made production database, being made or failed (the 1018 delta review, L2; the architect's ruling of
  // 2026-12-12): a release that carries code fails until each has one, so say so in words true for both.
  const one = notReady.length === 1;
  const blocked = notReady.length
    ? `${notReady.join(" and ")} ${one ? "isn't" : "aren't"} ready, so this release can't go out until ${one ? "it is" : "they are"}${codeOnly ? " if it carries code" : ""}.`
    : null;
  return `Databases: ${[changed, blocked].filter(Boolean).join(" ")}`;
}

/** The build an approval must send back, only for a release made from a preview. Null means approving takes no body. */
export const approvalBuild = (release: ReleaseApproval) => (release.from_preview ? (release.build_id ?? null) : null);

const optional = (value: unknown, check: (value: unknown) => boolean) => value === undefined || value === null || check(value);
const isText = (value: unknown) => typeof value === "string";
const isFlag = (value: unknown) => typeof value === "boolean";

/** A release made from a preview names a well-formed preview release and its build, or the row isn't one this page can approve. */
const previewFieldsFine = (r: Record<string, unknown>) =>
  optional(r.from_preview, (value) => typeof value === "string" && /^rel_[0-9a-f]{32}$/.test(value)) &&
  optional(r.build_id, (value) => typeof value === "string" && /^bld_[0-9a-f]{32}$/.test(value)) &&
  (r.from_preview === undefined || r.from_preview === null || typeof r.build_id === "string") &&
  optional(r.preview_served_at, (value) => typeof value === "number") &&
  optional(r.storage_warning, isFlag) &&
  optional(r.preview_replaced, isFlag) &&
  optional(r.preview_notice, isText) &&
  optional(r.storage_notice, isText);

const isNames = (value: unknown) => Array.isArray(value) && value.every((name) => typeof name === "string");
/** The app variables' fields (decision 277), each absent from an older answer. */
const envFieldsFine = (r: Record<string, unknown>) =>
  (r.env_version === undefined || (typeof r.env_version === "number" && Number.isInteger(r.env_version) && r.env_version >= 0)) &&
  optional(r.env_changes, (value) => typeof value === "object" && value !== null && ["added", "changed", "removed"].every((key) => isNames((value as Record<string, unknown>)[key]))) &&
  optional(r.rollback_env_version, (value) => typeof value === "number") &&
  optional(r.env_static, isFlag) &&
  (r.services_version === undefined || (typeof r.services_version === "number" && Number.isInteger(r.services_version) && r.services_version >= 0)) &&
  optional(r.services_changes, (value) => typeof value === "object" && value !== null && ["added", "removed"].every((key) => isNames((value as Record<string, unknown>)[key])) && optional((value as Record<string, unknown>).repointed, isNames) && optional((value as Record<string, unknown>).not_ready, isNames)) &&
  optional(r.services_switch, isFlag) &&
  optional(r.rollback_env, (value) => typeof value === "object" && value !== null && ["names", "changed_since", "removed_since", "added_since"].every((key) => isNames((value as Record<string, unknown>)[key])));
/**
 * A rollback's place in the room's numbered releases, from `listReleases` where the page read it: the release it goes back
 * to and the one served now, each by its number, or null where the page can't name it (the list wasn't read, didn't reach
 * that far back, or gave this viewer no numbers). `nothingLive` is true only when the list was read whole enough to say
 * nothing is served now (a rollback to an unpublished release is allowed then); a failed read leaves it false. Display only.
 */
export type RollbackNames = { to: number | null; live: number | null; nothingLive?: boolean };
/** `rollback`: set for a rollback where the page read the room's releases; a rollback without it is still worded as one. */
export type ApprovalItem = { workspace: string; workspaceName: string; release: ReleaseApproval; rollback?: RollbackNames };

/**
 * Whether a release waiting for approval is a rollback (`rollbackRelease`). The approvals list names no `rollback_to`, but
 * the room answers `rollback_env_version`, the version the release it goes back to was asked under, for a rollback and
 * only for one (null for any other release); an older answer leaves it out, and then it reads as an ordinary release.
 */
export const isRollback = (release: ReleaseApproval) => typeof release.rollback_env_version === "number";

/**
 * A waiting rollback's names, from one page of the room's release records: the number of the release it goes back to, and
 * of the release served now. Null names where the page doesn't hold that record or the server gave it no number. A record
 * still in state `served` counts as live while a newer release is switching in. Nothing live is said only when the page is
 * the whole list (`more` false) and no record is served.
 */
export function rollbackNames(releaseId: string, records: { id: string; number: number | null; served: boolean; state: string; rollbackTo: string | null }[], more = false): RollbackNames {
  const own = records.find((record) => record.id === releaseId);
  const target = own?.rollbackTo ? records.find((record) => record.id === own.rollbackTo) : undefined;
  const live = records.find((record) => record.served) ?? records.find((record) => record.state === "served");
  return { to: target?.number ?? null, live: live?.number ?? null, nothingLive: !live && !more };
}

/** Only the room's owner and admins are answered the list; anyone else would be refused, so isn't asked. Display only: the room decides. */
export const asksForApprovals = (role: string) => role === "owner" || role === "admin";

const isApproval = (value: unknown): value is ReleaseApproval => {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.id === "string" &&
    /^rel_[0-9a-f]{32}$/.test(r.id) &&
    (r.task_id === null || typeof r.task_id === "string") &&
    typeof r.commit_sha === "string" &&
    /^[0-9a-f]{40}$/.test(r.commit_sha) &&
    r.state === "awaiting_approval" &&
    typeof r.requested_by === "string" &&
    typeof r.requested_at === "number" &&
    previewFieldsFine(r) &&
    envFieldsFine(r)
  );
};

/** The list's answer, read for shape. Anything else is null, which is a failed read and never "nothing awaiting" (review standard 3). */
export function parseApprovals(body: unknown): { releases: ReleaseApproval[]; more: boolean } | null {
  if (typeof body !== "object" || body === null) return null;
  const { releases, more } = body as { releases?: unknown; more?: unknown };
  if (!Array.isArray(releases) || typeof more !== "boolean" || !releases.every(isApproval)) return null;
  return { releases, more };
}

/** Reviews this person can decide now. It's read from each room's current state, so a decided review is simply gone, acknowledged or not. */
export const reviewsFor = (tasks: Task[], me: string) => tasks.filter((task) => task.status === "submitted" && task.reviewer === me);
