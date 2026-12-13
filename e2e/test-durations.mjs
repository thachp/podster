// How long each API and gateway test took against its own time bound, read from vitest's JSON report after the suite
// runs in CI. Three bands:
//
// - within a third of its bound: fine;
// - over a third: a warning, as a `::warning::` annotation on the test's file, and exit 0. test-durations-allow.json is
//   the owed list of these, each with why it's slow and what would bring it down; a warning names that, or says the
//   test isn't on the list;
// - over two thirds: the step fails, listed or not. That leaves a slow runner room before a test times out.
//
// The ten slowest are printed either way, so a slow runner shows in the log before it turns into a timeout.
//
//   node test-durations.mjs --suite api --package apps/api --report FILE [--report FILE ...]
//   node test-durations.mjs --self-test
//
// A suite run in shards has one report per shard: give them all, and they're judged as one suite. Judged apart, each
// would call the owed list's entries for the other shards' tests stale.
//
// Each report is also looked at on its own, as one shard:
//
// - a report with no passed or failed test produced no durations, so nothing in it could be judged: the step fails;
// - a shard whose median test took at least STALL times the fastest shard's median ran on a stalled or slow runner
//   (2026-12-06, api-3 on main: about three times slow, with 21 s of worker silence). That's a warning naming the
//   shard, printed before the tests' own verdicts so a failure there reads as the runner's first. The shards' medians
//   are the baseline, since each run splits the suite again; on 2026-12-12 they were 552, 553 and 578 ms. A suite with
//   one report has nothing to compare with, so only its empty report is caught.
// - in a shard called stalled, a test over two thirds of its bound but not over the bound itself is let off: a warning
//   naming the test, its shard and why, not a failure (architect ruling 2026-12-13; on main's run 49149161682, api-2's
//   median was 2.2 times api-3's and its two failures were at 68% and 92%). A test over its whole bound still fails,
//   and vitest times it out anyway. Tests in shards not called stalled keep the rule above.
//
// Each test's bound is `meta.bound`, which apps/<package>/test/bound-meta.ts records from the test's own timeout (the
// config's testTimeout, or the one the test passes). A test that ran without one fails the step: the setup file is
// missing from the config, and nothing could be judged. Skipped and todo tests aren't judged.
//
// Exit codes: 0 when no test is over two thirds of its bound, outside a stalled shard's let-off (warnings included); 1 when one is, an entry is stale or
// malformed, a test has no bound, or a report has no test; 2 for a report or owed list that can't be read.
import { readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const ALLOW = join(here, "test-durations-allow.json");

/** Over this share of its bound, a test is warned about. */
export const WARN = 1 / 3;
/** Over this share of its bound, a test fails the step, whether it's on the owed list or not. */
export const FAIL = 2 / 3;
const JUDGED = new Set(["passed", "failed"]);
/** A shard whose median test took at least this many times the fastest shard's median is called stalled. */
export const STALL = 2;
/** The fastest shard's median is taken as at least this, so medians of a few milliseconds aren't called stalled. */
export const STALL_FLOOR_MS = 100;

/**
 * Every judged test in a vitest JSON report, as `{ file, test, status, ms, bound }`, `file` relative to the package. With
 * a `shard` label, each also carries `shard`.
 */
export function tests(report, packageDir, shard) {
  return report.testResults.flatMap((module) =>
    module.assertionResults
      .filter((result) => JUDGED.has(result.status))
      .map((result) => ({ file: relative(packageDir, module.name).split("\\").join("/"), test: result.fullName, status: result.status, ms: Math.round(result.duration ?? 0), bound: result.meta?.bound, ...(shard === undefined ? {} : { shard }) })),
  );
}

/** Several reports of one suite, one per shard, as one report. */
export function merged(reports) {
  return { testResults: reports.flatMap((report) => report.testResults) };
}

/** Each shard's name, test count and median test time: `[{ label, count, median }]`, median null for no tests. */
export function shards(reports, packageDir) {
  return reports.map(({ label, report }) => {
    const ms = tests(report, packageDir).map((t) => t.ms).sort((a, b) => a - b);
    const mid = ms.length >> 1;
    return { label, count: ms.length, median: ms.length ? (ms.length % 2 ? ms[mid] : Math.round((ms[mid - 1] + ms[mid]) / 2)) : null };
  });
}

/** The shards with no durations, and those whose median is STALL times the fastest one's or more, as `{ empty, stalled }`. */
export function stalls(found) {
  const empty = found.filter((s) => s.count === 0);
  const timed = found.filter((s) => s.count > 0);
  if (timed.length < 2) return { empty, stalled: [] };
  const fastest = timed.reduce((a, b) => (b.median < a.median ? b : a));
  const base = Math.max(fastest.median, STALL_FLOOR_MS);
  const stalled = timed.filter((s) => s !== fastest && s.median >= STALL * base).map((s) => ({ ...s, times: s.median / base, fastest }));
  return { empty, stalled };
}

/**
 * The failing tests split by the stalled shards: `{ failing, letOff }`. A test is let off when its shard is called
 * stalled and it took no more than its whole bound; any other failing test still fails.
 */
export function letOff(failing, stalled) {
  const slow = new Set(stalled.map((s) => s.label));
  const off = failing.filter((t) => slow.has(t.shard) && t.share <= 1);
  return { failing: failing.filter((t) => !off.includes(t)), letOff: off };
}

/** A report's shard name from its path: `api-durations-3.json` is `api-3`; any other name is the file's own. */
export function shardLabel(path, suite) {
  const n = /-(\d+)\.json$/.exec(path);
  return n ? `${suite}-${n[1]}` : basename(path);
}

const pct = (share) => `${Math.round(share * 100)}%`;
const named = (t) => `${t.file} › ${t.test}`;

/** What's wrong with an entry itself, or null. */
function entryProblem(entry) {
  if (typeof entry.suite !== "string" || typeof entry.file !== "string" || typeof entry.test !== "string") return "it needs a suite, a file and a test";
  if (typeof entry.reason !== "string" || entry.reason.trim().length < 20) return "it needs a reason: why the test is slow";
  if (typeof entry.fix !== "string" || entry.fix.trim().length < 20) return "it needs a fix: what would bring it down";
  return null;
}

/** The verdict on one suite's tests: `{ failing, warned, noBound, stale, malformed, settled }`. */
export function judge(found, allow, suite) {
  const mine = allow.filter((entry) => entry.suite === suite);
  const entryOf = (t) => mine.find((entry) => entry.file === t.file && entry.test === t.test);
  const noBound = found.filter((t) => !(typeof t.bound === "number" && t.bound > 0));
  const failing = [];
  const warned = [];
  for (const t of found) {
    if (noBound.includes(t)) continue;
    const share = t.ms / t.bound;
    if (share > FAIL) failing.push({ ...t, share, entry: entryOf(t) });
    else if (share > WARN) warned.push({ ...t, share, entry: entryOf(t) });
  }
  const stale = mine.filter((entry) => !found.some((t) => t.file === entry.file && t.test === entry.test));
  const malformed = mine.map((entry) => ({ entry, problem: entryProblem(entry) })).filter(({ problem }) => problem);
  // Listed, but within a third this run: worth knowing, never a failure, since a run's times vary.
  const settled = mine.filter((entry) => found.some((t) => t.file === entry.file && t.test === entry.test && t.bound > 0 && t.ms / t.bound <= WARN));
  return { failing, warned, noBound, stale, malformed, settled };
}

/** A GitHub annotation's message, escaped as the runner wants it. */
const escaped = (text) => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

/** The ten slowest, slowest first, each with its share of its bound. */
export function slowest(found, count = 10) {
  return [...found]
    .sort((a, b) => b.ms - a.ms)
    .slice(0, count)
    .map((t) => `${String(t.ms).padStart(7)} ms of ${t.bound > 0 ? `${t.bound} (${pct(t.ms / t.bound)})` : "no bound"}  ${named(t)}`);
}

/**
 * The step's whole output and exit code, for one suite's reports, one per shard, as `[{ label, report }]`. `packageName`
 * is the package's path in the repository.
 */
export function run(reports, allow, { suite, packageDir, packageName }) {
  const found = reports.flatMap(({ label, report }) => tests(report, packageDir, label));
  const judged = judge(found, allow, suite);
  const perShard = shards(reports, packageDir);
  const { empty, stalled } = stalls(perShard);
  const split = letOff(judged.failing, stalled);
  const verdict = { ...judged, failing: split.failing };
  const lines = [];
  if (reports.length > 1) lines.push(`${suite}: each shard's median test time:`, ...perShard.map((s) => `  ${s.label}: ${s.count} tests, median ${s.median === null ? "none" : `${s.median} ms`}`));
  for (const s of empty) lines.push(`::error::${escaped(`${s.label} produced no durations: its report has no passed or failed test, so nothing in it was judged and the step fails.`)}`);
  for (const s of stalled) lines.push(`::warning::${escaped(`${s.label} looks stalled: its median test took ${s.median} ms, ${s.times.toFixed(1)} times ${s.fastest.label}'s ${s.fastest.median} ms. Its runner was slow, so a test of ${s.label}'s over ${pct(FAIL)} of its bound but within it is let off with a warning below; one over its whole bound still fails.`)}`);
  lines.push(`${suite}: the ${Math.min(10, found.length)} slowest of ${found.length} tests:`, ...slowest(found));
  const took = (t) => `${t.ms} ms is ${pct(t.share)} of its ${t.bound} ms bound`;
  const owed = (t) => (t.entry ? `On the owed list: ${t.entry.fix}` : "Not on the owed list: add it to e2e/test-durations-allow.json with why it's slow and what would bring it down");
  for (const t of verdict.warned) lines.push(`::warning file=${packageName}/${t.file}::${escaped(`${named(t)}: ${took(t)}, over ${pct(WARN)}; it fails over ${pct(FAIL)}. ${owed(t)}`)}`);
  for (const t of split.letOff) lines.push(`::warning file=${packageName}/${t.file}::${escaped(`LET OFF ${named(t)}: ${took(t)}, over ${pct(FAIL)}, which fails anywhere else; it ran in ${t.shard}, which looked stalled, and it stayed within its bound, so it's a warning, not a failure. ${owed(t)}`)}`);
  for (const t of verdict.failing) lines.push(`::error file=${packageName}/${t.file}::${escaped(`${named(t)}: ${took(t)}, over ${pct(FAIL)}, so the step fails. ${owed(t)}`)}`);
  for (const t of verdict.noBound) lines.push(`NO BOUND ${named(t)}: its meta has no bound, so test/bound-meta.ts isn't in the config's setupFiles`);
  for (const entry of verdict.stale) lines.push(`test-durations-allow.json: no such ${suite} test ran: ${entry.file} › ${entry.test}`);
  for (const { entry, problem } of verdict.malformed) lines.push(`test-durations-allow.json: ${problem}: ${entry.file} › ${entry.test}`);
  for (const entry of verdict.settled) lines.push(`on the owed list, but within ${pct(WARN)} this run: ${entry.file} › ${entry.test}`);
  const failed = verdict.failing.length + verdict.noBound.length + verdict.stale.length + verdict.malformed.length + empty.length;
  const warnings = verdict.warned.length ? `, ${verdict.warned.length} over ${pct(WARN)} (warned)` : "";
  const stall = stalled.length ? `; ${stalled.map((s) => s.label).join(", ")} looked stalled` : "";
  const offs = split.letOff.length ? `, ${split.letOff.length} over ${pct(FAIL)} let off in a stalled shard` : "";
  lines.push(failed ? `\ntest-durations: ${suite} failed (${failed})${stall}` : `\ntest-durations: ${suite} passed: no test over ${pct(FAIL)} of its bound${offs ? " outside a stalled shard" : ""}${warnings}${offs}${stall}`);
  return { lines, code: failed ? 1 : 0 };
}

function selfTest() {
  let failed = 0;
  const check = (passed, title, detail = "") => {
    if (!passed) failed++;
    console.log(`${passed ? "ok  " : "FAIL"} ${title}${passed || !detail ? "" : `\n     ${detail}`}`);
  };
  const pkg = "/repo/apps/api";
  const report = (...cases) => ({ testResults: [{ name: `${pkg}/test/a.spec.ts`, assertionResults: cases.map(([fullName, duration, bound, status = "passed"]) => ({ fullName, duration, status, meta: bound === undefined ? {} : { bound } })) }] });
  const entry = (more) => ({ suite: "api", file: "test/a.spec.ts", test: "slow", reason: "waits out the product's own five-second limit", fix: "pass the limit in from the test", ...more });
  const verdict = (r, allow = []) => {
    const v = judge(tests(r, pkg), allow, "api");
    return { failing: v.failing.length, warned: v.warned.length, noBound: v.noBound.length, stale: v.stale.length, malformed: v.malformed.length, settled: v.settled.length };
  };
  const is = (title, got, wanted) => check(JSON.stringify(got) === JSON.stringify(wanted), title, `wanted ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}`);
  const none = { failing: 0, warned: 0, noBound: 0, stale: 0, malformed: 0, settled: 0 };

  // The three bands, each edge on its own side.
  is("band 1: within a third of its bound, and exactly a third, is fine", verdict(report(["quick", 100, 30000], ["edge", 10000, 30000])), none);
  is("band 2: over a third and up to two thirds is a warning, and exactly two thirds still is", verdict(report(["slow", 10001, 30000], ["edge", 20000, 30000])), { ...none, warned: 2 });
  is("band 3: over two thirds fails", verdict(report(["slower", 20001, 30000])), { ...none, failing: 1 });
  is("band 3 holds for a test on the owed list too: listing never passes it", verdict(report(["slow", 20001, 30000]), [entry()]), { ...none, failing: 1 });
  is("the bound is the test's own: 6 s is a warning against 15 s and fine against 30 s, and 11 s fails against 15 s", verdict(report(["short", 6000, 15000], ["long", 6000, 30000], ["shorter", 11000, 15000])), { ...none, failing: 1, warned: 1 });
  is("a test with no bound in its meta fails, as does one with a zero bound", verdict(report(["bare", 10], ["zero", 10, 0])), { ...none, noBound: 2 });
  is("skipped and todo tests aren't judged, and a failed one is", verdict(report(["s", 0, undefined, "skipped"], ["t", 0, undefined, "todo"], ["f", 25000, 30000, "failed"])), { ...none, failing: 1 });
  is("a listed test over a third is a warning, as an unlisted one is", verdict(report(["slow", 12000, 30000]), [entry()]), { ...none, warned: 1 });
  is("an entry for a test that didn't run is stale", verdict(report(["quick", 100, 30000]), [entry()]), { ...none, stale: 1 });
  is("a listed test within a third is noted, not failed", verdict(report(["slow", 100, 30000]), [entry()]), { ...none, settled: 1 });
  is("an entry for another suite or file doesn't apply here", verdict(report(["slow", 12000, 30000]), [entry({ suite: "gateway" }), entry({ file: "test/b.spec.ts" })]), { ...none, warned: 1, stale: 1 });
  is("an entry with no reason or no fix fails", verdict(report(["slow", 12000, 30000]), [entry({ reason: "slow" }), entry({ fix: undefined })]), { ...none, warned: 1, malformed: 2 });

  const ten = report(...Array.from({ length: 12 }, (_, i) => [`t${i}`, (i + 1) * 100, 30000]));
  const lines = slowest(tests(ten, pkg));
  check(lines.length === 10 && lines[0].includes("1200 ms of 30000 (4%)  test/a.spec.ts › t11") && lines[9].includes("› t2"), "the ten slowest are printed slowest first, with each one's bound and share", lines.join(" | "));
  const options = { suite: "api", packageDir: pkg, packageName: "apps/api" };
  const one = (r) => [{ label: "api-1", report: r }];
  const passing = run(one(ten), [], options);
  check(passing.code === 0 && passing.lines[0] === "api: the 10 slowest of 12 tests:" && passing.lines.at(-1) === "\ntest-durations: api passed: no test over 67% of its bound", "band 1's run prints its ten slowest, no annotation, and exits 0", passing.lines.join(" | "));
  const warning = run(one(report(["slow", 12000, 30000], ["50%\nmore", 12000, 30000])), [entry()], options);
  check(warning.code === 0 && warning.lines.includes("::warning file=apps/api/test/a.spec.ts::test/a.spec.ts › slow: 12000 ms is 40%25 of its 30000 ms bound, over 33%25; it fails over 67%25. On the owed list: pass the limit in from the test") && warning.lines.some((line) => line.startsWith("::warning file=apps/api/test/a.spec.ts::test/a.spec.ts › 50%25%0Amore: ") && line.endsWith("Not on the owed list: add it to e2e/test-durations-allow.json with why it's slow and what would bring it down")) && /2 over 33% \(warned\)$/.test(warning.lines.at(-1)), "band 2's run annotates each test as a warning, naming its fix or that it isn't listed, escapes the message, and exits 0", warning.lines.join(" | "));
  const failing = run(one(report(["slow", 20001, 30000])), [entry()], options);
  check(failing.code === 1 && failing.lines.includes("::error file=apps/api/test/a.spec.ts::test/a.spec.ts › slow: 20001 ms is 67%25 of its 30000 ms bound, over 67%25, so the step fails. On the owed list: pass the limit in from the test") && /failed \(1\)$/.test(failing.lines.at(-1)), "band 3's run annotates the test as an error and exits 1, listed or not", failing.lines.join(" | "));

  // Two shards' reports: an entry for a test in the other shard is stale in either alone, and not in both together.
  const [first, second] = [report(["slow", 12000, 30000]), report(["quick", 10, 30000])];
  const apart = judge(tests(second, pkg), [entry()], "api");
  const together = judge(tests(merged([first, second]), pkg), [entry()], "api");
  check(apart.stale.length === 1 && together.stale.length === 0 && together.warned.length === 1 && tests(merged([first, second]), pkg).length === 2, "shards' reports are judged as one suite, so another shard's entry isn't stale");

  // Shards looked at one by one: an empty report fails, and a shard far slower than the fastest is called stalled.
  const shard = (label, ...ms) => ({ label, report: report(...ms.map((d, i) => [`${label}-${i}`, d, 30000])) });
  const labels = (list) => list.map((s) => s.label).join(",");
  const even = stalls(shards([shard("api-1", 500, 550, 600), shard("api-2", 520, 560, 640), shard("api-3", 540, 580, 700)], pkg));
  is("shards with medians within twice the fastest's aren't stalled or empty", [labels(even.empty), labels(even.stalled)], ["", ""]);
  const slow = stalls(shards([shard("api-1", 500, 550, 600), shard("api-2", 520, 560, 640), shard("api-3", 1500, 1650, 1800)], pkg));
  is("a shard whose median is three times the fastest's is stalled, and only it", [labels(slow.stalled), slow.stalled[0]?.fastest.label], ["api-3", "api-1"]);
  is("  at exactly twice the fastest's median it is, and just under it isn't", [labels(stalls(shards([shard("a", 500), shard("b", 1000)], pkg)).stalled), labels(stalls(shards([shard("a", 500), shard("b", 999)], pkg)).stalled)], ["b", ""]);
  is("two stalled shards out of three are both named", labels(stalls(shards([shard("a", 500), shard("b", 1500), shard("c", 1600)], pkg)).stalled), "b,c");
  is("medians of a few milliseconds are compared from a 100 ms floor, so 5 ms against 20 ms isn't a stall", labels(stalls(shards([shard("a", 5), shard("b", 20), shard("c", 199)], pkg)).stalled), "");
  is("a shard with no passed or failed test is empty, and one report alone can't be called stalled", [labels(stalls(shards([shard("api-1", 500), { label: "api-2", report: report(["s", 0, undefined, "skipped"]) }], pkg)).empty), labels(stalls(shards([shard("api-1", 5000)], pkg)).stalled)], ["api-2", ""]);
  is("an empty report beside another is empty, whose median is null", shards([{ label: "api-2", report: { testResults: [] } }], pkg), [{ label: "api-2", count: 0, median: null }]);
  is("a shard's name comes from its report's file name", [shardLabel("/t/api-durations/api-durations-3.json", "api"), shardLabel("/t/gateway-durations.json", "gateway")], ["api-3", "gateway-durations.json"]);
  const stalledRun = run([shard("api-1", 500, 550, 600), shard("api-2", 1500, 1650, 1800)], [], options);
  check(stalledRun.code === 0 && stalledRun.lines.includes("  api-2: 3 tests, median 1650 ms") && stalledRun.lines.some((line) => line.startsWith("::warning::api-2 looks stalled: its median test took 1650 ms, 3.0 times api-1's 550 ms.")) && stalledRun.lines.findIndex((line) => line.includes("looks stalled")) < stalledRun.lines.findIndex((line) => line.includes("slowest of")) && /api passed: .*; api-2 looked stalled$/.test(stalledRun.lines.at(-1)), "a stalled shard is a warning, printed before the slowest tests, named in the last line, and alone doesn't fail", stalledRun.lines.join(" | "));
  // A stalled shard lets off a test between two thirds and its whole bound; over the bound, or in a healthy shard, it fails.
  const three = (stalledCase, healthyCase = ["h", 500, 30000]) => [
    { label: "api-1", report: report(healthyCase, ["h1", 550, 30000], ["h2", 600, 30000]) },
    { label: "api-2", report: report(stalledCase, ["b", 1650, 30000], ["c", 1800, 30000]) },
    { label: "api-3", report: report(["q", 520, 30000], ["q1", 560, 30000], ["q2", 640, 30000]) },
  ];
  const at68 = run(three(["slow", 20400, 30000]), [], options);
  check(at68.code === 0 && at68.lines.some((line) => line.startsWith("::warning file=apps/api/test/a.spec.ts::LET OFF test/a.spec.ts › slow: 20400 ms is 68%25 of its 30000 ms bound, over 67%25, which fails anywhere else; it ran in api-2, which looked stalled")) && !at68.lines.some((line) => line.startsWith("::error")) && /api passed: no test over 67% of its bound outside a stalled shard, 1 over 67% let off in a stalled shard; api-2 looked stalled$/.test(at68.lines.at(-1)), "a test at 68% of its bound in a stalled shard is let off with a warning naming its shard, and the step passes", at68.lines.join(" | "));
  const at101 = run(three(["slow", 30300, 30000]), [], options);
  check(at101.code === 1 && at101.lines.some((line) => line.startsWith("::error file=apps/api/test/a.spec.ts::test/a.spec.ts › slow: 30300 ms is 101%25")) && !at101.lines.some((line) => line.includes("LET OFF")) && /failed \(1\); api-2 looked stalled$/.test(at101.lines.at(-1)), "a test at 101% of its bound in a stalled shard still fails the step", at101.lines.join(" | "));
  const healthy68 = run(three(["b0", 1500, 30000], ["slow", 20400, 30000]), [], options);
  check(healthy68.code === 1 && healthy68.lines.some((line) => line.startsWith("::error file=apps/api/test/a.spec.ts::test/a.spec.ts › slow: 20400 ms is 68%25")) && !healthy68.lines.some((line) => line.includes("LET OFF")) && /failed \(1\); api-2 looked stalled$/.test(healthy68.lines.at(-1)), "a test at 68% of its bound in a healthy shard fails, even with another shard stalled", healthy68.lines.join(" | "));
  const at100 = letOff([{ shard: "api-2", share: 1 }, { shard: "api-2", share: 1.0001 }, { shard: "api-1", share: 0.7 }], [{ label: "api-2" }]);
  is("  exactly the whole bound is let off, just over it isn't, and a test outside the stalled shard isn't", [at100.letOff.map((t) => t.share), at100.failing.map((t) => t.share)], [[1], [1.0001, 0.7]]);
  const emptyRun = run([shard("api-1", 500), { label: "api-3", report: { testResults: [] } }], [], options);
  check(emptyRun.code === 1 && emptyRun.lines.includes("::error::api-3 produced no durations: its report has no passed or failed test, so nothing in it was judged and the step fails.") && /failed \(1\)$/.test(emptyRun.lines.at(-1)), "a shard's report with no test fails the step, naming the shard", emptyRun.lines.join(" | "));
  const gatewayEmpty = run([{ label: "gateway-durations.json", report: { testResults: [] } }], [], { ...options, suite: "gateway" });
  check(gatewayEmpty.code === 1 && !gatewayEmpty.lines.some((line) => line.includes("median test time")), "a one-report suite with no test fails too, with no per-shard table", gatewayEmpty.lines.join(" | "));

  const list = JSON.parse(readFileSync(ALLOW, "utf8"));
  const problems = list.entries.map((e) => entryProblem(e)).filter(Boolean);
  check(Array.isArray(list.entries) && problems.length === 0 && list.entries.every((e) => ["api", "gateway"].includes(e.suite)), "every entry in test-durations-allow.json is well formed", problems.join("; "));

  console.log(failed ? `\n${failed} failed` : "\ntest-durations self-test: all passed");
  return failed ? 1 : 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  if (argv.includes("--self-test")) process.exit(selfTest());
  const option = (name) => {
    const at = argv.indexOf(name);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const [suite, packageName] = [option("--suite"), option("--package")];
  const reportPaths = argv.flatMap((arg, at) => (arg === "--report" && argv[at + 1] ? [argv[at + 1]] : []));
  if (!suite || !packageName || !reportPaths.length) {
    console.error("usage: node test-durations.mjs --suite api --package apps/api --report FILE [--report FILE ...]");
    process.exit(2);
  }
  let reports;
  let allow;
  try {
    reports = reportPaths.map((path) => ({ label: shardLabel(path, suite), report: JSON.parse(readFileSync(resolve(path), "utf8")) }));
    allow = JSON.parse(readFileSync(ALLOW, "utf8")).entries;
  } catch (error) {
    console.error(`test-durations: couldn't read a report or the allow-list: ${error.message}. The suite may not have run.`);
    process.exit(2);
  }
  const { lines, code } = run(reports, allow, { suite, packageDir: join(root, packageName), packageName });
  console.log(lines.join("\n"));
  process.exit(code);
}
