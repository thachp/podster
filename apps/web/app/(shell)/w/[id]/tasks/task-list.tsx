"use client";

import { memo, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { cn } from "cn";
import { plainName } from "@/components/agent-content/text";
import { Status } from "@/components/design-system/status";
import { SheetLink } from "@/components/sheet/target-sheet";
import { BlockedLine, NoCodeBadge, PrincipalName, TaskStatusBadge } from "./task-bits";
import { keyOf, nameOf, type Names, type TaskSummary } from "./task-model";
import { countText, reviewsForMe, sortTasks, stageOf, type ListSort } from "./task-views";
import { groupByCycle, type Cycle } from "./cycles-model";

const SORTS: { value: ListSort; label: string }[] = [
  { value: "newest", label: "Task" },
  { value: "stage", label: "Stage" },
  { value: "assignee", label: "Assignee" },
];

/**
 * One table, sortable by its column headers. The API gives tasks no creation or update time, so rows can't show the age the
 * demo does, and Task sorts by the order the reads give, which is newest first. It scrolls inside its own region, so the page
 * never scrolls sideways. The row whose task is open in the Sheet carries Gantt's left line and `aria-current` (issue 890); the
 * URL's `task` says which, as it does for Board and Gantt, so the line moves with the selection and goes when the Sheet closes.
 */
export function TaskList({ blocked = {}, tasks, partial, me, names, cycles = null }: { blocked?: Record<string, string>; tasks: TaskSummary[]; partial: boolean; me: string; names: Names; /** Under the Cycle filter's All, rows group by cycle, sorted within each. */ cycles?: Cycle[] | null }) {
  const [sort, setSort] = useState<ListSort>("stage");
  const selected = useSearchParams().get("task");
  const rows = useMemo(() => sortTasks(tasks, sort, (id) => nameOf(id, me, names)), [tasks, sort, me, names]);
  const groups = useMemo(() => (cycles ? groupByCycle(rows, cycles) : null), [rows, cycles]);
  if (tasks.length === 0) return null;
  const label = SORTS.find((item) => item.value === sort)!.label;
  return (
    <div role="region" aria-label="Task table" tabIndex={0} className="overflow-x-auto rounded-[14px] border border-border bg-surface outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <table className="w-full min-w-[40rem] border-collapse text-left text-sm">
        <caption className="sr-only">
          {countText(tasks.length, partial)} {tasks.length === 1 ? "task" : "tasks"}, {groups ? "grouped by cycle and " : ""}sorted by {label.toLowerCase()}
        </caption>
        <thead className="text-xs">
          <tr>
            {SORTS.map((item) => (
              <th key={item.value} scope="col" aria-sort={sort === item.value ? (item.value === "newest" ? "descending" : "ascending") : undefined} className="border-b border-border px-4 py-2.5 font-semibold">
                <button type="button" onClick={() => setSort(item.value)} className={cn("rounded-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50", sort === item.value ? "text-foreground" : "text-faint hover:text-foreground")}>
                  {item.label}
                  {sort === item.value ? <span aria-hidden> ↓</span> : null}
                </button>
              </th>
            ))}
            <th scope="col" className="border-b border-border px-4 py-2.5 font-semibold text-faint">
              Reviewer
            </th>
          </tr>
        </thead>
        {groups ? (
          groups.map((group) => (
            <tbody key={group.key || "no-cycle"}>
              <tr>
                {/* A cycle's name is whoever wrote it's words, shown as text. */}
                <th scope="rowgroup" colSpan={4} className="border-b border-border bg-sunk px-4 py-2 text-xs font-semibold break-words">
                  {group.label}
                  {group.range ? <span className="font-normal text-muted-foreground"> · {group.range}</span> : null}
                </th>
              </tr>
              {group.tasks.map((task) => (
                <TaskRow key={task.id} task={task} blocked={blocked[task.id]} selected={task.id === selected} me={me} names={names} />
              ))}
            </tbody>
          ))
        ) : (
          <tbody>
            {rows.map((task) => (
              <TaskRow key={task.id} task={task} blocked={blocked[task.id]} selected={task.id === selected} me={me} names={names} />
            ))}
          </tbody>
        )}
      </table>
    </div>
  );
}

/** A task's stage, and orange only for a review the server gave this viewer. */
function StageCell({ task, me }: { task: TaskSummary; me: string }) {
  if (reviewsForMe(task, me)) {
    return (
      <Status meaning="needs-you" needsYou>
        Your review
      </Status>
    );
  }
  // Being built holds two states, and someone else's review isn't yours, so those say the task's own state.
  const stage = stageOf(task.status);
  if (!stage || stage.key === "building" || stage.key === "review") return <TaskStatusBadge status={task.status} />;
  return <Status meaning={stage.meaning}>{stage.label}</Status>;
}

/** Memoized because a long list renders thousands of these, and most changes touch one. */
const TaskRow = memo(function TaskRow({ task, blocked, selected, me, names }: { task: TaskSummary; blocked?: string; selected: boolean; me: string; names: Names }) {
  const cell = "border-b border-border px-4 py-3 align-top";
  return (
    // As in Gantt, the open task's row is marked by a line, not a tint, so every badge in it keeps its contrast in both themes,
    // and the title link's own focus ring is untouched.
    <tr aria-current={selected ? "true" : undefined} className="[&:last-child>*]:border-b-0">
      <th scope="row" className={cn(cell, "max-w-0 min-w-56 font-normal", selected && "shadow-[inset_3px_0_0] shadow-build")}>
        {/* A title is whatever its author wrote, so it's plain text and wraps. */}
        <SheetLink param="task" target={task.id} className="block min-h-6 rounded-sm font-medium break-words text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
          {plainName(task.title)}
        </SheetLink>
        <p className="truncate font-mono text-xs text-faint" title={task.id}>
          {keyOf(task)}
        </p>
        {task.no_code ? <NoCodeBadge /> : null}
        {task.needs_attention ? <p className="text-xs text-foreground">Needs a new reviewer or requester</p> : null}
        <BlockedLine status={task.status} words={blocked} />
      </th>
      <td className={cell}>
        <StageCell task={task} me={me} />
      </td>
      <td className={cn(cell, "max-w-48 text-muted-foreground")}>{task.assignee ? <PrincipalName id={task.assignee} label={nameOf(task.assignee, me, names)} me={me} /> : "Nobody yet"}</td>
      <td className={cn(cell, "max-w-48 text-muted-foreground")}>
        <PrincipalName id={task.reviewer} label={nameOf(task.reviewer, me, names)} me={me} />
      </td>
    </tr>
  );
});
