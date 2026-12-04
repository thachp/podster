/**
 * The room's release candidate (issue 835, slice R3; RELEASE-BRANCHES.md 3.1 and 3.5): `getReleaseCandidate`, the head
 * of the branch releases come from, as the room recorded it and as GitHub has it. Ship says where a release comes from
 * with it, "From `main` at a1b2c3d · includes 2 tasks since release 12 (Spanish, Khmer)", and why the newest build can't
 * go out when GitHub didn't agree. Display only: Rust decides every request again. A branch name is the room's own
 * setting, and task titles are agent content, both shown as plain text.
 */

export type CandidateState = "ready" | "unverified" | "unexpected" | "would_discard_live";

export type Candidate = {
  branch: string;
  sha: string | null;
  taskId: string | null;
  tasksSinceLive: string[];
  liveReleaseId: string | null;
  state: CandidateState;
};

const SHA = /^[0-9a-f]{40}$/;
const STATES: readonly string[] = ["ready", "unverified", "unexpected", "would_discard_live"];
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The read's answer, or null for one that failed, isn't there (a guest, release off) or isn't the contract's shape. */
export function candidateOf(answer: { ok: true; data: unknown } | { ok: false } | null): Candidate | null {
  if (!answer || !answer.ok || !isObject(answer.data)) return null;
  const { branch, sha, task_id, task_ids_since_live, live_release_id, state } = answer.data;
  if (typeof branch !== "string" || !branch || typeof state !== "string" || !STATES.includes(state)) return null;
  if (sha !== null && (typeof sha !== "string" || !SHA.test(sha))) return null;
  if (!Array.isArray(task_ids_since_live) || !task_ids_since_live.every((id) => typeof id === "string")) return null;
  return {
    branch,
    sha,
    taskId: typeof task_id === "string" ? task_id : null,
    tasksSinceLive: task_ids_since_live as string[],
    liveReleaseId: typeof live_release_id === "string" ? live_release_id : null,
    state: state as CandidateState,
  };
}

/** "includes 2 tasks since release 12 (Spanish, Khmer)", as the demo's source line says it; titles the page has only. */
export function includesLine(candidate: Candidate, titles: Record<string, string>, liveName: string | null): string {
  const n = candidate.tasksSinceLive.length;
  const since = liveName ? ` since ${liveName}` : candidate.liveReleaseId ? " since the live release" : "";
  if (n === 0) return `nothing new${since || " yet"}`;
  const named = candidate.tasksSinceLive.map((id) => titles[id]).filter((title): title is string => !!title);
  return `includes ${n === 1 ? "1 task" : `${n} tasks`}${since}${named.length ? ` (${named.join(", ")})` : ""}`;
}

/** Why the newest build can't go out now, in the demo's words, or null when GitHub agreed. Never a provider's text. */
export function candidateTrouble(candidate: Candidate): { title: string; detail: string; needs: boolean } | null {
  switch (candidate.state) {
    case "ready":
      return null;
    case "unexpected":
      return { title: `${candidate.branch} on GitHub isn't where Podster left it`, detail: "Nothing can be released from it now, and customers keep what they have. Podster's operators have been told.", needs: true };
    case "would_discard_live":
      return { title: "This build doesn't include what customers have now", detail: "Publishing it would take those changes away. To go back on purpose, use Go back to this in History.", needs: false };
    case "unverified":
      return { title: `Podster couldn't check ${candidate.branch} on GitHub`, detail: "So nothing would be published now. Customers keep what they have. Try again in a few minutes.", needs: false };
  }
}
