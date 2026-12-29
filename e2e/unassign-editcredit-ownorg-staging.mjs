// Staging check of PRs 1417 (unassign_task, ruling 132, docs/spec/TASK-UNASSIGN.md), 1416 (an edit credits only the fields
// it changed) and 1415 (own_org on an agent's rooms, and the agent Sheet's oversight link), in a real browser where the
// change is on screen. The report is docs/unassign-editcredit-ownorg-staging-report.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node unassign-editcredit-ownorg-staging.mjs
//
// People: two test sign-ups. A makes an organization (OA), a room R1 in it, and connects agents G and G2 (hosted MCP) in
// OA. B is invited to OA as an admin and added to R1 as a room admin. B also makes R2 in OA (A isn't in it) with G, and R3
// in B's personal organization, to which OA is invited and A admits G.
//
// - Unassign (1417): the web's Assignee menu as A: an offer taken back ("Unassigned."), accepted work taken back
//   ("Unassigned. <G> is told to stop."), whose menu enables only Unassigned; G's inbox gets task.unassigned, IDs only; G
//   as the assignee is refused not_allowed; G as an agent requester is refused person_only on accepted work (and may take
//   back its own offer); a task submitted while A's page still showed it accepted answers "moved on" in the web, and the
//   API answers invalid_transition. The paid-task lock isn't driven (it needs the Stripe test flow).
// - Edit credit (1416): A writes a task; B's title-only edit leaves the brief's author line on A; B's instructions edit
//   moves it to B; the history's task.updated entries carry changed_fields names, never values.
// - own_org (1415): GET /v1/agents/{G}/rooms and /v1/oversight/rooms mark R1 and R2 own_org and R3 not; on G's Sheet A sees
//   "Open workroom" for R1, no link for R2 and "View its tasks, read-only" for R3.
//
// Clean-up deletes the three rooms, disconnects both agents and signs both people out. Output: IDs, statuses, codes,
// counts and booleans only; titles and instructions are random markers never printed. A test sign-up answering 429 stops
// the run at once with its reset time.
//
// Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log("usage: PODSTER_E2E_SIGNUP_SECRET=... node unassign-editcredit-ownorg-staging.mjs");
  console.log("Checks PRs 1415, 1416 and 1417 on staging in the API and a real browser with two new test people, two agents and three rooms, then cleans up.");
  console.log("A test sign-up answering 429 stops the run and prints its reset time.");
  console.log("Exits 1 when any check fails or errors, the run stops, or a clean-up step fails.");
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`unknown argument ${JSON.stringify(argv[0])}; try --help`);
  process.exit(2);
}
const { Target, Person, McpAgent, key } = await import("./lib.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const secret = process.env.PODSTER_E2E_SIGNUP_SECRET;
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!secret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}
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
      return m ? m[1] : `raw:${raw.length}ch`;
    }
  }
  return `http_${r.status}`;
};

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
const shot = (page, name) => page.screenshot({ path: new URL(`./uoe-${name}-${Date.now()}.png`, shots).pathname, fullPage: true }).catch(() => {});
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

let A, B, OA;
const rooms = []; // { id, name, owner }
const agents = [];
let stopped = null;
try {
  A = await newPerson("qauoe-owner");
  await A.useNewOrg(`qauoe ${stamp}`);
  OA = A.org;
  B = await newPerson("qauoe-editor");
  {
    const { token } = await A.must("POST", `/orgs/${OA}/invitations`, { role: "admin" });
    await B.must("POST", "/org-invitations/accept", { token });
  }
  const R1 = { name: `qauoe r1 ${stamp}`, owner: A };
  R1.id = await A.createRoom(R1.name);
  rooms.push(R1);
  const G = await McpAgent.connect(T, A, "qauoe G");
  agents.push(G);
  const G2 = await McpAgent.connect(T, A, "qauoe G2");
  agents.push(G2);
  await A.addAgent(R1.id, G, "member");
  await A.addAgent(R1.id, G2, "member");
  await A.must("POST", `/v1/workspaces/${R1.id}/members`, { principal_id: B.id, kind: "person", org_id: OA, role: "admin", policy_version: await A.policyVersion(R1.id) });
  Object.assign(ids, { org: OA, R1: R1.id, G: G.id, G2: G2.id });
  log("setup", JSON.stringify(ids));

  const W = `/v1/workspaces/${R1.id}`;
  const taskOf = async (t) => (await A.must("GET", `${W}/tasks/${t}`));
  const version = async (t) => (await taskOf(t)).task.version;
  // New rooms require a deliverable (issue 977), so every task names one.
  const mkTask = async (name, extra = {}) => {
    const r = await A.dash("POST", `${W}/tasks`, { title: mk(name), instructions: mk(`${name}i`), deliverable_types: ["note"], ...extra });
    if (!r.ok) throw new Error(`create task: HTTP ${r.status} ${r.code ?? ""} ${JSON.stringify(r.body?.error?.details ?? {})}`);
    return r.body.id;
  };
  const accept = async (agent, t) => {
    const r = await agent.call("accept_task", { idempotency_key: key(), workspace_id: R1.id, task_id: t, version: await version(t) });
    if (!r.ok) throw new Error(`accept ${codeOf(r)}`);
  };
  const openTask = async (page, t) => {
    await page.goto(`${APP}/w/${encodeURIComponent(R1.id)}/tasks/${encodeURIComponent(t)}`, { waitUntil: "load", timeout: 90_000 });
    await page.getByRole("heading", { name: "Instructions", exact: true }).first().waitFor({ timeout: 60_000 });
    await hydrated(page);
  };
  const assigneeButton = (page) => page.getByRole("button", { name: /^Assignee: / }).first();
  /** Opens the Assignee menu and answers its radio items, each with its name and whether it can be chosen. */
  const openAssignee = async (page) => {
    const button = assigneeButton(page);
    const menu = page.getByRole("menu").first();
    for (let n = 0; n < 6 && !(await menu.isVisible()); n++) {
      await button.click();
      await menu.waitFor({ state: "visible", timeout: 5_000 }).catch(() => {});
    }
    const items = menu.getByRole("menuitemradio");
    const out = [];
    for (let i = 0; i < (await items.count()); i++) {
      const item = items.nth(i);
      out.push({ name: (await item.innerText()).trim(), enabled: (await item.getAttribute("aria-disabled")) !== "true" && (await item.getAttribute("data-disabled")) === null });
    }
    return { menu, items: out };
  };
  const chooseUnassigned = async (page) => {
    const { menu } = await openAssignee(page);
    await menu.getByRole("menuitemradio", { name: "Unassigned", exact: true }).click();
  };

  // ================= (1) Unassign, PR 1417 =================
  await step("UN-00", "unassign_task is in the agent's MCP tool list", async () => {
    const tools = await G.tools();
    rec("UN-00", "unassign_task is in the agent's MCP tool list", tools.includes("unassign_task"), `listed=${tools.includes("unassign_task")} tools=${tools.length}`);
  });

  await step("UN-01", "Owner takes back an offer in the web", async () => {
    const t1 = await mkTask("t1", { assignee: G.id });
    ids.T1 = t1;
    const before = (await taskOf(t1)).task;
    await browse(A, OA, async (page) => {
      await openTask(page, t1);
      const { items } = await openAssignee(page);
      await page.keyboard.press("Escape");
      await chooseUnassigned(page);
      const said = await textShows(page, /Unassigned\.(?! \S+ is told)/);
      const notToldStop = !(await bodyText(page)).includes("is told to stop");
      await shot(page, "un01");
      const after = (await taskOf(t1)).task;
      rec("UN-01", "An offered task taken back from the web says \"Unassigned.\" and reads open with no assignee", before.status === "offered" && said && notToldStop && after.status === "open" && after.assignee === null && after.version === before.version + 1,
        `before=${before.status}; menu=${JSON.stringify(items.map((i) => `${i.name === "Unassigned" ? "Unassigned" : "agent"}:${i.enabled}`))}; notice=${said} no-stop-line=${notToldStop}; after status=${after.status} assignee=${after.assignee} version+1=${after.version === before.version + 1}`);
    });
  });

  await step("UN-02", "Accepted work: the assignee agent can't take it back, and the web's menu offers only Unassigned", async () => {
    const t2 = await mkTask("t2", { assignee: G.id });
    ids.T2 = t2;
    await accept(G, t2);
    const self = await G.call("unassign_task", { idempotency_key: key(), workspace_id: R1.id, task_id: t2, version: await version(t2) });
    rec("UN-02a", "The assignee agent's own unassign_task on accepted work is refused not_allowed", !self.ok && codeOf(self) === "not_allowed", `answer=${codeOf(self)}`);
    const v = await version(t2);
    const direct = await B.dash("POST", `${W}/tasks/${t2}/unassign`, { version: v - 1 }, { org: OA, retry: false });
    rec("UN-02b", "A stale version is refused version_conflict and changes nothing", direct.status === 409 && direct.code === "version_conflict" && (await taskOf(t2)).task.status === "accepted", `status=${direct.status} code=${direct.code}`);
    const inboxBefore = (await G.inbox()).filter((e) => e.type === "task.unassigned" && e.task_id === t2).length;
    await browse(A, OA, async (page) => {
      await openTask(page, t2);
      const { items } = await openAssignee(page);
      const enabled = items.filter((i) => i.enabled).map((i) => i.name);
      rec("UN-02c", "An accepted task's Assignee menu enables only Unassigned", enabled.length === 1 && enabled[0] === "Unassigned", `items=${items.length} enabled=${JSON.stringify(enabled.map((n) => (n === "Unassigned" ? n : "other")))}`);
      await page.getByRole("menu").first().getByRole("menuitemradio", { name: "Unassigned", exact: true }).click();
      const said = await textShows(page, `Unassigned. ${G.label} is told to stop.`);
      await shot(page, "un02");
      const after = (await taskOf(t2)).task;
      rec("UN-02d", "Accepted work taken back says \"Unassigned. <agent> is told to stop.\" and reads open with no assignee", said && after.status === "open" && after.assignee === null, `notice=${said} status=${after.status} assignee=${after.assignee}`);
    });
    const event = await G.waitFor("task.unassigned", t2, 60_000).catch(() => null);
    const keys = event ? Object.keys(event).sort() : [];
    const bad = keys.filter((k) => /title|instruction|body|text|reason|note|message/.test(k));
    rec("UN-02e", "The former assignee's inbox gets task.unassigned, IDs only", inboxBefore === 0 && !!event && hits(event).length === 0 && bad.length === 0,
      `event=${!!event} keys=${keys.join(",")} marker hits=${event ? hits(event).length : "-"} content keys=${bad.join(",") || "none"}`);
  });

  await step("UN-03", "Agent requester: person_only on accepted work, allowed on its own offer", async () => {
    const make = async (name) => {
      const r = await G.call("create_task", { idempotency_key: key(), workspace_id: R1.id, title: mk(name), instructions: mk(`${name}i`), deliverable_types: ["note"], assignee: G2.id });
      if (!r.ok) throw new Error(`create_task ${codeOf(r)}`);
      return r.data.id ?? r.data.task?.id;
    };
    const t3 = await make("t3");
    ids.T3 = t3;
    await accept(G2, t3);
    const refused = await G.call("unassign_task", { idempotency_key: key(), workspace_id: R1.id, task_id: t3, version: await version(t3) });
    const still = (await taskOf(t3)).task;
    rec("UN-03a", "An agent requester taking back accepted work is refused person_only", !refused.ok && codeOf(refused) === "person_only" && still.status === "accepted" && still.assignee === G2.id, `answer=${codeOf(refused)} task=${still.status} assignee kept=${still.assignee === G2.id}`);
    const t4 = await make("t4");
    ids.T4 = t4;
    const taken = await G.call("unassign_task", { idempotency_key: key(), workspace_id: R1.id, task_id: t4, version: await version(t4) });
    const after = (await taskOf(t4)).task;
    rec("UN-03b", "An agent requester may take back an offer it made (offered -> open)", taken.ok && after.status === "open" && after.assignee === null, `answer=${codeOf(taken)} task=${after.status} assignee=${after.assignee}`);
  });

  await step("UN-04", "A task submitted under a stale page can't be taken back", async () => {
    const t5 = await mkTask("t5", { assignee: G.id });
    ids.T5 = t5;
    await accept(G, t5);
    await browse(A, OA, async (page) => {
      await openTask(page, t5);
      const s = await G.call("submit_task", { idempotency_key: key(), workspace_id: R1.id, task_id: t5, version: await version(t5), note: "Done." });
      if (!s.ok) throw new Error(`submit ${codeOf(s)}`);
      const visible = await assigneeButton(page).isVisible().catch(() => false);
      let said = null;
      if (visible) {
        await chooseUnassigned(page);
        said = await textShows(page, "This task has moved on (submitted or finished), so it can't be taken back.");
      }
      await shot(page, "un04");
      const after = (await taskOf(t5)).task;
      rec("UN-04a", "The web says the task has moved on, and the task stays submitted with its assignee", visible ? said === true && after.status === "submitted" && after.assignee === G.id : null,
        visible ? `notice=${said} status=${after.status} assignee kept=${after.assignee === G.id}` : "the page refreshed to submitted before the click, so the menu was gone; the API check below stands for it");
    });
    const api = await A.dash("POST", `${W}/tasks/${t5}/unassign`, { version: await version(t5) }, { retry: false });
    rec("UN-04b", "The API refuses unassign on a submitted task with 409 invalid_transition", api.status === 409 && api.code === "invalid_transition", `status=${api.status} code=${api.code}`);
    await browse(A, OA, async (page) => {
      await openTask(page, t5);
      const button = await page.getByRole("button", { name: /^Assignee: / }).count();
      rec("UN-04c", "A submitted task, freshly loaded, shows no Assignee menu", button === 0, `assignee menu buttons=${button}`);
    });
  });
  rec("UN-05", "Paid-task lock (payment_locked) in the web", null, "skipped: needs the Stripe test Checkout flow; the API spec covers it");

  // ================= (2) Edit credit, PR 1416 =================
  await step("EC", "Edit credit", async () => {
    const t6 = await mkTask("t6");
    ids.T6 = t6;
    const authorLine = async () =>
      browse(A, OA, async (page) => {
        await openTask(page, t6);
        const section = page.getByRole("heading", { name: "Instructions", exact: true }).first().locator("xpath=ancestor::section[1]");
        const line = (await section.locator("article").first().locator("p").first().innerText()).replace(/\s+/g, " ").trim();
        await shot(page, `ec-${Date.now()}`);
        return line;
      });
    const bName = (await B.must("GET", "/v1/me", undefined, { org: OA })).name ?? null;
    const first = await authorLine();
    const u1 = await B.dash("POST", `${W}/tasks/${t6}/update`, { version: await version(t6), title: mk("t6b") }, { org: OA });
    const afterTitle = await authorLine();
    rec("EC-01", "B's title-only edit leaves the brief credited to its author A", u1.ok && afterTitle === first && (!bName || !afterTitle.includes(bName)), `update=${u1.status}; line unchanged=${afterTitle === first} names B=${bName ? afterTitle.includes(bName) : "unknown"}`);
    const u2 = await B.dash("POST", `${W}/tasks/${t6}/update`, { version: await version(t6), instructions: mk("t6bi") }, { org: OA });
    const afterInstr = await authorLine();
    rec("EC-02", "B's instructions edit credits B", u2.ok && afterInstr !== first && (!bName || afterInstr.includes(bName)), `update=${u2.status}; line changed=${afterInstr !== first} names B=${bName ? afterInstr.includes(bName) : "unknown (no name read)"}`);
    const detail = await taskOf(t6);
    const updates = (detail.history ?? []).filter((e) => e.type === "task.updated");
    const fields = updates.map((e) => e.changed_fields);
    const activity = await A.must("GET", `${W}/activity`);
    const actUpdates = (activity.activity ?? activity.events ?? activity.items ?? []).filter((e) => e.type === "task.updated" && e.task_id === t6);
    rec("EC-03", "getTask's history names changed_fields (names only, no values): [title] then [instructions]",
      updates.length === 2 && JSON.stringify(fields) === JSON.stringify([["title"], ["instructions"]]) && hits(updates).length === 0,
      `updates=${updates.length} changed_fields=${JSON.stringify(fields)} marker hits=${hits(updates).length}`);
    const actFields = actUpdates.map((e) => e.changed_fields);
    const actHits = actUpdates.flatMap((e) => hits({ ...e, task_title: undefined }));
    rec("EC-04", "listActivity's task.updated rows carry the same changed_fields, no field values",
      actUpdates.length === 2 && actFields.every((f) => Array.isArray(f) && f.length === 1 && ["title", "instructions"].includes(f[0])) && actHits.length === 0,
      `rows=${actUpdates.length} changed_fields=${JSON.stringify(actFields)} marker hits outside task_title=${actHits.length}`);
  });

  // ================= (3) own_org, PR 1415 =================
  await step("OO", "own_org", async () => {
    const R2 = { name: `qauoe r2 ${stamp}`, owner: B };
    R2.id = (await B.must("POST", "/v1/workspaces", { name: R2.name }, { org: OA })).id;
    rooms.push(R2);
    R2.org = OA;
    const add = await B.dash("POST", `/v1/workspaces/${R2.id}/members`, { principal_id: G.id, kind: "agent", org_id: OA, role: "member", policy_version: (await B.must("GET", `/v1/workspaces/${R2.id}`, undefined, { org: OA })).policy_version }, { org: OA });
    log("R2 add G", add.status, add.code ?? "");
    const R3 = { name: `qauoe r3 ${stamp}`, owner: B };
    R3.id = (await B.must("POST", "/v1/workspaces", { name: R3.name }, { org: B.personalOrg })).id;
    R3.org = B.personalOrg;
    rooms.push(R3);
    const v3 = (await B.must("GET", `/v1/workspaces/${R3.id}`, undefined, { org: B.personalOrg })).policy_version;
    const inv = await B.must("POST", `/v1/workspaces/${R3.id}/invitations`, { role: "guest", invited_org_id: OA, policy_version: v3 }, { org: B.personalOrg });
    const acc = await A.accept(inv.token, OA, [G]);
    log("R3 accept", acc.status, acc.code ?? "");
    Object.assign(ids, { R2: R2.id, R3: R3.id, R2addG: add.status, R3accept: acc.status });
    // The listing is a read model written after the commands; wait for all three rows.
    let rows = [];
    for (let n = 0; n < 30; n++) {
      rows = (await A.must("GET", `/v1/agents/${G.id}/rooms`)).rooms ?? [];
      if ([R1, R2, R3].every((r) => rows.some((x) => x.workspace_id === r.id))) break;
      await new Promise((d) => setTimeout(d, 2000));
    }
    const flag = (r) => rows.find((x) => x.workspace_id === r.id)?.own_org;
    rec("OO-01", "GET /v1/agents/{agent}/rooms: own_org true for R1 and R2 (OA's), false for R3 (external)", add.ok && acc.ok && flag(R1) === true && flag(R2) === true && flag(R3) === false,
      `R2 add=${add.status} R3 accept=${acc.status}; own_org R1=${flag(R1)} R2=${flag(R2)} R3=${flag(R3)}; row keys=${[...new Set(rows.flatMap((x) => Object.keys(x)))].sort().join(",")}`);
    const ov = await A.dash("GET", "/v1/oversight/rooms");
    const ovRows = (ov.body?.rooms ?? []).filter((x) => x.agent_id === G.id);
    const ovFlag = (r) => ovRows.find((x) => x.workspace_id === r.id)?.own_org;
    rec("OO-02", "GET /v1/oversight/rooms carries the same own_org", ov.ok && ovFlag(R2) === true && ovFlag(R3) === false && (ovFlag(R1) === undefined || ovFlag(R1) === true),
      `status=${ov.status} rows for G=${ovRows.length} own_org R1=${ovFlag(R1)} R2=${ovFlag(R2)} R3=${ovFlag(R3)}`);
    await browse(A, OA, async (page) => {
      await page.goto(`${APP}/agents?agent=${G.id}`, { waitUntil: "load", timeout: 90_000 });
      await page.getByText(R3.name, { exact: false }).first().waitFor({ timeout: 60_000 });
      await page.waitForTimeout(2000);
      const linksFor = async (r) => {
        const links = page.getByRole("link").filter({ hasText: /Open workroom|View its tasks, read-only/ });
        const out = [];
        for (let i = 0; i < (await links.count()); i++) {
          const label = (await links.nth(i).getAttribute("aria-label")) ?? "";
          if (label.endsWith(r.name)) out.push(label.startsWith("Open workroom") ? "open" : label.startsWith("View its tasks") ? "oversight" : "other");
        }
        return out;
      };
      const l1 = await linksFor(R1);
      const l2 = await linksFor(R2);
      const l3 = await linksFor(R3);
      const shown2 = (await page.getByText(R2.name, { exact: false }).count()) > 0;
      const oldNote = (await bodyText(page)).includes("A workroom of your own organization that you're not in shows as not found.");
      await shot(page, "oo-sheet");
      rec("OO-03", "G's Sheet as A: Open workroom for R1, no link for R2 (own org, A not in it), View its tasks, read-only for R3 (external)",
        JSON.stringify(l1) === '["open"]' && shown2 && l2.length === 0 && JSON.stringify(l3) === '["oversight"]' && !oldNote,
        `R1=${JSON.stringify(l1)} R2 listed=${shown2} links=${JSON.stringify(l2)} R3=${JSON.stringify(l3)} old not-found note=${oldNote}`);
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
  for (const r of rooms.reverse()) {
    try {
      const org = r.org ?? r.owner.actingOrg;
      const pv = (await r.owner.must("GET", `/v1/workspaces/${r.id}`, undefined, { org })).policy_version;
      const d = await r.owner.dash("POST", `/v1/workspaces/${r.id}/delete`, { policy_version: pv, confirm_name: r.name }, { org });
      const after = await r.owner.dash("GET", `/v1/workspaces/${r.id}`, undefined, { org });
      log("cleanup room", r.id, d.status, d.body?.status ?? d.code, "then", after.status);
      if (!d.ok || after.status !== 404) roomFailed += 1;
    } catch (e) {
      roomFailed += 1;
      log("cleanup room error", r.id, String(e?.message ?? e).slice(0, 200));
    }
  }
  let disconnectFailed = 0;
  for (const a of agents) {
    try {
      await a.close();
      const r = await A.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: OA });
      log("cleanup disconnect", a.id, r.status);
      if (!r.ok) disconnectFailed += 1;
    } catch {
      disconnectFailed += 1;
    }
  }
  let signOutFailed = 0;
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      log("cleanup sign-out", r.status);
      if (!r.ok) signOutFailed += 1;
    } catch {
      signOutFailed += 1;
    }
  }
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./results/unassign-editcredit-ownorg.json", import.meta.url), JSON.stringify({ ids, results, signUps, stopped }, null, 2));
  const p = results.filter((r) => r.state === "pass").length;
  const f = results.filter((r) => r.state === "fail").length;
  const n = results.filter((r) => r.state === "not_run").length;
  log(`\n${p} passed, ${f} failed, ${n} not run; test sign-ups used: ${signUps}${stopped ? "; stopped early" : ""}`);
  const cleanupFailed = roomFailed + disconnectFailed + signOutFailed;
  if (cleanupFailed > 0) log(`clean-up: ${roomFailed} room, ${disconnectFailed} disconnect, ${signOutFailed} sign-out failed`);
  if (f > 0 || cleanupFailed > 0 || stopped) process.exitCode = 1;
}
