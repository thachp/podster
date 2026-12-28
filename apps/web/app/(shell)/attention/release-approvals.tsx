"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { plainLine, plainName } from "@/components/agent-content/text";
import { SheetLink } from "@/components/sheet/target-sheet";
import { ReadFailure } from "@/components/shell/read-failure";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/design-system/button";
import { DecisionCard } from "@/components/design-system/decision-card";
import { clientCommand } from "@/lib/gateway/client";
import { explainReleaseRefusal, WHAT_AN_APP_IS } from "../w/[id]/settings/release-model";
import { Timestamp } from "../w/[id]/tasks/task-bits";
import { crossRoomTarget, textNameOf, type Names } from "../w/[id]/tasks/task-model";
import { PREVIEW_DIFFERENCES, STORAGE_WARNING } from "../w/[id]/ship/preview-model";
import { approvalBody, approvalBuild, envChangeWords, isRollback, servicesChangeWords, type ApprovalItem, type RollbackNames } from "./attention-model";
import type { Approvals } from "./load-attention";
import { Notice } from "@/components/design-system/layout";

export const APPROVALS_UNAVAILABLE = "Release isn't available on this Podster deployment, so no release waits for approval. Nothing is published.";

/** What an approval or a decline answered, in words. Each refusal changes nothing, and says so. */
export function explainApprovalRefusal(code: string, status = 400): string {
  // A 503 the room answers on purpose writes nothing; any other 5xx may have been recorded.
  if (status >= 500 && code !== "standing_unknown" && code !== "release_address_pending") return "We can't tell whether this was recorded. Reload to see where the release stands.";
  switch (code) {
    case "release_not_available":
      return "Approving and declining releases isn't available on this Podster deployment yet. Nothing changed.";
    case "not_allowed":
    case "not_a_participant":
      return "Only the workroom's owner and admins can approve or decline a release, as people. Nothing changed.";
    case "invalid_transition":
      return "This release isn't waiting for approval any more. Reload to see where it stands. Nothing changed.";
    case "release_label_taken":
      return "This app's address can't be used, and Podster's operators have been told. Nothing changed.";
    case "release_address_pending":
      return "Podster is still setting up this app's address. Nothing changed. Try again in a minute.";
    case "release_env_changed":
      return "The app's variables changed since this release was asked for, so Podster approved nothing. Reload to see where it stands. Nothing changed.";
    case "release_services_changed":
      return "The app's databases changed since this release was asked for, so Podster approved nothing. Reload to see where it stands. Nothing changed.";
    case "release_build_changed":
      return "That isn't the build this release was asked for, so Podster approved nothing. Reload to see the build it names. Nothing changed.";
    default:
      return explainReleaseRefusal(code, status);
  }
}

/** What an approval answered when its recheck found the release can't go ahead: it ended, and nothing is published. */
export const APPROVAL_ENDED = "Podster checked this release again and it can't go ahead, so it has ended. Nothing was published.";

const shortSha = (sha: string) => sha.slice(0, 12);

/**
 * What approving a rollback does, in words (the architect's ruling of 2026-12-28, from PR 1391's staging run): a rollback
 * to that release, how Podster serves it, and what stops being served. `switches` is the approvals list's `services_switch`:
 * true only when, by the room's rows now, the job switches back to the kept copy with nothing uploaded; then this says so,
 * and that the job uploads the commit again if the kept copy can't be used at the switch (it decides again there). False or
 * absent, the rollback is a new upload of that commit, and this says that. apps/demo has no rollback approval; this follows
 * its "Put release N back?".
 */
export function rollbackApprovalWords({ commit, room, names, switches }: { commit: string; room: string; names?: RollbackNames; switches?: boolean }): string {
  const to = names?.to ?? null;
  const live = names?.live ?? null;
  const stops =
    live !== null
      ? `Release ${live} stops being served; what it added stays in the repository, and someone can release it again later.`
      : names?.nothingLive
        ? "Nothing is served now, so no release is taken off the live site."
        : "The release the app serves now stops being served; what it added stays in the repository, and someone can release it again later.";
  const serves =
    switches === true
      ? [
          `Podster serves ${to !== null ? `release ${to}'s` : "that release's"} kept copy again as ${room}'s app, once it has checked again that release is allowed. Serving the kept copy uploads nothing new and builds nothing.`,
          stops,
          `If the kept copy can't be used when it switches, Podster uploads commit ${commit} again instead.`,
        ]
      : [`Podster uploads commit ${commit} again from ${room}'s repository and serves it as ${room}'s app, once it has checked again that release is allowed.`, stops];
  return [`This is a rollback to ${to !== null ? `release ${to}` : "an earlier release"}, commit ${commit}.`, ...serves].join(" ");
}

/**
 * What Today says about release approvals besides the cards: Unavailable while release is off, a failed read, and how much
 * of the list it couldn't check. Nothing here is a card, so nothing here is orange.
 */
/** `here`: Today is scoped to one room and these counts are only that room's, so they're worded as "this workroom". */
export function ApprovalNotes({ approvals, here = false }: { approvals: Approvals; here?: boolean }) {
  if (approvals.state === "failed") {
    return (
      <Notice as="div" tone="warning" className="text-sm">
        <p>Couldn&apos;t check which releases wait for your approval.</p>
        <ReadFailure />
      </Notice>
    );
  }
  if (approvals.state !== "read") return null;
  const { failedRooms, fullRooms, uncheckedRooms } = approvals;
  return (
    <>
      {failedRooms > 0 ? (
        <Notice as="div" tone="warning" className="text-sm">
          <p>Couldn&apos;t check {here ? "this workroom" : failedRooms === 1 ? "1 workroom" : `${failedRooms} workrooms`}, so more releases may be waiting.</p>
          <ReadFailure />
        </Notice>
      ) : null}
      {fullRooms > 0 ? <p className="text-sm text-muted-foreground">{here ? "This workroom has" : fullRooms === 1 ? "1 workroom has" : `${fullRooms} workrooms have`} more releases waiting than this shows. Decide these to see the rest.</p> : null}
      {uncheckedRooms > 0 ? <p className="text-sm text-muted-foreground">Checked your first workrooms for releases only. {here ? "This one wasn't checked." : `${uncheckedRooms === 1 ? "1 more wasn't" : `${uncheckedRooms} more weren't`} checked.`}</p> : null}
    </>
  );
}

/** Whether the approvals read is whole, so an empty Today can say it's all caught up. */
export const approvalsComplete = (approvals: Approvals) => approvals.state === "unavailable" || approvals.state === "none" || (approvals.state === "read" && approvals.failedRooms === 0 && approvals.fullRooms === 0 && approvals.uncheckedRooms === 0);

type Verb = "approve" | "decline";

/**
 * One release waiting on this person, as a Today card. The list is answered only to the room's owner and admins, so a row
 * in it is the server's answer that the approval is theirs, and that is what makes it orange.
 */
/** `declineOnly`: the room has Ship off (issue 891, ruling 36), so a waiting release can be declined, a takedown, and not approved. */
export function ApprovalCard({ item, me, names, taskTitle, declineOnly = false }: { item: ApprovalItem; me: string; names: Names; taskTitle?: string; declineOnly?: boolean }) {
  const { workspace, workspaceName, release } = item;
  const router = useRouter();
  const [open, setOpen] = useState<Verb | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // One key per release and decision, so a retry after a lost answer is the same request.
  const keys = useRef<Record<Verb, string>>({ approve: crypto.randomUUID(), decline: crypto.randomUUID() });
  const commit = shortSha(release.commit_sha);
  const room = plainName(workspaceName);
  const build = approvalBuild(release);
  // The card's words about the app's variables, said again in the approval dialog, which is what the approver reads last.
  const envWords = envChangeWords(release);
  // And its managed databases (issue 892, slice 4), by binding name only.
  const servicesWords = servicesChangeWords(release);
  // A rollback says it is one, and which release it goes back to where the page could name it.
  const rollback = isRollback(release);
  const backTo = item.rollback?.to ?? null;
  const what = rollback ? `going back to commit ${commit}` : `release of commit ${commit}`;
  const headline = rollback ? (backTo !== null ? `Going back to release ${backTo}` : `Going back to commit ${commit}`) : `Release of commit ${commit}`;

  const decide = async (verb: Verb) => {
    setSaving(true);
    setProblem(null);
    try {
      // A release made from a preview is approved for exactly the build this dialog showed, and every release for exactly
      // the app variables' version it was asked under (decision 277); one with neither takes no body.
      const body = verb === "approve" ? approvalBody(release) : undefined;
      const result = await clientCommand<{ state?: string }>(`/api/v1/workspaces/${encodeURIComponent(workspace)}/releases/${encodeURIComponent(release.id)}/${verb}`, body, { idempotencyKey: keys.current[verb] });
      if (result.ok) {
        setOpen(null);
        // An approval whose recheck failed ends the release. It is said here, and the list isn't refreshed, which
        // would take the card and what it says away.
        if (result.data?.state === "failed") setProblem(APPROVAL_ENDED);
        else router.refresh();
      } else {
        setOpen(null);
        setProblem(explainApprovalRefusal(result.code, result.status));
      }
    } catch {
      setOpen(null);
      setProblem(explainApprovalRefusal("unknown", 500));
    } finally {
      setSaving(false);
    }
  };

  return (
    <DecisionCard
      small
      needsYou
      kind={rollback ? "Rollback waiting for your approval" : "Release waiting for your approval"}
      title={headline}
      detail={
        <div className="space-y-1">
          <p className="break-words">
            {taskTitle ? <>{plainLine(taskTitle) || "Untitled task"} · </> : null}
            {room} · Asked for by {textNameOf(release.requested_by, me, names)} <Timestamp at={release.requested_at} />
          </p>
          {build ? (
            <p className="break-words">
              From the preview, build{" "}
              <code className="font-mono" title={build}>
                {build.slice(0, 12)}
              </code>
              {release.preview_replaced ? " · the preview now shows a different build" : null}
            </p>
          ) : null}
          {envWords ? <p className="break-words">{envWords}</p> : null}
          {servicesWords ? <p className="break-words">{servicesWords}</p> : null}
          {problem ? (
            <p role="alert" className="text-foreground">
              {problem}
            </p>
          ) : null}
        </div>
      }
      actions={
        <>
          {release.task_id ? (
            <Button kind="ghost" asChild>
              <SheetLink param="task" target={crossRoomTarget(workspace, release.task_id)} aria-label={`Open the task for the release of commit ${commit}`}>
                Open task
              </SheetLink>
            </Button>
          ) : null}
          <Confirm
            verb="decline"
            open={open === "decline"}
            onOpenChange={(next) => !saving && setOpen(next ? "decline" : null)}
            saving={saving}
            onConfirm={() => void decide("decline")}
            trigger={`Decline ${what}`}
            title={rollback ? `Decline ${headline.charAt(0).toLowerCase()}${headline.slice(1)}?` : `Decline the release of commit ${commit}?`}
            description={<>Nothing is uploaded, and the app goes on serving whatever it served. Someone can ask for a new release later.</>}
          />
          {declineOnly ? null : (
          <Confirm
            verb="approve"
            open={open === "approve"}
            onOpenChange={(next) => !saving && setOpen(next ? "approve" : null)}
            saving={saving}
            onConfirm={() => void decide("approve")}
            trigger={`Approve ${what}`}
            title={rollback ? `Approve ${headline.charAt(0).toLowerCase()}${headline.slice(1)}?` : `Approve the release of commit ${commit}?`}
            description={
              <>
                {rollback ? (
                  <>
                    {rollbackApprovalWords({ commit, room, names: item.rollback, switches: release.services_switch })} {WHAT_AN_APP_IS}
                  </>
                ) : build ? (
                  <FromPreview release={release} build={build} commit={commit} room={room} who={textNameOf(release.requested_by, me, names)} />
                ) : (
                  <>
                    Podster uploads exactly commit <code className="font-mono">{commit}</code> from {room}&apos;s repository and serves it as the workroom&apos;s app, once it has checked again that release is allowed. {WHAT_AN_APP_IS}
                  </>
                )}
                {envWords ? <span className="mt-2 block break-words">{envWords}</span> : null}
                {servicesWords ? <span className="mt-2 block break-words">{servicesWords}</span> : null}
              </>
            }
          />
          )}
        </>
      }
    />
  );
}

const dateOf = (at: number) => new Date(at).toISOString().slice(0, 10);
const timeOf = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * The approval dialog for a release made from a preview (the plan's section 10; decisions 255 and 259): the build in full,
 * its commit, when it reached the preview, who asked, a warning if the preview has since moved on, and how the preview
 * differed from production. The notices are this page's own copy of core's fixed words (`podster_core::preview_build`):
 * the server's `preview_notice` and `storage_notice` only say the same, and nothing the server sent is shown as words.
 */
function FromPreview({ release, build, commit, room, who }: { release: ItemRelease; build: string; commit: string; room: string; who: string }) {
  const tested = release.preview_served_at ?? null;
  return (
    <span className="block space-y-2">
      {release.preview_replaced ? (
        <Notice as="span" tone="warning" compact role="note">
          The preview now shows a different build. You are approving <code className="font-mono break-all">{build}</code>
          {tested !== null ? <>, which was tested on {dateOf(tested)}</> : null}.
        </Notice>
      ) : null}
      <span className="block">
        Podster puts exactly build <code className="font-mono break-all">{build}</code> live as {room}&apos;s app, once it has checked again that release is allowed and that the build it fetches is this one.
      </span>
      <span className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
        <span>Commit</span>
        <code className="font-mono">{commit}</code>
        <span>On the preview</span>
        <span>{tested !== null ? timeOf(tested) : "Not recorded"}</span>
        <span>Asked for by</span>
        <span className="break-words">{who}</span>
      </span>
      <span className="block">{PREVIEW_DIFFERENCES}</span>
      {release.storage_warning === true ? <span className="block text-foreground">{STORAGE_WARNING}</span> : null}
      <span className="block">{WHAT_AN_APP_IS}</span>
    </span>
  );
}

type ItemRelease = ApprovalItem["release"];

function Confirm({ verb, open, onOpenChange, saving, onConfirm, trigger, title, description }: { verb: Verb; open: boolean; onOpenChange: (open: boolean) => void; saving: boolean; onConfirm: () => void; trigger: string; title: string; description: React.ReactNode }) {
  const label = verb === "approve" ? "Approve" : "Decline";
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogTrigger asChild>
        {verb === "approve" ? (
          <Button type="button" kind="need" needsYou aria-label={trigger} disabled={saving} className="max-md:h-11 max-md:px-4">
            {label}
          </Button>
        ) : (
          <Button type="button" kind="plain" aria-label={trigger} disabled={saving} className="max-md:h-11 max-md:px-4">
            {label}
          </Button>
        )}
      </AlertDialogTrigger>
      <AlertDialogContent onEscapeKeyDown={(event) => saving && event.preventDefault()}>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{title}</AlertDialogTitle>
          <AlertDialogDescription className="break-words">{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={saving}
            onClick={(event) => {
              event.preventDefault();
              onConfirm();
            }}
          >
            {saving ? (verb === "approve" ? "Approving…" : "Declining…") : label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
