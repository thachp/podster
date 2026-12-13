// The paid-task check, on mutated copies of the real contract: each rule in paid-tasks.mjs finds what it must, so "no
// problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { operationsOf, paidTaskProblems, reachableFields, reachableSchemas } from "./paid-tasks.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("openapi.yaml", import.meta.url), "utf8");
const classesText = readFileSync(new URL("capabilities.yaml", import.meta.url), "utf8");
const fresh = () => ({ api: parse(text), classes: parse(classesText), text });
const op = (api, id) => operationsOf(api).get(id).op;
/** Runs the check after `mutate`, and says whether a problem starting with `prefix` was found. */
const finds = (prefix, mutate) => {
  const input = fresh();
  mutate(input);
  return paidTaskProblems(input.api, input.classes, input.text).some((p) => p.startsWith(prefix));
};

{
  const { api, classes } = fresh();
  check(paidTaskProblems(api, classes, text).length === 0, "the contract as it is passes");
}

// L3: a capability reaching a payment by operation, path or name, with the widened words.
check(finds("get_task_payment:", ({ classes }) => { classes.capabilities.get_task_payment = { operation: "getTaskPayment", kind: "query" }; }), "a capability reaching a payment operation is found");
for (const word of ["pay", "charge", "transfer", "payee", "payout"]) {
  check(finds(`x_${word}:`, ({ classes }) => { classes.capabilities[`x_${word}`] = { operation: "getMe", kind: "query" }; }), `a capability named with "${word}" is found`);
}
check(finds("list_tasks:", ({ api }) => { const item = api.paths["/v1/workspaces/{ws}/tasks"]; delete api.paths["/v1/workspaces/{ws}/tasks"]; api.paths["/v1/workspaces/{ws}/charges"] = item; }), "a capability whose path holds a money word is found");

// L2: a person's payment schema reachable from a capability's operation, directly, through a response, or deeper.
check(finds("get_task:", ({ api }) => { api.components.responses.TaskDetail.content["application/json"].schema.properties.record = { $ref: "#/components/schemas/TaskPayment" }; }), "TaskPayment reached through get_task's response is found");
check(finds("get_task:", ({ api }) => { api.components.schemas.Task.properties.deep = { type: "array", items: { oneOf: [{ $ref: "#/components/schemas/OperatorPayment" }] } }; }), "OperatorPayment reached deep inside the Task schema is found");
for (const schema of ["TaskCheckout", "PayoutOnboarding", "PayoutStanding", "PaidTasksFlag"]) {
  check(finds("get_task:", ({ api }) => { api.components.responses.TaskDetail.content["application/json"].schema.properties.x = { $ref: `#/components/schemas/${schema}` }; }), `${schema} reached from a capability is found`);
}
{
  const { api } = fresh();
  check(reachableSchemas(api, { $ref: "#/components/responses/TaskDetail" }).has("TaskPaymentSummary"), "the walk follows a response to the summary it names");
}

// PR 904's review, N2: a money field reachable from a capability's operation, under a schema L2 doesn't list, by a
// property at any depth, a request body's field or a parameter. Only get_task's `payment` and its `funded` pass.
check(finds("get_task: reaches the field Task.payout_status", ({ api }) => { api.components.schemas.Task.properties.payout_status = { type: "string" }; }), "a money property on a schema get_task reaches is found");
check(finds("get_task: reaches the field Task.charge_id", ({ api }) => { api.components.schemas.Task.properties.deep = { type: "array", items: { type: "object", properties: { charge_id: { type: "string" } } } }; }), "a money property nested inline deep in a reached schema is found");
check(finds("create_task: reaches the field CreateTask.budget_minor", ({ api }) => { api.components.schemas.CreateTask.properties.budget_minor = { type: "integer" }; }), "a money field in a capability's request body is found");
check(finds("list_tasks: reaches the field listTasks.payee", ({ api }) => { op(api, "listTasks").parameters = [...(op(api, "listTasks").parameters ?? []), { name: "payee", in: "query", schema: { type: "string" } }]; }), "a money query parameter on a capability's operation is found");
check(finds("get_task: reaches the field TaskPaymentSummary.refunded", ({ api }) => { api.components.schemas.TaskPaymentSummary.properties.refunded = { type: "boolean" }; }), "a money field beside `funded` on the summary is found");
{
  const { api } = fresh();
  const fields = reachableFields(api, [operationsOf(api).get("getTask").item.parameters, op(api, "getTask")], "getTask");
  check(fields.has("TaskDetail.payment") && fields.has("TaskPaymentSummary.funded"), "the field walk reaches get_task's `payment` and `funded`, which pass");
}

// L1: the allow-lists.
check(finds("TaskPayment:", ({ api }) => { api.components.schemas.TaskPayment.properties.payee_email = { type: "string" }; api.components.schemas.TaskPayment.required.push("payee_email"); }), "a field TaskPayment's allow-list doesn't name is found");
check(finds("PayoutStanding:", ({ api }) => { api.components.schemas.PayoutStanding.properties.stripe_account = { type: "string" }; api.components.schemas.PayoutStanding.required.push("stripe_account"); }), "a field PayoutStanding's allow-list doesn't name is found");
check(finds("TaskPaymentSummary:", ({ api }) => { api.components.schemas.TaskPaymentSummary.properties.amount_minor = { type: "integer" }; api.components.schemas.TaskPaymentSummary.required.push("amount_minor"); }), "an amount on the summary an agent reads is found");

// L7, the currency and the states.
check(finds("TaskPayment.fee_minor:", ({ api }) => { api.components.schemas.TaskPayment.properties.fee_minor = { type: "integer", minimum: 0 }; }), "a fee that isn't const 0 is found");
check(finds("SetTaskBudget.currency:", ({ api }) => { api.components.schemas.SetTaskBudget.properties.currency.enum.push("eur"); }), "a currency beside usd is found");
check(finds("TaskPayment.status:", ({ api }) => { api.components.schemas.TaskPayment.properties.status.enum.push("escrowed"); }), "a state the plan doesn't have is found");

// M1: going public with an open record, and visibility never blocking what exists.
check(finds("setRoomVisibility:", ({ api }) => { const o = op(api, "setRoomVisibility"); o.summary = o.summary.replace("`payments_open`", "`not_allowed`"); }), "a visibility change that doesn't refuse open payments is found");
check(finds("refundTaskPayment:", ({ api }) => { const o = op(api, "refundTaskPayment"); o.summary = o.summary.replace("The room's visibility never blocks it", "A public room answers `payments_off` (404)"); }), "a refund blocked by visibility is found");
check(finds("confirmTaskPaymentRelease:", ({ api }) => { const o = op(api, "confirmTaskPaymentRelease"); o.summary = o.summary.replace("The room's visibility never blocks it", "Private rooms only"); }), "a confirmation blocked by visibility is found");
check(finds("startTaskCheckout:", ({ api }) => { const o = op(api, "startTaskCheckout"); o.summary = o.summary.replace("a checkout in a public room answers `payments_off` (404)", "it works anywhere"); }), "a checkout allowed in a public room is found");

// M2: operators acting for themselves.
check(finds("confirmTaskPaymentRelease:", ({ api }) => { const o = op(api, "confirmTaskPaymentRelease"); o.summary = o.summary.replace("`self_review` (403)", "allowed"); }), "an operator confirming their own payment is found");
check(finds("setPersonPaidTasksPayer:", ({ api }) => { const o = op(api, "setPersonPaidTasksPayer"); o.summary = o.summary.replace("a path naming the caller is `not_allowed` (403)", "anyone"); }), "an operator setting their own flag is found");
check(finds("refundTaskPayment:", ({ api }) => { const o = op(api, "refundTaskPayment"); o.summary = o.summary.replace("An operator who is the record's payee may refund", "Operators refund"); }), "a refund summary silent on an operator who is the payee is found");

// L5: the budget locks at acceptance, and an unfunded one can be removed.
check(finds("setTaskBudget:", ({ api }) => { const o = op(api, "setTaskBudget"); o.summary = o.summary.replace("or the task accepted, ", ""); }), "a budget still changeable after acceptance is found");
check(finds("removeTaskBudget:", ({ api }) => { delete api.paths["/v1/workspaces/{ws}/tasks/{t}/payment"].delete; }), "a missing way to remove an unfunded budget is found");

// L8 and the get_task field.
check(finds("TaskDetail.payment:", ({ api }) => { const p = api.components.responses.TaskDetail.content["application/json"].schema.properties.payment; p.description = p.description.replace("Absent in a public room", "Shown everywhere"); }), "a get_task field silent on public rooms is found");
check(finds("TaskDetail.payment:", ({ api }) => { api.components.responses.TaskDetail.content["application/json"].schema.required.push("payment"); }), "a required get_task field, which a public room leaves out, is found");
// PR 904's review, N1: the record's own read tells anyone else no more than get_task does, so in a public room it answers
// them as if there were nothing, whether or not there is.
check(finds("getTaskPayment:", ({ api }) => { const o = op(api, "getTaskPayment"); o.summary = o.summary.replace("In a public room, where `get_task` leaves `payment` out for every reader, anyone else gets `not_found` (404)", "In a public room anyone else gets `{ paid, funded }` too"); }), "a payment read that tells others more than get_task in a public room is found");

// The summaries' switch, key guard, slice and class.
check(finds("setPersonPayoutsApproval:", ({ api }) => { const o = op(api, "setPersonPayoutsApproval"); o.summary = o.summary.replace("It keeps working while `PAID_TASKS` is off, and answers", "Even so, while `PAID_TASKS` isn't `\"true\"` it answers `payments_off` (404), and answers"); }), "a keep-working route that says it refuses is found");
// Slice P4 built the payout routes: a summary that still says it isn't built is found.
check(finds("startPayoutOnboarding:", ({ api }) => { const o = op(api, "startPayoutOnboarding"); o.summary = o.summary.replace("**Built (paid tasks, slice P4).**", "**Not built (paid tasks, slice P4).**"); }), "a built payout route that says it isn't built is found");
// Slice P8 built the last of them: a built route whose summary drops the slice that built it is found.
check(finds("listOperatorPayments:", ({ api }) => { const o = op(api, "listOperatorPayments"); o.summary = o.summary.replace("**Built (paid tasks, slice P8).**", "Built."); }), "a route that says it's built without its slice is found");
check(finds("resumeTaskPayment:", ({ api }) => { const o = op(api, "resumeTaskPayment"); o.summary = o.summary.replace("while `PAID_TASKS` isn't `\"true\"` it answers `payments_off` (404), and ", ""); }), "a resume that keeps working with the switch off is found");
check(finds("settleTaskPaymentTransfer:", ({ api }) => { const o = op(api, "settleTaskPaymentTransfer"); o.summary = o.summary.replace("`self_review` (403)", "allowed"); }), "an operator settling their own payment's transfer is found");
// Slice P8b's close: an operator closing their own payment, a close that says it moves money, or one that refuses with
// the switch off, is found.
check(finds("closeTaskPayment:", ({ api }) => { const o = op(api, "closeTaskPayment"); o.summary = o.summary.replace("can't close it, `self_review` (403)", "may close it"); }), "an operator closing their own payment is found");
check(finds("closeTaskPayment:", ({ api }) => { const o = op(api, "closeTaskPayment"); o.summary = o.summary.replace("It moves no money", "It settles the money"); }), "a close that doesn't say it moves no money is found");
check(finds("closeTaskPayment:", ({ api }) => { const o = op(api, "closeTaskPayment"); o.summary = o.summary.replace("It keeps working while `PAID_TASKS` is off, since it moves no money, and answers", "Even so, while `PAID_TASKS` isn't `\"true\"` it answers `payments_off` (404), and answers"); }), "a close that refuses with the switch off is found");
// Slice P8c's remainder refund: an operator refunding their own payment's remainder, one that doesn't say it refunds only
// the remainder, or one that refuses with the switch off, is found.
check(finds("refundTaskPaymentRemainder:", ({ api }) => { const o = op(api, "refundTaskPaymentRemainder"); o.summary = o.summary.replace("can't, `self_review` (403)", "may"); }), "an operator refunding their own payment's remainder is found");
check(finds("refundTaskPaymentRemainder:", ({ api }) => { const o = op(api, "refundTaskPaymentRemainder"); o.summary = o.summary.replace("only the remainder, what neither", "the whole charge, whatever"); }), "a remainder refund that doesn't say it's only the remainder is found");
check(finds("refundTaskPaymentRemainder:", ({ api }) => { const o = op(api, "refundTaskPaymentRemainder"); o.summary = o.summary.replace("It keeps working while `PAID_TASKS` is off, since it only gives money back, and answers", "Even so, while `PAID_TASKS` isn't `\"true\"` it answers `payments_off` (404), and answers"); }), "a remainder refund that refuses with the switch off is found");
// Slice P7 built the refund: a summary that still says it isn't built is found.
check(finds("refundTaskPayment:", ({ api }) => { const o = op(api, "refundTaskPayment"); o.summary = o.summary.replace("**Built (paid tasks, slice P7).**", "**Not built (paid tasks, slice P7).**"); }), "a built refund that says it isn't built is found");
// Slice P6 built the release and its confirmation: a summary that still says it isn't built is found.
check(finds("approveTaskPaymentRelease:", ({ api }) => { const o = op(api, "approveTaskPaymentRelease"); o.summary = o.summary.replace("**Built (paid tasks, slice P6).**", "**Not built (paid tasks, slice P6).**"); }), "a built release that says it isn't built is found");
check(finds("confirmTaskPaymentRelease:", ({ api }) => { const o = op(api, "confirmTaskPaymentRelease"); o.summary = o.summary.replace("**Built (paid tasks, slice P6).**", "**Not built (paid tasks, slice P6).**"); }), "a built confirmation that says it isn't built is found");
check(finds("getMyPayouts:", ({ api }) => { const o = op(api, "getMyPayouts"); o.summary = o.summary.replace("doesn't start with `rk_test_`", "is set"); }), "a route without the test-key guard is found");
// Slice P3 built the nudge: its summary says so, and a summary that still says it isn't built is found.
check(finds("receiveStripeNudge:", ({ api }) => { const o = op(api, "receiveStripeNudge"); o.summary = o.summary.replace("**Built (paid tasks, slice P3).**", "**Not built (paid tasks, slice P3).**"); }), "a built route that says it isn't built is found");
check(finds("receiveStripeNudge:", ({ api }) => { const o = op(api, "receiveStripeNudge"); o.summary = o.summary.replace("doesn't start with `rk_test_`", "is set"); }), "the built nudge without the test-key guard is found");
check(finds("getTaskPayment:", ({ classes }) => { classes.person_only = classes.person_only.filter((id) => id !== "getTaskPayment"); }), "a payment route that isn't person_only is found");
check(finds("receiveStripeNudge:", ({ classes }) => { classes.provider_only = classes.provider_only.filter((id) => id !== "receiveStripeNudge"); }), "a nudge that isn't provider_only is found");

// Slice P5 built the budget, the checkout and the record's read: a summary that still says it isn't built is found.
check(finds("startTaskCheckout:", ({ api }) => { const o = op(api, "startTaskCheckout"); o.summary = o.summary.replace("**Built (paid tasks, slice P5).**", "**Not built (paid tasks, slice P5).**"); }), "a built checkout that says it isn't built is found");
// Ruling 43: card for $1,000 or less, ACH Direct Debit over it, funded only on succeeded, a failure after processing handled.
check(finds("startTaskCheckout:", ({ api }) => { const o = op(api, "startTaskCheckout"); o.summary = o.summary.replace("ACH Direct Debit (Stripe's `us_bank_account`) over it", "card over it too"); }), "a checkout that doesn't take ACH over $1,000 is found");
check(finds("startTaskCheckout:", ({ api }) => { const o = op(api, "startTaskCheckout"); o.summary = o.summary.replace("while it's processing the record stays `checkout_open`, unfunded", "it's funded once processing"); }), "a checkout that funds a processing debit is found");
check(finds("TaskPayment.payment_method:", ({ api }) => { api.components.schemas.TaskPayment.properties.payment_method.enum = ["card"]; }), "a record that can't say ACH is found");

// L4: a reason named only, and missing.
check(finds("payments_open:", (input) => { input.text = input.text.replaceAll("`payments_open`", "`x`"); }), "a reason the contract doesn't name is found");

if (failed) { console.error(`${failed} paid-task check(s) failed`); process.exit(1); }
console.log("paid-task checks passed");
