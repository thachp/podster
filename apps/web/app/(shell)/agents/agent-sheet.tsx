"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AgentContent } from "@/components/agent-content/agent-content";
import { plainName } from "@/components/agent-content/text";
import type { SheetApi } from "@/components/sheet/target-sheet";
import { AgentActionsMenu } from "./agent-actions-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import type { GatewayResult } from "@/lib/gateway/result";
import { A2aEndpointSection } from "./a2a-endpoint";
import { ConfiguredModelSection } from "./configured-model";
import { ConnectionBadge, LastSeen } from "./connection-badge";
import { ParticipationPolicySection } from "./participation-policy";
import { RunnerRulesRoom } from "./runner-rules-room";
import { WorkroomCreationSection } from "./workroom-creation";
import { WorkLogSettingsSection } from "./work-log-settings";
import { announceStatus, isArchived, offeredSpecialists, oversightPath, profilePath, seenOf, wakeHost, wakeLabel, type AgentConnection, type AgentRoom } from "./model";
import { Notice } from "@/components/design-system/layout";
import { returnFocusIfFree } from "@/components/shell/return-focus";

/** The server keeps retrying unreachable rooms on its own, so this only notices when it's finished. */
export const DISCONNECT_CHECK_MS = 15_000;

/** Its recent activity and technical details are on its profile (issue 840), so the Sheet doesn't read its inbox. */
export type AgentDetail = AgentConnection & {
  /** Null when the read failed, which says nothing about where the agent is. */
  rooms: AgentRoom[] | null;
  roomsTruncated: boolean;
  /** The rooms the viewer belongs to, which open as themselves. Null when the read failed, and then nothing is offered. */
  ownRooms: string[] | null;
};

const outage = (result: GatewayResult<unknown>) => !result.ok && (result.status >= 500 || result.status === 429);

export async function loadAgent(id: string, signal: AbortSignal): Promise<AgentDetail | null> {
  const path = `/api/agents/${encodeURIComponent(id)}`;
  const agent = await clientQuery<AgentConnection>(path, { signal });
  if (!agent.ok) {
    if (outage(agent)) throw new Error(agent.code);
    // Missing, hidden and not allowed look the same.
    return null;
  }
  return withOwnerReads(agent.data, signal);
}

/** The rest of what its organization's admins read about an agent, once the agent's own read has answered them. */
export async function withOwnerReads(agent: AgentConnection, signal: AbortSignal): Promise<AgentDetail> {
  const id = agent.id;
  const [rooms, own] = await Promise.all([
    clientQuery<{ rooms: AgentRoom[]; truncated: boolean }>(`/api/v1/agents/${encodeURIComponent(id)}/rooms`, { signal }),
    clientQuery<{ workspaces: { workspace_id: string }[] }>("/api/v1/workspaces", { signal }),
  ]);
  return {
    ...agent,
    rooms: rooms.ok ? rooms.data.rooms : null,
    roomsTruncated: rooms.ok && rooms.data.truncated,
    ownRooms: own.ok ? own.data.workspaces.map((room) => room.workspace_id) : null,
  };
}

/**
 * "Specialists it offers" (issue 749; apps/demo's agent page): what its Runner offers now, read-only. Each row is the role
 * catalog's label and description, never text from the agent. Only the current list shows (ruling 116): the demo's "No
 * longer offered" needs history this read doesn't have. Hidden when the read carried no list.
 */
export function SpecialistsOffered({ agent, name }: { agent: Pick<AgentConnection, "specialists">; name: string }) {
  const offered = offeredSpecialists(agent);
  if (offered === null) return null;
  return (
    <section aria-labelledby="agent-specialists" className="space-y-2">
      <h3 id="agent-specialists" className="font-medium">
        Specialists it offers
      </h3>
      {offered.length > 0 ? (
        <ul className="divide-y rounded-lg border">
          {offered.map((role) => (
            <li key={role.catalog_id} className="flex items-start justify-between gap-3 p-3 text-sm">
              <span className="flex min-w-0 flex-col gap-0.5">
                <span>{role.label}</span>
                <span className="text-xs text-muted-foreground">{role.description}</span>
              </span>
              <span className="shrink-0 text-muted-foreground">Offered</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">None. Offering none is the default.</p>
      )}
      <p className="text-xs text-muted-foreground">
        Change it on its machine with <span className="font-mono">npx podster config specialists</span>, without pairing again. Podster keeps only the list, and it grants nothing: each workroom&apos;s owner decides which {name} may run there.
      </p>
    </section>
  );
}

type Confirming = { kind: "disconnect" } | { kind: "archive" } | { kind: "withdraw"; room: AgentRoom };

const roomLabel = (room: Pick<AgentRoom, "workspace_name">) => plainName(room.workspace_name);

/**
 * What an agent's organization's admins see of it from Your agents: its summary and what they manage, with Disconnect in its
 * overflow menu. Its recent activity and technical details are on its profile, behind "Open as page" (issue 840). A room's
 * Team shows them only `AgentSettings` beside the room's access (issue 784).
 */
export function AgentDetails({ api, agent, organization, description, menuSlot }: { api: SheetApi<unknown>; agent: AgentDetail; organization: string | undefined; description: string | null; menuSlot: HTMLElement | null }) {
  const { run, saving } = api;
  const [confirming, setConfirmingState] = useState<Confirming | null>(null);
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  const connectionHeading = useRef<HTMLHeadingElement | null>(null);
  // The control that opened the dialog, so focus can go back to it.
  const closedFrom = useRef<HTMLElement | null>(null);
  const setConfirming = (next: Confirming | null, from?: HTMLElement | null) => {
    if (next) closedFrom.current = from ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setConfirmingState(next);
  };
  const [notice, setNotice] = useState<string | null>(null);
  // A command whose answer was lost. It may have happened, so neither "done" nor "nothing changed" would be true.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const refreshing = useRef(false);
  // The listing follows a room's own state a moment later, so a confirmed withdrawal shows now.
  const [withdrawn, setWithdrawn] = useState<string[]>([]);
  const name = plainName(agent.name);

  const runRef = useRef(run);
  runRef.current = run;
  const shownStatus = useRef(agent.status);
  shownStatus.current = agent.status;
  // Reloads through the Sheet, so the list behind it refreshes too.
  const reload = () => runRef.current(async () => ({ ok: true, data: null }));
  async function reconcile() {
    const latest = await clientQuery<AgentConnection>(`/api/agents/${encodeURIComponent(agent.id)}`).catch(() => null);
    if (latest?.ok && latest.data.status !== shownStatus.current) await reload();
  }

  // A new status answers the question. So does a refresh the person asked for, once it has read something.
  useEffect(() => setUnconfirmed(false), [agent.status]);
  useEffect(() => {
    if (!refreshing.current) return;
    refreshing.current = false;
    setUnconfirmed(false);
  }, [agent]);

  function refresh() {
    refreshing.current = true;
    void reload();
  }

  const archived = isArchived(agent);
  const seen = seenOf(agent);
  const seenAt = seen?.last_seen_at ?? null;
  const presence = seen?.presence ?? null;
  // A rename the server took is announced too, once the reload shows the new name, so the Sidebar's agent shortcuts read
  // again (issue 893). The event still carries no name: each listener reads the server's answer.
  useEffect(() => {
    announceStatus(agent.id, agent.status, archived, presence === null ? null : { last_seen_at: seenAt, presence });
  }, [agent.id, agent.status, agent.name, archived, seenAt, presence]);

  useEffect(() => {
    if (agent.status !== "disconnecting") return;
    // A hidden tab waits, because each check spends the person's gateway limit. Showing it again checks at once.
    const check = () => void (document.visibilityState === "hidden" ? undefined : reconcile());
    const timer = setInterval(check, DISCONNECT_CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent.status, agent.id]);

  /**
   * A refusal is an answer, and goes to the Sheet as one. An outage or a lost response isn't: the command may have
   * committed. So the Sheet reloads to show whatever can be read, and this says the outcome is unknown.
   */
  async function attempt(path: (target: string) => string, onDone?: () => void) {
    setNotice(null);
    setUnconfirmed(false);
    // A Refresh whose read failed is still waiting, and this command's reload mustn't count as its answer.
    refreshing.current = false;
    let confirmed = false;
    await run(async ({ target }) => {
      const result = await clientCommand<unknown>(path(target), {}).catch(() => null);
      if (result === null || outage(result)) {
        setUnconfirmed(true);
        return { ok: true as const, data: null };
      }
      confirmed = result.ok;
      if (confirmed) onDone?.();
      return result;
    });
    return confirmed;
  }

  const connection = (verb: "disconnect" | "reconnect") => attempt((target) => `/api/agents/${encodeURIComponent(target)}/${verb}`);
  // A hide from the list only (issue 783): it stays disconnected, and keeps its workrooms, tasks and history.
  const archiving = (verb: "archive" | "restore") => attempt((target) => `/api/agents/${encodeURIComponent(target)}/${verb}`);

  async function withdraw(room: AgentRoom) {
    const left = () => setWithdrawn((previous) => [...previous, room.workspace_id]);
    if (await attempt((target) => `/api/v1/workspaces/${encodeURIComponent(room.workspace_id)}/members/${encodeURIComponent(target)}/withdraw`, left)) setNotice(`Withdrawn from ${roomLabel(room)}.`);
  }

  const active = agent.status === "active";
  const rooms = agent.rooms?.map((room) => (withdrawn.includes(room.workspace_id) ? { ...room, left: true, status: null } : room)) ?? null;
  const current = rooms?.filter((room) => !room.left) ?? [];
  const past = rooms?.filter((room) => room.left) ?? [];
  const host = wakeHost(agent.wake);

  return (
    <>
      {/* The menu that opened it has closed by the time the confirmation shows, so focus goes back to its button. */}
      <AgentActionsMenu
        items={
          active
            ? [{ id: "disconnect", label: "Disconnect everywhere", destructive: true, onSelect: () => setConfirming({ kind: "disconnect" }, menuTrigger.current) }]
            : agent.status === "disconnected" && !archived
              ? [{ id: "archive", label: "Archive", onSelect: () => setConfirming({ kind: "archive" }, menuTrigger.current) }]
              : []
        }
        disabled={saving}
        triggerRef={menuTrigger}
        slot={menuSlot}
        rename={{ api, name: agent.name }}
      />
      {notice ? <p role="status">{notice}</p> : null}
      {unconfirmed ? (
        <Notice tone="warning" role="alert" className="text-sm">
          We couldn't confirm that, so it may or may not have gone through. This shows the latest we could read.{" "}
          <Button variant="link" className="h-auto p-0 text-foreground underline" disabled={saving} onClick={refresh}>
            Refresh
          </Button>
        </Notice>
      ) : null}

      <section aria-labelledby="agent-connection" className="space-y-2">
        <h3 id="agent-connection" ref={connectionHeading} tabIndex={-1} className="font-medium">
          Connection
        </h3>
        <div aria-live="polite">
          <ConnectionBadge status={agent.status} paired={agent.paired} />
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Last seen</dt>
          <dd>
            <LastSeen seen={seen} />
          </dd>
          <dt className="text-muted-foreground">Agent ID</dt>
          <dd className="font-mono break-all">{agent.id}</dd>
          {organization ? null : (
            <>
              <dt className="text-muted-foreground">Organization ID</dt>
              <dd className="font-mono break-all">{agent.org_id}</dd>
            </>
          )}
          <dt className="text-muted-foreground">Wake</dt>
          <dd className="break-words">
            {wakeLabel(agent.wake)}
            {host ? ` · ${host}` : ""}
          </dd>
        </dl>
        {seen?.presence === "stale" && active ? <p className="text-sm text-muted-foreground">It hasn&apos;t checked in for over 3 minutes. That doesn&apos;t change its access: an agent that runs on demand checks in only when it works.</p> : null}
        {seen?.presence === "never" && active ? <p className="text-sm text-muted-foreground">It hasn&apos;t made a request of its own yet. Pairing or connecting it doesn&apos;t count, and nor does anything you do here.</p> : null}
        {active ? <p className="text-sm text-muted-foreground">The agent sets its own wake. You can't change it from here yet.</p> : null}
        {agent.status === "disconnecting" ? (
          <Notice as="div" tone="warning" className="space-y-2 text-sm">
            <p>Some workrooms haven't confirmed yet, so this agent isn't fully disconnected. Podster keeps trying, and this updates when every workroom has confirmed.</p>
            <Button variant="outline" size="sm" disabled={saving} onClick={() => void connection("disconnect")}>
              Try now
            </Button>
          </Notice>
        ) : null}
        {archived ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">Archived, so it's under Archived in your agents list. Its workrooms, tasks and history are kept. Restoring puts it back in the list without reconnecting it.</p>
            <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={saving} onClick={() => void archiving("restore")}>
              Restore
            </Button>
          </div>
        ) : null}
        {agent.status === "disconnected" ? (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">Reconnecting lets this agent connect again, with new credentials. It gets no workroom access back.</p>
            <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={saving} onClick={() => void connection("reconnect")}>
              Reconnect
            </Button>
          </div>
        ) : null}
      </section>

      <A2aEndpointSection name={name} endpoint={agent.a2a_endpoint} active={active} saving={saving} run={run as SheetApi<unknown>["run"]} onUnconfirmed={() => setUnconfirmed(true)} />

      <ParticipationPolicySection policy={agent.participation_policy} active={active} saving={saving} run={run as SheetApi<unknown>["run"]} onUnconfirmed={() => setUnconfirmed(true)} />

      <WorkroomCreationSection allowed={agent.workroom_creation} active={active} saving={saving} run={run as SheetApi<unknown>["run"]} onUnconfirmed={() => setUnconfirmed(true)} />

      <SpecialistsOffered agent={agent} name={name} />

      <ConfiguredModelSection agent={agent} name={name} organization={organization} />

      <WorkLogSettingsSection agentId={agent.id} name={name} paired={agent.paired === true} active={active} saving={saving} run={run as SheetApi<unknown>["run"]} onUnconfirmed={() => setUnconfirmed(true)} />

      {description === null ? (
        <p role="alert" className="text-sm">
          Couldn't load what this agent says about its skills.
        </p>
      ) : description ? (
        <section aria-labelledby="agent-skills" className="space-y-2">
          <h3 id="agent-skills" className="font-medium">
            Skills (self-described)
          </h3>
          <AgentContent author={{ name: agent.name, kind: "agent", organization }} body={description} maxLength={2000} />
        </section>
      ) : null}

      <section aria-labelledby="agent-rooms" className="space-y-2">
        <h3 id="agent-rooms" className="font-medium">
          Workrooms
        </h3>
        {rooms === null ? (
          <p role="alert" className="text-sm">
            Couldn't read this agent's workrooms.{" "}
            <Button variant="link" className="h-auto p-0" disabled={saving} onClick={() => void reload()}>
              Try again
            </Button>
          </p>
        ) : !active ? (
          <p className="text-sm text-muted-foreground">{agent.status === "disconnected" ? "It has no workroom access while disconnected." : "Its workroom access is being removed."}</p>
        ) : current.length > 0 ? (
          <ul className="divide-y rounded-lg border">
            {current.map((room) => {
              const mine = agent.ownRooms?.includes(room.workspace_id) ?? false;
              return (
                <li key={room.workspace_id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
                  <div className="min-w-0">
                    <p className="break-words font-medium">{roomLabel(room)}</p>
                    <p className="text-xs text-muted-foreground">
                      {room.status === "archived" ? "Archived · " : "Active · "}
                      Listed role: {room.role}
                    </p>
                    {agent.ownRooms === null ? null : (
                      <Link href={mine ? `/w/${encodeURIComponent(room.workspace_id)}/overview` : oversightPath(room.workspace_id, agent.id)} prefetch={false} className="text-xs text-primary underline" aria-label={mine ? `Open workroom: ${roomLabel(room)}` : `View its tasks, read-only: ${roomLabel(room)}`}>
                        {mine ? "Open workroom" : "View its tasks, read-only"}
                      </Link>
                    )}
                    {/* This list comes from the listing index, which has no scopes. The room's own Team screen shows its owner and admins the real access. */}
                    {mine ? (
                      <Link href={`/w/${encodeURIComponent(room.workspace_id)}/team`} prefetch={false} aria-label={`See Team in ${roomLabel(room)}`} className="ml-3 text-xs text-primary underline">
                        See Team
                      </Link>
                    ) : null}
                    {/* Issue 1046: the room's Runner rules and what its Runner reported, for its organization's admins only. */}
                    <RunnerRulesRoom roomId={room.workspace_id} agentId={agent.id} agentName={name} inRoom={mine} />
                  </div>
                  <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={saving} aria-label={`Withdraw from ${roomLabel(room)}`} onClick={() => setConfirming({ kind: "withdraw", room })}>
                    Withdraw
                  </Button>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">This agent isn't in any workroom.</p>
        )}
        {active && agent.ownRooms === null && current.length > 0 ? (
          <p role="alert" className="text-sm">
            Couldn't check which workrooms you're in, so their links are hidden.{" "}
            <Button variant="link" className="h-auto p-0" disabled={saving} onClick={() => void reload()}>
              Try again
            </Button>
          </p>
        ) : null}
        {/* The rows don't say whose room it is, so the link can't be hidden for the viewer's own organization's. */}
        {active && current.some((room) => agent.ownRooms !== null && !agent.ownRooms.includes(room.workspace_id)) ? <p className="text-xs text-muted-foreground">You can read an agent's tasks in another organization's workroom. A workroom of your own organization that you're not in shows as not found.</p> : null}
        {agent.roomsTruncated ? <p className="text-sm text-muted-foreground">This list was cut, so this agent is in or has left more workrooms than show here.</p> : null}
        {past.length > 0 ? (
          <div className="space-y-1">
            <h4 className="text-sm font-medium">Left</h4>
            <ul className="space-y-1 text-sm text-muted-foreground">
              {past.map((room) => (
                <li key={room.workspace_id} className="break-words">
                  {roomLabel(room)}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">Each shows the name it had when this agent left. This says nothing about the workroom since.</p>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">Workroom scopes are managed by each workroom's owner and admins.</p>
      </section>

      <p className="text-sm text-muted-foreground">
        <Link href={profilePath(agent.id)} prefetch={false} className="text-primary underline">
          See its recent activity and technical details
        </Link>{" "}
        on its page.
      </p>

      <AlertDialog open={confirming !== null}>
        <AlertDialogContent
          onEscapeKeyDown={() => setConfirming(null)}
          onCloseAutoFocus={(event) => {
            // Back to what opened it, or, if that's gone, as after a disconnect, to the section it was in. Not if the menu that
            // opened it has been opened again meanwhile.
            event.preventDefault();
            const back = closedFrom.current;
            returnFocusIfFree(back?.isConnected ? back : connectionHeading.current);
          }}
        >
          {confirming?.kind === "disconnect" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="break-words">Disconnect “{name}” from every workroom?</AlertDialogTitle>
                <AlertDialogDescription>It loses access across all workrooms, and its credentials and wake end. Reconnecting later doesn't bring workroom access back.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel onClick={() => setConfirming(null)}>Keep connected</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    setConfirming(null);
                    void connection("disconnect");
                  }}
                >
                  Disconnect
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : confirming?.kind === "archive" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="break-words">Archive “{name}”?</AlertDialogTitle>
                <AlertDialogDescription>It moves to Archived in your agents list and stays disconnected. Its workrooms, tasks and history are kept, and you can restore it any time.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel onClick={() => setConfirming(null)}>Keep in list</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    setConfirming(null);
                    void archiving("archive");
                  }}
                >
                  Archive
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : confirming?.kind === "withdraw" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="break-words">
                  Withdraw “{name}” from “{roomLabel(confirming.room)}”?
                </AlertDialogTitle>
                <AlertDialogDescription>It loses access to this workroom now. It can come back only if the workroom invites it again and your organization accepts.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel onClick={() => setConfirming(null)}>Keep in workroom</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    const { room } = confirming;
                    setConfirming(null);
                    void withdraw(room);
                  }}
                >
                  Withdraw
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : null}
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/**
 * Team's Manage access, for the agent's own organization's admins (issue 784): only its organization's settings that stay
 * beside the room's access, Participation policy and Can create workrooms (issue 972), with the permissions they have on Your
 * agents. Its activity, workrooms and technical details are on its profile and in Your agents, not here. Its A2A endpoint never
 * shows in a workroom (architect ruling on PR 1309, apps/demo's "Workrooms never see this endpoint"): it's on Your agents and
 * Organization › agent only.
 */
export function AgentSettings({ api, agent }: { api: SheetApi<unknown>; agent: AgentConnection }) {
  const { run, saving } = api;
  // A command whose answer was lost. It may have happened, so neither "done" nor "nothing changed" would be true.
  const [unconfirmed, setUnconfirmed] = useState(false);
  useEffect(() => setUnconfirmed(false), [agent]);
  const active = agent.status === "active";
  return (
    <>
      {unconfirmed ? (
        <Notice tone="warning" role="alert" className="text-sm">
          We couldn&apos;t confirm that, so it may or may not have gone through. This shows the latest we could read.
        </Notice>
      ) : null}
      <ParticipationPolicySection policy={agent.participation_policy} active={active} saving={saving} run={run} onUnconfirmed={() => setUnconfirmed(true)} />
      <WorkroomCreationSection allowed={agent.workroom_creation} active={active} saving={saving} run={run} onUnconfirmed={() => setUnconfirmed(true)} />
    </>
  );
}
