import { clientQuery } from "@/lib/gateway/client";

/**
 * A row of `listWorkspaces`: one room the person is in, from the listing read model. `org_id` is the organization the person's
 * own membership counts under, never the room's owner. The listing can lag, and only the room decides what it shows.
 */
export type ListedRoomRow = { workspace_id: string; workspace_name?: string; role?: string; status?: string | null; org_id?: string };

export type RoomList = { ok: true; rows: ListedRoomRow[] } | { ok: false };

/**
 * The room list in the browser, shared by ⌘K and the Sidebar's workroom switcher, read when one of them needs it and kept for
 * a minute, so opening them again and again doesn't spend the person's gateway rate limit. A render outside a room seeds it
 * from the shell's own read, so neither asks again then. Switching organization forgets it, and so does a minute passing, so
 * a room the person left or was taken out of doesn't stay listed.
 */
const ROOM_LIST_MS = 60_000;
let roomList: { at: number; list: Promise<RoomList> } | null = null;

/**
 * Rooms this browser deleted (issue 792). The listing is a read model and can still have a room for a while after its delete,
 * so until the page is loaded again these are left out of every list shown, the shell's own read included. Only hides rows.
 */
const deleted = new Set<string>();

/** For an organization switch, for tests, and for a list that failed: the next open asks again. */
export const forgetRoomList = () => {
  roomList = null;
};

/** For a room whose delete the server confirmed: no list here shows it again, and the next open asks again. */
export const forgetDeletedRoom = (id: string) => {
  deleted.add(id);
  roomList = null;
};

/** For tests only: forgets which rooms were deleted here. */
export const forgetDeletedRoomsForTests = () => deleted.clear();

/** A list without the rooms deleted here. The same list back when none were, so a render doesn't see a change. */
export function withoutDeleted<T extends RoomList | null | undefined>(list: T): T {
  if (!list?.ok || deleted.size === 0 || !list.rows.some((row) => deleted.has(row.workspace_id))) return list;
  return { ok: true, rows: list.rows.filter((row) => !deleted.has(row.workspace_id)) } as T;
}

/** The shell's server read, so the browser doesn't ask for what the render already has. */
export function seedRoomList(rows: ListedRoomRow[], now = Date.now()) {
  roomList = { at: now, list: Promise.resolve(withoutDeleted({ ok: true, rows })) };
}

export function readRooms(now = Date.now()): Promise<RoomList> {
  if (roomList && now - roomList.at < ROOM_LIST_MS) return roomList.list;
  const list = clientQuery<{ workspaces: ListedRoomRow[] }>("/api/v1/workspaces")
    .then((result): RoomList => (result.ok && Array.isArray(result.data?.workspaces) ? withoutDeleted({ ok: true, rows: result.data.workspaces }) : { ok: false }))
    .catch((): RoomList => ({ ok: false }));
  const held = { at: now, list };
  roomList = held;
  void list.then((read) => {
    if (!read.ok && roomList === held) roomList = null;
  });
  return list;
}
