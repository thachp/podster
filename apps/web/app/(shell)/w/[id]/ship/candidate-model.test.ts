import { describe, expect, it } from "vitest";
import { candidateOf, candidateTrouble, includesLine, type Candidate } from "./candidate-model";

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
    expect(includesLine(c, { tsk_k: "Khmer", tsk_s: "Spanish" }, "release 12")).toBe("includes 2 tasks since release 12 (Khmer, Spanish)");
    expect(includesLine(c, { tsk_k: "Khmer" }, null)).toBe("includes 2 tasks since the live release (Khmer)");
    expect(includesLine({ ...c, tasksSinceLive: ["tsk_k"], liveReleaseId: null }, {}, null)).toBe("includes 1 task");
    expect(includesLine({ ...c, tasksSinceLive: [] }, {}, "release 12")).toBe("nothing new since release 12");
  });

  it("says why the newest build can't go out, in the demo's words, orange only when it needs someone", () => {
    const c = candidateOf({ ok: true, data: wire }) as Candidate;
    expect(candidateTrouble(c)).toBeNull();
    expect(candidateTrouble({ ...c, state: "unexpected" })).toEqual({ title: "main on GitHub isn't where Podster left it", detail: expect.stringContaining("operators have been told"), needs: true });
    expect(candidateTrouble({ ...c, state: "would_discard_live" })).toMatchObject({ title: "This build doesn't include what customers have now", needs: false });
    expect(candidateTrouble({ ...c, state: "unverified" })).toMatchObject({ title: "Podster couldn't check main on GitHub", needs: false });
  });
});
