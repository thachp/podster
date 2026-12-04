import { ROLE_CATALOG } from "@/lib/role-catalog";

/**
 * Specialists in a workroom (issue 749, slice 3; apps/demo's Team › agent "Specialists", the assign menu's "Run … as" step
 * and the task's "Runs as" row). The server's `getMemberSpecialists` read is the only source: what the agent's Runner
 * advertises, what this room allows, and which open tasks run as which. Nothing here decides anything. Rust refuses a
 * grant or a choice the viewer can't make, and a specialist never adds to what the agent may do.
 */

/** Auto is a way to run, never a role: never advertised, never granted. */
export const AUTO = "auto";
/** The assign step's plain run. Sent as no `specialist` at all. */
export const NONE = "none";

export type AgentSpecialists = {
  agent_id: string;
  advertised: string[];
  granted: string[];
  tasks: { task_id: string; specialist: string }[];
};

const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((x) => typeof x === "string");

/** The server's read, checked for shape, or null: anything else is treated as no specialists at all. */
export function asSpecialists(data: unknown): AgentSpecialists | null {
  const read = data as Partial<AgentSpecialists> | null;
  if (!read || typeof read.agent_id !== "string" || !strings(read.advertised) || !strings(read.granted) || !Array.isArray(read.tasks)) return null;
  const tasks = read.tasks.filter((t): t is AgentSpecialists["tasks"][number] => !!t && typeof t.task_id === "string" && typeof t.specialist === "string");
  return { agent_id: read.agent_id, advertised: read.advertised, granted: read.granted, tasks };
}

/** What each implemented specialist may do on a task, as the demo words it. Another advertised one falls back to its catalog description. */
const NARROWS: Record<string, string> = {
  product_manager: "Reads the task and the code, then writes a plan, what done means and open questions. Changes no file and runs no command.",
  full_stack_engineer: "Changes the task's own copy of the code and runs its tests. Runs commands only where its owner's Runner allows them for this workroom.",
};

const position = (id: string) => {
  const at = ROLE_CATALOG.findIndex((role) => role.catalog_id === id);
  return at < 0 ? ROLE_CATALOG.length : at;
};
const catalogOrder = (ids: Iterable<string>) => [...new Set(ids)].sort((a, b) => position(a) - position(b));

/** A specialist's label from the shared catalog, never matched by label. An ID the catalog doesn't know shows as itself. */
export function specialistLabel(id: string | null | undefined): string {
  if (!id || id === NONE) return "No specialist";
  if (id === AUTO) return "Auto";
  return ROLE_CATALOG.find((role) => role.catalog_id === id)?.label ?? id;
}

export const specialistDescription = (id: string) => ROLE_CATALOG.find((role) => role.catalog_id === id)?.description ?? "";
export const specialistNarrows = (id: string) => NARROWS[id] ?? specialistDescription(id);

/** Rows of the Team panel: everything advertised, and anything still allowed that isn't advertised any more, in catalog order. */
export const listedSpecialists = (read: AgentSpecialists) => catalogOrder([...read.advertised, ...read.granted]);

export const isOffered = (read: AgentSpecialists, id: string) => read.advertised.includes(id);
/** Usable for a new task: advertised now and allowed here. */
export const isUsable = (read: AgentSpecialists, id: string, granted: readonly string[] = read.granted) => isOffered(read, id) && granted.includes(id);
export const usableSpecialists = (read: AgentSpecialists, granted: readonly string[] = read.granted) => catalogOrder(granted).filter((id) => isUsable(read, id, granted));

/** Turning one switch in a draft, kept in catalog order. */
export function toggled(draft: readonly string[], id: string): string[] {
  return catalogOrder(draft.includes(id) ? draft.filter((x) => x !== id) : [...draft, id]);
}

export const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** What a draft changes, for the confirm box: "Allows: …" and "Stops allowing: …". */
export function draftChanges(read: AgentSpecialists, draft: readonly string[]) {
  return {
    adds: draft.filter((id) => !read.granted.includes(id)),
    removes: read.granted.filter((id) => !draft.includes(id)),
  };
}

/**
 * The agent's open tasks whose run stops if the draft is saved: a task running as a specialist the draft stops allowing,
 * or on Auto when the draft leaves nothing it can use. Nothing falls back to another way of running.
 */
export function stoppedTasks(read: AgentSpecialists, draft: readonly string[]) {
  const { removes } = draftChanges(read, draft);
  if (removes.length === 0) return [];
  return read.tasks.filter((task) => (task.specialist === AUTO ? draft.length === 0 : removes.includes(task.specialist)));
}

/** Why a specialist can't be picked for a new task, or "" when it can. */
export function whyNotUsable(read: AgentSpecialists, id: string, agentName: string): string {
  if (!isOffered(read, id)) return "Its owner's Runner doesn't offer this now";
  if (!read.granted.includes(id)) return `Not allowed here. Change it in Team › ${agentName}`;
  return "";
}

export type AssignOption = { value: string; label: string; detail: string; enabled: boolean };

/** The assign menu's second step: no specialist, Auto (only with something usable), then each advertised specialist. */
export function assignOptions(read: AgentSpecialists, agentName: string): AssignOption[] {
  const usable = usableSpecialists(read);
  return [
    { value: NONE, label: "No specialist", detail: "Runs as it does today.", enabled: true },
    { value: AUTO, label: "Auto", detail: usable.length ? `Runs ${usable.map(specialistLabel).join(" and ")}, in the order it picks.` : "Allow a specialist first.", enabled: usable.length > 0 },
    ...catalogOrder(read.advertised).map((id) => {
      const why = whyNotUsable(read, id, agentName);
      return { value: id, label: specialistLabel(id), detail: why ? `${why}.` : specialistNarrows(id), enabled: !why };
    }),
  ];
}

/** What a task runs as, from the agent's read: its specialist, or null for a plain run. */
export const runsAs = (read: AgentSpecialists, task: string) => read.tasks.find((row) => row.task_id === task)?.specialist ?? null;

/** The "Runs as" row's note when a task's specialist can't run any more, or "". */
export function runsAsWarning(read: AgentSpecialists, specialist: string | null): string {
  if (!specialist) return "";
  if (specialist === AUTO) return read.granted.length ? "" : "Nothing is allowed here any more. Its next run stops, and the task comes back to you.";
  if (!read.granted.includes(specialist)) return "No longer allowed here. Its next run stops, and the task comes back to you.";
  if (!isOffered(read, specialist)) return "Its owner's Runner doesn't offer it now. Its next run stops, and the task comes back to you.";
  return "";
}

/** A refusal from the grant or the assign step, in words. The server's code decides; this only explains it. */
export function specialistProblem(code: string): string | null {
  switch (code) {
    case "specialist_not_advertised":
      return "Its owner's Runner doesn't offer that specialist now. Read the list again.";
    case "specialist_not_granted":
      return "That specialist isn't allowed here. Change it in Team first.";
    case "no_specialist_granted":
      return "Allow a specialist first.";
    case "catalog_id_unknown":
      return "That isn't a specialist Podster knows.";
    case "not_allowed":
      return "Only the owner and human admins can choose specialists.";
    case "agent_not_found":
      return "This agent isn't in this workroom any more.";
    default:
      return null;
  }
}
