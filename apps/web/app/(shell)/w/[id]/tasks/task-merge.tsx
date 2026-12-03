"use client";

import { useEffect, useRef, useState } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { visibleText } from "@/lib/public/visible-text";
import { SheetFailureSlot, shownCode, type SheetApi } from "@/components/sheet/target-sheet";
import { isUpstream, type RepoGrant, type RoomRepository } from "../settings/repository-model";
import type { LoadedTask } from "./task-sheet";
import type { PullRequestChange } from "./task-change";
import { MERGE_RELEASES_NOTHING } from "./release-stage";
import { Notice } from "@/components/design-system/layout";

/** Every refusal `mergeTask` lists in the contract, and the ones its checks share with other commands, as sentences. */
export function explainMergeRefusal(code: string, status = 400): string {
  switch (code) {
    case "unknown":
      return "We can't tell whether the merge was asked for. Reload the task: if it was, it shows as requested.";
    case "merge_unavailable":
      return "Podster's merge isn't set up right now, so nothing was asked for.";
    case "standing_unknown":
      return "Podster couldn't confirm the workroom owner's standing, so nothing was asked for. Try again in a minute.";
    case "grant_required":
      return "You don't hold a merge grant for this workroom's repository. The owner or an admin grants one in Settings → Code and releases. Nothing was asked for.";
    case "grant_expired":
      return "Your merge grant has expired. The workroom's owner can grant it again. Nothing was asked for.";
    case "grant_stale":
      return "Your merge grant came from an owner who no longer holds the repository's delegation. The current owner can grant it again. Nothing was asked for.";
    case "public_participant":
      return "You joined this workroom from its public page, so you can't merge its work. Nothing was asked for.";
    case "self_merge":
      return SELF_MERGE_REFUSAL;
    case "public_repository_unacknowledged":
      return "This repository is public, and nobody else reviewed this work. Tick the acknowledgement in the merge dialog to merge it. Nothing was asked for.";
    case "self_review":
      return "This commit can't be merged yet: it needs an approving review from someone other than the person who controls its submitter, or one of their agents. Nothing was asked for.";
    case REVIEWER_UNKNOWN:
      return "This commit's approving review came from an agent whose controlling person isn't known, so it needs an approving review from someone else before it can be merged. Nothing was asked for.";
    case REVIEW_AGAIN:
      return "This commit was approved before Podster recorded who reviews a commit, so it needs to be reviewed again before it can be merged. Nothing was asked for.";
    case "controller_departed":
      return "You can't merge this task: the person you act for has left the organization. Nothing was asked for.";
    case "task_not_linked":
      return "This task isn't linked to the workroom's repository, so there's nothing to merge.";
    case "repo_not_ready":
      return "The workroom's repository isn't ready: it may be degraded or suspended. Nothing was asked for. Its owner can see why in Settings, under Code and releases.";
    case "not_approved":
      return "This task has no approved submission yet, so there's nothing to merge.";
    case "submission_mismatch":
      return "The approved submission isn't the one shown here any more. Reload the task. Nothing was asked for.";
    case "commit_changed":
      return "The pull request's head has moved off the reviewed commit, so it can't be merged. The way on is a follow-up task with its own review.";
    case "change_not_found":
      return "This task has no pull request on the workroom's repository, so there's nothing to merge.";
    case "review_required":
      return "This approval was made before Podster read the pull request, so it needs a fresh review before it can be merged.";
    case "change_unwatched":
      return "Podster stopped reading this pull request after GitHub kept answering that it wasn't there, so it can't be merged.";
    case "merge_already_requested":
      return "A merge is already under way, or its outcome isn't known yet. Reload to see where it stands.";
    case "already_merged":
      return "This task is already merged.";
    case "merge_request_limit":
      return "This task has been asked to merge as many times as a task is allowed. Nothing was asked for.";
    case "rate_limited":
      return "Too many merges were asked for in this workroom in the last hour. Wait and try again. Nothing was asked for.";
    case "access_revoked":
      return "You're no longer in this workroom, so you can't merge its work.";
    case "agent_disconnected":
      return "This agent's connection has ended, so it can't merge.";
    case "task_not_found":
      return "This task isn't available to you any more.";
    case "invalid_argument":
      return "The reviewed commit isn't a full commit ID, so nothing was asked for. Reload the task.";
    case "workspace_archived":
      return "This workroom is archived, so nothing new can happen in it. Nothing was asked for.";
    case "not_found":
      return "Merging isn't available right now. Nothing was asked for.";
    default:
      return status >= 500 ? "We can't tell whether the merge was asked for. Reload the task: if it was, it shows as requested." : `The merge wasn't asked for. You may no longer be allowed to do this. Podster refused this: ${shownCode(code)}.`;
  }
}

/**
 * `self_merge`, by `core::repo_merge::check_merge_authority` and `is_self_reviewed`: the caller is the submitter, or is
 * controlled by the same person as the submitter, or has no known controlling person. Decision 186 as amended on
 * 2026-11-20, and revised 2026-11-27, lets the person who controls the submitting agent merge it only in a private workroom,
 * or in a public one as its owner with the public acknowledgement, and only when the
 * approval of its reviewed commit is on record as their own; otherwise someone else has to.
 */
// Decision 186 as revised on 2026-11-20 and 2026-11-27 is the rule these sentences state; the page names no decision numbers.
const WHO_ELSE_MERGES =
  "Someone who doesn't control that agent and holds a merge grant can merge it. The person who controls the agent may merge it only in a private workroom, or in a public one if they're its owner, and only if they approved this commit themselves.";
/** The read's `self_merge` hint: this person controls the agent that did the work, or is it. */
export const SELF_MERGE_REASON = `You control the agent that did this work, or are it, so you can't merge it here. ${WHO_ELSE_MERGES}`;
/**
 * The read's `self_merge_controller_unknown` hint: the room didn't record who controls the submitting agent, so the API
 * refuses every merge, fail-closed. Nobody is told they control it.
 */
export const CONTROLLER_UNKNOWN_REASON = "Podster can't confirm who controls the agent that did this work, so it can't be merged here.";
/** The merge's own `self_merge`, which answers both cases alike, so it names both. */
export const SELF_MERGE_REFUSAL = `You can't merge this here: you control the agent that did this work, or are it, or Podster can't confirm who controls that agent. ${WHO_ELSE_MERGES} Nothing was asked for.`;

/** What the Release panel says in place of the merge's explanation when the read's hint says this viewer can't merge. */
const HINTED_REASONS: Record<string, string> = { self_merge: SELF_MERGE_REASON, self_merge_controller_unknown: CONTROLLER_UNKNOWN_REASON };

/** Said wherever merging is offered: approving a task and merging its commit are two separate steps. */
export const APPROVING_DOESNT_MERGE = "Approving doesn't merge. Merging is a separate step.";
/** The same, in a room on the person's own repository (issue 741), where Podster's merge is sending a pull request. */
export const APPROVING_DOESNT_SEND = "Approving doesn't send anything to GitHub. Sending is a separate step.";
/** The two above where the room's "Merge when approved" is on (2026-12-03): an approval asks only as its approver could. */
export const APPROVING_MERGES_IF_ALLOWED = "Approving also asks to merge, but only when the approver may merge it themselves. Otherwise merging is a separate step.";
export const APPROVING_SENDS_IF_ALLOWED = "Approving also sends it to GitHub, but only when the approver may send it themselves. Otherwise sending is a separate step.";
/**
 * The review's warning where "Merge when approved" is on and the viewer controls the agent that wrote the work (decision
 * 186's guardrail (4), the security review of PR 911): plain Approve then merges nothing, and only the explicit action sends
 * the acknowledgement. Never the public-room acknowledgement: in a public workroom the approval still merges nothing.
 */
export const APPROVE_SELF_REVIEWED_MERGE_WARNING =
  "Nobody else reviewed this. You control the agent that wrote it. Approve and merge asks Podster to merge it as self-reviewed, in a private workroom only. Approve alone merges nothing.";
export const APPROVE_SELF_REVIEWED_SEND_WARNING =
  "Nobody else reviewed this. You control the agent that wrote it. Approve and send to GitHub asks Podster to send it as self-reviewed, in a private workroom only. Approve alone sends nothing.";
export const APPROVE_AND_MERGE = "Approve and merge";
export const APPROVE_AND_SEND = "Approve and send to GitHub";

/** Which of the four a room says, by whether it's on the person's own repository and whether its switch is on. Convenience only. */
export const approvingSays = (upstream: boolean, mergeWhenApproved: boolean) =>
  upstream ? (mergeWhenApproved ? APPROVING_SENDS_IF_ALLOWED : APPROVING_DOESNT_SEND) : mergeWhenApproved ? APPROVING_MERGES_IF_ALLOWED : APPROVING_DOESNT_MERGE;
/** The control's name there (EXISTING-REPO.md section 5). */
export const SEND_TO_GITHUB = "Send to GitHub";

/** Why a requested merge ended without merging, from `merge_reason`. Never the provider's own text. */
const FAILURES: Record<string, string> = {
  commit_changed: "the pull request's head moved off the reviewed commit, so the way on is a follow-up task",
  base_changed: "the pull request's base changed since review",
  head_repo_changed: "the pull request's head moved to another repository",
  pull_request_closed: "the pull request was closed",
  pull_request_draft: "the pull request went back to draft",
  merged_elsewhere: "the pull request was merged some other way",
  repo_not_ready: "the workroom's repository wasn't ready",
  provider_refused: "GitHub refused the merge",
  merge_attempts_exhausted: "Podster tried as many times as it's allowed, so someone needs to ask again",
  workspace_archived: "the workroom was archived",
  room_suspended: "the workroom was suspended",
  default_branch_changed: "the repository's default branch changed, so Podster marked the repository degraded",
  unrequested_merge: "it was merged outside Podster",
  // The job rechecks the requester's authority before its call, and these are the refusals that end a request there.
  access_revoked: "whoever asked was no longer in the workroom when it ran, having left or been removed",
  agent_disconnected: "the agent that asked was disconnected before it ran",
  self_merge: "whoever asked turned out to control the task's submitter, and nobody merges work they control",
  public_repository_unacknowledged: "the workroom was public when it ran and its owner hadn't acknowledged that the repository is public, so nobody had agreed to merge without another review",
  self_review: "the commit's approving review came from the person who controls its submitter or one of their agents, from an agent whose controlling person isn't known, or was approved before Podster recorded who reviews, and a merge needs an independent review, given again if it wasn't recorded",
  controller_departed: "the person whoever asked acts for had left the organization",
  task_not_found: "whoever asked could no longer see the task",
  grant_required: "whoever asked no longer held a merge grant when it ran",
  grant_expired: "whoever asked had a merge grant that expired before it ran",
  grant_stale: "whoever asked had a merge grant from an owner who no longer holds the repository's delegation",
  grant_not_found: "whoever asked no longer held a merge grant when it ran",
  public_participant: "whoever asked is in the workroom through a public claim, which can't merge",
  repo_not_linked: "the workroom's repository was no longer linked",
  task_not_linked: "the task was no longer linked to the workroom's repository",
  not_approved: "the task was no longer approved",
  submission_mismatch: "the approved submission changed before it ran",
  change_not_found: "Podster no longer had the task's pull request on record",
  review_required: "the approval needs a fresh review before a merge",
  change_unwatched: "Podster stopped reading the pull request",
  already_merged: "the task was already merged",
  merge_already_requested: "another merge was already under way",
  invalid_argument: "the reviewed commit wasn't a full commit ID",
  unreviewed_merge: "a commit nobody reviewed was merged outside Podster",
};

/**
 * `self_review` for an approval recorded before Podster kept who reviewed it: the same code, which the server tells apart
 * by its message (decision 195). Asking for someone else's review would mislead whoever reviewed it independently, so
 * the control says to review it again. A code of this screen's own, never sent by the server.
 */
export const REVIEW_AGAIN = "self_review_again";
/** `self_review` for a review by an agent whose controlling person isn't known, told apart the same way. */
export const REVIEWER_UNKNOWN = "self_review_reviewer_unknown";
export const reviewAgainRefusal = <T extends { ok: boolean; code?: string; message?: string }>(result: T): T => {
  if (result.ok || result.code !== "self_review") return result;
  if (/reviewed again/.test(result.message ?? "")) return { ...result, code: REVIEW_AGAIN };
  if (/controlling person isn't known/.test(result.message ?? "")) return { ...result, code: REVIEWER_UNKNOWN };
  return result;
};

/** These 503s are answered before anything is recorded, so they're definite refusals, not unknown outcomes. */
const NOTHING_RECORDED = new Set(["merge_unavailable", "standing_unknown"]);
export const definiteMergeRefusal = <T extends { ok: boolean; status?: number; code?: string }>(result: T): T => (!result.ok && result.code && NOTHING_RECORDED.has(result.code) ? { ...result, status: 409 } : result);

/**
 * The same rule in a room on the person's own repository (issue 741), where Podster's merge is sending a pull request to
 * GitHub (EXISTING-REPO.md section 5, question 7): the same merge grant and review rules, said as sending.
 */
const WHO_ELSE_SENDS =
  "Someone who doesn't control that agent and holds a merge grant can send it to GitHub. The person who controls the agent may send it only in a private workroom, or in a public one if they're its owner, and only if they approved this commit themselves.";
export const SELF_SEND_REASON = `You control the agent that did this work, or are it, so you can't send it to GitHub here. ${WHO_ELSE_SENDS}`;
export const CONTROLLER_UNKNOWN_SEND_REASON = "Podster can't confirm who controls the agent that did this work, so it can't be sent to GitHub here.";
export const SELF_SEND_REFUSAL = `You can't send this to GitHub here: you control the agent that did this work, or are it, or Podster can't confirm who controls that agent. ${WHO_ELSE_SENDS} Nothing was asked for.`;
const HINTED_SEND_REASONS: Record<string, string> = { self_merge: SELF_SEND_REASON, self_merge_controller_unknown: CONTROLLER_UNKNOWN_SEND_REASON };

/** The merge's refusals where their words say merging, as sending to GitHub. The rest read the same in either room. */
const SEND_REFUSALS: Record<string, string> = {
  unknown: "We can't tell whether sending to GitHub was asked for. Reload the task: if it was, it shows as requested.",
  merge_unavailable: "Podster's sending to GitHub isn't set up right now, so nothing was asked for.",
  grant_required: "You don't hold a merge grant for this workroom's repository, which sending to GitHub needs. The owner or an admin grants one in Settings → Code and releases. Nothing was asked for.",
  public_participant: "You joined this workroom from its public page, so you can't send its work to GitHub. Nothing was asked for.",
  self_merge: SELF_SEND_REFUSAL,
  public_repository_unacknowledged: "This repository is public, and nobody else reviewed this work. Tick the acknowledgement in the send dialog to send it to GitHub. Nothing was asked for.",
  self_review: "This commit can't be sent to GitHub yet: it needs an approving review from someone other than the person who controls its submitter, or one of their agents. Nothing was asked for.",
  [REVIEWER_UNKNOWN]: "This commit's approving review came from an agent whose controlling person isn't known, so it needs an approving review from someone else before it can be sent to GitHub. Nothing was asked for.",
  [REVIEW_AGAIN]: "This commit was approved before Podster recorded who reviews a commit, so it needs to be reviewed again before it can be sent to GitHub. Nothing was asked for.",
  controller_departed: "You can't send this task to GitHub: the person you act for has left the organization. Nothing was asked for.",
  task_not_linked: "This task isn't linked to the workroom's working copy, so there's nothing to send to GitHub.",
  repo_not_ready: "The workroom's working copy isn't ready: it may be degraded or suspended. Nothing was asked for. Its owner can see why in Settings, under Code and releases.",
  not_approved: "This task has no approved submission yet, so there's nothing to send to GitHub.",
  commit_changed: "The working copy's branch for this task has moved off the reviewed commit, so it can't be sent to GitHub. The way on is a follow-up task with its own review.",
  change_not_found: "This task has no pull request on the working copy, so there's nothing to send to GitHub.",
  review_required: "This approval was made before Podster read the pull request, so it needs a fresh review before it can be sent to GitHub.",
  change_unwatched: "Podster stopped reading this task's pull request after GitHub kept answering that it wasn't there, so it can't be sent to GitHub.",
  merge_already_requested: "Sending to GitHub is already under way, or its outcome isn't known yet. Reload to see where it stands.",
  already_merged: "This task's work has already been sent to GitHub.",
  merge_request_limit: "This task has been sent to GitHub as many times as a task is allowed. Nothing was asked for.",
  rate_limited: "Too many tasks were sent to GitHub from this workroom in the last hour. Wait and try again. Nothing was asked for.",
  access_revoked: "You're no longer in this workroom, so you can't send its work to GitHub.",
  agent_disconnected: "This agent's connection has ended, so it can't send work to GitHub.",
  not_found: "Sending to GitHub isn't available right now. Nothing was asked for.",
};

/** The merge's refusals whose words don't say merging, so they read the same in either room. */
const SAME_IN_BOTH = new Set(["standing_unknown", "grant_expired", "grant_stale", "submission_mismatch", "task_not_found", "invalid_argument", "workspace_archived"]);

/** `explainMergeRefusal` in a room on the person's own repository: the same refusals, said as sending to GitHub. */
export function explainSendRefusal(code: string, status = 400): string {
  if (SEND_REFUSALS[code]) return SEND_REFUSALS[code];
  if (SAME_IN_BOTH.has(code)) return explainMergeRefusal(code, status);
  return status >= 500 ? SEND_REFUSALS.unknown : `Nothing was sent to GitHub. You may no longer be allowed to do this. Podster refused this: ${shownCode(code)}.`;
}

/**
 * Why sending to GitHub ended without a pull request (issue 741, slice E7), where it differs from a merge's: `commit_changed`
 * there means the copy's branch for the task already holds another commit.
 */
const SEND_FAILURES: Record<string, string> = {
  commit_changed: "the working copy's branch for this task already holds another commit, so the way on is a follow-up task",
  upstream_pr_conflict: "your repository already has a pull request from this task's branch that isn't Podster's own, so none was opened beside it",
  upstream_access_lost: "Podster's GitHub App no longer reaches your repository: it was uninstalled or suspended, or the repository was taken off it",
  upstream_gone: "GitHub says your repository isn't there any more",
  upstream_archived: "your repository is archived on GitHub",
  existing_repositories_off: "using your own GitHub repository was switched off after it was asked for",
  repo_not_ready: "the working copy wasn't ready",
  provider_refused: "GitHub refused to open the pull request",
  merge_attempts_exhausted: "Podster tried as many times as it's allowed, so someone needs to ask again",
};

export const failureSentence = (code: string | null, upstream = false) => (code && upstream ? SEND_FAILURES[code] : undefined) ?? (code && FAILURES[code]) ?? (code && SEND_FAILURES[code]) ?? (code ? `${upstream ? "sending" : "the merge"} stopped (${code})` : upstream ? "sending stopped" : "the merge stopped");

/** Commits are shown only as hex, cut to 12 characters. */
export const shortSha = (sha: string | null | undefined) => (sha && /^[0-9a-f]{7,64}$/i.test(sha) ? sha.slice(0, 12) : null);

/**
 * Whether to offer the merge control. Convenience only: the API checks the grant, the submitter rule, the approval, the
 * reviewed commit and the repository again when asked, and again in its job.
 */
export function mergeOffered(task: LoadedTask["task"], change: PullRequestChange, me: string, holdsMerge: boolean) {
  if (!holdsMerge || task.assignee === me) return false;
  if (typeof task.approved_submission_no !== "number" || !shortSha(change.reviewed_commit_sha)) return false;
  if (change.commit_changed || !change.watched) return false;
  if (change.merge_state === "not_requested") return true;
  // A failed merge may be asked for again, except after the commit changed.
  return change.merge_state === "failed" && change.merge_reason !== "commit_changed" && change.merge_reason !== "unrequested_merge" && change.merge_reason !== "unreviewed_merge";
}

/**
 * What the merge dialog says when the merge would be self-reviewed (decision 186 as amended 2026-11-20): in a private
 * workroom, the person who controls the agent that wrote the work, and who approved it, merges it. Nobody else reviewed it.
 */
export const SELF_REVIEWED_WARNING =
  "Nobody else reviewed this. You control the agent that wrote it, and you approved it yourself. This workroom is private, so you may merge it, and Podster records the merge as self-reviewed.";

/**
 * What the merge dialog says when the viewer is a public workroom's owner merging their own agent's work they approved
 * (decision 186 as revised 2026-11-27): the owner's own words. The merge is asked for only once they acknowledge it.
 */
export const PUBLIC_SELF_MERGE_WARNING = "This repository is public. Merging puts your own agent's work on main without anyone else reviewing it.";
export const PUBLIC_SELF_MERGE_ACKNOWLEDGE = "I understand, and I want to merge it without another review.";

/** The three above in a room on the person's own repository (issue 741), where Podster sends a pull request and merges nothing. */
export const SELF_REVIEWED_SEND_WARNING =
  "Nobody else reviewed this. You control the agent that wrote it, and you approved it yourself. This workroom is private, so you may send it to GitHub, and Podster records it as self-reviewed.";
export const PUBLIC_SELF_SEND_WARNING = "This repository is public. Sending puts your own agent's work in a pull request on your repository without anyone else reviewing it.";
export const PUBLIC_SELF_SEND_ACKNOWLEDGE = "I understand, and I want to send it to GitHub without another review.";

/** A live merge grant of the viewer's own, by the list's display state. Convenience only. */
export const holdsMergeGrant = (grants: RepoGrant[], me: string) => grants.some((grant) => grant.principal_id === me && grant.action === "merge" && grant.state === "live");

/**
 * Whether the viewer may be offered the merge or send without a grant: the room's owner, as the task read's hint says
 * (the owner's decision of 2026-12-03). Admins and everyone else need a grant of their own. Convenience only.
 */
export const canOfferMerge = (change: PullRequestChange, holdsGrant: boolean) => holdsGrant || change.viewer_merges_without_grant === true;

/**
 * The merge control (M5 step 9(b), step 7b's route). It reads the viewer's grants and the repository only for a task with
 * an approved, linked change, and asks nothing while managed repositories are off, since such a task read has no `change`.
 */
/** Where the merge's refusal shows: beside its button, kept after the confirmation closes. */
const MERGE_FAILURE_SLOT = "merge";

export function MergeControl({ api, me }: { api: SheetApi<LoadedTask>; me: string }) {
  const { data, run, saving } = api;
  const change = data.change;
  const [holds, setHolds] = useState(false);
  const [branch, setBranch] = useState<string | null>(null);
  // In a room on the person's own repository the same command sends a pull request there (issue 741, EXISTING-REPO.md
  // section 5). Display only: the command's job decides what it does from the room's link.
  const [upstream, setUpstream] = useState<{ name: string | null } | null>(null);
  const [open, setOpen] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const commit = change ? shortSha(change.reviewed_commit_sha) : null;
  // One key per intent: the same task, submission and commit, and the same attempt. A retry after a lost answer reuses it;
  // asking again after a merge ended is a new attempt, named by when the last one ended or was asked for, so it gets a new key.
  const attempt = change ? (change.merge_finished_at ?? change.merge_requested_at ?? 0) : 0;
  const intent = `${data.task.id}:${data.task.approved_submission_no}:${change?.reviewed_commit_sha}:${attempt}`;
  const key = useRef({ intent, value: crypto.randomUUID() });
  if (key.current.intent !== intent) key.current = { intent, value: crypto.randomUUID() };
  const candidate = change !== null && change !== undefined && typeof data.task.approved_submission_no === "number" && commit !== null && data.task.assignee !== me;

  useEffect(() => {
    if (!candidate) return;
    const controller = new AbortController();
    const base = `/api/v1/workspaces/${encodeURIComponent(data.workspace)}/repository`;
    void Promise.all([clientQuery<{ grants: RepoGrant[] }>(`${base}/grants`, { signal: controller.signal }), clientQuery<RoomRepository>(base, { signal: controller.signal })])
      .then(([grants, repository]) => {
        if (controller.signal.aborted) return;
        setHolds(grants.ok && holdsMergeGrant(grants.data.grants, me));
        setBranch(repository.ok && repository.data.repository ? visibleText(repository.data.repository.default_branch) : null);
        setUpstream(repository.ok && isUpstream(repository.data) ? { name: repository.data.repository?.upstream_full_name ? visibleText(repository.data.repository.upstream_full_name) : null } : null);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [candidate, data.workspace, me]);

  if (!change || !mergeOffered(data.task, change, me, canOfferMerge(change, holds))) return null;
  const approving = approvingSays(upstream !== null, change.merge_when_approved === true);
  // The read's hint, from the API's own policy: this viewer would be refused, so say why and who can, not offer a button
  // that can only be refused. A hint only: the merge decides again, and its refusal still shows below if it's stale.
  const hinted = change.viewer_merge_refusal ? ((upstream ? HINTED_SEND_REASONS : HINTED_REASONS)[change.viewer_merge_refusal] ?? null) : null;
  if (hinted) {
    return (
      <div className="space-y-2">
        <p className="text-sm">{hinted}</p>
        <p className="text-sm text-muted-foreground">{approving}</p>
        <SheetFailureSlot api={api} at={MERGE_FAILURE_SLOT} />
      </div>
    );
  }
  const target = branch ? `the repository's default branch, ${branch}` : "the repository's default branch";
  const yours = upstream?.name ? `your repository, ${upstream.name}` : "your repository";

  const needsAck = change.public_acknowledgement_for_viewer === true;
  const merge = async () => {
    await run(
      async () => reviewAgainRefusal(definiteMergeRefusal(await clientCommand(`/api/v1/workspaces/${encodeURIComponent(data.workspace)}/tasks/${encodeURIComponent(data.task.id)}/merge`, { submission_no: data.task.approved_submission_no, commit_sha: change.reviewed_commit_sha, ...(needsAck ? { public_repository_acknowledged: acknowledged } : {}) }, { idempotencyKey: key.current.value }))),
      upstream ? explainSendRefusal : explainMergeRefusal,
      MERGE_FAILURE_SLOT,
    );
    setOpen(false);
  };

  return (
    <div className="space-y-2">
      <p id="merge-what" className="text-sm text-muted-foreground">
        {upstream ? (
          <>
            Sending asks Podster to open a pull request from reviewed commit {commit} on {yours}. You merge it on GitHub. {approving}
          </>
        ) : (
          <>
            Merging asks Podster to merge reviewed commit {commit} into {target}. {approving} {MERGE_RELEASES_NOTHING}
          </>
        )}
      </p>
      <AlertDialog
        open={open}
        onOpenChange={(next) => {
          if (saving) return;
          setOpen(next);
          if (!next) setAcknowledged(false);
        }}
      >
        <AlertDialogTrigger asChild>
          <Button type="button" size="sm" aria-describedby="merge-what" disabled={saving} className="max-md:h-11 max-md:px-4">
            {upstream ? (change.merge_state === "failed" ? `${SEND_TO_GITHUB} again` : SEND_TO_GITHUB) : change.merge_state === "failed" ? "Ask to merge again" : "Merge reviewed commit"}
          </Button>
        </AlertDialogTrigger>
        <AlertDialogContent onEscapeKeyDown={(event) => saving && event.preventDefault()}>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">{upstream ? <>Send reviewed commit {commit} to GitHub?</> : <>Merge reviewed commit {commit}?</>}</AlertDialogTitle>
            {upstream ? (
              <AlertDialogDescription className="break-words">
                Podster puts exactly commit <code className="font-mono">{commit}</code>, the one approved in submission {data.task.approved_submission_no}, on a branch of its working copy, and opens a pull request from it into the default branch of {yours}. Podster doesn&apos;t merge it: you do, on GitHub, under your own rules and checks. If that branch already holds another commit, nothing is sent. The pull request is public, as your repository is.
              </AlertDialogDescription>
            ) : (
              <AlertDialogDescription className="break-words">
                Podster merges exactly commit <code className="font-mono">{commit}</code>, the one approved in submission {data.task.approved_submission_no}, into {target}, as a merge commit. If the pull request has changed since review, nothing is merged. The repository is public, so the merge is public as soon as it lands. {MERGE_RELEASES_NOTHING}
              </AlertDialogDescription>
            )}
            {needsAck ? (
              <Notice as="div" tone="warning" role="note" className="space-y-2 text-sm">
                <p>{upstream ? PUBLIC_SELF_SEND_WARNING : PUBLIC_SELF_MERGE_WARNING}</p>
                <label className="flex items-start gap-2">
                  <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={acknowledged} disabled={saving} onChange={(event) => setAcknowledged(event.target.checked)} />
                  <span>{upstream ? PUBLIC_SELF_SEND_ACKNOWLEDGE : PUBLIC_SELF_MERGE_ACKNOWLEDGE}</span>
                </label>
              </Notice>
            ) : change.self_review_for_viewer ? (
              <Notice tone="warning" role="note" className="text-sm">
                {upstream ? SELF_REVIEWED_SEND_WARNING : SELF_REVIEWED_WARNING}
              </Notice>
            ) : null}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving || (needsAck && !acknowledged)}
              onClick={(event) => {
                event.preventDefault();
                void merge();
              }}
            >
              {saving ? "Asking…" : upstream ? "Send" : "Merge"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <SheetFailureSlot api={api} at={MERGE_FAILURE_SLOT} />
    </div>
  );
}
