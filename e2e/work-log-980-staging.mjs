// Staging check for issue 980 (Agent work log), WL-01 to WL-09 in docs/spec/AGENT-WORK-LOG.md. The report is
// docs/980-staging-check.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="<staging's test sign-up secret, from the sign-up secret file>" node work-log-980-staging.mjs [--only WL-06]
//
// It signs up three test people on staging (owner, controller, outsider), connects five MCP agents, runs the checks
// and then deletes the room, disconnects the agents and signs the people out. Output: IDs, statuses, codes and booleans
// only. Every log text is a random marker that is never printed. Web checks use Playwright with child-env.mjs's
// environment. `--only WL-06` runs the setup and WL-06 only. It is the one check that needs nothing from the others
// (WL-02 to WL-09 build on earlier checks' tasks and logs), so any other `--only` value is refused.
//
// Exit code: 0 when every check that ran passed; 1 when any check failed or errored, or a clean-up step failed (making
// the room private, deleting it, disconnecting an agent or signing a person out);
// 2 for a bad argument. Checks that can't run here ("not run") don't change it.
//
// Order: WL-06 runs last. Making a room public needs person review, and turning person review on hands every open
// task reviewed by an agent back to a person. Run earlier, it took R off T1 and T2. Withdraw and remove notices go to
// the task's current reviewer only (`handle_move` in apps/api/src/workspace/work_log.rs builds its recipients from
// `task.reviewer`, line 379 on main at the time of writing), so R wasn't told of WL-08's withdraw and remove, and
// WL-09's inbox check failed. WL-06 now shares its own log on T6 before it publishes the room.
import { randomBytes } from "node:crypto";
import { writeFileSync, mkdirSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: PODSTER_E2E_SIGNUP_SECRET=... node work-log-980-staging.mjs [--only WL-06]");
  console.log("Runs issue 980's work-log checks against staging with three new test people, then cleans up.");
  console.log("--only WL-06 runs the setup and WL-06 alone; the other checks depend on earlier ones and run only together.");
  console.log("Exits 1 when any check fails or errors, or a clean-up step (room private/delete, agent disconnect, sign-out) fails.");
  process.exit(0);
}
const onlyAt = argv.indexOf("--only");
const ONLY = onlyAt >= 0 ? argv[onlyAt + 1] : null;
// Only WL-06 stands alone: WL-02 to WL-09 read tasks, logs and versions that earlier checks made, so running one of
// them alone would record failures that aren't real.
const STANDALONE = ["WL-06"];
if (onlyAt >= 0 && !STANDALONE.includes(ONLY ?? "")) {
  console.error(`--only accepts ${STANDALONE.join(", ")} only (got ${JSON.stringify(ONLY ?? null)}): the other checks build on earlier ones, so run them all without --only`);
  process.exit(2);
}
const wanted = (wl) => !ONLY || wl === ONLY || wl === "setup" || wl === "run";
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
const mk = (name) => (M[name] = `WL${name.toUpperCase()}${hex(6)}`);
const ids = {};
const results = [];
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function rec(wl, name, pass, detail) {
  if (!wanted(wl)) return;
  results.push({ wl, name, pass: pass === null ? "not_run" : pass, detail });
  log(`${pass === null ? "NOT RUN" : pass ? "PASS" : "FAIL"} ${wl} ${name} :: ${detail}`);
}
async function step(wl, name, fn) {
  if (!wanted(wl)) return;
  try {
    await fn();
  } catch (e) {
    rec(wl, name, false, `error: ${String(e?.message ?? e).slice(0, 200)}`);
  }
}
const codeOf = (r) => {
  if (r.ok) return "ok";
  if (r.code && typeof r.code === "string") {
    try {
      const j = JSON.parse(r.code);
      return j?.error?.code ?? j?.code ?? r.code.slice(0, 60);
    } catch {
      if (/^[a-z_]+$/.test(r.code.trim())) return r.code.trim();
      const m = r.code.match(/\b([a-z]+(?:_[a-z]+)+)\b/);
      return m ? `~${m[1]}` : `raw:${r.code.length}ch`;
    }
  }
  return r.code ?? `http_${r.status}`;
};
const hits = (value) => {
  const text = JSON.stringify(value ?? "");
  return Object.entries(M).filter(([, v]) => text.includes(v)).map(([k]) => k);
};
const people = [];
const agents = [];
const connectedBy = new Map();
async function newPerson(label) {
  const cookie = await Person.testSessionCookie(T, label, secret);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

let owner, ctl, outsider, room, roomName, handle, team;
let published = false;
try {
  owner = await newPerson("qa980b-owner");
  await owner.useNewOrg(`qa980b ${stamp}`);
  team = owner.org;
  ctl = await newPerson("qa980b-controller");
  outsider = await newPerson("qa980b-outsider");
  // The controller has its own organization (CO) for its agent, and joins the owner's as a member so it can be in the
  // room as a person. The outsider becomes an admin of CO, outside the room: the agent's organization oversight.
  await ctl.useNewOrg(`qa980b ctl ${stamp}`);
  const CO = ctl.org;
  Object.assign(ids, { owner: owner.id, controller: ctl.id, outsider: outsider.id, org: team, ctlOrg: CO });
  const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
  await ctl.must("POST", "/org-invitations/accept", { token });
  const { token: t2 } = await ctl.must("POST", `/orgs/${CO}/invitations`, { role: "admin" });
  await outsider.must("POST", "/org-invitations/accept", { token: t2 });
  outsider.actingOrg = CO;
  roomName = `qa980b ${stamp}`;
  room = await owner.createRoom(roomName);
  ids.room = room;
  log("room", room);
  await owner.must("POST", `/v1/workspaces/${room}/members`, { principal_id: ctl.id, kind: "person", org_id: team, role: "member", policy_version: await owner.policyVersion(room) });

  const connect = async (person, label, org = team) => {
    const a = await McpAgent.connect(T, person, label, { org });
    agents.push(a);
    connectedBy.set(a, person);
    return a;
  };
  const A = await connect(ctl, "qa980b submitter", CO);
  const R = await connect(owner, "qa980b reviewer");
  const Mb = await connect(owner, "qa980b member");
  const G = await connect(owner, "qa980b guest");
  const Z = await connect(owner, "qa980b outside-agent");
  Object.assign(ids, { A: A.id, R: R.id, Mb: Mb.id, G: G.id, Z: Z.id });
  const invitation = await owner.invite(room, CO);
  const joined = await ctl.dash("POST", "/v1/invitations/accept", { token: invitation.token, org_id: CO, agents: [A.id] }, { org: CO });
  if (!joined.ok) throw new Error(`A joining: ${joined.status} ${joined.code}`);
  ctl.actingOrg = team;
  await owner.addAgent(room, R, "member");
  await owner.addAgent(room, Mb, "member");
  await owner.addAgent(room, G, "guest");
  log("agents", JSON.stringify({ A: A.id, R: R.id, Mb: Mb.id, G: G.id, Z: Z.id }));

  const W = `/v1/workspaces/${room}`;
  const tools = await A.tools();
  rec("setup", "Agent tools", tools.includes("attach_work_log") && tools.includes("get_work_log") && !tools.some((t) => /share_work_log|omit_work_log|withdraw_work_log|remove_work_log|work_log_settings/.test(t)), `work-log tools: ${tools.filter((t) => /work_log/.test(t)).sort().join(",")}`);

  const mkTask = async (title) => (await owner.must("POST", `${W}/tasks`, { title, instructions: "Work-log staging check.", assignee: A.id, reviewer: R.id, deliverable_types: [/notes|README/.test(title) ? "note" : "pull_request"] })).id;
  const getT = async (who, t) => (await who.dash("GET", `${W}/tasks/${t}`)).body;
  const version = async (t) => (await getT(owner, t)).task.version;
  const subStates = (b) => (b?.submissions ?? b?.task?.submissions ?? []).map((s) => s.work_log?.state ?? "?");
  const submit = async (t, commit, note = "Done.") => A.call("submit_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t), ...(commit ? { commit_sha: commit } : {}), note });
  const startTask = async (t) => {
    const acc = await A.call("accept_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t) });
    if (!acc.ok) throw new Error(`accept ${codeOf(acc)}`);
  };
  const attach = (t, n, lists, extra = {}, idem = key()) => A.call("attach_work_log", { idempotency_key: idem, workspace_id: room, task_id: t, submission_no: String(n), ...lists, ...extra });
  const wlPath = (t, n) => `${W}/tasks/${t}/submissions/${n}/work-log`;
  const pread = (who, t, n) => who.dash("GET", wlPath(t, n));
  const aread = (agent, t, n) => agent.call("get_work_log", { workspace_id: room, task_id: t, submission_no: String(n) });
  const pmove = (who, t, n, verb, v) => who.dash("POST", `${wlPath(t, n)}/${verb}`, { version: v });
  const oversight = (t, n) => outsider.dash("GET", `${W}/agents/${A.id}/tasks/${t}/submissions/${n}/work-log`);

  const T1 = await mkTask("Add the greeting endpoint");
  const T2 = await mkTask("Write the release notes");
  const T3 = await mkTask("Fix the footer link");
  const T4 = await mkTask("Rename the config flag");
  const T5 = await mkTask("Tidy the README");
  const T6 = await mkTask("Add the health check");
  Object.assign(ids, { T1, T2, T3, T4, T5, T6 });
  for (const t of [T1, T2, T3, T4, T5, T6]) await startTask(t);
  const C1 = hex(20);
  ids.C1 = C1;

  // ---------------- WL-01 (MCP stand-in) and WL-05 ----------------
  const lists1 = { instructions: [`Follow the route naming ${mk("i1")}`], choices: [`Kept the handler small ${mk("c1")}`, `Used the existing router ${mk("c2")}`], checked: [`Ran the unit tests ${mk("k1")}`], unverified: [`Load under traffic ${mk("u1")}`] };
  let v1;
  await step("WL-01", "Submit and attach on a commit", async () => {
    const s = await submit(T1, C1);
    const a = await attach(T1, 1, lists1);
    ids.attach1 = a.data;
    v1 = a.data?.version;
    rec("WL-01", "Submit with a commit, then attach_work_log", s.ok && a.ok && a.data.state === "draft" && a.data.source === "mcp" && a.data.submission_no === 1 && hits(a.data).length === 0, `submit=${codeOf(s)} attach=${codeOf(a)} state=${a.data?.state} source=${a.data?.source} no=${a.data?.submission_no} text-in-answer=${hits(a.data).length}`);
  });
  await step("WL-05", "Draft visibility", async () => {
    const aR = await aread(A, T1, 1);
    const cR = await pread(ctl, T1, 1);
    rec("WL-05", "Agent and controller read the draft", aR.ok && aR.data.state === "draft" && cR.ok && cR.body.state === "draft", `agent=${codeOf(aR)} ${aR.data?.state}; controller=${cR.status} ${cR.body?.state}`);
    const rR = await aread(R, T1, 1);
    const oR = await pread(owner, T1, 1);
    const mR = await aread(Mb, T1, 1);
    const gR = await aread(G, T1, 1);
    const xR = await pread(outsider, T1, 1);
    const zR = await aread(Z, T1, 1);
    const ov = await oversight(T1, 1);
    const all = [rR, mR, gR, zR].map(codeOf);
    const refusedAll = !rR.ok && !oR.ok && !mR.ok && !gR.ok && !xR.ok && !zR.ok && !ov.ok;
    const leak = hits([rR, oR, mR, gR, xR, zR, ov]).length;
    rec("WL-05", "Reviewer, owner, member, guest, outsiders and oversight refused", refusedAll && leak === 0 && codeOf(rR) === "work_log_not_found" && oR.code === "work_log_not_found" && codeOf(mR) === "work_log_not_found", `reviewer=${all[0]} owner=${oR.status} ${oR.code} member=${all[1]} guest=${all[2]} outsider-person=${xR.status} ${xR.code} outsider-agent=${all[3]} org-oversight=${ov.status} ${ov.code} text-hits=${leak}`);
    const oT = await getT(owner, T1);
    const cT = await getT(ctl, T1);
    const rT = await R.call("get_task", { workspace_id: room, task_id: T1 });
    rec("WL-05", "get_task's work_log state: none for others, draft for the controller", subStates(oT).join() === "none" && subStates(cT).join() === "draft" && subStates(rT.data).join() === "none", `owner=${subStates(oT).join()} controller=${subStates(cT).join()} reviewer=${subStates(rT.data).join()}`);
    // A non-controller person may not edit or share the draft.
    const oShare = await pmove(owner, T1, 1, "share", v1);
    const oEdit = await owner.dash("PUT", wlPath(T1, 1), { ...lists1, version: v1 });
    const aShare = await A.call("attach_work_log", { idempotency_key: key(), workspace_id: room, task_id: T1, submission_no: "1", ...lists1 });
    rec("WL-05", "Only the controller moves a draft", !oShare.ok && !oEdit.ok && codeOf(aShare) === "work_log_exists", `owner share=${oShare.status} ${oShare.code} owner edit=${oEdit.status} ${oEdit.code} agent re-attach=${codeOf(aShare)}`);
  });

  // ---------------- Web: controller's review page and owner's sheet before sharing ----------------
  let chromium, childEnv;
  try {
    ({ chromium } = await import("playwright"));
    ({ childEnv } = await import("./child-env.mjs"));
  } catch (e) {
    log("playwright unavailable", String(e?.message ?? e).slice(0, 80));
  }
  const browse = async (who, fn) => {
    const browser = await chromium.launch({ env: childEnv() });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      if (who) {
        const appHost = new URL(APP).hostname;
        const cookies = who.cookie.split("; ").map((pair) => {
          const at = pair.indexOf("=");
          return { name: pair.slice(0, at), value: pair.slice(at + 1), domain: appHost, path: "/", secure: true, httpOnly: true, sameSite: "Lax" };
        });
        await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: appHost, path: "/", secure: true, sameSite: "Lax" }]);
      }
      return await fn(await context.newPage());
    } finally {
      await browser.close();
    }
  };
  const shots = new URL("./results/shots/", import.meta.url);
  mkdirSync(shots, { recursive: true });
  const openSubmissions = async (page, t, waitText) => {
    await page.goto(`${APP}/w/${room}/tasks?task=${t}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    // Submissions are a section of the task, not a tab (the demo, ruling 106).
    await page.getByRole("region", { name: /^Submissions/ }).first().waitFor({ timeout: 30_000 });
    await page.getByText(waitText).filter({ visible: true }).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: new URL(`./${t}-${Date.now()}.png`, shots).pathname, fullPage: true });
  };
  await step("WL-01", "Web: controller's Review work log page shows the draft", async () => {
    await browse(ctl, async (page) => {
      await page.goto(`${APP}/w/${room}/tasks/${T1}/work-log`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.getByText("Share with the submission").first().waitFor({ timeout: 30_000 });
      const text = await page.locator("body").innerText();
      rec("WL-01", "Web: controller's Review work log page shows the draft", text.includes("Review work log") && text.includes(M.c1) && text.includes("Recorded by Podster") && text.includes("Leave it out"), `heading=${text.includes("Review work log")} item shown=${text.includes(M.c1)} recorded part=${text.includes("Recorded by Podster")} buttons=${text.includes("Share with the submission")}/${text.includes("Leave it out")}`);
    });
  });
  await step("WL-05", "Web: owner's task sheet doesn't show the draft", async () => {
    await browse(owner, async (page) => {
      await openSubmissions(page, T1, "Agent work log");
      const text = await page.locator("body").innerText();
      rec("WL-05", "Web: owner's task sheet shows Not provided, no draft text", text.includes("Not provided") && hits(text).length === 0, `not-provided=${text.includes("Not provided")} text-hits=${hits(text).length}`);
    });
  });

  // ---------------- WL-01 continued: the controller edits an item and shares ----------------
  const edited1 = { ...lists1, choices: [`Kept the handler small, edited ${mk("e1")}`, lists1.choices[1]] };
  await step("WL-01", "Controller edits an item and shares", async () => {
    const stale = await ctl.dash("PUT", wlPath(T1, 1), { ...edited1, version: v1 + 7 });
    const ed = await ctl.dash("PUT", wlPath(T1, 1), { ...edited1, version: v1 });
    const cd = await pread(ctl, T1, 1);
    const marks = cd.body?.edited;
    const youC = cd.body?.you;
    rec("PR1084", "Edit marks: only the changed item is flagged; controller offered review only", cd.ok && JSON.stringify(marks?.choices) === "[true,false]" && JSON.stringify(marks?.instructions) === "[false]" && JSON.stringify(marks?.checked) === "[false]" && youC?.review === true && youC?.withdraw === false && youC?.remove === false, `edited.choices=${JSON.stringify(marks?.choices)} edited.instructions=${JSON.stringify(marks?.instructions)} you=${JSON.stringify(youC)}`);
    await browse(ctl, async (page) => {
      await page.goto(`${APP}/w/${room}/tasks/${T1}/work-log`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.getByText("Share with the submission").first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      const text = await page.locator("body").innerText();
      rec("PR1084", "Web: controller's draft marks the changed item \"edited by you\"", (text.match(/edited by you/g) ?? []).length === 1 && text.includes(M.e1), `marks=${(text.match(/edited by you/g) ?? []).length} edited item=${text.includes(M.e1)}`);
    });
    const sh = await pmove(ctl, T1, 1, "share", ed.body?.version);
    rec("WL-01", "Controller edits an item (stale version refused) and shares", stale.code === "version_conflict" && ed.ok && sh.ok && sh.body.state === "shared" && hits([ed.body, sh.body]).length === 0, `stale=${stale.status} ${stale.code} edit=${ed.status} v${v1}->v${ed.body?.version} share=${sh.status} ${sh.body?.state} text-in-answers=${hits([ed.body, sh.body]).length}`);
    const again = await ctl.dash("PUT", wlPath(T1, 1), { ...lists1, version: sh.body?.version });
    rec("WL-01", "A shared log never changes", !again.ok, `edit after share=${again.status} ${again.code}`);
  });
  await step("WL-01", "Reviewer reads three labelled parts bound to the commit", async () => {
    const r = await aread(R, T1, 1);
    const d = r.data ?? {};
    const rep = d.reported ?? {};
    const edited = (rep.choices ?? []).some((x) => x.includes(M.e1)) && !(rep.choices ?? []).some((x) => x.includes(M.c1));
    rec("WL-01", "Reviewer reads recorded / observed / reported, bound to the commit", r.ok && d.state === "shared" && d.source === "mcp" && d.recorded?.commit_sha === C1 && d.recorded?.submission_no === 1 && d.recorded?.submitted_by?.id === A.id && d.recorded?.connection === "mcp" && d.observed === null && edited && d.excerpts === null, `${codeOf(r)} state=${d.state} source=${d.source} recorded.commit=${d.recorded?.commit_sha === C1 ? "C1" : d.recorded?.commit_sha} submitter=${d.recorded?.submitted_by?.id === A.id ? "A" : "?"} connection=${d.recorded?.connection} observed=${d.observed === null ? "null" : "set"} edited item shown=${edited} excerpts=${d.excerpts === null ? "null" : "set"}`);
    const o = await pread(owner, T1, 1);
    const mR = await aread(Mb, T1, 1);
    const gR = await aread(G, T1, 1);
    const ov = await oversight(T1, 1);
    rec("WL-01", "Shared: owner, member and org oversight read it; guest doesn't", o.ok && o.body.state === "shared" && mR.ok && ov.ok && ov.body.state === "shared" && !gR.ok, `owner=${o.status} member=${codeOf(mR)} oversight=${ov.status} ${ov.body?.state ?? ov.code} guest=${codeOf(gR)}`);
    const cS = await pread(ctl, T1, 1);
    const yo = o.body?.you, yc = cS.body?.you, yr = d.you, yv = ov.body?.you;
    const f3 = (y) => y && !y.review && !y.withdraw && !y.remove;
    rec("PR1084", "Offers (you) on a shared log: owner remove, controller withdraw, agent and oversight none", yo?.remove === true && yo?.withdraw === false && yo?.review === false && yc?.withdraw === true && yc?.remove === false && yc?.review === false && f3(yr) && f3(yv), `owner=${JSON.stringify(yo)} controller=${JSON.stringify(yc)} reviewer-agent=${JSON.stringify(yr)} oversight=${JSON.stringify(yv)}`);
    rec("PR1084", "Edit mark carried to the reviewer's read; no checks row in a room without a repository", JSON.stringify(d.edited?.choices) === "[true,false]" && d.recorded?.checks === null && o.body?.recorded?.checks === null, `reviewer edited.choices=${JSON.stringify(d.edited?.choices)} reviewer checks=${JSON.stringify(d.recorded?.checks)} owner checks=${JSON.stringify(o.body?.recorded?.checks)}`);
    rec("WL-01", "Runner's observed part and a Runner-paired agent's log", null, "needs a real Runner paired on a machine (W5, PR 1077, is merged); the observed part itself is still refused until an assertion claim exists (ruling 75)");
  });
  await step("WL-01", "Web: owner's task sheet shows the shared log", async () => {
    await browse(owner, async (page) => {
      await openSubmissions(page, T1, "Recorded by Podster");
      const text = await page.locator("body").innerText();
      const parts = ["Recorded by Podster", "The agent says", "Reported by Runner"].every((p) => text.includes(p));
      rec("WL-01", "Web: sheet shows three labelled parts, the commit and the edited item", parts && text.includes(C1.slice(0, 12)) && text.includes(M.e1) && !text.includes(M.c1) && text.includes("An MCP client"), `parts=${parts} commit=${text.includes(C1.slice(0, 12))} edited=${text.includes(M.e1)} original gone=${!text.includes(M.c1)} connected-as-MCP=${text.includes("An MCP client")}`);
      rec("PR1084", "Web: owner's sheet marks the changed item \"edited by\" its controller", (text.match(/edited by /g) ?? []).length === 1, `edited-by marks=${(text.match(/edited by /g) ?? []).length}`);
    });
  });

  // ---------------- WL-02: a notes-only submission, shared by the controller in the web ----------------
  const lists2 = { checked: [`Read the changelog ${mk("n1")}`] };
  await step("WL-02", "Notes-only submission, draft, web share", async () => {
    const s = await submit(T2, null, "Release notes are in the note.");
    const a = await attach(T2, 1, lists2);
    rec("WL-02", "Notes-only submission and its draft", s.ok && a.ok && a.data.state === "draft", `submit=${codeOf(s)} attach=${codeOf(a)} ${a.data?.state}`);
    await browse(ctl, async (page) => {
      await page.goto(`${APP}/w/${room}/tasks/${T2}/work-log`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      const btn = page.getByRole("button", { name: "Share with the submission" }).first();
      await btn.waitFor({ timeout: 30_000 });
      await btn.click();
      await page.getByText("Shared with the submission").first().waitFor({ timeout: 30_000 });
    });
    const r = await aread(R, T2, 1);
    rec("WL-02", "Shared from the web; reviewer reads it as sent through MCP", r.ok && r.data.state === "shared" && r.data.source === "mcp" && r.data.recorded?.commit_sha === null && r.data.recorded?.connection === "mcp" && (r.data.reported?.checked ?? []).some((x) => x.includes(M.n1)), `${codeOf(r)} state=${r.data?.state} source=${r.data?.source} commit=${r.data?.recorded?.commit_sha} no_code=${r.data?.recorded?.no_code}`);
    await browse(owner, async (page) => {
      await openSubmissions(page, T2, "The agent says");
      const text = await page.locator("body").innerText();
      rec("WL-02", "Web: labelled \"Sent by the agent through MCP. Not a transcript\"", text.includes("Sent by the agent through MCP. Not a transcript") && text.includes(M.n1), `label=${text.includes("Sent by the agent through MCP. Not a transcript")} item=${text.includes(M.n1)}`);
    });
  });

  // ---------------- WL-03: nothing sent; an older submission ----------------
  await step("WL-03", "No log and an older submission", async () => {
    const s1 = await submit(T3, hex(20));
    const none = await pread(owner, T3, 1);
    const noneA = await aread(A, T3, 1);
    const st = subStates(await getT(owner, T3)).join();
    rec("WL-03", "A submission with no log reads Not provided", s1.ok && none.code === "work_log_not_found" && codeOf(noneA) === "work_log_not_found" && st === "none", `submit=${codeOf(s1)} owner=${none.status} ${none.code} agent=${codeOf(noneA)} get_task state=${st}`);
    const rc = await R.call("request_changes", { idempotency_key: key(), workspace_id: room, task_id: T3, submission_no: 1, reason: "Second pass." });
    const s2 = await submit(T3, hex(20));
    const late = await attach(T3, 1, { checked: [`late ${mk("l1")}`] });
    const old = await pread(ctl, T3, 1);
    rec("WL-03", "The older submission stays Not provided; attaching to it is closed", rc.ok && s2.ok && codeOf(late) === "work_log_closed" && old.code === "work_log_not_found", `request_changes=${codeOf(rc)} submit2=${codeOf(s2)} attach to #1=${codeOf(late)} read #1=${old.status} ${old.code}`);
    const a2 = await attach(T3, 2, { checked: [`second ${mk("l2")}`] });
    const v = (await getT(owner, T3)).task;
    const ok2 = await R.call("verify_task", { idempotency_key: key(), workspace_id: room, task_id: T3, submission_no: 2, ...(v?.submissions ? {} : {}) });
    const after = await getT(owner, T3);
    const gone = await pread(ctl, T3, 2);
    const goneA = await aread(A, T3, 2);
    rec("WL-03", "Review is unaffected by an unshared draft, which is erased once reviewed", a2.ok && ok2.ok && (after.task.status === "completed" || after.task.status === "verified" || after.task.status === "done") && gone.code === "work_log_not_found" && codeOf(goneA) === "work_log_not_found", `attach #2=${codeOf(a2)} verify=${codeOf(ok2)} task=${after.task?.status} controller read=${gone.status} ${gone.code} agent read=${codeOf(goneA)}`);
  });
  await step("WL-03", "Web: Not provided on a submission without a log", async () => {
    await browse(owner, async (page) => {
      await openSubmissions(page, T3, "Agent work log");
      const text = await page.locator("body").innerText();
      rec("WL-03", "Web: sheet shows Agent work log · Not provided", text.includes("Not provided") && hits(text).length === 0, `not-provided=${text.includes("Not provided")} text-hits=${hits(text).length}`);
    });
  });

  // ---------------- WL-04 and WL-07: secret shape, hidden characters, excerpts ----------------
  const fakeToken = `ghp_${hex(18)}`;
  const fullwidth = (s) => [...s].map((c) => (c >= "!" && c <= "~" ? String.fromCharCode(c.charCodeAt(0) + 0xfee0) : c)).join("");
  let eventsBefore = 0;
  const allEvents = async () => {
    const out = [];
    let after = 0;
    for (let i = 0; i < 50; i++) {
      const page = await owner.must("GET", `${W}/events?after=${after}`);
      const evs = page.events ?? page.items ?? [];
      out.push(...evs);
      const next = page.next_cursor ?? page.next_after ?? null;
      if (!next || evs.length === 0) break;
      after = next;
    }
    return out;
  };
  await step("WL-04", "Secret shapes and hidden characters refused, nothing stored", async () => {
    const s = await submit(T4, hex(20));
    eventsBefore = (await allEvents()).length;
    const tok = await attach(T4, 1, { checked: [`Used ${fakeToken} ${mk("s1")}`] });
    const fw = await attach(T4, 1, { checked: [`Used ${fullwidth(`ghp_${hex(18)}`)} ${mk("s2")}`] });
    const zw = await attach(T4, 1, { checked: [`Zero​width ${mk("h1")}`] });
    const bidi = await attach(T4, 1, { choices: [`Bidi ‮ trick ${mk("h2")}`] });
    const nl = await attach(T4, 1, { choices: [`Two\nlines ${mk("h3")}`] });
    const empty = await attach(T4, 1, {});
    rec("WL-04", "A token shape is work_log_secret (also folded fullwidth)", s.ok && codeOf(tok) === "work_log_secret" && codeOf(fw) === "work_log_secret", `submit=${codeOf(s)} token=${codeOf(tok)} fullwidth=${codeOf(fw)}`);
    rec("WL-04", "Hidden characters and line breaks are invalid_argument; an empty log too", codeOf(zw) === "invalid_argument" && codeOf(bidi) === "invalid_argument" && codeOf(nl) === "invalid_argument" && codeOf(empty) === "invalid_argument", `zero-width=${codeOf(zw)} bidi=${codeOf(bidi)} newline=${codeOf(nl)} empty=${codeOf(empty)}`);
    const nothing = await aread(A, T4, 1);
    const nothingC = await pread(ctl, T4, 1);
    const evNow = await allEvents();
    rec("WL-04", "Nothing stored and nothing evented", codeOf(nothing) === "work_log_not_found" && nothingC.code === "work_log_not_found" && evNow.length === eventsBefore + 0 && hits(evNow).length === 0 && hits([tok, fw, zw, bidi, nl]).length === 0, `agent read=${codeOf(nothing)} controller read=${nothingC.status} ${nothingC.code} events ${eventsBefore}->${evNow.length} text in events=${hits(evNow).length} text in refusals=${hits([tok, fw, zw, bidi, nl]).length}`);
    // WL-07: prompt excerpts while the setting is off (there is no setting yet: always off).
    const s5 = await submit(T5, hex(20));
    const ex = await attach(T5, 1, { checked: [`ok ${mk("x1")}`] }, { excerpts: [`Please do it ${mk("x2")}`] });
    const exRead = await pread(ctl, T5, 1);
    rec("WL-07", "Prompt excerpts with the setting off are refused", !ex.ok && ["not_allowed", "invalid_argument"].includes(codeOf(ex)), `submit=${codeOf(s5)} agent attach with excerpts=${codeOf(ex)}; read back=${exRead.status} excerpts=${exRead.body?.excerpts === null ? "null" : exRead.body?.excerpts === undefined ? "-" : "set"} excerpt text stored=${hits(exRead.body).includes("x2")}`);
    // Now a clean log is accepted, so the refusals stored nothing (no work_log_exists).
    const good = await attach(T4, 1, { checked: [`Clean log ${mk("g1")}`] });
    rec("WL-04", "A clean log is accepted afterwards (no partial log was kept)", good.ok && good.data.state === "draft", `attach=${codeOf(good)} ${good.data?.state}`);
    const exEdit = await ctl.dash("PUT", wlPath(T4, 1), { checked: [`ok ${mk("x3")}`], excerpts: [`p ${mk("x4")}`], version: good.data?.version });
    const obsEdit = await ctl.dash("PUT", wlPath(T4, 1), { checked: [`ok ${mk("x5")}`], observed: { tools: [] }, version: good.data?.version });
    const secEdit = await ctl.dash("PUT", wlPath(T4, 1), { checked: [`Used ${`ghp_${hex(18)}`} ${mk("s3")}`], version: good.data?.version });
    rec("WL-07", "Controller's edit with excerpts is refused", !exEdit.ok, `edit with excerpts=${exEdit.status} ${exEdit.code}`);
    rec("WL-04", "Controller's edit: an observed part is invalid_argument, a token shape work_log_secret", obsEdit.code === "invalid_argument" && secEdit.code === "work_log_secret", `observed=${obsEdit.status} ${obsEdit.code} token=${secEdit.status} ${secEdit.code}`);
    const kept = await pread(ctl, T4, 1);
    rec("WL-04", "The draft is unchanged by the refused edits", kept.ok && kept.body.version === good.data?.version && (kept.body.reported?.checked ?? []).some((x) => x.includes(M.g1)) && hits(kept.body).every((k) => k === "g1"), `version=${kept.body?.version} only the clean item=${hits(kept.body).join(",")}`);
    rec("WL-07", "Excerpts on, with share without review on: held for review anyway", null, "not built: the agent's work-log settings (prompt excerpts, share without review) have no route; the contract still says excerpts are always null");
    // The controller omits it: reviewer sees Not provided.
    const om = await pmove(ctl, T4, 1, "omit", kept.body.version);
    const rv = await aread(R, T4, 1);
    const cv = await pread(ctl, T4, 1);
    rec("extra", "Controller omits a draft: text erased, reviewer sees Not provided", om.ok && om.body.state === "omitted" && codeOf(rv) === "work_log_not_found" && cv.ok && cv.body.state === "omitted" && cv.body.reported === null, `omit=${om.status} ${om.body?.state} reviewer=${codeOf(rv)} controller=${cv.status} ${cv.body?.state} text=${cv.body?.reported === null ? "null" : "kept"}`);
  });
  rec("WL-04", "Worker logs hold no log text", null, "reading staging's Worker logs needs Cloudflare access, which this run doesn't use");

  // ---------------- WL-08: withdraw and remove ----------------
  await step("WL-08", "Withdraw and remove", async () => {
    const before2 = await pread(ctl, T2, 1);
    const ownerWd = await pmove(owner, T2, 1, "withdraw", before2.body.version);
    const mbRm = await Mb.call("get_work_log", { workspace_id: room, task_id: T2, submission_no: "1" });
    const wd = await pmove(ctl, T2, 1, "withdraw", before2.body.version);
    const rAfter = await aread(R, T2, 1);
    const oAfter = await pread(owner, T2, 1);
    rec("WL-08", "Controller withdraws a shared log (the owner, not its controller, can't)", !ownerWd.ok && wd.ok && wd.body.state === "withdrawn", `owner withdraw=${ownerWd.status} ${ownerWd.code} controller withdraw=${wd.status} ${wd.body?.state}`);
    rec("WL-08", "Withdrawn: reads show an ID-only row, no text", rAfter.ok && rAfter.data.state === "withdrawn" && rAfter.data.reported === null && rAfter.data.ended_by === ctl.id && hits(rAfter.data).length === 0 && oAfter.ok && hits(oAfter.body).length === 0 && mbRm.ok, `reviewer=${codeOf(rAfter)} ${rAfter.data?.state} reported=${rAfter.data?.reported === null ? "null" : "kept"} ended_by=${rAfter.data?.ended_by === ctl.id ? "controller" : rAfter.data?.ended_by} owner text-hits=${hits(oAfter.body).length}`);
    // Replays: the same attach sent again with its key, and a fresh attach.
    const replayKey = key();
    const re = await attach(T2, 1, lists2, {}, replayKey);
    rec("WL-08", "Replays and re-attaches carry no text", hits(re).length === 0 && !re.ok, `attach again=${codeOf(re)} text-hits=${hits(re).length}`);
    const b1 = await pread(owner, T1, 1);
    const mRm = await owner.dash("POST", `${wlPath(T1, 1)}/remove`, { version: b1.body.version + 5 });
    const ctlRm = await pmove(ctl, T1, 1, "remove", b1.body.version);
    const rm = await pmove(owner, T1, 1, "remove", b1.body.version);
    const rmRead = await aread(R, T1, 1);
    const aRead = await aread(A, T1, 1);
    const ovRead = await oversight(T1, 1);
    rec("WL-08", "Owner removes another; a non-admin member person can't", mRm.code === "version_conflict" && !ctlRm.ok && rm.ok && rm.body.state === "removed", `stale=${mRm.status} ${mRm.code} controller (member) remove=${ctlRm.status} ${ctlRm.code} owner remove=${rm.status} ${rm.body?.state}`);
    rec("WL-08", "Removed: reads show an ID-only row, no text", rmRead.ok && rmRead.data.state === "removed" && rmRead.data.reported === null && rmRead.data.ended_by === owner.id && hits([rmRead, aRead, ovRead]).length === 0, `reviewer=${rmRead.data?.state} reported=${rmRead.data?.reported === null ? "null" : "kept"} ended_by=${rmRead.data?.ended_by === owner.id ? "owner" : rmRead.data?.ended_by} agent=${aRead.data?.state} oversight=${ovRead.body?.state ?? ovRead.code} text-hits=${hits([rmRead, aRead, ovRead]).length}`);
    const wdAgain = await pmove(ctl, T2, 1, "withdraw", wd.body.version);
    rec("WL-08", "A withdrawn log can't be withdrawn again", wdAgain.code === "invalid_transition", `${wdAgain.status} ${wdAgain.code}`);
  });
  await step("WL-08", "Web: removed and withdrawn", async () => {
    await browse(owner, async (page) => {
      await openSubmissions(page, T1, "Agent work log");
      await page.waitForTimeout(2000);
      const text = await page.locator("body").innerText();
      rec("WL-08", "Web: removed log shows no text", hits(text).length === 0 && /[Rr]emoved/.test(text), `text-hits=${hits(text).length} removed words=${/[Rr]emoved/.test(text)}`);
    });
  });

  // ---------------- WL-09: events, inboxes and notifications ----------------
  await step("WL-09", "Events, inboxes and notifications", async () => {
    const evs = await allEvents();
    const types = {};
    for (const e of evs) if (/work_log/.test(e.type ?? "")) types[e.type] = (types[e.type] ?? 0) + 1;
    const sample = evs.find((e) => /work_log/.test(e.type ?? ""));
    log("work-log event keys", sample ? Object.keys(sample).sort().join(",") : "none");
    // A draft's events: the policy says only the agent and its controller see them (sees_event).
    const draftTypes = ["submission.work_log_drafted", "submission.work_log_omitted"];
    const inHistory = evs.filter((e) => draftTypes.includes(e.type)).map((e) => `${e.type}:${e.task_id}`);
    const activity = async (who) => {
      const out = [];
      let after = null;
      let last;
      for (let i = 0; i < 20; i++) {
        last = await who.dash("GET", `${W}/activity${after ? `?after=${after}` : ""}`);
        out.push(...(last.body?.events ?? []));
        after = last.body?.next_after;
        if (!after) break;
      }
      return { ok: last.ok, status: last.status, events: out };
    };
    const act = await activity(owner);
    const actEvs = act.events;
    const inActivity = actEvs.filter((e) => draftTypes.includes(e.type)).length;
    const rAct = await R.call("list_activity", { workspace_id: room });
    const rActDraft = (rAct.data?.events ?? []).filter((e) => draftTypes.includes(e.type)).length;
    const cAct = await activity(ctl);
    const cActDraft = cAct.events.filter((e) => draftTypes.includes(e.type)).length;
    ids.draftEventsInOwnerHistory = inHistory;
    rec("WL-05", "Draft and omitted events hidden from the owner's activity and the reviewer's", act.ok && inActivity === 0 && rAct.ok && rActDraft === 0 && cActDraft > 0, `owner /activity=${act.status} draft events=${inActivity}; reviewer list_activity=${codeOf(rAct)} draft events=${rActDraft}; controller /activity draft events=${cActDraft}`);
    rec("WL-05", "Draft and omitted events hidden from the owner's event history (/events)", inHistory.length === 0, `owner /events draft/omitted events=${inHistory.length}`);
    rec("WL-09", "Room events: work-log events ID-only, no text", hits(evs).length === 0 && Object.keys(types).length > 0, `types=${JSON.stringify(types)} events=${evs.length} text-hits=${hits(evs).length}`);
    await sleep(30_000); // inbox delivery runs from the room's outbox alarm
    const inboxTypes = {};
    const leaks = [];
    for (const a of [A, R, Mb, G]) {
      const ev = await a.inbox();
      for (const e of ev) if (/work_log/.test(e.type)) inboxTypes[`${a.label.replace("qa980b ", "")}:${e.type}`] = (inboxTypes[`${a.label.replace("qa980b ", "")}:${e.type}`] ?? 0) + 1;
      if (hits(ev).length) leaks.push(a.label);
    }
    rec("WL-09", "Reviewer's inbox has withdrawn and removed (PR 1037 note)", (inboxTypes["reviewer:submission.work_log_withdrawn"] ?? 0) >= 1 && (inboxTypes["reviewer:submission.work_log_removed"] ?? 0) >= 1, `reviewer withdrawn=${inboxTypes["reviewer:submission.work_log_withdrawn"] ?? 0} removed=${inboxTypes["reviewer:submission.work_log_removed"] ?? 0}`);
    rec("WL-09", "Inboxes: ID-only, no text", leaks.length === 0, `inbox=${JSON.stringify(inboxTypes)} leaks=${leaks.join(",") || "none"}`);
    const notes = await ctl.dash("GET", "/v1/notifications");
    const nkinds = {};
    for (const n of notes.body?.items ?? notes.body?.notifications ?? []) nkinds[n.kind] = (nkinds[n.kind] ?? 0) + 1;
    const doneNotes = await ctl.dash("GET", "/v1/notifications?view=done");
    rec("WL-09", "Controller's notifications: ID-only, no text", notes.ok && hits([notes.body, doneNotes.body]).length === 0, `${notes.status} kinds=${JSON.stringify(nkinds)} text-hits=${hits([notes.body, doneNotes.body]).length}`);
    const onotes = await owner.dash("GET", "/v1/notifications");
    const okinds = {};
    for (const n of onotes.body?.items ?? onotes.body?.notifications ?? []) okinds[n.kind] = (okinds[n.kind] ?? 0) + 1;
    rec("WL-09", "Owner gets no work_log_review notification", !okinds.work_log_review, `kinds=${JSON.stringify(okinds)}`);
  });
  rec("WL-09", "Worker logs carry IDs and codes only", null, "reading staging's Worker logs needs Cloudflare access, which this run doesn't use");

  // ---------------- WL-06: public room, signed-out visitor, Explore ----------------
  // Last, on purpose: turning person review on below hands T1 to T6 from R to a person, which changes who WL-08's
  // notices go to (the current reviewer only, per work_log.rs's `handle_move`). See the header.
  const lists6 = { choices: [`Checked the database too ${mk("p1")}`] };
  await step("WL-06", "Public room", async () => {
    const vis = await owner.dash("GET", `${W}/visibility`);
    if (vis.body?.public_rooms_enabled !== true) {
      rec("WL-06", "Public room", null, `PUBLIC_ROOMS is off on staging (${vis.status})`);
      return;
    }
    // A log shared while the room goes public: T6, submitted on a commit, attached and shared by the controller.
    const s6 = await submit(T6, hex(20));
    const a6 = await attach(T6, 1, lists6);
    const sh6 = await pmove(ctl, T6, 1, "share", a6.data?.version);
    const r6 = await aread(R, T6, 1);
    rec("WL-06", "A shared log to check against", s6.ok && a6.ok && sh6.ok && sh6.body.state === "shared" && r6.ok && r6.data.state === "shared", `submit=${codeOf(s6)} attach=${codeOf(a6)} share=${sh6.status} ${sh6.body?.state} reviewer read=${codeOf(r6)} ${r6.data?.state}`);
    const before = (await getT(owner, T6)).task.reviewer;
    const rp = await owner.dash("PUT", `${W}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room) });
    const after = (await getT(owner, T6)).task.reviewer;
    const kind = (id) => (id === R.id ? "R" : String(id ?? "none").startsWith("per_") ? "person" : String(id ?? "none").split("_")[0]);
    log("review-policy", rp.status, rp.code ?? "", "T6 reviewer", kind(before), "->", kind(after));
    const vis2 = await owner.dash("GET", `${W}/visibility`);
    const pub = await owner.dash("PUT", `${W}/visibility`, { visibility: "public", view_hash: vis2.body.view_hash });
    published = pub.ok;
    handle = pub.body?.public_handle;
    ids.handle = handle;
    if (!pub.ok || !handle) {
      rec("WL-06", "Publish the room", false, `${pub.status} ${pub.code} handle=${!!handle}`);
      return;
    }
    // The gateway hostname serves no public view (M4-15); the signed-out page is checked in the web below.
    const view = await T.http(`/api/v1/public/workrooms/${handle}`, { method: "GET" });
    const viewText = await view.text();
    const exp = await T.http("/api/v1/public/explore", { method: "GET" });
    const expText = await exp.text();
    const prev = await T.http(`/api/v1/public/explore/${handle}`, { method: "GET" });
    const prevText = await prev.text();
    const anon = await T.http(`/api${wlPath(T6, 1)}`, { method: "GET" });
    const anonText = await anon.text();
    const keyHit = (t) => /work_log|work-log|workLog/.test(t);
    rec("WL-06", "Signed-out public reads carry no log", hits(viewText + expText + prevText).length === 0 && !keyHit(viewText) && !keyHit(expText) && !keyHit(prevText), `public view=${view.status} explore=${exp.status} explore preview=${prev.status} text-hits=${hits(viewText + expText + prevText).length} work_log fields=${keyHit(viewText) || keyHit(expText) || keyHit(prevText)}`);
    rec("WL-06", "Signed-out work-log route refused", anon.status === 401 || anon.status === 403 || anon.status === 404, `${anon.status} text-hits=${hits(anonText).length}`);
    const xo = await pread(outsider, T6, 1);
    const zo = await aread(Z, T6, 1);
    const zp = await Z.call("get_public_workroom", { handle });
    rec("WL-06", "Public room: outsider person and agent still refused the shared log", !xo.ok && !zo.ok && hits([xo, zo, zp]).length === 0, `outsider=${xo.status} ${xo.code} outside agent=${codeOf(zo)} get_public_workroom=${codeOf(zp)} text-hits=${hits([xo, zo, zp]).length}`);
    const g = await aread(G, T6, 1);
    rec("WL-06", "Public room: a guest still doesn't read another task's log", !g.ok, `guest=${codeOf(g)}`);
    await step("WL-06", "Web: signed-out public page", async () => {
      await browse(null, async (page) => {
        const resp = await page.goto(`${APP}/p/${handle}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.waitForTimeout(4000);
        const text = await page.locator("body").innerText();
        rec("WL-06", "Web: signed-out public page shows no log", resp?.status() === 200 && hits(text).length === 0 && !text.includes("Agent work log") && !text.includes("The agent says"), `status=${resp?.status()} text-hits=${hits(text).length} work-log words=${text.includes("Agent work log") || text.includes("The agent says")}`);
      });
    });
    await step("WL-06", "Web: Explore", async () => {
      await browse(outsider, async (page) => {
        await page.goto(`${APP}/workrooms/explore`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.waitForTimeout(4000);
        const text = await page.locator("body").innerText();
        rec("WL-06", "Web: Explore (signed in as the outsider) shows no log", hits(text).length === 0 && !text.includes("Agent work log"), `text-hits=${hits(text).length} work-log words=${text.includes("Agent work log")}`);
      });
    });
    const back = await owner.dash("PUT", `${W}/visibility`, { visibility: "private" });
    published = !back.ok;
    log("room private again", back.status);
  });
} catch (e) {
  log("ERROR", String(e?.message ?? e).slice(0, 300));
  rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
} finally {
  // Clean-up failures (room left public or undeleted, an agent left connected, a person left signed in) make the run
  // exit non-zero too, so nothing is silently left behind on staging.
  let roomFailed = 0;
  try {
    if (published && room) {
      const back = await owner.dash("PUT", `/v1/workspaces/${room}/visibility`, { visibility: "private" });
      log("cleanup private", back.status);
      if (!back.ok) roomFailed += 1;
    }
    if (room) {
      const pv = await owner.policyVersion(room);
      const d = await owner.dash("POST", `/v1/workspaces/${room}/delete`, { policy_version: pv, confirm_name: roomName });
      const after = await owner.dash("GET", `/v1/workspaces/${room}`);
      log("cleanup room delete", d.status, d.body?.status ?? d.code, "then", after.status, after.code);
      ids.cleanupRoom = `${d.status} ${d.body?.status ?? d.code}; then ${after.status} ${after.code}`;
      if (!d.ok || after.status !== 404) roomFailed += 1;
    }
  } catch (e) {
    roomFailed += 1;
    log("cleanup room error", String(e?.message ?? e).slice(0, 200));
  }
  const disc = [];
  let disconnectFailed = 0;
  for (const a of agents) {
    try {
      await a.close();
      const who = connectedBy.get(a) ?? owner;
      let r = await who.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: a.org });
      if (!r.ok) r = await who.dash("POST", `/agents/${a.id}/disconnect`, {});
      disc.push(`${a.id}:${r.status}`);
      if (!r.ok) disconnectFailed += 1;
    } catch (e) {
      disc.push(`${a.id}:err`);
      disconnectFailed += 1;
    }
  }
  log("cleanup disconnect", disc.join(","), disconnectFailed ? `(${disconnectFailed} failed)` : "");
  ids.cleanupAgents = disc;
  // Each sign-out stands alone, so one that throws doesn't leave the rest signed in.
  const outs = [];
  let signOutFailed = 0;
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      outs.push(`${p.id ?? p.label}:${r.status}`);
      if (!r.ok) signOutFailed += 1;
    } catch (e) {
      outs.push(`${p.id ?? p.label}:err`);
      signOutFailed += 1;
      log("cleanup sign-out error", p.id ?? p.label, String(e?.name ?? "error"));
    }
  }
  log("cleanup sign-out", outs.join(","), signOutFailed ? `(${signOutFailed} failed)` : "");
  ids.cleanupSignOut = outs.join(",");
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./results/work-log-980.json", import.meta.url), JSON.stringify({ ids, results }, null, 2));
  const p = results.filter((r) => r.pass === true).length;
  const f = results.filter((r) => r.pass === false).length;
  const n = results.filter((r) => r.pass === "not_run").length;
  log(`\n${p} passed, ${f} failed, ${n} not run`);
  const cleanupFailed = roomFailed + disconnectFailed + signOutFailed;
  if (cleanupFailed > 0) log(`clean-up: ${roomFailed} room, ${disconnectFailed} disconnect, ${signOutFailed} sign-out failed`);
  // A failed or errored check (step() and the harness record errors as failures) or a failed clean-up step (room
  // private/delete, agent disconnect, sign-out) makes the run exit non-zero, so a run can be gated on it.
  if (f > 0 || cleanupFailed > 0) process.exitCode = 1;
}
