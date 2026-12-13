"use client";

import { useEffect, useRef, useState } from "react";
import { plainLine, plainName } from "@/components/agent-content/text";
import { Button } from "@/components/ui/button";
import { clientQuery } from "@/lib/gateway/client";
import { loadPeopleNames } from "../w/[id]/tasks/load-tasks";
import { usd } from "../w/[id]/tasks/payment-model";
import type { Names } from "../w/[id]/tasks/task-model";
import { INCOMPLETE, PAID_WORK_FOOTER, PAID_WORK_PATH, paidWorkOf, paidWorkPage, payeeWord, UNREADABLE_TASK, withPage, type PaidWorkList } from "./paid-work-model";

/** Who the person's organizations hold, to name a payer by: worth reading only for rows that show who pays. */
async function payerNames(signal?: AbortSignal): Promise<Names | null> {
  const orgs = await clientQuery<{ organizations: { id: string; name: string; personal: number }[] }>("/api/orgs", { signal });
  if (signal?.aborted || !orgs.ok) return null;
  const query = <T,>(path: string) => clientQuery<T>(path, { signal });
  return loadPeopleNames(query, orgs.data.organizations);
}

/** Whether a list has a row that names who pays, so names are worth reading. */
const namesPayer = (shown: PaidWorkList) => shown.items.some((item) => item.task !== null);

/**
 * Account's "Paid work" (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 6, the demo's `payAccount`): each paid task this
 * person is the locked payee of, with its amount and where it stands. A read that fails shows nothing, never an empty list
 * that could be taken for "none"; someone not invited to be paid, with nothing listed, sees no panel at all. Payers are
 * named only from the person's own organizations; anyone else isn't named.
 */
export function PaidWork({ quietWhenEmpty = false }: { quietWhenEmpty?: boolean }) {
  const [list, setList] = useState<PaidWorkList | null>(null);
  const [names, setNames] = useState<Names>({});
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const namesAsked = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const read = await clientQuery<unknown>(PAID_WORK_PATH, { signal: controller.signal });
        if (controller.signal.aborted || !read.ok) return;
        const parsed = paidWorkOf(read.data);
        if (!parsed) return;
        setList(parsed);
        if (!namesPayer(parsed)) return;
        namesAsked.current = true;
        const people = await payerNames(controller.signal);
        if (people && !controller.signal.aborted) setNames(people);
      } catch {
        // Nothing shows rather than a guess.
      }
    })();
    return () => controller.abort();
  }, []);

  // The page of older entries: a failed read says so and keeps what's shown.
  async function loadMore() {
    if (!list?.nextBefore) return;
    setLoading(true);
    setFailed(false);
    try {
      const read = await clientQuery<unknown>(paidWorkPage(list.nextBefore));
      const page = read.ok ? paidWorkOf(read.data) : null;
      if (!page) return setFailed(true);
      const shown = withPage(list, page);
      setList(shown);
      if (!namesAsked.current && namesPayer(shown)) {
        namesAsked.current = true;
        const people = await payerNames();
        if (people) setNames(people);
      }
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  // A page whose entries rooms all left out can still lead on to older ones: it isn't "none".
  const empty = list !== null && list.items.length === 0 && list.nextBefore === null;
  if (!list || (quietWhenEmpty && empty)) return null;
  return (
    <section aria-label="Paid work" data-slot="paid-work" className="mt-4 flex flex-col gap-2.5 rounded-[14px] border border-border bg-surface px-[18px] py-4 text-sm">
      <h2 className="font-semibold">Paid work</h2>
      {empty ? (
        <p className="text-muted-foreground">None yet.</p>
      ) : list.items.length === 0 ? null : (
        <ul aria-label="Paid tasks you're paid for" className="flex flex-col divide-y divide-border">
          {list.items.map((item) => {
            const payer = item.payer_id && names[item.payer_id] ? plainName(names[item.payer_id]) : null;
            const title = item.task ? `#${item.task.key ?? item.task_id} ${plainLine(item.task.title) || "Untitled task"}` : UNREADABLE_TASK;
            return (
              <li key={item.payment_id} className="flex items-start gap-4 py-2">
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="break-words text-foreground">{title}</span>
                  {item.task ? (
                    <small className="text-xs text-faint">
                      {plainName(item.task.workspace_name)}
                      {payer ? ` · ${payer} pays` : null}
                    </small>
                  ) : null}
                </span>
                <span className="text-right">
                  <span className="font-mono">{usd(item.amount_minor)}</span>
                  <br />
                  <small className="text-xs text-faint">{payeeWord(item, payer)}</small>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {failed ? (
        <p role="alert" className="text-[12.5px]">
          Couldn't load more.
        </p>
      ) : null}
      {list.nextBefore !== null ? (
        <Button variant="outline" size="sm" className="self-start" disabled={loading} onClick={() => void loadMore()}>
          Load more
        </Button>
      ) : null}
      {list.incomplete ? <p className="text-[12.5px] text-faint">{INCOMPLETE}</p> : null}
      <p className="text-[12.5px] text-faint">{PAID_WORK_FOOTER}</p>
    </section>
  );
}
