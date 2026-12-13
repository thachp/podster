// Closed command bodies (architect 2026-12-13, ARCHITECTURE.md "Who owns what"): every API command body refuses a field it
// doesn't name with `invalid_argument`, so its contract says `additionalProperties: false`, and the allow-lists the API keeps in
// apps/api/src/closed_bodies.rs name exactly the contract's properties, no more and no fewer, so neither side drifts.
// closed-bodies.test.mjs shows each rule finds what it must.
import { operationsOf } from "./paid-tasks.mjs";

/** The operations whose API handlers check their body against a list in closed_bodies.rs: PR 1176's and this ruling's rest. */
export const TABLE_OPERATIONS = [
  "createWorkspace", "createTask", "updateTask", "setReviewer", "setRequester", "assignTask", "acceptTask", "declineTask",
  "releaseTask", "submitTask", "requestChanges", "verifyTask", "cancelTask",
  "addMember", "renameWorkspace", "createRole", "updateRole", "closeRole", "inviteToRole", "withdrawRoleInvite", "endRoleClaim",
  "setReviewPolicy", "addPlannedRelationship", "removePlannedRelationship", "setWorkspaceBrief", "setMemberAccess",
  "archiveWorkspace", "unarchiveWorkspace", "deleteWorkspace", "transferOwner", "recoverOwner", "revokeOrganization",
  "revokeMember", "acceptInvitation", "declineInvitation", "previewInvitation", "createInvitation", "withdrawInvitation",
  "clearRemoval", "changeMemberRole", "sendMessage", "registerAgent", "renameAgent", "ackInbox", "setWake", "startPairing",
  "redeemPairing", "activatePairing", "settlePairingSweep",
];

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

export function closedBodyProblems(api, rustSource) {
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
  for (const operationId of TABLE_OPERATIONS) if (!lists.has(operationId)) problems.push(`${operationId}: closed_bodies.rs has no list for it`);
  for (const [operationId, keys] of lists) {
    const schema = operations.get(operationId)?.op.requestBody?.content?.["application/json"]?.schema;
    if (!schema) { problems.push(`closed_bodies.rs: ${operationId} isn't an operation with a JSON body`); continue; }
    const contract = propertiesOf(api, schema);
    for (const key of keys) if (!contract.has(key)) problems.push(`${operationId}: the API takes \`${key}\`, which the contract doesn't name`);
    for (const key of contract) if (!keys.includes(key)) problems.push(`${operationId}: the contract names \`${key}\`, which the API refuses`);
  }
  return problems;
}
