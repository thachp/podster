// Sorted feature tails (ruling 82, item 3). A list that every feature adds to collides in every PR when each adds at
// its own spot, usually the end. So each list below keeps the entries it had when the rule began, in their order (its
// frozen head), then a `# features (sorted)` marker line, then a tail in name order, one entry per line. Two PRs that
// each add an entry then touch different lines unless the names sort next to each other.
//
// The rules, for each list: the marker is there exactly once; every entry above it is in the frozen head, in the head's
// order (so one may be removed, but none added or moved there); and the entries below it are in name order, each once,
// none also above. The frozen heads are in sorted-tails-heads.json, which nothing should edit: a removed entry needs no
// change there.
//
// These read raw text, not parsed YAML, because the marker is a comment, and because the e2e scans read capabilities.yaml's
// `person_only:` as raw text too (e2e/m6-staging-lib.mjs, personOnly): the marker and every comment stay indented, so
// those scans read the whole block. Order in these lists carries no meaning to any consumer: JSON Schema properties and
// YAML mappings are unordered, and check.mjs and the gateway's tests compare names as sets.
//
//   node sorted-tails.mjs --heads    prints the heads as they stand now (used once, to freeze them)
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const MARKER = "# features (sorted)";

/**
 * Where each list is in its file: the line that opens it, the indent of its entries, and how an entry line names its
 * entry. A line with less indent that isn't blank ends the list; deeper lines (a field over several lines) are skipped.
 */
export const LISTS = {
  "openapi.yaml Task": { file: "openapi.yaml", open: [/^ {4}Task:\s*$/, /^ {6}properties:\s*$/], indent: 8, entry: /^ {8}([A-Za-z0-9_]+):/ },
  "openapi.yaml CreateTask": { file: "openapi.yaml", open: [/^ {4}CreateTask:\s*$/, /^ {6}properties:\s*$/], indent: 8, entry: /^ {8}([A-Za-z0-9_]+):/ },
  "capabilities.yaml capabilities": { file: "capabilities.yaml", open: [/^capabilities:\s*$/], indent: 2, entry: /^ {2}([A-Za-z0-9_]+):/ },
  "capabilities.yaml person_only": { file: "capabilities.yaml", open: [/^person_only:\s*$/], indent: 2, entry: /^ {2}- ([A-Za-z0-9_]+)\s*$/ },
};

/** A list's entries above and below its marker, how many markers it has, and lines it couldn't read. */
export function readList(text, { open, indent, entry }) {
  const lines = text.split("\n");
  let at = -1;
  for (const pattern of open) {
    at = lines.findIndex((line, i) => i > at && pattern.test(line));
    if (at < 0) return null;
  }
  const head = [];
  const tail = [];
  const unread = [];
  let markers = 0;
  for (at++; at < lines.length; at++) {
    const line = lines[at];
    if (line.trim() === "") continue;
    const lead = line.length - line.trimStart().length;
    if (lead < indent) break;
    if (lead > indent) continue;
    if (line.trim() === MARKER) { markers++; continue; }
    if (line.trimStart().startsWith("#")) continue;
    const name = line.match(entry)?.[1];
    if (!name) { unread.push(at + 1); continue; }
    (markers ? tail : head).push(name);
  }
  return { head, tail, markers, unread };
}

/** The problems with one list, named `label`, against its frozen head. */
export function tailProblems(label, list, frozen) {
  if (!list) return [`${label}: list not found`];
  const problems = list.unread.map((line) => `${label}: line ${line} isn't one entry`);
  if (list.markers !== 1) return [...problems, `${label}: needs exactly one \`${MARKER}\` line, after its existing entries; found ${list.markers}`];
  let from = 0;
  for (const name of list.head) {
    const at = frozen.indexOf(name, from);
    if (at >= 0) { from = at + 1; continue; }
    if (frozen.includes(name)) problems.push(`${label}: ${name} has moved; the entries above \`${MARKER}\` keep their order`);
    else problems.push(`${label}: ${name} is new above \`${MARKER}\`; add it below the marker, in name order`);
  }
  const above = new Set(list.head);
  for (const [at, name] of list.tail.entries()) {
    if (above.has(name)) problems.push(`${label}: ${name} is both above and below \`${MARKER}\``);
    if (list.tail.indexOf(name) !== at) problems.push(`${label}: ${name} is below \`${MARKER}\` twice`);
    else if (at > 0 && !(list.tail[at - 1] < name)) problems.push(`${label}: ${name} is out of order after ${list.tail[at - 1]}; the entries below \`${MARKER}\` are in name order`);
  }
  return problems;
}

/** Every list's problems, read from the contract files beside this one. */
export function contractTailProblems(read = (file) => readFileSync(new URL(file, import.meta.url), "utf8"), heads = JSON.parse(read("sorted-tails-heads.json"))) {
  const problems = [];
  for (const [label, where] of Object.entries(LISTS)) {
    if (!heads[label]) { problems.push(`${label}: no frozen head in sorted-tails-heads.json`); continue; }
    problems.push(...tailProblems(label, readList(read(where.file), where), heads[label]));
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv[2] === "--heads") {
  const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
  const heads = Object.fromEntries(Object.entries(LISTS).map(([label, where]) => [label, readList(read(where.file), where).head]));
  console.log(`{\n${Object.entries(heads).map(([label, head]) => `  ${JSON.stringify(label)}: ${JSON.stringify(head)}`).join(",\n")}\n}`);
}
