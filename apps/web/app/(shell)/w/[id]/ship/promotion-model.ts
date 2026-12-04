import type { GatewayResult } from "@/lib/gateway/result";
import { explainReleaseRefusal } from "../settings/release-model";

/**
 * Ship · Preview · Promote (issue 835, slice R5; docs/spec/RELEASE-BRANCHES.md 3.4; the demo's promotion block and its
 * "Preview the release candidate"). With a separate Release branch, code reaches it only by a promotion: Podster's merge App
 * merges the Preview branch's head into it through a pull request, which makes a new build there, the release candidate,
 * whose release needs its own approval. Everything here is what the API answered this viewer: `listReleasePromotions` and
 * `getReleaseCandidate`, both for people who aren't guests, and the branch names from the release configuration, which
 * only the owner and admins read. Rust decides every promotion again.
 */

/** One promotion, as `listReleasePromotions` gives it: IDs, commits, a state and a reason code. Never a branch name. */
export type Promotion = {
  id: string;
  expectedSha: string;
  mergeSha: string | null;
  state: "pending" | "merged" | "failed" | "outcome_unknown";
  reason: string | null;
};

const SHA = /^[0-9a-f]{40}$/;
const STATES = new Set(["pending", "merged", "failed", "outcome_unknown"]);
const record = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const sha = (value: unknown) => (typeof value === "string" && SHA.test(value) ? value : null);

/** The room's promotions, newest first, or `failed` for a read that didn't answer or answered something else. */
export type PromotionsRead = { kind: "read"; promotions: Promotion[] } | { kind: "failed" };

export function promotionsRead(answer: GatewayResult<unknown> | null): PromotionsRead | null {
  if (!answer) return null;
  if (!answer.ok) return { kind: "failed" };
  const list = record(answer.data)?.promotions;
  if (!Array.isArray(list)) return { kind: "failed" };
  const promotions: Promotion[] = [];
  for (const item of list) {
    const row = record(item);
    const expectedSha = sha(row?.expected_sha);
    if (!row || typeof row.id !== "string" || !expectedSha || typeof row.state !== "string" || !STATES.has(row.state)) return { kind: "failed" };
    promotions.push({ id: row.id, expectedSha, mergeSha: sha(row.merge_sha), state: row.state as Promotion["state"], reason: typeof row.reason === "string" ? row.reason : null });
  }
  return { kind: "read", promotions };
}

/** The release candidate's two heads, as `getReleaseCandidate` read them: the Release branch's and the Preview branch's. */
export type CandidateHeads = { sha: string | null; previewSha: string | null };

export function candidateHeads(answer: GatewayResult<unknown> | null): CandidateHeads | null {
  if (!answer?.ok) return null;
  const row = record(answer.data);
  if (!row) return null;
  return { sha: sha(row.sha), previewSha: sha(row.preview_sha) };
}

/**
 * What the promotion block shows, from the newest promotion and the two heads:
 * - `running`: a promotion is on its way, of `from`;
 * - `unknown`: its merge was called and GitHub's answer couldn't settle it, so nothing was recorded;
 * - `promoted`: the Release branch already came from the Preview branch's head, at `sha`, the release candidate;
 * - `promote`: the Preview branch has something newer, `from`, to promote, after a failed one (`failed`) or none.
 * `none` when there's nothing the room recorded to promote.
 */
export type PromotionView =
  | { kind: "running"; from: string }
  | { kind: "unknown"; from: string }
  | { kind: "promoted"; sha: string }
  | { kind: "promote"; from: string; failed: string | null }
  | { kind: "none" };

export function promotionView(promotions: Promotion[], heads: CandidateHeads): PromotionView {
  const newest = promotions[0] ?? null;
  if (newest?.state === "pending") return { kind: "running", from: newest.expectedSha };
  if (newest?.state === "outcome_unknown") return { kind: "unknown", from: newest.expectedSha };
  const promoted = promotions.find((p) => p.state === "merged" && p.mergeSha === heads.sha);
  if (heads.previewSha && promoted && promoted.expectedSha === heads.previewSha && heads.sha) return { kind: "promoted", sha: heads.sha };
  if (!heads.previewSha || heads.previewSha === heads.sha) return heads.sha && promoted ? { kind: "promoted", sha: heads.sha } : { kind: "none" };
  return { kind: "promote", from: heads.previewSha, failed: newest?.state === "failed" ? newest.reason : null };
}

/** A failed promotion's reason code, in a sentence. A code the page doesn't know still says it didn't promote. */
export function promotionReason(code: string | null): string {
  switch (code) {
    case "release_branch_unexpected":
      return "The release branch on GitHub wasn't where Podster left it, so Podster merged nothing. Podster's operators may need to look.";
    case "promotion_source_moved":
      return "The preview branch moved on before Podster could merge it. Promote the newest build instead.";
    case "promotion_not_merged":
      return "GitHub didn't merge the promotion's pull request.";
    case "promotion_pull_closed":
      return "The promotion's pull request was closed before Podster merged it.";
    case "promotion_pull_unexpected":
    case "promotion_open_refused":
      return "Podster couldn't open the promotion's pull request on GitHub.";
    case "release_config_changed":
      return "The release settings changed while it was on its way.";
    case "not_allowed":
      return "Whoever asked can't promote any more.";
    case "ship_off":
      return "Ship was turned off before Podster merged it.";
    case "room_not_ready":
      return "Release or the repository wasn't ready any more.";
    case "promotion_unavailable":
      return "Podster couldn't reach GitHub for long enough to merge it.";
    default:
      return "Podster couldn't promote it.";
  }
}

/** A refusal of a promotion, or of a preview of the candidate, in words. Nothing from the server is shown but its code. */
export function explainPromotionRefusal(code: string, status: number): string {
  switch (code) {
    case "promotion_in_flight":
      return "A promotion is already on its way. Wait for it to finish. Nothing changed.";
    case "promotion_source_moved":
      return "The preview branch has a newer build than the one shown. Reload, then promote the newest. Nothing changed.";
    case "promotion_up_to_date":
      return "The release branch already has this build. Nothing changed.";
    case "release_branch_same":
      return "This workroom releases from the preview branch itself, so there's nothing to promote. Nothing changed.";
    case "branch_setup_in_flight":
      return "Podster is still setting up the release branch. Wait until it's ready, then promote. Nothing changed.";
    case "release_branch_unexpected":
      return "The release branch isn't where Podster left it, so Podster won't promote into it. Nothing changed.";
    case "release_candidate_stale":
      return "The release branch has a newer build than the one shown. Reload, then preview the newest. Nothing changed.";
    case "ship_off":
      return "Ship is off in this workroom. Turn Ship on first. Nothing changed.";
    case "previews_off":
      return "Previews are off on this Podster deployment. Nothing changed.";
    case "preview_in_flight":
      return "A preview is already being made. Wait for it to finish. Nothing changed.";
    case "preview_limit":
      return "This workroom has asked for as many previews as it may today. Nothing changed.";
    case "not_allowed":
    case "not_a_participant":
      return "Only this workroom's owner and human admins can do this, as people. Nothing changed.";
    default:
      return explainReleaseRefusal(code, status);
  }
}
