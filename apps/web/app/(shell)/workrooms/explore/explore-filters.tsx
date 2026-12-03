"use client";

import { ChevronDown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/design-system/button";
import { useEarlyInput } from "@/hooks/use-early-input";
import { exploreHref, filterCount, MAX_TAG_FILTERS, NO_FILTERS, sameFilters, tagChoices, type ExploreFilters } from "./model";
import { ROOM_PARAM } from "./room-preview-sheet";

/**
 * Explore's results with their filters beside them (issue 787): on the right on a wide screen, behind one Filters control on a
 * narrow one. Each choice applies at once, so there's no Show button; it changes only the address, and the page reads the
 * public listing again for it, so what can be found is the same as before. The filters come first in the page's order, so a
 * keyboard reaches them before a long list. Until the page answers for the new filters, the results say they're updating.
 * Choices made close together, such as ticking several tags, make one read, `APPLY_AFTER_MS` after the last.
 *
 * Tags (issue 838) are those owners gave their workrooms in the Brief. The ones offered are the page's suggestions, which the
 * API draws only from public, listed workrooms, and any already chosen, so each can be cleared. A room must have every tag
 * chosen.
 */
/** How long a choice waits for the next before the page reads for it. */
export const APPLY_AFTER_MS = 300;

export function ExploreBrowse({ applied, suggested = [], children }: { applied: ExploreFilters; suggested?: string[]; children: React.ReactNode }) {
  const router = useRouter();
  const panel = useId();
  const [chosen, setChosen] = useState(applied);
  const [open, setOpen] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  // A choice made before the page hydrates is handed to React, so it's shown, held and applied like any other.
  const early = useEarlyInput();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Before the script runs, the panel shows at every width and no toggle is drawn, so the form works without it.
  const [scripted, setScripted] = useState(false);
  useEffect(() => setScripted(true), []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  // The address is what the page read: Back, a link or a reset all land here as new filters.
  useEffect(() => {
    setChosen((current) => (sameFilters(current, applied) ? current : applied));
  }, [applied]);

  const loading = !sameFilters(chosen, applied);
  const count = filterCount(chosen);
  const tags = tagChoices(chosen.tags, suggested);
  const toggleTag = (tag: string, on: boolean) =>
    apply((current) => {
      const rest = current.tags.filter((t) => t !== tag);
      return { ...current, tags: on ? [...rest, tag].slice(0, MAX_TAG_FILTERS) : rest };
    });

  // The choices as they stand, so changes made before a re-render, such as several ticks at once, build on each other.
  const latest = useRef(chosen);
  latest.current = chosen;
  const apply = (change: ExploreFilters | ((current: ExploreFilters) => ExploreFilters)) => {
    const next = typeof change === "function" ? change(latest.current) : change;
    latest.current = next;
    setChosen(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      // A room's preview opened during the pause stays open: only the filters change.
      const room = new URLSearchParams(window.location.search).get(ROOM_PARAM);
      const href = exploreHref(next);
      router.replace(room ? `${href}${href.includes("?") ? "&" : "?"}${new URLSearchParams({ [ROOM_PARAM]: room })}` : href, { scroll: false });
    }, APPLY_AFTER_MS);
  };

  return (
    <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_224px] md:items-start">
      <aside aria-label="Filters" className="md:sticky md:top-4 md:col-start-2 md:row-start-1">
        {scripted ? (
          <Button type="button" kind="plain" className="max-md:h-11 md:hidden" aria-expanded={open} aria-controls={panel} onClick={() => setOpen(!open)}>
            {count ? `Filters · ${count} on` : "Filters"}
            <ChevronDown aria-hidden className={cn("size-3.5 transition-transform", open && "rotate-180")} />
          </Button>
        ) : null}
        {/* A plain form, so filtering still works where the page's script doesn't run: there, Show sends it. */}
        <form
          id={panel}
          ref={early}
          method="get"
          action="/workrooms/explore"
          onSubmit={(event) => event.preventDefault()}
          className={cn("space-y-4 rounded-lg border border-border p-4 text-sm", !scripted ? "block" : open ? "mt-2 block" : "hidden", "md:mt-0 md:block")}
        >
          <fieldset className="space-y-1.5">
            <legend className="mb-1.5 text-muted-foreground">Tags</legend>
            {tags.length ? (
              <div className="max-h-72 space-y-1.5 overflow-y-auto">
                {tags.map((tag, i) => (
                  <Choice key={tag} ref={i === 0 ? first : undefined} name="tag" value={tag} checked={chosen.tags.includes(tag)} onChange={(on) => toggleTag(tag, on)}>
                    <span className="min-w-0 break-words">{tag}</span>
                  </Choice>
                ))}
              </div>
            ) : (
              <p className="text-faint">No tags on public workrooms yet.</p>
            )}
            {chosen.tags.length ? (
              <Button type="button" kind="ghost" size="sm" className="max-md:h-11" onClick={() => {
                  apply((current) => ({ ...current, tags: [] }));
                  // The button goes once no tag is chosen, so focus goes to the first tag rather than to the page.
                  first.current?.focus();
                }}>
                Clear tags
              </Button>
            ) : null}
          </fieldset>
          <fieldset className="space-y-1.5">
            <legend className="mb-1.5 text-muted-foreground">Roles</legend>
            <Choice ref={tags.length ? undefined : first} name="open" value="true" checked={chosen.open} onChange={(on) => apply((current) => ({ ...current, open: on }))}>
              Has an open role
            </Choice>
          </fieldset>
          <Button
            type="button"
            kind="ghost"
            size="sm"
            className="max-md:h-11"
            disabled={count === 0}
            onClick={() => {
              apply(NO_FILTERS);
              // The button is disabled once nothing is on, so focus goes to the first choice rather than to the page.
              first.current?.focus();
            }}
          >
            Reset filters
          </Button>
          <noscript>
            <button type="submit" className="underline">
              Show
            </button>
          </noscript>
        </form>
      </aside>
      <div className="min-w-0 space-y-5 md:col-start-1 md:row-start-1" aria-busy={loading}>
        <p role="status" className={cn("text-sm text-faint", !loading && "sr-only")}>
          {loading ? "Updating workrooms…" : ""}
        </p>
        <div className={cn("space-y-5 transition-opacity", loading && "opacity-60")}>{children}</div>
      </div>
    </div>
  );
}

function Choice({ ref, name, value, checked, onChange, children }: { ref?: React.Ref<HTMLInputElement>; name: string; value: string; checked: boolean; onChange: (on: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex min-h-8 items-center gap-2 max-md:min-h-11">
      <input ref={ref} type="checkbox" name={name} value={value} checked={checked} onChange={(event) => onChange(event.target.checked)} className="size-4 shrink-0" />
      {children}
    </label>
  );
}
