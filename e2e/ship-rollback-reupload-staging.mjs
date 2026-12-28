// Staging check of going back to an earlier release in Ship, in a real browser, for the two ways the release job does it
// (issue 835; the architect's ruling of 2026-12-28 and PR 1392's approval wording): the kept copy, and an upload again.
// docs/835-r6-staging-report.md's 2026-12-28 runs only went back to the kept copy (`services_switch` true), from History.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node ship-rollback-reupload-staging.mjs
//
// A room keeps only one previous script (`release_config.kept_previous`), so going back to a release that isn't the kept one
// is an upload, and its approval is worded so (`services_switch` false).
//
// People: two takes of staging's test sign-up, an owner and a room admin with merge and deploy grants; one coder (an MCP
// agent). One public podsterdev repository, LEFT for the owner to delete. The room is public, with person review on, release
// on and a separate Release branch, so no release needs a preview.
//
// - releases: r1, r2 and r3, each a merge promoted to the Release branch, asked by the admin and approved by the owner
//   (API). Uploads are capped at 2 per room per hour, so r3 waits for a slot: the run takes about 70 minutes.
// - banner: with r3 live, the admin uses the live banner's "Something wrong? Go back…", which offers r2 (the kept
//   copy). The owner's approval card and dialog say it's going back to release 2 by its kept copy, uploading nothing. It's
//   served with no upload, the marker names r2 again, and r3's page is gone.
// - re-upload: the admin goes back to r1 from History (r1 isn't the kept copy). The owner's dialog says Podster uploads r1's
//   commit again and never mentions the kept copy. It's approved, uploaded and served: the marker names the go-back at r1's
//   commit, and r2's page is gone.
// - cleanup: grants taken back, release switched off, the room deleted, the agent disconnected, the people signed out.
//
// Output: IDs, statuses, codes, counts and booleans only. Every credential is checked absent from it at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node ship-rollback-reupload-staging.mjs

Checks, on staging, in a real browser: going back from the live banner to the kept copy, and going back from History to
an older release that has to be uploaded again, with the owner's approval wording for each (services_switch true and
false). Uses two new test people, one agent, one room and one public podsterdev repository, which is left for the owner
to delete; four uploads, so it waits for the room's hourly upload cap and takes about 70 minutes. Clean-up takes back
grants, switches release off, deletes the room, disconnects the agent and signs the people out. Output: IDs, statuses,
codes, counts and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`ship-rollback-reupload-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
  process.exit(2);
}
const signupSecret = (process.env.PODSTER_E2E_SIGNUP_SECRET ?? "").trim();
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!signupSecret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}

// Everything written, so the end can check no credential reached it.
const written = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return write(chunk, ...rest);
  };
}

const { randomBytes } = await import("node:crypto");
const { Person } = await import("./lib.mjs");
const { childEnv } = await import("./child-env.mjs");
const { releaseRun } = await import("./m6-release-run.mjs");
const { SITE, STAGING_APP, RELEASE_DIRECTORY, markerWaitState } = await import("./m6-release-staging-lib.mjs");
const { RoomPublisher } = await import("./room-publisher.mjs");

const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qarru ${stamp}`;
const run = releaseRun({ signupSecret, options: { setupWait: 300, mergeWait: 300, releaseWait: 4200, takedownWait: 180 }, runName: RUN, workPrefix: "ship-rollback-reupload-" });
const { target: T, say, within } = run;
const publisher = new RoomPublisher({ putTimeoutMs: 30_000, stopWaitMs: 60_000 });
const startedAt = Date.now();

// ---- results ----
const results = [];
/** `pass`: true, false, null (not run) or "missed" (a window not caught, which isn't a failure). */
const rec = (id, name, pass, detail = "") => {
  const state = pass === "missed" ? "missed" : pass === null ? "not_run" : pass ? "pass" : "fail";
  results.push({ id, name, state, detail });
  say(`${{ missed: "NOT CAUGHT", not_run: "NOT RUN", pass: "PASS", fail: "FAIL" }[state]} ${id} ${name} :: ${detail}`);
  return pass === true;
};
class Stop extends Error {}
const step = async (id, name, fn) => {
  try {
    await fn();
  } catch (error) {
    if (error instanceof Stop) throw error;
    rec(id, name, false, `error: ${run.out(String(error?.message ?? error)).slice(0, 400)}`);
  }
};

// ---- people ----
const people = [];
/** A new test person, from staging's test sign-up; a 429 stops the run at once (see ship-835-web-staging.mjs). */
async function newPerson(label) {
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${signupSecret}` }, retry: false });
  if (res.status === 429) {
    const after = res.headers.get("retry-after");
    await res.body?.cancel().catch(() => {});
    const resets = after && /^\d{1,6}$/.test(after) ? new Date(Date.now() + Number(after) * 1000).toISOString() : "unknown";
    throw new Stop(`test sign-up for ${label} answered 429: the sign-up limit's window resets in ${after ?? "?"} s, at ${resets}; nothing more was signed up`);
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    throw new Stop(`test sign-up for ${label} answered ${res.status}. A 404 means it's off on this deployment, or PODSTER_E2E_SIGNUP_SECRET is wrong.`);
  }
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  for (const value of [cookie, ...cookie.split("; ").map((part) => part.slice(part.indexOf("=") + 1)).filter((v) => v.length >= 16)]) run.secret(value);
  run.sessions.push(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

// ---- the run's state ----
let owner, admin, coder, team, room, roomName, repo, releaseBranch;
const W = () => `/v1/workspaces/${room}`;
const tasks = {};
const rel = {};
const short = (sha) => (sha ?? "").slice(0, 7);
const config = () => owner.must("GET", `${W()}/release-config`);
const candidate = () => owner.must("GET", `${W()}/release-candidate`);
const releasesList = async () => (await owner.must("GET", `${W()}/releases`)).releases ?? [];
let uploadsTaken = 0;

// ---- the web app ----
const DESKTOP = { name: "1440x900 light", viewport: { width: 1440, height: 900 }, colorScheme: "light" };
let browser = null;
/** A browser context signed in as `who` only, with their acting organization. Answers `fn(page)`; the context is closed after. */
async function withPage(who, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const { name: _name, ...options } = DESKTOP;
  const context = await browser.newContext({ ...options, reducedMotion: "reduce" });
  try {
    const host = new URL(STAGING_APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(60_000);
    return await fn(page);
  } finally {
    await context.close().catch(() => {});
  }
}
const shipUrl = () => `${STAGING_APP}/w/${encodeURIComponent(room)}/ship`;
/** Every control on the page has React's props: parts hydrate at different times. */
async function hydrated(page) {
  await page.waitForFunction(() => [...document.querySelectorAll("a[href], button, input, textarea, select")].every((element) => Object.keys(element).some((name) => name.startsWith("__reactProps"))), null, { timeout: 60_000 });
}
async function openShip(page) {
  await page.goto(shipUrl(), { waitUntil: "load", timeout: 90_000 });
  await page.getByRole("heading", { name: "Ship", exact: true }).first().waitFor({ state: "visible", timeout: 60_000 });
  await hydrated(page);
}
const fold = (text) => (text || "").replace(/\s+/g, " ");
/** The visible text of the page's main region, spaces folded. */
const mainText = async (page) => fold(await page.locator("main").first().innerText().catch(() => ""));
/** Clicks `button` until `shown` is visible: a click before the page hydrates opens nothing. */
async function clickUntil(button, shown) {
  for (let n = 0; n < 6 && !(await shown.isVisible()); n++) {
    await button.click();
    await shown.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  }
  await shown.waitFor({ state: "visible", timeout: 5_000 });
}
/** Waits until main's text holds `words`, for at most `ms`. Answers whether it did. */
async function textShows(page, words, ms = 30_000) {
  const start = Date.now();
  for (;;) {
    if ((await mainText(page)).includes(words)) return true;
    if (Date.now() - start > ms) return false;
    await page.waitForTimeout(500);
  }
}
const releaseCard = (page) => page.getByRole("region", { name: "Release to customers", exact: true });
const notPublishedPanel = (page) => page.getByRole("status").filter({ hasText: "Not published" });
const isReleasePost = (res) => /\/releases$/.test(new URL(res.url()).pathname) && res.request().method() === "POST";
/** The code and details of a refused answer the browser got, from its JSON body. */
async function refusalOf(answer) {
  const body = await answer.json().catch(() => null);
  return { code: body?.error?.code ?? null, reason: body?.error?.details?.reason ?? null };
}

// ---- tasks, merges, releases ----
/** The coder's change for `task` on a podster/e2e-* branch, pushed, a pull request, submitted and approved by the admin. No merge. */
async function changeAndApprove(task, files) {
  const access = await coder.must("get_repo_access", task.at, false);
  if (!(typeof access?.token === "string" && access.token.length >= 20)) throw new Error("the coder was given no token");
  const token = run.secret(access.token);
  if (!/^[a-z0-9-]+$/.test(task.name)) throw new Error(`a task name must be one branch segment: ${task.name}`);
  const { join, dirname } = await import("node:path");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const dir = join(run.work, task.name);
  const branch = `podster/e2e-${task.name}`;
  await run.mustGit(["clone", "-q", repo.cloneUrl, dir], {}, "git clone");
  await run.mustGit(["checkout", "-q", "-b", branch], { cwd: dir }, "git checkout");
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  await run.mustGit(["add", "--", ...Object.keys(files)], { cwd: dir }, "git add");
  await run.mustGit(["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "commit", "-q", "-m", `e2e: ${task.name}`], { cwd: dir }, "git commit");
  const head = (await run.mustGit(["rev-parse", "HEAD"], { cwd: dir }, "git rev-parse")).stdout.trim();
  await run.mustGit(["push", "-q", "origin", branch], { cwd: dir, credential: token }, "pushing the task's branch");
  const opened = await run.github(`/repos/${repo.full}/pulls`, { token, method: "POST", body: { title: `e2e: ${task.name}`, head: branch, base: repo.defaultBranch } });
  if (!(opened.status === 201 && opened.body?.head?.sha === head)) throw new Error(`opening the pull request: HTTP ${opened.status}`);
  await coder.must("submit_task", { ...task.at, version: task.version, note: "Ready for review.", commit_sha: head, pr_number: opened.body.number });
  await admin.must("POST", `${W()}/tasks/${task.id}/verify`, { submission_no: 1, commit_sha: head });
  Object.assign(task, { head, pr: opened.body.number });
  say(`     ${task.name}: pull request ${task.pr}, head ${head}, approved by the admin`);
  return task;
}
/** Waits for `task`'s asked-for merge to end; it must succeed. */
async function merged(task) {
  const { value: change, seconds } = await within(300, "the merge", async () => (await run.taskRead(owner, task)).change, (c) => ["succeeded", "failed", "outcome_unknown"].includes(c?.merge_state));
  if (change.merge_state !== "succeeded" || !/^[0-9a-f]{40}$/.test(change.merge_sha ?? "")) throw new Stop(`${task.name}'s merge ended ${change.merge_state} ${change.merge_reason ?? ""}`);
  task.mergeSha = change.merge_sha;
  say(`     ${task.name}: merged as ${task.mergeSha} after ${seconds} s`);
  return task;
}
/** The owner promotes the Preview branch's head `sha` (API) and waits for the promotion to merge. Answers its merge commit. */
async function promote(sha, what) {
  await owner.must("POST", `${W()}/release-promotions`, { expected_sha: sha });
  const { value: list, seconds } = await within(300, `the promotion of ${what}`, async () => (await owner.must("GET", `${W()}/release-promotions`)).promotions ?? [], (l) => l.length > 0 && l[0].expected_sha === sha && l[0].state !== "pending");
  const newest = list[0];
  run.mask(newest.id, `the promotion of ${what}`);
  if (newest.state !== "merged") throw new Stop(`the promotion of ${what} ended ${newest.state} ${newest.reason ?? ""}`);
  const c = await candidate();
  rec("setup", `The promotion of ${what} merged, and the candidate became its merge commit, ready`, c.sha === newest.merge_sha && c.state === "ready", `after ${seconds} s; candidate is its merge=${c.sha === newest.merge_sha} state=${c.state}; merge ${newest.merge_sha}`);
  return newest.merge_sha;
}
/** Waits for release `id` to end; answers it. */
const settledRelease = async (id, what) => (await within(4200, what, async () => (await releasesList()).find((r) => r.id === id), (r) => ["served", "live", "failed", "declined"].includes(r?.state))).value;
/**
 * The live marker on `host` naming `releaseId` at `commit`, within the takedown wait. A marker still naming the release
 * before (the edge cache and KV's propagation) is waited out, unlike run.markerNamed, which fails on it at once.
 */
async function markerNow(host, releaseId, commit, what) {
  const { seconds } = await within(240, what, () => run.marker(host), (answer) => markerWaitState(answer, releaseId, commit) === "named");
  return seconds;
}
/** `path` on the app's host: its status, following one redirect on the same host (static assets redirect `.html` paths). */
async function pageStatus(host, path) {
  let answer = await run.hostAsk(`https://${host}${path}`, { quiet: true });
  if ([301, 302, 307, 308].includes(answer.status)) {
    const to = new URL(Object.fromEntries(answer.headers).location ?? "", `https://${host}${path}`);
    if (to.hostname === host) answer = await run.hostAsk(to.toString(), { quiet: true });
  }
  return answer.status;
}
/** Waits until `path` on the host answers `status` (the edge cache can hold the old answer for a while). */
async function pageBecomes(host, path, status, what) {
  try {
    const { seconds } = await within(240, what, () => pageStatus(host, path), (s) => s === status);
    return { ok: true, seconds };
  } catch {
    return { ok: false, last: await pageStatus(host, path).catch(() => null) };
  }
}

// ======================================================================================================================
let stopped = null;
try {
  // ---------------- setup ----------------
  try {
    await run.preflight();
  } catch (error) {
    throw new Stop(`the signed-out preflight failed: ${String(error?.message ?? error).slice(0, 200)}; no sign-up was taken`);
  }
  if (!(await run.deployReleaseListed())) throw new Stop("staging's capabilities discovery doesn't list deploy_release, so release isn't on; no sign-up was taken");
  owner = await newPerson("qarru-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} ship`;
  room = await owner.createRoom(roomName);
  admin = await newPerson("qarru-admin");
  {
    const invited = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await admin.must("POST", "/org-invitations/accept", { token: run.secret(invited.token) });
    admin.org = admin.actingOrg = team;
    await run.addPerson(owner, team, admin, "admin", room);
  }
  coder = await run.agentOf(owner, "coder");
  await owner.addAgent(room, coder);
  say(`     owner ${owner.id}; admin ${admin.id}; coder ${coder.id}; organization ${team}; room ${room}`);
  repo = await run.setUpRepository(owner, room, "rru");
  await run.give(owner, coder, "push", room);
  await run.give(owner, admin, "merge", room);
  await owner.must("PUT", `${W()}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room) });
  {
    const published = await publisher.publish(owner, room);
    if (!published.ok) throw new Error(`making the room public: HTTP ${published.status} ${published.code ?? ""}`);
  }
  {
    const on = await admin.must("PUT", `${W()}/release-config`, { enabled: true, expected_version: 0 });
    rec("setup", "Release is on in the public room", on.enabled === true, `enabled=${on.enabled}`);
  }
  // A deploy grant needs a public room (release_needs_public_room), so it is given last.
  await run.give(owner, admin, "deploy", room);

  // The base merge, then a separate Release branch from it (both through the API; the 2026-12-25 check drove them in the web app).
  tasks.base = await run.newTask({ owner, coder, reviewer: admin }, "base", room);
  await run.changeAndMerge({ owner, coder, merger: admin }, tasks.base, SITE);
  releaseBranch = `release-${randomBytes(2).toString("hex")}`;
  {
    const c = await config();
    await owner.must("PUT", `${W()}/release-config`, { enabled: true, expected_version: c.version, release_branch: releaseBranch });
    const { value: ready, seconds } = await within(300, "the Release branch's setup", config, (x) => x.branches_state !== "setting_up");
    const cand = await candidate();
    rec("setup", "A separate Release branch is set up from the base merge, and the candidate is that merge, ready", ready.release_branch === releaseBranch && ready.branches_state === "ready" && cand.sha === tasks.base.mergeSha && cand.state === "ready", `state=${ready.branches_state} after ${seconds} s; candidate is base=${cand.sha === tasks.base.mergeSha} state=${cand.state}`);
    if (ready.branches_state !== "ready") throw new Stop("the Release branch isn't ready, so nothing further can be checked");
  }


  const site = (name) => ({ [`${RELEASE_DIRECTORY}/${name}.html`]: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${name}</title></head><body><h1>${name}</h1></body></html>\n` });
  // The app's host exists only once a release is served, so it's read after release 1's.
  let host = null;
  /** A merge adding `/name`, promoted, asked by the admin and approved by the owner (API), then served (an upload). */
  async function releaseOf(name, n, before) {
    const task = await run.newTask({ owner, coder, reviewer: admin }, name, room);
    tasks[name] = task;
    await run.changeAndMerge({ owner, coder, merger: admin }, task, site(name));
    const commit = await promote(task.mergeSha, name);
    const asked = await admin.must("POST", `${W()}/releases`, { candidate: "release_branch_head", expected_sha: commit });
    await owner.must("POST", `${W()}/releases/${asked.id}/approve`, {});
    uploadsTaken += 1;
    const approvedAt = Date.now();
    const done = await settledRelease(asked.id, `release ${n} being served`);
    const waited = Math.round((Date.now() - approvedAt) / 1000);
    if (!["served", "live"].includes(done?.state)) {
      rec("releases", `Release ${n} is served`, false, `state=${done?.state} failure=${done?.failure_code ?? null}`);
      throw new Stop(`release ${n} wasn't served, so the go-backs can't be checked`);
    }
    host ??= (await config()).default_host;
    if (!host) throw new Stop("the release configuration names no app host after a served release");
    const s = await markerNow(host, asked.id, commit, `the marker naming release ${n}`);
    const shown = await pageBecomes(host, `/${name}`, 200, `release ${n}'s page`);
    const prev = before ? (await releasesList()).find((r) => r.id === before.id) : null;
    rec("releases", `Release ${n} is asked, approved and served; the marker names it, its page /${name} is served${before ? `, and release ${n - 1} is replaced` : ""}`, shown.ok && (!before || prev?.state === "replaced"), `${asked.id}; served ${waited} s after approval; marker after ${s} s; /${name} 200=${shown.ok}${before ? `; release ${n - 1} ${prev?.state}` : ""}`);
    return { id: asked.id, commit, name, n };
  }
  /**
   * The owner approves the go-back `back` to release `to` from step 3's approval card, checking its card and dialog: by the
   * kept copy (`kept`, services_switch true) or an upload again (false).
   */
  async function approveGoBack(back, to, kept) {
    await withPage(owner, async (page) => {
      await openShip(page);
      const approvals = page.getByRole("list", { name: "Releases waiting for approval" });
      await approvals.waitFor({ state: "visible", timeout: 60_000 });
      const c12 = to.commit.slice(0, 12);
      const cardText = fold(await approvals.innerText());
      rec(kept ? "banner" : "re-upload", `The owner's approval card says it's going back to release ${to.n}`, cardText.includes(`Going back to release ${to.n}`), `card headline=${cardText.includes(`Going back to release ${to.n}`)}`);
      const dialog = page.getByRole("alertdialog");
      await clickUntil(approvals.getByRole("button", { name: `Approve going back to commit ${c12}`, exact: true }), dialog);
      const d = fold(await dialog.innerText());
      const common = { title: d.includes(`Approve going back to release ${to.n}?`), rollback: d.includes(`This is a rollback to release ${to.n}, commit ${c12}.`), stops: d.includes("stops being served"), uploadsExactly: d.includes("Podster uploads exactly commit") };
      if (kept) {
        const keptCopy = d.includes(`Podster serves release ${to.n}'s kept copy again as`);
        const nothing = d.includes("Serving the kept copy uploads nothing new and builds nothing.");
        rec("banner", `The dialog is titled as going back to release ${to.n}, says it's a rollback at its commit, and that Podster serves its kept copy, uploading and building nothing`, common.title && common.rollback && keptCopy && nothing && common.stops, `title=${common.title} rollback line=${common.rollback} kept copy=${keptCopy} uploads nothing=${nothing} stops line=${common.stops}`);
        rec("banner", "The dialog doesn't say Podster uploads the commit", !common.uploadsExactly && !d.includes(`Podster uploads commit ${c12} again from`), `uploads exactly=${common.uploadsExactly} uploads again (as the main line)=${d.includes(`Podster uploads commit ${c12} again from`)}`);
      } else {
        const again = d.includes(`Podster uploads commit ${c12} again from`);
        const mentionsKept = d.includes("kept copy");
        rec("re-upload", `The dialog is titled as going back to release ${to.n}, says it's a rollback at its commit, and that Podster uploads that commit again`, common.title && common.rollback && again && common.stops, `title=${common.title} rollback line=${common.rollback} uploads again=${again} stops line=${common.stops}`);
        rec("re-upload", "The dialog never mentions the kept copy, nor says Podster uploads exactly the commit", !mentionsKept && !common.uploadsExactly, `mentions kept copy=${mentionsKept} uploads exactly=${common.uploadsExactly}`);
      }
      const sent = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(`/releases/${back.id}/approve`), { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Approve", exact: true }).click();
      const answer = await sent;
      rec(kept ? "banner" : "re-upload", "The approval is accepted from the web app", answer.ok(), `POST approve ${answer.status()}`);
    });
  }

  // ---------------- releases: r1 and r2 in the first hour, r3 waits for a slot ----------------
  rel.r1 = await releaseOf("one", 1, null);
  rel.r2 = await releaseOf("two", 2, rel.r1);
  say("     release 3 waits for the room's next upload slot (2 per hour): about an hour");
  rel.r3 = await releaseOf("three", 3, rel.r2);

  // ---------------- banner: "Something wrong? Go back…" to r2, the kept copy ----------------
  await step("banner", "the admin goes back from the live banner", async () => {
    await withPage(admin, async (page) => {
      await openShip(page);
      const banner = page.getByRole("region", { name: /is live/ });
      await banner.waitFor({ state: "visible", timeout: 60_000 });
      const text = fold(await banner.innerText());
      const button = banner.getByRole("button", { name: "Something wrong? Go back…", exact: true });
      rec("banner", "The live banner says release 3 is live and offers \"Something wrong? Go back…\"", text.includes("Release 3 is live") && (await button.isVisible()), `heading=${text.includes("Release 3 is live")} go back offered=${await button.isVisible()}`);
      const dialog = page.getByRole("alertdialog");
      await clickUntil(button, dialog);
      const d = fold(await dialog.innerText());
      rec("banner", "Its dialog offers release 2, by its commit, as a new release needing approval, and says what release 3 added stays in the code", d.includes("Go back to release 2?") && d.includes(`This asks for a new release of commit ${short(rel.r2.commit)}`) && d.includes("It needs approval by the owner or an admin") && d.includes("What release 3 added stays in your code."), `title=${d.includes("Go back to release 2?")} commit=${d.includes(short(rel.r2.commit))} r3 stays=${d.includes("What release 3 added stays in your code.")}`);
      const sent = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(`/releases/${rel.r2.id}/rollback`) && res.request().method() === "POST", { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Ask to go back", exact: true }).click();
      const answer = await sent;
      const notice = await textShows(page, `Asked. Going back to commit ${short(rel.r2.commit)} waits for the owner or an admin to approve it.`, 30_000);
      const back = (await releasesList()).find((r) => r.rollback_to === rel.r2.id && r.state === "awaiting_approval");
      if (back) rel.back2 = back;
      const markerStill = markerWaitState(await run.marker(host), rel.r3.id, rel.r3.commit) === "named";
      rec("banner", "Read back: the go-back is accepted, the page says it waits for approval, and the room has a new release of release 2's commit with rollback_to release 2, while release 3 stays live", answer.ok() && notice && back?.commit_sha === rel.r2.commit && markerStill, `POST rollback ${answer.status()}; notice=${notice}; new release=${back?.id ?? "none"}; marker still r3=${markerStill}`);
    });
  });
  if (!rel.back2) throw new Stop("no go-back to release 2 awaits approval");
  await step("banner", "the owner approves going back to release 2", () => approveGoBack(rel.back2, rel.r2, true));
  {
    const before = Date.now();
    const done = await settledRelease(rel.back2.id, "the go-back to release 2 being served");
    const took = Math.round((Date.now() - before) / 1000);
    if (!["served", "live"].includes(done?.state)) {
      rec("banner", "The go-back to release 2 is served", false, `state=${done?.state} failure=${done?.failure_code ?? null}`);
      throw new Stop("the go-back to release 2 wasn't served");
    }
    const s = await markerNow(host, rel.r2.id, rel.r2.commit, "the marker naming release 2 again").catch(() => null);
    const gone = await pageBecomes(host, "/three", 404, "release 3's page gone");
    const two = await pageStatus(host, "/two");
    const r3 = (await releasesList()).find((r) => r.id === rel.r3.id);
    rec("banner", "Read back: the go-back is served from the kept copy (the marker names release 2's own release, no upload), release 3's page is gone, release 2's is served, and release 3 is replaced", s !== null && gone.ok && two === 200 && r3?.state === "replaced", `served ${took} s after approval; marker names r2=${s !== null}; /three 404=${gone.ok}; /two ${two}; release 3 ${r3?.state}`);
  }

  // ---------------- re-upload: History's Go back to r1, which isn't the kept copy ----------------
  await step("re-upload", "the admin goes back to release 1 from History", async () => {
    await withPage(admin, async (page) => {
      await openShip(page);
      const bannerText = fold(await page.getByRole("region", { name: /is live/ }).innerText().catch(() => ""));
      const bannerGoBack = await page.getByRole("button", { name: "Something wrong? Go back…", exact: true }).count();
      rec("re-upload", "Before it, the banner says release 2 is live again, put back as release 4, and offers no banner go-back", bannerText.includes("Release 2 is live again") && bannerText.includes("put back as release 4") && bannerGoBack === 0, `live again=${bannerText.includes("Release 2 is live again")} put back=${bannerText.includes("put back as release 4")} banner go-back offered=${bannerGoBack}`);
      const history = page.getByRole("list", { name: "Release history" });
      await history.waitFor({ state: "visible", timeout: 60_000 });
      const goBack = history.getByRole("button", { name: `Go back to the release of commit ${short(rel.r1.commit)}`, exact: true });
      const dialog = page.getByRole("alertdialog");
      await clickUntil(goBack, dialog);
      const d = fold(await dialog.innerText());
      rec("re-upload", "History offers going back to release 1, and its dialog names release 1's commit", d.includes(`Go back to the release of commit ${short(rel.r1.commit)}?`), `title=${d.includes(`Go back to the release of commit ${short(rel.r1.commit)}?`)}`);
      const sent = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(`/releases/${rel.r1.id}/rollback`) && res.request().method() === "POST", { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Ask to go back", exact: true }).click();
      const answer = await sent;
      const notice = await textShows(page, `Asked. Going back to commit ${short(rel.r1.commit)} waits for the owner or an admin to approve it.`, 30_000);
      const back = (await releasesList()).find((r) => r.rollback_to === rel.r1.id && r.state === "awaiting_approval");
      if (back) rel.back1 = back;
      rec("re-upload", "Read back: the go-back is accepted, the page says it waits for approval, and the room has a new release of release 1's commit with rollback_to release 1", answer.ok() && notice && back?.commit_sha === rel.r1.commit, `POST rollback ${answer.status()}; notice=${notice}; new release=${back?.id ?? "none"}`);
    });
  });
  if (!rel.back1) throw new Stop("no go-back to release 1 awaits approval");
  await step("re-upload", "the owner approves going back to release 1", () => approveGoBack(rel.back1, rel.r1, false));
  {
    uploadsTaken += 1;
    const before = Date.now();
    const done = await settledRelease(rel.back1.id, "the go-back to release 1 being served");
    const took = Math.round((Date.now() - before) / 1000);
    rec("re-upload", "The go-back to release 1 is uploaded and served", ["served", "live"].includes(done?.state), `state=${done?.state} failure=${done?.failure_code ?? null}; ${took} s after approval`);
    if (["served", "live"].includes(done?.state)) {
      // An upload again is its own script, so the marker is expected to name the go-back itself; release 1's own id would mean the kept copy.
      let namedBy = null;
      await within(240, "the marker naming release 1's commit", () => run.marker(host), (a) => {
        if (markerWaitState(a, rel.back1.id, rel.r1.commit) === "named") namedBy = "the go-back";
        else if (markerWaitState(a, rel.r1.id, rel.r1.commit) === "named") namedBy = "release 1";
        return namedBy !== null;
      }).catch(() => {});
      const gone = await pageBecomes(host, "/two", 404, "release 2's page gone");
      const one = await pageStatus(host, "/one");
      const back2 = (await releasesList()).find((r) => r.id === rel.back2.id);
      rec("re-upload", "Read back: the marker names the go-back itself at release 1's commit (a new upload, not a kept copy), release 2's page is gone, release 1's is served, and the go-back to release 2 is replaced", namedBy === "the go-back" && gone.ok && one === 200 && back2?.state === "replaced", `marker names=${namedBy}; /two 404=${gone.ok}; /one ${one}; go-back to r2 ${back2?.state}`);
      await step("re-upload", "Ship after the re-upload", async () => {
        await withPage(admin, async (page) => {
          await openShip(page);
          const banner = fold(await page.getByRole("region", { name: /is live/ }).innerText().catch(() => ""));
          rec("re-upload", "The live banner says release 1 is live again, put back as release 5", banner.includes("Release 1 is live again") && banner.includes("put back as release 5"), `live again=${banner.includes("Release 1 is live again")} put back=${banner.includes("put back as release 5")}`);
          const rows = (await page.getByRole("list", { name: "Release history" }).getByRole("listitem").allInnerTexts()).map(fold);
          const r5 = rows.find((r) => r.includes("r5")) ?? "";
          rec("re-upload", "History lists r5 as Live, going back to r1, at release 1's commit", r5.includes("Live") && r5.includes("went back to r1") && r5.includes(short(rel.r1.commit)), `rows=${rows.length}; r5 live=${r5.includes("Live")} went back to r1=${r5.includes("went back to r1")}`);
        });
      });
    }
  }
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    say(`STOP ${e.message}`);
  } else {
    say(`ERROR ${run.out(String(e?.message ?? e)).slice(0, 400)}`);
    rec("run", "harness", false, run.out(String(e?.message ?? e)).slice(0, 300));
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  // ---------------- clean-up ----------------
  let cleanupFailed = 0;
  for (const [id, { what }] of [...run.grants]) {
    const back = await run.takeBack(id).catch(() => null);
    say(`cleanup: ${what} taken back ${back?.status ?? "failed"}`);
    if (run.grants.has(id)) cleanupFailed += 1;
  }
  let roomGone = !room;
  if (owner && room) {
    try {
      const c = await admin?.dash("GET", `${W()}/release-config`);
      if (c?.ok && c.body?.enabled) {
        const off = await admin.dash("PUT", `${W()}/release-config`, { enabled: false, expected_version: c.body.version });
        say(`cleanup: release off ${off.status} ${off.code ?? ""}`);
        if (!off.ok) cleanupFailed += 1;
      }
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: switching release off failed: ${run.out(String(e?.message ?? e)).slice(0, 200)}`);
    }
    try {
      const d = await owner.dash("POST", `${W()}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: roomName });
      const after = await owner.dash("GET", W());
      say(`cleanup: room ${room} delete ${d.status} ${d.code ?? ""}, then read ${after.status}`);
      roomGone = d.ok && after.status === 404;
      if (!roomGone) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: room ${room} delete failed: ${run.out(String(e?.message ?? e)).slice(0, 200)}`);
    }
  }
  if (!roomGone && publisher.published.size > 0) {
    const { left } = await publisher.stop();
    say(`cleanup: room made private again: ${left === 0}`);
    if (left > 0) cleanupFailed += 1;
  }
  const agentTokens = run.agents.flatMap(({ agent }) => [agent.provider?.tokens?.()?.access_token, agent.provider?.tokens?.()?.refresh_token]).filter(Boolean);
  const sessions = [...run.sessions];
  for (const line of await run.cleanUpShared()) {
    say(`cleanup: ${line}`);
    if (/could NOT/.test(line)) cleanupFailed += 1;
  }
  for (const r of run.repos.values()) say(`cleanup: LEFT for the owner to delete: the repository ${r.full}`);
  rec("cleanup", "Grants taken back, release off, room deleted, agent disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...agentTokens].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session or agent token in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run, ${n("missed")} not caught; test sign-ups used: ${people.length}; uploads asked: ${uploadsTaken}; ${Math.round((Date.now() - startedAt) / 60000)} min${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
