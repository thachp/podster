// Staging check of the Deliverable field's web paths in a room with a linked repository (issue 977,
// docs/spec/DELIVERABLES.md), which docs/deliverables-977-staging-report.md's "Not covered" left open: the mismatch hint
// on New task and on the task page, the "Switch to no code" button, a no-code submission reviewed in the web app, editing
// a deliverable in place (and "Add a deliverable" on a task without one), and these screens at 375px and in dark mode.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node deliverables-977-web-staging.mjs
//
// People: one take of staging's test sign-up. The owner makes an organization and a private room, asks Podster for a
// managed public podsterdev repository for it, and links one coding agent, A, the room's member. Nothing is pushed: every
// task here is handed in as notes, so the repository is only what makes the room "linked".
//
// - setup: the room requires a deliverable (new rooms do on staging); the repository is ready; A is in the room.
// - new task (Playwright, child-env.mjs's environment, 1440x900 light): the Deliverable step says it's required; a code
//   task asking only for a Written answer shows the code hint ("Tick No code…"); ticking No code clears it; No code with
//   a Pull request shows the no-code hint ("Untick No code…"); unticking clears it. T1 (code, Written answer) is created
//   and offered to A, and T3 (no code, Pull request) is created open; the API reads both as sent.
// - task page: T1's side panel shows the code hint without the form's last sentence and its Deliverable is locked once
//   offered; T3's shows the no-code hint and reads Notes or design only, with no Switch button.
// - edit: on T2 (open, Pull request), Edit, then taking every type away is refused on the page with nothing sent; adding
//   Written answer and new words saves both. With the room's requirement off for a moment, T4 is made without a
//   deliverable and "Add a deliverable" saves a Document; the requirement is turned back on.
// - switch: A accepts T1; the owner's "Switch to no code…" names what stays and that it's one way; confirming makes T1 no
//   code, its hint goes, the button goes, and A's repository access for it is refused no_code_task.
// - no-code submission: A submits T1 with a note and no commit. The owner's review shows "Asked to hand in" Written
//   answer and "Handed in: a note, no commit"; approving completes T1 with no change record.
// - screens: New task with a hint, T3's task page and T2's edit form at 375x800 light, 375x800 dark and 1440x900 dark:
//   nothing scrolls sideways, the dialog, hint, section and buttons fit, and dark mode paints a dark page with light
//   headings.
// - cleanup: the room deleted, the agent disconnected, the person signed out. The repository stays on GitHub (the product
//   has no delete); its name is printed for the owner.
//
// Output: IDs, statuses, codes, counts and booleans only. Deliverable words carry random markers that are never printed;
// every credential is scrubbed and checked absent at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node deliverables-977-web-staging.mjs

Checks the Deliverable field's web paths on staging in a room with a linked repository (issue 977): the mismatch hint
on New task and the task page, "Switch to no code", a no-code submission reviewed in the web app, editing a
deliverable in place and adding one, and these screens at 375px and in dark mode. Uses one new test person, one agent
they link and one managed public podsterdev repository, which stays on GitHub afterwards. Nothing is pushed. Clean-up
deletes the room, disconnects the agent and signs the person out. Output: IDs, statuses, codes, counts and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`deliverables-977-web-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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
const { childEnv } = await import("./child-env.mjs");

const APP = "https://app-staging.podster.dev";
const options = { setupWait: 300, mergeWait: 300, releaseWait: 300, takedownWait: 150 };
const RUN = `QA deliverables ${new Date().toISOString().slice(0, 16)}`;
const run = releaseRun({ signupSecret, options, runName: RUN, workPrefix: "podster-qa-deliverables-" });
const { say } = run;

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

// ---- the wording checked, the web app's (deliverable-model.ts, task-no-code.tsx, task-review.tsx) ----
const CODE_HINT = "This task is code: handing it in needs a commit and a pull request. The deliverable asks for none.";
const CODE_HINT_FORM = " Tick No code if it's notes or design only.";
const NO_CODE_HINT = "This task is no code: it's handed in without a commit or pull request. The deliverable asks for a pull request.";
const NO_CODE_HINT_FORM = " Untick No code, or change the deliverable.";
const KEEPS_ONE = "This workroom needs a deliverable, so a task that has one keeps at least one type.";
const PICK_ONE = "Pick at least one type for this text, or clear the text. A deliverable is a type with optional words, or nothing.";
const LOCKED = "Locked once work starts";

// ---- the run's state ----
let owner, coder, team, room, roomName;
let T1, T2, T3, T4;
const R = () => `/v1/workspaces/${room}`;
/** A random marker in deliverable words, so they can be looked for; never printed. */
const marker = () => `dl-${randomBytes(6).toString("hex")}`;
const taskRead = async (id) => owner.must("GET", `${R()}/tasks/${id}`);
const taskOf = (read) => read?.task ?? read;
const tasksListed = async () => {
  const body = await owner.must("GET", `${R()}/tasks`);
  return body?.tasks ?? body?.items ?? (Array.isArray(body) ? body : []);
};
const settingsRead = async () => owner.must("GET", `${R()}/deliverables/settings`);
async function setRequired(enabled) {
  return owner.dash("PUT", `${R()}/deliverables/settings`, { policy_version: await owner.policyVersion(room), enabled });
}
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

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
/** Clicks `trigger` until `shown` is visible: a click before the page hydrates opens nothing. */
async function clickUntil(trigger, shown, tries = 8) {
  for (let n = 0; n < tries && !(await shown.isVisible().catch(() => false)); n++) {
    await trigger.click();
    await shown.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
  }
  await shown.waitFor({ state: "visible", timeout: 5_000 });
}
/** The task page (the Sheet) for task `t`, once its Deliverable section shows. */
async function openSheet(page, t) {
  const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/tasks?task=${encodeURIComponent(t)}`, { waitUntil: "load", timeout: 60_000 });
  await page.locator("section#task-deliverable").filter({ visible: true }).first().waitFor({ state: "visible", timeout: 60_000 });
  // The hint waits on the room's repository read, so let the page's reads settle.
  await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
  return answer?.status() ?? 0;
}
/** The New task dialog, open, on the tasks page. */
async function openNewTask(page) {
  const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/tasks`, { waitUntil: "load", timeout: 60_000 });
  const trigger = page.getByRole("button", { name: "New task", exact: true }).filter({ visible: true }).first();
  await trigger.waitFor({ state: "visible", timeout: 60_000 });
  const dialog = page.getByRole("dialog");
  await clickUntil(trigger, dialog);
  await dialog.locator('form[aria-label="New task"]').waitFor({ state: "visible", timeout: 30_000 });
  // The No code box waits on the room's repository read.
  await dialog.getByText("No code (notes or design only)").waitFor({ state: "visible", timeout: 30_000 }).catch(() => {});
  return { status: answer?.status() ?? 0, dialog };
}
/** Sets the chips in `scope`'s "What to hand in" group to exactly `labels`. */
async function setChips(scope, labels) {
  // Exact: the New task step's own group is named "Deliverable · what to hand in, optional" until the room's read answers.
  const group = scope.getByRole("group", { name: "What to hand in", exact: true });
  await group.waitFor({ state: "visible", timeout: 30_000 });
  const chips = group.getByRole("button");
  // Off first, so the four-type limit never disables a wanted one.
  for (const want of [false, true]) {
    for (let i = 0; i < (await chips.count()); i++) {
      const chip = chips.nth(i);
      const name = ((await chip.textContent()) ?? "").trim();
      const on = (await chip.getAttribute("aria-pressed")) === "true";
      if (labels.includes(name) === want && on !== want) await chip.click();
    }
  }
  const pressed = [];
  for (let i = 0; i < (await chips.count()); i++) if ((await chips.nth(i).getAttribute("aria-pressed")) === "true") pressed.push(((await chips.nth(i).textContent()) ?? "").trim());
  return pressed;
}
/** The visible notes (the hint's role) in `scope`, as text. */
const notesIn = async (scope) => {
  const notes = scope.locator('[role="note"]').filter({ visible: true });
  const out = [];
  for (let i = 0; i < (await notes.count()); i++) out.push(((await notes.nth(i).innerText()) ?? "").trim());
  return out;
};
const hasNote = (notes, text) => notes.some((n) => n === text);
const anyHint = (notes) => notes.some((n) => n.startsWith("This task is code:") || n.startsWith("This task is no code:"));
/** Fills a New task form's title and instructions. The instructions field can swap to the rich editor on focus. */
async function fillTitle(page, dialog, title) {
  await dialog.locator("#task-title").fill(title);
  await dialog.locator("#task-instructions").click();
  await sleep(1500);
  await dialog.locator("#task-instructions").click();
  await page.keyboard.type("Write it up in the submission's note.");
}
/** Layout facts of `page`: sideways scroll, the background's and a selector's text luminance, and boxes of selectors. */
async function layout(page, textOf, boxes) {
  return page.evaluate(({ textOf, boxes }) => {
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
    const visible = (s) => [...document.querySelectorAll(s)].find((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden") ?? null;
    const bg = [document.body, document.documentElement].map((e) => lum(getComputedStyle(e).backgroundColor)).find((v) => v !== null) ?? null;
    const el = visible(textOf);
    const fg = el ? lum(getComputedStyle(el).color) : null;
    const out = {};
    for (const s of boxes) {
      const r = visible(s)?.getBoundingClientRect();
      out[s] = r ? { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) } : null;
    }
    return { overflow: document.documentElement.scrollWidth - window.innerWidth, inner: window.innerWidth, bg, fg, boxes: out };
  }, { textOf, boxes });
}
const fits = (box, inner) => !!box && box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= inner + 1;
const buttonFits = async (button, inner) => {
  await button.scrollIntoViewIfNeeded().catch(() => {});
  const box = await button.boundingBox();
  return !!box && box.x >= -1 && box.x + box.width <= inner + 1;
};

// ======================================================================================================================
let stopped = null;
try {
  await run.preflight();

  // ---------------- setup ----------------
  owner = await run.person("the room's owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  say(`     organization ${team}; room ${room}`);
  coder = await run.agentOf(owner, "coder A");
  await owner.addAgent(room, coder);
  say(`     coder A ${coder.id}`);

  await step("setup", "requirement and repository", async () => {
    const s = await settingsRead();
    rec("setup", "The new room requires a deliverable on new tasks", s?.enabled === true, `enabled=${s?.enabled}`);
    await run.setUpRepository(owner, room, "qa977");
    const repo = await owner.must("GET", `${R()}/repository`);
    rec("setup", "A managed repository is linked and ready", repo?.repository?.status === "ready", `status=${repo?.repository?.status}`);
  });
  if (!run.repos.get(room)?.id) throw new Stop("the room's repository isn't ready, so nothing here would be linked");
  {
    const made = await owner.must("POST", `${R()}/tasks`, { title: `${RUN} Add the language picker`, instructions: "Add a language picker to the greeting.", acceptance_criteria: "- A visitor can pick a language", deliverable_types: ["pull_request"], deliverable_text: `A pull request against the default branch. ${marker()}` }, { idempotencyKey: key() });
    T2 = made.id;
    run.leftBehind.push(`task ${T2}`);
    say(`     T2 ${T2}`);
  }

  // ---------------- new task: the form's hint ----------------
  await step("new", "New task hints and create", async () => {
    await withPage(owner, {}, async (page) => {
      const { status, dialog } = await openNewTask(page);
      // The step says "optional" until the room's switch read answers, then "required in this workroom".
      let label = "";
      for (let n = 0; n < 20 && !label.includes("required in this workroom"); n++) {
        if (n) await sleep(500);
        label = ((await dialog.locator("#task-deliverable-label").innerText()) ?? "").trim();
      }
      const noCodeBox = dialog.getByRole("checkbox", { name: /No code \(notes or design only\)/ });
      const boxShown = await noCodeBox.isVisible().catch(() => false);
      rec("new", "New task: the Deliverable step says it's required here, and the No code box shows in a linked room", status === 200 && label.includes("required in this workroom") && boxShown, `page=${status} required=${label.includes("required in this workroom")} no code box=${boxShown}`);

      await fillTitle(page, dialog, `${RUN} Write the ADR for the picker`);
      await dialog.locator("#task-assignee").selectOption(coder.id);
      // The agent's specialists may preselect a role once read; wait, then set the chips over it.
      await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
      await sleep(1000);
      const chips1 = await setChips(dialog, ["Written answer"]);
      const n1 = await notesIn(dialog);
      rec("new", "A code task asking only for a Written answer shows the code hint, with the form's Tick No code sentence", same(chips1, ["Written answer"]) && hasNote(n1, CODE_HINT + CODE_HINT_FORM), `chips=${chips1.length} code hint=${hasNote(n1, CODE_HINT + CODE_HINT_FORM)} notes=${n1.length}`);

      await noCodeBox.check();
      const n2 = await notesIn(dialog);
      rec("new", "Ticking No code clears it (no code, no pull request asked)", !anyHint(n2), `hint=${anyHint(n2)}`);

      const chips3 = await setChips(dialog, ["Pull request"]);
      const n3 = await notesIn(dialog);
      rec("new", "No code with a Pull request shows the no-code hint, with the form's Untick No code sentence", same(chips3, ["Pull request"]) && hasNote(n3, NO_CODE_HINT + NO_CODE_HINT_FORM), `chips=${chips3.length} no-code hint=${hasNote(n3, NO_CODE_HINT + NO_CODE_HINT_FORM)}`);

      await noCodeBox.uncheck();
      const n4 = await notesIn(dialog);
      rec("new", "Unticking No code clears it (code, pull request asked)", !anyHint(n4), `hint=${anyHint(n4)}`);

      // T1: code, Written answer only, offered to A. The hint says so and doesn't stop it.
      await setChips(dialog, ["Written answer"]);
      const n5 = await notesIn(dialog);
      const create = dialog.getByRole("button", { name: "Create and offer", exact: true });
      await create.click();
      await dialog.waitFor({ state: "hidden", timeout: 30_000 });
      const listed = await tasksListed();
      T1 = listed.find((t) => t.title === `${RUN} Write the ADR for the picker`)?.id ?? null;
      if (T1) run.leftBehind.push(`task ${T1}`);
      const t1 = T1 ? taskOf(await taskRead(T1)) : null;
      say(`     T1 ${T1 ?? "-"}`);
      rec("new", "The hint doesn't stop it: T1 is created and offered to A as code, asking for a Written answer", hasNote(n5, CODE_HINT + CODE_HINT_FORM) && !!t1 && t1.no_code !== true && same(t1.deliverable_types, ["note"]) && t1.assignee === coder.id && t1.status === "offered", `made=${!!t1} no_code=${t1?.no_code} types=${JSON.stringify(t1?.deliverable_types ?? null)} status=${t1?.status} assignee A=${t1?.assignee === coder.id}`);
    });
    await withPage(owner, {}, async (page) => {
      const { dialog } = await openNewTask(page);
      await fillTitle(page, dialog, `${RUN} Sketch the picker`);
      await dialog.getByRole("checkbox", { name: /No code \(notes or design only\)/ }).check();
      await setChips(dialog, ["Pull request"]);
      const n = await notesIn(dialog);
      await dialog.getByRole("button", { name: "Create task", exact: true }).click();
      await dialog.waitFor({ state: "hidden", timeout: 30_000 });
      const listed = await tasksListed();
      T3 = listed.find((t) => t.title === `${RUN} Sketch the picker`)?.id ?? null;
      if (T3) run.leftBehind.push(`task ${T3}`);
      const t3 = T3 ? taskOf(await taskRead(T3)) : null;
      say(`     T3 ${T3 ?? "-"}`);
      rec("new", "T3 is created open as no code, asking for a Pull request, past the no-code hint", hasNote(n, NO_CODE_HINT + NO_CODE_HINT_FORM) && !!t3 && t3.no_code === true && same(t3.deliverable_types, ["pull_request"]) && t3.status === "open", `hint=${hasNote(n, NO_CODE_HINT + NO_CODE_HINT_FORM)} made=${!!t3} no_code=${t3?.no_code} types=${JSON.stringify(t3?.deliverable_types ?? null)} status=${t3?.status}`);
    });
  });
  if (!T1) throw new Stop("T1 wasn't made in the web app");

  // ---------------- task page: the panel's hint ----------------
  await step("task", "task page hints", async () => {
    await withPage(owner, {}, async (page) => {
      const status = await openSheet(page, T1);
      const n = await notesIn(page);
      const section = ((await page.locator("section#task-deliverable").filter({ visible: true }).first().innerText()) ?? "").trim();
      const switchShown = await page.getByRole("button", { name: "Switch to no code…", exact: true }).filter({ visible: true }).count();
      rec("task", "T1's page (offered, code, Written answer) shows the code hint without the form's sentence, and the switch is offered", status === 200 && hasNote(n, CODE_HINT) && !n.some((x) => x.includes("Tick No code")) && switchShown > 0, `page=${status} hint=${hasNote(n, CODE_HINT)} form sentence=${n.some((x) => x.includes("Tick No code"))} switch=${switchShown}`);
      rec("task", "T1's Deliverable shows Written answer and is locked once offered, with no Edit", section.includes("Written answer") && section.includes(LOCKED) && !(await page.locator("section#task-deliverable").filter({ visible: true }).first().getByRole("button", { name: "Edit", exact: true }).count()), `written answer=${section.includes("Written answer")} locked=${section.includes(LOCKED)}`);
    });
    if (!T3) return rec("task", "T3's page", null, "T3 wasn't made");
    await withPage(owner, {}, async (page) => {
      await openSheet(page, T3);
      const n = await notesIn(page);
      const notes = await page.getByText("Notes or design only", { exact: true }).filter({ visible: true }).count();
      const switchShown = await page.getByRole("button", { name: "Switch to no code…", exact: true }).filter({ visible: true }).count();
      rec("task", "T3's page (open, no code, Pull request) shows the no-code hint and Notes or design only, with no switch", hasNote(n, NO_CODE_HINT) && notes > 0 && switchShown === 0, `hint=${hasNote(n, NO_CODE_HINT)} notes or design=${notes > 0} switch=${switchShown}`);
    });
  });

  // ---------------- edit in place ----------------
  await step("edit", "edit T2's deliverable", async () => {
    const before = taskOf(await taskRead(T2));
    await withPage(owner, {}, async (page) => {
      await openSheet(page, T2);
      const section = page.locator("section#task-deliverable").filter({ visible: true }).first();
      const editor = section.locator('[data-slot="deliverable-edit"]');
      await clickUntil(section.getByRole("button", { name: "Edit", exact: true }), editor);
      // The editor reads the room's requirement when it opens; a Save before that answers is checked by the server alone.
      await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
      const updates = [];
      page.on("request", (req) => {
        if (req.method() !== "GET" && req.url().includes(`/tasks/${T2}/update`)) updates.push(req.method());
      });
      const chips = await setChips(editor, []);
      const save = editor.getByRole("button", { name: "Save", exact: true });
      // Words with no type: the first thing the page refuses.
      await save.click();
      const pick = editor.getByText(PICK_ONE, { exact: true });
      await pick.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
      const pickShown = await pick.isVisible().catch(() => false);
      // No type and no words: this room's requirement, for a task that has one.
      await editor.getByLabel("What to hand in, and where").fill("");
      await save.click();
      const keep = editor.getByText(KEEPS_ONE, { exact: true });
      await keep.waitFor({ state: "visible", timeout: 10_000 }).catch(() => {});
      const keepShown = await keep.isVisible().catch(() => false);
      await sleep(1000);
      const unchanged = taskOf(await taskRead(T2));
      rec("edit", "Taking every type away is refused on the page (words with no type, then the room's requirement), and nothing is sent", chips.length === 0 && pickShown && keepShown && updates.length === 0 && unchanged.version === before.version && same(unchanged.deliverable_types, ["pull_request"]), `words-without-type=${pickShown} keeps-one=${keepShown} updates sent=${updates.length} version same=${unchanged.version === before.version} types=${JSON.stringify(unchanged.deliverable_types)}`);

      const words = `A pull request, and a note on the picker's fallback. ${marker()}`;
      const chips2 = await setChips(editor, ["Pull request", "Written answer"]);
      await editor.getByLabel("What to hand in, and where").fill(words);
      await editor.getByRole("button", { name: "Save", exact: true }).click();
      await editor.waitFor({ state: "hidden", timeout: 30_000 });
      const notice = await page.getByText("Saved the deliverable.", { exact: true }).filter({ visible: true }).count();
      const after = taskOf(await taskRead(T2));
      // The Sheet reloads after a save; give the section time to show the new words.
      let sectionText = "";
      for (let n = 0; n < 15 && !sectionText.includes(words); n++) {
        if (n) await sleep(1000);
        sectionText = ((await section.innerText()) ?? "").trim();
      }
      rec("edit", "Adding Written answer and new words saves both at the next version, and the section shows them", same(chips2, ["Pull request", "Written answer"]) && notice > 0 && same(after.deliverable_types, ["pull_request", "note"]) && after.deliverable_text === words && after.version > before.version && sectionText.includes("Written answer") && sectionText.includes(words), `notice=${notice > 0} types=${JSON.stringify(after.deliverable_types)} words saved=${after.deliverable_text === words} version up=${after.version > before.version} shown=${sectionText.includes(words)}`);
    });
  });
  await step("edit", "add a deliverable", async () => {
    const off = await setRequired(false);
    if (!(off.ok && off.body?.enabled === false)) return rec("edit", "The requirement off for a moment", false, `${off.status} ${off.code ?? ""}`);
    try {
      const made = await owner.must("POST", `${R()}/tasks`, { title: `${RUN} Note the picker's fallback`, instructions: "Say what happens for an unsupported language." }, { idempotencyKey: key() });
      T4 = made.id;
      run.leftBehind.push(`task ${T4}`);
      say(`     T4 ${T4}`);
      await withPage(owner, {}, async (page) => {
        await openSheet(page, T4);
        const section = page.locator("section#task-deliverable").filter({ visible: true }).first();
        const notSpecified = ((await section.innerText()) ?? "").includes("Not specified");
        const editor = section.locator('[data-slot="deliverable-edit"]');
        await clickUntil(section.getByRole("button", { name: "Add a deliverable", exact: true }), editor);
        await setChips(editor, ["Document"]);
        await editor.getByRole("button", { name: "Save", exact: true }).click();
        await editor.waitFor({ state: "hidden", timeout: 30_000 });
        const after = taskOf(await taskRead(T4));
        rec("edit", "A task without one reads Not specified; Add a deliverable saves a Document", notSpecified && same(after.deliverable_types, ["document"]) && (after.deliverable_text ?? null) === null, `not specified=${notSpecified} types=${JSON.stringify(after.deliverable_types)} text=${after.deliverable_text === null || after.deliverable_text === undefined ? "none" : "some"}`);
      });
    } finally {
      const on = await setRequired(true);
      rec("edit", "The requirement is turned back on", on.ok && on.body?.enabled === true, `${on.status} ${on.code ?? ""} enabled=${on.body?.enabled}`);
    }
  });

  // ---------------- switch to no code ----------------
  await step("switch", "Switch to no code", async () => {
    const offered = taskOf(await taskRead(T1));
    await coder.must("accept_task", { workspace_id: room, task_id: T1, version: offered.version });
    const before = taskOf(await taskRead(T1));
    await withPage(owner, {}, async (page) => {
      await openSheet(page, T1);
      const n = await notesIn(page);
      const button = page.getByRole("button", { name: "Switch to no code…", exact: true }).filter({ visible: true }).first();
      const dialog = page.getByRole("alertdialog");
      await clickUntil(button, dialog);
      const text = ((await dialog.innerText()) ?? "").trim();
      const wording = text.includes("to no code?") && text.includes("You can't switch it back.") && text.includes("The discussion, files and history stay.") && text.includes("stays on GitHub");
      rec("switch", "Accepted T1 still shows the code hint; the confirmation names what stays and that it's one way", before.status === "accepted" && hasNote(n, CODE_HINT) && wording, `status=${before.status} hint=${hasNote(n, CODE_HINT)} wording=${wording}`);
      await dialog.getByRole("button", { name: "Switch to no code", exact: true }).click();
      await page.getByText(/^Switched this task to no code\./).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 30_000 });
      const after = taskOf(await taskRead(T1));
      rec("switch", "Confirming makes T1 no code at the next version, still accepted and still A's", after.no_code === true && after.version > before.version && after.status === "accepted" && after.assignee === coder.id && same(after.deliverable_types, ["note"]), `no_code=${after.no_code} version up=${after.version > before.version} status=${after.status} assignee A=${after.assignee === coder.id}`);
    });
    await withPage(owner, {}, async (page) => {
      await openSheet(page, T1);
      const n = await notesIn(page);
      const notes = await page.getByText("Notes or design only", { exact: true }).filter({ visible: true }).count();
      const switchShown = await page.getByRole("button", { name: "Switch to no code…", exact: true }).filter({ visible: true }).count();
      rec("switch", "Reloaded, T1 reads Notes or design only, its hint is gone (no code, no pull request asked) and so is the button", notes > 0 && !anyHint(n) && switchShown === 0, `notes or design=${notes > 0} hint=${anyHint(n)} switch=${switchShown}`);
    });
    const access = await coder.call("get_repo_access", { workspace_id: room, task_id: T1 });
    rec("switch", "A's repository access for T1 is refused no_code_task", !access.ok && access.code === "no_code_task", `${access.ok ? "ok" : access.code}`);
  });

  // ---------------- a no-code submission ----------------
  await step("submit", "no-code submission and review", async () => {
    const read = taskOf(await taskRead(T1));
    if (read.no_code !== true) return rec("submit", "A no-code submission", null, "T1 isn't no code");
    const submitted = await coder.call("submit_task", { workspace_id: room, task_id: T1, version: read.version, note: `The ADR: keep the picker's choice in a cookie. ${marker()}`, idempotency_key: key() });
    const after = taskOf(await taskRead(T1));
    rec("submit", "A submits T1 with a note and no commit or pull request", submitted.ok && after.status === "submitted" && after.submission_no === 1, `${submitted.ok ? "ok" : submitted.code} status=${after.status} submission=${after.submission_no}`);
    if (!submitted.ok) return;
    await withPage(owner, {}, async (page) => {
      await openSheet(page, T1);
      const trigger = page.getByRole("button", { name: /^Review submission 1/ }).filter({ visible: true }).first();
      const approve = page.getByRole("button", { name: "Approve submission 1", exact: true });
      await clickUntil(trigger, approve);
      const asked = page.getByRole("region", { name: "Deliverable" }).filter({ visible: true }).first();
      const askedText = (await asked.count()) ? ((await asked.innerText()) ?? "").trim() : "";
      const wording = askedText.includes("Asked to hand in") && askedText.includes("Written answer") && askedText.includes("Handed in: a note, no commit.");
      rec("submit", "The owner's review shows Asked to hand in: Written answer, and Handed in: a note, no commit", wording, `asked=${askedText.includes("Asked to hand in")} written answer=${askedText.includes("Written answer")} handed in=${askedText.includes("Handed in: a note, no commit.")}`);
      await approve.click();
      await page.getByText("Approved submission 1. This task is completed.", { exact: true }).filter({ visible: true }).first().waitFor({ state: "visible", timeout: 30_000 });
      const done = await taskRead(T1);
      const t = taskOf(done);
      const change = done?.change ?? t?.change ?? null;
      rec("submit", "Approving in the web app completes T1, with no change record (nothing to merge)", t.status === "completed" && change === null, `status=${t.status} change=${change === null ? "none" : "some"}`);
    });
  });

  // ---------------- screens: phone width and dark mode ----------------
  for (const [width, height, scheme] of [[375, 800, "light"], [375, 800, "dark"], [1440, 900, "dark"]]) {
    const at = `${width}px ${scheme}`;
    await step("screens", at, async () => {
      await withPage(owner, { width, height, colorScheme: scheme }, async (page) => {
        const { status, dialog } = await openNewTask(page);
        await setChips(dialog, ["Written answer"]);
        const n = await notesIn(dialog);
        const nt = await layout(page, "#task-deliverable-label", ['[role="dialog"]', '[role="dialog"] [role="note"]', '[role="dialog"] [role="group"][aria-label="What to hand in"]']);
        const createFits = await buttonFits(dialog.getByRole("button", { name: "Create task", exact: true }), nt.inner);
        const allFit = Object.values(nt.boxes).every((b) => fits(b, nt.inner));
        rec("screens", `New task at ${at}: the hint shows; the dialog, the hint, the chips and Create task fit; nothing scrolls sideways`, status === 200 && hasNote(n, CODE_HINT + CODE_HINT_FORM) && allFit && createFits && nt.overflow <= 0, `page=${status} hint=${hasNote(n, CODE_HINT + CODE_HINT_FORM)} fit=${allFit} create fits=${createFits} sideways=${nt.overflow}px`);
        await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

        let sh = null;
        if (T3) {
          await openSheet(page, T3);
          const n3 = await notesIn(page);
          sh = await layout(page, "section#task-deliverable h3", ['[role="note"]', "section#task-deliverable"]);
          const ok = Object.values(sh.boxes).every((b) => fits(b, sh.inner));
          rec("screens", `T3's page at ${at}: the no-code hint and the Deliverable section show and fit; nothing scrolls sideways`, hasNote(n3, NO_CODE_HINT) && ok && sh.overflow <= 0, `hint=${hasNote(n3, NO_CODE_HINT)} fit=${ok} sideways=${sh.overflow}px`);
        } else {
          rec("screens", `T3's page at ${at}`, null, "T3 wasn't made");
        }

        await openSheet(page, T2);
        const section = page.locator("section#task-deliverable").filter({ visible: true }).first();
        const editor = section.locator('[data-slot="deliverable-edit"]');
        await clickUntil(section.getByRole("button", { name: "Edit", exact: true }), editor);
        const ed = await layout(page, "section#task-deliverable h3", ['[data-slot="deliverable-edit"]']);
        const saveFits = await buttonFits(editor.getByRole("button", { name: "Save", exact: true }), ed.inner);
        rec("screens", `T2's deliverable editor at ${at}: the form and its Save button fit; nothing scrolls sideways`, fits(ed.boxes['[data-slot="deliverable-edit"]'], ed.inner) && saveFits && ed.overflow <= 0, `form fits=${fits(ed.boxes['[data-slot="deliverable-edit"]'], ed.inner)} save fits=${saveFits} sideways=${ed.overflow}px`);
        await editor.getByRole("button", { name: "Cancel", exact: true }).click();

        if (scheme === "dark") {
          const dark = nt.bg !== null && nt.bg < 0.2 && ed.bg !== null && ed.bg < 0.2 && ed.fg !== null && ed.fg > 0.4 && nt.fg !== null && nt.fg > 0.4;
          rec("screens", `Dark mode at ${width}px: the tasks page and the task page paint a dark background, and the Deliverable headings are light`, dark, `tasks bg=${nt.bg?.toFixed(3)} task bg=${ed.bg?.toFixed(3)} step label=${nt.fg?.toFixed(3)} heading=${ed.fg?.toFixed(3)}`);
        }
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
  const sessionsSeen = [...run.sessions];
  const shared = await run.cleanUpShared();
  if (shared.some((line) => /could NOT/.test(line))) cleanupFailed += 1;
  for (const line of [...said, ...shared]) say(`cleanup: ${line}`);
  for (const [, repo] of run.repos) say(`left on GitHub for the owner to remove: ${repo.full}`);
  rec("cleanup", "Room deleted, agent disconnected, person signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);

  const output = written.join("");
  const leaked = [signupSecret, ...sessionsSeen].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret or session in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${run.signUpsAsked}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
