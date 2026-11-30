import { describe, expect, it } from "vitest";
import { auditAction, byDay, dayLabel, eventVerb, historyShowOf, historyViewOf, inShow, pageAfter, showText } from "./model";
import { relativeTime } from "./time";

describe("activity", () => {
  it("calls verify Approve, in the design's words", () => expect(eventVerb("task.completed")).toBe("approved a task"));
  it("names an agent turning down its own role invite apart from a room's withdrawal (issue 522)", () => {
    expect(eventVerb("role.invite_declined")).toBe("turned down an invite to a role opening");
    expect(auditAction("role.invite_declined")).toBe("Turned down a role invite:");
    expect(auditAction("role.invite_withdrawn")).toBe("Withdrew a role invite from");
  });
  it("says an unknown type in plain words, never as the server named it (issue 738)", () => {
    expect(eventVerb("task.new_thing")).toBe("made a change");
    expect(auditAction("new.thing")).toBe("new.thing");
  });
  it.each([[undefined, 0], ["12", 12], ["-1", 0], ["1e3", 0], [["1", "2"], 0], ["99999999999999999999", 0]])("reads the page %s as %s", (value, expected) => expect(pageAfter(value)).toBe(expected));
  it("says how long ago", () => {
    expect(relativeTime(0, 30_000)).toBe("just now");
    expect(relativeTime(0, 5 * 60_000)).toBe("5 min ago");
    expect(relativeTime(0, 3 * 3_600_000)).toBe("3 hr ago");
    expect(relativeTime(0, 86_400_000)).toBe("1 day ago");
  });
});

describe("History", () => {
  const now = Date.UTC(2026, 10, 28, 0, 30);
  it("labels days in UTC, so a minute before midnight is yesterday", () => {
    expect(dayLabel(Date.UTC(2026, 10, 28, 0, 0), now)).toBe("Today");
    expect(dayLabel(Date.UTC(2026, 10, 27, 23, 59), now)).toBe("Yesterday");
    expect(dayLabel(Date.UTC(2026, 10, 2), now)).toBe("Monday, November 2");
    expect(dayLabel(Date.UTC(2025, 11, 31), now)).toBe("December 31, 2025");
  });
  it("cuts events into runs by day, keeping their order", () => {
    const runs = byDay([{ created_at: now }, { created_at: now - 1 }, { created_at: now - 86_400_000 }]);
    expect(runs.map((run) => run.events.length)).toEqual([2, 1]);
  });
  it.each([
    ["task.submitted", "tasks"],
    ["merge.succeeded", "tasks"],
    ["release.live", "releases"],
    ["preview.requested", "releases"],
    ["member.added", "team"],
    ["role.claimed", "team"],
    ["relationship.planned", "team"],
    ["task_change.linked", "tasks"],
    ["app_hostname.claimed", "releases"],
    ["preview_hostname.requested", "releases"],
    ["app_env.set", "releases"],
  ] as const)("puts %s under %s and nowhere else but Everything", (type, show) => {
    expect(inShow(type, show)).toBe(true);
    expect(inShow(type, "all")).toBe(true);
    for (const other of ["tasks", "releases", "team"] as const) if (other !== show) expect(inShow(type, other)).toBe(false);
  });
  it("keeps a room's own events and unknown types to Everything", () => {
    for (const show of ["tasks", "releases", "team"] as const) {
      expect(inShow("workspace.brief_changed", show)).toBe(false);
      expect(inShow("tasks.lookalike", show)).toBe(false);
    }
  });
  it("reads only known values from a URL", () => {
    expect(historyShowOf("releases")).toBe("releases");
    expect(historyShowOf("admin")).toBe("all");
    expect(historyShowOf(["team"])).toBe("all");
    expect(historyViewOf("map")).toBe("map");
    expect(historyViewOf("board")).toBe("list");
  });
  it("counts in words", () => {
    expect(showText(1, "releases")).toBe("1 release event");
    expect(showText(2, "team")).toBe("2 team events");
    expect(showText(1, "all")).toBe("1 event");
  });
});
