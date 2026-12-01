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

  it("drop a list marker typed out of habit", () => {
    expect(criteriaMarkdown(["- Tests pass", "* It builds"])).toBe("- Tests pass\n- It builds");
  });

  it("keep every line of a row loaded from older text, as the item's continuation lines", () => {
    expect(criteriaMarkdown(["one\ntwo\n\nthree", "four"])).toBe("- one\n  two\n\n  three\n- four");
    expect(criteriaRows("- one\n  two\n\n  three\n- four")).toEqual(["one\ntwo\n\nthree", "four"]);
  });

  it("keep Markdown inside a row as written", () => {
    expect(criteriaMarkdown(["`npm test` passes", "**no** new warnings"])).toBe("- `npm test` passes\n- **no** new warnings");
  });

  it("read `- - foo` as `foo`, so a list written from it loads back as the rows that write it", () => {
    expect(criteriaMarkdown(["- - foo", "* + bar"])).toBe("- foo\n- bar");
    expect(criteriaRows("- foo\n- bar")).toEqual(["foo", "bar"]);
  });

  it("always load a list they wrote back as rows that write the same list", () => {
    const pieces = ["", " ", "-", "- ", "- - ", "* ", "+\t", "foo", "`x`", "\n", "  ", "1. ", "[ ] ", "\t"];
    let seed = 7;
    const pick = () => pieces[(seed = (seed * 1103515245 + 12345) % 2147483648) % pieces.length];
    for (let run = 0; run < 500; run++) {
      const rows = Array.from({ length: 1 + (run % 4) }, () => Array.from({ length: 1 + (run % 5) }, pick).join(""));
      const written = criteriaMarkdown(rows);
      const loaded = criteriaRows(written);
      expect(criteriaMarkdown(loaded)).toBe(written);
      expect(criteriaRows(criteriaMarkdown(loaded))).toEqual(loaded);
      if (written !== "") expect(loaded).toHaveLength(rows.filter((row) => criteriaMarkdown([row]) !== "").length);
    }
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
    expect(criteriaRows("- a\n- b\ntrailing")).toEqual(["- a\n- b\ntrailing"]);
    expect(criteriaRows("-  two spaces")).toEqual(["-  two spaces"]);
    expect(criteriaRows("1. first\n2. second")).toEqual(["1. first\n2. second"]);
    // A nested list is one item with its continuation lines, which writes back exactly as it was.
    expect(criteriaMarkdown(criteriaRows("- nested\n  - item"))).toBe("- nested\n  - item");
  });

  it("still read as the review popover's checklist", () => {
    expect(criteriaChecklist(criteriaMarkdown(["Tests pass", "Docs say how"]))).toEqual(["Tests pass", "Docs say how"]);
  });
});
