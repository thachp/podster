import type { StatusMeaning } from "@/components/design-system/status";
import type { GatewayResult } from "@/lib/gateway/result";
import type { Workroom } from "@/lib/workroom";
import type { TaskSummary } from "../../../w/[id]/tasks/task-model";
import { loadTasks } from "../../../w/[id]/tasks/load-tasks";
import { NEWEST_QUERY, stageOf } from "../../../w/[id]/tasks/task-views";
import { membersOf, type Member } from "../../../w/[id]/team/model";

/**
 * A task's place, as words for someone looking at an agent's work: the Board's stages (decision 263), except that review is
 * "In review" here, since this page doesn't know the viewer is its reviewer. Nothing on this page is orange.
 */
export function workStage(status: string): { label: string; meaning: StatusMeaning } {
  if (status === "offered") return { label: "Offered", meaning: "building" };
  if (status === "submitted") return { label: "In review", meaning: "neutral" };
  const stage = stageOf(status);
  return stage ? { label: stage.label, meaning: stage.meaning } : { label: "Unknown state", meaning: "neutral" };
}

/** The tasks of one page that this agent is assigned, in the read's order, newest first. */
export const workOf = (tasks: TaskSummary[], agent: string) => tasks.filter((task) => task.assignee === agent);

/** How many of the viewer's workrooms one render of a profile reads, two reads each at most: the room it was opened from, then the listing's order. */
export const MAX_PROFILE_ROOMS = 8;

type Query = <T>(path: string) => Promise<GatewayResult<T>>;
type Listed = { workspace_id: string; workspace_name?: string };

/** The agent in one room, as that room's own reads give it to this viewer. `work` is null when the tasks read failed. */
export type RoomWork = { roomId: string; roomName: string; archived: boolean; member: Member; work: { tasks: TaskSummary[]; partial: boolean } | null };

export type Contributions = {
  /** Null when the viewer's room list couldn't be read, which says nothing about the agent. */
  rooms: RoomWork[] | null;
  /** The viewer has more workrooms than one render reads. */
  unread: number;
  /** Rooms whose own read failed, so they may hold work that isn't shown. */
  failed: number;
};

/**
 * Ruling 5 (2026-12-01): an agent's profile shows only contributions the viewer can already see, room by room, by the
 * policy each room already applies. So this reads nothing new: the viewer's own room list, then each room's own read, which
 * lists only the members this viewer may see, and, where that lists the agent, the room's newest page of tasks, which
 * holds only tasks this viewer may see. A room the viewer isn't in never shows, a private one included, and nothing here
 * is a grant: each room's commands still decide.
 */
export async function loadContributions(query: Query, agent: string, list: GatewayResult<{ workspaces: Listed[] }>, from: string | null = null): Promise<Contributions> {
  if (!list.ok) return { rooms: null, unread: 0, failed: 0 };
  // The room the link came from goes first, only if the viewer's own listing has it: a hint for order, never a room to add.
  const all = list.data.workspaces.map((room) => room.workspace_id);
  const ordered = from !== null && all.includes(from) ? [from, ...all.filter((id) => id !== from)] : all;
  const listed = ordered.slice(0, MAX_PROFILE_ROOMS);
  const read = await Promise.all(
    listed.map(async (roomId): Promise<RoomWork | "failed" | null> => {
      const room = await query<Workroom>(`/api/v1/workspaces/${encodeURIComponent(roomId)}`);
      if (!room.ok) return room.status >= 500 || room.status === 429 ? "failed" : null;
      const member = membersOf(room.data).find((row) => row.principal_id === agent && row.kind === "agent");
      if (!member) return null;
      const tasks = await loadTasks(query, roomId, NEWEST_QUERY);
      return { roomId, roomName: room.data.name, archived: room.data.status === "archived", member, work: tasks.ok ? { tasks: workOf(tasks.data.tasks, agent), partial: tasks.data.more } : null };
    }),
  );
  return {
    rooms: read.filter((entry): entry is RoomWork => entry !== null && entry !== "failed"),
    unread: Math.max(0, ordered.length - listed.length),
    failed: read.filter((entry) => entry === "failed").length,
  };
}
