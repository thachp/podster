// Staging check of Testing's preview parts (issue 976, docs/spec/TESTING.md section 10): QA-01's report on a served
// preview build and QA-05's replacement build, which the first staging check (docs/testing-976-staging-report.md) left
// not run. A report names a preview release by its ID and the room checks it reached `served`; nothing here fetches the
// preview's page, so nothing is sent to the content domain.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node testing-976-preview-staging.mjs
//
// People: two takes of staging's test sign-up. The owner makes an organization and one room; an admin of that
// organization is the room's admin, the tasks' reviewer and their merger. The owner links one coding agent, the room's
// member and the tasks' assignee.
//
// - setup: Testing on; a managed public podsterdev repository; task 1 ("Localize the greeting", three criteria) pushed
//   on a podster/e2e-* branch, submitted, verified and merged; person review on, the room public (a release switch needs
//   a public room, decision 213, and a preview everything release needs but that), release switched on in the room.
// - preview 1: the owner asks for a preview of task 1's merge; it is served with its build ID.
// - QA-01: the owner reports manually on preview 1. The report names the preview release, its build ID and its commit;
//   per-item results show on the task, its report list and the Testing page, in the API and in the web app. The coding
//   agent naming the preview is refused version_not_viewable; an unknown preview is version_unknown.
// - preview 2: task 2 ("Add French") merged and previewed; preview 2 replaces preview 1 and is known to hold task 1's
//   merge.
// - QA-05: task 1's status is stale ("Not tested on the current build" in the web app) and the earlier report still
//   names build 1; a new report on preview 2 makes it passed again, and both are in its history. A later pass on build 1
//   is kept as history and changes nothing.
// - cleanup: the preview deleted, release off, the room private and deleted, every grant taken back, the agent
//   disconnected, both people signed out. The repository stays on GitHub (the product has no delete); its name is
//   printed for the owner.
//
// The room uploads twice, its 2 uploads in a rolling hour (decision 257). Output: IDs, statuses, codes, counts and
// booleans only; every credential is scrubbed and checked absent at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node testing-976-preview-staging.mjs

Checks Testing's preview parts on staging (issue 976, TESTING.md QA-01 and QA-05): a person's report on a served
preview build names its build ID and commit, and a replacement preview makes that report "not tested on the current
build" while both stay in history. Uses two new test people, one agent they link, one managed public podsterdev
repository (which stays on GitHub afterwards) and two preview builds, the room's 2 uploads in the hour. Nothing is
sent to the content domain. Clean-up deletes the preview, switches release off, makes the room private and deletes it,
takes back grants, disconnects the agent and signs the people out. Output: IDs, statuses, codes, counts and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`testing-976-preview-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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
const { key, sleep } = await import("./lib.mjs");
const { cause, releaseRun } = await import("./m6-release-run.mjs");
const { cleanUpRooms, PREVIEW_SETTLED, RELEASE_DIRECTORY, STAGING_APP } = await import("./m8-preview-staging-lib.mjs");
const { RoomPublisher } = await import("./room-publisher.mjs");
const { childEnv } = await import("./child-env.mjs");

const options = { setupWait: 300, mergeWait: 300, releaseWait: 900, takedownWait: 150 };
const RUN = `QA preview ${new Date().toISOString().slice(0, 16)}`;
const run = releaseRun({ signupSecret, options, runName: RUN, workPrefix: "podster-qa-preview-" });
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

// ---- the app: a greeting page per build, static ----
const CRITERIA_1 = "- A visitor can choose English or Spanish explicitly, and the greeting follows the choice\n- With no choice, the greeting follows the browser's preferred language\n- An unsupported language falls back to English";
const CRITERIA_2 = "- A visitor can choose French, and the greeting is in French";
const site = (build, languages) => ({
  [`${RELEASE_DIRECTORY}/index.html`]: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Hello</title></head><body><h1 id="greeting">Hello</h1><p id="build">${build}</p><p>${languages.join(", ")}</p></body></html>\n`,
});

// ---- the run's state ----
let owner, admin, coder, team, room, roomName;
let task1, task2, preview1, preview2;
const rooms = [];
const R = () => `/v1/workspaces/${room}`;
/** A random marker in each report's notes, so their text can be looked for; never printed. */
const marker = () => `qa-${randomBytes(6).toString("hex")}`;
const allPassed = (n) => Array.from({ length: n }, (_, i) => ({ item_no: i + 1, result: "passed" }));

async function newTask(name, title, criteria) {
  const made = await owner.must("POST", `${R()}/tasks`, { title, instructions: "Change the greeting page.", acceptance_criteria: criteria, assignee: coder.id, reviewer: admin.id, deliverable_types: ["pull_request"] }, { idempotencyKey: key() });
  const ids = { workspace_id: room, task_id: made.id };
  const accepted = await coder.must("accept_task", { ...ids, version: made.version });
  run.leftBehind.push(`task ${made.id}`);
  say(`     task ${name}: ${made.id}`);
  return { id: made.id, room, at: ids, version: accepted.version, name, title };
}
const taskRead = async (task) => owner.must("GET", `${R()}/tasks/${task.id}`);
const testingOf = (read) => read?.testing ?? read?.task?.testing ?? null;
const versionOf = (read) => read?.task?.version ?? read?.version;
const reportsOf = async (task) => owner.must("GET", `${R()}/tasks/${task.id}/test-reports`);
const versionsOf = async (task) => owner.must("GET", `${R()}/tasks/${task.id}/test-versions`);
const pageOf = async (status) => owner.must("GET", `${R()}/test-reports${status ? `?status=${status}` : ""}`);
const previewRead = async () => (await owner.must("GET", `${R()}/preview`)).preview;

/** Asks for a preview of `task`'s merge and waits for it to settle. Answers the served release and the slot. */
async function previewOfTask(task) {
  const asked = await owner.must("POST", `${R()}/tasks/${task.id}/preview`, { commit_sha: task.mergeSha });
  rooms[0].previewMade = true;
  say(`     preview release ${asked.id} asked for: ${asked.state}`);
  const states = new Set([asked.state]);
  const { value, seconds } = await run.within(options.releaseWait, `preview release ${asked.id} settling`, async () => {
    const preview = await previewRead();
    const mine = preview?.serving?.id === asked.id ? preview.serving : preview?.replacement?.id === asked.id ? preview.replacement : null;
    if (mine) states.add(mine.state);
    return { preview, mine };
  }, ({ mine }) => PREVIEW_SETTLED.includes(mine?.state), 5000);
  say(`     preview release ${asked.id}: ${value.mine?.state} after ${seconds} s (states seen: ${[...states].join(", ")})${value.mine?.failure_code ? ` failure ${value.mine.failure_code}` : ""}`);
  return { asked, ...value, seconds };
}

/** The owner's report on `task` at the target given; answers the dash result. */
async function report(task, target, overall = "pass") {
  const read = await taskRead(task);
  const n = task === task1 ? 3 : 1;
  return owner.dash("POST", `${R()}/tasks/${task.id}/test-reports`, { task_version: versionOf(read), results: allPassed(n), overall, method: "manual", target, notes: `Checked by hand. ${marker()}` });
}

// ---- the web app ----
let browser = null;
async function webText(path, waitFor) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const host = new URL(STAGING_APP).hostname;
    const cookies = owner.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: team, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    const answer = await page.goto(`${STAGING_APP}${path}`, { waitUntil: "load", timeout: 60_000 });
    const deadline = Date.now() + 30_000;
    let text = "";
    for (;;) {
      text = await page.locator("body").innerText().catch(() => "");
      if (waitFor(text) || Date.now() > deadline) break;
      await sleep(1000);
    }
    return { status: answer?.status() ?? 0, text, page, context };
  } catch (error) {
    await context.close().catch(() => {});
    throw error;
  }
}
/** The Testing page's row for `title`, as text, from the list of tested tasks. */
async function testingRow(title, want) {
  const got = await webText(`/w/${encodeURIComponent(room)}/testing`, (text) => text.includes(title) && text.includes(want));
  try {
    const row = got.page.locator('ul[aria-label="Tested tasks"] li', { hasText: title });
    const rowText = (await row.count()) === 1 ? await row.innerText() : "";
    return { status: got.status, rowText };
  } finally {
    await got.context.close().catch(() => {});
  }
}
async function sheetText(task, want) {
  const got = await webText(`/w/${encodeURIComponent(room)}/tasks?task=${encodeURIComponent(task.id)}`, (text) => text.includes(want));
  await got.context.close().catch(() => {});
  return got;
}

// ======================================================================================================================
let stopped = null;
let r1 = null;
let r2 = null;
try {
  await run.preflight();

  // ---------------- setup ----------------
  owner = await run.person("the room's owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  rooms.push({ id: room, previewMade: false, releaseOn: false });
  say(`     organization ${team}; room ${room}`);
  admin = await run.person("the room's admin");
  {
    const invited = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await admin.must("POST", "/org-invitations/accept", { token: secret(invited.token) });
    admin.org = admin.actingOrg = team;
    await run.addPerson(owner, team, admin, "admin", room);
  }
  coder = await run.agentOf(owner, "coder");
  await owner.addAgent(room, coder);
  say(`     coder ${coder.id}`);

  await step("setup", "Testing on", async () => {
    const on = await owner.dash("PUT", `${R()}/testing/settings`, { policy_version: await owner.policyVersion(room), enabled: true });
    rec("setup", "The owner turns Testing on", on.ok && on.body?.enabled === true, `${on.status} ${on.code ?? ""} enabled=${on.body?.enabled}`);
    if (!on.ok) throw new Stop("Testing couldn't be turned on");
  });

  await step("setup", "repository and task 1", async () => {
    await run.setUpRepository(owner, room, "qa976");
    await run.give(owner, coder, "push", room);
    await run.give(owner, admin, "merge", room);
    task1 = await newTask("qa-localize", `${RUN} Localize the greeting`, CRITERIA_1);
    await run.changeAndMerge({ owner, coder, merger: admin }, task1, site("build-1", ["English", "Spanish"]));
    rec("setup", "A managed repository is ready and task 1 (three criteria) is merged through a pull request", /^[0-9a-f]{40}$/.test(task1.mergeSha ?? ""), `merge ${task1.mergeSha}`);
  });
  if (!task1?.mergeSha) throw new Stop("task 1 isn't merged, so nothing can be previewed");

  await step("setup", "public room and release on", async () => {
    const policy = await owner.dash("PUT", `${R()}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room) });
    if (!policy.ok) throw new Stop(`person review on: ${policy.status} ${policy.code ?? ""}`);
    const published = await publisher.publish(owner, room);
    if (!published.ok) throw new Stop(`making the room public: ${published.status} ${published.code ?? ""}`);
    rooms[0].releaseOn = true;
    const config = await owner.must("GET", `${R()}/release-config`);
    const on = await owner.dash("PUT", `${R()}/release-config`, { enabled: true, expected_version: config.version ?? 0 });
    rec("setup", "Person review on, the room public, release switched on in the room", on.ok && on.body?.enabled === true, `visibility=${published.body?.visibility} release ${on.status} ${on.code ?? ""}`);
    if (!on.ok) throw new Stop(`release on: ${on.status} ${on.code ?? ""}`);
  });

  // ---------------- preview 1 ----------------
  await step("preview-1", "preview of task 1", async () => {
    const got = await previewOfTask(task1);
    const s = got.preview?.serving;
    const served = s?.id === got.asked.id && s.state === "served" && s.commit_sha === task1.mergeSha && /^bld_[0-9a-f]{32}$/.test(s.build_id ?? "");
    rec("preview-1", "The owner's preview of task 1's merge is served, with a build ID, at that commit", served, `release ${got.asked.id} ${got.mine?.state ?? "unread"} build ${s?.build_id ?? "none"}`);
    if (!served) throw new Stop("preview 1 wasn't served");
    preview1 = { id: s.id, build: s.build_id, commit: s.commit_sha };
  });

  // ---------------- QA-01 ----------------
  await step("QA-01", "version picker", async () => {
    const v = (await versionsOf(task1)).versions ?? [];
    const row = v.find((x) => x.kind === "preview" && x.release_id === preview1.id);
    rec("QA-01", "The task's versions list preview 1 with its build ID and commit, as the current target", !!row && row.build_id === preview1.build && row.commit_sha === preview1.commit && row.current === true, `rows=${v.length} preview row=${!!row} current=${row?.current}`);
  });
  await step("QA-01", "report on the preview", async () => {
    const res = await report(task1, { kind: "preview", release_id: preview1.id });
    const b = res.body ?? {};
    const t = b.target ?? {};
    r1 = res.ok ? b.id : null;
    rec("QA-01", "The owner reports manually on preview 1: accepted", res.ok && /^trp_[0-9a-f]{32}$/.test(b.id ?? ""), `${res.status} ${res.code ?? ""} report ${b.id ?? "none"}`);
    rec("QA-01", "The report names the preview release, its build ID and its commit", t.kind === "preview" && t.release_id === preview1.id && t.build_id === preview1.build && t.commit_sha === preview1.commit, `kind=${t.kind} release=${t.release_id === preview1.id} build=${t.build_id === preview1.build} commit=${t.commit_sha === preview1.commit} match=${t.commit_match ?? "null"}`);
    rec("QA-01", "Three items, all passed; manual; the owner as reporter, not by the assignee", (b.results ?? []).length === 3 && b.results.every((r) => r.result === "passed") && b.method === "manual" && b.reporter_id === owner.id && b.by_assignee === false, `items=${(b.results ?? []).length} method=${b.method} reporter is owner=${b.reporter_id === owner.id} by_assignee=${b.by_assignee}`);
  });
  await step("QA-01", "shown on the task and the Testing page", async () => {
    const t = testingOf(await taskRead(task1));
    rec("QA-01", "getTask's testing is passed, from that report", t?.status === "passed" && t?.report_id === r1 && t?.reports === 1, `status=${t?.status} from r1=${t?.report_id === r1} reports=${t?.reports}`);
    const list = await reportsOf(task1);
    const one = (list.reports ?? []).find((r) => r.id === r1);
    rec("QA-01", "The task's report list holds it with its three items and the preview's build ID", list.status?.status === "passed" && !!one && one.results.length === 3 && one.target?.build_id === preview1.build, `status=${list.status?.status} listed=${!!one} items=${one?.results?.length}`);
    const page = await pageOf();
    const row = (page.tasks ?? []).find((x) => x.task_id === task1.id);
    rec("QA-01", "The Testing page has the task's row, passed, latest report r1", page.enabled === true && row?.testing?.status === "passed" && row?.latest_report_id === r1, `enabled=${page.enabled} rows=${(page.tasks ?? []).length} status=${row?.testing?.status} latest r1=${row?.latest_report_id === r1}`);
  });
  await step("QA-01", "web", async () => {
    const row = await testingRow(task1.title, "Passed on the current build");
    rec("QA-01", "Web: the Testing page shows the task \"Passed on the current build\"", row.status === 200 && row.rowText.includes("Passed on the current build"), `page=${row.status} row found=${row.rowText.length > 0} passed=${row.rowText.includes("Passed on the current build")}`);
    const want = `Passed on Preview build ${preview1.build}`;
    const sheet = await sheetText(task1, want);
    rec("QA-01", "Web: the task Sheet says it passed on preview build 1, by its build ID", sheet.status === 200 && sheet.text.includes(want), `page=${sheet.status} shown=${sheet.text.includes(want)}`);
  });
  await step("QA-01", "refusals", async () => {
    const read = await taskRead(task1);
    const agent = await coder.call("submit_test_report", { workspace_id: room, task_id: task1.id, task_version: versionOf(read), results: allPassed(3), overall: "pass", method: "automated", target: { kind: "preview", release_id: preview1.id }, idempotency_key: key() });
    rec("QA-01", "The coding agent (the assignee) naming the preview is refused version_not_viewable (QA-02's preview half)", !agent.ok && agent.code === "version_not_viewable", `ok=${agent.ok} code=${agent.code ?? ""}`);
    const unknown = await report(task1, { kind: "preview", release_id: `${preview1.id.slice(0, -6)}000000` });
    rec("QA-01", "A preview release the room doesn't know is 409 version_unknown", unknown.status === 409 && unknown.code === "version_unknown", `${unknown.status} ${unknown.code ?? ""}`);
  });

  // ---------------- preview 2 ----------------
  await step("preview-2", "task 2 and its preview", async () => {
    task2 = await newTask("qa-french", `${RUN} Add French`, CRITERIA_2);
    await run.changeAndMerge({ owner, coder, merger: admin }, task2, site("build-2", ["English", "Spanish", "French"]));
    const got = await previewOfTask(task2);
    const s = got.preview?.serving;
    const served = s?.id === got.asked.id && s.state === "served" && s.commit_sha === task2.mergeSha && /^bld_[0-9a-f]{32}$/.test(s.build_id ?? "");
    rec("preview-2", "The preview of task 2's merge is served in preview 1's place, with a new build ID", served && s.build_id !== preview1.build && got.preview.replacement === null, `release ${got.asked.id} ${got.mine?.state ?? "unread"} new build=${!!s && s.build_id !== preview1.build}`);
    if (!served) throw new Stop("preview 2 wasn't served");
    preview2 = { id: s.id, build: s.build_id, commit: s.commit_sha };
    const included = (s.merges?.included ?? []).some((m) => m.task_id === task1.id && m.merge_sha === task1.mergeSha);
    rec("preview-2", "Preview 2 is known to hold task 1's merge", included, `included=${(s.merges?.included ?? []).length} excluded=${(s.merges?.excluded ?? []).length} task 1 in=${included}`);
  });
  if (!preview2) throw new Stop("no replacement preview");

  // ---------------- QA-05 ----------------
  await step("QA-05", "stale", async () => {
    const t = testingOf(await taskRead(task1));
    rec("QA-05", "Task 1's testing is stale, not passed, after the replacement build", t?.status === "stale", `status=${t?.status} reports=${t?.reports}`);
    const stale = await pageOf("stale");
    rec("QA-05", "The Testing page's stale filter lists task 1", (stale.tasks ?? []).some((x) => x.task_id === task1.id && x.testing?.status === "stale"), `rows=${(stale.tasks ?? []).length}`);
    const v = (await versionsOf(task1)).versions ?? [];
    const p2 = v.find((x) => x.kind === "preview" && x.release_id === preview2.id);
    const p1 = v.find((x) => x.kind === "preview" && x.release_id === preview1.id);
    rec("QA-05", "The task's versions show preview 2 as current and preview 1 as an earlier build", p2?.current === true && p2?.build_id === preview2.build && (!p1 || p1.current === false), `preview 2 current=${p2?.current} preview 1 listed=${!!p1} current=${p1?.current ?? "n/a"}`);
    const one = await owner.must("GET", `${R()}/tasks/${task1.id}/test-reports/${r1}`);
    rec("QA-05", "The earlier report still names build 1 and its commit", one.target?.build_id === preview1.build && one.target?.commit_sha === preview1.commit && one.target?.release_id === preview1.id, `build 1=${one.target?.build_id === preview1.build} commit 1=${one.target?.commit_sha === preview1.commit}`);
  });
  await step("QA-05", "web stale", async () => {
    const row = await testingRow(task1.title, "Not tested on the current build");
    rec("QA-05", "Web: the Testing page shows task 1 \"Not tested on the current build\"", row.status === 200 && row.rowText.includes("Not tested on the current build"), `page=${row.status} row found=${row.rowText.length > 0} stale=${row.rowText.includes("Not tested on the current build")}`);
    const want = `Passed on Preview build ${preview1.build} · not tested on the current build`;
    const sheet = await sheetText(task1, want);
    rec("QA-05", "Web: the task Sheet says it passed on build 1 and isn't tested on the current build", sheet.status === 200 && sheet.text.includes(want), `page=${sheet.status} shown=${sheet.text.includes(want)}`);
  });
  await step("QA-05", "new report", async () => {
    const res = await report(task1, { kind: "preview", release_id: preview2.id });
    r2 = res.ok ? res.body.id : null;
    const t = res.body?.target ?? {};
    rec("QA-05", "A new report on preview 2 names build 2 and its commit", res.ok && t.build_id === preview2.build && t.commit_sha === preview2.commit, `${res.status} ${res.code ?? ""} build 2=${t.build_id === preview2.build} commit 2=${t.commit_sha === preview2.commit}`);
    const list = await reportsOf(task1);
    const ids = (list.reports ?? []).map((r) => r.id);
    rec("QA-05", "Status passed from the new report; history holds both, newest first", list.status?.status === "passed" && list.status?.report_id === r2 && ids.length === 2 && ids[0] === r2 && ids[1] === r1, `status=${list.status?.status} from r2=${list.status?.report_id === r2} reports=${ids.length} order ok=${ids[0] === r2 && ids[1] === r1}`);
    const row = await testingRow(task1.title, "2 reports");
    rec("QA-05", "Web: the Testing page shows task 1 passed with 2 reports", row.rowText.includes("Passed on the current build") && row.rowText.includes("2 reports"), `passed=${row.rowText.includes("Passed on the current build")} two=${row.rowText.includes("2 reports")}`);
  });
  await step("QA-05", "no carrying forward", async () => {
    const res = await report(task1, { kind: "preview", release_id: preview1.id });
    const t = testingOf(await taskRead(task1));
    rec("QA-05", "A later pass on build 1 is accepted as history and the status stays from the report on build 2", res.ok && t?.status === "passed" && t?.report_id === r2 && t?.reports === 3, `${res.status} ${res.code ?? ""} status=${t?.status} from r2=${t?.report_id === r2} reports=${t?.reports}`);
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
  const said = [];
  if (owner && room) {
    said.push(...(await cleanUpRooms(rooms, {
      readPreview: (id) => owner.dash("GET", `/v1/workspaces/${id}/preview`),
      deletePreview: async (id) => {
        const res = await run.target.http(`/api/v1/workspaces/${id}/preview`, { method: "DELETE", headers: { cookie: owner.cookie, origin: run.target.base, "idempotency-key": key(), "x-podster-org": team } });
        return { ok: res.ok, status: res.status };
      },
      readConfig: (id) => owner.dash("GET", `/v1/workspaces/${id}/release-config`),
      putConfig: (id, body) => owner.dash("PUT", `/v1/workspaces/${id}/release-config`, body),
    })));
  }
  const { left } = await publisher.stop();
  said.push(left ? `${left} room(s) could NOT be made private again` : "no room left public");
  if (left) cleanupFailed += 1;
  // Grants are taken back while the room still answers; deleting it first leaves nothing to revoke them through.
  for (const id of [...run.grants.keys()]) await run.takeBack(id).catch(() => null);
  if (owner && room) {
    try {
      const d = await owner.dash("POST", `${R()}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: roomName });
      const after = await owner.dash("GET", R());
      said.push(`room ${room} delete ${d.status} ${d.code ?? ""}, then read ${after.status}`);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      said.push(`room ${room} delete failed: ${cause(e).slice(0, 200)}`);
    }
  }
  if (said.some((line) => /could NOT|couldn't be read/.test(line))) cleanupFailed += 1;
  const sessionsSeen = [...run.sessions];
  const shared = await run.cleanUpShared();
  if (shared.some((line) => /could NOT/.test(line))) cleanupFailed += 1;
  for (const line of [...said, ...shared]) say(`cleanup: ${line}`);
  for (const [, repo] of run.repos) say(`left on GitHub for the owner to remove: ${repo.full}`);
  rec("cleanup", "Preview deleted, release off, room private and deleted, grants back, agent disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);

  const output = written.join("");
  const leaked = [signupSecret, ...sessionsSeen].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret or session in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${run.signUpsAsked}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
