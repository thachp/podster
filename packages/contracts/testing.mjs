// Testing (issue 976, docs/spec/TESTING.md; slice T1 of section 10, accepted under the architect's ruling 71): the
// contract only, every route of section 9.2 at once, each built later by the slice its summary names.
//
// - Each operation says it isn't built and answers `not_found` until it is. Until slice T4 builds one, it is a person's,
//   so no agent sees a tool before its route exists; T4 makes five of them capabilities under section 9.3's names, and
//   each name must then be exactly that operation's. The switch, the room's Testing page and erasure stay people's.
// - A report names its reporter only through the assertion: the body is an allow-list with no reporter, organization or
//   "tested by" field, and no free-text version: its target is one of four kinds the room already knows.
// - The criteria are copied by the room, never sent: the body has no criteria text.
// - What a reader gets carries `from`, `external` and `by_assignee`, and the summary a task carries gates nothing.
// - The new reasons are named in summaries only: each joins `Error.code` with the PR that first answers it, which
//   check.mjs's scan enforces.
// testing.test.mjs shows each rule finds what it must.
import { operationsOf } from "./paid-tasks.mjs";

export const TESTING = {
  getTestingSettings: ["get", "/v1/workspaces/{ws}/testing/settings", "T4"],
  setTestingSettings: ["put", "/v1/workspaces/{ws}/testing/settings", "T4"],
  listTestReports: ["get", "/v1/workspaces/{ws}/test-reports", "T4"],
  setTaskTesters: ["put", "/v1/workspaces/{ws}/tasks/{t}/testers", "T4"],
  listTaskTestReports: ["get", "/v1/workspaces/{ws}/tasks/{t}/test-reports", "T4"],
  submitTestReport: ["post", "/v1/workspaces/{ws}/tasks/{t}/test-reports", "T4"],
  getTestReport: ["get", "/v1/workspaces/{ws}/tasks/{t}/test-reports/{report}", "T4"],
  linkTestReportTask: ["post", "/v1/workspaces/{ws}/tasks/{t}/test-reports/{report}/tasks", "T4"],
  eraseTestReport: ["post", "/v1/workspaces/{ws}/tasks/{t}/test-reports/{report}/erase", "T4"],
};
/** The operations a merged slice built. Each summary says so, and no longer that it answers `not_found` until then. */
const BUILT = [];
/** Section 9.3: the capability each becomes once built. Every other Testing operation is a person's for good. */
export const AGENT_NAMES = {
  setTaskTesters: "set_task_testers",
  submitTestReport: "submit_test_report",
  listTaskTestReports: "list_test_reports",
  getTestReport: "get_test_report",
  linkTestReportTask: "link_test_report_task",
};
const SUBMIT_FIELDS = "asset_ids,links,method,notes,overall,results,run_link,target,task_version,tool_label";
const TARGET_FIELDS = "commit_sha,kind,release_id,submission_no";
const SUBMIT_CODES = ["`testing_off`", "`version_conflict`", "`version_unknown`", "`version_not_viewable`", "`report_inconsistent`", "`report_limit`", "`invalid_argument`"];
const OFF_CODES = ["setTestingSettings", "setTaskTesters", "submitTestReport", "linkTestReportTask"];
const CLOSED = ["TestingSettings", "SetTestingSettings", "SetTaskTesters", "TestReportTarget", "TestReportItemResult", "SubmitTestReport", "LinkTestReportTask", "TestReport", "TestReportList", "TestReportPage", "TaskTestingSummary"];

/** Problems with the Testing contract. `classes` is capabilities.yaml parsed. */
export function testingProblems(api, classes) {
  const problems = [];
  const operations = operationsOf(api);
  const { capabilities = {}, person_only: personOnly = [] } = classes;
  const schemas = api.components?.schemas ?? {};
  for (const [id, [method, path, slice]] of Object.entries(TESTING)) {
    const found = operations.get(id);
    if (!found) { problems.push(`${id}: the Testing operation is missing`); continue; }
    if (found.method !== method || found.path !== path) problems.push(`${id}: must be ${method.toUpperCase()} ${path}`);
    const summary = found.op.summary ?? "";
    const built = BUILT.includes(id);
    if (built ? !summary.includes(`**Built (testing, slice ${slice}).**`) || summary.includes("Not built") : !summary.includes(`**Not built (testing, slice ${slice}).**`) || !summary.includes("`not_found` (404), as a route that doesn't exist")) problems.push(`${id}: its summary must say ${built ? `slice ${slice} built it` : `slice ${slice} builds it, and that it answers \`not_found\` until then`}`);
    const name = AGENT_NAMES[id];
    const asCapability = Object.entries(capabilities).filter(([, cap]) => cap.operation === id).map(([n]) => n);
    if (name && built) {
      if (asCapability.join() !== name) problems.push(`${id}: once built it is exactly the capability \`${name}\``);
      if (personOnly.includes(id)) problems.push(`${id}: once built it is \`${name}\`, not person_only`);
    } else {
      if (!personOnly.includes(id)) problems.push(`${id}: must be person_only${name ? " until slice T4 builds it" : ""}`);
      if (asCapability.length) problems.push(`${id}: can't be a capability${name ? " before slice T4 builds it" : ""}`);
      if (!summary.includes("an agent credential") || !summary.includes("`person_only` (403)")) problems.push(`${id}: its summary must say an agent credential gets \`person_only\``);
    }
    const hasKey = (found.op.parameters ?? []).some((p) => p.$ref?.endsWith("/idempotencyKey"));
    if ((method !== "get") !== hasKey) problems.push(`${id}: ${hasKey ? "a query takes" : "a command lacks"} an idempotency key`);
    if (OFF_CODES.includes(id) !== summary.includes("409 `testing_off`")) problems.push(`${id}: its summary must ${OFF_CODES.includes(id) ? "" : "not "}say it answers 409 \`testing_off\` while Testing is off`);
  }
  // No capability, by any name, reaches the switch: a room setting is a person's (section 2).
  for (const [name, cap] of Object.entries(capabilities)) if (operations.get(cap.operation)?.path.includes("/testing/settings")) problems.push(`${name}: the Testing switch can't be a capability`);
  for (const [id, name] of Object.entries(AGENT_NAMES)) if (capabilities[name] && capabilities[name].operation !== id) problems.push(`${name}: must be ${id}'s capability`);
  // The report's body: the reporter is the assertion's, the criteria are the room's copy, the version one the room knows.
  const submit = operations.get("submitTestReport")?.op ?? {};
  for (const code of SUBMIT_CODES) if (!(submit.summary ?? "").includes(code)) problems.push(`submitTestReport: its summary must name ${code}`);
  if (!(submit.summary ?? "").includes("it moves no task state")) problems.push("submitTestReport: its summary must say a report moves no task state");
  if (!(submit.summary ?? "").includes("the client never sends criteria text")) problems.push("submitTestReport: its summary must say the room copies the criteria");
  if (submit.requestBody?.content?.["application/json"]?.schema?.$ref !== "#/components/schemas/SubmitTestReport") problems.push("submitTestReport: its body must be SubmitTestReport");
  if (Object.keys(schemas.SubmitTestReport?.properties ?? {}).sort().join() !== SUBMIT_FIELDS) problems.push(`SubmitTestReport: takes exactly ${SUBMIT_FIELDS}`);
  if (Object.keys(schemas.TestReportTarget?.properties ?? {}).sort().join() !== TARGET_FIELDS) problems.push(`TestReportTarget: takes exactly ${TARGET_FIELDS}, never a free-text version`);
  if ((schemas.TestReportTarget?.properties?.kind?.enum ?? []).join() !== "preview,release,commit,submission") problems.push("TestReportTarget.kind: must be exactly preview, release, commit and submission");
  if ((schemas.SubmitTestReport?.properties?.overall?.enum ?? []).join() !== "pass,fail,blocked") problems.push("SubmitTestReport.overall: must be exactly pass, fail and blocked");
  if ((schemas.TestReportItemResult?.properties?.result?.enum ?? []).join() !== "passed,failed,not_tested") problems.push("TestReportItemResult.result: must be exactly passed, failed and not_tested");
  for (const field of ["from", "external", "by_assignee", "reporter_id"]) if (!schemas.TestReport?.required?.includes(field)) problems.push(`TestReport: must always carry ${field}`);
  for (const schema of CLOSED) if (schemas[schema]?.additionalProperties !== false) problems.push(`${schema}: isn't closed`);
  if (!/gates nothing/.test(schemas.TaskTestingSummary?.description ?? "")) problems.push("TaskTestingSummary: must say it gates nothing");
  return problems;
}
