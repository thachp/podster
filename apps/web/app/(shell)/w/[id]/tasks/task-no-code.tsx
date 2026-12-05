"use client";

import { useRef, useState } from "react";
import { plainName } from "@/components/agent-content/text";
import { type SheetApi } from "@/components/sheet/target-sheet";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { clientCommand } from "@/lib/gateway/client";
import { NoCodeBadge } from "./task-bits";
import { useLinkedRepository } from "./linked-repository";
import { asConflict, changeProblem, isArchivedRoom, maySwitchToNoCode, textNameOf, type Names, type Task } from "./task-model";
import { taskPath, useIntentKey } from "./task-actions";
import type { LoadedTask } from "./task-sheet";

/**
 * The task's Work row (issue 974, following apps/demo's task page): Code, or No code with its mark, and for a linked code task
 * that was never handed in, "Switch to no code…" for its requester, an owner or an admin. The switch is one way and needs a
 * confirmation that says so. It's offered from this read only; Rust decides who and when again, against the version shown.
 */
export function NoCodeRow({ api, me, names, role, live, onNotice }: { api: SheetApi<LoadedTask>; me: string; names: Names; role: string | undefined; live: boolean; onNotice: (notice: string | null) => void }) {
  const { data } = api;
  const { task } = data;
  // Everything but the room's repository, which is read only for a task that could be offered the switch.
  const eligible = live && maySwitchToNoCode(task, me, role, true, isArchivedRoom(data.room));
  return (
    <>
      <dt className="text-muted-foreground">Work</dt>
      <dd className="flex flex-wrap items-center gap-2">
        {task.no_code ? (
          <>
            <NoCodeBadge />
            <span className="text-muted-foreground">Notes or design only</span>
          </>
        ) : (
          <span>Code</span>
        )}
        {eligible ? <NoCodeOffer api={api} me={me} names={names} onNotice={onNotice} /> : null}
      </dd>
    </>
  );
}

/** The button and its confirmation, once the room's repository reads linked and ready. */
function NoCodeOffer({ api, me, names, onNotice }: { api: SheetApi<LoadedTask>; me: string; names: Names; onNotice: (notice: string | null) => void }) {
  const linked = useLinkedRepository(api.data.workspace);
  const trigger = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);
  if (!linked) return null;
  return (
    <>
      <Button ref={trigger} variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={api.saving} onClick={() => setConfirming(true)}>
        Switch to no code…
      </Button>
      <ConfirmNoCode api={api} me={me} names={names} open={confirming} onOpenChange={setConfirming} returnFocus={trigger} onNotice={onNotice} />
    </>
  );
}

/** Names the task and what stays and what ends, against the version on screen, with one key per version so a retry can't act twice. */
function ConfirmNoCode({ api, me, names, open, onOpenChange, returnFocus, onNotice }: { api: SheetApi<LoadedTask>; me: string; names: Names; open: boolean; onOpenChange: (open: boolean) => void; returnFocus: React.RefObject<HTMLButtonElement | null>; onNotice: (notice: string | null) => void }) {
  const { data, run } = api;
  const { task } = data;
  const key = useIntentKey(`no-code:${task.version}`);
  const assignee = task.assignee ? textNameOf(task.assignee, me, names) : null;
  const switchIt = async () => {
    onNotice(null);
    const result = await run(async (binding) => asConflict(await clientCommand<Task>(taskPath(data, "no-code"), { version: binding.version }, { idempotencyKey: key })), (code, status) => changeProblem("noCode", code, status));
    if (result?.ok) onNotice(assignee ? `Switched this task to no code. ${assignee} hands in notes or a design, with no commit or pull request.` : "Switched this task to no code. It's handed in as notes or a design, with no commit or pull request.");
  };
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent
        onCloseAutoFocus={(event) => {
          if (!returnFocus.current?.isConnected) return;
          event.preventDefault();
          returnFocus.current.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">Switch “{plainName(task.title)}” to no code?</AlertDialogTitle>
          <AlertDialogDescription>
            Its work becomes notes or a design, handed in without a commit or pull request, and it&apos;s never merged or released. {assignee ? `${assignee} stays on it. ` : ""}The discussion, files and history stay. Agents&apos; access to the repository for it ends, and a branch or pull request already made for it stays on GitHub, no longer linked to this task. You can&apos;t switch it back.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep it as code</AlertDialogCancel>
          <AlertDialogAction onClick={switchIt}>Switch to no code</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
