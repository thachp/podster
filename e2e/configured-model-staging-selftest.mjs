// Checks the parts of the configured-model staging run (configured-model-staging.mjs) that need no network: its arguments,
// how it takes the sign-up secret, its sign-up budget and how a 429 stops it, where Runner's reporter is loaded from, the
// poller that reporter is driven through (grants read as Runner's poller reads them, refusals as Runner's GatewayError),
// what a stored record must be, how a leak is found without printing it, the Sheet's wording, the tally and exit code,
// and that the script refuses to start without a secret, with an option or with an unusable Runner build, before anything
// is sent.
//
//   node configured-model-staging-selftest.mjs
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "./child-env.mjs";
import { CHECKS, EXTRA_CHECKS, leaks, MAX_SIGNUPS, parseArgs, PROFILES, recordProblems, reporterLog, reporterPoller, RUNNER_BUILD_ENV, runnerBuild, SECRET_ENV, secretShapedModel, sheetShowsNotReported, sheetShowsReported, SignUpBudget, signUpVerdict, takeSecret, Tally } from "./configured-model-staging-lib.mjs";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: node configured-model-staging-selftest.mjs

Checks the configured-model staging run without the network: arguments, the secret's handling, the sign-up budget and
429 stop, the Runner build path, the reporter's poller, record and leak checks, the Sheet's wording, the tally and exit
code, and that the script refuses to start without a secret. It takes no options and sends nothing.`);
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
check(typeof parseArgs(["--only", "CM-01"]).error === "string", "any option is refused: the checks build on each other");
{
  const env = { [SECRET_ENV]: "  s3cret-value  ", OTHER: "1" };
  const taken = takeSecret(env);
  check(taken.secret === "s3cret-value" && !(SECRET_ENV in env) && env.OTHER === "1", "the secret is taken out of the environment, trimmed");
  check(typeof takeSecret({}).error === "string" && !takeSecret({ [SECRET_ENV]: " x " }).error, "no secret is an error; a set one isn't");
  check(!(SECRET_ENV in childEnv({}, { [SECRET_ENV]: "x", PATH: "/bin" })), "child-env.mjs never passes the secret on");
}

// ---- sign-ups ----
check(MAX_SIGNUPS === 8, "the run's sign-up limit is the architect's 8");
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
  check(threw && b.used === 2, "the budget refuses a sign-up past its limit");
}

// ---- the Runner build ----
const scratch = mkdtempSync(join(tmpdir(), "cm-selftest-"));
try {
  check(runnerBuild({}).none === true && runnerBuild({ [RUNNER_BUILD_ENV]: "" }).none === true, "no Runner build named: the run calls the capability itself");
  check(typeof runnerBuild({ [RUNNER_BUILD_ENV]: "relative/dir" }).error === "string", "a relative folder is refused");
  check(typeof runnerBuild({ [RUNNER_BUILD_ENV]: scratch }).error === "string", "a folder without the build is refused");
  mkdirSync(join(scratch, "build", "core"), { recursive: true });
  writeFileSync(join(scratch, "build", "core", "configured-model.js"), "export {};\n");
  writeFileSync(join(scratch, "build", "core", "errors.js"), "export {};\n");
  const found = runnerBuild({ [RUNNER_BUILD_ENV]: scratch });
  check(found.url?.startsWith("file://") && found.url.endsWith("/build/core/configured-model.js") && found.errorsUrl?.endsWith("/build/core/errors.js"), "a folder with the build gives its module URLs");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// ---- the reporter's poller ----
{
  class GatewayError extends Error {
    constructor(status, code) {
      super(code);
      Object.assign(this, { status, code });
    }
  }
  const storage = { getAgentConnection: async (id) => (id === "plg_1" ? { capabilityGrants: [{ capability: "set_configured_model", status: "active" }, { capability: "get_task", status: "pending" }] } : null) };
  const sent = [];
  const answers = [{ ok: true, status: 200, data: { configured_model: { provider: "anthropic" } } }, { ok: false, status: 403, code: '{"error":{"code":"not_allowed"}}' }];
  const poller = reporterPoller({ agentId: "agt_1", storage, pluginId: "plg_1", execute: async (c, a) => (sent.push([c, a]), answers.shift()), GatewayError });
  const granted = await poller.granted();
  check(poller.agentId === "agt_1" && granted.has("set_configured_model") && !granted.has("get_task"), "granted() holds only the stored connection's active grants, as Runner's poller reads them");
  const none = reporterPoller({ agentId: "a", storage, pluginId: "plg_other", execute: async () => ({ ok: true }), GatewayError });
  check((await none.granted()).size === 0, "no stored connection holds nothing");
  const data = await poller.request("set_configured_model", { provider: "anthropic", model: "m" });
  check(data?.configured_model?.provider === "anthropic" && sent[0][0] === "set_configured_model", "an answer gives back its data, through the agent's own credential");
  let error = null;
  try {
    await poller.request("set_configured_model", {});
  } catch (e) {
    error = e;
  }
  check(error instanceof GatewayError && error.status === 403 && error.code === "not_allowed", "a refusal throws Runner's GatewayError with its status and bare code");
  const sink = [];
  const logFn = reporterLog(sink);
  logFn("runner.configured_model", "skipped", { agent: "agt_secretless", code: "pair_again_for_configured_model" });
  logFn("runner.configured_model", "reported", { agent: "agt_x" });
  check(JSON.stringify(sink) === JSON.stringify([{ event: "runner.configured_model", outcome: "skipped", code: "pair_again_for_configured_model" }, { event: "runner.configured_model", outcome: "reported" }]), "the reporter's log keeps the event, outcome and code only");
}

// ---- records and leaks ----
{
  const good = { provider: "anthropic", model: PROFILES.claude_agent_sdk.model, version: null, source: "runner", reported_at: 2000, changed_at: 1000 };
  check(recordProblems(good, PROFILES.claude_agent_sdk).length === 0, "a Runner report's record matches");
  check(recordProblems(null, PROFILES.claude_agent_sdk)[0] === "null", "null is Not reported, not a match");
  check(recordProblems({ ...good, version: "1" }, PROFILES.claude_agent_sdk).includes("version"), "a version where Runner sends none is a problem");
  check(recordProblems({ ...good, source: "mcp" }, PROFILES.claude_agent_sdk).includes("source"), "a source other than runner is a problem");
  check(recordProblems({ ...good, changed_at: 3000 }, PROFILES.claude_agent_sdk).includes("changed_at"), "changed_at after reported_at is a problem");
  check(recordProblems({ ...good, extra: 1 }, PROFILES.claude_agent_sdk).some((p) => p.startsWith("keys=")), "an extra key is a problem");
  check(recordProblems(good, PROFILES.openai_agents).includes("provider"), "the other profile doesn't match");
  check(leaks({ a: [{ b: { configured_model: null } }] }).includes("configured_model"), "the field is found at any depth, even null");
  check(leaks({ note: `uses ${PROFILES.openai_agents.model} today` }).includes("model#1"), "a model name is found in text, by its index only");
  check(leaks("plain text").length === 0 && leaks(null).length === 0, "nothing found in a clean read");
  const s = secretShapedModel((n) => "A".repeat(n));
  check(/^[A-Za-z0-9._:-]{1,100}$/.test(s) && s.startsWith("sk-ant-"), "the secret-shaped model fits the model pattern, so only the secret check can refuse it");
}

// ---- the Sheet's wording ----
{
  const m = PROFILES.claude_agent_sdk.model;
  const reported = `Configured model (self-reported)\nAnthropic · ${m}\n · version not reported\nReported by its Runner, Dec 16, 3:04 PM UTC\nWhat this agent's Runner says it's set up to use. It isn't proof of what any task ran on.`;
  check(sheetShowsReported(reported, "Anthropic", m), "the reported row is recognized");
  check(!sheetShowsReported(reported.replace("version not reported", "1.0"), "Anthropic", m), "a version shown where none was sent isn't the reported state");
  check(!sheetShowsReported(`${reported}\nCouldn't load`, "Anthropic", m), "Couldn't load beside it isn't the reported state");
  const none = "Configured model (self-reported)\nNot reported\nIts Runner reports one when its first run starts after pairing with this feature on.";
  check(sheetShowsNotReported(none) && !sheetShowsNotReported(reported) && !sheetShowsNotReported("Configured model (self-reported)\nCouldn't load"), "Not reported is recognized, and neither a report nor Couldn't load passes for it");
}

// ---- tally and exit code ----
{
  const lines = [];
  const t = new Tally((line) => lines.push(line));
  t.rec("CM-01", "a", true, "d");
  t.rec("CM-06", "b", null, "not here");
  check(t.exitCode() === 0 && lines[1].startsWith("NOT RUN"), "a not-run check leaves the exit code at 0");
  check(t.exitCode(1) === 1 && t.exitCode(0, true) === 1, "a clean-up failure or a stop is exit 1");
  await t.step("CM-02", "c", async () => {
    throw new Error("boom");
  });
  check(t.counts().fail === 1 && t.exitCode() === 1, "a step that throws is a failure");
  class Stop extends Error {}
  let rethrown = false;
  try {
    await t.step("CM-03", "d", async () => {
      throw new Stop("x");
    }, Stop);
  } catch (e) {
    rethrown = e instanceof Stop;
  }
  check(rethrown && t.counts().fail === 1, "a Stop passes through a step uncounted");
  const by = t.byCheck();
  check([...CHECKS, ...EXTRA_CHECKS].every((id) => by[id]) && by["CM-01"].pass === 1 && by["CM-06"].not_run === 1, "the tally lists every check, run or not");
}

// ---- the script refuses before sending anything ----
const script = join(here, "configured-model-staging.mjs");
const run = (args, env) => spawnSync(process.execPath, [script, ...args], { cwd: here, env: childEnv(env), encoding: "utf8", timeout: 15_000 });
const help = run(["--help"], {});
check(help.status === 0 && /usage/i.test(help.stdout), "--help prints the usage and exits 0");
const noSecret = run([], {});
check(noSecret.status === 2 && /no sign-up secret/.test(noSecret.stderr), "without a secret it exits 2 before sending anything");
const option = run(["--only", "CM-01"], {});
check(option.status === 2 && /takes no options/.test(option.stderr), "an option exits 2 before anything");

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
console.log("\nall passed");
