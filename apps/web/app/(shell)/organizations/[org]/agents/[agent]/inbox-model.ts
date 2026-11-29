import type { InboxEvent } from "../../../../agents/model";

/** One page of the agent's inbox, newest first, then this many older at a time. */
export const INBOX_PAGE = 20;

/**
 * Oversight only reads: newest first, by the `before` cursor the API gave, and never `ack`, which would move the agent's
 * cursor. The gateway and the API refuse `ack` on this route too.
 */
export const inboxPath = (agent: string, before: number | null) => `/api/v1/agents/${encodeURIComponent(agent)}/inbox?${before === null ? "order=newest" : `before=${before}`}&limit=${INBOX_PAGE}`;

export type InboxTab = "all" | "waiting" | "handled";

/** Waiting is what the agent hasn't acknowledged yet, past its cursor; Handled is at or before it. Both are the server's numbers. */
export const isWaiting = (event: Pick<InboxEvent, "seq">, ackedSeq: number) => event.seq > ackedSeq;

export function onTab(events: InboxEvent[], ackedSeq: number, tab: InboxTab) {
  if (tab === "all") return events;
  return events.filter((event) => isWaiting(event, ackedSeq) === (tab === "waiting"));
}

const FORMAT = new Intl.DateTimeFormat("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" });

/** The same text on the server and in the browser, so the table doesn't change as it hydrates. */
export const whenText = (at: number) => `${FORMAT.format(new Date(at))} UTC`;

export const AGENT_ID = /^agt_[\w-]{1,128}$/;
export const ORG_ID = /^org_[\w-]{1,128}$/;
