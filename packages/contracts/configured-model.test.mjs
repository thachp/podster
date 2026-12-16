// The configured-model check, on mutated copies of the real contract: each rule in configured-model.mjs finds what it must,
// so "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { configuredModelProblems, FIELDS, MAX_MODEL, MAX_VERSION, PROVIDERS } from "./configured-model.mjs";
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
  return configuredModelProblems(input.api, input.classes).some((p) => p.startsWith(prefix));
};
const PATH = "/v1/inbox/configured-model";

{
  const { api, classes } = fresh();
  const problems = configuredModelProblems(api, classes);
  check(problems.length === 0, `the contract as it is passes${problems.length ? `: ${problems.join("; ")}` : ""}`);
}

check(FIELDS.join() === "provider,model,version", "the fields are read from crates/core");
check(PROVIDERS.join() === "anthropic,openai", "the providers are ruling 104's set, read from crates/core");
check(MAX_MODEL === 100 && MAX_VERSION === 32, "the limits are read from crates/core");

check(finds("setConfiguredModel: the operation is missing", ({ api }) => { delete api.paths[PATH].put; }), "a missing operation is found");
check(finds("setConfiguredModel: must be PUT", ({ api }) => { api.paths["/v1/inbox/model"] = api.paths[PATH]; delete api.paths[PATH]; }), "a moved operation is found");
check(finds("setConfiguredModel: must be a command", ({ api }) => { op(api, "setConfiguredModel").tags = ["queries"]; }), "a route tagged as a query is found");
check(finds("setConfiguredModel: its summary must say its capability is listed only", ({ api }) => { op(api, "setConfiguredModel").summary = op(api, "setConfiguredModel").summary.replace("RUNNER_CONFIGURED_MODEL", "RUNNER_MODEL"); }), "a summary without the switch is found");
check(finds("setConfiguredModel: its summary must say through its own Runner pairing", ({ api }) => { op(api, "setConfiguredModel").summary = op(api, "setConfiguredModel").summary.replaceAll("through its own Runner pairing", "through any credential"); }), "a summary without the pairing rule is found");
check(finds("setConfiguredModel: its one capability must be", ({ classes }) => { delete classes.capabilities.set_configured_model; }), "a missing capability is found");
check(finds("setConfiguredModel: its one capability must be", ({ classes }) => { classes.capabilities.report_model = { kind: "command", operation: "setConfiguredModel" }; }), "a second capability is found");
check(finds("set_configured_model: must be idempotent_by_design", ({ classes }) => { delete classes.capabilities.set_configured_model.idempotent_by_design; }), "a capability that isn't idempotent by design is found");
check(finds("setConfiguredModel: can't be person_only", ({ classes }) => { classes.person_only.push("setConfiguredModel"); }), "person_only is found");
check(finds("SetConfiguredModel: must be closed", ({ api }) => { delete schema(api, "SetConfiguredModel").additionalProperties; }), "an open body is found");
check(finds("SetConfiguredModel: must hold exactly core's FIELDS", ({ api }) => { schema(api, "SetConfiguredModel").properties.api_key = { type: "string" }; }), "an extra field is found");
check(finds("SetConfiguredModel.api_key: a configured model never carries", ({ api }) => { schema(api, "SetConfiguredModel").properties.api_key = { type: "string" }; }), "a key field is found by name");
check(finds("SetConfiguredModel: no field is required", ({ api }) => { schema(api, "SetConfiguredModel").required = ["provider"]; }), "a required field is found");
check(finds("SetConfiguredModel.provider: must be core's PROVIDERS", ({ api }) => { schema(api, "SetConfiguredModel").properties.provider.enum.push("other"); }), "a provider outside the set is found");
check(finds("SetConfiguredModel.model:", ({ api }) => { schema(api, "SetConfiguredModel").properties.model.pattern = "^.{1,100}$"; }), "a loose model pattern is found");
check(finds("SetConfiguredModel.version:", ({ api }) => { schema(api, "SetConfiguredModel").properties.version.maxLength = 64; }), "a longer version is found");
check(finds("ConfiguredModel: must be closed", ({ api }) => { delete schema(api, "ConfiguredModel").additionalProperties; }), "an open record is found");
check(finds("ConfiguredModel.source: only runner", ({ api }) => { schema(api, "ConfiguredModel").properties.source.enum.push("person"); }), "another source is found");
check(finds("Task: only getAgent's answer carries the configured model", ({ api }) => { schema(api, "Task").properties.configured_model = { $ref: "#/components/schemas/ConfiguredModel" }; }), "the field on a task is found");
check(finds("WorkLog: only getAgent's answer carries the configured model", ({ api }) => { schema(api, "WorkLog").properties.agent = { $ref: "#/components/schemas/ConfiguredModel" }; }), "the record referred to elsewhere is found");
check(finds("getAgent: its summary must name", ({ api }) => { op(api, "getAgent").summary = op(api, "getAgent").summary.replace("never in the gateway's agent directory", ""); }), "a getAgent summary that doesn't keep it off the directory is found");
check(finds("Error.code: must hold configured_model_secret", ({ api }) => { const codes = api.components.schemas.Error.properties.error.properties.code.enum; codes.splice(codes.indexOf("configured_model_secret"), 1); }), "a missing error code is found");

if (failed) { console.error(`configured-model: ${failed} failed`); process.exit(1); }
console.log("configured-model: all checks passed");
