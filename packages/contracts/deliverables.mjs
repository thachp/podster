// Deliverables (issue 977, docs/spec/DELIVERABLES.md; the contract since slice V1 of section 12, accepted under the
// architect's ruling 81, and built by slice V3).
//
// - The fixed list of codes is exactly section 3's, in its order, and exactly `crates/core`'s `DeliverableType`, read from
//   its source as core-sets.mjs reads core's other closed sets.
// - A task read, `createTask` and `updateTask` carry `deliverable_types` (the list, at most 4, each once) and
//   `deliverable_text`. `createTask`, `updateTask`, `getTask` and `listTasks` keep their capabilities and gain fields only:
//   no new capability (section 9.2).
// - The room's switch is a person's, read and written: both settings operations are person_only, no capability by any name
//   reaches their path, and each says slice V3 built it.
// - The three new `invalid_argument` rules are named where `Error` lists the rules, and on `createTask`.
// - A code grants nothing, and the contract says so.
// deliverables.test.mjs shows each rule finds what it must.
import { readFileSync } from "node:fs";
import { enumNames } from "./core-sets.mjs";
import { operationsOf } from "./paid-tasks.mjs";

export const DELIVERABLES = {
  getDeliverableSettings: ["get", "/v1/workspaces/{ws}/deliverables/settings", "V3"],
  setDeliverableSettings: ["put", "/v1/workspaces/{ws}/deliverables/settings", "V3"],
};
/** The operations a merged slice built. Each summary says so, and no longer that it answers `not_found` until then. */
const BUILT = Object.keys(DELIVERABLES);
/** DELIVERABLES.md section 3: the codes, in the list's order, as `crates/core` names them. Never changed or reused. */
export const DELIVERABLE_TYPES = enumNames(readFileSync(new URL("../../crates/core/src/deliverables.rs", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, ""), "DeliverableType", "name");
export const RULES = ["deliverable_required", "deliverable_type_unknown", "deliverable_text_required"];
/** The task schemas that carry the two fields, and the operations whose capabilities stay as they are. */
const CARRIERS = ["Task", "CreateTask", "UpdateTask"];
const TASK_OPERATIONS = { create_task: "createTask", update_task: "updateTask", get_task: "getTask", list_tasks: "listTasks" };
const CLOSED = ["DeliverableSettings", "SetDeliverableSettings", "UpdateTask"];
const REF = "#/components/schemas/DeliverableType";

/** Problems with the Deliverables contract. `classes` is capabilities.yaml parsed. */
export function deliverableProblems(api, classes) {
  const problems = [];
  const operations = operationsOf(api);
  const { capabilities = {}, person_only: personOnly = [] } = classes;
  const schemas = api.components?.schemas ?? {};
  for (const [id, [method, path, slice]] of Object.entries(DELIVERABLES)) {
    const found = operations.get(id);
    if (!found) { problems.push(`${id}: the Deliverables operation is missing`); continue; }
    if (found.method !== method || found.path !== path) problems.push(`${id}: must be ${method.toUpperCase()} ${path}`);
    const summary = found.op.summary ?? "";
    const built = BUILT.includes(id);
    if (built ? !summary.includes(`**Built (deliverables, slice ${slice}).**`) || summary.includes("Not built") : !summary.includes(`**Not built (deliverables, slice ${slice}).**`) || !summary.includes("`not_found` (404), as a route that doesn't exist")) problems.push(`${id}: its summary must say ${built ? `slice ${slice} built it` : `slice ${slice} builds it, and that it answers \`not_found\` until then`}`);
    if (!personOnly.includes(id)) problems.push(`${id}: must be person_only`);
    if (Object.values(capabilities).some((cap) => cap.operation === id)) problems.push(`${id}: can't be a capability`);
    if (!summary.includes("an agent credential") || !summary.includes("`person_only` (403)")) problems.push(`${id}: its summary must say an agent credential gets \`person_only\``);
    const hasKey = (found.op.parameters ?? []).some((p) => p.$ref?.endsWith("/idempotencyKey"));
    if ((method !== "get") !== hasKey) problems.push(`${id}: ${hasKey ? "a query takes" : "a command lacks"} an idempotency key`);
  }
  // No capability, by any name, reaches the switch: a room setting is a person's (section 5).
  for (const [name, cap] of Object.entries(capabilities)) if (operations.get(cap.operation)?.path.includes("/deliverables/")) problems.push(`${name}: the Deliverables switch can't be a capability`);
  // No new capability: the task tools keep their operations.
  for (const [name, id] of Object.entries(TASK_OPERATIONS)) if (capabilities[name]?.operation !== id) problems.push(`${name}: must stay ${id}'s capability`);
  const set = operations.get("setDeliverableSettings")?.op ?? {};
  for (const words of ["`deliverables.settings_changed`, IDs only", "`deliverable_required`", "never touches an existing task", "`ManageRoom`"]) if (!(set.summary ?? "").includes(words)) problems.push(`setDeliverableSettings: its summary must say ${words}`);
  if (set.requestBody?.content?.["application/json"]?.schema?.$ref !== "#/components/schemas/SetDeliverableSettings") problems.push("setDeliverableSettings: its body must be SetDeliverableSettings");
  if (Object.keys(schemas.SetDeliverableSettings?.properties ?? {}).sort().join() !== "enabled,policy_version") problems.push("SetDeliverableSettings: takes exactly policy_version and enabled");
  // The fixed list, and the fields that carry it.
  const type = schemas.DeliverableType;
  if (type?.type !== "string" || (type?.enum ?? []).join() !== DELIVERABLE_TYPES.join()) problems.push(`DeliverableType: must be exactly ${DELIVERABLE_TYPES.join()}, in that order`);
  if (!/grants no /.test(type?.description ?? "")) problems.push("DeliverableType: must say a code grants nothing");
  for (const name of CARRIERS) {
    const fields = schemas[name]?.properties ?? {};
    const types = fields.deliverable_types;
    if (types?.type !== "array" || types?.items?.$ref !== REF || types?.maxItems !== 4 || types?.uniqueItems !== true) problems.push(`${name}.deliverable_types: must be at most 4 distinct DeliverableType codes`);
    if (![fields.deliverable_text?.type].flat().includes("string")) problems.push(`${name}.deliverable_text: must be a string`);
    if ((schemas[name]?.required ?? []).some((f) => f.startsWith("deliverable_"))) problems.push(`${name}: a deliverable is never required by the schema; the room's switch decides`);
  }
  const create = operations.get("createTask")?.op ?? {};
  for (const rule of RULES) if (!(create.description ?? "").includes(`\`${rule}\``)) problems.push(`createTask: its description must name \`${rule}\``);
  if (!(create.description ?? "").includes("never sets or blocks `no_code`")) problems.push("createTask: its description must say a deliverable never sets or blocks `no_code`");
  if (!(operations.get("updateTask")?.op?.summary ?? "").includes("material change")) problems.push("updateTask: its summary must say a changed deliverable is a material change");
  const details = schemas.Error?.properties?.error?.properties?.details?.description ?? "";
  for (const rule of RULES) if (!details.includes(`\`${rule}\``)) problems.push(`Error.details: must name the rule \`${rule}\``);
  for (const schema of CLOSED) if (schemas[schema]?.additionalProperties !== false) problems.push(`${schema}: isn't closed`);
  return problems;
}
