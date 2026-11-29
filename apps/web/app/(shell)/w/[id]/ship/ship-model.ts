import type { GatewayResult } from "@/lib/gateway/result";
import { parseTaskRelease, type ReleaseRead, type TaskRelease } from "../tasks/release-stage";
import type { RepoGrant } from "../settings/repository-model";
import type { Preview, PreviewRead, PreviewRelease } from "./preview-model";
import { previewState } from "./preview-model";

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
};

/** One finished task's status read, for shape. Anything else is a failed check, never "not merged". */
export function shipTaskOf(task: { id: string; title: string }, result: GatewayResult<unknown>): ShipTask | null {
  if (!result.ok || !isObject(result.data)) return null;
  const merge = result.data.merge;
  if (!isObject(merge) || typeof merge.state !== "string") return null;
  const release = parseTaskRelease(result.data);
  if (release.kind === "malformed") return null;
  const merged = merge.state === "succeeded" && typeof merge.sha === "string" && SHA.test(merge.sha);
  return { id: task.id, title: task.title, mergeSha: merged ? (merge.sha as string) : null, mergedAt: merged && typeof merge.observed_at === "number" ? merge.observed_at : null, release };
}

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

/** Approved work that isn't live yet: a merged task whose latest release isn't served, newest merge first. */
export function approvedWork(tasks: ShipTask[]): ShipTask[] {
  return tasks.filter((task) => task.mergeSha !== null && releaseStand(task) !== "live").toSorted(byNewestMerge);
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
  | { kind: "nothing-new" }
  | { kind: "unchecked" }
  | { kind: "make-preview" }
  | { kind: "update-preview"; task: ShipTask }
  | { kind: "wait-preview" }
  | { kind: "waiting"; release: TaskRelease; task: ShipTask; build: string | null }
  | { kind: "going-live"; release: TaskRelease; task: ShipTask }
  | { kind: "from-preview"; serving: PreviewRelease & { build_id: string }; task: ShipTask | null; included: number; storage: boolean }
  | { kind: "direct"; task: ShipTask & { mergeSha: string } };

export type PlanInput = { read: PreviewRead; tasks: ShipTask[]; failedChecks: number; isPublic: boolean | null; archived: boolean };

export function releasePlan({ read, tasks, failedChecks, isPublic, archived }: PlanInput): ReleasePlan {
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
    return standOf(newest) ?? { kind: "direct", task: newest as ShipTask & { mergeSha: string } };
  }
  return fromPreview(read.preview, tasks, failedChecks);
}

function standOf(task: ShipTask): ReleasePlan | null {
  const stand = releaseStand(task);
  const release = releaseOf(task);
  if (stand === "live") return { kind: "nothing-new" };
  if (stand === "waiting" && release) return { kind: "waiting", release, task, build: null };
  if (stand === "going-live" && release) return { kind: "going-live", release, task };
  if (stand === "unknown") return { kind: "unchecked" };
  return null;
}

function fromPreview(preview: Preview | null, tasks: ShipTask[], failedChecks: number): ReleasePlan {
  const newest = newestMerged(tasks);
  const shown = previewState(preview);
  const serving = preview?.serving ?? null;
  if (shown.state === "deleting" || shown.state === "building" || shown.state === "replacing") return { kind: "wait-preview" };
  if (serving === null) return newest ? { kind: "make-preview" } : failedChecks > 0 ? { kind: "unchecked" } : { kind: "nothing-new" };
  // The preview's own task, read for when its commit merged and whether its build is already live or asked for. Without it,
  // nothing is offered: not even Update preview, which could then name an older commit than the preview's.
  const own = tasks.find((task) => task.id === serving.task_id && task.mergeSha === serving.commit_sha) ?? null;
  if (own === null || failedChecks > 0) return { kind: "unchecked" };
  const servedAt = servingMergedAt(tasks, serving);
  // Anything not known to be in the preview keeps Update preview offered, never Release to customers.
  const behind = newest !== null && previewPlace(newest, serving, servedAt) !== "in-preview" ? newest : null;
  if (behind) return { kind: "update-preview", task: behind };
  if (serving.build_id === null) return { kind: "unchecked" };
  const stand = standOf(own);
  if (stand?.kind === "waiting") return { ...stand, build: serving.build_id };
  if (stand) return stand;
  const included = approvedWork(tasks).filter((task) => previewPlace(task, serving, servedAt) === "in-preview").length;
  return { kind: "from-preview", serving: serving as PreviewRelease & { build_id: string }, task: own, included, storage: serving.storage_warning === true };
}

/** Releases this viewer could go back to: a task's latest release that was served once and has since left. */
export const rollbackTargets = (tasks: ShipTask[]) =>
  tasks.flatMap((task) => {
    const release = releaseOf(task);
    return release && !release.served && (release.state === "replaced" || release.state === "unpublished") ? [{ task, release }] : [];
  });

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
