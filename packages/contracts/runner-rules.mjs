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
//   every rules schema is closed, so Podster can't widen a machine. The one exception is a report, never a rule (ruling
//   103): a confirmation's `repository` is exactly `{ provider_repo_id }` or null, and the controller's status reads it back
//   as `confirmed_repository_id`, an integer marked `x-audience: people`; never a name or a link.
// - The room's status rows never carry `effective` or `confirmed_repository_id` (rulings 89 (1) and 103); only the
//   one-agent read may, for its controller.
// - `getTask` carries `runner_rules_revision`, an integer or null for unknown (ruling 98), never only an integer that would
//   make an unreadable record read as a revision, and `acceptTask` can answer `runner_rules_pending`.
// - Site requests (RUNNER-POLICY.md section 12; ruling 101): Runner files one through `request_runner_site` only, listed only
//   to a Runner pairing that holds it while the gateway's RUNNER_SITE_REQUESTS is on; the decline is person_only. A request
//   takes exactly core's `FIELDS`, `room_lists` is exactly core's `RoomLists`, and no request schema carries free text, a
//   person or a URL (decision 4). The decline answers a closed state only, and there is no operation that allows a site.
//   Runner closes its own request through `close_runner_site_request` only, listed the same way, with exactly core's
//   `CLOSE_OUTCOMES`, never `declined` or `expired`, and answers a closed state only.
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
const SITE_CORE = readFileSync(new URL("../../crates/core/src/site_requests.rs", import.meta.url), "utf8").replace(/\/\/[^\n]*/g, "");
/** Site requests' three operations: method, path and the one capability that reaches it (null: person_only). */
export const SITE_OPERATIONS = {
  createRunnerSiteRequest: ["post", "/v1/workspaces/{ws}/runner-site-requests", "request_runner_site"],
  closeRunnerSiteRequest: ["post", "/v1/workspaces/{ws}/runner-site-requests/{request}/close", "close_runner_site_request"],
  declineRunnerSiteRequest: ["post", "/v1/workspaces/{ws}/runner-site-requests/{request}/decline", null],
};
/** What each Runner operation's summary must say, beyond the listing. */
const SITE_WORDS = {
  createRunnerSiteRequest: ["through its own Runner pairing", "any other credential", "never fixed up", "`site_request_declined`", "`rate_limited`", "never the host"],
  closeRunnerSiteRequest: ["through its own Runner pairing", "any other credential", "whether or not the request exists", "disconnect fence", "unchanged", "never the host"],
};
/** `crates/core`'s site request fields, `RoomLists` and `State`, in their order. */
export const SITE_FIELDS = [...(SITE_CORE.match(/pub const FIELDS: \[&str; \d+\] = \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
export const ROOM_LISTS = enumNames(SITE_CORE, "RoomLists", "name");
export const SITE_STATES = enumNames(SITE_CORE, "State", "name");
export const CLOSE_OUTCOMES = [...(SITE_CORE.match(/pub const CLOSE_OUTCOMES: \[&str; \d+\] = \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
const SITE_ITEM = ["workspace_id", "workspace_name", "agent_id", "request_id", "task_id", "task_title", "host", "room_lists", "created_at", "expires_at"];
/** No site request schema carries agent text, a person or a link (decision 4). */
const SITE_FORBIDDEN = /reason|note|text|message|description|person|url|link|allow/;
const SITE_SCHEMAS = ["CreateRunnerSiteRequest", "RunnerSiteRequestFiled", "CloseRunnerSiteRequest", "RunnerSiteRequestClosed", "RunnerSiteRequestDeclined", "RunnerSiteRequestAttention"];

/** Names no rules schema may hold: Podster never accepts an acknowledgment or names a repository for a machine. */
const FORBIDDEN = /trust|acknowledg|warning|share|repositor|repo|mode|unattended|allowed_orgs|caps/;
const CLOSED = ["RunnerRules", "SetRunnerRules", "RunnerRulesAnswer", "RunnerRulesEffective", "ConfirmRunnerRules", "RunnerConfirmedRepository", "RunnerRulesStatus", "RunnerRulesRoomStatus", "RunnerRulesStatusList", "RunnerRulesAttention", "RunnerRulesAttentionList"];
/** The only repository fields the rules schemas may hold, each a report of what a machine confirmed (ruling 103). */
const REPO_REPORTS = { ConfirmRunnerRules: "repository", RunnerConfirmedRepository: "provider_repo_id", RunnerRulesStatus: "confirmed_repository_id", RunnerRulesAttention: "confirmed_repository_id" };
const MAX_REPO_ID = 9007199254740991;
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
  for (const name of CLOSED) for (const field of Object.keys(schemas[name]?.properties ?? {})) if (FORBIDDEN.test(field) && REPO_REPORTS[name] !== field) problems.push(`${name}.${field}: a rules schema can't name an acknowledgment, a mode, a cap or a repository`);
  // Ruling 103: the confirmed repository is GitHub's ID alone, sent as `{ provider_repo_id }` or null, read back by people only.
  const reported = schemas.ConfirmRunnerRules?.properties?.repository;
  const branches = (reported?.oneOf ?? []).map((b) => b.$ref ?? b.type).sort();
  if (!sameList(branches, ["#/components/schemas/RunnerConfirmedRepository", "null"])) problems.push("ConfirmRunnerRules.repository: must be RunnerConfirmedRepository or null (ruling 103)");
  const repo = schemas.RunnerConfirmedRepository;
  if (!sameList(Object.keys(repo?.properties ?? {}), ["provider_repo_id"]) || !sameList(repo?.required, ["provider_repo_id"])) problems.push("RunnerConfirmedRepository: holds exactly provider_repo_id, required (ruling 103)");
  const isRepoId = (f) => f?.type === "integer" && f.minimum === 1 && f.maximum === MAX_REPO_ID;
  if (!isRepoId(repo?.properties?.provider_repo_id)) problems.push("RunnerConfirmedRepository.provider_repo_id: an integer from 1 to 2^53 - 1");
  for (const name of ["RunnerRulesStatus", "RunnerRulesAttention"]) {
    const field = schemas[name]?.properties?.confirmed_repository_id;
    if (!isRepoId(field) || field["x-audience"] !== "people" || (schemas[name]?.required ?? []).includes("confirmed_repository_id")) problems.push(`${name}.confirmed_repository_id: an optional integer from 1 to 2^53 - 1, marked x-audience: people (ruling 103)`);
  }
  if (!sameList(rules.tools?.items?.enum, TOOLS)) problems.push(`RunnerRules.tools: must be core's Tool (${TOOLS.join(", ")})`);
  if (!sameList(schemas.ConfirmRunnerRules?.properties?.code?.enum, FAIL_CODES)) problems.push(`ConfirmRunnerRules.code: must be core's FailCode (${FAIL_CODES.join(", ")})`);
  for (const name of ["RunnerRulesStatus", "RunnerRulesRoomStatus"]) if (!sameList(schemas[name]?.properties?.code?.enum, [...FAIL_CODES, null])) problems.push(`${name}.code: must be core's FailCode or null`);
  if ("effective" in (schemas.RunnerRulesRoomStatus?.properties ?? {})) problems.push("RunnerRulesRoomStatus: the room never sees `effective` (ruling 89 (1))");
  if ("confirmed_repository_id" in (schemas.RunnerRulesRoomStatus?.properties ?? {})) problems.push("RunnerRulesRoomStatus: the room never sees `confirmed_repository_id` (ruling 103)");
  // Today's attention read gives each controller exactly getRunnerRulesStatus's answer, plus the room it's from: nothing more.
  const statusFields = Object.keys(schemas.RunnerRulesStatus?.properties ?? {});
  if (!sameList(Object.keys(schemas.RunnerRulesAttention?.properties ?? {}).sort(), ["workspace_id", "workspace_name", ...statusFields].sort())) problems.push("RunnerRulesAttention: holds exactly RunnerRulesStatus's fields plus workspace_id and workspace_name");
  if (!sameList(schemas.RunnerRulesAttention?.properties?.code?.enum, [...FAIL_CODES, null])) problems.push("RunnerRulesAttention.code: must be core's FailCode or null");
  if (schemas.RunnerRulesAttentionList?.properties?.agents?.items?.$ref !== "#/components/schemas/RunnerRulesAttention") problems.push("RunnerRulesAttentionList.agents: must be RunnerRulesAttention rows");
  if (schemas.RunnerRulesStatusList?.properties?.agents?.items?.$ref !== "#/components/schemas/RunnerRulesRoomStatus") problems.push("RunnerRulesStatusList.agents: must be RunnerRulesRoomStatus rows");
  const effective = Object.keys(schemas.RunnerRulesEffective?.properties ?? {}).sort().join();
  if (effective !== "allowed_sites,attended,outputs_held,run_limit_minutes,shell") problems.push("RunnerRulesEffective: holds exactly attended, shell, outputs_held, run_limit_minutes and allowed_sites (ruling 89 (1))");
  const sent = Object.keys(schemas.ConfirmRunnerRules?.properties ?? {}).sort().join();
  if (sent !== "allowed_sites,attended,code,outcome,outputs_held,repository,revision,run_limit_minutes,shell") problems.push("ConfirmRunnerRules: takes exactly revision, outcome, code, the effective summary's five fields (ruling 89 (1)) and repository (ruling 103)");
  if (!sameList(schemas.Task?.properties?.runner_rules_revision?.type, ["integer", "null"])) problems.push("Task.runner_rules_revision: must be an integer or null (unknown, ruling 98)");
  if (!(schemas.Error?.properties?.error?.properties?.code?.enum ?? []).includes("runner_rules_pending")) problems.push("Error.code: must list runner_rules_pending");
  const set = operations.get("setRunnerRules")?.op ?? {};
  for (const words of ["`runner_rules.changed`, IDs only", "`ManageRoom`", "`workspace_archived`", "`version_conflict`"]) if (!(set.summary ?? "").includes(words)) problems.push(`setRunnerRules: its summary must say ${words}`);
  const confirm = operations.get("confirmRunnerRules")?.op ?? {};
  for (const words of ["`runner_rules_pending`", "never their names", "not proof", "`rate_limited`", "through its own Runner pairing", "any other credential", "memory only"]) if (!(confirm.summary ?? "").includes(words)) problems.push(`confirmRunnerRules: its summary must say ${words}`);
  problems.push(...siteRequestProblems(api, classes));
  return problems;
}

/** Problems with the site requests contract (RUNNER-POLICY.md section 12). */
function siteRequestProblems(api, classes) {
  const problems = [];
  const operations = operationsOf(api);
  const { capabilities = {}, person_only: personOnly = [] } = classes;
  const schemas = api.components?.schemas ?? {};
  for (const [id, [method, path, capability]] of Object.entries(SITE_OPERATIONS)) {
    const found = operations.get(id);
    if (!found) { problems.push(`${id}: the site request operation is missing`); continue; }
    if (found.method !== method || found.path !== path) problems.push(`${id}: must be ${method.toUpperCase()} ${path}`);
    const summary = found.op.summary ?? "";
    if (!summary.includes("**Built (runner rules, site requests server slice).**")) problems.push(`${id}: its summary must say the site requests server slice built it`);
    if (!(found.op.parameters ?? []).some((p) => p.$ref?.endsWith("/idempotencyKey"))) problems.push(`${id}: a command lacks an idempotency key`);
    if (!(found.op.tags ?? []).includes("commands")) problems.push(`${id}: must be a command`);
    if (!summary.includes("no Allow")) problems.push(`${id}: its summary must say there is no Allow on the server`);
    if (!summary.includes("no room event and no History entry")) problems.push(`${id}: its summary must say it records no room event and no History entry (decision 14)`);
    const caps = Object.entries(capabilities).filter(([, cap]) => cap.operation === id).map(([name]) => name);
    if (capability) {
      if (caps.length !== 1 || caps[0] !== capability) problems.push(`${id}: its one capability must be ${capability}`);
      if (personOnly.includes(id)) problems.push(`${id}: can't be person_only`);
      if (!summary.includes("listed only to a Runner pairing that holds it, while the gateway's `RUNNER_SITE_REQUESTS` is on")) problems.push(`${id}: its summary must say its capability is listed only to a Runner pairing that holds it, while RUNNER_SITE_REQUESTS is on`);
      for (const words of SITE_WORDS[id] ?? []) if (!summary.includes(words)) problems.push(`${id}: its summary must say ${words}`);
    } else {
      if (caps.length) problems.push(`${id}: can't be a capability`);
      if (!personOnly.includes(id)) problems.push(`${id}: must be person_only`);
      if (!summary.includes("an agent credential") || !summary.includes("`person_only` (403)")) problems.push(`${id}: its summary must say an agent credential gets \`person_only\``);
    }
  }
  for (const [name, cap] of Object.entries(capabilities)) {
    const path = operations.get(cap.operation)?.path ?? "";
    if (/\/runner-site-requests(\/|$)/.test(path) && SITE_OPERATIONS[cap.operation]?.[2] !== name) problems.push(`${name}: reaches a site request route, which only request_runner_site and close_runner_site_request may, each its own`);
  }
  for (const name of SITE_SCHEMAS) {
    if (schemas[name]?.additionalProperties !== false) problems.push(`${name}: must be closed (additionalProperties: false)`);
    for (const field of Object.keys(schemas[name]?.properties ?? {})) if (SITE_FORBIDDEN.test(field)) problems.push(`${name}.${field}: a site request carries no agent text, person or link (decision 4)`);
  }
  if (!sameList(Object.keys(schemas.CreateRunnerSiteRequest?.properties ?? {}), SITE_FIELDS)) problems.push(`CreateRunnerSiteRequest: takes exactly core's FIELDS (${SITE_FIELDS.join(", ")})`);
  for (const name of ["CreateRunnerSiteRequest", "RunnerSiteRequestAttention"]) if (!sameList(schemas[name]?.properties?.room_lists?.enum, ROOM_LISTS)) problems.push(`${name}.room_lists: must be core's RoomLists (${ROOM_LISTS.join(", ")})`);
  if (!sameList(schemas.RunnerSiteRequestDeclined?.properties?.state?.enum, SITE_STATES.filter((state) => state !== "open"))) problems.push("RunnerSiteRequestDeclined.state: must be core's closed States");
  if (!sameList(schemas.RunnerSiteRequestClosed?.properties?.state?.enum, SITE_STATES.filter((state) => state !== "open"))) problems.push("RunnerSiteRequestClosed.state: must be core's closed States");
  if (!CLOSE_OUTCOMES.length || CLOSE_OUTCOMES.some((outcome) => !SITE_STATES.includes(outcome) || ["open", "declined", "expired"].includes(outcome))) problems.push("crates/core: CLOSE_OUTCOMES must be closed States other than declined and expired");
  if (!sameList(Object.keys(schemas.CloseRunnerSiteRequest?.properties ?? {}), ["outcome"])) problems.push("CloseRunnerSiteRequest: takes exactly outcome");
  if (!sameList(schemas.CloseRunnerSiteRequest?.properties?.outcome?.enum, CLOSE_OUTCOMES)) problems.push(`CloseRunnerSiteRequest.outcome: must be core's CLOSE_OUTCOMES (${CLOSE_OUTCOMES.join(", ")})`);
  if (!sameList(schemas.RunnerSiteRequestFiled?.properties?.state?.enum, ["open"])) problems.push("RunnerSiteRequestFiled.state: must be open");
  if (!sameList(Object.keys(schemas.RunnerSiteRequestAttention?.properties ?? {}), SITE_ITEM)) problems.push(`RunnerSiteRequestAttention: holds exactly ${SITE_ITEM.join(", ")}`);
  if (!sameList(schemas.RunnerSiteRequestAttention?.properties?.task_title?.type, ["string", "null"])) problems.push("RunnerSiteRequestAttention.task_title: must be a string or null (decision 5)");
  if (schemas.RunnerRulesAttentionList?.properties?.site_requests?.items?.$ref !== "#/components/schemas/RunnerSiteRequestAttention") problems.push("RunnerRulesAttentionList.site_requests: must be RunnerSiteRequestAttention rows");
  if (!(schemas.Error?.properties?.error?.properties?.code?.enum ?? []).includes("site_request_declined")) problems.push("Error.code: must list site_request_declined");
  return problems;
}

