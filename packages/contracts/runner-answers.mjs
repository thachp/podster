// Runner's strict readers of API answers, against the contract. Runner refuses an answer holding a key it doesn't know,
// so a field the API starts sending to agents, unless Runner's list grows in the same change, quietly turns every answer
// into a refusal: PR 1099 added `updated_at` to `getRunnerRules`, and only a gateway integration test, after a merge,
// showed Runner would answer `runner_update_needed` and apply no room's rules. These rules find that drift here instead.
//
// - `getRunnerRules`: every key an agent can receive in `RunnerRulesAnswer` is in Runner's `ANSWER_KEYS`
//   (apps/runner/src/core/room-rules.ts), and every one of those is a property of the answer. A property marked
//   `x-audience: people` never reaches an agent, so Runner needn't know it, and it can't be required; Runner may still
//   list it. Only the marker counts: prose is for humans, and "not only to people" would read as the opposite.
// - The rules inside it: Runner requires every one of `ROOM_RULES_KEYS` (apps/runner/src/core/policy.ts), so
//   `RunnerRules`' properties and its required keys are both exactly that list.
// - `get_task`'s provenance: for each closed object of `TaskProvenance`, its properties are exactly the keys Runner's
//   `parseProvenance` and `parseAuthor` (apps/runner/src/core/policy.ts) accept, and every key Runner requires is
//   required by the contract.
// - Not covered: the room `setup` facts Runner reads strictly (apps/runner/src/core/setup.ts). The contract has no
//   schema for them, only `getWorkspace`'s summary.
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
  const m = text?.match(new RegExp(`keysAre\\(\\s*${v}\\s*,\\s*\\[([^\\]]*)\\]\\s*(?:,\\s*\\[([^\\]]*)\\]\\s*)?,?\\s*\\)`));
  return m ? { required: strings(m[1]), optional: strings(m[2]) ?? [] } : null;
};

/** Runner's key lists, read from its source. A list it can't find is null, which `runnerAnswerProblems` reports. */
export function runnerKeys({ roomRules, policy }) {
  const provenance = body(policy, "parseProvenance");
  return {
    answer: strings(roomRules.match(/const\s+ANSWER_KEYS\s*(?::[^=]*)?=\s*\[([^\]]*)\]/)?.[1]),
    roomRules: strings(policy.match(/export\s+const\s+ROOM_RULES_KEYS\s*(?::[^=]*)?=\s*\[([^\]]*)\]/)?.[1]),
    provenance: keysAreCall(provenance, "v"),
    requester: keysAreCall(provenance, "r"),
    input: keysAreCall(provenance, "i"),
    author: keysAreCall(body(policy, "parseAuthor"), "v"),
  };
}

/** Marked `x-audience: people`: an agent's answer never carries it. Prose doesn't count. */
export const peopleOnly = (property) => property?.["x-audience"] === "people";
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
  else {
    const unknown = toAgents.filter((k) => !runner.answer.includes(k));
    if (unknown.length) problems.push(`RunnerRulesAnswer: every key an agent can receive must be in Runner's ANSWER_KEYS, which refuses an answer with a key it doesn't know; unknown to Runner: ${list(unknown)}. Mark a people-only property \`x-audience: people\`, or add the key to apps/runner/src/core/room-rules.ts`);
    const stale = runner.answer.filter((k) => !Object.hasOwn(answerProps, k));
    if (stale.length) problems.push(`RunnerRulesAnswer: every key in Runner's ANSWER_KEYS must be a property of the answer; not in the contract: ${list(stale)}`);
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
    const loose = keys.required.filter((k) => !required.includes(k));
    if (loose.length) problems.push(`${name}: every key Runner's ${where} requires must be required by the contract; optional here: ${list(loose)}`);
  }
  return problems;
}
