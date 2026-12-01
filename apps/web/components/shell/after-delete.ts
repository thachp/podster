"use client";

import { useRouter } from "next/navigation";
import { ORG_COOKIE, readCookie } from "@/lib/gateway/forward";
import { forgetDeletedRoom, forgetRoomList } from "./room-list";
import { LAST_ROOM_COOKIE } from "./workroom-menu";

const YEAR_SECONDS = 60 * 60 * 24 * 365;

/** A cookie's value decoded, or null where it isn't valid percent-encoding, which names no organization the person is in. */
function decodedOrNull(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}
const cookieAttributes = () => `; path=/; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;

/**
 * Renders the shell again at `to` after a delete the server confirmed (issue 792), as switching organization does. A client
 * navigation keeps the shell's own render, so the Sidebar, the switcher and the account menu would still list what's gone,
 * and vinext skips a `refresh()` asked for while a `push` or `replace` is scheduled. So the address changes first, in place,
 * which drops any navigation pending, and the refresh then renders the shell and the page for it.
 */
function useReloadShell() {
  const router = useRouter();
  return (to: string) => {
    window.history.replaceState(null, "", to);
    router.refresh();
  };
}

/**
 * After a workroom's delete succeeded: the Sidebar and ⌘K stop listing it at once, even while the listing still has it, the
 * last-room cookie stops naming it, and the page leaves it for Your workrooms. Only for a delete the server answered as done;
 * a refused or canceled one changes nothing here.
 */
export function useAfterRoomDeleted() {
  const reload = useReloadShell();
  return (roomId: string, to = "/workrooms") => {
    forgetDeletedRoom(roomId);
    if (readCookie(document.cookie, LAST_ROOM_COOKIE) === encodeURIComponent(roomId)) document.cookie = `${LAST_ROOM_COOKIE}=; max-age=0${cookieAttributes()}`;
    reload(to);
  };
}

/**
 * After an organization's delete succeeded. Only where it was the organization the person was working in, or none was chosen,
 * do they move to Personal, `personalOrg`, or to the gateway's default where that isn't known; a choice of another organization
 * still valid is kept. Its rooms are read again, and the shell renders again without it at `to`.
 */
export function useAfterOrgDeleted() {
  const reload = useReloadShell();
  return (orgId: string, personalOrg: string | null, to: string) => {
    const active = readCookie(document.cookie, ORG_COOKIE);
    if (active === null || decodedOrNull(active) === orgId || decodedOrNull(active) === null) {
      document.cookie = personalOrg ? `${ORG_COOKIE}=${encodeURIComponent(personalOrg)}; max-age=${YEAR_SECONDS}${cookieAttributes()}` : `${ORG_COOKIE}=; max-age=0${cookieAttributes()}`;
    }
    forgetRoomList();
    reload(to);
  };
}
