"use client";

import { useEffect, useState } from "react";
import { clientQuery } from "@/lib/gateway/client";
import { InboxOversight, readInbox } from "../../../agents/inbox-oversight";
import type { AgentRoom, InboxPage } from "../../../agents/model";

type Loaded = { agentId: string; inbox: InboxPage | null; listed: { workspace_id: string; workspace_name?: string }[] } | { agentId: string; refused: true };

type OwnRoom = { workspace_id: string; workspace_name: string };

/** Names the viewer can already read: the agent's listing, where a room it left has its old name, then their own rooms, whose current name wins. */
const namesOf = (rooms: { workspace_id: string; workspace_name?: string }[]) => Object.fromEntries(rooms.flatMap((room) => (typeof room.workspace_name === "string" ? [[room.workspace_id, room.workspace_name]] : [])));

/**
 * Its recent activity and technical details, on its profile only (issue 840). The page offers it to its organization's admins,
 * which is only a hint: the inbox read is the gateway's to allow, and a refusal shows nothing here. An outage says so.
 *
 * It reads once per agent. The viewer's own rooms come from the server and only name and link rows, so they're applied when it
 * renders: a server re-render, which hands over a new array, never re-reads the first page under older pages already shown.
 */
export function AgentActivity({ agentId, name, ownRooms }: { agentId: string; name: string; ownRooms: OwnRoom[] }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([readInbox(agentId, null, signal), clientQuery<{ rooms: AgentRoom[] }>(`/api/v1/agents/${encodeURIComponent(agentId)}/rooms`, { signal })])
      .then(([inbox, rooms]) => {
        if (!inbox.ok && inbox.status < 500 && inbox.status !== 429) return setLoaded({ agentId, refused: true });
        setLoaded({ agentId, inbox: inbox.ok ? inbox.data : null, listed: rooms.ok ? rooms.data.rooms : [] });
      })
      .catch(() => (signal.aborted ? undefined : setLoaded({ agentId, inbox: null, listed: [] })));
    return () => controller.abort();
  }, [agentId]);

  // Another agent's answer isn't this one's.
  const current = loaded?.agentId === agentId ? loaded : null;
  if (current && "refused" in current) return null;
  if (current === null)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading recent activity…
      </p>
    );
  return <InboxOversight key={agentId} agent={{ id: agentId, inbox: current.inbox }} name={name} openable={ownRooms.map((room) => room.workspace_id)} roomNames={namesOf([...current.listed, ...ownRooms])} />;
}
