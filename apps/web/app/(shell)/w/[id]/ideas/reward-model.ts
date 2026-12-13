import { dayOf, parseBudget } from "../tasks/payment-model";

/**
 * Idea rewards (issue 919 phase 2, slice R8; IDEAS.md section 7 and 11.7 to 11.10; the demo's "Idea rewards" feature), as
 * the API answers them. Stripe test mode only, private rooms only, behind `PAID_TASKS` and `IDEA_REWARDS`, both off until the
 * owner turns them on. Everything here is display: the room's owner funds a round, triagers promise a reward by accepting,
 * operators confirm each transfer, and Rust decides every one of those again. Every sentence is a fixed string with, at most,
 * an amount the room computed and a display name; an idea's own text never reaches a money line or a confirmation.
 *
 * While idea rewards are off, the screens show nothing new: a read that answers `rewards_off` (404), `switched_off`, or
 * `switched_on: false` with nothing left to settle hides every reward control and line, exactly as the API reports it.
 */

export type IdeaRoundStatus = "checkout_open" | "funded" | "closed" | "expired" | "needs_review";

/** `IdeaRound`: the owner's and operators' only. */
export type IdeaRound = {
  id: string;
  status: IdeaRoundStatus;
  version: number;
  funder_id: string;
  base_minor: number;
  budget_minor: number;
  currency: "usd";
  fee_minor: number;
  payment_method: "card" | "us_bank_account";
  funded_minor: number;
  committed_minor: number;
  reserved_minor: number;
  available_minor: number;
  opened_at: number;
  funded_at: number | null;
  closes_at: number | null;
  closed_at: number | null;
  close_reason: "owner" | "thirty_days" | "operator_refund" | null;
  refund_minor: number | null;
  refund_status: "requested" | "refunded" | "failed" | null;
  failure_code: "checkout_expired" | "payment_failed" | "rewards_off" | "payment_amount_mismatch" | null;
};

export type IdeaRewardStatus = "committed" | "awaiting_payee" | "release_confirmed" | "transferred" | "paid_out" | "transfer_failed" | "needs_review" | "refunded" | "pending" | "ended";

/**
 * `IdeaReward`: one accepted idea's reward. Ruling 92: outside the payee, the room's owner, human admins and operators, the
 * server sends only `pending`, `transferred` or `ended` (ruling 97) and a null `version`, so the web never learns more.
 */
export type IdeaReward = {
  id: string;
  idea_id: string;
  idea_key: string;
  round_id: string;
  payee_id: string;
  status: IdeaRewardStatus;
  version: number | null;
  shown_minor: number | null;
  final_minor: number;
  currency: "usd";
  committed_by: string;
  committed_at: number;
  payee_ready_by: number | null;
  release_confirmed_at: number | null;
  transferred_at: number | null;
  payout_status: string | null;
  review_reason: string | null;
  refund_status: "requested" | "refunded" | "failed" | null;
};

/** `IdeaRewardLine`, the idea's `reward`: for its sender and the room's triagers, absent when it never had one. */
export type IdeaRewardLine = {
  state: "set_aside" | "released" | "ended_with_round" | "ended_on_reopen" | "promised";
  shown_minor: number | null;
  currency: "usd";
  round_id: string;
  reward: IdeaReward | null;
};

/** `getIdeaRewards`: the owner's Rewards for ideas page. `can` authorizes nothing. */
export type IdeaRewards = { switched_on: boolean; round: IdeaRound | null; ended_rounds: IdeaRound[]; owed: IdeaReward[]; can: { open: boolean; close: boolean } };

/** `getIdeaRewardOffer`: what the Send idea form tells the caller. Never a round's figures. */
export type IdeaRewardOffer = { state: "offered" | "paused" | "not_eligible" | "no_round" | "switched_off"; amount_minor: number | null; currency: "usd" };

/** The pilot's figures (the owner's Q6), in cents. The server checks them again. */
export const BASE_MIN = 500;
export const BASE_MAX = 10000;
export const BUDGET_MIN = 2500;
export const BUDGET_MAX = 50000;

/** "$20", or "$20.50" when there are cents: the demo's `irwD`, without rounding a real amount away. */
export const dollars = (minor: number) => (minor % 100 === 0 ? `$${(minor / 100).toLocaleString("en-US")}` : `$${(minor / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);

/** What a person typed, in cents, or null when it isn't an amount. */
export const parseDollars = parseBudget;

export const rewardsHref = (roomId: string) => `/w/${encodeURIComponent(roomId)}/ideas/rewards`;

/**
 * Whether the owner's Rewards page and its links show: while idea rewards are on, or while a round or a reward still has
 * money to settle, which stays readable when they're off (section 7.6). Off with nothing to settle, nothing shows.
 */
export const rewardsVisible = (rewards: IdeaRewards | null) => rewards !== null && (rewards.switched_on || rewards.round !== null || rewards.ended_rounds.length > 0 || rewards.owed.length > 0);

/**
 * Whether the Send idea form shows a reward line: while a funded round is open and rewards are on, or, for the owner or a
 * human admin, whenever rewards are on (`not_eligible` comes before the round in core's `offer`).
 */
export const offerShows = (offer: IdeaRewardOffer | null) => offer !== null && (offer.state === "offered" || offer.state === "paused" || offer.state === "not_eligible");

/** The one plain line about using the idea (the owner's Q7), written fresh, for the sandbox pilot. */
export const TERMS_LINE = "By sending it you agree the workroom may use your idea freely and owes you nothing, unless it's accepted with a reward shown here.";

/**
 * The Send idea form's reward line, above Send (the demo's `irwFormLine`). Null while nothing is offered or paused. `terms`
 * says whether the one plain line about using the idea goes with it: not for the owner or a human admin, who are never paid.
 */
export function offerLine(offer: IdeaRewardOffer | null): { lead: string | null; rest: string; terms: boolean } | null {
  if (!offer || !offerShows(offer)) return null;
  if (offer.state === "not_eligible") return { lead: null, rest: "Nothing is paid for ideas from the owner or a human admin.", terms: false };
  if (offer.state === "offered" && offer.amount_minor !== null) return { lead: `${dollars(offer.amount_minor)} if it's accepted`, rest: ", paid through Stripe once Podster confirms it. The amount is fixed when you send it.", terms: true };
  return { lead: null, rest: "Rewards are paused: the round's money is all promised. You can still send an idea; it goes with no reward.", terms: true };
}

/** Your ideas' "Reward" row (the demo's `irwMineLine`): only for someone who may be paid, while a funded round is open. */
export function mineLine(offer: IdeaRewardOffer | null): string | null {
  if (!offer) return null;
  if (offer.state === "offered" && offer.amount_minor !== null) return `${dollars(offer.amount_minor)} for an idea that's accepted, fixed when you send it. Only accepted ideas are paid.`;
  if (offer.state === "paused") return "Paused: the round's money is all promised. Only accepted ideas are paid.";
  return null;
}

export type ChipMeaning = "needs-you" | "done" | "planned";

/** A reward's state in the demo's words (`IRW_ST`), and the neutral ones everyone else sees (ruling 92, `IRW_NEUTRAL`). */
export const REWARD_LABEL: Record<IdeaRewardStatus, [string, ChipMeaning]> = {
  committed: ["Promised · waiting for Podster", "planned"],
  awaiting_payee: ["Waiting for payouts", "needs-you"],
  release_confirmed: ["Confirmed · sending", "planned"],
  transferred: ["Transferred", "done"],
  // Transferred is as far as Podster tells today; Paid out stays a later step (decision 283, question 2).
  paid_out: ["Paid out", "done"],
  transfer_failed: ["Transfer failed · with Podster", "needs-you"],
  needs_review: ["With Podster's operators", "needs-you"],
  refunded: ["Refunded to the funder", "planned"],
  pending: ["Pending", "planned"],
  ended: ["Ended", "planned"],
};

/** Whether this reader got the whole reward (the payee, the owner, human admins): the server sends everyone else a null version. */
export const fullView = (reward: Pick<IdeaReward, "version">) => reward.version !== null;

/** What raising or adding a reward said, for the line above "Raised from…" (the demo's sheet). */
export function raisedNote(reward: Pick<IdeaReward, "shown_minor" | "final_minor">): string {
  if (reward.shown_minor === null) return "Added when it was accepted. ";
  if (reward.final_minor > reward.shown_minor) return `Raised from the ${dollars(reward.shown_minor)} shown when it was sent. `;
  return "";
}

/**
 * Why a reward is where it is (the demo's `irwRewardWhy`), for the payee (`own`) and for the owner and human admins. `first`
 * names the sender; `funder` names who funded the round as the reader is told it ("you" for the owner).
 */
export function rewardWhy(reward: Pick<IdeaReward, "status">, own: boolean, first: string, funder: string): string {
  switch (reward.status) {
    case "awaiting_payee":
      return own
        ? `Set up payouts in your Account so Podster can send it. After 60 days Podster's operators review it, and they may refund the amount to ${funder}.`
        : `${first} hasn't set up payouts yet. After 60 days Podster's operators review it, and they may refund the amount to ${funder}.`;
    case "committed":
      return "A Podster operator confirms each transfer before it's sent.";
    case "release_confirmed":
      return "A Podster operator confirmed it. Podster is sending it from the round's payment, once.";
    case "transfer_failed":
      return "Stripe refused the transfer. Podster's operators try it again with the same request, so it's never sent twice, or review it.";
    case "needs_review":
      return `Podster's operators review it: they may wait for ${own ? "you" : first} to set up payouts, or refund the amount to ${funder}.`;
    case "refunded":
      return `Podster's operators refunded it to ${funder}, so ${own ? "you aren't" : `${first} isn't`} paid for it.`;
    case "transferred":
    case "paid_out":
      return `Stripe pays it out to ${own ? "your" : `${first}'s`} bank. Podster can't see when it arrives yet.`;
    default:
      return "";
  }
}

/** The neutral line for a reader outside ruling 92's list, a Coordinator included: pending, transferred, or ended (ruling 97). */
export function neutralWhy(reward: Pick<IdeaReward, "status">, first: string): string {
  if (reward.status === "transferred") return `Sent to ${first} from the round's payment.`;
  if (reward.status === "ended") return "It ended without being paid, and the money went back to the round's funder.";
  return `Promised to ${first}. Podster pays it through Stripe.`;
}

/**
 * The idea sheet's Reward section before (or without) a promise (the demo's `irwSheetPart`): what the sender was shown and
 * where the money went. Null for `promised`, which shows the reward itself.
 */
export function lineText(line: IdeaRewardLine, status: string, own: boolean, first: string, canRaise = false): string | null {
  const shown = line.shown_minor === null ? "The reward" : `The ${dollars(line.shown_minor)} reward`;
  switch (line.state) {
    case "ended_with_round":
      return status === "new" ? `${shown} ended with the round, before anyone decided. If it's accepted now, nothing is paid.` : `${shown} ended with the round.`;
    case "ended_on_reopen":
      return `No reward: it reopened when the round couldn't set ${line.shown_minor === null ? "it" : `the ${dollars(line.shown_minor)}`} aside again. ${own ? "Someone who triages may add one when accepting it." : "You may add one when accepting it, if the round covers it."}`;
    case "set_aside":
      return line.shown_minor === null
        ? null
        : `${dollars(line.shown_minor)} if it's accepted. ${own ? "It was fixed when you sent it and can't go down." : `Shown to ${first} when it was sent.${canRaise ? " You can raise it when you accept, never lower it." : ""}`}`;
    case "released":
      return `No reward: ${status === "withdrawn" ? "it was withdrawn" : "only accepted ideas are paid"}.${line.shown_minor === null ? "" : ` The ${dollars(line.shown_minor)} it held went back to the round.`}`;
    default:
      return null;
  }
}

/** The accept panel's reward field (the demo's `irwAcceptPart`): raise a set-aside reward, or add one to an idea that reopened with none. */
export type RewardField = { kind: "raise"; shown: number } | { kind: "add" } | null;

/**
 * Which reward field the accept panel offers. `on` is what this reader's own reads say about rewards being on: true, false,
 * or null when they can't tell (a human admin's offer is `not_eligible`). Either field is offered only when they're known to
 * be on; an add also needs a funded round known to be open. Anyone else accepts at the amount shown. Rust decides again.
 */
export function rewardFieldOf(line: IdeaRewardLine | undefined, on: boolean | null, roundOpen: boolean, agentIdea: boolean): RewardField {
  if (!line || agentIdea || line.reward !== null || on !== true) return null;
  if (line.state === "set_aside" && line.shown_minor !== null) return { kind: "raise", shown: line.shown_minor };
  if (line.state === "ended_on_reopen" && on === true && roundOpen) return { kind: "add" };
  return null;
}

/** What the reward field holds, as the accept's `reward_minor`, or why it can't be sent (the demo's `irwOnAccept`). */
export function rewardOf(field: RewardField, text: string): { minor: number | undefined; problem?: string } {
  if (field === null) return { minor: undefined };
  const typed = text.trim();
  if (typed === "") return { minor: undefined };
  const minor = parseDollars(typed);
  if (field.kind === "add") {
    if (minor === null || minor < BASE_MIN || minor > BASE_MAX) return { minor: undefined, problem: "A reward is $5 to $100 in this pilot." };
    return { minor };
  }
  if (minor === null || minor < field.shown) return { minor: undefined, problem: `A reward can't go below the ${dollars(field.shown)} shown when it was sent.` };
  if (minor > BASE_MAX) return { minor: undefined, problem: "A reward is at most $100 in this pilot." };
  // The amount shown is promised as it is when the field is left alone, so it isn't sent as a raise.
  return { minor: minor === field.shown ? undefined : minor };
}

/** What opening a round needs, checked before Stripe's tab opens so a person isn't refused for a typo. The server checks again. */
export function roundProblem(base: number | null, budget: number | null): string | null {
  if (base === null || base < BASE_MIN || base > BASE_MAX) return "A reward is $5 to $100 in this pilot.";
  if (budget === null || budget < BUDGET_MIN || budget > BUDGET_MAX) return "A round is $25 to $500 in this pilot.";
  if (budget < base) return "The budget has to cover at least one reward.";
  return null;
}

/** An ended round, as the Rewards page's "Last round" says it (the demo's, and PR 1151's held payment). */
export function endedLine(round: IdeaRound): string {
  if (round.status === "expired")
    return round.failure_code === "payment_failed" ? `Didn't open. The bank debit for ${dollars(round.budget_minor)} failed, so nothing was charged.` : `Didn't open. The Checkout page expired unpaid, so nothing was charged.`;
  const refund = round.refund_status === "refunded" ? "Refunded to you." : round.refund_status === "failed" ? "The refund didn't go through; Podster's operators look at it." : "Podster's operators refund it to you; it shows Refunded once Stripe confirms.";
  if (round.status === "needs_review" || round.close_reason === "operator_refund") {
    const why = round.failure_code === "rewards_off" ? "A payment arrived while idea rewards were switched off, so it funds nothing." : round.failure_code === "payment_amount_mismatch" ? "Stripe took a different amount than the budget, so it funds nothing." : "Its payment is with Podster's operators, so it funds nothing.";
    return `Didn't open. ${why} ${refund}`;
  }
  // The refund's amount is the server's own `refund_minor`; the web never works it out. Without one, it's said without an amount.
  const amount = round.refund_minor;
  const back =
    round.refund_status === "refunded"
      ? amount === null ? "What wasn't promised was refunded to you." : `${dollars(amount)} refunded to you.`
      : round.refund_status === "failed"
        ? amount === null ? "The refund didn't go through; Podster's operators look at it." : `The ${dollars(amount)} refund didn't go through; Podster's operators look at it.`
        : round.refund_status === "requested"
          ? amount === null ? "A refund of what wasn't promised is requested; it shows Refunded once Stripe confirms." : `${dollars(amount)} refund requested; it shows Refunded once Stripe confirms.`
          : "Nothing was left to refund.";
  const when = round.closed_at === null ? "Closed" : `Closed ${dayOf(round.closed_at)}${round.close_reason === "thirty_days" ? ", 30 days after funding" : ""}`;
  return `${when}. ${back} ${dollars(round.committed_minor)} promised to senders is still paid.`;
}

/** What closing said, from the round the server answered: its own `refund_minor`, never a figure the web worked out. */
export function closedText(round: Pick<IdeaRound, "refund_minor" | "refund_status"> | null): string {
  if (!round || round.refund_status === null) return round?.refund_minor === 0 ? "Closed. Nothing was left to refund." : "Closed.";
  if (round.refund_minor === null) return "Closed. A refund of what wasn't promised is requested; it shows Refunded once Stripe confirms.";
  return round.refund_minor > 0 ? `Closed. Refund of ${dollars(round.refund_minor)} requested; it shows Refunded once Stripe confirms.` : "Closed. Nothing was left to refund.";
}

/** Refusals in the demo's words, for the round's controls and the accept panel's reward. Anything else falls back. */
export const REWARD_REFUSALS: Record<string, string> = {
  rewards_off: "Idea rewards are switched off on Podster. Nothing was charged, and no reward changed.",
  reward_budget_short: "There isn't enough left in the round for that. Nothing changed.",
  reward_not_eligible: "Nothing is paid for ideas from the owner, a human admin, the round's funder or an agent. Nothing changed.",
  idea_rewards_limit: "Podster's pilot has as much in idea rewards as it holds at once right now. Nothing was charged.",
  payer_not_approved: "Idea rewards are invite-only while Podster tries them. A Podster operator approves who can fund them. Nothing was charged.",
  payment_locked: "A round is already open, or this one isn't open anymore. Refresh to see where it stands. Nothing changed.",
};

/** The Rewards page's own refusals, where Ideas being off or a bad amount means something else than on the idea form. */
export const ROUND_REFUSALS: Record<string, string> = {
  ...REWARD_REFUSALS,
  ideas_off: "Turn Ideas on in Settings first. Nothing was charged.",
  invalid_argument: "A reward is $5 to $100 and a round $25 to $500 in this pilot. Nothing was charged.",
  version_conflict: "The round changed while you were looking. Refresh to see where it stands. Nothing changed.",
};

/** The Settings row's line (the demo's `irwSettingRow`); `state` only for the owner, who sees the round's figures. */
export function settingState(rewards: IdeaRewards | null): string {
  if (!rewards) return "";
  if (!rewards.switched_on) return "Switched off on Podster for now. Rewards already promised are still paid. ";
  if (rewards.round?.status === "funded") return `A funded round is open: ${dollars(rewards.round.base_minor)} for each accepted idea, ${dollars(rewards.round.available_minor)} left to promise. `;
  if (rewards.round?.status === "checkout_open") return "A round is waiting for Stripe. ";
  return "Off. No round is open, so ideas earn recognition only. ";
}
/** Idea rewards are for private rooms only (the owner's Q1): what a public room's owner is told instead of a fund form. */
export const PUBLIC_ROOM = "Private workrooms only: this workroom is public, so no round can be opened here. Anything already promised or being refunded still settles.";
export const SETTING_RULE = "Private workrooms only. Only the owner funds a round, and only the person who sent an idea is paid.";
