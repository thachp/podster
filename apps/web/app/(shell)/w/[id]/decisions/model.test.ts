import { describe, expect, it } from "vitest";
import { categoryOf, linesOf, missingFieldsToAccept, missingToAccept, nextStatuses, templateOf } from "./model";

describe("the decision model", () => {
  it("offers only the lifecycle's own moves", () => {
    expect(nextStatuses("proposed")).toEqual(["accepted", "rejected"]);
    expect(nextStatuses("accepted")).toEqual(["deprecated", "superseded"]);
    expect(nextStatuses("deprecated")).toEqual(["superseded"]);
    // Reopening is the only move back (ruling 12).
    expect(nextStatuses("rejected")).toEqual(["proposed"]);
    expect(nextStatuses("superseded")).toEqual([]);
  });

  it("gives an ADR the full template and the others the lean one", () => {
    expect(templateOf("architecture").map((field) => field.field)).toEqual(["context", "drivers", "options", "outcome", "rationale", "consequences"]);
    for (const lean of ["product", "delivery"] as const) expect(templateOf(lean).map((field) => field.field)).toEqual(["context", "outcome", "rationale", "consequences"]);
    expect(categoryOf("delivery")).toBe("delivery");
    expect(categoryOf("nonsense")).toBe("architecture");
    expect(categoryOf(["product"])).toBe("architecture");
  });

  it("names what accepting still needs, in the template's words", () => {
    const empty = { context: "", drivers: "", options: "", outcome: "", rationale: "  ", consequences: "x" };
    expect(missingToAccept({ ...empty, category: "architecture" })).toEqual(["Decision outcome", "Why it wins"]);
    expect(missingToAccept({ ...empty, category: "product" })).toEqual(["Choice", "Rationale"]);
    expect(missingFieldsToAccept(empty)).toEqual(["outcome", "rationale"]);
  });

  it("turns a box into one trimmed entry a line, without blanks or repeats", () => {
    expect(linesOf(" Owner \n\nArchitect agent\r\nOwner\n")).toEqual(["Owner", "Architect agent"]);
  });
});
