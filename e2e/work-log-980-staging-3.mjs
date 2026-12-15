// Staging re-check for issue 980 (Agent work log), third pass: the parts the earlier runs left uncovered. The report is the
// dated 2026-12-15 section of docs/980-staging-check.md. The earlier scripts are work-log-980-staging.mjs (WL-01 to WL-09)
// and work-log-980-w7b-staging.mjs (the settings and the observed part over MCP and Agent Auth).
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node work-log-980-staging-3.mjs
//
// It signs up three test people on staging: C, who makes an organization (CO) and a room in it and is every agent's
// controller; D, whom C invites as an admin of CO; and B, a bystander in an organization of their own, whom C later invites
// as a plain member of CO. C connects A (submitter) and R (reviewer) through hosted MCP, and X through Runner pairing (C
// starts it, this script redeems the code with its own key as Runner would, and C activates it). No Runner process runs.
// It then checks:
//
// - Settings access (WL-07): who may read and set an agent's work-log settings. The controller and an admin of its
//   organization may; a bystander and a plain member of its organization get `agent_not_found`, and their refused writes
//   change nothing; the agent itself has no settings tool.
// - The web's Work log settings section on the agent sheet: the switches show the stored values, a switch in the web
//   writes them, an admin who isn't the controller sees them, and a Runner-paired agent's sheet shows Runner's wording and
//   no switches.
// - A2A (WL-01's observed part): an A2A agent has no way to attach a work log. SubmitTask carrying an `observed` part is
//   refused by name, an AttachWorkLog method doesn't exist, the A2A token can't reach /mcp, and a submission made over A2A
//   reads "none"; the same agent's MCP attach with an observed part on it is refused `not_allowed`.
// - Ruling 115 (PR 1261): a draft with prompt excerpts shows "Prompt excerpts" with Remove on the controller's review page;
//   an item edited in the web keeps the excerpts; Remove in the web drops only that excerpt; a controller edit through the
//   API that sends the current excerpts keeps them, one that writes a new excerpt is refused `not_allowed`, and one that
//   leaves them out keeps none (whole value). A shared log with an excerpt shows it to the reviewer, and in the web as
//   plain text with no Remove.
// - Ruling 116 (PRs 1262 and 1266): the agent sheet of a Runner-paired agent shows "Specialists it offers" with "None.
//   Offering none is the default." and the "on its machine" line, never "this Mac", and after the agent advertises a
//   specialist, that role's catalog label.
//
// Then it deletes the room, disconnects every agent and signs everyone out. Output: IDs, statuses, codes, counts and
// booleans only. Every log text is a random marker that is never printed. Web checks use Playwright with child-env.mjs's
// environment. A test sign-up answering 429 stops the run at once, with its Retry-After, and cleans up.
//
// Exit code: 0 when every check passed; 1 when any check failed or errored, the run stopped, or a clean-up step (deleting
// the room, canceling an unfinished pairing, disconnecting an agent, signing out) failed; 2 for a bad argument.
import { AgentAuthClient, generateKeypair, MemoryStorage, signHostJWT } from "@auth/agent";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: PODSTER_E2E_SIGNUP_SECRET=... node work-log-980-staging-3.mjs");
  console.log("Re-checks issue 980's uncovered parts on staging (settings access, the web settings section, A2A, rulings 115 and 116) with three new test people, then cleans up.");
  console.log("A test sign-up answering 429 stops the run and prints its Retry-After.");
  console.log("Exits 1 when any check fails or errors, the run stops, or a clean-up step (room delete, pairing cancel, agent disconnect, sign-out) fails.");
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`unknown argument ${JSON.stringify(argv[0])}; try --help`);
  process.exit(2);
}
const { Target, Person, McpAgent, AuthAgent, key, linkedA2aToken } = await import("./lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const LIFECYCLE = "https://podster.dev/a2a/lifecycle/v1";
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
function rec(wl, name, pass, detail) {
  results.push({ wl, name, pass, detail });
  log(`${pass ? "PASS" : "FAIL"} ${wl} ${name} :: ${detail}`);
}
async function step(wl, name, fn) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof Stop) throw e;
    rec(wl, name, false, `error: ${String(e?.message ?? e).slice(0, 200)}`);
  }
}
/** Ends the run at once, as a test sign-up answering 429 does: nothing more is sent but the clean-up. */
class Stop extends Error {}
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

const people = [];
let signUps = 0;
/**
 * A new test person from staging's test sign-up. A 429 is never waited out: the day's sign-ups are shared with other runs,
 * so the run stops and says when to try again. The secret goes only in this header, and a failure names only the status.
 */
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
// A pairing started but not yet activated, which clean-up cancels.
let pairing = null;
let stopped = null;
try {
  C = await newPerson("qa980s3-controller");
  await C.useNewOrg(`qa980s3 ${stamp}`);
  const CO = C.org;
  const D = await newPerson("qa980s3-admin");
  const B = await newPerson("qa980s3-bystander");
  {
    const { token } = await C.must("POST", `/orgs/${CO}/invitations`, { role: "admin" });
    await D.must("POST", "/org-invitations/accept", { token });
    D.actingOrg = CO;
  }
  Object.assign(ids, { controller: C.id, admin: D.id, bystander: B.id, org: CO, bystanderOrg: B.org });
  roomName = `qa980s3 ${stamp}`;
  room = await C.createRoom(roomName);
  ids.room = room;
  log("room", room);
  const W = `/v1/workspaces/${room}`;

  // --- Agents ---
  const A = await McpAgent.connect(T, C, "qa980s3 submitter");
  agents.push(A);
  const R = await McpAgent.connect(T, C, "qa980s3 reviewer");
  agents.push(R);
  // X: Runner pairing, as Runner does it (work-log-980-w7b-staging.mjs): the person starts it, the machine redeems the code
  // with its own key, registers its one agent on the paired host, and the person activates that key.
  const X = new AuthAgent();
  {
    const started = await C.dash("POST", "/pairing", { name: "qa980s3 runner" }, { org: CO });
    if (!started.ok) throw new Error(`pairing start: ${started.status} ${started.code}`);
    const agentId = started.body.agent_id;
    pairing = agentId;
    const hostKey = await generateKeypair();
    const redeemJwt = await signHostJWT({ hostKeypair: hostKey, audience: BASE, issuer: agentId });
    const redeemed = await T.http(`/pairing/${agentId}/redeem`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${redeemJwt}` }, body: JSON.stringify({ code: started.body.code }) });
    if (!redeemed.ok) throw new Error(`pairing redeem: ${redeemed.status}`);
    const storage = new MemoryStorage();
    await storage.setHostIdentity({ keypair: hostKey, createdAt: Date.now() });
    const client = new AgentAuthClient({ storage, urls: [BASE], fetch: (input, init) => fetch(input, init), hostName: "runner", approvalTimeoutMs: 1 });
    await client.init();
    // Only capabilities in Runner's own list (the paired host's defaults): anything else would ask for an approval.
    const connected = await client.connectAgent({ provider: BASE, capabilities: ["get_identity", "set_specialists"], mode: "delegated", preferredMethod: "device_authorization", name: "qa980s3 runner" });
    const session = await C.dash("GET", `/pairing/${agentId}`, undefined, { org: CO });
    const activated = await C.dash("POST", `/pairing/${agentId}/activate`, { key_thumbprint: session.body?.key_thumbprint ?? hostKey.publicKey.kid }, { org: CO });
    if (!activated.ok) throw new Error(`pairing activate: ${activated.status} ${activated.code}`);
    const stored = await storage.getAgentConnection(connected.agentId);
    Object.assign(X, { target: T, label: "qa980s3 runner", keypair: stored.agentKeypair, pluginId: connected.agentId, id: agentId });
    client.destroy();
    agents.push(X);
    pairing = null;
    await X.identify();
    if (X.id !== agentId) throw new Error("the paired agent isn't the pairing's agent");
  }
  Object.assign(ids, { A: A.id, R: R.id, X: X.id });
  log("agents", JSON.stringify({ A: A.id, R: R.id, X: X.id }));
  await C.addAgent(room, A, "member");
  await C.addAgent(room, R, "member");

  // --- Helpers ---
  const getT = async (t) => (await C.must("GET", `${W}/tasks/${t}`));
  const version = async (t) => (await getT(t)).task.version;
  const subStates = (b) => (b?.submissions ?? b?.task?.submissions ?? []).map((s) => s.work_log?.state ?? "?");
  const mkTask = async (title, code) => (await C.must("POST", `${W}/tasks`, { title, instructions: "Work-log staging re-check.", assignee: A.id, reviewer: R.id, deliverable_types: [code ? "pull_request" : "note"] })).id;
  const start = async (t) => {
    const acc = await A.call("accept_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t) });
    if (!acc.ok) throw new Error(`accept ${codeOf(acc)}`);
  };
  const submit = async (t, commit) => {
    const s = await A.call("submit_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t), ...(commit ? { commit_sha: commit } : {}), note: "Done." });
    if (!s.ok) throw new Error(`submit ${codeOf(s)}`);
  };
  const attach = (t, body) => A.call("attach_work_log", { idempotency_key: key(), workspace_id: room, task_id: t, submission_no: "1", ...body });
  const wlPath = (t) => `${W}/tasks/${t}/submissions/1/work-log`;
  const cread = (t) => C.dash("GET", wlPath(t));
  const listsOf = (rep) => ({ instructions: rep?.instructions ?? [], choices: rep?.choices ?? [], checked: rep?.checked ?? [], unverified: rep?.unverified ?? [] });
  const settingsPath = (agent) => `/agents/${agent.id}/work-log-settings`;
  const getSettings = (who, agent, org) => who.dash("GET", settingsPath(agent), undefined, { org });
  const putSettings = (who, agent, share, excerpts, org) => who.dash("PUT", settingsPath(agent), { share_without_review: share, prompt_excerpts: excerpts }, { org });
  const observedFor = (commit) => ({
    run_started_at: Date.now() - 120_000, run_ended_at: Date.now() - 2_000, provider: "anthropic", model: "claude-haiku-5-5",
    tools: [{ name: "read", count: 2 }], refused: [], hosts_reached: [], hosts_refused: [], hosts_not_listed: 0, files_changed: ["src/app.ts"], branch: "podster/s3", commit_sha: commit,
  });

  // --- The browser ---
  let chromium, childEnv;
  try {
    ({ chromium } = await import("playwright"));
    ({ childEnv } = await import("./child-env.mjs"));
  } catch (e) {
    log("playwright unavailable", String(e?.message ?? e).slice(0, 80));
  }
  const browse = async (who, fn) => {
    if (!chromium) throw new Error("playwright unavailable");
    const browser = await chromium.launch({ env: childEnv() });
    try {
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const appHost = new URL(APP).hostname;
      const cookies = who.cookie.split("; ").map((pair) => {
        const at = pair.indexOf("=");
        return { name: pair.slice(0, at), value: pair.slice(at + 1), domain: appHost, path: "/", secure: true, httpOnly: true, sameSite: "Lax" };
      });
      await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: appHost, path: "/", secure: true, sameSite: "Lax" }]);
      return await fn(await context.newPage());
    } finally {
      await browser.close();
    }
  };
  const shots = new URL("./results/shots/", import.meta.url);
  mkdirSync(shots, { recursive: true });
  const shot = (page, name) => page.screenshot({ path: new URL(`./s3-${name}-${Date.now()}.png`, shots).pathname, fullPage: true });
  /** Opens an agent's Sheet on the Agents page and waits for the named section. */
  const openSheet = async (page, agent, heading) => {
    await page.goto(`${APP}/agents?agent=${agent.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.getByRole("heading", { name: heading, exact: true }).first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2000);
  };
  const workLogRegion = (page) => page.getByRole("region", { name: "Work log", exact: true });
  const switchState = async (page, label) => {
    const s = workLogRegion(page).getByRole("switch", { name: label, exact: true });
    return (await s.count()) === 0 ? "absent" : await s.first().getAttribute("aria-checked");
  };

  // ---------------- Settings access (WL-07) ----------------
  await step("WL-07", "Settings access", async () => {
    const ctlRead = await getSettings(C, A, CO);
    const admRead = await getSettings(D, A, CO);
    const admSet = await putSettings(D, A, true, false, CO);
    const admBack = await putSettings(D, A, false, false, CO);
    rec("WL-07", "The controller and an admin of its organization who isn't the controller read and set the settings",
      ctlRead.ok && ctlRead.body.share_without_review === false && ctlRead.body.prompt_excerpts === false && admRead.ok && admSet.ok && admSet.body.share_without_review === true && admSet.body.set_by === D.id && admBack.ok && admBack.body.share_without_review === false,
      `controller read=${ctlRead.status}; admin read=${admRead.status} set on=${admSet.status} share=${admSet.body?.share_without_review} set_by=admin:${admSet.body?.set_by === D.id}; set off=${admBack.status}`);
    const byRead = await getSettings(B, A, B.org);
    const bySet = await putSettings(B, A, true, true, B.org);
    const byInCO = await getSettings(B, A, CO);
    rec("WL-07", "A bystander outside its organization gets agent_not_found, and acting as that organization is refused too",
      byRead.status === 404 && byRead.code === "agent_not_found" && bySet.status === 404 && bySet.code === "agent_not_found" && !byInCO.ok && hits([byRead.body, bySet.body]).length === 0,
      `read=${byRead.status} ${byRead.code}; set=${bySet.status} ${bySet.code}; naming CO without being in it=${byInCO.status} ${byInCO.code}`);
    const { token } = await C.must("POST", `/orgs/${CO}/invitations`, { role: "member" });
    await B.must("POST", "/org-invitations/accept", { token });
    const mRead = await getSettings(B, A, CO);
    const mSet = await putSettings(B, A, true, true, CO);
    rec("WL-07", "A plain member of its organization who isn't the controller gets agent_not_found",
      mRead.status === 404 && mRead.code === "agent_not_found" && mSet.status === 404 && mSet.code === "agent_not_found",
      `read=${mRead.status} ${mRead.code}; set=${mSet.status} ${mSet.code}`);
    const after = await getSettings(C, A, CO);
    rec("WL-07", "The refused writes changed nothing: both off, last set by the admin",
      after.ok && after.body.share_without_review === false && after.body.prompt_excerpts === false && after.body.set_by === D.id,
      `read=${after.status} share=${after.body?.share_without_review} excerpts=${after.body?.prompt_excerpts} set_by=admin:${after.body?.set_by === D.id}`);
    const tools = await A.tools();
    rec("WL-07", "The agent itself has no settings tool", !tools.some((t) => /settings/.test(t)) && tools.includes("attach_work_log"), `work-log tools: ${tools.filter((t) => /work_log/.test(t)).sort().join(",")}; settings tools: ${tools.filter((t) => /settings/.test(t)).length}`);
  });

  // ---------------- The web's Work log settings section ----------------
  await step("WEB", "Work log settings section", async () => {
    await browse(C, async (page) => {
      await openSheet(page, A, "Work log");
      const before = { share: await switchState(page, "Share without review"), excerpts: await switchState(page, "Prompt excerpts") };
      const text = await workLogRegion(page).innerText();
      await workLogRegion(page).getByRole("switch", { name: "Share without review", exact: true }).click();
      await page.getByText("Share without review on, except for logs with prompt excerpts.").first().waitFor({ timeout: 30_000 });
      const on = await getSettings(C, A, CO);
      const shownOn = await switchState(page, "Share without review");
      await shot(page, "settings-on");
      await workLogRegion(page).getByRole("switch", { name: "Share without review", exact: true }).click();
      await page.getByText("Share without review off. Logs wait for you.").first().waitFor({ timeout: 30_000 });
      const off = await getSettings(C, A, CO);
      rec("WEB", "Controller's sheet: the Work log section shows the stored values, and its switch writes them",
        before.share === "false" && before.excerpts === "false" && text.includes("Only you, as the person who linked it, and admins of its organization change these.") && on.body?.share_without_review === true && shownOn === "true" && off.body?.share_without_review === false && off.body?.set_by === C.id,
        `switches before: share=${before.share} excerpts=${before.excerpts}; who-line=${text.includes("Only you, as the person who linked it")}; after click: api share=${on.body?.share_without_review} shown=${shownOn}; after second click: api share=${off.body?.share_without_review} set_by=controller:${off.body?.set_by === C.id}`);
    });
    await putSettings(C, A, false, true, CO);
    await browse(D, async (page) => {
      await openSheet(page, A, "Work log");
      const share = await switchState(page, "Share without review");
      const excerpts = await switchState(page, "Prompt excerpts");
      rec("WEB", "An admin who isn't the controller sees the same section with the stored values", share === "false" && excerpts === "true", `share=${share} excerpts=${excerpts}`);
    });
  });

  // ---------------- Ruling 116: Specialists it offers, and the paired agent's Work log section ----------------
  await step("R116", "Specialists it offers", async () => {
    const g = await C.dash("GET", `/agents/${X.id}`, undefined, { org: CO });
    await browse(C, async (page) => {
      await openSheet(page, X, "Specialists it offers");
      const sheet = await page.locator("body").innerText();
      const section = await page.locator('section[aria-labelledby="agent-specialists"]').innerText();
      const wl = await workLogRegion(page).innerText();
      const switches = await workLogRegion(page).getByRole("switch").count();
      await shot(page, "specialists-none");
      rec("R116", "Runner-paired agent: \"Specialists it offers\" shows the none line and the \"on its machine\" line, never \"this Mac\"",
        g.ok && g.body.paired === true && Array.isArray(g.body.specialists) && g.body.specialists.length === 0 && section.includes("None. Offering none is the default.") && section.includes("Change it on its machine with") && section.includes("npx podster config specialists") && !sheet.includes("this Mac"),
        `getAgent=${g.status} paired=${g.body?.paired} specialists=${Array.isArray(g.body?.specialists) ? g.body.specialists.length : "none"}; none line=${section.includes("None. Offering none is the default.")} its-machine line=${section.includes("Change it on its machine with")} "this Mac" anywhere=${sheet.includes("this Mac")}`);
      rec("WEB", "Runner-paired agent: the Work log section has Runner's wording and no switches",
        switches === 0 && wl.includes("Runner drafts a short work log") && wl.includes("Podster never sees a draft."),
        `switches=${switches} runner wording=${wl.includes("Runner drafts a short work log")} never-sees line=${wl.includes("Podster never sees a draft.")}`);
    });
    const set = await X.call("set_specialists", { specialists: ["backend_engineer"] });
    await browse(C, async (page) => {
      await openSheet(page, X, "Specialists it offers");
      const section = await page.locator('section[aria-labelledby="agent-specialists"]').innerText();
      await shot(page, "specialists-one");
      rec("R116", "After it advertises one, the sheet shows that role's catalog label as Offered, and no none line",
        set.ok && section.includes("Backend engineer") && section.includes("Offered") && !section.includes("None. Offering none is the default.") && section.includes("Change it on its machine with"),
        `set_specialists=${codeOf(set)}; label=${section.includes("Backend engineer")} offered=${section.includes("Offered")} none line=${section.includes("None. Offering none is the default.")} its-machine line=${section.includes("Change it on its machine with")}`);
    });
  });

  // ---------------- A2A: no way to attach a work log, nor an observed part ----------------
  await step("WL-01", "A2A", async () => {
    const TA = await mkTask("Add the status endpoint", true);
    ids.TA = TA;
    const CA = hex(20);
    ids.CA = CA;
    await start(TA);
    const token = await linkedA2aToken(T, C, A);
    const a2aId = `${room}:${TA}`;
    const lifecycle = async (method, params) => {
      const res = await T.http("/a2a", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "A2A-Version": "1.0", "A2A-Extensions": LIFECYCLE }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { requestId: randomUUID(), ...params } }) });
      const body = await res.json().catch(() => null);
      // The SDK's error carries a reason code in `data` and the words in `message`: both are read, neither printed.
      return { status: res.status, body, errorCode: body?.error?.code ?? null, reason: `${body?.error?.data?.[0]?.reason ?? ""} ${body?.error?.message ?? ""}` };
    };
    const withObserved = await lifecycle("podster.lifecycle.v1.SubmitTask", { id: a2aId, version: await version(TA), commitSha: CA, note: "Done.", observed: observedFor(CA) });
    const withLog = await lifecycle("podster.lifecycle.v1.SubmitTask", { id: a2aId, version: await version(TA), commitSha: CA, note: "Done.", workLog: { instructions: [`Follow the route naming ${mk("a2ai")}`] } });
    const stillAccepted = (await getT(TA)).task.status;
    rec("WL-01", "A2A: SubmitTask carrying an observed part or a work log is refused by name, and nothing is submitted",
      withObserved.errorCode !== null && /takes no observed/.test(withObserved.reason) && withLog.errorCode !== null && /takes no workLog/.test(withLog.reason) && stillAccepted === "accepted",
      `observed: error=${withObserved.errorCode} names it=${/takes no observed/.test(withObserved.reason)}; workLog: error=${withLog.errorCode} names it=${/takes no workLog/.test(withLog.reason)}; task=${stillAccepted}`);
    const attachMethod = await lifecycle("podster.lifecycle.v1.AttachWorkLog", { id: a2aId, submissionNo: "1", observed: observedFor(CA) });
    const atMcp = await T.http("/mcp", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    rec("WL-01", "A2A: there's no AttachWorkLog method, and the A2A token can't reach /mcp's attach_work_log",
      attachMethod.errorCode === -32601 && atMcp.status === 401, `AttachWorkLog error=${attachMethod.errorCode}; token at /mcp=${atMcp.status}`);
    const submitted = await lifecycle("podster.lifecycle.v1.SubmitTask", { id: a2aId, version: await version(TA), commitSha: CA, note: "Done." });
    const read = await getT(TA);
    const wl = await cread(TA);
    rec("WL-01", "A2A: a submission made over A2A has no work log (none, work_log_not_found)",
      submitted.body?.result !== undefined && read.task.status === "submitted" && subStates(read).join() === "none" && wl.status === 404 && wl.code === "work_log_not_found",
      `SubmitTask=${submitted.body?.result !== undefined ? "ok" : submitted.errorCode} task=${read.task.status} work_log=${subStates(read).join()} controller read=${wl.status} ${wl.code}`);
    const mcpObserved = await attach(TA, { instructions: [`Follow the route naming ${mk("a2am")}`], observed: observedFor(CA) });
    const after = await cread(TA);
    rec("WL-01", "A2A submission: the same agent's MCP attach with an observed part is refused not_allowed, and nothing is kept",
      bare(codeOf(mcpObserved)) === "not_allowed" && after.status === 404 && after.code === "work_log_not_found" && hits([mcpObserved, after.body]).length === 0,
      `MCP attach with observed=${codeOf(mcpObserved)}; then controller read=${after.status} ${after.code}`);
  });

  // ---------------- Ruling 115: prompt excerpts survive item edits; an edit is the whole log ----------------
  await step("R115", "Prompt excerpts and edits", async () => {
    const TE = await mkTask("Write the migration notes", false);
    ids.TE = TE;
    await start(TE);
    await putSettings(C, A, false, true, CO);
    await submit(TE);
    const lists = { instructions: [`Follow the route naming ${mk("ei")}`], choices: [`Kept the handler small ${mk("ec1")}`, `Used the existing router ${mk("ec2")}`], checked: [`Ran the unit tests ${mk("ek")}`] };
    const a = await attach(TE, { ...lists, excerpts: [`Keep it to one page ${mk("x1")}`, `Use plain words ${mk("x2")}`] });
    const c0 = await cread(TE);
    rec("R115", "A log with two excerpts is held as a draft the controller reads with both",
      a.ok && a.data.state === "draft" && c0.ok && hits(c0.body.excerpts).join() === "x1,x2", `attach=${codeOf(a)} state=${a.data?.state}; controller read=${c0.status} excerpts=${hits(c0.body?.excerpts).join("+") || "none"}`);
    await browse(C, async (page) => {
      await page.goto(`${APP}/w/${room}/tasks/${TE}/work-log`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.getByText("Share with the submission").first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      const part = page.getByRole("region", { name: "Prompt excerpts", exact: true });
      const partText = (await part.count()) ? await part.first().innerText() : "";
      const removes = await page.getByRole("button", { name: "Remove this excerpt", exact: true }).count();
      await shot(page, "excerpts-draft");
      rec("R115", "Web: the draft review shows \"Prompt excerpts\" with both excerpts and a Remove for each",
        partText.includes("Prompt excerpts") && hits(partText).join() === "x1,x2" && removes === 2, `part=${partText.includes("Prompt excerpts")} excerpts shown=${hits(partText).join("+") || "none"} remove buttons=${removes}`);
      // An item edited in the web: before ruling 115's fix this save dropped the draft's excerpts.
      await page.getByRole("button", { name: "Edit", exact: true }).first().click();
      await page.locator("textarea").first().fill(`Followed the route naming, edited ${mk("we")}`);
      await page.getByRole("button", { name: "Save", exact: true }).first().click();
      await page.getByText("Saved. Only you and the agent see the draft.").first().waitFor({ timeout: 30_000 });
      const c1 = await cread(TE);
      rec("R115", "Web: an item edited in the web keeps both excerpts",
        c1.ok && hits(c1.body.excerpts).join() === "x1,x2" && hits(c1.body.reported).includes("we") && !hits(c1.body.reported).includes("ei") && c1.body.version > c0.body.version,
        `read=${c1.status} v${c0.body?.version}->v${c1.body?.version} excerpts=${hits(c1.body?.excerpts).join("+") || "none"} edited item=${hits(c1.body?.reported).includes("we")}`);
      await page.getByRole("button", { name: "Remove this excerpt", exact: true }).first().click();
      await page.getByText("Excerpt removed from the draft.").first().waitFor({ timeout: 30_000 });
      const c2 = await cread(TE);
      rec("R115", "Web: Remove drops only that excerpt and keeps the items",
        c2.ok && hits(c2.body.excerpts).join() === "x2" && hits(c2.body.reported).includes("we") && hits(c2.body.reported).includes("ec1"),
        `read=${c2.status} excerpts=${hits(c2.body?.excerpts).join("+") || "none"} edited item kept=${hits(c2.body?.reported).includes("we")}`);
    });
    const c2 = await cread(TE);
    const kept = { ...listsOf(c2.body.reported), checked: [`Ran the unit tests again ${mk("ak")}`] };
    const withCurrent = await C.dash("PUT", wlPath(TE), { version: c2.body.version, ...kept, excerpts: c2.body.excerpts });
    const c3 = await cread(TE);
    rec("R115", "API: an edit that sends the current excerpts keeps them",
      withCurrent.ok && c3.ok && hits(c3.body.excerpts).join() === "x2" && hits(c3.body.reported).includes("ak"), `edit=${withCurrent.status} read excerpts=${hits(c3.body?.excerpts).join("+") || "none"} item changed=${hits(c3.body?.reported).includes("ak")}`);
    const written = await C.dash("PUT", wlPath(TE), { version: c3.body.version, ...listsOf(c3.body.reported), excerpts: [...c3.body.excerpts, `Added by the controller ${mk("x9")}`] });
    const c4 = await cread(TE);
    rec("R115", "API: an edit that writes a new excerpt is refused not_allowed and changes nothing",
      written.status === 403 && written.code === "not_allowed" && c4.body?.version === c3.body.version && hits(c4.body?.excerpts).join() === "x2", `edit=${written.status} ${written.code}; version unchanged=${c4.body?.version === c3.body.version} excerpts=${hits(c4.body?.excerpts).join("+") || "none"}`);
    const omitted = await C.dash("PUT", wlPath(TE), { version: c4.body.version, ...listsOf(c4.body.reported) });
    const c5 = await cread(TE);
    rec("R115", "API: an edit that leaves the excerpts out keeps none (whole value)",
      omitted.ok && c5.ok && c5.body.excerpts === null && hits(c5.body.reported).includes("ak"), `edit=${omitted.status} excerpts=${c5.body?.excerpts === null ? "null" : JSON.stringify(c5.body?.excerpts).length + "ch"} items kept=${hits(c5.body?.reported).includes("ak")}`);
  });
  await step("R115", "A shared log with an excerpt", async () => {
    const TS = await mkTask("Write the rollback notes", false);
    ids.TS = TS;
    await start(TS);
    await submit(TS);
    const a = await attach(TS, { instructions: [`Follow the route naming ${mk("si")}`], excerpts: [`Ask before deleting ${mk("x3")}`] });
    const d = await cread(TS);
    const sh = await C.dash("POST", `${wlPath(TS)}/share`, { version: d.body?.version });
    const r = await R.call("get_work_log", { workspace_id: room, task_id: TS, submission_no: "1" });
    rec("R115", "Shared by the controller, the reviewer reads the excerpt",
      a.ok && a.data.state === "draft" && sh.ok && sh.body.state === "shared" && r.ok && r.data.state === "shared" && hits(r.data.excerpts).join() === "x3", `attach=${a.data?.state} share=${sh.status} ${sh.body?.state}; reviewer=${codeOf(r)} ${r.data?.state} excerpt=${hits(r.data?.excerpts).join("+") || "none"}`);
    await browse(C, async (page) => {
      await page.goto(`${APP}/w/${room}/tasks?task=${TS}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.getByRole("region", { name: /^Submissions/ }).first().waitFor({ timeout: 30_000 });
      await page.getByText("Prompt excerpts").filter({ visible: true }).first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      const text = await page.locator("body").innerText();
      const removes = await page.getByRole("button", { name: "Remove this excerpt", exact: true }).count();
      await shot(page, "excerpts-shared");
      rec("R115", "Web: the shared log shows \"Prompt excerpts\" as plain text, with no Remove",
        text.includes("Prompt excerpts") && hits(text).includes("x3") && removes === 0, `part=${text.includes("Prompt excerpts")} excerpt shown=${hits(text).includes("x3")} remove buttons=${removes}`);
    });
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
  if (pairing) {
    try {
      const r = await C.dash("POST", `/pairing/${pairing}/cancel`, {}, { org: C.org });
      log("cleanup pairing cancel", pairing, r.status);
      if (!r.ok) disconnectFailed += 1;
    } catch {
      log("cleanup pairing cancel error", pairing);
      disconnectFailed += 1;
    }
  }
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
  writeFileSync(new URL("./results/work-log-980-staging-3.json", import.meta.url), JSON.stringify({ ids, results, signUps, stopped }, null, 2));
  const p = results.filter((r) => r.pass === true).length;
  const f = results.filter((r) => r.pass === false).length;
  log(`\n${p} passed, ${f} failed; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}`);
  const cleanupFailed = roomFailed + disconnectFailed + signOutFailed;
  if (cleanupFailed > 0) log(`clean-up: ${roomFailed} room, ${disconnectFailed} disconnect, ${signOutFailed} sign-out failed`);
  if (f > 0 || cleanupFailed > 0 || stopped) process.exitCode = 1;
}
