// Staging re-check for issue 980 (Agent work log), W7b: the agent's work-log settings (WL-07's second half) and the
// Runner-observed part's refusal (WL-01's staging half under ruling 107). The report is docs/work-log-980-staging-report.md.
// The first run's script, WL-01 to WL-09, is work-log-980-staging.mjs beside this one.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat ~/.podster/e2e-signup-secret.staging)" node work-log-980-w7b-staging.mjs
//
// It signs up one test person on staging, who makes an organization and a room in it and connects four agents there:
// A and R through hosted MCP, F as a plain Agent Auth client (not a Runner pairing), and X through Runner pairing (the
// person starts it, this script redeems the code with its own key as Runner would, registers on the paired host and the
// person activates it). The person is every agent's controller and an admin of their organization. It then:
//
// - WL-07: with excerpts off, A's attach carrying excerpts is refused; with excerpts on, a log with excerpts is held as a
//   draft the reviewer can't read; with share without review on, a log with none is shared at attach and the reviewer
//   reads it; with both on, a log with excerpts is still a draft; X (Runner-paired) is refused each setting turned on; a
//   disconnect clears A's settings, which read both off after it and after a reconnect.
// - WL-01 (observed): A's attach through MCP with an observed part is refused, also with a `runner_pairing` argument
//   naming X's plugin agent; F's attach through Agent Auth with one is refused, as its call's pairing claim names a plugin
//   agent the agent's Principal never paired; F's and A's logs without one are accepted as `mcp`. As a control, X's own
//   attach with an observed part on a submission's commit is accepted as `runner`, after a wrong commit and a run end past
//   the 5-minute allowance are each refused `invalid_argument`.
//
// Then it deletes the room, disconnects every agent and signs the person out. Output: IDs, statuses, codes, counts and
// booleans only. Every log text is a random marker that is never printed. Nothing is deployed and no GitHub write is made.
//
// Exit code: 0 when every check passed; 1 when any check failed or errored, or a clean-up step (deleting the room,
// canceling an unfinished pairing, disconnecting an agent, signing out) failed; 2 for a bad argument.
import { AgentAuthClient, generateKeypair, MemoryStorage, signHostJWT } from "@auth/agent";
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: PODSTER_E2E_SIGNUP_SECRET=... node work-log-980-w7b-staging.mjs");
  console.log("Re-checks issue 980's work-log settings (WL-07) and the Runner-observed part's refusal (WL-01) on staging with one new test person, then cleans up.");
  console.log("Exits 1 when any check fails or errors, or a clean-up step (room delete, pairing cancel, agent disconnect, sign-out) fails.");
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`unknown argument ${JSON.stringify(argv[0])}; try --help`);
  process.exit(2);
}
const { Target, Person, McpAgent, AuthAgent, key } = await import("./lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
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
const hits = (value) => {
  const text = JSON.stringify(value ?? "");
  return Object.entries(M).filter(([, v]) => text.includes(v)).map(([k]) => k);
};

let owner;
let room;
let roomName;
const agents = [];
let A;
// A pairing started but not yet activated, which clean-up cancels.
let pairing = null;
try {
  const cookie = await Person.testSessionCookie(T, "qa980w7b-owner", secret);
  owner = await Person.fromCookie(T, "qa980w7b-owner", cookie);
  await owner.useNewOrg(`qa980w7b ${stamp}`);
  const O = owner.org;
  ids.org = O;
  roomName = `qa980w7b ${stamp}`;
  room = await owner.createRoom(roomName);
  ids.room = room;
  log("room", room);
  const W = `/v1/workspaces/${room}`;

  // --- Agents ---
  A = await McpAgent.connect(T, owner, "qa980w7b submitter");
  agents.push(A);
  const R = await McpAgent.connect(T, owner, "qa980w7b reviewer");
  agents.push(R);

  // F: a plain Agent Auth client, claimed by the person. Not a Runner pairing.
  const F = new AuthAgent();
  Object.assign(F, { target: T, label: "qa980w7b agent-auth", host: await generateKeypair(), keypair: await generateKeypair() });
  {
    const hostAuth = async () => ({ authorization: `Bearer ${await signHostJWT({ hostKeypair: F.host, audience: BASE, agentPublicKey: F.keypair.publicKey, hostName: "podster-e2e" })}` });
    const res = await T.post("/api/auth/agent/register", { name: F.label, mode: "delegated", capabilities: ["get_identity", "get_task", "accept_task", "submit_task", "attach_work_log", "get_work_log"], preferred_method: "device_authorization" }, hostAuth);
    const registered = await res.json();
    if (!res.ok || !registered.approval?.user_code) throw new Error(`registering F: HTTP ${res.status} ${registered?.error?.code ?? registered?.code ?? ""}`);
    Object.assign(F, { pluginId: registered.agent_id, userCode: registered.approval.user_code });
    await F.claim(owner, { org: O });
    await F.identify();
  }
  agents.push(F);

  // X: Runner pairing, as Runner does it: the person starts it, the machine redeems the code with its own key, registers
  // its one agent on the paired host, and the person activates that key.
  const X = new AuthAgent();
  {
    const started = await owner.dash("POST", "/pairing", { name: "qa980w7b runner" }, { org: O });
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
    const connected = await client.connectAgent({ provider: BASE, capabilities: ["get_identity", "get_task", "accept_task", "submit_task", "attach_work_log"], mode: "delegated", preferredMethod: "device_authorization", name: "qa980w7b runner" });
    const session = await owner.dash("GET", `/pairing/${agentId}`, undefined, { org: O });
    const activated = await owner.dash("POST", `/pairing/${agentId}/activate`, { key_thumbprint: session.body?.key_thumbprint ?? hostKey.publicKey.kid }, { org: O });
    if (!activated.ok) throw new Error(`pairing activate: ${activated.status} ${activated.code}`);
    const stored = await storage.getAgentConnection(connected.agentId);
    Object.assign(X, { target: T, label: "qa980w7b runner", keypair: stored.agentKeypair, pluginId: connected.agentId, id: agentId });
    client.destroy();
    agents.push(X);
    pairing = null;
    await X.identify();
    if (X.id !== agentId) throw new Error("the paired agent isn't the pairing's agent");
  }
  Object.assign(ids, { A: A.id, R: R.id, F: F.id, X: X.id });
  log("agents", JSON.stringify({ A: A.id, R: R.id, F: F.id, X: X.id }));
  for (const [agent, role] of [[A, "member"], [R, "member"], [F, "member"], [X, "member"]]) await owner.addAgent(room, agent, role);

  // --- Helpers ---
  const mkTask = async (title, assignee, code) => (await owner.must("POST", `${W}/tasks`, { title, instructions: "Work-log staging re-check.", assignee: assignee.id, reviewer: R.id, deliverable_types: [code ? "pull_request" : "note"] })).id;
  const version = async (t) => (await owner.must("GET", `${W}/tasks/${t}`)).task.version;
  const start = async (agent, t) => {
    const acc = await agent.call("accept_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t) });
    if (!acc.ok) throw new Error(`accept ${codeOf(acc)}`);
  };
  const submit = async (agent, t, commit) => {
    const s = await agent.call("submit_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t), ...(commit ? { commit_sha: commit } : {}), note: "Done." });
    if (!s.ok) throw new Error(`submit ${codeOf(s)}`);
  };
  const attach = (agent, t, body) => agent.call("attach_work_log", { idempotency_key: key(), workspace_id: room, task_id: t, submission_no: "1", ...body });
  const aread = (agent, t) => agent.call("get_work_log", { workspace_id: room, task_id: t, submission_no: "1" });
  const pread = (t) => owner.dash("GET", `${W}/tasks/${t}/submissions/1/work-log`);
  const settingsPath = (agent) => `/agents/${agent.id}/work-log-settings`;
  const getSettings = (agent) => owner.dash("GET", settingsPath(agent), undefined, { org: O });
  const putSettings = (agent, share, excerpts) => owner.dash("PUT", settingsPath(agent), { share_without_review: share, prompt_excerpts: excerpts }, { org: O });
  const lists = (tag) => ({ instructions: [`Follow the route naming ${mk(`${tag}i`)}`], checked: [`Ran the unit tests ${mk(`${tag}k`)}`] });
  const excerpts = (tag) => [`Keep it to one page ${mk(`${tag}x`)}`];
  const observedFor = (commit, { startedAt = Date.now() - 120_000, endedAt = Date.now() - 2_000 } = {}) => ({
    run_started_at: startedAt, run_ended_at: endedAt, provider: "anthropic", model: "claude-haiku-5-5",
    tools: [{ name: "read", count: 2 }], refused: [{ tool: "shell", code: "shell_not_allowed", count: 1 }],
    hosts_reached: [], hosts_refused: [], hosts_not_listed: 0, files_changed: ["src/app.ts"], branch: commit ? "podster/w7b" : null, commit_sha: commit,
  });

  const T1 = await mkTask("Write the release notes", A, false);
  const T2 = await mkTask("Tidy the README", A, false);
  const T3 = await mkTask("Write the changelog", A, false);
  const T4 = await mkTask("Write the upgrade guide", A, false);
  const T5 = await mkTask("Add the greeting endpoint", A, true);
  const T6 = await mkTask("Fix the footer link", F, true);
  const T7 = await mkTask("Add the health check", X, true);
  Object.assign(ids, { T1, T2, T3, T4, T5, T6, T7 });
  const C5 = hex(20);
  const C6 = hex(20);
  const C7 = hex(20);
  Object.assign(ids, { C5, C6, C7 });
  for (const [agent, t] of [[A, T1], [A, T2], [A, T3], [A, T4], [A, T5], [F, T6], [X, T7]]) await start(agent, t);

  // ---------------- WL-07: settings ----------------
  await step("WL-07", "Defaults", async () => {
    const g = await getSettings(A);
    rec("WL-07", "A's settings read both off by default, not Runner-paired", g.ok && g.body.share_without_review === false && g.body.prompt_excerpts === false && g.body.runner_paired === false && g.body.set_by === null, `${g.status} share=${g.body?.share_without_review} excerpts=${g.body?.prompt_excerpts} runner_paired=${g.body?.runner_paired} set_by_null=${g.body?.set_by === null}`);
  });
  await step("WL-07", "Excerpts off", async () => {
    await submit(A, T1);
    const a = await attach(A, T1, { ...lists("t1"), excerpts: excerpts("t1") });
    const after = await aread(A, T1);
    rec("WL-07", "Excerpts off: an attach carrying excerpts is refused and keeps nothing", bare(codeOf(a)) === "not_allowed" && bare(codeOf(after)) === "work_log_not_found" && hits([a, after]).length === 0, `attach=${codeOf(a)} then agent read=${codeOf(after)} text-hits=${hits([a, after]).length}`);
  });
  await step("WL-07", "Excerpts on", async () => {
    const p = await putSettings(A, false, true);
    await submit(A, T2);
    const a = await attach(A, T2, { ...lists("t2"), excerpts: excerpts("t2") });
    const c = await pread(T2);
    const r = await aread(R, T2);
    const excerptKept = hits(c.body?.excerpts ?? null).includes("t2x");
    rec("WL-07", "Excerpts on: the log with excerpts is held as a draft for the controller's review", p.ok && p.body.prompt_excerpts === true && a.ok && a.data.state === "draft" && a.data.source === "mcp" && c.ok && c.body.state === "draft" && excerptKept && bare(codeOf(r)) === "work_log_not_found" && hits([a.data, r]).length === 0,
      `put=${p.status} excerpts=${p.body?.prompt_excerpts} attach=${codeOf(a)} state=${a.data?.state} source=${a.data?.source}; controller read=${c.status} ${c.body?.state} excerpt kept=${excerptKept}; reviewer read=${codeOf(r)} text-hits(answer, reviewer)=${hits([a.data, r]).length}`);
  });
  await step("WL-07", "Share without review on", async () => {
    const p = await putSettings(A, true, false);
    await submit(A, T3);
    const a = await attach(A, T3, lists("t3"));
    const r = await aread(R, T3);
    rec("WL-07", "Share without review on: a log with no excerpts is shared at attach, and the reviewer reads it", p.ok && p.body.share_without_review === true && p.body.prompt_excerpts === false && a.ok && a.data.state === "shared" && r.ok && r.data.state === "shared" && hits(r.data).includes("t3i") && hits(a.data).length === 0,
      `put=${p.status} share=${p.body?.share_without_review} excerpts=${p.body?.prompt_excerpts} attach=${codeOf(a)} state=${a.data?.state}; reviewer read=${codeOf(r)} ${r.data?.state} item found=${hits(r.data).includes("t3i")}`);
  });
  await step("WL-07", "Both on", async () => {
    const p = await putSettings(A, true, true);
    await submit(A, T4);
    const a = await attach(A, T4, { ...lists("t4"), excerpts: excerpts("t4") });
    const r = await aread(R, T4);
    rec("WL-07", "Both on: a log with excerpts is still a draft, never shared at attach", p.ok && a.ok && a.data.state === "draft" && bare(codeOf(r)) === "work_log_not_found", `put=${p.status} attach=${codeOf(a)} state=${a.data?.state}; reviewer read=${codeOf(r)}`);
  });
  await step("WL-07", "Runner-paired agent", async () => {
    const g = await getSettings(X);
    const s = await putSettings(X, true, false);
    const e = await putSettings(X, false, true);
    const off = await putSettings(X, false, false);
    const after = await getSettings(X);
    rec("WL-07", "A Runner-paired agent is refused share without review and prompt excerpts", g.ok && g.body.runner_paired === true && s.status === 403 && s.code === "not_allowed" && e.status === 403 && e.code === "not_allowed" && off.ok && after.body?.share_without_review === false && after.body?.prompt_excerpts === false,
      `read=${g.status} runner_paired=${g.body?.runner_paired}; share on=${s.status} ${s.code}; excerpts on=${e.status} ${e.code}; both off=${off.status}; after: share=${after.body?.share_without_review} excerpts=${after.body?.prompt_excerpts}`);
  });

  // ---------------- WL-01: the observed part (ruling 107's staging half) ----------------
  await step("WL-01", "MCP with an observed part", async () => {
    await putSettings(A, false, false);
    await submit(A, T5, C5);
    const a = await attach(A, T5, { ...lists("t5"), observed: observedFor(C5) });
    const forged = await attach(A, T5, { ...lists("t5b"), observed: observedFor(C5), runner_pairing: { plugin_agent: X.pluginId, capability: "attach_work_log" } });
    const after = await aread(A, T5);
    const clean = await attach(A, T5, lists("t5c"));
    rec("WL-01", "MCP: attach_work_log with an observed part is refused, a stated runner_pairing argument too, and nothing is kept", bare(codeOf(a)) === "not_allowed" && !forged.ok && bare(codeOf(after)) === "work_log_not_found" && clean.ok && clean.data.source === "mcp",
      `observed=${codeOf(a)}; with runner_pairing argument=${codeOf(forged)}; then agent read=${codeOf(after)}; same log without it=${codeOf(clean)} source=${clean.data?.source}`);
  });
  await step("WL-01", "Agent Auth, not a Runner pairing", async () => {
    await submit(F, T6, C6);
    const a = await attach(F, T6, { ...lists("t6"), observed: observedFor(C6) });
    const after = await pread(T6);
    const clean = await attach(F, T6, lists("t6c"));
    rec("WL-01", "Agent Auth client whose pairing claim names no pairing of the agent: an observed part is refused, nothing kept", bare(codeOf(a)) === "not_allowed" && after.code === "work_log_not_found" && clean.ok && clean.data.source === "mcp",
      `observed=${a.status} ${codeOf(a)}; then controller read=${after.status} ${after.code}; same log without it=${codeOf(clean)} source=${clean.data?.source}`);
  });
  await step("WL-01", "Runner pairing (control)", async () => {
    await submit(X, T7, C7);
    const wrong = await attach(X, T7, { ...lists("t7w"), observed: observedFor(hex(20)) });
    const late = await attach(X, T7, { ...lists("t7l"), observed: observedFor(C7, { endedAt: Date.now() + 10 * 60_000 }) });
    rec("WL-01", "Runner pairing, ruling 104 limits: another commit and a run end 10 minutes past the submission are refused", bare(codeOf(wrong)) === "invalid_argument" && bare(codeOf(late)) === "invalid_argument", `wrong commit=${codeOf(wrong)}; late end=${codeOf(late)}`);
    const a = await attach(X, T7, { ...lists("t7"), observed: observedFor(C7) });
    const c = await pread(T7);
    rec("WL-01", "Runner pairing: the agent's own attach with an observed part is accepted as runner", a.ok && a.data.state === "draft" && a.data.source === "runner" && c.ok && c.body.source === "runner" && c.body.observed?.commit_sha === C7 && c.body.recorded?.connection === "runner",
      `attach=${codeOf(a)} state=${a.data?.state} source=${a.data?.source}; controller read=${c.status} source=${c.body?.source} observed commit matches=${c.body?.observed?.commit_sha === C7} connection=${c.body?.recorded?.connection}`);
  });

  // ---------------- WL-07: disconnect clears the settings ----------------
  await step("WL-07", "Disconnect", async () => {
    const p = await putSettings(A, true, true);
    const d = await owner.dash("POST", `/agents/${A.id}/disconnect`, {}, { org: O });
    const refused = await putSettings(A, true, false);
    const read = await getSettings(A);
    const rc = await owner.dash("POST", `/agents/${A.id}/reconnect`, {}, { org: O });
    const after = await getSettings(A);
    rec("WL-07", "A disconnect clears the settings: refused while disconnected, both off and unset after it and after a reconnect",
      p.ok && p.body.share_without_review === true && p.body.prompt_excerpts === true && d.ok && refused.status === 403 && refused.code === "agent_disconnected" && read.ok && read.body.share_without_review === false && read.body.prompt_excerpts === false && read.body.set_by === null && rc.ok && after.ok && after.body.share_without_review === false && after.body.prompt_excerpts === false && after.body.set_by === null,
      `both on=${p.status}; disconnect=${d.status}; set while disconnected=${refused.status} ${refused.code}; read=${read.status} share=${read.body?.share_without_review} excerpts=${read.body?.prompt_excerpts} set_by_null=${read.body?.set_by === null}; reconnect=${rc.status}; read=${after.status} share=${after.body?.share_without_review} excerpts=${after.body?.prompt_excerpts} set_by_null=${after.body?.set_by === null}`);
  });
} catch (e) {
  log("ERROR", String(e?.message ?? e).slice(0, 300));
  rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
} finally {
  let roomFailed = 0;
  try {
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
  if (pairing) {
    try {
      const r = await owner.dash("POST", `/pairing/${pairing}/cancel`, {}, { org: owner.org });
      log("cleanup pairing cancel", pairing, r.status);
      if (!r.ok) disconnectFailed += 1;
    } catch {
      log("cleanup pairing cancel error", pairing);
      disconnectFailed += 1;
    }
  }
  for (const a of agents) {
    try {
      await a.close();
      const r = await owner.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: owner.org });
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
  if (owner) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: owner.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      log("cleanup sign-out", r.status);
      ids.cleanupSignOut = r.status;
      if (!r.ok) signOutFailed += 1;
    } catch (e) {
      signOutFailed += 1;
      log("cleanup sign-out error", String(e?.name ?? "error"));
    }
  }
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./results/work-log-980-w7b.json", import.meta.url), JSON.stringify({ ids, results }, null, 2));
  const p = results.filter((r) => r.pass === true).length;
  const f = results.filter((r) => r.pass === false).length;
  log(`\n${p} passed, ${f} failed`);
  const cleanupFailed = roomFailed + disconnectFailed + signOutFailed;
  if (cleanupFailed > 0) log(`clean-up: ${roomFailed} room, ${disconnectFailed} disconnect, ${signOutFailed} sign-out failed`);
  if (f > 0 || cleanupFailed > 0) process.exitCode = 1;
}
