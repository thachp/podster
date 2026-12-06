"use client";

import Link from "next/link";
import { useId, useRef } from "react";
import { cn } from "cn";

/**
 * The demo's three page controls, each with one job: a button group picks a value, a view switch shows the same content in
 * another layout, and underline tabs switch to genuinely different content. A "Show" filter narrows what's there.
 */

const SEGMENT = "rounded-[6px] border-0 bg-transparent text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-pressed:bg-sunk aria-pressed:text-foreground aria-pressed:ring-1 aria-pressed:ring-inset aria-pressed:ring-control";

export type Choice<V extends string> = { value: V; label: string };

/**
 * Picks one value, as toggle buttons with `aria-pressed`. Arrow keys aren't taken over: each button is its own tab stop. `touch`
 * is the default size with 44 px targets on narrow screens.
 */
export function ButtonGroup<V extends string>({ label, items, value, onChange, size = "default" }: { label: string; items: Choice<V>[]; value: V; onChange: (value: V) => void; size?: "default" | "lg" | "touch" }) {
  return (
    <div role="group" aria-label={label} data-slot="button-group" className="inline-flex rounded-md border border-border bg-surface p-0.5">
      {items.map((item) => (
        <button key={item.value} type="button" aria-pressed={item.value === value} onClick={() => item.value !== value && onChange(item.value)} className={cn(SEGMENT, "px-2.5 text-[12.5px] aria-pressed:font-semibold", size === "lg" ? "h-[30px]" : size === "touch" ? "h-11 sm:h-7" : "h-6")}>
          {item.label}
        </button>
      ))}
    </div>
  );
}

export type View<V extends string> = { value: V; label: string; icon: React.ReactNode };

/** The same content in another layout: icon buttons whose names are the layouts'. It sits beside the page's main button. */
export function ViewSwitch<V extends string>({ label = "Layout", items, value, onChange }: { label?: string; items: View<V>[]; value: V; onChange: (value: V) => void }) {
  return (
    <div role="group" aria-label={label} data-slot="view-switch" className="inline-flex gap-0.5 rounded-md border border-border bg-surface p-0.5">
      {items.map((item) => (
        <button key={item.value} type="button" aria-pressed={item.value === value} aria-label={item.label} title={item.label} onClick={() => item.value !== value && onChange(item.value)} className={cn(SEGMENT, "inline-grid size-[30px] place-items-center [&_svg]:size-4")}>
          <span aria-hidden>{item.icon}</span>
        </button>
      ))}
    </div>
  );
}

const TAB = "-mb-px h-9 border-0 border-b-2 border-transparent bg-transparent px-3 text-[13.5px] whitespace-nowrap text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50";
const TAB_ON = "border-primary font-semibold text-foreground";

export type Tab<V extends string> = { value: V; label: string; count?: number };

/**
 * Underline tabs with real roles: a tablist whose arrow keys, Home and End move between tabs, and one tabpanel. Only the
 * selected tab is a tab stop.
 */
export function UnderlineTabs<V extends string>({ label, items, value, onChange, children }: { label: string; items: Tab<V>[]; value: V; onChange: (value: V) => void; children: React.ReactNode }) {
  const id = useId();
  const refs = useRef(new Map<V, HTMLButtonElement>());
  const move = (event: React.KeyboardEvent, at: number) => {
    const to = event.key === "ArrowRight" ? at + 1 : event.key === "ArrowLeft" ? at - 1 : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
    if (to === null) return;
    event.preventDefault();
    const next = items[(to + items.length) % items.length];
    onChange(next.value);
    refs.current.get(next.value)?.focus();
  };
  return (
    <div className="flex min-w-0 flex-col gap-[22px]">
      <div role="tablist" aria-label={label} data-slot="underline-tabs" className="flex gap-1 overflow-x-auto border-b border-border">
        {items.map((item, i) => {
          const on = item.value === value;
          return (
            <button
              key={item.value}
              ref={(node) => void (node ? refs.current.set(item.value, node) : refs.current.delete(item.value))}
              type="button"
              role="tab"
              id={`${id}-tab-${item.value}`}
              aria-selected={on}
              aria-controls={`${id}-panel`}
              tabIndex={on ? 0 : -1}
              onClick={() => onChange(item.value)}
              onKeyDown={(event) => move(event, i)}
              className={cn(TAB, on && TAB_ON)}
            >
              {item.label}
              {item.count !== undefined ? <> <span className="text-faint">{item.count}</span></> : null}
            </button>
          );
        })}
      </div>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${value}`} tabIndex={0} className="flex min-w-0 flex-col gap-[22px] outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {children}
      </div>
    </div>
  );
}

export type TabLink = { href: string; label: string; current: boolean };

/** Underline tabs that are pages: links, the current one with `aria-current="page"`, inside a named navigation. */
export function UnderlineLinks({ label, items }: { label: string; items: TabLink[] }) {
  return (
    <nav aria-label={label} data-slot="underline-links" className="flex gap-1 overflow-x-auto border-b border-border">
      {items.map((item) => (
        <Link key={item.href} href={item.href} prefetch={false} aria-current={item.current ? "page" : undefined} className={cn(TAB, "inline-flex items-center no-underline", item.current && TAB_ON)}>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}

/** "Show ▾": a native select that narrows the same content. It goes at the end of an existing row, never on its own. */
export function ShowFilter<V extends string>({ label = "Show", items, value, onChange }: { label?: string; items: Choice<V>[]; value: V; onChange: (value: V) => void }) {
  return (
    <label data-slot="show-filter" className="inline-flex items-center gap-2 text-[13px] text-muted-foreground">
      {label}
      <select value={value} onChange={(event) => onChange(event.target.value as V)} className="h-8 rounded-md border border-control bg-surface px-2 text-[13px] text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {items.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}
