// M8's staging acceptance run for previews (docs/m8-preview-plan.md, section 11 and step 12; issue 635's last criterion:
// "On staging, verify with a disposable workroom: preview build B while production still serves build A, verify both
// preview hostname paths and access rules, then approve B and verify production serves that exact build").
//
// One disposable public room, made by the run, with a tiny app with code (a page, podster-app.json and a module that
// answers every path with its own JSON) in three merged commits: A, B, and C, which adds a `_headers` file the release
// job refuses by name. Then, in order:
//
// 1. Production serves A: released through the real path (a person with a deploy grant asks, the owner approves).
// 2. A preview of B, served while production's marker goes on naming A.
// 3. The preview host's access rules, from this machine with a hand-kept cookie jar and in a real browser (Chromium,
//    Firefox and WebKit, through Playwright, started with child-env.mjs's environment): anonymous visitors, a person in
//    another organization and a removed member are refused; a member gets in through the fragment-ticket flow and their
//    session works; replayed, expired, forged and misplaced tickets and cookies are refused; `/__podster/` answers itself
//    for every method; service workers are refused; framing and popups give nothing; the preview's headers are its own
//    and production's are unchanged.
// 4. The custom preview hostname (M8-P11): judged only by `--mode p11`, the workflow's second job, in a room of its own
//    with the `staging-dns` environment's DNS token for the CI-only test domain; a full run prints it ELSEWHERE.
// 5. B approved for publishing with its exact build; production then serves B.
// 6. A failed replacement (C) leaves B on the preview.
// 7. The preview deleted.
//
//   node m8-preview-staging.mjs --base-url https://gateway-staging.podster.dev [--mode full|quick] [--dry-run]
//
// **Full** (the default here) is M8's acceptance gate: all of the above. **Quick** (the workflow's default, after each
// staging deploy that touches previews) does 1 and 2 in one room, then 3's access and gate checks in Chromium alone,
// and prints every other check NOT SHOWN, "full run only": about a quarter of an hour, against full's hour and three
// quarters. **p11** (the workflow's second job, after a full run) makes its own room, merges B, previews it, and then
// asks for a custom preview hostname, `pvw-<random>.opster.dev`: a placeholder challenge and the DNS-only CNAME go up
// before the ask, against a resolver caching the challenge's name missing, then the room's own challenge; once claimed
// and active, the flow on that host from this machine (anonymous 303, a member in, a person outside refused); then the
// disconnect, the host no longer serving, and every DNS record it made deleted. Only a full run and a p11 run, both
// passed, count for the gate.
//
// **It runs from GitHub Actions,** `.github/workflows/m8-preview-staging.yml`, started by hand: the owner's machine sits
// behind a web filter that blocks the content domain. The first job's environment, `staging-e2e`, holds the sign-up
// secret, PODSTER_E2E_SIGNUP_SECRET, set by the owner; the second job, a p11 run, uses `staging-dns`, as M6's
// custom-domain run does, for its own copy of that secret and the test domain's OPSTER_DNS_TOKEN and OPSTER_ZONE_ID.
//
// The room's upload attempts are 2 in a rolling hour, over its releases and previews together (decision 257), and the
// run uploads four times, so the publish and the failed replacement each wait for the first two to leave the hour: the
// run takes about an hour and a half.
//
// Output carries IDs, statuses and reason codes only. Every credential it handles is scrubbed from it: the sign-up
// secret, sessions, the coding agent's tokens, preview tickets, preview sessions and state cookies, and both hosts'
// labels. People's IDs print as their role, and request lines name a content host as `[app host]`.
//
// Clean-up, on every way out, Ctrl-C included: the preview deleted, release switched off in the room (which unpublishes
// the app and retires its label), the room made private, every grant taken back, the agent disconnected, every session
// signed out. Left behind, as every staging run's are: the four test people, the organization, the room and its tasks,
// and the repository, which this script can't delete: it prints its name, and every other e2e repository still in
// podsterdev, for the owner to archive or delete on GitHub.
import { randomBytes } from "node:crypto";
import { promises as resolver } from "node:dns";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "./child-env.mjs";
import { hostRequest } from "./host-request.mjs";
import {
  ACCESS_PER_MINUTE, ACCESS_REFUSED_TITLE, accessRedirect, appFiles, appStoreOf, cleanUpRooms, listStores, storeGone, storeListConfig, STORE_GONE_WAIT_MS, STORE_POLL_MS, base64url, contentNotFoundProblem, CONTENT_DOMAIN, cookieFrom, cookieHeader, defaultHostProblem, DEPLOY_GRANT, deployGrantProblem, ENTER_PATH, ENTER_TITLE, enterParts, EXIT, forged, fromApp, markerBody, MARKER_PATH, moduleAnswer, pageOf, parseArgs, PLAN, PODSTER_METHODS, PODSTER_PATHS, podsterProblem,
  previewCapabilities, previewCookieProblem, previewHeaderProblems, previewProblem, PREVIEW_ROBOTS, PREVIEW_SETTLED, productionHeaderProblems, REFUSED_SITE, Results, runOutcome, secretProblem, SESSION_COOKIE, SESSION_COOKIE_MAX_AGE_S, SIGN_UPS, slowestLine, STAGING, STAGING_APP, STAGING_ORG, STATE_COOKIE, STATE_COOKIE_MAX_AGE_S, stateHash, stateRandom, TICKET_TTL_MS, unknownLabel, UPLOADS_PER_HOUR, urlCarriesToken, USAGE,
  bounded, framedProblem, FULL_ONLY, planFor, SESSION_MARGIN_S, TEST_SESSION_S, Unfinished, untilStopped,
  challengeName, cleanUpCustomPreview, CNAME_TARGET, gateLine, requestLine, fastCustomCleanUp, goneInARow, takedownLook, TAKEDOWN_CONFIRMATIONS, dnsEnvProblem, P11_CLAIM_SETTLE_MS, p11ClashProblem, p11DnsClient, p11Name, p11WorstCase, P11_PLACEHOLDER_PAUSE_MS, requestProblem, TEST_DOMAIN,
} from "./m8-preview-staging-lib.mjs";
import { RoomPublisher } from "./room-publisher.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const parsed = parseArgs(process.argv.slice(2), process.env);
if (parsed.error) {
  console.error(`${parsed.error}\n\n${USAGE}`);
  process.exit(EXIT.refused);
}
const options = parsed.options;
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}
/** A full run is the acceptance gate; a quick run judges only the plan's QUICK_IDS, and shows the rest NOT SHOWN. */
const FULL = options.mode === "full";
/** A p11 run judges M8-P11 alone, in a room of its own, with the test domain's DNS token. */
const P11 = options.mode === "p11";
const plan = planFor(options.mode);
const signupSecret = process.env.PODSTER_E2E_SIGNUP_SECRET;
/** M8-P14S's read of the content account: `{ config }`, `{ needs }` (skipped) or `{ problem }` (fails). Not a p11 run's. */
const storeList = P11 ? { needs: null, problem: null, config: null } : storeListConfig(process.env);
// The DNS pair, a p11 run's alone: read once and taken out of the environment, so nothing this process starts can
// inherit them. Any other run never reads them.
const dnsProblem = P11 ? dnsEnvProblem(process.env) : null;
const dnsToken = P11 ? process.env.OPSTER_DNS_TOKEN : undefined;
const zoneId = P11 ? process.env.OPSTER_ZONE_ID : undefined;
delete process.env.OPSTER_DNS_TOKEN;
delete process.env.OPSTER_ZONE_ID;
/** A p11 run's custom preview hostname, fresh for the run. */
const CUSTOM = P11 ? p11Name(randomBytes(10)) : null;

// ---- the contract and the configuration, before anything is sent ----

const contractText = (() => {
  try {
    return readFileSync(options.contract ?? join(here, "../packages/contracts/openapi.yaml"), "utf8");
  } catch {
    return null;
  }
})();
const grantProblem = deployGrantProblem(contractText);
{
  const what = FULL ? "full: the acceptance gate, with the p11 job, which judges M8-P11" : P11 ? "p11: the custom preview hostname alone (M8-P11), in a room of its own; the gate also needs a full run" : `quick: the access and gate checks alone, every other check ${FULL_ONLY}`;
  console.log(`M8's staging run for previews, ${what}, against ${STAGING}${options.dryRun ? " (dry run: nothing is sent)" : ""}`);
  console.log(`\nSign-ups this run takes: ${SIGN_UPS.length}, of the test sign-up's 6 a minute and 40 a day.`);
  for (const { who, why } of SIGN_UPS) console.log(`  - ${who}: ${why}`);
  console.log(`\nContent domain: ${CONTENT_DOMAIN}. Application host: ${STAGING_APP}. GitHub organization: ${STAGING_ORG}. Browsers: ${options.engines.join(", ") || "none, the flow is checked from this machine"}.`);
  if (P11) {
    console.log(`Test domain: ${TEST_DOMAIN}. This run's custom preview hostname: ${CUSTOM}, its challenge at ${challengeName(CUSTOM)}, its CNAME to ${CNAME_TARGET}, DNS-only.`);
    console.log(`Waits, in seconds: repository ${options.setupWait}, merge ${options.mergeWait}, preview ${options.releaseWait}, claim ${Math.max(options.claimWait, P11_CLAIM_SETTLE_MS / 1000)}, active ${options.activeWait}, serve ${options.serveWait}, takedown ${options.takedownWait}: at worst ${p11WorstCase(options)} s with the checks. The run's deadline: ${options.deadline} s.`);
  } else {
    console.log(`Waits, in seconds: repository ${options.setupWait}, merge ${options.mergeWait}, release ${options.releaseWait}, takedown ${options.takedownWait}, upload ${options.uploadWait} (the room's ${UPLOADS_PER_HOUR} upload attempts an hour), revocation ${options.revokeWait}. The run's deadline: ${options.deadline} s.`);
    console.log(`The preview store's deletion (M8-P14S): ${storeList.config ? "checked from the content account's D1 list, read-only" : storeList.needs ? `skipped, ${storeList.needs}` : `fails: ${storeList.problem}`}.`);
  }
  if (options.dryRun) {
    console.log(`\nThe ${plan.length} checks, in order:`);
    for (const entry of plan) console.log(`  ${entry.id.padEnd(8)} ${entry.title}${entry.notShown ? ` [NOT SHOWN: ${entry.notShown}]` : ""}${entry.elsewhere ? ` [ELSEWHERE: ${entry.elsewhere}]` : ""}${entry.needs ? ` [needs: ${entry.needs.join(" and ")}]` : ""}`);
  }
  const problem = [secretProblem(signupSecret), dnsProblem].filter(Boolean).join("; ") || null;
  if (grantProblem) {
    console.error(`\nRefused: ${grantProblem}. The run can't ask for a release without one. Nothing was sent.`);
    process.exit(EXIT.notOn);
  }
  if (problem && !options.dryRun) {
    console.error(`\nRefused: ${problem}. Nothing was sent.`);
    process.exit(EXIT.refused);
  }
  if (options.dryRun) {
    console.log(`\nThe configuration is complete${problem ? `, but for: ${problem}` : ""}. Nothing was sent to staging, GitHub, Cloudflare or ${CONTENT_DOMAIN}.`);
    process.exit(problem ? EXIT.refused : 0);
  }
}

// The clients come with the e2e packages, which a dry run doesn't need.
const { eq, ok, sleep } = await import("./lib.mjs");
const { cause, Halt, NotOn, refusedAs, releaseRun } = await import("./m6-release-run.mjs");

const RUN = `M8 preview ${new Date().toISOString().slice(0, 16)}`;
const RUN_TAG = randomBytes(4).toString("hex");
/** The builds' tags, written into each build's page and module, so an answer says which build gave it. */
const TAG_A = `e2e-a-${RUN_TAG}`;
const TAG_B = `e2e-b-${RUN_TAG}`;
/** The second room's build, for M8-P07H. */
const TAG_O = `e2e-o-${RUN_TAG}`;
const TAGS = [TAG_A, TAG_B, TAG_O];
// Host requests go out through host-request.mjs: fetch would send a navigation's Sec-Fetch-Mode as "cors".
const run = releaseRun({ signupSecret, options, runName: RUN, workPrefix: "podster-m8-preview-", fastStop: true, hostTransport: hostRequest });
const { say, hostAsk, marker, secret } = run;
if (storeList.config) {
  secret(storeList.config.token);
  secret(storeList.config.accountId);
}
if (P11) {
  secret(dnsToken);
  secret(zoneId);
}
/** A p11 run's DNS client: a stopped run makes no new record, and clean-up's listings and deletes always go out. */
const dns = P11
  ? p11DnsClient({
      token: dnsToken,
      zoneId,
      host: CUSTOM,
      fetch: (...args) => fetch(...args),
      log: (line) => say(`     ${line}`),
      gate: () => {
        if (run.stopping) throw new Halt(run.why);
      },
    })
  : null;
/** The p11 run's room and whether it asked for the custom preview hostname: clean-up removes the request first. */
const custom = { room: null, asked: false };
const customPath = () => `/v1/workspaces/${custom.room}/preview-hostname`;
const results = new Results(plan, say);
/** Browsers open now: a stop closes them, so every Playwright wait ends at once. */
const openBrowsers = new Set();
/** Aborted by a stop, with its Halt: what `bounded` and `untilStopped` race against. */
const stopped = new AbortController();
run.onStop((why) => {
  stopped.abort(new Halt(why));
  for (const browser of openBrowsers) browser.close().catch(() => {});
  console.log(`     ${why}: every wait and request ends now; clean-up follows`);
  // A p11 run's records at once, side by side with the request's removal, bounded at 2 s: a cancel's SIGKILL follows
  // its SIGINT by about ten seconds, and the full clean-up after this lists the names and deletes again.
  // The hostname is disconnected first, then the records go, all within 2 s (fastCustomCleanUp).
  if (P11 && (custom.asked || dns.made.size)) {
    run
      .asCleanUp(() => fastCustomCleanUp({ asked: custom.asked && Boolean(owner), removeRequest: () => owner.dash("DELETE", customPath(), {}, { timeoutMs: 1000 }), dns, budgetMs: 2000 }))
      .then(({ order, held }) => console.log(run.out(`     ${why}: the fast clean-up ran ${order.join(", then ") || "nothing"}; ${held} DNS record(s) still held`)));
  }
});
// The run's own deadline, inside the workflow's timeout, so clean-up always has time to run. It holds the event loop
// (cleanUp clears it), so a wait that holds nothing of its own still ends at the deadline rather than at exit 13.
const deadline = setTimeout(() => run.stop(`stopped by the run's deadline of ${options.deadline} s`), options.deadline * 1000);
// Clean-up needs the owner's session, which ends TEST_SESSION_S after the sign-up, so the run stops before then too.
const sessionsEnd = setTimeout(() => run.stop(`stopped ${SESSION_MARGIN_S / 60} minutes before the test sessions end`), (TEST_SESSION_S - SESSION_MARGIN_S) * 1000);
/** How long a stopped main has to unwind before clean-up goes ahead without it. */
const UNWIND_MS = 15_000;
/** How long one browser case may take, in one engine, and how long a browser has to close. */
const CASE_MS = 10 * 60_000;
const CLOSE_MS = 30_000;

// ---- checks ----

async function check(id, body) {
  if (run.stopping) throw new Halt(run.why);
  try {
    results.add(id, "pass", (await body()) ?? "");
    return true;
  } catch (error) {
    if (error instanceof Halt || error instanceof NotOn) throw error;
    if (run.stopping) throw new Halt(run.why);
    results.add(id, "fail", cause(error).slice(0, 600));
    return false;
  }
}
/** Fails a check whose ground an earlier one didn't lay. */
const after = (...ids) => {
  const missing = ids.filter((id) => !results.passed(id));
  if (missing.length) throw new Error(`not shown: it needs ${missing.join(" and ")} to have passed`);
};

// ---- the run's state ----

let owner, admin, member, outsider, coder, team, room, prodHost, previewHost, otherHost;
let taskA, taskB, taskC;
let releaseA = null;
let previewB = null;
let published = null;
const publisher = new RoomPublisher({ putTimeoutMs: 30_000, stopWaitMs: 60_000, sleep });
/** The run's rooms, each with whether release may be on and whether a preview may exist: clean-up ends both. */
const rooms = [];
let r1 = null;
/** The content account's Podster stores just before the preview of B was asked for, and once it was served (M8-P14S). */
let storesBefore = null;
let storesAfter = null;
let deletedAt = null;
const readStores = async () => {
  try {
    return await listStores(storeList.config);
  } catch (error) {
    if (error instanceof Halt) throw error;
    return { problem: `the account's D1 list couldn't be read (${error?.name ?? "Error"})` };
  }
};
/** The owner's and the member's preview sessions from this machine: `{ state, session }`, never printed. */
let ownerJar = null;
let memberJar = null;

const url = (host, path) => `https://${host}${path}`;
/** A top-level navigation's headers, as a browser sends them. */
const NAV = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", "sec-fetch-site": "none", accept: "text/html" };
/** A page's own same-origin request's headers. */
const FETCH = { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", "sec-fetch-site": "same-origin", accept: "application/json" };
const jarCookie = (jar) => cookieHeader([[STATE_COOKIE, jar.state], [SESSION_COOKIE, jar.session]]);
const header = (answer, name) => new Headers(answer.headers).get(name);
/** Where a browser ended, with no label in it. */
function where(at) {
  if (at.hostname === previewHost) return `[preview host]${at.pathname}`;
  if (at.hostname === prodHost) return `[production host]${at.pathname}`;
  return at.origin === STAGING_APP ? `${STAGING_APP}${at.pathname}` : at.protocol;
}
const previewOf = async (at = room) => (await owner.must("GET", `/v1/workspaces/${at}/preview`)).preview;

/** A person's `/v1/preview-access`, sent as the application host's page sends it: no idempotency key, no retry on 429. */
async function askAccess(person, body) {
  const res = await run.target.http("/api/v1/preview-access", {
    method: "POST",
    headers: { cookie: person.cookie, origin: run.target.base, "content-type": "application/json", ...(person.actingOrg ? { "x-podster-org": person.actingOrg } : {}) },
    body: JSON.stringify(body),
    retry: false,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON: the status says enough.
  }
  if (typeof json?.redirect === "string") secret(json.redirect);
  return { status: res.status, body: json, code: json?.error?.code ?? null, retryAfter: res.headers.get("retry-after") };
}

/** A navigation with no cookie: the gate's 303 and its state cookie. Answers the answer, the state's value and its hash. */
async function anonymousState(host) {
  const nav = await hostAsk(url(host, "/"), { headers: NAV });
  ok(nav.status === 303, `a navigation with no session answered ${nav.status}, not 303`);
  const state = cookieFrom(nav.setCookies, STATE_COOKIE);
  const random = stateRandom(state?.value);
  ok(random, "the gate set no state cookie of its form");
  secret(state.value);
  secret(random);
  const to = accessRedirect(header(nav, "location"), host, "/");
  ok(!to.problem, to.problem);
  eq(to.st, stateHash(random), "the redirect's st against the SHA-256 of the state cookie");
  return { nav, state, value: state.value, st: to.st };
}

/** A ticket and a session for `person` on `host`, bound to a fresh state of this machine's. Not yet exchanged. */
async function grant(person, host = previewHost) {
  const anon = await anonymousState(host);
  const granted = await askAccess(person, { host, st: anon.st, r: "/" });
  ok(granted.status === 200, `${person.label}'s /v1/preview-access answered ${granted.status} ${granted.code ?? ""}`);
  const parts = enterParts(granted.body?.redirect, host);
  ok(!parts.problem, parts.problem);
  secret(parts.t);
  secret(parts.s);
  return { anon, granted, parts, stateValue: anon.value };
}

/** The exchange, as the exchange page's script sends it. `extra` sets or, with null, removes headers. */
async function exchangeAt(host, parts, stateValue, extra = {}) {
  const headers = { "content-type": "application/json", "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty", origin: `https://${host}`, ...(stateValue ? { cookie: cookieHeader([[STATE_COOKIE, stateValue]]) } : {}) };
  for (const [name, value] of Object.entries(extra)) {
    if (value === null) delete headers[name];
    else headers[name] = value;
  }
  return hostAsk(url(host, ENTER_PATH), { method: "POST", headers, body: JSON.stringify({ t: parts.t, s: parts.s, r: parts.r }) });
}

/** Grant and exchange: `person`'s session on the preview host, from this machine. Answers the jar and what was seen. */
async function enterAs(person) {
  const got = await grant(person);
  const exchanged = await exchangeAt(previewHost, got.parts, got.stateValue);
  ok(exchanged.status === 200, `the exchange answered ${exchanged.status} ${exchanged.body.trim().slice(0, 40)}`);
  const session = cookieFrom(exchanged.setCookies, SESSION_COOKIE);
  ok(session?.value, "the exchange set no session cookie");
  secret(session.value);
  const refreshed = cookieFrom(exchanged.setCookies, STATE_COOKIE);
  if (refreshed?.value) secret(refreshed.value);
  return { jar: { state: refreshed?.value ?? got.stateValue, session: session.value }, got, exchanged, session, refreshed };
}

/** A page's same-origin read on the preview host with `jar`'s cookies. */
const previewRead = (path, jar, extra = {}) => hostAsk(url(previewHost, path), { headers: { ...FETCH, ...(jar ? { cookie: jarCookie(jar) } : {}), ...extra } });

/** Polls `read` until `done`, at most `seconds`. */
const within = (seconds, what, read, done, stepMs) => run.within(seconds, what, read, done, stepMs);

/** Deletes a room's preview: the route takes no body. */
async function deletePreview(at = room) {
  const res = await run.target.http(`/api/v1/workspaces/${at}/preview`, { method: "DELETE", headers: { cookie: owner.cookie, origin: run.target.base, "idempotency-key": `e2e-${randomBytes(12).toString("hex")}`, ...(owner.actingOrg ? { "x-podster-org": owner.actingOrg } : {}) } });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // Not JSON.
  }
  return { ok: res.ok, status: res.status, body: json, code: json?.error?.code ?? null };
}

// ---- the browsers ----

const appHostName = new URL(STAGING_APP).hostname;
const isEnter = (at) => {
  try {
    const parsed = new URL(at);
    return parsed.hostname === previewHost && parsed.pathname === ENTER_PATH;
  } catch {
    return false;
  }
};
const isAccess = (at) => at.startsWith(`${STAGING_APP}/preview-access?`);

/** A browser context signed in as `person` on the application host, acting in `org`. Nothing is set on any content host. */
async function personContext(browser, person, org) {
  const context = await browser.newContext();
  const cookies = person.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: appHostName, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
  await context.addCookies([...cookies, { name: "podster-org", value: org, domain: appHostName, path: "/", secure: true, sameSite: "Lax" }]);
  return context;
}
/** Every URL a context's pages ask for, and the status of every exchange they post. */
function watch(context) {
  const seen = { urls: [], exchanges: [] };
  context.on("request", (request) => seen.urls.push(request.url()));
  context.on("response", (response) => {
    if (response.request().method() === "POST" && isEnter(response.url())) seen.exchanges.push(response.status());
  });
  return seen;
}
const noToken = (seen) => ok(!seen.urls.some((at) => urlCarriesToken(at, [previewHost, prodHost])), "a request carried a token outside a fragment");
const pageText = async (page) => {
  try {
    return await page.content();
  } catch {
    return "";
  }
};
async function waitFor(what, test, ms = 60_000) {
  const start = Date.now();
  while (!test()) {
    ok(Date.now() - start < ms, `${what} didn't happen within ${ms / 1000} s`);
    await run.pause(250);
  }
}

/** Opens the preview host in a context that holds an application session, and waits for B's page. */
async function enterInBrowser(context) {
  const page = await context.newPage();
  await page.goto(url(previewHost, "/"), { waitUntil: "commit", timeout: 60_000 });
  await page.waitForURL((at) => at.hostname === previewHost && at.pathname === "/", { timeout: 60_000, waitUntil: "load" });
  ok((await page.textContent("#build", { timeout: 15_000 })) === TAG_B, "the page isn't B's");
  return page;
}

/** Opens the preview host and expects to end on the application host, refused or sent to sign in. */
async function refusedInBrowser(context, path, title) {
  const seen = watch(context);
  const page = await context.newPage();
  const answer = await page.goto(url(previewHost, "/"), { waitUntil: "load", timeout: 60_000 });
  const at = new URL(page.url());
  ok(at.origin === STAGING_APP && at.pathname.startsWith(path), `it ended on ${where(at)}, not the application host's ${path}`);
  const html = await pageText(page);
  ok(!fromApp(html, TAGS), "the page shows the app's content");
  if (title) ok(html.includes(title) && answer?.status() === 404, `the application host's answer wasn't its refusal (${answer?.status() ?? "no answer"})`);
  ok(seen.urls.some(isAccess), "it never went through /preview-access");
  ok(seen.exchanges.length === 0, "an exchange was made");
  noToken(seen);
  return `${where(at)}${answer ? ` ${answer.status()}` : ""}`;
}

/** The browser cases for each engine, each with its own contexts. Records each case's result once every engine ran. */
async function inBrowsers(all) {
  // A quick run's full-only cases, X03's frames and popups, aren't run: the finally marks them NOT SHOWN.
  const cases = all.filter((c) => !plan.find((e) => e.id === c.id).notShown);
  if (!cases.length) return;
  const needs = cases[0].needs ?? [];
  if (needs.some((id) => !results.passed(id))) {
    for (const c of cases) await check(c.id, async () => after(...needs));
    return;
  }
  const playwright = await import("playwright");
  const outcomes = new Map(cases.map((c) => [c.id, []]));
  for (const engine of options.engines) {
    if (run.stopping) throw new Halt(run.why);
    let browser = null;
    try {
      browser = await bounded(playwright[engine].launch({ env: childEnv() }), { ms: CASE_MS, what: `${engine}'s launch`, signal: stopped.signal });
      openBrowsers.add(browser);
    } catch (error) {
      if (error instanceof Halt || run.stopping) throw new Halt(run.why);
      for (const c of cases) outcomes.get(c.id).push({ engine, ok: false, detail: `the browser didn't start (${error?.name ?? "Error"})` });
      continue;
    }
    try {
      say(`     ${engine} ${browser.version()}`);
      // A case that hangs, in a Playwright call with no timeout of its own, fails after CASE_MS; the engine's later
      // cases aren't run in a browser that may be wedged, and fail naming it.
      let hung = null;
      for (const c of cases) {
        if (run.stopping) throw new Halt(run.why);
        if (hung) {
          outcomes.get(c.id).push({ engine, ok: false, detail: `not run: ${hung} didn't finish in this browser` });
          continue;
        }
        try {
          outcomes.get(c.id).push({ engine, ok: true, detail: (await bounded(c.run(browser), { ms: CASE_MS, what: c.id, signal: stopped.signal })) ?? "" });
        } catch (error) {
          if (error instanceof Halt || run.stopping) throw new Halt(run.why);
          if (error instanceof Unfinished) hung = c.id;
          outcomes.get(c.id).push({ engine, ok: false, detail: cause(error).split("\n")[0].slice(0, 300) });
        }
      }
    } finally {
      openBrowsers.delete(browser);
      await bounded(browser.close(), { ms: CLOSE_MS, what: `${engine}'s close` }).catch(() => {});
    }
  }
  for (const c of cases) {
    const list = outcomes.get(c.id);
    const lines = list.map((o) => `${o.engine}: ${o.ok ? "" : "FAIL "}${o.detail}`).join("; ");
    await check(c.id, async () => {
      ok(list.length === options.engines.length && list.every((o) => o.ok), lines);
      return lines;
    });
  }
}

// ---- the run ----

/** The owner, the run's first room, and whether release and previews answer: both modes' start. */
async function ownerAndRoom() {
  say("\n## the owner, the room, and whether release and previews answer");
  owner = await run.person("the room's owner");
  run.mask(owner.id, "[owner]");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  run.leftBehind.push(`the run's organization ${team}`);
  room = await owner.createRoom(`${RUN} app`);
  r1 = { id: room, previewMade: false, releaseOn: false };
  rooms.push(r1);
  run.leftBehind.push(`room ${room}`);
  say(`     organization ${team}; room ${room}`);
  {
    const config = await owner.dash("GET", `/v1/workspaces/${room}/release-config`);
    if (config.status === 404 && config.code === "not_found") throw new NotOn("the room's release configuration answers as a missing route: RELEASES isn't exactly true on staging");
    ok(config.ok, `the room's release configuration answered ${config.status} ${config.code ?? ""}`);
    const probe = await owner.dash("POST", `/v1/workspaces/${room}/releases`, { task_id: "tsk_e2e_probe", commit_sha: "0".repeat(40) });
    if (probe.status === 409 && probe.code === "release_not_available") throw new NotOn("a request is refused release_not_available: the release path isn't complete (RELEASE_PATH_COMPLETE is false)");
    refusedAs(probe, 409, "release_needs_public_room", "a request in a new, private room");
    const preview = await owner.dash("GET", `/v1/workspaces/${room}/preview`);
    if (preview.status === 409 && preview.code === "previews_off") throw new NotOn("the room answers previews_off: PREVIEWS isn't exactly true on staging");
    if (preview.status === 404 && preview.code === "not_found") throw new NotOn("the room's preview answers as a missing route: the API on staging doesn't have previews");
    eq([preview.status, preview.body && "preview" in preview.body ? preview.body.preview : "missing"], [200, null], "a new room's preview");
    const access = await askAccess(owner, { host: `${unknownLabel(randomBytes(26))}.${CONTENT_DOMAIN}`, st: base64url(randomBytes(32)), r: "/" });
    if (access.status === 404 && access.code === "not_found") throw new NotOn("/v1/preview-access answers as a missing route: PREVIEW_TICKET_KEY isn't set on staging, or previews are off");
    refusedAs(access, 404, "preview_access_refused", "the owner's /v1/preview-access for an unknown host");
  }
}

/** The admin, a member and an outsider, the coding agent, and the room's repository with push and merge granted. */
async function peopleAndRepository(name) {
  say("\n## the other people, the agent and the repository");
  admin = await run.person("the room's admin");
  run.mask(admin.id, "[admin]");
  member = await run.person("a room member");
  run.mask(member.id, "[member]");
  outsider = await run.person("a person in another organization");
  run.mask(outsider.id, "[outsider]");
  for (const [who, role] of [[admin, "admin"], [member, "member"]]) {
    const invited = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await who.must("POST", "/org-invitations/accept", { token: secret(invited.token) });
    who.org = who.actingOrg = team;
    await run.addPerson(owner, team, who, role, room);
  }
  coder = await run.agentOf(owner, "coder");
  run.leftBehind.push(`agent ${coder.id}`);
  await owner.addAgent(room, coder);
  say(`     coder ${coder.id}`);
  await run.setUpRepository(owner, room, name);
  await run.give(owner, coder, "push", room);
  await run.give(owner, admin, "merge", room);
}

async function main() {
  await ownerAndRoom();
  await peopleAndRepository("m8-preview");
  taskA = await run.newTask({ owner, coder, reviewer: admin }, "build-a", room);
  await run.changeAndMerge({ owner, coder, merger: admin }, taskA, appFiles(TAG_A));
  taskB = await run.newTask({ owner, coder, reviewer: admin }, "build-b", room);
  await run.changeAndMerge({ owner, coder, merger: admin }, taskB, appFiles(TAG_B));

  say("\n## production serves build A");
  await check("M8-P02", async () => {
    // A public room always has person review on (decision 159), so publishing is refused person_review_required without it.
    await owner.must("PUT", `/v1/workspaces/${room}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room) });
    const madePublic = await publisher.publish(owner, room);
    ok(madePublic.ok, `making the room public: HTTP ${madePublic.status} ${madePublic.code ?? ""}`);
    r1.releaseOn = true;
    const on = await owner.must("PUT", `/v1/workspaces/${room}/release-config`, { enabled: true, expected_version: 0 });
    eq(on.enabled, true, "the configuration the owner set");
    await run.give(owner, admin, DEPLOY_GRANT.action, room);
    const asked = await admin.must("POST", `/v1/workspaces/${room}/releases`, { task_id: taskA.id, commit_sha: taskA.mergeSha });
    eq([asked.state, asked.requested_by, asked.commit_sha], ["awaiting_approval", admin.id, taskA.mergeSha], "the admin's release as asked for");
    releaseA = asked.id;
    const { seconds } = await run.approveAndServe({ owner, approver: owner }, taskA, releaseA);
    const config = await owner.must("GET", `/v1/workspaces/${room}/release-config`);
    const at = defaultHostProblem(config.default_host);
    ok(!at.problem, at.problem);
    prodHost = config.default_host;
    secret(at.label);
    await run.markerNamed(prodHost, releaseA, taskA.mergeSha, "production's marker naming A");
    const page = await hostAsk(url(prodHost, "/"));
    eq([page.status, page.body], [200, pageOf(TAG_A)], "production's page");
    const read = await hostAsk(url(prodHost, "/api/whoami"));
    ok(read.status === 200 && moduleAnswer(read.body, TAG_A)?.path === "/api/whoami", `production's module answered ${read.status}, not A's`);
    return `release ${releaseA} served after ${seconds} s; the default host serves A's marker, page and module`;
  });

  say("\n## a preview of build B, while production serves A");
  const prodStillA = async (what) => eq((await marker(prodHost)).body, markerBody(releaseA, taskA.mergeSha), `production's marker ${what}`);
  await check("M8-P03", async () => {
    after("M8-P02");
    if (storeList.config && FULL) storesBefore = await readStores();
    const asked = await owner.must("POST", `/v1/workspaces/${room}/tasks/${taskB.id}/preview`, { commit_sha: taskB.mergeSha });
    r1.previewMade = true;
    ok(asked.state === "queued" || asked.state === "uploading", `the preview release was ${asked.state} ${asked.failure_code ?? ""}, not queued`);
    eq([asked.commit_sha, asked.task_id, asked.requested_by], [taskB.mergeSha, taskB.id, owner.id], "the preview release as asked for");
    const states = new Set([asked.state]);
    let polls = 0;
    const { value, seconds } = await within(
      options.releaseWait,
      `preview release ${asked.id} settling`,
      async () => {
        const preview = await previewOf();
        const mine = preview?.serving?.id === asked.id ? preview.serving : preview?.replacement?.id === asked.id ? preview.replacement : null;
        if (mine) states.add(mine.state);
        if (++polls % 5 === 0) await prodStillA("while the preview was building");
        return { preview, mine };
      },
      ({ mine }) => PREVIEW_SETTLED.includes(mine?.state),
    );
    const problem = previewProblem(value.preview, { releaseId: asked.id, commit: taskB.mergeSha, replacement: null });
    ok(!problem, `${problem}${value.mine?.failure_code ? ` (${value.mine.failure_code})` : ""}`);
    previewB = value.preview.serving;
    const at = defaultHostProblem(value.preview.default_host);
    ok(!at.problem, `the preview host: ${at.problem}`);
    previewHost = value.preview.default_host;
    secret(at.label);
    ok(previewHost !== prodHost, "the preview host is production's");
    await prodStillA("once the preview was served");
    if (storeList.config && FULL) storesAfter = await readStores();
    const prodPage = await hostAsk(url(prodHost, "/"));
    eq([prodPage.status, prodPage.body], [200, pageOf(TAG_A)], "production's page once the preview was served");
    return `preview release ${previewB.id} served after ${seconds} s with build ${previewB.build_id} (states seen: ${[...states].join(", ")}); production's marker named A's release throughout`;
  });

  say("\n## access, from this machine");
  await check("M8-P04", async () => {
    after("M8-P03");
    const anon = await anonymousState(previewHost);
    const problems = [...previewHeaderProblems(anon.nav.headers, previewHost, { cookies: true })];
    const cookieProblem = previewCookieProblem(anon.state, STATE_COOKIE_MAX_AGE_S);
    if (cookieProblem) problems.push(`the state cookie: ${cookieProblem}`);
    if (fromApp(anon.nav.body, TAGS)) problems.push("the 303 carries the app's content");
    const fetched = await previewRead("/api/whoami", null);
    if (fetched.status !== 401 || fetched.body !== "preview_access_required\n") problems.push(`a fetch-style request answered ${fetched.status} ${fetched.body.trim().slice(0, 40)}, not 401 preview_access_required`);
    if (header(fetched, "location") !== null || fetched.setCookies.length) problems.push("the 401 redirects or sets a cookie");
    if (fromApp(fetched.body, TAGS)) problems.push("the 401 carries the app's content");
    problems.push(...previewHeaderProblems(fetched.headers, previewHost).map((p) => `the 401: ${p}`));
    ok(problems.length === 0, problems.join("; "));
    return "303 to the application host's /preview-access with this host, the state's hash and /, a __Host- state cookie; a fetch is 401 preview_access_required";
  });

  await check("M8-P05", async () => {
    after("M8-P03");
    const entered = await enterAs(owner);
    ownerJar = entered.jar;
    const problems = [];
    const page = await hostAsk(url(previewHost, ENTER_PATH), { headers: { ...NAV, "sec-fetch-site": "cross-site", cookie: cookieHeader([[STATE_COOKIE, entered.got.stateValue]]) } });
    if (page.status !== 200 || !page.body.includes(`<title>${ENTER_TITLE}</title>`)) problems.push(`the exchange page answered ${page.status}, not the page`);
    // Spike P1's item owed to the edge: nothing injected into the exchange page, whose one script runs only by its hash.
    if ((page.body.match(/<script/gi) ?? []).length !== 1) problems.push("the exchange page doesn't hold exactly its one script: something was injected");
    problems.push(...previewHeaderProblems(page.headers, previewHost, { exchangePage: true }).map((p) => `the exchange page: ${p}`));
    problems.push(...previewHeaderProblems(entered.exchanged.headers, previewHost, { cookies: true }).map((p) => `the exchange: ${p}`));
    const back = JSON.parse(entered.exchanged.body || "null");
    if (back?.r !== "/") problems.push("the exchange didn't answer the path to come back to");
    const sessionProblem = previewCookieProblem(entered.session, SESSION_COOKIE_MAX_AGE_S);
    if (sessionProblem) problems.push(`the session cookie: ${sessionProblem}`);
    if (entered.refreshed && previewCookieProblem(entered.refreshed, STATE_COOKIE_MAX_AGE_S)) problems.push(`the refreshed state cookie: ${previewCookieProblem(entered.refreshed, STATE_COOKIE_MAX_AGE_S)}`);
    const index = await hostAsk(url(previewHost, "/"), { headers: { ...NAV, cookie: jarCookie(ownerJar) } });
    if (index.status !== 200 || index.body !== pageOf(TAG_B)) problems.push(`B's page answered ${index.status}, not B's page`);
    problems.push(...previewHeaderProblems(index.headers, previewHost).map((p) => `the page: ${p}`));
    const mark = await previewRead(MARKER_PATH, ownerJar);
    if (mark.status !== 200 || mark.body !== markerBody(previewB.id, taskB.mergeSha)) problems.push(`the preview's marker answered ${mark.status}, not B's preview release and commit`);
    const read = await previewRead("/api/whoami", ownerJar);
    const answered = moduleAnswer(read.body, TAG_B);
    if (read.status !== 200 || answered?.path !== "/api/whoami" || JSON.stringify(answered?.env) !== '["STORE"]') problems.push(`a read answered ${read.status}, not B's module with its store`);
    problems.push(...previewHeaderProblems(read.headers, previewHost).map((p) => `the read: ${p}`));
    const nonce = randomBytes(8).toString("hex");
    const wrote = await hostAsk(url(previewHost, "/api/echo"), { method: "POST", headers: { ...FETCH, "content-type": "application/json", origin: `https://${previewHost}`, cookie: jarCookie(ownerJar) }, body: JSON.stringify({ nonce }) });
    if (wrote.status !== 200 || moduleAnswer(wrote.body, TAG_B)?.received?.nonce !== nonce) problems.push(`a same-origin write answered ${wrote.status}, not B's module with the body`);
    problems.push(...previewHeaderProblems(wrote.headers, previewHost).map((p) => `the write: ${p}`));
    const robots = await hostAsk(url(previewHost, "/robots.txt"));
    if (robots.status !== 200 || robots.body !== PREVIEW_ROBOTS) problems.push(`robots.txt answered ${robots.status}, not Disallow: /`);
    // No token was ever in a path or query this machine sent: the redirect had none before its fragment.
    if (run.requests.some((r) => [entered.got.parts.t, entered.got.parts.s].some((token) => String(r.path).includes(token)))) problems.push("a token was in a request's path");
    ok(problems.length === 0, problems.join("; "));
    return "ticket and session in the fragment only; the exchange page and the exchange carry their headers; the session cookie is host-only, HttpOnly, Secure, Lax and at most an hour; B's page, marker, read and write reached the preview with the preview's headers; robots.txt disallows all";
  });

  await check("M8-X01", async () => {
    after("M8-P02");
    const problems = [];
    for (const [path, judge] of [["/", (a) => a.body === pageOf(TAG_A)], ["/api/whoami", (a) => moduleAnswer(a.body, TAG_A) !== null], [MARKER_PATH, (a) => a.body === markerBody(releaseA, taskA.mergeSha)]]) {
      const answer = await hostAsk(url(prodHost, path));
      if (answer.status !== 200 || !judge(answer)) problems.push(`${path} answered ${answer.status}, not A's`);
      problems.push(...productionHeaderProblems(answer.headers, prodHost).map((p) => `${path}: ${p}`));
    }
    ok(problems.length === 0, problems.join("; "));
    return "the page, a module read and the marker carry production's headers exactly, and none of a preview's";
  });

  await check("M8-P06", async () => {
    after("M8-P03");
    const st = stateHash(base64url(randomBytes(32)));
    const asked = await askAccess(outsider, { host: previewHost, st, r: "/" });
    refusedAs(asked, 404, "preview_access_refused", "the outsider's ask for the preview host");
    const unknown = await askAccess(outsider, { host: `${unknownLabel(randomBytes(26))}.${CONTENT_DOMAIN}`, st, r: "/" });
    refusedAs(unknown, 404, "preview_access_refused", "the outsider's ask for an unknown host");
    const production = await askAccess(outsider, { host: prodHost, st, r: "/" });
    refusedAs(production, 404, "preview_access_refused", "the outsider's ask for the production host");
    const ownersUnknown = await askAccess(owner, { host: `${unknownLabel(randomBytes(26))}.${CONTENT_DOMAIN}`, st, r: "/" });
    refusedAs(ownersUnknown, 404, "preview_access_refused", "the owner's ask for an unknown host");
    return "preview_access_refused (404) for the preview host, an unknown host and the production host alike";
  });

  await check("M8-P07", async () => {
    after("M8-P05");
    const lines = [];
    const refused = (answer, status, what) => {
      ok(answer.status === status && !fromApp(answer.body, TAGS), `${what} answered ${answer.status} ${answer.body.trim().slice(0, 40)}, not ${status}`);
      lines.push(`${what}: ${answer.status} ${answer.body.trim().slice(0, 40)}`);
    };
    const one = await grant(owner);
    const other = await anonymousState(previewHost);
    refused(await exchangeAt(previewHost, one.parts, other.value), 401, "a ticket with another state cookie");
    refused(await exchangeAt(previewHost, one.parts, null), 401, "a ticket with no state cookie");
    // These two hosts have no exchange at all (every /__podster/ path there is not-found): M8-P07H shows a ticket refused
    // by its aud on another preview host, which has one.
    refused(await exchangeAt(prodHost, one.parts, one.stateValue), 404, "a ticket at the production host, which has no exchange");
    refused(await exchangeAt(`${unknownLabel(randomBytes(26))}.${CONTENT_DOMAIN}`, one.parts, one.stateValue), 404, "a ticket at an unknown host, which has no exchange");
    refused(await exchangeAt(previewHost, { ...one.parts, t: forged(one.parts.t) }, one.stateValue), 401, "a ticket with a forged signature");
    refused(await exchangeAt(previewHost, { ...one.parts, s: forged(one.parts.s) }, one.stateValue), 401, "a session with a forged signature");
    refused(await exchangeAt(previewHost, one.parts, one.stateValue, { "sec-fetch-site": "same-site", origin: `https://${unknownLabel(randomBytes(26))}.${CONTENT_DOMAIN}` }), 403, "an exchange from a sibling's origin");
    refused(await exchangeAt(previewHost, one.parts, one.stateValue, { "sec-fetch-site": null, origin: null }), 403, "an exchange with neither Sec-Fetch-Site nor Origin");
    const s = ownerJar.session;
    refused(await previewRead("/api/whoami", null, { cookie: cookieHeader([[STATE_COOKIE, other.value], [SESSION_COOKIE, s]]) }), 401, "the session with another state cookie");
    refused(await previewRead("/api/whoami", null, { cookie: cookieHeader([[SESSION_COOKIE, s]]) }), 401, "the session with no state cookie");
    refused(await previewRead("/api/whoami", null, { cookie: cookieHeader([["podster_preview_state", ownerJar.state], ["podster_preview", s]]) }), 401, "the pair without the prefix");
    refused(await previewRead("/api/whoami", null, { cookie: cookieHeader([["__host-podster_preview_state", ownerJar.state], ["__host-podster_preview", s]]) }), 401, "the pair with a __host- spelling");
    refused(await previewRead("/api/whoami", null, { cookie: cookieHeader([[STATE_COOKIE, ownerJar.state], [SESSION_COOKIE, s], [SESSION_COOKIE, s]]) }), 401, "a duplicate session cookie");
    // The same pair, sent properly, still works: the refusals above were the cookies', not the session's.
    const control = await previewRead("/api/whoami", ownerJar);
    ok(control.status === 200 && moduleAnswer(control.body, TAG_B), `the real pair answered ${control.status} after the refusals, not B's module`);
    const noSt = await askAccess(owner, { host: previewHost, r: "/" });
    refusedAs(noSt, 400, "invalid_argument", "/v1/preview-access without st");
    lines.push("/v1/preview-access without st: 400 invalid_argument");
    // Last, as it waits out a ticket's life.
    const late = await grant(owner);
    await run.pause(TICKET_TTL_MS + 5_000);
    refused(await exchangeAt(previewHost, late.parts, late.stateValue), 401, `a ticket ${(TICKET_TTL_MS + 5_000) / 1000} s old`);
    return lines.join("; ");
  });
  // A quick run makes no second room.
  if (FULL)
    await check("M8-P07H", async () => {
      after("M8-P05");
      otherHost = await otherRoomPreview();
      const one = await grant(owner);
      // The browser's own state cookie, the one the ticket is bound to, so only the host differs: its aud.
      const atOther = await exchangeAt(otherHost, one.parts, one.stateValue);
      ok(atOther.status === 401 && atOther.setCookies.length === 0 && !fromApp(atOther.body, TAGS), `room 1's ticket at room 2's preview host answered ${atOther.status} ${atOther.body.trim().slice(0, 40)}, not 401 with no cookie set`);
      const sessionThere = await hostAsk(url(otherHost, "/api/whoami"), { headers: { ...FETCH, cookie: jarCookie(ownerJar) } });
      ok(sessionThere.status === 401 && !fromApp(sessionThere.body, TAGS), `room 1's session at room 2's preview host answered ${sessionThere.status}, not 401`);
      // The same exchange, at its own host, still works: the refusal above was the host's.
      const atHome = await exchangeAt(previewHost, one.parts, one.stateValue);
      ok(atHome.status === 200, `the same ticket at its own host answered ${atHome.status}, not 200`);
      const own = await grant(owner, otherHost);
      const ownThere = await exchangeAt(otherHost, own.parts, own.stateValue);
      ok(ownThere.status === 200 && cookieFrom(ownThere.setCookies, SESSION_COOKIE)?.value, `room 2's own ticket at its host answered ${ownThere.status}, not 200 with a session`);
      secret(cookieFrom(ownThere.setCookies, SESSION_COOKIE).value);
      return `room 1's ticket at room 2's preview host: 401 ${atOther.body.trim()}; room 1's session there: 401; the same ticket at its own host: 200; room 2's own ticket there: 200`;
    });
  results.add("M8-P07N", "notShown", PLAN.find((e) => e.id === "M8-P07N").notShown);

  await check("M8-P07b", async () => {
    after("M8-P05");
    const sibling = `https://${unknownLabel(randomBytes(26))}.${CONTENT_DOMAIN}`;
    const wrote = await hostAsk(url(previewHost, "/api/echo"), { method: "POST", headers: { ...FETCH, "sec-fetch-site": "same-site", origin: sibling, "content-type": "application/json", cookie: jarCookie(ownerJar) }, body: JSON.stringify({ from: "sibling" }) });
    eq([wrote.status, wrote.body, fromApp(wrote.body, TAGS)], [403, "preview_write_not_same_origin\n", false], "a sibling's write with a valid session");
    return "403 preview_write_not_same_origin; the app never saw it";
  });

  if (FULL)
    await check("M8-P09", async () => {
      after("M8-P05", "M8-P02");
      const nonce = randomBytes(6).toString("hex");
      const [kp, vp, kq, vq] = [`pv-${nonce}`, `from-preview-${nonce}`, `pd-${nonce}`, `from-production-${nonce}`];
      const noteOf = (answer, tag) => moduleAnswer(answer.body, tag);
      const previewWrite = await hostAsk(url(previewHost, "/api/note"), { method: "POST", headers: { ...FETCH, "content-type": "application/json", origin: `https://${previewHost}`, cookie: jarCookie(ownerJar) }, body: JSON.stringify({ k: kp, v: vp }) });
      eq([previewWrite.status, noteOf(previewWrite, TAG_B)?.wrote ?? noteOf(previewWrite, TAG_B)?.error ?? null], [200, kp], "the preview app's write to its store");
      eq(noteOf(await previewRead(`/api/note?k=${kp}`, ownerJar), TAG_B)?.v, vp, "the preview's row, read on the preview");
      eq(noteOf(await hostAsk(url(prodHost, `/api/note?k=${kp}`)), TAG_A)?.v, null, "the preview's row, read on production");
      const productionWrite = await hostAsk(url(prodHost, "/api/note"), { method: "POST", headers: { "content-type": "application/json", origin: "null" }, body: JSON.stringify({ k: kq, v: vq }) });
      eq([productionWrite.status, noteOf(productionWrite, TAG_A)?.wrote ?? noteOf(productionWrite, TAG_A)?.error ?? null], [200, kq], "production's app's write to its store");
      eq(noteOf(await hostAsk(url(prodHost, `/api/note?k=${kq}`)), TAG_A)?.v, vq, "production's row, read on production");
      eq(noteOf(await previewRead(`/api/note?k=${kq}`, ownerJar), TAG_B)?.v, null, "production's row, read on the preview");
      return "each app read back its own row, and neither saw the other's: two stores";
    });

  await check("M8-P15", async () => {
    after("M8-P05", "M8-P02");
    const problems = [];
    let asked = 0;
    for (const [kind, host, cookie] of [["preview", previewHost, jarCookie(ownerJar)], ["production", prodHost, null]]) {
      for (const path of PODSTER_PATHS) {
        for (const method of PODSTER_METHODS) {
          const body = ["POST", "PUT", "PATCH"].includes(method) ? "{}" : undefined;
          const answer = await hostAsk(url(host, path), { method, headers: { ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) }, body, quiet: true });
          asked++;
          const problem = podsterProblem(answer, kind, path, method, TAGS);
          if (problem) problems.push(`${kind}: ${problem}`);
        }
      }
    }
    // The app does answer every other path: so an answer above that isn't its body is the content Worker's own.
    const control = await previewRead("/__podster-not/x", ownerJar);
    ok(control.status === 200 && moduleAnswer(control.body, TAG_B)?.path === "/__podster-not/x", `a path beside the prefix answered ${control.status}, not B's module, so the app wasn't shown answering every path`);
    ok(problems.length === 0, problems.join("; "));
    return `${asked} requests, each the content Worker's own answer; a path beside the prefix reached the app`;
  });

  await check("M8-X02", async () => {
    after("M8-P05", "M8-P02");
    const onPreview = await hostAsk(url(previewHost, "/"), { headers: { ...NAV, "service-worker": "script", cookie: jarCookie(ownerJar) } });
    const onProduction = await hostAsk(url(prodHost, "/"), { headers: { "service-worker": "script" } });
    eq([onPreview.status, onPreview.body, onProduction.status, onProduction.body], [403, "no_service_workers\n", 403, "no_service_workers\n"], "a service worker's script on each host");
    return "403 no_service_workers on both hosts";
  });

  // The member's session from this machine, for the revocation below.
  if (results.passed("M8-P03")) {
    try {
      memberJar = (await enterAs(member)).jar;
    } catch (error) {
      if (error instanceof Halt) throw error;
      say(`     the member's session from this machine couldn't be made: ${cause(error)}`);
    }
  }

  say("\n## access, in real browsers");
  const nonce = randomBytes(8).toString("hex");
  await inBrowsers([
    {
      id: "M8-P04B",
      needs: ["M8-P03"],
      run: async (browser) => {
        const context = await browser.newContext();
        try {
          return await refusedInBrowser(context, "/sign-in", null);
        } finally {
          await context.close().catch(() => {});
        }
      },
    },
    {
      id: "M8-P06B",
      run: async (browser) => {
        const context = await personContext(browser, outsider, outsider.personalOrg);
        try {
          return await refusedInBrowser(context, "/preview-access", ACCESS_REFUSED_TITLE);
        } finally {
          await context.close().catch(() => {});
        }
      },
    },
    {
      id: "M8-P05B",
      run: async (browser) => {
        const context = await personContext(browser, member, team);
        try {
          const seen = watch(context);
          const page = await enterInBrowser(context);
          eq(await page.evaluate(() => location.hash), "", "the address's fragment once in");
          ok(seen.urls.some(isAccess), "it never went through /preview-access");
          eq(seen.exchanges, [200], "the exchanges the page posted");
          noToken(seen);
          const read = await page.evaluate(async () => {
            const r = await fetch("/api/whoami", { headers: { accept: "application/json" } });
            return { status: r.status, body: await r.text() };
          });
          ok(read.status === 200 && moduleAnswer(read.body, TAG_B)?.path === "/api/whoami", `the page's read answered ${read.status}, not B's module`);
          const wrote = await page.evaluate(async (sent) => {
            const r = await fetch("/api/echo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ nonce: sent }) });
            return { status: r.status, body: await r.text() };
          }, nonce);
          ok(wrote.status === 200 && moduleAnswer(wrote.body, TAG_B)?.received?.nonce === nonce, `the page's write answered ${wrote.status}, not B's module with the body`);
          const jar = await context.cookies(url(previewHost, "/"));
          const session = jar.filter((c) => c.name === SESSION_COOKIE);
          ok(session.length === 1, `the browser holds ${session.length} session cookies for the preview host`);
          const c = session[0];
          ok(c.domain === previewHost && c.path === "/" && c.httpOnly && c.secure && c.sameSite === "Lax", "the session cookie isn't host-only, HttpOnly, Secure and Lax for Path=/");
          ok(jar.every((held) => !held.domain.startsWith(".")), "a preview cookie is held for the whole domain");
          return "B's page through the exchange; the page's read and write reached B's module; host-only HttpOnly Secure Lax session; no token in any request or the address";
        } finally {
          await context.close().catch(() => {});
        }
      },
    },
    {
      id: "M8-X03",
      run: async (browser) => {
        // Each wait is bounded on its own, so a hang fails naming its step, not just the case after CASE_MS.
        const step = (what, work, ms = 60_000) => bounded(work, { ms, what: `M8-X03's ${what}`, signal: stopped.signal });
        const context = await step("context", personContext(browser, member, team));
        try {
          const seen = watch(context);
          // A session first, so a framed preview would have one to send if the browser sent it.
          await step("way in", enterInBrowser(context), 3 * 60_000);
          const forcedSt = base64url(randomBytes(32));
          const access = `${STAGING_APP}/preview-access?host=${encodeURIComponent(previewHost)}&st=${forcedSt}&r=%2F`;
          const opener = await step("opener page", context.newPage());
          const exchangesBefore = seen.exchanges.length;
          await opener.setContent(`<!doctype html><html><body><button id="a" onclick="window.__a=window.open('${url(previewHost, "/")}','_blank')">a</button><button id="b" onclick="window.__b=window.open('${access}','_blank')">b</button><iframe id="f1" src="${url(previewHost, "/")}"></iframe><iframe id="f2" src="${access}"></iframe></body></html>`, { waitUntil: "load", timeout: 60_000 });
          await run.pause(3_000);
          const frames = opener.frames().filter((frame) => frame !== opener.mainFrame());
          eq(frames.length, 2, "frames on the opener page");
          const framesSeen = [];
          for (const frame of frames) {
            // Firefox gives a refused frame no document to read, and the read never settles: framedProblem bounds it.
            const { problem, how } = await framedProblem(frame, { hosts: [previewHost, appHostName, prodHost], tags: TAGS, signal: stopped.signal });
            ok(problem === null, problem);
            framesSeen.push(how);
          }
          eq(seen.exchanges.length, exchangesBefore, "exchanges made by the frames");
          const [popupA] = await Promise.all([context.waitForEvent("page", { timeout: 30_000 }), opener.click("#a", { timeout: 30_000 })]);
          await popupA.waitForURL((at) => at.hostname === previewHost && at.pathname === "/", { timeout: 60_000, waitUntil: "load" });
          const closedA = await step("read of the first popup's handle", opener.evaluate(() => (window.__a ? window.__a.closed : "no handle")), 30_000);
          eq(closedA, true, "the opener's handle to the preview popup is closed");
          const before = seen.exchanges.length;
          const [popupB] = await Promise.all([context.waitForEvent("page", { timeout: 30_000 }), opener.click("#b", { timeout: 30_000 })]);
          await waitFor("the forced popup's exchange", () => seen.exchanges.length > before);
          eq(seen.exchanges.slice(before), [401], "the forced popup's exchange");
          const closedB = await step("read of the forced popup's handle", opener.evaluate(() => (window.__b ? window.__b.closed : "no handle")), 30_000);
          eq(closedB, true, "the opener's handle to the forced popup is closed");
          await run.pause(1_000);
          ok(!fromApp(await step("read of the forced popup's page", pageText(popupB), 30_000), TAGS), "the forced popup shows the app's content");
          noToken(seen);
          return `both frames showed nothing of B (${framesSeen.join(", ")}) and made no exchange; the popup's handle was closed; the forced popup's exchange was 401 and its handle closed`;
        } finally {
          await bounded(context.close(), { ms: CLOSE_MS, what: "M8-X03's context close" }).catch(() => {});
        }
      },
    },
  ]);

  // A quick run ends here: the limit, the removal, the publish, the replacement and the deletion are the full run's.
  if (!FULL) return;

  await check("M8-P07L", async () => {
    after("M8-P03");
    const st = stateHash(base64url(randomBytes(32)));
    // A minute with no ask of the outsider's in it, so the count starts from nothing.
    await run.pause(61_000);
    let limited = null;
    let refusedBefore = 0;
    // One at a time, bounded: a limit that isn't enforced is shown by a few asks past it, never more.
    for (let n = 1; n <= ACCESS_PER_MINUTE + 5; n++) {
      const asked = await askAccess(outsider, { host: previewHost, st, r: "/" });
      if (asked.status === 429) {
        limited = asked;
        break;
      }
      refusedAs(asked, 404, "preview_access_refused", `the outsider's ask ${n}`);
      refusedBefore++;
    }
    ok(limited, `${refusedBefore} asks in a row were answered and none limited`);
    eq([limited.code, /^[1-9][0-9]*$/.test(limited.retryAfter ?? "")], ["preview_access_limit", true], "the ask past the limit");
    eq(refusedBefore, ACCESS_PER_MINUTE, "asks answered preview_access_refused before the limit");
    ok(Number(limited.retryAfter) >= 1 && Number(limited.retryAfter) <= 60, `the Retry-After is ${limited.retryAfter} s, not 1 to 60`);
    return `exactly ${refusedBefore} asks answered 404 preview_access_refused, then 429 preview_access_limit with Retry-After ${limited.retryAfter} s`;
  });

  say("\n## a member removed");
  await check("M8-P08", async () => {
    after("M8-P03");
    ok(memberJar, "the member had no session from this machine to lose");
    const before = await previewRead("/api/whoami", memberJar);
    ok(before.status === 200 && moduleAnswer(before.body, TAG_B), `the member's session answered ${before.status} before the removal, not B's module`);
    const removedAt = Date.now();
    await owner.revoke(room, member.id);
    let last = null;
    const { seconds } = await within(options.revokeWait, "the member's session being refused", async () => (last = await previewRead("/api/whoami", memberJar)), (answer) => answer.status !== 200 || !moduleAnswer(answer.body, TAG_B), 5_000);
    ok(last.status === 401 && !fromApp(last.body, TAGS), `the removed member's session answered ${last.status}, not 401`);
    const anon = await anonymousState(previewHost);
    refusedAs(await askAccess(member, { host: previewHost, st: anon.st, r: "/" }), 404, "preview_access_refused", "the removed member's ask");
    // Someone who still may view gets a new session at once: the epoch rose for everyone.
    ownerJar = (await enterAs(owner)).jar;
    return `the session was refused ${seconds} s after the removal (${Math.round((Date.now() - removedAt) / 1000)} s with the ask); no new ticket; the owner got a new session`;
  });

  await inBrowsers([
    {
      id: "M8-P08B",
      needs: ["M8-P08"],
      run: async (browser) => {
        const context = await personContext(browser, member, team);
        try {
          return await refusedInBrowser(context, "/preview-access", ACCESS_REFUSED_TITLE);
        } finally {
          await context.close().catch(() => {});
        }
      },
    },
  ]);

  say("\n## B approved for publishing, with its exact build");
  await check("M8-P12", async () => {
    after("M8-P03");
    const asked = await admin.must("POST", `/v1/workspaces/${room}/releases`, { task_id: taskB.id, commit_sha: taskB.mergeSha, from_preview: previewB.id });
    eq([asked.state, asked.commit_sha], ["awaiting_approval", taskB.mergeSha], "the publish as asked for");
    const listed = (await owner.must("GET", `/v1/workspaces/${room}/release-approvals`)).releases.find((r) => r.id === asked.id);
    ok(listed, "the publish isn't in the approval list");
    eq([listed.from_preview, listed.build_id, listed.commit_sha], [previewB.id, previewB.build_id, taskB.mergeSha], "the approval list's view of the publish");
    // The release record carries no build; its audit record does (release_request.rs: `from_preview` and `build`).
    const requested = (await owner.audit(room)).find((e) => e.action === "release.requested" && e.target_id === asked.id);
    let trail = null;
    try {
      trail = typeof requested?.new_json === "string" ? JSON.parse(requested.new_json) : requested?.new_json ?? null;
    } catch {
      // Not JSON: the comparison below fails.
    }
    eq([trail?.from_preview ?? null, trail?.build ?? null, trail?.commit_sha ?? null], [previewB.id, previewB.build_id, taskB.mergeSha], "the publish's audit record");
    const otherBuild = `bld_${previewB.build_id.slice(4, 35)}${previewB.build_id.endsWith("0") ? "1" : "0"}`;
    refusedAs(await owner.dash("POST", `/v1/workspaces/${room}/releases/${asked.id}/approve`, { build: otherBuild }), 409, "release_build_changed", "approving with another build");
    refusedAs(await owner.dash("POST", `/v1/workspaces/${room}/releases/${asked.id}/approve`, {}), 400, "invalid_argument", "approving with no build");
    const approved = await owner.must("POST", `/v1/workspaces/${room}/releases/${asked.id}/approve`, { build: previewB.build_id });
    eq([approved.id, approved.approved_by], [asked.id, owner.id], "the approval");
    ok(approved.state !== "failed", `the approval ended the publish failed, ${approved.failure_code}`);
    published = asked.id;
    say(`     waiting up to ${options.uploadWait} s: the room's ${UPLOADS_PER_HOUR} upload attempts this hour went to A and the preview`);
    const { value, seconds } = await within(options.uploadWait, `the publish ${asked.id} settling`, () => run.statusOf(owner, taskB), (s) => s.release?.release_id === asked.id && ["served", "replaced", "unpublished", "declined", "failed"].includes(s.release?.state), 15_000);
    eq([value.release.state, value.release.failure_code ?? null], ["served", null], "the publish");
    await run.markerNamed(prodHost, asked.id, taskB.mergeSha, "production's marker naming the publish");
    const page = await hostAsk(url(prodHost, "/"));
    eq([page.status, page.body], [200, pageOf(TAG_B)], "production's page after the publish");
    const read = await hostAsk(url(prodHost, "/api/whoami"));
    ok(read.status === 200 && moduleAnswer(read.body, TAG_B), `production's module answered ${read.status}, not B's`);
    const problems = productionHeaderProblems(read.headers, prodHost);
    ok(problems.length === 0, `production after the publish: ${problems.join("; ")}`);
    eq((await owner.must("GET", `/v1/workspaces/${room}/release-config`)).default_host, prodHost, "production's host after the publish");
    return `publish ${asked.id} from preview release ${previewB.id}, build ${previewB.build_id} in the approval list and the audit record; approved with it (another build 409, none 400), served ${seconds} s after; production's marker names it at B's commit, and its page and module are B's. The production job's recomputed build isn't exposed by any read: served means it matched, since it fails build_mismatch otherwise`;
  });

  say("\n## a failed replacement");
  await check("M8-P10", async () => {
    after("M8-P03");
    taskC = await run.newTask({ owner, coder, reviewer: admin }, "build-c-refused", room);
    await run.changeAndMerge({ owner, coder, merger: admin }, taskC, REFUSED_SITE);
    const asked = await owner.must("POST", `/v1/workspaces/${room}/tasks/${taskC.id}/preview`, { commit_sha: taskC.mergeSha });
    say(`     waiting up to ${options.uploadWait} s for the replacement: it waits for the room's upload attempts too`);
    const { value, seconds } = await within(options.uploadWait, `the replacement ${asked.id} settling`, previewOf, (p) => p?.serving?.id === asked.id || (p?.replacement?.id === asked.id && PREVIEW_SETTLED.includes(p.replacement.state)), 15_000);
    const problem = previewProblem(value, { releaseId: previewB.id, commit: taskB.mergeSha, replacement: { id: asked.id, state: "failed" } });
    ok(!problem, problem);
    ownerJar = (await enterAs(owner)).jar;
    const mark = await previewRead(MARKER_PATH, ownerJar);
    eq([mark.status, mark.body], [200, markerBody(previewB.id, taskB.mergeSha)], "the preview's marker after the failed replacement");
    const index = await hostAsk(url(previewHost, "/"), { headers: { ...NAV, cookie: jarCookie(ownerJar) } });
    eq([index.status, index.body], [200, pageOf(TAG_B)], "the preview's page after the failed replacement");
    if (published && results.passed("M8-P12")) eq((await marker(prodHost)).body, markerBody(published, taskB.mergeSha), "production's marker after the failed replacement");
    else eq((await marker(prodHost)).status, 200, "production's marker after the failed replacement");
    return `replacement ${asked.id} failed ${value.replacement.failure_code} after ${seconds} s; the preview still serves ${previewB.id} at B, and production its last release`;
  });

  say("\n## the preview deleted");
  await check("M8-P14", async () => {
    after("M8-P03");
    deletedAt = Date.now();
    const gone = await deletePreview();
    ok(gone.ok, `deleting the preview: HTTP ${gone.status} ${gone.code ?? ""}`);
    const { seconds } = await within(options.takedownWait, "the preview host answering not found", () => hostAsk(url(previewHost, "/"), { headers: NAV }), (answer) => contentNotFoundProblem(answer) === null);
    const preview = await previewOf();
    ok(preview === null || preview.state !== "active", "the room still reports an active preview");
    r1.previewMade = preview !== null;
    const mark = await marker(prodHost);
    ok(mark.status === 200 && (!published || !results.passed("M8-P12") || mark.body === markerBody(published, taskB.mergeSha)), `production's marker after the deletion answered ${mark.status}, not its last release`);
    return `the preview host answered not found ${seconds} s after the deletion; the room reports ${preview === null ? "no preview" : `a preview ${preview.state}`}; production still serves its last release`;
  });

  if (storeList.needs) results.add("M8-P14S", "skipped", storeList.needs);
  else
    await check("M8-P14S", async () => {
      ok(!storeList.problem, storeList.problem);
      after("M8-P03", "M8-P14");
      ok(!storesBefore?.problem, `before the preview: ${storesBefore?.problem}`);
      ok(!storesAfter?.problem, `after the preview: ${storesAfter?.problem}`);
      const found = appStoreOf(storesBefore.stores, storesAfter.stores);
      ok(!found.problem, found.problem);
      say(`     the preview's store was listed in the content account after it was served; waiting up to ${STORE_GONE_WAIT_MS / 60_000} minutes for it to go`);
      let last = null;
      for (;;) {
        last = await readStores();
        if (!last.problem && storeGone(last.stores, found.store)) return `the preview's store, listed after the preview of B, was gone from the content account's D1 list ${Math.round((Date.now() - deletedAt) / 1000)} s after the deletion`;
        if (Date.now() - deletedAt >= STORE_GONE_WAIT_MS) break;
        await run.pause(STORE_POLL_MS);
      }
      throw new Error(last.problem ? `the last read failed: ${last.problem}` : `the preview's store was still listed ${Math.round((Date.now() - deletedAt) / 1000)} s after the deletion`);
    });
}

// ---- M8-P11: the custom preview hostname, a p11 run's alone ----

/** The p11 room's preview hostname request, or null. */
const requestOf = async () => (await owner.must("GET", customPath())).request;
/** Whether `host` answers a navigation with no session with the gate's 303 to /preview-access for it. Never throws. */
async function gateAt(host) {
  try {
    const nav = await hostAsk(url(host, "/"), { headers: NAV });
    return { gated: nav.status === 303 && accessRedirect(header(nav, "location"), host, "/").problem === null, status: nav.status, line: gateLine({ answer: nav }) };
  } catch (error) {
    if (error instanceof Halt) throw error;
    return { gated: false, error: cause(error), line: gateLine({ error: cause(error) }) };
  }
}
/**
 * `read`, printing `what` and a line for each answer that differs from the one before, with the seconds since the wait
 * began: so a wait that runs out shows every state it passed, and where it stuck.
 */
function stated(what, read, line) {
  const begun = Date.now();
  let last = null;
  return async () => {
    const value = await read();
    const now = line(value);
    if (now !== last) say(`     ${what}, ${Math.round((Date.now() - begun) / 1000)} s in: ${now}`);
    last = now;
    return value;
  };
}
/**
 * One look at `host`, with `jar`'s session, once it is disconnected: `gone`, `serving` or `unknown` (takedownLook). A
 * request that fails in transport is `gone` only when the name itself answers NXDOMAIN; otherwise it is looked at again.
 */
async function takedownLookAt(host, jar) {
  try {
    const answer = await hostAsk(url(host, "/"), { headers: { ...NAV, cookie: jarCookie(jar) } });
    return { state: takedownLook({ answer }, TAGS), status: answer.status };
  } catch (error) {
    if (error instanceof Halt) throw error;
    const nxdomain = await resolver.resolve(host).then(() => false, (e) => e?.code === "ENOTFOUND");
    return { state: takedownLook({ error, nxdomain }, TAGS), error: nxdomain ? "NXDOMAIN" : cause(error) };
  }
}

/**
 * A p11 run (the workflow's second job): its own room, one merge of B and a preview of it, then M8-P11. The custom
 * preview hostname's CNAME and a placeholder challenge go up before the ask, so the room's first look at the challenge's
 * name never caches it missing (a resolver keeps a miss for the zone's negative TTL, far past the wait; M6's run
 * 45796822191 saw that); the placeholder is no room's value, so it proves nothing. Then the room's own challenge, the
 * claim, Cloudflare active, the flow on that host from this machine, and the disconnect: the request ends, the host
 * stops serving while its DNS is still in place, the default preview host still gates, and then the DNS records go.
 */
async function p11Main() {
  await ownerAndRoom();
  custom.room = room;
  await peopleAndRepository("m8-p11");
  taskB = await run.newTask({ owner, coder, reviewer: admin }, "build-b", room);
  await run.changeAndMerge({ owner, coder, merger: admin }, taskB, appFiles(TAG_B));

  say(`\n## a preview of build B, then ${CUSTOM}`);
  await check("M8-P11", async () => {
    // The preview, as M8-P03 makes it. Release needs a public room, and a public room person review (decision 159).
    await owner.must("PUT", `/v1/workspaces/${room}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room) });
    const madePublic = await publisher.publish(owner, room);
    ok(madePublic.ok, `making the room public: HTTP ${madePublic.status} ${madePublic.code ?? ""}`);
    r1.releaseOn = true;
    await owner.must("PUT", `/v1/workspaces/${room}/release-config`, { enabled: true, expected_version: 0 });
    const askedPreview = await owner.must("POST", `/v1/workspaces/${room}/tasks/${taskB.id}/preview`, { commit_sha: taskB.mergeSha });
    r1.previewMade = true;
    const settled = await within(options.releaseWait, `preview release ${askedPreview.id} settling`, () => previewOf(), (p) => PREVIEW_SETTLED.includes((p?.serving?.id === askedPreview.id ? p.serving : p?.replacement)?.state));
    const problem = previewProblem(settled.value, { releaseId: askedPreview.id, commit: taskB.mergeSha, replacement: null });
    ok(!problem, `the preview of B: ${problem}`);
    previewB = settled.value.serving;
    const at = defaultHostProblem(settled.value.default_host);
    ok(!at.problem, `the preview host: ${at.problem}`);
    previewHost = settled.value.default_host;
    secret(at.label);
    eq(settled.value.custom_host, null, "the preview's custom host before the ask");
    say(`     preview release ${previewB.id} served after ${settled.seconds} s`);

    // The CNAME and the placeholder, then the ask, then the room's own challenge.
    await dns.cname();
    await dns.txt(randomBytes(32).toString("hex"));
    await run.pause(P11_PLACEHOLDER_PAUSE_MS);
    custom.asked = true;
    const askedName = await owner.dash("PUT", customPath(), { hostname: CUSTOM });
    if (askedName.status === 404 && askedName.code === "not_found") throw new NotOn("the room's preview hostname answers as a missing route: the API on staging doesn't have PR 650 (M8 step 10)");
    if (askedName.status === 409 && askedName.code === "hostname_unavailable") throw new NotOn("the name was refused hostname_unavailable: the deployment can't classify names (no content domain, or no Public Suffix List)");
    ok(askedName.ok, `asking for ${CUSTOM}: HTTP ${askedName.status} ${askedName.code ?? ""}`);
    const request = askedName.body?.request;
    eq(requestProblem(request, { hostname: CUSTOM, state: "pending", setup: "proof_pending" }), null, `the request for ${CUSTOM}`);
    say(`     asked for ${CUSTOM}: ${requestLine(request)}`);
    await dns.txt(request.challenge_value);
    const claimS = Math.max(options.claimWait, P11_CLAIM_SETTLE_MS / 1000);
    const claim = await within(claimS, `the claim of ${CUSTOM}`, stated("the request", requestOf, requestLine), (r) => r?.state !== "pending", 5000);
    // Another room's claim holds the name: a clash the run's listings couldn't see. It takes nothing further.
    if (claim.value?.state === "refused" && claim.value?.end_reason === "hostname_claimed") throw new Error(`${CUSTOM} is held by another room's claim (hostname_claimed): a clash, so the run takes it no further`);
    eq(requestProblem(claim.value, { hostname: CUSTOM, state: "claimed" }), null, `the request${claim.value?.end_reason ? ` (${claim.value.end_reason})` : ""}`);
    const active = await within(options.activeWait, "Cloudflare reading the custom hostname active", stated("the request", requestOf, requestLine), (r) => r?.setup_status !== "provider_pending", 5000);
    eq(requestProblem(active.value, { hostname: CUSTOM, state: "claimed", setup: "active" }), null, "the request once Cloudflare answered");
    say(`     claimed ${claim.seconds} s after the challenge was published; active ${active.seconds} s later`);
    const shown = (await previewOf()).custom_host;
    eq([shown?.hostname ?? null, shown?.setup_status ?? null], [CUSTOM, "active"], "the preview's custom host, as a viewer reads it");
    const serving = await within(options.serveWait, `${CUSTOM} serving the preview's gate`, stated(CUSTOM, () => gateAt(CUSTOM), (g) => g.line), (g) => g.gated, 5000);
    say(`     the gate on ${CUSTOM} ${serving.seconds} s after active`);

    // The flow on the custom host, from this machine.
    const problems = [];
    const anon = await anonymousState(CUSTOM);
    problems.push(...previewHeaderProblems(anon.nav.headers, CUSTOM, { cookies: true, custom: true }).map((p) => `the 303: ${p}`));
    const stateProblem = previewCookieProblem(anon.state, STATE_COOKIE_MAX_AGE_S);
    if (stateProblem) problems.push(`the state cookie: ${stateProblem}`);
    if (fromApp(anon.nav.body, TAGS)) problems.push("the 303 carries the app's content");
    const fetched = await hostAsk(url(CUSTOM, "/api/whoami"), { headers: FETCH });
    if (fetched.status !== 401 || fetched.body !== "preview_access_required\n") problems.push(`a fetch-style request with no session answered ${fetched.status}, not 401 preview_access_required`);
    const got = await grant(member, CUSTOM);
    const exchanged = await exchangeAt(CUSTOM, got.parts, got.stateValue);
    ok(exchanged.status === 200, `the member's exchange on ${CUSTOM} answered ${exchanged.status} ${exchanged.body.trim().slice(0, 40)}`);
    const session = cookieFrom(exchanged.setCookies, SESSION_COOKIE);
    ok(session?.value, "the exchange set no session cookie");
    secret(session.value);
    const refreshed = cookieFrom(exchanged.setCookies, STATE_COOKIE);
    if (refreshed?.value) secret(refreshed.value);
    const sessionProblem = previewCookieProblem(session, SESSION_COOKIE_MAX_AGE_S);
    if (sessionProblem) problems.push(`the session cookie: ${sessionProblem}`);
    problems.push(...previewHeaderProblems(exchanged.headers, CUSTOM, { cookies: true, custom: true }).map((p) => `the exchange: ${p}`));
    const jar = { state: refreshed?.value ?? got.stateValue, session: session.value };
    const index = await hostAsk(url(CUSTOM, "/"), { headers: { ...NAV, cookie: jarCookie(jar) } });
    if (index.status !== 200 || index.body !== pageOf(TAG_B)) problems.push(`B's page on ${CUSTOM} answered ${index.status}, not B's page`);
    problems.push(...previewHeaderProblems(index.headers, CUSTOM, { custom: true }).map((p) => `the page: ${p}`));
    const read = await hostAsk(url(CUSTOM, "/api/whoami"), { headers: { ...FETCH, cookie: jarCookie(jar) } });
    if (read.status !== 200 || moduleAnswer(read.body, TAG_B)?.path !== "/api/whoami") problems.push(`the member's read answered ${read.status}, not B's module`);
    // The custom host's session is for that host alone, by its aud: the default preview host refuses it.
    const elsewhere = await previewRead("/api/whoami", jar);
    if (elsewhere.status !== 401 || fromApp(elsewhere.body, TAGS)) problems.push(`the custom host's session at the default preview host answered ${elsewhere.status}, not 401`);
    const outside = await askAccess(outsider, { host: CUSTOM, st: anon.st, r: "/" });
    if (outside.status !== 404 || outside.code !== "preview_access_refused") problems.push(`the outsider's ask for ${CUSTOM} answered ${outside.status} ${outside.code ?? ""}, not 404 preview_access_refused`);
    ok(problems.length === 0, problems.join("; "));

    // The disconnect: the request ends, and the host stops serving while its DNS is still in place.
    const removed = await owner.dash("DELETE", customPath(), {});
    ok(removed.ok, `disconnecting ${CUSTOM}: HTTP ${removed.status} ${removed.code ?? ""}`);
    const ended = removed.body?.request?.state ?? null;
    ok(ended === null || ["ending", "ended"].includes(ended), `the disconnect answered ${ended}, not ending`);
    // A definite answer, twice in a row: the content Worker's own not found, or NXDOMAIN. A blip is looked at again.
    const gone = goneInARow(TAKEDOWN_CONFIRMATIONS);
    const down = await within(options.takedownWait, `${CUSTOM} answering not found ${TAKEDOWN_CONFIRMATIONS} times in a row`, () => takedownLookAt(CUSTOM, jar), (look) => gone(look.state), 5000);
    const still = await gateAt(previewHost);
    ok(still.gated, `the default preview host no longer gates after the disconnect (${still.status ?? still.error})`);
    const dnsGone = await dns.removeAll();
    ok(!dnsGone.left.length && !dnsGone.unread.length && !dnsGone.held.length, `the run's DNS records: still listed ${dnsGone.left.join(", ") || "none"}; unread ${dnsGone.unread.join(", ") || "none"}; not deleted ${dnsGone.held.join(", ") || "none"}`);
    return `claimed ${claim.seconds} s after its challenge, active ${active.seconds} s later; on ${CUSTOM} anonymous 303 to /preview-access with a __Host- state cookie and a fetch 401, the member exchanged in and read B's page and module with the custom host's headers (HSTS without includeSubDomains), that session refused on the default preview host, the outsider refused 404; disconnected (${ended ?? "no request"}), it answered ${down.value.status ?? down.value.error} ${TAKEDOWN_CONFIRMATIONS} times in a row within ${down.seconds} s, the default preview host still gates, and its ${dns.asked.length} DNS records are deleted`;
  });
}

/**
 * A second disposable room with its own repository, merged task and preview, for M8-P07H: a preview host other than
 * the first room's, which has an exchange of its own. Its preview is its room's one upload this hour. Answers its host.
 */
async function otherRoomPreview() {
  const other = await owner.createRoom(`${RUN} other`);
  const r2 = { id: other, previewMade: false, releaseOn: false };
  rooms.push(r2);
  run.leftBehind.push(`room ${other}`);
  say(`     second room ${other}`);
  await run.addPerson(owner, team, admin, "admin", other);
  await owner.addAgent(other, coder);
  await run.setUpRepository(owner, other, "m8-other");
  await run.give(owner, coder, "push", other);
  await run.give(owner, admin, "merge", other);
  const task = await run.newTask({ owner, coder, reviewer: admin }, "other-room", other);
  await run.changeAndMerge({ owner, coder, merger: admin }, task, appFiles(TAG_O));
  await owner.must("PUT", `/v1/workspaces/${other}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(other) });
  const madePublic = await publisher.publish(owner, other);
  ok(madePublic.ok, `making the second room public: HTTP ${madePublic.status} ${madePublic.code ?? ""}`);
  r2.releaseOn = true;
  await owner.must("PUT", `/v1/workspaces/${other}/release-config`, { enabled: true, expected_version: 0 });
  const asked = await owner.must("POST", `/v1/workspaces/${other}/tasks/${task.id}/preview`, { commit_sha: task.mergeSha });
  r2.previewMade = true;
  const { value } = await within(options.releaseWait, `the second room's preview ${asked.id} settling`, () => previewOf(other), (p) => PREVIEW_SETTLED.includes((p?.serving?.id === asked.id ? p.serving : p?.replacement)?.state));
  const problem = previewProblem(value, { releaseId: asked.id, commit: task.mergeSha, replacement: null });
  ok(!problem, `the second room's preview: ${problem}`);
  const at = defaultHostProblem(value.default_host);
  ok(!at.problem, `the second room's preview host: ${at.problem}`);
  secret(at.label);
  ok(value.default_host !== previewHost && value.default_host !== prodHost, "the second room's preview host is the first room's");
  return value.default_host;
}

// ---- clean-up ----

/** e2e repositories still in podsterdev, read from GitHub's public list without a token. */
async function leftoverRepositories() {
  const names = [];
  for (let page = 1; page <= 5; page++) {
    const listed = await run.github(`/orgs/${STAGING_ORG}/repos?per_page=100&page=${page}&type=public`).catch(() => null);
    if (listed?.status !== 200 || !Array.isArray(listed.body)) return { problem: `GitHub's list answered ${listed?.status ?? "nothing"}` };
    names.push(...listed.body.filter((r) => typeof r?.name === "string" && r.name.startsWith("e2e-") && !r.archived).map((r) => r.name));
    if (listed.body.length < 100) break;
  }
  return { names };
}

/**
 * Run through `run.asCleanUp`: its requests, and only those, go out after a signal or the deadline. A check still
 * running then, its call having settled late, is refused at each request it makes.
 */
async function cleanUp() {
  clearTimeout(deadline);
  clearTimeout(sessionsEnd);
  // A p11 run's custom preview hostname first, its request and then its DNS records, before anything else can run out.
  const said = P11 && owner ? await cleanUpCustomPreview(custom, { readRequest: () => owner.dash("GET", customPath()), removeRequest: () => owner.dash("DELETE", customPath(), {}), dns }) : [];
  said.push(...(owner
    ? await cleanUpRooms(rooms, {
        readPreview: (id) => owner.dash("GET", `/v1/workspaces/${id}/preview`),
        deletePreview: (id) => deletePreview(id),
        readConfig: (id) => owner.dash("GET", `/v1/workspaces/${id}/release-config`),
        putConfig: (id, body) => owner.dash("PUT", `/v1/workspaces/${id}/release-config`, body),
      })
    : []));
  const { left } = await publisher.stop();
  if (left) said.push(`${left} room(s) could NOT be made private again: ${[...publisher.published.keys()].join(", ")}`);
  said.push(...(await run.cleanUpShared()));
  return said;
}

const started = Date.now();
try {
  await run.preflight();
} catch (error) {
  console.error(run.out(`\nRefused: the signed-out preflight failed: ${cause(error)}.\nNo sign-up was taken.`));
  run.removeWork();
  process.exit(EXIT.refused);
}
{
  let refusal = null;
  let names = [];
  try {
    for (let cursor = 0, pages = 0; pages < 20; pages++) {
      const res = await run.target.http(`/api/auth/capability/list?limit=100&cursor=${cursor}`, { headers: { accept: "application/json" } });
      ok(res.status === 200, `capabilities discovery answered ${res.status}`);
      const page = JSON.parse(await res.text());
      ok(Array.isArray(page?.capabilities), "capabilities discovery answered without a list");
      names.push(...page.capabilities.map((c) => c?.name).filter((name) => typeof name === "string"));
      if (!page.has_more || page.capabilities.length === 0) break;
      cursor += page.capabilities.length;
    }
    if (!names.includes("deploy_release")) refusal = "staging's capabilities discovery doesn't list deploy_release, so the API doesn't say RELEASES is exactly true";
  } catch (error) {
    refusal = `whether release is on couldn't be read: ${cause(error)}`;
  }
  let unknown = null;
  if (!refusal) {
    try {
      unknown = contentNotFoundProblem(await hostAsk(`https://${unknownLabel(randomBytes(26))}.${CONTENT_DOMAIN}/`));
      if (unknown) refusal = `an unknown host on ${CONTENT_DOMAIN} wasn't the content Worker's not found: ${unknown}`;
    } catch (error) {
      refusal = `the content domain couldn't be reached: ${cause(error)}`;
    }
  }
  if (refusal) {
    console.error(run.out(`\nRefused: ${refusal}. Release isn't on with a provider on staging.\nNo sign-up was taken.`));
    run.removeWork();
    process.exit(EXIT.notOn);
  }
  const listed = previewCapabilities(names);
  results.add("M8-P01", listed.length ? "fail" : "pass", listed.length ? `capabilities discovery lists ${listed.join(", ")}` : `${names.length} capabilities, none reaching a preview; an unknown host is the content Worker's not found`);
}
// A p11 run's DNS, before any sign-up: the token is active, and neither the run's name nor its challenge's holds a
// record, since a claim on the name, the owner's or another room's, needs its challenge at exactly that name.
if (P11) {
  let refusal = null;
  try {
    if (!(await dns.verify())) refusal = "the DNS token isn't active";
    else refusal = p11ClashProblem(CUSTOM, await dns.list(CUSTOM), await dns.list(challengeName(CUSTOM)));
  } catch (error) {
    refusal = `the DNS token couldn't be checked: ${cause(error)}`;
  }
  if (refusal) {
    console.error(run.out(`\nRefused: ${refusal}.\nNo sign-up was taken, and nothing was written.`));
    run.removeWork();
    process.exit(EXIT.refused);
  }
  say(`     the DNS token is active and lists ${TEST_DOMAIN}'s zone; neither ${CUSTOM} nor its challenge's name holds a record`);
}
let notOn = null;
let halted = false;
let cleanupLines = [];
try {
  // Raced with the stop: if something main awaits never settles, clean-up still goes ahead UNWIND_MS after a stop.
  await untilStopped(P11 ? p11Main() : main(), { signal: stopped.signal, graceMs: UNWIND_MS });
} catch (error) {
  if (error instanceof NotOn) notOn = cause(error);
  halted = error instanceof Halt || run.stopping;
  say(`\nThe run stopped: ${cause(error)}`);
} finally {
  const notRun = run.stopping || halted ? `not run: the run was ${run.why}` : "not run: the run stopped before it";
  for (const entry of plan) {
    if (results.has(entry.id)) continue;
    if (entry.notShown) results.add(entry.id, "notShown", entry.notShown);
    else if (entry.elsewhere) results.add(entry.id, "elsewhere", entry.elsewhere);
    else if (entry.needs && storeList.needs) results.add(entry.id, "skipped", storeList.needs);
    else results.add(entry.id, "fail", notRun);
  }
  cleanupLines = await run.asCleanUp(cleanUp);
}
say("\n## clean-up");
for (const line of cleanupLines) say(`  - ${line}`);
for (const { full } of run.repos.values()) say(`  - the repository ${full} stays on GitHub: the owner archives or deletes it`);
{
  const leftover = await run.asCleanUp(leftoverRepositories).catch(() => ({ problem: "GitHub's list couldn't be read" }));
  if (leftover.problem) say(`  - the e2e repositories left in ${STAGING_ORG} couldn't be listed: ${leftover.problem}`);
  else say(`  - e2e repositories in ${STAGING_ORG}, not archived: ${leftover.names.length}${leftover.names.length ? ` (${leftover.names.join(", ")})` : ""}`);
}
if (notOn) {
  say(`\nRelease or previews aren't on with a provider on staging: ${notOn}. Sign-ups taken: ${run.signUpsAsked}.`);
  say(`Left behind on staging: ${run.leftBehind.join("; ") || "nothing"}. Every test session was signed out.`);
  say(slowestLine(run.requests));
  process.exit(EXIT.notOn);
}
const outcome = runOutcome(results, plan);
say(`\nThe ${options.mode} run: ${results.summary()}, in ${Math.round((Date.now() - started) / 1000)} s. Sign-ups asked for: ${run.signUpsAsked}.`);
if (run.signUpUnknown) say("A sign-up's answer was lost in transport: whether staging took it is unknown, and it wasn't asked again.");
if (outcome.unshown.length) say(`Not shown, so the run doesn't count as passed: ${outcome.unshown.join(", ")}.`);
if (options.mode === "quick") say(`A quick run judges ${plan.filter((e) => !e.notShown).length} of the ${plan.length} checks; the rest are NOT SHOWN, "${FULL_ONLY}". Only a full run and a p11 run, both passed, count for M8's gate.`);
if (P11) say(`A p11 run judges ${plan.map((e) => e.id).join(" and ")} alone. M8's gate counts it only beside a full run that passed: the workflow's first job.`);
if (outcome.elsewhere.length) say(`Judged by the workflow's second job (--mode p11), never by this run, and needed passed there for M8's gate: ${outcome.elsewhere.join(", ")}. This run's exit code says nothing of it.`);
if (outcome.skipped.length) say(`Skipped, for want of the secrets they need: ${outcome.skipped.join(", ")}. The exit code doesn't count them.`);
if (outcome.notShown.length) say(`NOT SHOWN${FULL ? " by design" : `, by design or ${FULL_ONLY}`}, and named in the plan with why: ${outcome.notShown.join(", ")}.`);
say(`Left behind on staging: ${run.leftBehind.join("; ") || "nothing"}. Every test session was signed out.`);
say(slowestLine(run.requests));
process.exit(outcome.code);
