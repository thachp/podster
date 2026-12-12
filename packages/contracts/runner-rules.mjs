// Runner rules (issue 1046, docs/spec/RUNNER-POLICY.md decisions 3, 6, 7 and 10; the architect's ruling 89): the contract
// since slice 1 of this feature's build, with core and policy.
//
// - Six operations at their paths: two reads and a write of the rules, a confirmation, two status reads and the
//   controller's attention read across rooms, each saying which slice built it.
// - The rules are read by anyone taking part, an agent through `get_runner_rules`; an agent confirms through
//   `confirm_runner_rules`, only through its own Runner pairing. Both tools are listed only to a Runner pairing that holds
//   them, while the gateway's RUNNER_ROOM_RULES is on. Setting them and both status reads are person_only, and no capability reaches them.
// - The rules' fields are exactly `crates/core`'s `FIELDS`, the tools exactly its `Tool`, and the confirmation codes
//   exactly its `FailCode`, read from its source. No field names an acknowledgment, a trust record or a repository, and
//   every rules schema is closed, so Podster can't widen a machine.
// - The room's status rows never carry `effective` (ruling 89 (1)); only the one-agent read may, for its controller.
// - `getTask` carries `runner_rules_revision`, an integer or null for unknown (ruling 98), never only an integer that would
//   make an unreadable record read as a revision, and `acceptTask` can answer `runner_rules_pending`.
// runner-rules.test.mjs shows each rule finds what it must.
import { readFileSync } from "node:fs";
import { enumNames } from "./core-sets.mjs";
import { operationsOf } from "./paid-tasks.mjs";

const CORE = readFileSync(new URL("../../crates/core/src/runner_rules.rs", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "");

export const OPERATIONS = {
  getRunnerRules: ["get", "/v1/workspaces/{ws}/runner-rules", "get_runner_rules"],
  setRunnerRules: ["put", "/v1/workspaces/{ws}/runner-rules", null],
  confirmRunnerRules: ["post", "/v1/workspaces/{ws}/runner-rules/confirmations", "confirm_runner_rules"],
  listRunnerRulesStatus: ["get", "/v1/workspaces/{ws}/runner-rules/status", null],
  getRunnerRulesStatus: ["get", "/v1/workspaces/{ws}/runner-rules/status/{agent}", null],
  listRunnerRulesAttention: ["get", "/v1/me/runner-rules/attention", null, "Today's attention read"],
};
/** `crates/core`'s rule fields, tools and confirmation codes, in their order. */
export const FIELDS = [...(CORE.match(/pub const FIELDS: \[&str; \d+\] = \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
export const TOOLS = enumNames(CORE, "Tool", "name");
export const FAIL_CODES = enumNames(CORE, "FailCode", "code");
/** Names no rules schema may hold: Podster never accepts an acknowledgment or names a repository for a machine. */
const FORBIDDEN = /trust|acknowledg|warning|share|repositor|repo|mode|unattended|allowed_orgs|caps/;
const CLOSED = ["RunnerRules", "SetRunnerRules", "RunnerRulesAnswer", "RunnerRulesEffective", "ConfirmRunnerRules", "RunnerRulesStatus", "RunnerRulesRoomStatus", "RunnerRulesStatusList", "RunnerRulesAttention", "RunnerRulesAttentionList"];
const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Problems with the Runner rules contract. `classes` is capabilities.yaml parsed. */
export function runnerRulesProblems(api, classes) {
  const problems = [];
  const operations = operationsOf(api);
  const { capabilities = {}, person_only: personOnly = [] } = classes;
  const schemas = api.components?.schemas ?? {};
  for (const [id, [method, path, capability, built = "slice 5"]] of Object.entries(OPERATIONS)) {
    const found = operations.get(id);
    if (!found) { problems.push(`${id}: the Runner rules operation is missing`); continue; }
    if (found.method !== method || found.path !== path) problems.push(`${id}: must be ${method.toUpperCase()} ${path}`);
    const summary = found.op.summary ?? "";
    if (!summary.includes(`**Built (runner rules, ${built}).**`) || summary.includes("Not built")) problems.push(`${id}: its summary must say ${built} built it`);
    if (capability && !summary.includes("listed only to a Runner pairing that holds it, while the gateway's `RUNNER_ROOM_RULES` is on")) problems.push(`${id}: its summary must say its capability is listed only to a Runner pairing that holds it, while RUNNER_ROOM_RULES is on`);
    const hasKey = (found.op.parameters ?? []).some((p) => p.$ref?.endsWith("/idempotencyKey"));
    if ((method !== "get") !== hasKey) problems.push(`${id}: ${hasKey ? "a query takes" : "a command lacks"} an idempotency key`);
    if (!(found.op.tags ?? []).includes(method === "get" ? "queries" : "commands")) problems.push(`${id}: must be a ${method === "get" ? "query" : "command"}`);
    const caps = Object.entries(capabilities).filter(([, cap]) => cap.operation === id).map(([name]) => name);
    if (capability) {
      if (caps.length !== 1 || caps[0] !== capability) problems.push(`${id}: its one capability must be ${capability}`);
      if (personOnly.includes(id)) problems.push(`${id}: can't be person_only`);
    } else {
      if (caps.length) problems.push(`${id}: can't be a capability`);
      if (!personOnly.includes(id)) problems.push(`${id}: must be person_only`);
      if (!summary.includes("an agent credential") || !summary.includes("`person_only` (403)")) problems.push(`${id}: its summary must say an agent credential gets \`person_only\``);
    }
  }
  for (const name of CLOSED) if (schemas[name]?.additionalProperties !== false) problems.push(`${name}: must be closed (additionalProperties: false)`);
  const rules = schemas.RunnerRules?.properties ?? {};
  if (!sameList(Object.keys(rules), FIELDS)) problems.push(`RunnerRules: must hold exactly core's FIELDS (${FIELDS.join(", ")})`);
  if (!sameList(Object.keys(schemas.SetRunnerRules?.properties ?? {}), ["policy_version", ...FIELDS])) problems.push("SetRunnerRules: takes exactly policy_version and core's FIELDS");
  for (const name of CLOSED) for (const field of Object.keys(schemas[name]?.properties ?? {})) if (FORBIDDEN.test(field)) problems.push(`${name}.${field}: a rules schema can't name an acknowledgment, a mode, a cap or a repository`);
  if (!sameList(rules.tools?.items?.enum, TOOLS)) problems.push(`RunnerRules.tools: must be core's Tool (${TOOLS.join(", ")})`);
  if (!sameList(schemas.ConfirmRunnerRules?.properties?.code?.enum, FAIL_CODES)) problems.push(`ConfirmRunnerRules.code: must be core's FailCode (${FAIL_CODES.join(", ")})`);
  for (const name of ["RunnerRulesStatus", "RunnerRulesRoomStatus"]) if (!sameList(schemas[name]?.properties?.code?.enum, [...FAIL_CODES, null])) problems.push(`${name}.code: must be core's FailCode or null`);
  if ("effective" in (schemas.RunnerRulesRoomStatus?.properties ?? {})) problems.push("RunnerRulesRoomStatus: the room never sees `effective` (ruling 89 (1))");
  // Today's attention read gives each controller exactly getRunnerRulesStatus's answer, plus the room it's from: nothing more.
  const statusFields = Object.keys(schemas.RunnerRulesStatus?.properties ?? {});
  if (!sameList(Object.keys(schemas.RunnerRulesAttention?.properties ?? {}).sort(), ["workspace_id", "workspace_name", ...statusFields].sort())) problems.push("RunnerRulesAttention: holds exactly RunnerRulesStatus's fields plus workspace_id and workspace_name");
  if (!sameList(schemas.RunnerRulesAttention?.properties?.code?.enum, [...FAIL_CODES, null])) problems.push("RunnerRulesAttention.code: must be core's FailCode or null");
  if (schemas.RunnerRulesAttentionList?.properties?.agents?.items?.$ref !== "#/components/schemas/RunnerRulesAttention") problems.push("RunnerRulesAttentionList.agents: must be RunnerRulesAttention rows");
  if (schemas.RunnerRulesStatusList?.properties?.agents?.items?.$ref !== "#/components/schemas/RunnerRulesRoomStatus") problems.push("RunnerRulesStatusList.agents: must be RunnerRulesRoomStatus rows");
  const effective = Object.keys(schemas.RunnerRulesEffective?.properties ?? {}).sort().join();
  if (effective !== "allowed_sites,attended,outputs_held,run_limit_minutes,shell") problems.push("RunnerRulesEffective: holds exactly attended, shell, outputs_held, run_limit_minutes and allowed_sites (ruling 89 (1))");
  const sent = Object.keys(schemas.ConfirmRunnerRules?.properties ?? {}).sort().join();
  if (sent !== "allowed_sites,attended,code,outcome,outputs_held,revision,run_limit_minutes,shell") problems.push("ConfirmRunnerRules: takes exactly revision, outcome, code and the effective summary's five fields (ruling 89 (1))");
  if (!sameList(schemas.Task?.properties?.runner_rules_revision?.type, ["integer", "null"])) problems.push("Task.runner_rules_revision: must be an integer or null (unknown, ruling 98)");
  if (!(schemas.Error?.properties?.error?.properties?.code?.enum ?? []).includes("runner_rules_pending")) problems.push("Error.code: must list runner_rules_pending");
  const set = operations.get("setRunnerRules")?.op ?? {};
  for (const words of ["`runner_rules.changed`, IDs only", "`ManageRoom`", "`workspace_archived`", "`version_conflict`"]) if (!(set.summary ?? "").includes(words)) problems.push(`setRunnerRules: its summary must say ${words}`);
  const confirm = operations.get("confirmRunnerRules")?.op ?? {};
  for (const words of ["`runner_rules_pending`", "never their names", "not proof", "`rate_limited`", "through its own Runner pairing", "any other credential", "memory only"]) if (!(confirm.summary ?? "").includes(words)) problems.push(`confirmRunnerRules: its summary must say ${words}`);
  return problems;
}

