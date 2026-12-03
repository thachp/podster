"use client";

import { useEffect, useState } from "react";
import { Status, type StatusMeaning } from "@/components/design-system/status";
import { accessLabel, lastSeenText, NO_CHECK_IN, type ConnectionStatus, type Presence, type Seen } from "./model";

const MEANING = { active: "done", disconnecting: "building", disconnected: "neutral" } satisfies Record<ConnectionStatus, StatusMeaning>;

/** Access only: what the agent may do, never whether it's running (issue 841). */
export function ConnectionBadge({ status, paired }: { status: ConnectionStatus; paired?: boolean }) {
  return <Status meaning={MEANING[status]}>{accessLabel(status, paired)}</Status>;
}

/** Green only for a recent check-in. A stale one is neutral, because it says nothing about access. */
const SEEN_MEANING = { recent: "done", stale: "neutral", never: "neutral" } satisfies Record<Presence, StatusMeaning>;

/** The relative time moves on while the page is open. */
const TICK_MS = 15_000;

/** Renders again every so often, so the relative time moves on. The time itself is read at each render. */
function useTick() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((tick) => tick + 1), TICK_MS);
    return () => clearInterval(timer);
  }, []);
}

/**
 * Last seen (issue 841), apart from access: "Last seen 30 seconds ago", with the exact time on hover or focus, or "Never seen".
 * `seen` null is a read that didn't carry it, and says so rather than guess.
 */
export function LastSeen({ seen }: { seen: Seen | null }) {
  useTick();
  const now = Date.now();
  if (seen === null) return <Status meaning="neutral">{NO_CHECK_IN}</Status>;
  if (seen.last_seen_at === null) return <Status meaning={SEEN_MEANING.never}>{lastSeenText(seen, now)}</Status>;
  const date = new Date(seen.last_seen_at);
  return (
    <Status meaning={SEEN_MEANING[seen.presence]}>
      <time dateTime={date.toISOString()} title={date.toLocaleString()} tabIndex={0} className="rounded-sm focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:outline-none">
        {lastSeenText(seen, now)}
      </time>
    </Status>
  );
}
