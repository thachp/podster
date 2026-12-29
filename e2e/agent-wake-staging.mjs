// Staging check of PR 1433: a person sets or clears an agent's wake (PUT and DELETE /api/agents/{agent}/wake, the
// architect's ruling of 2026-12-29). The report is docs/agent-wake-staging-report.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node agent-wake-staging.mjs
//
// People: four test sign-ups. A makes an organization (OA). C is invited to OA as an admin, connects agents G and G2 over
// hosted MCP (so C holds their link, made after C joined), and is then made a plain member: C is G's controller and no
// admin. M is a plain member of OA who linked nothing. X is the admin of an organization of their own.
//
// - WK-01 C sets a public https wake and gets 200 with setWake's shape (G's own set_wake is the reference), then clears it.
// - WK-02 A, OA's admin, sets and clears it.
// - WK-03 M and X get 404 agent_not_found for set and clear, and the wake stays as it was.
// - WK-04 G's own credential has no public way to the person route: the dashboard route wants a session, the API's own
//   route isn't public, and G's tools have no such tool. The API's 403 not_allowed for an agent is behind the gateway.
// - WK-05 Wake's egress policy: an IP address (loopback, private, link-local), localhost, http and a non-URL are refused.
// - WK-06 A disconnected agent (G2) answers 403 agent_disconnected to set and clear from its admin. Its former controller
//   gets 404 agent_not_found, because the disconnect ended the link (the architect's ruling of 2026-12-29).
//   `--disconnect-only` runs just this, with two sign-ups.
// - WK-07 A body over 4 KB is refused.
// - WK-08 The record's reason (admin or controller) has no public read, so it isn't checked here.
//
// A wake that must be accepted points only at example.com, a reserved domain; G is in no room, so nothing is sent to it.
// Output: IDs, statuses, codes, counts and booleans only; never a URL, a secret, a name or an email. A test sign-up
// answering 429 stops the run at once with its reset time. Clean-up clears G's wake, disconnects both agents and signs
// the four people out.
//
// Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: PODSTER_E2E_SIGNUP_SECRET=... node agent-wake-staging.mjs [--disconnect-only]");
  console.log("Checks PR 1433 (a person sets an agent's wake) on staging through the public gateway with four new test people and two agents, then cleans up.");
  console.log("--disconnect-only runs only WK-06, the disconnected-agent checks, with two sign-ups (A and C) and one agent (G2).");
  console.log("A test sign-up answering 429 stops the run and prints its reset time.");
  console.log("Exits 1 when any check fails or errors, the run stops, or a clean-up step fails.");
  process.exit(0);
}
const only = argv[0] === "--disconnect-only";
const unknown = argv.filter((a) => a !== "--disconnect-only");
if (unknown.length > 0 || argv.length > 1) {
  console.error(`unknown argument ${JSON.stringify(unknown[0] ?? argv[1])}; try --help`);
  process.exit(2);
}
const { Target, Person, McpAgent } = await import("./lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
const secret = process.env.PODSTER_E2E_SIGNUP_SECRET;
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!secret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const hex = (n) => randomBytes(n).toString("hex");
// Accepted wakes go only to the reserved example domain, each on its own path.
const goodUrl = () => `https://example.com/podster-e2e-wake/${hex(6)}`;
const SECRET_SHAPE = /^whsec_[0-9a-f]{64}$/;
const ids = {};
const results = [];
const log = (...a) => console.log(...a);
function rec(id, name, pass, detail) {
  const state = pass === null ? "skip" : pass ? "pass" : "fail";
  results.push({ id, name, state, detail });
  log(`${{ pass: "PASS", fail: "FAIL", skip: "SKIP" }[state]} ${id} ${name} :: ${detail}`);
}
class Stop extends Error {}
async function step(id, name, fn) {
  try {
    await fn();
  } catch (e) {
    if (e instanceof Stop) throw e;
    rec(id, name, false, `error: ${String(e?.message ?? e).slice(0, 240)}`);
  }
}
const keysOf = (v) => (v && typeof v === "object" ? Object.keys(v).sort().join(",") : typeof v);

const people = [];
let signUps = 0;
async function newPerson(label) {
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${secret}` }, retry: false });
  if (res.status === 429) {
    const after = res.headers.get("retry-after");
    const resets = after && /^\d{1,6}$/.test(after) ? new Date(Date.now() + Number(after) * 1000).toISOString() : "unknown";
    throw new Stop(`test sign-up for ${label} answered 429: Retry-After ${after ?? "?"} s, resets at ${resets}`);
  }
  if (res.status !== 200) throw new Stop(`test sign-up for ${label} answered ${res.status}`);
  signUps += 1;
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

let A, C, M, X, OA, OX, G, G2;
const agents = [];
let stopped = null;
try {
  A = await newPerson("qawk-admin");
  await A.useNewOrg(`qawk ${stamp}`);
  OA = A.org;
  const join = async (who, role) => {
    const { token } = await A.must("POST", `/orgs/${OA}/invitations`, { role });
    await who.must("POST", "/org-invitations/accept", { token });
    who.actingOrg = OA;
  };
  C = await newPerson("qawk-controller");
  await join(C, "admin");
  if (!only) {
    G = await McpAgent.connect(T, C, "qawk G", { org: OA });
    agents.push(G);
  }
  G2 = await McpAgent.connect(T, C, "qawk G2", { org: OA });
  agents.push(G2);
  // C keeps the link made while an admin, and stops being one: a controller and nothing more.
  const demoted = await A.dash("PUT", `/orgs/${OA}/members/${C.id}`, { role: "member" });
  if (!demoted.ok) throw new Error(`demote C: HTTP ${demoted.status} ${demoted.code ?? ""}`);
  if (!only) {
    M = await newPerson("qawk-member");
    await join(M, "member");
    X = await newPerson("qawk-outsider");
    await X.useNewOrg(`qawk other ${stamp}`);
    OX = X.org;
  }
  Object.assign(ids, { OA, ...(only ? {} : { OX, G: G.id }), G2: G2.id });
  log("setup", JSON.stringify(ids), `C demoted=${demoted.status}`);

  const path = (agent) => `/agents/${agent.id}/wake`;
  const put = (who, agent, body, opts) => who.dash("PUT", path(agent), body, { retry: false, ...opts });
  const del = (who, agent, opts) => who.dash("DELETE", path(agent), undefined, { retry: false, ...opts });
  /** G's wake as its organization's admin reads it (GET /api/agents/{agent}), and whether that answer holds a secret. */
  const wakeNow = async (agent = G) => {
    const r = await A.dash("GET", `/agents/${agent.id}`);
    if (!r.ok) throw new Error(`read agent: HTTP ${r.status} ${r.code ?? ""}`);
    return { wake: r.body?.wake ?? null, hasSecret: /whsec_/.test(JSON.stringify(r.body)) };
  };

  // --disconnect-only skips WK-01 to WK-05 and WK-07, which need G, M and X.
  if (!only) {
  // ---- WK-01: the controller ----
  let referenceKeys = null;
  await step("WK-01", "The controller sets and clears the wake", async () => {
    // G's own set_wake gives the reference shape, then G clears its own.
    const own = await G.call("set_wake", { url: goodUrl() });
    referenceKeys = own.ok ? keysOf(own.data) : null;
    const ownClear = await G.call("delete_wake", {});
    log("reference set_wake", own.ok ? "ok" : String(own.code).slice(0, 60), `keys=${referenceKeys}`, `delete_wake=${ownClear.ok ? "ok" : String(ownClear.code).slice(0, 60)}`);

    const url = goodUrl();
    const set = await put(C, G, { url, debounce: 120 });
    const b = set.body ?? {};
    rec("WK-01a", "The controller (a plain member who linked G) sets a public https wake: 200 with url, debounce, enabled and a new secret",
      set.status === 200 && b.url === url && b.debounce === 120 && b.enabled === true && SECRET_SHAPE.test(b.secret ?? ""),
      `status=${set.status} code=${set.code ?? "-"} keys=${keysOf(b)} url matches=${b.url === url} debounce=${b.debounce} enabled=${b.enabled} secret shape=${SECRET_SHAPE.test(b.secret ?? "")}`);
    rec("WK-01b", "Its answer has the same shape as the agent's own setWake", referenceKeys !== null && keysOf(b) === referenceKeys,
      `person keys=${keysOf(b)} setWake keys=${referenceKeys ?? "unavailable"}`);
    const seen = await wakeNow();
    rec("WK-01c", "The agent read shows the controller's wake, and never its secret", seen.wake?.url === url && seen.wake?.debounce === 120 && seen.wake?.enabled === true && !seen.hasSecret,
      `wake url matches=${seen.wake?.url === url} debounce=${seen.wake?.debounce} enabled=${seen.wake?.enabled} secret in read=${seen.hasSecret}`);
    const cleared = await del(C, G);
    const after = await wakeNow();
    rec("WK-01d", "The controller clears it: 200 deleted, and the read shows no wake", cleared.status === 200 && cleared.body?.deleted === true && after.wake === null,
      `status=${cleared.status} code=${cleared.code ?? "-"} body keys=${keysOf(cleared.body)} deleted=${cleared.body?.deleted} wake after=${after.wake === null ? "null" : "set"}`);
  });

  // ---- WK-02: the organization's admin ----
  await step("WK-02", "The organization's admin sets and clears the wake", async () => {
    const url = goodUrl();
    const set = await put(A, G, { url });
    const b = set.body ?? {};
    const seen = await wakeNow();
    rec("WK-02a", "OA's admin (not G's controller) sets it: 200, default debounce 900, read shows it",
      set.status === 200 && b.url === url && b.debounce === 900 && b.enabled === true && SECRET_SHAPE.test(b.secret ?? "") && keysOf(b) === (referenceKeys ?? keysOf(b)) && seen.wake?.url === url,
      `status=${set.status} code=${set.code ?? "-"} keys=${keysOf(b)} debounce=${b.debounce} enabled=${b.enabled} secret shape=${SECRET_SHAPE.test(b.secret ?? "")} read matches=${seen.wake?.url === url}`);
    const cleared = await del(A, G);
    const after = await wakeNow();
    rec("WK-02b", "OA's admin clears it: 200 deleted, read shows no wake", cleared.status === 200 && cleared.body?.deleted === true && after.wake === null,
      `status=${cleared.status} code=${cleared.code ?? "-"} deleted=${cleared.body?.deleted} wake after=${after.wake === null ? "null" : "set"}`);
    const again = await del(A, G);
    rec("WK-02c", "Clearing a wake already clear answers 200 and changes nothing", again.status === 200 && again.body?.deleted === true && (await wakeNow()).wake === null,
      `status=${again.status} code=${again.code ?? "-"} deleted=${again.body?.deleted}`);
  });

  // A known wake for the refusal checks: each must leave it as it is.
  const kept = goodUrl();
  {
    const r = await put(A, G, { url: kept });
    if (r.status !== 200) throw new Error(`set the kept wake: HTTP ${r.status} ${r.code ?? ""}`);
  }
  const unchanged = async () => {
    const w = (await wakeNow()).wake;
    return w?.url === kept && w?.debounce === 900;
  };

  // ---- WK-03: other people ----
  await step("WK-03", "A plain member and another organization's admin are refused 404", async () => {
    const mPut = await put(M, G, { url: goodUrl() });
    const mDel = await del(M, G);
    rec("WK-03a", "A plain member of OA who linked nothing gets 404 agent_not_found for set and clear",
      mPut.status === 404 && mPut.code === "agent_not_found" && mDel.status === 404 && mDel.code === "agent_not_found" && (await unchanged()),
      `set=${mPut.status}/${mPut.code ?? "-"} clear=${mDel.status}/${mDel.code ?? "-"} wake unchanged=${await unchanged()}`);
    const xPut = await put(X, G, { url: goodUrl() }, { org: OX });
    const xDel = await del(X, G, { org: OX });
    // And with OA named as the acting organization, which X isn't in.
    const xPutOA = await put(X, G, { url: goodUrl() }, { org: OA });
    rec("WK-03b", "Another organization's admin gets 404 agent_not_found for set and clear",
      xPut.status === 404 && xPut.code === "agent_not_found" && xDel.status === 404 && xDel.code === "agent_not_found" && xPutOA.status >= 400 && (await unchanged()),
      `set=${xPut.status}/${xPut.code ?? "-"} clear=${xDel.status}/${xDel.code ?? "-"} set naming OA=${xPutOA.status}/${xPutOA.code ?? "-"} wake unchanged=${await unchanged()}`);
  });

  // ---- WK-04: the agent's own credential ----
  await step("WK-04", "The agent's own credential has no public way to the person route", async () => {
    const token = G.accessToken();
    const bearer = { authorization: `Bearer ${token}`, origin: BASE, "content-type": "application/json" };
    const body = JSON.stringify({ url: goodUrl() });
    const viaDash = await T.http(`/api${path(G)}`, { method: "PUT", headers: bearer, body, retry: false });
    const dashCode = (await viaDash.json().catch(() => null))?.error?.code ?? "-";
    const viaApi = await T.http(`/v1${path(G)}`, { method: "PUT", headers: bearer, body, retry: false });
    const viaApiDel = await T.http(`/v1${path(G)}`, { method: "DELETE", headers: bearer, retry: false });
    const tools = await G.tools();
    const wakeTools = tools.filter((t) => /wake/.test(t)).sort();
    const ok = viaDash.status === 401 && viaApi.status === 404 && viaApiDel.status === 404 && JSON.stringify(wakeTools) === '["delete_wake","set_wake"]' && (await unchanged());
    rec("WK-04", "G's token: /api/agents/{G}/wake wants a session (401), /v1/agents/{G}/wake isn't public (404), G's tools offer only its own set_wake/delete_wake, and the wake is unchanged",
      ok, `api route=${viaDash.status}/${dashCode} v1 put=${viaApi.status} v1 delete=${viaApiDel.status} wake tools=${JSON.stringify(wakeTools)} wake unchanged=${await unchanged()}; the API's 403 not_allowed for an agent caller sits behind the gateway and can't be reached from outside`);
  });

  // ---- WK-05: wake's egress policy ----
  await step("WK-05", "Wake's egress policy refuses unsafe URLs", async () => {
    const cases = [
      ["loopback IPv4", "https://127.0.0.1/hook"],
      ["private 10.x", "https://10.0.0.1/hook"],
      ["link-local metadata", "https://169.254.169.254/latest/meta-data/"],
      ["IPv6 loopback", "https://[::1]/hook"],
      ["localhost", "https://localhost/hook"],
      ["http scheme", "http://example.com/hook"],
      ["not a URL", "not a url"],
    ];
    for (const [label, url] of cases) {
      const r = await put(C, G, { url });
      rec(`WK-05 ${label}`, `${label} is refused with 400 invalid_wake_url`, r.status === 400 && r.code === "invalid_wake_url", `status=${r.status} code=${r.code ?? "-"}`);
    }
    const extra = await put(C, G, { url: goodUrl(), secret: "whsec_mine" });
    rec("WK-05 closed body", "A body with a key setWake doesn't take is refused 400 invalid_argument", extra.status === 400 && extra.code === "invalid_argument", `status=${extra.status} code=${extra.code ?? "-"}`);
    const shortDebounce = await put(C, G, { url: goodUrl(), debounce: 30 });
    rec("WK-05 debounce", "A debounce under 60 s is refused 400 invalid_argument", shortDebounce.status === 400 && shortDebounce.code === "invalid_argument", `status=${shortDebounce.status} code=${shortDebounce.code ?? "-"}`);
    const crossSite = await put(C, G, { url: goodUrl() }, { headers: { origin: "https://elsewhere.example" } });
    rec("WK-05 cross-site", "A cross-site request is refused 403 before the API", crossSite.status === 403, `status=${crossSite.status} code=${crossSite.code ?? "-"}`);
    rec("WK-05 unchanged", "None of those refusals changed the wake", await unchanged(), `wake unchanged=${await unchanged()}`);
  });

  // ---- WK-07: an oversized body ----
  await step("WK-07", "A body over 4 KB is refused", async () => {
    const big = { url: `https://example.com/podster-e2e-wake/${"a".repeat(4200)}` };
    const r = await put(A, G, big);
    rec("WK-07", "A 4.2 KB body is refused 400 invalid_argument and the wake is unchanged", r.status === 400 && r.code === "invalid_argument" && (await unchanged()),
      `bytes=${JSON.stringify(big).length} status=${r.status} code=${r.code ?? "-"} wake unchanged=${await unchanged()}`);
  });

  }

  // ---- WK-06: a disconnected agent ----
  await step("WK-06", "A disconnected agent is refused agent_disconnected", async () => {
    await G2.close();
    const d = await C.dash("POST", `/agents/${G2.id}/disconnect`, {});
    log("disconnect G2 by its controller", d.status, d.code ?? "");
    const read = await A.dash("GET", `/agents/${G2.id}`);
    const answers = {
      adminSet: await put(A, G2, { url: goodUrl() }),
      adminClear: await del(A, G2),
      controllerSet: await put(C, G2, { url: goodUrl() }),
      controllerClear: await del(C, G2),
    };
    const refusedAs = (r) => r.status === 403 && r.code === "agent_disconnected";
    const shown = (...names) => names.map((k) => `${k}=${answers[k].status}/${answers[k].code ?? "-"}`).join(" ");
    const gone = d.ok && read.body?.status !== "active";
    rec("WK-06a", "Set and clear on a disconnected agent answer 403 agent_disconnected to its organization's admin",
      gone && refusedAs(answers.adminSet) && refusedAs(answers.adminClear),
      `disconnect=${d.status} status after=${read.body?.status ?? read.status} ${shown("adminSet", "adminClear")}`);
    // The architect's ruling of 2026-12-29 on WK-06b: a disconnect deletes the agent's identity links (revokeCredentials), so
    // its former controller is no longer its controller and gets agent_not_found, which fails closed. Only its organization's
    // admins, whose authority doesn't rest on a link, get agent_disconnected.
    const notFound = (r) => r.status === 404 && r.code === "agent_not_found";
    rec("WK-06b", "Set and clear on a disconnected agent answer 404 agent_not_found to its former controller (ruling of 2026-12-29)",
      gone && notFound(answers.controllerSet) && notFound(answers.controllerClear),
      `${shown("controllerSet", "controllerClear")}`);
  });

  if (!only) rec("WK-08", "The wake record's reason (admin or controller)", null, "skipped: agent.wake_set and agent.wake_cleared have no public read; the API spec covers the reasons");
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    log("STOPPED", e.message);
  } else {
    log("ERROR", String(e?.message ?? e).slice(0, 300));
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  let cleanupFailed = 0;
  if (A && G) {
    try {
      const r = await A.dash("DELETE", `/agents/${G.id}/wake`);
      log("cleanup clear wake", r.status, r.code ?? "");
      if (!r.ok) cleanupFailed += 1;
    } catch {
      cleanupFailed += 1;
    }
  }
  for (const a of agents) {
    try {
      await a.close();
      const r = await A.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: OA });
      log("cleanup disconnect", a.id, r.status, r.code ?? "");
      // G2 is already disconnected by WK-06; a second disconnect may be refused, which isn't a failure.
      if (!r.ok && a !== G2) cleanupFailed += 1;
    } catch {
      cleanupFailed += 1;
    }
  }
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      log("cleanup sign-out", r.status);
      if (!r.ok) cleanupFailed += 1;
    } catch {
      cleanupFailed += 1;
    }
  }
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./results/agent-wake-staging.json", import.meta.url), JSON.stringify({ ids, results, signUps, stopped }, null, 2));
  const p = results.filter((r) => r.state === "pass").length;
  const f = results.filter((r) => r.state === "fail").length;
  const s = results.filter((r) => r.state === "skip").length;
  log(`\n${p} passed, ${f} failed, ${s} skipped; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}`);
  if (cleanupFailed > 0) log(`clean-up: ${cleanupFailed} step(s) failed`);
  if (f > 0 || cleanupFailed > 0 || stopped) process.exitCode = 1;
}
