// The shared role catalog, roles.yaml (issue 749, answer A1): its own rules, the rules across its git history, and the
// web's generated copy. check.mjs runs these; roles.test.mjs checks they refuse what they should.
//
//   node roles.mjs --write    rewrites apps/web/lib/role-catalog.ts from roles.yaml
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { DELIVERABLE_TYPES } from "./deliverables.mjs";

export const CATALOG_ID = /^[a-z][a-z0-9_]{1,47}$/;
/** The access presets an opening can start with, as `createRole` takes them. */
export const PRESETS = ["public_participant", "guest", "member", "coordinator"];
const FIELDS = new Set(["catalog_id", "label", "description", "default_preset", "default_deliverable", "retired"]);
/** A deliverable's limits, as `crates/core`'s (DELIVERABLES.md section 3): at most 4 types, text at most 4 KB of UTF-8. */
const DELIVERABLE_MAX = 4;
const DELIVERABLE_TEXT_MAX = 4 * 1024;
export const ROLES_FILE = "packages/contracts/roles.yaml";
export const WEB_COPY = "apps/web/lib/role-catalog.ts";

const text = (value) => typeof value === "string" && value.trim() !== "" && value === value.trim();

/** What's wrong with one version of the file on its own: shape, the ID pattern, and unique IDs, retired ones included. */
export function catalogProblems(doc) {
  if (!doc || !Array.isArray(doc.roles)) return ["roles.yaml: no `roles` list"];
  const problems = [];
  const seen = new Map();
  const labels = new Set();
  for (const [at, role] of doc.roles.entries()) {
    const id = role?.catalog_id;
    const where = `roles.yaml roles[${at}]${typeof id === "string" ? ` (${id})` : ""}`;
    if (!role || typeof role !== "object") { problems.push(`${where}: not a mapping`); continue; }
    for (const key of Object.keys(role)) if (!FIELDS.has(key)) problems.push(`${where}: unknown field ${key}`);
    if (typeof id !== "string" || !CATALOG_ID.test(id)) problems.push(`${where}: catalog_id must match ${CATALOG_ID.source}`);
    else if (seen.has(id)) problems.push(seen.get(id).retired === true || role.retired === true ? `${where}: reuses the retired ID ${id}` : `${where}: duplicate catalog_id ${id}`);
    else seen.set(id, role);
    if (!text(role.label)) problems.push(`${where}: label must be non-empty text without surrounding spaces`);
    else if (role.retired !== true) {
      if (labels.has(role.label)) problems.push(`${where}: two roles offered under the label ${role.label}`);
      labels.add(role.label);
    }
    if (!text(role.description)) problems.push(`${where}: description must be non-empty text without surrounding spaces`);
    if (!PRESETS.includes(role.default_preset)) problems.push(`${where}: default_preset must be one of ${PRESETS.join(", ")}`);
    if (role.retired !== undefined && role.retired !== true) problems.push(`${where}: retired is either true or left out`);
    if (role.default_deliverable !== undefined) problems.push(...defaultDeliverableProblems(role.default_deliverable, where));
  }
  return problems;
}

/**
 * What's wrong with a role's `default_deliverable` (DELIVERABLES.md section 6): a mapping of `types`, one to four codes from
 * the fixed list, each once and in the list's order, and `text`, the words a person starts from. A starting value the web
 * offers, never saved by itself and never read by the server.
 */
export function defaultDeliverableProblems(value, where, codes = DELIVERABLE_TYPES) {
  const at = `${where}: default_deliverable`;
  if (!value || typeof value !== "object" || Array.isArray(value)) return [`${at} must be a mapping of types and text`];
  const problems = [];
  for (const key of Object.keys(value)) if (key !== "types" && key !== "text") problems.push(`${at} has an unknown field ${key}`);
  const { types, text: words } = value;
  if (!Array.isArray(types) || types.length === 0 || types.length > DELIVERABLE_MAX) problems.push(`${at}.types must list 1 to ${DELIVERABLE_MAX} types`);
  else {
    for (const code of types) if (!codes.includes(code)) problems.push(`${at}.types: ${JSON.stringify(code)} isn't one of ${codes.join(", ")}`);
    if (new Set(types).size !== types.length) problems.push(`${at}.types lists a type twice`);
    else if (types.every((code) => codes.includes(code)) && types.join() !== codes.filter((code) => types.includes(code)).join()) problems.push(`${at}.types must be in the fixed list's order: ${codes.join(", ")}`);
  }
  if (!text(words)) problems.push(`${at}.text must be non-empty text without surrounding spaces`);
  else if (new TextEncoder().encode(words).length > DELIVERABLE_TEXT_MAX) problems.push(`${at}.text must be at most ${DELIVERABLE_TEXT_MAX} bytes`);
  return problems;
}

/** What's wrong across versions: an ID in an earlier version that's gone now, or one retired before that's offered again. */
export function historyProblems(earlier, doc) {
  const now = new Map((doc?.roles ?? []).map((role) => [role.catalog_id, role]));
  const problems = new Set();
  for (const version of earlier) {
    for (const role of version?.roles ?? []) {
      const current = now.get(role.catalog_id);
      if (!current) problems.add(`roles.yaml: ${role.catalog_id} was removed; mark it retired instead`);
      else if (role.retired === true && current.retired !== true) problems.add(`roles.yaml: ${role.catalog_id} was retired and is offered again; a retired ID is never reused`);
    }
  }
  return [...problems];
}

/** Every committed version of roles.yaml, from git. None when there's no history to read, such as a shallow clone. */
export function committedVersions(root) {
  const run = (args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  try {
    const shas = run(["log", "--format=%H", "--", ROLES_FILE]).split("\n").filter(Boolean);
    return shas.map((sha) => parse(run(["show", `${sha}:${ROLES_FILE}`])));
  } catch {
    return [];
  }
}

/** A `pub const NAME: [&str; N] = [...]` list of IDs from Rust source, or null when it isn't one array of plain literals. */
export function rustIds(source, name) {
  const body = source.match(new RegExp(`pub const ${name}: \\[&str; (\\d+)\\] = \\[([^\\]]*)\\];`));
  if (!body) return null;
  const values = [...body[2].matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  return values.length === Number(body[1]) ? values : null;
}

/** What differs between the catalog and core's two lists, which the API checks a new opening's `catalog_id` against. */
export function rustProblems(doc, source) {
  const problems = [];
  const offered = doc.roles.filter((role) => role.retired !== true).map((role) => role.catalog_id);
  const retired = doc.roles.filter((role) => role.retired === true).map((role) => role.catalog_id);
  for (const [name, expected] of [["ROLE_CATALOG_IDS", offered], ["RETIRED_ROLE_CATALOG_IDS", retired]]) {
    const found = rustIds(source, name);
    if (found === null) problems.push(`role_catalog.rs: no ${name} as one array of string literals`);
    else if (found.join() !== expected.join()) problems.push(`role_catalog.rs: ${name} must be exactly roles.yaml's ${expected.join(", ") || "(none)"}, in order`);
  }
  return problems;
}

export const RUNNER_SPECIALISTS = "apps/runner/src/core/specialists.ts";

/**
 * What differs between the catalog and the specialists Runner lists (issue 749, slice 2): each must be an offered catalog
 * role, once, with exactly the catalog's label and description, so pairing and `config specialists` show the catalog's
 * own words and nothing is matched by label.
 */
export function runnerProblems(doc, source) {
  const body = source.match(/export const SPECIALISTS = \[([\s\S]*?)\] as const;/);
  if (!body) return ["specialists.ts: no SPECIALISTS list"];
  const rows = [...body[1].matchAll(/\{ catalog_id: ("(?:[^"\\]|\\.)*"), label: ("(?:[^"\\]|\\.)*"), description: ("(?:[^"\\]|\\.)*") \}/g)];
  const entries = body[1].split("\n").filter((line) => line.trim().startsWith("{")).length;
  if (rows.length !== entries || rows.length === 0) return ["specialists.ts: each SPECIALISTS entry must be one line, { catalog_id, label, description }, as string literals"];
  const problems = [];
  const seen = new Set();
  for (const row of rows) {
    const [id, label, description] = row.slice(1, 4).map((literal) => JSON.parse(literal));
    const role = doc.roles.find((r) => r.catalog_id === id);
    if (seen.has(id)) problems.push(`specialists.ts: ${id} is listed twice`);
    seen.add(id);
    if (!role) problems.push(`specialists.ts: ${id} isn't in roles.yaml`);
    else if (role.retired === true) problems.push(`specialists.ts: ${id} is retired in roles.yaml`);
    else if (role.label !== label || role.description !== description) problems.push(`specialists.ts: ${id} must carry roles.yaml's label and description exactly`);
  }
  // Runner stores and shows a choice in the table's order, so the table follows the catalog's.
  const listed = rows.map((row) => JSON.parse(row[1]));
  const catalogOrder = doc.roles.map((r) => r.catalog_id).filter((id) => listed.includes(id));
  if (problems.length === 0 && listed.join(",") !== catalogOrder.join(",")) problems.push(`specialists.ts: SPECIALISTS must be in roles.yaml's order: ${catalogOrder.join(", ")}`);
  return problems;
}

const quote = (value) => JSON.stringify(value);

/** The web's generated copy, in full. */
export function webCopy(doc) {
  const deliverable = (value) => (value ? `{ types: [${value.types.map(quote).join(", ")}], text: ${quote(value.text)} }` : "null");
  const rows = doc.roles.map((role) => `  { catalog_id: ${quote(role.catalog_id)}, label: ${quote(role.label)}, description: ${quote(role.description)}, default_preset: ${quote(role.default_preset)}, default_deliverable: ${deliverable(role.default_deliverable)}, retired: ${role.retired === true} },`);
  return `// Generated from packages/contracts/roles.yaml by \`node roles.mjs --write\` in packages/contracts. Don't edit it here:
// change roles.yaml and write it again. check.mjs fails when this copy differs from the file.

/**
 * The shared role catalog (issue 749). A \`catalog_id\` is stable; the label is only what people read, and nothing matches on it.
 * \`default_deliverable\` is the deliverable a task's form starts from for that role (issue 977), or null: a suggestion only.
 */
export const ROLE_CATALOG = [
${rows.join("\n")}
] as const;

export type CatalogRole = (typeof ROLE_CATALOG)[number];
export type CatalogId = CatalogRole["catalog_id"];
`;
}

export const readCatalog = (root) => parse(readFileSync(new URL(ROLES_FILE, root), "utf8"));

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--write")) {
  const root = new URL("../../", import.meta.url);
  const doc = readCatalog(root);
  const problems = catalogProblems(doc);
  if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
  writeFileSync(new URL(WEB_COPY, root), webCopy(doc));
  console.log(`wrote ${WEB_COPY} with ${doc.roles.length} roles`);
}
