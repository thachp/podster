"use client";

import { useEffect, useSyncExternalStore } from "react";
import { clientQuery } from "@/lib/gateway/client";

/**
 * Whether the Sidebar shows a room's Design (issue 979; the demo's `demoNavOn`): while Design is on, and never while
 * it's off, so a feature turned off leaves the Sidebar. Asked from the browser once a room and kept for a minute, rather
 * than read on every page's render, so the Sidebar adds nothing to a room page's gateway calls (`call-budget.test.tsx`).
 * The Design page seeds it from its own read, and the owner's switch sets it once a change saves. Display only: any failure
 * leaves Design out, a direct link still reaches the page, and Rust decides every request. A deployment without Design
 * (`DESIGN_DEMOS` unset) answers 404, and a room on an existing repository has it off and locked: both leave it out.
 */
const DESIGN_NAV_MS = 60_000;

type Entry = { at: number; on: boolean };
const known = new Map<string, Entry>();
const asking = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** What a page that read the room's Design already knows, so the Sidebar doesn't ask again. */
export function seedDesignNav(roomId: string, on: boolean, now = Date.now()) {
  const current = known.get(roomId);
  known.set(roomId, { at: now, on });
  if (current?.on !== on) emit();
}

/** For the owner's switch, and tests: the next look asks again. */
export function forgetDesignNav(roomId?: string) {
  if (roomId === undefined) known.clear();
  else known.delete(roomId);
  emit();
}

type Settings = { enabled?: unknown } | null;

/** Whether the room has Design on: the one thing the Sidebar shows it by. */
export async function askDesignNav(roomId: string): Promise<boolean> {
  const settings = await clientQuery<Settings>(`/api/v1/workspaces/${encodeURIComponent(roomId)}/design/settings`);
  return settings.ok && settings.data?.enabled === true;
}

/** Whether to show Design for this room. `seen` is anything that changes on navigation, so a stale answer is asked again. */
export function useDesignNav(roomId: string | null, seen: string): boolean {
  const on = useSyncExternalStore(
    subscribe,
    () => (roomId ? (known.get(roomId)?.on ?? false) : false),
    () => false,
  );
  useEffect(() => {
    if (!roomId || asking.has(roomId)) return;
    const entry = known.get(roomId);
    if (entry && Date.now() - entry.at < DESIGN_NAV_MS) return;
    asking.add(roomId);
    askDesignNav(roomId)
      .catch(() => false)
      .then((answer) => {
        asking.delete(roomId);
        seedDesignNav(roomId, answer);
      });
  }, [roomId, seen]);
  return on;
}
