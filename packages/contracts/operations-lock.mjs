// Pins where each operation lives. `operations.lock` maps every operationId to its method and path, one line each, so an
// edit that moves an operation to another path or drops a path item can't pass quietly: on 2026-12-03 PR 924 replaced the
// `/v1/org-departures:` line, `recordOrgDeparture` landed under a new path and the old one vanished, and the counts
// check.mjs compares still agreed. Moving, adding or removing an operation on purpose means updating the lock in the same
// PR (`node operations-lock.mjs --write`), so the move shows up in review as its own diff line.
//
// Why a lock and not a check against the routers: the API's routes are slice patterns spread over lib.rs, the Workspace
// and Principal objects' own matchers on a forwarded remainder (with `..` and `_` wildcards), and releases.rs, and the
// gateway answers some paths itself. A text scan of all that would be a guess, and a guess that passes is worse than none.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];
const LINE = /^([A-Za-z][A-Za-z0-9_]*) (GET|PUT|POST|DELETE|OPTIONS|HEAD|PATCH|TRACE) (\/\S*)$/;

/** Every operation in an OpenAPI document, as `{ id, method, path }`, plus problems with the operations themselves. */
export function contractOperations(api) {
  const operations = [];
  const problems = [];
  const seen = new Map();
  for (const [path, item] of Object.entries(api?.paths ?? {})) {
    for (const method of METHODS) {
      const op = item?.[method];
      if (!op) continue;
      const where = `${method.toUpperCase()} ${path}`;
      if (typeof op.operationId !== "string" || !op.operationId) { problems.push(`${where}: no operationId`); continue; }
      const id = op.operationId;
      if (seen.has(id)) problems.push(`${id}: duplicate operationId, at ${seen.get(id)} and ${where}`);
      else seen.set(id, where);
      operations.push({ id, method: method.toUpperCase(), path });
    }
  }
  return { operations, problems };
}

/** The lock's text for these operations: sorted by operationId, one `id METHOD /path` per line. */
export function lockText(operations) {
  return [...operations].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map((o) => `${o.id} ${o.method} ${o.path}\n`).join("");
}

/** The lock file's entries, keyed by operationId, plus problems with the file itself. */
export function parseLock(text) {
  const entries = new Map();
  const problems = [];
  let previous = "";
  text.split("\n").forEach((line, index) => {
    if (line === "" || line.startsWith("#")) return;
    const m = LINE.exec(line);
    if (!m) { problems.push(`operations.lock line ${index + 1}: not \`operationId METHOD /path\``); return; }
    const [, id, method, path] = m;
    if (entries.has(id)) problems.push(`operations.lock: ${id} is listed twice`);
    else if (id < previous) problems.push(`operations.lock: ${id} is out of order; run \`node operations-lock.mjs --write\``);
    previous = id;
    entries.set(id, { method, path });
  });
  return { entries, problems };
}

/** Where the contract and the lock disagree: a moved, missing or new operation is a problem until the lock is updated. */
export function lockProblems(operations, lock) {
  const problems = [];
  const current = new Map(operations.map((o) => [o.id, o]));
  for (const [id, pinned] of lock) {
    const now = current.get(id);
    if (!now) problems.push(`${id}: pinned at ${pinned.method} ${pinned.path} but gone from openapi.yaml; if that's meant, update operations.lock`);
    else if (now.method !== pinned.method || now.path !== pinned.path) problems.push(`${id}: moved from ${pinned.method} ${pinned.path} to ${now.method} ${now.path}; if that's meant, update operations.lock`);
  }
  for (const o of operations) if (!lock.has(o.id)) problems.push(`${o.id}: ${o.method} ${o.path} isn't in operations.lock; run \`node operations-lock.mjs --write\``);
  const pinnedPaths = new Set([...lock.values()].map((p) => p.path));
  const nowPaths = new Set(operations.map((o) => o.path));
  for (const path of pinnedPaths) if (!nowPaths.has(path)) problems.push(`${path}: a pinned path has no operation in openapi.yaml any more`);
  return problems;
}

/** Everything check.mjs needs: the contract's operations against the committed lock. */
export function checkLock(apiText, lockFileText) {
  const { operations, problems } = contractOperations(parse(apiText));
  const lock = parseLock(lockFileText);
  return { count: operations.length, problems: [...problems, ...lock.problems, ...lockProblems(operations, lock.entries)] };
}

if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--write")) {
  const { operations, problems } = contractOperations(parse(readFileSync(new URL("openapi.yaml", import.meta.url), "utf8")));
  if (problems.length) { console.error(problems.join("\n")); process.exit(1); }
  writeFileSync(new URL("operations.lock", import.meta.url), lockText(operations));
  console.log(`operations.lock: wrote ${operations.length} operations`);
}
