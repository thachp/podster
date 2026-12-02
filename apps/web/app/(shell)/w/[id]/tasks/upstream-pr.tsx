"use client";

import { useEffect, useState, type ReactNode } from "react";
import { visibleText } from "@/lib/public/visible-text";
import { isUpstream, repositoryUrl, type RoomRepository, type UpstreamPullRequest } from "../settings/repository-model";
import { readRoomRepository } from "../settings/repository-read";
import { Timestamp } from "./task-bits";
import { TaskChangePanel, type PullRequestChange } from "./task-change";

/** The room's repository read, shared for a minute with the rest of the room's screens. Null until it answers, or if it can't. */
export function useRoomRepository(workspace: string): RoomRepository | null {
  const [room, setRoom] = useState<RoomRepository | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void readRoomRepository(workspace, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setRoom(result.ok ? result.data : null);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [workspace]);
  return room;
}

/** A pull request's state on the person's own repository, as Podster last read it. */
export const UPSTREAM_PR_STATES: Record<UpstreamPullRequest["state"], string> = { open: "Open on GitHub", merged: "Merged on GitHub", closed: "Closed on GitHub" };

/** The task's pull request on the upstream, from `upstream_pull_requests`: one a task. */
export const upstreamPullRequestFor = (room: RoomRepository | null, taskId: string) => room?.upstream_pull_requests?.find((pr) => pr.task_id === taskId) ?? null;

/**
 * The link to the pull request on GitHub, built only from the upstream's `owner/name` as the room's read gave it and the
 * pull request's number. Display only: a name never identifies the upstream.
 */
export function upstreamPullRequestUrl(room: RoomRepository | null, pr: UpstreamPullRequest): string | null {
  const name = room?.repository?.upstream_full_name;
  const base = name ? repositoryUrl(name) : null;
  return base && Number.isInteger(pr.pr_number) && pr.pr_number > 0 ? `${base}/pull/${pr.pr_number}` : null;
}

/**
 * Where a task's work stands on the person's own GitHub repository (issue 741, EXISTING-REPO.md section 5): sent, and then
 * open, merged or closed there, as Podster last read it. GitHub is the source of truth, and the person merges there.
 */
export function UpstreamPullRequestRow({ room, taskId, change }: { room: RoomRepository | null; taskId: string; change: PullRequestChange }) {
  const pr = upstreamPullRequestFor(room, taskId);
  if (!pr) {
    return change.merge_state === "sent" ? <p className="text-sm text-muted-foreground">Sent to GitHub. Podster hasn&apos;t read the pull request on your repository yet.</p> : null;
  }
  const href = upstreamPullRequestUrl(room, pr);
  const name = room?.repository?.upstream_full_name ? visibleText(room.repository.upstream_full_name) : "your repository";
  return (
    <div className="space-y-1.5">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-muted-foreground">On GitHub</dt>
        <dd className="min-w-0 break-words">
          <span className="block">
            Pull request #{pr.pr_number} · {UPSTREAM_PR_STATES[pr.state] ?? "State unknown"}
          </span>
          <span className="block text-xs text-muted-foreground">
            Opened <Timestamp at={pr.opened_at} /> on <span className="break-all font-mono">{name}</span>. Last read <Timestamp at={pr.observed_at} />.
          </span>
          {href ? (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow" className="text-primary underline">
              Open on GitHub
            </a>
          ) : null}
        </dd>
      </dl>
      {pr.state === "open" ? <p className="text-sm text-muted-foreground">You merge it on GitHub, under your own rules and checks. Podster doesn&apos;t merge it.</p> : null}
      {pr.state === "merged" ? <p className="text-sm text-muted-foreground">Merged on GitHub. The working copy picks it up at its next sync.</p> : null}
      {pr.state === "closed" ? <p className="text-sm">Closed on GitHub without merging. That&apos;s final for this task: the way on is a follow-up task.</p> : null}
    </div>
  );
}

/**
 * The task's Release panel, told whether the room's repository is the person's own (issue 741). Display only: in such a
 * room Podster's merge sends a pull request there, and the command's job decides that from the room's link.
 */
export function TaskReleasePanel({ workspace, taskId, change, mergeControl, deployment }: { workspace: string; taskId: string; change: PullRequestChange; mergeControl?: ReactNode; deployment?: ReactNode }) {
  const room = useRoomRepository(workspace);
  const upstream = isUpstream(room) || change.merge_state === "sent";
  return <TaskChangePanel change={change} upstream={upstream} mergeControl={mergeControl} deployment={deployment} upstreamState={upstream ? <UpstreamPullRequestRow room={room} taskId={taskId} change={change} /> : null} />;
}
