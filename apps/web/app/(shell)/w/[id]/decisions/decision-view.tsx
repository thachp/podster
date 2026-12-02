"use client";

import Link from "next/link";
import { Pencil } from "lucide-react";
import { useId, useState } from "react";
import { AgentContent, type AgentAuthor } from "@/components/agent-content/agent-content";
import { plainLine } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Panel } from "@/components/design-system/layout";
import { Badge } from "@/components/ui/badge";
import { CommandNotice, useCommands } from "../team/commands";
import { explainRefusal } from "../team/model";
import { DecisionEditor, type TaskChoice } from "./decision-editor";
import { ACTION_LABELS, DECISION_REFUSALS, STATUS_LABELS, CATEGORY_LABELS, dateOf, decisionHref, missingToAccept, nextStatuses, templateOf, type Decision, type DecisionLink, type DecisionStatus } from "./model";

const LABEL = "text-xs font-semibold tracking-wide text-faint uppercase";
const MAX_FIELD_CHARACTERS = 16_384;

const explain = (code: string, status: number) => DECISION_REFUSALS[code] ?? explainRefusal(code, status);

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
 * The status actions, for those the server says may decide (ruling 9: the owner, human admins and person Coordinators, never an
 * agent). Supersede asks which accepted decision replaces it. Each sends the record's version, so a stale page is told so.
 */
function StatusActions({ roomId, decision, replacements, archived }: { roomId: string; decision: Decision; replacements: DecisionLink[]; archived: boolean }) {
  const commands = useCommands(null);
  const [pending, setPending] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [replacement, setReplacement] = useState("");
  const selectId = useId();
  const moves = nextStatuses(decision.status);
  if (!decision.can.decide || archived || moves.length === 0) return null;
  const missing = decision.status === "proposed" ? missingToAccept(decision) : [];
  const busy = pending || commands.retrying;
  const choices = replacements.filter((link) => link.id !== decision.id && link.status === "accepted");

  const move = async (status: DecisionStatus, supersededBy?: string) => {
    setPending(true);
    await commands.send(
      `/api/v1/workspaces/${encodeURIComponent(roomId)}/decisions/${encodeURIComponent(decision.id)}/status`,
      { version: decision.version, status, ...(supersededBy ? { superseded_by: supersededBy } : {}) },
      `Marked ${decision.key} ${STATUS_LABELS[status].toLowerCase()}.`,
      { focus: true, explain, conflict: "This decision changed since you opened it. Nothing was saved." },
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
            <Button key={status} type="button" kind={status === "accepted" ? "ink" : "plain"} disabled={busy || (status === "accepted" && missing.length > 0)} onClick={() => move(status)}>
              {ACTION_LABELS[status]}
            </Button>
          ),
        )}
      </div>
      {missing.length > 0 ? <p className="text-[13px] text-faint">To accept it, write: {missing.join(", ")}.</p> : null}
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
 * One decision, readable by anyone in the room. Its fields are content written by people or agents, so they're shown through
 * the inert agent-content path: links show their address and can't be followed. References are shown as text for the same
 * reason. The record that replaced it, and those it replaced, are this room's own pages, so they're links.
 */
export function DecisionView({ roomId, decision, author, names, tasks, replacements, archived }: { roomId: string; decision: Decision; author: AgentAuthor | null; names: Record<string, string>; tasks: TaskChoice[]; replacements: DecisionLink[]; archived: boolean }) {
  const [editing, setEditing] = useState(false);
  const shownAuthor: AgentAuthor = author ?? { name: "A participant", kind: "person" };
  if (editing) {
    return (
      <Panel className="px-[22px] py-5">
        <DecisionEditor roomId={roomId} record={decision} tasks={tasks} onDone={() => setEditing(false)} />
      </Panel>
    );
  }
  return (
    <div className="grid items-start gap-7 min-[900px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
      <Panel className="flex min-w-0 flex-col gap-5 px-[22px] py-5">
        {decision.status === "superseded" && decision.replacement ? (
          <p className="rounded-lg bg-sunk p-3 text-sm">
            Superseded by <LinkTo roomId={roomId} link={decision.replacement} />. This record stays as it was decided.
          </p>
        ) : null}
        {templateOf(decision.category).map(({ field, label }) => (
          <section key={field} className="flex flex-col gap-1.5" aria-label={label}>
            <h2 className={LABEL}>{label}</h2>
            {decision[field] ? <AgentContent author={shownAuthor} body={decision[field]} maxLength={MAX_FIELD_CHARACTERS} bare /> : <p className="text-sm text-faint">Not written yet.</p>}
          </section>
        ))}
        {decision.can.edit && !archived ? (
          <div>
            <Button type="button" kind="plain" onClick={() => setEditing(true)}>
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
          <StatusActions roomId={roomId} decision={decision} replacements={replacements} archived={archived} />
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
                  {STATUS_LABELS[change.to]} on {dateOf(change.at)}
                  {change.actor_id ? ` by ${plainLine(names[change.actor_id] ?? change.actor_id)}` : ""}
                </li>
              ))}
            </ol>
          </Panel>
        ) : null}
      </div>
    </div>
  );
}
