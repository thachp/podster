// Closed gateway bodies (architect 2026-12-13): the gateway answers organizations.yaml's and auth-routes.yaml's routes
// itself, and each body refuses a field it doesn't name with `invalid_argument`. So every body there says
// `additionalProperties: false`, and a list in the gateway names exactly each body's properties, so neither side drifts:
// ORG_BODY_FIELDS in apps/gateway/src/organizations.ts for organizations.yaml, AUTH_BODY_FIELDS in
// apps/gateway/src/auth-bodies.ts for auth-routes.yaml. Each list must also be read, as `<LIST>.<operationId>` in code
// rather than a comment or a string, by one of the gateway files that answer those routes, so a list nothing checks fails
// too. org-bodies.test.mjs shows each rule finds what it must.

import { blank, unclear } from "./gateway-wiring.mjs";

const METHODS = ["get", "post", "put", "patch", "delete"];
const FORM = "application/x-www-form-urlencoded";

/** Which list a contract's bodies are checked against, and where it lives. The defaults are organizations.yaml's. */
export const ORG_LISTS = { constant: "ORG_BODY_FIELDS", file: "organizations.ts", contract: "organizations.yaml" };
export const AUTH_LISTS = { constant: "AUTH_BODY_FIELDS", file: "auth-bodies.ts", contract: "auth-routes.yaml" };

/** The gateway's list, read from its source: operationId to the string literals of its list. */
export function gatewayBodyLists(source, { constant, file } = ORG_LISTS) {
  const lists = new Map();
  const problems = [];
  const block = source.match(new RegExp(`export const ${constant} = \\{([^}]*)\\} as const`));
  if (!block) return { lists, problems: [`${file}: no \`export const ${constant} = { ... } as const\``] };
  let rest = block[1];
  for (const [whole, operationId, inner] of block[1].matchAll(/(\w+): \[([^\]]*)\],?/g)) {
    rest = rest.replace(whole, "");
    const keys = [...inner.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
    if (inner.replace(/"[^"]*"/g, "").replace(/[\s,]/g, "")) problems.push(`${file}: ${operationId}'s list holds something other than string literals`);
    if (lists.has(operationId)) problems.push(`${file}: ${operationId} has two lists`);
    if (new Set(keys).size !== keys.length) problems.push(`${file}: ${operationId}'s list names a field twice`);
    lists.set(operationId, keys);
  }
  // Anything else in the block would go unchecked.
  if (rest.trim()) problems.push(`${file}: ${constant} holds something other than \`operationId: [...]\` lists`);
  return { lists, problems };
}

const resolve = (doc, schema) => (schema?.$ref ? doc.components?.schemas?.[schema.$ref.split("/").pop()] : schema);

/**
 * The operationIds whose list the given gateway sources read, outside comments and strings. A name ending in the
 * constant's, such as `OLD_ORG_BODY_FIELDS`, or a property of something else, such as `x.ORG_BODY_FIELDS`, isn't a read.
 *
 * It fails safe, as gateway-wiring.mjs's `passthroughRefuses` does: after a `/` that follows `)` or `]` and could be
 * division or a regular expression (see `unclear`), what looks like code may be a string, so no later read in that source
 * counts.
 */
export function listsRead(sources, constant = ORG_LISTS.constant) {
  const read = new Set();
  const pattern = new RegExp(`(?<![\\w$.])${constant}\\.(\\w+)`, "g");
  for (const source of sources) {
    const first = Math.min(Infinity, ...unclear(source));
    for (const match of blank(source, { strings: true }).matchAll(pattern)) if (match.index < first) read.add(match[1]);
  }
  return read;
}

export function orgBodyProblems(doc, gatewaySource, readers = null, which = ORG_LISTS) {
  const { constant, file, contract } = which;
  const problems = [];
  const bodies = new Map();
  for (const item of Object.values(doc.paths ?? {})) {
    for (const method of METHODS) {
      const op = item[method];
      if (!op || !op.requestBody) continue;
      const content = op.requestBody.content ?? {};
      // A JSON body, or a form only: a route that answers only our own pages' forms, such as `/authorize` and `/sign-in`.
      const media = content["application/json"] ? "application/json" : Object.keys(content).join() === FORM ? FORM : null;
      const schema = media && resolve(doc, content[media]?.schema);
      if (!schema) { problems.push(`${contract}: ${op.operationId} has a body that isn't JSON or only a form`); continue; }
      if (schema.additionalProperties !== false) problems.push(`${contract}: ${op.operationId}: its body isn't closed`);
      const properties = Object.keys(schema.properties ?? {});
      // A route that also takes a form takes the same fields, closed the same way.
      for (const [type, entry] of Object.entries(content)) {
        if (type === media) continue;
        const other = resolve(doc, entry?.schema);
        if (other?.additionalProperties !== false) problems.push(`${contract}: ${op.operationId}: its ${type} body isn't closed`);
        if (Object.keys(other?.properties ?? {}).sort().join() !== [...properties].sort().join()) problems.push(`${contract}: ${op.operationId}: its ${type} body names other fields than its JSON body`);
      }
      bodies.set(op.operationId, new Set(properties));
    }
  }
  const { lists, problems: parsed } = gatewayBodyLists(gatewaySource, which);
  problems.push(...parsed);
  for (const operationId of bodies.keys()) if (!lists.has(operationId)) problems.push(`${contract}: ${operationId}: ${constant} has no list for it`);
  for (const [operationId, keys] of lists) {
    const named = bodies.get(operationId);
    if (!named) { problems.push(`${file}: ${operationId} isn't an operation in ${contract} with a JSON body`); continue; }
    for (const key of keys) if (!named.has(key)) problems.push(`${contract}: ${operationId}: the gateway takes \`${key}\`, which the contract doesn't name`);
    for (const key of named) if (!keys.includes(key)) problems.push(`${contract}: ${operationId}: the contract names \`${key}\`, which the gateway refuses`);
  }
  if (readers) {
    const read = listsRead(readers, constant);
    for (const operationId of lists.keys()) if (!read.has(operationId)) problems.push(`${file}: no gateway code reads ${constant}.${operationId}, so nothing refuses the fields ${operationId}'s body doesn't name`);
  }
  return problems;
}
