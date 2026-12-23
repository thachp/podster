// Staging check of Testing's evidence files on test reports (issue 976, slice T5; docs/spec/TESTING.md section 4 and the
// T5 row): `createUpload`'s `report_task_id`, `submitTestReport`'s `asset_ids`, the report's `files`, who sees and removes
// an evidence file, the 5-file limit, oversight, erasure, cancel, the agent tools' fields and the web's attach control.
// Every target is a commit a submission recorded; no repository or preview is used.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node testing-976-evidence-staging.mjs
//
// People: four takes of staging's test sign-up. The owner makes an organization and a private room, links one member
// agent, M, and brings in two people of their organization: R, a member of the room, who reports, and Q, a guest of the
// room, who reads only their own tasks. The partner makes a second organization, of which they are the admin, and links
// G, invited into the room as a guest. The partner is never in the room, so their reads are oversight (decision 7).
//
// - setup: Testing on; T1 assigned to G and T2 assigned to M, each accepted and submitted with a commit; T3 open.
// - files: R uploads a text file and a PNG for T2's next report; each reads checking (scanning) and then checked (ready).
//   Before filing only R sees them: the owner and Q get file_not_found. R removes a third, unfiled one.
// - filing: R files a report on T2 naming the two. The owner, who may read the report, reads both with a download path and
//   downloads the same bytes; M, T2's assignee, reads them through MCP; Q, who can't read the report, gets file_not_found.
// - remove: R can't remove a filed file (not_allowed); the owner can, and the report then lists one.
// - oversight: R files a report on T1, G's task, with one file. The partner reads the report through G and sees only the
//   file's id, name and state, and getOverseenFile the same, with no way to the bytes.
// - limits: R holds 5 unfiled uploads on T3; a 6th is limit_exceeded.
// - agent: G, named T2's tester, uploads through create_upload with report_task_id and files through submit_test_report
//   with asset_ids. T2, which G reads only as tester, stays task_not_found through oversight.
// - web (Playwright, child-env.mjs's environment, 1440x900): R, on T2's Sheet, attaches two files on the report form, sees
//   them checking and then checked, files, and sees the report's file list with a download that gives the same bytes.
// - erase: the owner erases R's first report on T2; it then lists no file, and its remaining file is file_not_found or
//   removed.
// - cancel: the owner cancels T3; R's arrived unfiled upload on it is removed at once, and its unfinished reservations
//   can't arrive (sending their bytes is refused).
// - cleanup: the room deleted; the two agents disconnected; the four people signed out.
//
// Output: IDs, states, codes, counts and booleans only. File names and notes carry random markers that are never printed;
// no file content, upload token, upload path or download path is printed, and each is checked absent at the end.

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node testing-976-evidence-staging.mjs

Checks Testing's evidence files on deployed staging (issue 976, slice T5): uploads for a report, their scan states, who
sees and removes them before and after filing, downloads, the 5-file limit, an organization admin's oversight read, an
MCP agent named tester uploading and filing, the web's attach control and file list, erasure and a canceled task. Uses
four new test people, two agents and one room; no repository or preview. Clean-up deletes the room, disconnects the agents
and signs the people out. Output: IDs, states, codes, counts and booleans.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument or a
missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`testing-976-evidence-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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
const { readFile } = await import("node:fs/promises");
const { Target, Person, McpAgent, key, sleep } = await import("./lib.mjs");
const { childEnv } = await import("./child-env.mjs");

const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const T = new Target(BASE, { pollMs: 2000 });
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const RUN = `qa976e ${stamp}`;
const hex = (n) => randomBytes(n).toString("hex");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const say = (line = "") => console.log(line);
const SCAN_WAIT_MS = 240_000;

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
/** An MCP refusal's code: the tool's text is a code, or JSON holding one. */
const codeOf = (r) => {
  if (r.ok) return "ok";
  if (typeof r.code === "string") {
    try {
      const j = JSON.parse(r.code);
      return j?.error?.code ?? j?.code ?? r.code.slice(0, 60);
    } catch {
      if (/^[a-z_]+$/.test(r.code.trim())) return r.code.trim();
      const m = r.code.match(/\b([a-z]+(?:_[a-z]+)+)\b/);
      return m ? m[1] : `raw:${r.code.length}ch`;
    }
  }
  return r.code ?? `http_${r.status}`;
};

// ---- markers and secrets: looked for, never printed ----
const markers = [];
const marker = () => {
  const m = `qa-${hex(6)}`;
  markers.push(m);
  return m;
};
const markerHits = (value) => {
  const text = JSON.stringify(value ?? "");
  return markers.filter((m) => text.includes(m)).length;
};
const hidden = []; // upload tokens, upload paths, download paths and file contents
const hide = (...values) => hidden.push(...values.filter((v) => typeof v === "string" && v.length >= 8));

// ---- file contents: small and harmless ----
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const textFile = () => {
  const body = `Test run notes ${hex(12)}: the greeting followed the chosen language.\n`;
  hide(body.trim());
  return Buffer.from(body);
};

// ---- people and agents ----
const sessions = [];
const people = [];
const agents = [];
async function newPerson(label) {
  const cookie = await Person.testSessionCookie(T, label, signupSecret);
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
let owner, partner, R, Q, M, G, team, partnerOrg;
let room, roomName;
let T1, T2, T3;
const C1 = hex(20);
const C2 = hex(20);
const W = () => `/v1/workspaces/${room}`;
const CRITERIA = "- The greeting follows the visitor's explicit language choice\n- An unsupported language falls back to English";
const twoItems = () => [{ item_no: 1, result: "passed" }, { item_no: 2, result: "passed" }];
const versionOf = (read) => read?.task?.version ?? read?.version;
const taskRead = async (t) => owner.must("GET", `${W()}/tasks/${t}`);
const fileOf = (who, id) => who.dash("GET", `${W()}/files/${id}`);
const removeAs = (who, id) => who.dash("POST", `${W()}/files/${id}/remove`, {});
const reportAs = (who, t, r) => who.dash("GET", `${W()}/tasks/${t}/test-reports/${r}`);
const status = (r) => `${r.status} ${r.code ?? ""}`.trim();
async function until(seconds, read, done, stepMs = 2000) {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await sleep(stepMs);
  }
}

async function newTask(title, assignee) {
  const made = await owner.must("POST", `${W()}/tasks`, { title: `${RUN} ${title}`, instructions: "Change the greeting page.", acceptance_criteria: CRITERIA, ...(assignee ? { assignee: assignee.id } : {}), deliverable_types: ["pull_request"] }, { idempotencyKey: key() });
  say(`     task ${title}: ${made.id}`);
  return made;
}
async function acceptAndSubmit(made, agent, commit) {
  const at = { workspace_id: room, task_id: made.id };
  const accepted = await agent.must("accept_task", { ...at, version: made.version });
  await agent.must("submit_task", { ...at, version: accepted.version, note: "Ready for testing.", commit_sha: commit, artifacts: [] });
}

/** Sends an upload's bytes; answers the PUT's status. */
async function sendBytes(created, bytes) {
  hide(created.token, created.upload_path);
  const put = await T.http(created.upload_path, { method: "PUT", headers: { authorization: `Bearer ${created.token}` }, body: bytes, signal: AbortSignal.timeout(120_000) });
  const answer = await put.json().catch(() => null);
  sendBytes.lastCode = answer?.error?.code ?? null;
  return put.status;
}
/** A person's evidence upload for `task`'s next report: reserves, and sends the bytes unless `bytes` is null. */
async function personUpload(who, task, ext, bytes) {
  const name = `evidence-${marker()}.${ext}`;
  const size = bytes ? bytes.length : 16;
  const created = await who.dash("POST", `${W()}/uploads`, { name, size, sha256: bytes ? sha256(bytes) : sha256(Buffer.alloc(16)), report_task_id: task });
  if (!created.ok) return { ok: false, status: created.status, code: created.code };
  hide(created.body.token, created.body.upload_path);
  const put = bytes ? await sendBytes(created.body, bytes) : null;
  return { ok: true, id: created.body.id, state: created.body.state, put, bytes, created: created.body };
}
/** Reads `id` as `who` until it leaves uploading/scanning; answers the first state seen after the PUT and the last read. */
async function watchScan(who, id) {
  const first = await fileOf(who, id);
  let last = first;
  const deadline = Date.now() + SCAN_WAIT_MS;
  while (last.ok && ["uploading", "scanning"].includes(last.body?.state) && Date.now() < deadline) {
    await sleep(3000);
    last = await fileOf(who, id);
  }
  if (last.body?.download_path) hide(last.body.download_path);
  return { first: first.body?.state ?? status(first), firstPath: first.body?.download_path ?? null, last };
}
async function personDownload(who, path) {
  hide(path);
  const res = await T.http(`/api${path}`, { headers: { cookie: who.cookie } });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, sha: sha256(bytes) };
}
async function fileReport(who, t, commit, assetIds, overall = "pass") {
  const read = await taskRead(t);
  return who.dash("POST", `${W()}/tasks/${t}/test-reports`, { task_version: versionOf(read), results: twoItems(), overall, method: "manual", target: { kind: "commit", commit_sha: commit }, notes: `Checked by hand. ${marker()}`, asset_ids: assetIds });
}

// ---- the web app ----
let browser = null;
async function withPage(who, fn) {
  if (!browser) {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ env: childEnv() });
  }
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: "reduce", acceptDownloads: true });
  try {
    const host = new URL(APP).hostname;
    const cookies = who.cookie.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }));
    await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: host, path: "/", secure: true, sameSite: "Lax" }]);
    return await fn(await context.newPage());
  } finally {
    await context.close().catch(() => {});
  }
}

// ======================================================================================================================
let stopped = null;
let r1 = null; // R's report on T2 with two files
let r1Files = [];
const t3Uploads = [];
try {
  // ---------------- setup ----------------
  const card = await T.http("/.well-known/agent-configuration", { headers: { accept: "application/json" } });
  if (card.status !== 200) throw new Stop(`staging's agent configuration answered ${card.status}`);
  owner = await newPerson("qa976e-owner");
  await owner.useNewOrg(`${RUN} team`);
  team = owner.org;
  R = await newPerson("qa976e-reporter");
  Q = await newPerson("qa976e-guest");
  for (const p of [R, Q]) {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await p.must("POST", "/org-invitations/accept", { token });
    p.actingOrg = team;
  }
  partner = await newPerson("qa976e-partner");
  await partner.useNewOrg(`${RUN} partner`);
  partnerOrg = partner.org;
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  const addPerson = async (p, role) => owner.must("POST", `${W()}/members`, { principal_id: p.id, kind: "person", org_id: team, role, policy_version: await owner.policyVersion(room) });
  await addPerson(R, "member");
  await addPerson(Q, "guest");
  say(`     owner ${owner.id}; R ${R.id}; Q ${Q.id}; partner ${partner.id}; organization ${team}; partner organization ${partnerOrg}; room ${room}`);
  M = await connect(owner, `${RUN} member M`);
  G = await connect(partner, `${RUN} tester G`);
  await owner.addAgent(room, M);
  const invitation = await owner.invite(room, partnerOrg);
  const joined = await partner.accept(invitation.token, partnerOrg, [G]);
  if (!joined.ok) throw new Stop(`G joining: ${status(joined)}`);
  say(`     M ${M.id}; G ${G.id} (guest)`);
  const on = await owner.dash("PUT", `${W()}/testing/settings`, { policy_version: await owner.policyVersion(room), enabled: true });
  rec("setup", "The owner turns Testing on in the private room", on.ok && on.body?.enabled === true, `${status(on)} enabled=${on.body?.enabled}`);
  if (!on.ok) throw new Stop("Testing couldn't be turned on");
  T1 = await newTask("Localize the greeting", G);
  T2 = await newTask("Add the language picker", M);
  T3 = await newTask("Remember the choice", null);
  await acceptAndSubmit(T1, G, C1);
  await acceptAndSubmit(T2, M, C2);
  rec("setup", "T1 (G's) and T2 (M's) are each submitted with a commit; T3 is open", (await taskRead(T1.id)).task?.status === "submitted" && (await taskRead(T2.id)).task?.status === "submitted" && (await taskRead(T3.id)).task?.status === "open", "");

  // ---------------- files before filing ----------------
  let a, b;
  await step("files", "R uploads two", async () => {
    a = await personUpload(R, T2.id, "txt", textFile());
    b = await personUpload(R, T2.id, "png", PNG);
    rec("files", "R starts two evidence uploads for T2's next report (report_task_id) and sends their bytes", a.ok && b.ok && a.state === "uploading" && b.state === "uploading" && a.put === 200 && b.put === 200, `text ${a.ok ? `${a.id} ${a.state} PUT=${a.put}` : status(a)}; png ${b.ok ? `${b.id} ${b.state} PUT=${b.put}` : status(b)}`);
    if (!a.ok || !b.ok) throw new Stop("the evidence uploads weren't made");
    const wa = await watchScan(R, a.id);
    const wb = await watchScan(R, b.id);
    const firstOk = (w) => ["scanning", "ready"].includes(w.first) && (w.first !== "scanning" || w.firstPath === null);
    rec("files", "Each reads checking (scanning, with no download path) right after the bytes arrive, then checked (ready)", firstOk(wa) && firstOk(wb) && wa.last.body?.state === "ready" && wb.last.body?.state === "ready", `text first=${wa.first} then=${wa.last.body?.state ?? status(wa.last)}; png first=${wb.first} then=${wb.last.body?.state ?? status(wb.last)}`);
    rec("files", "The uploader's read of a ready unfiled file names its size, hash and media type, with no linked task", wa.last.body?.size === a.bytes.length && wa.last.body?.sha256 === sha256(a.bytes) && (wa.last.body?.linked_tasks ?? []).length === 0 && wb.last.body?.sha256 === sha256(PNG), `size ok=${wa.last.body?.size === a.bytes.length} hash ok=${wa.last.body?.sha256 === sha256(a.bytes)} png hash ok=${wb.last.body?.sha256 === sha256(PNG)} media=${wb.last.body?.media_type} linked=${(wa.last.body?.linked_tasks ?? []).length}`);
  });
  await step("files", "only the uploader sees them", async () => {
    const o = await fileOf(owner, a.id);
    const q = await fileOf(Q, a.id);
    const ob = await fileOf(owner, b.id);
    const oRemove = await removeAs(owner, a.id);
    rec("files", "Before filing, the owner and Q (a guest) get file_not_found on R's files, and the owner can't remove one", o.status === 404 && o.code === "file_not_found" && ob.code === "file_not_found" && q.status === 404 && q.code === "file_not_found" && oRemove.status === 404 && oRemove.code === "file_not_found", `owner read=${status(o)}/${status(ob)} Q read=${status(q)} owner remove=${status(oRemove)}`);
    const listed = await owner.dash("GET", `${W()}/files`);
    const inList = JSON.stringify(listed.body ?? "").includes(a.id);
    rec("files", "An unfiled evidence file isn't an input asset: the room's file list doesn't hold it", listed.ok && !inList, `${status(listed)} listed=${inList}`);
  });
  await step("files", "R removes an unfiled one", async () => {
    const c = await personUpload(R, T2.id, "txt", textFile());
    const gone = c.ok ? await removeAs(R, c.id) : { status: 0 };
    const after = c.ok ? await fileOf(R, c.id) : { status: 0 };
    rec("files", "R removes their own unfiled evidence file: 200 removed, and its read says removed", c.ok && gone.ok && gone.body?.state === "removed" && gone.body?.removed_by === R.id && (after.body?.state === "removed" || after.code === "file_not_found"), `upload=${c.ok ? c.id : status(c)} remove=${status(gone)} ${gone.body?.state} by R=${gone.body?.removed_by === R.id} read=${after.body?.state ?? status(after)}`);
  });

  // ---------------- filing ----------------
  await step("filing", "R files with two files", async () => {
    const res = await fileReport(R, T2.id, C2, [a.id, b.id]);
    r1 = res.ok ? res.body.id : null;
    r1Files = [a, b];
    const files = res.body?.files ?? [];
    rec("filing", "R files a report on T2 naming both files; its answer lists them in order, ready, each with a download path", res.ok && files.length === 2 && files[0].id === a.id && files[1].id === b.id && files.every((f) => f.state === "ready" && !!f.download_path), `${status(res)} report=${r1} files=${files.length} order ok=${files[0]?.id === a.id && files[1]?.id === b.id} states=${files.map((f) => f.state).join(",")} paths=${files.filter((f) => !!f.download_path).length}`);
    for (const f of files) hide(f.download_path);
    if (!r1) throw new Stop("R's report with files wasn't filed");
  });
  await step("filing", "another reader", async () => {
    const rep = await reportAs(owner, T2.id, r1);
    const fa = await fileOf(owner, a.id);
    const fb = await fileOf(owner, b.id);
    rec("filing", "The owner, who may read the report, reads it with both files, and getFile gives each a download path", rep.ok && (rep.body?.files ?? []).length === 2 && fa.ok && fb.ok && !!fa.body?.download_path && !!fb.body?.download_path, `report=${status(rep)} files=${(rep.body?.files ?? []).length} getFile=${status(fa)}/${status(fb)} paths=${!!fa.body?.download_path}/${!!fb.body?.download_path}`);
    const da = fa.ok ? await personDownload(owner, fa.body.download_path) : { status: 0 };
    const db = fb.ok ? await personDownload(owner, fb.body.download_path) : { status: 0 };
    rec("filing", "The owner downloads both through download_path and gets the same bytes", da.status === 200 && db.status === 200 && da.sha === sha256(a.bytes) && db.sha === sha256(PNG), `text ${da.status} same=${da.sha === sha256(a.bytes)}; png ${db.status} same=${db.sha === sha256(PNG)}`);
    const mRep = await M.call("get_test_report", { workspace_id: room, task_id: T2.id, report_id: r1 });
    const mFile = await M.call("get_asset_link", { workspace_id: room, file_id: a.id });
    if (mFile.data?.download_path) hide(mFile.data.download_path);
    rec("filing", "M, T2's assignee, reads the report's two files through MCP, and get_asset_link gives a download path", mRep.ok && (mRep.data?.files ?? []).length === 2 && mFile.ok && mFile.data?.state === "ready" && !!mFile.data?.download_path, `get_test_report=${codeOf(mRep)} files=${(mRep.data?.files ?? []).length} get_asset_link=${codeOf(mFile)} ${mFile.data?.state} path=${!!mFile.data?.download_path}`);
  });
  await step("filing", "a non-reader", async () => {
    const q = await fileOf(Q, a.id);
    const qr = await reportAs(Q, T2.id, r1);
    const qd = await T.http(`/api/v1/files/${room}/${a.id}`, { headers: { cookie: Q.cookie } });
    const qdCode = (await qd.json().catch(() => null))?.error?.code;
    const g = await G.call("get_asset_link", { workspace_id: room, file_id: a.id });
    rec("filing", "Q and G, who can't read T2's reports, get file_not_found on its files, and Q's download is refused", q.status === 404 && q.code === "file_not_found" && codeOf(g) === "file_not_found" && qd.status === 404 && !qr.ok, `Q getFile=${status(q)} Q report=${status(qr)} Q download=${qd.status} ${qdCode ?? ""} G get_asset_link=${codeOf(g)}`);
  });

  // ---------------- remove after filing ----------------
  await step("remove", "filed files", async () => {
    const mine = await removeAs(R, b.id);
    rec("remove", "After filing, R, the reporter, can't remove a filed file: not_allowed", mine.status === 403 && mine.code === "not_allowed", status(mine));
    const theirs = await removeAs(owner, b.id);
    const rep = await reportAs(owner, T2.id, r1);
    rec("remove", "The owner removes it; the report then lists only the other file", theirs.ok && theirs.body?.state === "removed" && (rep.body?.files ?? []).length === 1 && rep.body.files[0].id === a.id, `remove=${status(theirs)} ${theirs.body?.state} files=${(rep.body?.files ?? []).length} left is the text=${rep.body?.files?.[0]?.id === a.id}`);
  });

  // ---------------- oversight ----------------
  let t1File = null;
  await step("oversight", "name and state only", async () => {
    const up = await personUpload(R, T1.id, "txt", textFile());
    if (up.ok) await watchScan(R, up.id);
    t1File = up.ok ? up.id : null;
    const res = up.ok ? await fileReport(R, T1.id, C1, [up.id]) : { ok: false, status: 0 };
    rec("oversight", "R files a report on T1, G's task, with one file", res.ok && (res.body?.files ?? []).length === 1, `${status(res)} files=${(res.body?.files ?? []).length}`);
    const base = `${W()}/agents/${G.id}/tasks`;
    const list = await partner.dash("GET", `${base}/${T1.id}/test-reports`);
    const rep = (list.body?.reports ?? []).find((r) => r.id === res.body?.id);
    const keys = (rep?.files ?? []).map((f) => Object.keys(f).sort().join(","));
    rec("oversight", "The partner, G's organization admin outside the room, sees the report's file as id, name and state only", list.ok && !!rep && rep.files.length === 1 && rep.files[0].id === t1File && keys[0] === "id,name,state", `${status(list)} report=${!!rep} files=${rep?.files?.length} keys=${keys.join(";")}`);
    const one = t1File ? await partner.dash("GET", `${W()}/agents/${G.id}/files/${t1File}`) : { status: 0 };
    const oneKeys = Object.keys(one.body ?? {}).sort().join(",");
    rec("oversight", "getOverseenFile through G answers id, name and state, nothing else, so no way to the bytes", one.ok && oneKeys === "id,name,state" && one.body?.state === "ready", `${status(one)} keys=${oneKeys} state=${one.body?.state}`);
    const direct = t1File ? await partner.dash("GET", `${W()}/files/${t1File}`) : { status: 0 };
    rec("oversight", "The partner's own getFile on it is workspace_not_found", direct.status === 404 && direct.code === "workspace_not_found", status(direct));
  });

  // ---------------- limits ----------------
  await step("limits", "a sixth upload", async () => {
    t3Uploads.push(await personUpload(R, T3.id, "txt", textFile()));
    for (let n = 0; n < 4; n++) t3Uploads.push(await personUpload(R, T3.id, "txt", null));
    const sixth = await personUpload(R, T3.id, "txt", null);
    rec("limits", "R holds 5 unfiled uploads for T3 (one sent, four reserved); a 6th is limit_exceeded", t3Uploads.every((u) => u.ok) && sixth.status === 409 && sixth.code === "limit_exceeded", `held=${t3Uploads.filter((u) => u.ok).length} sixth=${sixth.ok ? "ok" : status(sixth)}`);
    const other = await personUpload(owner, T3.id, "txt", null);
    rec("limits", "The limit is per uploader: the owner can still start one for T3", other.ok, other.ok ? "ok" : status(other));
    if (other.ok) t3Uploads.push({ ...other, by: "owner" });
  });

  // ---------------- an MCP agent named tester ----------------
  await step("agent", "G names, uploads, files", async () => {
    const read = await taskRead(T2.id);
    const named = await owner.dash("PUT", `${W()}/tasks/${T2.id}/testers`, { version: versionOf(read), testers: [G.id] });
    rec("agent", "The owner names G, a guest, T2's tester", named.ok, status(named));
    const bytes = textFile();
    const created = await G.call("create_upload", { idempotency_key: key(), workspace_id: room, name: `evidence-${marker()}.txt`, size: bytes.length, sha256: sha256(bytes), report_task_id: T2.id });
    const put = created.ok ? await sendBytes(created.data, bytes) : 0;
    let state = null;
    if (created.ok) {
      const seen = await until(SCAN_WAIT_MS / 1000, () => G.call("get_asset_link", { workspace_id: room, file_id: created.data.id }), (r) => r.ok && !["uploading", "scanning"].includes(r.data?.state), 3000);
      state = seen.ok ? seen.data?.state : codeOf(seen);
      if (seen.data?.download_path) hide(seen.data.download_path);
    }
    rec("agent", "G uploads through create_upload with report_task_id; the file arrives and reads ready", created.ok && created.data?.state === "uploading" && put === 200 && state === "ready", `create_upload=${codeOf(created)} id=${created.data?.id} PUT=${put} state=${state}`);
    const tRead = await G.call("get_task", { workspace_id: room, task_id: T2.id });
    const filed = created.ok ? await G.call("submit_test_report", { idempotency_key: key(), workspace_id: room, task_id: T2.id, task_version: versionOf(tRead.data), results: twoItems(), overall: "pass", method: "automated", tool_label: "vitest", target: { kind: "commit", commit_sha: C2 }, notes: `Automated run. ${marker()}`, asset_ids: [created.data.id] }) : { ok: false };
    for (const f of filed.data?.files ?? []) hide(f.download_path);
    rec("agent", "G files through submit_test_report with asset_ids; the report holds that file", filed.ok && filed.data?.reporter_id === G.id && (filed.data?.files ?? []).length === 1 && filed.data.files[0].id === created.data?.id, `submit_test_report=${codeOf(filed)} report=${filed.data?.id} files=${(filed.data?.files ?? []).length}`);
    const ov = await partner.dash("GET", `${W()}/agents/${G.id}/tasks/${T2.id}/test-reports`);
    const ovFile = created.ok ? await partner.dash("GET", `${W()}/agents/${G.id}/files/${created.data.id}`) : { status: 0 };
    rec("agent", "Oversight never goes through a tester row: T2 is task_not_found to the partner, and G's file there file_not_found", ov.status === 404 && ov.code === "task_not_found" && ovFile.status === 404 && ovFile.code === "file_not_found", `list=${status(ov)} file=${status(ovFile)}`);
  });

  // ---------------- web ----------------
  await step("web", "attach, file, download", async () => {
    await withPage(R, async (page) => {
      const answer = await page.goto(`${APP}/w/${encodeURIComponent(room)}/tasks?task=${encodeURIComponent(T2.id)}`, { waitUntil: "load", timeout: 60_000 });
      await page.locator("section#t-testing").waitFor({ state: "visible", timeout: 60_000 });
      await page.getByRole("button", { name: "Report a test", exact: true }).click();
      const form = page.locator('form[aria-label="Report a test"]');
      await form.waitFor({ timeout: 30_000 });
      await form.getByRole("group", { name: "Result for item 1" }).getByRole("button", { name: "Passed", exact: true }).click();
      await form.getByRole("group", { name: "Result for item 2" }).getByRole("button", { name: "Passed", exact: true }).click();
      await form.getByRole("group", { name: "Overall" }).getByRole("button", { name: "Pass", exact: true }).click();
      await form.locator("textarea").fill(`Checked in the browser. ${marker()}`);
      const txt = textFile();
      const files = [
        { name: `evidence-${marker()}.txt`, mimeType: "text/plain", buffer: txt },
        { name: `evidence-${marker()}.png`, mimeType: "image/png", buffer: PNG },
      ];
      await form.getByTestId("report-attach-input").setInputFiles(files);
      const attached = form.locator('ul[aria-label="Attached files"] > li');
      // The scan can finish within a poll, so "checking" is looked for as the list fills, then "checked" on both.
      let sawChecking = false;
      const deadline = Date.now() + SCAN_WAIT_MS;
      let texts = [];
      while (Date.now() < deadline) {
        texts = await attached.allInnerTexts().catch(() => []);
        if (texts.some((t) => t.includes("checking before anyone can open it"))) sawChecking = true;
        if (texts.length === 2 && texts.every((t) => /·\s*checked\b/.test(t))) break;
        await sleep(1000);
      }
      const checked = texts.length === 2 && texts.every((t) => /·\s*checked\b/.test(t));
      const states = texts.map((t) => (/·\s*checked\b/.test(t) ? "checked" : t.includes("checking") ? "checking" : "other"));
      rec("web", "Web: R attaches a text file and a PNG on the report form; the list shows each checking, then checked", answer?.status() === 200 && checked, `page=${answer?.status()} files=${texts.length} saw checking=${sawChecking} final=${states.join(",")}`);
      const before = new Set(((await owner.must("GET", `${W()}/tasks/${T2.id}/test-reports?limit=50`)).reports ?? []).map((r) => r.id));
      await form.getByRole("button", { name: "Submit report", exact: true }).click();
      const listed = await until(30, () => owner.must("GET", `${W()}/tasks/${T2.id}/test-reports?limit=50`), (l) => (l.reports ?? []).some((r) => !before.has(r.id) && r.reporter_id === R.id));
      const filed = (listed.reports ?? []).find((r) => !before.has(r.id) && r.reporter_id === R.id);
      const full = filed ? await reportAs(owner, T2.id, filed.id) : { body: null };
      for (const f of full.body?.files ?? []) hide(f.download_path);
      rec("web", "Web: Submit report files the report with both files, ready", !!filed && (full.body?.files ?? []).length === 2 && full.body.files.every((f) => f.state === "ready"), `filed=${filed?.id ?? "none"} files=${(full.body?.files ?? []).length} states=${(full.body?.files ?? []).map((f) => f.state).join(",")}`);
      const list = page.locator('ul[aria-label="Evidence files"]').first();
      await list.waitFor({ state: "visible", timeout: 30_000 });
      const rows = await list.locator("li").count();
      const downloads = await list.getByRole("button", { name: /^Download / }).count();
      rec("web", "Web: the filed report's row shows its two files, each checked with a Download button", rows === 2 && downloads === 2, `rows=${rows} downloads=${downloads}`);
      const waiting = page.waitForEvent("download", { timeout: 30_000 });
      await list.getByRole("button", { name: /^Download / }).first().click();
      const dl = await waiting;
      const failure = await dl.failure();
      const saved = failure ? null : await readFile(await dl.path());
      const same = !!saved && (sha256(saved) === sha256(txt) || sha256(saved) === sha256(PNG));
      await dl.delete().catch(() => {});
      rec("web", "Web: Download starts a browser download with one of the files' exact bytes", !failure && same, `failure=${failure ?? "none"} same bytes=${same}`);
    });
  });

  // ---------------- erase ----------------
  await step("erase", "erasing removes files", async () => {
    const res = await owner.dash("POST", `${W()}/tasks/${T2.id}/test-reports/${r1}/erase`, {});
    const after = await reportAs(owner, T2.id, r1);
    const fa = await fileOf(owner, a.id);
    const ra = await fileOf(R, a.id);
    const gone = (f) => f.code === "file_not_found" || f.body?.state === "removed";
    rec("erase", "The owner erases R's report: it lists no file, and its remaining file is file_not_found or removed to the owner and R", res.ok && after.body?.erased === true && (after.body?.files ?? []).length === 0 && gone(fa) && gone(ra) && markerHits(after.body) === 0, `erase=${status(res)} erased=${after.body?.erased} files=${(after.body?.files ?? []).length} owner=${fa.body?.state ?? status(fa)} R=${ra.body?.state ?? status(ra)} markers=${markerHits(after.body)}`);
    const dl = await T.http(`/api/v1/files/${room}/${a.id}`, { headers: { cookie: owner.cookie } });
    await dl.arrayBuffer().catch(() => null);
    rec("erase", "Its download is refused", dl.status === 404 || dl.status === 409 || dl.status === 410, `${dl.status}`);
  });

  // ---------------- cancel ----------------
  await step("cancel", "unfiled uploads go at once", async () => {
    const read = await taskRead(T3.id);
    const c = await owner.dash("POST", `${W()}/tasks/${T3.id}/cancel`, { version: versionOf(read), reason: "Not needed after all." });
    const sent = t3Uploads.filter((u) => u.ok && u.bytes);
    const reserved = t3Uploads.filter((u) => u.ok && !u.bytes);
    const read1 = async (u) => {
      const f = await fileOf(u.by === "owner" ? owner : R, u.id);
      return f.body?.state ?? f.code ?? `http_${f.status}`;
    };
    const sentStates = [];
    for (const u of sent) sentStates.push(await read1(u));
    rec("cancel", "The owner cancels T3; R's arrived unfiled file for it is removed at once", c.ok && sentStates.length === 1 && sentStates.every((s) => s === "removed" || s === "file_not_found"), `cancel=${status(c)} arrived=${sentStates.join(",")}`);
    // An upload whose bytes never came isn't a file yet: the sweep leaves it (state uploading), and each attempt to send
    // its bytes checks the task again, so it can't arrive; otherwise it expires an hour after it was started.
    const resStates = [];
    const puts = [];
    for (const u of reserved) {
      resStates.push(await read1(u));
      puts.push(await sendBytes(u.created, Buffer.alloc(16)));
      puts.push(sendBytes.lastCode);
    }
    const putCodes = [...new Set(puts)].join(",");
    rec("cancel", "Its unfinished reservations can't arrive: sending their bytes is refused", reserved.length === 5 && puts.filter((p) => typeof p === "number").every((p) => p >= 400), `reservations=${reserved.length} states before=${[...new Set(resStates)].join(",")} PUT=${putCodes}`);
    const after = [];
    for (const u of reserved) after.push(await read1(u));
    // Not a check: the contract promises the send is refused, not when the reservation's row leaves `uploading`.
    say(`NOTE cancel: after the refused sends, the reservations read ${[...new Set(after)].join(",")} (they expire an hour after they were started)`);
    const again = await personUpload(R, T3.id, "txt", null);
    rec("cancel", "A new evidence upload for the canceled task is invalid_transition", again.status === 409 && again.code === "invalid_transition", again.ok ? "ok" : status(again));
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
  if (browser) await browser.close().catch(() => {});
  // ---------------- clean-up ----------------
  let cleanupFailed = 0;
  if (owner && room) {
    try {
      const d = await owner.dash("POST", `${W()}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: roomName });
      const after = await owner.dash("GET", W());
      say(`cleanup: room ${room} delete ${status(d)}, then read ${after.status}`);
      if (!(d.ok && after.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup: room ${room} delete failed: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  const tokens = tokensSeen();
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
  rec("cleanup", "Room deleted, agents disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  const output = written.join("");
  const cookieValues = sessions.flatMap((c) => c.split("; ").map((part) => part.slice(part.indexOf("=") + 1))).filter((v) => v.length >= 16);
  const leaked = [signupSecret, ...sessions, ...cookieValues, ...tokens, ...markers, ...hidden].filter((s) => s && output.includes(s)).length;
  rec("cleanup", "No sign-up secret, session, agent token, upload token, upload or download path, file content or marker in this run's output", leaked === 0, `${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`\n${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${people.length}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
}
