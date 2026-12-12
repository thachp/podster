import { describe, expect, it } from "vitest";
import { commitOf, demoShowOf, demoUrl, designHref, explainDemoRefusal, failureText, isDraft, mayBeCurrent, revisionChips, serves, shownIn, type DemoRevision } from "./model";

const revision = (over: Partial<DemoRevision> = {}): DemoRevision => ({
  id: `drv_${"a".repeat(32)}`,
  commit_sha: "f".repeat(40),
  build_id: `bld_${"b".repeat(32)}`,
  source: "draft",
  state: "served",
  task_id: "tsk_1",
  failure_code: null,
  requested_at: Date.UTC(2026, 11, 1),
  served_at: Date.UTC(2026, 11, 1),
  approved_at: null,
  expires_at: Date.UTC(2026, 11, 31),
  retired_at: null,
  host: null,
  ...over,
});

describe("Design's model (issue 979)", () => {
  it("links only a plain hostname the server named, over https, and nothing else", () => {
    expect(demoUrl("d-7q2n5w8c.podster.site")).toBe("https://d-7q2n5w8c.podster.site/");
    for (const bad of [null, undefined, "", "javascript:alert(1)", "evil.example/path", "EVIL.example", "a b.example", "host", "x.podster.site:443", "//evil.example"]) expect(demoUrl(bad)).toBeNull();
  });

  it("lets only an approved revision, or a served one from main, be current, and calls an unapproved served draft a draft", () => {
    expect(mayBeCurrent(revision({ state: "approved" }))).toBe(true);
    expect(mayBeCurrent(revision({ source: "default_branch" }))).toBe(true);
    expect(mayBeCurrent(revision())).toBe(false);
    expect(mayBeCurrent(revision({ state: "retired", source: "default_branch" }))).toBe(false);
    expect(isDraft(revision())).toBe(true);
    expect(isDraft(revision({ state: "approved" }))).toBe(false);
    expect(serves(revision({ state: "uploading" }))).toBe(false);
  });

  it("labels each state by what it means, Current first", () => {
    const current = revision({ state: "approved" });
    expect(revisionChips(current, current.id).map((chip) => chip.text)).toEqual(["Current", "Approved"]);
    expect(revisionChips(revision(), null)).toEqual([{ meaning: "planned", text: "Draft · expires 2026-12-31" }]);
    expect(revisionChips(revision({ state: "failed", failure_code: "demo_path_outside" }), null)).toEqual([{ meaning: "failed", text: "Failed" }]);
    expect(revisionChips(revision({ source: "default_branch" }), null).map((chip) => chip.text)).toEqual(["From main"]);
  });

  it("hides retired and failed revisions until Everything is chosen", () => {
    const all = [revision(), revision({ state: "retired" }), revision({ state: "failed" })];
    expect(all.filter(shownIn("live"))).toHaveLength(1);
    expect(all.filter(shownIn("all"))).toHaveLength(3);
    expect(demoShowOf("all")).toBe("all");
    expect(demoShowOf(["all"])).toBe("live");
    expect(designHref("ws_1", "all")).toBe("/w/ws_1/design?show=all");
  });

  it("says why a revision failed, and that nothing was uploaded, for any code", () => {
    expect(failureText("demo_path_outside")).toContain("outside mockup/");
    expect(failureText("something_new")).toContain("Nothing was uploaded.");
    expect(failureText(null)).toContain("Nothing was uploaded.");
  });

  it("explains Design's refusals, and falls back to the room's for the rest", () => {
    expect(explainDemoRefusal("design_off", 409)).toContain("Design is off");
    expect(explainDemoRefusal("demo_revision_referenced", 409)).toContain("Unlink it");
    expect(explainDemoRefusal("demo_limit", 429)).toContain("20 Demos today");
    expect(explainDemoRefusal("design_refs_full", 409)).toContain("counting ones you can't see");
    expect(explainDemoRefusal("workspace_archived", 409)).toContain("archived");
  });

  it("takes only a whole commit, trimmed and lowercased", () => {
    expect(commitOf(`  ${"A".repeat(40)} `)).toBe("a".repeat(40));
    expect(commitOf("abc1234")).toBeNull();
    expect(commitOf("g".repeat(40))).toBeNull();
  });
});
