// Staging check of A2A credential rotation (ruling 122, the token; ruling 124, the signing secret) and of F-13's
// `setup.grants` (ruling 126), after PRs 1306, 1309 and 1310 were deployed. The report is
// docs/a2a-rotation-staging-report.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node a2a-rotation-staging.mjs
//
// It uses the deployed test A2A server (e2e/a2a-test-server, `podster-a2a-test-staging`) and never deploys it: when its
// `/ready` isn't ready, or its key check doesn't match this run's RUN_KEY, the run stops before anything is made. A run's
// signing secret reaches the server sealed inside the endpoint's bearer token (a2a-test-server/seal.mjs), and the server
// is stateless, so the run steers it by what it seals: a bearer sealed with an expiry the server soon refuses (401) stands
// for an "old" token the endpoint stops accepting, and a bearer sealing the staged secret stands for an endpoint that has
// switched to it.
//
// People: two takes of staging's test sign-up. O makes an organization (so is its admin) and two rooms; M is a plain
// member of that organization. O links every agent, each a real MCP client over the gateway's /mcp.
//
// - version: staging carries the three PRs (the deployed tool descriptions name next_secret and grants; the web shows
//   the rotation controls).
// - token (ruling 122), agent T: stage a next token; refusals; the current token keeps working while one is staged; once
//   the endpoint refuses the current one (401) Podster resends with the staged one, which is promoted; afterwards only it
//   is sent. Explicit promote, withdraw, the 7-day window, who may rotate. Expiry after 7 days can't be waited for.
// - secret (ruling 124), agent S: stage (shown once), never shown again; 409 rotation_pending both ways; the current
//   secret keeps signing; once the endpoint answers only under the staged one, Podster re-signs, resends and promotes it;
//   withdraw; stage again; explicit promote.
// - nudge, agent N: a nudge endpoint's staged secret isn't promoted by a challenge the endpoint can't answer. A proved
//   rotation that keeps the opt-in needs an endpoint that answers verifyEndpoint, which the test server doesn't: not run.
// - web: the A2A endpoint section on Agents and on Organization › agent for O; absent from the room's Team › Manage
//   access; absent for M.
// - F-13 (ruling 126), a second room with a managed podsterdev repository and agents P and Q: setup.grants is absent with
//   no grant, lists only the caller's own live merge grants, never another agent's, and drops a lapsed grant. A deploy grant
//   needs a public room (release_needs_public_room), and the run's rooms stay private, so that part is "not run".
// - cleanup: deletes both rooms, each endpoint, disconnects every agent and signs everyone out. The managed repository
//   stays on GitHub (the product has no delete); its name is printed for the owner.
//
// Output: IDs, statuses, codes, counts, times and booleans only. Every token, secret, bearer, cookie and key is checked
// absent from the output at the end. Nothing is deployed and no switch or secret is changed.
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node a2a-rotation-staging.mjs

Checks A2A token rotation (ruling 122), signing-secret rotation (ruling 124) and F-13's setup.grants (ruling 126)
against staging, with two new test people (at most 3 sign-up attempts; a 429 stops the run), agents they link, the
deployed test A2A server (never deployed by this script; the run stops if it isn't ready) and one managed podsterdev
repository, which stays on GitHub afterwards. RUN_KEY is read from ~/.config/podster/a2a-test-run.key, or the file
PODSTER_A2A_TEST_KEY_FILE names, which must be mode 600. Web checks use Playwright with child-env.mjs's environment.
It deletes its rooms and endpoints, disconnects its agents and signs its people out. Output: IDs, statuses, codes,
counts, times and booleans only.

Exit 0 when every check that ran passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an
argument, a missing sign-up secret or an unusable RUN_KEY file.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`a2a-rotation-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
  process.exit(2);
}
const signupSecret = (process.env.PODSTER_E2E_SIGNUP_SECRET ?? "").trim();
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!signupSecret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}
const keyFile = process.env.PODSTER_A2A_TEST_KEY_FILE ?? join(homedir(), ".config/podster/a2a-test-run.key");
delete process.env.PODSTER_A2A_TEST_KEY_FILE;
let keyHex;
try {
  if ((statSync(keyFile).mode & 0o077) !== 0) throw new Error("RUN_KEY file must be readable by its owner only (mode 600)");
  keyHex = readFileSync(keyFile, "utf8").trim();
  if (!/^[0-9a-f]{64}$/.test(keyHex)) throw new Error("RUN_KEY file doesn't hold 64 hex characters");
} catch (error) {
  console.error(String(error?.message ?? error).replace(keyFile, "the RUN_KEY file"));
  process.exit(2);
}

// Everything written to stdout and stderr, so the end can check no credential reached it.
const written = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return write(chunk, ...rest);
  };
}
const secrets = new Set([signupSecret, keyHex]);
const secret = (value) => {
  if (typeof value === "string" && value.length >= 8) secrets.add(value);
  return value;
};

const { keyCheck, runKey, seal, sign } = await import("./a2a-test-server/seal.mjs");
const { Target, Person, McpAgent, key, sleep } = await import("./lib.mjs");
const { codeOf } = await import("./ideas-919-staging-lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const SERVER = "https://podster-a2a-test-staging.podster-dev.workers.dev";
const DAY = 24 * 60 * 60 * 1000;
const OVERLAP_MS = 7 * DAY;
const MAX_SIGNUPS = 3;
/** How long the "old" token stays acceptable to the test server, from when it's sealed. */
const OLD_TOKEN_LIFE_S = 300;
const runKeyValue = await runKey(keyHex);
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const log = (...a) => console.log(...a);
const nowS = () => Math.floor(Date.now() / 1000);
const has = (obj, k) => obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, k);

// ---- results ----
const CHECKS = ["version", "token", "secret", "nudge", "web", "F-13", "cleanup"];
const results = [];
const rec = (id, name, pass, detail = "") => {
  const state = pass === null ? "not_run" : pass ? "pass" : "fail";
  results.push({ id, name, state, detail });
  log(`${state === "not_run" ? "NOT RUN" : state === "pass" ? "PASS" : "FAIL"} ${id} ${name} :: ${detail}`);
};
class Stop extends Error {}
const step = async (id, name, fn) => {
  try {
    await fn();
  } catch (error) {
    if (error instanceof Stop) throw error;
    rec(id, name, false, `error: ${String(error?.message ?? error).slice(0, 200)}`);
  }
};

/** Whether any credential this run holds appears in `value`, by count only. */
const leakCount = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return [...secrets].filter((s) => text.includes(s)).length;
};
/** Fields a read must never carry. */
const SECRET_KEYS = ["token", "next_token", "signing_secret", "next_signing_secret", "token_sealed", "next_token_sealed", "next_secret_sealed"];
const secretKeys = (value) => {
  const found = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      for (const [k, inner] of Object.entries(v)) {
        if (SECRET_KEYS.includes(k) && !found.includes(k)) found.push(k);
        walk(inner);
      }
    }
  };
  walk(value);
  return found;
};
const nearOverlap = (expiresAt) => Number.isSafeInteger(expiresAt) && Math.abs(expiresAt - (Date.now() + OVERLAP_MS)) < 15 * 60_000;

// ---- people ----
const people = [];
let signUps = 0;
async function newPerson(label) {
  if (signUps >= MAX_SIGNUPS) throw new Stop(`sign-up budget of ${MAX_SIGNUPS} spent`);
  signUps += 1;
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${signupSecret}` }, retry: false });
  if (res.status === 429) {
    const after = res.headers.get("retry-after");
    throw new Stop(`${label}: test sign-up refused 429; Retry-After ${/^\d+$/.test(after ?? "") ? `${after}s` : "absent"}`);
  }
  if (res.status !== 200) throw new Stop(`${label}: test sign-up answered ${res.status}`);
  const cookie = secret(res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; "));
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

// ---- agents and endpoints ----
const agents = [];
const disconnected = new Set();
async function newAgent(owner, label) {
  const agent = await McpAgent.connect(T, owner, label);
  secret(agent.accessToken());
  agents.push(agent);
  return agent;
}
/** A bearer the test server accepts until `lifeS` from now, holding signing secret `s`. */
const bearer = async (s, lifeS = 3000) => secret(await seal(runKeyValue, { s, x: nowS() + lifeS }));
/** One signed GetTask straight to the test server with this bearer and secret: its HTTP status. */
async function serverSays(bearerValue, signingSecret) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: "probe:1", method: "GetTask", params: { id: "rt.o.0.n.000000000000" } });
  const res = await fetch(`${SERVER}/a2a`, { method: "POST", redirect: "manual", headers: { "content-type": "application/json", authorization: `Bearer ${bearerValue}`, "x-podster-signature": await sign(signingSecret, nowS(), body) }, body });
  await res.arrayBuffer();
  return res.status;
}

let O, M, OO, room, roomName, repoRoom, repoRoomName, repoName;
let stopped = null;
const W = () => `/v1/workspaces/${room}`;
/** The owner's endpoint read and set, through the gateway's /api/agents proxy the web uses. */
const ownerRead = (agent) => O.dash("GET", `/agents/${agent.id}/a2a-endpoint`, undefined, { org: OO });
const ownerSet = (agent, body) => O.dash("PUT", `/agents/${agent.id}/a2a-endpoint`, body, { org: OO });
const agentRead = async (agent) => (await agent.call("get_a2a_endpoint", {})).data ?? null;
const endpointOf = (read) => (read?.body && has(read.body, "endpoint") ? read.body.endpoint : read?.body);

async function task(assignee, title) {
  return (await O.must("POST", `${W()}/tasks`, { title, instructions: "A2A rotation staging check.", assignee: assignee.id, deliverable_types: ["note"] })).id;
}
async function statusUntil(t, done, minutes) {
  const deadline = Date.now() + minutes * 60_000;
  for (;;) {
    const read = await O.must("GET", `${W()}/tasks/${t}`);
    if (done(read) || Date.now() > deadline) return read;
    await sleep(5_000);
  }
}
const statusOf = (read) => read?.task?.status;
const fromRemote = (read, type) => read?.history?.some((h) => h.type === type && h.origin === "a2a_remote");

// ======================================================================================================================
try {
  // ---------------- the test server ----------------
  const ready = await (await fetch(`${SERVER}/ready`)).json().catch(() => ({}));
  const same = ready?.key_check === (await keyCheck(keyHex));
  rec("version", "The deployed test A2A server is ready, with the same RUN_KEY as this run", ready?.ready === true && same, `ready=${ready?.ready} same key=${same}`);
  if (ready?.ready !== true || !same) throw new Stop("the test A2A server isn't deployed and ready with this RUN_KEY; not deploying it");
  {
    const unsigned = await fetch(`${SERVER}/a2a`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    await unsigned.arrayBuffer();
    rec("version", "It refuses a request with no bearer or signature", unsigned.status === 401, `HTTP ${unsigned.status}`);
  }

  // ---------------- people, rooms, agents ----------------
  O = await newPerson("qarot-owner");
  await O.useNewOrg(`qarot ${stamp}`);
  OO = O.org;
  M = await newPerson("qarot-member");
  {
    const { token } = await O.must("POST", `/orgs/${OO}/invitations`, { role: "member" });
    secret(token);
    await M.must("POST", "/org-invitations/accept", { token });
    M.actingOrg = OO;
  }
  roomName = `qarot ${stamp}`;
  room = await O.createRoom(roomName);
  log("room", room);
  const TA = await newAgent(O, "qarot token");
  const SA = await newAgent(O, "qarot secret");
  const NA = await newAgent(O, "qarot nudge");
  for (const a of [TA, SA, NA]) await O.addAgent(room, a, "guest");
  log("agents", JSON.stringify({ token: TA.id, secret: SA.id, nudge: NA.id }));

  // ---------------- version: the deployed tools and the endpoint read carry the three PRs ----------------
  await step("version", "Deployed tool descriptions", async () => {
    const tools = (await TA.client.listTools()).tools;
    const desc = (name) => tools.find((t) => t.name === name)?.description ?? "";
    const setDesc = desc("set_a2a_endpoint");
    const wsDesc = desc("get_workspace");
    rec("version", "set_a2a_endpoint names next_token and next_secret (PR 1306), get_workspace names grants (PR 1310)", /next_token/.test(setDesc) && /next_secret/.test(setDesc) && /grants/.test(wsDesc),
      `next_token=${/next_token/.test(setDesc)} next_secret=${/next_secret/.test(setDesc)} grants=${/grants/.test(wsDesc)}`);
  });

  // ---------------- token rotation (ruling 122) ----------------
  const tokenFlow = async () => {
    const url = `${SERVER}/a2a`;
    const first = await TA.call("set_a2a_endpoint", { url });
    if (!first.ok) throw new Error(`set_a2a_endpoint: ${codeOf(first)}`);
    const sT = secret(first.data.signing_secret);
    const version = first.data.version;
    const oldToken = await bearer(sT, OLD_TOKEN_LIFE_S);
    const oldExpiresAt = Date.now() + OLD_TOKEN_LIFE_S * 1000;
    const set1 = await TA.call("set_a2a_endpoint", { url, token: oldToken });
    rec("token", "The endpoint holds a current token (sealed bearer), same version, no secret in the answer", set1.ok && set1.data?.token_state === "stored" && set1.data?.version === version && !has(set1.data, "signing_secret") && leakCount(set1.data) === 0,
      `set=${codeOf(set1)} token_state=${set1.data?.token_state} same version=${set1.data?.version === version}`);

    // Stage, as O (an admin of the agent's organization).
    const newToken = await bearer(sT);
    const staged = await ownerSet(TA, { url, next_token: newToken });
    const st = staged.body;
    rec("token", "O stages a next token: 200, next_token_state stored, next_expires_at about 7 days out, version kept, neither token returned",
      staged.ok && st?.next_token_state === "stored" && st?.token_state === "stored" && nearOverlap(st?.next_expires_at) && st?.version === version && leakCount(st) === 0 && secretKeys(st).length === 0,
      `${staged.status} ${staged.code ?? ""} next=${st?.next_token_state} current=${st?.token_state} window_days=${st?.next_expires_at ? ((st.next_expires_at - Date.now()) / DAY).toFixed(3) : "none"} leaks=${leakCount(st)} keys=${secretKeys(st).join("|") || "none"}`);
    const agentView = await agentRead(TA);
    const ownerView = endpointOf(await ownerRead(TA));
    rec("token", "Both reads (the agent's get_a2a_endpoint, O's) show the staged state and never a token", agentView?.next_token_state === "stored" && ownerView?.next_token_state === "stored" && leakCount([agentView, ownerView]) === 0 && secretKeys([agentView, ownerView]).length === 0,
      `agent=${agentView?.next_token_state} owner=${ownerView?.next_token_state} leaks=${leakCount([agentView, ownerView])}`);

    // Refusals while staged.
    const both = await ownerSet(TA, { url, token: await bearer(sT), next_token: await bearer(sT) });
    const promoteWithToken = await ownerSet(TA, { url, token: await bearer(sT), promote_next: true });
    const otherUrl = await ownerSet(TA, { url: `${SERVER}/a2a/slow`, next_token: await bearer(sT) });
    const secretWhileToken = await ownerSet(TA, { url, next_secret: "stage" });
    const member = await M.dash("PUT", `/agents/${TA.id}/a2a-endpoint`, { url, next_token: await bearer(sT) }, { org: OO });
    rec("token", "token and next_token together: 400 invalid_argument", both.status === 400 && both.code === "invalid_argument", `${both.status} ${both.code}`);
    rec("token", "promote_next with token: 400 invalid_argument", promoteWithToken.status === 400 && promoteWithToken.code === "invalid_argument", `${promoteWithToken.status} ${promoteWithToken.code}`);
    rec("token", "next_token with a different URL (a new registration): 400 invalid_argument", otherUrl.status === 400 && otherUrl.code === "invalid_argument", `${otherUrl.status} ${otherUrl.code}`);
    rec("token", "Staging a secret while a token is staged: 409 rotation_pending", secretWhileToken.status === 409 && secretWhileToken.code === "rotation_pending" && !has(secretWhileToken.body ?? {}, "next_signing_secret"),
      `${secretWhileToken.status} ${secretWhileToken.code}`);
    rec("token", "A plain member of the agent's organization can't rotate it", !member.ok && member.status >= 400 && member.status < 500, `${member.status} ${member.code}`);
    const afterRefusals = endpointOf(await ownerRead(TA));
    rec("token", "After the refusals the staged token, the current token and the URL are as before", afterRefusals?.next_token_state === "stored" && afterRefusals?.token_state === "stored" && afterRefusals?.url === url && afterRefusals?.version === version,
      `next=${afterRefusals?.next_token_state} current=${afterRefusals?.token_state} same url=${afterRefusals?.url === url}`);

    // The current token keeps working while one is staged.
    const tA = await task(TA, "Rotation: old token");
    const aAccepted = await statusUntil(tA, (r) => statusOf(r) !== "offered", 5);
    const midway = endpointOf(await ownerRead(TA));
    const aDone = await statusUntil(tA, (r) => statusOf(r) === "submitted" || Date.now() > oldExpiresAt - 10_000, 6);
    const afterA = endpointOf(await ownerRead(TA));
    const beforeOldExpired = Date.now() < oldExpiresAt;
    rec("token", "Overlap, old token: with a token staged, an offer is accepted and read back under the current token, and the staged one stays staged",
      statusOf(aAccepted) === "accepted" && fromRemote(aAccepted, "task.accepted") && midway?.next_token_state === "stored" && midway?.consecutive_failures === 0,
      `accepted=${statusOf(aAccepted)} origin a2a_remote=${fromRemote(aAccepted, "task.accepted")}; staged after accept=${midway?.next_token_state} failures=${midway?.consecutive_failures}; then status=${statusOf(aDone)} staged=${afterA?.next_token_state} before old token's expiry=${beforeOldExpired}`);

    // The endpoint stops accepting the old token: the test server refuses its bearer once its sealed expiry passes.
    const wait = oldExpiresAt + 15_000 - Date.now();
    if (wait > 0) await sleep(wait);
    const oldRefused = await serverSays(oldToken, sT);
    const newTakes = await serverSays(newToken, sT);
    rec("token", "The endpoint now refuses the old token (401) and accepts the staged one (200), asked directly", oldRefused === 401 && newTakes === 200, `old=${oldRefused} new=${newTakes}`);
    const tB = await task(TA, "Rotation: new token");
    const bAccepted = await statusUntil(tB, (r) => statusOf(r) !== "offered", 5);
    const promoted = endpointOf(await ownerRead(TA));
    rec("token", "Overlap, new token: the refused send is resent once with the staged token, accepted, and that promotes it (next_token_state none, no failure counted)",
      statusOf(bAccepted) === "accepted" && fromRemote(bAccepted, "task.accepted") && promoted?.next_token_state === "none" && promoted?.token_state === "stored" && promoted?.consecutive_failures === 0 && promoted?.enabled === true && promoted?.next_expires_at == null,
      `accepted=${statusOf(bAccepted)}; next=${promoted?.next_token_state} current=${promoted?.token_state} failures=${promoted?.consecutive_failures} enabled=${promoted?.enabled} next_expires_at=${promoted?.next_expires_at ?? "null"}${afterA?.next_token_state === "none" ? " (promoted already during the first task's read-back)" : ""}`);
    const bDone = await statusUntil(tB, (r) => statusOf(r) === "submitted", 5);
    const settled = endpointOf(await ownerRead(TA));
    rec("token", "Old token retired: later sends go with the promoted token only (the read-back completes and no failure is counted, though the old one would be refused)",
      statusOf(bDone) === "submitted" && fromRemote(bDone, "task.submitted") && settled?.consecutive_failures === 0 && settled?.enabled === true,
      `status=${statusOf(bDone)} failures=${settled?.consecutive_failures} enabled=${settled?.enabled}`);

    // Explicit promote and withdraw, as the agent itself (its recorded linker).
    const t3 = await bearer(sT);
    const s3 = await TA.call("set_a2a_endpoint", { url, next_token: t3 });
    const p3 = await TA.call("set_a2a_endpoint", { url, promote_next: true });
    rec("token", "The agent itself stages a token and promotes it with promote_next: staged, then next_token_state none",
      s3.ok && s3.data?.next_token_state === "stored" && p3.ok && p3.data?.next_token_state === "none" && p3.data?.token_state === "stored" && leakCount([s3.data, p3.data]) === 0,
      `stage=${codeOf(s3)} ${s3.data?.next_token_state}; promote=${codeOf(p3)} ${p3.data?.next_token_state}`);
    const nothing = await ownerSet(TA, { url, promote_next: true });
    rec("token", "promote_next with nothing staged: 400 invalid_argument", nothing.status === 400 && nothing.code === "invalid_argument", `${nothing.status} ${nothing.code}`);
    const s4 = await ownerSet(TA, { url, next_token: await bearer(sT) });
    const s5 = await ownerSet(TA, { url, next_token: await bearer(sT) });
    const w4 = await ownerSet(TA, { url, next_token: null });
    rec("token", "Staging again replaces the staged one (still one staged); next_token null withdraws it and the current one stays",
      s4.ok && s5.ok && s5.body?.next_token_state === "stored" && w4.ok && w4.body?.next_token_state === "none" && w4.body?.token_state === "stored",
      `stage=${s4.status} again=${s5.status} ${s5.body?.next_token_state}; withdraw=${w4.status} next=${w4.body?.next_token_state} current=${w4.body?.token_state}`);
    const tC = await task(TA, "Rotation: after promote");
    const cAccepted = await statusUntil(tC, (r) => statusOf(r) !== "offered", 5);
    const cEnd = endpointOf(await ownerRead(TA));
    rec("token", "After the explicit promote and the withdraw, sends still work with the current token", statusOf(cAccepted) === "accepted" && cEnd?.consecutive_failures === 0, `accepted=${statusOf(cAccepted)} failures=${cEnd?.consecutive_failures}`);
    rec("token", "A staged token not promoted within 7 days is dropped and the current one stays", null, "not run: a staged token can't be aged 7 days on staging; next_expires_at was checked at 7 days, and crates/egress and a2a-endpoint.spec.ts cover the drop");
    return { url };
  };

  // ---------------- signing-secret rotation (ruling 124) ----------------
  const secretFlow = async () => {
    const url = `${SERVER}/a2a`;
    const first = await SA.call("set_a2a_endpoint", { url });
    if (!first.ok) throw new Error(`set_a2a_endpoint: ${codeOf(first)}`);
    const s1 = secret(first.data.signing_secret);
    const version = first.data.version;
    const set1 = await SA.call("set_a2a_endpoint", { url, token: await bearer(s1) });
    if (!set1.ok) throw new Error(`token: ${codeOf(set1)}`);

    // Stage: shown once.
    const staged = await ownerSet(SA, { url, next_secret: "stage" });
    const s2 = secret(staged.body?.next_signing_secret);
    rec("secret", "O stages a next secret: 200, shown once as next_signing_secret (a new a2asec_ value), next_secret_state staged, about 7 days, version kept",
      staged.ok && /^a2asec_[0-9a-f]{64}$/.test(s2 ?? "") && s2 !== s1 && staged.body?.next_secret_state === "staged" && nearOverlap(staged.body?.next_secret_expires_at) && staged.body?.version === version && !has(staged.body, "signing_secret"),
      `${staged.status} ${staged.code ?? ""} shown=${typeof s2 === "string"} new=${s2 !== s1} state=${staged.body?.next_secret_state} window_days=${staged.body?.next_secret_expires_at ? ((staged.body.next_secret_expires_at - Date.now()) / DAY).toFixed(3) : "none"}`);
    const reads = [await agentRead(SA), endpointOf(await ownerRead(SA)), (await O.dash("GET", `/agents/${SA.id}/a2a-endpoint/nudge`, undefined, { org: OO })).body];
    const kept = await ownerSet(SA, { url });
    rec("secret", "Never returned again: the agent's read, O's read, O's nudge view and a later set carry no secret and no secret field",
      reads[0]?.next_secret_state === "staged" && reads[1]?.next_secret_state === "staged" && kept.ok && leakCount([reads, kept.body]) === 0 && secretKeys([reads, kept.body]).length === 0,
      `agent=${reads[0]?.next_secret_state} owner=${reads[1]?.next_secret_state} set=${kept.status}; leaks=${leakCount([reads, kept.body])} keys=${secretKeys([reads, kept.body]).join("|") || "none"}`);

    // One rotation at a time, and the other refusals.
    const tokenWhileSecret = await ownerSet(SA, { url, next_token: await bearer(s1) });
    const withRotate = await ownerSet(SA, { url, next_secret: "stage", rotate_secret: true });
    const withPromoteNext = await ownerSet(SA, { url, next_secret: "promote", promote_next: true });
    const newUrl = await ownerSet(SA, { url: `${SERVER}/a2a/slow`, next_secret: "stage" });
    rec("secret", "A second rotation, a token staged while the secret is staged: 409 rotation_pending", tokenWhileSecret.status === 409 && tokenWhileSecret.code === "rotation_pending", `${tokenWhileSecret.status} ${tokenWhileSecret.code}`);
    rec("secret", "next_secret with rotate_secret, with promote_next, or with a new URL: 400 invalid_argument each",
      [withRotate, withPromoteNext, newUrl].every((r) => r.status === 400 && r.code === "invalid_argument"), [withRotate, withPromoteNext, newUrl].map((r) => `${r.status} ${r.code}`).join("; "));
    const still = endpointOf(await ownerRead(SA));
    rec("secret", "After the refusals the staged secret is still staged, with no token staged and the URL unchanged", still?.next_secret_state === "staged" && still?.next_token_state === "none" && still?.url === url, `secret=${still?.next_secret_state} token=${still?.next_token_state}`);

    // The current secret keeps signing while one is staged.
    const tA = await task(SA, "Secret rotation: current secret");
    const aAccepted = await statusUntil(tA, (r) => statusOf(r) !== "offered", 5);
    const midway = endpointOf(await ownerRead(SA));
    rec("secret", "Overlap: with a secret staged, Podster still signs with the current one, accepted, and the staged one stays staged",
      statusOf(aAccepted) === "accepted" && fromRemote(aAccepted, "task.accepted") && midway?.next_secret_state === "staged" && midway?.consecutive_failures === 0,
      `accepted=${statusOf(aAccepted)} staged=${midway?.next_secret_state} failures=${midway?.consecutive_failures}`);
    await statusUntil(tA, (r) => statusOf(r) === "submitted", 5);

    // The endpoint switches to the staged secret: a bearer sealing it, set as the token directly (which keeps the staged secret).
    const switched = await ownerSet(SA, { url, token: await bearer(s2) });
    rec("secret", "Replacing the token directly keeps the staged secret (no rotation of the token is staged)", switched.ok && switched.body?.next_secret_state === "staged" && switched.body?.token_state === "stored",
      `${switched.status} ${switched.code ?? ""} secret=${switched.body?.next_secret_state}`);
    const probeOld = await serverSays(await bearer(s2), s1);
    const probeNew = await serverSays(await bearer(s2), s2);
    rec("secret", "The endpoint now refuses a request signed with the current secret (401) and accepts one signed with the staged one (200), asked directly", probeOld === 401 && probeNew === 200, `current=${probeOld} staged=${probeNew}`);
    const tB = await task(SA, "Secret rotation: answered under the staged secret");
    const bAccepted = await statusUntil(tB, (r) => statusOf(r) !== "offered", 5);
    const promoted = endpointOf(await ownerRead(SA));
    rec("secret", "The 401 is answered: Podster re-signs under the staged secret, resends once, it's accepted, and that promotes it (next_secret_state none, no failure counted)",
      statusOf(bAccepted) === "accepted" && fromRemote(bAccepted, "task.accepted") && promoted?.next_secret_state === "none" && promoted?.consecutive_failures === 0 && promoted?.enabled === true && promoted?.version === version,
      `accepted=${statusOf(bAccepted)} secret=${promoted?.next_secret_state} failures=${promoted?.consecutive_failures} enabled=${promoted?.enabled} same version=${promoted?.version === version}`);
    const bDone = await statusUntil(tB, (r) => statusOf(r) === "submitted", 5);
    const settled = endpointOf(await ownerRead(SA));
    rec("secret", "Old secret retired: the read-back completes signed with the promoted secret, with no failure counted", statusOf(bDone) === "submitted" && settled?.consecutive_failures === 0, `status=${statusOf(bDone)} failures=${settled?.consecutive_failures}`);

    // Withdraw, stage again, explicit promote.
    const s3 = await ownerSet(SA, { url, next_secret: "stage" });
    secret(s3.body?.next_signing_secret);
    const w3 = await ownerSet(SA, { url, next_secret: "withdraw" });
    const w3again = await ownerSet(SA, { url, next_secret: "withdraw" });
    const pNothing = await ownerSet(SA, { url, next_secret: "promote" });
    rec("secret", "Withdraw drops the staged secret (none); withdraw or promote with nothing staged is 400 invalid_argument",
      s3.ok && w3.ok && w3.body?.next_secret_state === "none" && !has(w3.body, "next_signing_secret") && w3again.status === 400 && w3again.code === "invalid_argument" && pNothing.status === 400 && pNothing.code === "invalid_argument",
      `stage=${s3.status} withdraw=${w3.status} ${w3.body?.next_secret_state}; again=${w3again.status} ${w3again.code}; promote=${pNothing.status} ${pNothing.code}`);
    const s4 = await ownerSet(SA, { url, next_secret: "stage" });
    const v4 = secret(s4.body?.next_signing_secret);
    const s5 = await SA.call("set_a2a_endpoint", { url, next_secret: "stage" });
    const v5 = secret(s5.data?.next_signing_secret);
    rec("secret", "Staging again (here by the agent itself) replaces the staged secret with a new one, shown once", s4.ok && s5.ok && typeof v5 === "string" && v5 !== v4 && s5.data?.next_secret_state === "staged", `first=${s4.status} again=${codeOf(s5)} different=${v5 !== v4}`);
    const tok5 = await ownerSet(SA, { url, token: await bearer(v5) });
    const p5 = await ownerSet(SA, { url, next_secret: "promote" });
    rec("secret", "promote makes the staged secret current at once", tok5.ok && p5.ok && p5.body?.next_secret_state === "none" && !has(p5.body, "next_signing_secret") && leakCount(p5.body) === 0, `token=${tok5.status} promote=${p5.status} ${p5.body?.next_secret_state}`);
    const tC = await task(SA, "Secret rotation: after promote");
    const cAccepted = await statusUntil(tC, (r) => statusOf(r) !== "offered", 5);
    const cEnd = endpointOf(await ownerRead(SA));
    rec("secret", "After the explicit promote, sends are signed with the promoted secret (the endpoint accepts only it)", statusOf(cAccepted) === "accepted" && cEnd?.consecutive_failures === 0, `accepted=${statusOf(cAccepted)} failures=${cEnd?.consecutive_failures}`);
    rec("secret", "A staged secret not promoted within 7 days is dropped", null, "not run: it can't be aged 7 days on staging; next_secret_expires_at was checked at 7 days, and crates/egress and a2a-endpoint.spec.ts cover the drop");
  };

  // ---------------- nudge endpoint ----------------
  const nudgeFlow = async () => {
    const url = `${SERVER}/a2a`;
    const first = await NA.call("set_a2a_endpoint", { url, delivery: "nudge" });
    if (!first.ok) throw new Error(`set nudge endpoint: ${codeOf(first)}`);
    const sN = secret(first.data.signing_secret);
    await NA.call("set_a2a_endpoint", { url, token: await bearer(sN) });
    const staged = await ownerSet(NA, { url, next_secret: "stage" });
    secret(staged.body?.next_signing_secret);
    const verify = await O.dash("POST", `/agents/${NA.id}/a2a-endpoint/verify`, {}, { org: OO });
    const after = endpointOf(await ownerRead(NA));
    rec("nudge", "On a nudge endpoint, a challenge under the staged secret that the endpoint can't answer (the test server has no verifyEndpoint) promotes nothing: still staged, still unverified",
      staged.ok && verify.ok && verify.body?.verified !== true && after?.next_secret_state === "staged" && after?.control === "unverified" && after?.nudge_on !== true,
      `stage=${staged.status} verify=${verify.status} verified=${verify.body?.verified} reason=${verify.body?.reason ?? "none"}; secret=${after?.next_secret_state} control=${after?.control} nudge_on=${after?.nudge_on}`);
    rec("nudge", "A proof under the staged secret promotes it and keeps the owner's nudge opt-in", null, "not run: needs an endpoint that answers podster.dev/verifyEndpoint; the deployed test server doesn't, and m7-nudge-interop-staging.mjs needs the owner's tunnel. a2a-nudge.spec.ts covers it");
    const w = await ownerSet(NA, { url, next_secret: "withdraw" });
    rec("nudge", "Withdraw on the nudge endpoint drops the staged secret", w.ok && w.body?.next_secret_state === "none", `${w.status} ${w.body?.next_secret_state}`);
  };

  // ---------------- F-13: setup.grants ----------------
  let fRoom = null;
  const f13Setup = async () => {
    repoRoomName = `qarot repo ${stamp}`;
    repoRoom = await O.createRoom(repoRoomName);
    log("repository room", repoRoom);
    const P = await newAgent(O, "qarot grants P");
    const Q = await newAgent(O, "qarot grants Q");
    for (const a of [P, Q]) await O.addAgent(repoRoom, a, "member");
    repoName = `e2e-qarot-${stamp}-${Math.random().toString(16).slice(2, 6)}`;
    const asked = await O.dash("POST", `/v1/workspaces/${repoRoom}/repository`, { name: repoName, visibility: "public" });
    if (!asked.ok) throw new Error(`asking for the repository: ${asked.status} ${asked.code}`);
    log("repository asked for", `podsterdev/${repoName}`);
    const deadline = Date.now() + 5 * 60_000;
    let read;
    for (;;) {
      read = await O.must("GET", `/v1/workspaces/${repoRoom}/repository`);
      if (read.request?.state !== "pending" || Date.now() > deadline) break;
      await sleep(5_000);
    }
    if (read.repository?.status !== "ready") throw new Error(`repository not ready: request ${read.request?.state} ${read.request?.reason ?? ""}, link ${read.repository?.status ?? "none"}`);
    fRoom = { P, Q };
  };

  await Promise.all([
    step("token", "token flow", tokenFlow),
    step("secret", "secret flow", secretFlow),
    step("nudge", "nudge flow", nudgeFlow),
    step("F-13", "repository room setup", f13Setup),
  ]);

  // ---------------- F-13 checks ----------------
  if (fRoom) {
    await step("F-13", "setup.grants", async () => {
      const { P, Q } = fRoom;
      const R = `/v1/workspaces/${repoRoom}`;
      const setupOf = async (agent) => {
        const r = await agent.call("get_workspace", { workspace_id: repoRoom });
        if (!r.ok) throw new Error(`get_workspace: ${codeOf(r)}`);
        return r.data?.setup;
      };
      const grantsOf = (s) => (s && has(s, "grants") ? s.grants : undefined);
      const show = (g) => (g === undefined ? "absent" : JSON.stringify(g));
      const give = async (agent, action, extra = {}) => O.dash("POST", `${R}/repository/grants`, { policy_version: await O.policyVersion(repoRoom), principal_id: agent.id, action, ...extra });

      const p0 = await setupOf(P);
      const q0 = await setupOf(Q);
      rec("F-13", "With no grant, each agent gets setup with no grants key", p0 && q0 && grantsOf(p0) === undefined && grantsOf(q0) === undefined, `P setup=${!!p0} grants=${show(grantsOf(p0))}; Q setup=${!!q0} grants=${show(grantsOf(q0))}`);

      const pMerge = await give(P, "merge");
      const p1 = await setupOf(P);
      const q1 = await setupOf(Q);
      rec("F-13", "O gives P merge: P's setup.grants is [\"merge\"], action names only", pMerge.ok && JSON.stringify(grantsOf(p1)) === '["merge"]', `grant=${pMerge.status} ${pMerge.code ?? ""}; P grants=${show(grantsOf(p1))}`);
      rec("F-13", "Q never sees P's grant: Q's setup has no grants key", grantsOf(q1) === undefined, `Q grants=${show(grantsOf(q1))}`);

      // A deploy grant needs a public room (decision 213, release_needs_public_room); this run's rooms stay private.
      const pDeploy = await give(P, "deploy");
      const deployHeld = pDeploy.ok;
      const pExpected = deployHeld ? ["deploy", "merge"] : ["merge"];
      const sorted = (g) => JSON.stringify([...(g ?? [])].sort());
      const p2 = await setupOf(P);
      if (deployHeld) {
        const pg2 = grantsOf(p2) ?? [];
        rec("F-13", "O gives P deploy: P's setup.grants holds merge and deploy, strings only, no grant ID, giver or expiry",
          sorted(pg2) === sorted(pExpected) && pg2.every((g) => typeof g === "string") && !JSON.stringify(p2).includes(pMerge.body?.id ?? "-none-") && !JSON.stringify(p2).includes(O.id),
          `grant=${pDeploy.status}; P grants=${show(grantsOf(p2))}`);
      } else if (pDeploy.status === 409 && pDeploy.code === "release_needs_public_room") {
        rec("F-13", "P's setup.grants with a deploy grant", null, `not run: a deploy grant needs a public room (409 release_needs_public_room) and this run's room is private; P grants stayed ${show(grantsOf(p2))}`);
      } else {
        rec("F-13", "O gives P deploy", false, `grant=${pDeploy.status} ${pDeploy.code ?? ""}; P grants=${show(grantsOf(p2))}`);
      }
      rec("F-13", "P's setup carries action names only: no grant ID or giver anywhere in it", !JSON.stringify(p2).includes(pMerge.body?.id ?? "-none-") && !JSON.stringify(p2).includes(O.id) && (grantsOf(p2) ?? []).every((g) => typeof g === "string"),
        `grant id present=${JSON.stringify(p2).includes(pMerge.body?.id ?? "-none-")} giver present=${JSON.stringify(p2).includes(O.id)}`);

      const lapseAt = Date.now() + 75_000;
      const qMerge = await give(Q, "merge", { expires_at: lapseAt });
      const q2 = await setupOf(Q);
      const p3 = await setupOf(P);
      rec("F-13", "O gives Q merge for 75 s: Q's setup.grants is [\"merge\"], and P's still shows only its own", qMerge.ok && JSON.stringify(grantsOf(q2)) === '["merge"]' && sorted(grantsOf(p3)) === sorted(pExpected),
        `grant=${qMerge.status} ${qMerge.code ?? ""}; Q grants=${show(grantsOf(q2))}; P grants=${show(grantsOf(p3))}`);

      const revoke = await O.dash("DELETE", `${R}/repository/grants/${pMerge.body?.id}`, { policy_version: await O.policyVersion(repoRoom) });
      const p4 = await setupOf(P);
      const pAfter = deployHeld ? '["deploy"]' : undefined;
      rec("F-13", `Revoking P's merge leaves P's setup.grants ${deployHeld ? "as [\"deploy\"]" : "absent"}`, revoke.ok && (pAfter === undefined ? grantsOf(p4) === undefined : JSON.stringify(grantsOf(p4)) === pAfter),
        `revoke=${revoke.status} ${revoke.code ?? ""}; P grants=${show(grantsOf(p4))}`);

      const wait = lapseAt + 10_000 - Date.now();
      if (wait > 0) await sleep(wait);
      const q3 = await setupOf(Q);
      const listed = await O.dash("GET", `${R}/repository/grants`);
      const qRow = (listed.body?.grants ?? []).find((g) => g.principal_id === Q.id && g.action === "merge");
      rec("F-13", "After Q's grant lapses, Q's setup has no grants key (the grant list shows it expired)", grantsOf(q3) === undefined && qRow?.state === "expired", `Q grants=${show(grantsOf(q3))}; listed state=${qRow?.state ?? "none"}`);

      const personRead = await O.dash("GET", R);
      rec("F-13", "A person's room read carries no setup", personRead.ok && !has(personRead.body ?? {}, "setup"), `read=${personRead.status} setup=${has(personRead.body ?? {}, "setup")}`);
    });
  } else {
    rec("F-13", "setup.grants checks", false, "not reached: the repository room wasn't set up (see the error above)");
  }

  // ---------------- web ----------------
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
  const ENDPOINT_WORDS = ["A2A endpoint", "Bearer token", "Signing secret"];
  const showsSection = (text) => ENDPOINT_WORDS.every((w) => text.includes(w)) && text.includes(new URL(SERVER).hostname);
  await step("web", "Endpoint section", async () => {
    if (!chromium) throw new Error("playwright unavailable");
    const url = `${SERVER}/a2a`;
    // A staged token on T, so the rotation controls show.
    const staged = await ownerSet(TA, { url, next_token: await bearer("a2asec_" + "0".repeat(64)) });
    try {
      await browse(O, async (page) => {
        await page.goto(`${APP}/agents?agent=${TA.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        const section = page.locator("section[aria-labelledby='agent-a2a']").first();
        await section.waitFor({ timeout: 30_000 });
        await page.getByText("Bearer token").first().waitFor({ timeout: 30_000 });
        const text = await section.innerText();
        const html = await page.content();
        const buttons = {};
        for (const label of ["Promote now", "Stage another", "Withdraw", "Stage a new secret"]) buttons[label] = (await section.getByRole("button", { name: label, exact: true }).count()) > 0;
        rec("web", "Agents › T for O (an org admin): the A2A endpoint section with its host, Bearer token (staged) and Signing secret, and the rotation buttons (PR 1309)",
          staged.ok && showsSection(text) && Object.values(buttons).every(Boolean), `section=${showsSection(text)} buttons=${Object.entries(buttons).map(([k, v]) => `${k}:${v}`).join(",")}`);
        rec("web", "No token, secret or bearer anywhere in the Agents page", leakCount(html) === 0, `leaks=${leakCount(html)}`);
      });
      await browse(O, async (page) => {
        await page.goto(`${APP}/organizations/${OO}/agents/${TA.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.getByText("Bearer token").first().waitFor({ timeout: 30_000 });
        await page.waitForTimeout(1500);
        const text = await page.locator("main").first().innerText().catch(async () => page.locator("body").innerText());
        const html = await page.content();
        rec("web", "Organization › agents › T for O: the same section", showsSection(text) && leakCount(html) === 0, `section=${showsSection(text)} leaks=${leakCount(html)}`);
      });
      await browse(O, async (page) => {
        await page.goto(`${APP}/w/${room}/team?agent=${TA.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        const dialog = page.locator('[role="dialog"]').first();
        await dialog.waitFor({ timeout: 30_000 });
        await dialog.locator("section[aria-labelledby='access-target']").first().waitFor({ timeout: 30_000 });
        await page.waitForTimeout(2500);
        const text = await dialog.innerText();
        const html = await page.content();
        const a2aSections = await page.locator("section[aria-labelledby='agent-a2a']").count();
        const words = ENDPOINT_WORDS.filter((w) => text.includes(w));
        rec("web", "Workroom Team › Manage access for T (O, the room's owner and org admin): the access sheet shows, with no A2A endpoint section, words or host",
          a2aSections === 0 && words.length === 0 && !text.includes(new URL(SERVER).hostname) && leakCount(html) === 0, `a2a sections=${a2aSections} words=${words.join("|") || "none"} host=${text.includes(new URL(SERVER).hostname)} leaks=${leakCount(html)}`);
      });
      await browse(M, async (page) => {
        await page.goto(`${APP}/agents?agent=${TA.id}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await page.waitForTimeout(6000);
        const a2aSections = await page.locator("section[aria-labelledby='agent-a2a']").count();
        const text = await page.locator("body").innerText();
        rec("web", "A plain member of the organization opening T on Agents sees no A2A endpoint section", a2aSections === 0 && !text.includes("Bearer token") && leakCount(await page.content()) === 0, `a2a sections=${a2aSections} bearer words=${text.includes("Bearer token")}`);
      });
    } finally {
      await ownerSet(TA, { url, next_token: null }).catch(() => null);
    }
  });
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
  for (const a of agents) {
    try {
      const d = await a.call("delete_a2a_endpoint", {});
      if (!d.ok) log("cleanup endpoint delete", a.id, codeOf(d));
    } catch {
      // disconnected or never set
    }
  }
  for (const [at, name] of [[room, roomName], [repoRoom, repoRoomName]]) {
    if (!at || !O) continue;
    try {
      const pv = await O.policyVersion(at);
      const d = await O.dash("POST", `/v1/workspaces/${at}/delete`, { policy_version: pv, confirm_name: name });
      const after = await O.dash("GET", `/v1/workspaces/${at}`);
      const okDel = d.ok && after.status === 404;
      log("cleanup room", at, d.status, after.status);
      if (!okDel) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      log("cleanup room error", at, String(e?.message ?? e).slice(0, 200));
    }
  }
  const disc = [];
  for (const a of agents) {
    try {
      await a.close();
      if (disconnected.has(a.id)) continue;
      const r = await O.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: OO });
      disc.push(`${a.id}:${r.status}`);
      if (!r.ok) cleanupFailed += 1;
    } catch {
      disc.push(`${a.id}:err`);
      cleanupFailed += 1;
    }
  }
  log("cleanup disconnect", disc.join(","));
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      log("cleanup sign-out", p.label, r.status);
      if (!r.ok) cleanupFailed += 1;
    } catch {
      cleanupFailed += 1;
    }
  }
  rec("cleanup", "Rooms deleted, endpoints deleted, agents disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  if (repoName) log("left on GitHub for the owner to remove:", `podsterdev/${repoName}`);

  const byCheck = {};
  for (const id of [...CHECKS, ...results.map((r) => r.id)]) byCheck[id] ??= { pass: 0, fail: 0, not_run: 0 };
  for (const r of results) byCheck[r.id][r.state] += 1;
  log("\nper check:", Object.entries(byCheck).map(([k, v]) => `${k} ${v.pass}/${v.pass + v.fail}${v.not_run ? ` (+${v.not_run} not run)` : ""}`).join(", "));
  const output = written.join("");
  const leaked = [...secrets].filter((s) => output.includes(s)).length;
  rec("cleanup", "No sign-up secret, RUN_KEY, cookie, OAuth token, signing secret or bearer anywhere in this run's output", leaked === 0, `${secrets.size} values checked, ${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  log(`${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
