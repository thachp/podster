"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "cn";

/**
 * Initials for a person (round) or an agent (square and mono), so agents are visibly not people. `name` is the accessible
 * name; pass `decorative` when the name is already written beside it.
 */
export function Avatar({ name, initials, agent = false, size = "default", decorative = false }: { name: string; initials: string; agent?: boolean; size?: "sm" | "default" | "lg"; decorative?: boolean }) {
  return (
    <span
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : agent ? `${name} (agent)` : name}
      aria-hidden={decorative || undefined}
      data-slot="avatar"
      data-agent={agent}
      className={cn(
        "grid flex-none place-items-center bg-sunk font-semibold text-muted-foreground",
        agent ? "rounded-lg font-mono" : "rounded-full",
        size === "sm" ? "size-5 text-[9px]" : size === "lg" ? "size-[38px] text-xs" : cn("size-7", agent ? "text-[10.5px]" : "text-[11px]"),
      )}
    >
      {initials.slice(0, 3)}
    </span>
  );
}

/** A keyboard key, in the palette, the shortcuts list and hints. */
export function Kbd({ children }: { children: React.ReactNode }) {
  return <kbd className="inline-block min-w-[22px] rounded-[6px] border border-b-2 border-border bg-surface px-1.5 py-px text-center font-mono text-xs text-foreground">{children}</kbd>;
}

/**
 * A command to copy, such as a pairing command: mono text in a well and a Copy button whose result is announced. The
 * command is shown as text, never run or linked.
 */
export function CommandLine({ command, label }: { command: string; label: string }) {
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied("idle"), 2000);
  };
  return (
    <div data-slot="command-line" className="flex items-center gap-2.5 rounded-md border border-border bg-sunk px-3 py-2.5 font-mono text-[13px]">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap">{command}</code>
      <button type="button" onClick={() => void copy()} aria-label={`Copy ${label}`} className="h-[26px] flex-none rounded-[6px] border border-control bg-surface px-2.5 font-sans text-xs text-foreground outline-none hover:border-faint focus-visible:ring-[3px] focus-visible:ring-ring/50">
        Copy
      </button>
      <span role="status" className="sr-only">
        {copied === "copied" ? "Copied" : copied === "failed" ? "Couldn't copy. Select the text and copy it yourself." : ""}
      </span>
    </div>
  );
}

/**
 * A polite status, ink on the page, at the bottom centre. The live region is always mounted, so the message is announced
 * when it arrives; it clears itself after `ms`.
 */
export function Toast({ message, onDone, ms = 4000 }: { message: string | null; onDone?: () => void; ms?: number }) {
  useEffect(() => {
    if (message === null) return;
    const timer = setTimeout(() => onDone?.(), ms);
    return () => clearTimeout(timer);
  }, [message, ms, onDone]);
  return (
    <div role="status" aria-live="polite" data-slot="toast" className="pointer-events-none fixed bottom-6 left-1/2 z-40 w-max max-w-[calc(100%-32px)] -translate-x-1/2">
      {message !== null ? <p className="rounded-[10px] bg-primary px-4 py-2.5 font-medium text-primary-foreground shadow-raised">{message}</p> : null}
    </div>
  );
}

/**
 * Podster's mark, from the demo: an ink square with an orange dot. It's the brand, decorative beside the word "Podster",
 * and the one orange that doesn't mean "needs you".
 */
export function BrandMark() {
  return (
    <span aria-hidden data-slot="brand-mark" className="grid size-[22px] flex-none place-items-center rounded-[6px] bg-primary">
      <span className="size-2 rounded-full bg-need" />
    </span>
  );
}
