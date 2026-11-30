import { describe, expect, it } from "vitest";
import { bandOf, checkDraft, cycleQuery, cycleRefusal, cyclesOn, filterChoices, filterValue, groupByCycle, inSelection, newDraft, rangeText, selectionOf, whenText, workdays, type Cycle, type CyclesOn } from "./cycles-model";
import type { TaskSummary } from "./task-model";

const cycle = (id: string, start: string, end: string, over: Partial<Cycle> = {}): Cycle => ({ id, name: `Name ${id}`, goal: "", start_date: start, end_date: end, state: "upcoming", ended_at: null, unsettled: false, version: 1, counts: { tasks: 0, completed: 0, unfinished: 0 }, ...over });
const past = cycle("c1", "2026-11-16", "2026-11-20", { state: "past" });
const now = cycle("c2", "2026-11-23", "2026-12-04", { state: "current" });
const next = cycle("c3", "2026-12-07", "2026-12-11");
const read = (cycles: Cycle[] = [past, now, next]): CyclesOn => ({ enabled: true, today: "2026-11-30", timezone: "UTC", complete: true, can: { manage: true, switch: true }, cycles });
const task = (id: string, cycle_id: string | null) => ({ id, cycle_id }) as TaskSummary;

describe("the Cycle filter", () => {
  it("is nothing at all while cycles are off", () => {
    expect(cyclesOn({ enabled: false })).toBeNull();
    expect(cyclesOn(null)).toBeNull();
    expect(selectionOf("c1", null)).toEqual({ kind: "all" });
  });

  it("offers Current naming the running cycle, the others with (ended) after past ones, then No cycle and All", () => {
    expect(filterChoices(read())).toEqual([
      { value: "current", label: "Current · Name c2" },
      { value: "c1", label: "Name c1 (ended)" },
      { value: "c3", label: "Name c3" },
      { value: "none", label: "No cycle" },
      { value: "all", label: "All" },
    ]);
  });

  it("reads Current, and an unknown or running cycle's ID, as the running cycle", () => {
    expect(selectionOf("current", read())).toMatchObject({ kind: "cycle", cycle: { id: "c2" }, current: true });
    expect(selectionOf("cyc_gone", read())).toMatchObject({ kind: "cycle", cycle: { id: "c2" } });
    expect(filterValue("cyc_gone", read())).toBe("current");
    expect(filterValue("c2", read())).toBe("current");
    expect(filterValue("c1", read())).toBe("c1");
    expect(selectionOf("current", read([past, next]))).toEqual({ kind: "no-current" });
  });

  it("narrows tasks by the server's cycle_id, and asks the server the same", () => {
    const tasks = [task("a", "c2"), task("b", null), task("c", "c1")];
    const shown = (filter: string) => tasks.filter((t) => inSelection(t, selectionOf(filter, read()))).map((t) => t.id);
    expect(shown("current")).toEqual(["a"]);
    expect(shown("none")).toEqual(["b"]);
    expect(shown("all")).toEqual(["a", "b", "c"]);
    expect(tasks.filter((t) => inSelection(t, { kind: "no-current" }))).toEqual([]);
    expect(cycleQuery(selectionOf("c1", read()))).toBe("&cycle=c1");
    expect(cycleQuery(selectionOf("none", read()))).toBe("&cycle=none");
    expect(cycleQuery(selectionOf("all", read()))).toBe("");
  });
});

describe("dates", () => {
  it("counts Monday to Friday, both ends included", () => {
    expect(workdays("2026-11-30", "2026-12-04")).toBe(5);
    expect(workdays("2026-11-28", "2026-11-29")).toBe(0);
    expect(workdays("2026-11-27", "2026-11-30")).toBe(2);
  });

  it("words the strip's time as the demo does", () => {
    expect(whenText(now, "2026-11-30")).toBe("5 working days left");
    expect(whenText({ ...now, end_date: "2026-11-30" }, "2026-11-30")).toBe("1 working day left");
    expect(whenText(past, "2026-11-30")).toBe("Ended");
    expect(whenText(next, "2026-11-30")).toBe("Starts in 5 working days");
    expect(whenText({ ...next, start_date: "2026-11-30" }, "2026-11-28")).toBe("Starts Mon 30 Nov");
  });

  it("says a range with the month once when both ends share it", () => {
    expect(rangeText("2026-11-23", "2026-11-27")).toBe("Mon 23 – Fri 27 Nov");
    expect(rangeText("2026-11-30", "2026-12-04")).toBe("Mon 30 Nov – Fri 4 Dec");
  });

  it("starts a new cycle the Monday after the latest one ends, through that Friday", () => {
    expect(newDraft([past, now, next], "2026-11-30")).toMatchObject({ start_date: "2026-12-14", end_date: "2026-12-18" });
    expect(newDraft([], "2026-11-30")).toMatchObject({ start_date: "2026-12-07", end_date: "2026-12-11" });
  });

  it("clips a cycle's band to the drawing", () => {
    const first = Date.UTC(2026, 10, 25) / 86_400_000;
    expect(bandOf(now, first, 10)).toEqual({ from: 0, length: 10 });
    expect(bandOf(past, first, 10)).toBeNull();
    expect(bandOf(next, first, 20)).toEqual({ from: 12, length: 5 });
  });
});

describe("the New and Edit cycle sheet's checks", () => {
  const draft = (over = {}) => ({ name: "Busy Saturdays", goal: "", start_date: "2026-12-14", end_date: "2026-12-18", ...over });

  it("refuses an overlap in plain words, naming the cycle it clashes with", () => {
    expect(checkDraft(draft({ start_date: "2026-12-10" }), [past, now, next])).toBe("Cycles can't overlap. Name c3 runs Mon 7 – Fri 11 Dec.");
    // The cycle being edited can't clash with itself.
    expect(checkDraft(draft({ start_date: "2026-12-07", end_date: "2026-12-11" }), [next], "c3")).toBeNull();
  });

  it("refuses a missing name, an end before the start, and a cycle longer than 13 weeks", () => {
    expect(checkDraft(draft({ name: "  " }), [])).toBe("Give the cycle a name.");
    expect(checkDraft(draft({ end_date: "2026-12-01" }), [])).toBe("The end date has to be on or after the start date.");
    expect(checkDraft(draft({ end_date: "2027-03-30" }), [])).toBe("A cycle can run at most 91 days, which is 13 weeks.");
    expect(checkDraft(draft(), [past, now, next])).toBeNull();
  });

  it("names the server's clash from its details, by ID, and never shows the details as they are", () => {
    expect(cycleRefusal("cycle_overlap", 409, [next], { cycle_id: "c3", start_date: "2026-12-07", end_date: "2026-12-11" })).toBe("Cycles can't overlap. Name c3 runs Mon 7 – Fri 11 Dec.");
    expect(cycleRefusal("cycle_overlap", 409, [], { cycle_id: "cyc_x", start_date: "2026-12-07", end_date: "2026-12-11" })).toBe("Cycles can't overlap. Another cycle runs Mon 7 – Fri 11 Dec.");
    expect(cycleRefusal("cycle_overlap", 409, [], { start_date: "<b>", end_date: 3 })).toBe("Cycles can't overlap. Another cycle runs on some of those dates.");
    expect(cycleRefusal("cycles_off", 409, [])).toMatch(/^Nothing changed\. Cycles are off/);
    expect(cycleRefusal("not_allowed", 403, [])).toBe("Nothing changed. You can't change cycles here.");
    expect(cycleRefusal("unknown", 0, [])).toMatch(/can't tell whether this saved/);
  });
});

describe("the List under All", () => {
  it("groups by cycle, oldest first, with No cycle last and empty groups left out", () => {
    const groups = groupByCycle([task("a", "c3"), task("b", null), task("c", "c1"), task("d", "cyc_unlisted")], [next, past, now]);
    expect(groups.map((group) => [group.label, group.range, group.tasks.map((t) => t.id)])).toEqual([
      ["Name c1 (ended)", "Mon 16 – Fri 20 Nov", ["c"]],
      ["Name c3", "Mon 7 – Fri 11 Dec", ["a"]],
      ["No cycle", null, ["b", "d"]],
    ]);
  });
});
