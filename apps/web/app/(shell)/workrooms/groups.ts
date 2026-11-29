import type { Organization } from "@/lib/gateway/server";
import type { WorkroomCard } from "./cards";

/**
 * A row of `listWorkspaceCards`. `org_id` is the organization the viewer's own membership counts under, always one of
 * theirs. For a room another organization owns it's still the viewer's, and the card says `external`.
 */
export type ListedRoom = { workspace_id: string; workspace_name: string; role: string; status?: string; org_id?: string; card: WorkroomCard | null };

export type RoomGroup =
  /** A room the viewer's organization owns, or one whose card didn't load, which is listed under the organization it counts under. */
  | { kind: "org"; org: Pick<Organization, "id" | "name" | "personal" | "role">; rooms: ListedRoom[] }
  /** Rooms other organizations own, which the viewer joined by invitation. Their owners can't be named (UI-07). */
  | { kind: "external"; rooms: ListedRoom[] }
  /** Rows that name no organization the viewer is in, such as from an API that doesn't send `org_id` yet. */
  | { kind: "unsorted"; rooms: ListedRoom[] };

/**
 * Personal first, then each team organization in the order the gateway lists them, then other organizations' rooms, then
 * anything that couldn't be sorted. Only this page's rows are grouped. Every organization gets a group, empty or not, so an
 * empty one can say what goes there, unless `onlyFilled`, for a page that isn't the whole list.
 */
export function groupRooms(rows: ListedRoom[], orgs: Pick<Organization, "id" | "name" | "personal" | "role">[], onlyFilled = false): RoomGroup[] {
  const known = new Set(orgs.map((org) => org.id));
  const external = rows.filter((row) => row.card?.external === true);
  const unsorted = rows.filter((row) => row.card?.external !== true && !(row.org_id && known.has(row.org_id)));
  const ordered = [...orgs.filter((org) => org.personal), ...orgs.filter((org) => !org.personal)];
  const groups: RoomGroup[] = ordered.map((org) => ({ kind: "org", org, rooms: rows.filter((row) => row.card?.external !== true && row.org_id === org.id) }));
  if (external.length > 0) groups.push({ kind: "external", rooms: external });
  if (unsorted.length > 0) groups.push({ kind: "unsorted", rooms: unsorted });
  return onlyFilled ? groups.filter((group) => group.rooms.length > 0) : groups;
}

/** "Team · you're an admin". Podster's own words; the organization's name is shown apart from it. */
export function groupNote(group: RoomGroup) {
  if (group.kind === "external") return "Owned by other organizations · you were invited";
  if (group.kind === "unsorted") return "We couldn't tell which organization these count under";
  if (group.org.personal) return "Just you";
  return group.org.role === "admin" ? "Team · you're an admin" : "Team · you're a member";
}
