"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/design-system/button";
import { cn } from "cn";

/**
 * One of General's rows, as the demo's `kvlist` has them (issue 739): the label on the left, its value on the right, on one
 * line where it fits. A row whose value can be changed puts its control behind one button, `action`, which opens the control
 * beneath the row at full width; a row whose `id` is the page's hash opens with it, so a link from Brief lands on the control.
 * `note` is shown beneath the row at all times, for a warning that shouldn't hide behind a button, or an answer that has to outlive the control that asked. The row is a region named by its label. What the control may do is the server's to decide, as it was before.
 */
export function CompactRow({ id, label, description, children, action, note }: { id?: string; label: string; description?: React.ReactNode; children?: React.ReactNode; action?: { label: string; content: React.ReactNode }; note?: React.ReactNode }) {
  const made = useId();
  const base = id ?? made;
  const [open, setOpen] = useState(false);
  const opens = action !== undefined;

  // On arriving with the row's hash, and when the hash changes to it on this page, as a link to it from General itself does.
  useEffect(() => {
    if (!opens || !id) return;
    const follow = () => {
      if (window.location.hash === `#${id}`) setOpen(true);
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [opens, id]);

  // A row reached by its hash stops right at the foot of the 52 px top bar, so the row above it is wholly under the bar. Any
  // gap leaves a strip of that row showing, and whichever link or button lies in the strip is partly covered, too small to
  // hit (axe target-size, PR 947: a 28 px gap cut Ownership's neighbour's link, an 8 px one Who can see it's neighbour's
  // button). The row's own 11 px top padding keeps its label clear of the bar.
  return (
    <section id={id} aria-labelledby={`${base}-label`} aria-describedby={description ? `${base}-description` : undefined} data-slot="compact-row" className="scroll-mt-[52px] border-t border-border py-[11px] first:border-t-0">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1.5">
        <div className="flex min-w-0 flex-col gap-0.5 min-[560px]:max-w-[55%]">
          <h2 id={`${base}-label`} className="text-sm leading-6 text-muted-foreground">
            {label}
          </h2>
          {description ? (
            <p id={`${base}-description`} className="text-[12.5px] leading-normal text-faint">
              {description}
            </p>
          ) : null}
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 text-sm leading-6 break-words min-[560px]:justify-end min-[560px]:text-right">
          {children}
          {action ? (
            <Button type="button" kind="ghost" size="sm" className="-my-1 max-md:h-11" aria-expanded={open} aria-controls={`${base}-panel`} onClick={() => setOpen(!open)}>
              {action.label}
              <ChevronDown aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-180")} />
            </Button>
          ) : null}
        </div>
      </div>
      {/* An empty child, such as a status region waiting for an answer, takes no room. */}
      {note ? <div className="[&>*:not(:empty)]:mt-3">{note}</div> : null}
      {action && open ? (
        <div id={`${base}-panel`} className="mt-3 rounded-lg border border-border p-4">
          {action.content}
        </div>
      ) : null}
    </section>
  );
}
