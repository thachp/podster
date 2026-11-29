"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ShowFilter, ViewSwitch, type View } from "@/components/design-system/controls";
import { HISTORY_SHOW, historyShowOf, type HistoryView } from "./model";

const ICON = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;

const VIEWS: View<HistoryView>[] = [
  {
    value: "list",
    label: "What happened",
    icon: (
      <svg {...ICON}>
        <path d="M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01" />
      </svg>
    ),
  },
  {
    value: "map",
    label: "Who works with whom",
    icon: (
      <svg {...ICON}>
        <circle cx="6" cy="6" r="2.5" />
        <circle cx="18" cy="8" r="2.5" />
        <circle cx="9" cy="18" r="2.5" />
        <path d="M8.3 7 15.6 7.6M7 8.4l1.4 7.2M16.4 10 10.8 16.2" />
      </svg>
    ),
  },
];

/**
 * History's page controls: "Show" narrows the feed, and the view switch picks a layout. "Show" only filters what's loaded,
 * so it moves the URL without a server render, which would spend reads. The other layout needs other reads, so it renders.
 */
export function HistoryControls({ view }: { view: HistoryView }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams();
  const show = historyShowOf(search.get("show"));
  const showHref = (value: string) => {
    const next = new URLSearchParams(search.toString());
    if (value === "all") next.delete("show");
    else next.set("show", value);
    return next.size > 0 ? `${pathname}?${next}` : pathname;
  };
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      {view === "list" ? <ShowFilter items={HISTORY_SHOW} value={show} onChange={(value) => window.history.pushState(null, "", showHref(value))} /> : null}
      <ViewSwitch label="History view" items={VIEWS} value={view} onChange={(next) => router.push(next === "map" ? `${pathname}?view=map` : pathname)} />
    </div>
  );
}

/** Keeps "Show" when the Participant and Task form is sent, since a form sends only its own fields. */
export function ShowField() {
  const show = historyShowOf(useSearchParams().get("show"));
  return show === "all" ? null : <input type="hidden" name="show" value={show} />;
}
