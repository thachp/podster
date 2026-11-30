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

/** For an organization switch, for tests, and for a list that failed: the next open asks again. */
export const forgetRoomList = () => {
  roomList = null;
};

/** The shell's server read, so the browser doesn't ask for what the render already has. */
export function seedRoomList(rows: ListedRoomRow[], now = Date.now()) {
  roomList = { at: now, list: Promise.resolve({ ok: true, rows }) };
}

export function readRooms(now = Date.now()): Promise<RoomList> {
  if (roomList && now - roomList.at < ROOM_LIST_MS) return roomList.list;
  const list = clientQuery<{ workspaces: ListedRoomRow[] }>("/api/v1/workspaces")
    .then((result): RoomList => (result.ok && Array.isArray(result.data?.workspaces) ? { ok: true, rows: result.data.workspaces } : { ok: false }))
    .catch((): RoomList => ({ ok: false }));
  const held = { at: now, list };
  roomList = held;
  void list.then((read) => {
    if (!read.ok && roomList === held) roomList = null;
  });
  return list;
}
