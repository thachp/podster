// Staging check of F-13's `setup.grants` for a `deploy` grant (ruling 126), the half a2a-rotation-staging.mjs couldn't
// show: a deploy grant needs a public room (decision 213, `release_needs_public_room`), and that run's rooms stayed
// private. The report is the "Deploy in setup.grants" section of docs/a2a-rotation-staging-report.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node deploy-grant-staging.mjs
//
// People: two takes of staging's test sign-up. O makes an organization (so is its admin) and one room; M is a plain
// member of that organization, added to the room as a member. O links three agents, each a real MCP client over the
// gateway's /mcp: P (given deploy) and Q (given merge) are members of the room; X is in no room.
//
// - setup: a managed public podsterdev repository for the room, made by staging's own provisioning (nothing is pushed).
// - private: while the room is private, a deploy grant is refused 409 release_needs_public_room and P's setup has no grants.
// - public: person review on (decision 159), the room made public through room-publisher.mjs, then O gives P deploy.
// - holder: P's get_workspace setup.grants is ["deploy"], action names only, with no grant ID or giver.
// - others: no one else who can read the room is shown P's deploy grant. Q, holding merge, gets ["merge"]; O's and M's room
//   reads carry no setup; the public view, read by P and by X, carries no setup or grants key, and the signed-out page
//   neither those nor P's or the grant's ID; X's
//   get_workspace is refused.
// - revoke: taking P's grant back leaves P's setup with no grants key; the answer says revoked, and the list of live
//   grants drops it.
// - cleanup: makes the room private, deletes it, disconnects every agent and signs both people out. The managed
//   repository stays on GitHub (the product has no delete); its name is printed for the owner.
//
// Output: IDs, statuses, codes, counts and booleans only. Every cookie and token is checked absent from the output at the
// end. Nothing is deployed and no switch, secret or delegation is changed.
import { RoomPublisher } from "./room-publisher.mjs";

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node deploy-grant-staging.mjs

Checks that a deploy grant in a public room shows in setup.grants (ruling 126) to the agent that holds it and to no one
else who can read the room, against staging, with two new test people (at most 3 sign-up attempts; a 429 stops the
run), three agents they link and one managed podsterdev repository, which stays on GitHub afterwards. It makes its room
private and deletes it, disconnects its agents and signs its people out. Output: IDs, statuses, codes, counts and
booleans only.

Exit 0 when every check that ran passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an
argument or a missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`deploy-grant-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
  process.exit(2);
}
const signupSecret = (process.env.PODSTER_E2E_SIGNUP_SECRET ?? "").trim();
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!signupSecret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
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
const secrets = new Set([signupSecret]);
const secret = (value) => {
  if (typeof value === "string" && value.length >= 8) secrets.add(value);
  return value;
};

const { Target, Person, McpAgent, sleep } = await import("./lib.mjs");
const { codeOf } = await import("./ideas-919-staging-lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const MAX_SIGNUPS = 3;
/** The public page can be up to 30 s old, so a read of it is retried for a little longer than that. */
const PUBLIC_VIEW_WAIT_MS = 45_000;
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const log = (...a) => console.log(...a);
const has = (obj, k) => obj !== null && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, k);
/** Every key anywhere in `value` that is one of `names`. */
const keysIn = (value, names) => {
  const found = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      for (const [k, inner] of Object.entries(v)) {
        if (names.includes(k)) found.add(k);
        walk(inner);
      }
    }
  };
  walk(value);
  return [...found];
};

// ---- results ----
const CHECKS = ["version", "setup", "private", "public", "holder", "others", "revoke", "cleanup"];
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

// ---- people and agents ----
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
const agents = [];
async function newAgent(owner, label) {
  const agent = await McpAgent.connect(T, owner, label);
  secret(agent.accessToken());
  agents.push(agent);
  return agent;
}

let O, M, OO, room, roomName, repoName, handle;
let stopped = null;
const publisher = new RoomPublisher({ putTimeoutMs: 30_000, stopWaitMs: 60_000, sleep });
const R = () => `/v1/workspaces/${room}`;
const setupOf = async (agent) => {
  const r = await agent.call("get_workspace", { workspace_id: room });
  if (!r.ok) throw new Error(`${agent.label} get_workspace: ${codeOf(r)}`);
  return r.data?.setup;
};
const grantsOf = (s) => (s && has(s, "grants") ? s.grants : undefined);
const show = (g) => (g === undefined ? "absent" : JSON.stringify(g));
const give = async (agent, action) => O.dash("POST", `${R()}/repository/grants`, { policy_version: await O.policyVersion(room), principal_id: agent.id, action });
/** A read of the public page that waits out its cache: answers the last read once `done` holds or the wait ends. */
async function publicView(read, done) {
  const deadline = Date.now() + PUBLIC_VIEW_WAIT_MS;
  for (;;) {
    const r = await read();
    if (done(r) || Date.now() > deadline) return r;
    await sleep(3_000);
  }
}

// ======================================================================================================================
try {
  // ---------------- people, room, agents ----------------
  O = await newPerson("qadg-owner");
  await O.useNewOrg(`qadg ${stamp}`);
  OO = O.org;
  M = await newPerson("qadg-member");
  {
    const { token } = await O.must("POST", `/orgs/${OO}/invitations`, { role: "member" });
    secret(token);
    await M.must("POST", "/org-invitations/accept", { token });
    M.actingOrg = OO;
  }
  roomName = `qadg ${stamp}`;
  room = await O.createRoom(roomName);
  log("room", room);
  const P = await newAgent(O, "qadg deploy P");
  const Q = await newAgent(O, "qadg merge Q");
  const X = await newAgent(O, "qadg outside X");
  for (const a of [P, Q]) await O.addAgent(room, a, "member");
  await O.must("POST", `${R()}/members`, { principal_id: M.id, kind: "person", org_id: OO, role: "member", policy_version: await O.policyVersion(room) });
  log("agents", JSON.stringify({ P: P.id, Q: Q.id, X: X.id }));

  // ---------------- version: the deployed get_workspace names grants (PR 1310) ----------------
  await step("version", "Deployed tool description", async () => {
    const tools = (await P.client.listTools()).tools;
    const desc = tools.find((t) => t.name === "get_workspace")?.description ?? "";
    rec("version", "The deployed get_workspace names grants (PR 1310)", /grants/.test(desc), `grants=${/grants/.test(desc)}`);
  });

  // ---------------- setup: the managed repository ----------------
  await step("setup", "managed repository", async () => {
    repoName = `e2e-qadg-${stamp}-${Math.random().toString(16).slice(2, 6)}`;
    const asked = await O.dash("POST", `${R()}/repository`, { name: repoName, visibility: "public" });
    if (!asked.ok) throw new Stop(`asking for the repository: ${asked.status} ${asked.code}`);
    log("repository asked for", `podsterdev/${repoName}`);
    const deadline = Date.now() + 5 * 60_000;
    let read;
    for (;;) {
      read = await O.must("GET", `${R()}/repository`);
      if (read.request?.state !== "pending" || Date.now() > deadline) break;
      await sleep(5_000);
    }
    const ready = read.repository?.status === "ready";
    rec("setup", "Staging's provisioning makes the room's public podsterdev repository, ready", ready, `request=${read.request?.state} link=${read.repository?.status ?? "none"}`);
    if (!ready) throw new Stop("the repository isn't ready, so no grant can be given");
  });

  // ---------------- private: a deploy grant is refused ----------------
  await step("private", "deploy grant in a private room", async () => {
    const refused = await give(P, "deploy");
    rec("private", "While the room is private, O giving P deploy is refused 409 release_needs_public_room", refused.status === 409 && refused.code === "release_needs_public_room", `${refused.status} ${refused.code ?? ""}`);
    const s = await setupOf(P);
    rec("private", "P's setup then has no grants key", !!s && grantsOf(s) === undefined, `setup=${!!s} grants=${show(grantsOf(s))}`);
  });

  // ---------------- public: make the room public, give the grants ----------------
  let pDeploy = null;
  let qMerge = null;
  await step("public", "publish and give", async () => {
    const policy = await O.dash("PUT", `${R()}/review-policy`, { require_person: true, policy_version: await O.policyVersion(room) });
    if (!policy.ok) throw new Stop(`person review on: ${policy.status} ${policy.code ?? ""}`);
    const published = await publisher.publish(O, room);
    rec("public", "O makes the room public (person review on)", published.ok && published.body?.visibility === "public", `${published.status} ${published.code ?? ""} visibility=${published.body?.visibility}`);
    if (!published.ok) throw new Stop(`making the room public: ${published.status} ${published.code ?? ""}`);
    handle = published.body?.public_handle;
    log("public handle", handle);
    pDeploy = await give(P, "deploy");
    const notDelegated = pDeploy.code === "release_not_delegated";
    rec("public", "In the public room, O gives P deploy", pDeploy.ok && pDeploy.body?.action === "deploy", `${pDeploy.status} ${pDeploy.code ?? ""}${notDelegated ? " (the organization's release isn't delegated; this run changes no delegation)" : ""}`);
    if (!pDeploy.ok) throw new Stop(`the deploy grant: ${pDeploy.status} ${pDeploy.code ?? ""}`);
    qMerge = await give(Q, "merge");
    rec("public", "O gives Q merge", qMerge.ok, `${qMerge.status} ${qMerge.code ?? ""}`);
  });

  // ---------------- holder: P sees its own deploy grant ----------------
  await step("holder", "P's setup.grants", async () => {
    const s = await setupOf(P);
    const g = grantsOf(s);
    rec("holder", "P's get_workspace setup.grants is [\"deploy\"]", JSON.stringify(g) === '["deploy"]', `grants=${show(g)}`);
    const text = JSON.stringify(s ?? null);
    rec("holder", "P's setup carries action names only: no grant ID, giver or expiry", (g ?? []).every((x) => typeof x === "string") && !text.includes(pDeploy?.body?.id ?? "-none-") && !text.includes(O.id) && keysIn(s, ["expires_at", "delegated_by"]).length === 0,
      `grant id present=${text.includes(pDeploy?.body?.id ?? "-none-")} giver present=${text.includes(O.id)} extra keys=${keysIn(s, ["expires_at", "delegated_by"]).join("|") || "none"}`);
  });

  // ---------------- others: no one else who reads the room is shown it ----------------
  await step("others", "other readers", async () => {
    const qs = await setupOf(Q);
    rec("others", "Q, a member agent holding merge, gets setup.grants [\"merge\"] only, not P's deploy", JSON.stringify(grantsOf(qs)) === '["merge"]', `Q grants=${show(grantsOf(qs))}`);

    const oRead = await O.dash("GET", R());
    rec("others", "O's room read (owner, organization admin) carries no setup", oRead.ok && !has(oRead.body ?? {}, "setup") && keysIn(oRead.body, ["setup"]).length === 0, `read=${oRead.status} setup=${keysIn(oRead.body, ["setup"]).length > 0}`);
    const mRead = await M.dash("GET", R());
    rec("others", "M's room read (a member person) carries no setup", mRead.ok && keysIn(mRead.body, ["setup"]).length === 0, `read=${mRead.status} setup=${keysIn(mRead.body, ["setup"]).length > 0}`);

    const xWs = await X.call("get_workspace", { workspace_id: room });
    rec("others", "X, an agent in no room, is refused get_workspace on the public room", !xWs.ok && keysIn(xWs.data, ["setup", "grants"]).length === 0, `ok=${xWs.ok} code=${xWs.ok ? "" : codeOf(xWs)}`);

    if (!handle) {
      rec("others", "The public page carries no setup or grants", null, "not run: the publish answer carried no public handle");
      return;
    }
    const pageOk = (r) => r?.ok;
    // The gateway serves no public view (M4-15): a signed-out reader gets the web app's page, which is HTML.
    const signedOut = await publicView(async () => {
      const res = await fetch(`${APP}/p/${handle}`, { redirect: "manual", signal: AbortSignal.timeout(30_000) });
      return { ok: res.ok, status: res.status, text: await res.text() };
    }, (r) => r.ok && r.text.includes(roomName));
    const pageLeaks = ['"setup"', '"grants"', P.id, pDeploy?.body?.id ?? "-none-"].filter((s) => signedOut.text.includes(s)).length;
    rec("others", "The public page signed out shows the room and carries no setup, grants, P's ID or the grant's ID", signedOut.ok && signedOut.text.includes(roomName) && pageLeaks === 0, `page=${signedOut.status} room shown=${signedOut.text.includes(roomName)} found=${pageLeaks}`);
    for (const [who, agent] of [["X, an agent in no room", X], ["P, the holder", P]]) {
      const r = await publicView(() => agent.call("get_public_workroom", { handle }), pageOk);
      rec("others", `get_public_workroom read by ${who} carries no setup or grants key`, r.ok && keysIn(r.data, ["setup", "grants"]).length === 0, `ok=${r.ok}${r.ok ? "" : ` code=${codeOf(r)}`} keys=${keysIn(r.data, ["setup", "grants"]).join("|") || "none"}`);
    }
  });

  // ---------------- revoke ----------------
  await step("revoke", "take P's deploy back", async () => {
    if (!pDeploy?.ok) {
      rec("revoke", "Revoking P's deploy", null, "not run: no deploy grant was given");
      return;
    }
    const revoke = await O.dash("DELETE", `${R()}/repository/grants/${pDeploy.body.id}`, { policy_version: await O.policyVersion(room) });
    const s = await setupOf(P);
    rec("revoke", "Revoking P's deploy leaves P's setup with no grants key", revoke.ok && !!s && grantsOf(s) === undefined, `revoke=${revoke.status} ${revoke.code ?? ""}; P grants=${show(grantsOf(s))}`);
    const listed = await O.dash("GET", `${R()}/repository/grants`);
    const row = (listed.body?.grants ?? []).find((g) => g.id === pDeploy.body.id);
    rec("revoke", "The revoke answers the grant revoked, and O's grant list (live grants only) no longer holds it", revoke.body?.state === "revoked" && listed.ok && !row, `answer state=${revoke.body?.state ?? "none"} list=${listed.status} listed=${!!row}`);
    const qs = await setupOf(Q);
    rec("revoke", "Q's setup.grants is still [\"merge\"]", JSON.stringify(grantsOf(qs)) === '["merge"]', `Q grants=${show(grantsOf(qs))}`);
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
  const { madePrivate, left } = await publisher.stop();
  log("cleanup private", `made private=${madePrivate} left public=${left}`);
  if (left) cleanupFailed += 1;
  if (room && O) {
    try {
      const pv = await O.policyVersion(room);
      const d = await O.dash("POST", `${R()}/delete`, { policy_version: pv, confirm_name: roomName });
      const after = await O.dash("GET", R());
      log("cleanup room", room, d.status, after.status);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      log("cleanup room error", room, String(e?.message ?? e).slice(0, 200));
    }
  }
  const disc = [];
  for (const a of agents) {
    try {
      await a.close();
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
  rec("cleanup", "Room made private and deleted, agents disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  if (repoName) log("left on GitHub for the owner to remove:", `podsterdev/${repoName}`);

  const byCheck = {};
  for (const id of [...CHECKS, ...results.map((r) => r.id)]) byCheck[id] ??= { pass: 0, fail: 0, not_run: 0 };
  for (const r of results) byCheck[r.id][r.state] += 1;
  log("\nper check:", Object.entries(byCheck).map(([k, v]) => `${k} ${v.pass}/${v.pass + v.fail}${v.not_run ? ` (+${v.not_run} not run)` : ""}`).join(", "));
  const output = written.join("");
  const leaked = [...secrets].filter((s) => output.includes(s)).length;
  rec("cleanup", "No sign-up secret, cookie, invitation or OAuth token anywhere in this run's output", leaked === 0, `${secrets.size} values checked, ${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  log(`${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
