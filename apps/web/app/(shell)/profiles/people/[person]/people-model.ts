import type { GatewayResult } from "@/lib/gateway/result";
import type { Workroom } from "@/lib/workroom";
import type { TaskSummary } from "../../../w/[id]/tasks/task-model";
import { loadTasks } from "../../../w/[id]/tasks/load-tasks";
import { NEWEST_QUERY } from "../../../w/[id]/tasks/task-views";
import { membersOf, type Member } from "../../../w/[id]/team/model";
import { MAX_PROFILE_ROOMS } from "../../agents/[agent]/work-model";
import type { IdeaRecognition } from "../../../w/[id]/ideas/model";

export { MAX_PROFILE_ROOMS };

/** A person ID as Better Auth makes them: mixed case, so it's never lowercased or compared loosely. */
export const PERSON_ID = /^per_[\w-]{1,128}$/;

/** What a person did on a task, as this page names it. A task can name them more than once. */
export type PersonPart = "requested" | "assigned" | "reviewer";

export const PART_LABELS: Record<PersonPart, string> = { requested: "Requested", assigned: "Assigned", reviewer: "Reviewer" };

/** The parts this person has on one task, in a fixed order, from the task as the viewer's own read gives it. */
export const partsOf = (task: Pick<TaskSummary, "requester" | "assignee" | "reviewer">, person: string): PersonPart[] => [
  ...(task.requester === person ? (["requested"] as const) : []),
  ...(task.assignee === person ? (["assigned"] as const) : []),
  ...(task.reviewer === person ? (["reviewer"] as const) : []),
];

export type PersonTask = { task: TaskSummary; parts: PersonPart[] };

/** The tasks of one page that name this person, in the read's order, newest first. */
export const personWorkOf = (tasks: TaskSummary[], person: string): PersonTask[] =>
  tasks.flatMap((task) => {
    const parts = partsOf(task, person);
    return parts.length ? [{ task, parts }] : [];
  });

type Query = <T>(path: string) => Promise<GatewayResult<T>>;
type Listed = { workspace_id: string; workspace_name?: string };

/**
 * The person in one room, as that room's own read gives it to this viewer. `member` is null when they're there as its
 * current owner only. `name` is what they call themselves, from the gateway's rows on that read, or null. `work` is null
 * when the tasks read failed.
 */
export type PersonRoom = { roomId: string; roomName: string; archived: boolean; member: Member | null; name: string | null; work: { tasks: PersonTask[]; partial: boolean } | null; /** When their ideas were accepted here (issue 919), newest first: times only, never a title. Empty when none, or when the room refused the read. */ ideasAccepted: number[] };

/**
 * The room's "Idea accepted in {room}" lines for this person (issue 919, rulings 15, 33 and 35): read from that room only, which
 * answers anyone with a place there, so a line is only ever seen by someone who sees the room. A refusal or failure shows nothing.
 */
export async function loadIdeasAccepted(query: Query, roomId: string, person: string): Promise<number[]> {
  const read = await query<IdeaRecognition>(`/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas/recognition?person=${encodeURIComponent(person)}`);
  if (!read.ok || !Array.isArray(read.data.accepted_at)) return [];
  return read.data.accepted_at.filter((at): at is number => typeof at === "number");
}

export type PersonContributions = {
  /** Null when the viewer's room list couldn't be read, which says nothing about the person. */
  rooms: PersonRoom[] | null;
  /** The viewer has more workrooms than one render reads. */
  unread: number;
  /** Rooms whose own read failed, so they may hold the person or their work. */
  failed: number;
};

/** The person as one room's read shows them to this viewer: a person row of theirs, or the room's current owner. Null if neither. */
export function personIn(room: Pick<Workroom, "owner" | "owner_name" | "owner_left_at" | "members">, person: string): { member: Member | null; name: string | null } | null {
  const named = (name: unknown) => (typeof name === "string" && name.trim() ? name : null);
  const member = membersOf(room).find((row) => row.principal_id === person && row.kind === "person") ?? null;
  const owns = room.owner === person && !room.owner_left_at;
  if (!member && !owns) return null;
  return { member, name: named(member?.name) ?? (owns ? named(room.owner_name) : null) };
}

/**
 * Ruling 15 (2026-12-02): a person's profile is for them and for signed-in people who share a workroom with them, and it
 * lists only what the viewer can already see. So this reads nothing new, as the agent profile doesn't (ruling 5): the
 * viewer's own room list, then each room's own read, which Rust answers only for a current participant and which lists
 * only the members this viewer may see, and, where that shows the person, the room's newest page of tasks, which holds
 * only tasks this viewer may see. Whether they share a room is decided by those reads of current state, never by anything
 * the request says: `from` only orders rooms the viewer's own listing already has. Nothing here is a grant.
 */
export async function loadPersonContributions(query: Query, person: string, list: GatewayResult<{ workspaces: Listed[] }>, from: string | null = null): Promise<PersonContributions> {
  if (!list.ok) return { rooms: null, unread: 0, failed: 0 };
  const all = list.data.workspaces.map((room) => room.workspace_id);
  const ordered = from !== null && all.includes(from) ? [from, ...all.filter((id) => id !== from)] : all;
  const listed = ordered.slice(0, MAX_PROFILE_ROOMS);
  const read = await Promise.all(
    listed.map(async (roomId): Promise<PersonRoom | "failed" | null> => {
      const room = await query<Workroom>(`/api/v1/workspaces/${encodeURIComponent(roomId)}`);
      if (!room.ok) return room.status >= 500 || room.status === 429 ? "failed" : null;
      const found = personIn(room.data, person);
      if (!found) return null;
      const [tasks, ideasAccepted] = await Promise.all([loadTasks(query, roomId, NEWEST_QUERY), loadIdeasAccepted(query, roomId, person)]);
      return { roomId, roomName: room.data.name, archived: room.data.status === "archived", ...found, work: tasks.ok ? { tasks: personWorkOf(tasks.data.tasks, person), partial: tasks.data.more } : null, ideasAccepted };
    }),
  );
  return {
    rooms: read.filter((entry): entry is PersonRoom => entry !== null && entry !== "failed"),
    unread: Math.max(0, ordered.length - listed.length),
    failed: read.filter((entry) => entry === "failed").length,
  };
}
