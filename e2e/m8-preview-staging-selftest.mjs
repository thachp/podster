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
  bounded, CHECKS_S, FRAME_READ_MS, framedProblem, STORE_GONE_WAIT_MS, FULL_ONLY, MODES, planFor, QUICK_DEADLINE_S, QUICK_IDS, SESSION_MARGIN_S, TEST_SESSION_S, Unfinished, untilStopped,
  ACCESS_PER_MINUTE, ACCESS_REFUSED_TITLE, accessRedirect, APP_HEADERS, appFiles, cleanUpRooms, STORE_LIST_SECRETS, base64url, cookieFrom, cookieHeader, ENGINES, ENTER_PATH, ENTER_TITLE, enterParts, EXIT, forged, fromApp, MANIFEST, moduleAnswer, moduleSource, pageOf, parseArgs, PLAN, PODSTER_METHODS, PODSTER_PATHS, podsterExpected, podsterProblem, previewCapabilities, previewCookieProblem, previewFixed,
  previewHeaderProblems, previewPolicy, previewProblem, PREVIEW_ROBOTS, PREVIEW_SANDBOX, productionHeaderProblems, productionPolicy, Results, runOutcome, SESSION_COOKIE, SESSION_COOKIE_MAX_AGE_S, SIGN_UPS, STAGING, STAGING_APP, STATE_COOKIE, STATE_COOKIE_MAX_AGE_S, stateHash, stateRandom, TICKET_TTL_MS, UPLOADS_PER_HOUR, urlCarriesToken,
  challengeName, cleanUpCustomPreview, CNAME_TARGET, gateLine, requestLine, fastCustomCleanUp, goneInARow, takedownLook, TAKEDOWN_CONFIRMATIONS, P11_CHECKS_S, P11_CLAIM_SETTLE_MS, p11ClashProblem, P11_DEADLINE_S, p11DnsAllow, p11DnsClient, P11_ELSEWHERE, P11_IDS, p11Name, p11NameProblem, P11_PLACEHOLDER_PAUSE_MS, P11_REFUSED_NAMES, p11WorstCase, TEST_DOMAIN,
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
  check(JSON.stringify(PLAN.filter((e) => e.notShown).map((e) => e.id)) === '["M8-P07N","M8-P13"]', "only the nameless cookie and the replace-before-approval case are NOT SHOWN, each with why");
  check(JSON.stringify(PLAN.filter((e) => e.elsewhere).map((e) => e.id)) === '["M8-P11"]' && PLAN.find((e) => e.id === "M8-P11").notShown === null, "in a full run the custom preview hostname is never NOT SHOWN: it is ELSEWHERE, the p11 job's, and nothing else is");
  check(JSON.stringify(PLAN.filter((e) => e.needs).map((e) => [e.id, e.needs])) === JSON.stringify([["M8-P14S", STORE_LIST_SECRETS]]) && STORE_LIST_SECRETS.join() === "PODSTER_E2E_STORE_LIST_TOKEN,PODSTER_E2E_CONTENT_ACCOUNT_ID", "only the preview store's deletion needs secrets: M6-CX1's two");
  check(/custom-preview-hostname/.test(P11_ELSEWHERE) && /--mode p11/.test(P11_ELSEWHERE) && /staging-dns/.test(P11_ELSEWHERE) && /both jobs passed/.test(P11_ELSEWHERE), "a full run's M8-P11 names the job that judges it, its environment, and that the gate needs both jobs");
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
    for (const entry of PLAN) results.add(entry.id, entry.notShown ? "notShown" : entry.elsewhere ? "elsewhere" : status(entry), "");
    return runOutcome(results, PLAN);
  };
  check(outcome(() => "pass").code === 0 && outcome(() => "pass").elsewhere.join() === "M8-P11", "every judged check passed: exit 0, NOT SHOWN aside, naming M8-P11 as another job's");
  const one = outcome((entry) => (entry.id === "M8-X03" ? "fail" : "pass"));
  check(one.code === 1 && JSON.stringify(one.failed) === '["M8-X03"]', "a failure fails the run, named");
  const partial = new Results(PLAN, () => {});
  partial.add("M8-P01", "pass");
  check(runOutcome(partial, PLAN).code === 1, "a judged check with no result fails the run");
  const lines = [];
  const printed = new Results(PLAN, (line) => lines.push(line));
  printed.add("M8-P01", "pass");
  printed.add("M8-P02", "fail", "why");
  printed.add("M8-P13", "notShown", "why");
  printed.add("M8-P11", "elsewhere", "why");
  check(["PASS M8-P01", "FAIL M8-P02", "NOT SHOWN M8-P13", "ELSEWHERE M8-P11"].every((start, at) => lines[at].startsWith(start)) && printed.summary() === "1 passed, 1 failed, 1 not shown, 1 judged by another job", "results print as PASS, FAIL, NOT SHOWN and ELSEWHERE, and the summary counts each");
  const throws = (fn) => {
    try {
      fn();
      return false;
    } catch {
      return true;
    }
  };
  check(throws(() => printed.add("M8-P01", "pass")) && throws(() => printed.add("M8-P99", "pass")) && throws(() => printed.add("M8-P03", "notShown")) && throws(() => printed.add("M8-P13", "pass")), "a second result, an unplanned ID, a judged check NOT SHOWN, and a NOT SHOWN one judged are each refused");
  // A full run may never say M8-P11 passed, failed or wasn't shown on its own: only that the p11 job judges it.
  check(["pass", "fail", "notShown"].every((status) => throws(() => new Results(PLAN, () => {}).add("M8-P11", status))) && throws(() => new Results(PLAN, () => {}).add("M8-P03", "elsewhere")), "in a full run M8-P11 can't be PASS, FAIL or NOT SHOWN, only ELSEWHERE, and no other check can be ELSEWHERE");
  const skippedRun = (() => {
    const results = new Results(PLAN, () => {});
    for (const entry of PLAN) results.add(entry.id, entry.notShown ? "notShown" : entry.elsewhere ? "elsewhere" : entry.needs ? "skipped" : "pass", "");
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
  const workflowFile = read(".github/workflows/m8-preview-staging.yml");
  const split = workflowFile.indexOf("\n  custom-preview-hostname:\n");
  // The first job's text, and the second's: each is checked on its own.
  const workflow = split > 0 ? workflowFile.slice(0, split) : workflowFile;
  const p11Job = split > 0 ? workflowFile.slice(split) : "";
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
  check(/inputs:\n {6}mode:\n[^]*?type: choice\n {8}options: \[quick, full, p11\]\n {8}default: quick\n/.test(workflow) && workflow.includes(`M8_MODE: \${{ inputs.mode }}`) && workflow.includes('--mode "$M8_MODE"') && !/--mode \$\{\{/.test(workflow), "the workflow's mode is quick or full, quick by default, and reaches the command as an environment variable");
  check((workflow.match(/- if: inputs\.mode == 'full'\n {8}run: node install-browser\.mjs --browser=(firefox|webkit)\n/g) ?? []).length === 2, "a quick run installs Chromium alone");
  check(/workflow_dispatch:\n {4}inputs:\n[^]*?\n\npermissions:\n {2}contents: read\n/.test(workflow) && workflow.includes("environment: staging-e2e") && workflow.includes("exec node m8-preview-staging.mjs --base-url https://gateway-staging.podster.dev") && !/pull_request|push:|schedule:/.test(workflow), "the workflow is started by hand, reads contents only, uses staging-e2e and execs the run");
  check(ENGINES.every((engine) => workflow.includes(engine === "chromium" ? "node install-browser.mjs\n" : `node install-browser.mjs --browser=${engine}`)) && workflow.includes("node m8-preview-staging-selftest.mjs"), "the workflow installs each browser and runs this self-test first");
  check((workflow.match(/\$\{\{ secrets\.[A-Z0-9_]+ \}\}/g) ?? []).join() === ["PODSTER_E2E_SIGNUP_SECRET", ...STORE_LIST_SECRETS].map((name) => `\${{ secrets.${name} }}`).join(), "the first job passes the sign-up secret and M8-P14S's two, and nothing else");
  const firstJob = workflow.slice(workflow.indexOf("\n  preview:\n"));
  check(firstJob.startsWith("\n  preview:\n    if: inputs.mode != 'p11'\n") && firstJob.includes("environment: staging-e2e") && !firstJob.includes("staging-dns") && !firstJob.includes("OPSTER_"), "the first job keeps staging-e2e, never runs for p11, and never sees the DNS token");
  // The second job: M8-P11, after the first, in staging-dns, with M6's custom-domain run's three secrets as it passes them.
  const m6 = read(".github/workflows/m6-custom-domain-staging.yml");
  check(m6.includes("environment: staging-dns") && ["PODSTER_E2E_SIGNUP_SECRET", "OPSTER_DNS_TOKEN", "OPSTER_ZONE_ID"].every((name) => m6.includes(`secrets.${name}`)), "M6's custom-domain run uses staging-dns and these three secrets");
  check(p11Job.includes("    needs: preview\n") && p11Job.includes("    if: ${{ !cancelled() && (inputs.mode == 'full' || inputs.mode == 'p11') }}\n") && p11Job.includes("    environment: staging-dns\n"), "the second job runs after the first (needs), for a full run or p11 alone, in staging-dns");
  check((p11Job.match(/\$\{\{ secrets\.[A-Z0-9_]+ \}\}/g) ?? []).join() === ["PODSTER_E2E_SIGNUP_SECRET", "OPSTER_DNS_TOKEN", "OPSTER_ZONE_ID"].map((name) => `\${{ secrets.${name} }}`).join() && !/STORE_LIST|CONTENT_ACCOUNT/.test(p11Job), "the second job passes the sign-up secret and the DNS pair, and nothing else");
  check(p11Job.includes("exec node m8-preview-staging.mjs --base-url https://gateway-staging.podster.dev --mode p11\n") && p11Job.includes("node m8-preview-staging-selftest.mjs") && !p11Job.includes("install-browser") && p11Job.includes("persist-credentials: false"), "the second job runs this self-test, then a p11 run, with no browser and no kept token");
  {
    const p = parseArgs(["--base-url", STAGING, "--mode", "p11"], {}).options;
    const worst = p11WorstCase(p);
    const p11Minutes = Number(/timeout-minutes: (\d+)\n/.exec(p11Job)?.[1]);
    check(worst === p.setupWait + p.mergeWait + p.releaseWait + P11_PLACEHOLDER_PAUSE_MS / 1000 + Math.max(p.claimWait, P11_CLAIM_SETTLE_MS / 1000) + p.activeWait + p.serveWait + P11_CHECKS_S + p.takedownWait && worst === 2495, `a p11 run's worst case is its waits and checks: ${worst} s`);
    check(p.deadline === P11_DEADLINE_S && p.deadline >= worst && p.deadline <= sessionLimit, `a p11 run's deadline, ${p.deadline} s, outlasts its worst case and ends by the test sessions' ${sessionLimit} s`);
    check(p11Job.includes(`total   =  ${worst.toLocaleString("en")}`) && read("e2e/m8-preview-staging-lib.mjs").includes(`total   =  ${worst.toLocaleString("en")}`), "the second job's comment and the library show a p11 run's sum as the self-test computes it");
    check(p11Minutes * 60 >= p.deadline + 15 * 60, `the second job's ${p11Minutes} minutes leave clean-up at least 15 minutes after a p11 run's deadline`);
    check(p.claimWait >= P11_CLAIM_SETTLE_MS / 1000 || worst >= P11_CLAIM_SETTLE_MS / 1000, "the claim is waited for past the placeholder's TTL and two of the proof job's looks");
  }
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
  // A custom preview hostname: the same headers, with production's custom-hostname HSTS (no includeSubDomains).
  const customHost = "pvw-abcdefghij.opster.dev";
  const customGood = Object.entries(previewFixed(customHost, { custom: true }));
  check(previewFixed(customHost, { custom: true })["strict-transport-security"] === "max-age=31536000" && previewHeaderProblems(customGood, customHost, { custom: true }).length === 0 && previewHeaderProblems(Object.entries(previewFixed(customHost)), customHost, { custom: true }).length === 1 && previewHeaderProblems(customGood, customHost).length === 1, "a custom preview host's answers carry HSTS without includeSubDomains, and a default host's with it; each fails the other's");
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
  check(p.options.mode === "full" && quick.mode === "quick" && quick.engines.join() === "chromium" && quick.deadline === QUICK_DEADLINE_S && Boolean(parseArgs(["--base-url", STAGING, "--mode", "fast"], {}).error), "the mode is full unless --mode quick, which means Chromium and a 2700 s deadline, or p11; no other mode");
  const quickGiven = parseArgs(["--base-url", STAGING, "--mode", "quick", "--engines", "firefox", "--deadline", "1200"], {}).options;
  check(quickGiven.engines.join() === "firefox" && quickGiven.deadline === 1200, "a quick run's engines and deadline can still be given");
  check(["--engines", "edge"].length && parseArgs(["--base-url", STAGING, "--engines", "edge"], {}).error && parseArgs(["--base-url", STAGING, "--engines", "webkit,webkit"], {}).error, "an unknown or repeated engine is refused");
  check(parseArgs(["--base-url", STAGING, "--upload-wait", "7200"], {}).options.uploadWait === 7200 && parseArgs(["--base-url", STAGING, "--upload-wait", "7201"], {}).error && parseArgs(["--base-url", STAGING, "--merge-wait", "1801"], {}).error, "each wait has its bound");
  check(Boolean(parseArgs(["--base-url", "https://example.com"], {}).error) && Boolean(parseArgs([], {}).error) && parseArgs([], { PODSTER_E2E_BASE_URL: STAGING }).options?.base === STAGING, "only staging, given or from the environment");
}

// ---- the quick plan ----

{
  const quick = planFor("quick");
  check(planFor("full") === PLAN && MODES.join() === "full,quick,p11", "a full run's plan is the plan itself; the modes are full, quick and p11");
  check(quick.find((e) => e.id === "M8-P11").notShown === FULL_ONLY && quick.every((e) => e.elsewhere === null), "a quick run's M8-P11 is NOT SHOWN, full run only, like every other full-only check");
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

// ---- the p11 plan, its name and its DNS ----

{
  const p11 = planFor("p11");
  check(p11.map((e) => e.id).join() === P11_IDS.join() && P11_IDS.join() === "M8-P01,M8-P11" && p11.every((e) => !e.notShown && !e.elsewhere && !e.needs), "a p11 run judges the signed-out discovery and M8-P11 alone, both judged, neither elsewhere");
  const results = new Results(p11, () => {});
  results.add("M8-P01", "pass");
  results.add("M8-P11", "pass");
  check(runOutcome(results, p11).code === 0 && runOutcome(results, p11).elsewhere.length === 0, "a p11 run whose M8-P11 passed exits 0");
  const failedRun = new Results(p11, () => {});
  failedRun.add("M8-P01", "pass");
  failedRun.add("M8-P11", "fail", "why");
  check(runOutcome(failedRun, p11).code === 1 && runOutcome(failedRun, p11).failed.join() === "M8-P11", "a p11 run whose M8-P11 failed exits 1, naming it");
  const unrun = new Results(p11, () => {});
  unrun.add("M8-P01", "pass");
  check(runOutcome(unrun, p11).code === 1, "a p11 run that never judged M8-P11 fails");
  let elsewhereRefused = false;
  try {
    new Results(p11, () => {}).add("M8-P11", "elsewhere");
  } catch {
    elsewhereRefused = true;
  }
  check(elsewhereRefused, "a p11 run can't hand M8-P11 elsewhere");
  const p11Args = parseArgs(["--base-url", STAGING, "--mode", "p11"], {});
  check(p11Args.options.engines.length === 0 && p11Args.options.deadline === P11_DEADLINE_S && Boolean(parseArgs(["--base-url", STAGING, "--mode", "p11", "--engines", "chromium"], {}).error) && parseArgs(["--base-url", STAGING, "--mode", "p11", "--claim-wait", "600"], {}).options.claimWait === 600, "a p11 run drives no browser, refuses --engines, has its own deadline, and takes its own waits");

  const name = p11Name(Buffer.alloc(10, 1));
  check(/^pvw-[a-z0-9]{10}\.opster\.dev$/.test(name) && TEST_DOMAIN === "opster.dev" && p11NameProblem(name) === null, "a p11 run's name is pvw-<10 characters>.opster.dev, M6's test domain");
  check([...P11_REFUSED_NAMES, `www.${TEST_DOMAIN}`, TEST_DOMAIN, `cd-abcdefghij.${TEST_DOMAIN}`, `x.${name}`, `pvw-abc.${TEST_DOMAIN}`, "pvw-abcdefghij.war3.org", "pvw-abcdefghij.example.com", `PVW-ABCDEFGHIJ.${TEST_DOMAIN}`, null].every((n) => p11NameProblem(n) !== null) && P11_REFUSED_NAMES.join() === "opster.dev,www.opster.dev", "the apex, www, M6's cd- names, a name under the run's, another domain and a malformed label are never a p11 name");
  check(p11ClashProblem(name, [], []) === null && /already holds a DNS record/.test(p11ClashProblem(name, [{ id: "x" }], []) ?? "") && /already holds/.test(p11ClashProblem(name, [], [{ id: "y" }]) ?? "") && /couldn't list/.test(p11ClashProblem(name, null, []) ?? "") && p11ClashProblem(TEST_DOMAIN, [], []) !== null, "a record at the name or its challenge's is a clash, a failed listing refuses, and the apex is refused whatever DNS says");

  const zone = "a".repeat(32);
  const base = `https://api.cloudflare.com/client/v4/zones/${zone}/dns_records`;
  const ctx = { zoneId: zone, host: name, made: new Set(["b".repeat(32)]) };
  const allowed = (method, url, body) => {
    try {
      p11DnsAllow(method, url, body, ctx);
      return true;
    } catch {
      return false;
    }
  };
  const record = (r) => JSON.stringify({ type: "TXT", name: challengeName(name), content: `"${"c".repeat(64)}"`, ttl: 60, proxied: false, ...r });
  check(allowed("GET", "https://api.cloudflare.com/client/v4/user/tokens/verify") && allowed("GET", `${base}?name=${name}`) && allowed("GET", `${base}?name=${challengeName(name)}`) && allowed("POST", base, record({})) && allowed("POST", base, record({ type: "CNAME", name, content: CNAME_TARGET })) && allowed("DELETE", `${base}/${"b".repeat(32)}`), "the guard lets through the verification, listings of the run's two names, the challenge TXT, the DNS-only CNAME and a delete of what the run made");
  const refused = [
    ["GET", `${base}?name=${TEST_DOMAIN}`], ["GET", `${base}?name=www.${TEST_DOMAIN}`], ["GET", `${base}?name=x.${name}`], ["GET", `${base}?type=TXT`], ["GET", `${base}?name=${name}&type=TXT`], ["GET", `${base}/${"d".repeat(32)}`],
    ["POST", base, record({ name: challengeName(`x.${name}`) })], ["POST", base, record({ name: `_podster-challenge.${TEST_DOMAIN}` })], ["POST", base, record({ content: "c".repeat(64) })], ["POST", base, record({ proxied: true })], ["POST", base, record({ ttl: 300 })],
    ["POST", base, record({ type: "CNAME", name, content: CNAME_TARGET, proxied: true })], ["POST", base, record({ type: "CNAME", name: `www.${TEST_DOMAIN}`, content: CNAME_TARGET })], ["POST", base, record({ type: "CNAME", name, content: "evil.example" })], ["POST", base, record({ type: "A", name, content: "192.0.2.1" })], ["POST", base, JSON.stringify({ type: "TXT", name: challengeName(name), content: `"${"c".repeat(64)}"`, ttl: 60, proxied: false, comment: "x" })],
    ["DELETE", `${base}/${"d".repeat(32)}`], ["PUT", `${base}/${"b".repeat(32)}`, record({})], ["PATCH", `${base}/${"b".repeat(32)}`, record({})],
    ["GET", `https://api.cloudflare.com/client/v4/zones/${"e".repeat(32)}/dns_records?name=${name}`], ["GET", `https://evil.example/client/v4/zones/${zone}/dns_records?name=${name}`],
  ];
  check(refused.every(([method, url, body]) => !allowed(method, url, body)), "the guard refuses the apex, www and any other name, a listing by anything but one name, another zone or origin, a proxied or long-lived record, another type or target, an unquoted value, a field more, PUT, PATCH, and a delete or read of a record the run didn't make");
  check((() => {
    try {
      p11DnsAllow("GET", `${base}?name=${name}`, undefined, { ...ctx, host: TEST_DOMAIN });
      return false;
    } catch {
      return true;
    }
  })(), "a client set up for the apex refuses everything but the verification");
}

// ---- the p11 run's clean-up: exact records only, and DNS even when the request's removal fails ----

{
  /** A stand-in for Cloudflare's DNS API: records by ID; `lose` drops the answer of the create at that name. */
  const fakeZone = ({ seed = [], lose = null } = {}) => {
    // `lose`: the content of the create whose answer is dropped.
    const records = new Map(seed.map((r) => [r.id, r]));
    let n = 0;
    const sent = [];
    const fetch = async (url, init) => {
      const u = new URL(url);
      sent.push(`${init.method} ${u.pathname.split("/").at(-1)}${u.search}`);
      const ok = (result) => new Response(JSON.stringify({ success: true, result }), { status: 200 });
      if (init.method === "POST") {
        const body = JSON.parse(init.body);
        const id = (++n).toString(16).padStart(32, "0");
        records.set(id, { id, type: body.type, name: body.name, content: body.content });
        if (lose && body.content === lose) throw new Error("the answer was lost");
        return ok({ id });
      }
      if (init.method === "DELETE") {
        const id = u.pathname.split("/").at(-1);
        return records.delete(id) ? ok({ id }) : new Response("{}", { status: 404 });
      }
      if (u.pathname.endsWith("/verify")) return ok({ status: "active" });
      return ok([...records.values()].filter((r) => r.name === u.searchParams.get("name")));
    };
    return { records, fetch, sent };
  };
  const name = p11Name(Buffer.alloc(10, 2));
  const zoneId = "a".repeat(32);
  const challenge = "1".repeat(64);
  const placeholder = "2".repeat(64);
  // The owner's own record at the name, of the same type as the run's but not its content: never touched.
  const foreign = { id: "f".repeat(32), type: "TXT", name: challengeName(name), content: `"${"9".repeat(64)}"` };
  const zone = fakeZone({ seed: [foreign], lose: `"${challenge}"` });
  const dns = p11DnsClient({ token: "t".repeat(40), zoneId, host: name, fetch: zone.fetch });
  await dns.cname();
  await dns.txt(placeholder);
  let lost = false;
  try {
    await dns.txt(challenge);
  } catch {
    lost = true;
  }
  check(lost && dns.made.size === 2 && dns.asked.length === 3 && zone.records.size === 4, "a create whose answer was lost is noted as asked for, though the run holds no ID for it");
  const gone = await dns.removeAll();
  check(zone.records.size === 1 && zone.records.has(foreign.id), "clean-up deletes the run's CNAME, placeholder and the lost create, found by exact type, name and content, and leaves the other record at the same name alone");
  check(gone.left.length === 0 && gone.unread.length === 0 && gone.held.length === 0 && gone.foreign.join() === `TXT ${challengeName(name)}`, "clean-up reports nothing of the run's left, and names the record it didn't make");
  check(!zone.sent.some((line) => line.startsWith(`DELETE ${foreign.id}`)), "no delete is ever sent for a record the run didn't make");

  const fast = fakeZone();
  const fastDns = p11DnsClient({ token: "t".repeat(40), zoneId, host: name, fetch: fast.fetch });
  await fastDns.cname();
  await fastDns.txt(challenge);
  check((await fastDns.removeMade()) === 0 && fast.records.size === 0 && !fast.sent.some((line) => line.startsWith("GET")), "a stop's fast path deletes every record the run holds at once, with no listing");
  let gated = false;
  const stopped = p11DnsClient({ token: "t".repeat(40), zoneId, host: name, fetch: fast.fetch, gate: () => {
    throw new Error("stopped");
  } });
  try {
    await stopped.cname();
  } catch {
    gated = true;
  }
  check(gated && stopped.asked.length === 0 && fast.records.size === 0, "a stopped run makes no new record: the gate refuses before anything is noted or sent");

  // The request first, then DNS, whatever the request's removal does.
  const order = [];
  const io = (read, remove) => {
    const z = fakeZone();
    const d = p11DnsClient({ token: "t".repeat(40), zoneId, host: name, fetch: z.fetch });
    return { z, d, io: { readRequest: async () => (order.push("read"), read()), removeRequest: async () => (order.push("remove"), remove()), dns: d } };
  };
  {
    const { z, d, io: ioClaimed } = io(() => ({ ok: true, body: { request: { state: "claimed" } } }), () => ({ ok: true, body: { request: { state: "ending" } } }));
    await d.cname();
    await d.txt(challenge);
    const said = await cleanUpCustomPreview({ room: "ws_1", asked: true }, ioClaimed);
    check(order.join() === "read,remove" && z.records.size === 0 && said[0].includes("removed: ending") && said[1].includes("is deleted"), "clean-up removes a claimed request, then deletes every DNS record, one line each");
  }
  order.length = 0;
  {
    const { z, d, io: ioFailing } = io(() => ({ ok: true, body: { request: { state: "pending" } } }), () => {
      throw new Error("down");
    });
    await d.cname();
    const said = await cleanUpCustomPreview({ room: "ws_1", asked: true }, ioFailing);
    check(z.records.size === 0 && said.some((line) => line.includes("could NOT be removed")) && said.some((line) => line.includes("is deleted")), "a request whose removal fails is named for the owner, and the DNS records are still deleted");
  }
  order.length = 0;
  {
    const { z, d, io: ioUnread } = io(() => {
      throw new Error("down");
    }, () => ({ ok: true, body: { request: { state: "ending" } } }));
    await d.cname();
    const said = await cleanUpCustomPreview({ room: "ws_1", asked: true }, ioUnread);
    check(order.join() === "read,remove" && z.records.size === 0 && said[0].includes("couldn't be read, and was asked to be removed"), "a request that can't be read is asked to be removed anyway, and the DNS records go");
  }
  order.length = 0;
  {
    const { io: ioEnding } = io(() => ({ ok: true, body: { request: { state: "ending" } } }), () => ({ ok: true }));
    const said = await cleanUpCustomPreview({ room: "ws_1", asked: true }, ioEnding);
    check(order.join() === "read" && said.join() === "room ws_1's preview hostname request is ending", "a request already ending is left as it is, and no DNS record made means no DNS line");
  }
  order.length = 0;
  {
    const { io: ioNever } = io(() => ({ ok: true }), () => ({ ok: true }));
    check((await cleanUpCustomPreview({ room: "ws_1", asked: false }, ioNever)).length === 0 && order.length === 0, "a run that never asked touches no request");
  }
}

// ---- the p11 run's stop: disconnect first, then DNS; and a takedown judged by definite answers only ----

{
  const order = [];
  const fakeDns = (ms = 0) => ({
    made: new Map([["a".repeat(32), {}], ["b".repeat(32), {}]]),
    async removeMade() {
      order.push("dns starts");
      await new Promise((done) => setTimeout(done, ms));
      this.made.clear();
      order.push("dns done");
      return 0;
    },
  });
  const dnsA = fakeDns();
  const first = await fastCustomCleanUp({ asked: true, removeRequest: async () => (order.push("disconnect starts"), await new Promise((done) => setTimeout(done, 50)), order.push("disconnect done")), dns: dnsA, budgetMs: 2000 });
  check(order.join() === "disconnect starts,disconnect done,dns starts,dns done" && first.order.join() === "disconnect,dns" && first.held === 0, "a stop's fast clean-up disconnects the hostname first, and only then deletes the DNS records");
  order.length = 0;
  const begun = Date.now();
  const dnsB = fakeDns();
  const hung = await fastCustomCleanUp({ asked: true, removeRequest: () => new Promise(() => {}), dns: dnsB, budgetMs: 400 });
  check(hung.held === 0 && order.includes("dns done") && Date.now() - begun < 1000, "a disconnect that hangs gives up its half of the budget, and the DNS records still go within it");
  order.length = 0;
  const failing = await fastCustomCleanUp({ asked: true, removeRequest: async () => {
    throw new Error("down");
  }, dns: fakeDns(), budgetMs: 400 });
  check(failing.held === 0 && failing.order.join() === "disconnect,dns", "a disconnect that fails still lets the DNS records go");
  const never = await fastCustomCleanUp({ asked: false, removeRequest: async () => order.push("SHOULD NOT"), dns: fakeDns(), budgetMs: 400 });
  check(never.order.join() === "dns" && !order.includes("SHOULD NOT"), "a run that never asked deletes its records alone");

  const tags = ["e2e-b-1"];
  const notFound = { status: 404, body: "not_found\n", headers: [["content-security-policy", "sandbox allow-scripts; default-src 'none'"]] };
  check(takedownLook({ answer: notFound }, tags) === "gone" && takedownLook({ error: new Error("ENOTFOUND"), nxdomain: true }, tags) === "gone", "the content Worker's own not found, or NXDOMAIN, is a definite gone");
  check(takedownLook({ error: new Error("a request to the app's host failed in transport (TypeError)"), nxdomain: false }, tags) === "unknown" && takedownLook({ error: new Error("reset") }, tags) === "unknown", "a request that failed in transport, with the name still resolving, is a retry, never gone");
  check(takedownLook({ answer: { status: 502, body: "bad gateway", headers: [] } }, tags) === "unknown" && takedownLook({ answer: { status: 404, body: "not_found\n", headers: [] } }, tags) === "unknown", "an edge error, or a not found that isn't the content Worker's, is a retry");
  check(takedownLook({ answer: { status: 200, body: pageOf("e2e-b-1"), headers: [] } }, tags) === "serving" && takedownLook({ answer: { status: 303, body: "", headers: [["location", `${STAGING_APP}/preview-access?host=x&st=y&r=%2F`]] } }, tags) === "serving", "B's page, or the gate's 303, is still serving");
  const seen = (states) => {
    const judge = goneInARow(TAKEDOWN_CONFIRMATIONS);
    return states.map((state) => judge(state));
  };
  check(TAKEDOWN_CONFIRMATIONS === 2 && JSON.stringify(seen(["gone", "unknown", "gone", "gone"])) === "[false,false,false,true]" && JSON.stringify(seen(["unknown", "unknown", "unknown"])) === "[false,false,false]" && JSON.stringify(seen(["gone", "serving", "gone"])) === "[false,false,false]", "a takedown passes only on two definite gone looks in a row: a blip, or serving again, starts the count over");
}

// ---- P11 prints each state it passes ----

{
  check(requestLine({ state: "pending", setup_status: "proof_pending" }) === "pending, setup proof_pending" && requestLine({ state: "refused", setup_status: "ended", end_reason: "hostname_claimed" }) === "refused, setup ended, ended hostname_claimed" && requestLine(null) === "no request", "a request's line names its state, setup status and end reason");
  const notFound = { status: 404, body: "not_found\n", headers: [["content-security-policy", "sandbox allow-scripts; default-src 'none'"]] };
  check(/with production's headers: no entry for this host, or a content Worker that can't read/.test(gateLine({ answer: notFound })) && /with a preview's headers: it read a preview entry/.test(gateLine({ answer: { ...notFound, headers: [...notFound.headers, ["x-robots-tag", "noindex, nofollow, noarchive"]] } })) && /content Worker's own not found/.test(gateLine({ answer: notFound })) && /the gate/.test(gateLine({ answer: { status: 303, body: "", headers: [["location", `${STAGING_APP}/preview-access?host=x&st=y&r=%2F`]] } })) && /^502, not the content Worker's own answer \(server cloudflare\)$/.test(gateLine({ answer: { status: 502, body: "x", headers: [["server", "cloudflare"]] } })) && gateLine({ error: "ECONNRESET" }) === "no answer (ECONNRESET)", "a custom host's answer while P11 waits for its gate is told apart: the gate, the content Worker's not found, another answer, or none");
  const script = readFileSync(join(here, "m8-preview-staging.mjs"), "utf8");
  check(['stated("the request", requestOf, requestLine), (r) => r?.state !== "pending"', 'stated("the request", requestOf, requestLine), (r) => r?.setup_status !== "provider_pending"', "stated(CUSTOM, () => gateAt(CUSTOM), (g) => g.line)"].every((part) => script.includes(part)) && script.includes("say(`     asked for ${CUSTOM}: ${requestLine(request)}`);"), "P11 prints the request as asked, each state of the claim and of Cloudflare's setup, and each answer the custom host gives while it waits for the gate");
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

// ---- what a frame shows (M8-X03) ----

{
  // Full run 46172020866, 2026-11-28: X03 hung in Firefox only, on frame.content() of a frame Firefox refused, which
  // never settles and whose URL stays empty (reproduced locally against a stand-in with the same headers).
  const hosts = ["pv.example", "app.example"];
  const tags = ["e2e-b-x"];
  const frame = (content, at) => ({ content, url: () => at });
  const never = () => new Promise(() => {});
  const refused = await framedProblem(frame(never, ""), { hosts, tags, ms: 50 });
  check(refused.problem === null && refused.how === "no document of the hosts", "a refused frame whose read never settles and whose URL is empty, as Firefox's, shows nothing, within the bound");
  const stuck = await framedProblem(frame(never, "https://pv.example/"), { hosts, tags, ms: 50 });
  check(stuck.problem?.includes("couldn't be read") && stuck.how === "unreadable", "a frame on a run's host whose read never settles fails, naming it");
  const threw = await framedProblem(frame(async () => { throw new Error("detached"); }, "https://app.example/preview-access"), { hosts, tags, ms: 50 });
  check(threw.problem !== null, "a frame on a run's host whose read throws fails");
  const errorPage = await framedProblem(frame(async () => "<html><head></head><body></body></html>", "chrome-error://chromewebdata/"), { hosts, tags, ms: 50 });
  check(errorPage.problem === null && errorPage.how === "read", "a readable error page, as Chromium's, shows nothing");
  const shown = await framedProblem(frame(async () => pageOf("e2e-b-x"), "https://pv.example/"), { hosts, tags, ms: 50 });
  check(shown.problem === "a frame shows the app's content", "a readable frame holding the app's page fails");
  const halted = new AbortController();
  const why = new Error("halted");
  const racing = framedProblem(frame(never, ""), { hosts, tags, ms: 60_000, signal: halted.signal }).then(() => null, (error) => error);
  halted.abort(why);
  check((await racing) === why, "a stop ends a frame's read at once, with the stop's reason");
  check(FRAME_READ_MS > 0 && FRAME_READ_MS <= 30_000, "a frame's read is bounded well inside a case's bound");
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
  check(script.includes("secret(at.label)") && (script.match(/secret\(at\.label\)/g) ?? []).length === 4 && /secret\(parts\.t\)/.test(script) && /secret\(parts\.s\)/.test(script) && /secret\(session\.value\)/.test(script) && /secret\(state\.value\)/.test(script), "every host's label, the tickets, the sessions and the state cookies are scrubbed from the output");
  check(script.includes("cleanUpRooms(rooms,") && script.includes("publisher.stop()") && script.includes("cleanUpShared()") && script.includes("run.asCleanUp(cleanUp)") && script.includes("run.asCleanUp(leftoverRepositories)") && !script.includes("run.cleaning"), "clean-up puts every room back, makes them private and runs the shared clean-up, its requests alone let out after a stop");
  check(script.includes("fastStop: true") && script.includes("run.stop(`stopped by the run's deadline") && script.includes("openBrowsers") && /run\.onStop\(/.test(script), "the run stops fast on a signal or its own deadline, closing every browser");
  check(/for \(let n = 1; n <= ACCESS_PER_MINUTE \+ 5; n\+\+\)/.test(script), "the limit check is bounded and sent one at a time");
  // M8-P14S's two are an if and its else: skipped without the store-list secrets, judged with them.
  const once = script.replace(/if \(storeList\.needs\) results\.add\("M8-P14S", "skipped", storeList\.needs\);\n {2}else\n {4}await check\("M8-P14S"/, "");
  const twice = PLAN.filter((entry) => (once.match(new RegExp(`(check\\(|results\\.add\\(|id: )"${entry.id}"`, "g")) ?? []).length > 1).map((entry) => entry.id);
  check(twice.length === 0, `no check is given a result twice in the script${twice.length ? `: ${twice.join(", ")}` : ""}`);
  {
    const x03 = script.slice(script.indexOf('id: "M8-X03"'), script.indexOf("// A quick run ends here"));
    check(x03.includes("framedProblem(frame,") && !/frame\.content\(\)/.test(x03) && !/await opener\.evaluate\(/.test(x03) && !/await pageText\(/.test(x03) && /bounded\(context\.close\(\)/.test(x03), "M8-X03 reads each frame through framedProblem, and bounds each handle read, the popup's page and its context's close");
  }
  check(script.includes("hostTransport: hostRequest") && !script.includes("deadline.unref()") && script.includes("untilStopped(P11 ? p11Main() : main(),") && /bounded\(c\.run\(browser\)/.test(script) && /bounded\(browser\.close\(\)/.test(script), "host requests keep their headers; the deadline holds the event loop; every browser case and close is bounded; main gives way to clean-up after a stop");
  const gateway = read("apps/gateway/src/test-people.ts");
  check(gateway.includes(`export const TEST_SESSION_SECONDS = ${TEST_SESSION_S / 3600} * 60 * 60;`) && script.includes("(TEST_SESSION_S - SESSION_MARGIN_S) * 1000") && script.includes("clearTimeout(sessionsEnd)"), "the run stops before the gateway's test sessions end, so clean-up has the owner's session");
  check(script.includes("The ${options.mode} run: ${results.summary()}"), "the summary line names the mode that ran");
  check(script.includes("retry: false") && !/askAccess[^\n]*idempotency/.test(script), "/v1/preview-access is asked without retrying a 429");
  check(script.includes("delete process.env.OPSTER_DNS_TOKEN;") && script.includes("delete process.env.OPSTER_ZONE_ID;") && script.includes("secret(dnsToken);") && script.includes("secret(zoneId);") && !/OPSTER_[A-Z_]+\s*[,}]/.test(script.replace(/process\.env\.OPSTER_[A-Z_]+/g, "")), "the DNS pair is read once, taken out of the environment and scrubbed from the output");
  check(script.includes("await untilStopped(P11 ? p11Main() : main(),") && /run\.onStop\([^]*?fastCustomCleanUp\(\{ asked: custom\.asked/.test(script) && script.indexOf("cleanUpCustomPreview(custom,") < script.indexOf("await cleanUpRooms(rooms,"), "a p11 run's stop removes its request and DNS records at once, and its clean-up does both before the rooms");
  check(/p11ClashProblem\(CUSTOM, await dns\.list\(CUSTOM\), await dns\.list\(challengeName\(CUSTOM\)\)\)/.test(script) && script.indexOf("p11ClashProblem(CUSTOM") < script.indexOf("await untilStopped("), "a p11 run reads both of its names before any sign-up, and refuses a clash");
  check(/await dns\.cname\(\);\n {4}await dns\.txt\(randomBytes\(32\)\.toString\("hex"\)\);\n {4}await run\.pause\(P11_PLACEHOLDER_PAUSE_MS\);\n {4}custom\.asked = true;\n {4}const askedName = await owner\.dash\("PUT", customPath\(\)/.test(script), "the CNAME and a placeholder challenge go up before the room asks, against a cached miss");
  check(script.indexOf("takedownLookAt(CUSTOM, jar)") < script.indexOf("const dnsGone = await dns.removeAll();") && script.indexOf('owner.dash("DELETE", customPath(), {});') < script.indexOf("takedownLookAt(CUSTOM, jar)") && script.includes("(look) => gone(look.state)"), "the disconnect comes first, then the host is shown not serving with its DNS still in place, then the records go");
}

// ---- the script itself ----

const work = mkdtempSync(join(tmpdir(), "m8-preview-script-"));
const contract = read("packages/contracts/openapi.yaml");
const noGrant = join(work, "openapi-no-deploy.yaml");
writeFileSync(noGrant, contract.replace(/(action: \{ type: string, enum: \[)([^\]]*)\]/g, (whole, start, list) => `${start}${list.split(",").map((v) => v.trim()).filter((v) => v !== "deploy").join(", ")}]`));
const SECRET = "x".repeat(40);
/** Runs the script, with the stand-in in `mode` when given. Answers its exit code, its output and the stand-in's counts. */
/** Stand-in DNS settings, shaped as the real ones: a p11 run refuses without them. */
const DNS_ENV = { OPSTER_DNS_TOKEN: "d".repeat(40), OPSTER_ZONE_ID: "e".repeat(32) };
function script(args, { mode, secret = SECRET, dns = null, dnsMode = null } = {}) {
  const env = { PATH: process.env.PATH, HOME: work, ...(secret ? { PODSTER_E2E_SIGNUP_SECRET: secret } : {}), ...(mode ? { M8_PREVIEW_STANDIN: mode } : {}), ...(dns ?? {}), ...(dnsMode ? { M8_PREVIEW_STANDIN_DNS: dnsMode } : {}) };
  const preload = mode ? ["--import", join(here, "m8-preview-staging-standin.mjs")] : [];
  const done = spawnSync(process.execPath, [...preload, join(here, "m8-preview-staging.mjs"), ...args], { cwd: here, env, encoding: "utf8", timeout: 60_000 });
  const out = `${done.stdout}${done.stderr}`;
  const counted = out.match(/stand-in: (\d+) requests, (\d+) sign-ups, (\d+) sign-outs, (\d+) preview-access asks, (\d+) DNS writes/);
  return { code: done.status, out, requests: counted ? Number(counted[1]) : null, signUps: counted ? Number(counted[2]) : null, signOuts: counted ? Number(counted[3]) : null, access: counted ? Number(counted[4]) : null, dnsWrites: counted ? Number(counted[5]) : null };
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
    check(PLAN.every((entry) => dry.out.includes(entry.id)) && (dry.out.match(/\[NOT SHOWN: /g) ?? []).length === 2 && (dry.out.match(/\[ELSEWHERE: /g) ?? []).length === 1 && dry.out.includes(`M8-P11   ${PLAN.find((e) => e.id === "M8-P11").title} [ELSEWHERE: `) && dry.out.includes("[needs: PODSTER_E2E_STORE_LIST_TOKEN and PODSTER_E2E_CONTENT_ACCOUNT_ID]"), "the dry run prints every check, marking the two NOT SHOWN, M8-P11 ELSEWHERE, and the one that needs secrets");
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
    check(previewsOff.out.includes("PASS M8-P01") && previewsOff.out.includes("NOT SHOWN M8-P13") && previewsOff.out.includes("ELSEWHERE M8-P11") && !previewsOff.out.includes("NOT SHOWN M8-P11") && !previewsOff.out.includes("PASS M8-P11") && previewsOff.out.includes("FAIL M8-P02"), "a run that stops early still prints every check: PASS, NOT SHOWN, M8-P11 ELSEWHERE, and FAIL for what didn't run");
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
    check(quick.code === 1 && quick.out.includes("## clean-up") && quick.signOuts === 1 && quick.out.includes("The quick run: ") && quick.out.includes("Only a full run and a p11 run, both passed, count for M8's gate"), "a quick run cleans up the same way, and its summary names the quick run");
    check(["M8-P07H", "M8-P12", "M8-P14", "M8-X03"].every((id) => new RegExp(`NOT SHOWN ${id} [^\\n]*\\n {14}${FULL_ONLY}`).test(quick.out) && !quick.out.includes(`PASS ${id}`)) && quick.out.includes("FAIL M8-P02"), "a quick run prints each full-only check NOT SHOWN, full run only, never PASS, and still fails what it didn't run");
    const quickDry = script([...base, "--mode", "quick", "--dry-run"], { mode: "edge-down" });
    check(quickDry.code === 0 && quickDry.out.includes("quick: the access and gate checks alone") && quickDry.out.includes("Browsers: chromium.") && quickDry.out.includes(`M8-P07H  ${PLAN.find((e) => e.id === "M8-P07H").title} [NOT SHOWN: ${FULL_ONLY}]`) && quickDry.out.includes("The run's deadline: 2700 s."), "a quick dry run names its mode, Chromium, its deadline, and each full-only check NOT SHOWN");
    // A p11 run: its DNS settings, its preflight of both names, and where it stops before writing anything.
    const p11 = ["--mode", "p11"];
    const p11NoDns = script([...base, ...p11], { mode: "edge-down" });
    check(p11NoDns.code === EXIT.refused && p11NoDns.requests === 0 && p11NoDns.out.includes("OPSTER_DNS_TOKEN isn't set"), "a p11 run without the DNS settings exits 2, naming them, and sends nothing");
    const p11Dry = script([...base, ...p11, "--dry-run"], { mode: "edge-down", dns: DNS_ENV });
    check(p11Dry.code === 0 && p11Dry.requests === 0 && p11Dry.out.includes("p11: the custom preview hostname alone") && /pvw-[a-z0-9]{10}\.opster\.dev/.test(p11Dry.out) && p11Dry.out.includes("at worst 2495 s") && p11Dry.out.includes("The run's deadline: 3000 s.") && p11Dry.out.includes("Browsers: none") && (p11Dry.out.match(/^ {2}M8-P\d+/gm) ?? []).length === 2, "a p11 dry run names its mode, its fresh name, its worst case and deadline, no browser, and its two checks, and sends nothing");
    check(!p11Dry.out.includes(DNS_ENV.OPSTER_DNS_TOKEN) && !p11Dry.out.includes(DNS_ENV.OPSTER_ZONE_ID), "a p11 dry run prints neither the DNS token nor the zone ID");
    const p11Unverified = script([...base, ...p11], { mode: "previews-off", dns: DNS_ENV });
    check(p11Unverified.code === EXIT.refused && p11Unverified.signUps === 0 && p11Unverified.dnsWrites === 0 && p11Unverified.out.includes("the DNS token isn't active"), "a p11 run whose DNS token doesn't verify exits 2 with no sign-up and nothing written");
    const p11Clash = script([...base, ...p11], { mode: "previews-off", dns: DNS_ENV, dnsMode: "clash" });
    check(p11Clash.code === EXIT.refused && p11Clash.signUps === 0 && p11Clash.dnsWrites === 0 && p11Clash.out.includes("already holds a DNS record"), "a p11 run whose name already holds a record (a clash) exits 2 with no sign-up and nothing written");
    const p11Off = script([...base, ...p11], { mode: "previews-off", dns: DNS_ENV, dnsMode: "ok" });
    check(p11Off.code === EXIT.notOn && p11Off.signUps === 1 && p11Off.signOuts === 1 && p11Off.dnsWrites === 0 && p11Off.out.includes("FAIL M8-P11") && p11Off.out.includes("PASS M8-P01") && !p11Off.out.includes("M8-P02") && p11Off.out.includes("neither pvw-"), "a p11 run with previews off exits 3 after the owner's sign-up, signed out, with M8-P11 failed and nothing written");
    check(!p11Off.out.includes(DNS_ENV.OPSTER_DNS_TOKEN) && !p11Off.out.includes(DNS_ENV.OPSTER_ZONE_ID) && !p11Off.out.includes(SECRET), "a p11 run prints neither DNS setting nor the sign-up secret");
    check(script([...base, ...p11, "--engines", "chromium"], { mode: "edge-down", dns: DNS_ENV }).code === EXIT.refused, "a p11 run given --engines exits 2");
    const fullDns = script([...base, "--dry-run"], { mode: "edge-down", dns: DNS_ENV });
    check(fullDns.code === 0 && !/pvw-[a-z0-9]{10}/.test(fullDns.out) && !fullDns.out.includes("OPSTER") && !fullDns.out.includes(DNS_ENV.OPSTER_DNS_TOKEN), "a full run never reads or names the DNS settings, even when they are set");
    for (const run of [notAvailable, previewsOff, accessOff]) {
      check(!run.out.includes(SECRET) && !/podster_session=s{10}/.test(run.out) && !run.out.includes("per_e2e_standin") && run.out.includes("[owner]"), "neither the sign-up secret nor the session reaches the output, and the owner's ID is printed as [owner]");
    }
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

console.log(failed ? `\n${failed} case(s) failed.` : "\nm8-preview-staging-selftest: every case passed.");
process.exit(failed ? 1 : 0);
