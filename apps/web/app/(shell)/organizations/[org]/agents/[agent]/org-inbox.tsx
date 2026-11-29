"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/design-system/button";
import { Notice, Panel } from "@/components/design-system/layout";
import { UnderlineTabs } from "@/components/design-system/controls";
import { Status } from "@/components/design-system/status";
import { clientQuery } from "@/lib/gateway/client";
import { activityLabel } from "../../../../agents/inbox-oversight";
import type { InboxEvent, InboxPage } from "../../../../agents/model";
import { inboxPath, isWaiting, onTab, whenText, type InboxTab } from "./inbox-model";

const TABS: { value: InboxTab; label: string }[] = [
  { value: "all", label: "All" },
  { value: "waiting", label: "Waiting" },
  { value: "handled", label: "Handled" },
];

const CELL = "border-b border-border px-3 py-2.5 text-left align-top";
const ID = "font-mono text-[12.5px] break-all";

/**
 * Everything this agent receives, as the server returns it: IDs, the event's type and time, and who acted, never a message
 * (decision 31). Tabs narrow what's loaded by the agent's own cursor. Looking never acknowledges anything.
 */
export function OrgInbox({ agent, page }: { agent: string; page: InboxPage }) {
  const [tab, setTab] = useState<InboxTab>("all");
  const [older, setOlder] = useState<InboxEvent[]>([]);
  const [nextBefore, setNextBefore] = useState<number | null>(page.next_before ?? null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // A refresh brings a new first page; older pages read under the last one would leave a gap, so they start over.
  const [shownPage, setShownPage] = useState(page);
  const currentPage = useRef(page);
  useLayoutEffect(() => {
    currentPage.current = page;
  }, [page]);
  if (shownPage !== page) {
    setShownPage(page);
    setOlder([]);
    setNextBefore(page.next_before ?? null);
    setLoading(false);
    setFailed(false);
  }
  const seen = new Set<number>();
  // Pages can overlap when new events arrive between reads, so each event shows once.
  const events = [...page.events, ...older].filter((event) => !seen.has(event.seq) && (seen.add(event.seq), true));
  const shown = onTab(events, page.acked_seq, tab);

  async function loadOlder() {
    if (nextBefore === null) return;
    const from = page;
    setLoading(true);
    setFailed(false);
    const result = await clientQuery<InboxPage>(inboxPath(agent, nextBefore)).catch(() => null);
    if (currentPage.current !== from) return;
    setLoading(false);
    if (!result?.ok) return setFailed(true);
    setOlder((previous) => [...previous, ...result.data.events]);
    setNextBefore(result.data.next_before ?? null);
  }

  return (
    <section aria-labelledby="org-inbox" className="flex flex-col gap-3">
      <h2 id="org-inbox" className="text-[13px] font-semibold">
        Inbox <span className="font-normal text-faint">· {page.unread === 1 ? "1 waiting" : `${page.unread} waiting`}</span>
      </h2>
      {page.dropped > 0 ? (
        <Notice tone="warning" role="alert">
          {page.dropped === 1 ? "1 waiting item was" : `${page.dropped} waiting items were`} dropped before this agent read {page.dropped === 1 ? "it" : "them"}.
        </Notice>
      ) : null}
      <UnderlineTabs label="Inbox" items={TABS} value={tab} onChange={setTab}>
        <Panel className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-sm">
            <caption className="sr-only">{`${TABS.find((item) => item.value === tab)?.label ?? ""} items in this agent's inbox, newest first`}</caption>
            <thead className="text-[12.5px] text-muted-foreground">
              <tr>
                {["When", "What", "Workroom", "Task", "Item", "By", "State"].map((head) => (
                  <th key={head} scope="col" className={`${CELL} font-medium`}>
                    {head}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((event) => (
                <tr key={event.seq} className="last:[&>td]:border-b-0">
                  <td className={`${CELL} whitespace-nowrap text-muted-foreground`}>
                    <time dateTime={new Date(event.created_at).toISOString()}>{whenText(event.created_at)}</time>
                  </td>
                  <td className={CELL}>{activityLabel(event.type)}</td>
                  <td className={`${CELL} ${ID}`}>{event.workspace_id}</td>
                  <td className={`${CELL} ${ID}`}>{event.task_id ?? <span aria-label="No task">—</span>}</td>
                  <td className={`${CELL} ${ID} text-muted-foreground`}>{event.event_id}</td>
                  <td className={`${CELL} ${ID} text-muted-foreground`}>{event.actor_id}</td>
                  <td className={CELL}>{isWaiting(event, page.acked_seq) ? <Status meaning="building">Waiting</Status> : <Status meaning="done">Handled</Status>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {shown.length === 0 ? <p className="px-4 py-6 text-center text-muted-foreground">{events.length === 0 ? "Nothing in this agent's inbox yet." : "Nothing here among the items loaded."}</p> : null}
        </Panel>
      </UnderlineTabs>
      {failed ? (
        <p role="alert" className="text-sm">
          Couldn&apos;t load older items.
        </p>
      ) : null}
      {nextBefore !== null ? (
        <span>
          <Button kind="plain" size="sm" disabled={loading} aria-busy={loading} onClick={() => void loadOlder()}>
            {loading ? "Loading older items…" : "Load older items"}
          </Button>
        </span>
      ) : events.length > 0 ? (
        <p className="text-sm text-faint">No older items.</p>
      ) : null}
    </section>
  );
}
