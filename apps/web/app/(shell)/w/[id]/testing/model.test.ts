import { describe, expect, it } from "vitest";
import { draftProblem, explainEvidenceRemove, explainTesting, filedLine, followUpTemplate, notifiedLine, newDraft, reportBody, splitCriteria, statusMeaning, statusText, targetLabel, testingRows, toldLine, versionsFromRead } from "./model";
import { showOf, statusFor, testingHref } from "./page-model";

const SHA = "a1".repeat(20);
const MERGE = "b2".repeat(20);
const PREVIEW = "c3".repeat(20);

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
  const read = {
    versions: [
      { kind: "preview" as const, release_id: "rel_p2", build_id: "bld_2d8f61c4", commit_sha: PREVIEW, contains_task: true, current: true },
      { kind: "release" as const, release_id: "rel_3", commit_sha: MERGE, contains_task: true, current: false },
      { kind: "release" as const, release_id: "rel_2", commit_sha: SHA, contains_task: false, current: false },
      { kind: "commit" as const, commit_sha: SHA, commit_match: "submission" as const, submission_no: 1, current: false },
      { kind: "commit" as const, commit_sha: MERGE, commit_match: "merge" as const, current: false },
      { kind: "submission" as const, submission_no: 2, current: false },
      { kind: "submission" as const, submission_no: 1, current: false },
    ],
  };

  it("offers exactly what the server's read lists, in its order, previews and releases included", () => {
    const versions = versionsFromRead(read);
    expect(versions.map((v) => [v.label, v.sub, v.current])).toEqual([
      ["Preview build bld_2d8f61c4", "commit c3c3c3c", true],
      ["Release rel_3", "commit b2b2b2b · released to customers", false],
      ["Release rel_2", "commit a1a1a1a · released to customers, without this task's change", false],
      ["Commit a1a1a1a", "submission 1", false],
      ["Commit b2b2b2b", "this task's merge", false],
      ["Submission 2", "no commit", false],
      ["Submission 1", "commit a1a1a1a", false],
    ]);
    // Each is the target submitTestReport takes for its kind, and nothing more.
    expect(versions.map((v) => v.target)).toEqual([
      { kind: "preview", release_id: "rel_p2" },
      { kind: "release", release_id: "rel_3" },
      { kind: "release", release_id: "rel_2" },
      { kind: "commit", commit_sha: SHA },
      { kind: "commit", commit_sha: MERGE },
      { kind: "submission", submission_no: 2 },
      { kind: "submission", submission_no: 1 },
    ]);
  });

  it("adds nothing the read leaves out: no preview for a viewer it lists none to, and nothing for an empty read", () => {
    const versions = versionsFromRead({ versions: read.versions.filter((v) => v.kind !== "preview") });
    expect(versions.some((v) => v.target.kind === "preview")).toBe(false);
    expect(versionsFromRead({ versions: [] })).toEqual([]);
    // A row without what its target needs is left out, and a second row for one target shows once.
    expect(versionsFromRead({ versions: [{ kind: "preview", release_id: "rel_x", current: false }, { kind: "commit", commit_sha: "nope", current: false }, { kind: "commit", commit_sha: SHA, commit_match: "submission", submission_no: 1, current: false }, { kind: "commit", commit_sha: SHA, commit_match: "merge", current: false }] }).map((v) => v.key)).toEqual([`commit:${SHA}`]);
  });

  it("names a release by its room number and says which is live and which preview build serves now, as the demo does", () => {
    const versions = versionsFromRead({
      versions: [
        { kind: "preview", release_id: "rel_p2", build_id: "bld_2d8f61c4", commit_sha: PREVIEW, contains_task: true, serving: true, current: true },
        { kind: "preview", release_id: "rel_p1", build_id: "bld_7c1e94a0", commit_sha: MERGE, contains_task: true, serving: false, current: false },
        { kind: "release", release_id: "rel_3", commit_sha: MERGE, number: 3, live: true, contains_task: true, current: false },
        { kind: "release", release_id: "rel_2", commit_sha: SHA, number: 2, live: false, contains_task: false, current: false },
        { kind: "release", release_id: "rel_x", commit_sha: SHA, number: null, live: true, contains_task: false, current: false },
      ],
    });
    expect(versions.map((v) => [v.label, v.sub])).toEqual([
      ["Preview build bld_2d8f61c4", "commit c3c3c3c · serving now"],
      // Not serving says nothing more: it may be replaced, or the preview deleted.
      ["Preview build bld_7c1e94a0", "commit b2b2b2b"],
      ["Release 3", "commit b2b2b2b · live for customers"],
      ["Release 2", "commit a1a1a1a · released to customers, without this task's change"],
      // No number for a viewer who doesn't see the whole room: the short ID stays.
      ["Release rel_x", "commit a1a1a1a · live for customers, without this task's change"],
    ]);
  });

  it("tells two releases of the same commit apart by their short IDs", () => {
    const two = versionsFromRead({ versions: [{ kind: "release", release_id: `rel_${"1a".repeat(16)}`, commit_sha: MERGE, contains_task: true, current: false }, { kind: "release", release_id: `rel_${"2b".repeat(16)}`, commit_sha: MERGE, contains_task: true, current: false }] });
    expect(two.map((v) => v.label)).toEqual(["Release rel_1a1a1a1a", "Release rel_2b2b2b2b"]);
  });

  it("starts a draft on the task's current version where the read lists it", () => {
    expect(newDraft(1, versionsFromRead(read)).version).toBe("preview:rel_p2");
    expect(newDraft(1, versionsFromRead({ versions: [read.versions[1], { ...read.versions[3], current: true }] })).version).toBe(`commit:${SHA}`);
  });

  it("with no current version, starts on the first commit or submission, never a release, and else picks nothing", () => {
    const noCurrent = { versions: read.versions.map((v) => ({ ...v, current: false })) };
    expect(newDraft(1, versionsFromRead(noCurrent)).version).toBe(`commit:${SHA}`);
    expect(newDraft(1, versionsFromRead({ versions: [read.versions[2], read.versions[1], read.versions[6]] })).version).toBe("submission:1");
    // Only releases, one without this task's change: nothing is picked, so the person chooses.
    const releases = versionsFromRead({ versions: [read.versions[2], read.versions[1]] });
    const draft = newDraft(0, releases);
    expect(draft.version).toBe("");
    expect(draftProblem({ ...draft, overall: "fail" }, releases)).toBe("Pick the version you tested.");
  });
});

describe("the Testing page's rows", () => {
  const page = { enabled: true, tasks: [{ task_id: "tsk_1", key: "ORD-1", title: "Order list", reports: 2, testing: { status: "passed" as const, reports: 2 } }] };
  const named = { tasks: [{ task_id: "tsk_2", key: "ORD-2", title: "Checkout", testing: { status: "untested" as const, reports: 0 } }, { task_id: "tsk_1", key: "ORD-1", title: "Order list", testing: { status: "untested" as const, reports: 0 } }], truncated: false };
  it("follows the tested tasks with those waiting on the viewer as a named tester, each once, on the first page only", () => {
    expect(testingRows(page, named, true).map((r) => [r.task_id, r.named ?? false])).toEqual([["tsk_1", false], ["tsk_2", true]]);
    expect(testingRows(page, named, false).map((r) => r.task_id)).toEqual(["tsk_1"]);
    expect(testingRows(page, null, true).map((r) => r.task_id)).toEqual(["tsk_1"]);
  });
});

describe("a draft report", () => {
  const versions = versionsFromRead({ versions: [{ kind: "commit", commit_sha: SHA, commit_match: "submission", submission_no: 1, current: true }, { kind: "submission", submission_no: 1, current: false }] });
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

describe("toldLine, notifiedLine and filedLine (TESTING.md 9.4 as revised 2026-12-12; the demo's tstToldLine and tstFile)", () => {
  const parties = { requester: "per_owner", reviewer: "per_rev", assignee: "agt_coder" };
  const names: Record<string, string> = { per_owner: "Elena", per_rev: "Sam", agt_coder: "Coding Agent" };
  const named = (id: string) => names[id] ?? null;

  it("names the requester, reviewer and assignee in that order, never the reporter, each once", () => {
    expect(toldLine(parties, "per_member", named)).toBe("Elena, Sam and Coding Agent are told in their inboxes.");
    expect(toldLine(parties, "per_rev", named)).toBe("Elena and Coding Agent are told in their inboxes.");
    expect(toldLine({ requester: "per_owner", reviewer: "per_owner", assignee: null }, "per_member", named)).toBe("Elena is told in their inbox.");
    expect(toldLine({ requester: "per_owner", reviewer: "per_owner", assignee: "per_owner" }, "per_owner", named)).toBe("Nobody else is told in an inbox.");
  });

  it("calls anyone without a name by their role, capitalized only at the start", () => {
    expect(toldLine(parties, "per_member", () => null)).toBe("The requester, the reviewer and the assignee are told in their inboxes.");
    expect(toldLine(parties, "per_member", (id) => (id === "per_owner" ? "the bot" : null))).toBe("the bot, the reviewer and the assignee are told in their inboxes.");
  });

  it("says the version, that the task didn't move, and how many files were left out", () => {
    const target = { kind: "commit" as const, commit_sha: SHA };
    expect(filedLine(target, "ORD-1", "Elena is told in their inbox.", 0)).toBe("Report filed on Commit a1a1a1a. Elena is told in their inbox. Nothing about ORD-1 moved.");
    expect(filedLine(target, "ORD-1", "Elena is told in their inbox.", 1)).toMatch(/moved\. A file that won't be filed was left out\.$/);
    expect(filedLine({ kind: "submission", submission_no: 2 }, "ORD-1", "x", 3)).toBe("Report filed on Submission 2. x Nothing about ORD-1 moved. 3 files that won't be filed were left out.");
    expect(filedLine(target, "ORD-1", "Elena and Sam are told in their inboxes.", 0, "Elena, who asked for ORD-1, gets a notification.")).toBe("Report filed on Commit a1a1a1a. Elena and Sam are told in their inboxes. Elena, who asked for ORD-1, gets a notification. Nothing about ORD-1 moved.");
  });

  it("gives the requester a notification unless they filed it, by name or without one", () => {
    expect(notifiedLine("per_owner", "per_member", "ORD-1", named)).toBe("Elena, who asked for ORD-1, gets a notification.");
    expect(notifiedLine("per_owner", "per_member", "ORD-1", () => null)).toBe("Whoever asked for ORD-1 gets a notification.");
    expect(notifiedLine("per_owner", "per_owner", "ORD-1", named)).toBe("");
    // Only people get one; an agent requester's delivery is no notification (the API's notice_of).
    expect(notifiedLine("agt_coder", "per_member", "ORD-1", named)).toBe("");
    // Nor does a requester who has left the room.
    expect(notifiedLine("per_owner", "per_member", "ORD-1", named, () => false)).toBe("");
  });

  it("names no party who is no longer in the room", () => {
    expect(toldLine(parties, "per_member", named, (id) => id !== "per_rev")).toBe("Elena and Coding Agent are told in their inboxes.");
    expect(toldLine(parties, "per_member", named, () => false)).toBe("Nobody else is told in an inbox.");
  });
});

describe("explainEvidenceRemove", () => {
  it("says a report holds the file for not_allowed, since its uploader may remove it until one does", () => {
    expect(explainEvidenceRemove("not_allowed")).toBe("A report holds this file now, so only the workroom's owner or an admin can remove it. Nothing was removed.");
  });
  it.each(["file_not_found", "access_revoked", "rate_limited", "something_else"])("leaves %s to explainRemove", (code) => {
    expect(explainEvidenceRemove(code)).toBeNull();
  });
});
