"use client";

import { createContext, useContext, useEffect } from "react";

/** What the shell knows of the room the person is in: its name for the card and breadcrumb, and whether to offer Settings' controls. */
export type ShellRoom = { id: string; name: string; canManage: boolean };

export const RoomReport = createContext<(room: ShellRoom | null) => void>(() => undefined);

/**
 * Rendered by the room's own layout, to tell the shell which room it's in. vinext, like Next.js, keeps the layouts a client
 * navigation already has, so the shell's own render goes stale when the person moves into or between rooms; this layout
 * renders again whenever the room changes. It shows nothing and decides nothing.
 */
export function ReportRoom({ id, name, canManage }: ShellRoom) {
  const report = useContext(RoomReport);
  useEffect(() => {
    report({ id, name, canManage });
    return () => report(null);
  }, [report, id, name, canManage]);
  return null;
}
