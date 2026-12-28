// Staging check of the "answered version" fixes (PRs 1376, 1379, 1382 and 1383; issue 1380), which no staging check had
// looked at. After a change of ours, the page's read stays behind until `router.refresh` lands. Before the fixes, a second
// change sent from the page then carried the old version and was refused as stale, although nobody else had changed
// anything. A change by someone else must still be refused as a conflict, and nothing may be overwritten.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node answered-version-staging.mjs
//
// People: two takes of staging's test sign-up, stopped at once on a 429 with the window's reset time. The owner O makes an
// organization and one room; A, a person of that organization, is the room's member, and O makes them an admin in the
// Team check. Everything in the web is O's; A's changes go through the API, as a second person working at the same time.
//
// "Two in a row": O makes two changes of their own in one page load, with no reload between them. To make sure the second
// is sent before the first one's refresh lands, which is the case the fixes are for, the page's React Server Component
// requests (the `RSC: 1` fetches `router.refresh` sends) are held for HOLD_MS while the pair runs, and each check says how
// many refreshes were still held when the second command was sent. Each command's answer is read from the network
// (status and error code only), the page is searched for a conflict message, and the record is read back from the API.
//
// "Someone else": O's page is loaded, A changes the record through the API, then O makes a change from the page. Exactly
// one conflict message must show, O's command must be refused 409, and the read-back must show A's change, not O's.
//
// - Team: Coordinator access for A, then Make admin (two in a row); A changes the tags, then O's Remove admin (an
//   authority command) is refused.
// - Overview: three tags, then the goal (four in a row); a tag added and removed at once; A changes the goal, then O's
//   new tag is refused.
// - Settings: the Cycles switch, then the Design switch (two in a row); the Testing switch flipped twice (it must end
//   where it started); two Runner rules edits in Rules (both kept); A turns Testing on, then O's Deliverables switch is refused; A changes the goal, then O's Make
//   public (visibility, an authority command, naming the preview's hash) is refused.
// - Release (Settings, Code and releases): Switch release on, then Switch release off (two in a row). Needs a ready managed
//   repository and a public room, so the run asks for a podsterdev repository (it stays on GitHub) and makes the room
//   public through the API.
// - Ship, Branches: A switches release off, then O's separate release branch is refused (so no branch setup ever starts).
// - Design, Who can open it: Anyone with the link, then Room only (two in a row); A makes the Demo public, then O's
//   change is refused.
// - Ideas: A's idea, rejected by O through the API: Archive, then Restore (two in a row); A erases its text, then O's
//   Archive is refused ("Someone decided first").
// - Decisions: Accept, Deprecate, then Archive (three in a row); A accepts a second one, then O's Reject is refused.
// - Cycles (Board): Edit the goal, then End cycle (two in a row); A edits a second cycle's goal, then O's edit is refused.
// - cleanup: release off, the Demo Room only, the room private and deleted, every person signed out. The repository stays
//   on GitHub; its name is printed.
//
// Output: IDs, statuses, codes, counts and booleans only; every credential is scrubbed and checked absent at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node answered-version-staging.mjs

Checks the answered-version fixes on staging (PRs 1376, 1379, 1382, 1383): on Team, Overview, Settings, Release, Ship's
Branches, Design's Demo access, Ideas, Decisions and Cycles, a second change of the owner's own, sent before the first
one's refresh lands (the page's RSC refreshes are held), succeeds with no conflict; and a change someone else made
between the owner's read and the owner's change is refused with exactly one conflict message, and nothing is
overwritten. Uses two new test people (stopping at once on a 429, with the reset time) and one managed public podsterdev
repository, which stays on GitHub afterwards. Clean-up switches release off, makes the Demo Room only and the room
private, deletes the room and signs the people out. Output: IDs, statuses, codes, counts and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`answered-version-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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

const { sleep, Person } = await import("./lib.mjs");
const { cause, releaseRun } = await import("./m6-release-run.mjs");
const { STAGING_APP } = await import("./m8-preview-staging-lib.mjs");
const { RoomPublisher } = await import("./room-publisher.mjs");
const { childEnv } = await import("./child-env.mjs");

/** How long each RSC refresh is held while a pair of changes runs: longer than the second change takes to send. */
const HOLD_MS = 8000;
/** How long after an answer the page is searched for conflict messages. */
const SETTLE_MS = 1500;
const options = { setupWait: 300, mergeWait: 300, releaseWait: 900, takedownWait: 150 };
const RUN = `QA answered ${new Date().toISOString().slice(0, 16)}`;
const run = releaseRun({ signupSecret, options, runName: RUN, workPrefix: "podster-qa-answered-" });
const { say, secret } = run;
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

// ---- people ----
let signUps = 0;
/**
 * A new test person, from staging's test sign-up, as invites-887-staging.mjs takes one. It isn't retried on a 429: the
 * limit is a 24-hour window from its first sign-up, and a refused request doesn't count, so the run stops at once and
 * says when the window resets, from the answer's Retry-After. Nothing of the answer but its status and that header is
 * printed, and its session is scrubbed from the output and signed out at the end.
 */
async function newPerson(label) {
  signUps++;
  const res = await run.target.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${signupSecret}` }, retry: false });
  if (res.status === 429) {
    signUps--;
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
  for (const value of [cookie, ...cookie.split("; ").map((part) => part.slice(part.indexOf("=") + 1)).filter((value) => value.length >= 16)]) secret(value);
  run.sessions.push(cookie);
  const made = await Person.fromCookie(run.target, label, cookie);
  run.leftBehind.push(`${label} ${made.id}`);
  return made;
}

// ---- the run's state ----
let owner, admin, team, room, roomName;
let releaseTouched = false;
let demoTouched = false;
const R = () => `/v1/workspaces/${room}`;
const roomRead = () => owner.must("GET", R());
const pv = () => owner.policyVersion(room);
const pvA = () => admin.policyVersion(room);
const ids = {};

// ---- the web app ----
let browser = null;
/**
 * A page signed in as `who`, its RSC refreshes held while `hold.on`, and every room command's answer noted: method, the
 * path's last segment, status, error code, and how many refreshes were held when it was sent.
 */
async function withPage(who, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
  const hold = { on: false, pending: 0, held: 0 };
  const sentWith = new WeakMap();
  try {
    const host = new URL(STAGING_APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: team, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    await context.route("**/*", async (route) => {
      if (hold.on && route.request().headers()["rsc"] === "1") {
        hold.pending++;
        hold.held++;
        await sleep(HOLD_MS);
        hold.pending--;
      }
      await route.continue().catch(() => {});
    });
    const page = await context.newPage();
    page.on("request", (request) => {
      if (request.method() !== "GET" && new URL(request.url()).pathname.startsWith("/api/v1/workspaces/")) sentWith.set(request, hold.pending);
    });
    return await fn(page, { hold, sentWith });
  } finally {
    await context.close().catch(() => {});
  }
}
/** Every control on the page has React's props: parts hydrate at different times. */
async function hydrated(page) {
  await page.waitForFunction(() => [...document.querySelectorAll("a[href], button, input, textarea, select")].every((element) => Object.keys(element).some((name) => name.startsWith("__reactProps"))), null, { timeout: 60_000 });
}
async function open(page, path) {
  const answer = await page.goto(`${STAGING_APP}${path}`, { waitUntil: "load", timeout: 60_000 });
  if (answer?.status() !== 200) throw new Error(`${path.replace(room, "<room>")} answered ${answer?.status()}`);
  await hydrated(page);
  await page.waitForTimeout(500);
}
/** The next answer to a room command of `method` whose path matches `re`: status, error code, refreshes held when sent. */
function command(page, ctl, method, re) {
  return page
    .waitForResponse((r) => r.request().method() === method && re.test(new URL(r.url()).pathname), { timeout: 45_000 })
    .then(async (r) => {
      let code = null;
      try {
        code = JSON.parse(await r.text())?.error?.code ?? null;
      } catch {
        code = null;
      }
      return { status: r.status(), code, heldAtSend: ctl.sentWith.get(r.request()) ?? 0 };
    });
}
const said = (answer) => (answer ? `${answer.status}${answer.code ? ` ${answer.code}` : ""}` : "no answer");
// Every form's conflict wording (commands.tsx, feature-toasts.tsx, visibility-model.ts STALE_PREVIEW, release-model.ts,
// branches-model.ts, design-controls.tsx, ideas/idea-sheet.tsx, decision-view.tsx, cycles-model.ts).
const CONFLICT = /changed while you were|changed since you|Someone decided first|Someone changed this/;
/** Visible conflict messages on the page: the innermost element holding the words, each counted once. */
const conflictsShown = (page) =>
  page.evaluate((source) => {
    const re = new RegExp(source);
    const visible = (e) => {
      const box = e.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && getComputedStyle(e).visibility !== "hidden";
    };
    return [...document.querySelectorAll("body *")].filter((e) => re.test(e.textContent ?? "") && ![...e.children].some((c) => re.test(c.textContent ?? "")) && visible(e)).length;
  }, CONFLICT.source);
const confirmIn = (page, name) => page.getByRole("alertdialog").getByRole("button", { name, exact: true }).click({ timeout: 30_000 });

/**
 * Two (or more) changes of O's own in one page load: holds the page's refreshes, runs each `act` with its command watched,
 * the next at once after the last's answer. Answers each command's answer and the conflict messages shown after.
 */
async function inARow(page, ctl, changes) {
  const answers = [];
  ctl.hold.on = true;
  try {
    for (const { method, re, act } of changes) {
      const answer = command(page, ctl, method, re);
      await act();
      answers.push(await answer.catch(() => null));
    }
    await page.waitForTimeout(SETTLE_MS);
    return { answers, conflicts: await conflictsShown(page) };
  } finally {
    ctl.hold.on = false;
  }
}
const allOk = (answers) => answers.length > 0 && answers.every((a) => a?.status === 200);
const secondHeld = (answers) => answers.slice(1).every((a) => (a?.heldAtSend ?? 0) >= 1);
const pairLine = (answers, conflicts) => `answers=${answers.map(said).join(",")} refreshes held at each later send=${answers.slice(1).map((a) => a?.heldAtSend ?? "?").join(",")} conflict messages=${conflicts}`;

/** Someone else first: `before` (A, through the API) after O's page loaded, then O's `act`. Answers O's answer and the messages. */
async function afterSomeoneElse(page, ctl, { before, method, re, act }) {
  const theirs = await before();
  // Without someone else's change there's nothing to be refused, and O's change would really happen (run 2 started a
  // release branch setup this way), so O doesn't act.
  if (!theirs?.ok) return { theirs, mine: null, conflicts: await conflictsShown(page) };
  const answer = command(page, ctl, method, re);
  await act();
  const mine = await answer.catch(() => null);
  await page.waitForTimeout(SETTLE_MS);
  return { theirs, mine, conflicts: await conflictsShown(page) };
}
const refusedOnce = ({ mine, conflicts }) => mine?.status === 409 && conflicts === 1;
const raceLine = ({ theirs, mine, conflicts }) => `A's change ${theirs.status}${theirs.code ? ` ${theirs.code}` : ""}, O's ${said(mine)}, conflict messages=${conflicts}`;

const today = (zoneToday) => zoneToday ?? new Date().toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ======================================================================================================================
let stopped = null;
try {
  await run.preflight();

  // ---------------- setup ----------------
  owner = await newPerson("O, the room's owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} room`;
  room = await owner.createRoom(roomName);
  say(`     organization ${team}; room ${room}`);
  admin = await newPerson("A, the room's member, then admin");
  {
    const invited = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await admin.must("POST", "/org-invitations/accept", { token: secret(invited.token) });
    admin.org = admin.actingOrg = team;
    await run.addPerson(owner, team, admin, "member", room);
  }
  say(`     A ${admin.id}`);

  await step("setup", "person review, Ideas, an idea, decisions", async () => {
    const policy = await owner.dash("PUT", `${R()}/review-policy`, { require_person: true, policy_version: await pv() });
    const ideasOn = await owner.dash("PUT", `${R()}/ideas/settings`, { policy_version: await pv(), enabled: true });
    const idea = await admin.dash("POST", `${R()}/ideas`, { title: `${RUN} idea`, description: "Cache the build." }, { retry: false });
    const rejected = idea.ok ? await owner.dash("POST", `${R()}/ideas/${idea.body.id}/reject`, { version: idea.body.version }, { retry: false }) : idea;
    ids.idea = idea.body?.id;
    const body = (n) => ({ title: `${RUN} decision ${n}`, category: "product", context: "Which way the room goes.", outcome: "This way.", rationale: "It's simpler.", consequences: "None we know." });
    const d1 = await owner.dash("POST", `${R()}/decisions`, body(1));
    const d2 = await owner.dash("POST", `${R()}/decisions`, body(2));
    ids.d1 = d1.body?.id;
    ids.d2 = d2.body?.id;
    const ok = policy.ok && ideasOn.ok && idea.ok && rejected.ok && d1.ok && d2.ok;
    rec("setup", "Person review on; Ideas on; A's idea, rejected by O; two proposed decisions, complete", ok, `review ${policy.status} ideas ${ideasOn.status} idea ${idea.status} reject ${rejected.status} ${rejected.code ?? ""} decisions ${d1.status},${d2.status}; idea ${ids.idea} decisions ${ids.d1} ${ids.d2}`);
    if (!ok) throw new Stop("the room's setup failed");
  });

  await step("setup", "repository", async () => {
    const repo = await run.setUpRepository(owner, room, "qaav");
    rec("setup", "A managed public podsterdev repository is ready", !!repo?.full, `repository ${repo?.full}`);
  });

  // ---------------- Team ----------------
  await step("team", "two in a row", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/team`);
      const { answers, conflicts } = await inARow(page, ctl, [
        { method: "PUT", re: /\/members\/[^/]+\/access$/, act: () => page.locator('select[aria-label^="Access for"]').selectOption("coordinator") },
        {
          method: "POST",
          re: /\/members\/[^/]+\/role$/,
          act: async () => {
            await page.getByRole("button", { name: "Make admin", exact: true }).click();
            await confirmIn(page, "Make admin");
          },
        },
      ]);
      const read = await roomRead();
      const row = (read.members ?? []).find((m) => m.principal_id === admin.id);
      rec("team", "Team: Coordinator access for A, then Make admin, in one page load: both saved, no conflict", allOk(answers) && conflicts === 0 && secondHeld(answers) && row?.role === "admin", `${pairLine(answers, conflicts)}; A's role=${row?.role}`);
    });
  });
  // The someone-else checks need A to be an admin, whatever the web check did: a page that never loaded mustn't leave A a
  // member, whose changes are refused not_allowed and so test nothing (run 2, 2026-12-26).
  {
    const row = ((await roomRead()).members ?? []).find((m) => m.principal_id === admin.id);
    if (row?.role !== "admin") {
      const made = await owner.dash("POST", `${R()}/members/${admin.id}/role`, { role: "admin", policy_version: await pv() });
      say(`     A made admin through the API instead: ${made.status} ${made.code ?? ""}`);
      if (!made.ok) throw new Stop("A couldn't be made an admin, so no someone-else check would mean anything");
    }
  }
  await step("team", "someone else", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/team`);
      const race = await afterSomeoneElse(page, ctl, {
        before: async () => admin.dash("PUT", `${R()}/tags`, { tags: ["by-admin"], policy_version: await pvA() }),
        method: "POST",
        re: /\/members\/[^/]+\/role$/,
        act: async () => {
          await page.getByRole("button", { name: "Remove admin", exact: true }).click();
          await confirmIn(page, "Remove admin");
        },
      });
      const read = await roomRead();
      const row = (read.members ?? []).find((m) => m.principal_id === admin.id);
      rec("team", "Team, someone else: A changes the tags, then O's Remove admin (an authority command) is refused with one conflict message; A stays admin, A's tags stay", race.theirs.ok && refusedOnce(race) && row?.role === "admin" && JSON.stringify(read.tags) === JSON.stringify(["by-admin"]), `${raceLine(race)}; A's role=${row?.role} tags=${(read.tags ?? []).length}`);
    });
  });

  // ---------------- Overview ----------------
  await step("overview", "three in a row", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/overview`);
      const tag = (name) => async () => {
        const box = page.getByRole("textbox", { name: "New tag" });
        await box.fill(name);
        await box.press("Enter");
      };
      const { answers, conflicts } = await inARow(page, ctl, [
        { method: "PUT", re: /\/tags$/, act: tag("alpha") },
        { method: "PUT", re: /\/tags$/, act: tag("beta") },
        { method: "PUT", re: /\/tags$/, act: tag("gamma") },
        {
          method: "PUT",
          re: /\/brief$/,
          act: async () => {
            await page.getByRole("button", { name: /^Edit goal/ }).click();
            await page.getByRole("textbox", { name: "Goal" }).fill("Cache the build");
            await page.getByRole("form", { name: "Edit goal" }).getByRole("button", { name: "Save", exact: true }).click();
          },
        },
      ]);
      const read = await roomRead();
      const tags = read.tags ?? [];
      const all = ["by-admin", "alpha", "beta", "gamma"].every((t) => tags.includes(t));
      rec("overview", "Overview: three tags, then the goal, in one page load: all four saved, no conflict", allOk(answers) && conflicts === 0 && secondHeld(answers) && read.goal === "Cache the build", `${pairLine(answers, conflicts)}; goal saved=${read.goal === "Cache the build"}`);
      rec("overview", "Overview: each tag keeps the ones before (the tags read back hold by-admin, alpha, beta and gamma)", all, `tags read back=${JSON.stringify(tags)}`);
    });
  });
  await step("overview", "add then remove a tag", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/overview`);
      const before = (await roomRead()).tags ?? [];
      const { answers, conflicts } = await inARow(page, ctl, [
        {
          method: "PUT",
          re: /\/tags$/,
          act: async () => {
            const box = page.getByRole("textbox", { name: "New tag" });
            await box.fill("delta");
            await box.press("Enter");
          },
        },
        { method: "PUT", re: /\/tags$/, act: () => page.getByRole("button", { name: "Remove tag delta", exact: true }).click({ timeout: 15_000 }) },
      ]);
      const tags = (await roomRead()).tags ?? [];
      rec("overview", "Overview: add a tag, then remove it at once, in one page load: both saved, no conflict, and the list is what it was before (nothing else lost, no delta)", allOk(answers) && conflicts === 0 && secondHeld(answers) && JSON.stringify(tags) === JSON.stringify(before), `${pairLine(answers, conflicts)}; tags before=${JSON.stringify(before)} after=${JSON.stringify(tags)}`);
    });
  });
  await step("overview", "someone else", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/overview`);
      const before = (await roomRead()).tags ?? [];
      const race = await afterSomeoneElse(page, ctl, {
        before: async () => admin.dash("PUT", `${R()}/brief`, { goal: "A's goal", policy_version: await pvA() }),
        method: "PUT",
        re: /\/tags$/,
        act: async () => {
          const box = page.getByRole("textbox", { name: "New tag" });
          await box.fill("epsilon");
          await box.press("Enter");
        },
      });
      const read = await roomRead();
      rec("overview", "Overview, someone else: A changes the goal, then O's new tag is refused with one conflict message; A's goal and the tags stay", race.theirs.ok && refusedOnce(race) && read.goal === "A's goal" && JSON.stringify(read.tags) === JSON.stringify(before), `${raceLine(race)}; goal is A's=${read.goal === "A's goal"} tags unchanged=${JSON.stringify(read.tags) === JSON.stringify(before)}`);
    });
  });

  // ---------------- Settings ----------------
  await step("settings", "two in a row", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/settings`);
      const { answers, conflicts } = await inARow(page, ctl, [
        { method: "PUT", re: /\/planning$/, act: () => page.getByRole("switch", { name: "Cycles", exact: true }).click() },
        { method: "PUT", re: /\/design\/settings$/, act: () => page.getByRole("switch", { name: "Design", exact: true }).click() },
      ]);
      const read = await roomRead();
      const demo = await owner.dash("GET", `${R()}/demo`);
      rec("settings", "Settings: the Cycles switch, then the Design switch, in one page load: both on, no conflict", allOk(answers) && conflicts === 0 && secondHeld(answers) && read.cycles_enabled === true && demo.body?.enabled === true, `${pairLine(answers, conflicts)}; cycles=${read.cycles_enabled} design=${demo.body?.enabled}`);
    });
    // The checks after need both on, whatever the web did.
    if ((await roomRead()).cycles_enabled !== true) say(`     cycles on through the API: ${(await owner.dash("PUT", `${R()}/planning`, { cycles: true, policy_version: await pv() })).status}`);
    if ((await owner.dash("GET", `${R()}/demo`)).body?.enabled !== true) say(`     Design on through the API: ${(await owner.dash("PUT", `${R()}/design/settings`, { enabled: true, policy_version: await pv() })).status}`);
  });
  await step("settings", "one switch flipped twice", async () => {
    const was = (await owner.dash("GET", `${R()}/testing/settings`)).body?.enabled;
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/settings`);
      const flip = () => page.getByRole("switch", { name: "Testing", exact: true }).click({ timeout: 15_000 });
      const { answers, conflicts } = await inARow(page, ctl, [
        { method: "PUT", re: /\/testing\/settings$/, act: flip },
        { method: "PUT", re: /\/testing\/settings$/, act: async () => {
          await page.getByRole("switch", { name: "Testing", exact: true }).and(page.locator(":not([disabled])")).waitFor({ timeout: 15_000 });
          await flip();
        } },
      ]);
      const now = (await owner.dash("GET", `${R()}/testing/settings`)).body?.enabled;
      rec("settings", "Settings: the Testing switch flipped twice in one page load: both saved, no conflict, and it ends where it started (the second flip isn't composed from the stale read)", allOk(answers) && conflicts === 0 && secondHeld(answers) && typeof was === "boolean" && now === was, `${pairLine(answers, conflicts)}; testing ${was}->${now}`);
    });
  });
  await step("settings", "two Runner rules edits", async () => {
    const before = (await owner.must("GET", `${R()}/runner-rules`)).rules;
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/settings?section=rules`);
      const edit = (label) => async () => {
        await page.getByRole("switch", { name: label, exact: true }).click({ timeout: 15_000 });
        await page.getByRole("region", { name: "Unsaved Runner rules" }).getByRole("button", { name: /^Save \d+ change/ }).click({ timeout: 15_000 });
      };
      const { answers, conflicts } = await inARow(page, ctl, [
        { method: "PUT", re: /\/runner-rules$/, act: edit("Require approval before each run") },
        { method: "PUT", re: /\/runner-rules$/, act: edit("Owner checks each run before it's sent") },
      ]);
      const after = (await owner.must("GET", `${R()}/runner-rules`)).rules;
      const both = after?.require_attended === !before?.require_attended && after?.outputs_review === !before?.outputs_review;
      rec("settings", "Settings › Rules: two Runner rules edits in one page load: both saved, no conflict, and the second keeps the first", allOk(answers) && conflicts === 0 && secondHeld(answers) && both, `${pairLine(answers, conflicts)}; approval ${before?.require_attended}->${after?.require_attended} owner checks ${before?.outputs_review}->${after?.outputs_review}`);
    });
  });
  await step("settings", "someone else, a switch", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/settings`);
      // Staging starts new rooms with deliverables required (NEW_ROOMS_REQUIRE_DELIVERABLES), so O's click asks for the other value.
      const was = (await owner.dash("GET", `${R()}/deliverables/settings`)).body?.enabled;
      const race = await afterSomeoneElse(page, ctl, {
        before: async () => admin.dash("PUT", `${R()}/testing/settings`, { enabled: true, policy_version: await pvA() }),
        method: "PUT",
        re: /\/deliverables\/settings$/,
        act: () => page.getByRole("switch", { name: "Require a deliverable on new tasks", exact: true }).click(),
      });
      const testing = await owner.dash("GET", `${R()}/testing/settings`);
      const deliverables = await owner.dash("GET", `${R()}/deliverables/settings`);
      rec("settings", "Settings, someone else: A turns Testing on, then O's Deliverables switch is refused with one conflict message; Testing stays on, Deliverables as it was", race.theirs.ok && refusedOnce(race) && testing.body?.enabled === true && typeof was === "boolean" && deliverables.body?.enabled === was, `${raceLine(race)}; testing=${testing.body?.enabled} deliverables ${was}->${deliverables.body?.enabled}`);
    });
  });
  await step("settings", "someone else, visibility", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/settings#general-visibility`);
      await page.getByRole("button", { name: "Make public", exact: true }).waitFor({ state: "visible", timeout: 30_000 });
      const race = await afterSomeoneElse(page, ctl, {
        before: async () => admin.dash("PUT", `${R()}/brief`, { goal: "A's second goal", policy_version: await pvA() }),
        method: "PUT",
        re: /\/visibility$/,
        act: async () => {
          await page.getByRole("button", { name: "Make public", exact: true }).click();
          await confirmIn(page, "Make public");
        },
      });
      const seen = await owner.dash("GET", `${R()}/visibility`);
      const read = await roomRead();
      rec("settings", "Settings, someone else: A changes the goal, then O's Make public (visibility, an authority command, naming the preview's hash) is refused with one conflict message; the room stays private, A's goal stays", race.theirs.ok && refusedOnce(race) && seen.body?.visibility === "private" && read.goal === "A's second goal", `${raceLine(race)}; visibility=${seen.body?.visibility} goal is A's=${read.goal === "A's second goal"}`);
    });
  });

  // ---------------- Release ----------------
  await step("release", "the room public", async () => {
    const published = await publisher.publish(owner, room);
    rec("release", "The room made public through the API, as release needs", published.ok && published.body?.visibility === "public", `${published.status} ${published.code ?? ""}`);
    if (!published.ok) throw new Error("the room isn't public, so release can't be switched on");
  });
  await step("release", "two in a row", async () => {
    const before = await owner.must("GET", `${R()}/release-config`);
    releaseTouched = true;
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/settings?section=code`);
      const { answers, conflicts } = await inARow(page, ctl, [
        {
          method: "PUT",
          re: /\/release-config$/,
          act: async () => {
            await page.getByRole("button", { name: "Switch release on", exact: true }).click();
            await confirmIn(page, "Switch release on");
          },
        },
        {
          method: "PUT",
          re: /\/release-config$/,
          act: async () => {
            await page.getByRole("button", { name: "Switch release off", exact: true }).click();
            await confirmIn(page, "Switch release off");
          },
        },
      ]);
      const after = await owner.must("GET", `${R()}/release-config`);
      rec("release", "Release: Switch release on, then Switch release off, in one page load: both saved, no conflict", allOk(answers) && conflicts === 0 && secondHeld(answers) && after.enabled === false && after.version === before.version + 2, `${pairLine(answers, conflicts)}; enabled=${after.enabled} version ${before.version}->${after.version}`);
    });
  });
  await step("ship", "someone else, the release branch", async () => {
    const config = await owner.must("GET", `${R()}/release-config`);
    const on = await owner.dash("PUT", `${R()}/release-config`, { enabled: true, expected_version: config.version });
    if (!on.ok) throw new Error(`release on through the API: ${on.status} ${on.code ?? ""}`);
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/ship?section=settings`);
      await page.getByRole("button", { name: "Use a separate release branch…", exact: true }).waitFor({ state: "visible", timeout: 30_000 });
      let theirVersion = null;
      const race = await afterSomeoneElse(page, ctl, {
        before: async () => {
          const off = await admin.dash("PUT", `${R()}/release-config`, { enabled: false, expected_version: on.body.version });
          theirVersion = off.body?.version ?? null;
          return off;
        },
        method: "PUT",
        re: /\/release-config$/,
        act: async () => {
          await page.getByRole("button", { name: "Use a separate release branch…", exact: true }).click();
          await page.getByRole("textbox", { name: "Release branch name" }).fill("release-qa");
          await page.getByRole("button", { name: "Continue", exact: true }).click();
          await confirmIn(page, "Set up release-qa");
        },
      });
      const after = await owner.must("GET", `${R()}/release-config`);
      rec("ship", "Ship, someone else: A switches release off, then O's separate release branch is refused with one conflict message; release stays off, no branch, A's version", race.theirs.ok && refusedOnce(race) && after.enabled === false && after.release_branch === null && after.version === theirVersion, `${raceLine(race)}; enabled=${after.enabled} branch set=${after.release_branch !== null} version is A's=${after.version === theirVersion}`);
    });
  });

  // ---------------- Design ----------------
  await step("design", "two in a row", async () => {
    const before = await owner.must("GET", `${R()}/demo`);
    demoTouched = true;
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/design`);
      const group = page.getByRole("group", { name: "Who can open the Demo" });
      const { answers, conflicts } = await inARow(page, ctl, [
        {
          method: "PUT",
          re: /\/demo\/access$/,
          act: async () => {
            await group.getByRole("button", { name: "Anyone with the link", exact: true }).click();
            await page.getByRole("button", { name: "Make it public", exact: true }).click();
          },
        },
        { method: "PUT", re: /\/demo\/access$/, act: () => group.getByRole("button", { name: "Room only", exact: true }).click() },
      ]);
      const after = await owner.must("GET", `${R()}/demo`);
      rec("design", "Design: Anyone with the link, then Room only, in one page load: both saved, no conflict", allOk(answers) && conflicts === 0 && secondHeld(answers) && after.access === "room" && after.version === before.version + 2, `${pairLine(answers, conflicts)}; access=${after.access} version ${before.version}->${after.version}`);
    });
  });
  await step("design", "someone else", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/design`);
      const group = page.getByRole("group", { name: "Who can open the Demo" });
      let theirVersion = null;
      const race = await afterSomeoneElse(page, ctl, {
        before: async () => {
          const demo = await admin.must("GET", `${R()}/demo`);
          const set = await admin.dash("PUT", `${R()}/demo/access`, { version: demo.version, access: "public" });
          theirVersion = set.body?.version ?? null;
          return set;
        },
        method: "PUT",
        re: /\/demo\/access$/,
        act: async () => {
          await group.getByRole("button", { name: "Anyone with the link", exact: true }).click();
          await page.getByRole("button", { name: "Make it public", exact: true }).click();
        },
      });
      const after = await owner.must("GET", `${R()}/demo`);
      rec("design", "Design, someone else: A makes the Demo public, then O's change is refused with one conflict message; the version is A's", race.theirs.ok && refusedOnce(race) && after.access === "public" && after.version === theirVersion, `${raceLine(race)}; access=${after.access} version is A's=${after.version === theirVersion}`);
    });
  });

  // ---------------- Ideas ----------------
  const ideaPath = () => `/w/${room}/ideas?show=all&idea=${ids.idea}`;
  await step("ideas", "two in a row", async () => {
    const before = await owner.must("GET", `${R()}/ideas/${ids.idea}`);
    await withPage(owner, async (page, ctl) => {
      await open(page, ideaPath());
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("button", { name: "Archive", exact: true }).waitFor({ state: "visible", timeout: 30_000 });
      const { answers, conflicts } = await inARow(page, ctl, [
        { method: "POST", re: /\/ideas\/[^/]+\/archive$/, act: () => sheet.getByRole("button", { name: "Archive", exact: true }).click() },
        { method: "POST", re: /\/ideas\/[^/]+\/restore$/, act: () => sheet.getByRole("button", { name: "Restore", exact: true }).click() },
      ]);
      const after = await owner.must("GET", `${R()}/ideas/${ids.idea}`);
      rec("ideas", "Ideas: Archive, then Restore, in one sheet: both saved, no conflict", allOk(answers) && conflicts === 0 && secondHeld(answers) && after.archived_at === null && after.version === before.version + 2, `${pairLine(answers, conflicts)}; archived=${after.archived_at !== null} version ${before.version}->${after.version}`);
    });
  });
  await step("ideas", "someone else", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, ideaPath());
      const sheet = page.getByRole("dialog");
      await sheet.getByRole("button", { name: "Archive", exact: true }).waitFor({ state: "visible", timeout: 30_000 });
      const race = await afterSomeoneElse(page, ctl, {
        before: async () => {
          const idea = await admin.must("GET", `${R()}/ideas/${ids.idea}`);
          return admin.dash("POST", `${R()}/ideas/${ids.idea}/erase`, { version: idea.version }, { retry: false });
        },
        method: "POST",
        re: /\/ideas\/[^/]+\/archive$/,
        act: () => sheet.getByRole("button", { name: "Archive", exact: true }).click(),
      });
      const after = await owner.must("GET", `${R()}/ideas/${ids.idea}`);
      rec("ideas", "Ideas, someone else: A erases their idea's text, then O's Archive is refused with one message (\"Someone decided first\"); it stays unarchived and erased", race.theirs.ok && refusedOnce(race) && after.archived_at === null && (after.erased === true || after.erased_at !== null), `${raceLine(race)}; archived=${after.archived_at !== null} erased=${after.erased === true || after.erased_at !== null}`);
    });
  });

  // ---------------- Decisions ----------------
  await step("decisions", "three in a row", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/decisions/${ids.d1}`);
      const { answers, conflicts } = await inARow(page, ctl, [
        { method: "POST", re: /\/decisions\/[^/]+\/status$/, act: () => page.getByRole("button", { name: "Accept", exact: true }).click() },
        { method: "POST", re: /\/decisions\/[^/]+\/status$/, act: () => page.getByRole("button", { name: "Deprecate", exact: true }).click() },
        { method: "POST", re: /\/decisions\/[^/]+\/archive$/, act: () => page.getByRole("button", { name: "Archive", exact: true }).click() },
      ]);
      const after = await owner.must("GET", `${R()}/decisions/${ids.d1}`);
      rec("decisions", "Decisions: Accept, Deprecate, then Archive, in one page load: all three saved, no conflict", allOk(answers) && conflicts === 0 && secondHeld(answers) && after.status === "deprecated" && after.archived_at !== null, `${pairLine(answers, conflicts)}; status=${after.status} archived=${after.archived_at !== null}`);
    });
  });
  await step("decisions", "someone else", async () => {
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/decisions/${ids.d2}`);
      const race = await afterSomeoneElse(page, ctl, {
        before: async () => {
          const d2 = await admin.must("GET", `${R()}/decisions/${ids.d2}`);
          return admin.dash("POST", `${R()}/decisions/${ids.d2}/status`, { version: d2.version, status: "accepted" });
        },
        method: "POST",
        re: /\/decisions\/[^/]+\/status$/,
        act: () => page.getByRole("button", { name: "Reject", exact: true }).click(),
      });
      const after = await owner.must("GET", `${R()}/decisions/${ids.d2}`);
      rec("decisions", "Decisions, someone else: A accepts it, then O's Reject is refused with one conflict message; it stays accepted", race.theirs.ok && refusedOnce(race) && after.status === "accepted", `${raceLine(race)}; status=${after.status}`);
    });
  });

  // ---------------- Cycles ----------------
  await step("cycles", "two in a row", async () => {
    const read = await owner.must("GET", `${R()}/cycles`);
    const day = today(read.today);
    const c1 = await owner.must("POST", `${R()}/cycles`, { name: "QA one", goal: "First goal", start_date: addDays(day, -7), end_date: addDays(day, 7) });
    ids.c1 = c1.id;
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/tasks`);
      const strip = page.locator('section[aria-label="Cycle QA one"]');
      await strip.waitFor({ state: "visible", timeout: 30_000 });
      const { answers, conflicts } = await inARow(page, ctl, [
        {
          method: "POST",
          re: /\/cycles\/[^/]+\/update$/,
          act: async () => {
            await strip.getByRole("button", { name: "Edit", exact: true }).click();
            await page.locator("#cycle-goal").fill("Second goal");
            await page.getByRole("form", { name: "Edit cycle" }).getByRole("button", { name: "Save", exact: true }).click();
          },
        },
        { method: "POST", re: /\/cycles\/[^/]+\/end$/, act: () => strip.getByRole("button", { name: "End cycle", exact: true }).click() },
      ]);
      const after = ((await owner.must("GET", `${R()}/cycles`)).cycles ?? []).find((c) => c.id === ids.c1);
      rec("cycles", "Cycles: Edit the goal, then End cycle, from the Board's strip in one page load: both saved, no conflict", allOk(answers) && conflicts === 0 && secondHeld(answers) && after?.goal === "Second goal" && after?.ended_at != null, `${pairLine(answers, conflicts)}; goal saved=${after?.goal === "Second goal"} ended=${after?.ended_at != null}`);
    });
  });
  await step("cycles", "someone else", async () => {
    const read = await owner.must("GET", `${R()}/cycles`);
    const day = today(read.today);
    const c2 = await owner.must("POST", `${R()}/cycles`, { name: "QA two", goal: "Its goal", start_date: day, end_date: addDays(day, 7) });
    ids.c2 = c2.id;
    await withPage(owner, async (page, ctl) => {
      await open(page, `/w/${room}/tasks`);
      const strip = page.locator('section[aria-label="Cycle QA two"]');
      await strip.waitFor({ state: "visible", timeout: 30_000 });
      const race = await afterSomeoneElse(page, ctl, {
        before: async () => admin.dash("POST", `${R()}/cycles/${ids.c2}/update`, { version: c2.version, goal: "A's goal" }),
        method: "POST",
        re: /\/cycles\/[^/]+\/update$/,
        act: async () => {
          await strip.getByRole("button", { name: "Edit", exact: true }).click();
          await page.locator("#cycle-goal").fill("O's goal");
          await page.getByRole("form", { name: "Edit cycle" }).getByRole("button", { name: "Save", exact: true }).click();
        },
      });
      const after = ((await owner.must("GET", `${R()}/cycles`)).cycles ?? []).find((c) => c.id === ids.c2);
      rec("cycles", "Cycles, someone else: A edits the goal, then O's edit is refused with one conflict message; A's goal stays", race.theirs.ok && refusedOnce(race) && after?.goal === "A's goal", `${raceLine(race)}; goal is A's=${after?.goal === "A's goal"}`);
    });
  });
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
  const lines = [];
  if (owner && room) {
    if (demoTouched) {
      const demo = await owner.dash("GET", `${R()}/demo`).catch(() => null);
      if (demo?.body?.access === "public") {
        const back = await owner.dash("PUT", `${R()}/demo/access`, { version: demo.body.version, access: "room" }).catch(() => null);
        lines.push(`Demo Room only ${back?.status ?? "no answer"}`);
        if (!back?.ok) cleanupFailed += 1;
      }
    }
    if (releaseTouched) {
      const config = await owner.dash("GET", `${R()}/release-config`).catch(() => null);
      if (config?.body?.enabled) {
        const off = await owner.dash("PUT", `${R()}/release-config`, { enabled: false, expected_version: config.body.version }).catch(() => null);
        lines.push(`release off ${off?.status ?? "no answer"}`);
        if (!off?.ok) cleanupFailed += 1;
      }
    }
  }
  const { left } = await publisher.stop();
  lines.push(left ? `${left} room(s) could NOT be made private again` : "no room left public");
  if (left) cleanupFailed += 1;
  if (owner && room) {
    try {
      const d = await owner.dash("POST", `${R()}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: roomName });
      const after = await owner.dash("GET", R());
      lines.push(`room ${room} delete ${d.status} ${d.code ?? ""}, then read ${after.status}`);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      lines.push(`room ${room} delete failed: ${cause(e).slice(0, 200)}`);
    }
  }
  const sessionsSeen = [...run.sessions];
  const shared = await run.cleanUpShared();
  if (shared.some((line) => /could NOT/.test(line))) cleanupFailed += 1;
  for (const line of [...lines, ...shared]) say(`cleanup: ${line}`);
  for (const [, repo] of run.repos) say(`left on GitHub for the owner to remove: ${repo.full}`);
  rec("cleanup", "Release off, the Demo Room only, the room private and deleted, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);

  const output = written.join("");
  const leaked = [signupSecret, ...sessionsSeen].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret or session in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
