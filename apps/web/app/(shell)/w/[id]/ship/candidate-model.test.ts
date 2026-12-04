import { describe, expect, it } from "vitest";
import { candidateOf, includesLine, isNotPublished, notPublished, type Candidate } from "./candidate-model";

// The room's release candidate (issue 835, slice R3): `getReleaseCandidate` parsed, and the demo's source line and refusals.

const SHA = "a".repeat(40);
const LIVE = `rel_${"0a".repeat(16)}`;
const wire = { branch: "main", sha: SHA, task_id: "tsk_k", task_ids_since_live: ["tsk_k", "tsk_s"], live_release_id: LIVE, verified_at: 5, state: "ready" };

describe("the release candidate read", () => {
  it("parses the contract's shape, and nothing else", () => {
    expect(candidateOf({ ok: true, data: wire })).toEqual({ branch: "main", sha: SHA, taskId: "tsk_k", tasksSinceLive: ["tsk_k", "tsk_s"], liveReleaseId: LIVE, state: "ready" });
    expect(candidateOf({ ok: true, data: { ...wire, sha: null, task_id: null, live_release_id: null, state: "unverified" } })).toMatchObject({ sha: null, taskId: null, liveReleaseId: null, state: "unverified" });
    for (const odd of [{ ...wire, state: "stale" }, { ...wire, sha: "ABC" }, { ...wire, branch: "" }, { ...wire, task_ids_since_live: [1] }, [], null, "x"]) expect(candidateOf({ ok: true, data: odd })).toBeNull();
    expect(candidateOf({ ok: false })).toBeNull();
    expect(candidateOf(null)).toBeNull();
  });

  it("says what the build includes since the live release, naming only titles the page has", () => {
    const c = candidateOf({ ok: true, data: wire }) as Candidate;
    expect(includesLine(c, { tsk_k: "Khmer", tsk_s: "Spanish" }, "r12")).toBe("includes 2 tasks since r12 (Khmer, Spanish)");
    expect(includesLine(c, { tsk_k: "Khmer" }, null)).toBe("includes 2 tasks since the live release (Khmer)");
    expect(includesLine({ ...c, tasksSinceLive: ["tsk_k"], liveReleaseId: null }, {}, null)).toBe("includes 1 task");
    expect(includesLine({ ...c, tasksSinceLive: [] }, {}, "r12")).toBe("nothing new since r12");
  });

  it("says a refused request as the demo's Not published panel does, orange only when it needs someone", () => {
    expect(["release_candidate_stale", "release_would_discard_live", "release_branch_unexpected", "release_pending"].map(isNotPublished)).toEqual([true, true, true, false]);
    expect(notPublished("release_candidate_stale", "main", "r12", null)).toEqual({ title: "This isn't the newest build on main any more", detail: "A task has merged since you chose it. Nothing was published, and customers still get r12.", needs: false });
    expect(notPublished("release_would_discard_live", "main", "r12", "9f8e7d6".padEnd(40, "0"))).toMatchObject({ title: "This build doesn't include what customers have now", detail: expect.stringContaining("It leaves out r12 (9f8e7d6)"), needs: false });
    expect(notPublished("release_branch_unexpected", null, null, null)).toEqual({ title: "the release branch on GitHub isn't where Podster left it", detail: "Nothing was published, and customers keep what they have. Podster's operators have been told.", needs: true });
  });
});
