"use client";

import { createContext, useContext, useEffect } from "react";

/**
 * What the shell knows of the room the person is in: its name for the card and breadcrumb, whether to offer Settings' controls,
 * and whether the room has Decisions on (issue 837), so the Sidebar leaves Decisions out while it's off. Left out, it's on.
 */
export type ShellRoom = { id: string; name: string; canManage: boolean; decisionsOn?: boolean; /** Whether the room has Ship on (issue 891); left out, it's on. */ shipOn?: boolean };

export const RoomReport = createContext<(room: ShellRoom | null) => void>(() => undefined);

/**
 * The ID of the room the shell knows has Ship off (issue 891), or null, for a part deep in a page that needs only that.
 * Display only: Rust decides every command again.
 *
 * **A string, never the room's object.** `ReportRoom` reports the room in an effect, which gives the shell a new object
 * with the same contents while the page below may still be hydrating. A context value that changes then makes React drop
 * that page's server HTML and render it again on the client, losing anything chosen before it was ready (the a11y keyboard
 * path "a filter ticked before the page is ready"). An ID compares equal however often it's reported.
 */
export const ShipOffRoom = createContext<string | null>(null);

/** Whether the shell knows this room has Ship off: false when it doesn't know, or knows another room. */
export function useShipOff(workspace: string | undefined): boolean {
  const room = useContext(ShipOffRoom);
  return workspace !== undefined && room === workspace;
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
