// The Runner rules check, on mutated copies of the real contract: each rule in runner-rules.mjs finds what it must, so
// "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { FAIL_CODES, FIELDS, ROOM_LISTS, runnerRulesProblems, SITE_FIELDS, SITE_STATES, TOOLS } from "./runner-rules.mjs";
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
  return runnerRulesProblems(input.api, input.classes).some((p) => p.startsWith(prefix));
};
const RULES = "/v1/workspaces/{ws}/runner-rules";

{
  const { api, classes } = fresh();
  const problems = runnerRulesProblems(api, classes);
  check(problems.length === 0, `the contract as it is passes${problems.length ? `: ${problems.join("; ")}` : ""}`);
}

// Core's closed sets, read from its source.
check(FIELDS.join() === "require_attended,tools,network,outputs_review,max_run_minutes", "the fields are read from crates/core");
check(TOOLS.join() === "read,search,write,edit,shell", "the tools are read from crates/core");
check(FAIL_CODES.join() === "runner_update_needed,rules_invalid", "the confirmation codes are read from crates/core");

// The routes.
check(finds("setRunnerRules: the Runner rules operation is missing", ({ api }) => { delete api.paths[RULES].put; }), "a missing operation is found");
check(finds("getRunnerRules: must be GET", ({ api }) => { api.paths["/v1/workspaces/{ws}/rules"] = api.paths[RULES]; delete api.paths[RULES]; }), "a moved operation is found");
check(finds("listRunnerRulesStatus: must be a query", ({ api }) => { op(api, "listRunnerRulesStatus").tags = ["commands"]; }), "a query tagged as a command is found");
check(finds("confirmRunnerRules: a command lacks an idempotency key", ({ api }) => { op(api, "confirmRunnerRules").parameters = []; }), "a command without a key is found");
check(finds("getRunnerRules: its summary must say slice 5 built it", ({ api }) => { op(api, "getRunnerRules").summary = "The rules."; }), "a summary that hides it's built is found");
check(finds("confirmRunnerRules: its summary must say its capability is listed only to a Runner pairing", ({ api }) => { op(api, "confirmRunnerRules").summary = op(api, "confirmRunnerRules").summary.replaceAll("RUNNER_ROOM_RULES", "a switch"); }), "a tool listed beyond Runner pairings is found");
check(finds("confirmRunnerRules: its summary must say through its own Runner pairing", ({ api }) => { op(api, "confirmRunnerRules").summary = op(api, "confirmRunnerRules").summary.replace("through its own Runner pairing", "with"); }), "a confirmation open to any credential is found");

// Who reaches them.
check(finds("setRunnerRules: can't be a capability", ({ classes }) => { classes.capabilities.set_runner_rules = { kind: "command", operation: "setRunnerRules" }; }), "an agent tool that sets rules is found");
check(finds("setRunnerRules: must be person_only", ({ classes }) => { classes.person_only = classes.person_only.filter((id) => id !== "setRunnerRules"); }), "a write open to agents is found");
check(finds("getRunnerRulesStatus: must be person_only", ({ classes }) => { classes.person_only = classes.person_only.filter((id) => id !== "getRunnerRulesStatus"); }), "a status read open to agents is found");
check(finds("confirmRunnerRules: its one capability must be confirm_runner_rules", ({ classes }) => { delete classes.capabilities.confirm_runner_rules; }), "a missing confirm capability is found");
check(finds("getRunnerRules: can't be person_only", ({ classes }) => { classes.person_only.push("getRunnerRules"); }), "a rules read closed to agents is found");
check(finds("listRunnerRulesAttention: must be person_only", ({ classes }) => { classes.person_only = classes.person_only.filter((id) => id !== "listRunnerRulesAttention"); }), "an attention read open to agents is found");
check(finds("listRunnerRulesAttention: its summary must say Today's attention read built it", ({ api }) => { op(api, "listRunnerRulesAttention").summary = "Rows."; }), "an attention read that hides it's built is found");

// Today's attention read is getRunnerRulesStatus's answer per row, plus the room, and nothing wider.
check(finds("RunnerRulesAttention: holds exactly", ({ api }) => { schema(api, "RunnerRulesAttention").properties.machine_name = { type: "string" }; }), "an attention row with a field the controller's read lacks is found");
check(finds("RunnerRulesAttention: must be closed", ({ api }) => { schema(api, "RunnerRulesAttention").additionalProperties = true; }), "an open attention row is found");
check(finds("RunnerRulesAttentionList.agents: must be RunnerRulesAttention rows", ({ api }) => { schema(api, "RunnerRulesAttentionList").properties.agents.items = { $ref: "#/components/schemas/RunnerRulesStatus" }; }), "attention rows of another shape are found");

// Rules only narrow.
for (const field of ["trust_statement", "public_room_warning", "repository", "mode", "share_outputs"]) {
  check(finds("RunnerRules: must hold exactly core's FIELDS", ({ api }) => { schema(api, "RunnerRules").properties[field] = { type: "boolean" }; }), `a rules field ${field} is found`);
  check(finds(`SetRunnerRules.${field}: a rules schema can't name`, ({ api }) => { schema(api, "SetRunnerRules").properties[field] = { type: "boolean" }; }), `a write field ${field} is found`);
}
check(finds("SetRunnerRules: takes exactly", ({ api }) => { delete schema(api, "SetRunnerRules").properties.max_run_minutes; }), "a write missing a field is found");
check(finds("RunnerRules: must be closed", ({ api }) => { delete schema(api, "RunnerRules").additionalProperties; }), "open rules are found");
check(finds("SetRunnerRules: must be closed", ({ api }) => { schema(api, "SetRunnerRules").additionalProperties = true; }), "an open write is found");
check(finds("RunnerRules.tools: must be core's Tool", ({ api }) => { schema(api, "RunnerRules").properties.tools.items.enum.push("network"); }), "a tool core doesn't have is found");
check(finds("ConfirmRunnerRules.code: must be core's FailCode", ({ api }) => { schema(api, "ConfirmRunnerRules").properties.code.enum.push("runner_rules_unsupported"); }), "a confirmation code core doesn't have is found");

// What the room sees.
check(finds("RunnerRulesRoomStatus: the room never sees `effective`", ({ api }) => { schema(api, "RunnerRulesRoomStatus").properties.effective = { $ref: "#/components/schemas/RunnerRulesEffective" }; }), "an effective summary shown to the room is found");
check(finds("RunnerRulesStatusList.agents: must be RunnerRulesRoomStatus", ({ api }) => { schema(api, "RunnerRulesStatusList").properties.agents.items.$ref = "#/components/schemas/RunnerRulesStatus"; }), "a room list of controller rows is found");
check(finds("RunnerRulesEffective: holds exactly", ({ api }) => { schema(api, "RunnerRulesEffective").properties.hosts = { type: "array" }; }), "an effective summary naming hosts is found");
check(finds("ConfirmRunnerRules: takes exactly", ({ api }) => { schema(api, "ConfirmRunnerRules").properties.site_names = { type: "array" }; }), "a confirmation that sends site names is found");

// The confirmed repository (ruling 103): an ID alone, sent with a confirmation and read back by the controller only.
check(finds("RunnerRulesRoomStatus: the room never sees `confirmed_repository_id`", ({ api }) => { schema(api, "RunnerRulesRoomStatus").properties.confirmed_repository_id = { type: "integer" }; }), "a confirmed repository shown to the room is found");
check(finds("RunnerConfirmedRepository: holds exactly provider_repo_id", ({ api }) => { schema(api, "RunnerConfirmedRepository").properties.full_name = { type: "string" }; }), "a confirmed repository carrying its name is found");
check(finds("ConfirmRunnerRules.repository: must be RunnerConfirmedRepository or null", ({ api }) => { schema(api, "ConfirmRunnerRules").properties.repository = { type: "string" }; }), "a confirmed repository sent as a link is found");
check(finds("RunnerConfirmedRepository.provider_repo_id: an integer from 1", ({ api }) => { delete schema(api, "RunnerConfirmedRepository").properties.provider_repo_id.maximum; }), "an unbounded repository ID is found");
check(finds("RunnerRulesStatus.confirmed_repository_id: an optional integer", ({ api }) => { delete schema(api, "RunnerRulesStatus").properties.confirmed_repository_id["x-audience"]; }), "a confirmed repository not marked for people is found");
check(finds("RunnerRulesAttention.confirmed_repository_id: an optional integer", ({ api }) => { schema(api, "RunnerRulesAttention").required.push("confirmed_repository_id"); }), "a required confirmed repository is found");
check(finds("RunnerRulesStatus.repository_name: a rules schema can't name", ({ api }) => { schema(api, "RunnerRulesStatus").properties.repository_name = { type: "string" }; }), "any other repository field is still found");

// The rest of the surface.
check(finds("Task.runner_rules_revision: must be an integer", ({ api }) => { delete schema(api, "Task").properties.runner_rules_revision; }), "a task read without the revision is found");
check(finds("Task.runner_rules_revision: must be an integer or null", ({ api }) => { schema(api, "Task").properties.runner_rules_revision.type = "integer"; }), "a revision that can't say unknown is found");
check(finds("Error.code: must list runner_rules_pending", ({ api }) => { const e = schema(api, "Error").properties.error.properties.code; e.enum = e.enum.filter((c) => c !== "runner_rules_pending"); }), "a missing accept-gate code is found");
check(finds("setRunnerRules: its summary must say `runner_rules.changed`", ({ api }) => { op(api, "setRunnerRules").summary = op(api, "setRunnerRules").summary.replace("`runner_rules.changed`, IDs only", "an event"); }), "a write that doesn't name its ID-only event is found");
check(finds("confirmRunnerRules: its summary must say never their names", ({ api }) => { op(api, "confirmRunnerRules").summary = op(api, "confirmRunnerRules").summary.replace("never their names", ""); }), "a confirmation that may name sites is found");

// Site requests (RUNNER-POLICY.md section 12; ruling 101).
const SITES = "/v1/workspaces/{ws}/runner-site-requests";
check(SITE_FIELDS.join() === "task_id,run_id,host,room_lists", "the site request fields are read from crates/core");
check(ROOM_LISTS.join() === "listed,not_listed,no_limit", "room_lists is read from crates/core");
check(SITE_STATES.join() === "open,added,added_once,left_out,declined,expired,withdrawn", "the site request states are read from crates/core");
check(finds("createRunnerSiteRequest: the site request operation is missing", ({ api }) => { delete api.paths[SITES].post; }), "a missing site request operation is found");
check(finds("createRunnerSiteRequest: its one capability must be request_runner_site", ({ classes }) => { delete classes.capabilities.request_runner_site; }), "a missing request capability is found");
check(finds("allow_runner_site: reaches a site request route", ({ classes }) => { classes.capabilities.allow_runner_site = { kind: "command", operation: "declineRunnerSiteRequest" }; }), "an agent tool on the decline is found");
check(finds("declineRunnerSiteRequest: must be person_only", ({ classes }) => { classes.person_only = classes.person_only.filter((id) => id !== "declineRunnerSiteRequest"); }), "a decline open to agents is found");
check(finds("createRunnerSiteRequest: its summary must say its capability is listed only to a Runner pairing", ({ api }) => { op(api, "createRunnerSiteRequest").summary = op(api, "createRunnerSiteRequest").summary.replaceAll("RUNNER_SITE_REQUESTS", "a switch"); }), "a request tool listed beyond Runner pairings is found");
check(finds("createRunnerSiteRequest: its summary must say never fixed up", ({ api }) => { op(api, "createRunnerSiteRequest").summary = op(api, "createRunnerSiteRequest").summary.replace("never fixed up", "lower-cased"); }), "a host that's normalized is found");
check(finds("declineRunnerSiteRequest: its summary must say it records no room event", ({ api }) => { op(api, "declineRunnerSiteRequest").summary = op(api, "declineRunnerSiteRequest").summary.replace("no room event and no History entry", "an event"); }), "a decline that records an event is found");
check(finds("CreateRunnerSiteRequest.reason: a site request carries no agent text", ({ api }) => { schema(api, "CreateRunnerSiteRequest").properties.reason = { type: "string" }; }), "a request with agent text is found");
check(finds("CreateRunnerSiteRequest: takes exactly core's FIELDS", ({ api }) => { schema(api, "CreateRunnerSiteRequest").properties.port = { type: "integer" }; }), "a request field core doesn't take is found");
check(finds("RunnerSiteRequestAttention.room_lists: must be core's RoomLists", ({ api }) => { schema(api, "RunnerSiteRequestAttention").properties.room_lists.enum = ["listed", "not_listed"]; }), "a room_lists that drifted from core is found");
check(finds("RunnerSiteRequestAttention: holds exactly", ({ api }) => { schema(api, "RunnerSiteRequestAttention").properties.requested_by = { type: "string" }; }), "an attention item with a field too many is found");
check(finds("RunnerSiteRequestAttention.task_title: must be a string or null", ({ api }) => { schema(api, "RunnerSiteRequestAttention").properties.task_title.type = "string"; }), "a title always shown is found");
check(finds("RunnerSiteRequestDeclined.state: must be core's closed States", ({ api }) => { schema(api, "RunnerSiteRequestDeclined").properties.state.enum.push("open"); }), "a decline that leaves a request open is found");
check(finds("RunnerRulesAttentionList.site_requests: must be RunnerSiteRequestAttention rows", ({ api }) => { delete schema(api, "RunnerRulesAttentionList").properties.site_requests; }), "an attention read without site requests is found");
check(finds("closeRunnerSiteRequest: its one capability must be close_runner_site_request", ({ classes }) => { delete classes.capabilities.close_runner_site_request; }), "a missing close capability is found");
check(finds("request_runner_site: reaches a site request route", ({ classes }) => { classes.capabilities.request_runner_site = { kind: "command", operation: "closeRunnerSiteRequest" }; }), "the filing capability on the close is found");
check(finds("CloseRunnerSiteRequest.outcome: must be core's CLOSE_OUTCOMES", ({ api }) => { schema(api, "CloseRunnerSiteRequest").properties.outcome.enum.push("declined"); }), "a close that could claim the controller's decline is found");
check(finds("CloseRunnerSiteRequest: takes exactly outcome", ({ api }) => { schema(api, "CloseRunnerSiteRequest").properties.host = { type: "string" }; }), "a close that names a host is found");
check(finds("RunnerSiteRequestClosed.state: must be core's closed States", ({ api }) => { schema(api, "RunnerSiteRequestClosed").properties.state.enum.push("open"); }), "a close that leaves a request open is found");
check(finds("closeRunnerSiteRequest: its summary must say whether or not the request exists", ({ api }) => { op(api, "closeRunnerSiteRequest").summary = op(api, "closeRunnerSiteRequest").summary.replace("whether or not the request exists", "if it's theirs"); }), "a close that tells another agent a request exists is found");
check(finds("Error.code: must list site_request_declined", ({ api }) => { const e = schema(api, "Error").properties.error.properties.code; e.enum = e.enum.filter((c) => c !== "site_request_declined"); }), "a missing suppression code is found");

if (failed) { console.error(`${failed} runner rules check(s) failed`); process.exit(1); }
console.log("RUNNER-RULES-CONTRACT-OK");
