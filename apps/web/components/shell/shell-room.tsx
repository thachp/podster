"use client";

import { createContext, useContext, useEffect } from "react";

/**
 * What the shell knows of the room the person is in: its name for the card and breadcrumb, whether to offer Settings' controls,
 * and whether the room has Decisions on (issue 837), so the Sidebar leaves Decisions out while it's off. Left out, it's on.
 */
export type ShellRoom = { id: string; name: string; canManage: boolean; decisionsOn?: boolean; /** Whether the room has Ship on (issue 891); left out, it's on. */ shipOn?: boolean };

export const RoomReport = createContext<(room: ShellRoom | null) => void>(() => undefined);

/**
 * The room the shell knows the person is in, for a part deep in a page that needs only what the shell already read, such as
 * whether the room has Ship off (issue 891). Null outside a room. Display only: Rust decides every command again.
 */
export const ShellRoomNow = createContext<ShellRoom | null>(null);

/** Whether the shell knows this room has Ship off: false when it doesn't know, or knows another room. */
export function useShipOff(workspace: string | undefined): boolean {
  const room = useContext(ShellRoomNow);
  return workspace !== undefined && room?.id === workspace && room.shipOn === false;
}

/**
 * Rendered by the room's own layout, to tell the shell which room it's in. vinext, like Next.js, keeps the layouts a client
 * navigation already has, so the shell's own render goes stale when the person moves into or between rooms; this layout
 * renders again whenever the room changes. It shows nothing and decides nothing.
 */
export function ReportRoom({ id, name, canManage, decisionsOn = true, shipOn = true }: ShellRoom) {
  const report = useContext(RoomReport);
  useEffect(() => {
    report({ id, name, canManage, decisionsOn, shipOn });
    return () => report(null);
  }, [report, id, name, canManage, decisionsOn, shipOn]);
  return null;
}
