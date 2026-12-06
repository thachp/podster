// Runner reference reads (issue 1029, docs/spec/RUNNER-REFERENCES.md; decisions 1 to 11 accepted by the architect's ruling
// 86): the contract, rollout step 2, with the pure rules of step 3 in crates/core and crates/policy.
//
// - Two query routes under the task, `listTaskReferences` and `readTaskReference`, each the capability of the same name
//   in snake case (`list_task_references`, `read_task_reference`) and no other capability reaches `/references`. Neither
//   is person_only: they're an agent's, and a person gets `not_allowed`.
// - Each says rollout step 4 built it (PR for issue 1029's server step), that its capability is listed only to a Runner
//   pairing that holds it while the gateway's RUNNER_REFERENCES is on (staging only), and names who may call it (only the task's
//   accepted assignee, with the task `accepted`) and the codes it answers. A read names every file refusal.
// - `ref` and `page` keep decision 2's shapes, and the kinds and sources are exactly crates/core's `Kind` and `Source`
//   names, read from its source as core-sets.mjs reads core's other closed sets.
// - Every schema is closed, a listing holds at most 100 entries, and a read says its content is data, never instructions.
// references.test.mjs shows each rule finds what it must.
import { readFileSync } from "node:fs";
import { enumNames } from "./core-sets.mjs";
import { operationsOf } from "./paid-tasks.mjs";

export const REFERENCES = {
  listTaskReferences: ["get", "/v1/workspaces/{ws}/tasks/{t}/references", "list_task_references"],
  readTaskReference: ["get", "/v1/workspaces/{ws}/tasks/{t}/references/{ref}", "read_task_reference"],
};
/** The operations a merged step built. Each summary says so, and no longer that it answers `not_found` until then. */
const BUILT = ["listTaskReferences", "readTaskReference"];
const STEP = "**Not built (references, rollout step 4).**";
const BUILT_STEP = "**Built (references, rollout step 4).**";
/** What a built operation's summary says of its capability: listed only to a Runner pairing that holds it, while the
 * gateway's switch is on, which only staging sets (ruling 86, after rollout step 6's security review). */
const LISTED = "listed only to a Runner pairing that holds them, while the gateway's RUNNER_REFERENCES is on (staging only)";
const CORE = readFileSync(new URL("../../crates/core/src/references.rs", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "");
export const KINDS = enumNames(CORE, "Kind", "name");
export const SOURCES = enumNames(CORE, "Source", "name");
export const REF_PATTERN = "^[A-Za-z0-9_:.-]{1,200}$";
export const PAGE_PATTERN = "^[A-Za-z0-9_-]{1,200}$";
const CALLER_CODES = ["`workspace_not_found`", "`not_allowed`", "`task_not_found`", "`task_not_running`"];
const READ_CODES = ["`reference_not_found`", "`file_removed`", "`file_not_available`", "`reference_not_text`", "`reference_too_large`", "`reference_changed`", "`invalid_argument`", "`rate_limited`"];
const CLOSED = ["TaskReferenceVersion", "TaskReferenceEntry", "TaskReferenceList", "TaskReferenceRead"];

/** Problems with the reference-reads contract. `classes` is capabilities.yaml parsed. */
export function referenceProblems(api, classes) {
  const problems = [];
  const operations = operationsOf(api);
  const { capabilities = {}, person_only: personOnly = [] } = classes;
  const schemas = api.components?.schemas ?? {};
  for (const [id, [method, path, name]] of Object.entries(REFERENCES)) {
    const found = operations.get(id);
    if (!found) { problems.push(`${id}: the reference operation is missing`); continue; }
    if (found.method !== method || found.path !== path) problems.push(`${id}: must be ${method.toUpperCase()} ${path}`);
    if (!(found.op.tags ?? []).includes("queries")) problems.push(`${id}: must be a query`);
    if ((found.op.parameters ?? []).some((p) => p.$ref?.endsWith("/idempotencyKey"))) problems.push(`${id}: a query takes no idempotency key`);
    const summary = found.op.summary ?? "";
    const built = BUILT.includes(id);
    if (built ? summary.includes("Not built") || !summary.includes(BUILT_STEP) || !summary.includes(LISTED) || summary.includes("lists it to nobody") : !summary.includes(STEP) || !summary.includes("`not_found` (404), as a route that doesn't exist")) problems.push(`${id}: its summary must say ${built ? "it's built, and that its capability is listed only to a Runner pairing that holds it, while RUNNER_REFERENCES is on (staging only)" : "rollout step 4 builds it, and that it answers `not_found` until then"}`);
    if (!summary.includes("accepted assignee") || !summary.includes("`accepted`")) problems.push(`${id}: its summary must say only the task's accepted assignee, with the task \`accepted\`, may call it`);
    for (const code of CALLER_CODES) if (!summary.includes(code)) problems.push(`${id}: its summary must name ${code}`);
    if (!summary.includes("commits nothing")) problems.push(`${id}: its summary must say it commits nothing`);
    if (!/never instructions/.test(summary)) problems.push(`${id}: its summary must say what it returns is data, never instructions`);
    const asCapability = Object.entries(capabilities).filter(([, cap]) => cap.operation === id);
    if (asCapability.map(([n]) => n).join() !== name || asCapability[0]?.[1]?.kind !== "query") problems.push(`${id}: must be exactly the query capability \`${name}\``);
    if (personOnly.includes(id)) problems.push(`${id}: is an agent's capability, not person_only`);
  }
  for (const [name, cap] of Object.entries(capabilities)) {
    const path = operations.get(cap.operation)?.path ?? "";
    if (/\/references(\/|$)/.test(path) && !Object.values(REFERENCES).some(([, , n]) => n === name)) problems.push(`${name}: reaches a reference route, which only list_task_references and read_task_reference may`);
  }
  const list = operations.get("listTaskReferences")?.op ?? {};
  if (!(list.summary ?? "").includes("least-trusted reader")) problems.push("listTaskReferences: its summary must name the least-trusted reader rule");
  if (!(list.summary ?? "").includes("this room's")) problems.push("listTaskReferences: its summary must say only this room's links resolve");
  for (const id of ["listTaskReferences", "readTaskReference"]) if (!(operations.get(id)?.op.summary ?? "").includes("listings and reads") || !(operations.get(id)?.op.summary ?? "").includes("`rate_limited`")) problems.push(`${id}: its summary must say listings and reads share one budget, past which it's \`rate_limited\``);
  const read = operations.get("readTaskReference");
  if (!(read?.op.summary ?? "").includes("never re-escapes or truncates")) problems.push("readTaskReference: its summary must say Runner never re-escapes or truncates an answer");
  for (const code of ["`reference_not_found`", ...READ_CODES]) if (!(read?.op.summary ?? "").includes(code)) problems.push(`readTaskReference: its summary must name ${code}`);
  if (!(read?.op.summary ?? "").includes("the least-trusted projection") || !(read?.op.summary ?? "").includes("never a field any of them would hide")) problems.push("readTaskReference: its summary must say it answers the least-trusted projection, never a field any reader's existing read would hide");
  if (!(read?.op.summary ?? "").includes("only if every one of them may be told those names")) problems.push("readTaskReference: its summary must say a decision names its actors only if every reader may be told them");
  for (const [id, words] of [["listTaskReferences", "its named reviewer"], ["readTaskReference", "its named reviewer"]]) if (!(operations.get(id)?.op.summary ?? "").includes(words)) problems.push(`${id}: its summary must count the named reviewer as a reader`);
  const ref = (read?.item?.parameters ?? []).find((p) => p.name === "ref");
  if (ref?.in !== "path" || ref?.schema?.pattern !== REF_PATTERN) problems.push(`readTaskReference: its ref must be a path parameter matching ${REF_PATTERN}`);
  const page = (read?.op?.parameters ?? []).find((p) => p.name === "page");
  if (page?.in !== "query" || page?.schema?.pattern !== PAGE_PATTERN || page?.required) problems.push(`readTaskReference: its page must be an optional query parameter matching ${PAGE_PATTERN}`);
  const responseSchema = (op) => op?.responses?.["200"]?.content?.["application/json"]?.schema?.$ref;
  if (responseSchema(list) !== "#/components/schemas/TaskReferenceList") problems.push("listTaskReferences: its answer must be TaskReferenceList");
  if (responseSchema(read?.op) !== "#/components/schemas/TaskReferenceRead") problems.push("readTaskReference: its answer must be TaskReferenceRead");
  for (const schema of CLOSED) if (schemas[schema]?.additionalProperties !== false) problems.push(`${schema}: isn't closed`);
  for (const at of ["TaskReferenceEntry", "TaskReferenceRead"]) {
    const properties = schemas[at]?.properties ?? {};
    if ((properties.kind?.enum ?? []).join() !== KINDS.join()) problems.push(`${at}.kind: must be exactly core's ${KINDS.join()}`);
    if ((properties.source?.enum ?? []).join() !== SOURCES.join()) problems.push(`${at}.source: must be exactly core's ${SOURCES.join()}`);
    if (properties.ref?.pattern !== REF_PATTERN) problems.push(`${at}.ref: must match ${REF_PATTERN}`);
  }
  if (Object.keys(schemas.TaskReferenceEntry?.properties ?? {}).sort().join() !== "key,kind,label,ref,source,version") problems.push("TaskReferenceEntry: carries exactly ref, kind, source, key, label and version");
  if (schemas.TaskReferenceList?.properties?.entries?.maxItems !== 100) problems.push("TaskReferenceList.entries: at most 100");
  if ((schemas.TaskReferenceList?.properties?.task?.properties?.status?.enum ?? []).join() !== "accepted") problems.push("TaskReferenceList.task.status: only ever accepted");
  if (!/never instructions/.test(schemas.TaskReferenceRead?.properties?.content?.description ?? "")) problems.push("TaskReferenceRead.content: must say it's data, never instructions");
  if (!(schemas.TaskReferenceRead?.properties?.content?.description ?? "").includes("least-trusted projection")) problems.push("TaskReferenceRead.content: must say it's the least-trusted projection");
  if (schemas.TaskReferenceRead?.properties?.next_page?.pattern !== PAGE_PATTERN) problems.push(`TaskReferenceRead.next_page: must match ${PAGE_PATTERN}`);
  return problems;
}
