"use client";

import Link from "next/link";
import { Archive, ArchiveRestore, Pencil } from "lucide-react";
import { useId, useState } from "react";
import { AgentContent, type AgentAuthor } from "@/components/agent-content/agent-content";
import { plainLine } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Panel } from "@/components/design-system/layout";
import { Badge } from "@/components/ui/badge";
import { CommandNotice, useCommands } from "../team/commands";
import { explainRefusal } from "../team/model";
import { DecisionEditor, type TaskChoice } from "./decision-editor";
import { forwardRecord, newerRecord } from "@/lib/answered-record";
import { ACTION_LABELS, DECISION_REFUSALS, STATUS_LABELS, CATEGORY_LABELS, dateOf, decisionHref, decisionOf, historyLabel, missingFieldsToAccept, nextStatuses, templateOf, type BodyField, type Decision, type DecisionLink, type DecisionStatus } from "./model";

const LABEL = "text-xs font-semibold tracking-wide text-faint uppercase";
const MAX_FIELD_CHARACTERS = 16_384;

const explain = (code: string, status: number) => DECISION_REFUSALS[code] ?? explainRefusal(code, status);

/** Takes a command's answer: the record as our own change left it (lib/answered-record). */
type Take = (data: unknown) => void;

export function StatusBadge({ status }: { status: DecisionStatus }) {
  return <Badge variant={status === "accepted" ? "default" : "outline"}>{STATUS_LABELS[status]}</Badge>;
}

function LinkTo({ roomId, link }: { roomId: string; link: DecisionLink }) {
  return (
    <Link href={decisionHref(roomId, link.id)} prefetch={false} className="underline">
      {link.key} · {plainLine(link.title)}
    </Link>
  );
}

/**
 * Accept and Reject, at the top of a proposed record, for those the server says may decide (ruling 9: the owner, human admins
 * and person Coordinators, never an agent). Accepting needs the choice, why and consequences (the API's `decision_incomplete`):
 * when any is missing, Accept opens the editor with those fields shown as missing and the first one focused, rather than sitting
 * disabled. Each move sends the record's version, so a stale page is told so.
 */
function DecideBar({ roomId, decision, commands, onComplete, take }: { roomId: string; decision: Decision; commands: ReturnType<typeof useCommands>; onComplete: (missing: BodyField[]) => void; take: Take }) {
  const [pending, setPending] = useState(false);
  const busy = pending || commands.retrying;
  const missing = missingFieldsToAccept(decision);

  const move = async (status: DecisionStatus) => {
    setPending(true);
    await commands.send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/decisions/${encodeURIComponent(decision.id)}/status`, { version: decision.version, status }, `Marked ${decision.key} ${STATUS_LABELS[status].toLowerCase()}.`, {
      focus: true,
      explain,
      conflict: "This decision changed since you opened it. Nothing was saved.",
      onOk: take,
    });
    setPending(false);
  };

  const accept = () => {
    // Anyone who may decide may also edit a proposed record (DECISIONS.md, section 5), so the editor is the path forward. If the
    // server says otherwise, the request goes and its refusal says what's missing.
    if (missing.length > 0 && decision.can.edit) return onComplete(missing);
    void move("accepted");
  };

  return (
    <Panel label="Decide" className="flex flex-wrap items-center gap-x-4 gap-y-3 px-[22px] py-4">
      <p className="min-w-0 flex-1 basis-60 text-sm">
        <span className="font-medium">This decision is proposed.</span> <span className="text-muted-foreground">Accept it to make it the room&apos;s record, or reject it.</span>
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" kind="plain" disabled={busy} onClick={() => move("rejected")}>
          {ACTION_LABELS.rejected}
        </Button>
        <Button type="button" kind="need" needsYou={decision.can.decide} disabled={busy} onClick={accept}>
          {ACTION_LABELS.accepted}
        </Button>
      </div>
    </Panel>
  );
}

/**
 * The moves after a decision, for those the server says may decide: Deprecate, and Supersede, which asks which accepted decision
 * replaces it, and Reopen for a rejected one (ruling 12), which makes it proposed and editable again. Each sends the record's
 * version, so a stale page is told so. The server says no one may decide while the record is archived.
 */
function StatusActions({ roomId, decision, replacements, archived, take }: { roomId: string; decision: Decision; replacements: DecisionLink[]; archived: boolean; take: Take }) {
  const commands = useCommands(null);
  const [pending, setPending] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [replacement, setReplacement] = useState("");
  const selectId = useId();
  const moves = nextStatuses(decision.status);
  if (!decision.can.decide || archived || moves.length === 0 || decision.status === "proposed") return null;
  const busy = pending || commands.retrying;
  const choices = replacements.filter((link) => link.id !== decision.id && link.status === "accepted");

  const move = async (status: DecisionStatus, supersededBy?: string) => {
    setPending(true);
    await commands.send(
      `/api/v1/workspaces/${encodeURIComponent(roomId)}/decisions/${encodeURIComponent(decision.id)}/status`,
      { version: decision.version, status, ...(supersededBy ? { superseded_by: supersededBy } : {}) },
      status === "proposed" ? `Reopened ${decision.key}. It's proposed again.` : `Marked ${decision.key} ${STATUS_LABELS[status].toLowerCase()}.`,
      { focus: true, explain, conflict: "This decision changed since you opened it. Nothing was saved.", onOk: take },
    );
    setPending(false);
    setChoosing(false);
  };

  return (
    <div className="flex flex-col gap-2">
      <CommandNotice commands={commands} />
      <div className="flex flex-wrap items-center gap-2">
        {moves.map((status) =>
          status === "superseded" ? (
            <Button key={status} type="button" kind="plain" disabled={busy || choices.length === 0} onClick={() => setChoosing(true)}>
              {ACTION_LABELS[status]}
            </Button>
          ) : (
            <Button key={status} type="button" kind="plain" disabled={busy} onClick={() => move(status)}>
              {ACTION_LABELS[status]}
            </Button>
          ),
        )}
      </div>
      {moves.includes("superseded") && choices.length === 0 ? <p className="text-[13px] text-faint">To supersede it, first accept the decision that replaces it.</p> : null}
      {choosing ? (
        // early-input: not needed, the Supersede form shows only after its button is clicked; `choosing` starts false.
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (replacement) void move("superseded", replacement);
          }}
        >
          <label htmlFor={selectId} className="flex flex-col gap-1 text-sm font-medium">
            Replaced by
            <select id={selectId} autoFocus className="h-9 rounded-md border border-input bg-transparent px-2 text-sm" value={replacement} disabled={busy} onChange={(event) => setReplacement(event.target.value)}>
              <option value="">Choose an accepted decision</option>
              {choices.map((link) => (
                <option key={link.id} value={link.id}>
                  {link.key} · {plainLine(link.title)}
                </option>
              ))}
            </select>
          </label>
          <Button type="button" kind="ghost" disabled={busy} onClick={() => setChoosing(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy || replacement === ""}>
            Supersede
          </Button>
        </form>
      ) : null}
    </div>
  );
}

/**
 * Archive and Restore (issue 832, ruling 12), for those the server says may: the same people who decide, never an agent.
 * Archiving changes no status; it takes the record out of the main list and freezes it until it's restored.
 */
function ArchiveAction({ roomId, decision, take }: { roomId: string; decision: Decision; take: Take }) {
  const commands = useCommands(null);
  const [pending, setPending] = useState(false);
  const restoring = decision.archived_at !== null;
  const send = async () => {
    setPending(true);
    await commands.send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/decisions/${encodeURIComponent(decision.id)}/${restoring ? "restore" : "archive"}`, { version: decision.version }, restoring ? `Restored ${decision.key}.` : `Archived ${decision.key}.`, {
      focus: true,
      explain,
      conflict: "This decision changed since you opened it. Nothing was saved.",
      onOk: take,
    });
    setPending(false);
  };
  return (
    <div className="flex flex-col gap-2">
      <CommandNotice commands={commands} />
      <div>
        <Button type="button" kind="plain" disabled={pending || commands.retrying} onClick={() => void send()}>
          {restoring ? <ArchiveRestore aria-hidden className="size-3.5" /> : <Archive aria-hidden className="size-3.5" />}
          {restoring ? "Restore" : "Archive"}
        </Button>
      </div>
    </div>
  );
}

/**
 * One decision, readable by anyone in the room. Its fields are content written by people or agents, so they're shown through
 * the inert agent-content path: links show their address and can't be followed. References are shown as text for the same
 * reason. The record that replaced it, and those it replaced, are this room's own pages, so they're links.
 */
export function DecisionView({ roomId, decision: read, author, names, tasks, replacements, archived }: { roomId: string; decision: Decision; author: AgentAuthor | null; names: Record<string, string>; tasks: TaskChoice[]; replacements: DecisionLink[]; archived: boolean }) {
  // Each change answers the record as our change left it. The page's read stays behind until its refresh lands, so the page
  // shows, and sends the version of, that answer until then: a second change isn't refused as stale (issue 1380). Someone
  // else's change still moves the server past it and is refused as a conflict.
  const [answered, setAnswered] = useState<Decision | null>(null);
  const take: Take = (data) => setAnswered((shown) => forwardRecord(shown, decisionOf(data)));
  const decision = newerRecord(read, answered);
  // Null while reading; otherwise editing, with the fields accepting needs when Accept opened it.
  const [editing, setEditing] = useState<{ accepting: BodyField[] } | null>(null);
  // Outside the Decide bar, whose answer removes it: the notice stays, and focus moves to it.
  const deciding = useCommands(null);
  const shownAuthor: AgentAuthor = author ?? { name: "A participant", kind: "person" };
  if (editing) {
    return (
      <Panel className="px-[22px] py-5">
        <DecisionEditor
          roomId={roomId}
          record={decision}
          tasks={tasks}
          accepting={editing.accepting}
          onDone={(saved) => {
            if (saved !== undefined) take(saved);
            setEditing(null);
          }}
        />
      </Panel>
    );
  }
  const mayDecide = decision.can.decide && !archived && decision.status === "proposed";
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <CommandNotice commands={deciding} />
      {mayDecide ? <DecideBar roomId={roomId} decision={decision} commands={deciding} onComplete={(accepting) => setEditing({ accepting })} take={take} /> : null}
      <div className="grid items-start gap-7 min-[900px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Panel className="flex min-w-0 flex-col gap-5 px-[22px] py-5">
          {decision.archived_at !== null ? (
            <p className="rounded-lg bg-sunk p-3 text-sm">
              Archived on {dateOf(decision.archived_at)}
              {decision.archived_by ? ` by ${plainLine(names[decision.archived_by] ?? decision.archived_by)}` : ""}. It&apos;s out of the main list and can&apos;t change until it&apos;s restored. Its status and history are kept.
            </p>
          ) : null}
          {decision.status === "superseded" && decision.replacement ? (
            <p className="rounded-lg bg-sunk p-3 text-sm">
              Superseded by <LinkTo roomId={roomId} link={decision.replacement} />. This record stays as it was decided.
            </p>
          ) : null}
          {templateOf(decision.category).map(({ field, label }) => (
            <section key={field} className="flex flex-col gap-1.5" aria-label={label}>
              <h2 className={LABEL}>{label}</h2>
              {decision[field] ? <AgentContent author={shownAuthor} body={decision[field]} maxLength={MAX_FIELD_CHARACTERS} bare diagrams /> : <p className="text-sm text-faint">Not written yet.</p>}
            </section>
          ))}
          {decision.can.edit && !archived ? (
            <div>
              <Button type="button" kind="plain" onClick={() => setEditing({ accepting: [] })}>
                <Pencil aria-hidden className="size-3.5" />
                Edit
              </Button>
            </div>
          ) : null}
        </Panel>
        <div className="flex min-w-0 flex-col gap-5">
          <Panel className="flex flex-col gap-3 px-[18px] py-4">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={decision.status} />
              <span className="text-sm text-muted-foreground">{CATEGORY_LABELS[decision.category]}</span>
            </div>
            <StatusActions roomId={roomId} decision={decision} replacements={replacements} archived={archived} take={take} />
            {decision.can.archive && !archived ? <ArchiveAction roomId={roomId} decision={decision} take={take} /> : null}
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
              <dt className="text-faint">Proposed</dt>
              <dd>
                {dateOf(decision.created_at)}
                {author ? ` by ${plainLine(author.name)}` : ""}
              </dd>
              {decision.deciders.length > 0 ? (
                <>
                  <dt className="text-faint">Deciders</dt>
                  <dd className="break-words">{decision.deciders.map((label) => plainLine(label)).join(", ")}</dd>
                </>
              ) : null}
            </dl>
            {decision.deciders.length > 0 ? <p className="text-xs text-faint">Deciders are a record of who took part. Only the owner, admins and Coordinators accept or reject, and never an agent.</p> : null}
          </Panel>
          {decision.supersedes.length > 0 ? (
            <Panel label="Supersedes" className="flex flex-col gap-1.5 px-[18px] py-4 text-sm">
              {decision.supersedes.map((link) => (
                <LinkTo key={link.id} roomId={roomId} link={link} />
              ))}
            </Panel>
          ) : null}
          {decision.tasks.length > 0 ? (
            <Panel label="Related tasks" className="flex flex-col gap-1.5 px-[18px] py-4 text-sm">
              {decision.tasks.map((task) => (
                <Link key={task.id} href={`/w/${encodeURIComponent(roomId)}/tasks?task=${encodeURIComponent(task.id)}`} prefetch={false} className="truncate underline">
                  {plainLine(task.title)}
                </Link>
              ))}
            </Panel>
          ) : null}
          {decision.references.length > 0 ? (
            <Panel label="References" className="flex flex-col gap-1.5 px-[18px] py-4 text-sm">
              {decision.references.map((url) => (
                <code key={url} className="break-all text-[13px]">
                  {plainLine(url)}
                </code>
              ))}
              <p className="text-xs text-faint">Shown as text. Copy a link to open it.</p>
            </Panel>
          ) : null}
          {decision.history.length > 0 ? (
            <Panel label="Status history" className="px-[18px] py-4 text-sm">
              <ol className="flex flex-col gap-1.5">
                {decision.history.map((change, index) => (
                  <li key={index}>
                    {historyLabel(change)} on {dateOf(change.at)}
                    {change.actor_id ? ` by ${plainLine(names[change.actor_id] ?? change.actor_id)}` : ""}
                  </li>
                ))}
              </ol>
            </Panel>
          ) : null}
        </div>
      </div>
    </div>
  );
}
