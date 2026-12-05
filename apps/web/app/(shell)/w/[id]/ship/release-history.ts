import type { GatewayResult } from "@/lib/gateway/result";
import type { TaskRelease } from "../tasks/release-stage";
import type { ShipTask } from "./ship-model";
import type { RoomAppRead } from "./room-app";
import { failureWords, hostLink, shortCommit } from "./preview-model";

/**
 * Releases' History, as the demo shows it under the release step (owner, 2026-11-29), from `listReleases` (the architect's
 * ruling of 2026-11-29): the room's own release records, newest first, 50 a page. The server lists each release only to
 * whoever is shown its task's change, and gives release numbers (r1, r2…) only to whoever sees the whole room; a guest is
 * refused. Live is `served`, and, while a newer release is on its way, the release customers had until then (`stillLive`).
 * A release on its way is listed, with no word beside it, as the demo draws it; one waiting for approval is step 3's, so it
 * isn't repeated here. Times are the
 * server's own. Nothing here decides anything: Rust decides a rollback again.
 *
 * **Where the list isn't answered** (a guest, whom it refuses, or a deployment that doesn't have it), History falls back
 * to what PR 694 drew: each checked task's latest release, from the `getTaskReleaseStatus` reads Ship already makes, so a
 * guest holding a deployment grant keeps History and Go back (the architect, 2026-11-29).
 */
export type ReleaseRecord = {
  id: string;
  /** The release's number in the room, 1 for the first; null when the server doesn't give this viewer numbers. */
  number: number | null;
  taskId: string | null;
  commitSha: string;
  state: TaskRelease["state"];
  served: boolean;
  requestedAt: number;
  approvedAt: number | null;
  /** When Podster saw it served: when it went live. Kept once it's replaced or taken off; null for one that never went live. */
  servedAt: number | null;
  /** When it ended: replaced, taken off, failed or declined. */
  finishedAt: number | null;
  rollbackTo: string | null;
  /** A reason code while `failed`, as the server gave it; never a provider's text. Null in every other state. */
  failureCode: string | null;
};

export type HistoryKind = "live" | "going" | "replaced" | "unpublished" | "failed" | "declined";

export type HistoryRow = { release: ReleaseRecord; kind: HistoryKind };

/** What Ship drew: the room's list, the checked tasks' latest releases where the list isn't answered, or a failed read. */
export type HistoryRead =
  | { kind: "rows"; rows: HistoryRow[]; more: boolean; numbered: boolean; records: ReleaseRecord[] }
  | { kind: "tasks"; rows: HistoryRow[]; checked: number; failed: boolean; records: ReleaseRecord[] }
  | { kind: "failed" };

const STATES = new Set<string>(["awaiting_approval", "queued", "uploading", "uncertain", "awaiting_confirmation", "served", "replaced", "unpublished", "declined", "failed"]);
const RELEASE_ID = /^rel_[0-9a-f]{32}$/;
const SHA = /^[0-9a-f]{40}$/;
const CODE = /^[a-z0-9_]{1,64}$/;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const intOrNull = (value: unknown): number | null | undefined => (value === null ? null : typeof value === "number" && Number.isInteger(value) ? value : undefined);

function recordOf(value: unknown): ReleaseRecord | null {
  if (!isObject(value) || typeof value.id !== "string" || !RELEASE_ID.test(value.id) || typeof value.commit_sha !== "string" || !SHA.test(value.commit_sha)) return null;
  if (typeof value.state !== "string" || !STATES.has(value.state) || typeof value.served !== "boolean" || typeof value.requested_at !== "number") return null;
  const number = intOrNull(value.number);
  const approvedAt = intOrNull(value.approved_at);
  // A server from before the field leaves it out: then no row says when it went live.
  const servedAt = value.served_at === undefined ? null : intOrNull(value.served_at);
  const finishedAt = intOrNull(value.finished_at);
  const taskId = typeof value.task_id === "string" ? value.task_id : value.task_id === null ? null : undefined;
  const rollbackTo = typeof value.rollback_to === "string" && RELEASE_ID.test(value.rollback_to) ? value.rollback_to : value.rollback_to === null ? null : undefined;
  // Only a failed release has a reason, and only a code in the server's own character set is kept; a server from before the
  // field leaves it out.
  const failureCode = value.state === "failed" && typeof value.failure_code === "string" && CODE.test(value.failure_code) ? value.failure_code : null;
  if (number === undefined || (number !== null && number < 1) || approvedAt === undefined || servedAt === undefined || finishedAt === undefined || taskId === undefined || rollbackTo === undefined) return null;
  return { id: value.id, number, taskId, commitSha: value.commit_sha, state: value.state as TaskRelease["state"], served: value.served, requestedAt: value.requested_at, approvedAt, servedAt, finishedAt, rollbackTo, failureCode };
}

/** One page of `listReleases`, for shape. Any odd record makes the page a failed read, never a shorter history. */
export function parseReleaseList(data: unknown): { releases: ReleaseRecord[]; more: boolean } | null {
  if (!isObject(data) || !Array.isArray(data.releases) || !(data.next_cursor === null || typeof data.next_cursor === "string")) return null;
  const releases: ReleaseRecord[] = [];
  for (const value of data.releases) {
    const record = recordOf(value);
    if (!record) return null;
    releases.push(record);
  }
  return { releases, more: data.next_cursor !== null };
}

const KIND: Partial<Record<TaskRelease["state"], HistoryKind>> = { replaced: "replaced", unpublished: "unpublished", failed: "failed", declined: "declined", queued: "going", uploading: "going", uncertain: "going", awaiting_confirmation: "going" };

const kindOf = (release: ReleaseRecord, stillLiveId: string | null): HistoryKind | null => (release.served || release.id === stillLiveId ? "live" : (KIND[release.state] ?? null));

/** The newest release that moved: anything but waiting for approval or declined. */
const latestMoved = (records: ReleaseRecord[]) => records.find((record) => record.state !== "awaiting_approval" && record.state !== "declined") ?? null;

/**
 * The release customers still get while a newer one is on its way (the architect, 2026-11-30): until Podster has seen the
 * new release served, the one before it stays live on screen. The server's `served` turns false for every release as soon
 * as the host is switched to the new release's script, before its marker comes back, so this reads it as: nothing is
 * served, the newest release that moved is on its way, and an older release is still recorded `served` (its state, not
 * the flag). That one is shown live.
 *
 * A room made private, a suspended app and a takedown aren't mistaken for this: unpublishing turns every served record into
 * `unpublished`, so no record is left in state `served`. The known gap is an app hold (`no_releaser`) or the content
 * domain's stop while a release is on its way: `served` is false for every release then too, the list can't tell that
 * from a switch, and everyone, owners included, sees the release before it as live until the marker step sets the new
 * release back. `getRoomApp` can't tell either: its `live` holds whenever the default host has a script. A member whose
 * list leaves out the release in flight (another person's task) sees nothing live meanwhile, never the wrong release.
 * Display only: nothing here decides anything.
 */
export function stillLive(records: ReleaseRecord[]): ReleaseRecord | null {
  if (records.some((record) => record.served)) return null;
  const latest = latestMoved(records);
  if (!latest || !ON_ITS_WAY.has(latest.state)) return null;
  return records.slice(records.indexOf(latest) + 1).find((record) => record.state === "served") ?? null;
}

/** Live first, then the server's own order, newest first. `stillLiveId` is `stillLive`'s release, shown live too. */
export function releaseHistory(releases: ReleaseRecord[], stillLiveId: string | null = null): HistoryRow[] {
  const rows = releases.flatMap((release) => {
    const kind = kindOf(release, stillLiveId);
    return kind ? [{ release, kind }] : [];
  });
  return rows.toSorted((a, b) => Number(b.kind === "live") - Number(a.kind === "live"));
}

/** A checked task's latest release, as `getTaskReleaseStatus` gave it, in a list record's shape: no number, timed when the room recorded it. */
function taskRecord(task: ShipTask): ReleaseRecord | null {
  if (task.release.kind !== "release") return null;
  const release = task.release.release;
  return { id: release.release_id, number: null, taskId: task.id, commitSha: release.commit_sha, state: release.state, served: release.served, requestedAt: release.observed_at, approvedAt: null, servedAt: null, finishedAt: null, rollbackTo: null, failureCode: release.state === "failed" && release.failure_code !== null && CODE.test(release.failure_code) ? release.failure_code : null };
}

/** PR 694's History: each checked task's latest release that went live, left, failed or was declined, live first then newest. */
export function taskHistory(tasks: ShipTask[]): HistoryRow[] {
  return releaseHistory(taskRecords(tasks));
}

/** The checked tasks' latest releases as records, newest recorded first. */
export const taskRecords = (tasks: ShipTask[]) => tasks.flatMap((task) => taskRecord(task) ?? []).toSorted((a, b) => b.requestedAt - a.requestedAt);

/**
 * The read, for History. `null` when it wasn't asked: release is off for the deployment. A refusal (403, a guest) or a
 * missing route (404) falls back to the checked tasks' releases; any other failure, or an odd answer, is a failed read.
 */
export function historyRead(result: GatewayResult<unknown> | null, tasks: ShipTask[] = [], tasksFailed = false): HistoryRead | null {
  if (result === null) return null;
  if (!result.ok) {
    if (result.status !== 403 && result.status !== 404) return { kind: "failed" };
    const records = tasksFailed ? [] : taskRecords(tasks);
    return { kind: "tasks", rows: releaseHistory(records, stillLive(records)?.id ?? null), checked: tasks.length, failed: tasksFailed, records };
  }
  const page = parseReleaseList(result.data);
  if (!page) return { kind: "failed" };
  return { kind: "rows", rows: releaseHistory(page.releases, stillLive(page.releases)?.id ?? null), more: page.more, numbered: page.releases.some((release) => release.number !== null), records: page.releases };
}

/** Only a release that was live and has been replaced or taken off can be gone back to (`rollbackRelease`). */
export const canGoBack = (row: HistoryRow) => row.kind === "replaced" || row.kind === "unpublished";

/**
 * A History row's time (issue 951's staging check): when the release went live, as the demo's rows say it. One that never did
 * shows when the room last moved it: its end, its approval, or its request.
 */
export const historyAt = (release: ReleaseRecord) => release.servedAt ?? release.finishedAt ?? release.approvedAt ?? release.requestedAt;

/**
 * When a release that went live left the live site, replaced by a later one or taken off, for its row beside the time it
 * went live. Null for any other row, and where the server didn't say when it went live, whose row already shows its end.
 */
export function leftAt(row: HistoryRow): number | null {
  if (row.kind !== "replaced" && row.kind !== "unpublished") return null;
  return row.release.servedAt !== null ? row.release.finishedAt : null;
}

/** A release's name in the room: its number when the server gave one. */
export const releaseName = (release: ReleaseRecord) => (release.number !== null ? `r${release.number}` : null);

const WHEN = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });

/** A server time in UTC, the same on both sides of the render, since the server doesn't know the reader's zone. */
export const historyTime = (at: number) => `${WHEN.format(at)} UTC`;

/** What each row says of its release, in Ship's words. Never a server's text. */
/** A release on its way has no word: the demo lists it bare, and the Releasing… panel above says where it is. */
export const HISTORY_WORDS: Record<Exclude<HistoryKind, "going">, { word: string; meaning: "done" | "neutral" | "failed" }> = {
  live: { word: "Live", meaning: "done" },
  replaced: { word: "Replaced by a later release · changes kept", meaning: "neutral" },
  unpublished: { word: "Taken off when release was switched off · changes kept", meaning: "neutral" },
  failed: { word: "Didn't go live", meaning: "failed" },
  declined: { word: "Declined", meaning: "neutral" },
};

/**
 * Where the room's release stands now, for the top of Releases as the demo shows it (gap item 4, 2026-11-29): what is live,
 * a release on its way, the newest release that didn't go live, and the release a go-back took off the live site. All of it
 * from the reads History already made, by the server's own `served`, states and codes. Nothing here decides anything.
 *
 * - **Live** is the newest record the server says is served or, while a newer release is on its way, the one customers
 *   still get (`stillLive`). "Again" only where it is a go-back whose target this viewer is
 *   listed. Its address is the task read's https `result_url` for that release, or else the host `getRoomApp` says serves
 *   that same release (the owner's and admins' read), custom domain first.
 * - **On its way** and **didn't go live** are the newest record that moved (anything but waiting for approval or declined),
 *   while it is queued, uploading or switching and not yet served, or while it failed.
 * - **Taken off** is the release a go-back replaced: only from the room's own list, where the order is the room's, and only
 *   while that go-back is still the newest release that moved.
 * - **Go back** names the newest release that was live and has been replaced or taken off, as History's rows offer it, and
 *   only while nothing is on its way and the live release isn't itself a go-back.
 */
export type ReleaseNow = {
  live: { release: ReleaseRecord; againOf: ReleaseRecord | null; link: string | null; host: string | null } | null;
  going: { release: ReleaseRecord; backTo: ReleaseRecord | null } | null;
  failed: ReleaseRecord | null;
  takenOff: ReleaseRecord | null;
  goBackTo: ReleaseRecord | null;
};

const ON_ITS_WAY = new Set<TaskRelease["state"]>(["queued", "uploading", "uncertain", "awaiting_confirmation"]);
/** Nothing live, on its way, failed or taken off: what Ship draws where there is nothing to say. */
export const NOTHING: ReleaseNow = { live: null, going: null, failed: null, takenOff: null, goBackTo: null };

const httpsUrl = (url: string | null) => {
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
};

/** The live release's address: its task read's https address, or the host `getRoomApp` says serves exactly that release. */
function liveAddress(release: ReleaseRecord, tasks: ShipTask[], app: RoomAppRead | null): { link: string | null; host: string | null } {
  for (const task of tasks) {
    if (task.release.kind !== "release" || task.release.release.release_id !== release.id || !task.release.release.served) continue;
    const link = httpsUrl(task.release.release.result_url);
    if (link) return { link, host: new URL(link).hostname };
  }
  if (app?.kind === "app" && app.app.live && app.app.releaseId === release.id) {
    // Custom domain first; a host that isn't a plain DNS name falls back to the next.
    for (const kind of ["custom", "default"] as const) {
      const host = app.app.hosts.find((entry) => entry.kind === kind)?.host ?? null;
      const link = hostLink(host);
      if (link) return { link, host };
    }
  }
  return { link: null, host: null };
}

export function releaseNow(history: HistoryRead | null, tasks: ShipTask[] = [], app: RoomAppRead | null = null): ReleaseNow {
  if (history === null || history.kind === "failed") return NOTHING;
  const { records } = history;
  const byId = new Map(records.map((record) => [record.id, record]));
  const liveRecord = records.find((record) => record.served) ?? stillLive(records);
  const latest = latestMoved(records);
  const going = latest && !latest.served && ON_ITS_WAY.has(latest.state) ? { release: latest, backTo: latest.rollbackTo ? (byId.get(latest.rollbackTo) ?? null) : null } : null;
  const failed = latest && !latest.served && latest.state === "failed" ? latest : null;
  const live = liveRecord ? { release: liveRecord, againOf: liveRecord.rollbackTo ? (byId.get(liveRecord.rollbackTo) ?? null) : null, ...liveAddress(liveRecord, tasks, app) } : null;
  let takenOff: ReleaseRecord | null = null;
  if (history.kind === "rows" && liveRecord?.rollbackTo && latest === liveRecord) {
    // The release live just before the go-back: the first older one that left the live site. Only a replaced one, and never
    // the go-back's own target, was taken off by it; one taken off when release was switched off wasn't.
    const before = records.slice(records.indexOf(liveRecord) + 1).find((record) => !record.served && (record.state === "replaced" || record.state === "unpublished")) ?? null;
    takenOff = before && before.state === "replaced" && before.id !== liveRecord.rollbackTo ? before : null;
  }
  const goBackTo = liveRecord && !liveRecord.rollbackTo && !going ? (history.rows.find((row) => canGoBack(row) && row.release.commitSha !== liveRecord.commitSha)?.release ?? null) : null;
  return { live, going, failed, takenOff, goBackTo };
}

/** Releasing's steps, as the demo names them, and going back's. */
export const RELEASE_STEPS = ["Build", "Upload", "Switch customers over", "Health check"] as const;
export const GO_BACK_STEPS = ["Switch customers back", "Health check"] as const;

/**
 * Which step a release on its way is at, from its state alone. Approximate: the room records no timing per step, so queued is
 * read as building, uploading (or not yet sure how an upload ended) as uploading, and switched-but-not-yet-seen-served as the
 * health check. A go-back has two steps: switching back, then the check.
 */
export function stepAt(release: ReleaseRecord): number {
  const check = release.state === "awaiting_confirmation";
  if (release.rollbackTo) return check ? 1 : 0;
  if (check) return 3;
  return release.state === "queued" ? 0 : 1;
}

/** Codes a production release fails with whose words differ from a preview's. Anything else is said as `failureWords` says it. */
const PRODUCTION_FAILURES: Record<string, string> = {
  release_marker_missing: "the new version didn't answer on the app's address in time",
  release_env_changed: "the app's environment variables changed after the release was asked for",
  // Issue 835 (RELEASE-BRANCHES.md, 3.5): another merge reached the branch after it was asked for. What was live stayed live.
  release_candidate_stale: "a newer merge reached the repository after it was asked for, so it would have left that work out",
  // Slice R3, the demo's History words: GitHub's word on the release branch, read at approval and as it went live.
  release_would_discard_live: "it would have removed what was live",
  release_branch_unverified: "Podster couldn't check the release branch on GitHub",
  release_branch_unexpected: "the release branch on GitHub wasn't where Podster left it",
};

export const releaseFailureWords = (code: string | null) => (code !== null && PRODUCTION_FAILURES[code] ? PRODUCTION_FAILURES[code] : failureWords(code));

/**
 * Which step a failed release stopped at, only where its code says so; null where it doesn't, and then no step is drawn.
 * Never a guess from the time it took.
 */
const FAILED_AT: Record<string, number> = {
  release_directory_missing: 0,
  release_too_large: 0,
  release_too_many_files: 0,
  release_file_too_large: 0,
  release_upload_attempts: 1,
  release_attempts_exhausted: 1,
  release_marker_missing: 3,
};

export const failedStep = (code: string | null): number | null => (code !== null && code in FAILED_AT ? FAILED_AT[code] : null);

/** A release in Ship's words: its number where the server gave this viewer numbers, and otherwise its commit. */
export const releaseLabel = (release: ReleaseRecord) => (release.number !== null ? `Release ${release.number}` : `The release of commit ${shortCommit(release.commitSha)}`);

/** The same, inside a sentence. */
export const releaseInSentence = (release: ReleaseRecord) => (release.number !== null ? `release ${release.number}` : `the release of commit ${shortCommit(release.commitSha)}`);

/** The live heading: "Release 4 is live", "Release 3 is live again" after a go-back, or the commit where there's no number. */
export function liveHeading(live: NonNullable<ReleaseNow["live"]>): string {
  if (live.againOf) return `${releaseLabel(live.againOf)} is live again`;
  return live.release.number !== null ? `Release ${live.release.number} is live` : `Commit ${shortCommit(live.release.commitSha)} is live`;
}
