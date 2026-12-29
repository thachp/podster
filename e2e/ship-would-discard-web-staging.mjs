// Staging check, in a real browser, of Ship's "Not published" panel for `release_would_discard_live` and its "Roll back…"
// link (issue 835; apps/web ship/release-step.tsx's NotPublished, candidate-model.ts's wording), by the R6 run's RB-05
// recipe (docs/835-r6-staging-report.md, "RB-05 rerun"): a release from a separate Release branch goes live, Release is set
// back to the Preview branch, and a merge there leaves the promotion's merge commit out, so the candidate reads
// `would_discard_live`.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node ship-would-discard-web-staging.mjs
//
// People: two takes of staging's test sign-up, an owner and a room admin with merge and deploy grants; one coder (an MCP
// agent). One public podsterdev repository, LEFT for the owner to delete. The room is public with person review on.
//
// - r1: the base merge, released from the Preview branch (task form, API).
// - r2: a separate Release branch, a merge promoted to it, released (API). r1 is replaced.
// - would-discard: Release set back to the Preview branch (API); a merge there; the candidate reads would_discard_live. A
//   preview of that merge is made (API; it waits for the room's upload slot, 2 per hour, so the run takes about 70 minutes)
//   so that Ship's step 3 offers its release. The admin asks from step 3; the server answers 409
//   release_would_discard_live; the panel says the build doesn't include what customers have now, naming r2, and offers
//   "Roll back…", which goes to History (#ship-history). Nothing is written.
// - roll back: from History, the admin goes back to r1; the owner approves it from step 3's approval card (the kept copy);
//   it's served, the marker names r1 again, and r2's page is gone.
// - cleanup: grants taken back, release switched off, the room deleted, the agent disconnected, the people signed out.
//
// Output: IDs, statuses, codes, counts and booleans only. Every credential is checked absent from it at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node ship-would-discard-web-staging.mjs

Checks, on staging, in a real browser: the "Not published" panel for release_would_discard_live, its "Roll back…" link
to History, and the go-back asked from there, approved and served. Uses two new test people, one agent, one room and one
public podsterdev repository, which is left for the owner to delete; three uploads (two releases and a preview), so it
waits for the room's hourly upload cap and takes about 70 minutes. Clean-up takes back grants, switches release off,
deletes the room, disconnects the agent and signs the people out. Output: IDs, statuses, codes, counts and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`ship-would-discard-web-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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
const RUN = `qawdw ${stamp}`;
const run = releaseRun({ signupSecret, options: { setupWait: 300, mergeWait: 300, releaseWait: 4200, takedownWait: 180 }, runName: RUN, workPrefix: "ship-would-discard-web-" });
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
  owner = await newPerson("qawdw-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} ship`;
  room = await owner.createRoom(roomName);
  admin = await newPerson("qawdw-admin");
  {
    const invited = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await admin.must("POST", "/org-invitations/accept", { token: run.secret(invited.token) });
    admin.org = admin.actingOrg = team;
    await run.addPerson(owner, team, admin, "admin", room);
  }
  coder = await run.agentOf(owner, "coder");
  await owner.addAgent(room, coder);
  say(`     owner ${owner.id}; admin ${admin.id}; coder ${coder.id}; organization ${team}; room ${room}`);
  repo = await run.setUpRepository(owner, room, "wdw");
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

  const site = (name) => ({ [`${RELEASE_DIRECTORY}/${name}.html`]: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${name}</title></head><body><h1>${name}</h1></body></html>\n` });
  let host = null;
  /** The owner approves release `id` (API) and waits for it to be served; the marker must name it. */
  async function approveServed(id, commit, n) {
    await owner.must("POST", `${W()}/releases/${id}/approve`, {});
    uploadsTaken += 1;
    const done = await settledRelease(id, `release ${n} being served`);
    if (!["served", "live"].includes(done?.state)) {
      rec("releases", `Release ${n} is served`, false, `state=${done?.state} failure=${done?.failure_code ?? null}`);
      throw new Stop(`release ${n} wasn't served`);
    }
    host ??= (await config()).default_host;
    if (!host) throw new Stop("the release configuration names no app host after a served release");
    return markerNow(host, id, commit, `the marker naming release ${n}`);
  }

  // ---------------- r1: the base merge, from the Preview branch ----------------
  tasks.base = await run.newTask({ owner, coder, reviewer: admin }, "base", room);
  await run.changeAndMerge({ owner, coder, merger: admin }, tasks.base, SITE);
  {
    const asked = await admin.must("POST", `${W()}/releases`, { task_id: tasks.base.id, commit_sha: tasks.base.mergeSha });
    rel.r1 = { id: asked.id, commit: tasks.base.mergeSha };
    const s = await approveServed(asked.id, tasks.base.mergeSha, 1);
    rec("releases", "Release 1, the base merge from the Preview branch, is served and the marker names it", true, `${asked.id}; marker after ${s} s`);
  }

  // ---------------- r2: a separate Release branch, a promotion, released ----------------
  releaseBranch = `release-${randomBytes(2).toString("hex")}`;
  {
    const c = await config();
    await owner.must("PUT", `${W()}/release-config`, { enabled: true, expected_version: c.version, release_branch: releaseBranch });
    const { value: ready, seconds } = await within(300, "the Release branch's setup", config, (x) => x.branches_state !== "setting_up");
    rec("setup", "A separate Release branch is set up and ready", ready.release_branch === releaseBranch && ready.branches_state === "ready", `state=${ready.branches_state} after ${seconds} s`);
    if (ready.branches_state !== "ready") throw new Stop("the Release branch isn't ready");
  }
  tasks.spanish = await run.newTask({ owner, coder, reviewer: admin }, "spanish", room);
  await run.changeAndMerge({ owner, coder, merger: admin }, tasks.spanish, site("spanish"));
  tasks.promo = await promote(tasks.spanish.mergeSha, "spanish");
  {
    const asked = await admin.must("POST", `${W()}/releases`, { candidate: "release_branch_head", expected_sha: tasks.promo });
    rel.r2 = { id: asked.id, commit: tasks.promo };
    const s = await approveServed(asked.id, tasks.promo, 2);
    const shown = await pageBecomes(host, "/spanish", 200, "release 2's page");
    const r1 = (await releasesList()).find((r) => r.id === rel.r1.id);
    rec("releases", "Release 2, the promotion's merge commit, is served; the marker names it, /spanish is served, and release 1 is replaced", shown.ok && r1?.state === "replaced", `${asked.id}; marker after ${s} s; /spanish 200=${shown.ok}; release 1 ${r1?.state}`);
  }

  // ---------------- would-discard: back to the Preview branch, a merge, its preview ----------------
  {
    const c = await config();
    const back = await owner.must("PUT", `${W()}/release-config`, { enabled: true, expected_version: c.version, release_branch: null });
    rec("setup", "Release is set back to the Preview branch", back.release_branch === null, `release branch=${back.release_branch} version=${back.version}`);
  }
  tasks.khmer = await run.newTask({ owner, coder, reviewer: admin }, "khmer", room);
  await run.changeAndMerge({ owner, coder, merger: admin }, tasks.khmer, site("khmer"));
  {
    const c = await candidate();
    rec("would-discard", "The candidate is the new merge, reading would_discard_live", c.sha === tasks.khmer.mergeSha && c.state === "would_discard_live", `candidate is the merge=${c.sha === tasks.khmer.mergeSha} state=${c.state}`);
    if (c.state !== "would_discard_live") throw new Stop(`the candidate reads ${c.state}, not would_discard_live, so the panel can't be shown`);
  }
  {
    await owner.must("POST", `${W()}/tasks/${tasks.khmer.id}/preview`, { commit_sha: tasks.khmer.mergeSha });
    uploadsTaken += 1;
    say("     the preview waits for the room's next upload slot (2 per hour): about an hour");
    const asked = Date.now();
    const { value: read } = await within(4200, "the preview of the new merge", async () => (await owner.must("GET", `${W()}/preview`)).preview, (p) => (p?.serving?.commit_sha === tasks.khmer.mergeSha && ["served", "failed"].includes(p.serving.state)) || p?.replacement?.state === "failed");
    const serving = read.serving;
    rec("would-discard", "The preview serves the new merge, so Ship's step 3 can offer its release", serving?.commit_sha === tasks.khmer.mergeSha && serving.state === "served" && /^bld_/.test(serving.build_id ?? ""), `state=${serving?.state} failure=${serving?.failure_code ?? read.replacement?.failure_code ?? null}; ${Math.round((Date.now() - asked) / 1000)} s after the request`);
    if (serving?.state !== "served") throw new Stop("the preview wasn't served, so step 3 offers no release");
  }

  // ---------------- the panel, "Roll back…" and the go-back from History ----------------
  await step("would-discard", "the admin asks from step 3, then rolls back", async () => {
    await withPage(admin, async (page) => {
      await openShip(page);
      const card = releaseCard(page);
      const offer = card.getByRole("button", { name: "Release to customers", exact: true });
      rec("would-discard", "Step 3 offers releasing the preview's build", await offer.isVisible(), `offered=${await offer.isVisible()}`);
      const before = (await releasesList()).length;
      const dialog = page.getByRole("alertdialog");
      await clickUntil(offer, dialog);
      const sent = page.waitForResponse(isReleasePost, { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Ask to release", exact: true }).click();
      const answer = await sent;
      const { code } = await refusalOf(answer);
      rec("would-discard", "The request (unmodified) answers 409 release_would_discard_live", answer.status() === 409 && code === "release_would_discard_live", `answered ${answer.status()} ${code}`);
      const panel = notPublishedPanel(page);
      await panel.waitFor({ state: "visible", timeout: 30_000 });
      const text = fold(await panel.innerText());
      const want = `It leaves out r2 (${short(rel.r2.commit)}). Publishing it would take those changes away. To go back on purpose, use Roll back.`;
      rec("would-discard", "The panel says Not published, that this build doesn't include what customers have now, naming r2 and its commit, and to use Roll back", text.includes("Not published") && text.includes("This build doesn't include what customers have now") && text.includes(want), `title=${text.includes("This build doesn't include what customers have now")} detail=${text.includes(want)}`);
      const link = panel.getByRole("link", { name: "Roll back…", exact: true });
      const buttons = (await panel.getByRole("button").allInnerTexts()).map((t) => t.trim());
      const href = await link.getAttribute("href").catch(() => null);
      rec("would-discard", "Its way on is the \"Roll back…\" link to #ship-history, beside Dismiss, with no \"Release the newest instead\"", href === "#ship-history" && buttons.join("|") === "Dismiss", `link href=${href}; buttons=${buttons.join("|")}`);
      const after = (await releasesList()).length;
      const markerStill = markerWaitState(await run.marker(host), rel.r2.id, rel.r2.commit) === "named";
      rec("would-discard", "Read back: nothing was written, and release 2 stays live", after === before && markerStill, `releases before=${before} after=${after}; marker still r2=${markerStill}`);
      await link.click();
      await page.waitForFunction(() => location.hash === "#ship-history", null, { timeout: 10_000 }).catch(() => {});
      const hash = await page.evaluate(() => location.hash);
      const inView = await page.evaluate(() => {
        const h = document.getElementById("ship-history");
        if (!h) return false;
        const r = h.getBoundingClientRect();
        return r.top >= 0 && r.top < window.innerHeight;
      });
      rec("would-discard", "\"Roll back…\" goes to History: the address is #ship-history and its heading is on screen", hash === "#ship-history" && inView, `hash=${hash} heading in view=${inView}`);
      const history = page.getByRole("list", { name: "Release history" });
      const goBack = history.getByRole("button", { name: `Go back to the release of commit ${short(rel.r1.commit)}`, exact: true });
      const backDialog = page.getByRole("alertdialog");
      await clickUntil(goBack, backDialog);
      const d = fold(await backDialog.innerText());
      rec("roll-back", "History offers going back to release 1, by its commit", d.includes(`Go back to the release of commit ${short(rel.r1.commit)}?`), `title=${d.includes(`Go back to the release of commit ${short(rel.r1.commit)}?`)}`);
      const sentBack = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(`/releases/${rel.r1.id}/rollback`) && res.request().method() === "POST", { timeout: 60_000 });
      await backDialog.getByRole("button", { name: "Ask to go back", exact: true }).click();
      const answerBack = await sentBack;
      const notice = await textShows(page, `Asked. Going back to commit ${short(rel.r1.commit)} waits for the owner or an admin to approve it.`, 30_000);
      const back = (await releasesList()).find((r) => r.rollback_to === rel.r1.id && r.state === "awaiting_approval");
      if (back) rel.back = back;
      rec("roll-back", "Read back: the go-back is accepted, the page says it waits for approval, and the room has a new release of release 1's commit with rollback_to release 1", answerBack.ok() && notice && back?.commit_sha === rel.r1.commit, `POST rollback ${answerBack.status()}; notice=${notice}; new release=${back?.id ?? "none"}`);
    });
  });
  if (!rel.back) throw new Stop("no go-back awaits approval");
  await step("roll-back", "the owner approves the go-back", async () => {
    await withPage(owner, async (page) => {
      await openShip(page);
      const approvals = page.getByRole("list", { name: "Releases waiting for approval" });
      await approvals.waitFor({ state: "visible", timeout: 60_000 });
      const c12 = rel.r1.commit.slice(0, 12);
      const cardText = fold(await approvals.innerText());
      const dialog = page.getByRole("alertdialog");
      await clickUntil(approvals.getByRole("button", { name: `Approve going back to commit ${c12}`, exact: true }), dialog);
      const d = fold(await dialog.innerText());
      rec("roll-back", "The owner's card and dialog say it's going back to release 1, by its kept copy, uploading nothing", cardText.includes("Going back to release 1") && d.includes("Approve going back to release 1?") && d.includes(`This is a rollback to release 1, commit ${c12}.`) && d.includes("Serving the kept copy uploads nothing new and builds nothing.") && !d.includes("Podster uploads exactly commit"), `card=${cardText.includes("Going back to release 1")} title=${d.includes("Approve going back to release 1?")} rollback line=${d.includes(`This is a rollback to release 1, commit ${c12}.`)} kept copy=${d.includes("Serving the kept copy uploads nothing new")} uploads again=${d.includes(`Podster uploads commit ${c12} again from`)}`);
      const sent = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(`/releases/${rel.back.id}/approve`), { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Approve", exact: true }).click();
      const answer = await sent;
      rec("roll-back", "The approval is accepted from the web app", answer.ok(), `POST approve ${answer.status()}`);
    });
  });
  {
    const before = Date.now();
    const done = await settledRelease(rel.back.id, "the go-back being served");
    const took = Math.round((Date.now() - before) / 1000);
    rec("roll-back", "The go-back is served", ["served", "live"].includes(done?.state), `state=${done?.state} failure=${done?.failure_code ?? null}; ${took} s after approval`);
    if (["served", "live"].includes(done?.state)) {
      const s = await markerNow(host, rel.r1.id, rel.r1.commit, "the marker naming release 1 again").catch(() => null);
      const gone = await pageBecomes(host, "/spanish", 404, "release 2's page gone");
      const home = await pageStatus(host, "/");
      const r2 = (await releasesList()).find((r) => r.id === rel.r2.id);
      rec("roll-back", "Read back: the marker names release 1 again (the kept copy, no upload), release 2's page is gone, the home page is served, and release 2 is replaced", s !== null && gone.ok && home === 200 && r2?.state === "replaced", `marker names r1=${s !== null}; /spanish 404=${gone.ok}; / ${home}; release 2 ${r2?.state}`);
      await step("roll-back", "Ship after the go-back", async () => {
        await withPage(admin, async (page) => {
          await openShip(page);
          const banner = fold(await page.getByRole("region", { name: /is live/ }).innerText().catch(() => ""));
          rec("roll-back", "The live banner says release 1 is live again, put back as release 3", banner.includes("Release 1 is live again") && banner.includes("put back as release 3"), `live again=${banner.includes("Release 1 is live again")} put back=${banner.includes("put back as release 3")}`);
          const c = await candidate();
          rec("roll-back", "The candidate no longer reads would_discard_live: the new merge descends from what's live again", c.state !== "would_discard_live", `candidate state=${c.state}`);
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
