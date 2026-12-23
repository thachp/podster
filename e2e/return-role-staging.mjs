// Staging check of PR 1343: an agent its own organization brings back keeps the narrower of its earlier role and the
// invitation's, so a Guest that returns through a Member invitation is still a Guest. It reuses the setup of
// clear-removal-rest-staging.mjs, with no web app.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node return-role-staging.mjs
//
// People: two takes of staging's test sign-up. The owner makes an organization and a private room. The partner makes a
// second organization, of which they are the admin, and links three MCP agents, G, W and N. G and W join the room as
// Guests through one Guest organization invitation that the partner accepts.
//
// - env: while G is a current Guest, G's app-env read (list_app_env) is refused, and the owner's own read answers 200,
//   which shows the app-env route is on on staging.
// - cleared: the owner removes G and clears the removal, then makes a Member organization invitation. The partner
//   accepts it with G. The room read shows G as guest with exactly the access it had before, and the audit entry's
//   prior and new roles are both guest. G's app-env read is refused with the same code as when it was a current Guest.
// - widen: the owner changes G's role to member through the role route. The read shows member with the Member preset,
//   and G's app-env read now answers.
// - withdrawn: the partner withdraws W, the owner makes a Member invitation, and the partner accepts it with W. The read
//   shows W as guest with the access it had before.
// - control: the partner accepts a Member invitation with N, which was never in the room. N is a member.
// - cleanup: pending invitations withdrawn, the room deleted, the agents disconnected, the people signed out.
//
// If G or W comes back as member, that's the bug PR 1343 fixed: the run fails and prints the calls that led there.
//
// Output: IDs, statuses, codes, roles, presets and booleans only. Invitation tokens stay in memory; every credential is
// checked absent from the output at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node return-role-staging.mjs

Checks, on staging, that an agent its own organization brings back keeps the narrower of its earlier role and the
invitation's (PR 1343): a Guest removed and cleared, or withdrawn by its organization, comes back through a Member
invitation as a Guest, a role-keyed read (app env) refuses it as it does a current Guest, and the owner can then widen
it to member through the role route. An agent never in the room takes the Member invitation's role. Uses two new test
people, three agents and one room; no repository, preview, upload or web page. Clean-up withdraws pending invitations,
deletes the room, disconnects the agents and signs the people out. Output: IDs, statuses, codes, roles and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`return-role-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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

const { Target, Person, McpAgent } = await import("./lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qarr ${stamp}`;
const say = (line = "") => console.log(line);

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
    rec(id, name, false, `error: ${String(error?.message ?? error).slice(0, 300)}`);
  }
};
/** The calls that led to a wrong role, printed when one comes back as member: method, path shape and answer only. */
const trail = [];
const log = (line) => trail.push(line);

// ---- people and agents ----
const sessions = [];
const people = [];
const agents = [];
const tokens = [];
async function newPerson(label) {
  const cookie = await Person.testSessionCookie(T, label, signupSecret);
  sessions.push(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}
const tokensSeen = () => agents.flatMap(({ agent }) => [agent.provider?.tokens?.()?.access_token, agent.provider?.tokens?.()?.refresh_token]).filter(Boolean);

// ---- the run's state ----
let owner, partner, partnerOrg;
let G, W, N;
let room, roomName;
const W_ = () => `/v1/workspaces/${room}`;
const roomRead = () => owner.must("GET", W_());
const memberOf = (read, id) => (read.members ?? []).find((m) => m.principal_id === id) ?? null;
const removedOf = (read, id) => (Array.isArray(read.removed) ? read.removed.find((r) => r.principal_id === id) : undefined) ?? null;
/** Role and access of a member, for comparing before and after; IDs and times left out. */
const grantOf = (m) => (m ? JSON.stringify({ role: m.role, access: m.access ?? null, guest_can_create: m.guest_can_create ?? null }) : "none");
async function newInvitation(role) {
  const made = await owner.invite(room, partnerOrg, { role });
  if (made.token) tokens.push(made.token);
  log(`owner POST /v1/workspaces/{room}/invitations {role: ${role}, invited_org_id: partner org} -> 200`);
  return made;
}
/** An MCP refusal's code, and nothing else of its text. */
const codeOf = (answer) => {
  if (answer.ok) return "ok";
  const text = String(answer.code ?? "");
  try {
    const parsed = JSON.parse(text);
    const c = parsed?.error?.code ?? parsed?.code;
    if (typeof c === "string") return c;
  } catch {}
  return /\b([a-z]+(?:_[a-z]+)+)\b/.exec(text)?.[1] ?? /^([a-z_]{3,40})\b/.exec(text)?.[1] ?? "unrecognised";
};
const envRead = async (agent) => codeOf(await agent.call("list_app_env", { workspace_id: room }));

// ======================================================================================================================
let stopped = null;
const grantsBefore = {};
let guestEnvCode = null;
const LABELS = { G: `${RUN} agent G`, W: `${RUN} agent W`, N: `${RUN} agent N` };
try {
  // ---------------- setup ----------------
  const card = await T.http("/.well-known/agent-configuration", { headers: { accept: "application/json" } });
  if (card.status !== 200) throw new Stop(`staging's agent configuration answered ${card.status}`);
  owner = await newPerson("qarr-owner");
  await owner.useNewOrg(`${RUN} team`);
  partner = await newPerson("qarr-partner");
  await partner.useNewOrg(`${RUN} partner`);
  partnerOrg = partner.org;
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  for (const [k, label] of Object.entries(LABELS)) {
    const agent = await McpAgent.connect(T, partner, label);
    agents.push({ agent, linker: partner });
    if (k === "G") G = agent;
    if (k === "W") W = agent;
    if (k === "N") N = agent;
  }
  say(`     owner ${owner.id}; partner ${partner.id}; organization ${owner.org}; partner organization ${partnerOrg}; room ${room}; G ${G.id}; W ${W.id}; N ${N.id}`);
  const first = await newInvitation("guest");
  const joined = await partner.accept(first.token, partnerOrg, [G, W]);
  log(`partner POST /v1/invitations/accept {org: partner org, agents: [G, W]} -> ${joined.status}`);
  if (!joined.ok) throw new Stop(`the agents joining: ${joined.status} ${joined.code ?? ""}`);
  const read0 = await roomRead();
  for (const [k, a] of Object.entries({ G, W })) grantsBefore[k] = grantOf(memberOf(read0, a.id));
  const guests = [G, W].every((a) => memberOf(read0, a.id)?.role === "guest" && memberOf(read0, a.id)?.org_id === partnerOrg);
  rec("setup", "G and W join as Guests through one Guest invitation the partner accepts", guests, `guests=${guests} G=${memberOf(read0, G.id)?.role}/${memberOf(read0, G.id)?.access?.preset ?? "-"} W=${memberOf(read0, W.id)?.role}/${memberOf(read0, W.id)?.access?.preset ?? "-"}`);

  // ---------------- env: the role-keyed read, while G is a current Guest ----------------
  let envOn = false;
  await step("env", "app env while G is a current Guest", async () => {
    const mine = await owner.dash("GET", `${W_()}/app-env`);
    envOn = mine.status === 200;
    guestEnvCode = await envRead(G);
    rec("env", "The owner's app-env read answers 200, so the route is on on staging, and G's, as a current Guest, is refused", envOn && guestEnvCode !== "ok", `owner=${mine.status} ${mine.code ?? ""} G as a guest=${guestEnvCode}`);
  });

  // ---------------- cleared: removed, cleared, back through a Member invitation ----------------
  await step("cleared", "G removed, cleared, then back through a Member invitation", async () => {
    await owner.revoke(room, G.id);
    log("owner DELETE /v1/workspaces/{room}/members/{G} -> 200");
    await owner.must("POST", `${W_()}/members/${G.id}/clear-removal`, { policy_version: await owner.policyVersion(room) });
    log("owner POST /v1/workspaces/{room}/members/{G}/clear-removal -> 200");
    const mid = await roomRead();
    rec("cleared", "The owner removes G and clears the removal; G is listed removal_cleared and isn't a member", removedOf(mid, G.id)?.revocation_reason === "removal_cleared" && !memberOf(mid, G.id), `G=${removedOf(mid, G.id)?.revocation_reason ?? "-"} member=${!!memberOf(mid, G.id)}`);
    const inv = await newInvitation("member");
    const listed = ((await owner.must("GET", `${W_()}/invitations`)).invitations ?? []).find((i) => i.id === inv.id);
    const res = await partner.accept(inv.token, partnerOrg, [G]);
    log(`partner POST /v1/invitations/accept {org: partner org, agents: [G]} -> ${res.status} ${res.code ?? ""}`);
    const read = await roomRead();
    const m = memberOf(read, G.id);
    log(`owner GET /v1/workspaces/{room} -> G role ${m?.role ?? "-"} preset ${m?.access?.preset ?? "-"}`);
    if (m?.role === "member") say(`BUG G came back as member. Calls:\n  ${trail.join("\n  ")}`);
    rec("cleared", "The invitation is a Member organization invitation for the partner's organization", listed?.role === "member" && listed?.invited_org_id === partnerOrg, `role=${listed?.role ?? "-"} partner org=${listed?.invited_org_id === partnerOrg}`);
    rec("cleared", "The partner accepts it with G; the room read shows G as guest with exactly the access it had before, and not removed", res.ok && m?.role === "guest" && grantOf(m) === grantsBefore.G && !removedOf(read, G.id), `${res.status} ${res.code ?? ""} role=${m?.role ?? "-"} preset=${m?.access?.preset ?? "-"} same access=${grantOf(m) === grantsBefore.G} listed removed=${!!removedOf(read, G.id)}`);
    const added = (await owner.audit(room)).filter((a) => a.action === "member.added" && a.target_id === G.id).at(-1);
    const roles = added ? [JSON.parse(added.prior_json ?? "{}").role, JSON.parse(added.new_json ?? "{}").role] : [];
    rec("cleared", "The audit entry for G's return records guest as both its earlier and its new role", roles[0] === "guest" && roles[1] === "guest", `prior=${roles[0] ?? "-"} new=${roles[1] ?? "-"}`);
    if (!envOn) {
      rec("cleared", "G's app-env read is refused as a current Guest's is", null, "app env isn't reachable on staging, so skipped");
    } else {
      const code = await envRead(G);
      rec("cleared", "G's app-env read is refused with the same code as when G was a current Guest", code !== "ok" && code === guestEnvCode, `returned=${code} as a guest=${guestEnvCode}`);
    }
  });

  // ---------------- widen: the role route ----------------
  await step("widen", "the owner widens G to member", async () => {
    const changed = await owner.dash("POST", `${W_()}/members/${G.id}/role`, { role: "member", policy_version: await owner.policyVersion(room) });
    const read = await roomRead();
    const m = memberOf(read, G.id);
    rec("widen", "The owner changes G's role to member through the role route; the read shows member with the Member preset", changed.ok && m?.role === "member" && m?.access?.preset === "member", `${changed.status} ${changed.code ?? ""} role=${m?.role ?? "-"} preset=${m?.access?.preset ?? "-"}`);
    if (envOn) {
      const code = await envRead(G);
      rec("widen", "G's app-env read now answers", code === "ok", `G=${code}`);
    }
  });

  // ---------------- withdrawn: its organization withdraws it, then accepts a Member invitation ----------------
  await step("withdrawn", "W withdrawn by its organization, then back through a Member invitation", async () => {
    const gone = await partner.dash("POST", `${W_()}/members/${W.id}/withdraw`, {});
    log(`partner POST /v1/workspaces/{room}/members/{W}/withdraw -> ${gone.status} ${gone.code ?? ""}`);
    const mid = await roomRead();
    rec("withdrawn", "The partner withdraws W; W isn't a member", gone.ok && !memberOf(mid, W.id), `${gone.status} ${gone.code ?? ""} member=${!!memberOf(mid, W.id)}`);
    const inv = await newInvitation("member");
    const res = await partner.accept(inv.token, partnerOrg, [W]);
    log(`partner POST /v1/invitations/accept {org: partner org, agents: [W]} -> ${res.status} ${res.code ?? ""}`);
    const read = await roomRead();
    const m = memberOf(read, W.id);
    log(`owner GET /v1/workspaces/{room} -> W role ${m?.role ?? "-"} preset ${m?.access?.preset ?? "-"}`);
    if (m?.role === "member") say(`BUG W came back as member. Calls:\n  ${trail.join("\n  ")}`);
    rec("withdrawn", "The partner accepts a Member invitation with W; the read shows W as guest with exactly the access it had before", res.ok && m?.role === "guest" && grantOf(m) === grantsBefore.W, `${res.status} ${res.code ?? ""} role=${m?.role ?? "-"} preset=${m?.access?.preset ?? "-"} same access=${grantOf(m) === grantsBefore.W}`);
  });

  // ---------------- control: an agent never in the room ----------------
  await step("control", "N through a Member invitation", async () => {
    const inv = await newInvitation("member");
    const res = await partner.accept(inv.token, partnerOrg, [N]);
    const m = memberOf(await roomRead(), N.id);
    rec("control", "The partner accepts a Member invitation with N, never in the room; N is a member with the Member preset", res.ok && m?.role === "member" && m?.access?.preset === "member", `${res.status} ${res.code ?? ""} role=${m?.role ?? "-"} preset=${m?.access?.preset ?? "-"}`);
  });
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    say(`STOP ${e.message}`);
  } else {
    say(`ERROR ${String(e?.message ?? e).slice(0, 300)}`);
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  // ---------------- clean-up ----------------
  let cleanupFailed = 0;
  if (owner && room) {
    try {
      const pending = (await owner.must("GET", `${W_()}/invitations`)).invitations ?? [];
      for (const inv of pending.filter((i) => i.status !== "declined")) {
        const w = await owner.dash("DELETE", `${W_()}/invitations/${inv.id}`, { policy_version: await owner.policyVersion(room) });
        say(`cleanup: invitation ${inv.id} withdraw ${w.status} ${w.code ?? ""}`);
        if (!w.ok) cleanupFailed += 1;
      }
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: withdrawing invitations failed: ${String(e?.message ?? e).slice(0, 200)}`);
    }
    try {
      const d = await owner.dash("POST", `${W_()}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: roomName });
      const after = await owner.dash("GET", W_());
      say(`cleanup: room ${room} delete ${d.status} ${d.code ?? ""}, then read ${after.status}`);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: room ${room} delete failed: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  const agentTokens = tokensSeen();
  for (const { agent, linker } of agents) {
    await agent.close().catch(() => null);
    const gone = await linker.dash("POST", `/agents/${agent.id}/disconnect`, {}).catch(() => null);
    say(`cleanup: agent ${agent.id} ${gone?.status === 200 ? "disconnected" : "could NOT be disconnected"}`);
    if (gone?.status !== 200) cleanupFailed += 1;
  }
  for (const p of people) {
    const out = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" }).catch(() => null);
    say(`cleanup: ${p.label} sign-out ${out?.status ?? "failed"}`);
    if (!out?.ok) cleanupFailed += 1;
  }
  rec("cleanup", "Invitations withdrawn, room deleted, agents disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...agentTokens, ...tokens].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session, agent token or invitation token in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
