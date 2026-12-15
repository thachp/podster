// Checks the parts of the task-planning staging run (task-planning-staging.mjs) that need no network: its arguments, how it
// takes the sign-up secret, its sign-up budget and how a 429 stops it, the BIL fixture's expected baseline, what a limited
// viewer's plan may hold, the web's progress wording, its tally and exit code, and that the script refuses to start without
// a secret or with an option, before anything is sent.
//
//   node task-planning-staging-selftest.mjs
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "./child-env.mjs";
import { CHECKS, EXPECTED, EXTRA_CHECKS, FIXTURE, forecastMismatches, inOrder, limitedPlanProblems, Markers, MAX_SIGNUPS, noPageOverflow, notAvailableOk, parseArgs, progressText, SECRET_ENV, SignUpBudget, signUpVerdict, STAGE_LABELS, takeSecret, Tally } from "./task-planning-staging-lib.mjs";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: node task-planning-staging-selftest.mjs

Checks the task-planning staging run without the network: arguments, the secret's handling, the sign-up budget and 429
stop, the fixture's expected baseline, limited plans, progress wording, the tally and exit code, and that the script
refuses to start without a secret. It takes no options and sends nothing.`);
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
let failed = 0;
const check = (passed, title) => {
  if (!passed) failed++;
  console.log(`${passed ? "ok  " : "FAIL"} ${title}`);
};

// ---- arguments and the secret ----
check(parseArgs(["--help"]).help === true && parseArgs(["-h"]).help === true, "--help and -h ask for the usage");
check(Object.keys(parseArgs([])).length === 0, "no arguments is a run");
check(typeof parseArgs(["--only", "TP-01"]).error === "string", "any option is refused: the checks build on each other");
{
  const env = { [SECRET_ENV]: "  s3cret-value  ", OTHER: "1" };
  const taken = takeSecret(env);
  check(taken.secret === "s3cret-value" && !(SECRET_ENV in env) && env.OTHER === "1", "the secret is taken out of the environment, trimmed");
  check(typeof takeSecret({}).error === "string" && !takeSecret({ [SECRET_ENV]: " x " }).error, "no secret is an error; a set one isn't");
  check(!(SECRET_ENV in childEnv({}, { [SECRET_ENV]: "x", PATH: "/bin" })), "child-env.mjs never passes the secret on");
}

// ---- sign-ups ----
check(signUpVerdict(200, null).ok === true, "a 200 sign-up goes on");
{
  const v = signUpVerdict(429, "3600");
  check(v.stop === true && v.message.includes("429") && v.message.includes("Retry-After 3600s"), "a 429 stops the run and prints Retry-After");
  check(signUpVerdict(429, null).message.includes("Retry-After absent") && signUpVerdict(429, "Wed, 21 Oct").message.includes("unreadable"), "a missing or dated Retry-After is said so, and a date isn't echoed");
  check(typeof signUpVerdict(404, null).error === "string" && !signUpVerdict(404, null).stop, "another status is an error, not a stop");
}
{
  const b = new SignUpBudget(2);
  b.take();
  b.take();
  let threw = false;
  try {
    b.take();
  } catch {
    threw = true;
  }
  check(threw && b.used === 2 && MAX_SIGNUPS === 10, "the budget refuses a sign-up past its limit, which is the architect's 10");
}

// ---- markers ----
{
  const m = new Markers(() => "abc123");
  const v = m.make("t101");
  check(v === "PLANT101abc123" && m.get("t101") === v, "a marker is made from its name and a random part");
  check(JSON.stringify(m.hits({ a: `x ${v} y` })) === JSON.stringify(["t101"]) && m.hits("nothing").length === 0 && m.hits(v, ["other"]).length === 0, "the search names hits and never returns a value");
}

// ---- the fixture and its baseline ----
check(FIXTURE.length === 8 && FIXTURE.reduce((s, f) => s + f.days, 0) === EXPECTED.sum_of_estimates && EXPECTED.duration_days === 10, "the fixture is eight tasks, 15 estimated days, a 10-day plan");
check(FIXTURE.filter((f) => f.status === "completed").length === 3 && progressText(3, 8) === "3 of 8 completed · 38%", "three of eight approved is 38%, a half rounded up");
const idOf = (n) => `task_${n}`;
const good = {
  label: "Baseline plan",
  available: true,
  calendar: "mon_fri",
  begins_on: "2026-11-02",
  finish_date: "2026-11-13",
  duration_days: 10,
  tasks: Object.entries(EXPECTED.spans).map(([n, [s, f]]) => ({ id: idOf(Number(n)), earliest_start: s, earliest_finish: f, slack_days: n === "108" ? 1 : 0, critical: n !== "108" })),
  critical_paths: [
    [102, 105, 106, 107].map(idOf),
    [101, 103, 104, 106, 107].map(idOf),
  ],
  critical_paths_cut: false,
  left_out: [],
};
check(forecastMismatches(good, idOf).length === 0, "the spec's baseline matches, in either path order");
check(forecastMismatches({ ...good, duration_days: 15, finish_date: "2026-11-20" }, idOf).join(",") === "finish=2026-11-20,duration=15", "a summed duration and its finish are both named");
check(forecastMismatches({ ...good, critical_paths: [good.critical_paths[0]] }, idOf).some((s) => s.startsWith("critical_paths")), "one tied path missing is a mismatch");
check(forecastMismatches({ ...good, tasks: good.tasks.map((t) => (t.id === idOf(106) ? { ...t, earliest_finish: "2026-11-09" } : t)) }, idOf).includes("106:2026-11-06..2026-11-09"), "a span that ignores the weekend is named");
check(forecastMismatches({ label: "Baseline plan", available: false, reasons: ["no_start"] }, idOf)[0].startsWith("available=false"), "an unavailable forecast is a mismatch");

// ---- limited plans ----
const na = { label: "Baseline plan", available: false, reasons: ["not_available"], explanation: "x" };
check(notAvailableOk(na) && !notAvailableOk({ ...na, plan_revision: 3 }) && !notAvailableOk({ ...na, reasons: ["no_start"] }), "the not-available forecast has exactly its four keys and one reason");
check(limitedPlanProblems({ complete: false, tasks: [{ id: "a" }], edges: [], forecast: na }, ["a"]).length === 0, "a limited plan of one visible task passes");
{
  const p = limitedPlanProblems({ complete: true, plan_revision: 4, start: { date: "2026-11-02" }, tasks: [{ id: "a" }, { id: "b" }], edges: [{ predecessor: "c", successor: "a" }], forecast: { ...na, available: true } }, ["a"]);
  check(["complete=true", "revision shown", "start shown", "tasks beyond view=1", "edges outside=1", "forecast not the fixed not_available"].every((x) => p.includes(x)), "every way a limited plan can say too much is caught");
}

// ---- web wording ----
check(progressText(0, 0) === "No tasks in scope · 0 of 0 completed" && progressText(1, 8) === "1 of 8 completed · 13%" && progressText(1, 3) === "1 of 3 completed · 33%", "progress wording matches task-views.ts and task-progress.tsx");
check(inOrder("Planned\nBeing built\nYour review\nDone", STAGE_LABELS) && !inOrder("Done Planned Being built Your review", STAGE_LABELS), "stage order is checked");
check(noPageOverflow({ scrollWidth: 375, clientWidth: 375 }) && noPageOverflow({ scrollWidth: 376, clientWidth: 375 }) && !noPageOverflow({ scrollWidth: 420, clientWidth: 375 }) && !noPageOverflow({}), "a page wider than the screen is overflow, with a pixel of slack");

// ---- the tally ----
{
  const lines = [];
  const t = new Tally((line) => lines.push(line));
  t.rec("TP-01", "a", true, "x");
  t.rec("TP-11", "b", null, "y");
  check(t.exitCode() === 0 && t.exitCode(1) === 1 && t.exitCode(0, true) === 1, "a clean run exits 0; a failed clean-up or a stop exits 1");
  await t.step("TP-03", "c", async () => {
    throw new Error("boom");
  });
  check(t.exitCode() === 1 && lines.at(-1).startsWith("FAIL TP-03 c :: error: boom"), "an error in a step is that check's failure");
  const by = t.byCheck();
  check([...CHECKS, ...EXTRA_CHECKS].every((id) => id in by) && CHECKS.length === 12 && by["TP-01"].pass === 1 && by["TP-11"].not_run === 1, "the tally lists every acceptance check, run or not");
}

// ---- the script ----
const script = join(here, "task-planning-staging.mjs");
const source = readFileSync(script, "utf8");
const uses = source.match(/taken\.secret/g) ?? [];
check(uses.length === 1 && /authorization: `Bearer \$\{taken\.secret\}`/.test(source), "the script uses the secret only in the test sign-up header");
check(!/console\.(log|error)\([^)]*secret/i.test(source) && !/log\([^)]*taken/.test(source), "the script never logs the secret");
check(!/process\.env\.PODSTER_E2E_SIGNUP_SECRET/.test(source), "the script reads the secret only through takeSecret");
check(/sign-up\/e2e", \{ method: "POST", [^\n]*, retry: false \}\)/.test(source) && /budget\.take\(\)/.test(source), "sign-up never waits out a 429 and always spends the budget");
// Its browser's environment is child-env-selftest.mjs's to check: that self-test reads every script here for launches.
const run = (args, env) => spawnSync(process.execPath, [script, ...args], { cwd: here, env: childEnv({}, env), encoding: "utf8", timeout: 15_000 });
const help = run(["--help"], process.env);
check(help.status === 0 && /usage/i.test(help.stdout), "--help prints the usage and exits 0");
const noSecret = run([], process.env);
check(noSecret.status === 2 && /no sign-up secret/.test(noSecret.stderr) && noSecret.stdout === "", "without a secret it exits 2 before sending anything");
const option = run(["--only", "TP-01"], process.env);
check(option.status === 2 && /takes no options/.test(option.stderr), "an option exits 2 before anything");

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
