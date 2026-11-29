import type { GatewayResult } from "@/lib/gateway/result";
import type { TaskRelease } from "../tasks/release-stage";

/**
 * Releases' History, as the demo shows it under the release step (owner, 2026-11-29), from `listReleases` (the architect's
 * ruling of 2026-11-29): the room's own release records, newest first, 50 a page. The server lists each release only to
 * whoever is shown its task's change, and gives release numbers (r1, r2…) only to whoever sees the whole room; a guest is
 * refused. Live is `served` alone. Releases still waiting for approval or on their way are step 3's, so they aren't
 * repeated here. Times are the server's own. Nothing here decides anything: Rust decides a rollback again.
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
  finishedAt: number | null;
  rollbackTo: string | null;
};

export type HistoryKind = "live" | "replaced" | "unpublished" | "failed" | "declined";

export type HistoryRow = { release: ReleaseRecord; kind: HistoryKind };

/** What Ship drew from the read: rows, a refusal (a guest), or a read that failed. */
export type HistoryRead = { kind: "rows"; rows: HistoryRow[]; more: boolean; numbered: boolean } | { kind: "not-shown" } | { kind: "failed" };

const STATES = new Set<string>(["awaiting_approval", "queued", "uploading", "uncertain", "awaiting_confirmation", "served", "replaced", "unpublished", "declined", "failed"]);
const RELEASE_ID = /^rel_[0-9a-f]{32}$/;
const SHA = /^[0-9a-f]{40}$/;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const intOrNull = (value: unknown): number | null | undefined => (value === null ? null : typeof value === "number" && Number.isInteger(value) ? value : undefined);

function recordOf(value: unknown): ReleaseRecord | null {
  if (!isObject(value) || typeof value.id !== "string" || !RELEASE_ID.test(value.id) || typeof value.commit_sha !== "string" || !SHA.test(value.commit_sha)) return null;
  if (typeof value.state !== "string" || !STATES.has(value.state) || typeof value.served !== "boolean" || typeof value.requested_at !== "number") return null;
  const number = intOrNull(value.number);
  const approvedAt = intOrNull(value.approved_at);
  const finishedAt = intOrNull(value.finished_at);
  const taskId = typeof value.task_id === "string" ? value.task_id : value.task_id === null ? null : undefined;
  const rollbackTo = typeof value.rollback_to === "string" && RELEASE_ID.test(value.rollback_to) ? value.rollback_to : value.rollback_to === null ? null : undefined;
  if (number === undefined || (number !== null && number < 1) || approvedAt === undefined || finishedAt === undefined || taskId === undefined || rollbackTo === undefined) return null;
  return { id: value.id, number, taskId, commitSha: value.commit_sha, state: value.state as TaskRelease["state"], served: value.served, requestedAt: value.requested_at, approvedAt, finishedAt, rollbackTo };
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

const KIND: Partial<Record<TaskRelease["state"], HistoryKind>> = { replaced: "replaced", unpublished: "unpublished", failed: "failed", declined: "declined" };

const kindOf = (release: ReleaseRecord): HistoryKind | null => (release.served ? "live" : (KIND[release.state] ?? null));

/** Live first, then the server's own order, newest first. */
export function releaseHistory(releases: ReleaseRecord[]): HistoryRow[] {
  const rows = releases.flatMap((release) => {
    const kind = kindOf(release);
    return kind ? [{ release, kind }] : [];
  });
  return rows.toSorted((a, b) => Number(b.kind === "live") - Number(a.kind === "live"));
}

/** The read, for History. `null` when it wasn't asked: release is off for the deployment. */
export function historyRead(result: GatewayResult<unknown> | null): HistoryRead | null {
  if (result === null) return null;
  if (!result.ok) return result.status === 403 ? { kind: "not-shown" } : { kind: "failed" };
  const page = parseReleaseList(result.data);
  if (!page) return { kind: "failed" };
  return { kind: "rows", rows: releaseHistory(page.releases), more: page.more, numbered: page.releases.some((release) => release.number !== null) };
}

/** Only a release that was live and has been replaced or taken off can be gone back to (`rollbackRelease`). */
export const canGoBack = (row: HistoryRow) => row.kind === "replaced" || row.kind === "unpublished";

/** When the room last moved the release: its end, its approval, or its request. */
export const historyAt = (release: ReleaseRecord) => release.finishedAt ?? release.approvedAt ?? release.requestedAt;

/** A release's name in the room: its number when the server gave one. */
export const releaseName = (release: ReleaseRecord) => (release.number !== null ? `r${release.number}` : null);

const WHEN = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });

/** A server time in UTC, the same on both sides of the render, since the server doesn't know the reader's zone. */
export const historyTime = (at: number) => `${WHEN.format(at)} UTC`;

/** What each row says of its release, in Ship's words. Never a server's text. */
export const HISTORY_WORDS: Record<HistoryKind, { word: string; meaning: "done" | "neutral" | "failed" }> = {
  live: { word: "Live", meaning: "done" },
  replaced: { word: "Replaced by a later release · changes kept", meaning: "neutral" },
  unpublished: { word: "Taken off when release was switched off · changes kept", meaning: "neutral" },
  failed: { word: "Didn't go live", meaning: "failed" },
  declined: { word: "Declined", meaning: "neutral" },
};
