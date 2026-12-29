// The rest of the staging check of an app's plain environment variables (decision 277, docs/spec/APP-ENV.md, stage 1),
// after app-env-staging.mjs, which covered what needs no release. This one releases a static site, so it covers what
// needs one, and the web card's parts left over (docs/app-env-staging-report.md, "Not run"):
//
// - ENV-09: a static release in a room with variables. The approval for a release of a merged commit (its kind not known
//   yet) says a static site gets none; once served, the room records its script as static, Podster bound no store to it,
//   and `getAppEnv`'s `live` says it is static and was given nothing. A rollback to it, whose kind is known, says in the
//   web app's approval card and dialog "App variables: none. A static site gets no variables."; it is then declined in
//   the web app, so it uploads nothing.
// - ENV-05, its first half only, on a static release: a value changed between the request and the approval ends the
//   release `release_env_changed` at the approval, approved in the web app, which says it ended; nothing is uploaded.
//   The half between approval and upload can't be timed from outside, and isn't run.
// - The web card: the preview's "A different value" saved from the web, and Remove (with its confirmation).
// - Ship's release step while a static release is live: once the variables change, it says a static site gets none, so
//   there's nothing new to release. The `live` diff by name is for a live release with code, which this doesn't make.
//
// Not run: ENV-01 and ENV-06 need a live release with code whose answer is read on the content domain, which this
// machine's web filter blocks; ENV-02, ENV-07 and ENV-14 need secrets and APP_ENV_KEY, which is the owner's.
//
//   cd e2e && TMPDIR=<a scratch folder> PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node app-env-staging-rest.mjs
//
// People: 2 takes of staging's test sign-up: the room's owner, who edits the variables and approves in the web app, and
// its admin, who holds the deploy and merge grants, merges the coding agent's task and asks for each release. The coding
// agent, made under the owner, takes none. A 429 stops the run at once and says when the window resets.
//
// Uploads: 2 of the room's 2 an hour: the first release, and the release after the one ended `release_env_changed`
// (which uploads nothing). The rollback is declined, so it uploads nothing.
//
// GitHub: one public repository in podsterdev, made by Podster, which this script can't delete: it prints its name. The
// coding agent pushes with its short-lived token through git (m6-release-run.mjs). The browser is Playwright's Chromium
// with child-env.mjs's environment.
//
// Output: IDs, statuses, codes, variable names, counts and booleans. Values are test strings that stay in memory and are
// checked absent from the output at the end, with every credential.
//
// Clean-up: release switched off in the room (which unpublishes), the room made private, every grant taken back, the
// room deleted, the agent disconnected, every person signed out.

const USAGE = `usage: TMPDIR=<scratch> PODSTER_E2E_SIGNUP_SECRET=... node app-env-staging-rest.mjs

Checks, on staging, the parts of an app's plain environment variables (decision 277, stage 1) that need a release:
ENV-09 (a static release in a room with variables gets none, and the approval says so), the first half of ENV-05 (a
value changed between request and approval ends the release), the web card's preview "A different value" and Remove,
and Ship's release step while a static release is live. Uses 2 test sign-ups, one agent, one room made public, one
podsterdev repository and 2 uploads. Output: IDs, statuses, codes, variable names, counts and booleans; never a value.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`app-env-staging-rest.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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
const RUN = `qaenv2 ${stamp}`;
const run = releaseRun({ signupSecret, options: { setupWait: 300, mergeWait: 300, releaseWait: 420, takedownWait: 180 }, runName: RUN, workPrefix: "podster-app-env-rest-" });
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
const WAITING = 'ul[aria-label="Releases waiting for approval"]';
async function openShip(page, section = null) {
  const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/ship${section ? `?section=${section}` : ""}`, { waitUntil: "load", timeout: 60_000 });
  await page.locator("main").first().waitFor({ state: "visible", timeout: 60_000 });
  if (section === "settings") await page.locator(CARD).waitFor({ state: "visible", timeout: 60_000 });
  await hydrated(page);
  return answer?.status();
}
const STATIC_NONE = "App variables: none. A static site gets no variables.";
const STATIC_ENV = "The app's variables changed, but a static site gets none, so there's nothing new to release.";
const APPROVAL_ENDED = "Podster checked this release again and it can't go ahead, so it has ended. Nothing was published.";
/** The text of the approval card whose Approve button is `approveLabel`, and of its approve dialog, opened and cancelled. */
async function cardAndDialog(page, approveLabel) {
  const approve = page.locator(WAITING).getByRole("button", { name: approveLabel, exact: true });
  await approve.waitFor({ state: "visible", timeout: 60_000 });
  const card = page.locator(`${WAITING} > li`).filter({ has: page.getByRole("button", { name: approveLabel, exact: true }) });
  const cardText = await card.innerText();
  await approve.click();
  const dialog = page.getByRole("alertdialog");
  await dialog.waitFor({ state: "visible", timeout: 15_000 });
  const dialogText = await dialog.innerText();
  return { card, approve, dialog, cardText, dialogText };
}

// ======================================================================================================================
let stopped = null;
const NAMES = ["QA_GREETING", "QA_REGION"];
let R1, R2, R3, RB;
try {
  // ---------------- setup ----------------
  await run.preflight();
  owner = await newPerson("qaenv2-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} shop`;
  room = await owner.createRoom(roomName);
  admin = await newPerson("qaenv2-admin");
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

  // ---------------- ENV-09: the first release, its approval, and what was bound ----------------
  await step("ENV-09", "the first release of a static site in a room with variables", async () => {
    const asked = await askRelease();
    if (!asked.ok) throw new Stop(`asking for the first release: ${asked.status} ${asked.code ?? ""}`);
    R1 = asked.body.id;
    say(`     release 1: ${R1}`);
    const view = await approvalOf(R1);
    rec("ENV-09", "API: the approval of a merged commit's release, kind not known yet, has env_static null and names both variables as added", view?.env_static === null && sameNames(view?.env_changes?.added, NAMES) && (view?.env_changes?.changed ?? []).length === 0 && typeof view?.env_version === "number", `env_static=${view?.env_static} added=${(view?.env_changes?.added ?? []).join(",")} changed=${(view?.env_changes?.changed ?? []).length} env_version=${view?.env_version}`);
    await withPage(owner, async (page) => {
      const status = await openShip(page);
      const commit = task.mergeSha.slice(0, 12);
      const { dialog, cardText, dialogText } = await cardAndDialog(page, `Approve release of commit ${commit}`);
      const words = `App variables: this release adds ${NAMES.join(", ")}, if it carries code; a static site gets none.`;
      const leaks = values.filter((v) => cardText.includes(v) || dialogText.includes(v)).length;
      rec("ENV-09", "Web (owner, Ship): the card and the approve dialog say the release adds both variables if it carries code, and that a static site gets none; no value shown", status === 200 && cardText.includes(words) && dialogText.includes(words) && leaks === 0, `page=${status} card says it=${cardText.includes(words)} dialog says it=${dialogText.includes(words)} values shown=${leaks}`);
      await dialog.getByRole("button", { name: "Approve", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: 30_000 });
    }).catch(async (error) => {
      // The web check failed: it is recorded, and the release is approved over the API so the rest can run.
      rec("ENV-09", "Web (owner, Ship): the first release's card and approve dialog", false, `error: ${cause(error).slice(0, 200)}`);
      if ((await releaseOf(R1))?.state === "awaiting_approval") await owner.dash("POST", `${W()}/releases/${R1}/approve`, { env_version: view?.env_version });
    });
    const served = await settledRelease(R1);
    const app = await owner.dash("GET", `${W()}/app`);
    const env = await envRead();
    const live = env.body?.live;
    rec("ENV-09", "Approved in the web app, the release is served; getRoomApp records its script static, live, with no store bound", served?.state === "served" && app.ok && app.body?.live === true && app.body?.release_id === R1 && app.body?.kind === "static" && app.body?.store?.exists === false, `state=${served?.state} ${served?.failure_code ?? ""} app=${app.status} live=${app.body?.live} release matches=${app.body?.release_id === R1} kind=${app.body?.kind} store exists=${app.body?.store?.exists}`);
    rec("ENV-09", "getAppEnv's live part, for the owner: the live release is static and was given nothing (no change named), at the version it was asked under", live?.static === true && live?.env_version === view?.env_version && live?.changes && ["added", "changed", "removed"].every((k) => (live.changes[k] ?? []).length === 0), `static=${live?.static} env_version=${live?.env_version} (asked ${view?.env_version}) changes=${JSON.stringify(live?.changes ?? null)}`);
  });
  if (!R1 || (await releaseOf(R1))?.state !== "served") throw new Stop("the first release wasn't served, so nothing after it can be shown");

  // ---------------- the web: "A different value" for previews, saved; and ENV-05's first half ----------------
  const edited = testValue("web");
  const editedPreview = testValue("web-preview");
  await step("ENV-05", "a value changed between request and approval", async () => {
    const asked = await askRelease();
    if (!asked.ok) throw new Error(`asking for the second release: ${asked.status} ${asked.code ?? ""}`);
    R2 = asked.body.id;
    say(`     release 2: ${R2}`);
    const before = await approvalOf(R2);
    // The change, made in the web app: QA_GREETING's live value and a different value in previews.
    await withPage(owner, async (page) => {
      const status = await openShip(page, "settings");
      const cardEl = page.locator(CARD);
      await cardEl.getByRole("button", { name: `Edit ${NAMES[0]}`, exact: true }).click();
      const form = cardEl.getByRole("form", { name: `Edit ${NAMES[0]}` });
      await form.waitFor({ state: "visible", timeout: 15_000 });
      await form.getByLabel("Value on the live site", { exact: true }).fill(edited);
      await form.getByRole("button", { name: "A different value", exact: true }).click();
      await form.getByLabel("Value in previews", { exact: true }).fill(editedPreview);
      await form.getByRole("button", { name: "Save", exact: true }).click();
      await cardEl.getByText("Saved. The live site gets it with the next release.").waitFor({ state: "visible", timeout: 30_000 });
      const read = await envRead();
      const now = (read.body?.variables ?? []).find((v) => v.name === NAMES[0]);
      rec("web", "Web (owner, 1440x900 light): Edit › A different value › Value in previews › Save says Saved; the API reads the new live value, previews 'different' with the new preview value, set by the owner", status === 200 && now?.value === edited && now?.preview?.mode === "different" && now?.preview?.value === editedPreview && now?.set_by === owner.id && read.body?.version > before?.env_version, `page=${status} live matches=${now?.value === edited} preview mode=${now?.preview?.mode} preview matches=${now?.preview?.value === editedPreview} version ${before?.env_version} -> ${read.body?.version}`);
    });
    const after = await approvalOf(R2);
    // The live release is static, so it was given nothing: against it, every variable is added, none changed.
    rec("ENV-05", "API: after the change, the waiting release still names the version it was asked under; against the static live release, which was given nothing, both variables are added and none changed", after?.env_version === before?.env_version && sameNames(after?.env_changes?.added, NAMES) && (after?.env_changes?.changed ?? []).length === 0, `env_version=${after?.env_version} (asked ${before?.env_version}) changed=${(after?.env_changes?.changed ?? []).join(",")} added=${(after?.env_changes?.added ?? []).join(",")}`);
    await withPage(owner, async (page) => {
      await openShip(page);
      const { dialog } = await cardAndDialog(page, `Approve release of commit ${task.mergeSha.slice(0, 12)}`);
      await dialog.getByRole("button", { name: "Approve", exact: true }).click();
      const ended = page.getByText(APPROVAL_ENDED);
      await ended.waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
      const said = await ended.isVisible();
      const r = await releaseOf(R2);
      const live = await owner.dash("GET", `${W()}/app`);
      rec("ENV-05", "Web (owner): approving it ends the release failed release_env_changed and the card says it ended and nothing was published; release 1 is still the live one (nothing uploaded)", said && r?.state === "failed" && r?.failure_code === "release_env_changed" && live.body?.release_id === R1, `card says ended=${said} state=${r?.state} failure=${r?.failure_code ?? "none"} live is release 1=${live.body?.release_id === R1}`);
    }).catch(async (error) => {
      rec("ENV-05", "Web (owner): approving the release after the change", false, `error: ${cause(error).slice(0, 200)}`);
    });
    // Whatever happened above, a release still waiting is declined, so the next request isn't release_pending.
    if ((await releaseOf(R2))?.state === "awaiting_approval") await owner.dash("POST", `${W()}/releases/${R2}/decline`, {});
  });

  // ---------------- a second upload, then a rollback to the first: its kind is known ----------------
  await step("ENV-09", "a rollback to the static release", async () => {
    if (R2 && (await releaseOf(R2))?.state === "awaiting_approval") await owner.dash("POST", `${W()}/releases/${R2}/decline`, {});
    const asked = await askRelease();
    if (!asked.ok) throw new Error(`asking for the third release: ${asked.status} ${asked.code ?? ""}`);
    R3 = asked.body.id;
    say(`     release 3: ${R3}`);
    const view = await approvalOf(R3);
    const approved = await owner.dash("POST", `${W()}/releases/${R3}/approve`, { env_version: view?.env_version });
    const served = await settledRelease(R3);
    const first = await releaseOf(R1);
    rec("ENV-09", "A release under the new version, approved with its env_version, is served; release 1 is replaced", approved.ok && served?.state === "served" && first?.state === "replaced", `approve=${approved.status} ${approved.code ?? ""} state=${served?.state} ${served?.failure_code ?? ""} release 1=${first?.state}`);
    if (served?.state !== "served") return;
    const back = await admin.dash("POST", `${W()}/releases/${R1}/rollback`, {}, { idempotencyKey: key() });
    RB = back.body?.id;
    say(`     rollback: ${RB ?? "none"}`);
    const rbView = RB ? await approvalOf(RB) : null;
    rec("ENV-09", "API: the rollback to the static release has env_static true and names no change", back.ok && rbView?.env_static === true && ["added", "changed", "removed"].every((k) => (rbView?.env_changes?.[k] ?? []).length === 0), `rollback=${back.status} ${back.code ?? ""} env_static=${rbView?.env_static} changes=${JSON.stringify(rbView?.env_changes ?? null)} rollback_env names=${(rbView?.rollback_env?.names ?? []).length}`);
    if (!RB) return;
    await withPage(owner, async (page) => {
      const status = await openShip(page);
      const { dialog, cardText, dialogText } = await cardAndDialog(page, `Approve going back to commit ${task.mergeSha.slice(0, 12)}`);
      rec("ENV-09", `Web (owner, Ship): the rollback's card and its approve dialog both say "${STATIC_NONE}"`, status === 200 && cardText.includes(STATIC_NONE) && dialogText.includes(STATIC_NONE), `page=${status} card=${cardText.includes(STATIC_NONE)} dialog=${dialogText.includes(STATIC_NONE)}`);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: 15_000 });
      await page.locator(WAITING).getByRole("button", { name: `Decline going back to commit ${task.mergeSha.slice(0, 12)}`, exact: true }).click();
      const decline = page.getByRole("alertdialog");
      await decline.waitFor({ state: "visible", timeout: 15_000 });
      await decline.getByRole("button", { name: "Decline", exact: true }).click();
      await decline.waitFor({ state: "hidden", timeout: 30_000 });
    });
    const declined = await until(30, () => releaseOf(RB), (r) => r?.state === "declined");
    const app = await owner.dash("GET", `${W()}/app`);
    rec("ENV-09", "Declined in the web app: the rollback ends declined, nothing uploaded, release 3 still live and static", declined?.state === "declined" && app.body?.release_id === R3 && app.body?.kind === "static", `state=${declined?.state} live is release 3=${app.body?.release_id === R3} kind=${app.body?.kind}`);
  });

  // ---------------- the web: Remove, and Ship's release step while a static release is live ----------------
  await step("web", "Remove in the web app", async () => {
    await withPage(owner, async (page) => {
      const status = await openShip(page, "settings");
      const cardEl = page.locator(CARD);
      const row = cardEl.locator("li").filter({ hasText: NAMES[1] });
      await row.getByRole("button", { name: "Remove", exact: true }).click();
      const confirm = page.getByRole("alertdialog");
      await confirm.waitFor({ state: "visible", timeout: 15_000 });
      const asks = (await confirm.innerText()).includes(`Remove ${NAMES[1]}?`);
      await confirm.getByRole("button", { name: "Remove the variable", exact: true }).click();
      await cardEl.getByText("Removed. Scripts already released keep it until the next release.").waitFor({ state: "visible", timeout: 30_000 });
      const read = await envRead();
      const gone = !(read.body?.variables ?? []).some((v) => v.name === NAMES[1]);
      const rowGone = (await cardEl.getByText(NAMES[1], { exact: true }).count()) === 0;
      rec("web", "Web (owner, 1440x900 light): Remove › the confirmation names the variable › Remove the variable says Removed; the row and the API read no longer have it", status === 200 && asks && gone && rowGone && (read.body?.variables ?? []).length === 1, `page=${status} confirmation names it=${asks} API gone=${gone} row gone=${rowGone} variables=${(read.body?.variables ?? []).length}`);
    });
  });
  await step("ship", "Ship's release step while a static release is live", async () => {
    const env = await envRead();
    const live = env.body?.live;
    rec("ship", "API: with a static release live and the variables changed since, getAppEnv's live part says static, at an older version, with no change named", live?.static === true && env.body?.version > live?.env_version && ["added", "changed", "removed"].every((k) => (live?.changes?.[k] ?? []).length === 0), `static=${live?.static} set version=${env.body?.version} live version=${live?.env_version} changes=${JSON.stringify(live?.changes ?? null)}`);
    await withPage(owner, async (page) => {
      const status = await openShip(page);
      const said = page.getByText(STATIC_ENV);
      await said.waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
      const shown = await said.isVisible();
      const diff = await page.locator('ul[aria-label="Variable changes"]').count();
      // Staging has previews on. Before PR 1402, Ship asked for a preview of work already live ("Make a preview of the
      // approved work first."), which never reaches the static notice; from PR 1402 it says nothing new, with the static
      // notice where the variables changed. A page still asking for a preview is recorded as waiting on 1402's deploy.
      const nothingNew = await page.getByText("Nothing new to release. Customers have everything approved so far.").isVisible();
      const askedPreview = await page.getByText("Make a preview of the approved work first.").isVisible();
      const preview = await owner.dash("GET", `${W()}/preview`);
      const seen = `page=${status} static notice=${shown} nothing new=${nothingNew} asks for a preview=${askedPreview} preview read=${preview.status} preview=${preview.body?.preview === null ? "none" : "present"} variable-change lists=${diff}`;
      if (!shown && askedPreview) rec("ship", "Web (owner, Ship › Releases): the static notice", null, `waiting on PR 1402's deploy: Ship still asks for a preview of work already live; ${seen}`);
      else rec("ship", "Web (owner, Ship › Releases): the release step says the variables changed but a static site gets none, so there's nothing new to release, and lists no variable change", status === 200 && shown && diff === 0, seen);
    });
  });

  // ---------------- not run here ----------------
  for (const [id, name, why] of [
    ["ENV-01", "Owner adds a plain variable and releases an app that returns it", "needs a live release with code whose answer is read on the content domain, which this machine's web filter blocks; no code release was made"],
    ["ENV-05", "A value change between approval and upload", "the window between approval and upload can't be timed from outside"],
    ["ENV-06", "A value change with no release leaves the live app's old value", "needs a live release with code, read on the content domain"],
    ["ship", "Ship's live diff by name", "shown only while a release with code is live"],
    ["ENV-02", "A secret canary appears nowhere", "secrets need APP_ENV_KEY, the owner's"],
    ["ENV-07", "A preview reading a secret", "secrets need APP_ENV_KEY, the owner's"],
    ["ENV-14", "An idempotent retry with a different secret value", "secrets need APP_ENV_KEY, the owner's"],
  ]) rec(id, name, null, why);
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
