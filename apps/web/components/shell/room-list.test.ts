import { beforeEach, describe, expect, it, vi } from "vitest";
import { forgetDeletedRoom, forgetDeletedRoomsForTests, forgetRoomList, readRooms, seedRoomList, withoutDeleted, type RoomList } from "./room-list";

const rows = [
  { workspace_id: "ws_1", workspace_name: "Billing" },
  { workspace_id: "ws_2", workspace_name: "Notes" },
];
const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ workspaces: rows }), { headers: { "content-type": "application/json" } }));

beforeEach(() => {
  forgetRoomList();
  forgetDeletedRoomsForTests();
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
});

describe("the shared room list after a delete (issue 792)", () => {
  it("forgets the kept list, and leaves the deleted room out of the next read even while the listing still has it", async () => {
    seedRoomList(rows);
    expect(await readRooms()).toEqual({ ok: true, rows });
    expect(fetchMock).not.toHaveBeenCalled();
    forgetDeletedRoom("ws_1");
    expect(await readRooms()).toEqual({ ok: true, rows: [rows[1]] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // A seed from a later render that still lists it doesn't bring it back.
    seedRoomList(rows);
    expect(await readRooms()).toEqual({ ok: true, rows: [rows[1]] });
  });

  it("hands back the same list when nothing in it was deleted, and leaves a failure alone", () => {
    const list: RoomList = { ok: true, rows };
    expect(withoutDeleted(list)).toBe(list);
    forgetDeletedRoom("ws_other");
    expect(withoutDeleted(list)).toBe(list);
    expect(withoutDeleted({ ok: false })).toEqual({ ok: false });
    expect(withoutDeleted(null)).toBeNull();
  });
});
