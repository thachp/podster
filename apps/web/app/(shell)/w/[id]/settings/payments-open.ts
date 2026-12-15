import type { IdeaRewards, IdeaRound } from "../ideas/reward-model";

/**
 * What the owner's `getIdeaRewards` read shows holding the room (the demo's `irwHold()`): the reason, in the demo's words, and
 * whether it's an open funded round the owner can close from Rewards. It decides only which sentence a `payments_open`
 * refusal gets (Ruling 111); Rust decides the refusal itself (`payments::require_none_open`).
 */
export type IdeaRewardsHold = { why: string; ownerCanClose: boolean };

/** A round's hold, exactly as core's `idea_rewards::holds_room` decides it. */
function roundHold(round: IdeaRound): string | null {
  if (round.status === "checkout_open") return "a round's payment is still open on Stripe";
  if (round.status === "funded") return "a round of idea rewards is open";
  if (round.status === "needs_review" && round.refund_status !== "refunded") return "Podster's operators still hold a round's payment until they refund it";
  if (round.status === "closed" && (round.refund_status === "requested" || round.refund_status === "failed")) return "a round's refund hasn't finished";
  return null;
}

/** The first hold the read shows, or null when it shows none (or there was no read). */
export function ideaRewardsHold(rewards: IdeaRewards | null): IdeaRewardsHold | null {
  if (rewards === null) return null;
  const rounds = [rewards.round, ...rewards.ended_rounds].filter((round): round is IdeaRound => round !== null);
  for (const round of rounds) {
    const why = roundHold(round);
    if (why) return { why, ownerCanClose: round.status === "funded" && round === rewards.round };
  }
  // As the API's `idea_rewards::require_none_open` asks of a promised reward: not final, or its refund not finished.
  const owed = rewards.owed.some((reward) => !["paid_out", "refunded"].includes(reward.status) || reward.refund_status === "requested" || reward.refund_status === "failed");
  return owed ? { why: "a promised idea reward isn't paid out yet", ownerCanClose: false } : null;
}

/**
 * The `payments_open` refusal (Ruling 111): the demo's `irwHoldText` sentence when the screen's own idea-rewards read shows
 * a hold, and otherwise a neutral sentence in the same "haven't settled yet" words, true whatever holds the room (a paid
 * task, idea rewards this page couldn't see, or an open dispute). Nothing was deleted or published.
 */
export function paymentsOpenText(what: "deleted" | "made public", hold: IdeaRewardsHold | null): string {
  if (hold === null) return `Payments here haven't settled yet, so this workroom can't be ${what} until they do. Podster's operators can help.`;
  const next = hold.ownerCanClose ? "The owner can close the round from Rewards; Podster's operators then confirm any promised rewards." : "Podster's operators can help.";
  return `Idea reward payments here haven't settled yet, so this workroom can't be ${what} until they do: ${hold.why}. ${next}`;
}
