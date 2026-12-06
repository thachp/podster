// Frozen lists (ruling 82) may lose entries but never gain or reorder them. Two lists are frozen: the heads in
// packages/contracts/sorted-tails-heads.json, which say which entries may sit above `# features (sorted)`, and TODAY in
// apps/gateway/test/capability-order.spec.ts, the tool order agents saw when the rule began. Each check that reads them
// trusts them, so an edit that adds or moves an entry would let a new entry skip the sorted tail and pass.
//
//   node check-frozen-lists.mjs <base-ref>     compares this checkout with what's merged at that ref
//   node check-frozen-lists.mjs --self-test
//
// A list the base doesn't have yet is new in this change and has nothing to compare with.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const HEADS = "packages/contracts/sorted-tails-heads.json";
const ORDER = "apps/gateway/test/capability-order.spec.ts";

/** TODAY's names, from the spec's source, or null when there's no `const TODAY = [ "…", … ];` of plain strings. */
export function todayList(source) {
  const body = source.match(/^const TODAY = \[([^\]]*)\];/m)?.[1];
  if (body === undefined) return null;
  const items = body.split(",").map((item) => item.trim()).filter(Boolean);
  if (items.some((item) => !/^"[a-z0-9_]+"$/.test(item))) return null;
  return items.map((item) => item.slice(1, -1));
}

/** Problems with `current` against `merged`: it may drop entries, but every one it keeps must be in `merged`'s order. */
export function frozenProblems(label, merged, current) {
  const problems = [];
  let from = 0;
  for (const name of current) {
    const at = merged.indexOf(name, from);
    if (at >= 0) { from = at + 1; continue; }
    problems.push(merged.includes(name) ? `${label}: ${name} moved; a frozen list keeps its order` : `${label}: ${name} was added; a frozen list only loses entries`);
  }
  return problems;
}

/** Problems with every frozen heads list: a new list counts as entries added. */
export function headsProblems(merged, current) {
  const problems = [];
  for (const [label, list] of Object.entries(current)) {
    if (!Array.isArray(list)) { problems.push(`${HEADS} ${label}: not a list`); continue; }
    if (!Object.hasOwn(merged, label)) { problems.push(`${HEADS} ${label}: a new frozen list; new entries go below \`# features (sorted)\` instead`); continue; }
    problems.push(...frozenProblems(`${HEADS} ${label}`, merged[label], list));
  }
  return problems;
}

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

/** The file at `base`, or null when the base doesn't have it. */
function atBase(base, path) {
  try { return git("show", `${base}:${path}`); } catch { return null; }
}

export function check(base) {
  const problems = [];
  const notes = [];
  const mergedHeads = atBase(base, HEADS);
  if (mergedHeads === null) notes.push(`${HEADS} isn't at ${base} yet`);
  else if (!existsSync(HEADS)) problems.push(`${HEADS}: removed, but sorted-tails.mjs needs it`);
  else problems.push(...headsProblems(JSON.parse(mergedHeads), JSON.parse(readFileSync(HEADS, "utf8"))));
  const mergedSpec = atBase(base, ORDER);
  if (mergedSpec === null) notes.push(`${ORDER} isn't at ${base} yet`);
  else {
    const merged = todayList(mergedSpec);
    const current = existsSync(ORDER) ? todayList(readFileSync(ORDER, "utf8")) : null;
    if (merged === null) notes.push(`${ORDER} at ${base} has no TODAY list`);
    else if (current === null) problems.push(`${ORDER}: couldn't read TODAY as one list of plain strings, so nothing was checked. Keep it that shape.`);
    else problems.push(...frozenProblems(`${ORDER} TODAY`, merged, current));
  }
  return { problems, notes };
}

function selfTest() {
  const spec = (names) => `import x from "y";\nconst TODAY = [\n  ${names.map((n) => JSON.stringify(n)).join(", ")},\n];\nconst other = ["z"];\n`;
  const base = ["get_b", "get_a", "list_c"];
  const heads = { "a list": ["one", "two", "three"] };
  const cases = [
    ["TODAY read", todayList(spec(base))?.join() === base.join()],
    ["TODAY over lines", todayList(`const TODAY = [\n  "a", "b",\n  "c",\n];`)?.join() === "a,b,c"],
    ["no TODAY", todayList("const OTHER = [];") === null],
    ["TODAY with a spread", todayList(`const TODAY = [\n  "a", ...MORE,\n];`) === null],
    ["unchanged", frozenProblems("t", base, base).length === 0],
    ["an entry removed", frozenProblems("t", base, ["get_b", "list_c"]).length === 0],
    ["all removed", frozenProblems("t", base, []).length === 0],
    ["an entry added at the end", frozenProblems("t", base, [...base, "new_one"]).some((p) => p.includes("new_one was added"))],
    ["an entry added in the middle", frozenProblems("t", base, ["get_b", "new_one", "get_a", "list_c"]).some((p) => p.includes("new_one was added"))],
    ["two entries swapped", frozenProblems("t", base, ["get_a", "get_b", "list_c"]).some((p) => p.includes("moved"))],
    ["an entry twice", frozenProblems("t", base, ["get_b", "get_b", "get_a", "list_c"]).some((p) => p.includes("moved"))],
    ["heads unchanged", headsProblems(heads, heads).length === 0],
    ["a head entry removed", headsProblems(heads, { "a list": ["one", "three"] }).length === 0],
    ["a head list removed", headsProblems(heads, {}).length === 0],
    ["a head entry added", headsProblems(heads, { "a list": ["one", "two", "four", "three"] }).some((p) => p.includes("four was added"))],
    ["a head entry moved", headsProblems(heads, { "a list": ["two", "one", "three"] }).some((p) => p.includes("moved"))],
    ["a new head list", headsProblems(heads, { ...heads, "b list": ["x"] }).some((p) => p.includes("a new frozen list"))],
    ["a head list that isn't one", headsProblems(heads, { "a list": "one" }).some((p) => p.includes("not a list"))],
  ];
  const failed = cases.filter(([, passed]) => !passed).map(([name]) => name);
  if (failed.length) throw new Error(`self-test failed: ${failed.join(", ")}`);
  console.log(`${cases.length} self-test cases pass`);
}

const [arg] = process.argv.slice(2);
if (arg === "--self-test") selfTest();
else if (!arg) {
  console.error("usage: node check-frozen-lists.mjs <base-ref> | --self-test");
  process.exit(2);
} else {
  const { problems, notes } = check(arg);
  for (const note of notes) console.log(`note: ${note}, so there's nothing to compare it with`);
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
  console.log(`frozen lists at ${arg} only lost entries, if any`);
}
