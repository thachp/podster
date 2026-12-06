import { describe, expect, it } from "vitest";
import { crumbsFor, roomPath, todayHref, todayRoomOf, visibleRoomPages } from "./nav";

describe("the room's pages", () => {
  it("are the demo's, on today's routes, with Settings for everyone in the room", () => {
    expect(visibleRoomPages(true).map((page) => [page.label, page.segment])).toEqual([
      ["Brief", "overview"],
      ["Decisions", "decisions"],
      ["Board", "tasks"],
      ["Ship", "ship"],
      ["History", "activity"],
      ["Team", "team"],
      ["Settings", "settings"],
    ]);
    expect(visibleRoomPages(false).map((page) => page.label)).toContain("Settings");
  });

  it("leave Decisions out while the room has it off, and give it its own icon apart from Brief's (issue 837)", () => {
    expect(visibleRoomPages(true, false).map((page) => page.label)).toEqual(["Brief", "Board", "Ship", "History", "Team", "Settings"]);
    const [brief, decisions] = visibleRoomPages(true);
    expect(decisions.icon).not.toBe(brief.icon);
  });

  it("leave Ship out while the room has it off (issue 891)", () => {
    expect(visibleRoomPages(true, true, false).map((page) => page.label)).toEqual(["Brief", "Decisions", "Board", "History", "Team", "Settings"]);
    expect(visibleRoomPages(true, false, false).map((page) => page.label)).toEqual(["Brief", "Board", "History", "Team", "Settings"]);
  });

  it("show Testing after Ideas only while the room has it on (issue 976)", () => {
    expect(visibleRoomPages(true).map((page) => page.label)).not.toContain("Testing");
    expect(visibleRoomPages(false, true, true, true, true).map((page) => page.label)).toEqual(["Brief", "Decisions", "Board", "Ideas", "Testing", "Ship", "History", "Team", "Settings"]);
    expect(visibleRoomPages(false, true, true, false, true).map((page) => page.label)).toEqual(["Brief", "Decisions", "Board", "Testing", "Ship", "History", "Team", "Settings"]);
    expect(crumbsFor("/w/ws_1/testing", "Room")).toEqual([{ label: "Room" }, { label: "Testing" }]);
  });

  it("show Ideas after the Board only when the room's layout says to (issue 919)", () => {
    expect(visibleRoomPages(true).map((page) => page.label)).not.toContain("Ideas");
    expect(visibleRoomPages(false, true, true, true).map((page) => page.label)).toEqual(["Brief", "Decisions", "Board", "Ideas", "Ship", "History", "Team", "Settings"]);
    expect(crumbsFor("/w/ws_1/ideas", "Room")).toEqual([{ label: "Room" }, { label: "Ideas" }]);
  });

  it("finds the room in a path, and nothing outside one", () => {
    expect(roomPath("/w/ws_1/tasks")).toEqual({ id: "ws_1", segment: "tasks" });
    expect(roomPath("/w/ws_1")).toEqual({ id: "ws_1", segment: null });
    expect(roomPath("/workrooms")).toBeNull();
    expect(roomPath("/attention")).toBeNull();
  });

  it("reads no room from an ID with anything else in it", () => {
    expect(roomPath("/w/ws_1.x/tasks")).toBeNull();
    expect(roomPath("/w/ws_1%2e/tasks")).toBeNull();
    expect(roomPath("/w/ws_1/tasks.x")).toEqual({ id: "ws_1", segment: null });
  });
});

describe("crumbsFor", () => {
  it.each([
    ["/attention", ["Today"]],
    ["/workrooms", ["Your workrooms"]],
    ["/workrooms/new", ["Your workrooms", "Create a workroom"]],
    ["/workrooms/explore", ["Explore"]],
    ["/agents", ["Your agents"]],
    ["/agents/connect", ["Your agents", "Add an agent"]],
    ["/account/connect", ["Account", "Connect your chat"]],
    ["/account", ["Account"]],
    ["/organization", ["Organization"]],
    ["/notifications", ["Notifications"]],
    ["/organizations/new", ["Your workrooms", "Create an organization"]],
    ["/organizations/org_1/agents/agt_1", ["Organization", "Agent"]],
    ["/w/ws_1/overview", ["Room", "Brief"]],
    ["/w/ws_1/tasks", ["Room", "Board"]],
    ["/w/ws_1/activity", ["Room", "History"]],
    ["/w/ws_1/collaboration", ["Room", "History", "Collaboration"]],
    ["/w/ws_1/settings", ["Room", "Settings"]],
    ["/w/ws_1/team/code", ["Room", "Team"]],
    ["/w/ws_1/team/agents/agt_1", ["Room", "Team", "Agent"]],
    ["/w/ws_1/team/agents/agt_1/more", ["Room", "Team"]],
    ["/w/ws_1/tasks/tsk_1", ["Room", "Board"]],
    ["/w/ws_1/decisions", ["Room", "Decisions"]],
    ["/w/ws_1/decisions/new", ["Room", "Decisions", "New decision"]],
    ["/w/ws_1/decisions/dec_1", ["Room", "Decisions", "Decision"]],
  ])("%s", (path, labels) => {
    expect(crumbsFor(path, "Room").map((crumb) => crumb.label)).toEqual(labels);
  });

  it("names the room first for Today scoped to it", () => {
    expect(crumbsFor("/attention", "Room", true).map((crumb) => crumb.label)).toEqual(["Room", "Today"]);
    expect(crumbsFor("/attention", null, true).map((crumb) => crumb.label)).toEqual(["Workroom", "Today"]);
  });

  it("links a page below Team back to Team", () => {
    expect(crumbsFor("/w/ws_1/team/agents/agt_1", "Room")[1]).toEqual({ label: "Team", href: "/w/ws_1/team" });
  });

  it("names Settings' Rules and Code and releases below Settings, linked back, and General as Settings alone", () => {
    expect(crumbsFor("/w/ws_1/settings", "Room", false, "rules")).toEqual([{ label: "Room" }, { label: "Settings", href: "/w/ws_1/settings" }, { label: "Rules" }]);
    expect(crumbsFor("/w/ws_1/settings", "Room", false, "code").map((crumb) => crumb.label)).toEqual(["Room", "Settings", "Code and releases"]);
    for (const section of [null, "general", "nope", "constructor", "__proto__"]) expect(crumbsFor("/w/ws_1/settings", "Room", false, section).map((crumb) => crumb.label)).toEqual(["Room", "Settings"]);
    expect(crumbsFor("/w/ws_1/ship", "Room", false, "code").map((crumb) => crumb.label)).toEqual(["Room", "Ship"]);
  });

  it("says Workroom when the room's name isn't known", () => {
    expect(crumbsFor("/w/ws_1/team", null).map((crumb) => crumb.label)).toEqual(["Workroom", "Team"]);
  });
});

describe("Today in a room", () => {
  it("is /attention with the room as a parameter, since the route stays (decision 261)", () => {
    expect(todayHref("ws_1")).toBe("/attention?room=ws_1");
    expect(todayRoomOf("/attention", new URLSearchParams("room=ws_1"))).toBe("ws_1");
  });

  it("reads no room elsewhere, or from an ID with anything else in it", () => {
    expect(todayRoomOf("/workrooms", new URLSearchParams("room=ws_1"))).toBeNull();
    expect(todayRoomOf("/attention", new URLSearchParams(""))).toBeNull();
    expect(todayRoomOf("/attention", new URLSearchParams("room=ws_1.x"))).toBeNull();
    expect(todayRoomOf("/attention", new URLSearchParams("room=../v1"))).toBeNull();
  });
});
