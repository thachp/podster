// Idea rewards (issue 919 phase 2, docs/spec/IDEAS.md sections 7.2 to 7.6 and 12.1; the owner's Q1 to Q7 of 2026-12-04):
// the contract only, every reward route at once, each built later by the slice its summary names.
//
// - Each route is a person's, never an agent's (section 7.2): it's person_only, its summary says an agent credential gets
//   `person_only`, and no capability reaches one, by operation, path or name, nor any reward schema, at any depth.
// - Each summary says it isn't built and what it answers until then (`not_found`, or `idea_not_found` for the one path the
//   room reads as an idea's today), what it answers behind `IDEA_REWARDS` and
//   `PAID_TASKS` (section 7.6: off refuses only a new round; reads, closes, refunds and promised rewards keep working),
//   behind the test-key guard, and how the room's visibility bears on it (a new round only in a private room).
// - The schemas are closed and hold exactly the fields listed here: an allow-list, so a new field fails until it's added on
//   purpose. USD only, no Podster fee, and the Q6 figures as bounds.
// - The new reasons joined `Error.code` with slice R6, which answers them; check.mjs's scan holds the enum to what the
//   code answers.
// idea-rewards.test.mjs shows each rule finds what it must.
import { MONEY_WORDS, operationsOf, reachableSchemas } from "./paid-tasks.mjs";

export const REWARDS = {
  getIdeaRewards: ["get", "/v1/workspaces/{ws}/ideas/rewards", "R6"],
  getIdeaRewardOffer: ["get", "/v1/workspaces/{ws}/ideas/rewards/offer", "R6"],
  openIdeaRound: ["post", "/v1/workspaces/{ws}/ideas/rounds", "R6"],
  closeIdeaRound: ["post", "/v1/workspaces/{ws}/ideas/rounds/{round}/close", "R6"],
  listOperatorIdeaRewards: ["get", "/v1/operator/idea-rewards", "R7"],
  confirmIdeaRewardTransfer: ["post", "/v1/operator/idea-rewards/{reward}/confirm", "R7"],
  refundIdeaRewardAsOperator: ["post", "/v1/operator/idea-rewards/{reward}/refund", "R7"],
  refundIdeaRoundAsOperator: ["post", "/v1/operator/idea-rounds/{round}/refund", "R7"],
  readIdeaRoundChargeAsOperator: ["post", "/v1/operator/idea-rounds/{round}/read-charge", "R7"],
};
/** What an unbuilt route answers when the room already reads its path as something else: `GET .../ideas/{idea}`. */
const UNBUILT = { getIdeaRewards: "a person gets `idea_not_found` (404), as for an idea that doesn't exist" };
/** The operations a merged slice built. Each summary says so, and no longer that it answers `not_found` until then. */
const BUILT = ["getIdeaRewards", "getIdeaRewardOffer", "openIdeaRound", "closeIdeaRound", "listOperatorIdeaRewards", "confirmIdeaRewardTransfer", "refundIdeaRewardAsOperator", "refundIdeaRoundAsOperator", "readIdeaRoundChargeAsOperator"];
/** The kill switches (section 7.6): only a new round refuses while either is off. */
const OFF_REFUSES = ["openIdeaRound"];
const OFF = "while `IDEA_REWARDS` or `PAID_TASKS` isn't `\"true\"` it answers `rewards_off` (404)";
const KEEPS = "It keeps working while `IDEA_REWARDS` or `PAID_TASKS` is off";
const TEST_KEY = "whenever `STRIPE_API_KEY` doesn't start with `rk_test_` it answers `rewards_off` (404)";
/** New money goes in only in a private room (the owner's Q1); nothing already there is blocked by the room's visibility. */
const PUBLIC_REFUSES = ["openIdeaRound"];
const PUBLIC = "in a public room it answers `rewards_off` (404)";
const VISIBILITY = "The room's visibility never blocks it";
const PERSON = "an agent credential, of any role or preset, the Coordinator agent included, gets `person_only` (403)";
/** Words a capability's name, operation or path may not hold, beyond paid tasks' money words: whole words only, so
 * `background` or `around` never match. A name is split at `_`, `/`, `-`, `{`, `}` and camelCase humps. */
export const REWARD_WORDS = new Set(["reward", "rewards", "round", "rounds"]);
export const wordsOf = (text) => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const namesReward = (text) => wordsOf(text).some((word) => REWARD_WORDS.has(word));
/** Schemas no capability's operation may reach, at any depth. */
export const PERSON_SCHEMAS = ["IdeaRound", "IdeaReward", "IdeaRewardLine", "IdeaRewardOffer", "IdeaRewards", "IdeaRoundCheckout", "OperatorIdeaReward", "OperatorIdeaRound", "OperatorIdeaRewardList"];
/** Exactly what each holds. */
export const ALLOWED = {
  OpenIdeaRound: ["base_minor", "budget_minor", "currency"],
  IdeaRewardVersion: ["version"],
  IdeaRound: ["id", "status", "version", "funder_id", "base_minor", "budget_minor", "currency", "fee_minor", "payment_method", "funded_minor", "committed_minor", "reserved_minor", "available_minor", "opened_at", "funded_at", "closes_at", "closed_at", "close_reason", "refund_minor", "refund_status", "failure_code"],
  IdeaRoundCheckout: ["url", "expires_at", "round"],
  IdeaReward: ["id", "idea_id", "idea_key", "round_id", "payee_id", "status", "version", "shown_minor", "final_minor", "currency", "committed_by", "committed_at", "payee_ready_by", "release_confirmed_at", "transferred_at", "payout_status", "review_reason", "refund_status"],
  IdeaRewardLine: ["state", "shown_minor", "currency", "round_id", "reward"],
  IdeaRewardOffer: ["state", "amount_minor", "currency"],
  IdeaRewards: ["switched_on", "round", "ended_rounds", "owed", "can"],
  OperatorIdeaReward: ["workspace_id", "reward", "stripe"],
  OperatorIdeaRound: ["workspace_id", "round", "stripe", "hold", "charge_read_owed"],
  OperatorIdeaRewardList: ["rewards", "rounds", "next_cursor"],
};
/** The states the demo (apps/demo, Idea rewards) shows, in IDEAS.md section 7.5's words. */
const ROUND_STATES = "checkout_open,funded,closed,expired,needs_review";
const REWARD_STATES = "committed,awaiting_payee,release_confirmed,transferred,paid_out,transfer_failed,needs_review,refunded,pending,ended";
const LINE_STATES = "set_aside,released,ended_with_round,ended_on_reopen,promised";
const OFFER_STATES = "offered,paused,not_eligible,no_round,switched_off";
/** Section 11.2's reward reasons, named only until a slice answers them. */
const REASONS = ["rewards_off", "reward_budget_short", "reward_not_eligible", "idea_rewards_limit", "payments_open", "payer_not_approved", "self_review", "person_only"];
const NEW_REASONS = ["rewards_off", "reward_budget_short", "reward_not_eligible", "idea_rewards_limit"];
/** The Q6 figures, in cents. */
const BASE = [500, 10000];
const BUDGET = [2500, 50000];
const closed = (schema) => schema?.additionalProperties === false && (schema?.required ?? []).slice().sort().join() === Object.keys(schema?.properties ?? {}).sort().join();

/** Problems with the idea-reward contract. `classes` is capabilities.yaml parsed; `text` is openapi.yaml's raw text. */
export function ideaRewardProblems(api, classes, text) {
  const problems = [];
  const operations = operationsOf(api);
  const { capabilities = {}, person_only: personOnly = [] } = classes;
  const schemas = api.components?.schemas ?? {};
  for (const [id, [method, path, slice]] of Object.entries(REWARDS)) {
    const found = operations.get(id);
    if (!found) { problems.push(`${id}: the idea-reward operation is missing`); continue; }
    if (found.method !== method || found.path !== path) problems.push(`${id}: must be ${method.toUpperCase()} ${path}`);
    const summary = found.op.summary ?? "";
    if (BUILT.includes(id)) {
      if (!summary.includes(`**Built (idea rewards, slice ${slice}).**`) || summary.includes("Not built")) problems.push(`${id}: its summary must say slice ${slice} built it`);
    } else if (!summary.includes(`**Not built (idea rewards, slice ${slice}).**`) || !summary.includes(UNBUILT[id] ?? "`not_found` (404), as a route that doesn't exist")) problems.push(`${id}: its summary must say slice ${slice} builds it, and that it answers \`not_found\` until then`);
    if (OFF_REFUSES.includes(id) ? !summary.includes(OFF) || summary.includes(KEEPS) : !summary.includes(KEEPS) || summary.includes(OFF)) problems.push(`${id}: its summary must say ${OFF_REFUSES.includes(id) ? "it answers `rewards_off` while IDEA_REWARDS or PAID_TASKS is off" : "it keeps working while IDEA_REWARDS or PAID_TASKS is off, and not that it refuses"}`);
    if (!summary.includes(TEST_KEY)) problems.push(`${id}: its summary must say a key that isn't a test key answers \`rewards_off\``);
    if (PUBLIC_REFUSES.includes(id) !== summary.includes(PUBLIC)) problems.push(`${id}: its summary must ${PUBLIC_REFUSES.includes(id) ? "say a public room answers `rewards_off`" : "not refuse a public room"}`);
    if (PUBLIC_REFUSES.includes(id) === summary.includes(VISIBILITY)) problems.push(`${id}: its summary must ${PUBLIC_REFUSES.includes(id) ? "not " : ""}say the room's visibility never blocks it`);
    if (!personOnly.includes(id)) problems.push(`${id}: must be person_only`);
    if (!summary.includes(PERSON)) problems.push(`${id}: its summary must say an agent credential gets \`person_only\``);
    const hasKey = (found.op.parameters ?? []).some((p) => p.$ref?.endsWith("/idempotencyKey"));
    if ((method !== "get") !== hasKey) problems.push(`${id}: ${hasKey ? "a query takes" : "a command lacks"} an idempotency key`);
    if (!(found.op.tags ?? []).includes(method === "get" ? "queries" : "commands")) problems.push(`${id}: must be a ${method === "get" ? "query" : "command"}`);
  }
  // Operators never act on a round they funded or a reward they're paid.
  for (const id of ["confirmIdeaRewardTransfer", "refundIdeaRewardAsOperator", "refundIdeaRoundAsOperator", "readIdeaRoundChargeAsOperator"]) if (!operations.get(id)?.op.summary?.includes("`self_review` (403)")) problems.push(`${id}: its summary must refuse an operator who funded the round or is paid the reward, \`self_review\``);
  // Funded only on Podster's own read of a succeeded payment, ACH over 1,000 USD (ruling 43), checks before Stripe.
  const open = operations.get("openIdeaRound")?.op.summary ?? "";
  for (const phrase of ["`succeeded`, for exactly the budget", "card for 100000 cents (1,000 USD) or less, ACH Direct Debit (Stripe's `us_bank_account`) over it", "Every one of these checks passes before anything is sent to Stripe", "`idea_rewards_limit` (429)", "`payer_not_approved` (403)"]) if (!open.includes(phrase)) problems.push(`openIdeaRound: its summary must say "${phrase}"`);
  // Never sent twice: a transfer's or refund's Stripe key is built from IDs; transfers only from the round's own charge.
  const confirm = operations.get("confirmIdeaRewardTransfer")?.op.summary ?? "";
  for (const phrase of ["`source_transaction` set to the round's charge", "idempotency key built from the reward's ID", "nothing is transferred until the charge has succeeded", "only ever the person who sent the idea"]) if (!confirm.includes(phrase)) problems.push(`confirmIdeaRewardTransfer: its summary must say "${phrase}"`);
  // IDEAS.md section 10: R6 refuses going public and deleting the room while money is open, in the section's words.
  if (!open.includes("Slice R6 must also refuse going public (`setRoomVisibility`) and deleting the room (`deleteWorkspace`) with `payments_open` (409) while the room has an open round (`checkout_open` or `funded`) or a reward not yet `paid_out` or refunded")) problems.push("openIdeaRound: its summary must say R6 refuses going public and room deletion with `payments_open` while a round is open or a reward isn't yet `paid_out` or refunded");
  // The owner's page lists every reward still owed and every ended round whose refund isn't settled, from any round.
  const page = schemas.IdeaRewards?.properties ?? {};
  if (page.owed?.items?.$ref !== "#/components/schemas/IdeaReward" || "maxItems" in (page.owed ?? {}) || !(page.owed?.description ?? "").includes("Every reward still owed, from any round") || !(page.owed?.description ?? "").includes("each not yet transferred or refunded") || /\b400\b/.test(page.owed?.description ?? "")) problems.push("IdeaRewards.owed: every reward not yet transferred or refunded, from any round, uncapped, bounded by the 2,000 USD limit (ruling 92)");
  if (page.ended_rounds?.items?.$ref !== "#/components/schemas/IdeaRound" || "maxItems" in (page.ended_rounds ?? {}) || !(page.ended_rounds?.description ?? "").includes("An expired round never hides an earlier round's pending refund")) problems.push("IdeaRewards.ended_rounds: every ended round whose refund isn't settled, so an expired round never hides an earlier refund");
  // The payout is the payee's, the owner's, human admins' and operators' only, as for paid tasks.
  const reward = schemas.IdeaReward ?? {};
  // Ruling 92: payee readiness and the payout too; anyone else sees only a neutral `pending`, then `transferred`, or
  // `ended` for a reward refunded without a transfer (ruling 97).
  if (!(reward.description ?? "").includes("to anyone else, a Coordinator or other triager included, `status` is only a neutral `pending` until the reward is transferred, then `transferred`, or `ended` for a reward refunded to the funder without ever being transferred (ruling 97), so `awaiting_payee`, `needs_review`, `transfer_failed`, `paid_out` and `refunded` never show, and `payee_ready_by`, `review_reason`, `payout_status` and `refund_status` are null")) problems.push("IdeaReward: must say a reader other than the payee, owner, human admins and operators sees only `pending`, then `transferred`, or `ended` if refunded without a transfer (rulings 92 and 97)");
  if (!(reward.properties?.payout_status?.description ?? "").includes("Only for the payee, the room's owner, human admins and operators")) problems.push("IdeaReward.payout_status: only for the payee, the owner, human admins and operators");
  const close = operations.get("closeIdeaRound")?.op.summary ?? "";
  for (const phrase of ["one partial refund", "The rewards promised are still paid", "Every reward set aside from this round and not promised ends, whatever the idea's state"]) if (!close.includes(phrase)) problems.push(`closeIdeaRound: its summary must say "${phrase}"`);
  // Accept: raise, never lower; the budget and eligibility refusals.
  const accept = operations.get("acceptIdea")?.op.summary ?? "";
  for (const reason of ["`reward_budget_short`", "`reward_not_eligible`"]) if (!accept.includes(reason)) problems.push(`acceptIdea: its summary must name ${reason}`);
  // Only people are paid (decision 282; rulings 44 and 51): an idea an agent sent never gets a reward, added or raised,
  // reopened or not, and the refusal is `reward_not_eligible`.
  for (const phrase of ["An idea an agent sent (`submitAgentIdea`", "no triager adds or raises a reward on an agent's idea, one that reopened included, and any `reward_minor` on one is 403 `reward_not_eligible`"]) if (!accept.includes(phrase)) problems.push(`acceptIdea: its summary must say "${phrase}"`);
  const raise = schemas.AcceptIdea?.properties?.reward_minor;
  if (!(raise?.description ?? "").includes("Never on an idea an agent sent: 403 `reward_not_eligible`")) problems.push("AcceptIdea.reward_minor: its description must refuse an idea an agent sent");
  if (raise?.type !== "integer" || raise.minimum !== BASE[0] || raise.maximum !== BASE[1] || !/\*\*Built \(idea rewards, slice R6\)\*\*/.test(raise.description ?? "") || /Not built/.test(raise.description ?? "")) problems.push("AcceptIdea.reward_minor: an integer of 500 to 10000 cents, and its description says slice R6 built it");
  if ((schemas.AcceptIdea?.required ?? []).includes("reward_minor")) problems.push("AcceptIdea.reward_minor: can't be required");
  const line = schemas.Idea?.properties?.reward;
  if (line?.$ref !== "#/components/schemas/IdeaRewardLine" || (schemas.Idea?.required ?? []).includes("reward") || line?.["x-audience"] !== "people") problems.push("Idea.reward: must be the IdeaRewardLine schema, not required, and marked `x-audience: people` (ruling 100)");
  // Slice R6's second half built the lines: no idea route says they're unbuilt.
  for (const id of ["submitIdea", "acceptIdea", "reopenIdea", "getIdea"]) if ((operations.get(id)?.op.summary ?? "").includes("Not built (idea rewards")) problems.push(`${id}: slice R6 built its reward line; its summary must not say it isn't`);
  for (const schema of ["Idea", "IdeaRewardLine"]) if (JSON.stringify(schemas[schema] ?? {}).includes("Not built (idea rewards")) problems.push(`${schema}: slice R6 built the reward line; it must not say it isn't`);
  // No capability reaches a reward, by operation, path or name, nor any reward schema, at any depth.
  const rewardPaths = new Set(Object.values(REWARDS).map(([, path]) => path));
  for (const [name, cap] of Object.entries(capabilities)) {
    const found = operations.get(cap.operation);
    if (REWARDS[cap.operation] || rewardPaths.has(found?.path) || MONEY_WORDS.test(`${name} ${cap.operation} ${found?.path ?? ""}`) || namesReward(`${name} ${cap.operation} ${found?.path ?? ""}`)) problems.push(`${name}: no capability may reach an idea reward (IDEAS.md section 7.2)`);
    if (!found) continue;
    const reached = reachableSchemas(api, [found.item.parameters, found.op]);
    for (const schema of PERSON_SCHEMAS) if (reached.has(schema)) problems.push(`${name}: reaches ${schema}, which no agent may read`);
  }
  for (const [schema, names] of Object.entries(ALLOWED)) {
    const found = schemas[schema];
    if (!closed(found)) problems.push(`${schema}: must be closed and require exactly its properties`);
    if (Object.keys(found?.properties ?? {}).join() !== names.join()) problems.push(`${schema}: must hold exactly ${names.join(", ")}`);
  }
  for (const [schema, field] of [["OperatorIdeaReward", "stripe"], ["OperatorIdeaRound", "stripe"], ["IdeaRewards", "can"]]) if (!closed(schemas[schema]?.properties?.[field])) problems.push(`${schema}.${field}: must be closed and require exactly its properties`);
  for (const schema of ["OpenIdeaRound", "IdeaRound", "IdeaReward", "IdeaRewardLine", "IdeaRewardOffer"]) if (schemas[schema]?.properties?.currency?.enum?.join() !== "usd") problems.push(`${schema}.currency: must be exactly usd`);
  if (schemas.IdeaRound?.properties?.fee_minor?.const !== 0) problems.push("IdeaRound.fee_minor: must be const 0");
  if (schemas.IdeaRound?.properties?.payment_method?.enum?.join() !== "card,us_bank_account") problems.push("IdeaRound.payment_method: must be exactly card or us_bank_account");
  for (const [schema, field, [min, max]] of [["OpenIdeaRound", "base_minor", BASE], ["OpenIdeaRound", "budget_minor", BUDGET], ["IdeaRound", "base_minor", BASE], ["IdeaRound", "budget_minor", BUDGET], ["IdeaReward", "final_minor", BASE]]) {
    const p = schemas[schema]?.properties?.[field];
    if (p?.minimum !== min || p?.maximum !== max) problems.push(`${schema}.${field}: must be ${min} to ${max} cents (the owner's Q6)`);
  }
  if (schemas.IdeaRound?.properties?.status?.enum?.join() !== ROUND_STATES) problems.push(`IdeaRound.status: must be exactly ${ROUND_STATES}`);
  if (schemas.IdeaReward?.properties?.status?.enum?.join() !== REWARD_STATES) problems.push(`IdeaReward.status: must be exactly ${REWARD_STATES}`);
  if (schemas.IdeaRewardLine?.properties?.state?.enum?.join() !== LINE_STATES) problems.push(`IdeaRewardLine.state: must be exactly ${LINE_STATES}`);
  if (schemas.IdeaRewardOffer?.properties?.state?.enum?.join() !== OFFER_STATES) problems.push(`IdeaRewardOffer.state: must be exactly ${OFFER_STATES}`);
  // Section 11.2's reasons, named only: each joins `Error.code` with the PR that first answers it.
  const codes = schemas.Error?.properties?.error?.properties?.code?.enum ?? [];
  for (const reason of REASONS) if (!text.includes(`\`${reason}\``)) problems.push(`${reason}: an idea-reward reason isn't named in the contract`);
  // Slice R6 answers them (`podster_core::idea_rewards::RewardError`), so each is in `Error.code`; check.mjs's scan holds
  // the enum to what the code answers.
  for (const reason of NEW_REASONS) if (!codes.includes(reason)) problems.push(`${reason}: an answered idea-reward reason must be in Error.code`);
  return problems;
}
