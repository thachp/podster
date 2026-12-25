"use client";

import { X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AgentContent, AuthorLine, type AgentAuthor } from "@/components/agent-content/agent-content";
import { plainLine, truncate } from "@/components/agent-content/text";
import { Kbd } from "@/components/design-system/bits";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { NextStep } from "@/components/design-system/next-step";
import { Popover, PopoverClose } from "@/components/design-system/popover";
import { Label } from "@/components/ui/label";
import { SheetFailureSlot, type SheetApi } from "@/components/sheet/target-sheet";
import { useShipOff } from "@/components/shell/shell-room";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { isUpstream, repositoryUrl } from "../settings/repository-model";
import { readRoomRepository } from "../settings/repository-read";
import type { RoomVisibilityValue } from "../settings/visibility-model";
import { FIELD_CLASS } from "./task-bits";
import { approvalBlocker, definiteRefusal, verifyProblem } from "./task-files-model";
import { APPROVE_AND_MERGE, APPROVE_AND_SEND, APPROVE_SELF_REVIEWED_MERGE_WARNING, APPROVE_SELF_REVIEWED_SEND_WARNING, APPROVING_DOESNT_MERGE, APPROVING_MERGES_IF_ALLOWED, shortSha } from "./task-merge";
import { asConflict, textNameOf, type Names, type Task } from "./task-model";
import type { PullRequestChange } from "./task-change";
import type { LoadedTask } from "./task-sheet";
import { AskedToHandIn } from "./deliverable-field";

/** Where a review's refusal shows: beside the Review button, and inside the popover while it's open. */
const REVIEW_FAILURE_SLOT = "review";

/** The popover's own name, and the demo's (PR 654). */
export const FINISH_YOUR_REVIEW = "Finish your review";

/** Typing anywhere keeps its keys: `]` only toggles the review from outside a field. */
const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || target.closest('[contenteditable]:not([contenteditable="false"])') !== null || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

/** A menu or list that's open somewhere on the page keeps Esc and `]` for itself: it closes first, as in the demo (77b6c973). */
const menuOpen = () => document.querySelector('[role="menu"], [role="listbox"]') !== null;

/** The popover's checklist stops at this many criteria, and each one's label at this many characters. */
const MAX_CHECKS = 20;
const MAX_CHECK_CHARS = 300;

/**
 * The criteria as a checklist the viewer ticks as they go, like the demo's "n of 4 checked", or null. Only criteria that are
 * a plain list, every line a top-level item, become one; anything else stays as formatted text. Each label is the item's
 * plain text, so nothing in it is formatted, followed or acted on, and an agent's `[x]` doesn't tick anything.
 */
export function criteriaChecklist(criteria: string | null): string[] | null {
  if (!criteria) return null;
  const lines = criteria.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0 || lines.length > MAX_CHECKS) return null;
  const items: string[] = [];
  for (const line of lines) {
    const match = /^(?:[-*+]|\d{1,3}[.)])[ \t]+(?:\[[ xX]\](?:[ \t]+|$))?(.*)$/.exec(line);
    const text = match ? plainLine(match[1]) : "";
    // An item with nothing after its marker, such as a bare `- [x]`, isn't a criterion: the list stays formatted text.
    if (!text) return null;
    const cut = truncate(text, MAX_CHECK_CHARS);
    items.push(cut.truncated ? `${cut.text}…` : cut.text);
  }
  return items;
}

/** One key per intent, so retrying after a lost response can't act twice. Changing what's being asked starts a new intent. */
function useIntentKey(intent: string) {
  const key = useRef({ intent, value: crypto.randomUUID() });
  if (key.current.intent !== intent) key.current = { intent, value: crypto.randomUUID() };
  return key.current.value;
}

const taskPath = (data: LoadedTask, action: string) => `/api/v1/workspaces/${encodeURIComponent(data.workspace)}/tasks/${encodeURIComponent(data.task.id)}/${action}`;

/**
 * The pull request's changes on GitHub, built only from the repository read's `owner/name` and the task's PR number, and
 * only when the two name the same repository. Review never previews an unmerged submission (decision 265): this is the code view.
 */
function useChangesLink(workspace: string, change: PullRequestChange | null | undefined, wanted: boolean) {
  const [href, setHref] = useState<string | null>(null);
  // Whether the room's repository is a working copy of the person's own (issue 741), for the words only: there Podster sends.
  const [upstream, setUpstream] = useState(false);
  useEffect(() => {
    if (!wanted || !change) return;
    const controller = new AbortController();
    // Shared for a minute with Ship and the popover's earlier opens, so opening it again reads nothing new.
    void readRoomRepository(workspace, controller.signal)
      .then((result) => {
        if (controller.signal.aborted || !result.ok || !result.data.repository) return;
        const repository = result.data.repository;
        setUpstream(isUpstream(result.data));
        const base = repository.provider_repo_id === change.provider_repo_id ? repositoryUrl(repository.full_name) : null;
        setHref(base && Number.isInteger(change.pr_number) && change.pr_number > 0 ? `${base}/pull/${change.pr_number}/files` : null);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [workspace, change, wanted]);
  return { href, upstream };
}

/**
 * Whether the room is private, by `getRoomVisibility`'s value, which a human member may read (the owner's ruling of
 * 2026-11-29). Read only when `wanted`: the self-reviewed approval below is offered only in a private room, as decision 186
 * allows it there alone, and the task screen's room read doesn't carry visibility. Anything but an answer of `private`,
 * a refusal or a failed read included, is not private, so the action stays hidden.
 */
function useRoomPrivate(workspace: string, wanted: boolean) {
  const [isPrivate, setPrivate] = useState(false);
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    void clientQuery<RoomVisibilityValue>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/visibility`, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setPrivate(result.ok && result.data.visibility === "private");
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [workspace, wanted]);
  return isPrivate;
}

/**
 * The Review button and its "Finish your review" popover (Radix, through the design system): the criteria, notes, and
 * Approve or Request changes. Approving is `verifyTask` alone and merges nothing (decision 264); a merge is its own step,
 * offered only where the server says the viewer may. `]` toggles it from anywhere outside a field, Esc closes it after any
 * open menu, and focus goes back to the button. Nothing here is optimistic: the Sheet reloads and shows what the server says.
 * As in the demo (55a43b1d) it's 420px wide, or the screen less its margins, and at most half the screen tall (320px at
 * least, and never more than fits); the body scrolls under a header that keeps the title and its close button in view.
 * Ticking a criterion is the viewer's own and stays on this screen: nothing sends it, records it or waits for it.
 */
export function ReviewPopover({ api, onNotice, criteria, author, external }: { api: SheetApi<LoadedTask>; onNotice: (notice: string | null) => void; criteria: string | null; author: AgentAuthor | null; external: boolean }) {
  const { data, run, saving, setDirty } = api;
  const submission = data.task.submission_no;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  // A linked task's approval names the commit its submission was made at, and the API refuses one that doesn't (the
  // contract's `VerifyTask.commit_sha`). Any other task's submission has none, and its approval sends none.
  const commit = data.submissions.find((item) => item.submission_no === submission)?.commit_sha ?? null;
  const approveKey = useIntentKey(`verify:${submission}:${commit ?? ""}`);
  // A separate intent: approving with the self-review acknowledgement is a different request from approving alone.
  const approveAckKey = useIntentKey(`verify-ack:${submission}:${commit ?? ""}`);
  const trimmed = reason.trim();
  const changesKey = useIntentKey(`changes:${submission}:${trimmed}`);
  // The reviewer named on a task reads all its submitted files (decision 97), so this is the whole of them.
  const files = (data.files ?? []).filter((file) => file.submission_no === submission);
  const blocker = approvalBlocker(files);
  const { href: changes, upstream } = useChangesLink(data.workspace, data.change, open);
  // "Merge when approved" is on and the viewer controls the agent that wrote this (the security review of PR 911): the
  // approval would be self-reviewed, so plain Approve merges nothing and only the explicit action acknowledges it.
  const selfReviewed = data.change?.merge_when_approved === true && data.change.viewer_controls_submitter === true;
  // Offered in a private room only: a public room's self-reviewed merge never comes from an approval (decision 186).
  const roomPrivate = useRoomPrivate(data.workspace, open && selfReviewed);
  const offerSelfReviewed = selfReviewed && roomPrivate;
  const short = shortSha(commit);
  const checklist = criteriaChecklist(criteria);
  const [checked, setChecked] = useState<readonly boolean[]>([]);
  const ticked = checklist ? checklist.filter((_, index) => checked[index]).length : 0;
  // Set while an Esc that a menu takes is on its way, so the popover stays open under it.
  const menuEsc = useRef(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !menuOpen()) return;
      menuEsc.current = true;
      setTimeout(() => (menuEsc.current = false), 0);
    };
    // The window hears a key before Radix's own listener on the document does.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  const onOpenChange = (next: boolean) => {
    if (!next && menuEsc.current) return;
    setOpen(next);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "]" || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || typing(event.target)) return;
      // Another dialog above the Sheet, such as a confirmation, keeps the keyboard, and so does an open menu.
      if (event.target instanceof HTMLElement && event.target.closest('[role="alertdialog"]')) return;
      if (menuOpen()) return;
      event.preventDefault();
      setOpen((was) => !was);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const approve = async (acknowledged = false) => {
    onNotice(null);
    const body = { submission_no: submission, ...(commit ? { commit_sha: commit } : {}), ...(acknowledged ? { self_review_acknowledged: true } : {}) };
    const result = await run(async () => definiteRefusal(asConflict(await clientCommand(taskPath(data, "verify"), body, { idempotencyKey: acknowledged ? approveAckKey : approveKey }))), verifyProblem, REVIEW_FAILURE_SLOT);
    if (!result?.ok) return;
    setOpen(false);
    setReason("");
    // What the server did, in Podster's words: an approval of a linked task leaves its commit unmerged (decision 264),
    // unless "Merge when approved" asked for it too, which the Release tab shows.
    const approved = `Approved submission ${submission}${short ? `, commit ${short}` : ""}.`;
    onNotice(!data.change ? `Approved submission ${submission}. This task is completed.` : data.change.merge_when_approved === true && (!selfReviewed || acknowledged) ? `${approved} Where you may merge it, merging was asked for too: the Release tab shows where it stands.` : `${approved} It isn't merged: merging is a separate step.`);
  };

  const requestChanges = async () => {
    if (!trimmed) return;
    onNotice(null);
    const result = await run(async () => asConflict(await clientCommand(taskPath(data, "request-changes"), { submission_no: submission, reason: trimmed }, { idempotencyKey: changesKey })), undefined, REVIEW_FAILURE_SLOT);
    if (!result?.ok) return;
    setOpen(false);
    setReason("");
    onNotice(`Requested changes to submission ${submission}.`);
  };

  return (
    <div className="flex w-full flex-col gap-2">
      <Popover
        open={open}
        onOpenChange={onOpenChange}
        label={FINISH_YOUR_REVIEW}
        align="end"
        className="w-[min(420px,calc(100vw-32px))] overflow-hidden p-0"
        trigger={
          <Button kind="need" needsYou className="max-md:h-11" aria-keyshortcuts="]">
            {`Review submission ${submission}${checklist ? " " : ""}`}
            {checklist ? <span className="font-normal">{`· ${ticked}/${checklist.length} checked`}</span> : null}
            <span aria-hidden>{open ? "\u25b4" : "\u25be"}</span>
          </Button>
        }
      >
        <div data-slot="review-scroll" className="max-h-[min(max(320px,50vh),var(--radix-popover-content-available-height,100vh))] overflow-y-auto overscroll-contain">
          <div data-slot="review-head" className="sticky top-0 z-10 flex items-center gap-2 border-b border-border bg-popover py-2 pr-2 pl-4">
            <h2 className="flex-1 text-[15px] font-semibold">{FINISH_YOUR_REVIEW}</h2>
            <PopoverClose asChild>
              <Button kind="ghost" size="sm" className="size-8 px-0 max-md:size-11" aria-label="Close review" title="Close (] or Esc)">
                <X aria-hidden />
              </Button>
            </PopoverClose>
          </div>
          <div className="flex flex-col gap-3 p-4">
            <p className="text-sm text-muted-foreground">
              Your decision applies to submission {submission} only
              {short ? <>, made at commit <code className="font-mono">{short}</code></> : null}
              {files.length > 0 ? `, and approving it records the exact ${files.length === 1 ? "file" : `${files.length} files`} it was submitted with, by SHA-256.` : "."}
            </p>
            {data.change ? (
              changes ? (
                <a href={changes} target="_blank" rel="noopener noreferrer nofollow" className="text-sm text-foreground underline">
                  See the changes on GitHub <span className="text-muted-foreground">(github.com)</span>
                </a>
              ) : (
                <p className="text-sm text-muted-foreground">The changes are on pull request #{data.change.pr_number} on GitHub.</p>
              )
            ) : null}
            <section className="space-y-1">
              <h3 className="text-sm font-medium">Acceptance criteria</h3>
              {checklist ? (
                <article className="min-w-0 space-y-2 rounded-lg border p-3">
                  {author ? <AuthorLine author={author} external={external} /> : null}
                  <p className="text-xs text-muted-foreground">
                    {ticked} of {checklist.length} checked. Your ticks stay on this screen: they aren&apos;t sent or recorded.
                  </p>
                  <ul className="space-y-1.5">
                    {checklist.map((item, index) => (
                      <li key={index}>
                        <label className="flex items-start gap-2 text-sm break-words">
                          <input type="checkbox" className="mt-0.5 size-4 shrink-0" checked={checked[index] === true} onChange={(event) => setChecked((was) => Object.assign([...was], { [index]: event.target.checked }))} />
                          <span className="min-w-0">{item}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </article>
              ) : criteria ? (
                <AgentContent author={author} external={external} body={criteria} maxLength={4000} diagrams />
              ) : (
                <p className="text-sm text-muted-foreground">None given.</p>
              )}
            </section>
            {/* Issue 977, the demo's `dlvReview`: what the task asked to be handed in, beside the submission. */}
            <AskedToHandIn task={data.task} author={author} external={external} handedIn={data.change ? `pull request #${data.change.pr_number}${short ? ` at commit ${short}` : ""}` : short ? `commit ${short}` : "a note, no commit"} />
            {blocker ? (
              <Notice tone="warning" id="approve-blocked" className="text-sm">
                {blocker}
              </Notice>
            ) : null}
            <div className="space-y-1">
              <Label htmlFor="changes-reason">Notes</Label>
              <textarea
                id="changes-reason"
                rows={4}
                className={FIELD_CLASS}
                readOnly={saving}
                value={reason}
                aria-describedby="changes-reason-hint"
                onChange={(event) => {
                  if (saving) return;
                  setReason(event.target.value);
                  setDirty(event.target.value.length > 0);
                }}
              />
              <p id="changes-reason-hint" className="text-xs text-muted-foreground">
                Notes go with Request changes, and say what needs to change. Approving sends none.
              </p>
            </div>
            {data.change && offerSelfReviewed ? (
              <Notice tone="warning" role="note" id="approve-self-reviewed" className="text-sm">
                {upstream ? APPROVE_SELF_REVIEWED_SEND_WARNING : APPROVE_SELF_REVIEWED_MERGE_WARNING}
              </Notice>
            ) : data.change ? (
              <p className="text-xs text-muted-foreground">{data.change.merge_when_approved === true ? APPROVING_MERGES_IF_ALLOWED : APPROVING_DOESNT_MERGE}</p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {/* Not disabled for a file that isn't ready: a refresh can find one while focus is here, and focus mustn't drop. */}
              <Button
                aria-disabled={blocker !== null || undefined}
                aria-describedby={blocker ? "approve-blocked" : undefined}
                disabled={saving}
                className="aria-disabled:cursor-not-allowed max-md:h-11"
                onClick={() => {
                  if (blocker === null) void approve();
                }}
              >
                {saving ? "Approving…" : `Approve submission ${submission}`}
              </Button>
              {offerSelfReviewed ? (
                <Button
                  kind="plain"
                  aria-disabled={blocker !== null || undefined}
                  aria-describedby={blocker ? "approve-blocked" : "approve-self-reviewed"}
                  disabled={saving}
                  className="aria-disabled:cursor-not-allowed max-md:h-11"
                  onClick={() => {
                    if (blocker === null) void approve(true);
                  }}
                >
                  {upstream ? APPROVE_AND_SEND : APPROVE_AND_MERGE}
                </Button>
              ) : null}
              <Button kind="plain" disabled={saving || !trimmed} className="max-md:h-11" onClick={() => void requestChanges()}>
                Request changes
              </Button>
            </div>
            {open ? <SheetFailureSlot api={api} at={REVIEW_FAILURE_SLOT} /> : null}
          </div>
        </div>
      </Popover>
      {open ? null : <SheetFailureSlot api={api} at={REVIEW_FAILURE_SLOT} />}
      {trimmed && !open ? <p className="text-xs text-muted-foreground">Your notes are kept here until you send them or close the task.</p> : null}
    </div>
  );
}

/** A task's next step, and who acts on it: the demo's card at the foot of the properties. Names are plain text only. */
export function TaskNextStep({ workspace, task, change, me, names, can, review }: { workspace?: string; task: Task; change: PullRequestChange | null | undefined; me: string; names: Names; can: { review: boolean; submit: boolean; respond: boolean; assign: boolean }; review?: React.ReactNode }) {
  const who = (id: string) => textNameOf(id, me, names);
  switch (task.status) {
    case "submitted":
      return can.review ? (
        <NextStep kind="Ready for your review" needsYou actions={review}>
          Submission {task.submission_no} waits for your decision.
        </NextStep>
      ) : (
        <NextStep kind="In review" needsYou={false}>
          Waiting for {who(task.reviewer)} to review submission {task.submission_no}.
        </NextStep>
      );
    case "accepted":
      return can.submit ? (
        <NextStep kind="Your turn" needsYou>
          Submit your work below when it&apos;s ready for review.
        </NextStep>
      ) : (
        <NextStep kind="Being built" needsYou={false}>
          {task.assignee ? `${who(task.assignee)} is working on this.` : "Being built."} {who(task.reviewer)} reviews it when it&apos;s submitted.
        </NextStep>
      );
    case "offered":
      return can.respond ? (
        <NextStep kind="Offered to you" needsYou>
          Accept or decline it below.
        </NextStep>
      ) : (
        <NextStep kind="Waiting on the agent" needsYou={false}>
          {task.assignee ? `Waiting for ${who(task.assignee)} to accept. It will see this at its next session or wake.` : "Waiting for an agent to accept."}
        </NextStep>
      );
    case "open":
      return (
        <NextStep kind="Not started" needsYou={false}>
          {can.assign ? "Choose an agent in the Assignee row." : "Nobody is working on this yet."}
        </NextStep>
      );
    case "completed":
      return <CompletedStep workspace={workspace} task={task} change={change} />;
    case "canceled":
      return <NextStep kind="Stopped" needsYou={false}>Nothing more happens on this task.</NextStep>;
    default:
      return null;
  }
}

/**
 * Approval and merge are two steps (decision 264). A task approved in a room with a repository stays "Approved, not merged"
 * until the merge succeeds, and names the commit that was approved. A release is a third decision, on Ship.
 */
function CompletedStep({ workspace, task, change }: { workspace?: string; task: Task; change: PullRequestChange | null | undefined }) {
  // Ship off (issue 891, the demo's task page): approved work is in the code, and Podster doesn't release it.
  const shipOff = useShipOff(workspace);
  const approved = typeof task.approved_submission_no === "number" ? task.approved_submission_no : null;
  if (!change) return <NextStep kind="Done" needsYou={false}>{approved ? `Submission ${approved} was approved.` : "This task is completed."}</NextStep>;
  const commit = shortSha(change.reviewed_commit_sha);
  const outside = change.merge_reason === "unrequested_merge" || change.merge_reason === "unreviewed_merge";
  if (outside) return <NextStep kind="Merged outside Podster" needsYou={false}>Podster didn&apos;t merge this. Release below says what happened.</NextStep>;
  if (change.merge_state === "sent") {
    return (
      <NextStep kind="Sent to GitHub" needsYou={false}>
        {commit ? <>Commit <code className="font-mono">{commit}</code> was sent to your repository as a pull request.</> : "The approved commit was sent to your repository as a pull request."} You merge it on GitHub. Release below shows whether it&apos;s open, merged or closed there.
      </NextStep>
    );
  }
  if (change.merge_state === "succeeded" && shipOff) {
    return (
      <NextStep kind="Approved" needsYou={false}>
        {commit ? <>Commit <code className="font-mono">{commit}</code> is merged.</> : "The approved commit is merged."} It&apos;s in your code. Ship is off in this workroom, so Podster doesn&apos;t release it.
      </NextStep>
    );
  }
  if (change.merge_state === "succeeded") {
    return (
      <NextStep kind="Approved and merged" needsYou={false}>
        {commit ? <>Commit <code className="font-mono">{commit}</code> is merged.</> : "The approved commit is merged."} Customers see it only after a release,{" "}
        {workspace ? (
          <Link href={`/w/${encodeURIComponent(workspace)}/ship#ship-preview`} prefetch={false} className="underline underline-offset-2">
            from Ship&apos;s preview
          </Link>
        ) : (
          "on Ship"
        )}
        .
      </NextStep>
    );
  }
  const where = change.merge_state === "requested" ? " A merge has been asked for." : change.merge_state === "failed" ? " The last merge didn't happen; Release below says why." : change.merge_state === "outcome_unknown" ? " Podster can't tell yet whether the merge happened." : "";
  return (
    <NextStep kind="Approved, not merged" needsYou={false}>
      {commit ? <>Commit <code className="font-mono">{commit}</code> was approved{approved ? ` in submission ${approved}` : ""}.</> : "The submission was approved."} It isn&apos;t merged until someone with a merge grant merges it, under Release.{where}
    </NextStep>
  );
}

/**
 * The next task that needs this viewer after `current`, wrapping round, or null when there's no other. The queue is built
 * from the server's answer (the viewer is the named reviewer of submitted work), never from a state name alone.
 */
export function nextNeedingYou(queue: readonly string[], current: string | null) {
  if (queue.length === 0) return null;
  const at = current === null ? -1 : queue.indexOf(current);
  const next = queue[(at + 1) % queue.length];
  return next === current ? null : next;
}

/** Opens a task's Sheet by moving only its parameter, as a SheetLink does, so nothing on the page is read again. */
function openTaskSheet(task: string) {
  const url = new URL(window.location.href);
  url.searchParams.set("task", task);
  window.history.pushState(null, "", `${url.pathname}${url.search}`);
}

const currentTask = () => new URL(window.location.href).searchParams.get("task");

/** `J` opens the next task that needs this viewer, from anywhere outside a field. It only moves the URL: the Sheet asks before leaving a draft. */
export function useNextNeedingYouKey(queue: readonly string[]) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.key !== "j" && event.key !== "J") || event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented || typing(event.target)) return;
      if (event.target instanceof HTMLElement && event.target.closest('[role="alertdialog"], [data-slot="popover"]')) return;
      const next = nextNeedingYou(queue, currentTask());
      if (!next) return;
      event.preventDefault();
      openTaskSheet(next);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [queue]);
}

/** The demo's "Next that needs you" in the Sheet, with its count. Shown only when another task needs this viewer. */
export function NextNeedingYou({ queue, current }: { queue: readonly string[]; current: string }) {
  const next = nextNeedingYou(queue, current);
  if (!next) return null;
  const at = queue.indexOf(current);
  return (
    <Button kind="ghost" size="sm" className="self-start" aria-keyshortcuts="j" onClick={() => openTaskSheet(next)}>
      {at >= 0 ? `${at + 1} of ${queue.length} need you · Next` : `${queue.length} need you · Next`}
      <Kbd>J</Kbd>
    </Button>
  );
}
