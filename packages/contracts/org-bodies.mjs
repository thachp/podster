// Closed organization bodies (architect 2026-12-13): the gateway answers organizations.yaml's routes itself, and each body
// refuses a field it doesn't name with `invalid_argument`. So every body there says `additionalProperties: false`, and the
// gateway's ORG_BODY_FIELDS in apps/gateway/src/organizations.ts names exactly each body's properties, so neither side
// drifts. Each list must also be read, as `ORG_BODY_FIELDS.<operationId>` in code rather than a comment, by one of the
// gateway files that answer these routes (organizations.ts, org-delete.ts, and index.ts for `/api/orgs` itself), so a
// list nothing checks fails too. org-bodies.test.mjs shows each rule finds what it must.

import { blank } from "./gateway-wiring.mjs";

const METHODS = ["get", "post", "put", "patch", "delete"];

/** The gateway's ORG_BODY_FIELDS, read from its source: operationId to the string literals of its list. */
export function gatewayBodyLists(source) {
  const lists = new Map();
  const problems = [];
  const block = source.match(/export const ORG_BODY_FIELDS = \{([^}]*)\} as const/);
  if (!block) return { lists, problems: ["organizations.ts: no `export const ORG_BODY_FIELDS = { ... } as const`"] };
  let rest = block[1];
  for (const [whole, operationId, inner] of block[1].matchAll(/(\w+): \[([^\]]*)\],?/g)) {
    rest = rest.replace(whole, "");
    const keys = [...inner.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    if (inner.replace(/"[^"]*"/g, "").replace(/[\s,]/g, "")) problems.push(`organizations.ts: ${operationId}'s list holds something other than string literals`);
    if (lists.has(operationId)) problems.push(`organizations.ts: ${operationId} has two lists`);
    if (new Set(keys).size !== keys.length) problems.push(`organizations.ts: ${operationId}'s list names a field twice`);
    lists.set(operationId, keys);
  }
  // Anything else in the block would go unchecked.
  if (rest.trim()) problems.push("organizations.ts: ORG_BODY_FIELDS holds something other than `operationId: [...]` lists");
  return { lists, problems };
}

const resolve = (doc, schema) => (schema?.$ref ? doc.components?.schemas?.[schema.$ref.split("/").pop()] : schema);

/** The operationIds whose list the given gateway sources read, outside comments. */
export function listsRead(sources) {
  const read = new Set();
  for (const source of sources) for (const [, operationId] of blank(source).matchAll(/ORG_BODY_FIELDS\.(\w+)/g)) read.add(operationId);
  return read;
}

export function orgBodyProblems(organizations, gatewaySource, readers = null) {
  const problems = [];
  const bodies = new Map();
  for (const item of Object.values(organizations.paths ?? {})) {
    for (const method of METHODS) {
      const op = item[method];
      const schema = resolve(organizations, op?.requestBody?.content?.["application/json"]?.schema);
      if (!op || !op.requestBody) continue;
      if (!schema) { problems.push(`organizations.yaml: ${op.operationId} has a body that isn't JSON`); continue; }
      if (schema.additionalProperties !== false) problems.push(`organizations.yaml: ${op.operationId}: its body isn't closed`);
      bodies.set(op.operationId, new Set(Object.keys(schema.properties ?? {})));
    }
  }
  const { lists, problems: parsed } = gatewayBodyLists(gatewaySource);
  problems.push(...parsed);
  for (const operationId of bodies.keys()) if (!lists.has(operationId)) problems.push(`organizations.yaml: ${operationId}: ORG_BODY_FIELDS has no list for it`);
  for (const [operationId, keys] of lists) {
    const contract = bodies.get(operationId);
    if (!contract) { problems.push(`organizations.ts: ${operationId} isn't an organizations.yaml operation with a JSON body`); continue; }
    for (const key of keys) if (!contract.has(key)) problems.push(`organizations.yaml: ${operationId}: the gateway takes \`${key}\`, which the contract doesn't name`);
    for (const key of contract) if (!keys.includes(key)) problems.push(`organizations.yaml: ${operationId}: the contract names \`${key}\`, which the gateway refuses`);
  }
  if (readers) {
    const read = listsRead(readers);
    for (const operationId of lists.keys()) if (!read.has(operationId)) problems.push(`organizations.ts: ${operationId}'s list isn't read by the route that answers it`);
  }
  return problems;
}
