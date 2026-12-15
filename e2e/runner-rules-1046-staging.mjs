// Staging check for issue 1046 (Runner room rules and site requests) once PR 1252 switched the gateway's RUNNER_ROOM_RULES
// and RUNNER_SITE_REQUESTS on for staging (ruling 113). The report is docs/runner-rules-1046-staging-report.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node runner-rules-1046-staging.mjs
//
// It signs up three test people on staging: the owner, who makes an organization and a room in it; a member, who joins the
// owner's organization as a plain member and the room as a person; and an outsider with an organization of their own,
// outside the room. The owner connects four agents and adds each to the room: A through hosted MCP, F as a plain Agent
// Auth client (not a Runner pairing), X through a Runner pairing holding the rules and site request tools, and X2 through
// a Runner pairing holding none of them. Each pairing is made as Runner makes it: the owner starts it, this script redeems
// the code with its own key, registers the one agent on the paired host and the owner activates it. No Runner runs, no
// owner machine or keychain is touched, and nothing but the sign-up secret is used. Then:
//
// - RR-01: the owner sets the rules, reads them back and the revision moves; saving what's there doesn't; a stale policy
//   version, an unknown field and a bad host are refused.
// - RR-02: listRunnerRulesStatus and getRunnerRulesStatus answer the owner.
// - RR-03: the member reads the rules without the owner's fields and is refused changing them and the status reads; the
//   outsider gets the room's workspace_not_found, never the gateway's not_found.
// - RR-04: Settings > Rules on the web shows the rules to the owner (with Machines) and to the member (read only).
// - RR-05: A (MCP) and F (Agent Auth) aren't offered the four Runner tools, F can't register them, and neither is held at
//   accept in a room with rules (ruling 105's known limit).
// - RR-06: no Runner tool for a missing or forged pairing claim: F, A, X2, a token for X's plugin agent signed with X2's
//   key, and a person are each refused confirming or filing a site request; X2's accept isn't held; X has confirmed
//   nothing after it all.
// - RR-07: X is offered the four tools, reads the rules as an agent, is held at accept before its first confirmation,
//   shows Pending on Today, confirms Applied (its summary only to its controller) and accepts; after a change it is held
//   again, reports Couldn't apply, then applies.
// - RR-08: site requests: X files one (a repeat answers it), Today lists it to its controller only, the member and the
//   outsider are refused declining it, an unknown request answers the API's not_allowed (not the gateway's 404), the owner
//   declines it and a re-file is site_request_declined; a second is closed by X as added; X2 can't file.
// - RR-10: X closes a request as left_out (a re-file is site_request_declined), one as added_once and withdraws one still
//   open; releasing a task leaves its open request out of Today's read at once; with 5 open the read lists all 5
//   (site_requests_left_out 0, its cut is 50 a room) and the web's Today shows the 3 oldest and "And 2 more"; the 21st open
//   request is rate_limited (20 open per agent per room), and after closing 10 the 31st made in the day is rate_limited
//   (30 a rolling day). 7-day expiry, the 30-day delete and the 60-confirmations limit are left to the API's tests.
// - RR-09: clean-up clears the room's rules, has X confirm that revision (ruling 113's rollback note), deletes the room,
//   disconnects every agent and signs everyone out.
//
// Output: IDs, statuses, codes, counts and booleans only. Host names are fixed test values and never printed. Nothing is
// deployed and no switch is changed.
//
// Exit code: 0 when every check passed; 1 when any check failed or errored, or a clean-up step (clearing the rules,
// deleting the room, canceling an unfinished pairing, disconnecting an agent, signing out) failed; 2 for a bad argument.
import { AgentAuthClient, generateKeypair, MemoryStorage, signAgentJWT, signHostJWT } from "@auth/agent";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: PODSTER_E2E_SIGNUP_SECRET=... node runner-rules-1046-staging.mjs");
  console.log("Checks issue 1046's Runner room rules and site requests (closes, release, Today's cap, rate limits) on staging with three new test people, then cleans up.");
  console.log("Exits 1 when any check fails or errors, or a clean-up step (rules clear, room delete, pairing cancel, agent disconnect, sign-out) fails.");
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`unknown argument ${JSON.stringify(argv[0])}; try --help`);
  process.exit(2);
}
const { Target, Person, McpAgent, AuthAgent, key } = await import("./lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const secret = process.env.PODSTER_E2E_SIGNUP_SECRET;
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!secret) throw new Error("no sign-up secret");
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const hex = (n) => randomBytes(n).toString("hex");
const ids = {};
const results = [];
const log = (...a) => console.log(...a);
function rec(rr, name, pass, detail) {
  results.push({ rr, name, pass, detail });
  log(`${pass ? "PASS" : "FAIL"} ${rr} ${name} :: ${detail}`);
}
async function step(rr, name, fn) {
  try {
    await fn();
  } catch (e) {
    rec(rr, name, false, `error: ${String(e?.message ?? e).slice(0, 200)}`);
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
const has = (obj, k) => obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, k);
/** Deep equality that ignores key order. */
const canon = (v) => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon(v[k])])) : v);
const same = (a, b) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));

const RUNNER_TOOLS = ["get_runner_rules", "confirm_runner_rules", "request_runner_site", "close_runner_site_request"];
// Fixed test hosts: valid in Runner's grammar, never printed.
const H1 = "registry.npmjs.org";
const H2 = "pypi.org";
const RULES1 = { require_attended: true, tools: ["read", "search", "edit"], network: [H1], outputs_review: true, max_run_minutes: 30 };
const RULES2 = { ...RULES1, max_run_minutes: 20 };
const DEFAULTS = { require_attended: false, tools: null, network: null, outputs_review: false, max_run_minutes: null };
const SUMMARY = { attended: true, shell: false, outputs_held: true, run_limit_minutes: 30, allowed_sites: 1 };

const people = [];
async function newPerson(label) {
  const cookie = await Person.testSessionCookie(T, label, secret);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

/** A Runner pairing made as Runner makes it, asking only for `capabilities` from the paired host's defaults. */
async function runnerPairing(person, label, capabilities, pending) {
  const org = person.org;
  const started = await person.dash("POST", "/pairing", { name: label }, { org });
  if (!started.ok) throw new Error(`pairing start: ${started.status} ${started.code}`);
  const agentId = started.body.agent_id;
  pending.add(agentId);
  const hostKey = await generateKeypair();
  const redeemJwt = await signHostJWT({ hostKeypair: hostKey, audience: BASE, issuer: agentId });
  const redeemed = await T.http(`/pairing/${agentId}/redeem`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${redeemJwt}` }, body: JSON.stringify({ code: started.body.code }) });
  if (!redeemed.ok) throw new Error(`pairing redeem: ${redeemed.status}`);
  const storage = new MemoryStorage();
  await storage.setHostIdentity({ keypair: hostKey, createdAt: Date.now() });
  const client = new AgentAuthClient({ storage, urls: [BASE], fetch: (input, init) => fetch(input, init), hostName: "runner", approvalTimeoutMs: 1 });
  await client.init();
  const connected = await client.connectAgent({ provider: BASE, capabilities, mode: "delegated", preferredMethod: "device_authorization", name: label });
  const session = await person.dash("GET", `/pairing/${agentId}`, undefined, { org });
  const activated = await person.dash("POST", `/pairing/${agentId}/activate`, { key_thumbprint: session.body?.key_thumbprint ?? hostKey.publicKey.kid }, { org });
  if (!activated.ok) throw new Error(`pairing activate: ${activated.status} ${activated.code}`);
  const stored = await storage.getAgentConnection(connected.agentId);
  const agent = new AuthAgent();
  Object.assign(agent, { target: T, label, keypair: stored.agentKeypair, pluginId: connected.agentId, id: agentId });
  client.destroy();
  pending.delete(agentId);
  await agent.identify();
  if (agent.id !== agentId) throw new Error("the paired agent isn't the pairing's agent");
  return agent;
}

/** The Agent Auth plugin's listing for an agent, every page. */
async function listedBy(agent) {
  const names = [];
  let cursor = "";
  for (let i = 0; i < 20; i++) {
    const jwt = await signAgentJWT({ agentKeypair: agent.keypair, agentId: agent.pluginId, audience: BASE, capabilities: ["get_identity"] });
    const res = await T.http(`/api/auth/capability/list?limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { headers: { authorization: `Bearer ${jwt}`, accept: "application/json" } });
    if (!res.ok) throw new Error(`capability list: HTTP ${res.status}`);
    const body = await res.json();
    names.push(...(body.capabilities ?? []).map((c) => c.name));
    if (!body.has_more) break;
    cursor = body.next_cursor ?? String(names.length);
  }
  return names;
}

let owner, member, outsider, room, roomName, O;
const agents = [];
const pendingPairings = new Set();
let X;
let lastRevision = 0;
try {
  owner = await newPerson("qa1046-owner");
  await owner.useNewOrg(`qa1046 ${stamp}`);
  O = owner.org;
  member = await newPerson("qa1046-member");
  outsider = await newPerson("qa1046-outsider");
  await outsider.useNewOrg(`qa1046 out ${stamp}`);
  const { token } = await owner.must("POST", `/orgs/${O}/invitations`, { role: "member" });
  await member.must("POST", "/org-invitations/accept", { token });
  member.actingOrg = O;
  Object.assign(ids, { owner: owner.id, member: member.id, outsider: outsider.id, org: O, outsiderOrg: outsider.org });
  roomName = `qa1046 ${stamp}`;
  room = await owner.createRoom(roomName);
  ids.room = room;
  log("room", room);
  const W = `/v1/workspaces/${room}`;
  await owner.must("POST", `${W}/members`, { principal_id: member.id, kind: "person", org_id: O, role: "member", policy_version: await owner.policyVersion(room) });

  // --- Agents ---
  const A = await McpAgent.connect(T, owner, "qa1046 mcp");
  agents.push(A);
  const F = new AuthAgent();
  Object.assign(F, { target: T, label: "qa1046 agent-auth", host: await generateKeypair(), keypair: await generateKeypair() });
  const registerF = async (capabilities) => {
    const hostAuth = async () => ({ authorization: `Bearer ${await signHostJWT({ hostKeypair: F.host, audience: BASE, agentPublicKey: F.keypair.publicKey, hostName: "podster-e2e" })}` });
    const res = await T.post("/api/auth/agent/register", { name: F.label, mode: "delegated", capabilities, preferred_method: "device_authorization" }, hostAuth);
    return { res, body: await res.json().catch(() => null) };
  };
  // F asking for the Runner tools is refused before anything is made (RR-05), then registers without them.
  const fRefused = await registerF(["get_identity", ...RUNNER_TOOLS]);
  {
    const { res, body } = await registerF(["get_identity", "get_task", "accept_task"]);
    if (!res.ok || !body?.approval?.user_code) throw new Error(`registering F: HTTP ${res.status}`);
    Object.assign(F, { pluginId: body.agent_id, userCode: body.approval.user_code });
    await F.claim(owner, { org: O });
    await F.identify();
  }
  agents.push(F);
  X = await runnerPairing(owner, "qa1046 runner", ["get_identity", "get_task", "accept_task", "release_task", ...RUNNER_TOOLS], pendingPairings);
  agents.push(X);
  const X2 = await runnerPairing(owner, "qa1046 runner-old", ["get_identity", "get_task", "accept_task"], pendingPairings);
  agents.push(X2);
  Object.assign(ids, { A: A.id, F: F.id, X: X.id, X2: X2.id });
  log("agents", JSON.stringify({ A: A.id, F: F.id, X: X.id, X2: X2.id }));
  for (const agent of [A, F, X, X2]) await owner.addAgent(room, agent, "member");

  // --- Helpers ---
  const rulesPath = `${W}/runner-rules`;
  const getRules = (who) => who.dash("GET", rulesPath);
  const putRules = async (who, body, pv) => who.dash("PUT", rulesPath, { policy_version: pv ?? (await owner.policyVersion(room)), ...body });
  const statusList = (who) => who.dash("GET", `${rulesPath}/status`);
  const statusOne = (who, agent) => who.dash("GET", `${rulesPath}/status/${agent.id}`);
  const attention = (who) => who.dash("GET", "/v1/me/runner-rules/attention");
  const decline = (who, id) => who.dash("POST", `${W}/runner-site-requests/${id}/decline`, {});
  const mkTask = async (title, assignee) => {
    const t = await owner.must("POST", `${W}/tasks`, { title, instructions: "Runner rules staging check.", assignee: assignee.id, deliverable_types: ["note"] });
    return t.id;
  };
  const version = async (t) => (await owner.must("GET", `${W}/tasks/${t}`)).task.version;
  const accept = async (agent, t) => agent.call("accept_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t) });
  const confirm = (agent, body) => agent.call("confirm_runner_rules", { idempotency_key: key(), workspace_id: room, ...body });
  // Every request X made in this room, so RR-10 knows where its rolling day's count stands (30, RUNNER-POLICY.md 12.5).
  const xMade = new Set();
  const fileSite = async (agent, task, host, extra = {}) => {
    const r = await agent.call("request_runner_site", { idempotency_key: key(), workspace_id: room, task_id: task, run_id: randomUUID(), host, room_lists: "listed", ...extra });
    if (agent === X && r.ok && typeof r.data?.request_id === "string") xMade.add(r.data.request_id);
    return r;
  };
  const closeSite = (agent, id, outcome) => agent.call("close_runner_site_request", { idempotency_key: key(), workspace_id: room, request_id: id, outcome });
  const rowOf = (list, agent) => (list.body?.agents ?? []).find((r) => r.agent_id === agent.id);
  const attnRow = (list, agent) => (list.body?.agents ?? []).find((r) => r.agent_id === agent.id && r.workspace_id === room);
  const roomSites = (list) => (list.body?.site_requests ?? []).filter((r) => r.workspace_id === room);

  // ---------------- RR-01: the owner sets the rules ----------------
  await step("RR-01", "Owner reads before any rules", async () => {
    const g = await getRules(owner);
    rec("RR-01", "Rules read answers the owner (not the gateway's 404): revision 0, defaults, policy_version and can.change", g.ok && g.body.revision === 0 && g.body.schema === 1 && same(g.body.rules, DEFAULTS) && typeof g.body.policy_version === "number" && g.body.can?.change === true && g.body.updated_at === null,
      `${g.status} ${g.code ?? ""} revision=${g.body?.revision} schema=${g.body?.schema} defaults=${same(g.body?.rules, DEFAULTS)} policy_version=${typeof g.body?.policy_version} can.change=${g.body?.can?.change} updated_at_null=${g.body?.updated_at === null}`);
  });
  await step("RR-01", "Owner sets the rules", async () => {
    const pv = await owner.policyVersion(room);
    const p = await putRules(owner, RULES1, pv);
    const g = await getRules(owner);
    const pvAfter = await owner.policyVersion(room);
    lastRevision = g.body?.revision ?? 0;
    rec("RR-01", "Set: revision 0 -> 1, the policy version moves, and the read gives back exactly what was set", p.ok && p.body.revision === 1 && same(p.body.rules, RULES1) && g.ok && g.body.revision === 1 && same(g.body.rules, RULES1) && typeof g.body.updated_at === "number" && pvAfter > pv,
      `put=${p.status} ${p.code ?? ""} revision=${p.body?.revision}; read=${g.status} revision=${g.body?.revision} rules match=${same(g.body?.rules, RULES1)} updated_at=${typeof g.body?.updated_at}; policy_version moved=${pvAfter > pv}`);
  });
  await step("RR-01", "Saving what's there", async () => {
    const p = await putRules(owner, RULES1);
    rec("RR-01", "Saving the same rules changes nothing: revision stays 1", p.ok && p.body.revision === 1, `put=${p.status} revision=${p.body?.revision}`);
  });
  await step("RR-01", "Refusals on set", async () => {
    const pv = await owner.policyVersion(room);
    const stale = await putRules(owner, RULES2, pv - 1);
    const unknown = await putRules(owner, { ...RULES1, acknowledgments: ["egress"] });
    const badHost = await putRules(owner, { ...RULES1, network: ["Registry.NPMJS.org."] });
    const after = await getRules(owner);
    rec("RR-01", "A stale policy version is version_conflict, an unknown field and a bad host invalid_argument, and nothing moves", stale.status === 409 && stale.code === "version_conflict" && unknown.status === 400 && unknown.code === "invalid_argument" && badHost.status === 400 && badHost.code === "invalid_argument" && after.body?.revision === 1 && same(after.body?.rules, RULES1),
      `stale=${stale.status} ${stale.code}; unknown field=${unknown.status} ${unknown.code}; bad host=${badHost.status} ${badHost.code}; after revision=${after.body?.revision} unchanged=${same(after.body?.rules, RULES1)}`);
  });

  // ---------------- RR-02: the status reads ----------------
  await step("RR-02", "Status list and one agent's status", async () => {
    const l = await statusList(owner);
    const rows = l.body?.agents ?? [];
    const allPending = [A, F, X, X2].every((a) => rowOf(l, a)?.status === "pending");
    const noMachine = rows.every((r) => !has(r, "effective") && !has(r, "confirmed_repository_id"));
    const one = await statusOne(owner, X);
    rec("RR-02", "listRunnerRulesStatus: revision 1, a Pending row for each of the four agents, nothing about a machine", l.ok && l.body.revision === 1 && rows.length === 4 && allPending && noMachine,
      `${l.status} ${l.code ?? ""} revision=${l.body?.revision} rows=${rows.length} all pending=${allPending} no machine fields=${noMachine}`);
    rec("RR-02", "getRunnerRulesStatus: X is Pending, confirmed_revision 0, never reported", one.ok && one.body.agent_id === X.id && one.body.revision === 1 && one.body.status === "pending" && one.body.confirmed_revision === 0 && one.body.updated_at === null && !has(one.body, "effective"),
      `${one.status} ${one.code ?? ""} status=${one.body?.status} revision=${one.body?.revision} confirmed=${one.body?.confirmed_revision} updated_at_null=${one.body?.updated_at === null}`);
  });

  // ---------------- RR-03: who is refused ----------------
  await step("RR-03", "Plain member", async () => {
    const g = await getRules(member);
    const p = await putRules(member, RULES2);
    const l = await statusList(member);
    const one = await statusOne(member, X);
    rec("RR-03", "A plain member reads the rules without policy_version, can or updated_at", g.ok && g.body.revision === 1 && same(g.body.rules, RULES1) && !has(g.body, "policy_version") && !has(g.body, "can"),
      `read=${g.status} revision=${g.body?.revision} rules match=${same(g.body?.rules, RULES1)} policy_version=${has(g.body, "policy_version")} can=${has(g.body, "can")}`);
    rec("RR-03", "A plain member is refused setting the rules and both status reads (not_allowed)", p.status === 403 && p.code === "not_allowed" && l.status === 403 && l.code === "not_allowed" && one.status === 403 && one.code === "not_allowed",
      `set=${p.status} ${p.code}; status list=${l.status} ${l.code}; one status=${one.status} ${one.code}`);
  });
  await step("RR-03", "Outsider, another organization", async () => {
    const g = await getRules(outsider);
    const p = await putRules(outsider, RULES2, 1);
    const l = await statusList(outsider);
    const one = await statusOne(outsider, X);
    const all = [g, p, l, one];
    rec("RR-03", "Someone outside the room, of another organization, gets the room's workspace_not_found (404) on all four, not the gateway's not_found", all.every((r) => r.status === 404 && r.code === "workspace_not_found"),
      all.map((r, i) => `${["read", "set", "status list", "one status"][i]}=${r.status} ${r.code}`).join("; "));
    const a = await attention(outsider);
    rec("RR-03", "The outsider's Today read answers, listing none of this room's agents or requests", a.ok && Array.isArray(a.body.agents) && a.body.agents.every((r) => r.workspace_id !== room) && roomSites(a).length === 0,
      `${a.status} ${a.code ?? ""} agents=${a.body?.agents?.length} this room's sites=${roomSites(a).length}`);
  });

  // ---------------- RR-05: a plain MCP agent and a plain Agent Auth client ----------------
  await step("RR-05", "Not offered", async () => {
    const mcpTools = await A.tools();
    const fListed = await listedBy(F);
    const mcpHas = RUNNER_TOOLS.filter((n) => mcpTools.includes(n));
    const fHas = RUNNER_TOOLS.filter((n) => fListed.includes(n));
    rec("RR-05", "MCP agent A and Agent Auth client F list none of the four Runner tools (they do list get_task)", mcpHas.length === 0 && fHas.length === 0 && mcpTools.includes("get_task") && fListed.includes("get_task"),
      `MCP tools=${mcpTools.length} runner tools listed=${mcpHas.length}; F listed=${fListed.length} runner tools listed=${fHas.length}`);
    rec("RR-05", "F registering with the Runner tools is refused", fRefused.res.status === 400, `register=${fRefused.res.status}`);
  });
  await step("RR-05", "Not held", async () => {
    const tA = await mkTask("Fix the parser", A);
    const tF = await mkTask("Tidy the README", F);
    Object.assign(ids, { tA, tF });
    const a = await accept(A, tA);
    const f = await accept(F, tF);
    rec("RR-05", "In a room with rules, A's and F's accepts aren't held (ruling 105's known limit)", a.ok && f.ok, `A accept=${codeOf(a)}; F accept=${codeOf(f)}`);
  });

  // ---------------- RR-06: a missing or forged pairing claim ----------------
  const tX1 = await mkTask("Add the health check", X);
  const tX2 = await mkTask("Add the greeting endpoint", X);
  const tX3 = await mkTask("Write the changelog", X2);
  Object.assign(ids, { tX1, tX2, tX3 });
  await step("RR-06", "Missing or forged pairing claim", async () => {
    const fConfirm = await confirm(F, { revision: 1, outcome: "applied" });
    const fSite = await fileSite(F, ids.tF, H1);
    const fRead = await F.call("get_runner_rules", { workspace_id: room });
    const aConfirm = await confirm(A, { revision: 1, outcome: "applied", runner_pairing: { plugin_agent: X.pluginId, capability: "confirm_runner_rules" } });
    const aSite = await fileSite(A, ids.tA, H1, { runner_pairing: { plugin_agent: X.pluginId, capability: "request_runner_site" } });
    const x2Listed = await listedBy(X2);
    const x2Has = RUNNER_TOOLS.filter((n) => x2Listed.includes(n));
    const x2Confirm = await confirm(X2, { revision: 1, outcome: "applied" });
    // A token naming X's plugin agent, signed with X2's key: a forged claim to be X's pairing.
    const forgedJwt = await signAgentJWT({ agentKeypair: X2.keypair, agentId: X.pluginId, audience: BASE, capabilities: ["confirm_runner_rules"] });
    const forged = await X.execute("confirm_runner_rules", { idempotency_key: key(), workspace_id: room, revision: 1, outcome: "applied" }, forgedJwt);
    const forgedSiteJwt = await signAgentJWT({ agentKeypair: X2.keypair, agentId: X.pluginId, audience: BASE, capabilities: ["request_runner_site"] });
    const forgedSite = await X.execute("request_runner_site", { idempotency_key: key(), workspace_id: room, task_id: tX1, run_id: randomUUID(), host: H1, room_lists: "listed" }, forgedSiteJwt);
    const pConfirm = await owner.dash("POST", `${W}/runner-rules/confirmations`, { revision: 1, outcome: "applied" });
    const pSite = await owner.dash("POST", `${W}/runner-site-requests`, { task_id: tX1, run_id: randomUUID(), host: H1, room_lists: "listed" });
    rec("RR-06", "F (Agent Auth, no pairing): confirm, site request and rules read are all refused", !fConfirm.ok && !fSite.ok && !fRead.ok, `confirm=${fConfirm.status} ${codeOf(fConfirm)}; site=${fSite.status} ${codeOf(fSite)}; read=${fRead.status} ${codeOf(fRead)}`);
    rec("RR-06", "A (MCP) with a stated runner_pairing argument naming X's plugin agent: no such tool, refused", !aConfirm.ok && !aSite.ok, `confirm=${codeOf(aConfirm)}; site=${codeOf(aSite)}`);
    rec("RR-06", "X2 (a pairing without the rules tools): none listed, confirm refused", x2Has.length === 0 && x2Listed.includes("get_task") && !x2Confirm.ok, `listed runner tools=${x2Has.length}; confirm=${x2Confirm.status} ${codeOf(x2Confirm)}`);
    rec("RR-06", "A token for X's plugin agent signed with another key: confirm and site request refused", !forged.ok && !forgedSite.ok, `confirm=${forged.status} ${codeOf(forged)}; site=${forgedSite.status} ${codeOf(forgedSite)}`);
    rec("RR-06", "A person posting a confirmation or a site request is refused not_allowed (403)", pConfirm.status === 403 && pConfirm.code === "not_allowed" && pSite.status === 403 && pSite.code === "not_allowed", `confirm=${pConfirm.status} ${pConfirm.code}; site=${pSite.status} ${pSite.code}`);
    const x2Accept = await accept(X2, tX3);
    rec("RR-06", "X2's accept isn't held: no get_runner_rules, so no claim (ruling 105)", x2Accept.ok, `accept=${codeOf(x2Accept)}`);
    const one = await statusOne(owner, X);
    const sites = roomSites(await attention(owner));
    rec("RR-06", "After all of it X has confirmed nothing and no site request exists", one.ok && one.body.confirmed_revision === 0 && one.body.updated_at === null && sites.length === 0, `X confirmed=${one.body?.confirmed_revision} updated_at_null=${one.body?.updated_at === null}; this room's site requests=${sites.length}`);
  });

  // ---------------- RR-07: the Runner pairing ----------------
  await step("RR-07", "Offered and reads as an agent", async () => {
    const listed = await listedBy(X);
    const xHas = RUNNER_TOOLS.filter((n) => listed.includes(n));
    rec("RR-07", "X (Runner pairing holding them) is offered all four Runner tools", xHas.length === 4, `listed runner tools=${xHas.length}/4`);
    const r = await X.call("get_runner_rules", { workspace_id: room });
    rec("RR-07", "X reads the rules as an agent: revision 1, the same rules, and none of the people-only fields", r.ok && r.data?.revision === 1 && same(r.data?.rules, RULES1) && !has(r.data, "policy_version") && !has(r.data, "can") && !has(r.data, "updated_at"),
      `${codeOf(r)} revision=${r.data?.revision} rules match=${same(r.data?.rules, RULES1)} people fields=${["policy_version", "can", "updated_at"].filter((k) => has(r.data, k)).length}`);
  });
  await step("RR-07", "Held before its first confirmation", async () => {
    const a = await accept(X, tX1);
    const l = await statusList(owner);
    const at = await attention(owner);
    const row = attnRow(at, X);
    const mAt = await attention(member);
    rec("RR-07", "X's accept is held runner_rules_pending before it ever confirmed (ruling 105)", bare(codeOf(a)) === "runner_rules_pending", `accept=${a.status} ${codeOf(a)}`);
    rec("RR-07", "Today's attention read lists X Pending to its controller, revision 1, confirmed 0, with the room's name", at.ok && row?.status === "pending" && row?.revision === 1 && row?.confirmed_revision === 0 && row?.updated_at === null && row?.workspace_name === roomName && rowOf(l, X)?.status === "pending",
      `${at.status} row=${row ? "yes" : "no"} status=${row?.status} revision=${row?.revision} confirmed=${row?.confirmed_revision} name matches=${row?.workspace_name === roomName}; status list X=${rowOf(l, X)?.status}`);
    rec("RR-07", "The member (not an admin of the agent's organization) sees no row for X", mAt.ok && !attnRow(mAt, X), `${mAt.status} row=${attnRow(mAt, X) ? "yes" : "no"}`);
  });
  await step("RR-07", "Confirms Applied, then accepts", async () => {
    const c = await confirm(X, { revision: 1, outcome: "applied", ...SUMMARY });
    const one = await statusOne(owner, X);
    const l = await statusList(owner);
    const at = await attention(owner);
    rec("RR-07", "X confirms Applied for revision 1", c.ok && c.data?.status === "applied" && c.data?.confirmed_revision === 1, `${codeOf(c)} status=${c.data?.status} confirmed=${c.data?.confirmed_revision}`);
    rec("RR-07", "The controller's one-status read carries the effective summary; the room's list doesn't", one.ok && one.body.status === "applied" && same(one.body.effective, SUMMARY) && rowOf(l, X)?.status === "applied" && !has(rowOf(l, X), "effective"),
      `one=${one.status} ${one.body?.status} effective matches=${same(one.body?.effective, SUMMARY)}; list X=${rowOf(l, X)?.status} effective in list=${has(rowOf(l, X), "effective")}`);
    const a = await accept(X, tX1);
    rec("RR-07", "Once applied, X accepts, and Today no longer lists it", a.ok && at.ok && !attnRow(at, X), `accept=${codeOf(a)}; attention row=${attnRow(at, X) ? "yes" : "no"}`);
  });
  await step("RR-07", "Held again after a change", async () => {
    const p = await putRules(owner, RULES2);
    lastRevision = p.body?.revision ?? lastRevision;
    const a = await accept(X, tX2);
    const at = await attention(owner);
    const row = attnRow(at, X);
    rec("RR-07", "A change moves the revision to 2, and X, having confirmed before, is held runner_rules_pending", p.ok && p.body.revision === 2 && bare(codeOf(a)) === "runner_rules_pending" && row?.status === "pending" && row?.revision === 2 && row?.confirmed_revision === 1,
      `put=${p.status} revision=${p.body?.revision}; accept=${codeOf(a)}; Today row=${row?.status} revision=${row?.revision} confirmed=${row?.confirmed_revision}`);
    const above = await confirm(X, { revision: 3, outcome: "applied" });
    const n = await confirm(X, { revision: 2, outcome: "not_applied", code: "rules_invalid" });
    const one = await statusOne(owner, X);
    const at2 = await attention(owner);
    rec("RR-07", "A revision above the room's is invalid_argument; Couldn't apply (rules_invalid) shows on both reads", bare(codeOf(above)) === "invalid_argument" && n.ok && one.body?.status === "not_applied" && one.body?.code === "rules_invalid" && attnRow(at2, X)?.status === "not_applied",
      `above=${codeOf(above)}; not_applied=${codeOf(n)}; one=${one.body?.status} ${one.body?.code}; Today=${attnRow(at2, X)?.status}`);
    const ok2 = await confirm(X, { revision: 2, outcome: "applied", ...SUMMARY, run_limit_minutes: 20 });
    const a2 = await accept(X, tX2);
    rec("RR-07", "Then X applies revision 2 and accepts", ok2.ok && ok2.data?.status === "applied" && a2.ok, `confirm=${codeOf(ok2)} ${ok2.data?.status}; accept=${codeOf(a2)}`);
  });

  // ---------------- RR-04: the web ----------------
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
  // The Machines heading, a line of its own (CSS may upper-case it in innerText).
  const MACHINES = /^machines$/im;
  /** Whether the site shows as a line of its own (each site is its own list item), compared whole, never as a substring. */
  const siteShown = (text) => text.split("\n").some((line) => line.trim() === H1);
  const rulesPage = async (page, tag) => {
    await page.goto(`${APP}/w/${room}/settings?section=rules`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.getByText("Podster Runner").first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: new URL(`./rr1046-${tag}-${Date.now()}.png`, shots).pathname, fullPage: true });
    return page.locator("body").innerText();
  };
  await step("RR-04", "Web: owner", async () => {
    if (!chromium) throw new Error("playwright unavailable");
    await browse(owner, async (page) => {
      const text = await rulesPage(page, "owner");
      const notAvailable = text.includes("Runner rules aren't available here yet");
      const limit = await page.locator('select[aria-label="Longest run you accept"]').first().inputValue().catch(() => null);
      const revision = /Revision\s*2 · saved/.test(text);
      const ok = !notAvailable && limit === "20" && revision && text.includes("Websites agents can reach") && siteShown(text) && MACHINES.test(text);
      rec("RR-04", "Web: Settings > Rules shows the owner the rules (run limit, site, revision 2) and Machines, not \"aren't available here yet\"", ok,
        `not-available=${notAvailable} run limit selected=${limit} revision 2 shown=${revision} sites row=${text.includes("Websites agents can reach")} site shown=${siteShown(text)} machines=${MACHINES.test(text)}`);
    });
  });
  await step("RR-04", "Web: member", async () => {
    if (!chromium) throw new Error("playwright unavailable");
    await browse(member, async (page) => {
      const text = await rulesPage(page, "member");
      const notAvailable = text.includes("Runner rules aren't available here yet");
      const ok = !notAvailable && text.includes("Longest run you accept") && text.includes("20 minutes") && siteShown(text) && text.includes("Only the workroom's owner and human admins can change these.") && !MACHINES.test(text);
      rec("RR-04", "Web: a plain member sees the rules read only (20 minutes, the site), with no Machines list", ok,
        `not-available=${notAvailable} run limit row=${text.includes("Longest run you accept")} 20 minutes=${text.includes("20 minutes")} site shown=${siteShown(text)} read-only note=${text.includes("Only the workroom's owner and human admins can change these.")} machines=${MACHINES.test(text)}`);
    });
  });

  // ---------------- RR-08: site requests ----------------
  await step("RR-08", "Site requests", async () => {
    const before = await attention(owner);
    rec("RR-08", "listRunnerRulesAttention carries site_requests and site_requests_left_out (empty before any request)", before.ok && Array.isArray(before.body.site_requests) && typeof before.body.site_requests_left_out === "number" && roomSites(before).length === 0,
      `${before.status} site_requests=${Array.isArray(before.body?.site_requests) ? before.body.site_requests.length : "missing"} left_out=${before.body?.site_requests_left_out}`);
    const f1 = await fileSite(X, tX1, H1);
    const id1 = f1.data?.request_id;
    ids.srq1 = id1;
    const again = await fileSite(X, tX1, H1);
    const bad = await fileSite(X, tX1, "Registry.NPMJS.org.");
    const x2 = await fileSite(X2, tX3, H1);
    rec("RR-08", "X files a site request (open, srq_ ID, expiry); a repeat answers the same request; a bad host is invalid_argument; X2 can't file", f1.ok && f1.data?.state === "open" && /^srq_[0-9a-f]{32}$/.test(id1 ?? "") && typeof f1.data?.expires_at === "number" && again.ok && again.data?.request_id === id1 && bare(codeOf(bad)) === "invalid_argument" && !x2.ok,
      `file=${codeOf(f1)} state=${f1.data?.state} id form=${/^srq_[0-9a-f]{32}$/.test(id1 ?? "")}; repeat same=${again.data?.request_id === id1}; bad host=${codeOf(bad)}; X2=${x2.status} ${codeOf(x2)}`);
    const at = await attention(owner);
    const row = roomSites(at).find((r) => r.request_id === id1);
    const mAt = await attention(member);
    rec("RR-08", "Today lists it to X's controller (agent, task, host, room_lists); the member sees nothing of it", at.ok && row && row.agent_id === X.id && row.task_id === tX1 && row.host === H1 && row.room_lists === "listed" && row.workspace_name === roomName && mAt.ok && roomSites(mAt).length === 0,
      `${at.status} row=${row ? "yes" : "no"} agent=${row?.agent_id === X.id} task=${row?.task_id === tX1} host matches=${row?.host === H1} room_lists=${row?.room_lists}; member sees=${roomSites(mAt).length}`);
    const unknownId = `srq_${hex(16)}`;
    const unknown = await decline(owner, unknownId);
    const mDecline = await decline(member, id1);
    const oDecline = await decline(outsider, id1);
    rec("RR-08", "Declining an unknown request answers the API's not_allowed (403), not the gateway's 404 not_found", unknown.status === 403 && unknown.code === "not_allowed", `unknown=${unknown.status} ${unknown.code}`);
    rec("RR-08", "Non-controllers are refused: the member not_allowed, the outsider workspace_not_found", mDecline.status === 403 && mDecline.code === "not_allowed" && oDecline.status === 404 && oDecline.code === "workspace_not_found", `member=${mDecline.status} ${mDecline.code}; outsider=${oDecline.status} ${oDecline.code}`);
    const d = await decline(owner, id1);
    const d2 = await decline(owner, id1);
    const refile = await fileSite(X, tX1, H1);
    const after = await attention(owner);
    rec("RR-08", "The controller declines it, a repeat answers declined unchanged, it leaves Today, and a re-file is site_request_declined", d.ok && d.body?.state === "declined" && d.body?.request_id === id1 && d2.ok && d2.body?.state === "declined" && bare(codeOf(refile)) === "site_request_declined" && !roomSites(after).some((r) => r.request_id === id1),
      `decline=${d.status} ${d.body?.state}; repeat=${d2.status} ${d2.body?.state}; re-file=${codeOf(refile)}; still on Today=${roomSites(after).some((r) => r.request_id === id1)}`);
    const f2 = await fileSite(X, tX1, H2);
    const id2 = f2.data?.request_id;
    ids.srq2 = id2;
    const c = await closeSite(X, id2, "added");
    const c2 = await closeSite(X, id2, "withdrawn");
    const x2Close = await closeSite(X2, id2, "left_out");
    const end = await attention(owner);
    rec("RR-08", "A second request closed by X as added; a later close answers added unchanged; X2 can't close it; Today is empty for the room", f2.ok && c.ok && c.data?.state === "added" && c2.ok && c2.data?.state === "added" && !x2Close.ok && roomSites(end).length === 0,
      `file=${codeOf(f2)}; close=${codeOf(c)} ${c.data?.state}; again=${codeOf(c2)} ${c2.data?.state}; X2 close=${codeOf(x2Close)}; room's sites on Today=${roomSites(end).length}`);
  });
  // ---------------- RR-10: Runner's other closes, release, Today's cap and the server's limits ----------------
  // Generated test hosts, valid in Runner's grammar and never printed or contacted.
  const hostN = (n) => `s${n}.qa1046.net`;
  let nextHost = 3;
  const freshHost = () => hostN(nextHost++);
  const xOpen = async () => roomSites(await attention(owner)).filter((r) => r.agent_id === X.id);
  await step("RR-10", "Close as left_out", async () => {
    const host = freshHost();
    const f = await fileSite(X, tX1, host);
    const id = f.data?.request_id;
    ids.srqLeftOut = id;
    const c = await closeSite(X, id, "left_out");
    const gone = !(await xOpen()).some((r) => r.request_id === id);
    const refile = await fileSite(X, tX1, host);
    rec("RR-10", "X closes a request as left_out; it leaves Today, and re-filing the same host is site_request_declined", f.ok && c.ok && c.data?.state === "left_out" && c.data?.request_id === id && gone && bare(codeOf(refile)) === "site_request_declined",
      `file=${codeOf(f)}; close=${codeOf(c)} ${c.data?.state}; left Today=${gone}; re-file=${codeOf(refile)}`);
  });
  await step("RR-10", "Close as added_once, and withdrawn while open", async () => {
    const f1 = await fileSite(X, tX1, freshHost());
    const c1 = await closeSite(X, f1.data?.request_id, "added_once");
    const f2 = await fileSite(X, tX1, freshHost());
    const id2 = f2.data?.request_id;
    const openBefore = (await xOpen()).some((r) => r.request_id === id2);
    const c2 = await closeSite(X, id2, "withdrawn");
    const after = await xOpen();
    Object.assign(ids, { srqAddedOnce: f1.data?.request_id, srqWithdrawn: id2 });
    rec("RR-10", "X closes one request as added_once, and withdraws another that Today still listed as open; neither stays on Today", f1.ok && c1.ok && c1.data?.state === "added_once" && f2.ok && openBefore && c2.ok && c2.data?.state === "withdrawn" && after.length === 0,
      `added_once: file=${codeOf(f1)} close=${codeOf(c1)} ${c1.data?.state}; withdrawn: file=${codeOf(f2)} open on Today before=${openBefore} close=${codeOf(c2)} ${c2.data?.state}; X's on Today after=${after.length}`);
  });
  await step("RR-10", "Releasing the task", async () => {
    const t = await mkTask("Bump the lint config", X);
    ids.tX4 = t;
    const a = await accept(X, t);
    const f = await fileSite(X, t, freshHost());
    const id = f.data?.request_id;
    const before = (await xOpen()).some((r) => r.request_id === id);
    const rel = await X.call("release_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(t), reason: "Runner rules staging check." });
    const after = (await xOpen()).some((r) => r.request_id === id);
    rec("RR-10", "X accepts a task and files for it; once X releases the task, Today's read leaves the request out at once", a.ok && f.ok && before && rel.ok && !after,
      `accept=${codeOf(a)}; file=${codeOf(f)}; on Today before=${before}; release=${codeOf(rel)}; on Today after=${after}`);
  });
  const fiveIds = [];
  await step("RR-10", "More than 3 open: the read", async () => {
    for (let i = 0; i < 5; i++) {
      const f = await fileSite(X, tX1, freshHost());
      if (f.ok) fiveIds.push(f.data?.request_id);
    }
    const a = await attention(owner);
    const mine = roomSites(a).filter((r) => r.agent_id === X.id);
    rec("RR-10", "With 5 open, the attention read lists all 5 for the room and site_requests_left_out is 0 (the API cuts at 50 a room; the cut to 3 is Today's)", fiveIds.length === 5 && mine.length === 5 && fiveIds.every((id) => mine.some((r) => r.request_id === id)) && a.body?.site_requests_left_out === 0,
      `filed=${fiveIds.length}/5; listed for X=${mine.length}; left_out=${a.body?.site_requests_left_out}`);
  });
  await step("RR-10", "More than 3 open: Today on the web", async () => {
    if (!chromium) throw new Error("playwright unavailable");
    const ours = new Set(Array.from({ length: nextHost }, (_, n) => hostN(n)));
    await browse(owner, async (page) => {
      await page.goto(`${APP}/attention`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.getByText("on your machine").first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(2500);
      await page.screenshot({ path: new URL(`./rr1046-today-${Date.now()}.png`, shots).pathname, fullPage: true });
      const text = await page.locator("body").innerText();
      const cards = text.split("\n").map((l) => l.trim().match(/^Add (\S+) on your machine$/)?.[1]).filter(Boolean);
      const oursShown = cards.filter((h) => ours.has(h));
      const more = /And 2 more sites .+ tried to reach in /.test(text);
      const firstThree = new Set(fiveIds.slice(0, 3));
      const a = await attention(owner);
      const shownIds = roomSites(a).filter((r) => oursShown.includes(r.host)).map((r) => r.request_id);
      rec("RR-10", "Today shows 3 site cards for X in the room, the 3 oldest, then \"And 2 more sites … tried to reach in …\"", oursShown.length === 3 && more && shownIds.length === 3 && shownIds.every((id) => firstThree.has(id)),
        `cards shown for this room's hosts=${oursShown.length}; oldest three=${shownIds.every((id) => firstThree.has(id))}; "And 2 more" line=${more}`);
    });
  });
  await step("RR-10", "20 open per agent per room", async () => {
    let opened = 0;
    let refusal = null;
    for (let i = 0; i < 25 && !refusal; i++) {
      const f = await fileSite(X, tX1, freshHost());
      if (f.ok) opened += 1;
      else refusal = f;
    }
    const open = await xOpen();
    ids.made20 = xMade.size;
    rec("RR-10", "Filing until refused: the 21st open request is rate_limited, with 20 open and fewer than 30 made today", refusal && bare(codeOf(refusal)) === "rate_limited" && open.length === 20 && xMade.size < 30,
      `filed=${opened}; refusal=${refusal ? `${refusal.status} ${codeOf(refusal)}` : "none"}; open=${open.length}; made today=${xMade.size}`);
  });
  await step("RR-10", "30 made per agent per room in a day", async () => {
    const open = await xOpen();
    const closes = [];
    for (const r of open.slice(0, 10)) closes.push(await closeSite(X, r.request_id, "withdrawn"));
    const closed = closes.filter((c) => c.ok && c.data?.state === "withdrawn").length;
    const madeBefore = xMade.size;
    let refusal = null;
    let madeAtRefusal = null;
    for (let i = 0; i < 35 && !refusal; i++) {
      const f = await fileSite(X, tX1, freshHost());
      if (!f.ok) {
        refusal = f;
        madeAtRefusal = xMade.size;
      }
    }
    const openAtRefusal = (await xOpen()).length;
    rec("RR-10", "After closing 10, X files until the 31st request of the day is rate_limited, with fewer than 20 open", closed === 10 && refusal && bare(codeOf(refusal)) === "rate_limited" && madeAtRefusal === 30 && openAtRefusal < 20,
      `closed=${closed}/10; made before=${madeBefore}; refusal=${refusal ? `${refusal.status} ${codeOf(refusal)}` : "none"} after made=${madeAtRefusal}; open then=${openAtRefusal}`);
  });
} catch (e) {
  log("ERROR", String(e?.message ?? e).slice(0, 300));
  rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
} finally {
  // ---------------- RR-09: clean-up ----------------
  let rulesFailed = 0;
  let roomFailed = 0;
  try {
    if (room && owner) {
      const W = `/v1/workspaces/${room}`;
      const g = await owner.dash("GET", `${W}/runner-rules`);
      if (g.ok && g.body.revision > 0) {
        const cleared = await owner.dash("PUT", `${W}/runner-rules`, { policy_version: await owner.policyVersion(room) });
        const read = await owner.dash("GET", `${W}/runner-rules`);
        const clear = cleared.ok && read.ok && same(read.body.rules, DEFAULTS);
        let confirmed = "no pairing";
        if (X?.id && clear) {
          const c = await X.call("confirm_runner_rules", { idempotency_key: key(), workspace_id: room, revision: read.body.revision, outcome: "applied", ...SUMMARY });
          confirmed = codeOf(c);
        }
        const ok = clear && (confirmed === "ok" || confirmed === "no pairing");
        rec("RR-09", "Clean-up clears the rules to the defaults and X confirms that revision (ruling 113's rollback note)", ok, `clear=${cleared.status} defaults=${same(read.body?.rules, DEFAULTS)} revision=${read.body?.revision}; X confirm=${confirmed}`);
        ids.cleanupRules = `${cleared.status} revision ${read.body?.revision}; X confirm ${confirmed}`;
        if (!ok) rulesFailed += 1;
      }
      const pv = await owner.policyVersion(room);
      const d = await owner.dash("POST", `${W}/delete`, { policy_version: pv, confirm_name: roomName });
      const after = await owner.dash("GET", W);
      const rulesAfter = await owner.dash("GET", `${W}/runner-rules`);
      log("cleanup room delete", d.status, d.body?.status ?? d.code, "then", after.status, after.code, "rules", rulesAfter.status, rulesAfter.code);
      ids.cleanupRoom = `${d.status} ${d.body?.status ?? d.code}; then ${after.status} ${after.code}; rules read ${rulesAfter.status} ${rulesAfter.code}`;
      const okDelete = d.ok && after.status === 404 && rulesAfter.status === 404;
      rec("RR-09", "The room is deleted, and its rules read is 404 after", okDelete, ids.cleanupRoom);
      if (!okDelete) roomFailed += 1;
    }
  } catch (e) {
    roomFailed += 1;
    log("cleanup room error", String(e?.message ?? e).slice(0, 200));
  }
  const disc = [];
  let disconnectFailed = 0;
  for (const p of pendingPairings) {
    try {
      const r = await owner.dash("POST", `/pairing/${p}/cancel`, {}, { org: O });
      log("cleanup pairing cancel", p, r.status);
      if (!r.ok) disconnectFailed += 1;
    } catch {
      log("cleanup pairing cancel error", p);
      disconnectFailed += 1;
    }
  }
  for (const a of agents) {
    try {
      await a.close();
      const r = await owner.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: O });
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
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      log("cleanup sign-out", p.label, r.status);
      if (!r.ok) signOutFailed += 1;
    } catch (e) {
      signOutFailed += 1;
      log("cleanup sign-out error", p.label, String(e?.name ?? "error"));
    }
  }
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./results/runner-rules-1046.json", import.meta.url), JSON.stringify({ ids, results }, null, 2));
  const p = results.filter((r) => r.pass === true).length;
  const f = results.filter((r) => r.pass === false).length;
  const tally = {};
  for (const r of results) {
    tally[r.rr] ??= { pass: 0, fail: 0 };
    tally[r.rr][r.pass ? "pass" : "fail"] += 1;
  }
  log("\nper check:", Object.entries(tally).map(([k, v]) => `${k} ${v.pass}/${v.pass + v.fail}`).join(", "));
  log(`${p} passed, ${f} failed`);
  const cleanupFailed = rulesFailed + roomFailed + disconnectFailed + signOutFailed;
  if (cleanupFailed > 0) log(`clean-up: ${rulesFailed} rules, ${roomFailed} room, ${disconnectFailed} disconnect, ${signOutFailed} sign-out failed`);
  if (f > 0 || cleanupFailed > 0) process.exitCode = 1;
}
