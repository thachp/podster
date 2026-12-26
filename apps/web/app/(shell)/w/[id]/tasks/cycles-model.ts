import { plainLine, plainName } from "@/components/agent-content/text";
import { isVersioned } from "@/lib/answered-record";
import type { TaskSummary } from "./task-model";

/**
 * Cycles on the web (docs/spec/CYCLES.md, the demo's cycles from PR 710): a room's time boxes, shown only while the room's
 * Planning switch is on. Everything here arranges what the server said. Who may change a cycle comes from the read's `can`
 * flags and each task's `can_set_cycle`, and Rust decides every request again. A cycle's name and goal are whatever a person
 * or a coordinator agent wrote, so they're only ever shown as plain text, never as instructions.
 */

export type CycleState = "upcoming" | "current" | "past";
export type Cycle = {
  id: string;
  name: string;
  goal: string;
  start_date: string;
  end_date: string;
  state: CycleState;
  ended_at: number | null;
  unsettled: boolean;
  version: number;
  counts: { tasks: number; completed: number; unfinished: number };
};
/** `complete` is false when the counts cover only the tasks this viewer can see. */
export type CyclesOn = { enabled: true; today: string; timezone: string; complete: boolean; can: { manage: boolean; switch: boolean }; cycles: Cycle[] };
export type CyclesRead = CyclesOn | { enabled: false };

/** The read while it's on, or null: off, failed, or never read. Null means no cycle UI anywhere. */
export const cyclesOn = (read: CyclesRead | null | undefined): CyclesOn | null => (read && read.enabled ? read : null);

export const cycleName = (cycle: Pick<Cycle, "name">) => plainName(cycle.name);
export const cycleGoal = (cycle: Pick<Cycle, "goal">) => plainLine(cycle.goal);

/** The Board's Cycle filter lives in the URL as `cycle`: absent is Current, the default. */
export const CYCLE_PARAM = "cycle";
export const readCycleFilter = (search: Pick<URLSearchParams, "get">) => search.get(CYCLE_PARAM) || "current";
export const cycleChange = (value: string): Record<string, string | null> => ({ [CYCLE_PARAM]: value === "current" ? null : value });

export const currentCycle = (cycles: Cycle[]) => cycles.find((cycle) => cycle.state === "current") ?? null;

/** The demo's "N starts {day}": the earliest cycle still to come. */
export const nextUpcoming = (cycles: Cycle[]) => [...cycles].filter((cycle) => cycle.state === "upcoming").sort((a, b) => a.start_date.localeCompare(b.start_date))[0] ?? null;

/** Where an ending can move unfinished tasks: the earliest other cycle that isn't past, as the server allows. */
export const nextAfter = (cycle: Cycle, cycles: Cycle[]) => [...cycles].filter((other) => other.id !== cycle.id && other.state !== "past").sort((a, b) => a.start_date.localeCompare(b.start_date))[0] ?? null;

export type CycleSelection = { kind: "all" } | { kind: "none" } | { kind: "cycle"; cycle: Cycle; current: boolean } | { kind: "no-current" };

/** What the filter shows. An unknown cycle in an old link means Current, as an unknown value means the default elsewhere. */
export function selectionOf(filter: string, read: CyclesOn | null): CycleSelection {
  if (!read || filter === "all") return { kind: "all" };
  if (filter === "none") return { kind: "none" };
  const chosen = filter === "current" ? null : read.cycles.find((cycle) => cycle.id === filter);
  if (chosen) return { kind: "cycle", cycle: chosen, current: chosen.state === "current" };
  const current = currentCycle(read.cycles);
  return current ? { kind: "cycle", cycle: current, current: true } : { kind: "no-current" };
}

/** The select's value: an unknown cycle shows as Current, which is what it means. */
export const filterValue = (filter: string, read: CyclesOn) => (filter === "all" || filter === "none" || read.cycles.some((cycle) => cycle.id === filter && cycle.state !== "current") ? filter : "current");

/** Current (naming the running cycle), each other cycle with "(ended)" after past ones, No cycle and All: the demo's order. */
export function filterChoices(read: CyclesOn) {
  const current = currentCycle(read.cycles);
  return [
    { value: "current", label: current ? `Current · ${cycleName(current)}` : "Current" },
    ...read.cycles.filter((cycle) => cycle !== current).map((cycle) => ({ value: cycle.id, label: optionLabel(cycle) })),
    { value: "none", label: "No cycle" },
    { value: "all", label: "All" },
  ];
}

export const optionLabel = (cycle: Cycle) => `${cycleName(cycle)}${cycle.state === "past" ? " (ended)" : ""}`;

/** Whether a task the page holds is in what the filter shows. A task's `cycle_id` is the server's. */
export function inSelection(task: Pick<TaskSummary, "cycle_id">, selection: CycleSelection) {
  if (selection.kind === "all") return true;
  if (selection.kind === "none") return !task.cycle_id;
  if (selection.kind === "cycle") return task.cycle_id === selection.cycle.id;
  return false;
}

/** What `listTasks` narrows by, so a room past one page finds its cycle's tasks. All and a room with no cycle running ask nothing. */
export const cycleQuery = (selection: CycleSelection) => (selection.kind === "cycle" ? `&cycle=${encodeURIComponent(selection.cycle.id)}` : selection.kind === "none" ? "&cycle=none" : "");

/** Whether the filter leaves anything out. All doesn't. */
export const narrows = (selection: CycleSelection) => selection.kind !== "all";

/** New task's Cycle starts on the cycle being shown, and on No cycle under All or No cycle. */
export const shownCycleId = (selection: CycleSelection) => (selection.kind === "cycle" ? selection.cycle.id : "");

const DAY_MS = 86_400_000;
const dayOf = (iso: string) => {
  const [year, month, day] = iso.split("-").map(Number);
  return Date.UTC(year, month - 1, day);
};
const isoOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The demo's "Mon 23 Nov", read as the calendar date it is. */
export function dayText(iso: string) {
  const date = new Date(dayOf(iso));
  return `${WEEKDAYS[date.getUTCDay()]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
}

/** The demo's "Mon 23 – Fri 27 Nov", with the month once when both ends share it. */
export function rangeText(start: string, end: string) {
  const [a, b] = [new Date(dayOf(start)), new Date(dayOf(end))];
  const sameMonth = a.getUTCMonth() === b.getUTCMonth() && a.getUTCFullYear() === b.getUTCFullYear();
  return `${sameMonth ? `${WEEKDAYS[a.getUTCDay()]} ${a.getUTCDate()}` : dayText(start)} – ${dayText(end)}`;
}

/** Monday to Friday from one date to another, both included. Weekends aren't working days, as the plan says. */
export function workdays(from: string, to: string) {
  let count = 0;
  for (let at = dayOf(from); at <= dayOf(to); at += DAY_MS) {
    const weekday = new Date(at).getUTCDay();
    if (weekday !== 0 && weekday !== 6) count += 1;
  }
  return count;
}

const daysText = (count: number) => `${count} working ${count === 1 ? "day" : "days"}`;

/** The strip's "N working days left", "Starts in N working days" or "Ended", from the room's today. */
export function whenText(cycle: Pick<Cycle, "state" | "start_date" | "end_date">, today: string) {
  if (cycle.state === "past") return "Ended";
  if (cycle.state === "current") return `${daysText(workdays(today, cycle.end_date))} left`;
  const until = workdays(today, cycle.start_date) - 1;
  return until <= 0 ? `Starts ${dayText(cycle.start_date)}` : `Starts in ${daysText(until)}`;
}

export const tasksText = (count: number) => `${count} ${count === 1 ? "task" : "tasks"}`;

export type CycleDraft = { name: string; goal: string; start_date: string; end_date: string };

/** The demo's New cycle: the Monday after the latest cycle ends, or after today, through that Friday. */
export function newDraft(cycles: Cycle[], today: string): CycleDraft {
  const latest = cycles.reduce((end, cycle) => (cycle.end_date > end ? cycle.end_date : end), today);
  let at = dayOf(latest) + DAY_MS;
  while (new Date(at).getUTCDay() !== 1) at += DAY_MS;
  return { name: "", goal: "", start_date: isoOf(at), end_date: isoOf(at + 4 * DAY_MS) };
}

/** The server's limits (CYCLES.md section 9), so a person hears about them before sending. The server checks them again. */
export const NAME_MAX = 40;
export const GOAL_MAX = 120;
export const MAX_DAYS = 91;
const ISO = /^\d{4}-\d{2}-\d{2}$/;

const overlapText = (clash: Pick<Cycle, "name" | "start_date" | "end_date">) => `Cycles can't overlap. ${cycleName(clash)} runs ${rangeText(clash.start_date, clash.end_date)}.`;

/** What's wrong with a draft, in plain words, or null. `editing` is the cycle being edited, which can't clash with itself. */
export function checkDraft(draft: CycleDraft, cycles: Cycle[], editing: string | null = null) {
  if (draft.name.trim() === "") return "Give the cycle a name.";
  if (/[\r\n]/.test(draft.name) || /[\r\n]/.test(draft.goal)) return "Keep the name and goal to one line each.";
  if ([...draft.name.trim()].length > NAME_MAX) return `Keep the name to ${NAME_MAX} characters.`;
  if ([...draft.goal.trim()].length > GOAL_MAX) return `Keep the goal to ${GOAL_MAX} characters.`;
  if (!ISO.test(draft.start_date) || !ISO.test(draft.end_date)) return "Choose a start date and an end date.";
  if (draft.start_date < "2000-01-01" || draft.end_date > "2100-12-31") return "Choose dates from 2000 to 2100.";
  if (draft.end_date < draft.start_date) return "The end date has to be on or after the start date.";
  if ((dayOf(draft.end_date) - dayOf(draft.start_date)) / DAY_MS + 1 > MAX_DAYS) return `A cycle can run at most ${MAX_DAYS} days, which is 13 weeks.`;
  const clash = cycles.find((cycle) => cycle.id !== editing && cycle.start_date <= draft.end_date && draft.start_date <= cycle.end_date);
  return clash ? overlapText(clash) : null;
}

/** A refusal's facts, as `cycle_overlap` gives them: IDs and dates only. */
export type RefusalDetails = { cycle_id?: unknown; start_date?: unknown; end_date?: unknown } | undefined;

/** A cycle command's refusal, in plain words. Each says nothing changed, because a refusal means that. */
export function cycleRefusal(code: string, status: number, cycles: Cycle[], details?: RefusalDetails) {
  const nothing = "Nothing changed.";
  if (code === "unknown" || status >= 500) return "We can't tell whether this saved. Try again: if it did, you'll get that answer and it won't happen twice.";
  if (status === 429) return `${nothing} Too many requests, so wait a minute and try again.`;
  if (code === "cycle_overlap") {
    const clash = cycles.find((cycle) => cycle.id === details?.cycle_id);
    if (clash) return overlapText(clash);
    const [start, end] = [details?.start_date, details?.end_date];
    return typeof start === "string" && typeof end === "string" && ISO.test(start) && ISO.test(end) ? `Cycles can't overlap. Another cycle runs ${rangeText(start, end)}.` : "Cycles can't overlap. Another cycle runs on some of those dates.";
  }
  if (code === "cycles_off") return `${nothing} Cycles are off in this workroom now. The owner or an admin can turn them on in Settings.`;
  if (code === "cycle_not_found") return `${nothing} That cycle isn't in this workroom any more.`;
  if (code === "version_conflict") return `${nothing} Someone changed this cycle while you were working. Close this to see the latest, then try again.`;
  if (code === "invalid_transition") return `${nothing} An ended cycle's dates can't change, and only a running cycle, or one that ended with unfinished tasks, can be ended.`;
  if (code === "limit_exceeded") return `${nothing} This workroom has 200 cycles, the most it can hold.`;
  if (code === "invalid_argument") return `${nothing} Check the fields. The name is up to 40 characters, the goal up to 120, each on one line, and a cycle runs 1 to 91 days.`;
  if (code === "workspace_archived") return `${nothing} This workroom is archived. Its owner or an admin can bring it back.`;
  if (code === "task_not_found") return `${nothing} That task isn't in this workroom any more, or you can't see it.`;
  // Stays general, because anything more may say something about access.
  return `${nothing} You can't change cycles here.`;
}

export type CycleGroup = { key: string; label: string; range: string | null; tasks: TaskSummary[] };

/** The List under All: one group per cycle that holds a shown task, oldest first, and No cycle last. Order within each is kept. */
export function groupByCycle(tasks: TaskSummary[], cycles: Cycle[]): CycleGroup[] {
  const known = new Set(cycles.map((cycle) => cycle.id));
  const groups: CycleGroup[] = [...cycles].sort((a, b) => a.start_date.localeCompare(b.start_date)).map((cycle) => ({ key: cycle.id, label: optionLabel(cycle), range: rangeText(cycle.start_date, cycle.end_date), tasks: tasks.filter((task) => task.cycle_id === cycle.id) }));
  // A cycle this read doesn't list yet goes with No cycle rather than vanishing.
  const loose = tasks.filter((task) => !task.cycle_id || !known.has(task.cycle_id));
  return [...groups, { key: "", label: "No cycle", range: null, tasks: loose }].filter((group) => group.tasks.length > 0);
}

/** A cycle's days, clipped to a drawing that starts on `first` and runs `days`, as offsets, or null when it's outside. */
export function bandOf(cycle: Pick<Cycle, "start_date" | "end_date">, first: number, days: number) {
  const from = Math.max(dayOf(cycle.start_date) / DAY_MS - first, 0);
  const to = Math.min(dayOf(cycle.end_date) / DAY_MS - first, days - 1);
  return to < from ? null : { from, length: to - from + 1 };
}

/**
 * A cycle command's answer as the cycle it names, or null for anything else: `updateCycle` answers the cycle, and `endCycle`
 * answers it under `cycle` beside `moved`. Either is the cycle as our change left it, counted for us as the read counts it, so
 * the strip can show and send that until the Board's refresh lands (lib/answered-record). Rust decides each change again.
 */
export function cycleOf(data: unknown): Cycle | null {
  const inner = data !== null && typeof data === "object" && "cycle" in data ? (data as { cycle: unknown }).cycle : data;
  if (!isVersioned(inner)) return null;
  const body = inner as Partial<Cycle>;
  if (typeof body.name !== "string" || typeof body.start_date !== "string" || typeof body.end_date !== "string" || typeof body.state !== "string") return null;
  if (!body.counts || typeof body.counts !== "object") return null;
  return inner as Cycle;
}
