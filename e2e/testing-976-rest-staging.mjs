// Staging check of Testing's items that the first two staging checks left open (issue 976, docs/spec/TESTING.md;
// docs/testing-976-staging-report.md's "Not covered"): the web app's write paths, its screens at phone width and in dark
// mode, a named tester who leaves the room, an organization admin's oversight read, a public-claim tester in a public
// room, and QA-07's events, inboxes and notifications for these reports. Every target is a commit a submission recorded;
// no preview, repository or upload is used, and nothing is sent to the content domain.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node testing-976-rest-staging.mjs
//
// People: two takes of staging's test sign-up. The owner makes an organization and a private room, and links one member
// agent, M. The partner makes a second organization, of which they are the admin, and links two agents: G, invited into
// the room as a guest, and P, which claims a public opening in a second, public room. The partner is never in either
// room, so their reads are the organization admin's oversight (decision 7).
//
// - setup: Testing on; T1 (two criteria) assigned to G and T2 (two criteria) assigned to M, each accepted and submitted
//   with a commit; a bug task.
// - web (Playwright, child-env.mjs's environment, 1440x900): as the owner, on T2's Sheet, name G tester, report a test
//   (item 1 passed, item 2 failed, overall fail), link the bug task to that report, and erase it.
// - G reports on T2 as named tester (MCP); the owner reports on T1 (API).
// - screens: the Testing page and T2's Sheet, with its report form open, at 375x800 light, 375x800 dark and 1440x900
//   dark: nothing scrolls sideways, the Testing section, its reports and the form fit the width, and dark mode paints a
//   dark background with light text.
// - oversight: the partner reads T1's reports through G (G is T1's assignee), and gets task_not_found on T2, which G
//   reads only as a named tester; the partner's own report and in-room reads get workspace_not_found.
// - QA-07: the room's events, M's and G's inboxes and the owner's notifications carry IDs and codes only.
// - leave: the owner removes G. G is no longer T2's tester, G's report stays in T2's history, G is refused; the
//   oversight read ends, and naming G tester again is refused, since it isn't a participant.
// - public: a second room, public, with a publicly claimable opening; P claims it. P can't report on T3 until the owner
//   names it tester; then it reads T3 and reports, and still can't read T4. The public room's public read, for someone
//   outside it, shows no report.
// - cleanup: the public room made private; both rooms deleted; the three agents disconnected; both people signed out.
//
// Output: IDs, statuses, codes, counts and booleans only. Notes carry random markers that are never printed; every
// credential is checked absent from the output at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node testing-976-rest-staging.mjs

Checks Testing's remaining staging items (issue 976): reporting, naming testers, linking and erasing in the web app;
the Testing screens at 375px and in dark mode; a named tester who leaves the room; an organization admin's oversight
read of reports; a public-claim agent named tester in a public room; and events, inboxes and notifications for these
reports. Uses two new test people, three agents and two rooms; no repository, preview or upload. Clean-up makes the
public room private, deletes both rooms, disconnects the agents and signs the people out. Output: IDs, statuses,
codes, counts and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`testing-976-rest-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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
const { Target, Person, McpAgent, key, sleep } = await import("./lib.mjs");
const { RoomPublisher } = await import("./room-publisher.mjs");
const { childEnv } = await import("./child-env.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qa976r ${stamp}`;
const hex = (n) => randomBytes(n).toString("hex");
const say = (line = "") => console.log(line);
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
    rec(id, name, false, `error: ${String(error?.message ?? error).slice(0, 300)}`);
  }
};
/** An MCP refusal's code: the tool's text is a code, or JSON holding one. */
const codeOf = (r) => {
  if (r.ok) return "ok";
  if (typeof r.code === "string") {
    try {
      const j = JSON.parse(r.code);
      return j?.error?.code ?? j?.code ?? r.code.slice(0, 60);
    } catch {
      if (/^[a-z_]+$/.test(r.code.trim())) return r.code.trim();
      const m = r.code.match(/\b([a-z]+(?:_[a-z]+)+)\b/);
      return m ? m[1] : `raw:${r.code.length}ch`;
    }
  }
  return r.code ?? `http_${r.status}`;
};

// ---- markers: random strings in everything someone writes, looked for and never printed ----
const markers = [];
const marker = () => {
  const m = `qa-${hex(6)}`;
  markers.push(m);
  return m;
};
const markerHits = (value) => {
  const text = JSON.stringify(value ?? "");
  return markers.filter((m) => text.includes(m)).length;
};

// ---- people and agents ----
const sessions = [];
const people = [];
const agents = [];
async function newPerson(label) {
  const cookie = await Person.testSessionCookie(T, label, signupSecret);
  sessions.push(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}
async function connect(person, label) {
  const a = await McpAgent.connect(T, person, label);
  agents.push({ agent: a, linker: person });
  return a;
}
const tokensSeen = () => agents.flatMap(({ agent }) => [agent.provider?.tokens?.()?.access_token, agent.provider?.tokens?.()?.refresh_token]).filter(Boolean);

// ---- the run's state ----
let owner, partner, M, G, P, team, partnerOrg;
let room, roomName, room2, room2Name, handle2;
let T1, T2, BUG, T3, T4;
const C1 = hex(20);
const C2 = hex(20);
const C3 = hex(20);
const W = (ws = room) => `/v1/workspaces/${ws}`;
const CRITERIA = "- The greeting follows the visitor's explicit language choice\n- An unsupported language falls back to English";
const twoItems = (a = "passed", b = "passed") => [{ item_no: 1, result: a }, { item_no: 2, result: b }];
const taskRead = async (t, ws = room) => owner.must("GET", `${W(ws)}/tasks/${t}`);
const testingOf = (read) => read?.testing ?? read?.task?.testing ?? null;
const versionOf = (read) => read?.task?.version ?? read?.version;
const reportsOf = async (t, ws = room) => owner.must("GET", `${W(ws)}/tasks/${t}/test-reports?limit=50`);
/** Polls `read` until `done` accepts it, for at most `seconds`; answers the last value. */
async function until(seconds, read, done, stepMs = 2000) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(stepMs);
  }
}

async function newTask(ws, title, assignee, criteria = CRITERIA) {
  const made = await owner.must("POST", `${W(ws)}/tasks`, { title: `${RUN} ${title}`, instructions: "Change the greeting page.", acceptance_criteria: criteria, ...(assignee ? { assignee: assignee.id } : {}), deliverable_types: ["pull_request"] }, { idempotencyKey: key() });
  say(`     task ${title}: ${made.id}`);
  return made;
}
/** The assignee accepts and submits with `commit`. */
async function acceptAndSubmit(ws, made, agent, commit) {
  const at = { workspace_id: ws, task_id: made.id };
  const accepted = await agent.must("accept_task", { ...at, version: made.version });
  await agent.must("submit_task", { ...at, version: accepted.version, note: "Ready for testing.", commit_sha: commit, artifacts: [] });
}
async function agentReport(agent, ws, t, commit, { overall = "pass", results = twoItems() } = {}) {
  const read = await agent.call("get_task", { workspace_id: ws, task_id: t });
  const version = read.ok ? versionOf(read.data) : 0;
  return agent.call("submit_test_report", { workspace_id: ws, task_id: t, task_version: version, results, overall, method: "automated", tool_label: "vitest", target: { kind: "commit", commit_sha: commit }, notes: `Automated run. ${marker()}`, idempotency_key: key() });
}
async function setTesters(ws, t, ids) {
  const read = await taskRead(t, ws);
  return owner.dash("PUT", `${W(ws)}/tasks/${t}/testers`, { version: versionOf(read), testers: ids });
}

// ---- the web app ----
let browser = null;
async function withPage(who, { width = 1440, height = 900, colorScheme = "light" } = {}, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: "reduce" });
  try {
    const host = new URL(APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    return await fn(await context.newPage());
  } finally {
    await context.close().catch(() => {});
  }
}
const openSheet = async (page, t) => {
  const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/tasks?task=${encodeURIComponent(t)}`, { waitUntil: "load", timeout: 60_000 });
  await page.locator("section#t-testing").waitFor({ state: "visible", timeout: 60_000 });
  return answer?.status() ?? 0;
};
/** Layout facts of `page`: sideways scroll, the background's and a selector's text luminance, and boxes of selectors. */
async function layout(page, textOf, boxes) {
  return page.evaluate(({ textOf, boxes }) => {
    // Relative luminance through a canvas, so any colour syntax reads the same; null if transparent.
    const lum = (color) => {
      const c = document.createElement("canvas");
      c.width = c.height = 1;
      const x = c.getContext("2d");
      x.fillStyle = "#000";
      x.fillStyle = color;
      x.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = x.getImageData(0, 0, 1, 1).data;
      if (a === 0) return null;
      const lin = (v) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    };
    const bg = [document.body, document.documentElement].map((e) => lum(getComputedStyle(e).backgroundColor)).find((v) => v !== null) ?? null;
    const el = document.querySelector(textOf);
    const fg = el ? lum(getComputedStyle(el).color) : null;
    const out = {};
    for (const s of boxes) {
      const r = document.querySelector(s)?.getBoundingClientRect();
      out[s] = r ? { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) } : null;
    }
    return { overflow: document.documentElement.scrollWidth - window.innerWidth, inner: window.innerWidth, bg, fg, boxes: out };
  }, { textOf, boxes });
}
const fits = (box, inner) => !!box && box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= inner + 1;

// ======================================================================================================================
let stopped = null;
let webReport = null;
let gReport = null;
let t1Report = null;
let pReport = null;
let publicReady = false;
const G_LABEL = `${RUN} tester G`;
try {
  // ---------------- setup ----------------
  const card = await T.http("/.well-known/agent-configuration", { headers: { accept: "application/json" } });
  if (card.status !== 200) throw new Stop(`staging's agent configuration answered ${card.status}`);
  owner = await newPerson("qa976r-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  partner = await newPerson("qa976r-partner");
  await partner.useNewOrg(`${RUN} partner`);
  partnerOrg = partner.org;
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  say(`     owner ${owner.id}; partner ${partner.id}; organization ${team}; partner organization ${partnerOrg}; room ${room}`);
  M = await connect(owner, `${RUN} member M`);
  G = await connect(partner, G_LABEL);
  P = await connect(partner, `${RUN} public P`);
  await owner.addAgent(room, M);
  const invitation = await owner.invite(room, partnerOrg);
  const joined = await partner.accept(invitation.token, partnerOrg, [G]);
  if (!joined.ok) throw new Stop(`G joining: ${joined.status} ${joined.code ?? ""}`);
  say(`     M ${M.id}; G ${G.id} (guest); P ${P.id}`);

  await step("setup", "Testing on", async () => {
    const on = await owner.dash("PUT", `${W()}/testing/settings`, { policy_version: await owner.policyVersion(room), enabled: true });
    rec("setup", "The owner turns Testing on in the private room", on.ok && on.body?.enabled === true, `${on.status} ${on.code ?? ""} enabled=${on.body?.enabled}`);
    if (!on.ok) throw new Stop("Testing couldn't be turned on");
  });
  T1 = await newTask(room, "Localize the greeting", G);
  T2 = await newTask(room, "Add the language picker", M);
  BUG = await newTask(room, "Picker loses the choice on reload", null, "- The choice survives a reload");
  await acceptAndSubmit(room, T1, G, C1);
  await acceptAndSubmit(room, T2, M, C2);
  rec("setup", "T1 (G's) and T2 (M's) are each submitted with a commit, and read untested", testingOf(await taskRead(T1.id))?.status === "untested" && testingOf(await taskRead(T2.id))?.status === "untested", "");

  // ---------------- web: name a tester, report, link, erase ----------------
  await step("web", "write paths", async () => {
    await withPage(owner, {}, async (page) => {
      const status = await openSheet(page, T2.id);
      // Name a tester.
      await page.getByRole("button", { name: "Name a tester", exact: true }).click();
      // The picker names each participant by the name the page has for it, or by its ID.
      const pick = page.getByRole("button").filter({ hasText: new RegExp(`^\\s*(${G_LABEL}|${G.id})\\s*$`) }).first();
      try {
        await pick.waitFor({ state: "visible", timeout: 15_000 });
      } catch (error) {
        const offered = await page.locator("dd button").allInnerTexts().catch(() => []);
        say(`     the tester picker offered: ${JSON.stringify(offered.map((t) => t.trim()).slice(0, 12))}`);
        throw error;
      }
      await pick.click();
      const named = await until(30, () => taskRead(T2.id), (r) => (testingOf(r)?.tester_ids ?? []).includes(G.id));
      const gShown = new RegExp(`${G_LABEL}|${G.id}`);
      await page.locator('ul[aria-label="Testers"]', { hasText: gShown }).waitFor({ timeout: 30_000 }).catch(() => {});
      const shown = gShown.test(await page.locator('ul[aria-label="Testers"]').innerText().catch(() => ""));
      rec("web", "Web: the owner names G tester from T2's Sheet; the room records it and the Sheet lists it", status === 200 && (testingOf(named)?.tester_ids ?? []).length === 1 && testingOf(named).tester_ids[0] === G.id && shown, `page=${status} testers=${(testingOf(named)?.tester_ids ?? []).length} G=${(testingOf(named)?.tester_ids ?? []).includes(G.id)} shown=${shown}`);

      // Report a test.
      await page.getByRole("button", { name: "Report a test", exact: true }).click();
      const form = page.locator('form[aria-label="Report a test"]');
      await form.waitFor({ timeout: 30_000 });
      const version = await form.locator('input[name="tst-version"]:checked').locator("xpath=..").innerText();
      await form.getByRole("group", { name: "Result for item 1" }).getByRole("button", { name: "Passed", exact: true }).click();
      await form.getByRole("group", { name: "Result for item 2" }).getByRole("button", { name: "Failed", exact: true }).click();
      const itemNote = marker();
      await form.getByLabel("Note for item 2", { exact: true }).fill(`Falls back to Spanish. ${itemNote}`);
      await form.getByRole("group", { name: "Overall" }).getByRole("button", { name: "Fail", exact: true }).click();
      const notes = marker();
      await form.locator("textarea").fill(`Checked by hand in the browser. ${notes}`);
      await form.getByRole("button", { name: "Submit report", exact: true }).click();
      const listed = await until(30, () => reportsOf(T2.id), (l) => (l.reports ?? []).some((r) => r.reporter_id === owner.id));
      const r = (listed.reports ?? []).find((x) => x.reporter_id === owner.id);
      webReport = r?.id ?? null;
      rec("web", "Web: Report a test offers the submission's commit first and files the report", !!r && version.includes(`Commit ${C2.slice(0, 7)}`) && r.target?.kind === "commit" && r.target?.commit_sha === C2, `filed=${!!r} default version is the commit=${version.includes(`Commit ${C2.slice(0, 7)}`)} target=${r?.target?.kind} commit=${r?.target?.commit_sha === C2}`);
      rec("web", "Web: the report holds what was picked: item 1 passed, item 2 failed with its note, overall fail, manual, the notes, by the owner", !!r && r.method === "manual" && r.overall === "fail" && r.results?.[0]?.result === "passed" && r.results?.[1]?.result === "failed" && (r.results?.[1]?.note ?? "").includes(itemNote) && (r.notes ?? "").includes(notes) && r.by_assignee === false, `method=${r?.method} overall=${r?.overall} items=${(r?.results ?? []).map((x) => x.result).join(",")} item note kept=${(r?.results?.[1]?.note ?? "").includes(itemNote)} notes kept=${(r?.notes ?? "").includes(notes)} by_assignee=${r?.by_assignee}`);
      const status2 = testingOf(await taskRead(T2.id));
      rec("web", "Web: T2's testing status reads failed from that report", status2?.status === "failed" && status2?.report_id === webReport, `status=${status2?.status} from it=${status2?.report_id === webReport}`);

      // Link a bug. The row the report was filed into opens; open it if a reload closed it.
      const open = async (button) => {
        const row = page.locator('ul[aria-label="Test reports"] > li').first();
        await row.waitFor({ state: "visible", timeout: 30_000 });
        const toggle = row.locator("button[aria-expanded]");
        if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
        await page.getByRole("button", { name: button, exact: true }).click();
      };
      await open("Link a bug…");
      await page.getByLabel("Task to link", { exact: true }).selectOption(BUG.id);
      await page.getByRole("button", { name: "Link", exact: true }).click();
      const linked = await until(30, () => owner.must("GET", `${W()}/tasks/${T2.id}/test-reports/${webReport}`), (x) => (x.linked_tasks ?? []).length > 0);
      await page.getByText("Linked", { exact: true }).waitFor({ timeout: 20_000 }).catch(() => {});
      const linkShown = await page.locator('ul[aria-label="Test reports"]').innerText().then((t) => t.includes(BUG.id)).catch(() => false);
      rec("web", "Web: Link a bug links the bug task to the report as a bug, and the row shows it", (linked.linked_tasks ?? []).length === 1 && linked.linked_tasks[0].task_id === BUG.id && linked.linked_tasks[0].relation === "bug" && linkShown, `links=${(linked.linked_tasks ?? []).length} bug=${linked.linked_tasks?.[0]?.task_id === BUG.id} relation=${linked.linked_tasks?.[0]?.relation} shown=${linkShown}`);
      const bugRead = await taskRead(BUG.id);
      const t2Read = await taskRead(T2.id);
      rec("web", "Web: linking leaves T2 submitted and the bug task open", t2Read.task?.status === "submitted" && bugRead.task?.status === "open", `T2=${t2Read.task?.status} bug=${bugRead.task?.status}`);

      // Erase.
      await open("Erase what it says…");
      await page.getByRole("button", { name: "Erase", exact: true }).click();
      const erased = await until(30, () => owner.must("GET", `${W()}/tasks/${T2.id}/test-reports/${webReport}`), (x) => x.erased === true);
      await page.getByText("What this report said was erased", { exact: false }).waitFor({ timeout: 20_000 }).catch(() => {});
      const erasedShown = await page.getByText("What this report said was erased", { exact: false }).isVisible().catch(() => false);
      rec("web", "Web: Erase empties the notes and item notes, keeps the results, target and bug link, and the row says so", erased.erased === true && erased.notes == null && (erased.results ?? []).every((x) => x.note == null) && erased.results?.[1]?.result === "failed" && erased.target?.commit_sha === C2 && (erased.linked_tasks ?? []).length === 1 && markerHits(erased) === 0 && erasedShown, `erased=${erased.erased} notes=${erased.notes === null ? "null" : typeof erased.notes} item notes empty=${(erased.results ?? []).every((x) => x.note == null)} results kept=${erased.results?.map((x) => x.result).join(",")} target kept=${erased.target?.commit_sha === C2} links=${(erased.linked_tasks ?? []).length} markers=${markerHits(erased)} shown=${erasedShown}`);
    });
  });
  if (!webReport) throw new Stop("the web report wasn't filed");

  // ---------------- G as named tester; the owner's report on T1 ----------------
  await step("tester", "G reports on T2", async () => {
    const res = await agentReport(G, room, T2.id, C2);
    gReport = res.ok ? res.data?.id : null;
    rec("tester", "G, named tester from the web, reports on T2 through MCP", res.ok && res.data?.reporter_id === G.id && res.data?.by_assignee === false, `${codeOf(res)} reporter is G=${res.data?.reporter_id === G.id} external=${res.data?.external}`);
  });
  await step("setup", "the owner reports on T1", async () => {
    const read = await taskRead(T1.id);
    const res = await owner.dash("POST", `${W()}/tasks/${T1.id}/test-reports`, { task_version: versionOf(read), results: twoItems(), overall: "pass", method: "manual", target: { kind: "commit", commit_sha: C1 }, notes: `Checked by hand. ${marker()}` });
    t1Report = res.ok ? res.body.id : null;
    rec("setup", "The owner reports on T1, G's task, on its commit", res.ok, `${res.status} ${res.code ?? ""}`);
  });

  // ---------------- screens: phone width and dark mode ----------------
  for (const [width, height, scheme] of [[375, 800, "light"], [375, 800, "dark"], [1440, 900, "dark"]]) {
    const at = `${width}px ${scheme}`;
    await step("screens", at, async () => {
      await withPage(owner, { width, height, colorScheme: scheme }, async (page) => {
        const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/testing`, { waitUntil: "load", timeout: 60_000 });
        const list = page.locator('ul[aria-label="Tested tasks"]');
        await list.waitFor({ state: "visible", timeout: 60_000 });
        const rowVisible = await list.locator("li", { hasText: `${RUN} Add the language picker` }).first().isVisible();
        const tp = await layout(page, "h1", ['ul[aria-label="Tested tasks"]']);
        const listFits = fits(tp.boxes['ul[aria-label="Tested tasks"]'], tp.inner);
        rec("screens", `Testing page at ${at}: T2's row shows, the list fits the width, nothing scrolls sideways`, answer?.status() === 200 && rowVisible && listFits && tp.overflow <= 0, `page=${answer?.status()} row=${rowVisible} fits=${listFits} sideways=${tp.overflow}px`);

        await openSheet(page, T2.id);
        await page.locator('ul[aria-label="Test reports"]').waitFor({ state: "visible", timeout: 30_000 });
        const rows = await page.locator('ul[aria-label="Test reports"] > li').count();
        const sel = ["section#t-testing", 'ul[aria-label="Test reports"]'];
        const sh = await layout(page, "#t-testing-h", sel);
        const sectionFits = sel.every((s) => fits(sh.boxes[s], sh.inner));
        rec("screens", `T2's Sheet at ${at}: the Testing section and both reports show and fit, nothing scrolls sideways`, rows === 2 && sectionFits && sh.overflow <= 0, `reports=${rows} fits=${sectionFits} sideways=${sh.overflow}px`);

        await page.getByRole("button", { name: "Report a test", exact: true }).click();
        const formSel = 'form[aria-label="Report a test"]';
        await page.locator(formSel).waitFor({ state: "visible", timeout: 30_000 });
        const submit = page.getByRole("button", { name: "Submit report", exact: true });
        await submit.scrollIntoViewIfNeeded();
        const fm = await layout(page, formSel, [formSel]);
        const submitBox = await submit.boundingBox();
        const formFits = fits(fm.boxes[formSel], fm.inner) && !!submitBox && submitBox.x >= -1 && submitBox.x + submitBox.width <= fm.inner + 1;
        rec("screens", `Report a test at ${at}: the form and its Submit button fit the width, nothing scrolls sideways`, formFits && fm.overflow <= 0, `form fits=${fits(fm.boxes[formSel], fm.inner)} submit fits=${!!submitBox && submitBox.x + submitBox.width <= fm.inner + 1} sideways=${fm.overflow}px`);
        await page.getByRole("button", { name: "Cancel", exact: true }).first().click();

        if (scheme === "dark") {
          const dark = sh.bg !== null && sh.bg < 0.2 && sh.fg !== null && sh.fg > 0.4 && tp.bg !== null && tp.bg < 0.2;
          rec("screens", `Dark mode at ${width}px: the Testing page and the Sheet paint a dark background, and the Testing heading is light`, dark, `page bg=${tp.bg?.toFixed(3)} sheet bg=${sh.bg?.toFixed(3)} heading=${sh.fg?.toFixed(3)}`);
        }
      });
    });
  }

  // ---------------- oversight ----------------
  await step("oversight", "partner reads", async () => {
    const base = `${W()}/agents/${G.id}/tasks`;
    const list = await partner.dash("GET", `${base}/${T1.id}/test-reports`);
    const ids = (list.body?.reports ?? []).map((r) => r.id);
    rec("oversight", "The partner, admin of G's organization outside the room, lists T1's reports through G", list.ok && ids.length === 1 && ids[0] === t1Report, `${list.status} ${list.code ?? ""} reports=${ids.length} the owner's=${ids[0] === t1Report}`);
    const one = await partner.dash("GET", `${base}/${T1.id}/test-reports/${t1Report}`);
    rec("oversight", "The partner reads that report through G", one.ok && one.body?.id === t1Report && one.body?.reporter_id === owner.id && (one.body?.results ?? []).length === 2, `${one.status} ${one.code ?? ""}`);
    const t2 = await partner.dash("GET", `${base}/${T2.id}/test-reports`);
    const t2one = gReport ? await partner.dash("GET", `${base}/${T2.id}/test-reports/${gReport}`) : { status: 0 };
    rec("oversight", "T2, which G reads only as named tester, is task_not_found through oversight, and G's own report on it report_not_found", t2.status === 404 && t2.code === "task_not_found" && t2one.status === 404 && t2one.code === "report_not_found", `list ${t2.status} ${t2.code ?? ""}; report ${t2one.status} ${t2one.code ?? ""}`);
    const read = await taskRead(T1.id);
    const write = await partner.dash("POST", `${W()}/tasks/${T1.id}/test-reports`, { task_version: versionOf(read), results: twoItems(), overall: "pass", method: "manual", target: { kind: "commit", commit_sha: C1 } });
    const inRoom = await partner.dash("GET", `${W()}/tasks/${T1.id}/test-reports`);
    rec("oversight", "The partner can't report, and the room's own report routes are workspace_not_found to them", write.status === 404 && write.code === "workspace_not_found" && inRoom.status === 404 && inRoom.code === "workspace_not_found", `report ${write.status} ${write.code ?? ""}; list ${inRoom.status} ${inRoom.code ?? ""}`);
    const own = await owner.dash("GET", `${W()}/agents/${M.id}/tasks/${T2.id}/test-reports`);
    rec("oversight", "Someone in the room gets not_allowed on the oversight route", own.status === 403 && own.code === "not_allowed", `${own.status} ${own.code ?? ""}`);
  });

  // ---------------- QA-07: events, inboxes, notifications ----------------
  await step("QA-07", "events", async () => {
    const events = [];
    let after = 0;
    for (let n = 0; n < 20; n++) {
      const page = await owner.must("GET", `${W()}/events?after=${after}`);
      const got = page.events ?? [];
      events.push(...got);
      if (!page.next_cursor || got.length === 0) break;
      after = page.next_cursor;
    }
    const mine = events.filter((e) => /^(testing\.|test_report\.|task\.testers_changed)/.test(e.type ?? ""));
    const count = (type) => mine.filter((e) => e.type === type).length;
    rec("QA-07", "The room's events hold Testing's events, with no marker from any note", count("testing.settings_changed") === 1 && count("task.testers_changed") === 1 && count("test_report.submitted") === 3 && count("test_report.linked") === 1 && count("test_report.erased") === 1 && markerHits(events) === 0, `settings=${count("testing.settings_changed")} testers=${count("task.testers_changed")} submitted=${count("test_report.submitted")} linked=${count("test_report.linked")} erased=${count("test_report.erased")} events=${events.length} markers=${markerHits(events)}`);
  });
  await step("QA-07", "inboxes", async () => {
    const mIn = (await M.inbox()).filter((e) => e.type === "test_report.submitted");
    const gIn = (await G.inbox()).filter((e) => e.type === "test_report.submitted");
    const mOk = mIn.filter((e) => e.task_id === T2.id).length === 2 && mIn.every((e) => e.task_id === T2.id);
    const gOk = gIn.length === 1 && gIn[0].task_id === T1.id;
    rec("QA-07", "Inboxes: M, T2's assignee, hears of both reports on T2; G, T1's assignee, hears of the owner's on T1 and nothing of T2, where it's only tester", mOk && gOk && markerHits([mIn, gIn]) === 0, `M=${mIn.length} on T2=${mIn.filter((e) => e.task_id === T2.id).length}; G=${gIn.length} on T1=${gIn.filter((e) => e.task_id === T1.id).length}; markers=${markerHits([mIn, gIn])}`);
  });
  await step("QA-07", "notifications", async () => {
    const got = await until(20, () => owner.must("GET", "/v1/notifications"), (n) => (n.items ?? []).some((i) => i.kind === "test_report"));
    const items = (got.items ?? []).filter((i) => i.kind === "test_report");
    const ok = items.length === 1 && items[0].task_id === T2.id && items[0].actor_id === G.id && items[0].workspace_id === room;
    const keys = [...new Set(items.flatMap((i) => Object.keys(i)))].sort().join(",");
    rec("QA-07", "The owner, the requester, gets one test_report notification, for G's report on T2, and none for their own reports", ok && markerHits(got) === 0, `test_report items=${items.length} T2 by G=${ok} keys=${keys} markers=${markerHits(got)}`);
  });

  // ---------------- a named tester leaves ----------------
  await step("leave", "G removed", async () => {
    await owner.revoke(room, G.id);
    const t = testingOf(await taskRead(T2.id));
    rec("leave", "Once G is removed from the room, it is no longer T2's tester", !(t?.tester_ids ?? []).includes(G.id), `testers=${(t?.tester_ids ?? []).length}`);
    const list = await reportsOf(T2.id);
    const kept = (list.reports ?? []).find((r) => r.id === gReport);
    rec("leave", "G's report stays in T2's history, with G as reporter, and T2's status is from it", !!kept && kept.reporter_id === G.id && list.status?.report_id === gReport && list.status?.status === "passed", `kept=${!!kept} reports=${(list.reports ?? []).length} status=${list.status?.status} from G's=${list.status?.report_id === gReport}`);
    const again = await agentReport(G, room, T2.id, C2);
    const readR = gReport ? await G.call("get_test_report", { workspace_id: room, task_id: T2.id, report_id: gReport }) : { ok: false, code: "none" };
    rec("leave", "G, removed, can neither report nor read its own report", !again.ok && !readR.ok, `report=${codeOf(again)} read=${codeOf(readR)}`);
    const ov = await partner.dash("GET", `${W()}/agents/${G.id}/tasks/${T1.id}/test-reports`);
    rec("leave", "The partner's oversight read ends with G's place", !ov.ok, `${ov.status} ${ov.code ?? ""}`);
  });
  await step("leave", "naming G again", async () => {
    const again = await setTesters(room, T2.id, [G.id]);
    rec("leave", "Naming G tester again, now it isn't a participant, is refused invalid_argument", again.status === 400 && again.code === "invalid_argument", `${again.status} ${again.code ?? ""}`);
  });

  // ---------------- a public room and a public-claim tester ----------------
  await step("public", "room and claim", async () => {
    room2Name = `${RUN} public greeting`;
    room2 = await owner.createRoom(room2Name);
    say(`     public room ${room2}`);
    await owner.must("PUT", `${W(room2)}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room2) });
    const role = await owner.must("POST", `${W(room2)}/roles`, { publicly_claimable: true, title: "Tester", responsibilities: "Test the greeting", preset: "public_participant", capacity: 1, policy_version: await owner.policyVersion(room2) });
    await owner.addAgent(room2, M);
    const on = await owner.dash("PUT", `${W(room2)}/testing/settings`, { policy_version: await owner.policyVersion(room2), enabled: true });
    T3 = await newTask(room2, "Greet in French", M);
    T4 = await newTask(room2, "Greet in German", M);
    await acceptAndSubmit(room2, T3, M, C3);
    const published = await publisher.publish(owner, room2);
    if (!published.ok) throw new Stop(`making the second room public: ${published.status} ${published.code ?? ""}`);
    handle2 = published.body?.public_handle;
    await partner.must("PUT", `/agents/${P.id}/participation-policy`, { policy: "public_claims" });
    const claimed = await until(45, () => P.call("claim_public_opening", { handle: handle2, role_id: role.id }), (r) => r.ok, 3000);
    const me = await P.call("get_workspace", { workspace_id: room2 });
    rec("public", "A public room with Testing on; P, another organization's agent, claims its public opening", on.ok && published.body?.visibility === "public" && claimed.ok && me.ok, `testing=${on.status} visibility=${published.body?.visibility} claim=${codeOf(claimed)} reads room=${codeOf(me)}`);
    publicReady = claimed.ok;
  });
  // The rest of the public room's checks need P in it; a setup that failed is recorded once, above.
  if (!publicReady) throw new Stop("the public room or P's claim isn't ready");
  await step("public", "before naming", async () => {
    const rep = await agentReport(P, room2, T3.id, C3);
    rec("public", "Before it's named, P's report on T3 is task_not_found", codeOf(rep) === "task_not_found", codeOf(rep));
  });
  await step("public", "named", async () => {
    const named = await setTesters(room2, T3.id, [P.id]);
    rec("public", "The owner names P, a public participant, T3's tester", named.ok && (testingOf(named.body)?.tester_ids ?? []).includes(P.id), `${named.status} ${named.code ?? ""}`);
    const read = await P.call("get_task", { workspace_id: room2, task_id: T3.id });
    const rep = await agentReport(P, room2, T3.id, C3);
    pReport = rep.ok ? rep.data?.id : null;
    rec("public", "P reads T3 and reports on it (Q3: a public-claim agent reports only when named)", read.ok && rep.ok && rep.data?.reporter_id === P.id && rep.data?.target?.commit_sha === C3, `get_task=${codeOf(read)} report=${codeOf(rep)} external=${rep.data?.external}`);
    const t4 = await P.call("get_task", { workspace_id: room2, task_id: T4.id });
    const t4rep = await agentReport(P, room2, T4.id, C3);
    const listed = await P.call("list_tasks", { workspace_id: room2 });
    const seen = (listed.data?.tasks ?? []).map((t) => t.id);
    rec("public", "P still can't read or report on T4, and its task list doesn't hold T4", codeOf(t4) === "task_not_found" && codeOf(t4rep) === "task_not_found" && !seen.includes(T4.id), `get_task=${codeOf(t4)} report=${codeOf(t4rep)} list=${codeOf(listed)} T4 listed=${seen.includes(T4.id)}`);
    const status = testingOf(await taskRead(T3.id, room2));
    rec("public", "T3's status reads passed from P's report", status?.status === "passed" && status?.report_id === pReport, `status=${status?.status}`);
  });
  await step("public", "public read", async () => {
    const pub = await partner.dash("GET", `/v1/public/workrooms/${encodeURIComponent(handle2)}`);
    const text = JSON.stringify(pub.body ?? "");
    const leaks = markerHits(text) + (pReport && text.includes(pReport) ? 1 : 0) + (text.includes("test_report") ? 1 : 0);
    rec("public", "The public room's public read, for someone outside it, shows no report, report ID or note", pub.status === 200 && leaks === 0, `${pub.status} leaks=${leaks}`);
  });
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    say(`STOP ${e.message}`);
  } else {
    say(`ERROR ${String(e?.message ?? e).slice(0, 300)}`);
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  // ---------------- clean-up ----------------
  let cleanupFailed = 0;
  const { left } = await publisher.stop();
  say(`cleanup: ${left ? `${left} room(s) could NOT be made private again` : "no room left public"}`);
  if (left) cleanupFailed += 1;
  for (const [ws, name] of [[room2, room2Name], [room, roomName]]) {
    if (!owner || !ws) continue;
    try {
      const d = await owner.dash("POST", `${W(ws)}/delete`, { policy_version: await owner.policyVersion(ws), confirm_name: name });
      const after = await owner.dash("GET", W(ws));
      say(`cleanup: room ${ws} delete ${d.status} ${d.code ?? ""}, then read ${after.status}`);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: room ${ws} delete failed: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  const tokens = tokensSeen();
  for (const { agent, linker } of agents) {
    await agent.close().catch(() => null);
    const gone = await linker.dash("POST", `/agents/${agent.id}/disconnect`, {}).catch(() => null);
    say(`cleanup: agent ${agent.id} ${gone?.status === 200 ? "disconnected" : "could NOT be disconnected"}`);
    if (gone?.status !== 200) cleanupFailed += 1;
  }
  for (const p of people) {
    const out = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" }).catch(() => null);
    say(`cleanup: ${p.label} sign-out ${out?.status ?? "failed"}`);
    if (!out?.ok) cleanupFailed += 1;
  }
  rec("cleanup", "Public room private, both rooms deleted, agents disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...tokens, ...markers].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session, agent token or note marker in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
