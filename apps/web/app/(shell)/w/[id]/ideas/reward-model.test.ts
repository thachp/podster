import { describe, expect, it } from "vitest";
import { closedText, dollars, endedLine, lineText, mineLine, neutralWhy, offerLine, rewardFieldOf, rewardOf, rewardsVisible, roundProblem, settingState, type IdeaRewardLine, type IdeaRewards, type IdeaRound } from "./reward-model";

const round = (over: Partial<IdeaRound> = {}): IdeaRound => ({
  id: "ird_1", status: "funded", version: 1, funder_id: "per_Owner", base_minor: 2000, budget_minor: 10000, currency: "usd", fee_minor: 0, payment_method: "card",
  funded_minor: 10000, committed_minor: 2500, reserved_minor: 2000, available_minor: 5500, opened_at: 0, funded_at: 0, closes_at: 0, closed_at: null, close_reason: null,
  refund_minor: null, refund_status: null, failure_code: null, ...over,
});
const rewards = (over: Partial<IdeaRewards> = {}): IdeaRewards => ({ switched_on: false, round: null, ended_rounds: [], owed: [], can: { open: false, close: false }, ...over });
const line = (over: Partial<IdeaRewardLine> = {}): IdeaRewardLine => ({ state: "set_aside", shown_minor: 2000, currency: "usd", round_id: "ird_1", reward: null, ...over });

describe("idea rewards, as the screens say them", () => {
  it("writes whole dollars as the demo does, and keeps cents when there are any", () => {
    expect(dollars(2000)).toBe("$20");
    expect(dollars(2050)).toBe("$20.50");
    expect(dollars(50000)).toBe("$500");
  });

  it("shows nothing while rewards are off with nothing to settle, and the page while money still is", () => {
    expect(rewardsVisible(null)).toBe(false);
    expect(rewardsVisible(rewards())).toBe(false);
    expect(rewardsVisible(rewards({ switched_on: true }))).toBe(true);
    expect(rewardsVisible(rewards({ ended_rounds: [round({ status: "closed", refund_status: "requested" })] }))).toBe(true);
    expect(settingState(rewards({ switched_on: true, round: round() }))).toBe("A funded round is open: $20 for each accepted idea, $55 left to promise. ");
  });

  it("puts a reward line on the Send form only while a funded round is open", () => {
    expect(offerLine(null)).toBeNull();
    expect(offerLine({ state: "switched_off", amount_minor: null, currency: "usd" })).toBeNull();
    expect(offerLine({ state: "no_round", amount_minor: null, currency: "usd" })).toBeNull();
    expect(offerLine({ state: "offered", amount_minor: 2000, currency: "usd" })).toEqual({ lead: "$20 if it's accepted", rest: ", paid through Stripe once Podster confirms it. The amount is fixed when you send it.", terms: true });
    expect(offerLine({ state: "paused", amount_minor: null, currency: "usd" })?.rest).toMatch(/^Rewards are paused/);
    // The owner or a human admin: core answers not_eligible before it looks at the round, so the demo's one line, no terms line.
    expect(offerLine({ state: "not_eligible", amount_minor: null, currency: "usd" })).toEqual({ lead: null, rest: "Nothing is paid for ideas from the owner or a human admin.", terms: false });
    expect(mineLine({ state: "offered", amount_minor: 2000, currency: "usd" })).toBe("$20 for an idea that's accepted, fixed when you send it. Only accepted ideas are paid.");
    expect(mineLine({ state: "not_eligible", amount_minor: null, currency: "usd" })).toBeNull();
  });

  it("offers a raise on a set-aside reward only when rewards are known to be on, and an add only into an open round", () => {
    expect(rewardFieldOf(line(), true, true, false)).toEqual({ kind: "raise", shown: 2000 });
    // Only when this reader's own read says rewards are on (the 1170 review, L2): a human admin who can't tell gets none.
    expect(rewardFieldOf(line(), null, false, false)).toBeNull();
    expect(rewardFieldOf(line(), false, true, false)).toBeNull();
    expect(rewardFieldOf(line({ state: "ended_on_reopen" }), true, true, false)).toEqual({ kind: "add" });
    expect(rewardFieldOf(line({ state: "ended_on_reopen" }), null, false, false)).toBeNull();
    expect(rewardFieldOf(line(), true, true, true)).toBeNull();
    expect(rewardFieldOf(undefined, true, true, false)).toBeNull();
  });

  it("sends a raise only above what was shown, never below it or past $100", () => {
    const raise = { kind: "raise" as const, shown: 2000 };
    expect(rewardOf(raise, "20")).toEqual({ minor: undefined });
    expect(rewardOf(raise, "$30")).toEqual({ minor: 3000 });
    expect(rewardOf(raise, "15").problem).toBe("A reward can't go below the $20 shown when it was sent.");
    expect(rewardOf(raise, "101").problem).toBe("A reward is at most $100 in this pilot.");
    expect(rewardOf({ kind: "add" }, "")).toEqual({ minor: undefined });
    expect(rewardOf({ kind: "add" }, "4").problem).toBe("A reward is $5 to $100 in this pilot.");
    expect(rewardOf({ kind: "add" }, "10")).toEqual({ minor: 1000 });
  });

  it("checks a round's figures before Stripe's tab opens", () => {
    expect(roundProblem(2000, 10000)).toBeNull();
    expect(roundProblem(400, 10000)).toBe("A reward is $5 to $100 in this pilot.");
    expect(roundProblem(2000, 60000)).toBe("A round is $25 to $500 in this pilot.");
    expect(roundProblem(5000, 2500)).toBe("The budget has to cover at least one reward.");
    expect(roundProblem(null, 10000)).not.toBeNull();
  });

  it("says how a round ended, a held payment included", () => {
    expect(endedLine(round({ status: "expired", failure_code: "checkout_expired" }))).toBe("Didn't open. The Checkout page expired unpaid, so nothing was charged.");
    expect(endedLine(round({ status: "needs_review", failure_code: "rewards_off" }))).toMatch(/^Didn't open. A payment arrived while idea rewards were switched off, so it funds nothing. Podster's operators refund it to you/);
    expect(endedLine(round({ status: "closed", closed_at: null, refund_minor: 7500, refund_status: "requested" }))).toBe("Closed. $75 refund requested; it shows Refunded once Stripe confirms. $25 promised to senders is still paid.");
    expect(endedLine(round({ status: "closed", closed_at: null, refund_minor: 7500, refund_status: "refunded" }))).toMatch(/\$75 refunded to you\./);
    // The server's figure, never funded minus promised (here $75); without one, no amount at all (the 1170 review, L1).
    expect(endedLine(round({ status: "closed", closed_at: null, refund_minor: 6000, refund_status: "requested" }))).toMatch(/^Closed. \$60 refund requested/);
    expect(endedLine(round({ status: "closed", closed_at: null, refund_minor: null, refund_status: "requested" }))).toBe("Closed. A refund of what wasn't promised is requested; it shows Refunded once Stripe confirms. $25 promised to senders is still paid.");
    expect(closedText(round({ status: "closed", refund_minor: 6000, refund_status: "requested" }))).toBe("Closed. Refund of $60 requested; it shows Refunded once Stripe confirms.");
    expect(closedText(round({ status: "closed", refund_minor: null, refund_status: "requested" }))).not.toMatch(/\$/);
  });

  it("tells an idea's sender and triagers where its reward went, and everyone outside ruling 92 only a neutral line", () => {
    expect(lineText(line(), "new", true, "You")).toBe("$20 if it's accepted. It was fixed when you sent it and can't go down.");
    expect(lineText(line(), "new", false, "Rosa", true)).toBe("$20 if it's accepted. Shown to Rosa when it was sent. You can raise it when you accept, never lower it.");
    expect(lineText(line(), "new", false, "Rosa")).toBe("$20 if it's accepted. Shown to Rosa when it was sent.");
    expect(lineText(line({ state: "released" }), "withdrawn", false, "Rosa")).toBe("No reward: it was withdrawn. The $20 it held went back to the round.");
    expect(lineText(line({ state: "ended_with_round" }), "new", false, "Rosa")).toBe("The $20 reward ended with the round, before anyone decided. If it's accepted now, nothing is paid.");
    expect(neutralWhy({ status: "pending" }, "Rosa")).toBe("Promised to Rosa. Podster pays it through Stripe.");
    expect(neutralWhy({ status: "transferred" }, "Rosa")).toBe("Sent to Rosa from the round's payment.");
  });
});
