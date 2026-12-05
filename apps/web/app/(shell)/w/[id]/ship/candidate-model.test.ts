import { describe, expect, it } from "vitest";
import { candidateOf, includesLine, isNotPublished, notPublished, staleReason, type Candidate } from "./candidate-model";

// The room's release candidate (issue 835, slice R3): `getReleaseCandidate` parsed, and the demo's source line and refusals.

const SHA = "a".repeat(40);
const LIVE = `rel_${"0a".repeat(16)}`;
const wire = { branch: "main", sha: SHA, task_id: "tsk_k", task_ids_since_live: ["tsk_k", "tsk_s"], live_release_id: LIVE, verified_at: 5, state: "ready" };

describe("the release candidate read", () => {
  it("parses the contract's shape, and nothing else", () => {
    expect(candidateOf({ ok: true, data: wire })).toEqual({ branch: "main", sha: SHA, taskId: "tsk_k", tasksSinceLive: ["tsk_k", "tsk_s"], liveTasks: [], liveReleaseId: LIVE, state: "ready" });
    // What the live release carries (issue 951's staging check); a server from before the field leaves it out, read as none.
    expect(candidateOf({ ok: true, data: { ...wire, live_task_ids: ["tsk_p", "tsk_o"] } })?.liveTasks).toEqual(["tsk_p", "tsk_o"]);
    expect(candidateOf({ ok: true, data: { ...wire, sha: null, task_id: null, live_release_id: null, state: "unverified" } })).toMatchObject({ sha: null, taskId: null, liveReleaseId: null, state: "unverified" });
    for (const odd of [{ ...wire, state: "stale" }, { ...wire, sha: "ABC" }, { ...wire, branch: "" }, { ...wire, task_ids_since_live: [1] }, { ...wire, live_task_ids: null }, { ...wire, live_task_ids: [2] }, [], null, "x"]) expect(candidateOf({ ok: true, data: odd })).toBeNull();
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

  it("says why a stale request wasn't the candidate, and that a merge isn't confirmed yet, never orange (issue 951)", () => {
    expect([undefined, {}, { reason: "newer_build" }, { reason: "not_promoted" }, { reason: "head_unknown" }, { reason: "else" }, { reason: 1 }].map((d) => staleReason(d as Record<string, unknown> | undefined))).toEqual(["newer_build", "newer_build", "newer_build", "not_promoted", "head_unknown", "newer_build", "newer_build"]);
    expect(notPublished("release_candidate_stale", "release", "r12", null, "not_promoted")).toEqual({ title: "This build isn't on release yet", detail: "Customers get only what's on release. To release this, promote it to release first. Nothing was published, and customers still get r12.", needs: false });
    expect(notPublished("release_candidate_stale", "main", null, null, "head_unknown")).toMatchObject({ title: "Podster can't tell which build is newest on main", needs: false });
    expect(notPublished("release_candidate_stale", "main", "r12", null, "newer_build")).toEqual(notPublished("release_candidate_stale", "main", "r12", null));
    expect(isNotPublished("merge_not_confirmed")).toBe(true);
    expect(notPublished("merge_not_confirmed", "main", "r12", null)).toEqual({ title: "Podster hasn't confirmed this merge yet", detail: "It's still reading the merge back from GitHub, and releases only a merge it has confirmed. Nothing was published, and customers still get r12. Try again in a few minutes.", needs: false });
  });

  it("says a refused request as the demo's Not published panel does, orange only when it needs someone", () => {
    expect(["release_candidate_stale", "release_would_discard_live", "release_branch_unexpected", "release_pending"].map(isNotPublished)).toEqual([true, true, true, false]);
    expect(notPublished("release_candidate_stale", "main", "r12", null)).toEqual({ title: "This isn't the newest build on main any more", detail: "A task has merged since you chose it. Nothing was published, and customers still get r12.", needs: false });
    expect(notPublished("release_would_discard_live", "main", "r12", "9f8e7d6".padEnd(40, "0"))).toMatchObject({ title: "This build doesn't include what customers have now", detail: expect.stringContaining("It leaves out r12 (9f8e7d6)"), needs: false });
    expect(notPublished("release_branch_unexpected", null, null, null)).toEqual({ title: "the release branch on GitHub isn't where Podster left it", detail: "Nothing was published, and customers keep what they have. Podster's operators have been told.", needs: true });
  });
});
