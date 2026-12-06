// The union guard (union-attributes.mjs) on attribute files of its own: the one allowed line passes, and a union line on
// another file, in a subfolder's .gitattributes, or a missing or doubled allowed line each fail.
import { fileURLToPath } from "node:url";
import { ALLOWED_LINE, trackedAttributeFiles, unionProblems } from "./union-attributes.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const root = { path: ".gitattributes", text: `# comment\n${ALLOWED_LINE}\n*.png binary\n` };

check(unionProblems([root]).length === 0, "the one allowed line passes");
check(unionProblems([{ path: ".gitattributes", text: `${ALLOWED_LINE}\npackages/contracts/capabilities.yaml merge=union\n` }]).some((p) => p.includes("capabilities.yaml merge=union")), "another file in the root .gitattributes is refused");
check(unionProblems([root, { path: "apps/demo/.gitattributes", text: "index.html merge=union\n" }]).some((p) => p.startsWith("apps/demo/.gitattributes line 1")), "a union line in a subfolder's .gitattributes is refused");
check(unionProblems([root, { path: "packages/contracts/.gitattributes", text: "operations.lock merge=union\n" }]).some((p) => p.startsWith("packages/contracts/.gitattributes")), "the lock's own line in a subfolder file is refused too");
check(unionProblems([root, { path: "x/.gitattributes", text: "* text=auto merge=union\n" }]).length === 1, "a union attribute among others is refused");
check(unionProblems([{ path: ".gitattributes", text: "*.png binary\n" }]).some((p) => p.includes("0 times")), "a missing allowed line is refused");
check(unionProblems([{ path: ".gitattributes", text: `${ALLOWED_LINE}\n${ALLOWED_LINE}\n` }]).some((p) => p.includes("2 times")), "a doubled allowed line is refused");
check(unionProblems([root, { path: "y/.gitattributes", text: "# a.txt merge=union\n" }]).length === 0, "a commented-out line is ignored");

// The repository as committed.
const tracked = trackedAttributeFiles(fileURLToPath(new URL("../../", import.meta.url)));
check(tracked.some((f) => f.path === ".gitattributes"), "the root .gitattributes is tracked and found");
check(unionProblems(tracked).length === 0, "the committed .gitattributes files pass");

if (failed) { console.error(`${failed} union-attributes check(s) failed`); process.exit(1); }
console.log("union-attributes: all checks passed");
