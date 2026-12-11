// Runner's answer keys check, on mutated copies of the real contract and Runner's real source: each rule in
// runner-answers.mjs finds what it must, so "no problems" in check.mjs means something.
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { readRunnerSources, runnerAnswerProblems, runnerKeys } from "./runner-answers.mjs";

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failed++; };

const text = readFileSync(new URL("openapi.yaml", import.meta.url), "utf8");
const sources = readRunnerSources();
/** Problems after `mutate` changes a fresh contract and fresh copies of Runner's sources. */
const problemsAfter = (mutate = () => {}) => {
  const input = { api: parse(text), sources: { ...sources } };
  mutate(input);
  return runnerAnswerProblems(input.api, runnerKeys(input.sources));
};
const finds = (prefix, mutate) => problemsAfter(mutate).some((p) => p.startsWith(prefix));
const schema = (api, name) => api.components.schemas[name];
const replace = (sources, file, from, to) => {
  if (!sources[file].includes(from)) throw new Error(`${file} no longer holds ${from}`);
  sources[file] = sources[file].replace(from, to);
};

{
  const problems = problemsAfter();
  check(problems.length === 0, `the contract and Runner as they are pass${problems.length ? `: ${problems.join("; ")}` : ""}`);
}

// Runner's lists, read from its source.
const keys = runnerKeys(sources);
check(keys.answer?.join() === "workspace_id,revision,schema,rules,policy_version,can", "ANSWER_KEYS is read from apps/runner");
check(keys.roomRules?.join() === "require_attended,tools,network,outputs_review,max_run_minutes", "ROOM_RULES_KEYS is read from apps/runner");
check(keys.input?.required.join() === "input,external,authors" && keys.input?.optional.join() === "event_id", "a provenance input's required and optional keys are read from apps/runner");
check(keys.author?.required.join() === "id,org,external,active,written_at", "an author's keys are read from apps/runner");

// getRunnerRules: a field an agent can receive that Runner doesn't know (PR 1099's `updated_at`, unmarked).
const UPDATED_AT = { type: ["integer", "null"], description: "When the rules last changed, in milliseconds since the epoch." };
const answerProps = (api) => schema(api, "RunnerRulesAnswer").properties;
check(finds("RunnerRulesAnswer: every key an agent can receive must be in Runner's ANSWER_KEYS", ({ api }) => { answerProps(api).updated_at = UPDATED_AT; }), "a new answer field an agent gets, unknown to Runner, is found");
check(problemsAfter(({ api }) => { answerProps(api).updated_at = { ...UPDATED_AT, "x-audience": "people" }; }).length === 0, "the same field marked x-audience: people passes");
check(problemsAfter(({ api, sources: s }) => { answerProps(api).updated_at = UPDATED_AT; replace(s, "roomRules", `"policy_version", "can"]`, `"policy_version", "can", "updated_at"]`); }).length === 0, "the same field, added to Runner's ANSWER_KEYS instead, passes");
for (const prose of ["Display only, and only to people: an agent's answer never carries it.", "Not only to people: agents get it too.", "Only to people."]) {
  check(finds("RunnerRulesAnswer: every key an agent can receive must be in Runner's ANSWER_KEYS", ({ api }) => { answerProps(api).updated_at = { ...UPDATED_AT, description: prose }; }), `prose alone never marks a field people-only: ${JSON.stringify(prose)}`);
}
check(finds("RunnerRulesAnswer: every key an agent can receive must be in Runner's ANSWER_KEYS", ({ api }) => { answerProps(api).updated_at = { ...UPDATED_AT, "x-audience": "agents" }; }), "an x-audience other than people doesn't hide a field from the check");
check(finds("RunnerRulesAnswer: every key an agent can receive must be in Runner's ANSWER_KEYS", ({ api, sources: s }) => { delete answerProps(api).can["x-audience"]; replace(s, "roomRules", `, "can"]`, "]"); }), "a manage-only field that lost its marker counts as reaching agents");
check(finds("RunnerRulesAnswer.updated_at: goes only to people, so it can't be required", ({ api }) => { answerProps(api).updated_at = { ...UPDATED_AT, "x-audience": "people" }; schema(api, "RunnerRulesAnswer").required.push("updated_at"); }), "a required people-only field is found");
check(finds("RunnerRulesAnswer: every key in Runner's ANSWER_KEYS must be a property of the answer", ({ sources: s }) => { replace(s, "roomRules", `"policy_version", "can"]`, `"policy_version", "can", "expires_at"]`); }), "a Runner key the contract doesn't have is found");
check(finds("RunnerRulesAnswer: every key in Runner's ANSWER_KEYS must be a property of the answer", ({ api }) => { delete answerProps(api).can; }), "a contract key removed while Runner still lists it is found");
check(problemsAfter(({ sources: s }) => { replace(s, "roomRules", `, "policy_version", "can"]`, "]"); }).length === 0, "Runner may drop people-only keys: agents never get them");
check(finds("RunnerRulesAnswer: every key an agent can receive must be in Runner's ANSWER_KEYS", ({ sources: s }) => { replace(s, "roomRules", `"schema", "rules"`, `"schema"`); }), "Runner dropping a key agents get is found");
check(finds("apps/runner/src/core/room-rules.ts: no ANSWER_KEYS list", ({ sources: s }) => { replace(s, "roomRules", "const ANSWER_KEYS =", "const KNOWN ="); }), "a renamed Runner list is found, never read as empty");
check(problemsAfter(({ sources: s }) => { replace(s, "roomRules", `const ANSWER_KEYS = ["workspace_id", "revision",`, `const ANSWER_KEYS: readonly string[] = [\n  "workspace_id",\n  "revision",`); }).length === 0, "a list wrapped over lines, with a type, is still read");

// The rules inside the answer.
check(finds("RunnerRules: its properties must be exactly Runner's ROOM_RULES_KEYS", ({ api }) => { const r = schema(api, "RunnerRules"); r.properties.max_spend = { type: "integer" }; r.required.push("max_spend"); }), "a new rules field unknown to Runner is found");
check(finds("RunnerRules: every one of Runner's ROOM_RULES_KEYS must be required", ({ api }) => { const r = schema(api, "RunnerRules"); r.required = r.required.filter((k) => k !== "network"); }), "an optional rules field Runner requires is found");
check(finds("apps/runner/src/core/policy.ts: no ROOM_RULES_KEYS list", ({ sources: s }) => { replace(s, "policy", "export const ROOM_RULES_KEYS =", "export const RULE_KEYS ="); }), "a renamed rules list is found");

// get_task's provenance.
check(finds("TaskProvenance.inputs[].authors[]: its properties must be exactly", ({ api }) => { const a = schema(api, "TaskProvenance").properties.inputs.items.properties.authors.items; a.properties.role = { type: "string" }; a.required.push("role"); }), "a new author field unknown to Runner is found");
check(finds("TaskProvenance.requester: its properties must be exactly", ({ api }) => { schema(api, "TaskProvenance").properties.requester.properties.name = { type: "string" }; }), "a new optional requester field unknown to Runner is found");
check(finds("TaskProvenance.inputs[]: every key Runner's", ({ api }) => { const i = schema(api, "TaskProvenance").properties.inputs.items; i.required = i.required.filter((k) => k !== "authors"); }), "an input key Runner requires that the contract makes optional is found");
check(problemsAfter(({ api }) => { schema(api, "TaskProvenance").properties.inputs.items.required.push("event_id"); }).length === 0, "a key the contract requires and Runner takes as optional passes");
check(problemsAfter(({ sources: s }) => { replace(s, "policy", `keysAre(i, ["input", "external", "authors"], ["event_id"])`, `keysAre(\n      i,\n      ["input", "external", "authors"],\n      ["event_id"],\n    )`); }).length === 0, "a keysAre call wrapped over lines is still read");
check(finds("TaskProvenance: its properties must be exactly", ({ sources: s }) => { replace(s, "policy", `keysAre(v, ["room_visibility", "requester", "inputs"])`, `keysAre(v, ["room_visibility", "requester"])`); }), "a provenance key Runner dropped is found");
check(finds("apps/runner/src/core/policy.ts: no parseAuthor's keysAre", ({ sources: s }) => { replace(s, "policy", "function parseAuthor(", "function readAuthor("); }), "a renamed author reader is found");

if (failed) { console.error(`${failed} Runner answer keys check(s) failed`); process.exit(1); }
console.log("RUNNER-ANSWER-KEYS-OK");
