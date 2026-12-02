import { describe, expect, it } from "vitest";
import type { Task } from "./task-model";
import { applyReviewFilter, ARCHIVED_QUERY, BOARD_QUERY, canceledChange, countText, inArchiveView, NEWEST_QUERY, REVIEW_QUERY, SHOW_CHOICES, groupStages, groupTasks, hrefWithChanges, isLimitedViewer, onBoard, progressOf, progressScope, readViewState, reviewChange, reviewsForMe, showChange, showValueOf, viewChange } from "./task-views";

const task = (id: string, status: string, reviewer = "per_me") => ({ id, status, reviewer }) as Task;
const statuses = (counts: Record<string, number>) => Object.entries(counts).flatMap(([status, count]) => Array.from({ length: count }, () => ({ status }) as Task));

describe("the URL's view state", () => {
  it.each([
    ["", { view: "list", reviewMine: false, showCanceled: false, archived: false }],
    ["view=list", { view: "list", reviewMine: false, showCanceled: false, archived: false }],
    ["view=board&review=mine&canceled=show", { view: "board", reviewMine: true, showCanceled: true, archived: false }],
    ["view=gantt&review=mine", { view: "gantt", reviewMine: true, showCanceled: false, archived: false }],
    ["view=chart&review=everyone&canceled=1&archived=1", { view: "list", reviewMine: false, showCanceled: false, archived: false }],
    ["view=board&archived=show", { view: "board", reviewMine: false, showCanceled: false, archived: true }],
  ])("reads %j", (query, expected) => {
    expect(readViewState(new URLSearchParams(query))).toEqual(expected);
  });

  it("changes only what it names, and keeps the selected task and anything else", () => {
    const search = new URLSearchParams("task=t1&utm=x&review=mine");
    expect(hrefWithChanges("/w/1/tasks", search, viewChange("board"))).toBe("/w/1/tasks?task=t1&utm=x&review=mine&view=board");
    expect(hrefWithChanges("/w/1/tasks", search, reviewChange(false))).toBe("/w/1/tasks?task=t1&utm=x");
    expect(hrefWithChanges("/w/1/tasks", new URLSearchParams("view=board"), viewChange("list"))).toBe("/w/1/tasks");
    expect(hrefWithChanges("/w/1/tasks", new URLSearchParams(), canceledChange(true))).toBe("/w/1/tasks?canceled=show");
  });

  it("the Show filter is one choice over the same two parameters, so old links keep working", () => {
    expect(showValueOf({ reviewMine: false, showCanceled: false })).toBe("all");
    expect(showValueOf({ reviewMine: true, showCanceled: true })).toBe("review");
    expect(showValueOf({ reviewMine: false, showCanceled: true })).toBe("canceled");
    const search = new URLSearchParams("task=t1&review=mine");
    expect(hrefWithChanges("/w/1/tasks", search, showChange("canceled"))).toBe("/w/1/tasks?task=t1&canceled=show");
    expect(hrefWithChanges("/w/1/tasks", new URLSearchParams("canceled=show"), showChange("review"))).toBe("/w/1/tasks?review=mine");
    expect(hrefWithChanges("/w/1/tasks", new URLSearchParams("canceled=show&view=board"), showChange("all"))).toBe("/w/1/tasks?view=board");
  });

  it("Archived is a fourth Show choice (issue 833), on its own parameter, and every other choice clears it", () => {
    expect(SHOW_CHOICES.map((choice) => choice.label)).toEqual(["All but canceled", "Needs my review", "Including canceled", "Archived"]);
    expect(showValueOf({ reviewMine: false, showCanceled: false, archived: true })).toBe("archived");
    expect(hrefWithChanges("/w/1/tasks", new URLSearchParams("view=board&canceled=show"), showChange("archived"))).toBe("/w/1/tasks?view=board&archived=show");
    expect(hrefWithChanges("/w/1/tasks", new URLSearchParams("archived=show&task=t1"), showChange("all"))).toBe("/w/1/tasks?task=t1");
  });

  it("the Board reads without archived tasks, and the Archived filter asks for only them; other reads keep them", () => {
    expect(BOARD_QUERY).toBe("&order=newest&archived=exclude");
    expect(ARCHIVED_QUERY).toBe("&order=newest&archived=only");
    expect(NEWEST_QUERY).toBe("&order=newest");
    expect(REVIEW_QUERY).not.toContain("archived");
  });

  it("the Archived view holds only archived tasks, and every other view none, by each task's own answer", () => {
    const rows = [{ id: "a", archived_at: 5 }, { id: "b", archived_at: null }, { id: "c" }];
    expect(inArchiveView(rows, true).map((t) => t.id)).toEqual(["a"]);
    expect(inArchiveView(rows, false).map((t) => t.id)).toEqual(["b", "c"]);
  });
});

describe("filters and groups", () => {
  it("needs my review means submitted, with me as reviewer", () => {
    const tasks = [task("a", "submitted"), task("b", "submitted", "per_x"), task("c", "accepted")];
    expect(applyReviewFilter(tasks, { reviewMine: true }, "per_me").map((t) => t.id)).toEqual(["a"]);
    expect(applyReviewFilter(tasks, { reviewMine: false }, "per_me")).toBe(tasks);
  });

  it("the board hides canceled tasks until asked", () => {
    const tasks = [task("a", "canceled"), task("b", "open")];
    expect(onBoard(tasks, { showCanceled: false }).map((t) => t.id)).toEqual(["b"]);
    expect(onBoard(tasks, { showCanceled: true })).toBe(tasks);
  });

  it("the board's four stages are labels over the kernel's states, in order, empty ones too, and tasks in the order they were read", () => {
    const groups = groupStages([task("new", "open"), task("old", "open"), task("o", "offered"), task("a", "accepted"), task("s", "submitted"), task("c", "completed"), task("x", "canceled")], false);
    expect(groups.map((g) => g.label)).toEqual(["Planned", "Being built", "Your review", "Done"]);
    expect(groups.map((g) => g.tasks.map((t) => t.id))).toEqual([["new", "old"], ["o", "a"], ["s"], ["c"]]);
    expect(groupStages([], false).every((g) => g.tasks.length === 0)).toBe(true);
  });

  it("canceled is a fifth stage only when asked", () => {
    expect(groupStages([task("x", "canceled")], true).at(-1)).toMatchObject({ label: "Canceled", tasks: [{ id: "x" }] });
  });

  it("a state this code doesn't know yet gets its own group, rather than vanishing", () => {
    expect(groupStages([task("a", "paused")], false).at(-1)).toMatchObject({ label: "Unknown state", tasks: [{ id: "a" }] });
    expect(groupStages([task("a", "open")], false)).toHaveLength(4);
    expect(groupTasks([task("a", "paused")]).at(-1)).toMatchObject({ label: "Unknown state", tasks: [{ id: "a" }] });
  });

  it("only a submission the server names me reviewer of waits on me, never the state alone", () => {
    expect(reviewsForMe(task("a", "submitted"), "per_me")).toBe(true);
    expect(reviewsForMe(task("a", "submitted", "per_x"), "per_me")).toBe(false);
    expect(reviewsForMe(task("a", "accepted"), "per_me")).toBe(false);
  });

  it("a partial count says so", () => {
    expect(countText(3, false)).toBe("3");
    expect(countText(3, true)).toBe("3 loaded");
  });
});

describe("progress", () => {
  it("is the spec's fixture: 3 of 8, rounding 37.5% up", () => {
    expect(progressOf(statuses({ completed: 3, submitted: 1, accepted: 2, offered: 1, open: 1 }))).toEqual({ completed: 3, active: 8, percent: 38 });
  });

  it("leaves canceled tasks out of both sides", () => {
    expect(progressOf(statuses({ completed: 1, open: 1, canceled: 5 }))).toEqual({ completed: 1, active: 2, percent: 50 });
  });

  it("no tasks in scope has no percentage, rather than 100%", () => {
    expect(progressOf([])).toEqual({ completed: 0, active: 0, percent: null });
    expect(progressOf(statuses({ canceled: 2 })).percent).toBeNull();
  });

  it("only approved work counts", () => {
    expect(progressOf(statuses({ submitted: 3 })).completed).toBe(0);
  });

  it("names its scope, keeping a filter apart from what the viewer may see", () => {
    expect(progressScope({ filtered: false, limited: false })).toBe("Progress");
    expect(progressScope({ filtered: true, limited: false })).toBe("Progress for filtered tasks");
    expect(progressScope({ filtered: false, limited: true })).toBe("Progress for tasks you can see");
    expect(progressScope({ filtered: true, limited: true })).toBe("Progress for filtered tasks you can see");
  });

  it.each([["owner", false], ["admin", false], ["member", false], ["guest", true], [undefined, true]])("a %s viewer: limited is %s", (role, limited) => {
    expect(isLimitedViewer(role)).toBe(limited);
  });
});
