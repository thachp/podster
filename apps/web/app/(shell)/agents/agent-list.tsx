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
import { ConnectionBadge } from "./connection-badge";
import { onStatusAnnounced, type AgentConnection, type ConnectionStatus, type DirectoryAgent } from "./model";

export type AgentRow = {
  agent: DirectoryAgent;
  organization: string | undefined;
  /** Whether the viewer administers this agent's organization. The server decides again on every read and command. */
  canOpen: boolean;
};

/** Connection state takes one read per row, so a long list can't spend the person's rate limit. */
export const MAX_STATUS_READS = 12;

/**
 * Connection state, read once per agent. It's here rather than in the layout because the layout runs again on every
 * navigation, Sheets included. It's never guessed from the directory, whose `revoked_at` is set before a disconnect finishes.
 * That field only orders the reads: an agent it marks is read first, because only a read can move it out of the main list.
 */
function useStatuses(rows: AgentRow[]) {
  const [statuses, setStatuses] = useState<Record<string, ConnectionStatus | null>>({});
  const asked = useRef(new Set<string>());
  const openable = rows.filter((row) => row.canOpen);
  const ids = [...openable.filter((row) => row.agent.revoked_at !== null), ...openable.filter((row) => row.agent.revoked_at === null)].map((row) => row.agent.id);
  const key = ids.join();

  useEffect(() => {
    for (const id of ids) {
      if (asked.current.has(id)) continue;
      if (asked.current.size >= MAX_STATUS_READS) {
        setStatuses((previous) => (id in previous ? previous : { ...previous, [id]: null }));
        continue;
      }
      asked.current.add(id);
      void clientQuery<AgentConnection>(`/api/agents/${encodeURIComponent(id)}`)
        .catch(() => null)
        .then((result) => setStatuses((previous) => (previous[id] ? previous : { ...previous, [id]: result?.ok ? result.data.status : null })));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => onStatusAnnounced((id, status) => setStatuses((previous) => ({ ...previous, [id]: status }))), []);
  return statuses;
}

export function AgentList({ rows, truncated, canConnect }: { rows: AgentRow[]; truncated: boolean; canConnect: boolean }) {
  const statuses = useStatuses(rows);
  if (rows.length === 0) {
    return <EmptyState>{canConnect ? "Your organizations have no agents yet. Add one to give it an identity here." : "Your organizations have no agents yet. An organization admin can add one."}</EmptyState>;
  }
  // Only a read that said disconnected moves a row. One whose state isn't known stays in the main list.
  const disconnected = rows.filter((row) => statuses[row.agent.id] === "disconnected");
  const listed = rows.filter((row) => statuses[row.agent.id] !== "disconnected");
  return (
    <>
      {listed.length > 0 ? (
        <Panel>
          <Rows rows={listed} statuses={statuses} />
        </Panel>
      ) : null}
      {disconnected.length > 0 ? (
        <details className="rounded-[14px] border border-border bg-surface">
          <summary className="min-h-6 w-fit cursor-pointer rounded-sm px-4 py-3 text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset">Disconnected ({disconnected.length})</summary>
          <Rows rows={disconnected} statuses={statuses} className="border-t border-border" />
        </details>
      ) : null}
      {truncated ? <p className="text-sm text-muted-foreground">Showing the newest 500 agents. There are more, and there&apos;s no way to page to them yet.</p> : null}
    </>
  );
}

/** Up to two letters or digits from the agent's name, for its square. The name itself is written beside it, as plain text. */
export function initialsOf(name: string) {
  const words = plainName(name)
    .split(/\s+/u)
    .map((word) => [...word].filter((c) => /[\p{L}\p{N}]/u.test(c)))
    .filter((letters) => letters.length > 0);
  const letters = words.length > 1 ? [words[0][0], words[1][0]] : (words[0] ?? []).slice(0, 2);
  return letters.join("").toUpperCase();
}

/**
 * The demo's agent cards as rows: the agent's square, its name and organization, what it says about itself, and its state in
 * words. Only an admin of its organization opens it, and only a read says its state: the directory never guesses it.
 */
function Rows({ rows, statuses, className }: { rows: AgentRow[]; statuses: Record<string, ConnectionStatus | null>; className?: string }) {
  return (
    <ul className={className}>
      {rows.map(({ agent, organization, canOpen }) => {
        const status = statuses[agent.id];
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
              {agent.description ? <AgentContent author={author} body={agent.description} maxLength={200} /> : null}
            </div>
            <div className="flex-none pt-0.5">
              {!canOpen ? (
                <span className="text-xs text-muted-foreground">Details are for this organization&apos;s admins</span>
              ) : status === undefined ? (
                <Skeleton aria-hidden className="h-5 w-20" />
              ) : status === null ? (
                <span className="text-xs text-muted-foreground">Open for status</span>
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

/** Opens the one Sheet for adding an agent: Runner pairing first, connecting an agent you already run second. */
export function ConnectLink() {
  return (
    <Button asChild className="min-h-11 sm:min-h-9">
      <Link href="/agents/connect" prefetch={false} scroll={false} data-connect-launcher>
        Add an agent
      </Link>
    </Button>
  );
}
