// The contract's schemas keep their shape, checked by check.mjs and self-tested by schema-shape.test.mjs. YAML takes a
// mis-indented block without complaint: a schema's own keywords slip one level down and become properties named `type` or
// `required`, and an `items:` left empty parses as null, so a schema that looks right says nothing (TaskProvenance, #443).
//
// `validate` checks a value against the subset of JSON Schema the contract uses, so a test can hold a real answer to its
// schema. It has no dependencies, so the API's Workers tests can run it too.

/** Schema keywords that, met as a name under `properties`, mean a block slipped a level: no field here is named one. */
export const KEYWORD_NAMES = ["type", "properties", "items", "required", "additionalProperties"];

/** Every place in `doc` where a schema keyword is a property's name, or `items` is null, each named by its path. */
export function schemaShapeProblems(doc) {
  const problems = [];
  const walk = (node, at) => {
    if (Array.isArray(node)) { node.forEach((child, i) => walk(child, `${at}/${i}`)); return; }
    if (!node || typeof node !== "object") return;
    if ("items" in node && (node.items === null || typeof node.items !== "object")) problems.push(`${at}/items: is ${JSON.stringify(node.items)}, not a schema`);
    if (node.properties && typeof node.properties === "object" && !Array.isArray(node.properties)) {
      for (const name of Object.keys(node.properties)) {
        if (KEYWORD_NAMES.includes(name)) problems.push(`${at}/properties/${name}: a schema keyword as a property's name, so a block is mis-indented`);
        if (node.properties[name] === null) problems.push(`${at}/properties/${name}: is null, not a schema`);
      }
    }
    for (const [key, child] of Object.entries(node)) walk(child, `${at}/${key}`);
  };
  walk(doc, "#");
  return problems;
}

/** The OpenAPI 3.1 and JSON Schema keywords a schema object may hold. Anything else, the extensions in `SCHEMA_EXTENSIONS`
 * aside, is a field that slipped into the wrong map, such as a property written inside its neighbour's schema (#468's
 * `delivery`). */
export const SCHEMA_KEYWORDS = new Set([
  "$ref", "$id", "$schema", "$comment", "$defs", "title", "description", "type", "enum", "const", "format", "pattern",
  "default", "example", "examples", "nullable", "readOnly", "writeOnly", "deprecated", "properties", "additionalProperties",
  "patternProperties", "propertyNames", "required", "minProperties", "maxProperties", "dependentRequired", "items", "prefixItems",
  "minItems", "maxItems", "uniqueItems", "contains", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "contentMediaType", "contentEncoding", "allOf", "anyOf", "oneOf", "not", "if", "then", "else",
  "discriminator", "xml", "externalDocs",
]);

/** The values `x-audience` may take. `people`: only people ever get this property, never an agent, so a strict agent
 * reader (Runner) needn't know it (runner-answers.mjs). The prose beside it is for humans; checks read only this. */
export const AUDIENCES = ["people"];

/** The `x-` extensions a schema object may hold, each with the values it may take (ruling 100). Any other `x-` key is a
 * problem, so a misspelt `x-audiance` can't pass unread. `x-api-operation` names an operation's API target in pairing.yaml
 * and existing-repositories.yaml; it sits on an operation, not a schema, so it isn't listed here. */
export const SCHEMA_EXTENSIONS = { "x-audience": AUDIENCES };

const distance = (a, b) => {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
};

/** The allowed extension closest to `key` by edit distance, for a problem's message. */
export function nearestExtension(key) {
  return Object.keys(SCHEMA_EXTENSIONS).reduce((best, name) => (distance(key, name) < distance(key, best) ? name : best));
}

/**
 * Every schema object in `doc` holding a key that isn't a schema keyword, an `x-` key that isn't in `SCHEMA_EXTENSIONS`,
 * or an extension whose value isn't one that key allows, by path. Schemas are found where OpenAPI puts them (any `schema:` value, `components.schemas`, and `root`
 * itself when `rootIsSchema`), then followed into every subschema: `properties`, `items`, `additionalProperties`, `allOf`/`anyOf`/`oneOf`, `not` and the rest.
 */
export function unknownKeywordProblems(doc, rootIsSchema = false) {
  const problems = [];
  const schema = (node, at) => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    for (const key of Object.keys(node)) {
      if (key.startsWith("x-")) {
        if (!Object.hasOwn(SCHEMA_EXTENSIONS, key)) problems.push(`${at}/${key}: not an allowed extension (${Object.keys(SCHEMA_EXTENSIONS).join(", ")}); did you mean ${nearestExtension(key)}?`);
        else if (!SCHEMA_EXTENSIONS[key].includes(node[key])) problems.push(`${at}/${key}: must be one of ${SCHEMA_EXTENSIONS[key].join(", ")}`);
      } else if (!SCHEMA_KEYWORDS.has(key)) problems.push(`${at}/${key}: not a schema keyword, so a field sits in the wrong map`);
    }
    for (const map of ["properties", "patternProperties", "$defs"]) {
      if (node[map] && typeof node[map] === "object") for (const [name, child] of Object.entries(node[map])) schema(child, `${at}/${map}/${name}`);
    }
    for (const one of ["items", "additionalProperties", "not", "if", "then", "else", "contains", "propertyNames"]) schema(node[one], `${at}/${one}`);
    for (const many of ["allOf", "anyOf", "oneOf", "prefixItems"]) if (Array.isArray(node[many])) node[many].forEach((child, i) => schema(child, `${at}/${many}/${i}`));
  };
  const find = (node, at) => {
    if (Array.isArray(node)) { node.forEach((child, i) => find(child, `${at}/${i}`)); return; }
    if (!node || typeof node !== "object") return;
    for (const [key, child] of Object.entries(node)) {
      if (key === "schema") schema(child, `${at}/schema`);
      else if (key === "schemas" && at === "#/components" && child && typeof child === "object") {
        for (const [name, one] of Object.entries(child)) schema(one, `${at}/schemas/${name}`);
      } else find(child, `${at}/${key}`);
    }
  };
  if (rootIsSchema) schema(doc, "#");
  else find(doc, "#");
  return problems;
}

const typeOf = (value) => {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (Number.isInteger(value)) return "integer";
  return typeof value;
};

/**
 * Each way `value` breaks `schema`, by path; empty when it holds. `root` is the document `$ref`s resolve in. It knows
 * `$ref`, `type`, `enum`, `required`, `properties`, `additionalProperties`, `items`, `minItems`, `maxItems` and `pattern`,
 * and refuses a schema that uses any other validating keyword, so it never passes something it didn't look at.
 */
export function validate(schema, value, root = {}, at = "$") {
  const known = new Set(["$ref", "type", "enum", "required", "properties", "additionalProperties", "items", "minItems", "maxItems", "pattern", "description", "format", "example"]);
  while (schema?.$ref) schema = schema.$ref.replace(/^#\//, "").split("/").reduce((node, part) => node?.[part], root);
  if (!schema || typeof schema !== "object") return [`${at}: no schema`];
  const unknown = Object.keys(schema).filter((key) => !known.has(key));
  if (unknown.length) return [`${at}: the validator doesn't know ${unknown.join(", ")}`];
  const problems = [];
  if (schema.type !== undefined) {
    const types = [schema.type].flat();
    const actual = typeOf(value);
    if (!types.includes(actual) && !(actual === "integer" && types.includes("number"))) return [`${at}: is ${actual}, not ${types.join(" or ")}`];
  }
  if (schema.enum && !schema.enum.includes(value)) problems.push(`${at}: ${JSON.stringify(value)} isn't one of ${schema.enum.join(", ")}`);
  if (typeof value === "string" && schema.pattern && !new RegExp(schema.pattern, "u").test(value)) problems.push(`${at}: doesn't match ${schema.pattern}`);
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) problems.push(`${at}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) problems.push(`${at}: more than ${schema.maxItems} items`);
    if (schema.items) value.forEach((item, i) => problems.push(...validate(schema.items, item, root, `${at}[${i}]`)));
  } else if (value && typeof value === "object") {
    for (const name of schema.required ?? []) if (!(name in value)) problems.push(`${at}: lacks ${name}`);
    for (const [name, child] of Object.entries(value)) {
      const property = schema.properties?.[name];
      if (property) problems.push(...validate(property, child, root, `${at}.${name}`));
      else if (schema.additionalProperties === false) problems.push(`${at}: has ${name}, which the schema doesn't allow`);
      else if (typeof schema.additionalProperties === "object") problems.push(...validate(schema.additionalProperties, child, root, `${at}.${name}`));
    }
  }
  return problems;
}
