// The parts of the task-planning staging run (task-planning-staging.mjs, TASK-PLANNING.md's TP-01 to TP-12 and the cycles in
// CYCLES.md) that need no network, so task-planning-staging-selftest.mjs can check them: its arguments, the sign-up secret's
// handling and budget, how a 429 on sign-up stops the run, the BIL-101 to BIL-108 fixture and the forecast it must give,
// what a limited viewer's plan may hold, the progress wording the web must show, and how results become a per-check tally
// and an exit code. It imports nothing that reaches the network.
import { codeOf, refusedOutright, takeSecret as takeIdeasSecret } from "./ideas-919-staging-lib.mjs";

export { codeOf, refusedOutright };

export const STAGING = "https://gateway-staging.podster.dev";
export const STAGING_APP = "https://app-staging.podster.dev";
export const SECRET_ENV = "PODSTER_E2E_SIGNUP_SECRET";
/** The architect's limit for this run (2026-12-15): at most this many new test sign-ups, counting every attempt. */
export const MAX_SIGNUPS = 10;
/** The acceptance checks, in TASK-PLANNING.md's order. */
export const CHECKS = ["TP-01", "TP-02", "TP-03", "TP-04", "TP-05", "TP-06", "TP-07", "TP-08", "TP-09", "TP-10", "TP-11", "TP-12"];
/** Cycles (CYCLES.md), which TP-01 to TP-12 don't name: off by default, switched on in the room's settings, then used. */
export const EXTRA_CHECKS = ["cycles"];

export const USAGE = `usage: ${SECRET_ENV}=... node task-planning-staging.mjs

Runs TASK-PLANNING.md's acceptance checks TP-01 to TP-12, and the room's cycles (CYCLES.md), against staging with new
test people and MCP agents: at most ${MAX_SIGNUPS} sign-ups, and a 429 on sign-up stops the run and prints its Retry-After.
It then deletes its rooms, disconnects the agents and signs the people out. Output: IDs, keys, statuses, codes, counts,
dates and booleans only; every task title is a random marker that is never printed. Web checks use Playwright with
child-env.mjs's environment.

It takes no options. Exit 0 when every check that ran passed; 1 when a check failed or errored, a sign-up was refused, or
a clean-up step failed; 2 for a bad argument or no sign-up secret. Checks that can't run on staging ("not run") don't
change it.`;

/** `{ help }`, `{ error }` or `{}`: the run takes no options, so anything but --help is refused before anything is sent. */
export function parseArgs(argv) {
  if (argv.includes("--help") || argv.includes("-h")) return { help: true };
  if (argv.length > 0) return { error: `task-planning-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help` };
  return {};
}

/** Takes the sign-up secret out of `env`, so no child process or later read can see it. The error never carries the value. */
export const takeSecret = (env) => takeIdeasSecret(env);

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

/** Random markers, one per text the run writes, so a leak is found by search and the text is never printed. */
export class Markers {
  #values = {};
  constructor(random) {
    this.random = random;
  }
  make(name) {
    const value = `PLAN${name.toUpperCase()}${this.random()}`;
    this.#values[name] = value;
    return value;
  }
  get(name) {
    return this.#values[name];
  }
  /** The names (never the values) of the markers found anywhere in `value`. */
  hits(value, only) {
    const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
    return Object.entries(this.#values)
      .filter(([name]) => !only || only.includes(name))
      .filter(([, marker]) => text.includes(marker))
      .map(([name]) => name);
  }
}

/**
 * TASK-PLANNING.md's fixture (its "precise baseline example"): eight tasks, with each one's state, estimate and predecessors.
 * The room names its keys BIL-1 to BIL-8 in creation order; `n` is the spec's number, BIL-101 to BIL-108.
 */
export const FIXTURE = [
  { n: 101, status: "completed", days: 1, after: [] },
  { n: 102, status: "completed", days: 2, after: [] },
  { n: 103, status: "completed", days: 1, after: [101] },
  { n: 104, status: "submitted", days: 2, after: [103] },
  { n: 105, status: "accepted", days: 2, after: [102] },
  { n: 106, status: "accepted", days: 4, after: [104, 105] },
  { n: 107, status: "offered", days: 2, after: [106] },
  { n: 108, status: "open", days: 1, after: [106] },
];
export const FIXTURE_START = "2026-11-02";
/** The inclusive earliest spans the spec's table gives, and its finish, length and two tied critical paths. */
export const EXPECTED = {
  begins_on: "2026-11-02",
  finish_date: "2026-11-13",
  duration_days: 10,
  sum_of_estimates: 15,
  spans: { 101: ["2026-11-02", "2026-11-02"], 102: ["2026-11-02", "2026-11-03"], 103: ["2026-11-03", "2026-11-03"], 104: ["2026-11-04", "2026-11-05"], 105: ["2026-11-04", "2026-11-05"], 106: ["2026-11-06", "2026-11-11"], 107: ["2026-11-12", "2026-11-13"], 108: ["2026-11-12", "2026-11-12"] },
  slack: { 108: 1 },
  critical_paths: [
    [101, 103, 104, 106, 107],
    [102, 105, 106, 107],
  ],
};

/**
 * Everything about an available forecast that differs from the fixture's expected baseline, as short ID-free strings.
 * `idOf` maps a spec number to the task's ID. An empty list means it matches.
 */
export function forecastMismatches(forecast, idOf, expected = EXPECTED) {
  if (!forecast || forecast.available !== true) return [`available=${forecast?.available} reasons=${JSON.stringify(forecast?.reasons ?? null)}`];
  const out = [];
  if (forecast.label !== "Baseline plan") out.push("label");
  if (forecast.calendar !== "mon_fri") out.push(`calendar=${forecast.calendar}`);
  if (forecast.begins_on !== expected.begins_on) out.push(`begins_on=${forecast.begins_on}`);
  if (forecast.finish_date !== expected.finish_date) out.push(`finish=${forecast.finish_date}`);
  if (forecast.duration_days !== expected.duration_days) out.push(`duration=${forecast.duration_days}`);
  const byId = new Map((forecast.tasks ?? []).map((t) => [t.id, t]));
  for (const [n, [start, finish]] of Object.entries(expected.spans)) {
    const t = byId.get(idOf(Number(n)));
    if (!t) out.push(`${n}:missing`);
    else if (t.earliest_start !== start || t.earliest_finish !== finish) out.push(`${n}:${t.earliest_start}..${t.earliest_finish}`);
  }
  for (const [n, slack] of Object.entries(expected.slack)) {
    const t = byId.get(idOf(Number(n)));
    if (t && (t.slack_days !== slack || t.critical !== false)) out.push(`${n}:slack=${t.slack_days} critical=${t.critical}`);
  }
  const want = expected.critical_paths.map((path) => path.map(idOf).join(">")).sort();
  const got = (forecast.critical_paths ?? []).map((path) => path.join(">")).sort();
  if (JSON.stringify(want) !== JSON.stringify(got) || forecast.critical_paths_cut !== false) out.push(`critical_paths=${got.length} cut=${forecast.critical_paths_cut}`);
  if ((forecast.left_out ?? []).length !== 0) out.push(`left_out=${forecast.left_out.length}`);
  return out;
}

/** The forecast everyone who can't have one gets, whatever the room holds (PlanForecast's description). */
export const NOT_AVAILABLE_KEYS = ["available", "explanation", "label", "reasons"];
export const notAvailableOk = (forecast) => !!forecast && JSON.stringify(Object.keys(forecast).sort()) === JSON.stringify(NOT_AVAILABLE_KEYS) && forecast.available === false && JSON.stringify(forecast.reasons) === JSON.stringify(["not_available"]);

/**
 * A limited viewer's plan read: `complete` false, no revision or change time, no start, only tasks they may see, only edges
 * with both ends among them, and the one not-available forecast. Answers the problems found, as ID-free strings.
 */
export function limitedPlanProblems(plan, visible) {
  if (!plan || typeof plan !== "object") return ["no plan"];
  const out = [];
  if (plan.complete !== false) out.push(`complete=${plan.complete}`);
  if ("plan_revision" in plan || "plan_changed_at" in plan) out.push("revision shown");
  if (plan.start !== undefined && plan.start !== null) out.push("start shown");
  const ids = (plan.tasks ?? []).map((t) => t.id);
  const extra = ids.filter((id) => !visible.includes(id));
  if (extra.length > 0) out.push(`tasks beyond view=${extra.length}`);
  const outside = (plan.edges ?? []).filter((e) => !ids.includes(e.predecessor) || !ids.includes(e.successor));
  if (outside.length > 0) out.push(`edges outside=${outside.length}`);
  if (!notAvailableOk(plan.forecast)) out.push("forecast not the fixed not_available");
  return out;
}

/** The web's progress line (task-views.ts and task-progress.tsx): halves round up, and no tasks in scope has no percentage. */
export function progressText(completed, active) {
  if (active === 0) return "No tasks in scope · 0 of 0 completed";
  return `${completed} of ${active} completed · ${Math.floor((200 * completed + active) / (2 * active))}%`;
}

/** The Board's four stages, in order, then the optional Canceled (decision 263; task-views.ts STAGES). */
export const STAGE_LABELS = ["Planned", "Being built", "Your review", "Done"];

/** Whether the labels appear in this order in a page's text. */
export function inOrder(text, labels) {
  let at = -1;
  for (const label of labels) {
    const next = text.indexOf(label, at + 1);
    if (next < 0) return false;
    at = next;
  }
  return true;
}

/** A page's width measures: no page-wide sideways scroll means the document is no wider than the viewport (one pixel of slack). */
export const noPageOverflow = ({ scrollWidth, clientWidth }) => Number.isFinite(scrollWidth) && Number.isFinite(clientWidth) && scrollWidth <= clientWidth + 1;

/** Results, recorded as they come, and the run's tally per check and exit code. */
export class Tally {
  results = [];
  constructor(log = console.log) {
    this.log = log;
  }
  /** `pass` is true, false or null (can't run here); `detail` is IDs, codes, counts, dates and booleans only. */
  rec(id, name, pass, detail) {
    const state = pass === null ? "not_run" : pass ? "pass" : "fail";
    this.results.push({ id, name, pass: state, detail });
    this.log(`${state === "not_run" ? "NOT RUN" : state === "pass" ? "PASS" : "FAIL"} ${id} ${name} :: ${detail}`);
  }
  /** One step: an error it throws is a failure of that check, named by its message's first 200 characters. */
  async step(id, name, fn) {
    try {
      await fn();
    } catch (error) {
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
