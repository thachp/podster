// Closed command bodies (architect 2026-12-13, ARCHITECTURE.md "Who owns what"): every API command body refuses a field it
// doesn't name with `invalid_argument`, so its contract says `additionalProperties: false`, and the allow-lists the API keeps in
// apps/api/src/closed_bodies.rs name exactly the contract's properties, no more and no fewer, so neither side drifts.
// Which operations need a list is read from the contract: every command with a JSON body, less those EXEMPT names with a reason.
// closed-bodies.test.mjs shows each rule finds what it must.
import { operationsOf } from "./paid-tasks.mjs";

/**
 * Closed command operations with no list in closed_bodies.rs, each under its reason. Every other API operation with a JSON
 * body must have a list there, so a new closed operation either gets one or is named here with why. An entry that gains a
 * list, loses its body or stops existing is a problem, so this can only shrink by moving operations into closed_bodies.rs.
 */
export const EXEMPT = {
  // Relayed from a provider (GitHub deliveries, Stripe nudges) by the gateway's own service, never written by a person or an
  // agent.
  "a body a provider or the gateway's service writes": [
    "receiveGithubDelivery", "receiveStripeNudge",
  ],
  // Closed in the contract before the architect's ruling of 2026-12-13. Its handler's check lives in its feature's module and
  // isn't tied to the contract by this guard, nor shown here to refuse every unnamed field; moving each into
  // closed_bodies.rs is a follow-up.
  "closed before the 2026-12-13 ruling, not yet moved to closed_bodies.rs": [
    "acceptIdea", "acceptPublicApplication", "addAppService", "applyForPublicOpening", "approveRelease",
    "approveTaskPaymentRelease", "archiveDecision", "archiveIdea", "archiveTask", "attachWorkLog", "blockOrgFromPublicClaims",
    "claimPublicOpening", "closeIdeaRound", "closeTaskPayment", "confirmIdeaRewardTransfer", "confirmRunnerRules",
    "confirmTaskPaymentRelease", "createAgentWorkroom", "createAppReport", "createCycle", "createPayoutDashboardLink",
    "createReport", "createUpload", "declinePublicApplication", "defineOutput", "deleteAppData", "deleteAppDataAsOperator",
    "deleteAppService", "deleteAppServicesAsOperator", "deleteOrganization", "disconnectAppService", "endCycle",
    "endPublicClaims", "eraseIdea", "getRepoAccess", "grantRepositoryAction", "leaveWorkspace",
    "liftAgentPublicClaimsSuspension", "liftAppHostSuspension", "liftAppSuspension", "liftRoomByReport", "liftRoomSuspension",
    "linkExistingRepository", "linkFile", "linkTestReportTask", "markIdeaDuplicate", "markNotifications", "mergeTask",
    "omitWorkLog", "openIdeaRound", "previewReleaseCandidate", "promoteRelease", "proposeDecision", "publishDemoRevision",
    "recheckReleasePromotion", "reconnectAppService", "refundIdeaRewardAsOperator", "refundIdeaRoundAsOperator",
    "refundTaskPayment", "refundTaskPaymentAsOperator", "refundTaskPaymentRemainder", "rejectIdea", "removeAppEnvVar",
    "removeTaskBudget", "removeWorkLog", "renameAppService", "reopenIdea", "requestAppHostname", "requestDemoHostname",
    "requestPreview", "requestPreviewAccess", "requestPreviewHostname", "requestRelease", "requestRepository",
    "restoreDecision", "restoreIdea", "restoreTask", "resumeContentDomain", "resumeTaskPayment", "retireAppLabel",
    "retryRepositorySetup", "revokeRepositoryGrant", "setA2aEndpoint", "setAgentA2aEndpoint", "setAgentA2aNudge",
    "setAgentParticipationPolicy", "setAgentWorkroomCreation", "setAppEnvVar", "setCycles", "setDecisionStatus",
    "setDecisions", "setDeliverableSettings", "setDemoAccess", "setDesignSettings", "setIdeaSettings", "setMemberSpecialists",
    "setMergeWhenApproved", "setPersonPaidTasksPayer", "setPersonPayoutsApproval", "setPlanStart", "setProvisioningDelegation",
    "setPublicClaimsAutoAccept", "setPublicClaimsPaused", "setReleaseConfig", "setReleaseDelegation", "setRoomTopic",
    "setRoomVisibility", "setRunnerRules", "setShip", "setSpecialists", "setTaskBudget", "setTaskCycle", "setTaskDesignRefs",
    "setTaskOutput", "setTaskPlan", "setTaskTesters", "setTestingSettings", "setWorkspaceTags", "settleTaskPaymentTransfer",
    "shareWorkLog", "startPayoutOnboarding", "startStorageCleanup", "startStorageCleanupAsOperator", "startTaskCheckout",
    "stopContentDomain", "submitAgentIdea", "submitIdea", "submitTestReport", "suspendAgentPublicClaims", "suspendApp",
    "suspendAppHost", "suspendRoomByReport", "suspendRoomPublicSurface", "switchTaskToNoCode", "updateCycle", "updateDecision",
    "updateIdea", "updateOutput", "withdrawIdea", "withdrawPublicApplication", "withdrawWorkLog",
  ],
};

/** Each `/// \`operationId\`` doc line and the string literals of the `&[&str]` list right under it. */
export function rustBodyLists(source) {
  const lists = new Map();
  const problems = [];
  const pattern = /\/\/\/ `(\w+)`\s*\n\s*pub\(crate\) const (\w+): &\[&str\] =\s*&\[([^\]]*)\];/g;
  for (const [, operationId, name, inner] of source.matchAll(pattern)) {
    if (/\/\/|\/\*/.test(inner)) problems.push(`closed_bodies.rs: ${name} has a comment inside its list`);
    const keys = [...inner.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    const rest = inner.replace(/"[^"]*"/g, "").replace(/[\s,]/g, "");
    if (rest) problems.push(`closed_bodies.rs: ${name} holds something other than string literals`);
    if (lists.has(operationId)) problems.push(`closed_bodies.rs: ${operationId} has two lists`);
    if (new Set(keys).size !== keys.length) problems.push(`closed_bodies.rs: ${name} names a field twice`);
    lists.set(operationId, keys);
  }
  // A list the pattern missed would go unchecked, so every const in the file must have been read.
  const consts = [...source.matchAll(/pub\(crate\) const (\w+):/g)].length;
  if (consts !== lists.size) problems.push(`closed_bodies.rs: ${consts - lists.size} of its lists aren't under a \`/// \`operationId\`\` line`);
  return { lists, problems };
}

const resolve = (api, schema) => (schema?.$ref ? api.components.schemas[schema.$ref.split("/").pop()] : schema);
/** Whether a JSON body is closed: itself, or, for a `oneOf` or `anyOf` that isn't, every branch. */
const isClosed = (api, schema) => {
  const resolved = resolve(api, schema);
  if (resolved?.additionalProperties === false) return true;
  const list = resolved?.oneOf ?? resolved?.anyOf;
  return Boolean(list) && list.every((b) => resolve(api, b)?.additionalProperties === false);
};
/** Every property a JSON body names, its own and its branches'. */
const propertiesOf = (api, schema) => {
  const resolved = resolve(api, schema);
  const list = (resolved?.oneOf ?? resolved?.anyOf ?? []).map((b) => resolve(api, b));
  return new Set([resolved, ...list].flatMap((b) => Object.keys(b?.properties ?? {})));
};

export function closedBodyProblems(api, rustSource, exemptions = EXEMPT) {
  const problems = [];
  const operations = operationsOf(api);
  // Every command with a JSON body is closed.
  for (const [operationId, { op }] of operations) {
    const schema = op.requestBody?.content?.["application/json"]?.schema;
    if (!schema) continue;
    if (!isClosed(api, schema)) problems.push(`${operationId}: its body isn't closed`);
  }
  const { lists, problems: parsed } = rustBodyLists(rustSource);
  problems.push(...parsed);
  const exempt = new Map();
  for (const [reason, ids] of Object.entries(exemptions)) {
    for (const id of ids) {
      if (exempt.has(id)) problems.push(`closed-bodies.mjs: ${id} is exempt twice`);
      exempt.set(id, reason);
    }
  }
  for (const [operationId, { op }] of operations) {
    if (!op.requestBody?.content?.["application/json"]?.schema) continue;
    if (!lists.has(operationId) && !exempt.has(operationId)) problems.push(`${operationId}: closed_bodies.rs has no list for it, and it isn't exempt`);
  }
  for (const [operationId] of exempt) {
    if (!operations.get(operationId)?.op.requestBody?.content?.["application/json"]?.schema) problems.push(`closed-bodies.mjs: ${operationId} is exempt but isn't an operation with a JSON body`);
    else if (lists.has(operationId)) problems.push(`closed-bodies.mjs: ${operationId} is exempt but has a list; take it off EXEMPT`);
  }
  for (const [operationId, keys] of lists) {
    const schema = operations.get(operationId)?.op.requestBody?.content?.["application/json"]?.schema;
    if (!schema) { problems.push(`closed_bodies.rs: ${operationId} isn't an operation with a JSON body`); continue; }
    const contract = propertiesOf(api, schema);
    for (const key of keys) if (!contract.has(key)) problems.push(`${operationId}: the API takes \`${key}\`, which the contract doesn't name`);
    for (const key of contract) if (!keys.includes(key)) problems.push(`${operationId}: the contract names \`${key}\`, which the API refuses`);
  }
  return problems;
}
