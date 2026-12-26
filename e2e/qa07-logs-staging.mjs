// Staging check of what the Workers log while Testing and the Agent work log carry text: QA-07 in docs/spec/TESTING.md
// (T7) and the Worker-log halves of WL-04 and WL-09 in docs/spec/AGENT-WORK-LOG.md. The earlier staging runs checked
// events and inboxes and left the logs unread (docs/testing-976-staging-report.md, docs/work-log-980-staging-report.md).
//
//   cd e2e && CLOUDFLARE_ACCOUNT_ID="$(cat ~/.podster/cloudflare-account-id.staging)" \
//     PODSTER_E2E_SIGNUP_SECRET="$(cat ~/.podster/e2e-signup-secret.staging)" node qa07-logs-staging.mjs
//
// Logs: `wrangler tail --env staging --format json` on the API (apps/api) and the gateway (apps/gateway), each from that
// app's own installed wrangler, signed in with the existing `wrangler login`, with m5-tails.mjs's environment (the
// allow-list plus the account's ID, no token). A tail is read-only: nothing on Cloudflare is created, changed or deleted.
// With `--format json` a tail says nothing when it connects, so each is shown connected by a request of the run's own,
// carrying a probe string in its path, that the tail then holds. That happens before the first sign-up; a tail that
// isn't shown connected within 90 s stops the run with nothing signed up.
//
// The run, with one test person (the owner) and two MCP agents the owner links (A, assignee; V, reviewer):
// - Testing on in a new private room; T1 assigned to A, reviewed by V, with two acceptance criteria; A submits a commit.
// - Work log: the owner turns prompt excerpts on for A; A attaches a log whose four lists and two excerpts carry random
//   markers; the owner reads the draft and shares it; V reads it shared.
// - Testing: the owner uploads an evidence file whose name carries a marker, sends its bytes, and files an automated
//   report on T1 with marker notes, item notes, tool label, run link and links, naming the file. V files a second report
//   through MCP with the same kinds of marker text. Each read back holds its markers, so the text was really carried.
// - The evidence file's scan is waited out, so the queue's work falls inside the tails' window.
// - Clean-up: the room deleted, the agents disconnected, the person signed out; then each tail must hold a closing probe.
// - The scan: no marker in any event of either tail (log lines, exceptions, diagnostics, the request URL, everything
//   else but the request's headers). A hit is printed as Worker, event and kind, never the marker or its text.
//
// What it can't show: `wrangler tail` samples under load and may drop events, so "no marker" covers the events the tails
// delivered, whose counts are printed, not every invocation. Request headers aren't scanned. Workers Observability
// (stored logs) isn't read: its query API needs a token this run doesn't use.
//
// Output: IDs, states, codes, counts and booleans. Markers are never printed, and the end checks none was.

const USAGE = `usage: CLOUDFLARE_ACCOUNT_ID=... PODSTER_E2E_SIGNUP_SECRET=... node qa07-logs-staging.mjs [--tails-only]

Tails the staging API's and gateway's Worker logs (wrangler tail, read-only, your wrangler login) while one test person
and two MCP agents file Testing reports and a work log full of random markers, then asserts no marker reached either
tail. Uses one test sign-up and one room; clean-up deletes the room, disconnects the agents and signs the person out.

--tails-only  start both tails, show each connected with a probe request, and stop: no sign-up.

Exit 0 when every check passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an argument, a
missing sign-up secret or a missing wrangler.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
const TAILS_ONLY = argv.includes("--tails-only");
const unknown = argv.filter((a) => a !== "--tails-only");
if (unknown.length > 0) {
  console.error(`unknown argument ${JSON.stringify(unknown[0])}; see --help`);
  process.exit(2);
}
const signupSecret = (process.env.PODSTER_E2E_SIGNUP_SECRET ?? "").trim();
delete process.env.PODSTER_E2E_SIGNUP_SECRET;
if (!signupSecret && !TAILS_ONLY) {
  console.error("no sign-up secret: set PODSTER_E2E_SIGNUP_SECRET");
  process.exit(2);
}

// Everything written, so the end can check no marker reached it.
const written = [];
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    written.push(String(chunk));
    return write(chunk, ...rest);
  };
}

const { randomBytes, createHash } = await import("node:crypto");
const { existsSync, mkdirSync, writeFileSync } = await import("node:fs");
const { dirname, join } = await import("node:path");
const { fileURLToPath } = await import("node:url");
const { ACCOUNT_ENV, closeTails, downWithin, openTail, refusalLines, STAY_UP_SECONDS, tailFault, without } = await import("./m5-tails.mjs");
const { markerHits, hitLine, tailSummary } = await import("./qa07-logs-lib.mjs");

const here = dirname(fileURLToPath(import.meta.url));
const BASE = "https://gateway-staging.podster.dev";
const APP = "https://app-staging.podster.dev";
const TAILED = ["api", "gateway"];
const hex = (n) => randomBytes(n).toString("hex");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const say = (line = "") => console.log(line);

// ---- results ----
const results = [];
const rec = (id, name, pass, detail = "") => {
  results.push({ id, name, state: pass ? "pass" : "fail", detail });
  say(`${pass ? "PASS" : "FAIL"} ${id} ${name} :: ${detail}`);
  return pass;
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
const codeOf = (r) => {
  if (r.ok) return "ok";
  const raw = r.code ?? r.body?.error?.code;
  if (typeof raw === "string") {
    try {
      const j = JSON.parse(raw);
      return j?.error?.code ?? j?.code ?? `raw:${raw.length}ch`;
    } catch {
      if (/^[a-z_]+$/.test(raw.trim())) return raw.trim();
      const m = raw.match(/\b([a-z]+(?:_[a-z]+)+)\b/);
      return m ? m[1] : `raw:${raw.length}ch`;
    }
  }
  return `http_${r.status}`;
};

// ---- markers: looked for, never printed ----
const markers = [];
const marker = () => {
  const m = `qa7m${hex(8)}`;
  markers.push(m);
  return m;
};
const held = (value, list) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  return list.filter((m) => text.includes(m)).length;
};

// ---- the tails ----
const tails = [];
for (const app of TAILED) {
  const bin = join(here, "..", "apps", app, "node_modules/.bin/wrangler");
  if (!existsSync(bin)) {
    console.error(`apps/${app} has no installed wrangler; run npm ci there first`);
    process.exit(2);
  }
}
const tailOf = (app) => tails.find((tail) => tail.app === app);
/**
 * Sends probe requests until each tail holds one carrying `probe` in its path, or `seconds` pass. A page of the web app
 * that doesn't exist reaches the API (the web app asks it), and a request straight to the gateway shows in the gateway's.
 * None carries a credential. Answers the apps whose tail never held one.
 */
async function probeTails(seconds) {
  // 32 hex digits: the gateway asks the API only for a handle shaped `pub_` and 32 hex digits, and refuses any other itself.
  const probe = hex(16);
  const deadline = Date.now() + seconds * 1000;
  const get = (url) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(30_000) }).then((res) => res.arrayBuffer()).catch(() => null);
  for (;;) {
    if (tails.some(tailFault)) return tails.filter(tailFault).map((tail) => tail.app);
    await get(`${APP}/p/pub_${probe}`);
    await get(`${BASE}/api/v1/workspaces/ws_${probe}`);
    const missing = without(tails, [probe]);
    if (missing.length === 0 || Date.now() > deadline) return missing;
    await sleep(3000);
  }
}

// ---- people and agents ----
let T, Person, McpAgent, key;
const people = [];
const agents = [];
let signUps = 0;
let sentToGateway = 0;
async function newPerson(label) {
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${signupSecret}` }, retry: false });
  if (res.status === 429) {
    const after = res.headers.get("retry-after");
    await res.body?.cancel().catch(() => {});
    const resets = after && /^\d{1,6}$/.test(after) ? new Date(Date.now() + Number(after) * 1000).toISOString() : "unknown";
    throw new Stop(`test sign-up for ${label} answered 429: the sign-up limit's window resets in ${after ?? "?"} s, at ${resets}; nothing more was signed up`);
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {});
    throw new Stop(`test sign-up for ${label} answered ${res.status}`);
  }
  signUps += 1;
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

// ======================================================================================================================
let stopped = null;
let cleanupFailed = 0;
let owner, room, roomName;
const ids = {};
try {
  // ---------------- the tails, before anything else ----------------
  for (const app of TAILED) {
    const cwd = join(here, "..", "apps", app);
    tails.push(openTail({ app, bin: join(cwd, "node_modules/.bin/wrangler"), cwd }));
  }
  const down = await downWithin(tails, STAY_UP_SECONDS);
  if (down.length) {
    for (const line of refusalLines(down)) console.error(line);
    throw new Stop("a log tail didn't start; nothing was sent to staging and nothing was signed up");
  }
  say(`log tails for apps/${TAILED.join(", apps/")} stayed up ${STAY_UP_SECONDS} s${process.env[ACCOUNT_ENV] ? ` (${ACCOUNT_ENV} set)` : ""}`);
  const notShown = await probeTails(90);
  rec("tails", "Both tails are shown connected by a probe request before the first sign-up", notShown.length === 0, notShown.length ? `no probe reached ${notShown.join(", ")}` : `api events=${tailOf("api").stream.values.length} gateway events=${tailOf("gateway").stream.values.length}`);
  if (notShown.length) throw new Stop("a tail wasn't shown connected; nothing was signed up");
  if (TAILS_ONLY) throw new Stop("--tails-only: stopping before any sign-up");

  const lib = await import("./lib.mjs");
  ({ Person, McpAgent, key } = lib);
  // Every request the run sends to the gateway, retries included, so the report can set what the gateway's tail delivered
  // against what was sent.
  T = new lib.Target(BASE, { pollMs: 2000, onRequest: () => (sentToGateway += 1) });
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
  const RUN = `qa07 ${stamp}`;

  // ---------------- setup ----------------
  owner = await newPerson("qa07-owner");
  await owner.useNewOrg(`${RUN} team`);
  roomName = `${RUN} greeting`;
  room = await owner.createRoom(roomName);
  const W = `/v1/workspaces/${room}`;
  const A = await McpAgent.connect(T, owner, `${RUN} assignee A`);
  agents.push(A);
  const V = await McpAgent.connect(T, owner, `${RUN} reviewer V`);
  agents.push(V);
  await owner.addAgent(room, A, "member");
  await owner.addAgent(room, V, "member");
  Object.assign(ids, { owner: owner.id, org: owner.org, room, A: A.id, V: V.id });
  say(`     owner ${owner.id}; organization ${owner.org}; room ${room}; A ${A.id}; V ${V.id}`);
  const on = await owner.dash("PUT", `${W}/testing/settings`, { policy_version: await owner.policyVersion(room), enabled: true });
  rec("setup", "Testing on in the private room", on.ok && on.body?.enabled === true, `${on.status} enabled=${on.body?.enabled}`);
  if (!on.ok) throw new Stop("Testing couldn't be turned on");
  const made = await owner.must("POST", `${W}/tasks`, { title: `${RUN} Localize the greeting`, instructions: "Change the greeting page.", acceptance_criteria: "- The greeting follows the chosen language\n- An unsupported language falls back to English", assignee: A.id, reviewer: V.id, deliverable_types: ["pull_request"] }, { idempotencyKey: key() });
  const T1 = made.id;
  ids.T1 = T1;
  const C1 = hex(20);
  const accepted = await A.must("accept_task", { workspace_id: room, task_id: T1, version: made.version });
  await A.must("submit_task", { workspace_id: room, task_id: T1, version: accepted.version, note: "Ready for review.", commit_sha: C1, artifacts: [] });
  const versionOf = async () => (await owner.must("GET", `${W}/tasks/${T1}`)).task.version;
  rec("setup", "T1 is submitted by A with a commit", (await owner.must("GET", `${W}/tasks/${T1}`)).task?.status === "submitted", "");

  // ---------------- the work log: attach with excerpts, then share ----------------
  const wlMarkers = [];
  const wm = () => {
    const m = marker();
    wlMarkers.push(m);
    return m;
  };
  const wlPath = `${W}/tasks/${T1}/submissions/1/work-log`;
  await step("WL", "Work log with excerpts, shared", async () => {
    const set = await owner.dash("PUT", `/agents/${A.id}/work-log-settings`, { share_without_review: false, prompt_excerpts: true }, { org: owner.org });
    rec("WL", "The controller turns prompt excerpts on for A", set.ok && set.body?.prompt_excerpts === true, `${set.status} excerpts=${set.body?.prompt_excerpts}`);
    const lists = {
      instructions: [`Follow the route naming ${wm()}`],
      choices: [`Kept the handler small ${wm()}`, `Used the existing router ${wm()}`],
      checked: [`Ran the unit tests ${wm()}`],
      unverified: [`Load under traffic ${wm()}`],
      excerpts: [`Keep the greeting short ${wm()}`, `Ask before renaming files ${wm()}`],
    };
    const a = await A.call("attach_work_log", { idempotency_key: key(), workspace_id: room, task_id: T1, submission_no: "1", ...lists });
    const draft = await owner.dash("GET", wlPath);
    rec("WL", "A attaches a log with marker items and two marker excerpts; the controller reads the draft holding all 7", a.ok && a.data?.state === "draft" && draft.ok && held(draft.body, wlMarkers) === wlMarkers.length && held(a.data, wlMarkers) === 0, `attach=${codeOf(a)} ${a.data?.state}; draft read=${draft.status} markers=${held(draft.body, wlMarkers)}/${wlMarkers.length}; markers in the attach answer=${held(a.data, wlMarkers)}`);
    const shared = await owner.dash("POST", `${wlPath}/share`, { version: draft.body?.version });
    const read = await V.call("get_work_log", { workspace_id: room, task_id: T1, submission_no: "1" });
    rec("WL", "The controller shares it; V reads it shared with every marker", shared.ok && shared.body?.state === "shared" && read.ok && read.data?.state === "shared" && held(read.data, wlMarkers) === wlMarkers.length, `share=${shared.status} ${shared.body?.state}; V read=${codeOf(read)} ${read.data?.state} markers=${held(read.data, wlMarkers)}/${wlMarkers.length}`);
  });

  // ---------------- Testing: a person's report with an evidence file, and an agent's ----------------
  let fileId = null;
  await step("QA-07", "A person's report with an evidence file", async () => {
    const rm = [];
    const qm = () => {
      const m = marker();
      rm.push(m);
      return m;
    };
    const bytes = Buffer.from(`Test run notes ${hex(12)}\n`);
    const name = `evidence-${qm()}.txt`;
    const created = await owner.dash("POST", `${W}/uploads`, { name, size: bytes.length, sha256: sha256(bytes), report_task_id: T1 });
    let put = null;
    if (created.ok) {
      const res = await T.http(created.body.upload_path, { method: "PUT", headers: { authorization: `Bearer ${created.body.token}` }, body: bytes, signal: AbortSignal.timeout(120_000) });
      put = res.status;
      await res.arrayBuffer().catch(() => null);
      fileId = created.body.id;
    }
    rec("QA-07", "The owner uploads an evidence file whose name holds a marker", created.ok && put === 200, `upload=${created.status} ${created.code ?? ""} id=${fileId} PUT=${put}`);
    const report = await owner.dash("POST", `${W}/tasks/${T1}/test-reports`, {
      task_version: await versionOf(),
      results: [{ item_no: 1, result: "passed", note: `Checked in French ${qm()}` }, { item_no: 2, result: "failed", note: `Fell back to German ${qm()}` }],
      overall: "fail",
      method: "automated",
      tool_label: `vitest ${qm()}`.slice(0, 64),
      run_link: `https://ci.example.test/runs/${qm()}`,
      target: { kind: "commit", commit_sha: C1 },
      notes: `Automated run. ${qm()}`,
      links: [`https://example.test/evidence/${qm()}`, `https://example.test/log?id=${qm()}`],
      asset_ids: fileId ? [fileId] : [],
    });
    ids.r1 = report.body?.id;
    const back = report.ok ? await owner.dash("GET", `${W}/tasks/${T1}/test-reports/${report.body.id}`) : { ok: false };
    rec("QA-07", "The owner files an automated report with marker notes, item notes, tool label, run link, links and the file; its read holds every marker", report.ok && back.ok && held(back.body, rm) === rm.length && (back.body?.files ?? []).length === 1, `report=${report.status} ${report.code ?? ""} read=${back.status} markers=${held(back.body, rm)}/${rm.length} files=${(back.body?.files ?? []).length}`);
  });
  await step("QA-07", "An agent's report over MCP", async () => {
    const rm = [];
    const qm = () => {
      const m = marker();
      rm.push(m);
      return m;
    };
    const filed = await V.call("submit_test_report", {
      idempotency_key: key(),
      workspace_id: room,
      task_id: T1,
      task_version: await versionOf(),
      results: [{ item_no: 1, result: "passed", note: `Seen in Spanish ${qm()}` }, { item_no: 2, result: "not_tested", note: `No fallback case ${qm()}` }],
      overall: "pass",
      method: "automated",
      tool_label: `playwright ${qm()}`.slice(0, 64),
      run_link: `https://ci.example.test/runs/${qm()}`,
      target: { kind: "commit", commit_sha: C1 },
      notes: `Agent run. ${qm()}`,
      links: [`https://example.test/trace/${qm()}`],
    });
    ids.r2 = filed.data?.id;
    const back = filed.ok ? await V.call("get_test_report", { workspace_id: room, task_id: T1, report_id: filed.data.id }) : { ok: false };
    rec("QA-07", "V files a report through MCP with marker notes, item notes, tool label, run link and link; its read holds every marker", filed.ok && back.ok && held(back.data, rm) === rm.length, `submit_test_report=${codeOf(filed)} get_test_report=${codeOf(back)} markers=${held(back.data, rm)}/${rm.length}`);
  });
  // The evidence scan runs on the API's queue; waiting it out puts that work inside the tails' window.
  if (fileId) {
    const deadline = Date.now() + 240_000;
    let state = null;
    while (Date.now() < deadline) {
      const read = await owner.dash("GET", `${W}/files/${fileId}`);
      state = read.body?.state ?? `${read.status}`;
      if (!["uploading", "scanning"].includes(state)) break;
      await sleep(3000);
    }
    say(`     evidence file ${fileId}: ${state}`);
  }
} catch (error) {
  if (error instanceof Stop) {
    stopped = error.message;
    say(`STOPPED ${error.message}`);
  } else {
    rec("run", "harness", false, String(error?.message ?? error).slice(0, 200));
  }
} finally {
  // ---------------- clean-up, inside the tails' window ----------------
  if (owner && room) {
    try {
      const d = await owner.dash("POST", `/v1/workspaces/${room}/delete`, { policy_version: await owner.policyVersion(room), confirm_name: roomName });
      const after = await owner.dash("GET", `/v1/workspaces/${room}`);
      say(`cleanup room delete ${d.status} ${d.body?.status ?? d.code ?? ""}, then ${after.status} ${after.code ?? ""}`);
      if (!d.ok || after.status !== 404) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup room error ${String(e?.message ?? e).slice(0, 120)}`);
    }
  }
  for (const a of agents) {
    try {
      await a.close();
      const r = await owner.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: owner.org });
      say(`cleanup disconnect ${a.id} ${r.status}`);
      if (!r.ok) cleanupFailed += 1;
    } catch {
      say(`cleanup disconnect ${a.id} error`);
      cleanupFailed += 1;
    }
  }
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      say(`cleanup sign-out ${r.status}`);
      if (!r.ok) cleanupFailed += 1;
    } catch {
      cleanupFailed += 1;
    }
  }

  // ---------------- the scan ----------------
  if (tails.length && signUps > 0) {
    await sleep(15_000);
    const missing = await probeTails(90);
    rec("tails", "Both tails still hold a closing probe after the run, so they covered its whole window", missing.length === 0, missing.length ? `no closing probe reached ${missing.join(", ")}` : "");
    closeTails(tails);
    await sleep(1500);
    for (const tail of tails) {
      const events = tail.stream.values;
      const s = tailSummary(events, room);
      say(`     ${tail.app} tail: ${s.events} events (${Object.entries(s.outcomes).map(([k, v]) => `${k} ${v}`).join(", ")}), ${s.runRequests} requests on the run's room, ${s.logs} log lines, ${s.exceptions} exceptions; log codes: ${s.codes.join(", ") || "none"}`);
      if (tail.app === "gateway") {
        say(`     the run sent ${sentToGateway} requests to the gateway (MCP included); its tail delivered ${s.events} events, probes and other traffic included`);
        s.sentToGateway = sentToGateway;
      }
      ids[`${tail.app}Tail`] = s;
      const hits = markerHits(events, markers, tail.app);
      for (const hit of hits) say(`     HIT ${hitLine(hit)}`);
      const ran = { api: "QA-07/WL-04/WL-09", gateway: "QA-07/WL-04/WL-09" }[tail.app];
      rec(ran, `No marker in any event of the ${tail.app} tail (headers not scanned)`, hits.length === 0 && s.runRequests > 0 && !tail.stream.error, `${markers.length} markers; ${s.events} events; ${s.runRequests} on the run's room; hits=${hits.length}${tail.stream.error ? "; the stream overflowed" : ""}`);
    }
  } else {
    closeTails(tails);
  }

  const leaked = held(written.join(""), markers);
  if (markers.length) rec("output", "No marker was printed", leaked === 0, `${leaked}`);
  mkdirSync(join(here, "results"), { recursive: true });
  writeFileSync(join(here, "results", "qa07-logs-staging.json"), JSON.stringify({ ids, results, signUps, stopped }, null, 2));
  const passed = results.filter((r) => r.state === "pass").length;
  const failed = results.filter((r) => r.state === "fail").length;
  say(`\n${passed} passed, ${failed} failed; test sign-ups used: ${signUps}${stopped ? `; stopped: ${stopped}` : ""}${cleanupFailed ? `; ${cleanupFailed} clean-up steps failed` : ""}`);
  process.exitCode = failed > 0 || cleanupFailed > 0 || (stopped && !TAILS_ONLY) ? 1 : 0;
  // wrangler children are asked to stop above; don't wait on a slow one.
  setTimeout(() => process.exit(process.exitCode), 3000).unref();
}
