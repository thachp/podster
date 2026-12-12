// The role catalog's checks (roles.mjs), on catalogs of their own: each must refuse what A1 forbids, so a duplicate, a bad
// ID, a removed ID or a reused retired one can't pass as a clean catalog.
import { catalogProblems, defaultDeliverableProblems, historyProblems, runnerProblems, rustIds, rustProblems, webCopy } from "./roles.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const role = (catalog_id, extra = {}) => ({ catalog_id, label: `Label ${catalog_id}`, description: `Does ${catalog_id}.`, default_preset: "member", ...extra });
const has = (problems, words) => problems.some((problem) => problem.includes(words));

const clean = { roles: [role("product_manager", { default_preset: "coordinator" }), role("qa"), role("old_role", { retired: true })] };
check(catalogProblems(clean).length === 0, "a clean catalog passes");
check(has(catalogProblems({}), "no `roles` list"), "a file with no roles list is refused");

check(has(catalogProblems({ roles: [role("qa"), role("qa", { label: "Other" })] }), "duplicate catalog_id qa"), "a duplicate ID is refused");
for (const bad of ["QA", "1qa", "q", "qa-tester", "qa tester", `a${"b".repeat(48)}`, "_qa", ""]) {
  check(has(catalogProblems({ roles: [role(bad)] }), "catalog_id must match"), `the ID ${JSON.stringify(bad)} breaks the pattern`);
}
check(catalogProblems({ roles: [role(`a${"b".repeat(47)}`)] }).length === 0, "a 48-character ID is allowed");
check(has(catalogProblems({ roles: [role("old_role", { retired: true }), role("old_role", { label: "New" })] }), "reuses the retired ID old_role"), "an ID kept as retired can't be given to another role");
check(has(catalogProblems({ roles: [role("qa"), role("tester", { label: "Label qa" })] }), "two roles offered under the label"), "two offered roles can't share a label");
check(catalogProblems({ roles: [role("qa"), role("old_qa", { label: "Label qa", retired: true })] }).length === 0, "a retired role may keep a label now offered by another");
check(has(catalogProblems({ roles: [role("qa", { label: "" })] }), "label must be"), "an empty label is refused");
check(has(catalogProblems({ roles: [role("qa", { description: " x" })] }), "description must be"), "a padded description is refused");
check(has(catalogProblems({ roles: [role("qa", { default_preset: "admin" })] }), "default_preset must be"), "a preset outside the API's is refused");
check(has(catalogProblems({ roles: [role("qa", { retired: false })] }), "retired is either true"), "retired: false is refused");
check(has(catalogProblems({ roles: [role("qa", { specialist: true })] }), "unknown field specialist"), "an unknown field is refused");

// default_deliverable (issue 977, DELIVERABLES.md section 6): checked against the fixed list, as core's limits.
const dlv = (value) => catalogProblems({ roles: [role("qa", { default_deliverable: value })] });
check(dlv({ types: ["test_report"], text: "A test report." }).length === 0, "a role with a default deliverable passes");
check(dlv({ types: ["decision", "document"], text: "A decision and a note." }).length === 0, "two types in the list's order pass");
check(has(dlv(["test_report"]), "must be a mapping"), "a default deliverable that isn't a mapping is refused");
check(has(dlv({ types: ["test_report"], text: "x", reviewer: "qa" }), "unknown field reviewer"), "an unknown field in a default deliverable is refused");
check(has(dlv({ types: [], text: "x" }), "1 to 4 types"), "a default deliverable with no type is refused");
check(has(dlv({ types: ["mockup", "decision", "document", "note", "other"], text: "x" }), "1 to 4 types"), "five types are refused");
check(has(dlv({ types: ["merge_rights"], text: "x" }), "isn't one of"), "a code outside the fixed list is refused");
check(has(dlv({ types: ["note", "note"], text: "x" }), "a type twice"), "a type listed twice is refused");
check(has(dlv({ types: ["document", "decision"], text: "x" }), "fixed list's order"), "types out of the list's order are refused");
check(has(dlv({ types: ["note"] }), ".text must be"), "a default deliverable with no text is refused");
check(has(dlv({ types: ["note"], text: " padded" }), ".text must be"), "padded text is refused");
check(has(dlv({ types: ["note"], text: "é".repeat(2049) }), "at most 4096 bytes"), "text over 4 KB of UTF-8 is refused");
check(defaultDeliverableProblems({ types: ["note"], text: "é".repeat(2048) }, "x").length === 0, "text of exactly 4 KB of UTF-8 passes");

check(historyProblems([clean], clean).length === 0, "history with every ID kept passes");
check(has(historyProblems([clean], { roles: clean.roles.filter((r) => r.catalog_id !== "qa") }), "qa was removed"), "a removed ID is refused");
check(has(historyProblems([clean], { roles: clean.roles.filter((r) => r.catalog_id !== "old_role") }), "old_role was removed"), "a removed retired ID is refused");
check(has(historyProblems([clean], { roles: [...clean.roles.slice(0, 2), role("old_role")] }), "old_role was retired and is offered again"), "a retired ID offered again is refused");
check(historyProblems([], clean).length === 0, "no history (a shallow clone) has nothing to compare");

const rust = (offered, retired) => `pub const ROLE_CATALOG_IDS: [&str; ${offered.length}] = [\n${offered.map((id) => `    "${id}",`).join("\n")}\n];\npub const RETIRED_ROLE_CATALOG_IDS: [&str; ${retired.length}] = [${retired.map((id) => `"${id}"`).join(", ")}];`;
check(rustProblems(clean, rust(["product_manager", "qa"], ["old_role"])).length === 0, "core's lists matching the catalog pass");
check(has(rustProblems(clean, rust(["qa", "product_manager"], ["old_role"])), "ROLE_CATALOG_IDS must be exactly"), "core's list in another order is refused");
check(has(rustProblems(clean, rust(["product_manager", "qa", "old_role"], [])), "RETIRED_ROLE_CATALOG_IDS must be exactly"), "a retired ID in core's offered list is refused");
check(rustIds(`pub const ROLE_CATALOG_IDS: [&str; 3] = ["a", "b"];`, "ROLE_CATALOG_IDS") === null, "a list whose length doesn't match isn't read");

const runner = (rows) => `export const SPECIALISTS = [\n${rows.map(([id, label, description]) => `  { catalog_id: ${JSON.stringify(id)}, label: ${JSON.stringify(label)}, description: ${JSON.stringify(description)} },`).join("\n")}\n] as const;`;
check(runnerProblems(clean, runner([["qa", "Label qa", "Does qa."]])).length === 0, "Runner's specialists with the catalog's words pass");
check(has(runnerProblems(clean, runner([["qa", "QA", "Does qa."]])), "label and description exactly"), "a specialist with its own label is refused");
check(has(runnerProblems(clean, runner([["qa", "Label qa", "Tests things."]])), "label and description exactly"), "a specialist with its own description is refused");
check(has(runnerProblems(clean, runner([["pastry_chef", "Pastry chef", "Bakes."]])), "isn't in roles.yaml"), "a specialist the catalog doesn't have is refused");
check(has(runnerProblems(clean, runner([["old_role", "Label old_role", "Does old_role."]])), "is retired"), "a retired role can't be a specialist");
check(has(runnerProblems(clean, runner([["qa", "Label qa", "Does qa."], ["qa", "Label qa", "Does qa."]])), "listed twice"), "a specialist listed twice is refused");
check(has(runnerProblems(clean, "export const SPECIALISTS = [\n  { catalog_id: \"qa\", label: LABEL, description: \"Does qa.\" },\n] as const;"), "as string literals"), "an entry that isn't plain literals is refused");
check(has(runnerProblems(clean, ""), "no SPECIALISTS list"), "a file with no list is refused");
check(runnerProblems(clean, runner([["product_manager", "Label product_manager", "Does product_manager."], ["qa", "Label qa", "Does qa."]])).length === 0, "Runner's specialists in the catalog's order pass");
check(has(runnerProblems(clean, runner([["qa", "Label qa", "Does qa."], ["product_manager", "Label product_manager", "Does product_manager."]])), "in roles.yaml's order"), "Runner's specialists in another order are refused");

const copy = webCopy(clean);
check(copy.includes(`{ catalog_id: "old_role", label: "Label old_role", description: "Does old_role.", default_preset: "member", default_deliverable: null, retired: true },`), "the web copy carries every role, retired ones marked");
check(webCopy({ roles: [role("qa", { default_deliverable: { types: ["test_report"], text: "A `report`." } })] }).includes('default_deliverable: { types: ["test_report"], text: "A `report`." }, retired: false },'), "the web copy carries a role's default deliverable");
check(copy.includes("] as const;"), "the web copy is a const list");

if (failed) { console.error(`${failed} role catalog checks failed`); process.exit(1); }
console.log("role catalog checks passed");
