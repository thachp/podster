"use client";

import { memo } from "react";
import { cn } from "cn";
import { plainName } from "@/components/agent-content/text";
import { Avatar } from "@/components/design-system/bits";
import { BoardCard, BoardColumn } from "@/components/design-system/board";
import { Status } from "@/components/design-system/status";
import { SheetLink } from "@/components/sheet/target-sheet";
import { BlockedLine, NoCodeBadge, PrincipalName, TaskStatusBadge } from "./task-bits";
import { keyOf, kindOf, nameOf, type Names, type TaskSummary } from "./task-model";
import { countText, groupStages, reviewsForMe } from "./task-views";

/**
 * The same tasks as the list, in the demo's four stages, which are labels over the states the server reports (decision 263).
 * It only reads: nothing here can be dragged, and every lifecycle action stays in the task Sheet, where the server decides it.
 * Ordering Planned cards by drag waits on a rank field, a contract change of its own (decision 271), so Planned keeps the
 * order the reads give. Columns stack on a narrow screen, so the page never has to scroll sideways.
 */
export function TaskBoard({ blocked = {}, tasks, partial, showCanceled, selected, me, names }: { blocked?: Record<string, string>; tasks: TaskSummary[]; partial: boolean; showCanceled: boolean; selected: string | null; me: string; names: Names }) {
  const columns = groupStages(tasks, showCanceled);
  return (
    <div className="@container">
      <div className={cn("grid items-start gap-3.5 @xl:grid-cols-2", columns.length > 4 ? "@4xl:grid-cols-3 @6xl:grid-cols-5" : "@4xl:grid-cols-4")}>
        {columns.map((column) => (
          <BoardColumn key={column.key} label={column.label} count={countText(column.tasks.length, partial)} meaning={column.meaning} needsYou={column.tasks.some((task) => reviewsForMe(task, me))}>
            {column.tasks.length === 0 ? (
              <p className="px-1 text-sm text-faint">{partial ? "None loaded" : "No tasks"}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {column.tasks.map((task) => (
                  <TaskCard key={task.id} task={task} blocked={blocked[task.id]} selected={task.id === selected} me={me} names={names} />
                ))}
              </ul>
            )}
          </BoardColumn>
        ))}
      </div>
    </div>
  );
}

/**
 * The title is the card's one link, stretched across it, so the whole card opens the Sheet and a screen reader hears one
 * name. Truncated IDs and names sit above it, sized to their text, so their full value still shows on hover. They take no focus.
 */
const ABOVE_LINK = "relative z-10 w-fit max-w-full min-w-0";

/** Two letters for the avatar, from the name already made safe to show. It's decorative: the name is written beside it. */
const initialsOf = (label: string) =>
  label
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0] ?? "")
    .join("")
    .toUpperCase() || "?";

/**
 * The demo's `.paytag` (issue 846, slice P9b; PAID-TASKS-SCREENS.md section 3): "Funded" or "Paid · not funded", from the
 * list read's two flags, for everyone who sees the card. Never an amount. Nothing on an unpaid task or in a public room.
 */
export function PayTag({ payment }: { payment: { paid: boolean; funded: boolean } | undefined }) {
  if (!payment?.paid) return null;
  return (
    <span title="Paid task" data-slot="paytag" className="rounded-full border border-border px-[7px] py-px text-[11.5px] whitespace-nowrap text-muted-foreground">
      {payment.funded ? "Funded" : "Paid · not funded"}
    </span>
  );
}

const TaskCard = memo(function TaskCard({ task, blocked, selected, me, names }: { task: TaskSummary; blocked?: string; selected: boolean; me: string; names: Names }) {
  const mine = reviewsForMe(task, me);
  const assignee = task.assignee ? nameOf(task.assignee, me, names) : null;
  return (
    <BoardCard needsYou={mine} selected={selected}>
      <SheetLink param="task" target={task.id} className="block rounded-sm leading-snug font-medium break-words text-foreground outline-none after:absolute after:inset-0 after:rounded-[11px] focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {plainName(task.title)}
      </SheetLink>
      {task.no_code ? <NoCodeBadge /> : null}
      {/* Being built holds two states, so the card says which. */}
      {task.status === "offered" || task.status === "accepted" ? <TaskStatusBadge status={task.status} /> : null}
      {mine ? (
        <Status meaning="needs-you" needsYou>
          Waiting on your review
        </Status>
      ) : task.status === "submitted" ? (
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
          Reviewer
          <span className={cn(ABOVE_LINK, "text-foreground")}>
            <PrincipalName id={task.reviewer} label={nameOf(task.reviewer, me, names)} me={me} />
          </span>
        </p>
      ) : null}
      {task.needs_attention ? <p className="text-xs text-foreground">Needs a new reviewer or requester</p> : null}
      <BlockedLine status={task.status} words={blocked} />
      <div className="flex min-w-0 items-center gap-2 text-[12.5px] text-faint">
        {assignee && task.assignee ? <Avatar name={assignee} initials={initialsOf(assignee)} agent={kindOf(task.assignee) === "agent"} size="sm" decorative /> : null}
        <span className={ABOVE_LINK}>
          <span className="sr-only">Assignee </span>
          {assignee && task.assignee ? <PrincipalName id={task.assignee} label={assignee} me={me} /> : "Unassigned"}
        </span>
        <span className="flex-1" />
        {/* The plan read isn't summarized per task here, so a card can't know an estimate, and says so. */}
        <span className="whitespace-nowrap">Not estimated</span>
        <PayTag payment={task.payment} />
        <span className={cn(ABOVE_LINK, "max-w-24 truncate font-mono")} title={task.id}>
          {keyOf(task)}
        </span>
      </div>
    </BoardCard>
  );
});
