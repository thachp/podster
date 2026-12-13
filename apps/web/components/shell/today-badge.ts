"use client";

import { useEffect, useState } from "react";
import { KINDS_PARAM, shownItems, type NotificationPage } from "@/app/(shell)/notifications/notifications-model";
import { clientQuery } from "@/lib/gateway/client";
import type { GatewayResult } from "@/lib/gateway/result";

/**
 * The Sidebar's Today count (issue 888, ruling 18): the person's unread notifications, the same access-checked items
 * Notifications' Unread view shows, never getMe's legacy inbox count. One page of at most 50 is read and counted; more than
 * that shows as "50+". There's no count route, so this costs one page read, and the API rechecks each room on it.
 */
export const BADGE_LIMIT = 50;
export const BADGE_PATH = `/api/v1/notifications?${new URLSearchParams({ view: "unread", limit: String(BADGE_LIMIT), kinds: KINDS_PARAM })}`;

/**
 * Any screen that marks notifications read, unread or done says so with this event, so the count reads again. It carries
 * nothing: the count is always the server's answer, never a guess.
 */
export const NOTIFICATIONS_CHANGED = "podster:notifications-changed";
export const notificationsChanged = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));

/** Focus reads again, but not more than once in this long, so switching windows doesn't spend the rate limit. */
export const FOCUS_MS = 30_000;

export type TodayBadge = { count: number; more: boolean };

/**
 * The count from one page, or null when it's unknown. Only the items Notifications would show count. A failed read, or a page
 * a room was too slow or refused to answer for (`incomplete`) with nothing visible, is unknown, so no count shows rather than a
 * stale or false one. Zero is a count, which the Sidebar hides.
 *
 * The count is exact up to 50 (architect ruling 2026-12-12, follow-up): the read names only the kinds Notifications shows
 * (`kinds`), so the page holds only those, and the API fills it with items the person may see and gives a cursor only when
 * more may follow. So "N+" shows only with a later page. That cursor can still lead to nothing visible when the API stopped
 * after its five reads of rooms that hide everything, so a count under 50 with a cursor stays "N+", a lower bound, and zero
 * visible with a cursor still hides.
 */
export function badgeOf(result: GatewayResult<NotificationPage>): TodayBadge | null {
  if (!result.ok || !result.data || !Array.isArray(result.data.items)) return null;
  const count = shownItems(result.data).filter((item) => !item.read && !item.done).length;
  if (count === 0 && result.data.incomplete) return null;
  return { count, more: typeof result.data.next_before === "number" };
}

/**
 * Reads the count after the shell paints, and again when the organization changes (the shell renders again under it), when a
 * screen marks notifications, and when the window gets focus. A read that fails clears the count.
 */
export function useTodayBadge(org: string | null): TodayBadge | null {
  const [badge, setBadge] = useState<TodayBadge | null>(null);
  useEffect(() => {
    let live = true;
    let controller: AbortController | null = null;
    let last = 0;
    const read = () => {
      controller?.abort();
      const mine = new AbortController();
      controller = mine;
      last = Date.now();
      void clientQuery<NotificationPage>(BADGE_PATH, { signal: mine.signal })
        .then((result) => (live && controller === mine ? setBadge(badgeOf(result)) : undefined))
        .catch(() => (live && controller === mine ? setBadge(null) : undefined));
    };
    const onFocus = () => {
      if (Date.now() - last >= FOCUS_MS) read();
    };
    read();
    window.addEventListener(NOTIFICATIONS_CHANGED, read);
    window.addEventListener("focus", onFocus);
    return () => {
      live = false;
      controller?.abort();
      window.removeEventListener(NOTIFICATIONS_CHANGED, read);
      window.removeEventListener("focus", onFocus);
    };
  }, [org]);
  return badge;
}
