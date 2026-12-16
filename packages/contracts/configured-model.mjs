// Configured model (docs/spec/CONFIGURED-MODEL.md; the architect's ruling 118): the contract since slices C1 to C4.
//
// - `setConfiguredModel` is `PUT /v1/inbox/configured-model`, a command reached by exactly one capability,
//   `set_configured_model`, idempotent by design (it replaces the whole record), never person_only, and its summary says the
//   capability is listed only to a Runner pairing that holds it, while the gateway's RUNNER_CONFIGURED_MODEL is on.
// - Its body, `SetConfiguredModel`, is closed and holds exactly core's `FIELDS`, none required; `provider` is core's
//   `PROVIDERS`, and `model` and `version` carry core's lengths. No schema names a key, token, endpoint or price.
// - The record, `ConfiguredModel`, is closed, and its `source` is only `runner`. It is read back only through `getAgent`: no
//   other schema has a `configured_model` property or refers to `ConfiguredModel`, so no room read, event or list carries it.
// - `configured_model_secret` is an error code.
// configured-model.test.mjs shows each rule finds what it must.
import { readFileSync } from "node:fs";
import { operationsOf } from "./paid-tasks.mjs";

const CORE = readFileSync(new URL("../../crates/core/src/configured_model.rs", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "");
const WORK_LOG = readFileSync(new URL("../../crates/core/src/work_log.rs", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "");
const constant = (source, name) => Number(source.match(new RegExp(`pub const ${name}: usize = (\\d+);`))?.[1]);
const list = (source, name) => [...(source.match(new RegExp(`pub const ${name}: \\[&str; \\d+\\] = \\[([^\\]]*)\\]`))?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);

/** Core's fields, providers (ruling 104's set, which core's `PROVIDERS` is) and limits. */
export const FIELDS = list(CORE, "FIELDS");
export const PROVIDERS = /pub const PROVIDERS: \[&str; 2\] = OBSERVED_PROVIDERS;/.test(CORE) ? list(WORK_LOG, "OBSERVED_PROVIDERS") : list(CORE, "PROVIDERS");
export const MAX_MODEL = constant(CORE, "MAX_MODEL_CHARS");
export const MAX_VERSION = constant(CORE, "MAX_VERSION_CHARS");
const RECORD = ["provider", "model", "version", "source", "reported_at", "changed_at"];
const FORBIDDEN = /key|token|secret|endpoint|url|price|budget|account|org|project|response/;
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Problems with the configured-model contract. `classes` is capabilities.yaml parsed. */
export function configuredModelProblems(api, classes) {
  const problems = [];
  const found = operationsOf(api).get("setConfiguredModel");
  const schemas = api.components?.schemas ?? {};
  if (!found) return ["setConfiguredModel: the operation is missing"];
  if (found.method !== "put" || found.path !== "/v1/inbox/configured-model") problems.push("setConfiguredModel: must be PUT /v1/inbox/configured-model");
  if (!(found.op.tags ?? []).includes("commands")) problems.push("setConfiguredModel: must be a command");
  const summary = found.op.summary ?? "";
  if (!summary.includes("listed only to a Runner pairing that holds it, while the gateway's `RUNNER_CONFIGURED_MODEL` is on")) problems.push("setConfiguredModel: its summary must say its capability is listed only to a Runner pairing that holds it, while RUNNER_CONFIGURED_MODEL is on");
  for (const words of ["through its own Runner pairing", "`not_allowed` before the body is read", "`configured_model_secret`", "never the values", "self-report"]) if (!summary.includes(words)) problems.push(`setConfiguredModel: its summary must say ${words}`);
  const caps = Object.entries(classes.capabilities ?? {}).filter(([, c]) => c.operation === "setConfiguredModel");
  if (caps.length !== 1 || caps[0][0] !== "set_configured_model") problems.push("setConfiguredModel: its one capability must be set_configured_model");
  else if (caps[0][1].idempotent_by_design !== true) problems.push("set_configured_model: must be idempotent_by_design");
  if ((classes.person_only ?? []).includes("setConfiguredModel")) problems.push("setConfiguredModel: can't be person_only");
  const ref = found.op.requestBody?.content?.["application/json"]?.schema?.$ref;
  if (ref !== "#/components/schemas/SetConfiguredModel") problems.push("setConfiguredModel: its body must be SetConfiguredModel");

  const body = schemas.SetConfiguredModel;
  if (body?.additionalProperties !== false) problems.push("SetConfiguredModel: must be closed (additionalProperties: false)");
  if (!sameList(Object.keys(body?.properties ?? {}), FIELDS)) problems.push(`SetConfiguredModel: must hold exactly core's FIELDS (${FIELDS.join(", ")})`);
  if ((body?.required ?? []).length) problems.push("SetConfiguredModel: no field is required ({} clears the record)");
  const p = body?.properties ?? {};
  if (!sameList(p.provider?.enum, PROVIDERS)) problems.push(`SetConfiguredModel.provider: must be core's PROVIDERS (${PROVIDERS.join(", ")})`);
  if (p.model?.maxLength !== MAX_MODEL || p.model?.pattern !== `^[A-Za-z0-9._:-]{1,${MAX_MODEL}}$`) problems.push(`SetConfiguredModel.model: 1 to ${MAX_MODEL} of [A-Za-z0-9._:-], as core`);
  if (p.version?.maxLength !== MAX_VERSION || p.version?.pattern !== `^[A-Za-z0-9._-]{1,${MAX_VERSION}}$`) problems.push(`SetConfiguredModel.version: 1 to ${MAX_VERSION} of [A-Za-z0-9._-], as core`);

  const record = schemas.ConfiguredModel;
  if (record?.additionalProperties !== false) problems.push("ConfiguredModel: must be closed (additionalProperties: false)");
  if (!sameList(Object.keys(record?.properties ?? {}), RECORD)) problems.push(`ConfiguredModel: must hold exactly ${RECORD.join(", ")}`);
  if (!sameList(record?.properties?.source?.enum, ["runner"])) problems.push("ConfiguredModel.source: only runner");
  if (!sameList(record?.properties?.provider?.enum, PROVIDERS)) problems.push("ConfiguredModel.provider: must be core's PROVIDERS");
  for (const name of ["SetConfiguredModel", "ConfiguredModel"]) for (const field of Object.keys(schemas[name]?.properties ?? {})) if (FORBIDDEN.test(field)) problems.push(`${name}.${field}: a configured model never carries a key, token, endpoint, account or price`);

  // Only getAgent carries it: no other schema has the field or refers to the record.
  for (const [name, schema] of Object.entries(schemas)) {
    if (name === "ConfiguredModel" || name === "SetConfiguredModel") continue;
    const text = JSON.stringify(schema);
    if (/"configured_model"\s*:/.test(text) || text.includes("#/components/schemas/ConfiguredModel\"")) problems.push(`${name}: only getAgent's answer carries the configured model`);
  }
  const getAgent = operationsOf(api).get("getAgent")?.op.summary ?? "";
  if (!getAgent.includes("`configured_model`") || !getAgent.includes("never in the gateway's agent directory")) problems.push("getAgent: its summary must name `configured_model` and say it's never in the gateway's agent directory");
  const codes = schemas.Error?.properties?.error?.properties?.code?.enum ?? [];
  if (!codes.includes("configured_model_secret")) problems.push("Error.code: must hold configured_model_secret");
  return problems;
}
