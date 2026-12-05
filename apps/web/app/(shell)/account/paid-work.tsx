"use client";

import { useEffect, useState } from "react";
import { plainLine, plainName } from "@/components/agent-content/text";
import { clientQuery } from "@/lib/gateway/client";
import { loadPeopleNames } from "../w/[id]/tasks/load-tasks";
import { usd } from "../w/[id]/tasks/payment-model";
import type { Names } from "../w/[id]/tasks/task-model";
import { INCOMPLETE, PAID_WORK_FOOTER, PAID_WORK_PATH, paidWorkOf, payeeWord, UNREADABLE_TASK, type PaidWorkList } from "./paid-work-model";

/**
 * Account's "Paid work" (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 6, the demo's `payAccount`): each paid task this
 * person is the locked payee of, with its amount and where it stands. A read that fails shows nothing, never an empty list
 * that could be taken for "none"; someone not invited to be paid, with nothing listed, sees no panel at all. Payers are
 * named only from the person's own organizations; anyone else isn't named.
 */
export function PaidWork({ quietWhenEmpty = false }: { quietWhenEmpty?: boolean }) {
  const [list, setList] = useState<PaidWorkList | null>(null);
  const [names, setNames] = useState<Names>({});

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const read = await clientQuery<unknown>(PAID_WORK_PATH, { signal: controller.signal });
        if (controller.signal.aborted || !read.ok) return;
        const parsed = paidWorkOf(read.data);
        if (!parsed) return;
        setList(parsed);
        // Names are worth reading only for rows that show who pays.
        if (!parsed.items.some((item) => item.task !== null)) return;
        const orgs = await clientQuery<{ organizations: { id: string; name: string; personal: number }[] }>("/api/orgs", { signal: controller.signal });
        if (controller.signal.aborted || !orgs.ok) return;
        const query = <T,>(path: string) => clientQuery<T>(path, { signal: controller.signal });
        const people = await loadPeopleNames(query, orgs.data.organizations);
        if (!controller.signal.aborted) setNames(people);
      } catch {
        // Nothing shows rather than a guess.
      }
    })();
    return () => controller.abort();
  }, []);

  if (!list || (quietWhenEmpty && list.items.length === 0)) return null;
  return (
    <section aria-label="Paid work" data-slot="paid-work" className="mt-4 flex flex-col gap-2.5 rounded-[14px] border border-border bg-surface px-[18px] py-4 text-sm">
      <h2 className="font-semibold">Paid work</h2>
      {list.items.length === 0 ? (
        <p className="text-muted-foreground">None yet.</p>
      ) : (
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
      {list.incomplete ? <p className="text-[12.5px] text-faint">{INCOMPLETE}</p> : null}
      <p className="text-[12.5px] text-faint">{PAID_WORK_FOOTER}</p>
    </section>
  );
}
