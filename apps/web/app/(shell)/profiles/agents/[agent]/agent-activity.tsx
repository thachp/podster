"use client";

import { useEffect, useState } from "react";
import { clientQuery } from "@/lib/gateway/client";
import { InboxOversight, readInbox } from "../../../agents/inbox-oversight";
import type { AgentRoom, InboxPage } from "../../../agents/model";

type Loaded = { inbox: InboxPage | null; roomNames: Record<string, string> };

/**
 * Its recent activity and technical details, on its profile only (issue 840). The page offers it to its organization's admins,
 * which is only a hint: the inbox read is the gateway's to allow, and a refusal shows nothing here. An outage says so.
 */
export function AgentActivity({ agentId, name, ownRooms }: { agentId: string; name: string; ownRooms: { workspace_id: string; workspace_name: string }[] }) {
  const [loaded, setLoaded] = useState<Loaded | "refused" | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([readInbox(agentId, null, signal), clientQuery<{ rooms: AgentRoom[] }>(`/api/v1/agents/${encodeURIComponent(agentId)}/rooms`, { signal })])
      .then(([inbox, rooms]) => {
        if (!inbox.ok && inbox.status < 500 && inbox.status !== 429) return setLoaded("refused");
        // The agent's listing names rooms it left by their old names, then the viewer's own rooms' current names win.
        const named = [...(rooms.ok ? rooms.data.rooms : []), ...ownRooms];
        setLoaded({ inbox: inbox.ok ? inbox.data : null, roomNames: Object.fromEntries(named.flatMap((room) => (typeof room.workspace_name === "string" ? [[room.workspace_id, room.workspace_name]] : []))) });
      })
      .catch(() => (signal.aborted ? undefined : setLoaded({ inbox: null, roomNames: {} })));
    return () => controller.abort();
  }, [agentId, ownRooms]);

  if (loaded === "refused") return null;
  if (loaded === null)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading recent activity…
      </p>
    );
  return <InboxOversight key={agentId} agent={{ id: agentId, inbox: loaded.inbox }} name={name} openable={ownRooms.map((room) => room.workspace_id)} roomNames={loaded.roomNames} />;
}
