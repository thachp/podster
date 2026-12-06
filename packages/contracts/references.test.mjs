// The reference-reads check, on mutated copies of the real contract: each rule in references.mjs finds what it must, so
// "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { KINDS, referenceProblems, SOURCES } from "./references.mjs";
import { operationsOf } from "./paid-tasks.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("openapi.yaml", import.meta.url), "utf8");
const classesText = readFileSync(new URL("capabilities.yaml", import.meta.url), "utf8");
const fresh = () => ({ api: parse(text), classes: parse(classesText) });
const op = (api, id) => operationsOf(api).get(id).op;
const item = (api, id) => operationsOf(api).get(id).item;
const schema = (api, name) => api.components.schemas[name];
const finds = (prefix, mutate) => {
  const input = fresh();
  mutate(input);
  return referenceProblems(input.api, input.classes).some((p) => p.startsWith(prefix));
};
const LIST = "/v1/workspaces/{ws}/tasks/{t}/references";
const READ = "/v1/workspaces/{ws}/tasks/{t}/references/{ref}";

{
  const { api, classes } = fresh();
  const problems = referenceProblems(api, classes);
  check(problems.length === 0, `the contract as it is passes${problems.length ? `: ${problems.join("; ")}` : ""}`);
}

// The kinds and sources are core's.
check(KINDS.join() === "task,submission,thread,message,decision,file,design,brief", "the kinds are read from crates/core");
check(SOURCES.join() === "task,thread,brief,dependency,follow_up,decision_link,asset_link,design_ref,submission,text", "the sources are read from crates/core");

// The routes.
check(finds("readTaskReference: the reference operation is missing", ({ api }) => { delete api.paths[READ].get; }), "a missing operation is found");
check(finds("listTaskReferences: must be GET", ({ api }) => { api.paths["/v1/workspaces/{ws}/references"] = api.paths[LIST]; delete api.paths[LIST]; }), "a moved operation is found");
check(finds("listTaskReferences: must be a query", ({ api }) => { op(api, "listTaskReferences").tags = ["commands"]; }), "a route tagged as a command is found");
check(finds("readTaskReference: a query takes no idempotency key", ({ api }) => { op(api, "readTaskReference").parameters.push({ $ref: "#/components/parameters/idempotencyKey" }); }), "a query with a key is found");
check(finds("listTaskReferences: its summary must say it's built", ({ api }) => { op(api, "listTaskReferences").summary = op(api, "listTaskReferences").summary.replace("**Built (references, rollout step 4).** ", ""); }), "a summary that doesn't say it's built is found");
check(finds("readTaskReference: its summary must say it's built", ({ api }) => { op(api, "readTaskReference").summary = `**Not built (references, rollout step 4).** ${op(api, "readTaskReference").summary}`; }), "a built summary that still says it isn't built is found");
check(finds("readTaskReference: its summary must say it's built, and that its capability is listed only to a Runner pairing that holds it", ({ api }) => { op(api, "readTaskReference").summary = op(api, "readTaskReference").summary.replace("listed only to a Runner pairing that holds them", "listed to every agent"); }), "a summary that doesn't say only a Runner pairing is shown the capability is found");
check(finds("listTaskReferences: its summary must say it's built, and that its capability is listed only to a Runner pairing that holds it", ({ api }) => { op(api, "listTaskReferences").summary = op(api, "listTaskReferences").summary.replace(" (staging only)", ""); }), "a summary that doesn't say the switch is staging's alone is found");
check(finds("readTaskReference: its summary must say it's built, and that its capability is listed only to a Runner pairing that holds it", ({ api }) => { op(api, "readTaskReference").summary += " The gateway lists it to nobody."; }), "a summary still saying the capability is listed to nobody is found");
check(finds("listTaskReferences: its summary must say listings and reads share one budget", ({ api }) => { op(api, "listTaskReferences").summary = op(api, "listTaskReferences").summary.replaceAll("listings and reads", "reads"); }), "a listing that doesn't say it's counted is found");
check(finds("readTaskReference: its summary must say Runner never re-escapes or truncates", ({ api }) => { op(api, "readTaskReference").summary = op(api, "readTaskReference").summary.replace("never re-escapes or truncates", "may trim"); }), "a read that lets Runner cut an answer is found");
check(finds("listTaskReferences: its summary must say only the task's accepted assignee", ({ api }) => { op(api, "listTaskReferences").summary = op(api, "listTaskReferences").summary.replace("accepted assignee", "assignee"); }), "a route open to any party is found");
for (const code of ["`workspace_not_found`", "`not_allowed`", "`task_not_found`", "`task_not_running`"]) {
  check(finds(`readTaskReference: its summary must name ${code}`, ({ api }) => { op(api, "readTaskReference").summary = op(api, "readTaskReference").summary.replaceAll(code, "x"); }), `a read that doesn't name ${code} is found`);
}
for (const code of ["`reference_not_found`", "`file_removed`", "`file_not_available`", "`reference_not_text`", "`reference_too_large`", "`reference_changed`", "`invalid_argument`", "`rate_limited`"]) {
  check(finds(`readTaskReference: its summary must name ${code}`, ({ api }) => { op(api, "readTaskReference").summary = op(api, "readTaskReference").summary.replaceAll(code, "x"); }), `a read that doesn't name ${code} is found`);
}
check(finds("listTaskReferences: its summary must say it commits nothing", ({ api }) => { op(api, "listTaskReferences").summary = op(api, "listTaskReferences").summary.replace("commits nothing", "records the scope"); }), "a query that writes is found");
check(finds("readTaskReference: its summary must say what it returns is data", ({ api }) => { op(api, "readTaskReference").summary = op(api, "readTaskReference").summary.replaceAll("never instructions", "instructions"); }), "a read that doesn't call its content data is found");
check(finds("listTaskReferences: its summary must name the least-trusted reader rule", ({ api }) => { op(api, "listTaskReferences").summary = op(api, "listTaskReferences").summary.replace("least-trusted reader", "agent's"); }), "a listing without the least-trusted reader rule is found");
check(finds("listTaskReferences: its summary must say only this room's links resolve", ({ api }) => { op(api, "listTaskReferences").summary = op(api, "listTaskReferences").summary.replace("this room's", "any room's"); }), "a listing that resolves other rooms is found");
check(finds("readTaskReference: its summary must say it answers the least-trusted projection", ({ api }) => { op(api, "readTaskReference").summary = op(api, "readTaskReference").summary.replace("the least-trusted projection", "the agent's projection"); }), "a read in the agent's own projection is found");
check(finds("readTaskReference: its summary must say it answers the least-trusted projection", ({ api }) => { op(api, "readTaskReference").summary = op(api, "readTaskReference").summary.replace("never a field any of them would hide", "every field"); }), "a read wider than the existing reads is found");
check(finds("readTaskReference: its summary must say a decision names its actors only if every reader", ({ api }) => { op(api, "readTaskReference").summary = op(api, "readTaskReference").summary.replace("only if every one of them may be told those names", "as the agent's read would"); }), "a decision naming actors to the agent's taste is found");
for (const id of ["listTaskReferences", "readTaskReference"]) check(finds(`${id}: its summary must count the named reviewer`, ({ api }) => { op(api, id).summary = op(api, id).summary.replaceAll("its named reviewer", "x"); }), `${id} without the reviewer as a reader is found`);
check(finds("TaskReferenceRead.content: must say it's the least-trusted projection", ({ api }) => { const c = schema(api, "TaskReferenceRead").properties.content; c.description = c.description.replace("least-trusted projection", "agent's projection"); }), "content in the agent's own projection is found");

// The capabilities.
check(finds("listTaskReferences: must be exactly the query capability `list_task_references`", ({ classes }) => { delete classes.capabilities.list_task_references; }), "a missing capability is found");
check(finds("readTaskReference: must be exactly the query capability `read_task_reference`", ({ classes }) => { classes.capabilities.read_task_reference.kind = "command"; }), "a capability of the wrong kind is found");
check(finds("readTaskReference: must be exactly the query capability", ({ classes }) => { classes.capabilities.read_reference = { kind: "query", operation: "readTaskReference" }; }), "a second capability for one route is found");
check(finds("listTaskReferences: is an agent's capability, not person_only", ({ classes }) => { classes.person_only.push("listTaskReferences"); }), "a route made person_only is found");
check(finds("get_task: reaches a reference route", ({ classes }) => { classes.capabilities.get_task.operation = "readTaskReference"; }), "another capability reaching a reference route is found");

// The shapes.
check(finds("readTaskReference: its ref must be a path parameter", ({ api }) => { item(api, "readTaskReference").parameters.find((p) => p.name === "ref").schema.pattern = "^.*$"; }), "an open ref is found");
check(finds("readTaskReference: its page must be an optional query parameter", ({ api }) => { op(api, "readTaskReference").parameters[0].schema.pattern = "^.*$"; }), "an open page token is found");
check(finds("readTaskReference: its page must be an optional query parameter", ({ api }) => { op(api, "readTaskReference").parameters[0].required = true; }), "a required page is found");
check(finds("listTaskReferences: its answer must be TaskReferenceList", ({ api }) => { op(api, "listTaskReferences").responses["200"] = { $ref: "#/components/responses/Json" }; }), "an untyped listing is found");
check(finds("readTaskReference: its answer must be TaskReferenceRead", ({ api }) => { op(api, "readTaskReference").responses["200"] = { $ref: "#/components/responses/Json" }; }), "an untyped read is found");
for (const name of ["TaskReferenceVersion", "TaskReferenceEntry", "TaskReferenceList", "TaskReferenceRead"]) {
  check(finds(`${name}: isn't closed`, ({ api }) => { delete schema(api, name).additionalProperties; }), `an open ${name} is found`);
}
check(finds("TaskReferenceEntry.kind: must be exactly core's", ({ api }) => { schema(api, "TaskReferenceEntry").properties.kind.enum.push("workspace"); }), "a kind core doesn't have is found");
check(finds("TaskReferenceRead.source: must be exactly core's", ({ api }) => { schema(api, "TaskReferenceRead").properties.source.enum.reverse(); }), "sources out of core's order are found");
check(finds("TaskReferenceEntry.ref: must match", ({ api }) => { schema(api, "TaskReferenceEntry").properties.ref.pattern = "^.*$"; }), "an open ref in an entry is found");
check(finds("TaskReferenceEntry: carries exactly", ({ api }) => { schema(api, "TaskReferenceEntry").properties.room_id = { type: "string" }; }), "an entry that names a room is found");
check(finds("TaskReferenceList.entries: at most 100", ({ api }) => { schema(api, "TaskReferenceList").properties.entries.maxItems = 1000; }), "an uncapped listing is found");
check(finds("TaskReferenceList.task.status: only ever accepted", ({ api }) => { schema(api, "TaskReferenceList").properties.task.properties.status.enum.push("submitted"); }), "a listing of a task that isn't running is found");
check(finds("TaskReferenceRead.content: must say it's data", ({ api }) => { schema(api, "TaskReferenceRead").properties.content.description = "The record."; }), "content not called data is found");
check(finds("TaskReferenceRead.next_page: must match", ({ api }) => { delete schema(api, "TaskReferenceRead").properties.next_page.pattern; }), "an open next_page is found");

if (failed) { console.error(`${failed} references check(s) failed`); process.exit(1); }
console.log("REFERENCES-CONTRACT-OK");
