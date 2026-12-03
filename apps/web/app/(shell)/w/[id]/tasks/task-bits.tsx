"use client";

import { useEffect, useState } from "react";
import { cn } from "cn";
import { Status } from "@/components/design-system/status";
import { Badge } from "@/components/ui/badge";
import { chosenNameLabel } from "@/components/agent-content/text";
import { isChosenName, kindOf, TASK_STATUS, type TaskStatus } from "./task-model";

/** A dot and a word, by what the state means. Awaiting review is neutral here: "needs you" is the server's answer, not a state. */
export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  const known = TASK_STATUS[status];
  return <Status meaning={known?.meaning ?? "neutral"}>{known?.label ?? "Unknown state"}</Status>;
}

/** A no-code task's mark (2026-12-03): its work is notes or a design, never merged or released. Display only. */
export function NoCodeBadge() {
  return (
    <Badge variant="outline" title="Notes or design only: submitted without a commit, never merged or released">
      No code
    </Badge>
  );
}

/** The same dot-and-word rule as the status, meaning done. */
export function ApprovedMark() {
  return <Status meaning="done">Approved</Status>;
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

export function relativeTime(at: number, now: number) {
  const elapsed = now - at;
  for (const [unit, size] of UNITS) {
    if (Math.abs(elapsed) >= size) return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-Math.round(elapsed / size), unit);
  }
  return "just now";
}

/** Relative text, with the absolute time on hover and focus. The clock differs between server and browser, so it fills in after hydration. */
export function Timestamp({ at }: { at: number }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => setNow(Date.now()), []);
  const iso = new Date(at).toISOString();
  return (
    <time dateTime={iso} title={iso} tabIndex={0} className="rounded-sm whitespace-nowrap text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
      {now === null ? iso.slice(0, 10) : relativeTime(at, now)}
    </time>
  );
}

/** A principal's name or ID in running text. Long IDs truncate, with the full ID on hover. */
export function PrincipalName({ id, label, me }: { id: string; label: string; me: string }) {
  return (
    <span className="flex max-w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="max-w-full truncate" title={id}>
        {label}
      </span>
      {isChosenName(id, label, me) ? <Badge variant="outline">{chosenNameLabel(kindOf(id))}</Badge> : null}
    </span>
  );
}

export const FIELD_CLASS =
  "w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-2 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50 md:text-sm dark:bg-input/30";

/**
 * A planning note, and never a state: the task keeps its own, and nothing holds back a command. A task that finished since
 * the plan was read has nothing left to wait for. Titles in the words are whatever their authors wrote, and React keeps them text.
 */
export function BlockedLine({ status, words }: { status: string; words?: string }) {
  if (!words || status === "completed" || status === "canceled") return null;
  return <p className="text-xs break-words text-foreground">{words}</p>;
}
