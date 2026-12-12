// The idea-reward check, on mutated copies of the real contract: each rule in idea-rewards.mjs finds what it must, so
// "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { ideaRewardProblems, wordsOf } from "./idea-rewards.mjs";
import { operationsOf } from "./paid-tasks.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("openapi.yaml", import.meta.url), "utf8");
const classesText = readFileSync(new URL("capabilities.yaml", import.meta.url), "utf8");
const fresh = () => ({ api: parse(text), classes: parse(classesText), text });
const op = (api, id) => operationsOf(api).get(id).op;
const schema = (api, name) => api.components.schemas[name];
const finds = (prefix, mutate) => {
  const input = fresh();
  mutate(input);
  return ideaRewardProblems(input.api, input.classes, input.text).some((p) => p.startsWith(prefix));
};
const ROUNDS = "/v1/workspaces/{ws}/ideas/rounds";

{
  const { api, classes } = fresh();
  const problems = ideaRewardProblems(api, classes, text);
  check(problems.length === 0, `the contract as it is passes${problems.length ? `: ${problems.join("; ")}` : ""}`);
}

// The routes.
check(finds("openIdeaRound: the idea-reward operation is missing", ({ api }) => { delete api.paths[ROUNDS].post; }), "a missing operation is found");
check(finds("openIdeaRound: must be POST", ({ api }) => { api.paths["/v1/workspaces/{ws}/idea-rounds"] = api.paths[ROUNDS]; delete api.paths[ROUNDS]; }), "a moved operation is found");
check(finds("getIdeaRewards: must be a query", ({ api }) => { op(api, "getIdeaRewards").tags = ["commands"]; }), "a query tagged as a command is found");
check(finds("closeIdeaRound: a command lacks an idempotency key", ({ api }) => { op(api, "closeIdeaRound").parameters = []; }), "a command without a key is found");
check(finds("confirmIdeaRewardTransfer: its summary must say slice R7", ({ api }) => { op(api, "confirmIdeaRewardTransfer").summary = op(api, "confirmIdeaRewardTransfer").summary.replace("**Not built (idea rewards, slice R7).**", ""); }), "a summary that hides it isn't built is found");

// The kill switches, the test key and private rooms.
check(finds("openIdeaRound: its summary must say it answers `rewards_off`", ({ api }) => { op(api, "openIdeaRound").summary = op(api, "openIdeaRound").summary.replace("while `IDEA_REWARDS` or `PAID_TASKS` isn't", "while `IDEA_REWARDS` isn't"); }), "a new round open while a switch is off is found");
check(finds("closeIdeaRound: its summary must say it keeps working", ({ api }) => { op(api, "closeIdeaRound").summary = op(api, "closeIdeaRound").summary.replace("It keeps working while `IDEA_REWARDS` or `PAID_TASKS` is off", "It stops while off"); }), "a close (a refund) blocked by the switch is found");
check(finds("confirmIdeaRewardTransfer: its summary must say it keeps working", ({ api }) => { const o = op(api, "confirmIdeaRewardTransfer"); o.summary += " while `IDEA_REWARDS` or `PAID_TASKS` isn't `\"true\"` it answers `rewards_off` (404)"; }), "a promised reward stopped by the switch is found");
check(finds("getIdeaRewardOffer: its summary must say a key that isn't a test key", ({ api }) => { op(api, "getIdeaRewardOffer").summary = op(api, "getIdeaRewardOffer").summary.replace("rk_test_", "rk_"); }), "a missing test-key guard is found");
check(finds("openIdeaRound: its summary must say a public room", ({ api }) => { op(api, "openIdeaRound").summary = op(api, "openIdeaRound").summary.replace("in a public room it answers `rewards_off` (404)", "public rooms too"); }), "a round in a public room is found");
check(finds("closeIdeaRound: its summary must not refuse a public room", ({ api }) => { op(api, "closeIdeaRound").summary += " And in a public room it answers `rewards_off` (404)."; }), "a refund blocked by visibility is found");

// People only, and no capability reaches a reward.
check(finds("getIdeaRewards: must be person_only", ({ classes }) => { classes.person_only = classes.person_only.filter((id) => id !== "getIdeaRewards"); }), "a reward read open to agents is found");
check(finds("refundIdeaRoundAsOperator: its summary must say an agent credential", ({ api }) => { const o = op(api, "refundIdeaRoundAsOperator"); o.summary = o.summary.replace("`person_only` (403)", "an error"); }), "a summary that doesn't refuse agents is found");
check(finds("get_rewards: no capability may reach an idea reward", ({ classes }) => { classes.capabilities.get_rewards = { kind: "query", operation: "getIdeaRewards" }; }), "a capability on a reward route is found");
check(finds("check_round: no capability may reach an idea reward", ({ classes }) => { classes.capabilities.check_round = { kind: "query", operation: "getTask" }; }), "a capability named for a round is found");
check(finds("get_task: reaches IdeaReward", ({ api }) => { schema(api, "Task").properties.reward = { $ref: "#/components/schemas/IdeaReward" }; }), "a reward schema a capability reaches is found");
check(finds("submit_idea: reaches IdeaRewardLine", ({ api }) => { schema(api, "AgentIdeaSent").properties.reward = { $ref: "#/components/schemas/IdeaRewardLine" }; }), "a reward line on the agent's idea answer is found");
check(finds("confirmIdeaRewardTransfer: its summary must refuse an operator", ({ api }) => { const o = op(api, "confirmIdeaRewardTransfer"); o.summary = o.summary.replace("`self_review` (403)", "an error"); }), "an operator confirming their own reward is found");

// The money rules.
check(finds("openIdeaRound: its summary must say \"`succeeded`, for exactly the budget\"", ({ api }) => { const o = op(api, "openIdeaRound"); o.summary = o.summary.replace("`succeeded`, for exactly the budget", "paid"); }), "a round funded before a succeeded read is found");
check(finds("openIdeaRound: its summary must say \"card for 100000 cents", ({ api }) => { const o = op(api, "openIdeaRound"); o.summary = o.summary.replace("ACH Direct Debit", "card"); }), "a missing ACH rule is found");
check(finds("confirmIdeaRewardTransfer: its summary must say \"`source_transaction`", ({ api }) => { const o = op(api, "confirmIdeaRewardTransfer"); o.summary = o.summary.replace("`source_transaction` set to the round's charge", "a transfer"); }), "a transfer not tied to the round's charge is found");
check(finds("closeIdeaRound: its summary must say \"Every reward set aside", ({ api }) => { const o = op(api, "closeIdeaRound"); o.summary = o.summary.replace("Every reward set aside from this round and not promised ends, whatever the idea's state", "Rewards on new ideas end"); }), "reservations outliving their round are found");
check(finds("acceptIdea: its summary must name `reward_budget_short`", ({ api }) => { const o = op(api, "acceptIdea"); o.summary = o.summary.replace("`reward_budget_short`", "a refusal"); }), "an accept without the budget refusal is found");
check(finds("AcceptIdea.reward_minor: an integer of 500 to 10000", ({ api }) => { schema(api, "AcceptIdea").properties.reward_minor.minimum = 0; }), "a reward under 5 USD is found");
check(finds("Idea.reward: must be the IdeaRewardLine", ({ api }) => { schema(api, "Idea").required.push("reward"); }), "a required reward on every idea is found");
check(finds("Idea.reward: must be the IdeaRewardLine", ({ api }) => { delete schema(api, "Idea").properties.reward["x-audience"]; }), "a reward line not marked for people only is found");
check(finds("acceptIdea: slice R6 built its reward line", ({ api }) => { const o = op(api, "acceptIdea"); o.summary = o.summary.replace("**Built (idea rewards, slice R6):**", "**Not built (idea rewards, slice R6):**"); }), "an accept still saying its reward line is unbuilt is found");
check(finds("IdeaRewardLine: slice R6 built the reward line", ({ api }) => { const l = schema(api, "IdeaRewardLine"); l.description = l.description.replace("**Built", "**Not built"); }), "a reward line still saying it is unbuilt is found");
check(finds("AcceptIdea.reward_minor: an integer of 500 to 10000", ({ api }) => { const f = schema(api, "AcceptIdea").properties.reward_minor; f.description = f.description.replace("**Built", "**Not built"); }), "a raise field still saying it is unbuilt is found");

// Review of PR 1086: agents' ideas, every owed reward, who sees the payout, room deletion, whole-word names.
check(finds("acceptIdea: its summary must say \"no triager adds or raises", ({ api }) => { const o = op(api, "acceptIdea"); o.summary = o.summary.replace(", one that reopened included,", ","); }), "a reward on an agent's reopened idea is found");
check(finds("acceptIdea: its summary must say \"An idea an agent sent", ({ api }) => { const o = op(api, "acceptIdea"); o.summary = o.summary.replace("An idea an agent sent (`submitAgentIdea`", "An idea (`submitIdea`"); }), "a missing agent-idea refusal is found");
check(finds("AcceptIdea.reward_minor: its description must refuse an idea an agent sent", ({ api }) => { const f = schema(api, "AcceptIdea").properties.reward_minor; f.description = f.description.replace("Never on an idea an agent sent: 403 `reward_not_eligible`.", ""); }), "a raise field open to an agent's idea is found");
check(finds("IdeaRewards.owed: every reward not yet transferred", ({ api }) => { schema(api, "IdeaRewards").properties.owed.maxItems = 100; }), "a capped list of owed rewards is found");
check(finds("IdeaRewards.owed: every reward not yet transferred", ({ api }) => { const f = schema(api, "IdeaRewards").properties.owed; f.description = "Rewards from the open and the last round."; }), "owed rewards from only the last round are found");
check(finds("IdeaRewards.ended_rounds: every ended round", ({ api }) => { const f = schema(api, "IdeaRewards").properties.ended_rounds; f.description = "The newest round that ended."; }), "an expired round hiding an earlier refund is found");
check(finds("IdeaReward: must say a reader other than the payee", ({ api }) => { const s = schema(api, "IdeaReward"); s.description = s.description.replace("`status` is only a neutral `pending`", "`status` is as it is"); }), "a payout shown to a Coordinator is found");
check(finds("IdeaReward: must say a reader other than the payee", ({ api }) => { const s = schema(api, "IdeaReward"); s.description = s.description.replace("`awaiting_payee`, `needs_review`, `transfer_failed`, `paid_out` and `refunded` never show", "`paid_out` never shows"); }), "payee readiness shown to a Coordinator is found (ruling 92)");
check(finds("IdeaReward.status: must be exactly", ({ api }) => { const f = schema(api, "IdeaReward").properties.status; f.enum = f.enum.filter((s) => s !== "pending"); }), "a missing neutral pending state is found");
check(finds("IdeaReward.status: must be exactly", ({ api }) => { const f = schema(api, "IdeaReward").properties.status; f.enum = f.enum.filter((s) => s !== "ended"); }), "a missing neutral ended state is found (ruling 97)");
check(finds("IdeaReward: must say a reader other than the payee", ({ api }) => { const s = schema(api, "IdeaReward"); s.description = s.description.replace(", or `ended` for a reward refunded to the funder without ever being transferred (ruling 97)", ""); }), "a refunded reward left pending forever is found (ruling 97)");
check(finds("IdeaRewards.owed: every reward not yet transferred", ({ api }) => { const f = schema(api, "IdeaRewards").properties.owed; f.description = f.description.replace("each not yet transferred or refunded", "each not yet `paid_out` or refunded"); }), "owed rewards past their transfer are found (ruling 92)");
check(finds("IdeaReward.payout_status: only for the payee", ({ api }) => { const f = schema(api, "IdeaReward").properties.payout_status; f.description = "The bank payout."; }), "a payout status for every reader is found");
check(finds("openIdeaRound: its summary must say R6 refuses going public", ({ api }) => { const o = op(api, "openIdeaRound"); o.summary = o.summary.replace("not yet `paid_out` or refunded (IDEAS.md section 10)", "that isn't final"); }), "a room deletable with money open is found");
check(!finds("background_sync: no capability may reach", ({ classes }) => { classes.capabilities.background_sync = { kind: "query", operation: "getTask" }; }), "a name only containing \"round\" isn't taken for a round");
check(finds("get_round_state: no capability may reach", ({ classes }) => { classes.capabilities.get_round_state = { kind: "query", operation: "getTask" }; }), "a name with the word round is found");
check(wordsOf("getIdeaRewards /v1/x/{round}").join() === "get,idea,rewards,v1,x,round", "names split into whole words");

// The schemas.
check(finds("IdeaReward: must hold exactly", ({ api }) => { schema(api, "IdeaReward").properties.payee_email = { type: "string" }; schema(api, "IdeaReward").required.push("payee_email"); }), "a new field on a reward is found");
check(finds("IdeaRound: must be closed", ({ api }) => { delete schema(api, "IdeaRound").additionalProperties; }), "an open round schema is found");
check(finds("OperatorIdeaReward.stripe: must be closed", ({ api }) => { delete schema(api, "OperatorIdeaReward").properties.stripe.additionalProperties; }), "an open Stripe ID list is found");
check(finds("IdeaRound.currency: must be exactly usd", ({ api }) => { schema(api, "IdeaRound").properties.currency.enum.push("eur"); }), "a second currency is found");
check(finds("IdeaRound.fee_minor: must be const 0", ({ api }) => { schema(api, "IdeaRound").properties.fee_minor = { type: "integer" }; }), "a Podster fee is found");
check(finds("OpenIdeaRound.budget_minor: must be 2500 to 50000", ({ api }) => { schema(api, "OpenIdeaRound").properties.budget_minor.maximum = 100000; }), "a round over 500 USD is found");
check(finds("IdeaReward.status: must be exactly", ({ api }) => { schema(api, "IdeaReward").properties.status.enum.push("paid_to_agent"); }), "a new reward state is found");
check(finds("IdeaRewardLine.state: must be exactly", ({ api }) => { schema(api, "IdeaRewardLine").properties.state.enum.pop(); }), "a missing line state is found");

// The reasons, named only.
check(finds("reward_not_eligible: an idea-reward reason isn't named", (input) => { input.text = input.text.replaceAll("`reward_not_eligible`", "a refusal"); }), "an unnamed reason is found");
check(finds("rewards_off: an answered idea-reward reason must be in Error.code", ({ api }) => { const codes = schema(api, "Error").properties.error.properties.code; codes.enum = codes.enum.filter((c) => c !== "rewards_off"); }), "an answered reason missing from Error.code is found");

if (failed) { console.error(`${failed} idea-reward check test(s) failed`); process.exit(1); }
console.log("idea-rewards.mjs: every rule finds what it must");
