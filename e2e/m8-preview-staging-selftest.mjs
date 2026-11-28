// Checks the parts of M8's staging run for previews that need no network: its plan and exit code, the figures it holds
// the deployed content Worker, the application host and the API to (read from apps/content, apps/web and crates/core),
// the app it previews (its module run here), and how it judges a preview host's and a production host's answers. Then
// the script itself: --help, dry runs, which send nothing, and runs against m8-preview-staging-standin.mjs, which
// answers every request on this machine, for each way it refuses before it has anything to check.
//
//   npm ci          (once, in this directory: the script itself imports lib.mjs's packages)
//   node m8-preview-staging-selftest.mjs
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  bounded, CHECKS_S, STORE_GONE_WAIT_MS, FULL_ONLY, MODES, planFor, QUICK_DEADLINE_S, QUICK_IDS, SESSION_MARGIN_S, TEST_SESSION_S, Unfinished, untilStopped,
  ACCESS_PER_MINUTE, ACCESS_REFUSED_TITLE, accessRedirect, APP_HEADERS, appFiles, cleanUpRooms, STORE_LIST_SECRETS, base64url, cookieFrom, cookieHeader, ENGINES, ENTER_PATH, ENTER_TITLE, enterParts, EXIT, forged, fromApp, MANIFEST, moduleAnswer, moduleSource, pageOf, parseArgs, PLAN, PODSTER_METHODS, PODSTER_PATHS, podsterExpected, podsterProblem, previewCapabilities, previewCookieProblem, previewFixed,
  previewHeaderProblems, previewPolicy, previewProblem, PREVIEW_ROBOTS, PREVIEW_SANDBOX, productionHeaderProblems, productionPolicy, Results, runOutcome, SESSION_COOKIE, SESSION_COOKIE_MAX_AGE_S, SIGN_UPS, STAGING, STAGING_APP, STATE_COOKIE, STATE_COOKIE_MAX_AGE_S, stateHash, stateRandom, TICKET_TTL_MS, UPLOADS_PER_HOUR, urlCarriesToken,
} from "./m8-preview-staging-lib.mjs";
import { hostRequest } from "./host-request.mjs";

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`Usage: node m8-preview-staging-selftest.mjs

Checks M8's staging run for previews without the network: its plan and exit code, the figures it expects of the
content Worker, the application host and the API, the app's module (run here), how it judges answers, a dry run and
runs against m8-preview-staging-standin.mjs. Run npm ci in this directory once first. It takes no options and sends
nothing anywhere.`);
  process.exit(0);
}

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const missing = ["@auth/agent", "@modelcontextprotocol/sdk/client/index.js", "playwright"].filter((name) => {
  try {
    import.meta.resolve(name);
    return false;
  } catch {
    return true;
  }
});
if (missing.length) {
  console.error(`m8-preview-staging-selftest: e2e's packages aren't installed (${missing.join(", ")} not found). Run npm ci in e2e first. No case was run.`);
  process.exit(2);
}

let failed = 0;
const check = (passed, title) => {
  if (!passed) failed++;
  console.log(`${passed ? "ok  " : "FAIL"} ${title}`);
};
const read = (path) => readFileSync(join(root, path), "utf8");

// ---- the plan and the exit code ----

{
  const ids = PLAN.map((entry) => entry.id);
  check(new Set(ids).size === ids.length, "every check's ID is its own");
  check(JSON.stringify(PLAN.filter((e) => e.notShown).map((e) => e.id)) === '["M8-P07N","M8-P11","M8-P13"]', "only the nameless cookie, the custom preview hostname and the replace-before-approval case are NOT SHOWN, each with why");
  check(JSON.stringify(PLAN.filter((e) => e.needs).map((e) => [e.id, e.needs])) === JSON.stringify([["M8-P14S", STORE_LIST_SECRETS]]) && STORE_LIST_SECRETS.join() === "PODSTER_E2E_STORE_LIST_TOKEN,PODSTER_E2E_CONTENT_ACCOUNT_ID", "only the preview store's deletion needs secrets: M6-CX1's two");
  check(PLAN.find((e) => e.id === "M8-P11").notShown.includes("PR 650"), "the custom preview hostname names PR 650 as why it isn't shown");
  const owed = [
    ["M8-P02", "production"], ["M8-P03", "preview of build B"], ["M8-P04", "Anonymous"], ["M8-P04B", "Anonymous"], ["M8-P06", "another organization"], ["M8-P06B", "another organization"],
    ["M8-P08", "removed"], ["M8-P08B", "removed"], ["M8-P05B", "fragment-ticket"], ["M8-P05", "noindex"], ["M8-X01", "Production's answers are unchanged"], ["M8-P15", "/__podster/"], ["M8-X02", "Service-Worker"],
    ["M8-X03", "Popups and frames"], ["M8-P12", "audit record"], ["M8-P10", "failed replacement"], ["M8-P14", "Delete the preview"],
    ["M8-P07H", "another room's preview host"], ["M8-P09", "isn't there on production"], ["M8-P14S", "preview's store"], ["M8-P07L", `exactly ${ACCESS_PER_MINUTE} asks`],
  ];
  check(owed.every(([id, word]) => PLAN.find((e) => e.id === id)?.title.includes(word)), "every item the brief and the plan owe step 12 has a check");
  check(["M8-P04B", "M8-P05B", "M8-P06B", "M8-P08B", "M8-X03"].every((id) => PLAN.find((e) => e.id === id).title.includes("Chromium, Firefox and WebKit")) && ENGINES.join() === "chromium,firefox,webkit", "every browser case runs in each engine");
  const order = (id) => ids.indexOf(id);
  check(order("M8-P02") < order("M8-P03") && order("M8-P03") < order("M8-P04") && order("M8-P08") < order("M8-P08B") && order("M8-P08B") < order("M8-P12") && order("M8-P12") < order("M8-P10") && order("M8-P10") < order("M8-P14"), "A, then B's preview, then access, then the removal, the publish, the failed replacement and the deletion");
  const outcome = (status) => {
    const results = new Results(PLAN, () => {});
    for (const entry of PLAN) results.add(entry.id, entry.notShown ? "notShown" : status(entry), "");
    return runOutcome(results, PLAN);
  };
  check(outcome(() => "pass").code === 0, "every judged check passed: exit 0, NOT SHOWN aside");
  const one = outcome((entry) => (entry.id === "M8-X03" ? "fail" : "pass"));
  check(one.code === 1 && JSON.stringify(one.failed) === '["M8-X03"]', "a failure fails the run, named");
  const partial = new Results(PLAN, () => {});
  partial.add("M8-P01", "pass");
  check(runOutcome(partial, PLAN).code === 1, "a judged check with no result fails the run");
  const lines = [];
  const printed = new Results(PLAN, (line) => lines.push(line));
  printed.add("M8-P01", "pass");
  printed.add("M8-P02", "fail", "why");
  printed.add("M8-P11", "notShown", "why");
  check(["PASS M8-P01", "FAIL M8-P02", "NOT SHOWN M8-P11"].every((start, at) => lines[at].startsWith(start)) && printed.summary() === "1 passed, 1 failed, 1 not shown", "results print as PASS, FAIL and NOT SHOWN, and the summary counts each");
  const throws = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  check(throws(() => printed.add("M8-P01", "pass")) && throws(() => printed.add("M8-P99", "pass")) && throws(() => printed.add("M8-P03", "notShown")) && throws(() => printed.add("M8-P13", "pass")), "a second result, an unplanned ID, a judged check NOT SHOWN, and a NOT SHOWN one judged are each refused");
  const skippedRun = (() => {
    const results = new Results(PLAN, () => {});
    for (const entry of PLAN) results.add(entry.id, entry.notShown ? "notShown" : entry.needs ? "skipped" : "pass", "");
    return runOutcome(results, PLAN);
  })();
  check(skippedRun.code === 0 && skippedRun.skipped.join() === "M8-P14S", "a check skipped for want of its secrets doesn't change the exit code, and is named");
  check(throws(() => new Results(PLAN, () => {}).add("M8-P14", "skipped")), "a check that needs nothing can't be skipped");
  check(SIGN_UPS.length === 4, "four test sign-ups: the owner, the admin, a member and a person in another organization");
}

// ---- the figures, read where they're defined ----

{
  const preview = read("apps/content/src/preview.ts");
  const handle = read("apps/content/src/handle.ts");
  const has = (text, line) => text.includes(line);
  check(has(preview, `export const SESSION_COOKIE = "${SESSION_COOKIE}";`) && has(preview, `export const STATE_COOKIE = "${STATE_COOKIE}";`), "the two cookie names are the content Worker's");
  check(has(preview, `export const ENTER_PATH = "${ENTER_PATH}";`) && has(preview, 'export const PODSTER_PREFIX = "/__podster";') && PODSTER_PATHS.every((p) => p.startsWith("/__podster")), "the exchange path and the prefix are the content Worker's");
  check(has(preview, `export const PREVIEW_SANDBOX = "${PREVIEW_SANDBOX}";`), "the preview sandbox is the content Worker's");
  check(has(preview, `export const PREVIEW_ROBOTS = ${JSON.stringify(PREVIEW_ROBOTS)};`), "robots.txt is the content Worker's");
  check(has(preview, "export const TICKET_TTL_MS = 60 * 1000;") && TICKET_TTL_MS === 60_000, "a ticket lives 60 seconds");
  check(has(preview, "export const STATE_COOKIE_MAX_AGE_S = 12 * 60 * 60;") && STATE_COOKIE_MAX_AGE_S === 43_200 && has(preview, "export const SESSION_MAX_TTL_MS = 60 * 60 * 1000;") && SESSION_COOKIE_MAX_AGE_S === 3600, "the state cookie lasts 12 hours and a session at most an hour");
  check(has(preview, `<title>${ENTER_TITLE}</title>`) && has(preview, "\"default-src 'none'\""), "the exchange page's title and policy are the content Worker's");
  check(has(preview, "return `${name}=${value}; Max-Age=${maxAgeS}; Path=/; Secure; HttpOnly; SameSite=Lax`;"), "the content Worker sets both cookies host-only, Secure, HttpOnly and Lax");
  const policy = productionPolicy("https://h.podster.site").split("; ");
  const fromHandle = handle.slice(handle.indexOf("export function sandboxPolicy"), handle.indexOf('].join("; ");', handle.indexOf("export function sandboxPolicy")));
  const directives = [...fromHandle.matchAll(/^\s+(?:"([^"]+)"|`([^`]+)`),$/gm)].map((m) => (m[1] ?? m[2]).replaceAll("${origin}", "https://h.podster.site"));
  check(JSON.stringify(directives) === JSON.stringify(policy), "the production policy is handle.ts's sandboxPolicy, directive for directive");
  check(previewPolicy("https://h.podster.site") === [PREVIEW_SANDBOX, ...policy.slice(1)].join("; "), "the preview policy is production's with allow-same-origin, and nothing else changed");
  const previewBlock = handle.slice(handle.indexOf("function previewFixedHeaders"), handle.indexOf("function own("));
  const fixed = previewFixed("h.podster.site");
  check(Object.entries(fixed).every(([name, value]) => name === "content-security-policy" ? previewBlock.includes("previewSandboxPolicy(sandboxPolicy(site.origin))") : name === "strict-transport-security" ? previewBlock.includes("hstsFor(site.custom)") : previewBlock.includes(`headers.set("${name}", "${value}");`)) && (previewBlock.match(/headers\.set\(/g) ?? []).length === Object.keys(fixed).length, "the preview's fixed headers are handle.ts's previewFixedHeaders, one for one");
  check(has(handle, 'return own(request, site, 403, "preview_write_not_same_origin")') && has(handle, 'return own(request, site, 403, "preview_exchange_not_same_origin")') && has(handle, 'return own(request, site, 403, "no_service_workers")'), "the refusal codes P07b, P07 and X02 expect are the content Worker's");
  const web = read("apps/web/lib/preview-access.ts");
  check(web.includes(`const refused = () => page(404, "${ACCESS_REFUSED_TITLE}"`) && web.includes("isTopLevelNavigation") && read("apps/web/lib/gateway/server.ts").includes("export const signInPath = (next: string) => `/sign-in?next="), "the application host's refusal page, its top-level-only rule and its sign-in path are what the browser cases expect");
  const core = read("crates/core/src/preview_access.rs");
  check(core.includes(`pub const PER_PERSON_PER_MINUTE: usize = ${ACCESS_PER_MINUTE};`), "a person's asks a minute are core's");
  check(read("crates/core/src/release_driver.rs").includes(`pub const MAX_UPLOAD_ATTEMPTS_PER_ROOM_PER_HOUR: u32 = ${UPLOADS_PER_HOUR};`) && read("crates/core/src/release.rs").includes("pub const READ_WINDOW_MS: i64 = 60 * 60 * 1000;"), "the room's upload attempts an hour are core's");
  const parsedArgs = parseArgs(["--base-url", STAGING], {});
  check(parsedArgs.options.uploadWait >= 3600 + parsedArgs.options.releaseWait, "the upload wait covers the rolling hour and a release's own wait");
  const workflow = read(".github/workflows/m8-preview-staging.yml");
  const timeouts = /timeout-minutes: \$\{\{ inputs\.mode == 'full' && (\d+) \|\| (\d+) \}\}/.exec(workflow);
  const minutes = Number(timeouts?.[1]);
  const quickMinutes = Number(timeouts?.[2]);
  const o = parsedArgs.options;
  // Both modes' worst cases, the checks' own time included, fit inside the run's deadline, and the deadline inside the
  // test sessions, which clean-up needs and which can't be renewed.
  const sessionLimit = TEST_SESSION_S - SESSION_MARGIN_S;
  const waitsSeconds = 2 * o.setupWait + 4 * o.mergeWait + o.releaseWait * 3 + 2 * o.uploadWait - 3600 + 2 * o.takedownWait + o.revokeWait + STORE_GONE_WAIT_MS / 1000 + CHECKS_S;
  check(o.deadline >= waitsSeconds && o.deadline <= sessionLimit && waitsSeconds <= sessionLimit, `a full run's deadline, ${o.deadline} s, outlasts its waits and checks (${waitsSeconds} s, the two upload waits overlapping by an hour) and ends by the test sessions' ${sessionLimit} s`);
  check(workflow.includes(`2 x ${o.uploadWait.toLocaleString("en")} - 3,600`) && workflow.includes(`total   =  ${waitsSeconds.toLocaleString("en")}`), "the workflow's comment shows a full run's sum as the self-test computes it");
  check(minutes * 60 >= o.deadline + 15 * 60, `the workflow's ${minutes} minutes leave clean-up at least 15 minutes after the run's deadline`);
  // A quick run: one repository, two merges, production A and preview B, then the access checks and Chromium's cases.
  const q = parseArgs(["--base-url", STAGING, "--mode", "quick"], {}).options;
  const quickWaits = q.setupWait + 2 * q.mergeWait + 2 * q.releaseWait + 3 * 61 + 10 * 60;
  check(q.deadline === QUICK_DEADLINE_S && q.deadline >= quickWaits, `a quick run's deadline, ${q.deadline} s, outlasts its waits (${quickWaits} s)`);
  check(quickMinutes * 60 >= q.deadline + 15 * 60 && quickMinutes < minutes, `the workflow's ${quickMinutes} minutes for a quick run leave clean-up at least 15 minutes after its deadline`);
  check(q.deadline <= sessionLimit && quickWaits <= sessionLimit, "a quick run's deadline and waits end before the test sessions do");
  check(/inputs:\n {6}mode:\n[^]*?type: choice\n {8}options: \[quick, full\]\n {8}default: quick\n/.test(workflow) && workflow.includes(`M8_MODE: \${{ inputs.mode }}`) && workflow.includes('--mode "$M8_MODE"') && !/--mode \$\{\{/.test(workflow), "the workflow's mode is quick or full, quick by default, and reaches the command as an environment variable");
  check((workflow.match(/- if: inputs\.mode == 'full'\n {8}run: node install-browser\.mjs --browser=(firefox|webkit)\n/g) ?? []).length === 2, "a quick run installs Chromium alone");
  check(/workflow_dispatch:\n {4}inputs:\n[^]*?\n\npermissions:\n {2}contents: read\n/.test(workflow) && workflow.includes("environment: staging-e2e") && workflow.includes("exec node m8-preview-staging.mjs --base-url https://gateway-staging.podster.dev") && !/pull_request|push:|schedule:/.test(workflow), "the workflow is started by hand, reads contents only, uses staging-e2e and execs the run");
  check(ENGINES.every((engine) => workflow.includes(engine === "chromium" ? "node install-browser.mjs\n" : `node install-browser.mjs --browser=${engine}`)) && workflow.includes("node m8-preview-staging-selftest.mjs"), "the workflow installs each browser and runs this self-test first");
  check((workflow.match(/\$\{\{ secrets\.[A-Z0-9_]+ \}\}/g) ?? []).join() === ["PODSTER_E2E_SIGNUP_SECRET", ...STORE_LIST_SECRETS].map((name) => `\${{ secrets.${name} }}`).join(), "the workflow passes the sign-up secret and M8-P14S's two, and nothing else");
  const ci = read(".github/workflows/ci.yml");
  check(ci.includes("      - run: node m8-preview-staging-selftest.mjs\n        working-directory: e2e"), "CI's selftests job runs this self-test");
  const helpCheck = read("e2e/help-check.mjs");
  check(helpCheck.includes('"e2e/m8-preview-staging-lib.mjs"') && helpCheck.includes('"e2e/m8-preview-staging-standin.mjs"'), "help-check lists the library and the stand-in as no entry points");
}

// ---- judging answers ----

{
  const host = "abcdefghijklmnopqrstuvwxyz.podster.site";
  const good = Object.entries(previewFixed(host));
  check(previewHeaderProblems(good, host).length === 0, "the preview's fixed headers pass");
  check(previewHeaderProblems([...good, ["access-control-allow-origin", "*"]], host).some((p) => p.includes("Allow-Origin")), "any Access-Control-Allow-Origin on a preview answer fails");
  check(previewHeaderProblems(good.map(([n, v]) => [n, n === "content-security-policy" ? productionPolicy(`https://${host}`) : v]), host).length === 1, "a preview answer with production's policy fails");
  check(previewHeaderProblems(good.filter(([n]) => n !== "cross-origin-opener-policy"), host).length === 1 && previewHeaderProblems(good.filter(([n]) => n !== "x-robots-tag"), host).length === 1, "a preview answer without COOP, or without noindex, fails");
  check(previewHeaderProblems([...good, ["set-cookie", "a=b"]], host).length === 1 && previewHeaderProblems([...good, ["set-cookie", "a=b"]], host, { cookies: true }).length === 0, "a cookie on a preview answer fails unless the gate or the exchange set it");
  check(APP_HEADERS.every((name) => previewHeaderProblems([...good, [name, "1"]], host).length === 1), "each of the app's own headers fails a preview answer");
  const enterHeaders = good.map(([n, v]) => [n, n === "content-security-policy" ? `default-src 'none'; script-src 'sha256-x'; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'; ${PREVIEW_SANDBOX}` : v]);
  check(previewHeaderProblems([...enterHeaders, ["x-frame-options", "DENY"]], host, { exchangePage: true }).length === 0 && previewHeaderProblems(enterHeaders, host, { exchangePage: true }).length === 1, "the exchange page passes with its own policy and DENY, and fails without DENY");
  const prod = [["referrer-policy", "no-referrer"], ["x-content-type-options", "nosniff"], ["strict-transport-security", "max-age=31536000; includeSubDomains"], ["content-security-policy", productionPolicy(`https://${host}`)], ["cache-control", "no-store"], ["access-control-allow-origin", "null"]];
  check(productionHeaderProblems(prod, host).length === 0, "production's headers as before M8 pass");
  check(productionHeaderProblems(prod.map(([n, v]) => [n, n === "content-security-policy" ? previewPolicy(`https://${host}`) : v]), host).includes("the policy isn't production's exactly"), "production with allow-same-origin fails");
  check(["x-robots-tag", "origin-agent-cluster", "cross-origin-opener-policy", "set-cookie"].every((name) => productionHeaderProblems([...prod, [name, "x"]], host).length >= 1), "production with any of a preview's own headers, or a cookie, fails");

  const random = base64url(Buffer.alloc(32, 7));
  check(random.length === 43 && stateRandom(random) === random && stateRandom(`${random}.1.1764000000000`) === random && stateRandom(`${random}.0.1`) === null && stateRandom("short") === null, "the state cookie's random part is read with or without its round record");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(random)));
  check(stateHash(random) === base64url(digest) && /^[A-Za-z0-9_-]{43}$/.test(stateHash(random)), "the state hash is the SHA-256 of the random part, base64url, as WebCrypto computes it");
  const set = [`${STATE_COOKIE}=${random}.1.5; Max-Age=43200; Path=/; Secure; HttpOnly; SameSite=Lax`, "other=1; Path=/"];
  check(cookieFrom(set, STATE_COOKIE)?.value === `${random}.1.5` && cookieFrom(set, SESSION_COOKIE) === null, "a cookie is found by its exact name");
  check(previewCookieProblem(cookieFrom(set, STATE_COOKIE), STATE_COOKIE_MAX_AGE_S) === null, "the content Worker's state cookie passes");
  const bad = (attrs) => previewCookieProblem(cookieFrom([`${SESSION_COOKIE}=v; ${attrs}`], SESSION_COOKIE), SESSION_COOKIE_MAX_AGE_S);
  check([bad("Max-Age=3600; Path=/; Secure; HttpOnly"), bad("Max-Age=3600; Path=/; Secure; SameSite=Lax"), bad("Max-Age=3600; Path=/; HttpOnly; SameSite=Lax"), bad("Max-Age=3600; Path=/; Secure; HttpOnly; SameSite=Lax; Domain=podster.site"), bad("Max-Age=7200; Path=/; Secure; HttpOnly; SameSite=Lax"), bad("Max-Age=3600; Secure; HttpOnly; SameSite=Lax")].every(Boolean), "a cookie without Lax, HttpOnly or Secure, with a Domain, for too long or for another path fails");
  check(previewCookieProblem(null, 1) === "it wasn't set", "no cookie fails");

  const st = stateHash(random);
  const to = `${STAGING_APP}/preview-access?host=${host}&st=${st}&r=%2F`;
  check(accessRedirect(to, host).st === st && accessRedirect(to, host).problem === null, "the gate's redirect is read");
  check([`${STAGING_APP}/preview-access?host=other.podster.site&st=${st}&r=%2F`, `${STAGING_APP}/preview-access?host=${host}&st=${st}&r=%2F&t=x`, `https://evil.example/preview-access?host=${host}&st=${st}&r=%2F`, `${STAGING_APP}/preview-access?host=${host}&st=x&r=%2F`, `${STAGING_APP}/preview-access?host=${host}&st=${st}&r=%2Fother`, `${to}#t=x`, "not a url"].every((at) => accessRedirect(at, host).problem), "a redirect elsewhere, for another host, with more in its query, a fragment, a bad st or another path fails");
  const token = (n) => `${base64url(Buffer.from(`{"typ":"ticket","n":${n}}`))}.${base64url(Buffer.alloc(64, n))}`;
  const redirect = `https://${host}${ENTER_PATH}#t=${token(1)}&s=${token(2)}&r=%2F`;
  const parts = enterParts(redirect, host);
  check(parts.problem === null && parts.t === token(1) && parts.s === token(2) && parts.r === "/", "the API's redirect is read: both tokens and the path, from the fragment");
  check([`https://${host}${ENTER_PATH}?t=${token(1)}#t=${token(1)}&s=${token(2)}&r=%2F`, `https://${host}${ENTER_PATH}`, `https://other.podster.site${ENTER_PATH}#t=${token(1)}&s=${token(2)}&r=%2F`, `https://${host}${ENTER_PATH}#t=${token(1)}&r=%2F`, `https://${host}${ENTER_PATH}#t=short&s=${token(2)}&r=%2F`, null].every((r) => enterParts(r, host).problem), "a redirect with a query, no fragment, another host, a missing token or a malformed one fails");
  const f = forged(token(3));
  check(f !== token(3) && f.length === token(3).length && f.split(".")[0] === token(3).split(".")[0] && enterParts(`https://${host}${ENTER_PATH}#t=${f}&s=${token(2)}&r=%2F`, host).problem === null, "a forged token changes only its signature, well inside it, and keeps its form");
  check(cookieHeader([[STATE_COOKIE, "a"], [SESSION_COOKIE, "b"], ["", "c"]]) === `${STATE_COOKIE}=a; ${SESSION_COOKIE}=b; c`, "a Cookie header is built in order");
  check(!urlCarriesToken(`https://${host}/`, [host]) && urlCarriesToken(`https://${host}/x?t=1`, [host]) && urlCarriesToken(`https://${host}${ENTER_PATH}?s=1`, [host]) && !urlCarriesToken(to, [host]) && urlCarriesToken(`${to}&t=1`, [host]) && !urlCarriesToken(`${STAGING_APP}/sign-in?next=%2Fpreview-access%3Ft%3D1`, [host]), "a token is found in a preview host's query or as more than host, st and r in /preview-access's, and nowhere else");
  check(previewCapabilities(["deploy_release", "get_task_release_status", "previewInvitation", "preview_invitation"]).length === 0 && previewCapabilities(["deploy_preview", "get_task"]).join() === "deploy_preview", "a capability reaching a preview is found, and an invitation's own preview isn't one");

  const served = (id, commit, extra = {}) => ({ id, task_id: "tsk_1", commit_sha: commit, state: "served", build_id: `bld_${"a".repeat(32)}`, ...extra });
  const c1 = "1".repeat(40);
  const slot = { state: "active", serving: served("rel_b", c1), replacement: null, default_host: host, custom_host: null };
  check(previewProblem(slot, { releaseId: "rel_b", commit: c1, replacement: null }) === null, "a preview serving B with a build ID passes");
  check([previewProblem(null, { releaseId: "rel_b", commit: c1, replacement: null }), previewProblem({ ...slot, serving: served("rel_x", c1) }, { releaseId: "rel_b", commit: c1, replacement: null }), previewProblem({ ...slot, serving: served("rel_b", c1, { build_id: null }) }, { releaseId: "rel_b", commit: c1, replacement: null }), previewProblem({ ...slot, state: "deleting" }, { releaseId: "rel_b", commit: c1, replacement: null })].every(Boolean), "no preview, another release, no build ID or a deleting slot fails");
  const failedReplacement = { ...slot, replacement: { ...served("rel_c", "2".repeat(40)), state: "failed", failure_code: "release_tree_refused" } };
  check(previewProblem(failedReplacement, { releaseId: "rel_b", commit: c1, replacement: { id: "rel_c", state: "failed" } }) === null && previewProblem({ ...failedReplacement, replacement: { ...failedReplacement.replacement, failure_code: null } }, { releaseId: "rel_b", commit: c1, replacement: { id: "rel_c", state: "failed" } }) !== null && previewProblem(failedReplacement, { releaseId: "rel_b", commit: c1, replacement: null }) !== null, "a failed replacement passes only with its reason code, and only when one is expected");

  const tags = ["e2e-a-1", "e2e-b-1"];
  let every = true;
  for (const kind of ["preview", "production"]) {
    for (const path of PODSTER_PATHS) {
      for (const method of PODSTER_METHODS) {
        const want = podsterExpected(kind, path, method);
        const body = want.page ? `<html><title>${ENTER_TITLE}</title></html>` : want.body;
        if (podsterProblem({ status: want.status, body }, kind, path, method, tags) !== null) every = false;
        if (podsterProblem({ status: 200, body: JSON.stringify({ from: "module", tag: "e2e-b-1" }) }, kind, path, method, tags) === null) every = false;
      }
    }
  }
  check(every, "under the prefix, every method on both kinds of host passes only the content Worker's own answer, never the app's");
  check(podsterExpected("preview", ENTER_PATH, "POST").status === 403 && podsterExpected("preview", ENTER_PATH, "PUT").status === 405 && podsterExpected("preview", "/__podster/x", "GET").status === 404 && podsterExpected("production", ENTER_PATH, "GET").status === 404, "the exchange page and exchange are a preview host's alone; the rest of the prefix is not-found");
  check(fromApp(pageOf("e2e-a-1"), tags) && !fromApp("not_found\n", tags) && !fromApp(pageOf("e2e-c-1"), tags), "an answer from either build's page or module is the app's; anything else isn't");
}

// ---- the app ----

const TAG = "e2e-b-selftest";
const scratch = mkdtempSync(join(tmpdir(), "m8-preview-selftest-"));
try {
  const files = appFiles(TAG);
  check(JSON.stringify(Object.keys(files).sort()) === '["site/index.html","site/podster-app.json","site/worker/index.js"]' && JSON.stringify(JSON.parse(files["site/podster-app.json"])) === JSON.stringify(MANIFEST), "each build is a page, the manifest asking for its store, and one module, under site/");
  check(files["site/index.html"].includes(`<h1 id="build">${TAG}</h1>`) && !/podster|__podster/i.test(files["site/index.html"] + files["site/worker/index.js"]), "the page names its build, and nothing of Podster's is in the public repository's app");
  let threw = false;
  try {
    moduleSource("Not A Tag");
  } catch {
    threw = true;
  }
  check(threw, "a tag that isn't lowercase letters, digits and dashes is refused");
  const loaded = join(scratch, "module.mjs");
  writeFileSync(loaded, moduleSource(TAG));
  const { default: worker } = await import(pathToFileURL(loaded).href);
  const ask = async (path, init = {}) => {
    const res = await worker.fetch(new Request(`https://app.podster.site${path}`, init), { STORE: {} });
    return { status: res.status, headers: new Headers(res.headers), body: await res.text() };
  };
  let all = true;
  for (const path of ["/", "/__podster/enter", "/__podster/x", "/.well-known/podster-release.json", "/api/whoami", "/anything"]) {
    for (const method of ["GET", "POST", "PUT", "DELETE", "OPTIONS"]) {
      const answer = await ask(path, { method, ...(["POST", "PUT"].includes(method) ? { body: "{}", headers: { "content-type": "application/json" } } : {}) });
      const got = moduleAnswer(answer.body, TAG);
      if (answer.status !== 200 || got?.path !== path || got?.method !== method || JSON.stringify(got.env) !== '["STORE"]') all = false;
    }
  }
  check(all, "the module answers every path and method with its own JSON, so a content Worker answer is told from the app's by its body");
  const rows = new Map();
  const store = { prepare: (sqlText) => ({ bind: (...args) => ({ run: async () => (sqlText.startsWith("insert") ? rows.set(args[0], args[1]) : null), first: async () => (rows.has(args[0]) ? { v: rows.get(args[0]) } : null) }), run: async () => null }) };
  const withStore = async (path, init = {}) => {
    const res = await worker.fetch(new Request(`https://app.podster.site${path}`, init), { STORE: store });
    return moduleAnswer(await res.text(), TAG);
  };
  const wrote = await withStore("/api/note", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ k: "k1", v: "v1" }) });
  check(wrote?.wrote === "k1" && (await withStore("/api/note?k=k1"))?.v === "v1" && (await withStore("/api/note?k=k2"))?.v === null, "the module writes a row to its store and reads it back, and a row it never wrote reads as null");
  const echoed = await ask("/api/echo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nonce: "n1" }) });
  check(moduleAnswer(echoed.body, TAG)?.received?.nonce === "n1", "a write's body comes back as the module received it");
  check(["set-cookie", "access-control-allow-origin", "access-control-allow-credentials", "x-app-probe"].every((name) => echoed.headers.has(name)), "every module answer carries headers the content Worker must drop");
  check(moduleAnswer(echoed.body, "e2e-other") === null && moduleAnswer("x", TAG) === null, "an answer of another build's module, or not JSON, isn't this one's");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

// ---- arguments ----

{
  const p = parseArgs(["--base-url", STAGING], {});
  check(p.options?.engines.join() === ENGINES.join() && p.options.uploadWait === 3780 && p.options.revokeWait === 180 && p.options.deadline === 6900, "by default every engine, an upload wait of 3780 s, a revocation wait of 180 s and a deadline of 6900 s");
  check(parseArgs(["--base-url", STAGING, "--deadline", "1"], {}).options?.deadline === 1 && parseArgs(["--base-url", STAGING, "--deadline", "0"], {}).error && parseArgs(["--base-url", STAGING, "--deadline", "6901"], {}).error, "the deadline takes 1 to 6900 seconds, no later than the test sessions allow");
  check(parseArgs(["--base-url", STAGING, "--engines", "webkit,chromium"], {}).options.engines.join() === "chromium,webkit", "--engines picks engines, in the plan's order");
  const quick = parseArgs(["--base-url", STAGING, "--mode", "quick"], {}).options;
  check(p.options.mode === "full" && quick.mode === "quick" && quick.engines.join() === "chromium" && quick.deadline === QUICK_DEADLINE_S && Boolean(parseArgs(["--base-url", STAGING, "--mode", "fast"], {}).error), "the mode is full unless --mode quick, which means Chromium and a 2700 s deadline; no other mode");
  const quickGiven = parseArgs(["--base-url", STAGING, "--mode", "quick", "--engines", "firefox", "--deadline", "1200"], {}).options;
  check(quickGiven.engines.join() === "firefox" && quickGiven.deadline === 1200, "a quick run's engines and deadline can still be given");
  check(["--engines", "edge"].length && parseArgs(["--base-url", STAGING, "--engines", "edge"], {}).error && parseArgs(["--base-url", STAGING, "--engines", "webkit,webkit"], {}).error, "an unknown or repeated engine is refused");
  check(parseArgs(["--base-url", STAGING, "--upload-wait", "7200"], {}).options.uploadWait === 7200 && parseArgs(["--base-url", STAGING, "--upload-wait", "7201"], {}).error && parseArgs(["--base-url", STAGING, "--merge-wait", "1801"], {}).error, "each wait has its bound");
  check(Boolean(parseArgs(["--base-url", "https://example.com"], {}).error) && Boolean(parseArgs([], {}).error) && parseArgs([], { PODSTER_E2E_BASE_URL: STAGING }).options?.base === STAGING, "only staging, given or from the environment");
}

// ---- the quick plan ----

{
  const quick = planFor("quick");
  check(planFor("full") === PLAN && MODES.join() === "full,quick", "a full run's plan is the plan itself");
  check(quick.length === PLAN.length && quick.every((entry, at) => entry.id === PLAN[at].id), "a quick run prints every check of the plan, in its order");
  const judged = quick.filter((entry) => !entry.notShown).map((entry) => entry.id);
  check(judged.join() === QUICK_IDS.filter((id) => id !== "M8-P07N").join() && judged.join() === "M8-P01,M8-P02,M8-P03,M8-P04,M8-P04B,M8-P05,M8-P05B,M8-X01,M8-P06,M8-P06B,M8-P07,M8-P07b,M8-P15,M8-X02", "a quick run judges P01 to P07 (with the browser cases of P04 to P06), P07b, P15, X01 and X02");
  check(quick.filter((entry) => !QUICK_IDS.includes(entry.id)).every((entry) => entry.notShown === FULL_ONLY && entry.needs === null), "every other check is NOT SHOWN, full run only, and needs nothing");
  check(["M8-P07H", "M8-P07L", "M8-X03", "M8-P08", "M8-P08B", "M8-P09", "M8-P12", "M8-P10", "M8-P14", "M8-P14S"].every((id) => !judged.includes(id)), "a quick run skips the second room, the limit, the frames, the removal, the publish, the replacement and the deletion");
  const results = new Results(quick, () => {});
  let refused = false;
  try {
    results.add("M8-P07H", "pass");
  } catch {
    refused = true;
  }
  results.add("M8-P12", "notShown", FULL_ONLY);
  check(refused && results.results.at(-1).status === "notShown", "in a quick run a full-only check can't be printed PASS, only NOT SHOWN");
  const all = new Results(quick, () => {});
  for (const entry of quick) all.add(entry.id, entry.notShown ? "notShown" : "pass");
  check(runOutcome(all, quick).code === 0 && runOutcome(all, quick).notShown.includes("M8-P12"), "a quick run that passed its own checks exits 0, naming the full-only ones as not shown");
}

// ---- what may hang ----

{
  const slow = await bounded(new Promise(() => {}), { ms: 50, what: "a call" }).then(() => null, (error) => error);
  check(slow instanceof Unfinished && slow.message === "a call didn't finish within 0 s", "a call that never settles is Unfinished once its bound has passed");
  const stop = new AbortController();
  const why = new Error("halted");
  const raced = bounded(new Promise(() => {}), { ms: 60_000, what: "a call", signal: stop.signal }).then(() => null, (error) => error);
  stop.abort(why);
  check((await raced) === why, "a stop ends a bounded call at once, with the stop's reason");
  check((await bounded(Promise.resolve(7), { ms: 1000, what: "a call" })) === 7, "a call that settles in time answers its value");
  const later = new AbortController();
  const begun = Date.now();
  const main = untilStopped(new Promise(() => {}), { signal: later.signal, graceMs: 100 }).then(() => null, (error) => error);
  later.abort(why);
  check((await main) === why && Date.now() - begun < 1000, "a main that never settles gives way to clean-up the grace after a stop");
  check((await untilStopped(Promise.resolve("done"), { signal: new AbortController().signal, graceMs: 100 })) === "done", "a main that settles answers as itself");
}

// ---- a navigation's headers reach the host as given ----

{
  const server = createServer((request, response) => {
    response.setHeader("set-cookie", ["a=1", "b=2"]);
    response.end(JSON.stringify(request.headers));
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    const at = `http://127.0.0.1:${server.address().port}/`;
    const navigation = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "none", accept: "text/html" };
    const sent = await hostRequest(at, { headers: navigation, signal: AbortSignal.timeout(5000) });
    const heard = JSON.parse(await sent.text());
    check(heard["sec-fetch-mode"] === "navigate" && heard["sec-fetch-dest"] === "document" && heard.accept === "text/html" && sent.headers.getSetCookie().join() === "a=1,b=2", "host-request.mjs sends a navigation's Sec-Fetch-Mode as given, and answers each Set-Cookie");
    // Why it exists: fetch sends its own mode, so a gate that redirects only navigations answers 401 (staging, 2026-11-28).
    const fetched = JSON.parse(await (await fetch(at, { headers: navigation })).text());
    check(fetched["sec-fetch-mode"] === "cors", "Node's fetch sends Sec-Fetch-Mode: cors whatever it's given, which is why host requests don't use it");
  } finally {
    server.close();
  }
}

// ---- clean-up, whatever stopped the run ----

{
  const calls = [];
  const io = (preview) => ({
    readPreview: async (id) => (calls.push(`read preview ${id}`), { ok: true, body: { preview } }),
    deletePreview: async (id) => (calls.push(`delete preview ${id}`), { ok: true }),
    readConfig: async (id) => (calls.push(`read config ${id}`), { ok: true, body: { enabled: true, version: 4 } }),
    putConfig: async (id, body) => (calls.push(`put config ${id} ${JSON.stringify(body)}`), { ok: true, body: { enabled: false } }),
  });
  const rooms = [{ id: "ws_1", previewMade: true, releaseOn: true }, { id: "ws_2", previewMade: true, releaseOn: true }, { id: "ws_3", previewMade: false, releaseOn: false }];
  const said = await cleanUpRooms(rooms, io({ state: "active" }));
  check(calls.join("; ") === 'read preview ws_1; delete preview ws_1; read config ws_1; put config ws_1 {"enabled":false,"expected_version":4}; read preview ws_2; delete preview ws_2; read config ws_2; put config ws_2 {"enabled":false,"expected_version":4}', "clean-up deletes each room's active preview, then switches its release off, and touches a room that has neither not at all");
  check(rooms.every((r) => r.releaseOn === false) && said.length === 4 && said.every((line) => !line.includes("NOT")), "each room ends with release off, one line each");
  calls.length = 0;
  const failing = { readPreview: async () => { throw new Error("down"); }, deletePreview: async () => ({ ok: false }), readConfig: async () => { throw new Error("down"); }, putConfig: async () => ({ ok: false }) };
  const lines = await cleanUpRooms([{ id: "ws_9", previewMade: true, releaseOn: true }], failing);
  check(lines.length === 2 && lines[0].includes("couldn't be read") && lines[1].includes("could NOT be switched off"), "a clean-up whose reads fail says so for each room, and never throws");
}

// ---- a fast stop: SIGTERM ends a pause at once ----

{
  const probe = join(mkdtempSync(join(tmpdir(), "m8-stop-")), "probe.mjs");
  writeFileSync(probe, `import { releaseRun, Halt } from ${JSON.stringify(pathToFileURL(join(here, "m6-release-run.mjs")).href)};
const run = releaseRun({ signupSecret: "x".repeat(40), options: {}, runName: "probe", workPrefix: "m8-stop-probe-", fastStop: true });
const begun = Date.now();
setTimeout(() => process.kill(process.pid, "SIGTERM"), 200);
try {
  await run.pause(60_000);
  console.log("PAUSE ENDED NORMALLY");
} catch (error) {
  console.log(error instanceof Halt ? \`halted after \${Date.now() - begun} ms: \${error.message}\` : "OTHER ERROR");
}
let refused = false;
try {
  await run.hostAsk("https://x.podster.site/");
} catch (error) {
  refused = error instanceof Halt;
}
console.log(refused ? "a request after the stop is refused" : "A REQUEST WENT OUT");
run.removeWork();
`);
  const done = spawnSync(process.execPath, [probe], { cwd: here, encoding: "utf8", timeout: 20_000, env: { PATH: process.env.PATH, HOME: tmpdir() } });
  const halted = /halted after (\d+) ms: stopped by a signal \(SIGTERM\)/.exec(done.stdout);
  check(done.status === 0 && halted && Number(halted[1]) < 2000 && done.stdout.includes("a request after the stop is refused"), "with a fast stop, SIGTERM ends a 60-second pause at once with Halt, and the next request is refused");
  rmSync(dirname(probe), { recursive: true, force: true });
}

// ---- the script's own shape ----

{
  const script = readFileSync(join(here, "m8-preview-staging.mjs"), "utf8");
  // Built from parts, so child-env-selftest.mjs's scan of this file doesn't read the text as a launch of its own.
  const launch = "." + "launch(";
  check(script.includes(`playwright[engine]${launch}{ env: childEnv() })`) && script.split(launch).length === 2, "the one browser launch gets child-env.mjs's environment and nothing else");
  check(!/spawn\(/.test(script) && !/gh run|npx |api\.cloudflare\.com/.test(script), "the script starts no process of its own, and names no gh run, npx tool or Cloudflare API");
  check(["owner", "admin", "member", "outsider"].every((who) => script.includes(`run.mask(${who}.id, "[${who}]")`)), "every person's ID is printed as their role");
  check(script.includes("secret(at.label)") && (script.match(/secret\(at\.label\)/g) ?? []).length === 3 && /secret\(parts\.t\)/.test(script) && /secret\(parts\.s\)/.test(script) && /secret\(session\.value\)/.test(script) && /secret\(state\.value\)/.test(script), "every host's label, the tickets, the sessions and the state cookies are scrubbed from the output");
  check(script.includes("cleanUpRooms(rooms,") && script.includes("publisher.stop()") && script.includes("cleanUpShared()") && script.includes("run.asCleanUp(cleanUp)") && script.includes("run.asCleanUp(leftoverRepositories)") && !script.includes("run.cleaning"), "clean-up puts every room back, makes them private and runs the shared clean-up, its requests alone let out after a stop");
  check(script.includes("fastStop: true") && script.includes("run.stop(`stopped by the run's deadline") && script.includes("openBrowsers") && /run\.onStop\(/.test(script), "the run stops fast on a signal or its own deadline, closing every browser");
  check(/for \(let n = 1; n <= ACCESS_PER_MINUTE \+ 5; n\+\+\)/.test(script), "the limit check is bounded and sent one at a time");
  // M8-P14S's two are an if and its else: skipped without the store-list secrets, judged with them.
  const once = script.replace(/if \(storeList\.needs\) results\.add\("M8-P14S", "skipped", storeList\.needs\);\n {2}else\n {4}await check\("M8-P14S"/, "");
  const twice = PLAN.filter((entry) => (once.match(new RegExp(`(check\\(|results\\.add\\(|id: )"${entry.id}"`, "g")) ?? []).length > 1).map((entry) => entry.id);
  check(twice.length === 0, `no check is given a result twice in the script${twice.length ? `: ${twice.join(", ")}` : ""}`);
  check(script.includes("hostTransport: hostRequest") && !script.includes("deadline.unref()") && script.includes("untilStopped(main(),") && /bounded\(c\.run\(browser\)/.test(script) && /bounded\(browser\.close\(\)/.test(script), "host requests keep their headers; the deadline holds the event loop; every browser case and close is bounded; main gives way to clean-up after a stop");
  const gateway = read("apps/gateway/src/test-people.ts");
  check(gateway.includes(`export const TEST_SESSION_SECONDS = ${TEST_SESSION_S / 3600} * 60 * 60;`) && script.includes("(TEST_SESSION_S - SESSION_MARGIN_S) * 1000") && script.includes("clearTimeout(sessionsEnd)"), "the run stops before the gateway's test sessions end, so clean-up has the owner's session");
  check(script.includes("The ${options.mode} run: ${results.summary()}"), "the summary line names the mode that ran");
  check(script.includes("retry: false") && !/askAccess[^\n]*idempotency/.test(script), "/v1/preview-access is asked without retrying a 429");
}

// ---- the script itself ----

const work = mkdtempSync(join(tmpdir(), "m8-preview-script-"));
const contract = read("packages/contracts/openapi.yaml");
const noGrant = join(work, "openapi-no-deploy.yaml");
writeFileSync(noGrant, contract.replace(/(action: \{ type: string, enum: \[)([^\]]*)\]/g, (whole, start, list) => `${start}${list.split(",").map((v) => v.trim()).filter((v) => v !== "deploy").join(", ")}]`));
const SECRET = "x".repeat(40);
/** Runs the script, with the stand-in in `mode` when given. Answers its exit code, its output and the stand-in's counts. */
function script(args, { mode, secret = SECRET } = {}) {
  const env = { PATH: process.env.PATH, HOME: work, ...(secret ? { PODSTER_E2E_SIGNUP_SECRET: secret } : {}), ...(mode ? { M8_PREVIEW_STANDIN: mode } : {}) };
  const preload = mode ? ["--import", join(here, "m8-preview-staging-standin.mjs")] : [];
  const done = spawnSync(process.execPath, [...preload, join(here, "m8-preview-staging.mjs"), ...args], { cwd: here, env, encoding: "utf8", timeout: 60_000 });
  const out = `${done.stdout}${done.stderr}`;
  const counted = out.match(/stand-in: (\d+) requests, (\d+) sign-ups, (\d+) sign-outs, (\d+) preview-access asks/);
  return { code: done.status, out, requests: counted ? Number(counted[1]) : null, signUps: counted ? Number(counted[2]) : null, signOuts: counted ? Number(counted[3]) : null, access: counted ? Number(counted[4]) : null };
}
/** Runs the script against the stand-in's stall, and stops it by `signal` once the stall starts (or lets its deadline). */
function stoppedRun(args, signal, mode = "stall") {
  return new Promise((resolve) => {
    const env = { PATH: process.env.PATH, HOME: work, PODSTER_E2E_SIGNUP_SECRET: SECRET, M8_PREVIEW_STANDIN: mode };
    const begun = Date.now();
    const child = spawn(process.execPath, ["--import", join(here, "m8-preview-staging-standin.mjs"), join(here, "m8-preview-staging.mjs"), ...args], { cwd: here, env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let sent = false;
    const heard = (chunk) => {
      out += chunk;
      if (signal && !sent && out.includes("stand-in: stalling")) {
        sent = true;
        setTimeout(() => child.kill(signal), 200);
      }
    };
    child.stdout.on("data", heard);
    child.stderr.on("data", heard);
    const timer = setTimeout(() => child.kill("SIGKILL"), 40_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      const counted = out.match(/stand-in: (\d+) requests, (\d+) sign-ups, (\d+) sign-outs/);
      const access = out.match(/(\d+) preview-access asks/);
      resolve({ code, out, seconds: (Date.now() - begun) / 1000, signOuts: counted ? Number(counted[3]) : null, access: access ? Number(access[1]) : null });
    });
  });
}
const base = ["--base-url", STAGING];
try {
  {
    const help = script(["--help"], { secret: null });
    check(help.code === 0 && /^Usage:/m.test(help.out), "--help prints the usage and exits 0");
    check(script(["--base-url", "https://example.com"]).code === EXIT.refused, "another host exits 2");
    check(script([...base, "--engines", "edge"]).code === EXIT.refused, "an unknown engine exits 2");
  }
  {
    const dry = script([...base, "--dry-run"], { mode: "edge-down" });
    check(dry.code === 0 && dry.out.includes("Nothing was sent") && dry.requests === 0, "a dry run on this checkout's contract exits 0 and sends nothing");
    check(PLAN.every((entry) => dry.out.includes(entry.id)) && (dry.out.match(/\[NOT SHOWN: /g) ?? []).length === 3 && dry.out.includes("[needs: PODSTER_E2E_STORE_LIST_TOKEN and PODSTER_E2E_CONTENT_ACCOUNT_ID]"), "the dry run prints every check, marking the three NOT SHOWN and the one that needs secrets");
    check(dry.out.includes("The preview store's deletion (M8-P14S): skipped, needs PODSTER_E2E_STORE_LIST_TOKEN and PODSTER_E2E_CONTENT_ACCOUNT_ID"), "without the store-list secrets, the dry run says M8-P14S is skipped");
    const missingGrant = script([...base, "--dry-run", "--contract", noGrant], { mode: "edge-down" });
    check(missingGrant.code === EXIT.notOn && missingGrant.out.includes("no route gives a deploy grant") && missingGrant.requests === 0, "a contract without the deploy grant exits 3, naming it, and sends nothing");
    const noSecret = script([...base, "--dry-run"], { mode: "edge-down", secret: null });
    check(noSecret.code === EXIT.refused && noSecret.requests === 0, "a dry run without the sign-up secret exits 2");
    const realNoSecret = script([...base], { mode: "edge-down", secret: null });
    check(realNoSecret.code === EXIT.refused && realNoSecret.requests === 0, "a real run without the sign-up secret exits 2 and sends nothing");
  }
  {
    const down = script([...base], { mode: "edge-down" });
    check(down.code === EXIT.refused && down.signUps === 0 && down.out.includes("No sign-up was taken"), "an edge that answers 502 fails the preflight: exit 2, no sign-up");
    const off = script([...base], { mode: "off" });
    check(off.code === EXIT.notOn && off.signUps === 0 && off.out.includes("deploy_release"), "release off on staging: exit 3, no sign-up, naming deploy_release");
    const noContent = script([...base], { mode: "no-content" });
    check(noContent.code === EXIT.notOn && noContent.signUps === 0 && noContent.out.includes("podster.site"), "no content Worker on the content domain: exit 3, no sign-up");
    const notAvailable = script([...base], { mode: "not-available" });
    check(notAvailable.code === EXIT.notOn && notAvailable.signUps === 1 && notAvailable.signOuts === 1 && notAvailable.out.includes("release_not_available"), "the release path incomplete: exit 3 after the owner's sign-up alone, signed out");
    const previewsOff = script([...base], { mode: "previews-off" });
    check(previewsOff.code === EXIT.notOn && previewsOff.signUps === 1 && previewsOff.signOuts === 1 && previewsOff.out.includes("previews_off") && previewsOff.access === 0, "previews off: exit 3 after the owner's sign-up alone, signed out, with no ask for access");
    check(previewsOff.out.includes("PASS M8-P01") && previewsOff.out.includes("NOT SHOWN M8-P11") && previewsOff.out.includes("FAIL M8-P02"), "a run that stops early still prints every check: PASS, NOT SHOWN, and FAIL for what didn't run");
    const accessOff = script([...base], { mode: "access-off" });
    check(accessOff.code === EXIT.notOn && accessOff.signUps === 1 && accessOff.access === 1 && accessOff.out.includes("PREVIEW_TICKET_KEY"), "/v1/preview-access missing: exit 3 after the owner's sign-up and one ask, naming PREVIEW_TICKET_KEY");
    const tool = script([...base], { mode: "preview-tool" });
    check(tool.out.includes("FAIL M8-P01") && tool.out.includes("deploy_preview") && tool.code === EXIT.notOn, "a preview tool in capabilities discovery fails M8-P01, naming it");
    for (const [how, args, signal] of [["SIGTERM", [], "SIGTERM"], ["SIGINT", [], "SIGINT"], ["its deadline", ["--deadline", "3"], null]]) {
      const stopped = await stoppedRun([...base, ...args], signal);
      check(stopped.code === 1 && stopped.seconds < 15 && stopped.out.includes(signal ? `stopped by a signal (${signal})` : "stopped by the run's deadline of 3 s") && stopped.out.includes("## clean-up") && stopped.signOuts === 1 && stopped.out.includes("FAIL M8-P02") && stopped.out.includes("not run: the run was stopped"), `stopped by ${how} while a request hangs: it ends at once, cleans up, signs out and exits 1 with what didn't run`);
    }
    // Staging, 2026-11-28: a wait holding no timer or socket, once its browser had gone, left main unsettled at the
    // deadline, and the run exited 13 without clean-up.
    const hung = await stoppedRun([...base, "--deadline", "3"], null, "hang");
    check(hung.code === 1 && hung.seconds < 30 && hung.out.includes("stand-in: hanging") && !hung.out.includes("unsettled top-level await") && hung.out.includes("## clean-up") && hung.signOuts === 1 && hung.out.includes("not run: the run was stopped"), "stopped by its deadline while a wait hangs that nothing can abort: it still cleans up, signs out and exits 1, never 13");
    check(hung.out.includes("The full run: "), "a full run's summary says so");
    // A stuck check whose call settles once clean-up has begun goes on: each request it then makes is refused.
    const late = await stoppedRun([...base, "--deadline", "3"], null, "hang-late");
    check(late.out.includes("stand-in: the stuck read answers") && late.access === 0 && !late.out.includes("POST /api/v1/preview-access") && late.code === 1 && late.out.includes("## clean-up") && late.signOuts === 1, "after a stop, a check that settles late during clean-up sends nothing: only clean-up's requests go out");
    const quick = await stoppedRun([...base, "--mode", "quick", "--deadline", "3"], null, "hang");
    check(quick.code === 1 && quick.out.includes("## clean-up") && quick.signOuts === 1 && quick.out.includes("The quick run: ") && quick.out.includes("Only a full run counts for M8's gate"), "a quick run cleans up the same way, and its summary names the quick run");
    check(["M8-P07H", "M8-P12", "M8-P14", "M8-X03"].every((id) => new RegExp(`NOT SHOWN ${id} [^\\n]*\\n {14}${FULL_ONLY}`).test(quick.out) && !quick.out.includes(`PASS ${id}`)) && quick.out.includes("FAIL M8-P02"), "a quick run prints each full-only check NOT SHOWN, full run only, never PASS, and still fails what it didn't run");
    const quickDry = script([...base, "--mode", "quick", "--dry-run"], { mode: "edge-down" });
    check(quickDry.code === 0 && quickDry.out.includes("quick: the access and gate checks alone") && quickDry.out.includes("Browsers: chromium.") && quickDry.out.includes(`M8-P07H  ${PLAN.find((e) => e.id === "M8-P07H").title} [NOT SHOWN: ${FULL_ONLY}]`) && quickDry.out.includes("The run's deadline: 2700 s."), "a quick dry run names its mode, Chromium, its deadline, and each full-only check NOT SHOWN");
    for (const run of [notAvailable, previewsOff, accessOff]) {
      check(!run.out.includes(SECRET) && !/podster_session=s{10}/.test(run.out) && !run.out.includes("per_e2e_standin") && run.out.includes("[owner]"), "neither the sign-up secret nor the session reaches the output, and the owner's ID is printed as [owner]");
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} case(s) failed.` : "\nm8-preview-staging-selftest: every case passed.");
process.exit(failed ? 1 : 0);
