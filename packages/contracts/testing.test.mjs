// The Testing check, on mutated copies of the real contract: each rule in testing.mjs finds what it must, so "no problems"
// in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { operationsOf } from "./paid-tasks.mjs";
import { testingProblems } from "./testing.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("openapi.yaml", import.meta.url), "utf8");
const classesText = readFileSync(new URL("capabilities.yaml", import.meta.url), "utf8");
const fresh = () => ({ api: parse(text), classes: parse(classesText) });
const op = (api, id) => operationsOf(api).get(id).op;
const finds = (prefix, mutate) => {
  const input = fresh();
  mutate(input);
  return testingProblems(input.api, input.classes).some((p) => p.startsWith(prefix));
};

{
  const { api, classes } = fresh();
  check(testingProblems(api, classes).length === 0, "the contract as it is passes");
}

check(finds("submitTestReport: the Testing operation is missing", ({ api }) => { delete api.paths["/v1/workspaces/{ws}/tasks/{t}/test-reports"].post; }), "a missing operation is found");
check(finds("getTestReport: must be GET", ({ api }) => { const p = api.paths["/v1/workspaces/{ws}/tasks/{t}/test-reports/{report}"]; api.paths["/v1/workspaces/{ws}/test-reports/{report}"] = p; delete api.paths["/v1/workspaces/{ws}/tasks/{t}/test-reports/{report}"]; }), "a moved operation is found");
check(finds("eraseTestReport: its summary must say slice T4 built it", ({ api }) => { op(api, "eraseTestReport").summary = op(api, "eraseTestReport").summary.replace("**Built (testing, slice T4).** ", ""); }), "a summary that doesn't say it's built is found");
check(finds("getTestReport: its summary must say slice T4 built it", ({ api }) => { op(api, "getTestReport").summary += " Not built yet."; }), "a built summary that still says not built is found");

// Since T4, five are agents' under section 9.3's names; the rest stay people's.
check(finds("submitTestReport: once built it is exactly the capability `submit_test_report`", ({ classes }) => { delete classes.capabilities.submit_test_report; }), "a built agent operation without its capability is found");
check(finds("getTestReport: once built it is `get_test_report`, not person_only", ({ classes }) => { classes.person_only.push("getTestReport"); }), "a built agent operation still person_only is found");
check(finds("eraseTestReport: must be person_only", ({ classes }) => { classes.person_only = classes.person_only.filter((x) => x !== "eraseTestReport"); }), "erasure left out of person_only is found");
check(finds("eraseTestReport: can't be a capability", ({ classes }) => { classes.capabilities.erase_test_report = { kind: "command", operation: "eraseTestReport" }; }), "erasure as a capability is found");
check(finds("setTestingSettings: can't be a capability", ({ classes }) => { classes.capabilities.toggle = { kind: "command", operation: "setTestingSettings" }; }), "the switch as a capability is found");
check(finds("x: the Testing switch can't be a capability", ({ classes }) => { classes.capabilities.x = { kind: "query", operation: "getTestingSettings" }; }), "a capability reaching the switch's path is found");
check(finds("submit_test_report: must be submitTestReport's capability", ({ classes }) => { classes.capabilities.submit_test_report = { kind: "query", operation: "getMe" }; }), "a section 9.3 name on another operation is found");
check(finds("listTestReports: its summary must say an agent credential gets", ({ api }) => { op(api, "listTestReports").summary = op(api, "listTestReports").summary.replaceAll("`person_only` (403)", "`not_allowed`"); }), "a summary that doesn't refuse agents is found");

// Keys and the switch's refusal.
check(finds("setTaskTesters: a command lacks an idempotency key", ({ api }) => { op(api, "setTaskTesters").parameters = []; }), "a command without a key is found");
check(finds("eraseTestReport: its summary must not say it answers 409 `testing_off`", ({ api }) => { op(api, "eraseTestReport").summary += " While off it answers 409 `testing_off`."; }), "erasure refused while off is found");
check(finds("linkTestReportTask: its summary must say it answers 409 `testing_off`", ({ api }) => { op(api, "linkTestReportTask").summary = op(api, "linkTestReportTask").summary.replace("409 `testing_off`", "`testing_off`"); }), "a write that keeps working while off is found");

// The report's body.
check(finds("SubmitTestReport: takes exactly", ({ api }) => { api.components.schemas.SubmitTestReport.properties.reporter_id = { type: "string" }; }), "a reporter field in the body is found");
check(finds("SubmitTestReport: takes exactly", ({ api }) => { api.components.schemas.SubmitTestReport.properties.criteria = { type: "string" }; }), "criteria text in the body is found");
check(finds("TestReportTarget: takes exactly", ({ api }) => { api.components.schemas.TestReportTarget.properties.version = { type: "string" }; }), "a free-text version is found");
check(finds("TestReportTarget.kind:", ({ api }) => { api.components.schemas.TestReportTarget.properties.kind.enum.push("latest"); }), "a fifth target kind is found");
check(finds("SubmitTestReport.overall:", ({ api }) => { api.components.schemas.SubmitTestReport.properties.overall.enum.push("approved"); }), "an overall that reads as approval is found");
check(finds("TestReportItemResult.result:", ({ api }) => { api.components.schemas.TestReportItemResult.properties.result.enum = ["passed", "failed"]; }), "a changed item result set is found");
for (const code of ["version_unknown", "version_not_viewable", "report_inconsistent", "report_limit", "testing_off"]) {
  check(finds(`submitTestReport: its summary must name \`${code}\``, ({ api }) => { op(api, "submitTestReport").summary = op(api, "submitTestReport").summary.replaceAll(`\`${code}\``, "x"); }), `submitTestReport without ${code} is found`);
}
check(finds("submitTestReport: its summary must say a report moves no task state", ({ api }) => { op(api, "submitTestReport").summary = op(api, "submitTestReport").summary.replace("it moves no task state", "it may approve"); }), "a report that moves state is found");
check(finds("TestReport: must always carry external", ({ api }) => { api.components.schemas.TestReport.required = api.components.schemas.TestReport.required.filter((x) => x !== "external"); }), "a report without `external` is found");
check(finds("TestReport: must always carry by_assignee", ({ api }) => { api.components.schemas.TestReport.required = api.components.schemas.TestReport.required.filter((x) => x !== "by_assignee"); }), "a report without `by_assignee` is found");
check(finds("TestReport: isn't closed", ({ api }) => { delete api.components.schemas.TestReport.additionalProperties; }), "an open report schema is found");
check(finds("TaskTestingSummary: must say it gates nothing", ({ api }) => { api.components.schemas.TaskTestingSummary.description = "The status."; }), "a summary that may gate is found");

if (failed) { console.error(`${failed} testing check(s) failed`); process.exit(1); }
console.log("TESTING-CONTRACT-OK");
