import type { GatewayResult } from "@/lib/gateway/result";
import { parseTaskRelease, type ReleaseRead, type TaskRelease } from "../tasks/release-stage";
import type { RepoGrant } from "../settings/repository-model";
import type { Preview, PreviewRead, PreviewRelease } from "./preview-model";
import { previewState } from "./preview-model";
import { envPending, type AppEnvRead, type EnvPending } from "./env-model";

/**
 * Ship's three steps (DEMO-TO-WEB.md slice 7): approved work, the preview, and the release to customers. Everything here
 * is worked out from the server's reads for this viewer, and none of it decides anything: Rust decides every command again,
 * and its refusal is said beside the control that asked. Task titles are agent content and never reach a label from here.
 */

/** Past this many finished tasks, Ship doesn't read their release status, and says so. The preview's own task is always read. */
export const MAX_TASK_CHECKS = 8;

const SHA = /^[0-9a-f]{40}$/;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** A finished task's merge and release, as `getTaskReleaseStatus` answered this viewer. */
export type ShipTask = {
  id: string;
  title: string;
  /** The merge commit, only once Podster recorded the merge as succeeded. */
  mergeSha: string | null;
  /** When Podster recorded that merge. */
  mergedAt: number | null;
  release: ReleaseRead;
  /** The merge's state as the read gave it (`requested`, `outcome_unknown`, …), where Ship read one. */
  mergeState?: string;
};

/** One finished task's status read, for shape. Anything else is a failed check, never "not merged". */
export function shipTaskOf(task: { id: string; title: string }, result: GatewayResult<unknown>): ShipTask | null {
  if (!result.ok || !isObject(result.data)) return null;
  const merge = result.data.merge;
  if (!isObject(merge) || typeof merge.state !== "string") return null;
  const release = parseTaskRelease(result.data);
  if (release.kind === "malformed") return null;
  const merged = merge.state === "succeeded" && typeof merge.sha === "string" && SHA.test(merge.sha);
  return { id: task.id, title: task.title, mergeSha: merged ? (merge.sha as string) : null, mergedAt: merged && typeof merge.observed_at === "number" ? merge.observed_at : null, release, mergeState: merge.state };
}

/**
 * Approved work whose merge Podster asked for and hasn't confirmed yet (issue 951): `requested`, or `outcome_unknown` while
 * Podster reads GitHub again. With "Merge when approved" on, an approval completes the task before the room's job has read
 * its merge back. None of it can be released until it is confirmed, and then it is the candidate like any merge.
 */
export const confirmingMerges = (tasks: ShipTask[]): ShipTask[] => tasks.filter((task) => task.mergeSha === null && (task.mergeState === "requested" || task.mergeState === "outcome_unknown"));

const releaseOf = (task: ShipTask): TaskRelease | null => (task.release.kind === "release" ? task.release.release : null);

/** Where a merged task's release stands, in Ship's words. Live is `served` alone. */
export type ReleaseStand = "live" | "waiting" | "going-live" | "not-live" | "unknown";

const GOING = new Set(["queued", "uploading", "uncertain", "awaiting_confirmation"]);

export function releaseStand(task: ShipTask): ReleaseStand {
  if (task.release.kind === "none") return "not-live";
  const release = releaseOf(task);
  if (release === null) return "unknown";
  if (release.served) return "live";
  if (release.state === "awaiting_approval") return "waiting";
  if (GOING.has(release.state)) return "going-live";
  return "not-live";
}

/**
 * What customers have now, for telling which merged work is already in it: the live release's commit, from the room's list
 * or a checked task's served release, the preview the server compared, if any, and the tasks the server says the live
 * release carries (`getReleaseCandidate`'s `live_task_ids`), where it named that same release.
 */
export type LiveNow = { commitSha: string; serving: PreviewRelease | null; carried?: readonly string[] } | null;

/**
 * Whether a merged task's work is already live, from reads Ship already made and no new GitHub call. A task is live only
 * when its own latest release is served, its merge commit is the live commit, the server says the live release carries it
 * (`carried`: the room's own record, which is how a promotion to a separate Release branch is known to carry a merge), or
 * the server compared the preview's commit, which is the live commit, and listed the merge as included
 * (`PreviewRelease.merges`). Anything else stays shown as not live: a merge in none of these, and one with no compare. The
 * browser itself never takes the order merges were recorded in as ancestry (the architect, 2026-11-30), but `carried` is
 * the server's reading of that order: a task whose change a later merge reverted still counts as carried by the live
 * release, which is accepted (the review of PR 984). A go-back to an older release is still placed correctly, since the
 * server counts only merges up to the one that release came from.
 */
export function inLive(task: ShipTask, live: LiveNow): boolean {
  if (task.mergeSha === null) return false;
  if (releaseStand(task) === "live") return true;
  if (live === null) return false;
  if (task.mergeSha === live.commitSha) return true;
  if (live.carried?.includes(task.id)) return true;
  const serving = live.serving;
  return serving !== null && serving.commit_sha === live.commitSha && serving.merges !== undefined && listed(task, serving.merges.included);
}

/** Approved work that isn't live yet: a merged task that isn't in what customers have (`inLive`), newest merge first. */
export function approvedWork(tasks: ShipTask[], live: LiveNow = null): ShipTask[] {
  return tasks.filter((task) => task.mergeSha !== null && !inLive(task, live)).toSorted(byNewestMerge);
}

const byNewestMerge = (a: ShipTask, b: ShipTask) => (b.mergedAt ?? -1) - (a.mergedAt ?? -1);

/**
 * Whether the preview includes a merged task, as the server says (`PreviewRelease.merges`, 2026-11-29): in it when its
 * task and merge commit are listed as included, not in it when listed as excluded, and not known otherwise, which is never
 * taken as in it. The preview's own commit is always in it, and with no preview nothing is.
 *
 * Only a server from before the field leaves Ship to its old strict rule: a merge other than the preview's own counts as in
 * it only when Podster recorded it strictly before the preview's build was asked for (`requested_at`) and strictly before
 * the preview's own commit was recorded merged. Anything else is not known, so a late-recorded merge can only make Ship ask
 * for an update, never claim it's in.
 */
export type PreviewPlace = "in-preview" | "not-in" | "not-known";

const listed = (task: ShipTask, merges: { task_id: string; merge_sha: string }[]) => merges.some((merge) => merge.task_id === task.id && merge.merge_sha === task.mergeSha);

export function previewPlace(task: ShipTask, serving: PreviewRelease | null, servingMergedAt: number | null): PreviewPlace {
  if (task.mergeSha === null) return "not-known";
  if (serving === null) return "not-in";
  if (task.mergeSha === serving.commit_sha) return "in-preview";
  if (serving.merges) return listed(task, serving.merges.included) ? "in-preview" : listed(task, serving.merges.excluded) ? "not-in" : "not-known";
  if (task.mergedAt === null || servingMergedAt === null) return "not-known";
  return task.mergedAt < serving.requested_at && task.mergedAt < servingMergedAt ? "in-preview" : "not-known";
}

/** The merge time of the task the preview serves, when Ship read it and it's the same commit. Only the old rule uses it. */
export function servingMergedAt(tasks: ShipTask[], serving: PreviewRelease | null): number | null {
  if (serving === null) return null;
  const task = tasks.find((candidate) => candidate.id === serving.task_id && candidate.mergeSha === serving.commit_sha);
  return task?.mergedAt ?? null;
}

/** The newest merged task, live or not, which Update preview builds. */
export const newestMerged = (tasks: ShipTask[]): ShipTask | null => tasks.filter((task) => task.mergeSha !== null).toSorted(byNewestMerge)[0] ?? null;

/** Whether this viewer holds a live `deploy` grant, by the grants read, which lists a person their own. Display only. */
export function holdsDeployGrant(result: GatewayResult<{ grants: RepoGrant[] }> | null, me: string | null): boolean {
  if (me === null || result === null || !result.ok || !isObject(result.data) || !Array.isArray(result.data.grants)) return false;
  return result.data.grants.some((grant) => isObject(grant) && grant.action === "deploy" && grant.principal_id === me && grant.state === "live");
}

/**
 * What step 3 shows (decision 266). While previews are on, the web releases only from a current preview: one that serves a
 * recorded build and has no merged work newer than it, and then Release to customers names that build. Newer work replaces
 * it with Update preview. Only while previews are off does the web offer a release without one. The API keeps its direct
 * path either way; this is the web's choice of what to offer.
 */
export type ReleasePlan =
  | { kind: "unavailable" }
  | { kind: "unknown" }
  | { kind: "private" }
  | { kind: "archived" }
  | { kind: "nothing-new"; staticEnv?: boolean }
  /**
   * `hidden`: the server shows this viewer no release status (a merge-only viewer), so reloading wouldn't help. `behind`: the
   * preview doesn't hold the newest merge, which Update preview still builds, beside what this step says (the demo's panel).
   */
  | { kind: "unchecked"; hidden?: true; behind?: ShipTask }
  | { kind: "make-preview" }
  | { kind: "update-preview"; task: ShipTask }
  | { kind: "wait-preview" }
  | { kind: "waiting"; release: TaskRelease; task: ShipTask; build: string | null; behind?: ShipTask }
  | { kind: "going-live"; release: TaskRelease; task: ShipTask; behind?: ShipTask }
  | { kind: "from-preview"; serving: PreviewRelease & { build_id: string }; task: ShipTask | null; included: number; storage: boolean; env: EnvPending | null; envOnly: boolean }
  /** `previewsOn` marks the one direct release offered while previews are on: the variables only, of what customers have. */
  | { kind: "direct"; task: ShipTask & { mergeSha: string }; env: EnvPending | null; envOnly: boolean; previewsOn?: true }
  /** A separate Release branch releases (issue 835, slice R5): nothing on it newer than what customers have; promote first. */
  | { kind: "promote-first" }
  /** A separate Release branch releases: its head, the release candidate, and the preview of it, where the preview shows it. */
  | { kind: "candidate"; sha: string; preview: (PreviewRelease & { build_id: string }) | null; previewsOn: boolean };

/**
 * `env` is the app variables' read (decision 277). Where the code customers have is already the newest, a release still
 * carries a change to the variables: the same commit again, under the new version, asked and approved as any release.
 * `live` is what customers have, so work already in it isn't counted as new.
 */
export type PlanInput = { read: PreviewRead; tasks: ShipTask[]; failedChecks: number; isPublic: boolean | null; archived: boolean; env?: AppEnvRead | null; live?: LiveNow };

export function releasePlan({ read, tasks, failedChecks, isPublic, archived, env = null, live = null }: PlanInput): ReleasePlan {
  const pending = envPending(env);
  if (read.kind === "unavailable") return { kind: "unavailable" };
  if (read.kind === "failed" || read.kind === "hidden") return { kind: "unknown" };
  // The owner, admins and, since 2026-11-29, members who are people can read visibility (decision 275). Known private hides
  // every release control (decision 251). Unknown, for a guest or a failed read, offers what they're otherwise entitled to,
  // and a private room's `release_needs_public_room` is said beside the control.
  if (isPublic === false) return { kind: "private" };
  if (archived) return { kind: "archived" };
  if (read.kind === "off") {
    const newest = newestMerged(tasks);
    if (newest === null || newest.mergeSha === null) return failedChecks > 0 ? { kind: "unchecked" } : { kind: "nothing-new" };
    const direct = newest as ShipTask & { mergeSha: string };
    // Never nothing new where a check failed: a newer merge could be the one Ship couldn't read.
    const caughtUp = nothingNewOf(tasks, live, pending, env, false);
    if (caughtUp) return failedChecks > 0 ? { kind: "unchecked" } : caughtUp;
    // A served newest release not caught above sits beside a merge with no recorded time, which could be newer: Ship
    // can't say which to release, so it says it couldn't check.
    const stand = standOf(newest);
    if (stand?.kind === "nothing-new") return { kind: "unchecked" };
    return stand ?? { kind: "direct", task: direct, env: pending, envOnly: false };
  }
  return fromPreview(read.preview, tasks, failedChecks, pending, env, live);
}

/**
 * Customers already have the newest merged task: nothing new to release, unless the app's variables changed, which is
 * released as the same commit again (decision 277).
 */
function nothingNew(live: ShipTask & { mergeSha: string }, pending: EnvPending | null, env: AppEnvRead | null, previewsOn = false): ReleasePlan {
  if (!pending) return withStaticEnv({ kind: "nothing-new" }, env);
  return previewsOn ? { kind: "direct", task: live, env: pending, envOnly: true, previewsOn: true } : { kind: "direct", task: live, env: pending, envOnly: true };
}

/**
 * Nothing new: merged work exists and customers already have it. Either none of it is left to release, the way the demo
 * and step 1 judge it (`approvedWork`, which counts the live commit and what the live release carries), or the newest merge's
 * own release is served, so what customers have is already the newest commit. Where the variables changed, the release goes
 * out as the live commit again, so that commit's task must be known: otherwise this returns null and the usual rules decide.
 */
function nothingNewOf(tasks: ShipTask[], live: LiveNow, pending: EnvPending | null, env: AppEnvRead | null, previewsOn: boolean): ReleasePlan | null {
  const newest = newestMerged(tasks);
  if (newest === null) return null;
  // A release of the newest merge already asked for, going live or unread wins: a variables-only re-release of the live
  // commit is still waiting or going live, though that commit counts as live.
  const stand = standOf(newest);
  if (stand !== null && stand.kind !== "nothing-new") return null;
  const left = approvedWork(tasks, live);
  // A merge with no recorded time sorts last, so it could be newer than the served one: then only no work left counts.
  const headServed = stand?.kind === "nothing-new" && left.every((task) => task.mergedAt !== null);
  if (!headServed && left.length > 0) return null;
  if (!pending) return withStaticEnv({ kind: "nothing-new" }, env);
  const target = headServed ? newest : ((live === null ? undefined : tasks.find((task) => task.mergeSha === live.commitSha)) ?? liveNow(tasks)?.task);
  if (target === undefined || target.mergeSha === null) return null;
  return nothingNew(target as ShipTask & { mergeSha: string }, pending, env, previewsOn);
}

/** Nothing new, saying so where the variables changed but the live release is static, which is given none. */
function withStaticEnv(plan: ReleasePlan, env: AppEnvRead | null): ReleasePlan {
  const live = env?.kind === "read" ? env.env.live : undefined;
  return live?.static === true && env?.kind === "read" && env.env.version > live.env_version ? { kind: "nothing-new", staticEnv: true } : plan;
}

function standOf(task: ShipTask): ReleasePlan | null {
  const stand = releaseStand(task);
  const release = releaseOf(task);
  if (stand === "live") return { kind: "nothing-new" };
  if (stand === "waiting" && release) return { kind: "waiting", release, task, build: null };
  if (stand === "going-live" && release) return { kind: "going-live", release, task };
  if (stand === "unknown") return task.release.kind === "hidden" ? { kind: "unchecked", hidden: true } : { kind: "unchecked" };
  return null;
}

function fromPreview(preview: Preview | null, tasks: ShipTask[], failedChecks: number, pending: EnvPending | null, env: AppEnvRead | null, live: LiveNow): ReleasePlan {
  const newest = newestMerged(tasks);
  const shown = previewState(preview);
  const serving = preview?.serving ?? null;
  const servedAt = servingMergedAt(tasks, serving);
  // The preview's own task, read for when its commit merged and whether its build is already live or asked for. Without it,
  // nothing is offered: not even Update preview, which could then name an older commit than the preview's.
  const own = serving === null ? null : (tasks.find((task) => task.id === serving.task_id && task.mergeSha === serving.commit_sha) ?? null);
  // Customers already have all the approved work (checked first, as the demo does): no preview is needed, so there's none
  // to make, update or wait for. Never said where a check failed or the preview's own task is unread, since a newer merge
  // could be the one Ship couldn't read. A preview that includes the newest work keeps its own path below, which releases
  // the variables from its build.
  const caughtUp = nothingNewOf(tasks, live, pending, env, true);
  if (caughtUp && (serving === null || newest === null || previewPlace(newest, serving, servedAt) !== "in-preview")) {
    return failedChecks > 0 || (serving !== null && own === null) ? { kind: "unchecked" } : caughtUp;
  }
  if (shown.state === "deleting" || shown.state === "building" || shown.state === "replacing") return { kind: "wait-preview" };
  if (serving === null) {
    // A release of the newest merge already asked for or going live (a variables-only re-release, say) is shown as it is.
    const stand = newest === null ? null : standOf(newest);
    if (stand?.kind === "waiting" || stand?.kind === "going-live") return stand;
    return newest ? { kind: "make-preview" } : failedChecks > 0 ? { kind: "unchecked" } : withStaticEnv({ kind: "nothing-new" }, env);
  }
  if (own === null || failedChecks > 0) return { kind: "unchecked" };
  // Anything not known to be in the preview keeps Update preview offered, never Release to customers.
  const behind = newest !== null && previewPlace(newest, serving, servedAt) !== "in-preview" ? newest : null;
  if (behind) {
    // A release of that newest merge already asked for or going live (the demo's order, and the no-preview path above) is
    // shown as it is, never as a release still to ask for; one whose release Ship couldn't read is unchecked. Update
    // preview stays offered beside it, as the demo's preview panel offers it whenever the preview is behind.
    const stand = standOf(behind);
    if (stand?.kind === "waiting" || stand?.kind === "going-live" || stand?.kind === "unchecked") return { ...stand, behind };
    return { kind: "update-preview", task: behind };
  }
  if (serving.build_id === null) return { kind: "unchecked" };
  const stand = standOf(own);
  if (stand?.kind === "waiting") return { ...stand, build: serving.build_id };
  const current = { serving: serving as PreviewRelease & { build_id: string }, task: own, storage: serving.storage_warning === true, env: pending };
  // The preview's build is what customers have: only a change to the app's variables is left to release (decision 277).
  if (stand?.kind === "nothing-new") return pending ? { kind: "from-preview", ...current, included: 0, envOnly: true } : withStaticEnv(stand, env);
  if (stand) return stand;
  const included = approvedWork(tasks, live).filter((task) => previewPlace(task, serving, servedAt) === "in-preview").length;
  return { kind: "from-preview", ...current, included, envOnly: false };
}

/** What's live now, by the server's own `served` and its address, never inferred from a state. */
export const liveNow = (tasks: ShipTask[]) =>
  tasks.flatMap((task) => {
    const release = releaseOf(task);
    return release?.served ? [{ task, release }] : [];
  })[0] ?? null;

/** Refusals of `rollbackRelease`, in words. Each writes nothing. */
export function explainRollbackRefusal(code: string, explainOther: (code: string, status: number) => string, status = 400): string {
  switch (code) {
    case "rollback_target_invalid":
      return "That release can't be gone back to: it was never served, or it's the one customers have now. Nothing was asked for.";
    case "not_found":
      return "Podster has no release by that ID in this workroom. Reload to see where things stand. Nothing was asked for.";
    default:
      return explainOther(code, status);
  }
}

export type ShipSection = "releases" | "infrastructure" | "settings";
export const SHIP_SECTIONS: { value: ShipSection; label: string }[] = [
  { value: "releases", label: "Releases" },
  { value: "infrastructure", label: "Infrastructure" },
  { value: "settings", label: "Settings" },
];

/** The section in the URL, `?section=`. Anything unknown is Releases. */
export const sectionOf = (value: string | string[] | undefined): ShipSection => (value === "infrastructure" || value === "settings" ? value : "releases");

/**
 * What step 3 offers while a separate Release branch releases (issue 835, slice R5; the demo's `releaseStep` for a separate
 * branch): customers get only what's on it, so a release is of its head, the candidate, which `getReleaseCandidate` read.
 * Nothing newer than what's live there is "promote first"; otherwise the candidate, previewed when the preview serves that
 * very commit with its build recorded. The room's earlier refusals (private, archived, a read that failed) stand as they
 * are. Display only: Rust decides the request again, and refuses a head that moved `release_candidate_stale`.
 */
export function candidatePlan(base: ReleasePlan, candidateSha: string | null, liveCommit: string | null, read: PreviewRead): ReleasePlan {
  if (base.kind === "unavailable" || base.kind === "unknown" || base.kind === "private" || base.kind === "archived") return base;
  if (candidateSha === null) return { kind: "unchecked" };
  if (candidateSha === liveCommit) return { kind: "promote-first" };
  const serving = read.kind === "read" ? (read.preview?.serving ?? null) : null;
  const preview = serving && serving.commit_sha === candidateSha && serving.state === "served" && serving.build_id !== null ? (serving as PreviewRelease & { build_id: string }) : null;
  return { kind: "candidate", sha: candidateSha, preview, previewsOn: read.kind === "read" };
}
