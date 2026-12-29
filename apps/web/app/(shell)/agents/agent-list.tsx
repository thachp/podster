"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { AgentContent, AuthorLine } from "@/components/agent-content/agent-content";
import { plainName } from "@/components/agent-content/text";
import { Avatar } from "@/components/design-system/bits";
import { Button } from "@/components/design-system/button";
import { EmptyState, Panel } from "@/components/design-system/layout";
import { SheetLink } from "@/components/sheet/target-sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { clientQuery } from "@/lib/gateway/client";
import { ConnectionBadge, LastSeen } from "./connection-badge";
import { ControllerWake } from "./agent-wake";
import { OwnerDisconnect } from "./owner-disconnect";
import { initialsOf, isArchived, onStatusAnnounced, seenOf, type AgentConnection, type ConnectionStatus, type DirectoryAgent, type Seen } from "./model";

export type AgentRow = {
  agent: DirectoryAgent;
  organization: string | undefined;
  /** Whether the viewer administers this agent's organization. The server decides again on every read and command. */
  canOpen: boolean;
  /** Whether the viewer linked it, from the directory (ruling 69). Display only: it offers an owner who isn't an admin Disconnect. */
  linkedByYou?: boolean;
};

/** Connection state takes one read per row, so a long list can't spend the person's rate limit. */
export const MAX_STATUS_READS = 12;

/**
 * A read's answer, fetched here or announced by a Sheet, with the directory's `revoked_at` the row had when it came.
 * `archived` is the owner's hide (issue 783) as the read saw it, and `archivedUnder` the directory's `archived_at` then.
 * `seen` is its last check-in (issue 841), which only the agent's own read carries, and only to its organization's admins.
 */
type Read = { status: ConnectionStatus | null; archived: boolean; under: number | null; archivedUnder: number | null; seen: Seen | null };

/**
 * A read still counts while the directory's `revoked_at` is what it was when the read came. Once that changes (a disconnect
 * or reconnect, from here or somewhere else, picked up by a refresh), it counts only if it agrees with the new value: `active`
 * with `revoked_at` unset, or not `active` with it set. So a Sheet's own "Disconnecting" survives the refresh its disconnect
 * causes, and a read the change contradicts is stale and counts as none.
 */
function current(read: Read, revokedAt: number | null) {
  if (read.under === revokedAt) return read.status;
  return read.status !== null && (read.status === "active") === (revokedAt === null) ? read.status : null;
}

/**
 * Connection state, read once per agent. It's here rather than in the layout because the layout runs again on every
 * navigation, Sheets included. The badge is never guessed from the directory, whose `revoked_at` is set before a disconnect
 * finishes. The capped reads go to agents the directory doesn't mark first, since those are the ones still in the main list,
 * and a stale read is asked again while any are left. Only the newest ask or Sheet answer for an agent is kept.
 *
 * Answers a row's state: `undefined` while it's being read, `null` when there's no read to go on.
 */
function useStatuses(rows: AgentRow[]) {
  const [reads, setReads] = useState<Record<string, Read>>({});
  const readsRef = useRef(reads);
  readsRef.current = reads;
  const revokedRef = useRef(new Map<string, number | null>());
  revokedRef.current = new Map(rows.map((row) => [row.agent.id, row.agent.revoked_at]));
  const archivedRef = useRef(new Map<string, number | null>());
  archivedRef.current = new Map(rows.map((row) => [row.agent.id, row.agent.archived_at ?? null]));
  const spent = useRef(0);
  const askedUnder = useRef(new Map<string, number | null>());
  const latest = useRef(new Map<string, number>());
  const openable = rows.filter((row) => row.canOpen);
  const ordered = [...openable.filter((row) => row.agent.revoked_at === null), ...openable.filter((row) => row.agent.revoked_at !== null)];
  const key = ordered.map((row) => `${row.agent.id}@${row.agent.revoked_at ?? ""}`).join();

  useEffect(() => {
    for (const { agent } of ordered) {
      const { id, revoked_at: under } = agent;
      const read = readsRef.current[id];
      if (read && read.under !== under && current(read, under) !== null) {
        // It agrees with the change, so it's taken as read under the new value: a later change back makes it stale.
        setReads((previous) => (previous[id] === read ? { ...previous, [id]: { ...read, under } } : previous));
        continue;
      }
      // Read under this value already, or being read under it. Anything else (never asked, or a stale read) is asked again.
      if (read ? read.under === under : askedUnder.current.get(id) === under) continue;
      if (spent.current >= MAX_STATUS_READS) {
        setReads((previous) => (id in previous ? previous : { ...previous, [id]: { status: null, archived: false, under, archivedUnder: agent.archived_at ?? null, seen: null } }));
        continue;
      }
      spent.current += 1;
      askedUnder.current.set(id, under);
      const archivedUnder = agent.archived_at ?? null;
      const ask = (latest.current.get(id) ?? 0) + 1;
      latest.current.set(id, ask);
      void clientQuery<AgentConnection>(`/api/agents/${encodeURIComponent(id)}`)
        .catch(() => null)
        .then((result) => {
          // A newer ask, or a Sheet's answer since, wins over this one.
          if (latest.current.get(id) !== ask) return;
          setReads((previous) => ({ ...previous, [id]: { status: result?.ok ? result.data.status : null, archived: result?.ok ? isArchived(result.data) : false, under, archivedUnder, seen: result?.ok ? seenOf(result.data) : null } }));
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(
    () =>
      onStatusAnnounced((id, status, archived, seen) => {
        latest.current.set(id, (latest.current.get(id) ?? 0) + 1);
        setReads((previous) => ({ ...previous, [id]: { status, archived, under: revokedRef.current.get(id) ?? null, archivedUnder: archivedRef.current.get(id) ?? null, seen } }));
      }),
    [],
  );
  const statusOf = (row: AgentRow): ConnectionStatus | null | undefined => {
    const read = reads[row.agent.id];
    if (!read) return row.canOpen ? undefined : null;
    return current(read, row.agent.revoked_at);
  };
  /** The last check-in, from the same read as the status, so a stale read shows neither. */
  const seenOfRow = (row: AgentRow): Seen | null => {
    const read = reads[row.agent.id];
    return read && current(read, row.agent.revoked_at) !== null ? read.seen : null;
  };
  /**
   * The directory's `archived_at` groups every row, past the read cap and for members who can't read the agent. A read that
   * still counts and came under the same `archived_at` is newer, so it wins: a Sheet's archive or restore shows before the
   * refresh that brings the directory's copy. A connected agent is never hidden, whatever either says.
   */
  const archivedOf = (row: AgentRow, status: ConnectionStatus | null | undefined) => {
    if (!isDisconnected(row, status)) return false;
    const read = reads[row.agent.id];
    const directory = row.agent.archived_at ?? null;
    if (read && current(read, row.agent.revoked_at) !== null && read.archivedUnder === directory) return read.archived;
    return directory !== null;
  };
  return { statusOf, archivedOf, seenOf: seenOfRow };
}

/**
 * Which panel a row goes in, so each agent is in exactly one. A read decides when there is one: only `active` is connected,
 * and a disconnect that has started is no longer connected. Without one (not read yet, past the cap, failed, stale, or not
 * this viewer's to read) the directory's `revoked_at` decides, which every member's listing already carries and which the
 * gateway itself refuses credentials on. It says a disconnect started, so the badge still waits for a read.
 */
export function isDisconnected(row: AgentRow, status: ConnectionStatus | null | undefined) {
  return status ? status !== "active" : row.agent.revoked_at !== null;
}

export function AgentList({ rows, truncated, canConnect }: { rows: AgentRow[]; truncated: boolean; canConnect: boolean }) {
  const { statusOf, archivedOf, seenOf: seenOfRow } = useStatuses(rows);
  /**
   * Agents this owner disconnected here (ruling 69). The disconnect ends their link, so a later directory read says
   * `linked_by_you: false`; this keeps the row's done state for as long as the list is on screen. Display only.
   */
  const [ownerOff, setOwnerOff] = useState<string[]>([]);
  const owner: OwnerState = { off: ownerOff, onOff: (id) => setOwnerOff((now) => (now.includes(id) ? now : [...now, id])) };
  if (rows.length === 0) {
    return <EmptyState>{canConnect ? "Your organizations have no agents yet. Add one to give it an identity here." : "Your organizations have no agents yet. An organization admin can add one."}</EmptyState>;
  }
  const statuses = Object.fromEntries(rows.map((row) => [row.agent.id, statusOf(row)]));
  const seen = Object.fromEntries(rows.map((row) => [row.agent.id, seenOfRow(row)]));
  const archived = rows.filter((row) => archivedOf(row, statuses[row.agent.id]));
  const disconnected = rows.filter((row) => isDisconnected(row, statuses[row.agent.id]) && !archivedOf(row, statuses[row.agent.id]));
  const listed = rows.filter((row) => !isDisconnected(row, statuses[row.agent.id]));
  // Its wake address, for an agent this person linked but whose organization they don't administer (apps/demo's ownerOnly view),
  // only while their link stands: a disconnect ends it (ruling WK-06b), so the section goes with it.
  const controlled = rows.filter((row) => !row.canOpen && row.linkedByYou === true && row.agent.revoked_at === null && !ownerOff.includes(row.agent.id));
  return (
    <>
      {listed.length > 0 ? (
        <Panel>
          <Rows rows={listed} statuses={statuses} seen={seen} owner={owner} />
        </Panel>
      ) : null}
      {controlled.map(({ agent, organization }) => (
        <div key={agent.id} className="rounded-[14px] border border-border bg-surface px-4 py-3.5">
          <ControllerWake agentId={agent.id} name={plainName(agent.name)} organization={organization ? plainName(organization) : undefined} heading="h2" label={controlled.length > 1 ? plainName(agent.name) : undefined} />
        </div>
      ))}
      {disconnected.length > 0 ? (
        <details className="rounded-[14px] border border-border bg-surface">
          <summary className="min-h-6 w-fit cursor-pointer rounded-sm px-4 py-3 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset">Access revoked ({disconnected.length})</summary>
          <Rows rows={disconnected} statuses={statuses} seen={seen} owner={owner} className="border-t border-border" />
        </details>
      ) : null}
      {archived.length > 0 ? (
        <details className="rounded-[14px] border border-border bg-surface">
          <summary className="min-h-6 w-fit cursor-pointer rounded-sm px-4 py-3 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset">Archived ({archived.length})</summary>
          <p className="border-t border-border px-4 py-3 text-sm text-muted-foreground">Hidden from your list. Their workrooms, tasks and history are kept. Open one to restore it.</p>
          <Rows rows={archived} statuses={statuses} seen={seen} owner={owner} className="border-t border-border" />
        </details>
      ) : null}
      {truncated ? <p className="text-sm text-muted-foreground">Showing the newest 500 agents. There are more, and there&apos;s no way to page to them yet.</p> : null}
    </>
  );
}

export { initialsOf };

/**
 * The demo's agent cards as rows: the agent's square, its name and organization, what it says about itself, and its state in
 * words. Only an admin of its organization opens it, and only a read says its state: the directory never guesses it. An active
 * agent shows when it was last seen instead of its access (issue 841), with no Paired badge: its access is in its Sheet. One
 * whose access was revoked, or is being, shows that.
 */
type OwnerState = { off: string[]; onOff: (id: string) => void };

function Rows({ rows, statuses, seen, owner, className }: { rows: AgentRow[]; statuses: Record<string, ConnectionStatus | null | undefined>; seen: Record<string, Seen | null>; owner: OwnerState; className?: string }) {
  return (
    <ul className={className}>
      {rows.map(({ agent, organization, canOpen, linkedByYou }) => {
        const status = statuses[agent.id];
        const ownerOff = owner.off.includes(agent.id);
        const ownerOnly = !canOpen && (linkedByYou === true || ownerOff);
        const author = { name: agent.name, kind: "agent" as const, organization };
        return (
          <li key={agent.id} className="flex min-w-0 items-start gap-3.5 border-b border-border px-4 py-[13px] last:border-b-0">
            <Avatar agent decorative name={plainName(agent.name)} initials={initialsOf(agent.name)} />
            <div className="min-w-0 flex-1 space-y-1.5">
              {canOpen ? (
                <SheetLink param="agent" target={agent.id} className="block min-w-0 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
                  <AuthorLine author={author} />
                </SheetLink>
              ) : (
                <AuthorLine author={author} />
              )}
              {ownerOnly && !ownerOff ? <p className="text-[13px] text-muted-foreground">You linked this agent. Its organization&apos;s admins manage it; you can disconnect it.</p> : null}
              {agent.description ? <AgentContent author={author} body={agent.description} maxLength={200} /> : null}
            </div>
            <div className="flex-none pt-0.5">
              {ownerOnly ? (
                <OwnerDisconnect agentId={agent.id} organization={organization} revoked={agent.revoked_at !== null || ownerOff} onDisconnected={() => owner.onOff(agent.id)} />
              ) : !canOpen ? (
                <span className="text-xs text-muted-foreground">Details are for this organization&apos;s admins</span>
              ) : status === undefined ? (
                <Skeleton aria-hidden className="h-5 w-20" />
              ) : status === null ? (
                <span className="text-xs text-muted-foreground">Open for status</span>
              ) : status === "active" ? (
                <LastSeen seen={seen[agent.id] ?? null} />
              ) : (
                <ConnectionBadge status={status} />
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Opens the one Sheet for adding an agent: pick the agent, then pair Runner. */
export function ConnectLink() {
  return (
    <Button asChild className="min-h-11 sm:min-h-9">
      <Link href="/agents/connect" prefetch={false} scroll={false} data-connect-launcher>
        Add an agent
      </Link>
    </Button>
  );
}
