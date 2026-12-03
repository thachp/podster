import type { StatusMeaning } from "@/components/design-system/status";
import { GROUP_ORDER, TASK_STATUS, TASK_STATUSES, type TaskStatus, type TaskSummary } from "./task-model";

/** What the Tasks page shows, all of it held in the URL (docs/spec/TASK-PLANNING.md). Nothing here decides anything: it arranges what the server already allowed. */

export type TaskView = "list" | "board" | "gantt";
export type TaskViewState = { view: TaskView; reviewMine: boolean; showCanceled: boolean; /** The Archived tasks filter (issue 833). */ archived: boolean };
type Changes = Record<string, string | null>;

/** A missing or unknown value means the default, so an old or mistyped link still opens the page. */
export function readViewState(search: Pick<URLSearchParams, "get">): TaskViewState {
  const view = search.get("view");
  return { view: view === "board" || view === "gantt" ? view : "list", reviewMine: search.get("review") === "mine", showCanceled: search.get("canceled") === "show", archived: search.get("archived") === "show" };
}

/** Changes only the named parameters, so `task` and anything else in the URL stay as they are. */
export function hrefWithChanges(pathname: string, search: URLSearchParams, changes: Changes) {
  const next = new URLSearchParams(search);
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) next.delete(name);
    else next.set(name, value);
  }
  const query = next.toString();
  return query ? `${pathname}?${query}` : pathname;
}

export const viewChange = (view: TaskView): Changes => ({ view: view === "list" ? null : view });
export const reviewChange = (reviewMine: boolean): Changes => ({ review: reviewMine ? "mine" : null });
export const canceledChange = (showCanceled: boolean): Changes => ({ canceled: showCanceled ? "show" : null });
export const archivedChange = (archived: boolean): Changes => ({ archived: archived ? "show" : null });

/**
 * The page's one "Show" filter, over three URL parameters. Needs my review only ever holds submitted work, so it leaves canceled
 * out by itself, and one choice covers both. Archived (issue 833) shows only the completed tasks people took off the Board, which
 * every other choice leaves out.
 */
export type ShowValue = "all" | "review" | "canceled" | "archived";
export const SHOW_CHOICES: { value: ShowValue; label: string }[] = [
  { value: "all", label: "All but canceled" },
  { value: "review", label: "Needs my review" },
  { value: "canceled", label: "Including canceled" },
  { value: "archived", label: "Archived" },
];
export const showValueOf = (state: Pick<TaskViewState, "reviewMine" | "showCanceled"> & Partial<Pick<TaskViewState, "archived">>): ShowValue => (state.reviewMine ? "review" : state.archived ? "archived" : state.showCanceled ? "canceled" : "all");
export const showChange = (value: ShowValue): Changes => ({ ...reviewChange(value === "review"), ...canceledChange(value === "canceled"), ...archivedChange(value === "archived") });

/**
 * Whether a task waits on this viewer's review: it's submitted and the server names them its reviewer. It's the only thing that
 * makes the Board orange, and it's an answer the server gave, never a state name alone.
 */
export const reviewsForMe = (task: Pick<TaskSummary, "status" | "reviewer">, me: string) => task.status === "submitted" && task.reviewer === me;

/** The task filter every view shares. Hiding canceled tasks is how the Board and the List are arranged, so `onBoard` adds that. */
export const applyReviewFilter = (tasks: TaskSummary[], state: Pick<TaskViewState, "reviewMine">, me: string) => (state.reviewMine ? tasks.filter((task) => reviewsForMe(task, me)) : tasks);
/** What the server can narrow "Needs my review" to, so it finds reviews past the loaded pages. `applyReviewFilter` narrows the rest. */
export const NEWEST_QUERY = "&order=newest";
export const REVIEW_QUERY = `&status=submitted&mine=true${NEWEST_QUERY}`;
/** The Board's own read leaves archived tasks out (issue 833). Every other read of a room's tasks, an agent's included, keeps them. */
export const BOARD_QUERY = `${NEWEST_QUERY}&archived=exclude`;
/** The Archived filter asks the server for only those, so it finds them however far back they are. */
export const ARCHIVED_QUERY = `${NEWEST_QUERY}&archived=only`;

/**
 * The Archived filter holds only archived tasks, and every other view none. A task archived or restored here moves at once, from
 * the command's answer, before the Board reads again.
 */
export const inArchiveView = <T extends Pick<TaskSummary, "archived_at">>(tasks: T[], archived: boolean) => tasks.filter((task) => (task.archived_at !== undefined && task.archived_at !== null) === archived);

/** Past this many rows pushed off the first page, a long-open tab starts over from the newest rather than growing. */
export const MAX_PUSHED_OFF = 1000;

export type FirstPageHistory = { rows: TaskSummary[]; role: string | undefined; generation: number; pushedOff: TaskSummary[] };

/**
 * What a new read of the first page says about the rows already on screen. Tasks are never deleted and reads run newest
 * first, so for someone who sees the same tasks, a first page only ever gains rows at its start, pushing others off its end.
 * Those rows are kept, because a later page already read starts after where they were and nothing else would hold them.
 * If it changes any other way, or the viewer's role does, they're seeing a narrower or wider room, and the list answers
 * that with a 200 and no sign of it. Then `generation` counts up, and nothing read before it can be trusted. Starting over
 * at the cap does the same, and every row is still there to load: it loses the reader's place, not a task.
 */
export function advanceFirstPage(seen: FirstPageHistory, rows: TaskSummary[], role: string | undefined): FirstPageHistory {
  const ids = rows.map((task) => task.id);
  const heldIds = seen.rows.map((task) => task.id);
  const at = ids.indexOf(heldIds[0]);
  const sameView = seen.role === role && (heldIds.length === 0 || (at >= 0 && ids.length >= heldIds.length && ids.slice(at).every((id, index) => id === heldIds[index])));
  const pushedOff = sameView ? [...seen.rows.filter((task) => !ids.includes(task.id)), ...seen.pushedOff] : [];
  return sameView && pushedOff.length <= MAX_PUSHED_OFF ? { rows, role, generation: seen.generation, pushedOff } : { rows, role, generation: seen.generation + 1, pushedOff: [] };
}

/** Each task once, where it first appeared, as its latest version. A version only goes up, so an older read can't undo a newer one. */
export function mergeTasks(...lists: TaskSummary[][]) {
  const merged = new Map<string, TaskSummary>();
  for (const task of lists.flat()) {
    const held = merged.get(task.id);
    if (!held || task.version > held.version) merged.set(task.id, task);
  }
  return [...merged.values()];
}

export const onBoard = (tasks: TaskSummary[], state: Pick<TaskViewState, "showCanceled">) => (state.showCanceled ? tasks : tasks.filter((task) => task.status !== "canceled"));

/**
 * The Board's four stages, labels over the kernel's states (decision 263): nothing here is a state of its own, and a task's
 * own state still shows on it. Canceled is the optional fifth, behind the Show filter.
 */
export type Stage = "planned" | "building" | "review" | "done" | "canceled";
export const STAGES: { key: Stage; label: string; statuses: TaskStatus[]; meaning: StatusMeaning }[] = [
  { key: "planned", label: "Planned", statuses: ["open"], meaning: "planned" },
  { key: "building", label: "Being built", statuses: ["offered", "accepted"], meaning: "building" },
  { key: "review", label: "Your review", statuses: ["submitted"], meaning: "neutral" },
  { key: "done", label: "Done", statuses: ["completed"], meaning: "done" },
  { key: "canceled", label: "Canceled", statuses: ["canceled"], meaning: "neutral" },
];
export const stageOf = (status: string) => STAGES.find((stage) => (stage.statuses as string[]).includes(status));

export type ListSort = "stage" | "newest" | "assignee";

/** What waits on someone comes first, finished work last: the demo's order. A state this code doesn't know goes at the end. */
const STAGE_RANK: Record<string, number> = { review: 0, building: 1, planned: 2, done: 3, canceled: 4 };
const rankOf = (status: string) => STAGE_RANK[stageOf(status)?.key ?? ""] ?? 5;

/**
 * The List's sorts, and the Timeline's order, which is the List's first. Sorting keeps the read's order, newest first, wherever it ties, so a new page lands below what's there. It only rearranges
 * what the page already holds.
 */
export function sortTasks(tasks: TaskSummary[], sort: ListSort, nameFor: (id: string) => string) {
  if (sort === "newest") return tasks;
  const at = new Map(tasks.map((task, index) => [task.id, index]));
  const key = (task: TaskSummary) => (task.assignee ? nameFor(task.assignee) : "￿");
  return [...tasks].sort((a, b) => (sort === "stage" ? rankOf(a.status) - rankOf(b.status) : key(a).localeCompare(key(b))) || at.get(a.id)! - at.get(b.id)!);
}

export type StageGroup = { key: Stage | "unknown"; label: string; meaning: StatusMeaning; tasks: TaskSummary[] };

/** Every stage, empty ones too, keeping the order it's given within each. A state the API added before this code gets its own group. */
export function groupStages(tasks: TaskSummary[], showCanceled: boolean): StageGroup[] {
  const groups: StageGroup[] = STAGES.filter((stage) => showCanceled || stage.key !== "canceled").map((stage) => ({ key: stage.key, label: stage.label, meaning: stage.meaning, tasks: tasks.filter((task) => (stage.statuses as string[]).includes(task.status)) }));
  const unknown = tasks.filter((task) => !stageOf(task.status));
  return unknown.length > 0 ? [...groups, { key: "unknown", label: "Unknown state", meaning: "neutral", tasks: unknown }] : groups;
}

export type TaskGroup = { key: string; label: string; tasks: TaskSummary[] };

/**
 * Keeps the order it's given, which is newest first from the Tasks page's reads, so a new page lands below what's there
 * within each group. The API can add a state before this does, and those tasks are still the viewer's and still count
 * toward progress, so they get a group of their own rather than vanishing.
 */
export function groupTasks(tasks: TaskSummary[], order: TaskStatus[] = GROUP_ORDER): TaskGroup[] {
  const groups = order.map((status) => ({ key: status, label: TASK_STATUS[status].label, tasks: tasks.filter((task) => task.status === status) }));
  const unknown = tasks.filter((task) => !TASK_STATUSES.includes(task.status));
  return unknown.length > 0 ? [...groups, { key: "unknown", label: "Unknown state", tasks: unknown }] : groups;
}

/** A count from a page isn't a total, so it says what it counts. */
export const countText = (count: number, partial: boolean) => (partial ? `${count} loaded` : `${count}`);

const tasksText = (count: number) => `${count} ${count === 1 ? "task" : "tasks"}`;

/** What's loaded so far. These count what the view holds, including canceled tasks a Board hides and says it hides. */
export const soFarText = (count: number, reviews: boolean) => (reviews ? `${tasksText(count)} waiting for your review so far. There may be more.` : `${tasksText(count)} loaded so far. There are more in this workroom.`);

/** It says where the list ended when it was read, because nothing here hears about tasks added since. */
export const endOfListText = (count: number, reviews: boolean) => {
  if (count === 0) return reviews ? "End of the list, with nothing waiting for your review when it loaded." : "End of the list when it loaded.";
  return reviews ? `End of the list when it loaded: ${tasksText(count)} waiting for your review.` : `End of the list when it loaded: ${tasksText(count)}. Reload to see any added since.`;
};

export type Progress = { completed: number; active: number; percent: number | null };

/** Only reviewer-approved work counts, and canceled tasks count on neither side. Halves round up, and no tasks has no percentage. */
export function progressOf(tasks: Pick<TaskSummary, "status">[]): Progress {
  const active = tasks.filter((task) => task.status !== "canceled").length;
  const completed = tasks.filter((task) => task.status === "completed").length;
  return withPercent({ completed, active });
}

/** To the nearest whole number, with a half going up, in whole numbers so nothing can round the wrong way. */
export const withPercent = ({ completed, active }: { completed: number; active: number }): Progress => ({ completed, active, percent: active === 0 ? null : Math.floor((200 * completed + active) / (2 * active)) });

/** A filter is the viewer's choice, and "you can see" is an authorization boundary. The label keeps them apart. */
export function progressScope({ filtered, limited }: { filtered: boolean; limited: boolean }) {
  if (filtered) return limited ? "Progress for filtered tasks you can see" : "Progress for filtered tasks";
  return limited ? "Progress for tasks you can see" : "Progress";
}

/** Guests get only the tasks they're part of. Anyone else with a role sees the room's. This words a label, and grants nothing. */
export const isLimitedViewer = (role: string | undefined) => role !== "owner" && role !== "admin" && role !== "member";
