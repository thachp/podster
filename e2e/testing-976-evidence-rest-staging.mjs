// Staging check of what slice T5's first run left (issue 976; docs/testing-976-staging-report.md, "Evidence files, slice
// T5 (2026-12-23)", "Still not covered"): an unfinished evidence reservation ending at once, its space freed (PR 1356), on
// a task cancel, an uploader's departure and a tester being taken off; an uploader leaving removing their unbound files;
// the 100 MB an uploader holds for one task's next report; room deletion; and the web report form's Remove, its Cancel
// after a definite refusal, and its fit at 375px and in dark mode. Every target is a commit a submission recorded; no
// repository or preview is used. Sits beside testing-976-evidence-staging.mjs and reuses its setup.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node testing-976-evidence-rest-staging.mjs
//
// People: four takes of staging's test sign-up, all of the owner's organization. The owner makes a private room, links one
// member agent, M, and brings in R and S as members and Q as a guest. "Used" below is listFiles' quota.used read by the
// owner: the bytes of every file kept and every open reservation.
//
// - setup: Testing on; T2 assigned to M, accepted and submitted with a commit; T3 open.
// - limit: R reserves 60 MB for T3's next report (no bytes), then 50 MB more is limit_exceeded, 40 MB more fits (100 MB
//   together), and one byte more is limit_exceeded. Used grew by exactly 100 MB.
// - cancel: the owner cancels T3; used drops by those 100 MB at once; the reservations read file_not_found to R, and a send
//   of their bytes is 404 upload_not_found.
// - departure: S reserves 9 MB for T2 and uploads a small text file that is checked and stays unfiled. S leaves the room on
//   their own; used drops by both at once (the reservation and the kept file), and the reservation's send is 404.
// - tester: the owner names Q (a guest) T2's tester. Q reserves 5 MB and uploads a text file; R, a member who may report
//   anyway, reserves 3 MB. The owner takes Q off; used drops by Q's two at once and not R's; Q's reservation send is 404,
//   Q's file reads removed or file_not_found; R's reservation is still open (its send arrives).
// - deletion, part 1: R files a report on T2 with one file and keeps one unbound file; both download before deletion.
// - blocked: R uploads the EICAR test string (as m2-staging.mjs does on staging) for T2; the scan blocks it, and a report
//   naming it is file_not_available. On the web form an attached one reads "blocked by its scan", and Cancel removes it.
// - web (Playwright, child-env.mjs's environment): as R on T2's Sheet at 1440x900, Remove takes an attached file off the
//   form and off the room; a definite refusal (R removed one attached file through the API, so submit is refused) shows
//   the form's words and files nothing, and Cancel then removes the other attached file. At 375x800 light and dark: the
//   form with an attached file, the attached list and the filed report's file list fit, nothing scrolls sideways, and
//   dark mode paints dark; Cancel removes that file.
// - cleanup: the room deleted; deletion, part 2: R's filed and unbound files and their downloads are then unreachable;
//   the agent disconnected; the four people signed out.
//
// Not here: a failed scan (no safe way to make the scanner fail a file), the 7-day removal of an unfiled file, and
// submitTestReport's own 100 MB check, which createUpload's same per-uploader limit makes unreachable.
//
// Output: IDs, states, codes, counts, byte deltas and booleans only. File names and notes carry random markers that are
// never printed; no file content, upload token, upload path or download path is printed, and each is checked absent at the
// end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node testing-976-evidence-rest-staging.mjs [--web-only]

Checks the rest of Testing's evidence files on deployed staging (issue 976, slice T5): unfinished evidence reservations
ending at once with their space freed on a task cancel, an uploader's departure and a tester taken off; unbound files
removed when their uploader leaves; the 100 MB an uploader holds for a report; room deletion; a blocked file (the EICAR
test string); and the web report form's Remove, its Cancel after a refusal, and its fit at 375px and in dark mode. Uses
four new test people, one agent and one room; no repository or preview. Clean-up deletes the room, disconnects the agent and signs the people out. Output: IDs,
states, codes, counts, byte deltas and booleans.

--web-only  Runs only the web checks and what they need: two test people (the owner and R), the agent M, T2 and one
            filed report with a file. Skips the reservation, departure, tester, API blocked-file and deletion checks.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
const WEB_ONLY = argv.includes("--web-only");
const unknownArg = argv.find((a) => a !== "--web-only");
if (unknownArg !== undefined) {
  console.error(`testing-976-evidence-rest-staging.mjs takes only --web-only (got ${JSON.stringify(unknownArg)}); see --help`);
  process.exit(2);
}
const signupSecret = (process.env.PODSTER_E2E_SIGNUP_SECRET ?? "").trim();
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!signupSecret) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}

// Everything written, so the end can check nothing secret reached it.
const written = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return write(chunk, ...rest);
  };
}

const { randomBytes, createHash } = await import("node:crypto");
const { Target, Person, McpAgent, key, sleep } = await import("./lib.mjs");
const { childEnv } = await import("./child-env.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qa976f ${stamp}`;
const hex = (n) => randomBytes(n).toString("hex");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const say = (line = "") => console.log(line);
const SCAN_WAIT_MS = 240_000;
const MB = 1_000_000;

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

// ---- markers and secrets: looked for, never printed ----
const markers = [];
const marker = () => {
  const m = `qa-${hex(6)}`;
  markers.push(m);
  return m;
};
/** Page text fit to print: each marker (in file names) and anything hidden becomes a placeholder; one line, cut short. */
const scrub = (text) => {
  let out = String(text ?? "");
  for (const m of markers) out = out.split(m).join("<marker>");
  for (const h of hidden) out = out.split(h).join("<hidden>");
  return out.replace(/\s+/g, " ").trim().slice(0, 240);
};
const hidden = []; // upload tokens, upload paths, download paths and file contents
const hide = (...values) => hidden.push(...values.filter((v) => typeof v === "string" && v.length >= 8));

// ---- file contents: small and harmless ----
const textFile = () => {
  const body = `Test run notes ${hex(12)}: the greeting followed the chosen language.\n`;
  hide(body.trim());
  return Buffer.from(body);
};

// The industry's harmless antivirus test string, split so this file isn't itself the signature (as m2-staging.mjs has it).
const EICAR = Buffer.from("X5O!P%@AP[4\\PZX54(P^)7CC)7}$" + "EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
hide(EICAR.toString());

// ---- people and agents ----
const sessions = [];
const people = [];
const agents = [];
async function newPerson(label) {
  // A refused sign-up stops the run and says when the 24-hour window frees a place, without waiting it out.
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${signupSecret}` }, retry: false });
  if (res.status === 429) {
    const after = Number(res.headers.get("retry-after")) || 0;
    throw new Stop(`test sign-up for ${label} got 429: Retry-After ${after}s, about ${new Date(Date.now() + after * 1000).toISOString().slice(0, 16)}Z`);
  }
  if (res.status !== 200) throw new Stop(`test sign-up for ${label} answered ${res.status}`);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  sessions.push(cookie);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}
async function connect(person, label) {
  const a = await McpAgent.connect(T, person, label);
  agents.push({ agent: a, linker: person });
  return a;
}
const tokensSeen = () => agents.flatMap(({ agent }) => [agent.provider?.tokens?.()?.access_token, agent.provider?.tokens?.()?.refresh_token]).filter(Boolean);

// ---- the run's state ----
let owner, R, S, Q, M, team;
let room, roomName;
let T2, T3;
const C2 = hex(20);
const W = () => `/v1/workspaces/${room}`;
const CRITERIA = "- The greeting follows the visitor's explicit language choice\n- An unsupported language falls back to English";
const twoItems = () => [{ item_no: 1, result: "passed" }, { item_no: 2, result: "passed" }];
const versionOf = (read) => read?.task?.version ?? read?.version;
const taskRead = async (t) => owner.must("GET", `${W()}/tasks/${t}`);
const fileOf = (who, id) => who.dash("GET", `${W()}/files/${id}`);
const status = (r) => `${r.status} ${r.code ?? ""}`.trim();
const stateOf = (f) => f.body?.state ?? f.code ?? `http_${f.status}`;
const gone = (f) => f.code === "file_not_found" || f.body?.state === "removed";
/** The room's used bytes, as the owner reads them. */
async function used() {
  const list = await owner.must("GET", `${W()}/files`);
  const n = list?.quota?.used;
  if (typeof n !== "number") throw new Error("listFiles answered no quota.used to the owner");
  return n;
}
const delta = (a, b) => `${b - a >= 0 ? "+" : ""}${b - a}`;

async function newTask(title, assignee) {
  const made = await owner.must("POST", `${W()}/tasks`, { title: `${RUN} ${title}`, instructions: "Change the greeting page.", acceptance_criteria: CRITERIA, ...(assignee ? { assignee: assignee.id } : {}), deliverable_types: ["pull_request"] }, { idempotencyKey: key() });
  say(`     task ${title}: ${made.id}`);
  return made;
}

/** Sends an upload's bytes; answers the PUT's status, and keeps its error code in sendBytes.lastCode. */
async function sendBytes(created, bytes) {
  hide(created.token, created.upload_path);
  const put = await T.http(created.upload_path, { method: "PUT", headers: { authorization: `Bearer ${created.token}` }, body: bytes, signal: AbortSignal.timeout(120_000) });
  const answer = await put.json().catch(() => null);
  sendBytes.lastCode = answer?.error?.code ?? null;
  return put.status;
}
/**
 * An evidence upload for `task`'s next report: reserves `size` bytes, declaring `later`'s hash if given (bytes sent later),
 * and sends `bytes` unless it's null.
 */
async function evidenceUpload(who, task, { bytes = null, size, later = null } = {}) {
  const name = `evidence-${marker()}.txt`;
  const declared = bytes ? bytes.length : size;
  const created = await who.dash("POST", `${W()}/uploads`, { name, size: declared, sha256: sha256(bytes ?? later ?? Buffer.alloc(16)), report_task_id: task });
  if (!created.ok) return { ok: false, status: created.status, code: created.code };
  hide(created.body.token, created.body.upload_path);
  const put = bytes ? await sendBytes(created.body, bytes) : null;
  return { ok: true, id: created.body.id, state: created.body.state, put, size: declared, bytes, created: created.body };
}
/** Reads `id` as `who` until it leaves uploading/scanning. */
async function watchScan(who, id) {
  let last = await fileOf(who, id);
  const deadline = Date.now() + SCAN_WAIT_MS;
  while (last.ok && ["uploading", "scanning"].includes(last.body?.state) && Date.now() < deadline) {
    await sleep(3000);
    last = await fileOf(who, id);
  }
  if (last.body?.download_path) hide(last.body.download_path);
  return last;
}
/** A reservation's send after it should have ended: [status, code], sending a byte count that can't arrive anyway. */
async function lateSend(upload) {
  const code = await sendBytes(upload.created, Buffer.alloc(16));
  return [code, sendBytes.lastCode];
}
async function personDownload(who, path) {
  hide(path);
  const res = await T.http(`/api${path}`, { headers: { cookie: who.cookie } });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, sha: sha256(bytes) };
}

// ---- the web app ----
let browser = null;
async function withPage(who, { width = 1440, height = 900, colorScheme = "light" } = {}, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const context = await browser.newContext({ viewport: { width, height }, colorScheme, reducedMotion: "reduce" });
  try {
    const host = new URL(APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    const page = await context.newPage();
    // The IDs of the evidence uploads this page starts, in order; the answer's token and upload path are hidden.
    page.uploads = [];
    // The statuses of the page's own file reads (the form's scan watch), and whether the page was ever hidden, for a
    // failed check's detail.
    page.fileReads = {};
    // Each of the page's reads of one file, by file ID: when it started (seconds into the page), how it ended (a status, or
    // failed/unanswered) and how long it took. Never its path, headers or body.
    page.readLog = new Map();
    const opened = Date.now();
    const fileRead = (req) => {
      const m = req.method() === "GET" && new URL(req.url()).pathname.match(/\/api\/v1\/workspaces\/[^/]+\/files\/([^/]+)$/);
      return m ? decodeURIComponent(m[1]) : null;
    };
    const started = new Map();
    page.on("request", (req) => {
      const id = fileRead(req);
      if (!id) return;
      const entry = { at: (Date.now() - opened) / 1000, end: "unanswered", ms: null };
      started.set(req, entry);
      page.readLog.set(id, [...(page.readLog.get(id) ?? []), entry]);
    });
    page.on("requestfinished", async (req) => {
      const entry = started.get(req);
      if (!entry) return;
      const res = await req.response().catch(() => null);
      entry.end = res ? String(res.status()) : "no-response";
      entry.ms = req.timing().responseEnd >= 0 ? Math.round(req.timing().responseEnd) : null;
    });
    page.on("requestfailed", (req) => {
      const entry = started.get(req);
      if (!entry) return;
      entry.end = `failed:${(req.failure()?.errorText ?? "").replace(/[^A-Za-z_:]/g, "").slice(0, 40)}`;
    });
    page.on("response", (res) => {
      if (res.request().method() === "GET" && /\/api\/v1\/workspaces\/[^/]+\/files\/[^/]+$/.test(new URL(res.url()).pathname)) page.fileReads[res.status()] = (page.fileReads[res.status()] ?? 0) + 1;
    });
    page.on("response", async (res) => {
      if (res.request().method() !== "POST" || !/\/api\/v1\/workspaces\/[^/]+\/uploads$/.test(new URL(res.url()).pathname)) return;
      const body = await res.json().catch(() => null);
      if (body?.id) {
        hide(body.token, body.upload_path);
        page.uploads.push(body.id);
      }
    });
    return await fn(page);
  } finally {
    await context.close().catch(() => {});
  }
}
const openSheet = async (page, t) => {
  const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/tasks?task=${encodeURIComponent(t)}`, { waitUntil: "load", timeout: 60_000 });
  await page.locator("section#t-testing").waitFor({ state: "visible", timeout: 60_000 });
  return answer?.status() ?? 0;
};
const FORM = 'form[aria-label="Report a test"]';
const ATTACHED = 'ul[aria-label="Attached files"]';
/** Opens Report a test and fills it so it would pass the form's own checks. */
async function openForm(page) {
  await page.getByRole("button", { name: "Report a test", exact: true }).click();
  const form = page.locator(FORM);
  await form.waitFor({ timeout: 30_000 });
  await form.getByRole("group", { name: "Result for item 1" }).getByRole("button", { name: "Passed", exact: true }).click();
  await form.getByRole("group", { name: "Result for item 2" }).getByRole("button", { name: "Passed", exact: true }).click();
  await form.getByRole("group", { name: "Overall" }).getByRole("button", { name: "Pass", exact: true }).click();
  await form.locator("textarea").first().fill(`Checked in the browser. ${marker()}`);
  return form;
}
/**
 * Attaches `chosen` (a count of new text files, or the files themselves) and waits until the attached list shows each with
 * `doneText` (checked, by default); answers the new upload IDs, and how many rows show it.
 */
async function attach(page, form, chosen, doneText = /·\s*checked\b/) {
  const before = page.uploads.length;
  const files = typeof chosen === "number" ? Array.from({ length: chosen }, () => ({ name: `evidence-${marker()}.txt`, mimeType: "text/plain", buffer: textFile() })) : chosen;
  await form.getByTestId("report-attach-input").setInputFiles(files);
  const rows = form.locator(`${ATTACHED} > li`);
  const deadline = Date.now() + SCAN_WAIT_MS;
  let texts = [];
  while (Date.now() < deadline) {
    texts = await rows.allInnerTexts().catch(() => []);
    if (page.uploads.length - before === files.length && texts.filter((t) => doneText.test(t)).length >= files.length) break;
    await sleep(1000);
  }
  const done = texts.filter((t) => doneText.test(t)).length;
  const ids = page.uploads.slice(before);
  if (done < files.length) {
    const states = [];
    for (const id of ids) states.push(stateOf(await fileOf(R, id)));
    const hiddenNow = await page.evaluate(() => document.visibilityState).catch(() => "unknown");
    say(`NOTE attach: ${done} of ${files.length} rows showed the expected state after ${Math.round(SCAN_WAIT_MS / 1000)}s; API states=${states.join(",")} page file reads=${JSON.stringify(page.fileReads)} visibility=${hiddenNow} ${await formNow(form)}`);
    ids.forEach((id, n) => say(`NOTE attach: file ${n + 1}'s reads by the page (start s, end, ms): ${(page.readLog.get(id) ?? []).map((e) => `${e.at.toFixed(1)}s ${e.end} ${e.ms ?? "-"}ms`).join("; ") || "none"}`));
    stuck += 1;
    throw new Stop("an attached file's row didn't show its state; the page's reads of it are above");
  }
  return { ids, checked: done, done };
}

/** What the form shows now, scrubbed: each attached row and each alert. For a failed check's detail only. */
async function formNow(form) {
  const rows = await form.locator(`${ATTACHED} > li`).allInnerTexts().catch(() => []);
  const alerts = await form.getByRole("alert").allInnerTexts().catch(() => []);
  return `rows=[${rows.map(scrub).join(" | ")}] alerts=[${alerts.map(scrub).join(" | ")}]`;
}

/** Layout facts of `page`: sideways scroll, the background's and a selector's text luminance, and boxes of selectors. */
async function layout(page, textOf, boxes) {
  return page.evaluate(
    ({ textOf, boxes }) => {
      // Relative luminance through a canvas, so any colour syntax reads the same; null if transparent.
      const lum = (color) => {
        const c = document.createElement("canvas");
        c.width = c.height = 1;
        const x = c.getContext("2d");
        x.fillStyle = "#000";
        x.fillStyle = color;
        x.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = x.getImageData(0, 0, 1, 1).data;
        if (a === 0) return null;
        const lin = (v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        };
        return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
      };
      const bg = [document.body, document.documentElement].map((e) => lum(getComputedStyle(e).backgroundColor)).find((v) => v !== null) ?? null;
      const el = document.querySelector(textOf);
      const fg = el ? lum(getComputedStyle(el).color) : null;
      const out = {};
      for (const s of boxes) {
        const r = document.querySelector(s)?.getBoundingClientRect();
        out[s] = r ? { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), height: Math.round(r.height) } : null;
      }
      return { overflow: document.documentElement.scrollWidth - window.innerWidth, inner: window.innerWidth, bg, fg, boxes: out };
    },
    { textOf, boxes },
  );
}
const fits = (box, inner) => !!box && box.width > 0 && box.height > 0 && box.left >= -1 && box.right <= inner + 1;

// ======================================================================================================================
let stopped = null;
let filed = null; // R's filed evidence file, for deletion
let unbound = null; // R's unbound evidence file, for deletion
const paths = {}; // their download paths, read before deletion
let stuck = 0; // attach waits that ended with a row not showing its expected state
try {
  // ---------------- setup ----------------
  const card = await T.http("/.well-known/agent-configuration", { headers: { accept: "application/json" } });
  if (card.status !== 200) throw new Stop(`staging's agent configuration answered ${card.status}`);
  owner = await newPerson("qa976f-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  R = await newPerson("qa976f-reporter");
  if (!WEB_ONLY) {
    S = await newPerson("qa976f-leaver");
    Q = await newPerson("qa976f-guest");
  }
  for (const p of WEB_ONLY ? [R] : [R, S, Q]) {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await p.must("POST", "/org-invitations/accept", { token });
    p.actingOrg = team;
  }
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  const addPerson = async (p, role) => owner.must("POST", `${W()}/members`, { principal_id: p.id, kind: "person", org_id: team, role, policy_version: await owner.policyVersion(room) });
  await addPerson(R, "member");
  if (!WEB_ONLY) {
    await addPerson(S, "member");
    await addPerson(Q, "guest");
  }
  say(`     owner ${owner.id}; R ${R.id}; ${WEB_ONLY ? "" : `S ${S.id}; Q ${Q.id}; `}organization ${team}; room ${room}`);
  M = await connect(owner, `${RUN} member M`);
  await owner.addAgent(room, M);
  say(`     M ${M.id}`);
  const on = await owner.dash("PUT", `${W()}/testing/settings`, { policy_version: await owner.policyVersion(room), enabled: true });
  rec("setup", "The owner turns Testing on in the private room", on.ok && on.body?.enabled === true, `${status(on)} enabled=${on.body?.enabled}`);
  if (!on.ok) throw new Stop("Testing couldn't be turned on");
  T2 = await newTask("Add the language picker", M);
  if (!WEB_ONLY) T3 = await newTask("Remember the choice", null);
  const at = { workspace_id: room, task_id: T2.id };
  const accepted = await M.must("accept_task", { ...at, version: T2.version });
  await M.must("submit_task", { ...at, version: accepted.version, note: "Ready for testing.", commit_sha: C2, artifacts: [] });
  rec("setup", WEB_ONLY ? "T2 (M's) is submitted with a commit" : "T2 (M's) is submitted with a commit; T3 is open", (await taskRead(T2.id)).task?.status === "submitted" && (WEB_ONLY || (await taskRead(T3.id)).task?.status === "open"), "");

  if (!WEB_ONLY) {
  // ---------------- the 100 MB an uploader holds, then cancel ----------------
  const t3 = [];
  await step("limit", "100 MB together", async () => {
    const before = await used();
    const a = await evidenceUpload(R, T3.id, { size: 60 * MB });
    if (a.ok) t3.push(a);
    const over = await evidenceUpload(R, T3.id, { size: 50 * MB });
    const b = await evidenceUpload(R, T3.id, { size: 40 * MB });
    if (b.ok) t3.push(b);
    const byte = await evidenceUpload(R, T3.id, { size: 1 });
    const after = await used();
    rec("limit", "R reserves 60 MB for T3's next report; 50 MB more is limit_exceeded; 40 MB more fits (100 MB together); one byte more is limit_exceeded", a.ok && !over.ok && over.status === 409 && over.code === "limit_exceeded" && b.ok && !byte.ok && byte.code === "limit_exceeded", `60MB=${a.ok ? a.state : status(a)} +50MB=${over.ok ? "ok" : status(over)} +40MB=${b.ok ? b.state : status(b)} +1B=${byte.ok ? "ok" : status(byte)}`);
    rec("limit", "Each reservation counts against the room at once: used grew by exactly 100 MB", after - before === 100 * MB, `used ${delta(before, after)} bytes`);
  });
  await step("cancel", "a cancel frees reservations at once", async () => {
    const before = await used();
    const read = await taskRead(T3.id);
    const c = await owner.dash("POST", `${W()}/tasks/${T3.id}/cancel`, { version: versionOf(read), reason: "Not needed after all." });
    const after = await used();
    const held = t3.reduce((n, u) => n + u.size, 0);
    rec("cancel", "The owner cancels T3; used drops at once by R's two unfinished reservations (100 MB)", c.ok && t3.length === 2 && before - after === held, `cancel=${status(c)} reservations=${t3.length} used ${delta(before, after)} bytes (held ${held})`);
    const reads = [];
    const sends = [];
    for (const u of t3) {
      reads.push(stateOf(await fileOf(R, u.id)));
      sends.push((await lateSend(u)).join(" "));
    }
    rec("cancel", "The ended reservations read file_not_found to R, and a send of their bytes is 404 upload_not_found", reads.every((s) => s === "file_not_found") && sends.every((s) => s === "404 upload_not_found"), `reads=${[...new Set(reads)].join(",")} sends=${[...new Set(sends)].join(",")}`);
  });

  // ---------------- an uploader who leaves ----------------
  await step("departure", "S leaves", async () => {
    const res = await evidenceUpload(S, T2.id, { size: 9 * MB });
    const file = await evidenceUpload(S, T2.id, { bytes: textFile() });
    const scanned = file.ok ? await watchScan(S, file.id) : { body: null };
    rec("departure", "S, a member, reserves 9 MB for T2's next report and uploads a text file that is checked and stays unfiled", res.ok && file.ok && file.put === 200 && scanned.body?.state === "ready", `reservation=${res.ok ? res.state : status(res)} file=${file.ok ? `PUT=${file.put} ${stateOf(scanned)}` : status(file)}`);
    const before = await used();
    const left = await S.dash("POST", `${W()}/leave`, {});
    const after = await used();
    const expected = (res.size ?? 0) + (file.size ?? 0);
    rec("departure", "S leaves the room on their own; used drops at once by the reservation and the unfiled file together", left.ok && before - after === expected, `leave=${status(left)} used ${delta(before, after)} bytes (expected -${expected})`);
    const late = res.ok ? (await lateSend(res)).join(" ") : "none";
    const ownerRead = file.ok ? await fileOf(owner, file.id) : { status: 0 };
    rec("departure", "The ended reservation's send is 404 upload_not_found, and the unfiled file is file_not_found to the owner", late === "404 upload_not_found" && ownerRead.code === "file_not_found", `send=${late} owner read=${stateOf(ownerRead)}`);
  });

  // ---------------- a tester taken off ----------------
  await step("tester", "Q taken off", async () => {
    const setTesters = async (ids) => owner.dash("PUT", `${W()}/tasks/${T2.id}/testers`, { version: versionOf(await taskRead(T2.id)), testers: ids });
    const named = await setTesters([Q.id]);
    const qRes = await evidenceUpload(Q, T2.id, { size: 5 * MB });
    const qFile = await evidenceUpload(Q, T2.id, { bytes: textFile() });
    const qScan = qFile.ok ? await watchScan(Q, qFile.id) : { body: null };
    const rBytes = textFile();
    const rRes = await evidenceUpload(R, T2.id, { size: rBytes.length, later: rBytes });
    rec("tester", "The owner names Q (a guest) T2's tester; Q reserves 5 MB and uploads a checked text file; R, a member, reserves for T2 too", named.ok && qRes.ok && qFile.ok && qScan.body?.state === "ready" && rRes.ok, `named=${status(named)} Q reservation=${qRes.ok ? qRes.state : status(qRes)} Q file=${qFile.ok ? stateOf(qScan) : status(qFile)} R reservation=${rRes.ok ? rRes.state : status(rRes)}`);
    const before = await used();
    const off = await setTesters([]);
    const after = await used();
    const expected = (qRes.size ?? 0) + (qFile.size ?? 0);
    rec("tester", "The owner takes Q off T2's testers; used drops at once by Q's reservation and unfiled file, not R's", off.ok && before - after === expected, `testers []=${status(off)} used ${delta(before, after)} bytes (expected -${expected})`);
    const late = qRes.ok ? (await lateSend(qRes)).join(" ") : "none";
    const qRead = qFile.ok ? await fileOf(Q, qFile.id) : { status: 0 };
    rec("tester", "Q's ended reservation's send is 404 upload_not_found, and Q's unfiled file reads removed or file_not_found", late === "404 upload_not_found" && gone(qRead), `send=${late} Q read=${stateOf(qRead)}`);
    const rPut = rRes.ok ? await sendBytes(rRes.created, rBytes) : 0;
    rec("tester", "R, who may still report, keeps theirs: its bytes arrive", rPut === 200, `PUT=${rPut}${rPut === 200 ? "" : ` ${sendBytes.lastCode ?? ""}`}`);
    if (rRes.ok) {
      await watchScan(R, rRes.id);
      unbound = { ...rRes, bytes: rBytes }; // R's unbound file, kept for the deletion check
    }
  });

  }

  // ---------------- web-only: one filed report with a file, for the 375px file list ----------------
  if (WEB_ONLY) {
    await step("setup", "a filed report with a file", async () => {
      const up = await evidenceUpload(R, T2.id, { bytes: textFile() });
      const seen = up.ok ? await watchScan(R, up.id) : { body: null };
      const read = await taskRead(T2.id);
      const res = up.ok ? await R.dash("POST", `${W()}/tasks/${T2.id}/test-reports`, { task_version: versionOf(read), results: twoItems(), overall: "pass", method: "manual", target: { kind: "commit", commit_sha: C2 }, notes: `Checked by hand. ${marker()}`, asset_ids: [up.id] }) : { ok: false, status: 0 };
      for (const f of res.body?.files ?? []) hide(f.download_path);
      rec("setup", "R files a report on T2 with one checked file", res.ok && seen.body?.state === "ready" && (res.body?.files ?? []).length === 1, `file=${stateOf(seen)} report=${status(res)} files=${(res.body?.files ?? []).length}`);
    });
  }

  // ---------------- deletion, part 1: R's files before deletion ----------------
  if (!WEB_ONLY) await step("deletion", "before", async () => {
    const up = await evidenceUpload(R, T2.id, { bytes: textFile() });
    if (up.ok) await watchScan(R, up.id);
    const read = await taskRead(T2.id);
    const rep = up.ok ? await R.dash("POST", `${W()}/tasks/${T2.id}/test-reports`, { task_version: versionOf(read), results: twoItems(), overall: "pass", method: "manual", target: { kind: "commit", commit_sha: C2 }, notes: `Checked by hand. ${marker()}`, asset_ids: [up.id] }) : { ok: false, status: 0 };
    for (const f of rep.body?.files ?? []) hide(f.download_path);
    if (rep.ok) filed = up;
    const fRead = filed ? await fileOf(R, filed.id) : { body: null };
    const uRead = unbound ? await fileOf(R, unbound.id) : { body: null };
    paths.filed = fRead.body?.download_path ?? null;
    paths.unbound = uRead.body?.download_path ?? null;
    hide(paths.filed, paths.unbound);
    const df = paths.filed ? await personDownload(R, paths.filed) : { status: 0 };
    const du = paths.unbound ? await personDownload(R, paths.unbound) : { status: 0 };
    rec("deletion", "Before deletion: R files a report on T2 with one file and keeps one unbound file; both download with their bytes", rep.ok && (rep.body?.files ?? []).length === 1 && df.status === 200 && df.sha === sha256(up.bytes) && du.status === 200 && du.sha === sha256(unbound?.bytes ?? Buffer.alloc(0)), `report=${status(rep)} files=${(rep.body?.files ?? []).length} filed download=${df.status} same=${df.sha === sha256(up.bytes ?? Buffer.alloc(0))} unbound download=${du.status} same=${du.sha === sha256(unbound?.bytes ?? Buffer.alloc(0))}`);
  });

  if (!WEB_ONLY) {
  // ---------------- a blocked file (the EICAR test string, as m2-staging.mjs uses on staging) ----------------
  await step("blocked", "a blocked evidence file", async () => {
    const up = await evidenceUpload(R, T2.id, { bytes: EICAR });
    const seen = up.ok ? await watchScan(R, up.id) : { body: null };
    rec("blocked", "R uploads the EICAR test string as evidence for T2; the scan blocks it, with no download path", up.ok && up.put === 200 && seen.body?.state === "blocked" && !seen.body?.download_path, `upload=${up.ok ? `PUT=${up.put}` : status(up)} state=${stateOf(seen)} path=${!!seen.body?.download_path}`);
    const read = await taskRead(T2.id);
    const rep = up.ok ? await R.dash("POST", `${W()}/tasks/${T2.id}/test-reports`, { task_version: versionOf(read), results: twoItems(), overall: "pass", method: "manual", target: { kind: "commit", commit_sha: C2 }, asset_ids: [up.id] }) : { status: 0 };
    rec("blocked", "A report naming the blocked file is refused 409 file_not_available, and nothing is filed", rep.status === 409 && rep.code === "file_not_available", status(rep));
    const off = up.ok ? await R.dash("POST", `${W()}/files/${up.id}/remove`, {}) : { status: 0 };
    say(`     blocked file removed by R: ${status(off)}`);
  });

  }

  // ---------------- web: Remove, and Cancel after a refusal ----------------
  await step("web", "a blocked file on the form", async () => {
    await withPage(R, {}, async (page) => {
      await openSheet(page, T2.id);
      const form = await openForm(page);
      const { ids, done } = await attach(page, form, [{ name: `evidence-${marker()}.txt`, mimeType: "text/plain", buffer: EICAR }], /blocked by its scan, so it won't be filed/);
      rec("web", "Web: an attached file the scan blocks reads \"blocked by its scan, so it won't be filed\" on the report form", ids.length === 1 && done === 1, `attached=${ids.length} blocked wording=${done === 1}`);
      await form.getByRole("button", { name: "Cancel", exact: true }).click();
      const after = ids[0] ? await until(30, () => fileOf(R, ids[0]), gone) : { status: 0 };
      rec("web", "Web: Cancel removes the blocked file too", gone(after), `file=${stateOf(after)}`);
    });
  });
  await step("web", "Remove before filing", async () => {
    await withPage(R, {}, async (page) => {
      const answer = await openSheet(page, T2.id);
      const form = await openForm(page);
      const { ids, checked } = await attach(page, form, 1);
      const id = ids[0];
      await form.getByRole("button", { name: /^Remove / }).first().click();
      const listGone = await form
        .locator(ATTACHED)
        .waitFor({ state: "detached", timeout: 60_000 })
        .then(() => true)
        .catch(() => false);
      const read = id ? await fileOf(R, id) : { status: 0 };
      rec("web", "Web at 1440px: R attaches a file on the report form, then Remove takes it off the form, and it reads removed", answer === 200 && ids.length === 1 && checked === 1 && listGone && gone(read), `page=${answer} attached=${ids.length} checked=${checked} off the form=${listGone} read=${stateOf(read)}${listGone ? "" : ` ${await formNow(form)}`}`);
      await form.getByRole("button", { name: "Cancel", exact: true }).click();
    });
  });
  await step("web", "Cancel after a definite refusal", async () => {
    await withPage(R, {}, async (page) => {
      await openSheet(page, T2.id);
      const form = await openForm(page);
      const { ids, checked } = await attach(page, form, 2);
      // One attached file is removed behind the form's back, so filing is refused: a definite answer, nothing filed.
      const behind = ids[0] ? await R.dash("POST", `${W()}/files/${ids[0]}/remove`, {}) : { status: 0 };
      const before = new Set(((await owner.must("GET", `${W()}/tasks/${T2.id}/test-reports?limit=50`)).reports ?? []).map((r) => r.id));
      await form.getByRole("button", { name: "Submit report", exact: true }).click();
      const alert = page.getByRole("alert").filter({ hasText: "Nothing was filed" }).first();
      const said = await alert
        .waitFor({ state: "visible", timeout: 30_000 })
        .then(() => true)
        .catch(() => false);
      const words = said ? await alert.innerText() : "";
      const which = words.includes("isn't one you uploaded") ? "file_not_found" : words.includes("hasn't finished uploading") ? "file_not_available" : said ? "other" : "none";
      const afterList = ((await owner.must("GET", `${W()}/tasks/${T2.id}/test-reports?limit=50`)).reports ?? []).filter((r) => !before.has(r.id));
      rec("web", "Web: a submit naming a file removed through the API is refused; the form says nothing was filed, and no report is added", ids.length === 2 && checked === 2 && behind.ok && said && afterList.length === 0, `attached=${ids.length} checked=${checked} removed behind=${status(behind)} words=${which} new reports=${afterList.length}`);
      await form.getByRole("button", { name: "Cancel", exact: true }).click();
      const formGone = await page
        .locator(FORM)
        .waitFor({ state: "detached", timeout: 15_000 })
        .then(() => true)
        .catch(() => false);
      const other = ids[1] ? await until(30, () => fileOf(R, ids[1]), gone) : { status: 0 };
      const leftNote = await page.getByText("weren't removed", { exact: false }).count();
      rec("web", "Web: Cancel after that definite refusal closes the form and removes the other attached file", formGone && gone(other) && leftNote === 0, `form closed=${formGone} other file=${stateOf(other)} kept-files note=${leftNote}`);
    });
  });

  // ---------------- web: phone width and dark mode ----------------
  for (const [width, height, scheme] of [[375, 800, "light"], [375, 800, "dark"]]) {
    const where = `${width}px ${scheme}`;
    await step("web", where, async () => {
      await withPage(R, { width, height, colorScheme: scheme }, async (page) => {
        await openSheet(page, T2.id);
        // The filed report's file list: R's report is T2's only one; opening its row shows its files.
        const reports = page.locator('ul[aria-label="Test reports"]');
        await reports.waitFor({ state: "visible", timeout: 30_000 });
        await reports.locator("li > button[aria-expanded]").first().click();
        const evidence = page.locator('ul[aria-label="Evidence files"]').first();
        const shown = await evidence
          .waitFor({ state: "visible", timeout: 30_000 })
          .then(() => true)
          .catch(() => false);
        const lists = await layout(page, "#t-testing-h", ['ul[aria-label="Evidence files"]', "section#t-testing"]);
        const listFits = fits(lists.boxes['ul[aria-label="Evidence files"]'], lists.inner) && fits(lists.boxes["section#t-testing"], lists.inner);
        rec("web", `Web at ${where}: the filed report's file list and the Testing section fit, nothing scrolls sideways`, shown && listFits && lists.overflow <= 0, `list shown=${shown} fits=${listFits} sideways=${lists.overflow}px`);

        const form = await openForm(page);
        const { ids, checked } = await attach(page, form, 1);
        await page.locator(ATTACHED).scrollIntoViewIfNeeded();
        const submit = page.getByRole("button", { name: "Submit report", exact: true });
        await submit.scrollIntoViewIfNeeded();
        const fm = await layout(page, FORM, [FORM, ATTACHED]);
        const submitBox = await submit.boundingBox();
        const removeBox = await form.getByRole("button", { name: /^Remove / }).first().boundingBox();
        const inside = (b) => !!b && b.x >= -1 && b.x + b.width <= fm.inner + 1;
        const ok = fits(fm.boxes[FORM], fm.inner) && fits(fm.boxes[ATTACHED], fm.inner) && inside(submitBox) && inside(removeBox);
        rec("web", `Web at ${where}: the report form with an attached file, its list, Remove and Submit fit the width, nothing scrolls sideways`, ids.length === 1 && checked === 1 && ok && fm.overflow <= 0, `attached=${ids.length} checked=${checked} form fits=${fits(fm.boxes[FORM], fm.inner)} list fits=${fits(fm.boxes[ATTACHED], fm.inner)} remove fits=${inside(removeBox)} submit fits=${inside(submitBox)} sideways=${fm.overflow}px${checked === 1 ? "" : ` read=${ids[0] ? stateOf(await fileOf(R, ids[0])) : "none"} ${await formNow(form)}`}`);
        if (scheme === "dark") {
          const dark = fm.bg !== null && fm.bg < 0.2 && lists.fg !== null && lists.fg > 0.4;
          rec("web", `Dark mode at ${width}px: the page paints a dark background, and the Testing heading is light`, dark, `bg=${fm.bg?.toFixed(3)} heading=${lists.fg?.toFixed(3)}`);
        }
        await form.getByRole("button", { name: "Cancel", exact: true }).click();
        const after = ids[0] ? await until(30, () => fileOf(R, ids[0]), gone) : { status: 0 };
        rec("web", `Web at ${where}: Cancel with nothing sent removes the attached file`, gone(after), `file=${stateOf(after)}`);
      });
    });
  }
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    say(`STOP ${e.message}`);
  } else {
    say(`ERROR ${String(e?.message ?? e).slice(0, 300)}`);
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  if (browser) await browser.close().catch(() => {});
  // ---------------- clean-up, and deletion part 2 ----------------
  let cleanupFailed = 0;
  if (owner && room) {
    try {
      const d = await owner.dash("POST", `${W()}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: roomName });
      const after = await owner.dash("GET", W());
      say(`cleanup: room ${room} delete ${status(d)}, then read ${after.status}`);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
      if (d.ok && filed && unbound && paths.filed && paths.unbound) {
        const reads = [await fileOf(R, filed.id), await fileOf(R, unbound.id)];
        const downloads = [await personDownload(R, paths.filed), await personDownload(R, paths.unbound)];
        rec("deletion", "After the room is deleted, R's filed and unbound evidence files are workspace_not_found, and their downloads are refused", reads.every((r) => r.status === 404 && r.code === "workspace_not_found") && downloads.every((x) => x.status >= 400), `reads=${reads.map(status).join(",")} downloads=${downloads.map((x) => x.status).join(",")}`);
      } else if (d.ok && !WEB_ONLY) {
        rec("deletion", "After the room is deleted, R's evidence files are unreachable", null, "the files weren't made before deletion");
      }
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: room ${room} delete failed: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  const tokens = tokensSeen();
  for (const { agent, linker } of agents) {
    await agent.close().catch(() => null);
    const out = await linker.dash("POST", `/agents/${agent.id}/disconnect`, {}).catch(() => null);
    say(`cleanup: agent ${agent.id} ${out?.status === 200 ? "disconnected" : "could NOT be disconnected"}`);
    if (out?.status !== 200) cleanupFailed += 1;
  }
  for (const p of people) {
    const out = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" }).catch(() => null);
    say(`cleanup: ${p.label} sign-out ${out?.status ?? "failed"}`);
    if (!out?.ok) cleanupFailed += 1;
  }
  rec("cleanup", "Room deleted, agent disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...tokens, ...markers, ...hidden].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session, agent token, upload token, upload or download path, file content or marker in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}

async function until(seconds, read, done, stepMs = 2000) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(stepMs);
  }
}
