"use client";

import { ChevronDownIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { FAILURE_COPY, type SheetApi } from "@/components/sheet/target-sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { HELD_TEXT, heldAtAccept, statusListPath, type RunnerRulesStatusList } from "../settings/runner-rules-model";
import { specialistsPath } from "../team/specialists-panel";
import { asSpecialists, assignOptions, NONE, runsAs, runsAsWarning, specialistLabel, specialistProblem, type AgentSpecialists } from "../team/specialists-model";
import { taskPath } from "./task-actions";
import { PrincipalName } from "./task-bits";
import { asConflict, changeProblem, flagged, movedOnConflict, nameOf, newRequesterChoices, newReviewerChoices, textNameOf, viewerActions, type Names, type TaskDetail } from "./task-model";
import type { LoadedTask } from "./task-sheet";

/** Where a refusal from one of these rows shows: a `SheetFailureSlot` under the properties, beside the row that sent it. */
export const PEOPLE_FAILURE_SLOT = "people";

/** The radio value of the Assignee menu's "Unassigned", never a principal ID. */
const NOBODY = "nobody:";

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

  // `specialist` (issue 749): a catalog ID or Auto from the owner's or a human admin's second step, or none for a plain run.
  const offer = async (assignee: string, specialist: string | null = null) => {
    onNotice(null);
    const offeredTo = textNameOf(assignee, me, names);
    const key = keyFor(`assign:${assignee}:${specialist ?? NONE}`);
    const body = specialist ? { assignee, specialist } : { assignee };
    const result = await run(async (binding) => asConflict(await clientCommand(taskPath(data, "assign"), { ...body, version: binding.version }, { idempotencyKey: key })), specialist ? (code, status) => specialistProblem(code) ?? FAILURE_COPY[code === "unknown" || status >= 500 ? "unknown" : status === 429 ? "rate_limited" : code === "workspace_archived" ? code : "refused"] : undefined, PEOPLE_FAILURE_SLOT);
    const as = specialist ? (specialist === "auto" ? " on Auto" : ` as ${specialistLabel(specialist)}`) : "";
    if (result?.ok) onNotice(`Offered to ${offeredTo}${as}. It will see this at its next session or wake.`);
  };

  // "Unassigned" (ruling 132, the demo's Assigned to menu): back to open with nobody, from an offer or accepted work. The
  // server decides who may again, and refuses a funded task's locked payee.
  const unassign = async () => {
    const was = task.assignee;
    if (!was) return;
    onNotice(null);
    const wasName = textNameOf(was, me, names);
    const running = task.status === "accepted" && (room.members ?? []).some((member) => member.kind === "agent" && member.principal_id === was);
    const key = keyFor(`unassign:${was}`);
    // Not `asConflict`: a task that moved on to review or an end says so (`invalid_transition`), rather than "read it again".
    // A stale page gets `version_conflict` first (the server checks the version before the status), so on a conflict the
    // task is read once to tell the two apart. The unassign itself is never sent again.
    const result = await run(async (binding) => {
      const sent = await clientCommand(taskPath(data, "unassign"), { version: binding.version }, { idempotencyKey: key });
      return !sent.ok && sent.code === "version_conflict" ? movedOnConflict(sent, await currentStatus()) : sent;
    }, (code, status) => changeProblem("unassign", code, status), PEOPLE_FAILURE_SLOT);
    if (result?.ok) onNotice(running ? `Unassigned. ${wasName} is told to stop.` : "Unassigned.");
  };

  // The task's status now, or null when it can't be read: a failed read leaves a conflict as it was.
  const currentStatus = async () => {
    try {
      const read = await clientQuery<TaskDetail>(`/api/v1/workspaces/${encodeURIComponent(data.workspace)}/tasks/${encodeURIComponent(task.id)}`);
      return read.ok ? read.data.task.status : null;
    } catch {
      return null;
    }
  };

  // Saving an edit starts these afresh, and a draft shouldn't vanish because of it, as with the forms these replace.
  const requesterMenu = live && can.setRequester && !api.dirty;
  const reviewerMenu = live && can.setReviewer && !api.dirty;
  const assigneeMenu = live && (can.assign || can.unassign);
  const manager = role === "owner" || role === "admin";
  // Never the reviewer, which the server refuses, and not the one it's already offered to.
  const held = useHeldAgents(data.workspace, assigneeMenu && manager);
  const assigned = (room.members ?? []).some((member) => member.kind === "agent" && member.principal_id === task.assignee);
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
            heading={!can.assign ? "Assigned to" : task.assignee ? "Offer to someone else" : "Offer to"}
            choices={can.assign ? agents : []}
            none={!can.assign ? "Accepted work can't be offered to someone else until it's taken back." : task.assignee ? "No other agent in this workroom can take this." : `No agent in this workroom can take this yet.${manager ? " Add one on the Team tab." : ""}`}
            onPick={offer}
            nobody={can.unassign ? unassign : null}
            notes={held}
            // Only the owner and human admins get the second step, for an agent that offers specialists (issue 749).
            secondStep={manager ? { roomId: data.workspace } : undefined}
          />
        ) : task.assignee ? (
          <PrincipalName id={task.assignee} label={nameOf(task.assignee, me, names)} me={me} />
        ) : (
          "Nobody yet"
        )}
      </dd>
      {manager && task.assignee && assigned ? <RunsAsRow roomId={data.workspace} agent={task.assignee} task={task.id} running={task.status === "accepted" || task.status === "offered"} /> : null}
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
function PersonMenu({ row, current, me, names, saving, heading, choices, none, onPick, secondStep, notes = {}, nobody }: { row: string; current: string | null; me: string; names: Names; saving: boolean; heading: string; choices: string[]; none: string; onPick: (id: string, specialist?: string | null) => void; secondStep?: { roomId: string }; notes?: Record<string, string>; nobody?: (() => void) | null }) {
  const shown = current ? textNameOf(current, me, names) : "Nobody yet";
  const [open, setOpen] = useState(false);
  // The assign menu's second step (issue 749, apps/demo's `specStep`): "Run … as", for an agent that offers specialists.
  // `read` is null when the agent's specialists couldn't be read: the step then says so and offers only a plain run.
  const [step, setStep] = useState<{ agent: string; read: AgentSpecialists | null } | null>(null);
  const [asking, setAsking] = useState(false);
  const pick = async (event: Event, id: string) => {
    if (!secondStep) return onPick(id);
    event.preventDefault();
    setAsking(true);
    const result = await clientQuery<unknown>(specialistsPath(secondStep.roomId, id)).catch(() => null);
    setAsking(false);
    const read = result?.ok ? asSpecialists(result.data) : null;
    // A read that failed is said, never passed off as "offers none": the owner chooses the plain offer themselves.
    if (!read) return setStep({ agent: id, read: null });
    if (read.advertised.length > 0) return setStep({ agent: id, read });
    // An agent that offers no specialists gets a plain offer, as before specialists.
    setOpen(false);
    onPick(id);
  };
  const listed = current && !choices.includes(current) ? [current, ...choices] : choices;
  // The Assignee row lists "Unassigned" too, as the demo does (`nobody` is given, null when it can't be chosen now): ticked
  // while nobody holds the task, and chosen to take it back.
  const listsNobody = nobody !== undefined;
  const mayTakeBack = !!nobody && current !== null;
  // Nothing to choose at all, so no menu: a menu holding no choice is a dead end for focus. The row says why instead.
  if (listed.length === 0 && !mayTakeBack) {
    return (
      <span className="block space-y-1">
        <span className="block">{shown}</span>
        <span className="block text-xs text-muted-foreground">{none}</span>
      </span>
    );
  }
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setStep(null);
      }}
    >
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
        {step ? (
          <SpecialistStep
            agentName={textNameOf(step.agent, me, names)}
            read={step.read}
            onBack={() => setStep(null)}
            onPick={(value) => {
              setOpen(false);
              setStep(null);
              onPick(step.agent, value === NONE ? null : value);
            }}
          />
        ) : (
          <>
        <DropdownMenuLabel className="text-muted-foreground">{heading}</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={current ?? NOBODY}>
          {listed.map((id) => (
            <DropdownMenuRadioItem key={id} value={id} disabled={!choices.includes(id) || asking} className="min-h-11 break-words sm:min-h-8" onSelect={(event) => void pick(event, id)}>
              {notes[id] ? (
                <span className="flex flex-col">
                  <span>{textNameOf(id, me, names)}</span>
                  <small className="text-[12px] text-muted-foreground">{notes[id]}</small>
                </span>
              ) : (
                textNameOf(id, me, names)
              )}
            </DropdownMenuRadioItem>
          ))}
          {listsNobody ? (
            <DropdownMenuRadioItem value={NOBODY} disabled={!mayTakeBack || asking} className="min-h-11 break-words sm:min-h-8" onSelect={() => nobody?.()}>
              Unassigned
            </DropdownMenuRadioItem>
          ) : null}
        </DropdownMenuRadioGroup>
        {choices.length === 0 ? <p className="px-2 py-1.5 text-sm text-muted-foreground">{none}</p> : null}
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * "Run … as": no specialist, Auto, or one specialist the agent offers. One that can't be used now is listed greyed out with
 * the reason, as the demo shows it. The server decides the choice again when the offer is sent.
 */
function SpecialistStep({ agentName, read, onBack, onPick }: { agentName: string; read: AgentSpecialists | null; onBack: () => void; onPick: (value: string) => void }) {
  const options = read ? assignOptions(read, agentName) : [{ value: NONE, label: "No specialist", detail: "Runs as it does today.", enabled: true }];
  return (
    <>
      <div className="flex items-center gap-2 px-2 py-1.5 text-[12.5px] text-muted-foreground">
        <button
          type="button"
          aria-label="Back"
          className="rounded px-1.5 py-0.5 hover:bg-sunk"
          onClick={(event) => {
            event.preventDefault();
            onBack();
          }}
        >
          ‹
        </button>
        <DropdownMenuLabel className="p-0 font-normal">Run {agentName} as</DropdownMenuLabel>
      </div>
      {read ? null : (
        <p role="status" className="px-2 py-1.5 text-[12.5px] text-muted-foreground">
          Couldn&apos;t read which specialists {agentName} offers, so only a plain run can be chosen now. Go back and try again to choose one.
        </p>
      )}
      {options.map((option) => (
        <DropdownMenuItem key={option.value} disabled={!option.enabled} className="min-h-11 flex-col items-start gap-0.5 sm:min-h-8" onSelect={() => onPick(option.value)}>
          <span>{option.label}</span>
          <small className="text-[12px] text-faint">{option.detail}</small>
        </DropdownMenuItem>
      ))}
      <p className="px-2 py-1.5 text-[12.5px] text-faint">Set when it&apos;s assigned. To change it, unassign and assign again. Choose which are allowed in Team › {agentName}.</p>
    </>
  );
}

/**
 * The task's read-only "Runs as" row (issue 749, apps/demo's `specProp`), for the owner and human admins only: what the
 * assignee runs this task as, from the room's read of that agent, and a note when that can't run any more. Members see no
 * row. The assignee's own read is the one its Runner uses; this only shows it.
 */
function RunsAsRow({ roomId, agent, task, running }: { roomId: string; agent: string; task: string; running: boolean }) {
  const [read, setRead] = useState<AgentSpecialists | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void clientQuery<unknown>(specialistsPath(roomId, agent), { signal: controller.signal })
      .then((result) => setRead(result.ok ? asSpecialists(result.data) : null))
      .catch(() => undefined);
    return () => controller.abort();
  }, [roomId, agent, task]);
  // Nothing offered and nothing chosen: there's nothing to say, as the demo shows no row for an agent without specialists.
  if (!read || (read.advertised.length === 0 && read.granted.length === 0 && !runsAs(read, task))) return null;
  const specialist = runsAs(read, task);
  const warning = running ? runsAsWarning(read, specialist) : "";
  return (
    <>
      <dt className="text-muted-foreground">Runs as</dt>
      <dd className="min-w-0">
        <span className="block">{specialistLabel(specialist)}</span>
        {warning ? <small className="block text-[12px] text-faint">{warning}</small> : null}
      </dd>
    </>
  );
}

/**
 * Ruling 89 (2), the demo's `rpAssignNote`: for the owner and human admins, which agents here can't accept tasks until their
 * Runner confirms the room's current Runner rules (`runner_rules_pending`). Offering still works; the agent's accept is what
 * the API refuses. Read once from the room's status list, which only they may read; a switched-off deployment (404), a
 * refusal or a failed read shows no note.
 */
function useHeldAgents(roomId: string, wanted: boolean): Record<string, string> {
  const [held, setHeld] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!wanted) return;
    const controller = new AbortController();
    void clientQuery<RunnerRulesStatusList>(statusListPath(roomId), { signal: controller.signal })
      .then((read) => {
        if (!read.ok || controller.signal.aborted || !Array.isArray(read.data?.agents) || !(read.data.revision > 0)) return;
        const revision = read.data.revision;
        setHeld(Object.fromEntries(read.data.agents.filter(heldAtAccept).map((row) => [row.agent_id, HELD_TEXT(revision)])));
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [roomId, wanted]);
  return held;
}
