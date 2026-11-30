import { describe, expect, it } from "vitest";
import { defaultRoom, lastRoomOf, menuGroups, type MenuOrg } from "./workroom-menu";

const orgs: MenuOrg[] = [
  { id: "org_t", name: "Team", personal: false, role: "admin" },
  { id: "org_p", name: "Pat", personal: true, role: "admin" },
];
const row = (id: string, org_id: string | undefined, status = "active") => ({ workspace_id: id, workspace_name: id, role: "owner", status, org_id });

describe("the switcher's groups", () => {
  it("puts Personal first, keeps every organization even when empty, and leaves rows naming no known organization apart", () => {
    const groups = menuGroups([row("ws_t", "org_t"), row("ws_x", "org_gone"), row("ws_u", undefined)], orgs);
    expect(groups.map((group) => (group.kind === "org" ? [group.org.id, group.rooms.map((r) => r.workspace_id)] : [group.kind, group.rooms.map((r) => r.workspace_id)]))).toEqual([
      ["org_p", []],
      ["org_t", ["ws_t"]],
      ["other", ["ws_x", "ws_u"]],
    ]);
  });

  it("keeps under Personal only the rooms its member owns, and lists the rest counted there as other organizations'", () => {
    const groups = menuGroups([row("ws_mine", "org_p"), { ...row("ws_inv", "org_p"), role: "member" }, { ...row("ws_tm", "org_t"), role: "member" }], orgs);
    expect(groups.map((group) => (group.kind === "org" ? [group.org.id, group.rooms.map((r) => r.workspace_id)] : [group.kind, group.rooms.map((r) => r.workspace_id)]))).toEqual([
      ["org_p", ["ws_mine"]],
      // A team's group keeps its members' rooms: the listing can't say which another organization owns.
      ["org_t", ["ws_tm"]],
      ["external", ["ws_inv"]],
    ]);
  });
});

describe("the room the Sidebar shows outside a room", () => {
  const rows = [row("ws_t", "org_t"), row("ws_a", "org_p", "archived"), row("ws_b", "org_p"), row("ws_c", "org_p")];

  it("is the last room when it's Personal's", () => {
    expect(defaultRoom(rows, orgs, "ws_c")?.workspace_id).toBe("ws_c");
    expect(defaultRoom(rows, orgs, "ws_a")?.workspace_id).toBe("ws_a");
  });

  it("is otherwise Personal's first active room, never another organization's", () => {
    expect(defaultRoom(rows, orgs, "ws_t")?.workspace_id).toBe("ws_b");
    expect(defaultRoom(rows, orgs, null)?.workspace_id).toBe("ws_b");
    expect(defaultRoom([row("ws_a", "org_p", "archived")], orgs, null)?.workspace_id).toBe("ws_a");
  });

  it("is never a room counted under Personal that the person doesn't own, even their last", () => {
    const invited = { ...row("ws_inv", "org_p"), role: "admin" };
    expect(defaultRoom([invited, ...rows], orgs, "ws_inv")?.workspace_id).toBe("ws_b");
    expect(defaultRoom([invited], orgs, null)).toBeNull();
  });

  it("is none when Personal has no rooms or isn't known", () => {
    expect(defaultRoom([row("ws_t", "org_t")], orgs, "ws_t")).toBeNull();
    expect(defaultRoom(rows, orgs.filter((org) => !org.personal), null)).toBeNull();
  });

  it("takes from the cookie only an ID of a room's shape", () => {
    expect(lastRoomOf("ws_1")).toBe("ws_1");
    for (const value of ["../x", "ws 1", "", null, undefined, "a".repeat(129)]) expect(lastRoomOf(value)).toBeNull();
  });
});
