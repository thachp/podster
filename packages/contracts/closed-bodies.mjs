// Closed command bodies (architect 2026-12-13, ARCHITECTURE.md "Who owns what"): every API command body refuses a field it
// doesn't name with `invalid_argument`, so its contract says `additionalProperties: false`, and the allow-lists the API keeps in
// apps/api/src/closed_bodies.rs name exactly the contract's properties, no more and no fewer, so neither side drifts.
// Which operations need a list is read from the contract: every command with a JSON body, less those EXEMPT names with a reason.
// A nested object in a listed body has its own list too, under `/// \`operationId\` \`place\``, held to the contract's object
// there the same way, less those NESTED_UNLISTED names. closed-bodies.test.mjs shows each rule finds what it must.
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
    "acceptPublicApplication", "applyForPublicOpening", "blockOrgFromPublicClaims", "claimPublicOpening",
    "confirmRunnerRules", "createAgentWorkroom", "createAppReport", "createReport", "createUpload",
    "declinePublicApplication", "deleteAppData", "deleteOrganization", "endPublicClaims", "getRepoAccess",
    "leaveWorkspace", "linkExistingRepository", "linkFile", "linkTestReportTask", "markNotifications", "mergeTask",
    "publishDemoRevision", "removeAppEnvVar", "requestPreviewAccess", "retireAppLabel", "setA2aEndpoint",
    "setAgentA2aEndpoint", "setAgentA2aNudge", "setAgentParticipationPolicy", "setAgentWorkroomCreation",
    "setAppEnvVar", "setDemoAccess", "setProvisioningDelegation", "setReleaseDelegation", "setSpecialists",
    "startStorageCleanup", "submitTestReport", "withdrawPublicApplication",
  ],
};

/**
 * Nested objects inside a listed operation's body with no list in closed_bodies.rs yet, as `operationId place`. Only these
 * may go without one, so this too can only shrink. The places are as `nestedObjects` names them: `a.b` for a property,
 * `a[]` for an array's items, `a{kind=x}` for the `oneOf` branch whose `kind` is the one value `x`. An exempt operation's
 * nested objects aren't checked at all, as its body has no list.
 */
export const NESTED_UNLISTED = [
  "setMemberAccess scopes", "releaseTask specialists[]", "submitTask artifacts[]", "submitTask files[]",
  "submitTask specialists[]",
];

/** Each `/// \`operationId\`` doc line and the string literals of the `&[&str]` list right under it. */
export function rustBodyLists(source) {
  const lists = new Map();
  const nested = new Map();
  const problems = [];
  const pattern = /\/\/\/ `(\w+)`(?: `([^`\n]+)`)?\s*\n\s*pub\(crate\) const (\w+): &\[&str\] =\s*&\[([^\]]*)\];/g;
  for (const [, operationId, place, name, inner] of source.matchAll(pattern)) {
    if (/\/\/|\/\*/.test(inner)) problems.push(`closed_bodies.rs: ${name} has a comment inside its list`);
    const keys = [...inner.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    const rest = inner.replace(/"[^"]*"/g, "").replace(/[\s,]/g, "");
    if (rest) problems.push(`closed_bodies.rs: ${name} holds something other than string literals`);
    const into = place ? nested : lists;
    const id = place ? `${operationId} ${place}` : operationId;
    if (into.has(id)) problems.push(`closed_bodies.rs: ${id} has two lists`);
    if (new Set(keys).size !== keys.length) problems.push(`closed_bodies.rs: ${name} names a field twice`);
    into.set(id, keys);
  }
  // A list the pattern missed would go unchecked, so every const in the file must have been read.
  const consts = [...source.matchAll(/pub\(crate\) const (\w+):/g)].length;
  if (consts !== lists.size + nested.size) problems.push(`closed_bodies.rs: ${consts - lists.size - nested.size} of its lists aren't under a \`/// \`operationId\`\` line`);
  return { lists, nested, problems };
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

/** How a `oneOf` branch is named: by the one property whose `enum` holds a single value, as `{kind=person}`, else by place. */
const branchName = (api, branch, index) => {
  const found = Object.entries(branch?.properties ?? {}).filter(([, p]) => resolve(api, p)?.enum?.length === 1);
  return found.length === 1 ? `{${found[0][0]}=${resolve(api, found[0][1]).enum[0]}}` : `{#${index}}`;
};

/**
 * Every object nested in a body, by place, with its schema: a property's or an array item's object, and each branch of a
 * nested `oneOf` or `anyOf`. The body's own branches are the body itself, so they aren't places.
 */
export function nestedObjects(api, schema) {
  const found = new Map();
  const walk = (s, place, top) => {
    s = resolve(api, s);
    if (!s) return;
    const branches = s.oneOf ?? s.anyOf;
    if (branches) {
      branches.forEach((b, i) => walk(b, top ? place : `${place}${branchName(api, resolve(api, b), i)}`, top));
      return;
    }
    if (!top && (s.type === "object" || s.properties || s.additionalProperties !== undefined)) found.set(place, s);
    for (const [key, value] of Object.entries(s.properties ?? {})) walk(value, place ? `${place}.${key}` : key, false);
    if (s.items) walk(s.items, `${place}[]`, false);
  };
  walk(schema, "", true);
  return found;
}

export function closedBodyProblems(api, rustSource, exemptions = EXEMPT, unlisted = NESTED_UNLISTED) {
  const problems = [];
  const operations = operationsOf(api);
  // Every command with a JSON body is closed.
  for (const [operationId, { op }] of operations) {
    const schema = op.requestBody?.content?.["application/json"]?.schema;
    if (!schema) continue;
    if (!isClosed(api, schema)) problems.push(`${operationId}: its body isn't closed`);
  }
  const { lists, nested, problems: parsed } = rustBodyLists(rustSource);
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
  // Nested objects: in every listed body, each one has a list equal to its contract object's properties, and is closed.
  const places = new Map();
  for (const operationId of lists.keys()) {
    const schema = operations.get(operationId)?.op.requestBody?.content?.["application/json"]?.schema;
    if (!schema) continue;
    for (const [place, object] of nestedObjects(api, schema)) places.set(`${operationId} ${place}`, object);
  }
  const skipped = new Set();
  for (const id of unlisted) {
    if (skipped.has(id)) problems.push(`closed-bodies.mjs: ${id} is unlisted twice`);
    skipped.add(id);
    if (!places.has(id)) problems.push(`closed-bodies.mjs: ${id} is unlisted but isn't a nested object in a listed body`);
    else if (nested.has(id)) problems.push(`closed-bodies.mjs: ${id} is unlisted but has a list; take it off NESTED_UNLISTED`);
  }
  for (const [id, object] of places) {
    if (!nested.has(id) && !skipped.has(id)) problems.push(`${id}: closed_bodies.rs has no list for this nested object, and it isn't unlisted`);
    if (nested.has(id) && object.additionalProperties !== false) problems.push(`${id}: this nested object isn't closed`);
  }
  for (const [id, keys] of nested) {
    const object = places.get(id);
    if (!object) { problems.push(`closed_bodies.rs: ${id} isn't a nested object in a listed body`); continue; }
    const contract = new Set(Object.keys(object.properties ?? {}));
    for (const key of keys) if (!contract.has(key)) problems.push(`${id}: the API takes \`${key}\`, which the contract doesn't name`);
    for (const key of contract) if (!keys.includes(key)) problems.push(`${id}: the contract names \`${key}\`, which the API refuses`);
  }
  return problems;
}
