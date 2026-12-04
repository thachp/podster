import { describe, expect, it } from "vitest";
import { candidateHeads, explainPromotionRefusal, promotionReason, promotionsRead, promotionView, type Promotion } from "./promotion-model";
import { candidatePlan } from "./ship-model";
import type { PreviewRead, PreviewRelease } from "./preview-model";

// Ship · Preview · Promote (issue 835, slice R5): the newest promotion and the candidate's two heads decide what the
// promotion block says and offers, and step 3 releases the Release branch's head while a separate branch releases.

const START = "a".repeat(40);
const NEWER = "b".repeat(40);
const MERGED = "c".repeat(40);
const promotion = (over: Partial<Promotion> = {}): Promotion => ({ id: `prm_${"1".repeat(32)}`, expectedSha: NEWER, mergeSha: null, state: "pending", reason: null, ...over });

describe("the promotions read", () => {
  it("keeps the contract's fields and refuses anything else as a failed read", () => {
    expect(promotionsRead(null)).toBeNull();
    expect(promotionsRead({ ok: false, status: 403, code: "not_allowed" })).toEqual({ kind: "failed" });
    expect(promotionsRead({ ok: true, data: { promotions: [{ id: "prm_1", expected_sha: NEWER, merge_sha: MERGED, pr_number: 4, state: "merged", reason: null }] } })).toEqual({
      kind: "read",
      promotions: [{ id: "prm_1", expectedSha: NEWER, mergeSha: MERGED, state: "merged", reason: null }],
    });
    for (const bad of [{}, { promotions: [{ id: "prm_1", expected_sha: "nope", state: "merged" }] }, { promotions: [{ id: "prm_1", expected_sha: NEWER, state: "done" }] }]) expect(promotionsRead({ ok: true, data: bad })).toEqual({ kind: "failed" });
  });

  it("reads the candidate's two heads, and nothing from a read that failed", () => {
    expect(candidateHeads({ ok: true, data: { sha: MERGED, preview_sha: NEWER } })).toEqual({ sha: MERGED, previewSha: NEWER });
    expect(candidateHeads({ ok: true, data: { sha: null, preview_sha: "x" } })).toEqual({ sha: null, previewSha: null });
    expect(candidateHeads({ ok: false, status: 503, code: "x" })).toBeNull();
  });
});

describe("what the promotion block shows", () => {
  it("offers to promote a newer Preview branch head, saying why the last one didn't go through", () => {
    expect(promotionView([], { sha: START, previewSha: NEWER })).toEqual({ kind: "promote", from: NEWER, failed: null });
    expect(promotionView([promotion({ state: "failed", reason: "release_branch_unexpected" })], { sha: START, previewSha: NEWER })).toEqual({ kind: "promote", from: NEWER, failed: "release_branch_unexpected" });
  });

  it("shows one on its way or unsettled, and offers nothing then", () => {
    expect(promotionView([promotion()], { sha: START, previewSha: NEWER })).toEqual({ kind: "running", from: NEWER });
    expect(promotionView([promotion({ state: "outcome_unknown" })], { sha: START, previewSha: NEWER })).toEqual({ kind: "unknown", from: NEWER });
  });

  it("says it's promoted once the Release branch's head is the promotion's merge commit of the Preview branch's head", () => {
    expect(promotionView([promotion({ state: "merged", mergeSha: MERGED })], { sha: MERGED, previewSha: NEWER })).toEqual({ kind: "promoted", sha: MERGED });
    // A newer merge on the Preview branch since: promote again.
    expect(promotionView([promotion({ state: "merged", mergeSha: MERGED })], { sha: MERGED, previewSha: "d".repeat(40) })).toEqual({ kind: "promote", from: "d".repeat(40), failed: null });
    // Just set up: both heads the same, nothing to promote yet.
    expect(promotionView([], { sha: START, previewSha: START })).toEqual({ kind: "none" });
  });

  it("words every reason and refusal, never the server's text", () => {
    expect(promotionReason("release_branch_unexpected")).toMatch(/wasn't where Podster left it/);
    expect(promotionReason("something_new")).toBe("Podster couldn't promote it.");
    expect(explainPromotionRefusal("promotion_in_flight", 409)).toMatch(/already on its way/);
    expect(explainPromotionRefusal("promotion_up_to_date", 409)).toMatch(/already has this build/);
    expect(explainPromotionRefusal("not_allowed", 403)).toMatch(/owner and human admins/);
  });
});

describe("step 3 while a separate Release branch releases", () => {
  const BUILD = `bld_${"1a".repeat(16)}`;
  const served = (commit: string, over: Partial<PreviewRelease> = {}): PreviewRead => ({
    kind: "read",
    preview: { state: "active", serving: { id: `rel_${"0a".repeat(16)}`, task_id: null, commit_sha: commit, state: "served", build_id: BUILD, storage_warning: false, requested_by: "per_o", requested_at: 1, served_at: 2, failure_code: null, finished_at: 2, ...over }, replacement: null, default_host: null, custom_host: null },
  } as PreviewRead);

  it("releases the candidate, with its preview where the preview serves that very commit", () => {
    expect(candidatePlan({ kind: "nothing-new" }, MERGED, START, served(MERGED))).toMatchObject({ kind: "candidate", sha: MERGED, preview: { commit_sha: MERGED, build_id: BUILD }, previewsOn: true });
    expect(candidatePlan({ kind: "update-preview" } as never, MERGED, START, served(NEWER))).toMatchObject({ kind: "candidate", sha: MERGED, preview: null });
    expect(candidatePlan({ kind: "nothing-new" }, MERGED, START, served(MERGED, { build_id: null }))).toMatchObject({ kind: "candidate", preview: null });
    expect(candidatePlan({ kind: "nothing-new" }, MERGED, START, { kind: "off" })).toMatchObject({ kind: "candidate", preview: null, previewsOn: false });
  });

  it("says to promote first when the candidate is what's live, and keeps the room's own refusals", () => {
    expect(candidatePlan({ kind: "nothing-new" }, MERGED, MERGED, served(MERGED))).toEqual({ kind: "promote-first" });
    expect(candidatePlan({ kind: "nothing-new" }, null, START, served(MERGED))).toEqual({ kind: "unchecked" });
    for (const kind of ["unavailable", "unknown", "private", "archived"] as const) expect(candidatePlan({ kind }, MERGED, START, served(MERGED))).toEqual({ kind });
  });
});
