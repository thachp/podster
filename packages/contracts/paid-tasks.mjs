// Paid tasks (issue 846, docs/spec/PAID-TASKS.md; slice P1 of section 9's plan, with the architect's rulings on PR 904's
// review): the contract only, every route of section 4.4 at once, each built later by the slice its summary names.
//
// - Each route is a person's, never an agent's (section 3.4), but the Stripe nudge, which only the gateway's delivery
//   assertion reaches. No capability reaches one, by operation, path or name, and no schema a capability's operation can
//   reach, at any depth, names a schema that carries an amount, a payer, a payee, a Stripe ID or a link. An agent learns
//   only `paid` and `funded`, on get_task.
// - Each summary says it isn't built and answers `not_found` until it is, what it answers behind `PAID_TASKS` and the
//   test-key guard, and how the room's visibility bears on it.
// - The record and the standing a person reads hold exactly the fields listed here: an allow-list, not a list of banned
//   words, so a new field fails until it's added on purpose.
// - The new reasons are named only: each joins `Error.code` with the PR that first answers it, which check.mjs's scan
//   enforces.
// paid-tasks.test.mjs shows each rule finds what it must.

export const PAYMENTS = {
  getMyPayouts: ["get", "/v1/me/payouts", "P4"],
  startPayoutOnboarding: ["post", "/v1/me/payouts/onboarding", "P4"],
  setPersonPayoutsApproval: ["post", "/v1/operator/people/{person}/payouts", "P4"],
  setPersonPaidTasksPayer: ["post", "/v1/operator/people/{person}/payer", "P4"],
  getTaskPayment: ["get", "/v1/workspaces/{ws}/tasks/{t}/payment", "P5"],
  setTaskBudget: ["put", "/v1/workspaces/{ws}/tasks/{t}/payment", "P5"],
  removeTaskBudget: ["delete", "/v1/workspaces/{ws}/tasks/{t}/payment", "P5"],
  startTaskCheckout: ["post", "/v1/workspaces/{ws}/tasks/{t}/payment/checkout", "P5"],
  approveTaskPaymentRelease: ["post", "/v1/workspaces/{ws}/tasks/{t}/payment/release", "P6"],
  confirmTaskPaymentRelease: ["post", "/v1/operator/payments/{payment}/confirm", "P6"],
  refundTaskPayment: ["post", "/v1/workspaces/{ws}/tasks/{t}/payment/refund", "P7"],
  listOperatorPayments: ["get", "/v1/operator/payments", "P8"],
  settleTaskPaymentTransfer: ["post", "/v1/operator/payments/{payment}/settle-transfer", "P8"],
  resumeTaskPayment: ["post", "/v1/operator/payments/{payment}/resume", "P8"],
  refundTaskPaymentAsOperator: ["post", "/v1/operator/payments/{payment}/refund", "P8"],
  closeTaskPayment: ["post", "/v1/operator/payments/{payment}/close", "P8b"],
  refundTaskPaymentRemainder: ["post", "/v1/operator/payments/{payment}/refund-remainder", "P8c"],
  getTaskPaymentReadiness: ["get", "/v1/workspaces/{ws}/tasks/{t}/payment/readiness", "P9b"],
  getMyPaidWork: ["get", "/v1/me/payments", "P9b"],
  createPayoutDashboardLink: ["post", "/v1/me/payouts/dashboard", "P9b"],
  receiveStripeNudge: ["post", "/v1/stripe/nudges", "P3"],
};
const NUDGE = "receiveStripeNudge";
/** The operations a merged slice built. Each summary says so, and no longer that it answers `not_found` until then. */
const BUILT = ["receiveStripeNudge", "getMyPayouts", "startPayoutOnboarding", "setPersonPayoutsApproval", "setPersonPaidTasksPayer", "getTaskPayment", "setTaskBudget", "removeTaskBudget", "startTaskCheckout", "approveTaskPaymentRelease", "confirmTaskPaymentRelease", "refundTaskPayment", "listOperatorPayments", "settleTaskPaymentTransfer", "resumeTaskPayment", "refundTaskPaymentAsOperator", "closeTaskPayment", "refundTaskPaymentRemainder", "getTaskPaymentReadiness", "getMyPaidWork", "createPayoutDashboardLink"];
/** The kill switch (section 6): these refuse while PAID_TASKS is off; reads, removals, refunds, nudges and operators' flags keep working. */
const OFF_REFUSES = ["startPayoutOnboarding", "setTaskBudget", "startTaskCheckout", "approveTaskPaymentRelease", "confirmTaskPaymentRelease", "resumeTaskPayment"];
/** New money goes in only in a private room; what already exists is never blocked by the room's visibility (ruling M1). */
const PUBLIC_REFUSES = ["setTaskBudget", "startTaskCheckout"];
const NEVER_BLOCKED = ["getTaskPayment", "removeTaskBudget", "approveTaskPaymentRelease", "confirmTaskPaymentRelease", "refundTaskPayment", "settleTaskPaymentTransfer", "resumeTaskPayment", "refundTaskPaymentAsOperator", "closeTaskPayment", "refundTaskPaymentRemainder"];
const VISIBILITY = "The room's visibility never blocks it";
/** Words a capability's name, operation or path may not hold (ruling L3). */
export const MONEY_WORDS = /pay|charge|transfer|payee|payout|stripe|budget|checkout|refund|fund/i;
/** The only money-word fields a capability's operation may reach, at any depth: what section 3.4 lets an agent learn on
 * get_task, `paid` and `funded` (PR 904's review, N2). Any other reachable property or parameter a money word names is
 * found, so a money field can't slip into an agent tool under a schema this file doesn't list. */
export const AGENT_MONEY_FIELDS = ["TaskDetail.payment", "TaskPaymentSummary.funded"];
/** Schemas no capability's operation may reach, at any depth (ruling L2). */
export const PERSON_SCHEMAS = ["TaskPayment", "OperatorPayment", "TaskCheckout", "PayoutOnboarding", "PayoutStanding", "PaidTasksFlag", "ResumeTaskPayment", "CloseTaskPayment", "PayoutDashboardLink", "PaidWorkList", "PaidWork", "TaskPaymentReadiness"];
/** Exactly what each holds (ruling L1). */
export const ALLOWED = {
  TaskPayment: ["id", "task_id", "status", "version", "amount_minor", "currency", "fee_minor", "payment_method", "payer_id", "payee_id", "payee_agent_id", "prospective_payee_id", "funded_at", "failure_code", "release_approved_by", "release_approved_at", "release_confirmed_by", "release_confirmed_at", "transferred_at", "payout_status", "refund_status", "dispute_status", "review_reason", "created_at", "updated_at", "retired_at"],
  PayoutStanding: ["payouts_approved", "paid_tasks_payer", "readiness"],
  TaskPaymentSummary: ["paid", "funded"],
  TaskPaymentReadiness: ["switched_on", "payee_ready"],
  PayoutDashboardLink: ["url"],
  PaidWork: ["payment_id", "workspace_id", "task_id", "status", "amount_minor", "currency", "payer_id", "funded_at", "transferred_at", "payout_status", "task"],
  PaidWorkTask: ["key", "title", "status", "workspace_name"],
  StripeNudge: ["event_id", "event_type", "object_id", "account_id"],
};
const CLOSED = ["PayoutStanding", "PayoutOnboarding", "OperatorPaidTasksFlag", "PaidTasksFlag", "SetTaskBudget", "PaymentVersion", "ResumeTaskPayment", "CloseTaskPayment", "TaskCheckout", "TaskPaymentSummary", "TaskPayment", "OperatorPayment", "OperatorPaymentList", "StripeNudge", "TaskPaymentReadiness", "PayoutDashboardLink", "PaidWorkList", "PaidWork", "PaidWorkTask"];
const PAYMENT_STATES = "budgeted,checkout_open,funded,release_approved,release_confirmed,transferred,paid_out,refund_pending,refunded,disputed,transfer_failed,needs_review";
const REASONS = ["payments_off", "payments_open", "payment_not_funded", "payment_locked", "payee_not_ready", "payer_not_approved", "self_payment", "person_only", "release_not_reviewed", "paid_tasks_limit", "transfer_unclear"];

/** Every operation as `id -> { method, path, op }`. */
export function operationsOf(api) {
  const operations = new Map();
  for (const [path, item] of Object.entries(api.paths ?? {})) {
    for (const method of ["get", "post", "put", "delete"]) if (item[method]) operations.set(item[method].operationId, { method, path, op: item[method], item });
  }
  return operations;
}

/** The names of every component schema reachable from `node`, following local `$ref`s through responses, parameters and schemas. */
export function reachableSchemas(api, node, seen = new Set(), names = new Set()) {
  if (Array.isArray(node)) { for (const child of node) reachableSchemas(api, child, seen, names); return names; }
  if (!node || typeof node !== "object") return names;
  const ref = node.$ref;
  if (typeof ref === "string" && ref.startsWith("#/") && !seen.has(ref)) {
    seen.add(ref);
    const parts = ref.slice(2).split("/");
    if (parts[0] === "components" && parts[1] === "schemas") names.add(parts[2]);
    reachableSchemas(api, parts.reduce((at, part) => at?.[part], api), seen, names);
  }
  for (const [key, child] of Object.entries(node)) if (key !== "$ref") reachableSchemas(api, child, seen, names);
  return names;
}

/** Every property and parameter name reachable from `node`, as `Owner.name`: the owner is the component a local `$ref`
 * last entered (a schema, a response, a parameter), or `label` before any. */
export function reachableFields(api, node, label, seen = new Set(), fields = new Set()) {
  if (Array.isArray(node)) { for (const child of node) reachableFields(api, child, label, seen, fields); return fields; }
  if (!node || typeof node !== "object") return fields;
  const ref = node.$ref;
  if (typeof ref === "string" && ref.startsWith("#/") && !seen.has(ref)) {
    seen.add(ref);
    const parts = ref.slice(2).split("/");
    reachableFields(api, parts.reduce((at, part) => at?.[part], api), parts[parts.length - 1], seen, fields);
  }
  if (node.properties && typeof node.properties === "object") for (const name of Object.keys(node.properties)) fields.add(`${label}.${name}`);
  if (typeof node.name === "string" && typeof node.in === "string") fields.add(`${label}.${node.name}`);
  for (const [key, child] of Object.entries(node)) if (key !== "$ref") reachableFields(api, child, label, seen, fields);
  return fields;
}

/** Problems with the paid-task contract. `classes` is capabilities.yaml parsed; `text` is openapi.yaml's raw text. */
export function paidTaskProblems(api, classes, text) {
  const problems = [];
  const operations = operationsOf(api);
  const { capabilities = {}, person_only: personOnly = [], provider_only: providerOnly = [] } = classes;
  for (const [id, [method, path, slice]] of Object.entries(PAYMENTS)) {
    const found = operations.get(id);
    if (!found) { problems.push(`${id}: the paid-task operation is missing`); continue; }
    if (found.method !== method || found.path !== path) problems.push(`${id}: must be ${method.toUpperCase()} ${path}`);
    const summary = found.op.summary ?? "";
    if (BUILT.includes(id)) {
      if (!summary.includes(`**Built (paid tasks, slice ${slice}).**`) || summary.includes("Not built")) problems.push(`${id}: its summary must say slice ${slice} built it`);
    } else if (!summary.includes(`**Not built (paid tasks, slice ${slice}).**`) || !summary.includes("`not_found` (404), as a route that doesn't exist")) problems.push(`${id}: its summary must say slice ${slice} builds it, and that it answers \`not_found\` until then`);
    if (!summary.includes("`payments_off` (404) whenever `STRIPE_API_KEY` doesn't start with `rk_test_`") && !summary.includes("whenever `STRIPE_API_KEY` doesn't start with `rk_test_` it answers `payments_off` too")) problems.push(`${id}: its summary must say a key that isn't a test key answers \`payments_off\``);
    const refuses = summary.includes("while `PAID_TASKS` isn't `\"true\"` it answers `payments_off` (404)");
    if (refuses !== OFF_REFUSES.includes(id)) problems.push(`${id}: its summary must say ${OFF_REFUSES.includes(id) ? "it answers `payments_off` while PAID_TASKS is off" : "it keeps working while PAID_TASKS is off, and not that it refuses"}`);
    const publicRefuses = /in a public room answers `payments_off` \(404\)/.test(summary);
    if (publicRefuses !== PUBLIC_REFUSES.includes(id)) problems.push(`${id}: its summary must ${PUBLIC_REFUSES.includes(id) ? "say a public room answers `payments_off`" : "not refuse a public room"}`);
    if (NEVER_BLOCKED.includes(id) !== summary.includes(VISIBILITY)) problems.push(`${id}: its summary must ${NEVER_BLOCKED.includes(id) ? "" : "not "}say the room's visibility never blocks it`);
    if (id === NUDGE) {
      if (!providerOnly.includes(id)) problems.push(`${id}: must be provider_only`);
    } else {
      if (!personOnly.includes(id)) problems.push(`${id}: must be person_only`);
      if (!summary.includes("an agent credential") || !summary.includes("`person_only` (403)")) problems.push(`${id}: its summary must say an agent credential gets \`person_only\``);
    }
    const hasKey = (found.op.parameters ?? []).some((p) => p.$ref?.endsWith("/idempotencyKey"));
    if (method !== "get" && hasKey !== (id !== NUDGE)) problems.push(`${id}: ${hasKey ? "takes" : "lacks"} an idempotency key`);
  }
  // Ruling M2: no operator confirms a release they'd be paid by or pay, or sets their own flag.
  if (!operations.get("confirmTaskPaymentRelease")?.op.summary?.includes("An operator who is the record's payer or its payee can't confirm it, `self_review` (403)")) problems.push("confirmTaskPaymentRelease: its summary must refuse an operator who is the payer or the payee, `self_review`");
  // Slice P8: nor settles a transfer of, or resumes, a payment they pay or are paid by.
  if (!operations.get("settleTaskPaymentTransfer")?.op.summary?.includes("An operator who is the record's payer or its payee can't settle it, `self_review` (403)")) problems.push("settleTaskPaymentTransfer: its summary must refuse an operator who is the payer or the payee, `self_review`");
  if (!operations.get("resumeTaskPayment")?.op.summary?.includes("An operator who is the record's payer or its payee can't, `self_review` (403)")) problems.push("resumeTaskPayment: its summary must refuse an operator who is the payer or the payee, `self_review`");
  // Slice P8b: nor closes one, and a close moves no money.
  const close = operations.get("closeTaskPayment")?.op.summary ?? "";
  if (!close.includes("An operator who is the record's payer or its payee can't close it, `self_review` (403)")) problems.push("closeTaskPayment: its summary must refuse an operator who is the payer or the payee, `self_review`");
  if (!close.includes("It moves no money") || !close.includes("Nothing is refunded, reversed or released here")) problems.push("closeTaskPayment: its summary must say it moves no money");
  // Slice P8c: nor refunds a remainder of one, and only the remainder, never a full refund.
  const remainder = operations.get("refundTaskPaymentRemainder")?.op.summary ?? "";
  if (!remainder.includes("An operator who is the record's payer or its payee can't, `self_review` (403)")) problems.push("refundTaskPaymentRemainder: its summary must refuse an operator who is the payer or the payee, `self_review`");
  if (!remainder.includes("only the remainder, what neither the lost disputes nor the charge's earlier refunds cover") || !remainder.includes("Nothing is transferred, reversed or released here")) problems.push("refundTaskPaymentRemainder: its summary must say it refunds only the remainder and moves nothing else");
  for (const id of ["setPersonPayoutsApproval", "setPersonPaidTasksPayer"]) if (!operations.get(id)?.op.summary?.includes("a path naming the caller is `not_allowed` (403)")) problems.push(`${id}: its summary must refuse an operator's own flag`);
  if (!operations.get("refundTaskPayment")?.op.summary?.includes("An operator who is the record's payee may refund")) problems.push("refundTaskPayment: its summary must say what an operator who is the payee may do");
  // PR 904's review, N1: in a public room get_task leaves `payment` out for every reader, so the record's own read tells
  // anyone but the record's people nothing either, whether or not there is a record.
  if (!operations.get("getTaskPayment")?.op.summary?.includes("In a public room, where `get_task` leaves `payment` out for every reader, anyone else gets `not_found` (404), whether or not the task has a record")) problems.push("getTaskPayment: its summary must answer anyone else `not_found` in a public room, as get_task leaves `payment` out there");
  // Ruling L5: an accepted task's budget is locked, and an unfunded one can be removed.
  if (!operations.get("setTaskBudget")?.op.summary?.includes("or the task accepted, the budget and the currency are locked, `payment_locked` (409)")) problems.push("setTaskBudget: its summary must lock the budget once the task is accepted");
  // Ruling M1: a room with a payment record that isn't final doesn't go public.
  if (!operations.get("setRoomVisibility")?.op.summary?.includes("Going public is also refused with `payments_open` (409) while any task in the room has a payment record that isn't final")) problems.push("setRoomVisibility: its summary must refuse going public with `payments_open` while a payment record isn't final");
  // No capability reaches a payment, by operation, path or name, nor any person's payment schema, at any depth.
  const paidPaths = new Set(Object.values(PAYMENTS).map(([, path]) => path));
  for (const [name, cap] of Object.entries(capabilities)) {
    const found = operations.get(cap.operation);
    if (PAYMENTS[cap.operation] || paidPaths.has(found?.path) || MONEY_WORDS.test(`${name} ${cap.operation} ${found?.path ?? ""}`)) problems.push(`${name}: no capability may reach a payment, a payout or Stripe (PAID-TASKS.md section 3.4)`);
    if (!found) continue;
    const reached = reachableSchemas(api, [found.item.parameters, found.op]);
    for (const schema of PERSON_SCHEMAS) if (reached.has(schema)) problems.push(`${name}: reaches ${schema}, which no agent may read`);
    for (const field of reachableFields(api, [found.item.parameters, found.op], cap.operation)) {
      if (MONEY_WORDS.test(field.slice(field.indexOf(".") + 1)) && !AGENT_MONEY_FIELDS.includes(field)) problems.push(`${name}: reaches the field ${field}, which a money word names (PAID-TASKS.md section 3.4)`);
    }
  }
  const schemas = api.components?.schemas ?? {};
  for (const schema of CLOSED) {
    const found = schemas[schema];
    if (found?.additionalProperties !== false) problems.push(`${schema}: isn't closed`);
    if ((found?.required ?? []).slice().sort().join() !== Object.keys(found?.properties ?? {}).sort().join()) problems.push(`${schema}: must require exactly its properties`);
  }
  for (const [schema, names] of Object.entries(ALLOWED)) {
    if (Object.keys(schemas[schema]?.properties ?? {}).join() !== names.join()) problems.push(`${schema}: must hold exactly ${names.join(", ")}`);
  }
  const stripeIds = schemas.OperatorPayment?.properties?.stripe;
  if (stripeIds?.additionalProperties !== false || (stripeIds?.required ?? []).slice().sort().join() !== Object.keys(stripeIds?.properties ?? {}).sort().join()) problems.push("OperatorPayment.stripe: isn't closed, or doesn't require exactly its properties");
  // US and USD only (the owner's answer to question 5), and no Podster fee (question 6).
  for (const schema of ["SetTaskBudget", "TaskPayment"]) if (schemas[schema]?.properties?.currency?.enum?.join() !== "usd") problems.push(`${schema}.currency: must be exactly usd`);
  if (schemas.TaskPayment?.properties?.fee_minor?.const !== 0) problems.push("TaskPayment.fee_minor: must be const 0");
  if (schemas.TaskPayment?.properties?.status?.enum?.join() !== PAYMENT_STATES) problems.push(`TaskPayment.status: must be exactly section 3.1's ${PAYMENT_STATES}`);
  if (Object.values(schemas.TaskPaymentSummary?.properties ?? {}).some((p) => p.type !== "boolean")) problems.push("TaskPaymentSummary: paid and funded are booleans");
  const detail = api.components?.responses?.TaskDetail?.content?.["application/json"]?.schema;
  const payment = detail?.properties?.payment;
  if (payment?.$ref !== "#/components/schemas/TaskPaymentSummary") problems.push("TaskDetail.payment: must be the TaskPaymentSummary schema");
  if (detail?.required?.includes("payment") || !/\*\*built \(paid tasks, slice P5\)/i.test(payment?.description ?? "")) problems.push("TaskDetail.payment: built in slice P5, not required since a public room leaves it out, and its description says so");
  // Ruling 43 (the owner's decision of 2026-12-04): card for $1,000 or less, ACH Direct Debit over it, funded only on succeeded.
  const method = schemas.TaskPayment?.properties?.payment_method;
  if (method?.enum?.join() !== "card,us_bank_account") problems.push("TaskPayment.payment_method: must be exactly card or us_bank_account");
  const checkout = operations.get("startTaskCheckout")?.op.summary ?? "";
  for (const phrase of ["card for 100000 cents (1,000 USD) or less, ACH Direct Debit (Stripe's `us_bank_account`) over it", "while it's processing the record stays `checkout_open`, unfunded", "`failure_code` `payment_failed`", "Every one of these checks passes before anything is sent to Stripe"]) if (!checkout.includes(phrase)) problems.push(`startTaskCheckout: its summary must say "${phrase}"`);
  if (!(payment?.description ?? "").includes("Absent in a public room")) problems.push("TaskDetail.payment: must say it's absent in a public room");
  // Section 4.4's reasons and ruling M1's, named only: each joins `Error.code` with the PR that first answers it.
  for (const reason of REASONS) if (!text.includes(`\`${reason}\``)) problems.push(`${reason}: issue 846's reason, named only until it's built, isn't named in the contract`);
  return problems;
}
