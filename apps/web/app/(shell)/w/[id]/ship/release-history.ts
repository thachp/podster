import type { TaskRelease } from "../tasks/release-stage";
import type { ShipTask } from "./ship-model";

/**
 * Releases' History, as the demo shows it under the release step (owner, 2026-11-29). No read lists a room's releases, so
 * this is each checked task's latest release attempt, by `getTaskReleaseStatus`: at most one row a task, for the newest
 * finished tasks Ship read. Live is `served` alone. Releases still waiting for approval or on their way are step 3's, so
 * they aren't repeated here. The time is the server's own, when the room recorded the state shown.
 */
export type HistoryKind = "live" | "replaced" | "unpublished" | "failed" | "declined";

export type HistoryRow = { task: ShipTask; release: TaskRelease; kind: HistoryKind };

const KIND: Partial<Record<TaskRelease["state"], HistoryKind>> = { replaced: "replaced", unpublished: "unpublished", failed: "failed", declined: "declined" };

const kindOf = (release: TaskRelease): HistoryKind | null => (release.served ? "live" : (KIND[release.state] ?? null));

/** Live first, then newest recorded first. */
export function releaseHistory(tasks: ShipTask[]): HistoryRow[] {
  const rows = tasks.flatMap((task) => {
    if (task.release.kind !== "release") return [];
    const kind = kindOf(task.release.release);
    return kind ? [{ task, release: task.release.release, kind }] : [];
  });
  return rows.toSorted((a, b) => Number(b.kind === "live") - Number(a.kind === "live") || b.release.observed_at - a.release.observed_at);
}

/** Only a release that was live and has been replaced or taken off can be gone back to (`rollbackRelease`). */
export const canGoBack = (row: HistoryRow) => row.kind === "replaced" || row.kind === "unpublished";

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
