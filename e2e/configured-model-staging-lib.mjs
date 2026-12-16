// The parts of the configured-model staging run (configured-model-staging.mjs, CONFIGURED-MODEL.md's CM-01 to CM-08) that
// need no network, so configured-model-staging-selftest.mjs can check them: its arguments, the sign-up secret's handling and
// budget, how a 429 on sign-up stops the run, where Runner's own reporter is loaded from, the poller Runner's reporter is
// driven through, what a stored record must look like, how a leak of the model is found without printing it, what the
// Sheet's text must say, and how results become a per-check tally and an exit code. It imports nothing that reaches the
// network.
import { existsSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { codeOf, refusedOutright, takeSecret as takeIdeasSecret } from "./ideas-919-staging-lib.mjs";

export { codeOf, refusedOutright };

export const STAGING = "https://gateway-staging.podster.dev";
export const STAGING_APP = "https://app-staging.podster.dev";
export const SECRET_ENV = "PODSTER_E2E_SIGNUP_SECRET";
/** Optional: a folder holding Runner's published build (`build/core/configured-model.js`), so its own reporter sends. */
export const RUNNER_BUILD_ENV = "PODSTER_RUNNER_BUILD";
/** The architect's limit for this run (2026-12-16): at most this many new test sign-ups, counting every attempt. */
export const MAX_SIGNUPS = 8;
/** The acceptance checks, in CONFIGURED-MODEL.md section 11's order. */
export const CHECKS = ["CM-01", "CM-02", "CM-03", "CM-04", "CM-05", "CM-06", "CM-07", "CM-08"];
/** Checks outside section 11's table: an identical report (section 6), an empty one (section 2), an unknown field, the web. */
export const EXTRA_CHECKS = ["same-again", "clear", "unknown-field", "web", "cleanup"];
/** What Runner's profiles name (claude-profile.ts, openai-profile.ts); the run checks the build it loads says the same. */
export const PROFILES = { claude_agent_sdk: { provider: "anthropic", model: "claude-haiku-5-5" }, openai_agents: { provider: "openai", model: "gpt-6-luna" } };
/** The API's touch interval: an identical report moves `reported_at` only this long after the last (core's TOUCH_INTERVAL_MS). */
export const TOUCH_INTERVAL_MS = 60_000;

export const USAGE = `usage: ${SECRET_ENV}=... [${RUNNER_BUILD_ENV}=<folder>] node configured-model-staging.mjs

Runs CONFIGURED-MODEL.md's acceptance checks CM-01 to CM-08 against staging, as far as staging allows, with new test
people and agents: at most ${MAX_SIGNUPS} sign-ups, and a 429 on sign-up stops the run and prints its Retry-After. Each
Runner pairing is made as Runner makes it (the owner starts it, this script redeems the code with its own key and the
owner activates it); no Runner process runs and no machine state is read. With ${RUNNER_BUILD_ENV} naming a folder that
holds a Runner build (build/core/configured-model.js), Runner's own reporter sends the report; without it, the script
calls set_configured_model as the paired credential and says so. It then deletes its room, disconnects every agent and
signs the people out. Output: IDs, statuses, codes, counts, times and booleans only; a model or secret-shaped value is
never printed. Web checks use Playwright with child-env.mjs's environment.

It takes no options. Exit 0 when every check that ran passed; 1 when a check failed or errored, a sign-up was refused, or
a clean-up step failed; 2 for a bad argument, no sign-up secret or an unusable ${RUNNER_BUILD_ENV}. Checks that can't run
on staging ("not run") don't change it.`;

/** `{ help }`, `{ error }` or `{}`: the run takes no options, so anything but --help is refused before anything is sent. */
export function parseArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  if (argv.length > 0) return { error: `configured-model-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help` };
  return {};
}

/** Takes the sign-up secret out of `env`, so no child process or later read can see it. The error never carries the value. */
export const takeSecret = (env) => takeIdeasSecret(env);

/**
 * Where Runner's reporter comes from: `{ url }` for `build/core/configured-model.js` under the folder `env` names, `{ none }`
 * when it names none (the script then calls the capability itself), or `{ error }` for a folder that isn't usable. The
 * folder must be absolute, so the module is never looked for relative to wherever the run started.
 */
export function runnerBuild(env) {
  const dir = env[RUNNER_BUILD_ENV];
  if (dir === undefined || dir === "") return { none: true };
  if (!isAbsolute(dir)) return { error: `${RUNNER_BUILD_ENV} must be an absolute folder` };
  const file = join(dir, "build", "core", "configured-model.js");
  const errors = join(dir, "build", "core", "errors.js");
  if (!existsSync(file) || !statSync(file).isFile() || !existsSync(errors)) return { error: `${RUNNER_BUILD_ENV} holds no build/core/configured-model.js and errors.js` };
  return { url: pathToFileURL(file).href, errorsUrl: pathToFileURL(errors).href, packageJson: join(dir, "package.json") };
}

/**
 * What a test sign-up's answer means for the run. A 429 stops it, saying only the status and Retry-After, because waiting
 * out the deployment's sign-up limit could take a day and would spend tomorrow's quota. Anything else but 200 is an error.
 */
export function signUpVerdict(status, retryAfter) {
  if (status === 200) return { ok: true };
  if (status === 429) return { stop: true, message: `test sign-up refused 429; Retry-After ${retryAfter === null || retryAfter === undefined || retryAfter === "" ? "absent" : /^\d+$/.test(String(retryAfter)) ? `${retryAfter}s` : "unreadable"}. Stopping before anything else is made.` };
  return { error: `test sign-up answered ${status}` };
}

/** Counts sign-up attempts, so the run can't pass the architect's limit even if a step is repeated. */
export class SignUpBudget {
  used = 0;
  constructor(limit = MAX_SIGNUPS) {
    this.limit = limit;
  }
  take() {
    if (this.used >= this.limit) throw new Error(`sign-up budget of ${this.limit} spent`);
    this.used += 1;
  }
}

/** The capability's grants as Runner's poller reads them (poller.ts `granted`): the stored connection's active grants. */
export function grantedFrom(connection) {
  return new Set((connection?.capabilityGrants ?? []).filter((grant) => grant?.status === "active").map((grant) => grant.capability));
}

/**
 * The poller Runner's `ConfiguredModelReporter` is driven through: `granted` as Runner's poller reads it from the stored
 * connection, and `request` through the paired agent's own Agent Auth credential, throwing Runner's own `GatewayError` with
 * the refusal's status and code, as Runner's connection does. `execute(capability, args)` answers `{ ok, status, data, code }`.
 */
export function reporterPoller({ agentId, storage, pluginId, execute, GatewayError }) {
  return {
    agentId,
    async granted() {
      return grantedFrom(await storage.getAgentConnection(pluginId));
    },
    async request(capability, args) {
      const answer = await execute(capability, args);
      if (answer.ok) return answer.data;
      throw new GatewayError(answer.status ?? 0, codeOf(answer).replace(/^~/, ""));
    },
  };
}

/** A log for Runner's reporter that keeps only the event, outcome and code (never the agent ID, which the run prints itself). */
export function reporterLog(sink) {
  return (event, outcome, fields = {}) => sink.push({ event, outcome, ...(typeof fields.code === "string" ? { code: fields.code } : {}) });
}

/**
 * Everything about a stored record that differs from the expected report, as short value-free strings; empty means it
 * matches. `version` must be null (Runner sends none), `source` runner, and both times whole milliseconds.
 */
export function recordProblems(record, expected) {
  if (record === null) return ["null"];
  if (!record || typeof record !== "object") return [`not an object (${typeof record})`];
  const out = [];
  const keys = Object.keys(record).sort().join(",");
  if (keys !== "changed_at,model,provider,reported_at,source,version") out.push(`keys=${keys.split(",").length}`);
  if (record.provider !== expected.provider) out.push("provider");
  if (record.model !== expected.model) out.push("model");
  if (record.version !== (expected.version ?? null)) out.push("version");
  if (record.source !== "runner") out.push("source");
  if (!Number.isSafeInteger(record.reported_at) || record.reported_at <= 0) out.push("reported_at");
  if (!Number.isSafeInteger(record.changed_at) || record.changed_at <= 0 || record.changed_at > record.reported_at) out.push("changed_at");
  return out;
}

/**
 * The names (never the values) of what a read carries that only `getAgent` may: the `configured_model` key at any depth,
 * or any of the reported model names anywhere in its text.
 */
export function leaks(value, models = Object.values(PROFILES).map((p) => p.model)) {
  const found = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      for (const [k, inner] of Object.entries(v)) {
        if (k === "configured_model" && !found.includes("configured_model")) found.push("configured_model");
        walk(inner);
      }
    }
  };
  walk(value);
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  models.forEach((model, at) => {
    if (text.includes(model)) found.push(`model#${at}`);
  });
  return found;
}

/** A secret-shaped model, made at run time so no such string sits in the repository. Valid in the model pattern. */
export function secretShapedModel(random) {
  return `sk-ant-api03-${random(22)}`;
}

/** The Sheet's row text for each state (apps/web configured-model.tsx), and whether a page's text shows it. */
export const SHEET = {
  heading: "Configured model (self-reported)",
  notReported: "Not reported",
  versionNotReported: "version not reported",
  reportedBy: "Reported by its Runner,",
  help: "What this agent's Runner says it's set up to use. It isn't proof of what any task ran on.",
  failed: "Couldn't load",
};
/** The reported state as the Sheet words it: "Anthropic · claude-haiku-5-5 · version not reported" and "Reported by its Runner". */
export function sheetShowsReported(text, label, model) {
  const flat = text.replace(/\s+/g, " ");
  return flat.includes(`${label} · ${model}`) && flat.includes(SHEET.versionNotReported) && flat.includes(SHEET.reportedBy) && flat.includes(SHEET.help) && !flat.includes(SHEET.failed);
}
export function sheetShowsNotReported(text, models = Object.values(PROFILES).map((p) => p.model)) {
  const flat = text.replace(/\s+/g, " ");
  return flat.includes(SHEET.heading) && flat.includes(SHEET.notReported) && !flat.includes(SHEET.reportedBy) && !flat.includes(SHEET.failed) && models.every((m) => !flat.includes(m));
}

/** Results, recorded as they come, and the run's tally per check and exit code. */
export class Tally {
  results = [];
  constructor(log = console.log) {
    this.log = log;
  }
  /** `pass` is true, false or null (can't run here); `detail` is IDs, codes, counts, times and booleans only. */
  rec(id, name, pass, detail) {
    const state = pass === null ? "not_run" : pass ? "pass" : "fail";
    this.results.push({ id, name, pass: state, detail });
    this.log(`${state === "not_run" ? "NOT RUN" : state === "pass" ? "PASS" : "FAIL"} ${id} ${name} :: ${detail}`);
  }
  /** One step: an error it throws is a failure of that check, named by its message's first 200 characters. */
  async step(id, name, fn, Stop) {
    try {
      await fn();
    } catch (error) {
      if (Stop && error instanceof Stop) throw error;
      this.rec(id, name, false, `error: ${String(error?.message ?? error).slice(0, 200)}`);
    }
  }
  counts() {
    const n = (state) => this.results.filter((r) => r.pass === state).length;
    return { pass: n("pass"), fail: n("fail"), not_run: n("not_run") };
  }
  byCheck() {
    const out = {};
    for (const id of [...CHECKS, ...EXTRA_CHECKS, ...this.results.map((r) => r.id)]) out[id] ??= { pass: 0, fail: 0, not_run: 0 };
    for (const r of this.results) out[r.id][r.pass] += 1;
    return out;
  }
  /** 1 when a check failed or errored, the run was stopped, or a clean-up step failed; otherwise 0. "Not run" changes nothing. */
  exitCode(cleanupFailures = 0, stopped = false) {
    return this.counts().fail > 0 || cleanupFailures > 0 || stopped ? 1 : 0;
  }
}
