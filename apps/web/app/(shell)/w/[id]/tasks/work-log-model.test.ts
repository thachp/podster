import { describe, expect, it } from "vitest";
import { checksLine, editBody, excerptsOf, explainWorkLog, hiddenCount, hiddenNote, isEdited, itemCount, itemProblem, logPath, lostControl, offers, overseenLogPath, plainExcerpt, summaryOf, withItem, withoutExcerpt, withoutItem, type Reported } from "./work-log-model";

// A submission's Agent work log (issue 980): the demo's words and what the page offers. The room decides; these only word it.

const LISTS: Reported = { instructions: ["Read the brief."], choices: ["Kept it short."], checked: [], unverified: ["No phone check."] };

describe("the work log model", () => {
  it("words each state as the demo does, never implying a transcript", () => {
    expect(summaryOf({ state: "none", source: null })).toBe("Not provided");
    expect(summaryOf({ state: "shared", source: "runner" })).toBe("Drafted by Runner, reviewed by its owner");
    expect(summaryOf({ state: "withdrawn", source: "mcp" })).toBe("Withdrawn");
    expect(summaryOf({ state: "removed", source: "mcp" })).toBe("Removed");
    expect(summaryOf({ state: "draft", source: "mcp" })).toContain("only you and the agent");
  });

  it("edits and removes one item, and counts what stays", () => {
    expect(withItem(LISTS, "choices", 0, "Kept it to one page.").choices).toEqual(["Kept it to one page."]);
    expect(withoutItem(LISTS, "unverified", 0).unverified).toEqual([]);
    expect(itemCount(LISTS)).toBe(3);
    expect(itemCount(withoutItem(LISTS, "instructions", 0))).toBe(2);
  });

  it("checks an edited item as the server will, and leaves the rest to it", () => {
    expect(itemProblem("  ")).toMatch(/Write something/);
    expect(itemProblem("x".repeat(281))).toMatch(/280/);
    expect(itemProblem("é".repeat(280))).toBeNull();
    expect(itemProblem("two\nlines")).toMatch(/one line/);
    expect(itemProblem("Fine.")).toBeNull();
  });

  it("offers only what the read's you allows, stops review in an archived room, and never moves an ended log", () => {
    const all = { review: true, withdraw: true, remove: true };
    expect(offers({ state: "draft", you: all }, false)).toEqual({ review: true, withdraw: false, remove: false });
    expect(offers({ state: "draft", you: all }, true).review).toBe(false);
    expect(offers({ state: "shared", you: all }, true)).toEqual({ review: false, withdraw: true, remove: true });
    expect(offers({ state: "shared", you: { review: false, withdraw: false, remove: false } }, false)).toEqual({ review: false, withdraw: false, remove: false });
    expect(offers({ state: "removed", you: all }, false)).toEqual({ review: false, withdraw: false, remove: false });
    expect(lostControl({ state: "draft", you: { review: false, withdraw: false, remove: false } })).toBe(true);
    expect(lostControl({ state: "draft", you: all })).toBe(false);
    expect(lostControl({ state: "shared", you: { review: false, withdraw: true, remove: false } })).toBe(false);
  });

  it("words the checks Podster observed, and reads edit marks by list and item", () => {
    const counts = (success: number, failure: number, pending: number) => ({ success, failure, pending });
    expect(checksLine(true, null)).toBe("None for this task");
    expect(checksLine(false, null)).toBe("None observed for this commit");
    expect(checksLine(false, { state: "success", counts: counts(14, 0, 0), observed_at: 1 })).toBe("14 passed");
    expect(checksLine(false, { state: "failure", counts: counts(3, 1, 2), observed_at: 1 })).toBe("1 failed, 3 passed, 2 still running");
    expect(checksLine(false, { state: "pending", counts: counts(0, 0, 4), observed_at: 1 })).toBe("4 still running");
    expect(checksLine(false, { state: "none", counts: counts(0, 0, 0), observed_at: 1 })).toBe("None on this commit");
    const edited = { instructions: [false, true], choices: [], checked: [], unverified: [] };
    expect(isEdited(edited, "instructions", 1)).toBe(true);
    expect(isEdited(edited, "instructions", 0)).toBe(false);
    expect(isEdited(edited, "choices", 0)).toBe(false);
    expect(isEdited(null, "instructions", 1)).toBe(false);
    expect(overseenLogPath("ws 1", "agt_a", "tsk_1", 2)).toBe("/api/v1/workspaces/ws%201/agents/agt_a/tasks/tsk_1/submissions/2/work-log");
  });

  it("explains the work log's refusals, and leaves others to the shared wording", () => {
    for (const code of ["work_log_not_found", "work_log_closed", "work_log_secret", "invalid_transition", "not_allowed", "invalid_argument"]) expect(explainWorkLog(code), code).toBeTruthy();
    expect(explainWorkLog("workspace_archived")).toBeNull();
  });

  it("builds the log's path with each ID encoded", () => {
    expect(logPath("ws_1", "tsk/1", 2)).toBe("/api/v1/workspaces/ws_1/tasks/tsk%2F1/submissions/2/work-log");
  });

  it("reads excerpts defensively, and always sends them back with an edit (ruling 115)", () => {
    expect(excerptsOf({ excerpts: null })).toEqual([]);
    expect(excerptsOf({ excerpts: ["One.", 7 as unknown as string, "Two."] })).toEqual(["One.", "Two."]);
    expect(withoutExcerpt(["One.", "Two.", "Three."], 1)).toEqual(["One.", "Three."]);
    expect(editBody(4, LISTS, [])).toEqual({ version: 4, ...LISTS, excerpts: [] });
    expect(editBody(4, LISTS, ["One."]).excerpts).toEqual(["One."]);
  });

  it("keeps an excerpt's line breaks and drops hidden characters", () => {
    expect(plainExcerpt(" First line\r\nsecond\u202Eline\u0007 ")).toBe("First line\nsecondline");
    expect(plainExcerpt("<b>x</b>")).toBe("<b>x</b>");
  });

  it("turns a tab into a space, so words don't fuse", () => {
    expect(plainExcerpt("a\tb")).toBe("a b");
    expect(hiddenCount("a\tb\r\nc")).toBe(0);
  });

  it("counts and marks the hidden characters the display leaves out", () => {
    // A Unicode tag character (two UTF-16 units, one character), a bidi override, a zero-width space and a bell.
    const text = "Keep\u{E0041} it\u202E short\u200B\u0007";
    expect(plainExcerpt(text)).toBe("Keep it short");
    expect(hiddenCount(text)).toBe(4);
    expect(hiddenNote(text)).toBe("Contains 4 hidden characters");
    expect(hiddenNote("x\u200By")).toBe("Contains 1 hidden character");
    // Joiners some scripts need are kept, and not counted.
    expect(hiddenCount("\u0645\u200C\u06CC")).toBe(0);
    expect(hiddenNote("Plain.")).toBeNull();
  });
});
