// Staging check of what docs/unassign-editcredit-ownorg-staging-report.md left unverified for taking a task back
// (unassign_task, ruling 132, docs/spec/TASK-UNASSIGN.md), plus PR 1421 (the web's "moved on" message) and PR 1422 (a
// reassigned offer cancels the former agent's A2A remote task). The report is docs/unassign-rest-staging-report.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node unassign-rest-staging.mjs [--only RQ-01]
//
// `--only RQ-01` reruns just the requester case (RQ-01a and RQ-01b): two sign-ups and one agent G, with no remote agents,
// no A2A test key and no log tail.
//
// People: two test sign-ups. A makes an organization (OA) and room R1, connects agents G and G2 (hosted MCP, members) and
// two remote agents RA and RB (guests) whose A2A endpoints are the test server (e2e/a2a-test-server), their values sealed
// under its RUN_KEY as a2a-roundtrip.mjs does. B joins OA as an admin and R1 as a room admin.
//
// - RQ: when someone else takes a task back, the requester is told: a person requester (B) and an agent requester (G) each
//   get task.unassigned in their inbox, IDs only; the actor (A) doesn't; B's task page History names the take-back.
// - EW: edit credit through the web's own Edit task form, as B on A's task: a title-only edit leaves the brief credited to
//   A; an instructions edit moves it.
// - A2A: an accepted task offered to RA, taken back, sends CancelTask (the API's `a2a.cancel` log line for RA's attempt,
//   seen in `wrangler tail`) and nothing more is read back; an offered task reassigned from RA to RB cancels RA's remote
//   task (PR 1422) and RB's offer goes out and is accepted from its endpoint.
// - MO: a task submitted while A's page still shows it accepted, then Unassigned chosen: "This task has moved on…".
// - The paid-task lock isn't driven: funding needs a payee onboarded at Stripe, which this run can't do.
//
// The tail is `wrangler tail --env staging` on the API, with the ambient `wrangler login` and the account ID from
// CLOUDFLARE_ACCOUNT_ID or ~/.podster/cloudflare-account-id.staging (never printed). Without it, the A2A checks fall back to
// what the task shows, and say so.
//
// Clean-up deletes the room, deletes the remote agents' endpoints, disconnects every agent and signs both people out.
// Output: IDs, statuses, codes, counts and booleans only. Exit 0 when every check passed; 1 otherwise; 2 for an argument.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: PODSTER_E2E_SIGNUP_SECRET=... node unassign-rest-staging.mjs [--wrangler <bin>] [--only RQ-01]");
  console.log("Checks the rest of task unassign on staging (requester told, web edit credit, A2A cancel on unassign and reassign, moved on).");
  console.log("--only RQ-01 runs just the requester case (one agent, no A2A test key, no log tail).");
  console.log("Two test sign-ups; a 429 stops the run with its reset time. Exits 1 when any check fails or a clean-up step fails.");
  process.exit(0);
}
const opt = (name) => {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
};
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--wrangler" || argv[i] === "--only") i++;
  else {
    console.error(`unknown argument ${JSON.stringify(argv[i])}; try --help`);
    process.exit(2);
  }
}
const ONLY = opt("--only");
if (ONLY !== undefined && ONLY !== "RQ-01") {
  console.error(`--only takes RQ-01, not ${JSON.stringify(ONLY)}`);
  process.exit(2);
}
const full = ONLY === undefined;
const { Target, Person, McpAgent, key, linkedA2aToken, sleep } = await import("./lib.mjs");
const { runKey, seal } = await import("./a2a-test-server/seal.mjs");
const { openTail, tailFault, closeTails, ACCOUNT_ENV } = await import("./m5-tails.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const SERVER = "https://podster-a2a-test-staging.podster-dev.workers.dev";
const secret = process.env.PODSTER_E2E_SIGNUP_SECRET;
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!secret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}
let keyHex = "";
let runKeyValue = null;
if (full) {
  const keyFile = process.env.PODSTER_A2A_TEST_KEY_FILE ?? join(homedir(), ".config/podster/a2a-test-run.key");
  if ((statSync(keyFile).mode & 0o077) !== 0) {
    console.error(`${keyFile} must be readable by its owner only`);
    process.exit(2);
  }
  keyHex = readFileSync(keyFile, "utf8").trim();
  runKeyValue = await runKey(keyHex);
}

// Everything printed, so the end can check no token, secret or sealed bearer is in it.
const written = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return write(chunk, ...rest);
  };
}
const secrets = new Set([secret, keyHex]);

const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const hex = (n) => randomBytes(n).toString("hex");
const M = {};
const mk = (name) => (M[name] = `qa${name.toLowerCase()}${hex(6)}`);
const hits = (value) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return Object.entries(M).filter(([, v]) => text.includes(v)).map(([k]) => k);
};
const ids = {};
const results = [];
const log = (...a) => console.log(...a);
function rec(id, name, pass, detail) {
  const state = pass === null ? "not_run" : pass ? "pass" : "fail";
  results.push({ id, name, state, detail });
  log(`${{ pass: "PASS", fail: "FAIL", not_run: "NOT RUN" }[state]} ${id} ${name} :: ${detail}`);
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
      return m ? m[1] : `raw:${raw.length}ch`;
    }
  }
  return `http_${r.status}`;
};
const BAD_KEYS = /title|instruction|body|text|reason|note|message/;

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
  secrets.add(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

// ---- the API's log tail ----
const here = fileURLToPath(new URL(".", import.meta.url));
let tail = null;
if (full) {
  const bin = opt("--wrangler") ?? join(here, "../apps/api/node_modules/.bin/wrangler");
  if (!process.env[ACCOUNT_ENV]) {
    const file = join(homedir(), ".podster/cloudflare-account-id.staging");
    if (existsSync(file)) process.env[ACCOUNT_ENV] = readFileSync(file, "utf8").trim();
  }
  if (existsSync(bin)) {
    tail = openTail({ app: "api", bin, cwd: join(here, "../apps/api") });
    await sleep(10_000);
    const fault = tailFault(tail);
    log("api tail", fault ? `down: ${fault}` : "up");
    if (fault) tail = null;
  } else log("api tail: no wrangler at the given path; A2A checks fall back to task state");
}
/** The API's a2a.* log lines seen so far, parsed from each event's console logs. */
const a2aLines = () => {
  if (!tail) return [];
  const out = [];
  for (const v of tail.stream.values) {
    for (const l of v?.logs ?? []) {
      for (const m of l?.message ?? []) {
        try {
          const j = typeof m === "string" ? JSON.parse(m) : m;
          if (typeof j?.event === "string" && j.event.startsWith("a2a.")) out.push(j);
        } catch {}
      }
    }
  }
  return out;
};
const waitLine = async (test, ms) => {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = a2aLines().filter(test);
    if (found.length || Date.now() > deadline || !tail) return found;
    await sleep(2000);
  }
};

// ---- the browser ----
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
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce" });
    const host = new URL(APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => {
      const at = pair.indexOf("=");
      return { name: pair.slice(0, at), value: pair.slice(at + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" };
    });
    await context.addCookies([...cookies, { name: "podster-org", value: org, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    page.setDefaultTimeout(30_000);
    return await fn(page);
  } finally {
    await browser.close();
  }
};
const shots = new URL("./results/shots/", import.meta.url);
mkdirSync(shots, { recursive: true });
const shot = (page, name) => page.screenshot({ path: new URL(`./unr-${name}-${Date.now()}.png`, shots).pathname, fullPage: true }).catch(() => {});
async function hydrated(page) {
  await page.waitForFunction(() => [...document.querySelectorAll("a[href], button")].every((el) => Object.keys(el).some((n) => n.startsWith("__reactProps"))), null, { timeout: 60_000 }).catch(() => {});
}
const bodyText = async (page) => (await page.locator("body").innerText().catch(() => "")).replace(/\s+/g, " ");
async function textShows(page, test, ms = 30_000) {
  const start = Date.now();
  for (;;) {
    const text = await bodyText(page);
    if (typeof test === "string" ? text.includes(test) : test.test(text)) return true;
    if (Date.now() - start > ms) return false;
    await page.waitForTimeout(500);
  }
}

let A, B, OA, R1;
const agents = [];
const remotes = [];
let stopped = null;
const pending = [];
try {
  if (full) {
    const ready = await (await fetch(`${SERVER}/ready`)).json().catch(() => ({}));
    if (ready.ready !== true) throw new Stop("the A2A test server isn't ready");
  }
  A = await newPerson("qaunr-owner");
  await A.useNewOrg(`qaunr ${stamp}`);
  OA = A.org;
  B = await newPerson("qaunr-admin");
  {
    const { token } = await A.must("POST", `/orgs/${OA}/invitations`, { role: "admin" });
    await B.must("POST", "/org-invitations/accept", { token });
  }
  R1 = { name: `qaunr r1 ${stamp}` };
  R1.id = await A.createRoom(R1.name);
  const G = await McpAgent.connect(T, A, "qaunr G");
  agents.push(G);
  const G2 = full ? await McpAgent.connect(T, A, "qaunr G2") : null;
  if (G2) agents.push(G2);
  await A.addAgent(R1.id, G, "member");
  if (G2) await A.addAgent(R1.id, G2, "member");
  await A.must("POST", `/v1/workspaces/${R1.id}/members`, { principal_id: B.id, kind: "person", org_id: OA, role: "admin", policy_version: await A.policyVersion(R1.id) });
  const remote = async (label) => {
    const agent = await McpAgent.connect(T, A, label);
    agents.push(agent);
    secrets.add(agent.accessToken());
    await A.addAgent(R1.id, agent, "guest");
    const a2a = await linkedA2aToken(T, A, agent);
    secrets.add(a2a);
    const url = `${SERVER}/a2a`;
    const first = await agent.call("set_a2a_endpoint", { url });
    if (!first.ok) throw new Error(`set_a2a_endpoint: ${codeOf(first)}`);
    secrets.add(first.data.signing_secret);
    const bearer = await seal(runKeyValue, { s: first.data.signing_secret, a: a2a, x: Math.floor(Date.now() / 1000) + 3600 });
    secrets.add(bearer);
    const second = await agent.call("set_a2a_endpoint", { url, token: bearer });
    if (!second.ok || second.data?.token_state !== "stored") throw new Error(`set_a2a_endpoint token: ${codeOf(second)}`);
    remotes.push(agent);
    return agent;
  };
  const RA = full ? await remote("qaunr RA") : null;
  const RB = full ? await remote("qaunr RB") : null;
  Object.assign(ids, { org: OA, R1: R1.id, G: G.id, ...(full ? { G2: G2.id, RA: RA.id, RB: RB.id } : {}) });
  log("setup", JSON.stringify(ids));

  const W = `/v1/workspaces/${R1.id}`;
  const taskOf = async (t) => A.must("GET", `${W}/tasks/${t}`);
  const version = async (t) => (await taskOf(t)).task.version;
  const mkTask = async (who, name, extra = {}) => {
    const r = await who.dash("POST", `${W}/tasks`, { title: mk(name), instructions: mk(`${name}i`), deliverable_types: ["note"], ...extra }, { org: OA });
    if (!r.ok) throw new Error(`create task: HTTP ${r.status} ${r.code ?? ""}`);
    return r.body.id;
  };
  const unassign = async (who, t) => who.dash("POST", `${W}/tasks/${t}/unassign`, { version: await version(t) }, { org: OA, retry: false });
  /** A person's whole inbox, through the same route the web's Today reads. */
  const personInbox = async (p) => {
    const events = [];
    let after = 0;
    for (let n = 0; n < 40; n++) {
      const page = await p.must("GET", `/v1/inbox?after=${after}&limit=50`, undefined, { org: OA });
      events.push(...(page.events ?? []));
      if ((page.events ?? []).length < 50) break;
      after = page.events.at(-1).seq;
    }
    return events;
  };
  const waitPerson = async (p, t, ms = 60_000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const found = (await personInbox(p)).find((e) => e.type === "task.unassigned" && e.task_id === t);
      if (found || Date.now() > deadline) return found ?? null;
      await sleep(2000);
    }
  };
  const idOnly = (event) => {
    const keys = event ? Object.keys(event).sort() : [];
    return { keys, ok: !!event && hits(event).length === 0 && keys.every((k) => !BAD_KEYS.test(k)) };
  };
  const openTask = async (page, t) => {
    await page.goto(`${APP}/w/${encodeURIComponent(R1.id)}/tasks/${encodeURIComponent(t)}`, { waitUntil: "load", timeout: 90_000 });
    await page.getByRole("heading", { name: "Instructions", exact: true }).first().waitFor({ timeout: 60_000 });
    await hydrated(page);
  };

  // ================= (3) A2A, started first: each waits on the remote's reads =================
  const a2aUnassign = !full ? Promise.resolve() : step("A2A-01", "Unassign of accepted A2A work sends CancelTask", async () => {
    const t = await mkTask(A, "a1", { assignee: RA.id });
    ids.TA1 = t;
    const deadline = Date.now() + 5 * 60_000;
    let read;
    for (;;) {
      read = await taskOf(t);
      if (read.task.status !== "offered" || Date.now() > deadline) break;
      await sleep(3000);
    }
    const acceptedBy = read.history.find((h) => h.type === "task.accepted");
    if (read.task.status !== "accepted") throw new Error(`RA never accepted: ${read.task.status}`);
    const r = await unassign(A, t);
    const at = Date.now();
    const after = (await taskOf(t)).task;
    rec("A2A-01a", "RA's WORKING read accepts; A takes it back: open, no assignee", r.ok && acceptedBy?.origin === "a2a_remote" && after.status === "open" && after.assignee === null,
      `unassign=${codeOf(r)} accepted origin=${acceptedBy?.origin} status=${after.status} assignee=${after.assignee}`);
    const cancels = await waitLine((l) => l.event === "a2a.cancel" && l.agent === RA.id && l.workspace === R1.id, 3 * 60_000);
    rec("A2A-01b", "CancelTask goes to RA's endpoint once (API log a2a.cancel for RA's attempt)", tail ? cancels.length === 1 && cancels[0].outcome !== "failed" && cancels[0].outcome !== "skipped" : null,
      tail ? `a2a.cancel lines=${cancels.length} outcomes=${JSON.stringify(cancels.map((c) => c.outcome))} attempt=${cancels[0]?.attempt ?? "-"}` : "no tail: the request isn't visible from here");
    // Read 2 would have answered COMPLETED about two minutes after read 1. Wait past it.
    await sleep(Math.max(0, at + 4 * 60_000 - Date.now()));
    const late = await taskOf(t);
    const since = late.history.filter((h) => h.created_at > (late.history.find((x) => x.type === "task.unassigned")?.created_at ?? Infinity) && h.actor_id === RA.id);
    const reads = a2aLines().filter((l) => l.event === "a2a.read" && l.agent === RA.id && l.workspace === R1.id);
    rec("A2A-01c", "Nothing more is read back: four minutes on, the task is still open with no submission and nothing by RA", late.task.status === "open" && late.task.assignee === null && (late.submissions ?? []).length === 0 && since.length === 0,
      `status=${late.task.status} submissions=${(late.submissions ?? []).length} RA events after=${since.length}; RA read lines=${tail ? reads.length : "-"}`);
  });

  const a2aReassign = !full ? Promise.resolve() : step("A2A-02", "Reassigning an A2A offer cancels the old remote task and sends the new offer", async () => {
    const t = await mkTask(A, "a2", { assignee: RA.id });
    ids.TA2 = t;
    // The cancel needs RA's offer sent (a remote task ID). Reassign once it is, before read 1 accepts it (about a minute).
    const sent = await waitLine((l) => l.event === "a2a.send" && l.agent === RA.id && l.outcome === "sent" && l.workspace === R1.id, 30_000);
    if (!tail) await sleep(20_000);
    const before = (await taskOf(t)).task;
    if (before.status !== "offered") throw new Error(`not offered before the reassign: ${before.status}`);
    const r = await A.dash("POST", `${W}/tasks/${t}/assign`, { version: before.version, assignee: RB.id }, { org: OA, retry: false });
    rec("A2A-02a", "The offer to RA is reassigned to RB", r.ok && r.body?.assignee === RB.id && r.body?.status === "offered", `assign=${codeOf(r)} RA send seen=${tail ? sent.length : "-"}`);
    const cancels = await waitLine((l) => l.event === "a2a.cancel" && l.agent === RA.id && l.workspace === R1.id, 3 * 60_000);
    rec("A2A-02b", "CancelTask goes to RA's endpoint for the reassigned task (API log a2a.cancel)", tail ? sent.length > 0 && cancels.length === 1 && cancels[0].outcome !== "failed" && cancels[0].outcome !== "skipped" : null,
      tail ? `a2a.cancel lines=${cancels.length} outcomes=${JSON.stringify(cancels.map((c) => c.outcome))}` : "no tail: the request isn't visible from here");
    const deadline = Date.now() + 5 * 60_000;
    let read;
    for (;;) {
      read = await taskOf(t);
      if (read.task.status !== "offered" || Date.now() > deadline) break;
      await sleep(3000);
    }
    const acc = read.history.find((h) => h.type === "task.accepted");
    const rbSent = a2aLines().filter((l) => l.event === "a2a.send" && l.agent === RB.id && l.outcome === "sent");
    const raAfter = read.history.filter((h) => h.actor_id === RA.id);
    rec("A2A-02c", "RB's offer goes out and RB's endpoint accepts it; RA does nothing more", read.task.status === "accepted" && read.task.assignee === RB.id && acc?.actor_id === RB.id && acc?.origin === "a2a_remote" && raAfter.length === 0,
      `status=${read.task.status} assignee RB=${read.task.assignee === RB.id} accepted origin=${acc?.origin} RB send lines=${tail ? rbSent.length : "-"} RA events=${raAfter.length}`);
    // End it, so nothing is read back after the run.
    const c = await A.dash("POST", `${W}/tasks/${t}/cancel`, { version: read.task.version, reason: "End of the check." }, { org: OA });
    log("A2A-02 cancel", c.status, c.code ?? "");
  });

  pending.push(a2aUnassign, a2aReassign);

  // ================= (1) The requester is told =================
  await step("RQ-01", "A person requester is told when the owner takes back", async () => {
    const t = await mkTask(B, "q1", { assignee: G.id });
    ids.TQ1 = t;
    const r = await unassign(A, t);
    const toB = await waitPerson(B, t);
    const toG = await G.waitFor("task.unassigned", t, 60_000).catch(() => null);
    const toA = (await personInbox(A)).filter((e) => e.type === "task.unassigned" && e.task_id === t).length;
    const b = idOnly(toB);
    const g = idOnly(toG);
    rec("RQ-01a", "B (requester, person) and G (former assignee) each get task.unassigned, IDs only; A (actor) doesn't", r.ok && b.ok && g.ok && toA === 0 && toB?.actor_id === A.id,
      `unassign=${codeOf(r)} B event=${!!toB} keys=${b.keys.join(",")} actor is A=${toB?.actor_id === A.id}; G event=${!!toG}; A's own=${toA}`);
    await browse(B, OA, async (page) => {
      await openTask(page, t);
      // The task's History is behind its Activity tab (run 2 looked on the Discussion tab and missed it).
      const tab = page.getByRole("tab", { name: "Activity", exact: true });
      const clicked = await tab.click().then(() => true, () => false);
      const selected = (await tab.getAttribute("aria-selected").catch(() => null)) === "true";
      const shown = await textShows(page, "took this task back from its assignee", 20_000);
      await shot(page, "rq01");
      rec("RQ-01b", "B's task page History names the take-back", shown, `activity tab clicked=${clicked} selected=${selected} label shown=${shown}`);
    });
  });

  if (full) await step("RQ-02", "An agent requester is told when the owner takes back accepted work", async () => {
    const c = await G.call("create_task", { idempotency_key: key(), workspace_id: R1.id, title: mk("q2"), instructions: mk("q2i"), deliverable_types: ["note"], assignee: G2.id });
    if (!c.ok) throw new Error(`create_task ${codeOf(c)}`);
    const t = c.data.id ?? c.data.task?.id;
    ids.TQ2 = t;
    const a = await G2.call("accept_task", { idempotency_key: key(), workspace_id: R1.id, task_id: t, version: await version(t) });
    if (!a.ok) throw new Error(`accept ${codeOf(a)}`);
    const r = await unassign(A, t);
    const toG = await G.waitFor("task.unassigned", t, 60_000).catch(() => null);
    const toG2 = await G2.waitFor("task.unassigned", t, 60_000).catch(() => null);
    const g = idOnly(toG);
    rec("RQ-02", "G (requester, agent) and G2 (former assignee) each get task.unassigned, IDs only", r.ok && g.ok && idOnly(toG2).ok,
      `unassign=${codeOf(r)} G event=${!!toG} keys=${g.keys.join(",")} G2 event=${!!toG2}`);
  });

  // ================= (2) Edit credit through the web's Edit task form =================
  if (full) await step("EW", "Edit credit through the web form", async () => {
    const t = await mkTask(A, "e1");
    ids.TE1 = t;
    const authorLine = async () =>
      browse(A, OA, async (page) => {
        await openTask(page, t);
        const section = page.getByRole("heading", { name: "Instructions", exact: true }).first().locator("xpath=ancestor::section[1]");
        return (await section.locator("article").first().locator("p").first().innerText()).replace(/\s+/g, " ").trim();
      });
    const editAsB = async (fill) =>
      browse(B, OA, async (page) => {
        await openTask(page, t);
        await page.getByRole("button", { name: "Edit task", exact: true }).click();
        const form = page.getByRole("form", { name: "Edit task" });
        await form.waitFor();
        await fill(page, form);
        await form.getByRole("button", { name: /^Save/ }).click();
        const saved = await textShows(page, "Saved your edit.");
        await shot(page, `ew-${Date.now()}`);
        return saved;
      });
    const first = await authorLine();
    const title = mk("e1b");
    const s1 = await editAsB(async (_page, form) => form.locator("#edit-title").fill(title));
    const afterTitle = await authorLine();
    const r1 = (await taskOf(t)).task;
    rec("EW-01", "B's title-only edit in the web's Edit task form leaves the brief credited to A", s1 && r1.title === title && afterTitle === first, `saved=${s1} title stored=${r1.title === title} line unchanged=${afterTitle === first}`);
    const instr = mk("e1bi");
    const s2 = await editAsB(async (page, form) => {
      const box = form.locator("#edit-instructions");
      await box.click();
      await page.waitForTimeout(1500);
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type(instr);
    });
    const afterInstr = await authorLine();
    const detail = await taskOf(t);
    const fields = (detail.history ?? []).filter((e) => e.type === "task.updated").map((e) => e.changed_fields);
    rec("EW-02", "B's instructions edit in the form moves the credit away from A", s2 && detail.task.instructions.trim() === instr && afterInstr !== first && JSON.stringify(fields) === JSON.stringify([["title"], ["instructions"]]),
      `saved=${s2} instructions stored=${detail.task.instructions.trim() === instr} line changed=${afterInstr !== first} changed_fields=${JSON.stringify(fields)}`);
  });

  // ================= (4) "Moved on" from a stale page (PR 1421) =================
  if (full) await step("MO", "Moved on from a stale page", async () => {
    const t = await mkTask(A, "m1", { assignee: G.id });
    ids.TM1 = t;
    const a = await G.call("accept_task", { idempotency_key: key(), workspace_id: R1.id, task_id: t, version: await version(t) });
    if (!a.ok) throw new Error(`accept ${codeOf(a)}`);
    await browse(A, OA, async (page) => {
      await openTask(page, t);
      const s = await G.call("submit_task", { idempotency_key: key(), workspace_id: R1.id, task_id: t, version: await version(t), note: "Done." });
      if (!s.ok) throw new Error(`submit ${codeOf(s)}`);
      const button = page.getByRole("button", { name: /^Assignee: / }).first();
      const visible = await button.isVisible().catch(() => false);
      let said = null;
      let conflictBox = null;
      if (visible) {
        const menu = page.getByRole("menu").first();
        for (let n = 0; n < 6 && !(await menu.isVisible()); n++) {
          await button.click();
          await menu.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
        }
        await menu.getByRole("menuitemradio", { name: "Unassigned", exact: true }).click();
        said = await textShows(page, "This task has moved on (submitted or finished), so it can't be taken back.");
        conflictBox = (await bodyText(page)).includes("This task changed while you were editing");
      }
      await shot(page, "mo");
      const after = (await taskOf(t)).task;
      rec("MO-01", "The stale page says the task has moved on (not the generic conflict box); the task stays submitted with its assignee", visible ? said === true && !conflictBox && after.status === "submitted" && after.assignee === G.id : null,
        visible ? `moved-on notice=${said} conflict box=${conflictBox} status=${after.status} assignee kept=${after.assignee === G.id}` : "the page refreshed before the click, so the menu was gone");
    });
  });

  await Promise.all([a2aUnassign, a2aReassign]);
  if (full) rec("PT-01", "Paid-task lock (payment_locked)", null, "not covered: funding needs a payee onboarded at Stripe (Connect onboarding plus operator approval), which no existing staging flow does without an owner step");
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    log("STOPPED", e.message);
  } else {
    log("ERROR", String(e?.message ?? e).slice(0, 300));
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  await Promise.allSettled(pending);
  let failed = 0;
  if (R1?.id) {
    try {
      const pv = (await A.must("GET", `/v1/workspaces/${R1.id}`, undefined, { org: OA })).policy_version;
      const d = await A.dash("POST", `/v1/workspaces/${R1.id}/delete`, { policy_version: pv, confirm_name: R1.name }, { org: OA });
      const after = await A.dash("GET", `/v1/workspaces/${R1.id}`, undefined, { org: OA });
      log("cleanup room", R1.id, d.status, d.body?.status ?? d.code, "then", after.status);
      if (!d.ok || after.status !== 404) failed += 1;
    } catch (e) {
      failed += 1;
      log("cleanup room error", String(e?.message ?? e).slice(0, 200));
    }
  }
  for (const a of remotes) {
    const r = await a.call("delete_a2a_endpoint", {}).catch(() => ({ ok: false }));
    log("cleanup endpoint", a.id, r.ok ? "deleted" : codeOf(r));
    if (!r.ok) failed += 1;
  }
  for (const a of agents) {
    try {
      await a.close();
      const r = await A.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: OA });
      log("cleanup disconnect", a.id, r.status);
      if (!r.ok) failed += 1;
    } catch {
      failed += 1;
    }
  }
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      log("cleanup sign-out", r.status);
      if (!r.ok) failed += 1;
    } catch {
      failed += 1;
    }
  }
  if (tail) {
    const lines = a2aLines();
    log("tail a2a lines", lines.length, JSON.stringify(lines.filter((l) => [ids.RA, ids.RB].includes(l.agent)).map((l) => `${l.event}:${l.agent === ids.RA ? "RA" : "RB"}:${l.outcome}`)));
    closeTails([tail]);
  }
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL(full ? "./results/unassign-rest.json" : "./results/unassign-rest-rq01.json", import.meta.url), JSON.stringify({ ids, results, signUps, stopped }, null, 2));
  const p = results.filter((r) => r.state === "pass").length;
  const f = results.filter((r) => r.state === "fail").length;
  const n = results.filter((r) => r.state === "not_run").length;
  const leaked = [...secrets].filter((s) => s && written.some((w) => w.includes(s))).length;
  log(`\n${p} passed, ${f} failed, ${n} not run; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}; clean-up failures: ${failed}; secrets in output: ${leaked}`);
  if (f > 0 || failed > 0 || stopped || leaked > 0) process.exitCode = 1;
  process.exit();
}
