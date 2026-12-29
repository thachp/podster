// A short staging recheck of Ship's release step after PR 1402 (docs/app-env-staging-report.md, run 3's not-run step):
// previews on, no preview serving, a static release already live with the approved work. Ship should say "Nothing new
// to release. Customers have everything approved so far."; once the variables change, it should say a static site gets
// none, so there's nothing new to release, and offer no variables-only release (a static live release is given none).
// The variables-only release worded for previews being on needs a live release with code, so it isn't run.
//
//   cd e2e && TMPDIR=<a scratch folder> PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node app-env-ship-recheck.mjs
//
// People: 2 takes of staging's test sign-up (the owner; the admin, who holds the deploy and merge grants). One coding
// agent under the owner. One upload. One public podsterdev repository, left behind and named for the owner to delete.
// The browser is Playwright's Chromium with child-env.mjs's environment. Output: IDs, statuses, codes, variable names,
// counts and booleans; values stay in memory and are checked absent from the output.
//
// Clean-up: release switched off in the room, the room made private, grants taken back, the room deleted, the agent
// disconnected, both people signed out.

const USAGE = `usage: TMPDIR=<scratch> PODSTER_E2E_SIGNUP_SECRET=... node app-env-ship-recheck.mjs

Rechecks, on staging, Ship's release step with previews on, no preview serving and a static release live: "nothing new"
before the variables change, the static notice and no variables-only release after. Uses 2 test sign-ups, one agent,
one room made public, one podsterdev repository and 1 upload. Output: IDs, statuses, codes, variable names, counts and
booleans; never a value.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`app-env-ship-recheck.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
  process.exit(2);
}
const signupSecret = (process.env.PODSTER_E2E_SIGNUP_SECRET ?? "").trim();
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!signupSecret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}

// Everything written, so the end can check no credential or value reached it.
const written = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return write(chunk, ...rest);
  };
}

const { McpAgent, Person, key, sleep } = await import("./lib.mjs");
const { childEnv } = await import("./child-env.mjs");
const { RoomPublisher } = await import("./room-publisher.mjs");
const { releaseRun, cause } = await import("./m6-release-run.mjs");
const { SITE, DEPLOY_GRANT, SETTLED } = await import("./m6-release-staging-lib.mjs");

const APP = "https://app-staging.podster.dev";
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qaenv3 ${stamp}`;
const run = releaseRun({ signupSecret, options: { setupWait: 300, mergeWait: 300, releaseWait: 420, takedownWait: 180 }, runName: RUN, workPrefix: "podster-app-env-ship-" });
const { target: T, say, secret } = run;
const publisher = new RoomPublisher({ putTimeoutMs: 30_000, stopWaitMs: 60_000, sleep });

// ---- results ----
const results = [];
const rec = (id, name, pass, detail = "") => {
  const state = pass === null ? "not_run" : pass ? "pass" : "fail";
  results.push({ id, name, state, detail });
  say(`${state === "not_run" ? "NOT RUN" : state === "pass" ? "PASS" : "FAIL"} ${id} ${name} :: ${detail}`);
  return pass;
};
class Stop extends Error {}
const step = async (id, name, fn) => {
  try {
    await fn();
  } catch (error) {
    if (error instanceof Stop) throw error;
    rec(id, name, false, `error: ${cause(error).slice(0, 300)}`);
  }
};
async function until(seconds, read, done, stepMs = 3000) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(stepMs);
  }
}

// ---- people ----
const people = [];
/** Every session cookie, kept apart from the run's list, which clean-up empties. */
const cookies = [];
const values = [];
const testValue = (n) => {
  const v = `qa-value-${n}-${Math.random().toString(36).slice(2, 12)}`;
  values.push(v);
  return v;
};
/** A new test person. Never retried: a 429 stops the run and says when the window resets, from Retry-After. */
async function newPerson(label) {
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${signupSecret}` }, retry: false });
  if (res.status === 429) {
    const after = res.headers.get("retry-after");
    await res.body?.cancel().catch(() => {});
    const resets = after && /^\d{1,6}$/.test(after) ? new Date(Date.now() + Number(after) * 1000).toISOString() : "unknown";
    throw new Stop(`test sign-up for ${label} answered 429: the window resets in ${after ?? "?"} s, at ${resets}; nothing more was signed up`);
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    throw new Stop(`test sign-up for ${label} answered ${res.status}`);
  }
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  for (const v of [cookie, ...cookie.split("; ").map((part) => part.slice(part.indexOf("=") + 1)).filter((v) => v.length >= 16)]) secret(v);
  run.sessions.push(cookie);
  cookies.push(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

// ---- the run's state ----
let owner, admin, coder, team, room, roomName, task;
const W = () => `/v1/workspaces/${room}`;
const ENV = () => `${W()}/app-env`;
const envRead = (who = owner) => who.dash("GET", ENV());
const setVar = async (name, value, { preview } = {}) => owner.dash("PUT", `${ENV()}/${encodeURIComponent(name)}`, { kind: "plain", value, ...(preview ? { preview } : {}), expected_version: (await owner.must("GET", ENV())).version });
const approvals = async () => (await owner.must("GET", `${W()}/release-approvals`)).releases ?? [];
const approvalOf = async (id) => (await approvals()).find((r) => r.id === id) ?? null;
const releases = async () => (await owner.must("GET", `${W()}/releases`)).releases ?? [];
const releaseOf = async (id) => (await releases()).find((r) => r.id === id) ?? null;
const askRelease = () => admin.dash("POST", `${W()}/releases`, { task_id: task.id, commit_sha: task.mergeSha }, { idempotencyKey: key() });
/** Waits for release `id` to settle, by the room's list. Answers its record. */
const settledRelease = (id, seconds = 420) => until(seconds, () => releaseOf(id), (r) => SETTLED.includes(r?.state), 5000);
const sameNames = (a, b) => JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());
let releaseOn = false;

// ---- the web app ----
const DESKTOP = { viewport: { width: 1440, height: 900 }, colorScheme: "light" };
let browser = null;
async function withPage(who, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const context = await browser.newContext({ ...DESKTOP, reducedMotion: "reduce" });
  try {
    const host = new URL(APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    return await fn(await context.newPage());
  } finally {
    await context.close().catch(() => {});
  }
}
async function hydrated(page) {
  await page.waitForFunction(() => [...document.querySelectorAll("a[href], button, input, textarea, select")].every((element) => Object.keys(element).some((name) => name.startsWith("__reactProps"))), null, { timeout: 60_000 });
}
const CARD = 'section[aria-label="Environment variables"]';
async function openShip(page, section = null) {
  const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/ship${section ? `?section=${section}` : ""}`, { waitUntil: "load", timeout: 60_000 });
  await page.locator("main").first().waitFor({ state: "visible", timeout: 60_000 });
  if (section === "settings") await page.locator(CARD).waitFor({ state: "visible", timeout: 60_000 });
  await hydrated(page);
  return answer?.status();
}
const STATIC_ENV = "The app's variables changed, but a static site gets none, so there's nothing new to release.";

// ======================================================================================================================
let stopped = null;
const NAMES = ["QA_GREETING", "QA_REGION"];
let R1;
try {
  // ---------------- setup ----------------
  await run.preflight();
  owner = await newPerson("qaenv3-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} shop`;
  room = await owner.createRoom(roomName);
  admin = await newPerson("qaenv3-admin");
  {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    secret(token);
    await admin.must("POST", "/org-invitations/accept", { token });
    admin.org = admin.actingOrg = team;
    await run.addPerson(owner, team, admin, "admin", room);
  }
  coder = await run.agentOf(owner, "coder");
  await owner.addAgent(room, coder);
  say(`     owner ${owner.id}; admin ${admin.id}; organization ${team}; room ${room}; coder ${coder.id}`);
  await run.setUpRepository(owner, room, "appenv");
  await run.give(owner, coder, "push", room);
  await run.give(owner, admin, "merge", room);
  task = await run.newTask({ owner, coder, reviewer: admin }, "appenv-site", room);
  await run.changeAndMerge({ owner, coder, merger: admin }, task, SITE);

  // The variables, before anything is released.
  const v1 = testValue(1);
  const v2 = testValue(2);
  const v2preview = testValue("2p");
  {
    const a = await setVar(NAMES[0], v1);
    const b = await setVar(NAMES[1], v2, { preview: { mode: "different", value: v2preview } });
    const read = await envRead();
    rec("setup", "The owner adds two plain variables before any release; the room's repository is ready and the coding agent's static site is merged", a.ok && b.ok && (read.body?.variables ?? []).length === 2 && !!task.mergeSha && read.body?.live === undefined, `puts=${a.status}/${b.status} version=${read.body?.version} variables=${(read.body?.variables ?? []).length} live part=${read.body?.live === undefined ? "absent" : "present"} merged=${!!task.mergeSha}`);
  }

  // Release needs a public room with person review, release switched on in the room, and a deploy grant.
  await owner.must("PUT", `${W()}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room) });
  const published = await publisher.publish(owner, room);
  if (!published.ok) throw new Stop(`making the room public: ${published.status} ${published.code ?? ""}`);
  releaseOn = true;
  const on = await admin.dash("PUT", `${W()}/release-config`, { enabled: true, expected_version: 0 });
  if (!on.ok) throw new Stop(`switching release on in the room: ${on.status} ${on.code ?? ""}`);
  await run.give(owner, admin, DEPLOY_GRANT.action, room);

  // ---------------- one static release, served ----------------
  {
    const asked = await askRelease();
    if (!asked.ok) throw new Stop(`asking for the release: ${asked.status} ${asked.code ?? ""}`);
    R1 = asked.body.id;
    say(`     release: ${R1}`);
    const view = await approvalOf(R1);
    const approved = await owner.dash("POST", `${W()}/releases/${R1}/approve`, { env_version: view?.env_version });
    const served = await settledRelease(R1);
    const app = await owner.dash("GET", `${W()}/app`);
    const preview = await owner.dash("GET", `${W()}/preview`);
    rec("setup", "The release of the merged static site is approved and served; the room records it static and live; previews are on and none is serving", approved.ok && served?.state === "served" && app.body?.live === true && app.body?.kind === "static" && preview.status === 200 && !preview.body?.preview?.serving, `approve=${approved.status} ${approved.code ?? ""} state=${served?.state} ${served?.failure_code ?? ""} live=${app.body?.live} kind=${app.body?.kind} preview read=${preview.status} preview=${preview.body?.preview ? "present" : "none"} serving=${preview.body?.preview?.serving ? "yes" : "no"}`);
    if (served?.state !== "served") throw new Stop("the release wasn't served, so Ship's step can't be shown");
  }

  // ---------------- Ship's release step ----------------
  const NOTHING_NEW = "Nothing new to release. Customers have everything approved so far.";
  const MAKE_PREVIEW = "Make a preview of the approved work first.";
  const ENV_ONLY = "This release carries only changes to the app's variables. The code customers have stays the same.";
  const PREVIEWS_ON = "Customers already have everything approved so far, so there's no new code to try in a preview.";
  /** What Ship › Releases says, for the owner: each of the step's possible words, shown or not. */
  const shipSays = () =>
    withPage(owner, async (page) => {
      const status = await openShip(page);
      await page.getByText(/Nothing new to release|a static site gets none, so there's nothing new|Make a preview of the approved work first|carries only changes to the app's variables/).first().waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
      const shown = async (text) => page.getByText(text, { exact: false }).first().isVisible();
      return { status, nothingNew: await shown(NOTHING_NEW), staticEnv: await shown(STATIC_ENV), makePreview: await shown(MAKE_PREVIEW), envOnly: await shown(ENV_ONLY), previewsOn: await shown(PREVIEWS_ON), diff: await page.locator('ul[aria-label="Variable changes"]').count() };
    });
  const line = (s) => `page=${s.status} nothing new=${s.nothingNew} static notice=${s.staticEnv} make a preview=${s.makePreview} variables-only release=${s.envOnly} previews-on wording=${s.previewsOn} variable-change lists=${s.diff}`;
  await step("ship", "nothing changed since the release", async () => {
    const env = await envRead();
    const s = await shipSays();
    rec("ship", "Web (owner, Ship › Releases), variables unchanged since the static release: says nothing new to release, customers have everything approved; no request for a preview and no variables-only release", s.status === 200 && s.nothingNew && !s.staticEnv && !s.makePreview && !s.envOnly && s.diff === 0, `${line(s)} set version=${env.body?.version} live version=${env.body?.live?.env_version}`);
  });
  await step("ship", "the variables changed since the release", async () => {
    const changed = await setVar(NAMES[0], testValue("changed"));
    const env = await envRead();
    const live = env.body?.live;
    rec("ship", "API: after a change, getAppEnv's live part says static, at an older version than the set, with no change named", changed.ok && live?.static === true && env.body?.version > live?.env_version && ["added", "changed", "removed"].every((k) => (live?.changes?.[k] ?? []).length === 0), `put=${changed.status} static=${live?.static} set version=${env.body?.version} live version=${live?.env_version} changes=${JSON.stringify(live?.changes ?? null)}`);
    const s = await shipSays();
    rec("ship", "Web (owner, Ship › Releases), variables changed while a static release is live: the static notice, and no variables-only release (a static site gets none), no request for a preview", s.status === 200 && s.staticEnv && !s.nothingNew && !s.makePreview && !s.envOnly && !s.previewsOn && s.diff === 0, line(s));
  });
  rec("ship", "The variables-only release worded for previews being on", null, "offered only while a release with code is live (envPending is null for a static live release); this run releases a static site");

} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    say(`STOP ${e.message}`);
  } else {
    say(`ERROR ${cause(e).slice(0, 300)}`);
    rec("run", "harness", false, cause(e).slice(0, 200));
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  // ---------------- clean-up ----------------
  let cleanupFailed = 0;
  if (owner && room && releaseOn) {
    try {
      const config = await owner.must("GET", `${W()}/release-config`);
      const off = config.enabled ? await owner.dash("PUT", `${W()}/release-config`, { enabled: false, expected_version: config.version }) : { ok: true, status: "already off" };
      say(`cleanup: release switched off in the room: ${off.status} ${off.code ?? ""}`);
      if (!off.ok) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: switching release off failed: ${cause(e).slice(0, 200)}`);
    }
  }
  const { left } = await publisher.stop();
  say(`cleanup: ${left ? `${left} room(s) could NOT be made private again` : "no room left public"}`);
  if (left) cleanupFailed += 1;
  for (const id of [...run.grants.keys()]) {
    await run.takeBack(id).catch(() => null);
    if (run.grants.has(id)) {
      cleanupFailed += 1;
      say(`cleanup: grant ${id} could NOT be taken back`);
    }
  }
  if (owner && room) {
    try {
      const d = await owner.dash("POST", `${W()}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: roomName });
      const after = await owner.dash("GET", W());
      say(`cleanup: room ${room} delete ${d.status} ${d.code ?? ""}, then read ${after.status}`);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: room ${room} delete failed: ${cause(e).slice(0, 200)}`);
    }
  }
  const said = await run.cleanUpShared();
  for (const line of said) {
    say(`cleanup: ${line}`);
    if (/could NOT/.test(line)) cleanupFailed += 1;
  }
  for (const [, repo] of run.repos) say(`cleanup: left behind for the owner to delete on GitHub: the repository ${repo.full}`);
  rec("cleanup", "Release off, room private, grants taken back, room deleted, agent disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const valuesLeaked = values.filter((v) => output.includes(v)).length;
  const credentialLeaked = [signupSecret, ...cookies].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session or test value in this run's output", valuesLeaked === 0 && credentialLeaked === 0, `values found=${valuesLeaked} credentials found=${credentialLeaked}`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
