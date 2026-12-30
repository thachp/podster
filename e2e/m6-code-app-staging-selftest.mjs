// Checks the parts of M6's staging run with an app with code that need no network: its plan and exit code, the
// figures it holds the deployed content Worker to (read from apps/content and apps/outbound), the app it releases (its
// module run here, with stand-ins for its bindings, fetch and sockets), and how it judges a host's answers. Then the
// script itself: --help, dry runs, which send nothing, and runs against m6-release-staging-standin.mjs, which answers
// every request on this machine, for each way it refuses before it has anything to check.
//
//   npm ci          (once, in this directory: the script itself imports lib.mjs's packages)
//   node m6-code-app-staging-selftest.mjs
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  AFTER_HOLD_MS, APP_BODY_FAILURE, WITHIN_HOLD_MS, afterHeadersLine, afterHeadersProblem, APP_LIMITS, appFiles, budgetRefusalProblem, burstPlan, BURST_NEEDS_MS, CLOCK_MARGIN_MS, codeHeaderProblems, CONTENT_DOMAIN, EXIT, LIGHT_ROUNDS, MANIFEST, moduleAnswer, moduleSource, outboundProblems, OUTBOUND_REFUSAL, parseArgs, PLAN, PREFLIGHT_ALLOWANCE, preflightProblem,
  appStoreOf, CLOUDFLARE_API, listStores, Results, runOutcome, SIGN_UPS, storeGone, storeListConfig, STORE_LIST_PAGE, STORE_LIST_PAGES, STORE_LIST_SECRETS, STORE_LIST_WIZARD, spinProblem, SPIN_ROUNDS, STAGING, STOP_WITHIN_MS, windowStart, WRITE_CAP,
} from "./m6-code-app-staging-lib.mjs";
import { CASE_NEEDS_MS, ENV_MANIFEST, ENV_NAME, ENV_PLAN, envAnswer, envAnswerState, envAppFiles, envModuleSource, envOutcome, EnvResults, HARD_STOP_MS, HARD_STOP_WHY, hardStopIn, noChanges, outOfTime, RUN_BUDGET_MS, sameNames, testValue } from "./app-env-release-phase-lib.mjs";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: node m6-code-app-staging-selftest.mjs

Checks M6's staging run with an app with code without the network: its plan and exit code, the figures it expects,
the app's module (run here with stand-ins), how it judges answers, a dry run and runs against
m6-release-staging-standin.mjs. Run npm ci in this directory once first. It takes no options and sends nothing anywhere.`);
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const missing = ["@auth/agent", "@modelcontextprotocol/sdk/client/index.js"].filter((name) => {
  try {
    import.meta.resolve(name);
    return false;
  } catch {
    return true;
  }
});
if (missing.length) {
  console.error(`m6-code-app-staging-selftest: e2e's packages aren't installed (${missing.join(", ")} not found). Run npm ci in e2e first. No case was run.`);
  process.exit(2);
}

let failed = 0;
const check = (passed, title) => {
  if (!passed) failed++;
  console.log(`${passed ? "ok  " : "FAIL"} ${title}`);
};

// ---- the plan and the exit code ----

{
  const ids = PLAN.map((entry) => entry.id);
  check(new Set(ids).size === ids.length, "every check's ID is its own");
  check(PLAN.every((e) => !e.outOfScope) && JSON.stringify(PLAN.filter((e) => e.recordOnly).map((e) => e.id)) === "[]", "no check is out of scope, and none is only recorded: C09 is judged since 2026-11-26");
  check(JSON.stringify(PLAN.filter((e) => e.needs).map((e) => [e.id, e.needs])) === JSON.stringify([["M6-CX1", STORE_LIST_SECRETS]]) && STORE_LIST_SECRETS.join() === "PODSTER_E2E_STORE_LIST_TOKEN,PODSTER_E2E_CONTENT_ACCOUNT_ID", "only the store's deletion (M6-CX1) needs secrets: the store-list token and the content account's ID");
  const ids2 = PLAN.map((e) => e.id);
  check(ids2.indexOf("M6-CX1") === ids2.indexOf("M6-C10") + 1, "the store's deletion is checked straight after the unpublish");
  const owed = ["marker", "read", "budget", "fetch", "connect()", "spins", "after its answer's headers", "Unpublish"];
  check(owed.every((word) => PLAN.some((entry) => entry.title.includes(word))), "every item the plan owes a staging run has a check");
  const outcome = (status) => {
    const results = new Results(PLAN, () => {});
    for (const entry of PLAN) results.add(entry.id, entry.outOfScope ? "outOfScope" : entry.recordOnly ? "recorded" : status(entry), "");
    return runOutcome(results, PLAN);
  };
  check(outcome(() => "pass").code === 0, "every judged check passed: exit 0, out of scope and recorded aside");
  const one = outcome((entry) => (entry.id === "M6-C06" ? "fail" : "pass"));
  check(one.code === 1 && JSON.stringify(one.failed) === '["M6-C06"]', "a failure fails the run, named");
  const partial = new Results(PLAN, () => {});
  partial.add("M6-C01", "pass");
  check(runOutcome(partial, PLAN).code === 1, "a judged check with no result fails the run");
  const lines = [];
  // A plan with one recorded-only entry, to show how one prints: the run's own plan has none.
  const TOY = [...PLAN, { id: "T-R01", title: "a toy record", outOfScope: null, recordOnly: "a toy", needs: null }];
  const printed = new Results(TOY, (line) => lines.push(line));
  printed.add("M6-C01", "pass");
  printed.add("M6-C02", "fail", "why");
  printed.add("M6-CX1", "skipped", "needs");
  printed.add("T-R01", "recorded", "seen");
  check(["PASS M6-C01", "FAIL M6-C02", "SKIP M6-CX1", "RECORDED T-R01"].every((start, at) => lines[at].startsWith(start)) && printed.summary().endsWith(", 1 skipped"), "results print as PASS, FAIL, SKIP and RECORDED, and the summary counts the skipped");
  const skippedRun = outcome((entry) => (entry.needs ? "skipped" : "pass"));
  check(skippedRun.code === 0 && JSON.stringify(skippedRun.skipped) === '["M6-CX1"]', "the store's deletion skipped for want of its secrets doesn't change the exit code, and is named");
  const cx1Failed = outcome((entry) => (entry.needs ? "fail" : "pass"));
  check(cx1Failed.code === 1 && JSON.stringify(cx1Failed.failed) === '["M6-CX1"]', "the store's deletion, checked and failed, fails the run");
  const refuses = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  check(refuses(() => new Results(PLAN, () => {}).add("M6-C01", "outOfScope")) && refuses(() => new Results(PLAN, () => {}).add("M6-C01", "skipped")) && refuses(() => new Results(PLAN, () => {}).add("M6-CX1", "outOfScope")) && refuses(() => new Results(TOY, () => {}).add("T-R01", "pass")) && refuses(() => new Results(PLAN, () => {}).add("M6-C09", "recorded")) && refuses(() => printed.add("M6-C01", "pass")), "a judged check can't be out of scope or recorded, only a check that needs secrets can be skipped, the recorded can't be judged, and none is added twice");
  check(SIGN_UPS.length === 2, "the run plans 2 takes of the test sign-up");
  check(parseArgs(["--base-url", STAGING]).options?.base === STAGING && Boolean(parseArgs(["--base-url", "https://example.com"]).error) && parseArgs(["--help"]).options?.help === true, "the arguments are the release run's: staging only");
}

// ---- the figures, read where they are set ----

{
  // The content Worker's configured figures, as its own configuration test pins them, exactly: a change to the
  // configuration fails that test until the test is changed with it. This reads that pin, never the configuration file:
  // no script here but the browser runs names the package's run-time files (that test's own rule).
  const pinned = readFileSync(join(root, "apps/content/test/config.test.ts"), "utf8").match(/expect\(config\.vars\)\.toEqual\((\{[^}]*\})\)/)?.[1] ?? "";
  const vars = (name) => pinned.match(new RegExp(`${name}: "([0-9]+)"`))?.[1];
  check(Number(vars("WRITE_BUDGET_WRITES")) === WRITE_CAP.writes && Number(vars("WRITE_BUDGET_WINDOW_MS")) === WRITE_CAP.windowMs, "the write budget is the content Worker's configured one");
  check(Number(vars("APP_LIMIT_CPU_MS")) === APP_LIMITS.cpuMs && Number(vars("APP_LIMIT_SUBREQUESTS")) === APP_LIMITS.subRequests, "the dispatch's limits are the content Worker's configured ones");
  const refuse = readFileSync(join(root, "apps/outbound/src/refuse.ts"), "utf8");
  check(refuse.includes(`REFUSED_STATUS = ${OUTBOUND_REFUSAL.status};`) && refuse.includes(`REFUSED_BODY = ${JSON.stringify(OUTBOUND_REFUSAL.body)};`), "the outbound refusal is podster-outbound's");
  const requests = readFileSync(join(root, "apps/content/src/requests.ts"), "utf8");
  check(requests.includes(`CODE_ALLOW_METHODS = "${PREFLIGHT_ALLOWANCE.methods}"`) && requests.includes(`CODE_ALLOW_HEADERS = "${PREFLIGHT_ALLOWANCE.headers}"`) && requests.includes('CODE_CACHE_CONTROL = "no-store"') && requests.includes('CODE_ALLOW_ORIGIN = "null"'), "the preflight's allowance, no-store and origin null are the content Worker's");
  const core = readFileSync(join(root, "crates/core/src/app_code.rs"), "utf8");
  check(core.includes('MANIFEST_PATH: &str = "podster-app.json"') && core.includes('MODULES_DIRECTORY: &str = "worker"') && core.includes('MANIFEST_FIELDS: [&str; 2] = ["main", "store"]') && core.includes('STORE_BINDING_NAME: &str = "STORE"'), "the manifest's path and fields, the modules directory and the store's name are core's");
  check(core.includes("pub const CODE_RELEASES_COMPLETE: bool = true;"), "this checkout's gate for apps with code is open");
  const handle = readFileSync(join(root, "apps/content/src/handle.ts"), "utf8");
  check(handle.includes("export const CODE_APPS_ENABLED: boolean = true;"), "this checkout's content Worker serves apps with code");
  const holdMs = Number(readFileSync(join(root, "apps/content/src/hold.ts"), "utf8").match(/export const HOLD_MS = ([0-9_]+);/)?.[1]?.replaceAll("_", ""));
  check(holdMs > 0 && AFTER_HOLD_MS >= holdMs + 1_000 && WITHIN_HOLD_MS * 3 <= holdMs, "C09's second route fails at least a second past the content Worker's hold, and its first well within it");
}

// ---- the store's deletion, from the operator's side (M6-CX1) ----

{
  const TOKEN = "t".repeat(40);
  const ACCOUNT = "a".repeat(32);
  const both = { PODSTER_E2E_STORE_LIST_TOKEN: TOKEN, PODSTER_E2E_CONTENT_ACCOUNT_ID: ACCOUNT };
  const none = storeListConfig({});
  check(none.needs?.startsWith("needs PODSTER_E2E_STORE_LIST_TOKEN and PODSTER_E2E_CONTENT_ACCOUNT_ID") && none.needs.includes(STORE_LIST_WIZARD) && !none.config, "with neither secret, the store's deletion is skipped, naming both and the wizard");
  check(storeListConfig({ ...both, PODSTER_E2E_CONTENT_ACCOUNT_ID: "" }).needs?.startsWith("needs PODSTER_E2E_CONTENT_ACCOUNT_ID ") && storeListConfig({ PODSTER_E2E_CONTENT_ACCOUNT_ID: ACCOUNT }).needs?.startsWith("needs PODSTER_E2E_STORE_LIST_TOKEN "), "an empty or missing secret, as GitHub passes an unset one, is named alone");
  check(Boolean(storeListConfig({ ...both, PODSTER_E2E_STORE_LIST_TOKEN: "short" }).problem) && Boolean(storeListConfig({ ...both, PODSTER_E2E_CONTENT_ACCOUNT_ID: "A".repeat(32) }).problem), "a malformed token or account ID is a problem, not a skip");
  const config = storeListConfig(both).config;
  check(config?.token === TOKEN && config?.accountId === ACCOUNT, "both secrets give the list's configuration");

  const name = (n) => `podster-store-${n.toString(16).padStart(32, "0")}`;
  const id = (n) => `${n.toString(16).padStart(8, "0")}-0000-4000-8000-000000000000`;
  /** A stand-in for Cloudflare's D1 list: `pages` of entries, every call recorded. */
  const standIn = (pages, { status = 200, success = true, errors = [] } = {}) => {
    const calls = [];
    const fetchFn = async (url, init) => {
      calls.push({ url, init });
      const page = Number(new URL(url).searchParams.get("page"));
      const result = pages[page - 1] ?? [];
      return { ok: status === 200, status, json: async () => ({ success, errors, result, result_info: { page, per_page: STORE_LIST_PAGE, total_pages: pages.length } }) };
    };
    return { fetchFn, calls };
  };
  const full = Array.from({ length: STORE_LIST_PAGE }, (_, n) => ({ uuid: id(n), name: n % 2 ? name(n) : `someone-elses-${n}` }));
  const two = standIn([full, [{ uuid: id(500), name: name(500) }, { uuid: id(501), name: "podster-store-NOT-HEX" }]]);
  const listed = await listStores(config, two.fetchFn);
  check(listed.stores?.length === STORE_LIST_PAGE / 2 + 1 && listed.stores.every((s) => /^podster-store-[0-9a-f]{32}$/.test(s.name)), "the list reads every page and keeps Podster's store names alone");
  check(two.calls.length === 2 && two.calls.every(({ url, init }) => url.startsWith(`${CLOUDFLARE_API}/accounts/${ACCOUNT}/d1/database?`) && init.method === "GET" && init.headers.authorization === `Bearer ${TOKEN}` && !url.includes(TOKEN)), "it sends only GETs of the account's D1 list, the token in the Authorization header alone");
  const refused = await listStores(config, standIn([[]], { status: 403, success: false, errors: [{ code: 10000, message: "Authentication error" }] }).fetchFn);
  check(refused.problem === "the account's D1 list answered 403 (Cloudflare 10000)", "a refused list is a problem naming its status and Cloudflare's code, not its message");
  check(Boolean((await listStores(config, standIn([[]], { success: false }).fetchFn)).problem), "a list that isn't Cloudflare's success is no list");
  check(Boolean((await listStores(config, standIn([[{ name: name(1) }]]).fetchFn)).problem), "an entry with no uuid is no list");
  const endless = standIn(Array.from({ length: STORE_LIST_PAGES + 1 }, () => full));
  const tooLong = await listStores(config, endless.fetchFn);
  check(/can't be read whole/.test(tooLong.problem ?? "") && endless.calls.length === STORE_LIST_PAGES, `a list longer than ${STORE_LIST_PAGES} pages is no list, and no more than that is read`);
  check((await listStores(config, async () => { throw Object.assign(new Error("x"), { name: "TimeoutError" }); })).problem === "the account's D1 list couldn't be read (TimeoutError)", "a list that couldn't be read is a problem");

  const before = [{ id: id(1), name: name(1) }];
  const mine = { id: id(2), name: name(2) };
  check(appStoreOf(before, [...before, mine]).store === mine, "the app's store is the one store listed after the release and not before");
  check(/no Podster store/.test(appStoreOf(before, before).problem ?? ""), "no new store is a problem");
  check(/2 Podster stores/.test(appStoreOf(before, [...before, mine, { id: id(3), name: name(3) }]).problem ?? ""), "two new stores can't be told apart, so nothing is decided");
  check(Boolean(appStoreOf(before, [{ id: id(9), name: name(1) }]).problem), "a store listed under a known name with a new ID isn't taken for the app's");
  check(storeGone(before, mine) && !storeGone([...before, mine], mine) && !storeGone([{ id: mine.id, name: name(7) }], mine) && !storeGone([{ id: id(7), name: mine.name }], mine), "a store is gone only when neither its ID nor its name is listed");

  const wizard = join(root, STORE_LIST_WIZARD);
  const syntax = spawnSync("bash", ["-n", wizard], { encoding: "utf8" });
  const help = spawnSync("bash", [wizard, "--help"], { encoding: "utf8", env: { PATH: process.env.PATH } });
  check(syntax.status === 0 && help.status === 0 && STORE_LIST_SECRETS.every((n) => help.stdout.includes(n)) && help.stdout.includes("D1 · Read") && help.stdout.includes("staging-e2e"), "the wizard parses, and its --help names both secrets, D1 Read and the staging-e2e environment");
}

// ---- the app ----

const TAG = "e2e-selftest";
{
  const files = appFiles(TAG);
  check(Object.keys(files).every((path) => path.startsWith("site/")) && JSON.stringify(Object.keys(files).sort()) === '["site/index.html","site/podster-app.json","site/worker/index.js"]', "the app is a page, the manifest and one module, under site/");
  check(JSON.stringify(JSON.parse(files["site/podster-app.json"])) === JSON.stringify(MANIFEST) && files[`site/worker/${MANIFEST.main}`] !== undefined && MANIFEST.store === true, "the manifest names the module and asks for its store, and nothing else");
  let threw = false;
  try {
    moduleSource("Not A Tag");
  } catch {
    threw = true;
  }
  check(threw, "a tag that isn't lowercase letters, digits and dashes is refused");
}

// The module itself, run here: its one import replaced by a stand-in socket, its fetch by a stand-in outbound Worker.
const scratch = mkdtempSync(join(tmpdir(), "m6-code-app-selftest-"));
try {
  const source = moduleSource(TAG);
  check(source.startsWith('import { connect } from "cloudflare:sockets";\n'), "the module's one import is the platform's sockets");
  const checked = join(scratch, "index.mjs");
  writeFileSync(checked, source);
  const syntax = spawnSync(process.execPath, ["--check", checked], { encoding: "utf8" });
  check(syntax.status === 0, "the module is valid JavaScript");
  const sockets = [];
  globalThis.__standinConnect = ({ hostname, port }) => {
    sockets.push(`${hostname}:${port}`);
    const refused = Promise.reject(Object.assign(new Error("proxy request failed, cannot connect to the specified address"), { name: "Error" }));
    refused.catch(() => {});
    return { opened: refused, close() {} };
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(OUTBOUND_REFUSAL.body, { status: OUTBOUND_REFUSAL.status });
  const runnable = source.replace('import { connect } from "cloudflare:sockets";\n', "const connect = (to) => globalThis.__standinConnect(to);\n").replaceAll(String(SPIN_ROUNDS), String(LIGHT_ROUNDS)).replace(`setTimeout(done, ${AFTER_HOLD_MS})`, "setTimeout(done, 1)").replace(`? ${WITHIN_HOLD_MS} : ${AFTER_HOLD_MS};`, "? 1 : 2;");
  const loaded = join(scratch, "runnable.mjs");
  writeFileSync(loaded, runnable);
  const { default: worker } = await import(loaded);
  const ask = async (path, init = {}, env = { STORE: { prepare: () => ({ first: async () => ({ seven: 7 }) }) } }) => {
    const res = await worker.fetch(new Request(`https://app.${CONTENT_DOMAIN}${path}`, init), env);
    return { status: res.status, headers: [...res.headers], body: await res.text() };
  };
  const plain = await ask("/anything");
  const answered = moduleAnswer(plain.body, TAG);
  check(plain.status === 200 && answered?.path === "/anything" && JSON.stringify(answered.env) === '["STORE"]', "the module answers any path with its source, its path and its bindings' names");
  const dropped = new Headers(plain.headers);
  check(["set-cookie", "access-control-allow-origin", "access-control-allow-credentials", "x-app-probe"].every((name) => dropped.has(name)) && dropped.get("cache-control") === "public, max-age=3600", "every module answer carries the headers the content Worker must drop");
  check(moduleAnswer(plain.body, "e2e-other") === null && moduleAnswer("not json", TAG) === null, "an answer from another run's module, or not JSON, isn't this module's");
  const echoed = await ask("/api/echo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ n: 3 }) });
  check(moduleAnswer(echoed.body, TAG)?.received?.n === 3 && moduleAnswer(echoed.body, TAG)?.method === "POST", "a write's body comes back as the module received it");
  check(JSON.stringify(moduleAnswer((await ask("/api/store")).body, TAG)?.store) === '{"seven":7}', "the module reads a row from its store");
  check(moduleAnswer((await ask("/api/store", {}, {})).body, TAG)?.store === "none", "without a store, it says so");
  const outbound = moduleAnswer((await ask("/api/outbound")).body, TAG);
  check(outboundProblems(outbound).length === 0 && sockets.length === 2, "with fetch refused and sockets refused at opened, the module's report passes");
  globalThis.fetch = async () => new Response("hello", { status: 200 });
  globalThis.__standinConnect = () => ({ opened: Promise.resolve(), writable: { getWriter: () => ({ write: async () => {} }) }, readable: { getReader: () => ({ read: async () => ({ value: new Uint8Array(5) }) }) }, close() {} });
  const open = moduleAnswer((await ask("/api/outbound")).body, TAG);
  check(outboundProblems(open).length === 4, "with the network reachable, every fetch and socket fails the check");
  globalThis.fetch = realFetch;
  check(typeof moduleAnswer((await ask("/api/spin-light")).body, TAG)?.spun === "number", "the light work answers with its result");
  // C09's two judged routes begin, then fail their own body with the fixed message; the recorded one spins and ends.
  const failsAfter = async (path) => {
    const res = await worker.fetch(new Request(`https://app.${CONTENT_DOMAIN}${path}`), {});
    const reader = res.body.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    const bodyError = await reader.read().then(() => null, (e) => String(e?.message));
    return res.status === 200 && first === "start\n" && bodyError === APP_BODY_FAILURE;
  };
  check(await failsAfter("/api/after-headers"), "the answer whose body fails within the hold begins, then fails with the fixed message");
  check(await failsAfter("/api/after-hold"), "the answer whose body fails past the hold begins, waits, then fails with the fixed message");
  const spun = await ask("/api/spin-after-hold");
  check(spun.status === 200 && spun.body.startsWith("start\n") && spun.body.endsWith("end\n"), "unstopped, the answer that spins past the hold begins, waits, does its work and ends");
  check(source.includes(`setTimeout(done, wait)`) && source.includes(`? ${WITHIN_HOLD_MS} : ${AFTER_HOLD_MS};`), "the routes wait their figures in the module itself");
} catch (error) {
  check(false, `the module ran here: ${error?.message ?? error}`);
}

// ---- judging answers ----

{
  const good = [["referrer-policy", "no-referrer"], ["x-content-type-options", "nosniff"], ["strict-transport-security", "max-age=31536000; includeSubDomains"], ["content-security-policy", "sandbox allow-scripts; default-src https://x"], ["cache-control", "no-store"], ["access-control-allow-origin", "null"]];
  check(codeHeaderProblems(good).length === 0, "the fixed headers of a host with code pass");
  check(codeHeaderProblems(good.map(([n, v]) => [n, n === "access-control-allow-origin" ? "*" : v])).length === 1, "an answer readable by any page fails");
  check(codeHeaderProblems(good.map(([n, v]) => [n, n === "cache-control" ? "public, max-age=3600" : v])).length === 1, "an answer that may be kept fails");
  check(codeHeaderProblems([...good, ["x-app-probe", "1"], ["access-control-allow-credentials", "true"]]).length === 2, "the app's own headers passed on fail");
  check(codeHeaderProblems([...good, ["set-cookie", "a=1"]]).length === 1, "a cookie set fails");

  const allowance = [["access-control-allow-origin", "null"], ["access-control-allow-methods", PREFLIGHT_ALLOWANCE.methods], ["access-control-allow-headers", PREFLIGHT_ALLOWANCE.headers], ["cache-control", "no-store"]];
  check(preflightProblem({ status: 204, body: "", headers: allowance }) === null, "the fixed preflight answer passes");
  check(preflightProblem({ status: 403, body: "", headers: allowance }) !== null && preflightProblem({ status: 204, body: "", headers: allowance.map(([n, v]) => [n, n === "access-control-allow-origin" ? "*" : v]) }) !== null, "a refused preflight, or one readable by any page, fails");

  const refusedSocket = { hostname: "h", port: 80, opened: false, bytes: 0, at: "opened", error: { name: "Error" } };
  const report = { fetches: [{ url: "x", ...OUTBOUND_REFUSAL }], sockets: [refusedSocket] };
  check(outboundProblems(report).length === 0, "fetches refused by podster-outbound and a socket refused at opened pass");
  check(outboundProblems({ ...report, fetches: [{ url: "x", status: 403, body: "other" }] }).length === 1, "a 403 that isn't podster-outbound's fails");
  check(outboundProblems({ ...report, sockets: [{ ...refusedSocket, error: { name: "ProbeTimeout" } }] }).length === 1, "a socket that only timed out isn't a refusal");
  check(outboundProblems({ ...report, sockets: [] }).length === 1 && outboundProblems(null).length === 1, "no socket tried, or no report, fails");

  const stopped = { status: 502, body: "app_error\n", headers: good };
  check(spinProblem(stopped, 800, TAG) === null, "502 app_error, quickly, with the fixed headers, passes");
  check(spinProblem(stopped, STOP_WITHIN_MS + 1, TAG) !== null, "a stop later than the bound fails: it wasn't the CPU limit");
  check(spinProblem({ status: 200, body: JSON.stringify({ from: "module", tag: TAG, spun: 1 }), headers: good }, 3000, TAG)?.includes("didn't stop"), "a spin the module finished fails, saying the limit didn't stop it");
  check(spinProblem({ status: 500, body: "x", headers: good }, 100, TAG) !== null, "any other answer fails");

  const W = WRITE_CAP.windowMs;
  const base = 1_000 * W;
  check(windowStart(base + 1234) === base && windowStart(base) === base, "windows are aligned to the epoch");
  const mid = burstPlan(base + 60_000, [base + 30_000]);
  check(mid.waitMs === 0 && mid.windowStartMs === base && mid.admitted.least === WRITE_CAP.writes - 1 && mid.admitted.most === WRITE_CAP.writes - 1, "mid-window, an earlier write in it leaves one fewer for the burst");
  const late = burstPlan(base + W - BURST_NEEDS_MS + 1, [base + 30_000]);
  check(late.waitMs === BURST_NEEDS_MS - 1 + CLOCK_MARGIN_MS && late.windowStartMs === base + W && late.admitted.least === WRITE_CAP.writes && late.admitted.most === WRITE_CAP.writes, "too near the window's end, it waits for the next, where nothing earlier counts");
  const early = burstPlan(base + 1_000, []);
  check(early.waitMs === CLOCK_MARGIN_MS - 1_000, "just after a window starts, it waits out the clock margin");
  const edge = burstPlan(base + 60_000, [base - 1_000, base + 2_000]);
  check(edge.admitted.least === WRITE_CAP.writes - 2 && edge.admitted.most === WRITE_CAP.writes, "writes within the clock margin of the window's start may or may not count");
  check(burstPlan(base + 60_000, [base - W]).admitted.most === WRITE_CAP.writes, "a write in an earlier window doesn't count");

  const now = base + 400_000;
  const spent = (retry, extra = []) => ({ status: 429, body: "write_budget_spent\n", headers: [...good, ["retry-after", retry], ["access-control-expose-headers", "retry-after"], ...extra] });
  check(budgetRefusalProblem(spent("200"), now) === null, "429 write_budget_spent with a Retry-After to the window's end passes");
  check(budgetRefusalProblem(spent("60"), now) !== null, "a Retry-After far from the window's end fails");
  check(budgetRefusalProblem(spent("0"), now) !== null && budgetRefusalProblem(spent("abc"), now) !== null && budgetRefusalProblem(spent("601"), now) !== null, "a Retry-After that isn't whole seconds within the window fails");
  check(budgetRefusalProblem({ ...spent("200"), headers: spent("200").headers.filter(([n]) => n !== "access-control-expose-headers") }, now) !== null, "a Retry-After the page can't read fails");
  check(budgetRefusalProblem({ status: 503, body: "write_budget_unknown\n", headers: good }, now) !== null, "a budget that couldn't be read isn't the budget spent");

  const line = afterHeadersLine({ status: 200, contentType: "text/plain", cacheControl: "no-store", allowOrigin: "null", text: "start\n", bytes: 6, ended: false, error: "TypeError (UND_ERR_SOCKET)", ms: 900 });
  check(line.includes("status 200") && line.includes("6 byte(s)") && line.includes("TypeError"), "what a visitor got after the headers is one line");

  // C09, judged since 2026-11-26: an aborted body or the content Worker's own 502 passes; a clean truncated 200 fails.
  const seenAs = (over) => ({ status: 200, headers: good, text: "start\n", bytes: 6, ended: false, error: "TypeError (UND_ERR_SOCKET)", ms: 900, ...over });
  const held = seenAs({ status: 502, text: "app_error\n", bytes: 10, ended: true, error: undefined });
  check(afterHeadersProblem(held, "held") === null, "stopped within the hold: the content Worker's own 502 app_error passes");
  check(afterHeadersProblem(seenAs({}), "held") !== null, "stopped within the hold: an aborted 200 fails, as the hold didn't answer it");
  check(afterHeadersProblem(seenAs({}), "aborted") === null, "stopped past the hold: a 200 whose body was aborted after the module's start passes");
  check(afterHeadersProblem(seenAs({ error: "TypeError (ERR_STREAM_PREMATURE_CLOSE)" }), "aborted") === null, "an aborted body passes whatever the socket's error code");
  check(afterHeadersProblem(held, "aborted") !== null, "stopped past the hold: a 502 fails, as it can't have been held");
  for (const expected of ["held", "aborted"]) {
    check(afterHeadersProblem(seenAs({ ended: true, error: undefined }), expected)?.includes("truncated 200"), `${expected}: a truncated 200 whose body ended normally fails, staging's 2026-11-25 answer`);
    check(afterHeadersProblem(seenAs({ ended: true, error: undefined, text: "start\nspun 1\nend\n", bytes: 17 }), expected)?.includes("didn't fail"), `${expected}: a whole answer fails, as the module's body didn't fail`);
    check(afterHeadersProblem({ status: undefined, error: "TypeError (ECONNRESET)" }, expected) !== null && afterHeadersProblem(seenAs({ status: 500, ended: true }), expected) !== null, `${expected}: no answer, or any other status, fails`);
  }
  check(afterHeadersProblem(seenAs({ error: "TimeoutError" }), "aborted")?.includes("hung"), "a body that only hung until the run gave up isn't an abort");
  check(afterHeadersProblem(seenAs({ status: 502, text: "app_error\n", ended: false, bytes: 3 }), "held") !== null && afterHeadersProblem(seenAs({ status: 502, text: "other\n", ended: true, error: undefined }), "held") !== null, "a 502 whose body failed, or that isn't app_error, fails");
  check(afterHeadersProblem(seenAs({ headers: good.map(([n, v]) => [n, n === "cache-control" ? "public, max-age=60" : v]) }), "aborted") !== null && afterHeadersProblem({ ...held, headers: good.filter(([n]) => n !== "access-control-allow-origin") }, "held") !== null, "either answer without the fixed headers fails");
  check(afterHeadersProblem(seenAs({ text: "", bytes: 0 }), "aborted") !== null, "an aborted 200 that didn't begin with the module's start fails");
  let unsaid = false;
  try {
    afterHeadersProblem(held, "either");
  } catch {
    unsaid = true;
  }
  check(unsaid, "C09 says which answer it expects");
}

// ---- the app env phase (app-env-release-phase-lib.mjs) ----

{
  const ids = ENV_PLAN.map((e) => e.id);
  check(JSON.stringify(ids) === JSON.stringify(["ENV-01", "ENV-06", "ENV-05a", "ENV-05b", "ENV-08", "ENV-09", "ENV-11a", "ENV-11b"]), "the env phase's cases, in order: ENV-01, 06, 05 (two halves), 08, 09, 11 (two halves)");
  check(JSON.stringify(ENV_PLAN.filter((e) => e.notRunHere).map((e) => e.id)) === '["ENV-05b","ENV-11b"]', "only ENV-05's approval-to-upload half and ENV-11's erasure and Cloudflare read can't be run here");
  check(ids.every((id) => !PLAN.some((e) => e.id === id)), "no env case shares an ID with an M6 check");
  const outcome = (status) => {
    const results = new EnvResults(ENV_PLAN, () => {});
    for (const entry of ENV_PLAN) results.add(entry.id, entry.notRunHere ? "notRun" : status(entry), "");
    return { results, ...envOutcome(results, ENV_PLAN) };
  };
  const all = outcome(() => "pass");
  check(all.code === 0 && all.results.tally() === "ENV: 6 passed, 0 failed, 2 not run", "every case that can run passed: exit 0, and the tally counts the two not run here");
  const one = outcome((e) => (e.id === "ENV-08" ? "fail" : "pass"));
  check(one.code === 1 && JSON.stringify(one.failed) === '["ENV-08"]' && one.results.tally() === "ENV: 5 passed, 1 failed, 2 not run", "a failed case fails the phase, named, and is counted");
  const late = outcome((e) => (e.id === "ENV-09" ? "notRun" : "pass"));
  check(late.code === 1 && JSON.stringify(late.unshown) === '["ENV-09"]', "a case not run for want of time isn't shown, so the phase isn't passed");
  const lines = [];
  const printed = new EnvResults(ENV_PLAN, (line) => lines.push(line));
  printed.add("ENV-01", "pass", "seen");
  printed.add("ENV-05b", "notRun", "why");
  check(lines[0].startsWith("PASS ENV-01") && lines[1].startsWith("NOT RUN ENV-05b"), "env results print as PASS and NOT RUN");
  const refused = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  check(refused(() => printed.add("ENV-05b", "pass")) && refused(() => printed.add("ENV-11b", "pass")) && refused(() => printed.add("M6-C01", "pass")) && refused(() => printed.add("ENV-06", "skipped")), "a case gets one result, a case not run here can't pass, and no other ID or status is taken");
  const t0 = 1_000_000;
  check(outOfTime(t0, t0) === null && outOfTime(t0, t0 + RUN_BUDGET_MS - CASE_NEEDS_MS) === null, "a case may start with the run's budget less its need left");
  const tooLate = outOfTime(t0, t0 + RUN_BUDGET_MS - CASE_NEEDS_MS + 1);
  check(typeof tooLate === "string" && tooLate.startsWith("not run, out of time") && CASE_NEEDS_MS >= 2 * (300 + 180) * 1000, "with less, it's not run, out of time; a case's need covers ENV-08's two releases and two host waits");
  check(RUN_BUDGET_MS <= HARD_STOP_MS && HARD_STOP_MS + 4 * 60_000 <= 60 * 60_000 && hardStopIn(t0, t0) === HARD_STOP_MS && hardStopIn(t0, t0 + HARD_STOP_MS + 5) === 0, "the last case that may start ends by the budget, before the run's hard stop, which leaves the job's 60 minutes room for its start and clean-up");
  const files = envAppFiles(TAG);
  check(JSON.stringify(Object.keys(files).sort()) === '["site/index.html","site/podster-app.json","site/worker/index.js"]' && JSON.stringify(JSON.parse(files["site/podster-app.json"])) === JSON.stringify(ENV_MANIFEST) && ENV_MANIFEST.store === false, "room E1's app is a page, a manifest with no store, and one module, under site/");
  check(refused(() => envModuleSource("Not A Tag")), "a tag that isn't lowercase letters, digits and dashes is refused for the env module");
  const value = testValue(Buffer.alloc(10, 7));
  check(/^qa-[0-9a-f]{20}$/.test(value) && value.length >= 8 && !Object.values(files).some((text) => text.includes("qa-")), "a test value is a qa- string long enough for the scrub, and no value is in the committed files");
  try {
    const source = envModuleSource(TAG);
    const loaded = join(scratch, "env-module.mjs");
    writeFileSync(loaded, source);
    check(spawnSync(process.execPath, ["--check", loaded], { encoding: "utf8" }).status === 0 && !/import /.test(source), "the env module is valid JavaScript and imports nothing");
    const { default: worker } = await import(loaded);
    const ask = async (path, env) => (await worker.fetch(new Request(`https://app.${CONTENT_DOMAIN}${path}`), env)).text();
    const answered = envAnswer(await ask("/api/env", { [ENV_NAME]: value }), TAG);
    check(answered?.value === value && sameNames(answered.names, [ENV_NAME]) && envAnswerState(answered, value) === "expected", "run here with the variable bound, /api/env answers its value and its one binding name");
    check(envAnswerState(answered, testValue(Buffer.alloc(10, 8))) === "other", "another value is told apart, as a word, never the value");
    const none = envAnswer(await ask("/api/env", {}), TAG);
    check(none?.value === null && none.names.length === 0 && none.others === 0 && envAnswerState(none, value) === "other", "with nothing bound, it answers no value and no names");
    const otherBody = await ask("/api/env", { [ENV_NAME]: value, STORE: {}, EXTRA_NAME: "x" });
    const withOthers = envAnswer(otherBody, TAG);
    check(sameNames(withOthers?.names, [ENV_NAME]) && withOthers.others === 2 && !otherBody.includes("STORE") && !otherBody.includes("EXTRA_NAME"), "any other binding is only counted, never named");
    check(envAnswer(await ask("/other", { [ENV_NAME]: value }), TAG) === null && envAnswer(await ask("/api/env", { [ENV_NAME]: value }), "other-tag") === null && envAnswer("<!doctype html>", TAG) === null && envAnswerState(null, value) === "no-module", "another path, another run's module, or a page isn't an env answer");
  } catch (error) {
    check(false, `the env module ran here: ${error?.message ?? error}`);
  }
  check(noChanges({ added: [], changed: [], removed: [] }) && noChanges({}) && !noChanges(null) && !noChanges({ changed: [ENV_NAME] }), "a changes object names nothing only when all three lists are empty");
  // The phase itself, against a stand-in of the API: a late start runs nothing, and a stop mid-case still lets clean-up
  // switch release off in the room it made.
  try {
    const { envPhase } = await import("./app-env-release-phase.mjs");
    const { Halt } = await import("./m6-release-run.mjs");
    const sent = [];
    const answer = (method, path) => {
      sent.push(`${method} ${path.replace(/wsp_standin/, "W")}`);
      if (path === "/v1/workspaces") return { id: "wsp_standin" };
      if (path.endsWith("/release-config") && method === "GET") return { enabled: true, version: 1 };
      if (path.endsWith("/release-config")) return { enabled: false };
      if (path.endsWith("/app-env") && method === "GET") return { version: 0, variables: [] };
      if (path.includes("/app-env/")) return { version: 1 };
      if (path.endsWith("/releases") && method === "POST") return { id: "rel_standin", state: "awaiting_approval" };
      if (path.endsWith("/release-approvals")) return { releases: [{ id: "rel_standin", env_version: 1 }] };
      if (path.endsWith("/approve")) return { id: "rel_standin", state: "queued" };
      return {};
    };
    const person = (label) => ({ id: `per_${label}`, dash: async (method, path) => ({ ok: true, status: 200, body: answer(method, path) }), must: async (method, path) => answer(method, path), createRoom: async () => answer("POST", "/v1/workspaces").id, policyVersion: async () => 1, addAgent: async () => ({}) });
    const standinRun = (stopInWait) => {
      const state = { stopping: false, why: "" };
      return {
        state, say: () => {}, secret: (v) => v, leftBehind: [], grants: new Map(), out: (l) => l,
        get stopping() { return state.stopping; },
        get why() { return state.why; },
        within: async () => {
          if (stopInWait) Object.assign(state, { stopping: true, why: HARD_STOP_WHY });
          throw new Halt(state.why);
        },
        pause: async () => {}, hostAsk: async () => ({ status: 404, body: "" }), addPerson: async () => {}, setUpRepository: async () => {}, give: async () => ({}),
        newTask: async (_, name, at) => ({ id: `tsk_${name}`, room: at, mergeSha: "a".repeat(40) }), changeAndMerge: async (_, task) => task, markerNamed: async () => 1, hostDown: async () => 1,
      };
    };
    const publisher = { published: new Map(), publish: async (_, id) => (publisher.published.set(id, true), { ok: true }) };
    const phaseOf = (run, startedMs) => {
      const results = new EnvResults(ENV_PLAN, () => {});
      return { results, phase: envPhase({ run, owner: person("owner"), admin: person("admin"), coder: { id: "agt" }, team: "org", publisher, options: { releaseWait: 1, takedownWait: 1 }, runName: "selftest", tag: TAG, results, startedMs }) };
    };
    const late = phaseOf(standinRun(false), Date.now() - (RUN_BUDGET_MS - CASE_NEEDS_MS + 60_000));
    await late.phase.run();
    check(sent.length === 0 && late.results.results.every((r) => r.status === "notRun") && late.results.results.filter((r) => r.detail.startsWith("not run, out of time")).length === 6 && (await late.phase.cleanUp()).length === 0, "started late, every case is NOT RUN, out of time, no room is made, and clean-up has nothing to do");
    const stopped = phaseOf(standinRun(true), Date.now());
    let halted = null;
    await stopped.phase.run().catch((error) => (halted = error));
    const lines = await stopped.phase.cleanUp();
    check(halted instanceof Halt && halted.message === HARD_STOP_WHY && !stopped.results.has("ENV-01"), "stopped at the deadline while a release settles, the phase ends with Halt, leaving the case to the run's not-run line");
    check(sent.includes("PUT /v1/workspaces/W/release-config") && sent.at(-1) === "PUT /v1/workspaces/W/release-config" && lines.length === 1 && lines[0].includes("wsp_standin") && lines[0].startsWith("release is off"), "clean-up still switches release off in the room it made, and names the room");
  } catch (error) {
    check(false, `the phase ran against the stand-in: ${error?.message ?? error}`);
  }
  const phase = readFileSync(join(here, "app-env-release-phase.mjs"), "utf8");
  check(!/spawn\(|playwright|api\.cloudflare\.com|gh run/.test(phase), "the phase starts no process or browser and calls no Cloudflare API or gh run");
  check(!/say\([^\n]*\b(first|value|now)\b\)/.test(phase) && (phase.match(/run\.secret\(value\)/g) ?? []).length === 1, "the phase never prints a value, and each value it sets is scrubbed first");
  check(/env_version: view\.env_version/.test(phase) && /release_env_changed/.test(phase) && /rollback_env\?\.changed_since/.test(phase), "it approves with the version the approval read showed, and checks release_env_changed and rollback_env.changed_since");
}

// ---- the script's source ----

{
  const script = readFileSync(join(here, "m6-code-app-staging.mjs"), "utf8");
  check(!/spawn\(/.test(script) && !/playwright/.test(script), "the script starts no process of its own and no browser: git is m6-release-run.mjs's");
  check(!/api\.cloudflare\.com|gh run|npx /.test(script), "it names no Cloudflare API host itself, no npx tool and no gh run");
  const lib = readFileSync(join(here, "m6-code-app-staging-lib.mjs"), "utf8");
  check((lib.match(/api\.cloudflare\.com/g) ?? []).length === 1 && (lib.match(/fetchFn\(/g) ?? []).length === 1 && /fetchFn\([^\n]*method: "GET"/.test(lib) && (script.match(/listStores\(/g) ?? []).length === 1, "its one call to Cloudflare's API is the store list's GET, from one place");
  check(script.includes("publisher.stop()") && script.includes("cleanUpShared()") && /enabled: false/.test(script), "clean-up switches release off, makes the room private, and runs the shared clean-up");
  check(/run\.stop\(HARD_STOP_WHY\)/.test(script) && /hardStopIn\(started, Date\.now\(\)\)/.test(script) && script.indexOf("clearTimeout(hardStop)") < script.indexOf("cleanupLines = await cleanUp()") && script.indexOf("clearTimeout(hardStop)") > 0, "the run stops itself at its hard deadline, and its clean-up runs after");
  check(script.includes("if (env) said.push(...(await env.cleanUp()") && script.indexOf("env.cleanUp()") < script.indexOf("publisher.stop()"), "clean-up switches release off in the env phase's rooms before the rooms are made private");
  check(script.includes('run.mask(owner.id, "[owner]")') && script.includes('run.mask(admin.id, "[admin]")'), "both people's IDs are printed as their role");
  check(script.includes("quiet: true") && /for \(let n = 1; n <= WRITE_CAP\.writes \+ BURST_SPARE; n\+\+\)/.test(script), "the burst is bounded and sent one at a time");
}

// ---- the script itself ----

const contract = readFileSync(join(root, "packages/contracts/openapi.yaml"), "utf8");
const noGrant = join(scratch, "openapi-no-deploy.yaml");
writeFileSync(noGrant, contract.replace(/(action: \{ type: string, enum: \[)([^\]]*)\]/g, (whole, start, list) => `${start}${list.split(",").map((v) => v.trim()).filter((v) => v !== "deploy").join(", ")}]`));
const SECRET = "x".repeat(40);
/** Runs the script, with the stand-in in `mode` when given. Answers its exit code, its output and the stand-in's counts. */
function script(args, { mode, secret = SECRET, extra = {} } = {}) {
  const env = { PATH: process.env.PATH, HOME: scratch, ...(secret ? { PODSTER_E2E_SIGNUP_SECRET: secret } : {}), ...(mode ? { M6_RELEASE_STANDIN: mode } : {}), ...extra };
  const preload = mode ? ["--import", join(here, "m6-release-staging-standin.mjs")] : [];
  const done = spawnSync(process.execPath, [...preload, join(here, "m6-code-app-staging.mjs"), ...args], { cwd: here, env, encoding: "utf8", timeout: 60_000 });
  const out = `${done.stdout}${done.stderr}`;
  const counted = out.match(/stand-in: (\d+) requests, (\d+) sign-ups, (\d+) sign-outs/);
  return { code: done.status, out, requests: counted ? Number(counted[1]) : null, signUps: counted ? Number(counted[2]) : null, signOuts: counted ? Number(counted[3]) : null };
}
const base = ["--base-url", STAGING];
try {
  {
    const help = script(["--help"], { secret: null });
    check(help.code === 0 && /^Usage:/m.test(help.out), "--help prints the usage and exits 0");
    check(script(["--base-url", "https://example.com"]).code === EXIT.refused, "another host exits 2");
  }
  {
    const dry = script([...base, "--dry-run"], { mode: "edge-down" });
    check(dry.code === 0 && dry.out.includes("Nothing was sent") && dry.requests === 0, "a dry run on this checkout's contract exits 0 and sends nothing");
    check(PLAN.every((entry) => dry.out.includes(entry.id)) && dry.out.includes("[needs: PODSTER_E2E_STORE_LIST_TOKEN and PODSTER_E2E_CONTENT_ACCOUNT_ID]") && !dry.out.includes("[recorded, not judged:"), "the dry run prints every check, marking the one that needs secrets, and none as only recorded");
    check(ENV_PLAN.every((entry) => dry.out.includes(entry.id)) && (dry.out.match(/\[not run here: /g) ?? []).length === 2, "the dry run prints the env phase's cases, marking the two not run here");
    check(dry.out.includes("The store's deletion (M6-CX1): skipped, needs PODSTER_E2E_STORE_LIST_TOKEN and PODSTER_E2E_CONTENT_ACCOUNT_ID"), "without the store-list secrets, the dry run says the store's deletion is skipped and what it needs");
    const storeToken = "s".repeat(44);
    const storeAccount = "c".repeat(32);
    const withStore = script([...base, "--dry-run"], { mode: "edge-down", extra: { PODSTER_E2E_STORE_LIST_TOKEN: storeToken, PODSTER_E2E_CONTENT_ACCOUNT_ID: storeAccount } });
    check(withStore.code === 0 && withStore.requests === 0 && withStore.out.includes("The store's deletion (M6-CX1): checked from the content account's D1 list, read-only") && !withStore.out.includes(storeToken) && !withStore.out.includes(storeAccount), "with them, the dry run says it will be checked, sends nothing, and prints neither");
    const badStore = script([...base, "--dry-run"], { mode: "edge-down", extra: { PODSTER_E2E_STORE_LIST_TOKEN: "short", PODSTER_E2E_CONTENT_ACCOUNT_ID: storeAccount } });
    check(badStore.out.includes("The store's deletion (M6-CX1): fails: PODSTER_E2E_STORE_LIST_TOKEN isn't shaped like a Cloudflare API token"), "a malformed store-list token is named as a failure, not a skip");
    const missingGrant = script([...base, "--dry-run", "--contract", noGrant], { mode: "edge-down" });
    check(missingGrant.code === EXIT.releaseNotOn && missingGrant.out.includes("no route gives a deploy grant") && missingGrant.requests === 0, "a contract without the deploy grant exits 3, naming it, and sends nothing");
    const noSecret = script([...base, "--dry-run"], { mode: "edge-down", secret: null });
    check(noSecret.code === EXIT.refused && noSecret.requests === 0, "a dry run without the sign-up secret exits 2");
    const realNoSecret = script([...base], { mode: "edge-down", secret: null });
    check(realNoSecret.code === EXIT.refused && realNoSecret.requests === 0, "a real run without the sign-up secret exits 2 and sends nothing");
  }
  {
    const down = script([...base], { mode: "edge-down" });
    check(down.code === EXIT.refused && down.signUps === 0 && down.out.includes("No sign-up was taken"), "an edge that answers 502 fails the preflight: exit 2, no sign-up");
    const off = script([...base], { mode: "off" });
    check(off.code === EXIT.releaseNotOn && off.signUps === 0 && off.out.includes("deploy_release"), "release off on staging: exit 3, no sign-up, naming deploy_release");
    const noContent = script([...base], { mode: "no-content" });
    check(noContent.code === EXIT.releaseNotOn && noContent.signUps === 0 && noContent.out.includes(CONTENT_DOMAIN), "no content Worker on the content domain: exit 3, no sign-up");
    const notAvailable = script([...base], { mode: "not-available" });
    check(notAvailable.code === EXIT.releaseNotOn && notAvailable.signUps === 1 && notAvailable.signOuts === 1 && notAvailable.out.includes("release_not_available"), "a provider with the release path incomplete: exit 3 after the owner's sign-up alone, signed out");
    check(!notAvailable.out.includes(SECRET) && !/podster_session=s{10}/.test(notAvailable.out), "neither the sign-up secret nor the session reaches the output");
    check(!notAvailable.out.includes("per_e2e_standin") && notAvailable.out.includes("[owner]"), "the owner's person ID is printed as [owner]");
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} case(s) failed.` : "\nm6-code-app-staging-selftest: every case passed.");
process.exit(failed ? 1 : 0);
