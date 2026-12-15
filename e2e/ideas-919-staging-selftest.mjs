// Checks the parts of issue 919's staging run (ideas-919-staging.mjs) that need no network: its arguments, how it takes
// the sign-up secret, how it reads refusal codes, its marker search, the shapes it judges, its tally and exit code, and
// that the script refuses to start without a secret or with an option, before anything is sent.
//
//   node ideas-919-staging-selftest.mjs
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "./child-env.mjs";
import { agentAnswerOk, CHECKS, codeOf, erasedOk, EXTRA_CHECKS, recognitionOk, isIdeaEvent, Markers, oneWins, onlySubmitTool, parseArgs, personPresetOk, refusedOutright, SECRET_ENV, takeSecret, Tally, textFields } from "./ideas-919-staging-lib.mjs";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: node ideas-919-staging-selftest.mjs

Checks issue 919's staging run without the network: arguments, the secret's handling, refusal codes, the marker search,
the tally and exit code, and that the script refuses to start without a secret. It takes no options and sends nothing.`);
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (passed, title) => {
  if (!passed) failed++;
  console.log(`${passed ? "ok  " : "FAIL"} ${title}`);
};

// ---- arguments ----
check(parseArgs(["--help"]).help === true && parseArgs(["-h"]).help === true, "--help and -h ask for the usage");
check(Object.keys(parseArgs([])).length === 0, "no arguments is a run");
check(typeof parseArgs(["--only", "ID-01"]).error === "string" && typeof parseArgs(["x"]).error === "string", "any option is refused: the checks build on each other");

// ---- the secret ----
{
  const env = { [SECRET_ENV]: "  s3cret-value  ", OTHER: "1" };
  const taken = takeSecret(env);
  check(taken.secret === "s3cret-value" && !(SECRET_ENV in env) && env.OTHER === "1", "the secret is taken out of the environment, trimmed");
  const none = takeSecret({});
  const blank = takeSecret({ [SECRET_ENV]: "   " });
  check(typeof none.error === "string" && typeof blank.error === "string" && !blank.error.includes("   "), "no secret, or a blank one, is an error that carries no value");
  check(!(SECRET_ENV in childEnv({}, { [SECRET_ENV]: "x", PATH: "/bin" })), "child-env.mjs never passes the secret on");
}

// ---- refusal codes ----
check(codeOf({ ok: true }) === "ok", "an answer that worked is ok");
check(codeOf({ ok: false, status: 409, code: "ideas_off" }) === "ideas_off", "a person's refusal code is read as given");
check(codeOf({ ok: false, code: JSON.stringify({ error: { code: "agent_ideas_off", message: "Allow agent ideas is off" } }) }) === "agent_ideas_off", "an agent's JSON error text gives its code");
check(codeOf({ ok: false, code: "not_allowed" }) === "not_allowed", "a bare code is itself");
check(codeOf({ ok: false, code: "Tool list_ideas not found" }) === "~list_ideas", "a sentence gives the first code-shaped word, marked as guessed");
check(codeOf({ ok: false, code: "Something went wrong" }) === "raw:20ch", "text with no code is reported by its length, never echoed");
check(codeOf({ ok: false, status: 404 }) === "http_404" && codeOf(null) === "none", "no code falls back to the status");

// ---- markers ----
{
  let n = 0;
  const m = new Markers(() => `r${++n}`);
  const title = m.make("at");
  const description = m.make("ad");
  check(title === "IDEAATr1" && m.get("ad") === description, "markers are named and random");
  check(JSON.stringify(m.hits({ deep: [{ t: `see ${title}` }] })) === JSON.stringify(["at"]), "a marker is found anywhere in an answer, by name only");
  check(m.hits("nothing here").length === 0 && m.hits(undefined).length === 0, "no marker, no hit");
  check(m.hits(`${title} ${description}`, ["ad"]).join() === "ad", "a search can be limited to some markers");
}

// ---- shapes ----
const idea = `idea_${"a".repeat(32)}`;
check(agentAnswerOk({ id: idea, remaining: 2, monthly_limit: 3, resets_at: 1 }), "an agent's answer with its ID and month passes");
check(!agentAnswerOk({ id: idea, remaining: 2, monthly_limit: 3, resets_at: 1, key: "IDEA-0001" }), "an agent's answer with the key fails");
check(!agentAnswerOk({ id: idea, remaining: 2, monthly_limit: 3, resets_at: 1, status: "new" }) && !agentAnswerOk({ id: "x", remaining: 2, monthly_limit: 3, resets_at: 1 }) && !agentAnswerOk(null), "with a status, a bad ID, or nothing, it fails");
check(onlySubmitTool(["get_task", "submit_idea", "submit_task"]), "submit_idea alone among Ideas tools passes");
check(!onlySubmitTool(["submit_idea", "list_ideas"]) && !onlySubmitTool(["get_task"]), "another Ideas tool, or none, fails");
const won = { ok: true, status: 200 };
const lost = { ok: false, status: 409, code: "version_conflict" };
check(oneWins(won, lost) && oneWins(lost, won), "one accept wins and the other is version_conflict");
check(!oneWins(won, won) && !oneWins(lost, lost) && !oneWins(won, { ok: false, status: 409, code: "already_triaged" }), "two wins, two losses, or another code fail ID-04");
const erased = { id: idea, erased: true, erased_at: 1, title: null, description: null, attachments: [], status: "withdrawn" };
check(erasedOk(erased) && erasedOk({ ...erased, attachments: undefined }), "an erased idea with no title, description or files passes");
check(!erasedOk({ ...erased, title: "kept" }) && !erasedOk({ ...erased, description: "kept" }) && !erasedOk({ ...erased, attachments: [{ id: "f" }] }) && !erasedOk({ ...erased, erased: false }) && !erasedOk({ ...erased, erased_at: null }) && !erasedOk(null), "a kept title, description or file, or no erase mark, fails");
const person = "per_e2e_ab12";
check(recognitionOk({ person_id: person, accepted: 2, accepted_at: [2, 1] }, person) && recognitionOk({ person_id: person, accepted: 0, accepted_at: [] }, person), "recognition with a count and times passes");
check(!recognitionOk({ person_id: person, accepted: 1, accepted_at: [1], titles: ["x"] }, person) && !recognitionOk({ person_id: person, accepted: 1, accepted_at: ["An idea"] }, person) && !recognitionOk({ person_id: "per_other", accepted: 1, accepted_at: [1] }, person) && !recognitionOk(null, person), "recognition with a title, text for a time, or another person fails");
check(personPresetOk({ principal_id: person, role: "member", access: { preset: "coordinator", tasks: "coordinate" } }, person, "coordinator") && personPresetOk({ principal_id: person, role: "member", access: { preset: "member", tasks: "all_create" } }, person, "member"), "a person's Coordinator or Member preset, role member, passes");
check(!personPresetOk({ principal_id: person, role: "admin", access: { preset: "coordinator", tasks: "coordinate" } }, person, "coordinator") && !personPresetOk({ principal_id: person, role: "member", access: { preset: "coordinator", tasks: "all_create" } }, person, "coordinator") && !personPresetOk({ principal_id: "per_other", role: "member", access: { preset: "member", tasks: "all_create" } }, person, "member") && !personPresetOk({ principal_id: person, role: "member", access: { preset: "guest", tasks: "own" } }, person, "guest") && !personPresetOk(null, person, "member"), "another role, a mismatched scope, another person, another preset or nothing fails");
check(refusedOutright(401) && refusedOutright(404) && !refusedOutright(200) && !refusedOutright(500) && !refusedOutright(undefined), "a refusal is a 4xx, never a 2xx or a server error");
check(isIdeaEvent("idea.accepted") && isIdeaEvent("ideas.settings_changed") && isIdeaEvent("idea_round.funded") && !isIdeaEvent("task.created") && !isIdeaEvent(undefined), "Ideas event types are recognised");
check(textFields({ type: "idea.accepted", subject_id: idea, actor_id: "per_e2e_ab12", key: "IDEA-0001", task_key: "QA-3", seq: 4, kind: "person" }).length === 0, "IDs, codes and keys aren't free text");
check(textFields({ type: "idea.accepted", note: "Please pay me" }).join() === "note", "a sentence in an event is named by its field");

// ---- tally and exit code ----
{
  const lines = [];
  const t = new Tally((line) => lines.push(line));
  t.rec("ID-01", "a", true, "d");
  t.rec("ID-02", "b", null, "can't run here");
  check(t.exitCode() === 0 && JSON.stringify(t.counts()) === JSON.stringify({ pass: 1, fail: 0, not_run: 1 }), "passes and not-runs exit 0");
  check(t.exitCode(1) === 1, "a failed clean-up exits 1");
  await t.step("ID-03", "c", async () => {
    throw new Error("boom");
  });
  check(t.exitCode() === 1 && t.results.at(-1).pass === "fail" && lines.at(-1).startsWith("FAIL ID-03 c :: error: boom"), "an error in a step is that check's failure");
  const by = t.byCheck();
  check([...CHECKS, ...EXTRA_CHECKS].every((id) => id in by) && by["ID-01"].pass === 1 && by["ID-02"].not_run === 1 && by["ID-03"].fail === 1 && by["ID-08"].pass === 0, "the tally lists every acceptance check, run or not");
  check(lines[1].startsWith("NOT RUN ID-02"), "a check that can't run says NOT RUN");
}

// ---- the script ----
const script = join(here, "ideas-919-staging.mjs");
const source = readFileSync(script, "utf8");
// The secret is read once, by takeSecret, and used once, in the test sign-up header; it's never logged or written.
const uses = source.match(/taken\.secret/g) ?? [];
check(uses.length === 1 && /testSessionCookie\(T, label, taken\.secret\)/.test(source), "the script uses the secret only for the test sign-up");
check(!/console\.(log|error)\([^)]*secret/i.test(source) && !/log\([^)]*taken/.test(source), "the script never logs the secret");
check(!/process\.env\.PODSTER_E2E_SIGNUP_SECRET/.test(source), "the script reads the secret only through takeSecret");
// Its browser's environment is child-env-selftest.mjs's to check: that self-test reads every script here for launches.
const run = (args, env) => spawnSync(process.execPath, [script, ...args], { cwd: here, env: childEnv({}, env), encoding: "utf8", timeout: 15_000 });
const help = run(["--help"], process.env);
check(help.status === 0 && /usage/i.test(help.stdout), "--help prints the usage and exits 0");
const noSecret = run([], process.env);
check(noSecret.status === 2 && /no sign-up secret/.test(noSecret.stderr) && noSecret.stdout === "", "without a secret it exits 2 before sending anything");
const option = run(["--only", "ID-01"], process.env);
check(option.status === 2 && /takes no options/.test(option.stderr), "an option exits 2 before anything");

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
