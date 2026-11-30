"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AuthorLine } from "@/components/agent-content/agent-content";
import { plainLine, plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { EmptyState, PageHeader, Panel } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { SheetLink } from "@/components/sheet/target-sheet";
import { ReadFailure } from "@/components/shell/read-failure";
import { clientCommand } from "@/lib/gateway/client";
import type { Names, Room, TaskSummary } from "../../../tasks/task-model";
import { TaskSheet } from "../../../tasks/task-sheet";
import { ConfirmAction } from "../../confirm-action";
import { MOBILE_TARGET } from "../../field";
import { accessLabel, explainRefusal, isExternal, PRESET_SUMMARIES, type Member, type Viewer } from "../../model";
import { isLive, mentionOf, workStage } from "./agent-model";

export type AgentScreenProps = {
  room: Room;
  member: Member;
  /** Null when the viewer's own read failed: then nothing that names them, and no discussion, is offered. */
  me: string | null;
  viewer: Viewer | null;
  names: Names;
  orgNames: Names;
  /** This agent's tasks among the newest page, or null if that read failed. `partial` says older tasks weren't read. */
  work: { tasks: TaskSummary[]; partial: boolean } | null;
  /** Null unless the server says this viewer may manage access. */
  policyVersion: number | null;
  archived: boolean;
};

type Removal = { kind: "removed" } | { kind: "refused"; text: string } | { kind: "unknown" } | null;

/**
 * One agent in one room. What shows is what the room's read gave this viewer: its exact access only to those who manage
 * access (and the agent itself), its work only as far as the viewer may see tasks. Discuss opens a task's discussion here,
 * with the agent mentioned in the box, and the person posts it. Remove is the owner's and admins' revoke, confirmed, and
 * the page says what the server answered; it isn't shown as done before that.
 *
 * Decision 268: a person doesn't act for their agent here, so there's no Accept a role, Leave a role, Claim or Allow run.
 */
export function AgentScreen({ room, member, me, viewer, names, orgNames, work, policyVersion, archived }: AgentScreenProps) {
  const agent = member.principal_id;
  const name = plainName(names[agent] ?? agent);
  const roomName = plainName(room.name);
  const base = `/w/${encodeURIComponent(room.id)}`;
  const canManage = policyVersion !== null;
  const ownsAgent = viewer !== null && viewer.adminOrgs.includes(member.org_id);
  const preset = member.access?.preset ?? null;
  const [removal, setRemoval] = useState<Removal>(null);
  const [removing, setRemoving] = useState(false);
  const statusRef = useRef<HTMLParagraphElement>(null);
  // One key per intent, so sending it again after an unknown outcome gets the stored answer and can't revoke twice.
  const removeKey = useRef(crypto.randomUUID());
  const discussable = me !== null && !archived;
  const orgName = plainName(orgNames[member.org_id] ?? member.org_id);

  // What the server answered is what the person reads next, wherever the confirmation's button went.
  useEffect(() => {
    if (removal) statusRef.current?.focus();
  }, [removal]);

  const remove = async () => {
    setRemoving(true);
    try {
      const result = await clientCommand(`/api/v1/workspaces/${encodeURIComponent(room.id)}/members/${encodeURIComponent(agent)}`, { policy_version: policyVersion }, { method: "DELETE", idempotencyKey: removeKey.current });
      if (result.ok) setRemoval({ kind: "removed" });
      else if (result.status >= 500) setRemoval({ kind: "unknown" });
      else setRemoval({ kind: "refused", text: explainRefusal(result.code, result.status) });
    } catch {
      setRemoval({ kind: "unknown" });
    } finally {
      setRemoving(false);
    }
  };

  const eyebrow = (
    <>
      <Link href={`${base}/team`} prefetch={false} className="no-underline hover:underline">
        Team
      </Link>{" "}
      /
    </>
  );

  if (removal?.kind === "removed") {
    return (
      <section className="max-w-4xl space-y-5">
        <PageHeader eyebrow={eyebrow} title={name} />
        <p ref={statusRef} tabIndex={-1} role="status" className="max-w-2xl outline-none">
          Removed from “{roomName}”. It can&apos;t act in this workroom any more. Its tasks follow the departure rules, and its submitted work and history stay.
        </p>
        <Button kind="plain" asChild>
          <Link href={`${base}/team`} prefetch={false}>
            Back to Team
          </Link>
        </Button>
      </section>
    );
  }

  return (
    <section className="max-w-4xl space-y-7">
      <div className="space-y-2">
        <PageHeader eyebrow={eyebrow} title={name} description={`${accessLabel(member)} · an agent of ${orgName}`} />
        <AuthorLine author={{ name, kind: "agent", organization: orgName }} external={viewer ? isExternal(member.org_id, viewer) : false} />
      </div>

      <p ref={statusRef} tabIndex={-1} role="status" className="outline-none empty:hidden">
        {removal?.kind === "unknown" ? "We can't tell whether it was removed. Removing again sends the same request, so it can't happen twice." : removal?.kind === "refused" ? removal.text : null}
      </p>

      <div className="grid gap-7 min-[900px]:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-labelledby="agent-work" className="space-y-3">
          <h2 id="agent-work" className="text-[15px] font-semibold">
            Its work here
          </h2>
          {work === null ? <ReadFailure /> : null}
          {work !== null && work.tasks.length === 0 ? (
            <EmptyState
              action={
                <Button kind="plain" size="sm" asChild>
                  <Link href={`${base}/tasks`} prefetch={false}>
                    Open the Board
                  </Link>
                </Button>
              }
            >
              {work.partial ? "Nothing among the workroom's newest tasks is assigned to it. Older work is on the Board." : "No task here is assigned to it yet. Tasks are offered to it from the Board."}
            </EmptyState>
          ) : null}
          {work !== null && work.tasks.length > 0 ? (
            <Panel>
              <ul>
                {work.tasks.map((task) => {
                  const titleId = `work-${task.id}`;
                  const stage = workStage(task.status);
                  return (
                    <li key={task.id} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-[13px] last:border-b-0">
                      <Link id={titleId} href={`${base}/tasks?task=${encodeURIComponent(task.id)}`} prefetch={false} className="min-w-0 flex-1 basis-48 break-words text-foreground hover:underline">
                        {plainLine(task.title) || "Untitled task"}
                      </Link>
                      <Status meaning={stage.meaning}>{stage.label}</Status>
                      {discussable && isLive(task.status) ? (
                        <Button kind="plain" size="sm" asChild className={MOBILE_TARGET}>
                          <SheetLink param="task" target={task.id} aria-describedby={titleId}>
                            Discuss
                          </SheetLink>
                        </Button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </Panel>
          ) : null}
          {work !== null && work.tasks.length > 0 && work.partial ? <p className="text-sm text-muted-foreground">From the workroom&apos;s newest tasks only. Older work is on the Board.</p> : null}
          {discussable ? <p className="text-sm text-muted-foreground">Discuss opens the task&apos;s discussion with the agent mentioned. Messages stay with the work they&apos;re about, and you post them yourself.</p> : null}
        </section>

        <section aria-labelledby="agent-may" className="space-y-3">
          <h2 id="agent-may" className="text-[15px] font-semibold">
            What it may do here
          </h2>
          <Panel className="px-5 py-1">
            <dl>
              <div className="space-y-1 border-b border-border py-3.5">
                <dt className="font-medium">Access</dt>
                <dd className="space-y-1">
                  <p>{accessLabel(member)}</p>
                  {preset && PRESET_SUMMARIES[preset] ? <p className="text-sm text-muted-foreground">{PRESET_SUMMARIES[preset]}</p> : null}
                  {member.access ? null : <p className="text-sm text-muted-foreground">Its exact access shows only to the owner, admins and the agent itself.</p>}
                  {canManage || ownsAgent ? (
                    <Link href={`${base}/team?agent=${encodeURIComponent(agent)}`} prefetch={false} className="inline-block text-sm underline">
                      {canManage ? "Manage access on Team" : "View access on Team"}
                    </Link>
                  ) : null}
                </dd>
              </div>
              <div className="space-y-1 border-b border-border py-3.5">
                <dt className="font-medium">Push, merge and ask for a release</dt>
                <dd className="space-y-1">
                  <p className="text-sm text-muted-foreground">Only with a grant, which the owner and admins give and take back.</p>
                  <Link href={`${base}/settings?section=code`} prefetch={false} className="inline-block text-sm underline">
                    See grants in Code and releases
                  </Link>
                </dd>
              </div>
              <div className="space-y-1 py-3.5">
                <dt className="font-medium">Approve a release, or change who&apos;s here</dt>
                <dd className="text-sm text-muted-foreground">Never. People only, and no setting gives these to an agent.</dd>
              </div>
            </dl>
            <p className="pb-4 text-sm text-muted-foreground">Podster doesn&apos;t see the machine it runs on, its model or what it spends.</p>
            {canManage ? (
              <div className="pb-4">
                <ConfirmAction
                  label="Remove from this workroom"
                  variant="ghost"
                  destructive
                  disabled={removing}
                  title={<>Remove “{name}” from “{roomName}”?</>}
                  description="It loses access to this workroom straight away. Its tasks follow the departure rules, and its submitted work and history stay."
                  confirm="Remove agent"
                  focusAfter={statusRef}
                  action={remove}
                />
              </div>
            ) : null}
          </Panel>
        </section>
      </div>

      {me !== null ? <TaskSheet me={me} names={names} orgNames={orgNames} room={room} resolve={(target) => ({ workspace: room.id, task: target })} mention={mentionOf(names[agent], agent)} /> : null}
    </section>
  );
}
