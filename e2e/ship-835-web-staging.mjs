// Staging check of Ship's release-branch screens in the web app (issue 835, and issue 951's "Confirming merge" row). The
// R6 run (docs/835-r6-staging-report.md) was API-only, and the 951 check never saw the "Confirming merge" row; this run
// drives the web app as test people, through the stages a person sees:
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node ship-835-web-staging.mjs
//
// People: two takes of staging's test sign-up. The owner makes an organization, a room and the coder (an MCP agent); the
// admin joins the organization and the room as its admin, with merge and deploy grants. Podster's provisioning App makes
// one public podsterdev repository for the room, which is LEFT for the owner to delete; the coder pushes only podster/e2e-*
// branches to it. The room is made public with person review on and release on.
//
// - confirming: after the admin's merge request, the owner's Ship page is reloaded at once; if the merge isn't confirmed
//   yet, step 1 shows the task under "Approved, merge not confirmed yet" with "Confirming merge". The window is about 14 s,
//   so it's tried once per merge (two merges) and recorded as not caught if missed. After confirmation the task is listed
//   as merged.
// - branch: the owner sets a separate Release branch in Ship › Settings › Branches (form, confirm dialog), and the panel
//   reads it back as Ready once Podster has set it up.
// - promote: a second merge lands on the Preview branch; the owner promotes it from step 2, and the block then says it's
//   promoted, with the release candidate in step 3.
// - preview: the owner previews the release candidate from step 3, which then says the preview shows this build.
// - release: the admin asks for the release from step 3; the owner approves it from the approval card; it's served, the
//   app's marker names it, and Ship shows it live with nothing new on the Release branch.
// - screens: Ship's Releases (at three stages) and Settings, and the promote dialog, at 375x812 light, 375x812 dark and
//   1440x900 dark: no sideways scroll, every text line inside the screen, text contrast at least 4.5:1, and a page that
//   really is light or dark.
// - cleanup: grants taken back, release switched off, the room deleted, the agent disconnected, the people signed out.
//   The repository is left (named at the end) for the owner to delete.
//
// RB-06 is left out, as in the R6 run: it needs the owner to narrow the release App's installation.
//
// Output: IDs, statuses, codes, counts, ratios and booleans only. Every credential is checked absent from it at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node ship-835-web-staging.mjs

Checks, on staging, Ship's release-branch screens in the web app (issue 835) and the "Confirming merge" row (issue 951):
the Release-branch setting, a promotion into the Release branch, Ship's cards through preview, request, approval and
live, and the screens at 375px and in dark mode. Uses two new test people, one agent, one room and one public podsterdev
repository, which is left for the owner to delete; at most two uploads. Leaves out RB-06. Clean-up takes back grants,
switches release off, deletes the room, disconnects the agent and signs the people out. Output: IDs, statuses, codes,
counts, ratios and booleans.

Exit 0 when every check passed (a missed "Confirming merge" window isn't a failure); 1 when one failed, the run stopped
or a clean-up step failed; 2 for an argument or a missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`ship-835-web-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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
const { Person, key } = await import("./lib.mjs");
const { childEnv } = await import("./child-env.mjs");
const { releaseRun } = await import("./m6-release-run.mjs");
const { SITE, STAGING_APP } = await import("./m6-release-staging-lib.mjs");
const { RoomPublisher } = await import("./room-publisher.mjs");

const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qa835w ${stamp}`;
const run = releaseRun({ signupSecret, options: { setupWait: 300, mergeWait: 300, releaseWait: 4200, takedownWait: 180 }, runName: RUN, workPrefix: "ship-835-web-" });
const { target: T, say, within } = run;
const publisher = new RoomPublisher({ putTimeoutMs: 30_000, stopWaitMs: 60_000 });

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
/**
 * A new test person, from staging's test sign-up (invites-887-staging.mjs's helper). It isn't retried on a 429: the limit is
 * a 24-hour window from its first sign-up, and a refused request doesn't count, so the run stops at once and says when the
 * window resets, from the answer's Retry-After. The secret goes only in the header, and nothing of the answer but its status
 * and that header is printed.
 */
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
  // Signed out by the shared clean-up.
  run.sessions.push(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

// ---- the run's state ----
let owner, admin, coder, team, room, roomName, repo, releaseBranch;
const W = () => `/v1/workspaces/${room}`;
const tasks = {};
const short = (sha) => (sha ?? "").slice(0, 7);
const config = () => owner.must("GET", `${W()}/release-config`);
const candidate = () => owner.must("GET", `${W()}/release-candidate`);
const releasesList = async () => (await owner.must("GET", `${W()}/releases`)).releases ?? [];
const caught = { confirming: false };

// ---- the web app ----
const DESKTOP = { name: "1440x900 light", viewport: { width: 1440, height: 900 }, colorScheme: "light" };
const DESKTOP_DARK = { ...DESKTOP, name: "1440x900 dark", colorScheme: "dark" };
const PHONE = { name: "375x812 dark", viewport: { width: 375, height: 812 }, colorScheme: "dark", isMobile: true, hasTouch: true, deviceScaleFactor: 2 };
const PHONE_LIGHT = { ...PHONE, name: "375x812 light", colorScheme: "light" };
const VIEWS = [PHONE_LIGHT, PHONE, DESKTOP_DARK];
let browser = null;
/** A browser context signed in as `who` only, with their acting organization. Answers `fn(page)`; the context is closed after. */
async function withPage(who, view, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const { name: _name, ...options } = view;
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
const shipUrl = (section = null) => `${STAGING_APP}/w/${encodeURIComponent(room)}/ship${section ? `?section=${section}` : ""}`;
/** Every control on the page has React's props: parts hydrate at different times. */
async function hydrated(page) {
  await page.waitForFunction(() => [...document.querySelectorAll("a[href], button, input, textarea, select")].every((element) => Object.keys(element).some((name) => name.startsWith("__reactProps"))), null, { timeout: 60_000 });
}
async function openShip(page, section = null) {
  const answer = await page.goto(shipUrl(section), { waitUntil: "load", timeout: 90_000 });
  await page.getByRole("heading", { name: "Ship", exact: true }).first().waitFor({ state: "visible", timeout: 60_000 });
  await hydrated(page);
  return answer?.status() ?? 0;
}
/** The visible text of the page's main region, spaces folded. Hidden sections aren't in it. */
const mainText = async (page) => ((await page.locator("main").first().innerText().catch(() => "")) || "").replace(/\s+/g, " ");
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
/**
 * How `selector` sits: whether the page or the element scrolls sideways, whether every element under it with text ends
 * inside the screen, the lowest text contrast under it (each text element's colour against its backgrounds, composited up
 * the tree onto the page's), and the page background's luminance. The same measure as invites-887-staging.mjs.
 */
const layoutOf = (page, selector) =>
  page.evaluate((s) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const rgba = (css) => {
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = "rgba(0,0,0,0)";
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
      return [r, g, b, a / 255];
    };
    const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
    const backOf = (el) => {
      const layers = [];
      for (let e = el; e; e = e.parentElement) {
        const c = rgba(getComputedStyle(e).backgroundColor);
        if (c[3] > 0) layers.push(c);
        if (c[3] >= 1) break;
      }
      let base = [255, 255, 255, 1];
      if (!layers.length || layers[layers.length - 1][3] < 1) {
        const root = rgba(getComputedStyle(document.documentElement).backgroundColor);
        if (root[3] > 0) base = over(root, base);
      }
      for (const c of layers.reverse()) base = over(c, base);
      return base;
    };
    const lum = ([r, g, b]) => {
      const f = (v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const ratio = (a, b) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const root = document.querySelector(s);
    if (!root) return null;
    const width = document.documentElement.clientWidth;
    let minContrast = Infinity;
    let lowest = "";
    let texts = 0;
    let outside = 0;
    const outsideTags = [];
    for (const el of [root, ...root.querySelectorAll("*")]) {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      // Decorative text, such as an avatar's initials beside a name already shown, isn't read.
      if (!own || el.closest('[aria-hidden="true"]')) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      texts += 1;
      if (box.right > width + 0.5 || box.left < -0.5) {
        outside += 1;
        if (outsideTags.length < 3) outsideTags.push(`${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(/\s+/).slice(0, 2).join(".") : ""}`);
      }
      const back = backOf(el);
      const fore = over(rgba(getComputedStyle(el).color), back);
      const r = ratio(fore, back);
      if (r < minContrast) {
        minContrast = r;
        lowest = `${el.tagName.toLowerCase()}${el.className && typeof el.className === "string" ? "." + el.className.split(/\s+/).slice(0, 3).join(".") : ""}`;
      }
    }
    const pageBack = backOf(document.body);
    return {
      width,
      pageScrolls: document.documentElement.scrollWidth > width + 1,
      elementScrolls: root.scrollWidth > root.clientWidth + 1,
      texts,
      outside,
      outsideTags,
      minContrast: Number.isFinite(minContrast) ? Math.round(minContrast * 100) / 100 : 0,
      lowest,
      pageLuminance: Math.round(lum(pageBack) * 1000) / 1000,
    };
  }, selector);
const fitsOn = (layout) => !!layout && !layout.pageScrolls && !layout.elementScrolls && layout.outside === 0;
const shadeOk = (view, layout) => (view.colorScheme === "dark" ? (layout?.pageLuminance ?? 1) < 0.1 : (layout?.pageLuminance ?? 0) > 0.5);
const layoutLine = (l) => `width=${l?.width} page scrolls=${l?.pageScrolls} part scrolls=${l?.elementScrolls} text lines=${l?.texts} outside=${l?.outside}${l?.outside ? ` (${l.outsideTags.join(", ")})` : ""} min contrast=${l?.minContrast} (${l?.lowest}) page luminance=${l?.pageLuminance}`;
/** Records the three layout checks of `selector` on `page` in `view`, under `what`. */
async function screenChecks(page, view, what, selector = "main") {
  const l = await layoutOf(page, selector);
  rec("screens", `${what} at ${view.name}: no sideways scroll, every text line inside the screen`, fitsOn(l), layoutLine(l));
  rec("screens", `${what} at ${view.name}: text contrast at least 4.5:1`, (l?.minContrast ?? 0) >= 4.5, `min contrast=${l?.minContrast} (${l?.lowest})`);
  rec("screens", `${what} at ${view.name}: the page is ${view.colorScheme}`, shadeOk(view, l), `page luminance=${l?.pageLuminance}`);
}
/** Ship's `section` in every view, as `who`, each checked by screenChecks. */
async function screensOf(who, section, what) {
  for (const view of VIEWS) {
    await step("screens", `${what} at ${view.name}`, async () => {
      await withPage(who, view, async (page) => {
        await openShip(page, section);
        await screenChecks(page, view, what);
      });
    });
  }
}

// ---- tasks, merges ----
/**
 * The coder's change for `task`: a podster/e2e-* branch with `files`, pushed, a pull request, submitted, and approved by
 * the admin. The merge isn't asked for here. Answers the task with its head and pull request.
 */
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
/**
 * The admin asks for `task`'s merge, then the owner's Ship page (already open on `page`) is reloaded at once, to catch step
 * 1's "Confirming merge" row in the window before Podster reads the merge back from GitHub. Tried once per merge. Then waits
 * for the merge and checks step 1 lists the task as merged.
 */
async function mergeWatching(page, task) {
  const asked = await admin.must("POST", `${W()}/tasks/${task.id}/merge`, { submission_no: 1, commit_sha: task.head });
  const askedAt = Date.now();
  if (asked.merge_state !== "requested") throw new Error(`the merge as asked for was ${asked.merge_state}`);
  if (!caught.confirming) {
    await page.reload({ waitUntil: "load", timeout: 60_000 });
    const renderedIn = Math.round((Date.now() - askedAt) / 100) / 10;
    const list = page.getByRole("list", { name: "Approved, merge not confirmed yet" });
    const seen = await list.isVisible().catch(() => false);
    const stateAfter = (await run.taskRead(owner, task)).change?.merge_state ?? null;
    if (seen) {
      const text = (await list.innerText()).replace(/\s+/g, " ");
      const line = await mainText(page);
      const ok = text.includes(task.title) && text.includes("Confirming merge") && line.includes("Podster is still reading these merges back from GitHub. Each can be released once Podster has confirmed it.");
      caught.confirming = true;
      rec("confirming", `"Confirming merge" row: ${task.name} is listed under "Approved, merge not confirmed yet" with "Confirming merge" and the reload line`, ok, `page loaded ${renderedIn} s after the merge request; merge state read after it: ${stateAfter}`);
    } else {
      rec("confirming", `"Confirming merge" row for ${task.name}`, "missed", `page loaded ${renderedIn} s after the merge request; the merge state read after it: ${stateAfter}`);
    }
  }
  const { value: change, seconds } = await within(300, "the merge", async () => (await run.taskRead(owner, task)).change, (c) => ["succeeded", "failed", "outcome_unknown"].includes(c?.merge_state));
  if (change.merge_state !== "succeeded" || !/^[0-9a-f]{40}$/.test(change.merge_sha ?? "")) throw new Error(`the merge ended ${change.merge_state} ${change.merge_reason ?? ""}`);
  task.mergeSha = change.merge_sha;
  say(`     ${task.name}: merged as ${task.mergeSha} after ${seconds} s`);
  await page.reload({ waitUntil: "load", timeout: 60_000 });
  const approved = page.getByRole("list", { name: "Approved, not live yet" });
  await approved.waitFor({ state: "visible", timeout: 60_000 });
  const text = (await approved.innerText()).replace(/\s+/g, " ");
  const gone = !(await page.getByRole("list", { name: "Approved, merge not confirmed yet" }).isVisible().catch(() => false));
  rec("confirming", `After the merge is confirmed, step 1 lists ${task.name} as merged, and no "Confirming merge" row is left`, text.includes(task.title) && text.includes(`merged as ${short(task.mergeSha)}`) && gone, `listed=${text.includes(task.title)} merged-as shown=${text.includes(`merged as ${short(task.mergeSha)}`)} confirming row gone=${gone}`);
  return task;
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
  owner = await newPerson("qa835w-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} ship`;
  room = await owner.createRoom(roomName);
  admin = await newPerson("qa835w-admin");
  {
    const invited = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await admin.must("POST", "/org-invitations/accept", { token: run.secret(invited.token) });
    admin.org = admin.actingOrg = team;
    await run.addPerson(owner, team, admin, "admin", room);
  }
  coder = await run.agentOf(owner, "coder");
  await owner.addAgent(room, coder);
  say(`     owner ${owner.id}; admin ${admin.id}; coder ${coder.id}; organization ${team}; room ${room}`);
  repo = await run.setUpRepository(owner, room, "835w");
  await run.give(owner, coder, "push", room);
  await run.give(owner, admin, "merge", room);
  await owner.must("PUT", `${W()}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room) });
  {
    const published = await publisher.publish(owner, room);
    if (!published.ok) throw new Error(`making the room public: HTTP ${published.status} ${published.code ?? ""}`);
  }
  {
    const on = await admin.must("PUT", `${W()}/release-config`, { enabled: true, expected_version: 0 });
    rec("setup", "Release is on in the public room, with the Preview branch named and no separate Release branch", on.enabled === true && typeof on.preview_branch === "string" && on.release_branch === null, `enabled=${on.enabled} preview branch named=${typeof on.preview_branch === "string"} release branch=${on.release_branch}`);
  }
  // A deploy grant needs a public room (release_needs_public_room), so it is given last.
  await run.give(owner, admin, "deploy", room);

  // ---------------- confirming: the base merge, with the owner's Ship open ----------------
  tasks.base = await run.newTask({ owner, coder, reviewer: admin }, "base", room);
  await changeAndApprove(tasks.base, SITE);
  await step("confirming", "the base merge, watched on Ship", async () => {
    await withPage(owner, DESKTOP, async (page) => {
      await openShip(page);
      const before = await mainText(page);
      rec("setup", "Before any merge, step 1 says nothing approved and merged waits to go live", before.includes("Nothing approved and merged waits to go live."), `shown=${before.includes("Nothing approved and merged waits to go live.")}`);
      await mergeWatching(page, tasks.base);
    });
  });
  if (!tasks.base.mergeSha) throw new Stop("the base task didn't merge, so nothing further can be checked");

  // ---------------- branch: the Release-branch setting in Ship › Settings ----------------
  releaseBranch = `release-${randomBytes(2).toString("hex")}`;
  await step("branch", "the owner sets a separate Release branch in the web app", async () => {
    await withPage(owner, DESKTOP, async (page) => {
      await openShip(page, "settings");
      const panel = page.getByRole("region", { name: "Branches", exact: true });
      await panel.waitFor({ state: "visible", timeout: 60_000 });
      const before = (await panel.innerText()).replace(/\s+/g, " ");
      rec("branch", "Ship › Settings › Branches shows the Preview branch as Ready and the Release branch as the same branch", before.includes("Preview branch") && before.includes(repo.defaultBranch) && before.includes("Same branch") && before.includes("Same as the preview branch"), `same branch shown=${before.includes("Same branch")}`);
      const form = page.getByRole("form", { name: "Release branch name" });
      await clickUntil(panel.getByRole("button", { name: "Use a separate release branch…", exact: true }), form);
      const field = form.getByLabel("Release branch name", { exact: true });
      await field.fill("podster/nope");
      await field.blur();
      const refusedName = await textShows(page, "Names under podster/ are taken", 5_000);
      rec("branch", "The form refuses a name under podster/ before anything is sent", refusedName, `said=${refusedName}`);
      await field.fill(releaseBranch);
      const dialog = page.getByRole("alertdialog");
      await clickUntil(form.getByRole("button", { name: "Continue", exact: true }), dialog);
      const dialogText = (await dialog.innerText()).replace(/\s+/g, " ");
      rec("branch", "The confirm dialog names the new branch, says Podster creates and protects it, and that what's live stays live", dialogText.includes(`Release from ${releaseBranch}?`) && dialogText.includes("protects it") && dialogText.includes("What's live stays live."), `title shown=${dialogText.includes(`Release from ${releaseBranch}?`)}`);
      const setResponse = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith("/release-config") && res.request().method() === "PUT", { timeout: 60_000 });
      await dialog.getByRole("button", { name: `Set up ${releaseBranch}`, exact: true }).click();
      const answer = await setResponse;
      const notice = await textShows(page, `Setting up ${releaseBranch}.`, 30_000);
      rec("branch", "Setting it up from the web app is accepted, and the page says it's setting up", answer.status() === 200 && notice, `PUT release-config ${answer.status()}; notice shown=${notice}`);
      const { value: ready, seconds } = await within(300, "the Release branch's setup", config, (c) => c.branches_state !== "setting_up");
      rec("branch", "Podster sets the Release branch up, and the configuration reads it ready", ready.release_branch === releaseBranch && ready.branches_state === "ready", `state=${ready.branches_state} reason=${ready.branches_reason ?? null} after ${seconds} s; release branch is the new name=${ready.release_branch === releaseBranch}`);
      await openShip(page, "settings");
      const after = (await panel.innerText()).replace(/\s+/g, " ");
      rec("branch", "After a reload, the Release branch row shows the new branch, Ready, and that only Podster's promotions write it", after.includes(releaseBranch) && after.includes("Ready") && after.includes("Only Podster's promotions write this branch.") && (await panel.getByRole("button", { name: `Release from ${repo.defaultBranch} again…`, exact: true }).isVisible()), `promotions line shown=${after.includes("Only Podster's promotions write this branch.")}`);
    });
  });
  if (!releaseBranch || (await config()).release_branch !== releaseBranch || (await config()).branches_state !== "ready") throw new Stop("the Release branch isn't set up, so promotion can't be checked");
  await screensOf(owner, "settings", "Ship › Settings with a separate Release branch");

  // ---------------- promote: a second merge, promoted from step 2 ----------------
  tasks.spanish = await run.newTask({ owner, coder, reviewer: admin }, "spanish", room);
  await changeAndApprove(tasks.spanish, { "site/spanish.html": "<!doctype html>\n<html lang=\"es\"><head><meta charset=\"utf-8\"><title>Hola</title></head><body><h1>Hola</h1></body></html>\n" });
  await step("promote", "the second merge, watched on Ship", async () => {
    await withPage(owner, DESKTOP, async (page) => {
      await openShip(page);
      await mergeWatching(page, tasks.spanish);
    });
  });
  if (!tasks.spanish.mergeSha) throw new Stop("the second task didn't merge, so promotion can't be checked");
  {
    const c = await candidate();
    rec("promote", "Before promotion, the candidate is still the Release branch's head (the base merge), with the second merge only on the Preview branch", c.sha === tasks.base.mergeSha && c.preview_sha === tasks.spanish.mergeSha, `candidate is base=${c.sha === tasks.base.mergeSha} preview head is the second merge=${c.preview_sha === tasks.spanish.mergeSha} state=${c.state}`);
  }
  await screensOf(owner, null, "Ship › Releases with a promotion to make");
  for (const view of [PHONE_LIGHT, PHONE]) {
    await step("screens", `the promote dialog at ${view.name}`, async () => {
      await withPage(owner, view, async (page) => {
        await openShip(page);
        const dialog = page.getByRole("alertdialog");
        await clickUntil(page.getByRole("button", { name: `Promote to ${releaseBranch}`, exact: true }), dialog);
        await screenChecks(page, view, "The promote dialog", '[role="alertdialog"]');
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
        await dialog.waitFor({ state: "hidden", timeout: 10_000 });
      });
    });
  }
  {
    const promotions = (await owner.must("GET", `${W()}/release-promotions`)).promotions ?? [];
    rec("screens", "Opening and cancelling the promote dialog asked for no promotion", promotions.length === 0, `promotions=${promotions.length}`);
  }
  await step("promote", "the owner promotes from step 2", async () => {
    await withPage(owner, DESKTOP, async (page) => {
      await openShip(page);
      const block = page.getByRole("region", { name: "Promote", exact: true });
      await block.waitFor({ state: "visible", timeout: 60_000 });
      const before = (await block.innerText()).replace(/\s+/g, " ");
      rec("promote", "Step 2's promote block says customers get only what's on the Release branch, and offers the promotion", before.includes(`Customers get only what's on ${releaseBranch}.`) && before.includes(`The owner and human admins promote ${repo.defaultBranch} to ${releaseBranch}, as people. A promotion publishes nothing.`), `heading shown=${before.includes(`Customers get only what's on ${releaseBranch}.`)}`);
      const dialog = page.getByRole("alertdialog");
      await clickUntil(block.getByRole("button", { name: `Promote to ${releaseBranch}`, exact: true }), dialog);
      const dialogText = (await dialog.innerText()).replace(/\s+/g, " ");
      rec("promote", "The promote dialog names the Preview branch's head and says nothing goes live now", dialogText.includes(`Promote ${repo.defaultBranch} at ${short(tasks.spanish.mergeSha)} to ${releaseBranch}?`) && dialogText.includes("Nothing goes live now."), `title shown=${dialogText.includes(`at ${short(tasks.spanish.mergeSha)}`)}`);
      const sent = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith("/release-promotions") && res.request().method() === "POST", { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Promote", exact: true }).click();
      const answer = await sent;
      const notice = await textShows(page, `Promoting ${repo.defaultBranch} at ${short(tasks.spanish.mergeSha)} to ${releaseBranch}. Nothing goes live now.`, 30_000);
      rec("promote", "The promotion is accepted from the web app, and the page says so", answer.ok() && notice, `POST release-promotions ${answer.status()}; notice shown=${notice}`);
      const { value: promotions, seconds } = await within(300, "the promotion", async () => (await owner.must("GET", `${W()}/release-promotions`)).promotions ?? [], (list) => list.length > 0 && list[0].state !== "pending");
      const newest = promotions[0];
      tasks.promotion = { id: newest.id, mergeSha: newest.merge_sha };
      run.mask(newest.id, "the promotion");
      const c = await candidate();
      rec("promote", "Podster merges the promotion, and the candidate becomes the promotion's merge commit", newest.state === "merged" && newest.expected_sha === tasks.spanish.mergeSha && c.sha === newest.merge_sha && c.state === "ready", `promotion ${newest.state} ${newest.reason ?? ""} after ${seconds} s; candidate is its merge=${c.sha === newest.merge_sha} state=${c.state}; candidate ${newest.merge_sha}`);
      await openShip(page);
      const after = (await block.innerText()).replace(/\s+/g, " ");
      rec("promote", "After a reload, the promote block says it's promoted, naming the new head as the release candidate", after.includes(`Promoted. ${releaseBranch} is at ${short(newest.merge_sha)}, the release candidate below.`), `promoted line shown=${after.includes("Promoted.")}`);
      const step3 = (await page.getByRole("region", { name: "Release to customers", exact: true }).innerText()).replace(/\s+/g, " ");
      rec("promote", "Step 3's card names the Release branch's head, the two tasks it carries, that it isn't previewed, and offers its preview and release", step3.includes(`From ${releaseBranch} at ${short(newest.merge_sha)}`) && step3.includes("includes 2 tasks") && step3.includes("Not previewed yet.") && step3.includes("Preview the release candidate") && step3.includes("Release to customers"), `source line shown=${step3.includes(`From ${releaseBranch} at ${short(newest.merge_sha)}`)} includes 2 tasks=${step3.includes("includes 2 tasks")} not previewed=${step3.includes("Not previewed yet.")}`);
    });
  });
  if (!tasks.promotion?.mergeSha) throw new Stop("the promotion didn't merge, so the release can't be checked");
  await screensOf(owner, null, "Ship › Releases with a promoted candidate");

  // ---------------- preview: the owner previews the release candidate from step 3 ----------------
  await step("preview", "the owner previews the release candidate", async () => {
    await withPage(owner, DESKTOP, async (page) => {
      await openShip(page);
      const card = page.getByRole("region", { name: "Release to customers", exact: true });
      const dialog = page.getByRole("alertdialog");
      await clickUntil(card.getByRole("button", { name: "Preview the release candidate", exact: true }), dialog);
      const sent = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith("/release-candidate/preview") && res.request().method() === "POST", { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Make preview", exact: true }).click();
      const answer = await sent;
      const notice = await textShows(page, "Asked. The preview keeps serving its current build, if it has one, until the release candidate answers.", 30_000);
      rec("preview", "The candidate's preview is accepted from the web app, and the page says so", answer.ok() && notice, `POST release-candidate/preview ${answer.status()}; notice shown=${notice}`);
      const { value: read, seconds } = await within(4200, "the candidate's preview", async () => (await owner.must("GET", `${W()}/preview`)).preview, (p) => (p?.serving?.commit_sha === tasks.promotion.mergeSha && ["served", "failed"].includes(p.serving.state)) || p?.replacement?.state === "failed");
      const serving = read.serving;
      rec("preview", "The preview serves the release candidate, as a preview of no task", serving?.commit_sha === tasks.promotion.mergeSha && serving.state === "served" && serving.task_id === null && /^bld_/.test(serving.build_id ?? ""), `state=${serving?.state} failure=${serving?.failure_code ?? read.replacement?.failure_code ?? null} task=${serving?.task_id} build=${serving?.build_id ?? null} after ${seconds} s`);
      tasks.preview = serving;
      await openShip(page);
      const step3 = (await card.innerText()).replace(/\s+/g, " ");
      rec("preview", "After a reload, step 3 says the preview shows this build and no longer offers its preview", step3.includes("The preview shows this build.") && !step3.includes("Preview the release candidate"), `shows this build=${step3.includes("The preview shows this build.")}`);
    });
  });
  if (tasks.preview?.state !== "served") throw new Stop("the candidate's preview wasn't served, so the release can't be checked");

  // ---------------- release: the admin asks, the owner approves ----------------
  await step("release", "the admin asks for the release from step 3", async () => {
    await withPage(admin, DESKTOP, async (page) => {
      await openShip(page);
      const card = page.getByRole("region", { name: "Release to customers", exact: true });
      const dialog = page.getByRole("alertdialog");
      await clickUntil(card.getByRole("button", { name: "Release to customers", exact: true }), dialog);
      const dialogText = (await dialog.innerText()).replace(/\s+/g, " ");
      rec("release", "The admin's release dialog names the previewed build and the candidate's commit on the Release branch", dialogText.includes(`build ${tasks.preview.build_id}`) && dialogText.includes(`commit ${short(tasks.promotion.mergeSha)} on ${releaseBranch}`), `build named=${dialogText.includes(tasks.preview.build_id)} commit named=${dialogText.includes(short(tasks.promotion.mergeSha))}`);
      const sent = page.waitForResponse((res) => /\/releases$/.test(new URL(res.url()).pathname) && res.request().method() === "POST", { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Ask to release", exact: true }).click();
      const answer = await sent;
      const notice = await textShows(page, `Asked. ${releaseBranch} at ${short(tasks.promotion.mergeSha)} waits for the owner or an admin to approve it.`, 30_000);
      const list = await releasesList();
      const asked = list.find((r) => r.commit_sha === tasks.promotion.mergeSha && r.state === "awaiting_approval");
      if (asked) tasks.release = asked;
      rec("release", "The request is accepted from the web app, the page says it waits for approval, and the room has that release awaiting approval", answer.ok() && notice && !!asked, `POST releases ${answer.status()}; notice shown=${notice}; awaiting approval=${!!asked}${asked ? ` ${asked.id}` : ""}`);
    });
  });
  if (!tasks.release) throw new Stop("no release awaits approval, so approval can't be checked");
  await screensOf(owner, null, "Ship › Releases with a release waiting for approval");
  await step("release", "the owner approves from the approval card", async () => {
    await withPage(owner, DESKTOP, async (page) => {
      await openShip(page);
      const approvals = page.getByRole("list", { name: "Releases waiting for approval" });
      await approvals.waitFor({ state: "visible", timeout: 60_000 });
      const dialog = page.getByRole("alertdialog");
      await clickUntil(approvals.getByRole("button", { name: /^Approve release of commit / }), dialog);
      const dialogText = (await dialog.innerText()).replace(/\s+/g, " ");
      rec("release", "The approval dialog names the build in full and who asked", dialogText.includes(tasks.preview.build_id) && dialogText.includes("Asked for by"), `build named=${dialogText.includes(tasks.preview.build_id)} asked-by row=${dialogText.includes("Asked for by")}`);
      const sent = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith(`/releases/${tasks.release.id}/approve`), { timeout: 60_000 });
      await dialog.getByRole("button", { name: "Approve", exact: true }).click();
      const answer = await sent;
      rec("release", "The approval is accepted from the web app", answer.ok(), `POST approve ${answer.status()}`);
      const { value: done, seconds } = await within(4200, "the release being served", async () => (await releasesList()).find((r) => r.id === tasks.release.id), (r) => ["served", "failed", "declined"].includes(r?.state));
      rec("release", "The release is served", done?.state === "served", `state=${done?.state} failure=${done?.failure_code ?? null} after ${seconds} s`);
      if (done?.state === "served") {
        const host = (await config()).default_host;
        const markerSeconds = await run.markerNamed(host, tasks.release.id, tasks.promotion.mergeSha, "the live marker");
        rec("release", "The app's marker names the release at the candidate's commit", true, `after ${markerSeconds} s`);
        tasks.live = true;
      }
    });
  });

  // ---------------- live: what Ship shows afterwards ----------------
  if (tasks.live) {
    await step("live", "Ship shows the release live", async () => {
      await withPage(owner, DESKTOP, async (page) => {
        await openShip(page);
        const banner = (await page.getByRole("region", { name: /is live/ }).innerText().catch(() => "")).replace(/\s+/g, " ");
        const text = await mainText(page);
        rec("live", "The live banner says release 1 is live", banner.includes("Release 1 is live"), `banner shown=${banner.length > 0}`);
        rec("live", "Step 3 says nothing is new on the Release branch since the live release, and points to promoting first", text.includes(`Nothing new on ${releaseBranch} since r1.`) && text.includes("promote it from the preview above first"), `promote-first shown=${text.includes(`Nothing new on ${releaseBranch}`)}`);
        rec("live", "Step 1 has nothing approved waiting to go live: the release carried both tasks", text.includes("Nothing approved and merged waits to go live."), `nothing waiting shown=${text.includes("Nothing approved and merged waits to go live.")}`);
      });
    });
    await screensOf(owner, null, "Ship › Releases with the release live");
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
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run, ${n("missed")} not caught; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
