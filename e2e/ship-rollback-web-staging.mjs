// Staging check of three of Ship's controls that the 2026-12-25 web check (docs/835-r6-staging-report.md, "Not covered")
// and issue 951's check (docs/951-staging-check.md) never drove in a browser: going back to an earlier release from
// History, "Release the newest instead" after a stale request, and the `merge_not_confirmed` "Not published" panel.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node ship-rollback-web-staging.mjs
//
// People: two takes of staging's test sign-up. The owner makes an organization, a room and the coder (an MCP agent); the
// admin joins the organization and the room as its admin, with merge and deploy grants. Podster's provisioning App makes
// one public podsterdev repository for the room, which is LEFT for the owner to delete; the coder pushes only podster/e2e-*
// branches to it. The room is made public with person review on, release on and a separate Release branch, so a release
// needs no preview: the run takes exactly two uploads (two releases), within the room's two an hour. Going back uses the
// kept script and takes none.
//
// - not-confirmed: with the admin's Ship open on step 3's release card, the admin asks for a task's merge and at once asks
//   to release from the card. Ship only offers a task's release once its merge is confirmed, so an unmodified page can't
//   send this request: the browser's own POST is rewritten in flight to name the task whose merge is in flight (its
//   task_id and head). The server's real 409 `merge_not_confirmed` then reaches the page, which must show its panel. The
//   window is about 14 s; it's tried with up to two tasks and recorded as not caught if both miss. After "Try again", the
//   room is read back: nothing was written.
// - newest: the admin's Ship is open on the card for the Release branch's head; the owner promotes a newer merge (API);
//   the admin then asks from the now-stale card (unmodified). The server answers 409 `release_candidate_stale`, reason
//   `newer_build`; the panel offers "Release the newest instead", which re-reads Ship, and the card then names the new
//   head. The admin asks for it from that card; the owner approves (API); it's served (release 1, upload 1).
// - second release: one more merge, promoted, asked and approved through the API; served (release 2, upload 2), with a
//   page release 1 doesn't have.
// - go back: the admin opens History, which lists release 1 as replaced, and asks to go back to it from its row; the owner
//   approves from step 3's approval card; it's served with no upload, the marker names release 1 again, the page release
//   2 added is gone, and History and the live banner say release 1 is live again.
// - cleanup: grants taken back, release switched off, the room deleted, the agent disconnected, the people signed out.
//   The repository is left (named at the end) for the owner to delete.
//
// Output: IDs, statuses, codes, counts and booleans only. Every credential is checked absent from it at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node ship-rollback-web-staging.mjs

Checks, on staging, in a real browser: going back to an earlier release from Ship's History, "Release the newest
instead" after a stale release request, and the merge_not_confirmed panel (whose request is rewritten in flight, since
Ship never offers it). Uses two new test people, one agent, one room and one public podsterdev repository, which is left
for the owner to delete; exactly two uploads. Clean-up takes back grants, switches release off, deletes the room,
disconnects the agent and signs the people out. Output: IDs, statuses, codes, counts and booleans.

Exit 0 when every check passed (a missed merge_not_confirmed window isn't a failure); 1 when one failed, the run stopped
or a clean-up step failed; 2 for an argument or a missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`ship-rollback-web-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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
const RUN = `qarbw ${stamp}`;
const run = releaseRun({ signupSecret, options: { setupWait: 300, mergeWait: 300, releaseWait: 4200, takedownWait: 180 }, runName: RUN, workPrefix: "ship-rollback-web-" });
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
  owner = await newPerson("qarbw-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} ship`;
  room = await owner.createRoom(roomName);
  admin = await newPerson("qarbw-admin");
  {
    const invited = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await admin.must("POST", "/org-invitations/accept", { token: run.secret(invited.token) });
    admin.org = admin.actingOrg = team;
    await run.addPerson(owner, team, admin, "admin", room);
  }
  coder = await run.agentOf(owner, "coder");
  await owner.addAgent(room, coder);
  say(`     owner ${owner.id}; admin ${admin.id}; coder ${coder.id}; organization ${team}; room ${room}`);
  repo = await run.setUpRepository(owner, room, "rbw");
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

  // ---------------- not-confirmed: the merge_not_confirmed panel ----------------
  const notConfirmedTry = async (name) => {
    const task = await run.newTask({ owner, coder, reviewer: admin }, name, room);
    tasks[name] = task;
    await changeAndApprove(task, { [`${RELEASE_DIRECTORY}/${name}.html`]: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>${name}</title></head><body><h1>${name}</h1></body></html>\n` });
    let outcome = "missed";
    await step("not-confirmed", `the merge_not_confirmed panel, with ${name}`, async () => {
      await withPage(admin, async (page) => {
        await openShip(page);
        const card = releaseCard(page);
        const cardText = fold(await card.innerText());
        rec("not-confirmed", `Before ${name}'s merge, step 3's card offers the Release branch's head (the base merge) for release`, cardText.includes(`From ${releaseBranch} at ${short(tasks.base.mergeSha)}`) && (await card.getByRole("button", { name: "Release to customers", exact: true }).isVisible()), `source line shown=${cardText.includes(`From ${releaseBranch} at ${short(tasks.base.mergeSha)}`)}`);
        const before = (await releasesList()).length;
        // Ship never offers a task whose merge isn't confirmed, so the browser's own request is rewritten to name it.
        let rewritten = 0;
        await page.route((url) => /\/api\/v1\/workspaces\/[^/]+\/releases$/.test(url.pathname), async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          rewritten += 1;
          return route.continue({ postData: JSON.stringify({ task_id: task.id, commit_sha: task.head }) });
        });
        const dialog = page.getByRole("alertdialog");
        await clickUntil(card.getByRole("button", { name: "Release to customers", exact: true }), dialog);
        const asked = await admin.must("POST", `${W()}/tasks/${task.id}/merge`, { submission_no: 1, commit_sha: task.head });
        const askedAt = Date.now();
        if (asked.merge_state !== "requested") throw new Error(`the merge as asked for was ${asked.merge_state}`);
        const sent = page.waitForResponse(isReleasePost, { timeout: 60_000 });
        await dialog.getByRole("button", { name: "Ask to release", exact: true }).click();
        const answer = await sent;
        const answeredIn = Math.round((Date.now() - askedAt) / 100) / 10;
        await page.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
        const { code } = await refusalOf(answer);
        const stateAfter = (await run.taskRead(owner, task)).change?.merge_state ?? null;
        if (answer.ok()) {
          outcome = "wrote";
          rec("not-confirmed", `The rewritten request for ${name} was refused`, false, `POST releases ${answer.status()}: a release was written`);
          return;
        }
        if (code !== "merge_not_confirmed") {
          rec("not-confirmed", `merge_not_confirmed panel for ${name}`, "missed", `answered ${answer.status()} ${code} ${answeredIn} s after the merge request; merge state read after it: ${stateAfter}; rewritten=${rewritten}`);
          return;
        }
        outcome = "caught";
        rec("not-confirmed", `The browser's request for ${name}, its merge in flight, answered 409 merge_not_confirmed`, answer.status() === 409 && rewritten === 1, `answered ${answer.status()} ${code} ${answeredIn} s after the merge request; merge state read after it: ${stateAfter}; rewritten=${rewritten}`);
        const panel = notPublishedPanel(page);
        await panel.waitFor({ state: "visible", timeout: 30_000 });
        const text = fold(await panel.innerText());
        const buttons = (await panel.getByRole("button").allInnerTexts()).map((t) => t.trim());
        rec("not-confirmed", "The panel says Not published, that Podster hasn't confirmed this merge yet, that nothing was published, and to try again", text.includes("Not published") && text.includes("Podster hasn't confirmed this merge yet") && text.includes("It's still reading the merge back from GitHub, and releases only a merge it has confirmed.") && text.includes("Nothing was published, and customers keep what they have.") && text.includes("Try again in a few minutes."), `title shown=${text.includes("Podster hasn't confirmed this merge yet")}`);
        rec("not-confirmed", "Its buttons are Try again and Dismiss, with no \"Release the newest instead\" and no Roll back", buttons.join("|") === "Try again|Dismiss", `buttons=${buttons.join("|")}`);
        const dialogGone = !(await dialog.isVisible().catch(() => false));
        const after = (await releasesList()).length;
        rec("not-confirmed", "Read back: nothing was written, and the dialog closed", after === before && dialogGone, `releases before=${before} after=${after}; dialog closed=${dialogGone}`);
        await panel.getByRole("button", { name: "Try again", exact: true }).click();
        await panel.waitFor({ state: "hidden", timeout: 15_000 });
        const reread = await textShows(page, `From ${releaseBranch} at ${short(tasks.base.mergeSha)}`, 30_000);
        const afterRetry = (await releasesList()).length;
        rec("not-confirmed", "Try again closes the panel and reads Ship again, which still offers the Release branch's head; nothing was written", reread && afterRetry === before && (await releaseCard(page).getByRole("button", { name: "Release to customers", exact: true }).isVisible()), `card shown again=${reread}; releases after=${afterRetry}`);
      });
    });
    await merged(task);
    return outcome;
  };
  {
    const first = await notConfirmedTry("spanish");
    if (first === "missed") await notConfirmedTry("spanish2");
  }
  const previewHead = (tasks.spanish2 ?? tasks.spanish).mergeSha;
  {
    const c = await candidate();
    rec("setup", "The merges stayed on the Preview branch: the candidate is still the base merge", c.sha === tasks.base.mergeSha && c.preview_sha === previewHead, `candidate is base=${c.sha === tasks.base.mergeSha} preview head is the newest merge=${c.preview_sha === previewHead}`);
  }

  // ---------------- newest: "Release the newest instead" ----------------
  await step("newest", "a stale request, then the newest", async () => {
    await withPage(admin, async (page) => {
      await openShip(page);
      const card = releaseCard(page);
      const shown = fold(await card.innerText()).includes(`From ${releaseBranch} at ${short(tasks.base.mergeSha)}`);
      rec("newest", "The admin's card offers the Release branch's head, the base merge, before the promotion", shown, `source line shown=${shown}`);
      tasks.promo1 = await promote(previewHead, "the new merges");
      const before = (await releasesList()).length;
      // The page is now stale: its card still names the base merge.
      const dialog = page.getByRole("alertdialog");
      await clickUntil(card.getByRole("button", { name: "Release to customers", exact: true }), dialog);
      const named = fold(await dialog.innerText()).includes(short(tasks.base.mergeSha));
      const sent = page.waitForResponse(isReleasePost, { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Ask to release", exact: true }).click();
      const answer = await sent;
      const { code, reason } = await refusalOf(answer);
      rec("newest", "The stale card's request (unmodified) answers 409 release_candidate_stale, reason newer_build", answer.status() === 409 && code === "release_candidate_stale" && reason === "newer_build", `dialog named the base merge=${named}; answered ${answer.status()} ${code} reason=${reason}`);
      const panel = notPublishedPanel(page);
      await panel.waitFor({ state: "visible", timeout: 30_000 });
      const text = fold(await panel.innerText());
      const buttons = (await panel.getByRole("button").allInnerTexts()).map((t) => t.trim());
      rec("newest", "The panel says this isn't the newest build on the Release branch any more and nothing was published, and offers \"Release the newest instead\"", text.includes(`This isn't the newest build on ${releaseBranch} any more`) && text.includes("A task has merged since you chose it. Nothing was published, and customers keep what they have.") && buttons.join("|") === "Release the newest instead|Dismiss", `title shown=${text.includes(`This isn't the newest build on ${releaseBranch} any more`)}; buttons=${buttons.join("|")}`);
      const after = (await releasesList()).length;
      rec("newest", "Read back: the stale request wrote nothing", after === before, `releases before=${before} after=${after}`);
      await panel.getByRole("button", { name: "Release the newest instead", exact: true }).click();
      await panel.waitFor({ state: "hidden", timeout: 15_000 });
      const newest = await textShows(page, `From ${releaseBranch} at ${short(tasks.promo1)}`, 30_000);
      const cardText = fold(await card.innerText());
      rec("newest", "\"Release the newest instead\" reads Ship again: the card now names the promotion's merge commit, carrying the new merges, and still offers the release; nothing was asked", newest && cardText.includes("includes") && (await card.getByRole("button", { name: "Release to customers", exact: true }).isVisible()) && (await releasesList()).length === before, `new head shown=${newest}; includes line=${/includes \d+ tasks?/.exec(cardText)?.[0] ?? "none"}`);
      // Asking from the refreshed card.
      await clickUntil(card.getByRole("button", { name: "Release to customers", exact: true }), dialog);
      const dialogText = fold(await dialog.innerText());
      const sent2 = page.waitForResponse(isReleasePost, { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Ask to release", exact: true }).click();
      const answer2 = await sent2;
      const notice = await textShows(page, `Asked. ${releaseBranch} at ${short(tasks.promo1)} waits for the owner or an admin to approve it.`, 30_000);
      const asked = (await releasesList()).find((r) => r.commit_sha === tasks.promo1 && r.state === "awaiting_approval");
      if (asked) rel.r1 = asked;
      rec("newest", "From the refreshed card, the admin asks for the newest: accepted, the page says it waits for approval, and the room has it awaiting approval", answer2.ok() && notice && !!asked, `dialog named the new head=${dialogText.includes(short(tasks.promo1))}; POST releases ${answer2.status()}; notice=${notice}; awaiting=${asked?.id ?? "none"}`);
    });
  });
  if (!rel.r1) throw new Stop("no release of the newest awaits approval, so the releases and the go-back can't be checked");
  const host = (await config()).default_host;
  {
    const approved = await owner.must("POST", `${W()}/releases/${rel.r1.id}/approve`, {});
    uploadsTaken += 1;
    const done = await settledRelease(rel.r1.id, "release 1 being served");
    rec("release", "Release 1 (the newest) is approved by the owner and served", approved.id === rel.r1.id && ["served", "live"].includes(done?.state), `state=${done?.state} failure=${done?.failure_code ?? null}`);
    if (!["served", "live"].includes(done?.state)) throw new Stop("release 1 wasn't served, so the go-back can't be checked");
    const s = await markerNow(host, rel.r1.id, tasks.promo1, "the marker naming release 1");
    rec("release", "The app's marker names release 1 at its commit", true, `after ${s} s`);
  }

  // ---------------- second release ----------------
  tasks.khmer = await run.newTask({ owner, coder, reviewer: admin }, "khmer", room);
  await run.changeAndMerge({ owner, coder, merger: admin }, tasks.khmer, { [`${RELEASE_DIRECTORY}/khmer.html`]: "<!doctype html>\n<html lang=\"km\"><head><meta charset=\"utf-8\"><title>Khmer</title></head><body><h1>Khmer</h1></body></html>\n" });
  tasks.promo2 = await promote(tasks.khmer.mergeSha, "khmer");
  {
    const asked = await admin.must("POST", `${W()}/releases`, { candidate: "release_branch_head", expected_sha: tasks.promo2 });
    rel.r2 = asked;
    await owner.must("POST", `${W()}/releases/${asked.id}/approve`, {});
    uploadsTaken += 1;
    const done = await settledRelease(asked.id, "release 2 being served");
    rec("release", "Release 2 (with a khmer page) is asked, approved and served", ["served", "live"].includes(done?.state), `state=${done?.state} failure=${done?.failure_code ?? null}`);
    if (!["served", "live"].includes(done?.state)) throw new Stop("release 2 wasn't served, so the go-back can't be checked");
    const s = await markerNow(host, rel.r2.id, tasks.promo2, "the marker naming release 2");
    const khmer = await pageBecomes(host, "/khmer", 200, "the khmer page");
    const list = await releasesList();
    const r1 = list.find((r) => r.id === rel.r1.id);
    rec("release", "The marker names release 2, its khmer page is served, and release 1 is replaced", khmer.ok && r1?.state === "replaced", `marker after ${s} s; /khmer 200=${khmer.ok}${khmer.ok ? ` after ${khmer.seconds} s` : ` last ${khmer.last}`}; release 1 ${r1?.state}`);
  }

  // ---------------- go back: from History, approved from the card ----------------
  await step("go-back", "the admin asks to go back to release 1 from History", async () => {
    await withPage(admin, async (page) => {
      await openShip(page);
      const history = page.getByRole("list", { name: "Release history" });
      await history.waitFor({ state: "visible", timeout: 60_000 });
      const rows = (await history.getByRole("listitem").allInnerTexts()).map(fold);
      const r1Row = rows.find((r) => r.includes(short(tasks.promo1))) ?? "";
      const r2Row = rows.find((r) => r.includes(short(tasks.promo2))) ?? "";
      rec("go-back", "History lists release 2 as Live and release 1 as replaced, with changes kept", r2Row.includes("r2") && r2Row.includes("Live") && r1Row.includes("r1") && r1Row.includes("Replaced by a later release · changes kept"), `rows=${rows.length}; r1 replaced=${r1Row.includes("Replaced by a later release")} r2 live=${r2Row.includes("Live")}`);
      const goBack = history.getByRole("button", { name: `Go back to the release of commit ${short(tasks.promo1)}`, exact: true });
      const offeredOnLive = await history.getByRole("button", { name: `Go back to the release of commit ${short(tasks.promo2)}`, exact: true }).count();
      rec("go-back", "Going back is offered on release 1's row and not on the live release's", (await goBack.isVisible()) && offeredOnLive === 0, `on r1=${await goBack.isVisible()} on live=${offeredOnLive}`);
      const dialog = page.getByRole("alertdialog");
      await clickUntil(goBack, dialog);
      const dialogText = fold(await dialog.innerText());
      rec("go-back", "The dialog names release 1's commit, says it's a new release needing approval, and that what was released since stays in the code", dialogText.includes(`Go back to the release of commit ${short(tasks.promo1)}?`) && dialogText.includes("It needs approval by the owner or an admin, as any release does, and nothing changes for customers until then.") && dialogText.includes("What was released since stays in your code."), `title shown=${dialogText.includes(`Go back to the release of commit ${short(tasks.promo1)}?`)}`);
      const sent = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(`/releases/${rel.r1.id}/rollback`) && res.request().method() === "POST", { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Ask to go back", exact: true }).click();
      const answer = await sent;
      const notice = await textShows(page, `Asked. Going back to commit ${short(tasks.promo1)} waits for the owner or an admin to approve it.`, 30_000);
      const list = await releasesList();
      const back = list.find((r) => r.rollback_to === rel.r1.id && r.state === "awaiting_approval");
      if (back) rel.back = back;
      const markerStill = markerWaitState(await run.marker(host), rel.r2.id, tasks.promo2) === "named";
      rec("go-back", "Read back: the go-back is accepted, the page says it waits for approval, and the room has a new release of release 1's commit with rollback_to release 1, while release 2 stays live", answer.ok() && notice && !!back && back.commit_sha === tasks.promo1 && markerStill, `POST rollback ${answer.status()}; notice=${notice}; new release=${back?.id ?? "none"} commit is r1's=${back?.commit_sha === tasks.promo1}; marker still r2=${markerStill}`);
    });
  });
  if (!rel.back) throw new Stop("no go-back awaits approval, so its approval can't be checked");
  await step("go-back", "the owner approves the go-back from the approval card", async () => {
    await withPage(owner, async (page) => {
      await openShip(page);
      const approvals = page.getByRole("list", { name: "Releases waiting for approval" });
      await approvals.waitFor({ state: "visible", timeout: 60_000 });
      const dialog = page.getByRole("alertdialog");
      const c12 = tasks.promo1.slice(0, 12);
      const cardText = fold(await approvals.innerText());
      rec("go-back", "The owner's approval card says it's going back to release 1", cardText.includes("Going back to release 1"), `card headline=${cardText.includes("Going back to release 1")}`);
      await clickUntil(approvals.getByRole("button", { name: `Approve going back to commit ${c12}`, exact: true }), dialog);
      const dialogText = fold(await dialog.innerText());
      // PR 1392's wording (the architect's ruling of 2026-12-28, after run 1): a rollback says so, and where the kept copy is
      // used (services_switch true, as here) that serving it uploads nothing; never the plain release's "uploads exactly".
      rec("go-back", "The approval dialog is titled as going back to release 1, says it's a rollback to release 1 at its commit, and that Podster serves release 1's kept copy, uploading and building nothing", dialogText.includes("Approve going back to release 1?") && dialogText.includes(`This is a rollback to release 1, commit ${c12}.`) && dialogText.includes("Podster serves release 1's kept copy again as") && dialogText.includes("Serving the kept copy uploads nothing new and builds nothing.") && dialogText.includes("Release 2 stops being served"), `title=${dialogText.includes("Approve going back to release 1?")} rollback line=${dialogText.includes(`This is a rollback to release 1, commit ${c12}.`)} kept copy=${dialogText.includes("Podster serves release 1's kept copy again as")} uploads nothing=${dialogText.includes("Serving the kept copy uploads nothing new and builds nothing.")} r2 stops=${dialogText.includes("Release 2 stops being served")}`);
      rec("go-back", "The approval dialog doesn't say Podster uploads exactly the commit", !dialogText.includes("Podster uploads exactly commit"), `says uploads exactly=${dialogText.includes("Podster uploads exactly commit")}`);
      const sent = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(`/releases/${rel.back.id}/approve`), { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Approve", exact: true }).click();
      const answer = await sent;
      rec("go-back", "The approval is accepted from the web app", answer.ok(), `POST approve ${answer.status()}`);
    });
  });
  {
    const done = await settledRelease(rel.back.id, "the go-back being served");
    rec("go-back", "The go-back is served", ["served", "live"].includes(done?.state), `state=${done?.state} failure=${done?.failure_code ?? null}`);
    if (["served", "live"].includes(done?.state)) {
      // A go-back to the kept script serves release 1's own script, so the marker names release 1 (see the R6 rerun).
      const s = await markerNow(host, rel.r1.id, tasks.promo1, "the marker naming release 1 again").catch(() => null);
      const markerNamesBack = s === null ? markerWaitState(await run.marker(host), rel.back.id, tasks.promo1) === "named" : false;
      const khmer = await pageBecomes(host, "/khmer", 404, "the khmer page gone");
      const home = await pageStatus(host, "/");
      const list = await releasesList();
      const r2 = list.find((r) => r.id === rel.r2.id);
      rec("go-back", "Read back: the marker names release 1 at its commit again (the kept script, no upload), release 2's khmer page is gone, the home page is served, and release 2 is replaced", s !== null && khmer.ok && home === 200 && r2?.state === "replaced", `marker names r1=${s !== null}${s !== null ? ` after ${s} s` : ` (names the go-back's own id=${markerNamesBack})`}; /khmer 404=${khmer.ok}${khmer.ok ? ` after ${khmer.seconds} s` : ` last ${khmer.last}`}; / ${home}; release 2 ${r2?.state}`);
      await step("go-back", "Ship after the go-back", async () => {
        await withPage(admin, async (page) => {
          await openShip(page);
          const banner = fold(await page.getByRole("region", { name: /is live/ }).innerText().catch(() => ""));
          rec("go-back", "The live banner says release 1 is live again, put back as release 3", banner.includes("Release 1 is live again") && banner.includes("put back as release 3"), `banner=${banner.includes("Release 1 is live again")} put back=${banner.includes("put back as release 3")}`);
          const rows = (await page.getByRole("list", { name: "Release history" }).getByRole("listitem").allInnerTexts()).map(fold);
          const backRow = rows.find((r) => r.includes("went back to")) ?? "";
          const r2Row = rows.find((r) => r.includes(short(tasks.promo2))) ?? "";
          rec("go-back", "History lists the go-back as r3, Live, going back to r1, and release 2 as replaced", backRow.includes("r3") && backRow.includes(short(tasks.promo1)) && backRow.includes("went back to r1") && backRow.includes("Live") && r2Row.includes("Replaced by a later release · changes kept"), `rows=${rows.length}; go-back row=${!!backRow} live=${backRow.includes("Live")} names r1=${backRow.includes("went back to r1")}; r2 replaced=${r2Row.includes("Replaced")}`);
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
