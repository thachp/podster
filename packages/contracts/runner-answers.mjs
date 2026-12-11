// Runner's strict readers of API answers, against the contract. Runner refuses an answer holding a key it doesn't know,
// so a field the API starts sending to agents, unless Runner's list grows in the same change, quietly turns every answer
// into a refusal: PR 1099 added `updated_at` to `getRunnerRules`, and only a gateway integration test, after a merge,
// showed Runner would answer `runner_update_needed` and apply no room's rules. These rules find that drift here instead.
//
// - `getRunnerRules`: the keys an agent can receive in `RunnerRulesAnswer` are exactly Runner's `ANSWER_KEYS`
//   (apps/runner/src/core/room-rules.ts). A property whose description says it goes "only to people" never reaches an
//   agent, so Runner needn't know it. `policy_version` and `can` go to whoever may change the rules, which the contract
//   doesn't say is a person, so Runner knows them too.
// - The rules inside it: `RunnerRules`' properties, every one required, are exactly Runner's `ROOM_RULES_KEYS`
//   (apps/runner/src/core/policy.ts), which it reads as a closed set.
// - `get_task`'s provenance: each closed object of `TaskProvenance` has exactly the required and optional keys Runner's
//   `parseProvenance` and `parseAuthor` (apps/runner/src/core/policy.ts) accept.
//
// Runner's lists are read from its source, so a change on either side that the other doesn't make fails here.
// runner-answers.test.mjs shows each rule finds what it must.
import { readFileSync } from "node:fs";

const RUNNER = new URL("../../apps/runner/src/core/", import.meta.url);
export const SOURCES = { roomRules: "room-rules.ts", policy: "policy.ts" };

/** Runner's two source files, as text. */
export const readRunnerSources = () => Object.fromEntries(Object.entries(SOURCES).map(([k, file]) => [k, readFileSync(new URL(file, RUNNER), "utf8")]));

const strings = (list) => (list === undefined ? null : [...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]));
/** The body of `function name(`, to the first line that closes it. */
const body = (text, name) => {
  const start = text.indexOf(`function ${name}(`);
  if (start < 0) return null;
  const end = text.indexOf("\n}\n", start);
  return text.slice(start, end < 0 ? undefined : end);
};
/** The lists of a `keysAre(v, [...], [...]?)` call on `v` in `text`: { required, optional }, or null if there is none. */
const keysAreCall = (text, v) => {
  const m = text?.match(new RegExp(`keysAre\\(${v}, \\[([^\\]]*)\\](?:, \\[([^\\]]*)\\])?\\)`));
  return m ? { required: strings(m[1]), optional: strings(m[2]) ?? [] } : null;
};

/** Runner's key lists, read from its source. A list it can't find is null, which `runnerAnswerProblems` reports. */
export function runnerKeys({ roomRules, policy }) {
  const provenance = body(policy, "parseProvenance");
  return {
    answer: strings(roomRules.match(/const ANSWER_KEYS = \[([^\]]*)\]/)?.[1]),
    roomRules: strings(policy.match(/export const ROOM_RULES_KEYS = \[([^\]]*)\]/)?.[1]),
    provenance: keysAreCall(provenance, "v"),
    requester: keysAreCall(provenance, "r"),
    input: keysAreCall(provenance, "i"),
    author: keysAreCall(body(policy, "parseAuthor"), "v"),
  };
}

/** Says, in its description, that it goes only to people: an agent's answer never carries it. */
export const peopleOnly = (property) => /\bonly to people\b/i.test(property?.description ?? "");
const sameSet = (a, b) => a.length === b.length && new Set(a).size === a.length && a.every((k) => b.includes(k));
const list = (a) => (a.length ? a.join(", ") : "none");

/** Problems between the contract and Runner's key lists. `runner` is what `runnerKeys` read. */
export function runnerAnswerProblems(api, runner) {
  const problems = [];
  const schemas = api.components?.schemas ?? {};

  const answer = schemas.RunnerRulesAnswer ?? {};
  const answerProps = answer.properties ?? {};
  const toAgents = Object.keys(answerProps).filter((k) => !peopleOnly(answerProps[k]));
  for (const k of Object.keys(answerProps)) if (peopleOnly(answerProps[k]) && (answer.required ?? []).includes(k)) problems.push(`RunnerRulesAnswer.${k}: goes only to people, so it can't be required`);
  if (runner.answer === null) problems.push("apps/runner/src/core/room-rules.ts: no ANSWER_KEYS list");
  else if (!sameSet(toAgents, runner.answer)) {
    const unknown = toAgents.filter((k) => !runner.answer.includes(k));
    const stale = runner.answer.filter((k) => !toAgents.includes(k));
    problems.push(`RunnerRulesAnswer: the keys an agent can receive must be exactly Runner's ANSWER_KEYS (Runner refuses an answer with a key it doesn't know); unknown to Runner: ${list(unknown)}; not in the contract: ${list(stale)}. Say "only to people" in a people-only field's description, or add the key to apps/runner/src/core/room-rules.ts`);
  }

  const rules = schemas.RunnerRules ?? {};
  const ruleKeys = Object.keys(rules.properties ?? {});
  if (runner.roomRules === null) problems.push("apps/runner/src/core/policy.ts: no ROOM_RULES_KEYS list");
  else {
    if (!sameSet(ruleKeys, runner.roomRules)) problems.push(`RunnerRules: its properties must be exactly Runner's ROOM_RULES_KEYS (${runner.roomRules.join(", ")})`);
    if (!sameSet(rules.required ?? [], runner.roomRules)) problems.push("RunnerRules: every one of Runner's ROOM_RULES_KEYS must be required, as Runner reads them");
  }

  const prov = schemas.TaskProvenance ?? {};
  const shapes = [
    ["TaskProvenance", prov, runner.provenance, "parseProvenance's keysAre(v, ...)"],
    ["TaskProvenance.requester", prov.properties?.requester, runner.requester, "parseProvenance's keysAre(r, ...)"],
    ["TaskProvenance.inputs[]", prov.properties?.inputs?.items, runner.input, "parseProvenance's keysAre(i, ...)"],
    ["TaskProvenance.inputs[].authors[]", prov.properties?.inputs?.items?.properties?.authors?.items, runner.author, "parseAuthor's keysAre(v, ...)"],
  ];
  for (const [name, schema, keys, where] of shapes) {
    if (keys === null) { problems.push(`apps/runner/src/core/policy.ts: no ${where}`); continue; }
    const props = Object.keys(schema?.properties ?? {});
    const required = schema?.required ?? [];
    if (!sameSet(props, [...keys.required, ...keys.optional])) problems.push(`${name}: its properties must be exactly the keys Runner's ${where} accepts (${list([...keys.required, ...keys.optional])})`);
    if (!sameSet(required, keys.required)) problems.push(`${name}: its required keys must be exactly those Runner's ${where} requires (${list(keys.required)})`);
  }
  return problems;
}
