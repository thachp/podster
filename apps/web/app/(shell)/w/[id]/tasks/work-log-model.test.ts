import { describe, expect, it } from "vitest";
import { explainWorkLog, itemCount, itemProblem, logPath, offers, summaryOf, withItem, withoutItem, type Reported } from "./work-log-model";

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

  it("offers review only on a draft, withdraw only to whoever shared it, and remove to the owner and admins", () => {
    expect(offers({ state: "draft", shared_by: null }, "per_me", "member", false).review).toBe(true);
    expect(offers({ state: "draft", shared_by: null }, "per_me", "member", true).review).toBe(false);
    expect(offers({ state: "shared", shared_by: "per_me" }, "per_me", "member", false)).toEqual({ review: false, withdraw: true, remove: false });
    expect(offers({ state: "shared", shared_by: "per_ctl" }, "per_me", "owner", false)).toEqual({ review: false, withdraw: false, remove: true });
    expect(offers({ state: "shared", shared_by: "per_ctl" }, "per_me", "admin", true).remove).toBe(true);
    expect(offers({ state: "removed", shared_by: "per_ctl" }, "per_me", "owner", false)).toEqual({ review: false, withdraw: false, remove: false });
  });

  it("explains the work log's refusals, and leaves others to the shared wording", () => {
    for (const code of ["work_log_not_found", "work_log_closed", "work_log_secret", "invalid_transition", "not_allowed", "invalid_argument"]) expect(explainWorkLog(code), code).toBeTruthy();
    expect(explainWorkLog("workspace_archived")).toBeNull();
  });

  it("builds the log's path with each ID encoded", () => {
    expect(logPath("ws_1", "tsk/1", 2)).toBe("/api/v1/workspaces/ws_1/tasks/tsk%2F1/submissions/2/work-log");
  });
});
