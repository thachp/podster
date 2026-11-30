"use client";

import { useRouter } from "next/navigation";
import { ORG_COOKIE } from "@/lib/gateway/forward";
import { forgetRoomList } from "./room-list";

const YEAR_SECONDS = 60 * 60 * 24 * 365;

/**
 * Switches the organization the person is working in, from the account menu's Working in or the Organization page. Only a
 * selector: the gateway checks it against the person's memberships on every request, and the page reads again under it.
 * `to` replaces the address first, without navigating, for a page whose query named the organization it asked for.
 */
export function useSwitchOrg() {
  const router = useRouter();
  return (id: string, to?: string) => {
    const secure = location.protocol === "https:" ? "; secure" : "";
    document.cookie = `${ORG_COOKIE}=${encodeURIComponent(id)}; path=/; max-age=${YEAR_SECONDS}; samesite=lax${secure}`;
    // Another organization has other rooms, so ⌘K asks again.
    forgetRoomList();
    // A client navigation keeps the shell's own render, so the account menu would still name the old organization. Only a
    // refresh renders the shell again. The address changes first, without a navigation, so the refresh reads the new one;
    // vinext's patched replaceState drops any navigation pending before it, and nothing is pending after.
    if (to) window.history.replaceState(null, "", to);
    router.refresh();
  };
}
