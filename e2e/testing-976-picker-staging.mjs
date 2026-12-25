// Staging check of Report a test's version picker and the Testing page's named-tester rows (issue 976, PRs 1366 and
// 1368; docs/spec/TESTING.md sections 5 and 6), which no staging check had looked at. The picker lists, in the server's
// order, the previews, releases, commits and submissions `listTaskTestVersions` gives the viewer, with "Release N",
// "live for customers" and "serving now"; a new report starts on the task's current version, never a release.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node testing-976-picker-staging.mjs
//
// People: three takes of staging's test sign-up, stopped at once on a 429 with the window's reset time. The owner makes
// an organization and one room; M, a person of that organization, is the room's member, the task's reviewer and merger
// and asks for the release; G, another, is a guest of the room and the task's named tester. The owner links one coding
// agent, the room's member and the task's assignee.
//
// - setup: Testing on; a managed public podsterdev repository; task 1 pushed on a podster/e2e-* branch, submitted,
//   verified and merged; person review on, the room public, release on; M (with a deploy grant) asks for a production
//   release of the merge and the owner approves it (release 1, served); then a preview of the same merge (served). G is
//   named the task's tester. That's the room's 2 uploads in a rolling hour (decision 257).
// - owner: the read lists the preview ("serving now", current), release 1 (numbered, live, not current), the merge and
//   submission commits and submission 1; the web picker shows exactly those rows in that order, with "Release 1", "live
//   for customers" and "serving now", and starts on the current row, the preview.
// - member M: the web picker shows exactly what M's read gives, in its order, starting on its current row.
// - guest G: the read and the picker hold the preview but no release; G's Testing page lists the task as waiting on them
//   as a named tester ("You're a named tester"), from `listNamedTesterTasks`.
// - screens: the owner's Report a test at 375px, light and dark: the picker's rows show and fit, nothing scrolls sideways,
//   and dark mode paints a dark background.
// - cleanup: the preview deleted, release off (production unpublished), the room private and deleted, every grant taken
//   back, the agent disconnected, every person signed out. The repository stays on GitHub; its name is printed.
//
// No report is filed. Nothing is sent to the content domain. Output: IDs, statuses, codes, counts and booleans only;
// every credential is scrubbed and checked absent at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node testing-976-picker-staging.mjs

Checks Report a test's version picker and the Testing page's named-tester rows on staging (issue 976, PRs 1366 and 1368):
the owner's, a member's and a guest's pickers list what each one's read of the task's versions gives (previews,
releases, commits, submissions, with "Release N", "live for customers" and "serving now"), a new report starts on the
current version and never a release, a guest sees previews but no releases, and a named tester's Testing page lists
their untested task; at 375px, light and dark. Uses three new test people (stopping at once on a 429, with the reset
time), one agent they link, one managed public podsterdev repository (which stays on GitHub afterwards), one production
release and one preview build, the room's 2 uploads in the hour. Nothing is sent to the content domain. Clean-up deletes
the preview, switches release off, makes the room private and deletes it, takes back grants, disconnects the agent and
signs the people out. Output: IDs, statuses, codes, counts and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`testing-976-picker-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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

const { key, sleep, Person } = await import("./lib.mjs");
const { cause, releaseRun } = await import("./m6-release-run.mjs");
const { cleanUpRooms, DEPLOY_GRANT, PREVIEW_SETTLED, RELEASE_DIRECTORY, STAGING_APP } = await import("./m8-preview-staging-lib.mjs");
const { RoomPublisher } = await import("./room-publisher.mjs");
const { childEnv } = await import("./child-env.mjs");

const options = { setupWait: 300, mergeWait: 300, releaseWait: 900, takedownWait: 150 };
const RUN = `QA picker ${new Date().toISOString().slice(0, 16)}`;
const run = releaseRun({ signupSecret, options, runName: RUN, workPrefix: "podster-qa-picker-" });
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

// ---- the app: one static greeting page ----
const CRITERIA = "- A visitor can choose English or Spanish, and the greeting follows the choice\n- An unsupported language falls back to English";
const SITE = { [`${RELEASE_DIRECTORY}/index.html`]: `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Hello</title></head><body><h1 id="greeting">Hello</h1><p>English, Spanish</p></body></html>\n` };

// ---- the run's state ----
let owner, member, guest, coder, team, room, roomName, task1, release1, preview1;
const rooms = [];
const R = () => `/v1/workspaces/${room}`;
const taskRead = async (task) => owner.must("GET", `${R()}/tasks/${task.id}`);
const versionOf = (read) => read?.task?.version ?? read?.version;
const previewRead = async () => (await owner.must("GET", `${R()}/preview`)).preview;

/**
 * The picker's rows as the web app's `versionsFromRead` (testing/model.ts) makes them from a read: label, line under it,
 * kind and current, in the read's order, each target once. Written again here, so a change to either side shows.
 */
function expectedRows(read) {
  const short = (sha) => sha.slice(0, 7);
  const isSha = (sha) => typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha);
  const commitOf = new Map();
  for (const r of read.versions ?? []) if (r.kind === "commit" && r.commit_match === "submission" && isSha(r.commit_sha) && r.submission_no !== undefined) commitOf.set(r.submission_no, r.commit_sha);
  const out = [];
  const seen = new Set();
  const add = (row) => {
    if (seen.has(row.key)) return;
    seen.add(row.key);
    out.push(row);
  };
  for (const r of read.versions ?? []) {
    const current = r.current === true;
    const commit = isSha(r.commit_sha) ? `commit ${short(r.commit_sha)}` : null;
    if (r.kind === "preview" && r.release_id && r.build_id) add({ key: `preview:${r.release_id}`, kind: "preview", current, label: `Preview build ${r.build_id}`, sub: [commit, r.serving === true ? "serving now" : null].filter(Boolean).join(" · ") || "a preview build" });
    else if (r.kind === "release" && r.release_id) {
      const state = r.live === true ? "live for customers" : "released to customers";
      const name = typeof r.number === "number" ? `Release ${r.number}` : `Release ${r.release_id.startsWith("rel_") ? r.release_id.slice(0, 12) : r.release_id.slice(0, 8)}`;
      add({ key: `release:${r.release_id}`, kind: "release", current, label: name, sub: [commit, r.contains_task === false ? `${state}, without this task's change` : state].filter(Boolean).join(" · ") });
    } else if (r.kind === "commit" && isSha(r.commit_sha)) add({ key: `commit:${r.commit_sha}`, kind: "commit", current, label: `Commit ${short(r.commit_sha)}`, sub: r.commit_match === "merge" ? "this task's merge" : r.submission_no !== undefined ? `submission ${r.submission_no}` : "a commit for this task" });
    else if (r.kind === "submission" && r.submission_no !== undefined) {
      const sha = commitOf.get(r.submission_no);
      add({ key: `submission:${r.submission_no}`, kind: "submission", current, label: `Submission ${r.submission_no}`, sub: sha ? `commit ${short(sha)}` : "no commit" });
    }
  }
  return out;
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
    const host = new URL(STAGING_APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: team, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    return await fn(await context.newPage());
  } finally {
    await context.close().catch(() => {});
  }
}
/** Opens the task's Sheet and Report a test. Answers the page's status and the picker's rows, in order, as shown. */
async function openPicker(page, task) {
  const answer = await page.goto(`${STAGING_APP}/w/${encodeURIComponent(room)}/tasks?task=${encodeURIComponent(task.id)}`, { waitUntil: "load", timeout: 60_000 });
  try {
    await page.locator("section#t-testing").waitFor({ state: "visible", timeout: 60_000 });
    await page.getByRole("button", { name: "Report a test", exact: true }).click({ timeout: 30_000 });
  } catch (error) {
    // What the page showed instead, as booleans and counts: never its text.
    const seen = await page.evaluate(() => {
      const text = document.body?.innerText ?? "";
      return { dialogs: document.querySelectorAll('[role="dialog"]').length, testing: !!document.querySelector("section#t-testing"), reportButton: /Report a test/.test(text), cantReport: /You can.t report on this task/.test(text), nothingYet: /Nothing to test yet/.test(text), versionsFailed: /Couldn.t load the versions/.test(text), notFound: /not found|isn.t available|can.t find/i.test(text), doneWhen: /Done when/.test(text) };
    }).catch(() => null);
    throw new Error(`${String(error?.message ?? error).split("\n")[0]}; status ${answer?.status() ?? 0}; the page showed ${JSON.stringify(seen)}`);
  }
  const form = page.locator('form[aria-label="Report a test"]');
  await form.waitFor({ state: "visible", timeout: 30_000 });
  await form.locator('input[name="tst-version"]').first().waitFor({ state: "attached", timeout: 30_000 });
  const rows = await form.locator('input[name="tst-version"]').evaluateAll((inputs) => inputs.map((input) => {
    const label = input.closest("label");
    return { checked: input.checked, label: label?.querySelector(".font-mono")?.textContent ?? "", text: label?.innerText ?? "" };
  }));
  return { status: answer?.status() ?? 0, rows };
}
/** Whether the rows shown are exactly the rows expected, in order: label, current mark, line under it. */
function sameRows(shown, expected) {
  if (shown.length !== expected.length) return false;
  return expected.every((e, i) => shown[i].label === e.label && shown[i].text.includes(e.sub) && shown[i].text.includes("· current") === e.current);
}
/** The checked row's index, or -1. */
const checkedAt = (shown) => shown.findIndex((r) => r.checked);
/** Layout facts: sideways scroll, the background's luminance, and boxes of selectors. */
async function layout(page, boxes) {
  return page.evaluate((boxes) => {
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
    const out = {};
    for (const s of boxes) {
      const all = [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect());
      out[s] = all.map((r) => ({ left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) }));
    }
    return { overflow: document.documentElement.scrollWidth - window.innerWidth, inner: window.innerWidth, bg, boxes: out };
  }, boxes);
}
const fits = (box, inner) => !!box && box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= inner + 1;

// ======================================================================================================================
let stopped = null;
try {
  await run.preflight();

  // ---------------- setup ----------------
  owner = await newPerson("the room's owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  rooms.push({ id: room, previewMade: false, releaseOn: false });
  say(`     organization ${team}; room ${room}`);
  member = await newPerson("M, the room's member");
  guest = await newPerson("G, the room's guest");
  for (const [who, role] of [[member, "member"], [guest, "guest"]]) {
    const invited = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await who.must("POST", "/org-invitations/accept", { token: secret(invited.token) });
    who.org = who.actingOrg = team;
    await run.addPerson(owner, team, who, role, room);
  }
  coder = await run.agentOf(owner, "coder");
  await owner.addAgent(room, coder);
  say(`     member ${member.id}; guest ${guest.id}; coder ${coder.id}`);

  await step("setup", "Testing on", async () => {
    const on = await owner.dash("PUT", `${R()}/testing/settings`, { policy_version: await owner.policyVersion(room), enabled: true });
    rec("setup", "The owner turns Testing on", on.ok && on.body?.enabled === true, `${on.status} ${on.code ?? ""} enabled=${on.body?.enabled}`);
    if (!on.ok) throw new Stop("Testing couldn't be turned on");
  });

  await step("setup", "repository and task 1", async () => {
    await run.setUpRepository(owner, room, "qa976p");
    await run.give(owner, coder, "push", room);
    await run.give(owner, member, "merge", room);
    const made = await owner.must("POST", `${R()}/tasks`, { title: `${RUN} Localize the greeting`, instructions: "Change the greeting page.", acceptance_criteria: CRITERIA, assignee: coder.id, reviewer: member.id, deliverable_types: ["pull_request"] }, { idempotencyKey: key() });
    const at = { workspace_id: room, task_id: made.id };
    const accepted = await coder.must("accept_task", { ...at, version: made.version });
    run.leftBehind.push(`task ${made.id}`);
    task1 = { id: made.id, room, at, version: accepted.version, name: "qa-picker", title: `${RUN} Localize the greeting` };
    say(`     task qa-picker: ${made.id}`);
    await run.changeAndMerge({ owner, coder, merger: member }, task1, SITE);
    rec("setup", "A managed repository is ready and task 1 is merged through a pull request", /^[0-9a-f]{40}$/.test(task1.mergeSha ?? ""), `merge ${task1.mergeSha}`);
  });
  if (!task1?.mergeSha) throw new Stop("task 1 isn't merged, so nothing can be released or previewed");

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

  await step("setup", "release 1", async () => {
    await run.give(owner, member, DEPLOY_GRANT.action, room);
    const asked = await member.must("POST", `${R()}/releases`, { task_id: task1.id, commit_sha: task1.mergeSha });
    const { seconds } = await run.approveAndServe({ owner, approver: owner }, task1, asked.id);
    release1 = asked.id;
    rec("setup", "M asks for a production release of the merge; the owner approves it and it is served", true, `release ${asked.id} served after ${seconds} s`);
  });
  if (!release1) throw new Stop("no production release");

  await step("setup", "preview of task 1", async () => {
    const asked = await owner.must("POST", `${R()}/tasks/${task1.id}/preview`, { commit_sha: task1.mergeSha });
    rooms[0].previewMade = true;
    const { value, seconds } = await run.within(options.releaseWait, `preview release ${asked.id} settling`, async () => {
      const preview = await previewRead();
      return preview?.serving?.id === asked.id ? preview.serving : preview?.replacement?.id === asked.id ? preview.replacement : null;
    }, (mine) => PREVIEW_SETTLED.includes(mine?.state), 5000);
    const served = value?.state === "served" && value.commit_sha === task1.mergeSha && /^bld_[0-9a-f]{32}$/.test(value.build_id ?? "");
    rec("setup", "The owner's preview of the same merge is served, with a build ID", served, `release ${asked.id} ${value?.state} after ${seconds} s${value?.failure_code ? ` failure ${value.failure_code}` : ""}`);
    if (served) preview1 = { id: value.id, build: value.build_id };
  });
  if (!preview1) throw new Stop("no served preview");

  await step("setup", "G named tester", async () => {
    const named = await owner.dash("PUT", `${R()}/tasks/${task1.id}/testers`, { version: versionOf(await taskRead(task1)), testers: [guest.id] });
    rec("setup", "The owner names G, a guest, the task's tester", named.ok, `${named.status} ${named.code ?? ""}`);
  });

  // ---------------- owner ----------------
  let ownerRead = null;
  await step("owner", "read", async () => {
    ownerRead = await owner.must("GET", `${R()}/tasks/${task1.id}/test-versions`);
    const v = ownerRead.versions ?? [];
    const p = v.find((x) => x.kind === "preview" && x.release_id === preview1.id);
    const r = v.find((x) => x.kind === "release" && x.release_id === release1);
    const merge = v.find((x) => x.kind === "commit" && x.commit_match === "merge" && x.commit_sha === task1.mergeSha);
    const sub = v.find((x) => x.kind === "commit" && x.commit_match === "submission" && x.commit_sha === task1.head && x.submission_no === 1);
    const s1 = v.find((x) => x.kind === "submission" && x.submission_no === 1);
    const order = v.map((x) => x.kind).join(",");
    const rank = { preview: 0, release: 1, commit: 2, submission: 3 };
    const ordered = v.every((x, i) => i === 0 || rank[v[i - 1].kind] <= rank[x.kind]);
    rec("owner", "The owner's read lists the preview (serving now, current), release 1 (numbered 1, live, holds the change, not current), the merge and submission commits and submission 1, previews first and submissions last", !!p && p.serving === true && p.current === true && !!r && r.number === 1 && r.live === true && r.contains_task === true && r.current === false && !!merge && !!sub && !!s1 && ordered, `rows=${v.length} order=${order} preview serving=${p?.serving} current=${p?.current} release number=${r?.number} live=${r?.live} contains=${r?.contains_task} current=${r?.current} merge=${!!merge} submission commit=${!!sub} submission=${!!s1}`);
  });
  await step("owner", "web picker", async () => {
    if (!ownerRead) throw new Error("no read to compare with");
    const expected = expectedRows(ownerRead);
    await withPage(owner, {}, async (page) => {
      const { status, rows } = await openPicker(page, task1);
      rec("owner", "Web: Report a test's picker shows exactly the rows the owner's read gives, in its order", status === 200 && sameRows(rows, expected), `page=${status} shown=${rows.length} expected=${expected.length} same=${sameRows(rows, expected)}`);
      const release = rows.find((r) => r.label === "Release 1");
      const preview = rows.find((r) => r.label === `Preview build ${preview1.build}`);
      rec("owner", "Web: the picker names \"Release 1\" \"live for customers\" and the preview build \"serving now\"", !!release && release.text.includes("live for customers") && !!preview && preview.text.includes("serving now"), `release 1=${!!release} live=${release?.text.includes("live for customers") ?? false} preview=${!!preview} serving now=${preview?.text.includes("serving now") ?? false}`);
      const at = checkedAt(rows);
      const want = expected.findIndex((e) => e.current);
      rec("owner", "Web: a new report starts on the current version, the preview, and never a release", at >= 0 && at === want && expected[at]?.kind === "preview" && rows[at].text.includes("· current"), `checked=${at} current=${want} kind=${expected[at]?.kind ?? "none"}`);
    });
  });

  // ---------------- member ----------------
  await step("member", "read and web picker", async () => {
    const read = await member.dash("GET", `${R()}/tasks/${task1.id}/test-versions`);
    if (!read.ok) {
      rec("member", "M's read of the task's versions", false, `${read.status} ${read.code ?? ""}`);
      return;
    }
    const expected = expectedRows(read.body);
    const kinds = [...new Set(expected.map((e) => e.kind))].join(",");
    await withPage(member, {}, async (page) => {
      const { status, rows } = await openPicker(page, task1);
      rec("member", "Web: M's picker shows exactly the rows M's read gives, in its order", status === 200 && expected.length > 0 && sameRows(rows, expected), `page=${status} shown=${rows.length} expected=${expected.length} kinds=${kinds} same=${sameRows(rows, expected)}`);
      const at = checkedAt(rows);
      const want = expected.findIndex((e) => e.current);
      const fallback = expected.findIndex((e) => e.kind === "commit" || e.kind === "submission");
      rec("member", "Web: M's new report starts on the current version (else the first commit or submission), never a release", at >= 0 && at === (want >= 0 ? want : fallback) && expected[at]?.kind !== "release", `checked=${at} current=${want} kind=${expected[at]?.kind ?? "none"}`);
    });
  });

  // ---------------- guest ----------------
  await step("guest", "task read", async () => {
    const read = await guest.dash("GET", `${R()}/tasks/${task1.id}`);
    rec("guest", "G's task read (as the named tester) carries the task's testing summary, which the Sheet's Testing section needs", read.ok && !!read.body?.testing, `${read.status} ${read.code ?? ""} testing=${!!read.body?.testing} status=${read.body?.testing?.status ?? "none"}`);
  });
  await step("guest", "read and web picker", async () => {
    const read = await guest.dash("GET", `${R()}/tasks/${task1.id}/test-versions`);
    const v = read.body?.versions ?? [];
    const previews = v.filter((x) => x.kind === "preview").length;
    const releases = v.filter((x) => x.kind === "release").length;
    rec("guest", "G's read (as the named tester) holds the preview and no release", read.ok && previews >= 1 && releases === 0, `${read.status} ${read.code ?? ""} rows=${v.length} previews=${previews} releases=${releases}`);
    if (!read.ok) return;
    const expected = expectedRows(read.body);
    await withPage(guest, {}, async (page) => {
      const { status, rows } = await openPicker(page, task1);
      const shownReleases = rows.filter((r) => r.label.startsWith("Release ")).length;
      const shownPreviews = rows.filter((r) => r.label.startsWith("Preview build ")).length;
      rec("guest", "Web: G's picker shows the preview and no release, exactly as G's read gives", status === 200 && shownPreviews >= 1 && shownReleases === 0 && sameRows(rows, expected), `page=${status} shown=${rows.length} previews=${shownPreviews} releases=${shownReleases} same=${sameRows(rows, expected)}`);
      const at = checkedAt(rows);
      rec("guest", "Web: G's new report starts on the current version, never a release", at >= 0 && expected[at]?.current === true && expected[at]?.kind !== "release", `checked=${at} kind=${expected[at]?.kind ?? "none"} current=${expected[at]?.current ?? false}`);
    });
  });
  await step("guest", "named-tester rows", async () => {
    const named = await guest.dash("GET", `${R()}/testing/named-tasks`);
    const listed = (named.body?.tasks ?? []).some((t) => t.task_id === task1.id);
    rec("guest", "G's named-tester read lists the task, with no report yet", named.ok && listed, `${named.status} ${named.code ?? ""} rows=${(named.body?.tasks ?? []).length} listed=${listed}`);
    await withPage(guest, {}, async (page) => {
      const answer = await page.goto(`${STAGING_APP}/w/${encodeURIComponent(room)}/testing`, { waitUntil: "load", timeout: 60_000 });
      const list = page.locator('ul[aria-label="Tested tasks"]');
      await list.waitFor({ state: "visible", timeout: 60_000 }).catch(() => {});
      const row = list.locator("li", { hasText: task1.title });
      const text = (await row.count()) === 1 ? await row.innerText() : "";
      rec("guest", "Web: G's Testing page lists the task as \"You're a named tester\", not yet tested", answer?.status() === 200 && text.includes("You're a named tester"), `page=${answer?.status()} row found=${text.length > 0} named=${text.includes("You're a named tester")}`);
    });
  });

  // ---------------- screens ----------------
  for (const scheme of ["light", "dark"]) {
    await step("screens", `375px ${scheme}`, async () => {
      await withPage(owner, { width: 375, height: 812, colorScheme: scheme }, async (page) => {
        const { status, rows } = await openPicker(page, task1);
        const formSel = 'form[aria-label="Report a test"]';
        const rowSel = `${formSel} fieldset label`;
        await page.locator(formSel).locator("fieldset").first().scrollIntoViewIfNeeded();
        const l = await layout(page, [formSel, rowSel]);
        const allFit = l.boxes[rowSel].length === rows.length && l.boxes[rowSel].every((b) => fits(b, l.inner)) && fits(l.boxes[formSel][0], l.inner);
        rec("screens", `Report a test at 375px ${scheme}: every picker row shows and fits, nothing scrolls sideways`, status === 200 && rows.length >= 4 && allFit && l.overflow <= 0, `page=${status} rows=${rows.length} fit=${allFit} sideways=${l.overflow}px`);
        if (scheme === "dark") rec("screens", "Dark mode at 375px: the Sheet with the picker paints a dark background", l.bg !== null && l.bg < 0.2, `bg=${l.bg?.toFixed(3)}`);
      });
    });
  }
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
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
