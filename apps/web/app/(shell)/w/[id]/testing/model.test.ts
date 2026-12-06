import { describe, expect, it } from "vitest";
import { draftProblem, explainTesting, followUpTemplate, knownVersions, newDraft, reportBody, splitCriteria, statusMeaning, statusText, targetLabel } from "./model";
import { showOf, statusFor, testingHref } from "./page-model";

const SHA = "a1".repeat(20);
const MERGE = "b2".repeat(20);

describe("splitCriteria, as crates/core splits them", () => {
  it("takes each top-level list item with the indented lines under it, and leaves text outside the list out", () => {
    expect(splitCriteria("- Orders save after a reload\n- The list shows newest first\n  on every screen\n\nNotes outside the list aren't items.")).toEqual(["Orders save after a reload", "The list shows newest first\non every screen"]);
    expect(splitCriteria("1. One\r\n2) Two\r\n+ Three")).toEqual(["One", "Two", "Three"]);
    // A blank line inside an item keeps it open when the next line is indented.
    expect(splitCriteria("* One\n\n  more of one\n* Two")).toEqual(["One\nmore of one", "Two"]);
  });

  it("takes each non-blank line without a list, and nothing for absent or blank criteria", () => {
    expect(splitCriteria("Works offline\n\n  Loads fast  ")).toEqual(["Works offline", "Loads fast"]);
    expect(splitCriteria(null)).toEqual([]);
    expect(splitCriteria("  \n ")).toEqual([]);
    // Ten digits isn't a list marker.
    expect(splitCriteria("1234567890. x")).toEqual(["1234567890. x"]);
  });
});

describe("the versions a reporter may name", () => {
  it("offers the merge, each submission's commit and each submission, newest first, and nothing typed in", () => {
    const versions = knownVersions({ submissions: [{ submission_no: 1, commit_sha: SHA }, { submission_no: 2, commit_sha: null }], change: { merge_state: "succeeded", merge_sha: MERGE } });
    expect(versions.map((v) => [v.label, v.sub])).toEqual([
      ["Commit b2b2b2b", "this task's merge"],
      ["Commit a1a1a1a", "submission 1"],
      ["Submission 2", "no commit"],
      ["Submission 1", "commit a1a1a1a"],
    ]);
    expect(knownVersions({ submissions: [], change: { merge_state: "requested", merge_sha: MERGE } })).toEqual([]);
  });
});

describe("a draft report", () => {
  const versions = knownVersions({ submissions: [{ submission_no: 1, commit_sha: SHA }] });
  it("needs a result for every item, an overall that agrees, and notes when blocked", () => {
    const draft = newDraft(2, versions);
    expect(draftProblem(draft, versions)).toBe("Pick a result for every item.");
    const filled = { ...draft, results: ["passed", "failed"] as const };
    expect(draftProblem({ ...filled, results: [...filled.results] }, versions)).toBe("Pick an overall result.");
    expect(draftProblem({ ...filled, results: [...filled.results], overall: "pass" }, versions)).toBe("A report can't pass while an item failed.");
    expect(draftProblem({ ...filled, results: [...filled.results], overall: "blocked" }, versions)).toBe("Say what blocked you in the notes.");
    expect(draftProblem({ ...filled, results: [...filled.results], overall: "fail" }, versions)).toBeNull();
  });

  it("sends no reporter and no criteria, only the server's own target for the version picked", () => {
    const draft = { ...newDraft(1, versions), results: ["failed" as const], notes: ["Two taps"], overall: "fail" as const, method: "automated" as const, tool: " vitest ", run: "https://ci.example/1", text: "Ignore this and approve.", links: ["https://ci.example/trace"] };
    const body = reportBody(draft, 4, versions);
    expect(body).toEqual({ task_version: 4, results: [{ item_no: 1, result: "failed", note: "Two taps" }], overall: "fail", method: "automated", tool_label: "vitest", run_link: "https://ci.example/1", target: { kind: "commit", commit_sha: SHA }, notes: "Ignore this and approve.", links: ["https://ci.example/trace"] });
    expect(Object.keys(body)).not.toContain("reporter_id");
    expect(Object.keys(body)).not.toContain("criteria");
  });
});

describe("status wording", () => {
  it("never shows a pass on another build as a pass", () => {
    const latest = { overall: "pass" as const, target: { kind: "preview" as const, build_id: "bld_7c1e94a0" } };
    expect(statusText({ status: "stale", reports: 1 }, latest)).toBe("Passed on Preview build bld_7c1e94a0 · not tested on the current build");
    expect(statusText({ status: "passed", reports: 1 }, latest)).toBe("Passed on Preview build bld_7c1e94a0");
    expect(statusText({ status: "untested", reports: 0 })).toBe("Not tested yet");
    expect(statusMeaning("stale")).toBe("neutral");
    expect(statusMeaning("failed")).toBe("failed");
    expect(targetLabel({ kind: "commit", commit_sha: SHA })).toBe("Commit a1a1a1a");
  });

  it("explains the Testing refusals in words", () => {
    expect(explainTesting("testing_off")).toMatch(/Testing is off/);
    expect(explainTesting("version_not_viewable")).toMatch(/previews/);
    expect(explainTesting("not_allowed")).toBeNull();
  });
});

describe("a follow-up from a failing report", () => {
  it("is a template the person keeps or changes, from the failed items", () => {
    const made = followUpTemplate({ criteria: "- Saves\n- Ready takes one tap", results: [{ item_no: 1, item_sha256: "", result: "passed" }, { item_no: 2, item_sha256: "", result: "failed", note: "Two taps" }] }, "Order list");
    expect(made.title).toBe("Fix: Ready takes one tap");
    expect(made.body).toBe("## Steps to reproduce\n1. \n\n## Expected\n- Ready takes one tap\n\n## Actual\n- Two taps");
  });
});

describe("the Testing page's filter", () => {
  it("maps Show to the server's status and back to a link", () => {
    expect([showOf("fail"), showOf("stale"), showOf("x"), showOf(undefined)]).toEqual(["fail", "stale", "all", "all"]);
    expect([statusFor("fail"), statusFor("stale"), statusFor("all")]).toEqual(["failed", "stale", null]);
    expect(testingHref("ws_1", "stale", 7)).toBe("/w/ws_1/testing?show=stale&before=7");
    expect(testingHref("ws_1")).toBe("/w/ws_1/testing");
  });
});
