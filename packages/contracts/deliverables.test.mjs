// The Deliverables check, on mutated copies of the real contract: each rule in deliverables.mjs finds what it must, so "no
// problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { DELIVERABLE_TYPES, deliverableProblems } from "./deliverables.mjs";
import { operationsOf } from "./paid-tasks.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("openapi.yaml", import.meta.url), "utf8");
const classesText = readFileSync(new URL("capabilities.yaml", import.meta.url), "utf8");
const fresh = () => ({ api: parse(text), classes: parse(classesText) });
const op = (api, id) => operationsOf(api).get(id).op;
const schema = (api, name) => api.components.schemas[name];
const finds = (prefix, mutate) => {
  const input = fresh();
  mutate(input);
  return deliverableProblems(input.api, input.classes).some((p) => p.startsWith(prefix));
};
const SETTINGS = "/v1/workspaces/{ws}/deliverables/settings";

{
  const { api, classes } = fresh();
  const problems = deliverableProblems(api, classes);
  check(problems.length === 0, `the contract as it is passes${problems.length ? `: ${problems.join("; ")}` : ""}`);
}

// The settings routes.
check(finds("setDeliverableSettings: the Deliverables operation is missing", ({ api }) => { delete api.paths[SETTINGS].put; }), "a missing operation is found");
check(finds("getDeliverableSettings: must be GET", ({ api }) => { api.paths["/v1/workspaces/{ws}/deliverable-settings"] = api.paths[SETTINGS]; delete api.paths[SETTINGS]; }), "a moved operation is found");
check(finds("getDeliverableSettings: its summary must say slice V3 built it", ({ api }) => { op(api, "getDeliverableSettings").summary = op(api, "getDeliverableSettings").summary.replace("**Built (deliverables, slice V3).** ", ""); }), "a summary that doesn't say it's built is found");
check(finds("setDeliverableSettings: its summary must say slice V3 built it", ({ api }) => { op(api, "setDeliverableSettings").summary = `**Not built (deliverables, slice V3).** ${op(api, "setDeliverableSettings").summary}`; }), "a built summary that still says it isn't built is found");
// The list is core's: nine codes, in core's order.
check(DELIVERABLE_TYPES.join() === "pull_request,mockup,decision,document,task_plan,code_review,test_report,note,other", "the fixed list is read from crates/core");
check(finds("setDeliverableSettings: must be person_only", ({ classes }) => { classes.person_only = classes.person_only.filter((x) => x !== "setDeliverableSettings"); }), "the write left out of person_only is found");
check(finds("getDeliverableSettings: must be person_only", ({ classes }) => { classes.person_only = classes.person_only.filter((x) => x !== "getDeliverableSettings"); }), "the read left out of person_only is found");
check(finds("setDeliverableSettings: can't be a capability", ({ classes }) => { classes.capabilities.set_deliverable_settings = { kind: "command", operation: "setDeliverableSettings" }; }), "the switch as a capability is found");
check(finds("x: the Deliverables switch can't be a capability", ({ classes }) => { classes.capabilities.x = { kind: "query", operation: "getDeliverableSettings" }; }), "a capability reaching the switch's path is found");
check(finds("setDeliverableSettings: its summary must say an agent credential gets", ({ api }) => { op(api, "setDeliverableSettings").summary = op(api, "setDeliverableSettings").summary.replaceAll("`person_only` (403)", "`not_allowed`"); }), "a summary that doesn't refuse agents is found");
check(finds("setDeliverableSettings: a command lacks an idempotency key", ({ api }) => { op(api, "setDeliverableSettings").parameters = []; }), "a command without a key is found");
check(finds("setDeliverableSettings: its summary must say `deliverables.settings_changed`, IDs only", ({ api }) => { op(api, "setDeliverableSettings").summary = op(api, "setDeliverableSettings").summary.replace("IDs only", "with the text"); }), "an event that isn't IDs only is found");
check(finds("setDeliverableSettings: its summary must say never touches an existing task", ({ api }) => { op(api, "setDeliverableSettings").summary = op(api, "setDeliverableSettings").summary.replace("never touches an existing task", "backfills every task"); }), "a switch that touches existing tasks is found");
check(finds("SetDeliverableSettings: takes exactly", ({ api }) => { schema(api, "SetDeliverableSettings").properties.default_types = { type: "array" }; }), "an extra field in the switch's body is found");
check(finds("DeliverableSettings: isn't closed", ({ api }) => { delete schema(api, "DeliverableSettings").additionalProperties; }), "an open settings schema is found");

// No new capability for the task tools.
check(finds("create_task: must stay createTask's capability", ({ classes }) => { classes.capabilities.create_task.operation = "setDeliverableSettings"; }), "a task tool moved to another operation is found");
check(finds("update_task: must stay updateTask's capability", ({ classes }) => { delete classes.capabilities.update_task; }), "a task tool removed is found");

// The fixed list and its fields.
check(finds("DeliverableType: must be exactly", ({ api }) => { schema(api, "DeliverableType").enum.push("merge"); }), "a tenth code is found");
check(finds("DeliverableType: must be exactly", ({ api }) => { schema(api, "DeliverableType").enum.reverse(); }), "the list out of order is found");
check(finds("DeliverableType: must say a code grants nothing", ({ api }) => { schema(api, "DeliverableType").description = "A code."; }), "a code that may grant is found");
for (const name of ["Task", "CreateTask", "UpdateTask"]) {
  check(finds(`${name}.deliverable_types: must be at most 4`, ({ api }) => { schema(api, name).properties.deliverable_types.maxItems = 9; }), `${name} with too many codes is found`);
  check(finds(`${name}.deliverable_types: must be at most 4`, ({ api }) => { delete schema(api, name).properties.deliverable_types.uniqueItems; }), `${name} with a repeated code is found`);
  check(finds(`${name}.deliverable_types: must be at most 4`, ({ api }) => { schema(api, name).properties.deliverable_types.items = { type: "string" }; }), `${name} with free-text codes is found`);
  check(finds(`${name}.deliverable_text: must be a string`, ({ api }) => { delete schema(api, name).properties.deliverable_text; }), `${name} without the text is found`);
}
check(finds("CreateTask: a deliverable is never required by the schema", ({ api }) => { schema(api, "CreateTask").required.push("deliverable_types"); }), "a deliverable the schema requires is found");
check(finds("UpdateTask: isn't closed", ({ api }) => { delete schema(api, "UpdateTask").additionalProperties; }), "an open update body is found");

// The rules, the no-code line and the material change.
for (const rule of ["deliverable_required", "deliverable_type_unknown", "deliverable_text_required"]) {
  check(finds(`createTask: its description must name \`${rule}\``, ({ api }) => { op(api, "createTask").description = op(api, "createTask").description.replaceAll(`\`${rule}\``, "x"); }), `createTask without ${rule} is found`);
  check(finds(`Error.details: must name the rule \`${rule}\``, ({ api }) => { const d = schema(api, "Error").properties.error.properties.details; d.description = d.description.replaceAll(`\`${rule}\``, "x"); }), `Error.details without ${rule} is found`);
}
check(finds("createTask: its description must say a deliverable never sets or blocks `no_code`", ({ api }) => { op(api, "createTask").description = op(api, "createTask").description.replace("never sets or blocks `no_code`", "sets `no_code`"); }), "a deliverable that sets no_code is found");
check(finds("updateTask: its summary must say a changed deliverable is a material change", ({ api }) => { op(api, "updateTask").summary = op(api, "updateTask").summary.replace("material change", "minor edit"); }), "a change that isn't material is found");

if (failed) { console.error(`${failed} deliverables check(s) failed`); process.exit(1); }
console.log("DELIVERABLES-CONTRACT-OK");
