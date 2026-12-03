"use client";

import { useEffect, useState } from "react";
import { onStatusAnnounced, profilePath, type DirectoryAgent } from "@/app/(shell)/agents/model";
import { clientQuery } from "@/lib/gateway/client";
import type { GatewayResult } from "@/lib/gateway/result";

/**
 * The Sidebar's agent shortcuts (issue 893, ruling 19): up to five of the acting organization's agents, from the same directory
 * read Your agents makes, so it never names an agent that page wouldn't. Archived and revoked agents stay on Your agents only.
 * Last seen is never a cutoff. It's display only: the profile each opens still decides what shows.
 */
export const SHORTCUT_LIMIT = 5;
export const DIRECTORY_PATH = "/api/agents";

export type AgentShortcut = { id: string; name: string; href: string };

/** The acting organization's agents that aren't archived or revoked, in the directory's order (newest first), first five. */
export function shortcutsOf(result: GatewayResult<{ agents: DirectoryAgent[] }>, org: string | null): AgentShortcut[] {
  if (org === null || !result.ok || !Array.isArray(result.data?.agents)) return [];
  return result.data.agents
    .filter((agent) => agent.org_id === org && agent.revoked_at === null && (agent.archived_at ?? null) === null)
    .slice(0, SHORTCUT_LIMIT)
    .map((agent) => ({ id: agent.id, name: agent.name, href: profilePath(agent.id) }));
}

/**
 * Reads the directory after the shell paints, and again when the organization changes (the shell renders again under it) and
 * when a Sheet announces an agent's archive, restore or disconnect. A failed read shows no shortcuts, only the two links.
 */
export function useAgentShortcuts(org: string | null): AgentShortcut[] {
  // Kept with the organization they were read for, so another organization's never show while its own read is out.
  const [read, setRead] = useState<{ org: string; shortcuts: AgentShortcut[] } | null>(null);
  useEffect(() => {
    if (org === null) return;
    let live = true;
    let controller: AbortController | null = null;
    const ask = () => {
      controller?.abort();
      const mine = new AbortController();
      controller = mine;
      void clientQuery<{ agents: DirectoryAgent[] }>(DIRECTORY_PATH, { signal: mine.signal })
        .then((result) => (live && controller === mine ? setRead({ org, shortcuts: shortcutsOf(result, org) }) : undefined))
        .catch(() => (live && controller === mine ? setRead({ org, shortcuts: [] }) : undefined));
    };
    ask();
    const stop = onStatusAnnounced(ask);
    return () => {
      live = false;
      controller?.abort();
      stop();
    };
  }, [org]);
  return read !== null && read.org === org ? read.shortcuts : [];
}
