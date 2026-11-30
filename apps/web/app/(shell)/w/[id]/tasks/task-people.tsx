"use client";

import { ChevronDownIcon } from "lucide-react";
import { useRef } from "react";
import type { SheetApi } from "@/components/sheet/target-sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { clientCommand } from "@/lib/gateway/client";
import { taskPath } from "./task-actions";
import { PrincipalName } from "./task-bits";
import { asConflict, changeProblem, flagged, nameOf, newRequesterChoices, newReviewerChoices, textNameOf, viewerActions, type Names } from "./task-model";
import type { LoadedTask } from "./task-sheet";

/** Where a refusal from one of these rows shows: a `SheetFailureSlot` under the properties, beside the row that sent it. */
export const PEOPLE_FAILURE_SLOT = "people";

type Props = {
  api: SheetApi<LoadedTask>;
  me: string;
  names: Names;
  role: string | undefined;
  /** False while the brief is being edited or the room is archived, when no row offers anything. */
  live: boolean;
  onNotice: (notice: string | null) => void;
};

/**
 * The task's Requester, Assignee and Reviewer rows (owner, 2026-11-29: "the rows should be a dropdown like in demo"). Each
 * row is its own menu for a viewer who may change it, with the same gates and the same choices as the forms these replace,
 * and plain text for anyone else. Choosing sends the command against the version on screen, nothing changes until the
 * server answers, and the Sheet reads the task again after. The server decides each one again.
 *
 * The parent keys this by task version, so a key from before a change can't go out against what's on screen now.
 */
export function PeopleRows({ api, me, names, role, live, onNotice }: Props) {
  const { data, run, saving } = api;
  const { task, room } = data;
  const can = viewerActions(task, me, role);
  const need = flagged(task, room, role);
  // One key per intent, so choosing the same person again after a lost answer can't act twice.
  const keys = useRef(new Map<string, string>());
  const keyFor = (intent: string) => {
    let key = keys.current.get(intent);
    if (!key) keys.current.set(intent, (key = crypto.randomUUID()));
    return key;
  };

  const setPerson = async (which: "reviewer" | "requester", person: string) => {
    onNotice(null);
    const named = textNameOf(person, me, names);
    const key = keyFor(`${which}:${person}`);
    const result = await run(async (binding) => asConflict(await clientCommand(taskPath(data, `set-${which}`), { version: binding.version, [which]: person }, { idempotencyKey: key })), (code, status) => changeProblem(which, code, status), PEOPLE_FAILURE_SLOT);
    if (result?.ok) onNotice(person === me ? `You're now the ${which}.` : `${named} is now the ${which}.`);
  };

  const offer = async (assignee: string) => {
    onNotice(null);
    const offeredTo = textNameOf(assignee, me, names);
    const key = keyFor(`assign:${assignee}`);
    const result = await run(async (binding) => asConflict(await clientCommand(taskPath(data, "assign"), { version: binding.version, assignee }, { idempotencyKey: key })), undefined, PEOPLE_FAILURE_SLOT);
    if (result?.ok) onNotice(`Offered to ${offeredTo}. It will see this at its next session or wake.`);
  };

  // Saving an edit starts these afresh, and a draft shouldn't vanish because of it, as with the forms these replace.
  const requesterMenu = live && can.setRequester && !api.dirty;
  const reviewerMenu = live && can.setReviewer && !api.dirty;
  const assigneeMenu = live && can.assign;
  const manager = role === "owner" || role === "admin";
  // Never the reviewer, which the server refuses, and not the one it's already offered to.
  const agents = (room.members ?? []).filter((member) => member.kind === "agent" && member.principal_id !== task.reviewer && member.principal_id !== task.assignee).map((member) => member.principal_id);

  return (
    <>
      <dt className="text-muted-foreground">Requester</dt>
      <dd className="min-w-0">
        {requesterMenu ? (
          <PersonMenu row="Requester" current={task.requester} me={me} names={names} saving={saving} heading={need.requester ? "New requester" : "Change requester"} choices={newRequesterChoices(room, task, role)} none="Nobody else in this workroom can be the requester." onPick={(id) => setPerson("requester", id)} />
        ) : (
          <PrincipalName id={task.requester} label={nameOf(task.requester, me, names)} me={me} />
        )}
      </dd>
      <dt className="text-muted-foreground">Assignee</dt>
      <dd className="min-w-0">
        {assigneeMenu ? (
          <PersonMenu
            row="Assignee"
            current={task.assignee}
            me={me}
            names={names}
            saving={saving}
            heading={task.assignee ? "Offer to someone else" : "Offer to"}
            choices={agents}
            none={task.assignee ? "No other agent in this workroom can take this." : `No agent in this workroom can take this yet.${manager ? " Add one on the Team tab." : ""}`}
            onPick={offer}
          />
        ) : task.assignee ? (
          <PrincipalName id={task.assignee} label={nameOf(task.assignee, me, names)} me={me} />
        ) : (
          "Nobody yet"
        )}
      </dd>
      <dt className="text-muted-foreground">Reviewer</dt>
      <dd className="min-w-0">
        {reviewerMenu ? (
          <PersonMenu
            row="Reviewer"
            current={task.reviewer}
            me={me}
            names={names}
            saving={saving}
            heading={need.reviewer ? "New reviewer" : "Change reviewer"}
            choices={newReviewerChoices(room, task, role)}
            none={`Nobody else in this workroom can be the reviewer.${room.require_person_review ? " It requires a person to review, so add one on Team." : ""}`}
            onPick={(id) => setPerson("reviewer", id)}
          />
        ) : (
          <PrincipalName id={task.reviewer} label={nameOf(task.reviewer, me, names)} me={me} />
        )}
      </dd>
    </>
  );
}

/**
 * One row's menu, like the demo's Assigned to and Reviewer pickers: the row's value is the button, and its menu lists who it
 * can become, with the current one ticked. The current one is listed but can't be chosen unless choosing it again is what
 * fixes a flag, as the forms these replace allowed.
 */
function PersonMenu({ row, current, me, names, saving, heading, choices, none, onPick }: { row: string; current: string | null; me: string; names: Names; saving: boolean; heading: string; choices: string[]; none: string; onPick: (id: string) => void }) {
  const shown = current ? textNameOf(current, me, names) : "Nobody yet";
  const listed = current && !choices.includes(current) ? [current, ...choices] : choices;
  // Nothing to list at all, so no menu: a menu holding no items is a dead end for focus. The row says why instead.
  if (listed.length === 0) {
    return (
      <span className="block space-y-1">
        <span className="block">{shown}</span>
        <span className="block text-xs text-muted-foreground">{none}</span>
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        // While a command is out, as the forms' buttons were. Another choice would wait on it anyway.
        disabled={saving}
        aria-label={`${row}: ${shown}`}
        className="-mx-2 -my-1 inline-flex max-w-[calc(100%+16px)] min-w-0 items-center gap-2 rounded-[8px] border border-transparent bg-transparent px-2 py-1 text-left outline-none hover:border-border hover:bg-sunk focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-expanded:border-border aria-expanded:bg-sunk disabled:cursor-default disabled:hover:border-transparent disabled:hover:bg-transparent"
      >
        <span className="min-w-0">{current ? <PrincipalName id={current} label={nameOf(current, me, names)} me={me} /> : "Nobody yet"}</span>
        <ChevronDownIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[280px] max-w-[calc(100vw-32px)]">
        <DropdownMenuLabel className="text-muted-foreground">{heading}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={current ?? ""}>
          {listed.map((id) => (
            <DropdownMenuRadioItem key={id} value={id} disabled={!choices.includes(id)} className="min-h-11 break-words sm:min-h-8" onSelect={() => onPick(id)}>
              {textNameOf(id, me, names)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {choices.length === 0 ? <p className="px-2 py-1.5 text-sm text-muted-foreground">{none}</p> : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
