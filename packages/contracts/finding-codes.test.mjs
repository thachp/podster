// Shows finding-codes.mjs finds what it must, and that the repository passes it.
import { fileURLToPath } from "node:url";
import { findingCodeProblems, scanFindingCodes } from "./finding-codes.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };
const scan = (sources, core = []) => scanFindingCodes(sources, core);

check(scan({ "reconcile.rs": 'record(sql, "a_code", "s", None, now)' }).codes.has("a_code"), "a string code at a write is found");
check(scan({ "reconcile.rs": "counts.finding(sql, NAMED, key, now)" }, ['pub const NAMED: &str = "named_code";']).codes.has("named_code"), "a constant is resolved from core");
check(scan({ "reconcile.rs": "record(\n    sql,\n    podster_core::x::NAMED,\n    s," }, ['pub const NAMED: &str = "path_code";']).codes.has("path_code"), "a path to a constant, over lines, is resolved");
check(scan({ "x.rs": 'crate::reconcile::FINDING_PATH; json!({ "code": "sent_code", "subject": s })' }).codes.has("sent_code"), "a finding sent to the record is found");
check(!scan({ "x.rs": 'json!({ "code": "not_a_finding", "subject": s })' }).codes.has("not_a_finding"), "an object in a file that sends no finding is left alone");
check(scan({ "reconcile.rs": "record(sql, mystery, s, None, now)" }).problems.length === 1, "an unknown variable is a problem");
check(scan({ "reconcile.rs": "record(sql, MISSING, s, None, now)" }).problems.length === 1, "an unresolved constant is a problem");
check(scan({ "reconcile.rs": "record(sql, told, s, None, now)" }).codes.has("script_keeps_failing"), "a forwarded variable adds its codes");
const problems = findingCodeProblems(fileURLToPath(new URL("../..", import.meta.url)));
check(problems.length === 0, `every finding code in the repository is in core's CODES${problems.length ? `: ${problems.join("; ")}` : ""}`);
if (failed) process.exit(1);
console.log("finding-codes: all checks passed");
