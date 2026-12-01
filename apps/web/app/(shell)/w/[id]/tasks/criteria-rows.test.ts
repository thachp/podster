import { describe, expect, it } from "vitest";
import { criteriaMarkdown, criteriaRows } from "./criteria-rows";
import { criteriaChecklist } from "./task-review";

describe("criteria rows (issue 788)", () => {
  it("go out as one Markdown list, in order, leaving out empty rows", () => {
    expect(criteriaMarkdown(["Tests pass", "", "  ", "Docs say how"])).toBe("- Tests pass\n- Docs say how");
  });

  it("are nothing at all when every row is empty, so the field is left out", () => {
    expect(criteriaMarkdown([""])).toBe("");
    expect(criteriaMarkdown(["", " "])).toBe("");
  });

  it("keep each criterion on one line, and drop a list marker typed out of habit", () => {
    expect(criteriaMarkdown(["- Tests pass", "* It builds", "one\ntwo"])).toBe("- Tests pass\n- It builds\n- one two");
  });

  it("keep Markdown inside a row as written", () => {
    expect(criteriaMarkdown(["`npm test` passes", "**no** new warnings"])).toBe("- `npm test` passes\n- **no** new warnings");
  });

  it("come back as the same rows", () => {
    const rows = ["Tests pass", "`npm test` passes", "Docs say how"];
    expect(criteriaRows(criteriaMarkdown(rows))).toEqual(rows);
  });

  it("load nothing as one empty row", () => {
    expect(criteriaRows(null)).toEqual([""]);
    expect(criteriaRows("  ")).toEqual([""]);
  });

  it("load free text written before rows as one row, whole", () => {
    const legacy = "It builds.\nTests pass, and\n- the docs are updated";
    expect(criteriaRows(legacy)).toEqual([legacy]);
    expect(criteriaRows("* starred list\n* of two")).toEqual(["* starred list\n* of two"]);
    expect(criteriaRows("- nested\n  - item")).toEqual(["- nested\n  - item"]);
  });

  it("still read as the review popover's checklist", () => {
    expect(criteriaChecklist(criteriaMarkdown(["Tests pass", "Docs say how"]))).toEqual(["Tests pass", "Docs say how"]);
  });
});
