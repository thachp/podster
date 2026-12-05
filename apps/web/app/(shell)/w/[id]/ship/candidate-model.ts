/**
 * The room's release candidate (issue 835, slice R3; RELEASE-BRANCHES.md 3.1 and 3.5): `getReleaseCandidate`, the head
 * of the branch releases come from, as the room recorded it and as GitHub has it. Ship says where a release comes from
 * with it, "From `main` at a1b2c3d · includes 2 tasks since r12 (Spanish, Khmer)", and its "Not published" panel says why
 * a request was refused. Display only: Rust decides every request again. A branch name is the room's own
 * setting, and task titles are agent content, both shown as plain text.
 */

export type CandidateState = "ready" | "unverified" | "unexpected" | "would_discard_live";

export type Candidate = {
  branch: string;
  sha: string | null;
  taskId: string | null;
  tasksSinceLive: string[];
  /**
   * The tasks the live release carries, by the room's own record of the Preview branch's merges (issue 951's staging check),
   * for step 1. A task missing from it may still be live: the server leaves out a merge whose order it can't be sure of.
   * Empty from a server from before the field.
   */
  liveTasks: string[];
  liveReleaseId: string | null;
  state: CandidateState;
};

const SHA = /^[0-9a-f]{40}$/;
const STATES: readonly string[] = ["ready", "unverified", "unexpected", "would_discard_live"];
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The read's answer, or null for one that failed, isn't there (a guest, release off) or isn't the contract's shape. */
export function candidateOf(answer: { ok: true; data: unknown } | { ok: false } | null): Candidate | null {
  if (!answer || !answer.ok || !isObject(answer.data)) return null;
  const { branch, sha, task_id, task_ids_since_live, live_task_ids, live_release_id, state } = answer.data;
  if (typeof branch !== "string" || !branch || typeof state !== "string" || !STATES.includes(state)) return null;
  if (sha !== null && (typeof sha !== "string" || !SHA.test(sha))) return null;
  if (!Array.isArray(task_ids_since_live) || !task_ids_since_live.every((id) => typeof id === "string")) return null;
  const liveTasks = live_task_ids === undefined ? [] : live_task_ids;
  if (!Array.isArray(liveTasks) || !liveTasks.every((id) => typeof id === "string")) return null;
  return {
    branch,
    sha,
    taskId: typeof task_id === "string" ? task_id : null,
    tasksSinceLive: task_ids_since_live as string[],
    liveTasks: liveTasks as string[],
    liveReleaseId: typeof live_release_id === "string" ? live_release_id : null,
    state: state as CandidateState,
  };
}

/** "includes 2 tasks since r12 (Spanish, Khmer)", as the demo's source line says it; titles the page has only. */
export function includesLine(candidate: Candidate, titles: Record<string, string>, liveName: string | null): string {
  const n = candidate.tasksSinceLive.length;
  const since = liveName ? ` since ${liveName}` : candidate.liveReleaseId ? " since the live release" : "";
  if (n === 0) return `nothing new${since || " yet"}`;
  const named = candidate.tasksSinceLive.map((id) => titles[id]).filter((title): title is string => !!title);
  return `includes ${n === 1 ? "1 task" : `${n} tasks`}${since}${named.length ? ` (${named.join(", ")})` : ""}`;
}

/**
 * The refusals of a release request the demo's "Not published" panel says, by their codes (`NOT_PUB` in apps/demo).
 * `release_branch_unverified` comes as a 503, which the server answers having written nothing; its panel offers Try again.
 * `merge_not_confirmed` (issue 951) is a 409 for a task whose merge Podster hasn't read back yet; its panel offers Try again,
 * which reads Ship again, since the same request can only succeed once the merge is confirmed.
 */
export const NOT_PUBLISHED = ["release_candidate_stale", "release_would_discard_live", "release_branch_unverified", "release_branch_unexpected", "merge_not_confirmed"] as const;
export type NotPublishedCode = (typeof NOT_PUBLISHED)[number];
export const isNotPublished = (code: string): code is NotPublishedCode => (NOT_PUBLISHED as readonly string[]).includes(code);

/**
 * Why a stale request wasn't the candidate, from the refusal's `details.reason` (issue 951): `newer_build`, `not_promoted`
 * or `head_unknown`. Anything else, or none, is taken as a newer build, the panel the demo has.
 */
export type StaleReason = "newer_build" | "not_promoted" | "head_unknown";
export function staleReason(details: Record<string, unknown> | undefined): StaleReason {
  const reason = details?.reason;
  return reason === "not_promoted" || reason === "head_unknown" ? reason : "newer_build";
}

/**
 * The demo's "Not published" panel after a refused request (`refusedBlock`): its title and what happened, by the code,
 * with the branch the room releases from and the live release's name, where Ship knows them. `needs` is orange: only an
 * unexpected head needs someone. Never a provider's text. A stale request says why by `reason` (issue 951): a merge not
 * promoted to a separate Release branch yet uses the demo's own words for it, "promote it to … first".
 */
export function notPublished(code: NotPublishedCode, branch: string | null, liveName: string | null, liveCommit: string | null, reason: StaleReason = "newer_build"): { title: string; detail: string; needs: boolean } {
  const b = branch ?? "the release branch";
  const customers = liveName ? `customers still get ${liveName}` : "customers keep what they have";
  switch (code) {
    case "release_candidate_stale":
      if (reason === "not_promoted") return { title: `This build isn't on ${b} yet`, detail: `Customers get only what's on ${b}. To release this, promote it to ${b} first. Nothing was published, and ${customers}.`, needs: false };
      if (reason === "head_unknown") return { title: `Podster can't tell which build is newest on ${b}`, detail: `Nothing was published, and ${customers}. It can release again once the next merge is confirmed.`, needs: false };
      return { title: `This isn't the newest build on ${b} any more`, detail: `A task has merged since you chose it. Nothing was published, and ${customers}.`, needs: false };
    case "merge_not_confirmed":
      return { title: "Podster hasn't confirmed this merge yet", detail: `It's still reading the merge back from GitHub, and releases only a merge it has confirmed. Nothing was published, and ${customers}. Try again in a few minutes.`, needs: false };
    case "release_would_discard_live":
      return { title: "This build doesn't include what customers have now", detail: `It leaves out ${liveName ?? "the live release"}${liveCommit ? ` (${liveCommit.slice(0, 7)})` : ""}. Publishing it would take those changes away. To go back on purpose, use Roll back.`, needs: false };
    case "release_branch_unverified":
      return { title: `Podster couldn't check ${b} on GitHub`, detail: `So nothing was published. ${liveName ? `Customers still get ${liveName}` : "Customers keep what they have"}. Try again in a few minutes.`, needs: false };
    case "release_branch_unexpected":
      return { title: `${b} on GitHub isn't where Podster left it`, detail: `Nothing was published, and ${customers}. Podster's operators have been told.`, needs: true };
  }
}
