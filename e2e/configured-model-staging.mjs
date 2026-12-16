// Staging check for the configured model (docs/spec/CONFIGURED-MODEL.md, CM-01 to CM-08) once PR 1290 switched the
// gateway's RUNNER_CONFIGURED_MODEL on for staging (ruling 119). The report is docs/configured-model-staging-report.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" PODSTER_RUNNER_BUILD=<a Runner build folder> \
//     node configured-model-staging.mjs
//
// It signs up three test people on staging: O, who makes an organization and a room in it and is every agent's controller
// (an admin of that organization, as its maker); M, whom O invites as a plain member of it and into the room; and Z, an
// outsider with an organization of their own. O connects four agents and adds each to the room: X through a Runner pairing
// made after the switch, holding set_configured_model; X2 through a Runner pairing without it (Runner's own fallback list
// on a Podster that doesn't offer it, the nearest staging has to a pairing made before the switch); A through hosted MCP;
// and F as a plain Agent Auth client. Each pairing is made as Runner makes it: O starts it, this script redeems the code
// with its own key, registers the one agent on the paired host and O activates it. No Runner process runs, no owner
// machine or keychain is touched, and nothing but the sign-up secret is used.
//
// With PODSTER_RUNNER_BUILD naming a folder that holds Runner's build (the published podster@0.0.1-test.37 package, say),
// the report is sent by Runner's own ConfiguredModelReporter, its adapter-to-model mapping and its grant check, through a
// poller that reads the stored grants as Runner's does and calls through X's own Agent Auth credential. Without it, the
// script calls set_configured_model as X itself and says so. Then:
//
// - CM-01: X's record is Not reported before it reports; Runner's report stores the profile's provider and model, version
//   not reported, source runner, with times; getAgent shows it to O (an admin) and X's own get_identity carries it; an
//   adapter change reports again and moves changed_at.
// - same-again: an identical report within a minute moves nothing; one after a minute (a Runner restart) moves only
//   reported_at.
// - CM-02: A (MCP) isn't offered it and can't call it; F can't register for it or call it; a token for X's plugin agent
//   signed with another key is refused; X2 is refused whatever the body; a person is refused; nothing of it is stored.
// - CM-04: unknown provider, a space, a control character, a provider alone, a model or version without its partner, a bad
//   version: invalid_argument; a secret-shaped model or version: configured_model_secret; the record
//   stays as it was.
// - unknown-field: an unknown top-level field over Agent Auth is dropped by the gateway before the API, not refused (the
//   gateway's toApiCall keeps only defined fields); sent beside the stored values, nothing changes.
// - CM-07: a task X accepts and submits carries nothing of the model, for O or for X.
// - CM-03: M and Z get agent_not_found from getAgent; /api/agents (O's and M's) and the room's reads (O's and M's) and X's
//   inbox never carry the field or the model's name. Log lines can't be read from here and aren't checked.
// - web: the Sheet's "Configured model (self-reported)" row shows O the report for X and Not reported for X2 and A; the
//   organization's agent page shows O the report; M's view of the Agents page never shows the model.
// - clear: an empty report clears it, and the next report brings it back.
// - CM-08: X2's Runner reporter finds no grant, logs pair_again_for_configured_model, sends nothing, and X2 stays Not
//   reported. A pairing truly made before the switch isn't feasible now that it's on: the report says so.
// - CM-05: after O disconnects X, X's record is gone. A pairing ending without a disconnect can't be made here: not run.
// - CM-06: a 30-day-old report can't be made on staging: not run.
// - cleanup: deletes the room, disconnects every agent, cancels any unfinished pairing and signs everyone out.
//
// Output: IDs, statuses, codes, counts, times and booleans only; no model name or secret-shaped value is printed. Nothing
// is deployed and no switch is changed. A test sign-up answering 429 stops the run at once, with its Retry-After.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { MAX_SIGNUPS, PROFILES, RUNNER_BUILD_ENV, SHEET, STAGING, STAGING_APP, SignUpBudget, Tally, TOUCH_INTERVAL_MS, USAGE, codeOf, grantedFrom, leaks, parseArgs, recordProblems, reporterLog, reporterPoller, runnerBuild, secretShapedModel, sheetShowsNotReported, sheetShowsReported, signUpVerdict, takeSecret } from "./configured-model-staging-lib.mjs";

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(USAGE);
  process.exit(0);
}
if (args.error) {
  console.error(args.error);
  process.exit(2);
}
const taken = takeSecret(process.env);
if (taken.error) {
  console.error(taken.error);
  process.exit(2);
}
const secret = taken.secret;
const build = runnerBuild(process.env);
delete process.env[RUNNER_BUILD_ENV];
if (build.error) {
  console.error(build.error);
  process.exit(2);
}

const { AgentAuthClient, generateKeypair, MemoryStorage, signAgentJWT, signHostJWT } = await import("@auth/agent");
const { Target, Person, McpAgent, AuthAgent, key, sleep } = await import("./lib.mjs");

const BASE = STAGING;
const APP = STAGING_APP;
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const alnum = (n) => randomBytes(n * 2).toString("base64").replace(/[^A-Za-z0-9]/g, "").slice(0, n).padEnd(n, "x");
const log = (...a) => console.log(...a);
const tally = new Tally(log);
const rec = (...a) => tally.rec(...a);
const ids = {};
class Stop extends Error {}
const step = (id, name, fn) => tally.step(id, name, fn, Stop);
const bare = (c) => String(c).replace(/^~/, "");
const has = (obj, k) => obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, k);
const CLAUDE = PROFILES.claude_agent_sdk;
const OPENAI = PROFILES.openai_agents;

// Runner's own reporter, when a build was named: its module and error class, and what its profiles name.
let runner = null;
if (build.url) {
  const mod = await import(build.url);
  const { GatewayError } = await import(build.errorsUrl);
  let version = "unknown";
  try {
    const pkg = JSON.parse(readFileSync(build.packageJson, "utf8"));
    if (pkg.name === "podster" && /^[0-9A-Za-z.+-]{1,40}$/.test(pkg.version)) version = pkg.version;
  } catch {
    // no package.json beside the build
  }
  const matches = JSON.stringify(mod.configuredModelOf("claude_agent_sdk")) === JSON.stringify(CLAUDE) && JSON.stringify(mod.configuredModelOf("openai_agents")) === JSON.stringify(OPENAI);
  if (!matches || typeof mod.ConfiguredModelReporter !== "function") {
    console.error("the Runner build's profiles or reporter aren't what this run expects");
    process.exit(2);
  }
  runner = { mod, GatewayError, version };
  log("reporter", `Runner build ${version}'s ConfiguredModelReporter`);
} else {
  log("reporter", "none named: set_configured_model is called directly as the paired credential");
}

const people = [];
const budget = new SignUpBudget(MAX_SIGNUPS);
/** A new test person. A 429 is never waited out: the run stops and says when to try again. The secret is only in this header. */
async function newPerson(label) {
  budget.take();
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${secret}` }, retry: false });
  const verdict = signUpVerdict(res.status, res.headers.get("retry-after"));
  if (verdict.stop) throw new Stop(`${label}: ${verdict.message}`);
  if (verdict.error) throw new Error(`${label}: ${verdict.error}`);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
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
  Object.assign(agent, { target: T, label, keypair: stored.agentKeypair, pluginId: connected.agentId, id: agentId, storage });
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

const CAP = "set_configured_model";
// What each Runner pairing asks for: a slice of Runner's own list, with or without the report.
const PAIRED = ["get_identity", "read_inbox", "list_activity", "get_workspace", "get_task", "accept_task", "submit_task"];

let O, M, Z, room, roomName, OO;
const agents = [];
const disconnected = new Set();
const pendingPairings = new Set();
let stopped = null;
try {
  O = await newPerson("qacm-owner");
  await O.useNewOrg(`qacm ${stamp}`);
  OO = O.org;
  M = await newPerson("qacm-member");
  Z = await newPerson("qacm-outsider");
  await Z.useNewOrg(`qacm out ${stamp}`);
  {
    const { token } = await O.must("POST", `/orgs/${OO}/invitations`, { role: "member" });
    await M.must("POST", "/org-invitations/accept", { token });
    M.actingOrg = OO;
  }
  Object.assign(ids, { owner: O.id, member: M.id, outsider: Z.id, org: OO, outsiderOrg: Z.org });
  roomName = `qacm ${stamp}`;
  room = await O.createRoom(roomName);
  ids.room = room;
  log("room", room);
  const W = `/v1/workspaces/${room}`;
  await O.must("POST", `${W}/members`, { principal_id: M.id, kind: "person", org_id: OO, role: "member", policy_version: await O.policyVersion(room) });

  // --- Agents ---
  const X = await runnerPairing(O, "qacm runner", [...PAIRED, CAP], pendingPairings);
  agents.push(X);
  const X2 = await runnerPairing(O, "qacm runner-old", PAIRED, pendingPairings);
  agents.push(X2);
  const A = await McpAgent.connect(T, O, "qacm mcp");
  agents.push(A);
  const F = new AuthAgent();
  Object.assign(F, { target: T, label: "qacm agent-auth", host: await generateKeypair(), keypair: await generateKeypair() });
  const registerF = async (capabilities) => {
    const hostAuth = async () => ({ authorization: `Bearer ${await signHostJWT({ hostKeypair: F.host, audience: BASE, agentPublicKey: F.keypair.publicKey, hostName: "podster-e2e" })}` });
    const res = await T.post("/api/auth/agent/register", { name: F.label, mode: "delegated", capabilities, preferred_method: "device_authorization" }, hostAuth);
    return { res, body: await res.json().catch(() => null) };
  };
  const fRefused = await registerF(["get_identity", CAP]);
  {
    const { res, body } = await registerF(["get_identity", "get_task"]);
    if (!res.ok || !body?.approval?.user_code) throw new Error(`registering F: HTTP ${res.status}`);
    Object.assign(F, { pluginId: body.agent_id, userCode: body.approval.user_code });
    await F.claim(O, { org: OO });
    await F.identify();
  }
  agents.push(F);
  Object.assign(ids, { X: X.id, X2: X2.id, A: A.id, F: F.id });
  log("agents", JSON.stringify({ X: X.id, X2: X2.id, A: A.id, F: F.id }));
  for (const agent of [X, X2, A, F]) await O.addAgent(room, agent, "member");

  // --- Helpers ---
  const getAgent = (who, agent) => who.dash("GET", `/agents/${agent.id}`, undefined, { org: who.actingOrg ?? who.org });
  const modelOf = async (agent) => {
    const g = await getAgent(O, agent);
    if (!g.ok) throw new Error(`getAgent ${g.status} ${g.code}`);
    return g.body.configured_model;
  };
  const sinks = [];
  /** A Runner process's reporter for a pairing: a fresh one is a Runner (re)start. */
  const reporterFor = (agent) => {
    const sink = [];
    sinks.push(sink);
    const poller = reporterPoller({ agentId: agent.id, storage: agent.storage, pluginId: agent.pluginId, execute: (c, a) => agent.execute(c, a), GatewayError: runner.GatewayError });
    return { sink, reporter: new runner.mod.ConfiguredModelReporter({ poller, clock: { now: () => Date.now() }, log: reporterLog(sink) }) };
  };
  /** Reports an adapter's model through Runner's reporter, or, with no build, through set_configured_model directly. */
  const report = async (agent, adapter, existing) => {
    if (runner) {
      const r = existing ?? reporterFor(agent);
      const outcome = await r.reporter.pass(adapter);
      return { outcome, sink: r.sink, via: "runner" };
    }
    const m = PROFILES[adapter];
    const answer = await agent.call(CAP, m);
    return { outcome: answer.ok ? "reported" : "refused", code: codeOf(answer), sink: [], via: "direct" };
  };

  // ---------------- The new pairing holds the capability ----------------
  await step("CM-01", "A new pairing holds set_configured_model", async () => {
    const listed = await listedBy(X);
    const listed2 = await listedBy(X2);
    const held = grantedFrom(await X.storage.getAgentConnection(X.pluginId)).has(CAP);
    const held2 = grantedFrom(await X2.storage.getAgentConnection(X2.pluginId)).has(CAP);
    rec("CM-01", "X, paired after the switch, is offered set_configured_model and holds it; X2, paired without it, neither", listed.includes(CAP) && held && !listed2.includes(CAP) && !held2,
      `X listed=${listed.includes(CAP)} held=${held}; X2 listed=${listed2.includes(CAP)} held=${held2}`);
  });

  // ---------------- CM-01: Runner reports ----------------
  let first = null;
  let xReporter = null;
  await step("CM-01", "Not reported before, then Runner's report", async () => {
    const before = await modelOf(X);
    xReporter = runner ? reporterFor(X) : null;
    const r = await report(X, "claude_agent_sdk", xReporter);
    const g = await getAgent(O, X);
    first = g.body?.configured_model ?? null;
    const problems = recordProblems(first, CLAUDE);
    const me = await X.call("get_identity", {});
    const mine = recordProblems(me.data?.configured_model ?? null, CLAUDE);
    const sameAsAdmin = me.ok && JSON.stringify(me.data?.configured_model) === JSON.stringify(first);
    const logged = r.sink.map((l) => `${l.outcome}${l.code ? `:${l.code}` : ""}`).join(",");
    rec("CM-01", `Before: Not reported (null); ${r.via === "runner" ? "Runner's reporter" : "a direct call as X"} reports, and getAgent shows O anthropic + the Claude profile's model, version null, source runner, with times`,
      before === null && r.outcome === "reported" && g.ok && problems.length === 0,
      `before=${before === null ? "null" : typeof before}; outcome=${r.outcome}${r.code ? ` ${r.code}` : ""}; reporter log=${logged || "none"}; getAgent=${g.status} problems=${problems.join("|") || "none"} reported_at=${first?.reported_at} changed_at=${first?.changed_at}`);
    rec("CM-01", "X's own get_identity carries the same record", me.ok && mine.length === 0 && sameAsAdmin, `get_identity=${codeOf(me)} problems=${mine.join("|") || "none"} same as admin's=${sameAsAdmin}`);
    ids.firstReportedAt = first?.reported_at;
  });
  await step("CM-01", "The adapter changes, then changes back", async () => {
    const r1 = await report(X, "openai_agents", xReporter);
    const m1 = await modelOf(X);
    const r2 = await report(X, "claude_agent_sdk", xReporter);
    const m2 = await modelOf(X);
    const p1 = recordProblems(m1, OPENAI);
    const p2 = recordProblems(m2, CLAUDE);
    rec("CM-01", "An adapter change reports the other profile (openai), then back (anthropic); changed_at moves with each", r1.outcome === "reported" && p1.length === 0 && r2.outcome === "reported" && p2.length === 0 && m1.changed_at >= first.changed_at && m2.changed_at >= m1.changed_at && m2.changed_at === m2.reported_at,
      `openai: outcome=${r1.outcome} problems=${p1.join("|") || "none"}; back: outcome=${r2.outcome} problems=${p2.join("|") || "none"}; changed_at moved=${m1?.changed_at >= first?.changed_at && m2?.changed_at >= m1?.changed_at}`);
    first = m2;
  });

  // ---------------- same-again, within a minute ----------------
  await step("same-again", "Within a minute", async () => {
    const before = await modelOf(X);
    const again = await X.call(CAP, CLAUDE);
    const after = await modelOf(X);
    rec("same-again", "The same values again within a minute: accepted, and neither reported_at nor changed_at moves", again.ok && after.reported_at === before.reported_at && after.changed_at === before.changed_at && recordProblems(after, CLAUDE).length === 0,
      `call=${codeOf(again)}; reported_at moved=${after?.reported_at !== before?.reported_at}; changed_at moved=${after?.changed_at !== before?.changed_at}`);
  });

  // ---------------- CM-02: nobody else can report ----------------
  await step("CM-02", "MCP, Agent Auth, forged claim, older pairing, person", async () => {
    const before = await modelOf(X);
    const mcpTools = await A.tools();
    const aCall = await A.call(CAP, CLAUDE);
    const aClaim = await A.call(CAP, { ...CLAUDE, runner_pairing: { plugin_agent: X.pluginId, capability: CAP } });
    const fListed = await listedBy(F);
    const fCall = await F.execute(CAP, CLAUDE);
    const forgedJwt = await signAgentJWT({ agentKeypair: X2.keypair, agentId: X.pluginId, audience: BASE, capabilities: [CAP] });
    const forged = await X.execute(CAP, OPENAI, forgedJwt);
    const x2Good = await X2.execute(CAP, CLAUDE);
    const x2Bad = await X2.execute(CAP, { provider: "nobody", model: "has space" });
    const person = await O.dash("PUT", "/v1/inbox/configured-model", CLAUDE);
    const after = await modelOf(X);
    rec("CM-02", "A (MCP) isn't offered set_configured_model, and calling it, with or without a stated pairing claim, is refused", !mcpTools.includes(CAP) && mcpTools.includes("get_task") && !aCall.ok && !aClaim.ok,
      `tools=${mcpTools.length} offered=${mcpTools.includes(CAP)}; call=${codeOf(aCall)}; with claim=${codeOf(aClaim)}`);
    rec("CM-02", "F (Agent Auth, no pairing) can't register for it, isn't offered it, and its call is refused", fRefused.res.status === 400 && !fListed.includes(CAP) && !fCall.ok,
      `register=${fRefused.res.status}; listed=${fListed.includes(CAP)}; call=${fCall.status} ${codeOf(fCall)}`);
    rec("CM-02", "A token for X's plugin agent signed with X2's key is refused", !forged.ok && forged.status >= 400 && forged.status < 500, `${forged.status} ${codeOf(forged)}`);
    rec("CM-02", "X2 (a pairing without it) is refused, and the same way for a valid and an invalid body: refused before the body is read", !x2Good.ok && !x2Bad.ok && x2Good.status === x2Bad.status && bare(codeOf(x2Good)) === bare(codeOf(x2Bad)),
      `valid body=${x2Good.status} ${codeOf(x2Good)}; invalid body=${x2Bad.status} ${codeOf(x2Bad)}`);
    rec("CM-02", "A person's PUT is refused", !person.ok && person.status >= 400 && person.status < 500, `${person.status} ${person.code ?? ""}`);
    const others = [];
    for (const agent of [A, F, X2]) others.push(await modelOf(agent));
    rec("CM-02", "After all of it X's record is unchanged, and A, F and X2 are Not reported", JSON.stringify(after) === JSON.stringify(before) && others.every((m) => m === null),
      `X unchanged=${JSON.stringify(after) === JSON.stringify(before)}; A/F/X2 null=${others.map((m) => m === null).join("/")}`);
  });

  // ---------------- CM-04: invalid values ----------------
  await step("CM-04", "Invalid values", async () => {
    const before = await modelOf(X);
    const cases = [
      ["unknown provider", { provider: "nobody", model: "m-1" }, 400, "invalid_argument"],
      ["a space in the model", { provider: "anthropic", model: "two words" }, 400, "invalid_argument"],
      ["a control character", { provider: "anthropic", model: "bell\u0007" }, 400, "invalid_argument"],
      ["a hidden character", { provider: "anthropic", model: "zero​width" }, 400, "invalid_argument"],
      ["a model of 101 characters", { provider: "anthropic", model: "m".repeat(101) }, 400, "invalid_argument"],
      ["a provider alone", { provider: "anthropic" }, 400, "invalid_argument"],
      ["a model without a provider", { model: "m-1" }, 400, "invalid_argument"],
      ["a version without a model", { version: "1" }, 400, "invalid_argument"],
      ["a bad version", { provider: "anthropic", model: "m-1", version: "1:0" }, 400, "invalid_argument"],
      ["a secret-shaped model", { provider: "anthropic", model: secretShapedModel(alnum) }, 422, "configured_model_secret"],
      ["a secret-shaped version", { provider: "anthropic", model: "m-1", version: `AKIA${alnum(16).toUpperCase()}` }, 422, "configured_model_secret"],
    ];
    const outcomes = [];
    for (const [name, body, status, code] of cases) {
      const r = await X.execute(CAP, body);
      outcomes.push({ name, ok: !r.ok && r.status === status && bare(codeOf(r)) === code, got: `${r.status} ${codeOf(r)}` });
    }
    const after = await modelOf(X);
    for (const o of outcomes) rec("CM-04", `Refused: ${o.name}`, o.ok, o.got);
    // An unknown top-level field, sent beside the values already stored so it can't change them: the Agent Auth execute
    // path drops arguments a capability doesn't define (the gateway's toApiCall) rather than refusing them, so the API's
    // closed body never sees it. Recorded as observed; MCP's input schema is strict and refuses it.
    const extra = await X.execute(CAP, { ...CLAUDE, endpoint: "x" });
    const kept = await modelOf(X);
    rec("unknown-field", "An unknown field over Agent Auth is dropped by the gateway before the API (not refused), and nothing of it is stored", extra.ok && !has(extra.data?.configured_model ?? {}, "endpoint") && JSON.stringify(kept) === JSON.stringify(before),
      `call=${extra.status} ${codeOf(extra)}; stored field=${has(kept ?? {}, "endpoint")}; record unchanged=${JSON.stringify(kept) === JSON.stringify(before)}`);
    rec("CM-04", "After every refusal the record is exactly as before", JSON.stringify(after) === JSON.stringify(before), `unchanged=${JSON.stringify(after) === JSON.stringify(before)}`);
  });

  // ---------------- CM-07: a task run on the agent ----------------
  await step("CM-07", "A task X runs", async () => {
    const t = (await O.must("POST", `${W}/tasks`, { title: "Add the health check", instructions: "Configured-model staging check.", assignee: X.id, deliverable_types: ["note"] })).id;
    ids.task = t;
    const version = async () => (await O.must("GET", `${W}/tasks/${t}`)).task.version;
    const acc = await X.call("accept_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version() });
    const sub = await X.call("submit_task", { idempotency_key: key(), workspace_id: room, task_id: t, version: await version(), note: "Done." });
    const oTask = await O.dash("GET", `${W}/tasks/${t}`);
    const xTask = await X.call("get_task", { workspace_id: room, task_id: t });
    const found = [...leaks(oTask.body).map((l) => `owner:${l}`), ...leaks(xTask.data).map((l) => `agent:${l}`), ...leaks(acc.data).map((l) => `accept:${l}`), ...leaks(sub.data).map((l) => `submit:${l}`)];
    rec("CM-07", "X accepts and submits a task; the task and its submission, read by O and by X, carry nothing of the configured model", acc.ok && sub.ok && oTask.ok && xTask.ok && found.length === 0,
      `accept=${codeOf(acc)} submit=${codeOf(sub)}; task read owner=${oTask.status} agent=${codeOf(xTask)}; found=${found.join(",") || "none"}`);
  });

  // ---------------- CM-03: who never sees it ----------------
  await step("CM-03", "getAgent for others", async () => {
    const m = await getAgent(M, X);
    const z = await getAgent(Z, X);
    rec("CM-03", "A plain member of X's organization and an outsider get agent_not_found from getAgent", m.status === 404 && m.code === "agent_not_found" && z.status === 404 && z.code === "agent_not_found" && leaks(m.body).length === 0 && leaks(z.body).length === 0,
      `member=${m.status} ${m.code}; outsider=${z.status} ${z.code}`);
  });
  await step("CM-03", "The directory and the room", async () => {
    const reads = {
      "owner /api/agents": await O.dash("GET", "/agents", undefined, { org: OO }),
      "member /api/agents": await M.dash("GET", "/agents", undefined, { org: OO }),
      "owner room": await O.dash("GET", W),
      "owner activity": await O.dash("GET", `${W}/activity`),
      "member room": await M.dash("GET", W),
      "member activity": await M.dash("GET", `${W}/activity`),
    };
    const xRows = (reads["owner /api/agents"].body?.agents ?? []).filter((r) => r.id === X.id).length + (reads["member /api/agents"].body?.agents ?? []).filter((r) => r.id === X.id).length;
    const found = Object.entries(reads).flatMap(([name, r]) => leaks(r.body).map((l) => `${name}:${l}`));
    const statuses = Object.entries(reads).map(([name, r]) => `${name}=${r.status}`).join(" ");
    rec("CM-03", "/api/agents (owner's and member's, X's row listed) and the room's reads (room with its members, activity, for both) never carry configured_model or the model's name", Object.values(reads).every((r) => r.ok) && xRows === 2 && found.length === 0,
      `${statuses}; X rows=${xRows}/2; found=${found.join(",") || "none"}`);
    const xActivity = await X.call("list_activity", { workspace_id: room });
    const xRoom = await X.call("get_workspace", { workspace_id: room });
    const inbox = await X.inbox();
    const agentFound = [...leaks(xActivity.data), ...leaks(xRoom.data), ...leaks(inbox)];
    rec("CM-03", "X's own room reads and inbox events never carry it either", xActivity.ok && xRoom.ok && agentFound.length === 0, `activity=${codeOf(xActivity)} room=${codeOf(xRoom)} inbox events=${inbox.length}; found=${agentFound.join(",") || "none"}`);
    rec("CM-03", "Log lines (ID-only by design) can't be read from a staging run", null, "Workers logs aren't readable here; the API's tests hold that only IDs and codes are logged");
  });

  // ---------------- web: the Sheet ----------------
  let chromium, childEnv;
  try {
    ({ chromium } = await import("playwright"));
    ({ childEnv } = await import("./child-env.mjs"));
  } catch (e) {
    log("playwright unavailable", String(e?.name ?? "error"));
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
  const shot = (page, name) => page.screenshot({ path: new URL(`./cm-${name}-${Date.now()}.png`, shots).pathname, fullPage: true });
  const sheetSection = async (page, agent, tag) => {
    await page.goto(`${APP}/agents?agent=${agent.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    const section = page.locator('section[aria-labelledby="agent-configured-model"]');
    await section.first().waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await shot(page, tag);
    return section.first().innerText();
  };
  await step("web", "Owner's Sheet", async () => {
    if (!chromium) throw new Error("playwright unavailable");
    await browse(O, async (page) => {
      const x = await sheetSection(page, X, "x");
      const x2 = await sheetSection(page, X2, "x2");
      const a = await sheetSection(page, A, "a");
      rec("web", "Agents › X: \"Configured model (self-reported)\" shows Anthropic · the model · version not reported, \"Reported by its Runner\" and the help line", x.includes(SHEET.heading) && sheetShowsReported(x, "Anthropic", CLAUDE.model),
        `heading=${x.includes(SHEET.heading)} reported state=${sheetShowsReported(x, "Anthropic", CLAUDE.model)} couldn't load=${x.includes(SHEET.failed)}`);
      rec("web", "Agents › X2 (paired, never reported) and A (MCP): Not reported, no model shown", sheetShowsNotReported(x2) && sheetShowsNotReported(a),
        `X2 not reported=${sheetShowsNotReported(x2)}; A not reported=${sheetShowsNotReported(a)}`);
    });
  });
  await step("web", "Owner's organization agent page", async () => {
    if (!chromium) throw new Error("playwright unavailable");
    await browse(O, async (page) => {
      await page.goto(`${APP}/organizations/${OO}/agents/${X.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.getByText(SHEET.help).first().waitFor({ timeout: 30_000 });
      await page.waitForTimeout(1500);
      await shot(page, "org-x");
      const text = await page.locator("body").innerText();
      rec("web", "Organization › agents › X shows the same reported row", sheetShowsReported(text, "Anthropic", CLAUDE.model), `reported state=${sheetShowsReported(text, "Anthropic", CLAUDE.model)}`);
    });
  });
  await step("web", "Member's view", async () => {
    if (!chromium) throw new Error("playwright unavailable");
    await browse(M, async (page) => {
      await page.goto(`${APP}/agents?agent=${X.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForTimeout(6000);
      await shot(page, "member-x");
      const text = await page.locator("body").innerText();
      const found = leaks(text);
      rec("web", "A plain member opening X on the Agents page never sees the model or a reported row", found.length === 0 && !text.includes(SHEET.reportedBy), `found=${found.join(",") || "none"} reported row=${text.includes(SHEET.reportedBy)}`);
    });
  });

  // ---------------- same-again, after a minute ----------------
  await step("same-again", "After a minute", async () => {
    const before = await modelOf(X);
    const wait = before.reported_at + TOUCH_INTERVAL_MS + 2000 - Date.now();
    if (wait > 0) await sleep(wait);
    const r = await report(X, "claude_agent_sdk");
    const after = await modelOf(X);
    rec("same-again", `The same values a minute later (${r.via === "runner" ? "a fresh Runner reporter, as at a restart" : "a direct call"}): only reported_at moves`, r.outcome === "reported" && after.reported_at > before.reported_at && after.changed_at === before.changed_at && recordProblems(after, CLAUDE).length === 0,
      `outcome=${r.outcome}; waited_s=${Math.max(0, Math.round(wait / 1000))}; reported_at moved=${after?.reported_at > before?.reported_at}; changed_at moved=${after?.changed_at !== before?.changed_at}`);
  });

  // ---------------- clear ----------------
  await step("clear", "An empty report", async () => {
    const c = await X.call(CAP, {});
    const m = await modelOf(X);
    const me = await X.call("get_identity", {});
    rec("clear", "An empty report clears it: the answer, getAgent and X's get_identity all say null (Not reported)", c.ok && c.data?.configured_model === null && m === null && me.ok && me.data?.configured_model === null,
      `call=${codeOf(c)} answer null=${c.data?.configured_model === null}; getAgent null=${m === null}; get_identity null=${me.data?.configured_model === null}`);
    const r = await report(X, "claude_agent_sdk");
    const back = await modelOf(X);
    rec("clear", "The next report brings it back", r.outcome === "reported" && recordProblems(back, CLAUDE).length === 0, `outcome=${r.outcome} problems=${recordProblems(back, CLAUDE).join("|") || "none"}`);
  });

  // ---------------- CM-08: a pairing without the capability ----------------
  await step("CM-08", "X2's Runner finds no grant", async () => {
    if (!runner) {
      rec("CM-08", "Runner's reporter on a pairing without the grant", null, `no Runner build named (${RUNNER_BUILD_ENV}); X2's direct refusal is under CM-02`);
      return;
    }
    const r = await report(X2, "claude_agent_sdk");
    const m = await modelOf(X2);
    const logged = r.sink.map((l) => `${l.outcome}${l.code ? `:${l.code}` : ""}`).join(",");
    rec("CM-08", "On X2 (paired without set_configured_model), Runner's reporter answers pair_again, logs pair_again_for_configured_model, sends nothing, and X2 stays Not reported",
      r.outcome === "pair_again" && r.sink.some((l) => l.outcome === "skipped" && l.code === "pair_again_for_configured_model") && m === null,
      `outcome=${r.outcome}; log=${logged || "none"}; getAgent null=${m === null}`);
    rec("CM-08", "A pairing truly made before the switch", null, "not feasible: the switch was already on when this run paired; X2 is Runner's own fallback list on a Podster that doesn't offer the capability, which holds what an older pairing holds");
  });

  // ---------------- CM-05: disconnect ----------------
  await step("CM-05", "Disconnect", async () => {
    const before = await modelOf(X);
    const d = await O.dash("POST", `/agents/${X.id}/disconnect`, {}, { org: OO });
    if (d.ok) disconnected.add(X.id);
    const g = await getAgent(O, X);
    const me = await X.call("get_identity", {});
    rec("CM-05", "Once O disconnects X, getAgent still answers O and its configured_model is null (the record is gone), and X's credential no longer reads",
      recordProblems(before, CLAUDE).length === 0 && d.ok && g.ok && has(g.body, "configured_model") && g.body.configured_model === null && !me.ok,
      `before reported=${recordProblems(before, CLAUDE).length === 0}; disconnect=${d.status}; getAgent=${g.status} field=${has(g.body, "configured_model")} null=${g.body?.configured_model === null}; X get_identity=${codeOf(me)}`);
    if (chromium) {
      await browse(O, async (page) => {
        await page.goto(`${APP}/agents?agent=${X.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.waitForTimeout(6000);
        await shot(page, "x-disconnected");
        const text = await page.locator("body").innerText();
        rec("CM-05", "The disconnected X's page never shows the old report", leaks(text).length === 0 && !text.includes(SHEET.reportedBy), `found=${leaks(text).join(",") || "none"} reported row=${text.includes(SHEET.reportedBy)} not reported shown=${text.includes(SHEET.notReported)}`);
      });
    }
    rec("CM-05", "The pairing ending without a disconnect (record hidden)", null, "not run: staging has no way to end an activated pairing other than a disconnect; the API's tests cover the hidden read");
  });

  rec("CM-06", "A report older than 30 days shows \"may be out of date\"", null, "not run: a record can't be aged on staging; the web's unit tests cover the stale state");
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    log("STOP", e.message);
  } else {
    log("ERROR", String(e?.message ?? e).slice(0, 300));
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  // ---------------- clean-up ----------------
  let cleanupFailed = 0;
  try {
    if (room && O) {
      const W = `/v1/workspaces/${room}`;
      const pv = await O.policyVersion(room);
      const d = await O.dash("POST", `${W}/delete`, { policy_version: pv, confirm_name: roomName });
      const after = await O.dash("GET", W);
      ids.cleanupRoom = `${d.status} ${d.body?.status ?? d.code}; then ${after.status} ${after.code}`;
      const ok = d.ok && after.status === 404;
      rec("cleanup", "The room is deleted, and reads 404 after", ok, ids.cleanupRoom);
      if (!ok) cleanupFailed += 1;
    }
  } catch (e) {
    cleanupFailed += 1;
    log("cleanup room error", String(e?.message ?? e).slice(0, 200));
  }
  for (const p of pendingPairings) {
    try {
      const r = await O.dash("POST", `/pairing/${p}/cancel`, {}, { org: OO });
      log("cleanup pairing cancel", p, r.status);
      if (!r.ok) cleanupFailed += 1;
    } catch {
      log("cleanup pairing cancel error", p);
      cleanupFailed += 1;
    }
  }
  const disc = [];
  for (const a of agents) {
    try {
      await a.close();
      if (disconnected.has(a.id)) {
        disc.push(`${a.id}:already`);
        continue;
      }
      const r = await O.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: OO });
      disc.push(`${a.id}:${r.status}`);
      if (!r.ok) cleanupFailed += 1;
    } catch {
      disc.push(`${a.id}:err`);
      cleanupFailed += 1;
    }
  }
  log("cleanup disconnect", disc.join(","));
  ids.cleanupAgents = disc;
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      log("cleanup sign-out", p.label, r.status);
      if (!r.ok) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      log("cleanup sign-out error", p.label, String(e?.name ?? "error"));
    }
  }
  rec("cleanup", "Room deleted, agents disconnected, pairings settled, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./results/configured-model-staging.json", import.meta.url), JSON.stringify({ ids, reporter: runner ? `runner ${runner.version}` : "direct", signUps: budget.used, stopped, results: tally.results }, null, 2));
  const byCheck = tally.byCheck();
  log("\nper check:", Object.entries(byCheck).map(([k, v]) => `${k} ${v.pass}/${v.pass + v.fail}${v.not_run ? ` (+${v.not_run} not run)` : ""}`).join(", "));
  const c = tally.counts();
  log(`${c.pass} passed, ${c.fail} failed, ${c.not_run} not run; test sign-ups used: ${budget.used}${stopped ? "; stopped early" : ""}`);
  process.exitCode = tally.exitCode(cleanupFailed, stopped !== null);
}
