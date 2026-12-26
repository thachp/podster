// Staging check for issue 980 (Agent work log): the web screens and the settings' authority that the earlier runs left
// out. The report is the dated 2026-12-26 "screens" section of docs/work-log-980-staging-report.md. The earlier scripts
// are work-log-980-staging.mjs, work-log-980-w7b-staging.mjs and work-log-980-staging-3.mjs beside this one.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node work-log-980-screens-staging.mjs
//
// It signs up three test people on staging: C, who makes an organization (CO) and a room in it and is every agent's
// controller; D, whom C invites as an admin of CO; and B, a bystander in an organization of their own, whom C later invites
// as a plain member of CO. C connects A (submitter) and R (reviewer) through hosted MCP. It then checks:
//
// - The web's item editor on the controller's "Review work log" page: Edit then Save rewrites one item, Edit then Cancel
//   changes nothing, Remove drops one item; the controller's and the agent's reads hold the result and the reviewer reads
//   nothing; "Share with the submission" then shows the reviewer the edited log.
// - The web's "Leave it out" button: "Leave it out…" then Cancel keeps the draft; "Leave it out…" then "Leave it out" omits
//   it; the page then shows "Not shared", and no read holds any of its text.
// - The settings section on the agent Sheet: the controller's switch writes, an admin who isn't the controller sees the
//   stored values and its switch writes too (set_by the admin), and a plain member and a bystander see no switch.
// - Settings authority over the API: the controller and an admin who isn't the controller read and write; a bystander and
//   a plain member get agent_not_found and change nothing; the agent itself has no settings tool and an invented one is
//   refused.
// - agent.work_log_settings_changed stays ID-only: it's written only to the agent's Principal, which no route reads, so
//   the check is that every feed a person or agent can read after the changes (room events and activity, the agent's
//   inbox by oversight and by itself, the reviewer's inbox, C's and D's notifications) holds no settings event, no setting
//   name or value, and none of the run's log text.
//
// Then it deletes the room, disconnects every agent and signs everyone out. Output: IDs, statuses, codes, counts and
// booleans only. Every log text is a random marker that is never printed. Web checks use Playwright with child-env.mjs's
// environment. A test sign-up answering 429 stops the run at once, with its Retry-After, and cleans up.
//
// Exit code: 0 when every check passed; 1 when any check failed or errored, the run stopped, or a clean-up step (deleting
// the room, disconnecting an agent, signing out) failed; 2 for a bad argument.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: PODSTER_E2E_SIGNUP_SECRET=... node work-log-980-screens-staging.mjs");
  console.log("Checks issue 980's web item editor, Leave it out, the agent Sheet's settings section, settings authority and ID-only settings events on staging with three new test people, then cleans up.");
  console.log("A test sign-up answering 429 stops the run and prints its Retry-After.");
  console.log("Exits 1 when any check fails or errors, the run stops, or a clean-up step (room delete, agent disconnect, sign-out) fails.");
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`unknown argument ${JSON.stringify(argv[0])}; try --help`);
  process.exit(2);
}
const { Target, Person, McpAgent, key } = await import("./lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const secret = process.env.PODSTER_E2E_SIGNUP_SECRET;
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!secret) throw new Error("no sign-up secret");
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const hex = (n) => randomBytes(n).toString("hex");
const M = {};
// Lower case: the harness and the server keep markers as sent, and the earlier W7b run lost two checks to case.
const mk = (name) => (M[name] = `wl${name.toLowerCase()}${hex(6)}`);
const ids = {};
const results = [];
const log = (...a) => console.log(...a);
function rec(wl, name, pass, detail) {
  results.push({ wl, name, pass, detail });
  log(`${pass ? "PASS" : "FAIL"} ${wl} ${name} :: ${detail}`);
}
class Stop extends Error {}
async function step(wl, name, fn) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof Stop) throw e;
    rec(wl, name, false, `error: ${String(e?.message ?? e).slice(0, 200)}`);
  }
}
/** A refusal's code, whichever client it came from; `ok` for an answer. */
const codeOf = (r) => {
  if (r.ok) return "ok";
  const raw = r.code ?? r.body?.error?.code;
  if (typeof raw === "string") {
    try {
      const j = JSON.parse(raw);
      return j?.error?.code ?? j?.code ?? raw.slice(0, 60);
    } catch {
      if (/^[a-z_]+$/.test(raw.trim())) return raw.trim();
      const m = raw.match(/\b([a-z]+(?:_[a-z]+)+)\b/);
      return m ? `~${m[1].replace(/^~/, "")}` : `raw:${raw.length}ch`;
    }
  }
  return `http_${r.status}`;
};
const bare = (c) => String(c).replace(/^~/, "");
/** The names (never the values) of the markers a value holds. */
const hits = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return Object.entries(M).filter(([, v]) => text.includes(v)).map(([k]) => k);
};
const has = (value, name) => hits(value).includes(name);

const people = [];
let signUps = 0;
/** A new test person from staging's test sign-up. A 429 is never waited out: the run stops and says when to try again. */
async function newPerson(label) {
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${secret}` }, retry: false });
  if (res.status === 429) throw new Stop(`test sign-up for ${label} answered 429, Retry-After ${JSON.stringify(res.headers.get("retry-after"))}`);
  if (res.status !== 200) throw new Error(`test sign-up for ${label} answered ${res.status}`);
  signUps += 1;
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

let C;
let room;
let roomName;
const agents = [];
let stopped = null;
try {
  C = await newPerson("qa980sc-controller");
  await C.useNewOrg(`qa980sc ${stamp}`);
  const CO = C.org;
  const D = await newPerson("qa980sc-admin");
  const B = await newPerson("qa980sc-bystander");
  {
    const { token } = await C.must("POST", `/orgs/${CO}/invitations`, { role: "admin" });
    await D.must("POST", "/org-invitations/accept", { token });
    D.actingOrg = CO;
  }
  Object.assign(ids, { org: CO, bystanderOrg: B.org });
  roomName = `qa980sc ${stamp}`;
  room = await C.createRoom(roomName);
  ids.room = room;
  log("room", room);
  const W = `/v1/workspaces/${room}`;

  const A = await McpAgent.connect(T, C, "qa980sc submitter");
  agents.push(A);
  const R = await McpAgent.connect(T, C, "qa980sc reviewer");
  agents.push(R);
  Object.assign(ids, { A: A.id, R: R.id });
  log("agents", JSON.stringify({ A: A.id, R: R.id }));
  await C.addAgent(room, A, "member");
  await C.addAgent(room, R, "member");

  // --- Helpers ---
  const version = async (t) => (await C.must("GET", `${W}/tasks/${t}`)).task.version;
  const mkTask = async (title) => (await C.must("POST", `${W}/tasks`, { title, instructions: "Work-log staging check.", assignee: A.id, reviewer: R.id, deliverable_types: ["note"] })).id;
  const start = async (t) => {
    const acc = await A.call("accept_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t) });
    if (!acc.ok) throw new Error(`accept ${codeOf(acc)}`);
  };
  const submit = async (t) => {
    const s = await A.call("submit_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t), note: "Done." });
    if (!s.ok) throw new Error(`submit ${codeOf(s)}`);
  };
  const attach = (t, body) => A.call("attach_work_log", { idempotency_key: key(), workspace_id: room, task_id: t, submission_no: "1", ...body });
  const wlPath = (t) => `${W}/tasks/${t}/submissions/1/work-log`;
  const cread = (t) => C.dash("GET", wlPath(t));
  const agentRead = (agent, t) => agent.call("get_work_log", { workspace_id: room, task_id: t, submission_no: "1" });
  const settingsPath = (agent) => `/agents/${agent.id}/work-log-settings`;
  const getSettings = (who, agent, org) => who.dash("GET", settingsPath(agent), undefined, { org });
  const putSettings = (who, agent, share, excerpts, org) => who.dash("PUT", settingsPath(agent), { share_without_review: share, prompt_excerpts: excerpts }, { org });

  // --- The browser ---
  let chromium, childEnv;
  try {
    ({ chromium } = await import("playwright"));
    ({ childEnv } = await import("./child-env.mjs"));
  } catch (e) {
    log("playwright unavailable", String(e?.message ?? e).slice(0, 80));
  }
  const browse = async (who, org, fn) => {
    if (!chromium) throw new Error("playwright unavailable");
    const browser = await chromium.launch({ env: childEnv() });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const appHost = new URL(APP).hostname;
      const cookies = who.cookie.split("; ").map((pair) => {
        const at = pair.indexOf("=");
        return { name: pair.slice(0, at), value: pair.slice(at + 1), domain: appHost, path: "/", secure: true, httpOnly: true, sameSite: "Lax" };
      });
      await context.addCookies([...cookies, { name: "podster-org", value: org, domain: appHost, path: "/", secure: true, sameSite: "Lax" }]);
      return await fn(await context.newPage());
    } finally {
      await browser.close();
    }
  };
  const shots = new URL("./results/shots/", import.meta.url);
  mkdirSync(shots, { recursive: true });
  const shot = (page, name) => page.screenshot({ path: new URL(`./sc-${name}-${Date.now()}.png`, shots).pathname, fullPage: true });
  const openReview = async (page, t) => {
    await page.goto(`${APP}/w/${room}/tasks/${t}/work-log`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.getByRole("heading", { name: "Review work log", exact: true }).first().waitFor({ timeout: 30_000 });
  };
  const btn = (page, name) => page.getByRole("button", { name, exact: true });
  const workLogRegion = (page) => page.getByRole("region", { name: "Work log", exact: true });
  const switchState = async (page, label) => {
    const s = workLogRegion(page).getByRole("switch", { name: label, exact: true });
    return (await s.count()) === 0 ? "absent" : await s.first().getAttribute("aria-checked");
  };
  const openSheet = async (page, agent) => {
    await page.goto(`${APP}/agents?agent=${agent.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.getByRole("heading", { name: "Work log", exact: true }).first().waitFor({ timeout: 30_000 });
    // The section loads its settings after the Sheet draws.
    await page.waitForFunction(() => !document.body.innerText.includes("Loading…"), null, { timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1500);
  };

  // ---------------- (1) The web's item editor ----------------
  const T1 = await mkTask("Write the release notes");
  const T2 = await mkTask("Tidy the README");
  Object.assign(ids, { T1, T2 });
  for (const t of [T1, T2]) {
    await start(t);
    await submit(t);
  }
  await step("EDIT", "Item editor", async () => {
    const a = await attach(T1, { instructions: [`Follow the route naming ${mk("i1")}`], choices: [`Kept the handler small ${mk("c1")}`, `Used the existing router ${mk("c2")}`], checked: [`Ran the unit tests ${mk("k1")}`] });
    const c0 = await cread(T1);
    rec("EDIT", "A's attach is a draft the controller reads with all four items",
      a.ok && a.data.state === "draft" && c0.ok && ["i1", "c1", "c2", "k1"].every((n) => has(c0.body.reported, n)),
      `attach=${codeOf(a)} state=${a.data?.state}; controller read=${c0.status} items=${hits(c0.body?.reported).sort().join("+")}`);
    await browse(C, CO, async (page) => {
      await openReview(page, T1);
      await btn(page, "Share with the submission").first().waitFor({ timeout: 30_000 });
      const shown = await page.locator("main").innerText().catch(() => page.locator("body").innerText());
      const edits = await btn(page, "Edit").count();
      const removes = await btn(page, "Remove this item").count();
      rec("EDIT", "Web: the draft review shows the four items, each with Edit and Remove",
        ["i1", "c1", "c2", "k1"].every((n) => has(shown, n)) && edits === 4 && removes === 4, `items shown=${hits(shown).sort().join("+")} edit=${edits} remove=${removes}`);

      // Edit then Cancel: nothing is sent.
      await btn(page, "Edit").nth(3).click();
      await page.locator("textarea").first().fill(`Cancelled change ${mk("x0")}`);
      await btn(page, "Cancel").first().click();
      await page.waitForTimeout(1500);
      const cc = await cread(T1);
      rec("EDIT", "Web: Edit then Cancel changes nothing", cc.ok && cc.body.version === c0.body.version && !has(cc.body, "x0") && has(cc.body.reported, "k1"),
        `version v${c0.body.version}->v${cc.body?.version} cancelled text kept=${has(cc.body, "x0")}`);

      // Edit then Save.
      await btn(page, "Edit").first().click();
      await page.locator("textarea").first().fill(`Followed the route naming, edited ${mk("e1")}`);
      await btn(page, "Save").first().click();
      await page.getByText("Saved. Only you and the agent see the draft.").first().waitFor({ timeout: 30_000 });
      await page.getByText("edited by you").first().waitFor({ timeout: 30_000 });
      const c1 = await cread(T1);
      rec("EDIT", "Web: Edit then Save rewrites that one item and marks it edited",
        c1.ok && c1.body.version > c0.body.version && has(c1.body.reported, "e1") && !has(c1.body.reported, "i1") && ["c1", "c2", "k1"].every((n) => has(c1.body.reported, n)) && c1.body.state === "draft",
        `read=${c1.status} v${c0.body.version}->v${c1.body?.version} state=${c1.body?.state} items=${hits(c1.body?.reported).sort().join("+")} edited mark shown=true`);

      // Remove the second choice (buttons run instructions, choices, checked: index 2 is c2).
      await btn(page, "Remove this item").nth(2).click();
      await page.getByText("Removed. Only you and the agent see the draft.").first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1000);
      const c2 = await cread(T1);
      const shownAfter = await page.locator("body").innerText();
      await shot(page, "editor-after");
      rec("EDIT", "Web: Remove drops only that item, on the page and in the API",
        c2.ok && !has(c2.body.reported, "c2") && ["e1", "c1", "k1"].every((n) => has(c2.body.reported, n)) && !has(shownAfter, "c2") && has(shownAfter, "e1"),
        `read=${c2.status} v${c2.body?.version} items=${hits(c2.body?.reported).sort().join("+")} page items=${hits(shownAfter).sort().join("+")}`);
    });
    const ar = await agentRead(A, T1);
    const rr = await agentRead(R, T1);
    rec("EDIT", "Read back: the agent reads the edited draft, and the reviewer reads nothing before sharing",
      ar.ok && ar.data.state === "draft" && has(ar.data, "e1") && !has(ar.data, "i1") && !has(ar.data, "c2") && bare(codeOf(rr)) === "work_log_not_found" && hits(rr).length === 0,
      `agent read=${codeOf(ar)} ${ar.data?.state} items=${hits(ar.data?.reported).sort().join("+")}; reviewer read=${codeOf(rr)}`);
    await browse(C, CO, async (page) => {
      await openReview(page, T1);
      await btn(page, "Share with the submission").first().click();
      await page.getByText("Shared with the submission").first().waitFor({ timeout: 30_000 });
    });
    const rs = await agentRead(R, T1);
    rec("EDIT", "Shared in the web, the reviewer reads the edited log: the edit in, the old and removed items out",
      rs.ok && rs.data.state === "shared" && has(rs.data, "e1") && has(rs.data, "c1") && has(rs.data, "k1") && !has(rs.data, "i1") && !has(rs.data, "c2"),
      `reviewer read=${codeOf(rs)} ${rs.data?.state} items=${hits(rs.data?.reported).sort().join("+")}`);
  });

  // ---------------- (1) The web's "Leave it out" ----------------
  await step("OMIT", "Leave it out", async () => {
    const a = await attach(T2, { instructions: [`Keep the badges ${mk("o1")}`], checked: [`Checked the links ${mk("o2")}`] });
    const c0 = await cread(T2);
    await browse(C, CO, async (page) => {
      await openReview(page, T2);
      await btn(page, "Leave it out…").first().click();
      const box = page.getByRole("group", { name: "Leave the work log out?", exact: true });
      await box.waitFor({ timeout: 15_000 });
      await box.getByRole("button", { name: "Cancel", exact: true }).click();
      await page.waitForTimeout(1500);
      const cc = await cread(T2);
      rec("OMIT", "Web: \"Leave it out…\" asks first, and Cancel keeps the draft",
        a.ok && a.data.state === "draft" && cc.ok && cc.body.state === "draft" && cc.body.version === c0.body.version && (await btn(page, "Share with the submission").count()) === 1,
        `attach=${a.data?.state}; after cancel: ${cc.status} ${cc.body?.state} v${c0.body?.version}->v${cc.body?.version}`);
      await btn(page, "Leave it out…").first().click();
      await box.waitFor({ timeout: 15_000 });
      await box.getByRole("button", { name: "Leave it out", exact: true }).click();
      await page.getByText("Not shared").first().waitFor({ timeout: 30_000 });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByText("Not shared").first().waitFor({ timeout: 30_000 });
      const after = await page.locator("body").innerText();
      await shot(page, "left-out");
      rec("OMIT", "Web: \"Leave it out\" omits it; after a reload the page shows \"Not shared\" with no text and no Share",
        after.includes("You left it out.") && hits(after).filter((n) => n.startsWith("o")).length === 0 && (await btn(page, "Share with the submission").count()) === 0,
        `left-out line=${after.includes("You left it out.")} text shown=${hits(after).filter((n) => n.startsWith("o")).length} share buttons=${await btn(page, "Share with the submission").count()}`);
    });
    const c1 = await cread(T2);
    const ar = await agentRead(A, T2);
    const rr = await agentRead(R, T2);
    const rt = await R.call("get_task", { workspace_id: room, task_id: T2 });
    const rState = (rt.data?.submissions ?? []).map((s) => s.work_log?.state ?? "?").join();
    rec("OMIT", "Read back: the log is omitted and erased for everyone; the reviewer sees none",
      ["o1", "o2"].every((n) => !has([c1.body, ar, rr, rt], n)) && (c1.body?.state === "omitted" || c1.code === "work_log_not_found") && bare(codeOf(rr)) === "work_log_not_found" && rState === "none",
      `controller read=${c1.status} ${c1.body?.state ?? c1.code} reported=${c1.body?.reported == null ? "none" : "kept"}; agent read=${codeOf(ar)} ${ar.data?.state ?? ""}; reviewer read=${codeOf(rr)}; reviewer get_task work_log=${rState}; text in any read=${hits([c1.body, ar, rr, rt]).filter((n) => n.startsWith("o")).length}`);
  });

  // ---------------- (3) Settings authority over the API ----------------
  await step("AUTH", "Settings authority", async () => {
    const ctlRead = await getSettings(C, A, CO);
    const ctlSet = await putSettings(C, A, true, false, CO);
    const admRead = await getSettings(D, A, CO);
    const admSet = await putSettings(D, A, false, true, CO);
    rec("AUTH", "The controller and an admin of its organization who isn't the controller read and set the settings",
      ctlRead.ok && ctlSet.ok && ctlSet.body.share_without_review === true && ctlSet.body.set_by === C.id && admRead.ok && admRead.body.share_without_review === true && admSet.ok && admSet.body.prompt_excerpts === true && admSet.body.share_without_review === false && admSet.body.set_by === D.id,
      `controller read=${ctlRead.status} set=${ctlSet.status} set_by=controller:${ctlSet.body?.set_by === C.id}; admin read=${admRead.status} sees share=${admRead.body?.share_without_review}; admin set=${admSet.status} set_by=admin:${admSet.body?.set_by === D.id}`);
    const byRead = await getSettings(B, A, B.org);
    const bySet = await putSettings(B, A, true, false, B.org);
    const byInCO = await getSettings(B, A, CO);
    rec("AUTH", "A bystander gets agent_not_found for the read and the write, and naming CO without being in it is refused",
      byRead.status === 404 && byRead.code === "agent_not_found" && bySet.status === 404 && bySet.code === "agent_not_found" && !byInCO.ok,
      `read=${byRead.status} ${byRead.code}; set=${bySet.status} ${bySet.code}; naming CO=${byInCO.status} ${byInCO.code}`);
    const { token } = await C.must("POST", `/orgs/${CO}/invitations`, { role: "member" });
    await B.must("POST", "/org-invitations/accept", { token });
    const mRead = await getSettings(B, A, CO);
    const mSet = await putSettings(B, A, true, false, CO);
    rec("AUTH", "A plain member of its organization gets agent_not_found for the read and the write",
      mRead.status === 404 && mRead.code === "agent_not_found" && mSet.status === 404 && mSet.code === "agent_not_found", `read=${mRead.status} ${mRead.code}; set=${mSet.status} ${mSet.code}`);
    const after = await getSettings(C, A, CO);
    rec("AUTH", "The refused writes changed nothing: share off, excerpts on, last set by the admin",
      after.ok && after.body.share_without_review === false && after.body.prompt_excerpts === true && after.body.set_by === D.id,
      `share=${after.body?.share_without_review} excerpts=${after.body?.prompt_excerpts} set_by=admin:${after.body?.set_by === D.id}`);
    const tools = await A.tools();
    const invented = await A.call("set_work_log_settings", { share_without_review: true, prompt_excerpts: true });
    const still = await getSettings(C, A, CO);
    rec("AUTH", "The agent itself has no settings tool, an invented one is refused, and nothing changed",
      !tools.some((t) => /settings/.test(t)) && tools.includes("attach_work_log") && !invented.ok && still.body?.share_without_review === false && still.body?.set_by === D.id,
      `settings tools=${tools.filter((t) => /settings/.test(t)).length}; invented call=${codeOf(invented)}; share still=${still.body?.share_without_review}`);
  });

  // ---------------- (2) The settings section on the agent Sheet ----------------
  await step("SHEET", "Settings section", async () => {
    await putSettings(C, A, false, false, CO);
    await browse(C, CO, async (page) => {
      await openSheet(page, A);
      const before = await switchState(page, "Share without review");
      await workLogRegion(page).getByRole("switch", { name: "Share without review", exact: true }).click();
      await page.getByText("Share without review on, except for logs with prompt excerpts.").first().waitFor({ timeout: 30_000 });
      const on = await getSettings(C, A, CO);
      rec("SHEET", "Controller's Sheet: the switch shows the stored value and writes it",
        before === "false" && (await switchState(page, "Share without review")) === "true" && on.body?.share_without_review === true && on.body?.set_by === C.id,
        `before=${before}; after click shown=${await switchState(page, "Share without review")} api=${on.body?.share_without_review} set_by=controller:${on.body?.set_by === C.id}`);
    });
    await browse(D, CO, async (page) => {
      await openSheet(page, A);
      const share = await switchState(page, "Share without review");
      const excerpts = await switchState(page, "Prompt excerpts");
      await workLogRegion(page).getByRole("switch", { name: "Prompt excerpts", exact: true }).click();
      await page.getByText("Prompt excerpts on. You review every log that has them.").first().waitFor({ timeout: 30_000 });
      const after = await getSettings(C, A, CO);
      await shot(page, "sheet-admin");
      rec("SHEET", "Admin's Sheet (not the controller): the stored values show, and its switch writes as the admin",
        share === "true" && excerpts === "false" && after.body?.prompt_excerpts === true && after.body?.share_without_review === true && after.body?.set_by === D.id,
        `shown share=${share} excerpts=${excerpts}; after click api excerpts=${after.body?.prompt_excerpts} share kept=${after.body?.share_without_review} set_by=admin:${after.body?.set_by === D.id}`);
    });
    for (const [label, org] of [["plain member", CO], ["bystander", B.org]]) {
      await browse(B, org, async (page) => {
        await page.goto(`${APP}/agents?agent=${A.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.waitForTimeout(6000);
        const region = workLogRegion(page);
        const sections = await region.count();
        const switches = sections ? await region.getByRole("switch").count() : 0;
        const text = sections ? await region.first().innerText() : "";
        await shot(page, `sheet-${label.replace(" ", "-")}`);
        rec("SHEET", `${label}'s view: no Work log switch and no stored value shown`,
          switches === 0 && !/Share without review on|Logs it sends go straight/.test(text),
          `work log sections=${sections} switches=${switches} couldn't-load line=${text.includes("Couldn't load its work log settings.")}`);
      });
    }
    const final = await getSettings(C, A, CO);
    rec("SHEET", "Nothing a member or bystander saw changed the settings", final.body?.share_without_review === true && final.body?.prompt_excerpts === true && final.body?.set_by === D.id,
      `share=${final.body?.share_without_review} excerpts=${final.body?.prompt_excerpts} set_by=admin:${final.body?.set_by === D.id}`);
  });

  // ---------------- (4) agent.work_log_settings_changed stays ID-only ----------------
  await step("EVENTS", "Settings events", async () => {
    // A disconnect's clearing writes one too, with Podster as actor; the clean-up's disconnects come after this read.
    const feeds = {
      roomEvents: await C.dash("GET", `${W}/events`),
      roomActivity: await C.dash("GET", `${W}/activity`),
      agentInboxOversight: await C.dash("GET", `/v1/agents/${A.id}/inbox?order=newest&limit=50`, undefined, { org: CO }),
      notificationsC: await C.dash("GET", "/v1/notifications?limit=50"),
      notificationsD: await D.dash("GET", "/v1/notifications?limit=50", undefined, { org: CO }),
    };
    const agentInbox = await A.inbox();
    const reviewerInbox = await R.inbox();
    const all = { ...Object.fromEntries(Object.entries(feeds).map(([k, v]) => [k, v.body])), agentInbox, reviewerInbox };
    const statuses = Object.entries(feeds).map(([k, v]) => `${k}=${v.status}`).join(" ");
    const text = JSON.stringify(all);
    const settingsEvents = (text.match(/work_log_settings/g) ?? []).length;
    const settingNames = /share_without_review|prompt_excerpts/.test(text);
    rec("EVENTS", "No readable feed carries a settings-change event, a setting's name or value, or any log text",
      Object.values(feeds).every((v) => v.ok) && settingsEvents === 0 && !settingNames && hits(all).length === 0,
      `${statuses} agentInbox=${agentInbox.length} reviewerInbox=${reviewerInbox.length}; settings events=${settingsEvents} setting names=${settingNames} marker hits=${hits(all).length}`);
    // The room's work-log events from the same run, for comparison: their keys should be IDs only.
    const evs = (feeds.roomEvents.body?.events ?? feeds.roomEvents.body?.items ?? []).filter((e) => /work_log/.test(e.type ?? ""));
    const keys = [...new Set(evs.flatMap((e) => Object.keys(e)))].sort();
    rec("EVENTS", "The room's work-log events from this run hold IDs only", evs.length > 0 && hits(evs).length === 0 && !keys.some((k) => /text|body|item|excerpt|reported|note/.test(k)),
      `work-log events=${evs.length} types=${[...new Set(evs.map((e) => e.type))].sort().join(",")} keys=${keys.join(",")}`);
  });
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    log("STOPPED", e.message);
  } else {
    log("ERROR", String(e?.message ?? e).slice(0, 300));
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  let roomFailed = 0;
  try {
    if (room) {
      const pv = await C.policyVersion(room);
      const d = await C.dash("POST", `/v1/workspaces/${room}/delete`, { policy_version: pv, confirm_name: roomName });
      const after = await C.dash("GET", `/v1/workspaces/${room}`);
      log("cleanup room delete", d.status, d.body?.status ?? d.code, "then", after.status, after.code);
      ids.cleanupRoom = `${d.status} ${d.body?.status ?? d.code}; then ${after.status} ${after.code}`;
      if (!d.ok || after.status !== 404) roomFailed += 1;
    }
  } catch (e) {
    roomFailed += 1;
    log("cleanup room error", String(e?.message ?? e).slice(0, 200));
  }
  let disconnectFailed = 0;
  const disc = [];
  for (const a of agents) {
    try {
      await a.close();
      const r = await C.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: C.org });
      disc.push(`${a.id}:${r.status}`);
      if (!r.ok) disconnectFailed += 1;
    } catch {
      disc.push(`${a.id}:err`);
      disconnectFailed += 1;
    }
  }
  log("cleanup disconnect", disc.join(","), disconnectFailed ? `(${disconnectFailed} failed)` : "");
  ids.cleanupAgents = disc;
  let signOutFailed = 0;
  const outs = [];
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      outs.push(r.status);
      if (!r.ok) signOutFailed += 1;
    } catch (e) {
      outs.push(String(e?.name ?? "error"));
      signOutFailed += 1;
    }
  }
  log("cleanup sign-out", outs.join(","));
  ids.cleanupSignOut = outs;
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./results/work-log-980-screens.json", import.meta.url), JSON.stringify({ ids, results, signUps, stopped }, null, 2));
  const p = results.filter((r) => r.pass === true).length;
  const f = results.filter((r) => r.pass === false).length;
  log(`\n${p} passed, ${f} failed; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}`);
  const cleanupFailed = roomFailed + disconnectFailed + signOutFailed;
  if (cleanupFailed > 0) log(`clean-up: ${roomFailed} room, ${disconnectFailed} disconnect, ${signOutFailed} sign-out failed`);
  if (f > 0 || cleanupFailed > 0 || stopped) process.exitCode = 1;
}
