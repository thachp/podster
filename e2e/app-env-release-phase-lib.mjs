// The parts of the app env release phase (app-env-release-phase.mjs) that touch nothing: its plan, its own tally, the
// app it releases, how it judges the app's answers and its time guard. Kept apart so m6-code-app-staging-selftest.mjs
// can check them without a network, a secret or the e2e packages.
//
// The phase covers APP-ENV.md section 12's cases that need a release (docs/app-env-staging-report.md, "Not run"): ENV-01,
// ENV-05, ENV-06, ENV-08's plain case, ENV-09 and what of ENV-11 can be read from outside. It runs inside
// m6-code-app-staging.mjs, during M6-CX1's wait for the store's deletion, in two rooms of its own, so it uses neither
// the main room's uploads nor any sign-up of its own. Its tally is printed on its own line, so a failure elsewhere in the
// run never hides it.
import { RELEASE_DIRECTORY } from "./m6-release-staging-lib.mjs";

/** The one variable the phase sets. Its values are random test strings, scrubbed from the output, never printed. */
export const ENV_NAME = "QA_GREETING";

/**
 * The phase's cases, in the order they run. `notRunHere` cases can't be shown from outside: they always say NOT RUN,
 * with why, and don't change the exit code. Every other case must pass; one not run (out of time, or stopped) counts as
 * not shown.
 */
export const ENV_PLAN = [
  ["ENV-01", "Room E1 (public, an app with code that answers its variable): the owner sets a plain variable, a release is asked for and approved with its env_version, and the served app answers the value, with exactly that one binding name"],
  ["ENV-06", "Room E1: the value changes and no release follows; the live app still answers the old value"],
  ["ENV-05a", "Room E1: a value changes between request and approval. Approving with the new version is refused 409 release_env_changed and writes nothing; approving with the version shown ends the release failed release_env_changed; nothing is uploaded, and the app still answers the old value"],
  ["ENV-05b", "A value changes between approval and upload", { notRunHere: "the window between approval and upload has no seam a test person can time from outside" }],
  ["ENV-08", "Room E1, the plain case: a second release (the room's 2nd upload) serves the new value; a rollback to the first release names the variable in rollback_env.changed_since, is approved, switches back with no upload, and the app answers the old value again"],
  ["ENV-09", "Room E2 (public, a static site): a static release in a room with a variable is served; the room records its script static with no store, getAppEnv's live part says static and given nothing, and no module answers on its host"],
  ["ENV-11a", "Room E2: the owner deletes the room; it answers 404 workspace_not_found, its variables' read too, and its host answers the content Worker's not found"],
  ["ENV-11b", "Rows erased and scripts deleted, confirmed by Cloudflare's read", { notRunHere: "the rows are erased 7 days after the delete, and a script read needs a Cloudflare token the staging-e2e environment doesn't hold" }],
].map(([id, title, flags = {}]) => ({ id, title, notRunHere: flags.notRunHere ?? null }));

const LABELS = { pass: "PASS", fail: "FAIL", notRun: "NOT RUN" };

/** The phase's results by ID, printed as they come: PASS, FAIL or NOT RUN. One per planned case, and no other. */
export class EnvResults {
  results = [];
  #say;
  #known;

  constructor(plan = ENV_PLAN, say = console.log) {
    this.#known = new Map(plan.map((entry) => [entry.id, entry]));
    this.#say = say;
  }

  add(id, status, detail = "") {
    const entry = this.#known.get(id);
    if (!entry) throw new Error(`${id} isn't in the env plan`);
    if (this.has(id)) throw new Error(`${id} already has a result`);
    if (!LABELS[status]) throw new Error(`${status} isn't a result`);
    if (entry.notRunHere && status !== "notRun") throw new Error(`${id} can't be run here`);
    this.results.push({ id, status, detail });
    this.#say(`${LABELS[status]} ${id.padEnd(7)} ${entry.title}${detail ? `\n             ${detail}` : ""}`);
  }

  has(id) {
    return this.results.some((r) => r.id === id);
  }

  passed(id) {
    return this.results.some((r) => r.id === id && r.status === "pass");
  }

  /** The phase's own tally line. */
  tally() {
    const count = (status) => this.results.filter((r) => r.status === status).length;
    return `ENV: ${count("pass")} passed, ${count("fail")} failed, ${count("notRun")} not run`;
  }
}

/**
 * The phase's part of the exit code: 1 when a case failed or a case that can be run here has no pass (not run for want
 * of time, or stopped), else 0. `notRunHere` cases never count.
 */
export function envOutcome(results, plan = ENV_PLAN) {
  const status = new Map(results.results.map((r) => [r.id, r.status]));
  const judged = plan.filter((entry) => !entry.notRunHere);
  const failed = judged.filter((entry) => status.get(entry.id) === "fail").map((entry) => entry.id);
  const unshown = judged.filter((entry) => status.get(entry.id) !== "pass").map((entry) => entry.id);
  return { code: unshown.length ? 1 : 0, failed, unshown };
}

// ---- time ----

/**
 * The run's budget from its own start, of the workflow's 60-minute job timeout: the job's checkout, npm ci and self-test
 * come before it, and the run's clean-up after.
 */
export const RUN_BUDGET_MS = 52 * 60_000;
/**
 * A case starts only with at least this much of the budget left. The longest, ENV-08, waits for two releases (300 s each)
 * and the host twice (180 s each): 16 minutes, and a minute of requests.
 */
export const CASE_NEEDS_MS = 17 * 60_000;
/**
 * When the run stops itself, from its own start, whatever it is doing: early enough that its clean-up (release off, rooms
 * private, grants taken back, the agent disconnected) still runs inside the workflow's 60-minute job, after the job's
 * checkout, npm ci and self-test.
 */
export const HARD_STOP_MS = 54 * 60_000;
export const HARD_STOP_WHY = "stopped at the run's deadline, so its clean-up runs inside the job's 60 minutes";

/** How long from now until the run must stop itself (0 when it is already past). */
export const hardStopIn = (startedMs, nowMs, stopMs = HARD_STOP_MS) => Math.max(0, startedMs + stopMs - nowMs);

/** Why a case can't start now, or null: less than CASE_NEEDS_MS of the run's budget is left. */
export function outOfTime(startedMs, nowMs, budgetMs = RUN_BUDGET_MS, needsMs = CASE_NEEDS_MS) {
  const left = startedMs + budgetMs - nowMs;
  return left < needsMs ? `not run, out of time: ${Math.max(0, Math.round(left / 60_000))} min of the run's ${budgetMs / 60_000}-minute budget left, and a case needs ${needsMs / 60_000}` : null;
}

// ---- the apps ----

/** Room E1's manifest: the entry module and no store, so the phase makes no database. */
export const ENV_MANIFEST = { main: "index.js", store: false };

/**
 * Room E1's module, as committed: plain JavaScript with no value in it, since the repository is public. `/api/env`
 * answers the variable's value and its bindings' names; every other path answers JSON naming the module. `tag` says
 * which run's module gave an answer.
 */
export function envModuleSource(tag) {
  if (!/^[a-z0-9-]{1,40}$/.test(tag)) throw new Error("not a tag");
  return String.raw`const TAG = ${JSON.stringify(tag)};
const json = (value) => new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } });
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Only the names the phase checks are answered; any other binding is only counted.
    const all = Object.keys(env || {});
    const names = all.filter((name) => name === ${JSON.stringify(ENV_NAME)}).sort();
    const base = { from: "module", tag: TAG, path: url.pathname, names, others: all.length - names.length };
    if (url.pathname === "/api/env") {
      const value = env ? env[${JSON.stringify(ENV_NAME)}] : undefined;
      return json({ ...base, value: typeof value === "string" ? value : null });
    }
    return json(base);
  },
};
`;
}

/** Room E1's files, by path in the repository: a page, the manifest and the module, under the release directory. */
export function envAppFiles(tag) {
  return {
    [`${RELEASE_DIRECTORY}/index.html`]: "<!doctype html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><title>Env</title></head><body><h1>Env</h1></body></html>\n",
    [`${RELEASE_DIRECTORY}/podster-app.json`]: `${JSON.stringify(ENV_MANIFEST)}\n`,
    [`${RELEASE_DIRECTORY}/worker/index.js`]: envModuleSource(tag),
  };
}

/** The module's `/api/env` answer, `{ value, names, others }`, or null when the body isn't one from this run's module. */
export function envAnswer(body, tag) {
  try {
    const parsed = JSON.parse(body);
    if (parsed?.from !== "module" || parsed.tag !== tag || parsed.path !== "/api/env" || !Array.isArray(parsed.names) || !Number.isInteger(parsed.others)) return null;
    return { value: typeof parsed.value === "string" ? parsed.value : null, names: parsed.names, others: parsed.others };
  } catch {
    return null;
  }
}

/**
 * What an answer says about the value, as a word safe to print: `expected`, `other` (another value, or none), or
 * `no-module` (no answer from this run's module). Never the value itself.
 */
export function envAnswerState(answer, expected) {
  if (!answer) return "no-module";
  return answer.value === expected ? "expected" : "other";
}

/** A random test value: shaped as no credential is, long enough for the run's scrub. */
export const testValue = (bytes) => `qa-${Buffer.from(bytes).toString("hex")}`;

/** Whether a list of names is exactly `names`, in any order. */
export const sameNames = (got, names) => Array.isArray(got) && JSON.stringify([...got].sort()) === JSON.stringify([...names].sort());
/** Whether an `env_changes` or `live.changes` object names nothing. */
export const noChanges = (changes) => !!changes && ["added", "changed", "removed"].every((k) => (changes[k] ?? []).length === 0);
