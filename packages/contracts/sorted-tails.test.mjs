// The sorted-tail checks (sorted-tails.mjs, ruling 82), on small lists of their own: each rule must refuse what it
// names, so "no problems" in check.mjs means something. The last cases run them on the committed files, and show a raw
// person_only scan (as e2e reads it) still sees the entries on both sides of the marker.
import { readFileSync } from "node:fs";
import { contractTailProblems, LISTS, MARKER, readList, tailProblems } from "./sorted-tails.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const has = (problems, words) => problems.some((problem) => problem.includes(words));

const caps = (head, tail, extra = []) => ["# top", "capabilities:", ...head.map((n) => `  ${n}: { kind: query, operation: x }`), `  ${MARKER}`, ...tail.map((n) => `  ${n}: { kind: query, operation: x }`), ...extra, "", "person_only:", "  - a"].join("\n");
const where = LISTS["capabilities.yaml capabilities"];
const run = (text, frozen = ["get_b", "get_a", "list_c"]) => tailProblems("caps", readList(text, where), frozen);

check(run(caps(["get_b", "get_a", "list_c"], ["add_x", "zap_y"])).length === 0, "the head as frozen and a sorted tail pass");
check(run(caps(["get_b", "list_c"], [])).length === 0, "an entry removed from the head passes");
check(has(run(caps(["get_b", "get_a", "new_one", "list_c"], [])), "new_one is new above"), "a new entry above the marker is refused");
check(has(run(caps(["get_a", "get_b", "list_c"], [])), "has moved"), "a head entry moved is refused");
check(has(run(caps(["get_b", "get_a", "list_c"], ["zap_y", "add_x"])), "add_x is out of order after zap_y"), "an unsorted tail is refused");
check(has(run(caps(["get_b", "get_a", "list_c"], ["get_a"])), "get_a is both above and below"), "an entry both above and below is refused");
check(has(run(caps(["get_b", "get_a", "list_c"], [], [`  ${MARKER}`])), "exactly one"), "two markers are refused");
check(has(tailProblems("caps", readList(caps(["get_b"], []).replace(`  ${MARKER}\n`, ""), where), ["get_b"]), "exactly one"), "a missing marker is refused");
check(has(run(caps(["get_b", "get_a", "list_c"], ["add_x"], ["  not an entry"])), "isn't one entry"), "a line it can't read is refused, not skipped");
check(has(tailProblems("caps", readList("nothing: here", where), []), "list not found"), "a missing list is refused");

const people = ["person_only:", "  - zeta", "  # a note", "  - alpha", `  ${MARKER}`, "  - beta", "  - beta", "# next", "transfer_only:", "  - other"].join("\n");
const listed = readList(people, LISTS["capabilities.yaml person_only"]);
check(listed.head.join() === "zeta,alpha" && listed.tail.join() === "beta,beta", "person_only reads both sides and stops at the next top-level comment");
check(has(tailProblems("people", listed, ["zeta", "alpha"]), "beta is below `# features (sorted)` twice"), "a duplicate in the tail is refused");

const task = ["    Task:", "      type: object", "      properties:", "        id: { type: string }", "        nested:", "          type: object", "          properties:", "            inner: { type: string }", `        ${MARKER}`, "        b_field: { type: string }", "        c_field: { type: string }", "    CreateTask:"].join("\n");
const fields = readList(task, LISTS["openapi.yaml Task"]);
check(fields.head.join() === "id,nested" && fields.tail.join() === "b_field,c_field", "a schema's properties are read at their own indent, deeper lines skipped");

// The committed files.
check(contractTailProblems().length === 0, "the committed contract files keep their frozen heads and sorted tails");
const text = readFileSync(new URL("capabilities.yaml", import.meta.url), "utf8");
const { parse } = await import("yaml");
const parsed = parse(text);
const raw = [];
{
  // e2e/m6-staging-lib.mjs personOnly, as it reads the file: indented lines until the next top-level line.
  const lines = text.split("\n");
  const start = lines.findIndex((line) => /^person_only:\s*$/.test(line));
  for (let at = start + 1; at < lines.length && !/^\S/.test(lines[at]); at++) {
    const item = lines[at].match(/^\s*-\s*([A-Za-z0-9_]+)\s*$/);
    if (item) raw.push(item[1]);
  }
}
check(raw.join() === parsed.person_only.join(), "a raw-text person_only scan reads the same list as the YAML parser");
const both = readList(text, LISTS["capabilities.yaml capabilities"]);
check([...both.head, ...both.tail].sort().join() === Object.keys(parsed.capabilities).sort().join(), "the capabilities read on both sides of the marker are exactly the parsed map's");

console.log(failed ? `${failed} failed` : "sorted-tails selftest passed");
process.exit(failed ? 1 : 0);
