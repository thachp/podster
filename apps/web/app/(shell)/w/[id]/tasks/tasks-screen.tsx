"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEarlyInput } from "@/hooks/use-early-input";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type AnchorHTMLAttributes } from "react";
import { ReadFailure } from "@/components/shell/read-failure";
import { taskTargets, useJumpTargets } from "@/components/shell/jump-targets";
import { ShowFilter, ViewSwitch, type View } from "@/components/design-system/controls";
import { PageHeader } from "@/components/design-system/layout";
import { Button } from "@/components/ui/button";
import { CreatedNote, NewTask, type Created } from "./new-task";
import { TaskBoard } from "./task-board";
import { TaskGantt, useGanttPlan } from "./task-gantt";
import { TaskList } from "./task-list";
import { TaskLoadMore } from "./task-load-more";
import { planNote, type PlanSummary } from "./plan-summary";
import { useTaskPages } from "./task-pages";
import { TaskProgress } from "./task-progress";
import { canCreateTask, coordinatesPlan, isArchivedRoom, roleOf, summaryOf, type Names, type Room, type TaskSummary } from "./task-model";
import { TaskSheet } from "./task-sheet";
import { useNextNeedingYouKey } from "./task-review";
import { advanceFirstPage, applyReviewFilter, ARCHIVED_QUERY, BOARD_QUERY, countText, hrefWithChanges, inArchiveView, isLimitedViewer, mergeTasks, onBoard, readViewState, REVIEW_QUERY, SHOW_CHOICES, showChange, showValueOf, viewChange, type FirstPageHistory, type TaskView } from "./task-views";
import { Notice } from "@/components/design-system/layout";
import { CycleStrip } from "./cycle-strip";
import { cycleChange, cycleQuery, cyclesOn, filterChoices, filterValue, inSelection, narrows, readCycleFilter, selectionOf, shownCycleId, type CyclesRead } from "./cycles-model";

/**
 * Changing the view or a filter rearranges tasks the page already has, so it only moves the URL. Next and vinext both let
 * `useSearchParams` follow `history.pushState`. A router navigation would read the whole page again, and spend the person's
 * gateway rate limit, to show the same data.
 */
const moveUrl = (href: string) => window.history.pushState(null, "", href);

const NOTHING_BLOCKED: Record<string, string> = {};

/** The demo's icons, drawn here as React elements. `gantt` stays the URL's word, so old links still open the Timeline. */
const ICON = { width: 16, height: 16, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const VIEWS: View<TaskView>[] = [
  {
    value: "board",
    label: "Board",
    icon: (
      <svg {...ICON}>
        <rect x="3" y="4" width="5" height="16" rx="1.5" />
        <rect x="10" y="4" width="5" height="11" rx="1.5" />
        <rect x="17" y="4" width="4" height="7" rx="1.5" />
      </svg>
    ),
  },
  {
    value: "list",
    label: "List",
    icon: (
      <svg {...ICON}>
        <path d="M8 6h13M8 12h13M8 18h13" />
        <path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01" strokeWidth={3} />
      </svg>
    ),
  },
  {
    value: "gantt",
    label: "Timeline",
    icon: (
      <svg {...ICON} strokeWidth={2.4}>
        <path d="M3 6h9M7 12h10M12 18h9" />
      </svg>
    ),
  },
];

const DESCRIPTION: Record<TaskView, string> = {
  board: "Every task moves left to right. Only an orange column waits on you.",
  list: "Every task in one table. Choose a column to sort.",
  gantt: "Estimates and dependencies, and when the plan expects the rest to finish.",
};

/**
 * A task that changes state moves to another group, which makes its row a new element, and a read can land at any moment.
 * Focus on the old row would fall to the page. This puts it on the same task's new row, without scrolling. The focused row
 * has to be read while rendering, because by the time an effect runs it has already gone.
 */
function useFocusFollowsTask() {
  const focused = typeof document === "undefined" ? null : (document.activeElement?.getAttribute("data-sheet-launcher") ?? null);
  useLayoutEffect(() => {
    if (!focused || (document.activeElement && document.activeElement !== document.body)) return;
    document.querySelector<HTMLElement>(`[data-sheet-launcher="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  });
}

function useFirstPageHistory(firstPage: TaskSummary[], role: string | undefined) {
  const [seen, setSeen] = useState<FirstPageHistory>({ rows: firstPage, role, generation: 0, pushedOff: [] });
  if (seen.rows === firstPage && seen.role === role) return seen;
  const next = advanceFirstPage(seen, firstPage, role);
  setSeen(next);
  return next;
}

/** Every read makes new names, and the same names shouldn't render thousands of memoized rows again. */
function useSteadyNames(names: Names) {
  const steady = useRef(names);
  if (JSON.stringify(steady.current) !== JSON.stringify(names)) steady.current = names;
  return steady.current;
}

export type TasksRead = { room: Room; tasks: TaskSummary[]; cursor: string | null; me: string; names: Names; orgNames?: Names; /** Null if that read failed. */ plan?: PlanSummary | null; /** The room's cycles: off, on, or null if that read failed. */ cycles?: CyclesRead | null };

export type SheetOnly = Pick<TasksRead, "room" | "me" | "names" | "orgNames">;

/**
 * What a refresh that fell over keeps showing. `lost` is a failure that may mean access is gone: every task already loaded
 * goes, and only `sheetOnly`, the task a link names, can still open from its own read. A later outage keeps that Sheet
 * mounted, so a report half written in it isn't lost.
 */
export function KeptTasksScreen({ read, lost = false, sheetOnly = null }: { read: TasksRead | null; lost?: boolean; sheetOnly?: SheetOnly | null }) {
  const lastGood = useRef(read);
  const lastSheet = useRef<SheetOnly | null>(null);
  if (read) {
    lastGood.current = read;
    lastSheet.current = null;
  }
  if (lost) {
    lastGood.current = null;
    lastSheet.current = sheetOnly;
  }
  if (lastGood.current) return <TasksScreen {...lastGood.current} stale={read === null} />;
  return (
    <>
      <ReadFailure />
      {lastSheet.current ? <TaskSheetOnly {...lastSheet.current} /> : null}
    </>
  );
}

/**
 * The task a link asks for, when the room's task list can't be shown. A guest who is only a task's named tester reads that
 * task and nothing else (TESTING.md section 3), and their list may not have it. The Sheet makes its own read, which the
 * server authorizes, and anyone that read refuses gets the Sheet's not-found notice. It never adds the task to a list.
 */
function TaskSheetOnly({ room, me, names, orgNames }: SheetOnly) {
  return <TaskSheet me={me} names={names} orgNames={orgNames} room={room} resolve={(target) => ({ workspace: room.id, task: target })} />;
}

export function TasksScreen({ room, tasks: firstPage, cursor, me, names: readNames, orgNames, plan = null, cycles: cyclesRead = null, stale = false }: TasksRead & { stale?: boolean }) {
  const early = useEarlyInput<HTMLDivElement>();
  const pathname = usePathname();
  const search = useSearchParams();
  const router = useRouter();
  useFocusFollowsTask();
  const names = useSteadyNames(readNames);
  const state = readViewState(search);
  const hrefFor = (changes: Record<string, string | null>) => hrefWithChanges(pathname, new URLSearchParams(search.toString()), changes);

  const [created, setCreatedNote] = useState<Created | null>(null);
  const role = roleOf(room, me);
  const canCreate = canCreateTask(role) && !isArchivedRoom(room);
  // While the room's Planning switch is off, or the read failed, there's no cycle UI anywhere (CYCLES.md section 5).
  const cycles = cyclesOn(cyclesRead);
  const cycleFilter = readCycleFilter(search);
  const selection = selectionOf(cycleFilter, cycles);
  const cycleNarrowed = narrows(selection);

  const { generation, pushedOff } = useFirstPageHistory(firstPage, role);
  const roomPages = useTaskPages(room.id, BOARD_QUERY, cursor, generation, firstPage);
  // Only a room that fits on one page is read whole every time. Any other can have reviews this screen hasn't read, so the
  // filter asks the server, each time it's turned on and each time the page reads again.
  // The Cycle filter narrows on the server the same way, so its tasks past the loaded pages are found too.
  // The Board's read leaves archived tasks out (issue 833), so the Archived filter always asks the server for them.
  const paged = cursor !== null;
  const askServer = state.archived || ((state.reviewMine || cycleQuery(selection) !== "") && paged);
  const serverQuery = `${state.reviewMine ? REVIEW_QUERY : state.archived ? ARCHIVED_QUERY : BOARD_QUERY}${cycleQuery(selection)}`;
  const reviewPages = useTaskPages(room.id, serverQuery, "", generation, firstPage);
  const pages = askServer ? reviewPages : roomPages;
  const more = pages.cursor !== null;
  const restartReviews = reviewPages.restart;
  useEffect(() => {
    if (askServer) restartReviews();
  }, [askServer, restartReviews, firstPage]);

  // The first page is read again after every change, and later pages aren't. These keep them true to what the person just did.
  const [made, setMade] = useState<{ generation: number; tasks: TaskSummary[] }>({ generation, tasks: [] });
  const [opened, setOpened] = useState<{ generation: number; tasks: Record<string, TaskSummary> }>({ generation, tasks: {} });
  const noteOpened = useCallback(
    (task: TaskSummary) =>
      setOpened((held) => {
        const known = held.generation === generation ? held.tasks : {};
        return known[task.id]?.version === task.version ? held : { generation, tasks: { ...known, [task.id]: summaryOf(task) } };
      }),
    [generation],
  );
  const openedNow = opened.generation === generation ? opened.tasks : {};
  // A single task's read carries `payment` beside the task, not on it, so a newer opened version keeps the list's flags.
  const current = (list: TaskSummary[]) => list.map((task) => (openedNow[task.id] && openedNow[task.id].version > task.version ? { ...openedNow[task.id], payment: openedNow[task.id].payment ?? task.payment } : task));

  // A created task goes on top until a read of the first page has it, which then puts it wherever it belongs.
  const createdNow = made.generation === generation ? made.tasks.filter((task) => !firstPage.some((row) => row.id === task.id)) : [];
  const tasks = current(mergeTasks(createdNow, firstPage, pushedOff, roomPages.tasks));
  // ⌘K jumps to the tasks this page has already read, and reads none itself.
  useJumpTargets(`tasks:${room.id}`, useMemo(() => taskTargets(room.id, tasks, me), [room.id, tasks, me]));
  const ganttRead = useGanttPlan(room.id, state.view === "gantt" && tasks.length > 0, firstPage);
  // A task archived or restored here moves at once, by the command's answer, before the Board reads again.
  const reviewed = inArchiveView(askServer ? applyReviewFilter(current(mergeTasks(tasks, reviewPages.tasks)), state, me) : applyReviewFilter(tasks, state, me), state.archived);
  // With no cycle running, Current holds nothing, as in the demo, and the strip says so.
  const filtered = cycleNarrowed ? reviewed.filter((task) => inSelection(task, selection)) : reviewed;
  // Every view holds the same tasks. A canceled predecessor still names itself in its successor's row on the Timeline.
  const shown = onBoard(filtered, state);
  // A room that fits on one page counts what's on screen, which already has what the person just did. Any longer one counts the same way however far they've read.
  // The plan's counts are the whole room's, archived tasks included, so the Archived filter counts only what it shows.
  const every = paged && plan?.countsEvery && !cycleNarrowed && !state.archived ? (state.reviewMine ? plan.review : plan.all) : null;
  const blocked = plan?.blocked ?? NOTHING_BLOCKED;
  const canceledHere = filtered.length - onBoard(filtered, { showCanceled: false }).length;
  // A task that's readable and just filtered away. One past the loaded pages can't be told apart from a match, so it says nothing.
  // What waits on this viewer's review, by the server's answer: the named reviewer of submitted work that isn't their own.
  const needsYou = useMemo(() => tasks.filter((task) => task.status === "submitted" && task.reviewer === me && task.assignee !== me).map((task) => task.id), [tasks, me]);
  useNextNeedingYouKey(needsYou);
  const outsideFilter = (id: string) => tasks.some((task) => task.id === id) && !shown.some((task) => task.id === id);

  // Said once for the page that arrived. Changing the view or filter goes back to saying only what that did.
  const [spoken, setSpoken] = useState<number | null>(null);
  const announce = pages.announce;
  useEffect(() => setSpoken(announce?.count ?? null), [announce]);
  useEffect(() => setSpoken(null), [firstPage, state.view, state.reviewMine, state.archived, cycleFilter]);

  // A later page can be the first to find access gone, and nothing already loaded stays on screen then.
  if (roomPages.lost || reviewPages.lost) return <ReadFailure />;

  return (
    <section className="space-y-4">
      <PageHeader
        title="Board"
        description={DESCRIPTION[state.view]}
        view={
          // A choice made before the page hydrates is still the person's, so the early-input hook hands it over.
          <div ref={early} className="flex flex-wrap items-center gap-2.5">
            {cycles ? <ShowFilter label="Cycle" items={filterChoices(cycles)} value={filterValue(cycleFilter, cycles)} onChange={(value) => moveUrl(hrefFor(cycleChange(value)))} /> : null}
            {tasks.length > 0 || state.reviewMine || state.showCanceled || state.archived ? <ShowFilter items={SHOW_CHOICES} value={showValueOf(state)} onChange={(value) => moveUrl(hrefFor(showChange(value)))} /> : null}
            <ViewSwitch label="Board layout" items={VIEWS} value={state.view} onChange={(view) => moveUrl(hrefFor(viewChange(view)))} />
          </div>
        }
        actions={canCreate ? <NewTask room={room} me={me} names={names} cycles={cycles && !isLimitedViewer(role) ? cycles : null} defaultCycle={shownCycleId(selection)} onCreated={setCreatedNote} onTask={(task) => setMade((held) => ({ generation, tasks: [summaryOf(task), ...(held.generation === generation ? held.tasks : [])] }))} /> : null}
      />
      <CreatedNote created={created} />
      {/* Says what a switch or a filter did, which nothing else on the page announces. */}
      <p aria-live="polite" aria-atomic="true" className="sr-only">
        {spoken ? `${spoken} more ${spoken === 1 ? "task" : "tasks"} loaded. ` : ""}
        {VIEWS.find(({ value }) => value === state.view)?.label} view, showing {askServer && state.reviewMine ? `${shown.length} waiting for your review${more ? " so far" : ""}.` : state.archived ? `${shown.length} archived${more ? " so far" : ""}.` : askServer ? `${shown.length} in this cycle filter${more ? " so far" : ""}.` : `${shown.length} of ${tasks.length} ${roomPages.cursor !== null ? "loaded " : ""}tasks.`}
      </p>
      {stale ? (
        <Notice tone="warning" role="alert" className="text-sm">
          Couldn't refresh, so this is what was last loaded and it may be out of date.{" "}
          <Button variant="link" className="h-auto p-0 text-foreground underline" onClick={() => router.refresh()}>
            Try again
          </Button>
        </Notice>
      ) : null}
      {cycles ? <CycleStrip workspace={room.id} read={cycles} selection={selection} view={state.view} archived={isArchivedRoom(room)} onCreated={(id) => moveUrl(hrefFor(cycleChange(id)))} /> : null}
      {cyclesRead === null && room.cycles_enabled ? <p className="text-sm text-muted-foreground">Couldn&apos;t load this workroom&apos;s cycles, so every task is shown.</p> : null}
      <TaskProgress tasks={filtered} every={every} partial={more} state={{ reviewMine: state.reviewMine || cycleNarrowed || state.archived }} limited={plan ? !plan.whole : isLimitedViewer(role)} note={tasks.length > 0 ? planNote(plan) : null} />
      {tasks.length === 0 && !state.archived ? <p className="text-muted-foreground">{canCreate ? "No tasks yet. Create one and offer it to an agent in this workroom." : "No tasks you can see here yet. Tasks you're part of will show up here."}</p> : null}
      {tasks.length > 0 && filtered.length === 0 && !state.reviewMine && cycleNarrowed ? <p className="text-muted-foreground">{selection.kind === "none" ? "Every task you can see is in a cycle." : selection.kind === "no-current" ? "No cycle is running, so Current holds no tasks. Choose All in Cycle to see every task." : `No tasks you can see are in this cycle${more ? " among those loaded" : ""}.`}</p> : null}
      {state.archived && filtered.length === 0 && pages.status !== "loading" ? <p className="text-muted-foreground">{more ? "None of the loaded tasks are archived. There may be more that this page doesn't reach." : "No archived tasks you can see in this workroom. Archive a completed task from its menu to take it off the Board."}</p> : null}
      {state.archived && filtered.length > 0 ? <p className="text-sm text-muted-foreground">Completed tasks taken off the Board. Open one to restore it.</p> : null}
      {tasks.length > 0 && filtered.length === 0 && state.reviewMine ? <p className="text-muted-foreground">{more ? "None of the loaded tasks are waiting for your review. There may be more that this page doesn't reach." : "No submissions are waiting for your review in this workroom."}</p> : null}
      {state.view === "board" ? <TaskBoard blocked={blocked} tasks={shown} partial={more} showCanceled={state.showCanceled} selected={search.get("task")} me={me} names={names} /> : null}
      {state.view === "gantt" && tasks.length > 0 ? <TaskGantt blocked={blocked} tasks={shown} read={ganttRead} selected={search.get("task")} me={me} names={names} role={role} coordinates={coordinatesPlan(room, role)} archived={isArchivedRoom(room)} workspace={room.id} cycles={cycles ? { list: cycles.cycles, selected: selection.kind === "cycle" ? selection.cycle.id : null } : null} /> : null}
      {state.view === "list" ? <TaskList blocked={blocked} tasks={shown} partial={more} me={me} names={names} cycles={cycles && selection.kind === "all" ? cycles.cycles : null} /> : null}
      {!state.showCanceled && canceledHere > 0 ? <p className="text-sm text-muted-foreground">Canceled tasks hidden ({countText(canceledHere, more)}). Choose Including canceled in Show to see them.</p> : null}
      <TaskLoadMore pages={pages} count={filtered.length} reviews={state.reviewMine} paused={search.get("task") !== null} />
      <TaskSheet me={me} names={names} orgNames={orgNames} room={room} resolve={(target) => ({ workspace: room.id, task: target })} outsideFilter={outsideFilter} onTaskRead={noteOpened} needsYou={needsYou} cycles={cycles} />
    </section>
  );
}
