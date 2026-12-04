"use client";

import { useEffect, useSyncExternalStore } from "react";
import { clientQuery } from "@/lib/gateway/client";

/**
 * Whether the Sidebar shows a room's Ideas (issue 919; the demo's `ideaNavOn`): while Ideas is on, and while it's off to
 * anyone who triages or sent one, once the room has any. Asked from the browser once a room and kept for a minute, rather
 * than read on every page's render, so the Sidebar adds nothing to a room page's gateway calls (`call-budget.test.tsx`).
 * The Ideas page seeds it from its own reads, and the owner's switch forgets it. Display only: any failure leaves Ideas
 * out, a direct link still reaches the page, and Rust decides every request.
 */
const IDEAS_NAV_MS = 60_000;

type Entry = { at: number; on: boolean };
const known = new Map<string, Entry>();
const asking = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What a page that read the room's Ideas already knows, so the Sidebar doesn't ask again. */
export function seedIdeasNav(roomId: string, on: boolean, now = Date.now()) {
  const current = known.get(roomId);
  known.set(roomId, { at: now, on });
  if (current?.on !== on) emit();
}

/** For the owner's switch, and tests: the next look asks again. */
export function forgetIdeasNav(roomId?: string) {
  if (roomId === undefined) known.clear();
  else known.delete(roomId);
  emit();
}

type Settings = { enabled?: unknown; can?: { triage?: unknown } } | null;
type List = { ideas?: unknown } | null;

/** The room's switch, and while it's off, whether this person has any ideas there to see. */
export async function askIdeasNav(roomId: string): Promise<boolean> {
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas`;
  const settings = await clientQuery<Settings>(`${base}/settings`);
  if (!settings.ok || !settings.data) return false;
  if (settings.data.enabled === true) return true;
  const some = await clientQuery<List>(`${base}?view=${settings.data.can?.triage === true ? "inbox" : "mine"}&limit=1`);
  return some.ok && Array.isArray(some.data?.ideas) && some.data.ideas.length > 0;
}

/** Whether to show Ideas for this room. `seen` is anything that changes on navigation, so a stale answer is asked again. */
export function useIdeasNav(roomId: string | null, seen: string): boolean {
  const on = useSyncExternalStore(
    subscribe,
    () => (roomId ? (known.get(roomId)?.on ?? false) : false),
    () => false,
  );
  useEffect(() => {
    if (!roomId || asking.has(roomId)) return;
    const entry = known.get(roomId);
    if (entry && Date.now() - entry.at < IDEAS_NAV_MS) return;
    asking.add(roomId);
    askIdeasNav(roomId)
      .catch(() => false)
      .then((answer) => {
        asking.delete(roomId);
        seedIdeasNav(roomId, answer);
      });
  }, [roomId, seen]);
  return on;
}
