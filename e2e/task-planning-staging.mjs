// Staging check for task planning: TP-01 to TP-12 in docs/spec/TASK-PLANNING.md ("Demo fixture and acceptance scenarios"),
// and the room's cycles (docs/spec/CYCLES.md). The report is docs/task-planning-staging-report.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="<staging's test sign-up secret>" node task-planning-staging.mjs
//
// It signs up four test people on staging (owner, member, guest, outsider; at most 10 sign-ups, the architect's limit, and
// a 429 on sign-up stops the run and prints its Retry-After), connects three MCP agents as the owner (a worker, a member
// limited to its own tasks, and a Coordinator), and makes two rooms in the owner's new organization: "Billing", which holds
// TASK-PLANNING.md's BIL-101 to BIL-108 fixture as BIL-1 to BIL-8, and "Overflow", for more than one page of tasks, a room
// with nothing active, and a predecessor from another room. It runs the checks, then deletes both rooms, disconnects the
// agents and signs the people out. Output: IDs, keys, statuses, codes, counts, dates and booleans only. Every task title and
// instruction is a random marker that is never printed. Web checks use Playwright with child-env.mjs's environment.
//
// Architect's decisions for this run (2026-12-15): staging only; TP-07 uses the BIL-101..BIL-108 example (10 working days,
// two tied critical paths, never summed to 15d); TP-06 and TP-10 use an outsider, a limited member and a guest; Playwright
// checks count for TP-01, TP-02 and TP-11, with TP-11's screen-reader part "not run"; cycles are switched on in the room's
// settings for the cycle checks (off by default), and the rooms are deleted at the end.
//
// Exit code: 0 when every check that ran passed; 1 when any check failed or errored, a sign-up was refused, or a clean-up
// step failed; 2 for a bad argument or no secret.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { codeOf, EXPECTED, FIXTURE, FIXTURE_START, forecastMismatches, inOrder, limitedPlanProblems, Markers, noPageOverflow, notAvailableOk, parseArgs, progressText, refusedOutright, SignUpBudget, signUpVerdict, STAGE_LABELS, STAGING, STAGING_APP, takeSecret, Tally, USAGE } from "./task-planning-staging-lib.mjs";

const parsed = parseArgs(process.argv.slice(2));
if (parsed.help) {
  console.log(USAGE);
  process.exit(0);
}
if (parsed.error) {
  console.error(parsed.error);
  process.exit(2);
}
const taken = takeSecret(process.env);
if (taken.error) {
  console.error(taken.error);
  process.exit(2);
}
const { Target, Person, McpAgent, key } = await import("./lib.mjs");

const T = new Target(STAGING, { pollMs: 2000 });
const hex = (n) => randomBytes(n).toString("hex");
const M = new Markers(() => hex(6));
const ids = {};
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tally = new Tally(log);
const rec = tally.rec.bind(tally);
const step = tally.step.bind(tally);
const budget = new SignUpBudget();
const people = [];
const agents = [];
const rooms = [];

class StopRun extends Error {}

async function newPerson(label) {
  budget.take();
  const res = await T.http("/api/auth/sign-up/e2e", { method: "POST", headers: { authorization: `Bearer ${taken.secret}` }, retry: false });
  const verdict = signUpVerdict(res.status, res.headers.get("retry-after"));
  if (verdict.stop) throw new StopRun(verdict.message);
  if (verdict.error) throw new Error(`${label}: ${verdict.error}`);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

const W = (room) => `/v1/workspaces/${room}`;
const getPlan = (who, room, q = "", opts) => who.dash("GET", `${W(room)}/plan${q}`, undefined, opts);
const setPlan = (who, room, task, body, opts = {}) => who.dash("PUT", `${W(room)}/tasks/${task}/plan`, body, { retry: false, ...opts });
const setStart = (who, room, body) => who.dash("PUT", `${W(room)}/plan/start`, body, { retry: false });
const listTasks = (who, room, q = "") => who.dash("GET", `${W(room)}/tasks${q ? `?${q}` : ""}`);
const taskOf = async (who, room, t) => (await who.dash("GET", `${W(room)}/tasks/${t}`)).body?.task;
const sortedEdges = (edges) => (edges ?? []).map((e) => `${e.predecessor}>${e.successor}`).sort();

let owner, member, guest, outsider, Aw, Al, Ac, team, billing, overflow;
let stopped = false;
let chromium, childEnv;
try {
  // ---------------- people, rooms and agents ----------------
  owner = await newPerson("qatp-owner");
  await owner.useNewOrg(`qatp ${new Date().toISOString().slice(0, 16)}`);
  team = owner.org;
  member = await newPerson("qatp-member");
  guest = await newPerson("qatp-guest");
  outsider = await newPerson("qatp-outsider");
  for (const p of [member, guest]) {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await p.must("POST", "/org-invitations/accept", { token });
    p.actingOrg = team;
  }
  Object.assign(ids, { owner: owner.id, member: member.id, guest: guest.id, outsider: outsider.id, org: team });
  // One word, so the room's key prefix is BIL (ruling 7: a one-word name's first three letters).
  billing = await owner.createRoom("Billing");
  rooms.push({ id: billing, name: "Billing" });
  overflow = await owner.createRoom("Overflow");
  rooms.push({ id: overflow, name: "Overflow" });
  Object.assign(ids, { billing, overflow });
  log("rooms", billing, overflow);
  const addPerson = async (room, p, role) => owner.must("POST", `${W(room)}/members`, { principal_id: p.id, kind: "person", org_id: team, role, policy_version: await owner.policyVersion(room) });
  await addPerson(billing, member, "member");
  await addPerson(billing, guest, "guest");
  await addPerson(overflow, member, "member");
  const connect = async (label) => {
    const a = await McpAgent.connect(T, owner, label, { org: team });
    agents.push(a);
    return a;
  };
  Aw = await connect("qatp worker agent");
  Al = await connect("qatp limited agent");
  Ac = await connect("qatp coordinator agent");
  Object.assign(ids, { Aw: Aw.id, Al: Al.id, Ac: Ac.id });
  for (const a of [Aw, Al, Ac]) await owner.addAgent(billing, a, "member");
  const access = async (a, body) => owner.dash("PUT", `${W(billing)}/members/${a.id}/access`, { policy_version: await owner.policyVersion(billing), ...body });
  const limited = await access(Al, { scopes: { tasks: "own" } });
  const coord = await access(Ac, { preset: "coordinator" });
  rec("setup", "A member agent limited to its own tasks, and a Coordinator agent", limited.ok && limited.body?.access?.tasks === "own" && coord.ok && coord.body?.access?.tasks === "coordinate", `limited=${limited.status} ${limited.code ?? ""} tasks=${limited.body?.access?.tasks} coordinator=${coord.status} ${coord.code ?? ""} tasks=${coord.body?.access?.tasks}`);

  // ---------------- the fixture's tasks ----------------
  const empty = await getPlan(owner, billing);
  rec("TP-08", "An empty room: no forecast, for a reason that names no task", empty.ok && empty.body?.forecast?.available === false && (empty.body.forecast.reasons ?? []).includes("no_tasks") && empty.body.complete === true, `plan=${empty.status} complete=${empty.body?.complete} reasons=${JSON.stringify(empty.body?.forecast?.reasons)}`);
  const task = {};
  const assigneeOf = { 101: Aw.id, 102: Aw.id, 103: Aw.id, 104: Aw.id, 105: guest.id, 106: Aw.id, 107: Al.id };
  for (const f of FIXTURE) {
    // BIL-108's title is long, for TP-11's long-title check.
    const title = f.n === 108 ? `${M.make(`t${f.n}`)} ${"a long task title that has to wrap on a phone ".repeat(6).trim()}` : M.make(`t${f.n}`);
    const made = await owner.dash("POST", `${W(billing)}/tasks`, { deliverable_types: ["note"], title, instructions: M.make(`i${f.n}`), ...(assigneeOf[f.n] ? { assignee: assigneeOf[f.n] } : {}) });
    if (!made.ok) throw new Error(`create ${f.n}: ${made.status} ${made.code} rule=${made.body?.error?.details?.rule ?? "none"} field=${made.body?.error?.details?.field ?? "none"}`);
    task[f.n] = made.body;
  }
  const idOf = (n) => task[n].id;
  ids.fixture = Object.fromEntries(FIXTURE.map((f) => [f.n, { id: task[f.n].id, key: task[f.n].key }]));
  rec("setup", "Keys BIL-1 to BIL-8 for the spec's BIL-101 to BIL-108", FIXTURE.every((f, i) => task[f.n].key === `BIL-${i + 1}`), `keys=${FIXTURE.map((f) => task[f.n].key).join(",")}`);
  const unestimated = await getPlan(owner, billing);
  rec("TP-08", "Tasks with no estimates and no start: no forecast, with the reasons, and the tasks still listed", unestimated.ok && unestimated.body.forecast?.available === false && ["no_start", "missing_estimates"].every((r) => unestimated.body.forecast.reasons.includes(r)) && unestimated.body.tasks.length === 8 && unestimated.body.tasks.every((t) => t.duration_days === null), `reasons=${JSON.stringify(unestimated.body?.forecast?.reasons)} tasks=${unestimated.body?.tasks?.length} all not estimated=${unestimated.body?.tasks?.every((t) => t.duration_days === null)}`);

  // ---------------- estimates and dependencies ----------------
  let revision = unestimated.body.plan_revision;
  let planChanges = 0;
  for (const f of FIXTURE) {
    const r = await setPlan(owner, billing, idOf(f.n), { plan_revision: revision, duration_days: f.days, predecessors: f.after.map(idOf) });
    if (!r.ok) throw new Error(`plan ${f.n}: ${r.status} ${r.code}`);
    revision = r.body.plan_revision;
    planChanges += 1;
  }
  const planned = await getPlan(owner, billing);
  const wantEdges = FIXTURE.flatMap((f) => f.after.map((p) => `${idOf(p)}>${idOf(f.n)}`)).sort();
  rec("setup", "The fixture's estimates and dependencies are stored", planned.ok && JSON.stringify(sortedEdges(planned.body.edges)) === JSON.stringify(wantEdges) && FIXTURE.every((f) => planned.body.tasks.find((t) => t.id === idOf(f.n))?.duration_days === f.days) && planned.body.plan_revision === revision, `edges=${planned.body?.edges?.length}/${wantEdges.length} revision=${planned.body?.plan_revision}`);

  // ---------------- TP-09: refused edges, a stale revision, a replay ----------------
  ids.overflowTask = (await owner.must("POST", `${W(overflow)}/tasks`, { deliverable_types: ["note"], title: M.make("xr"), instructions: M.make("xri") })).id;
  await step("TP-09", "Refused edges change nothing", async () => {
    const r0 = (await getPlan(owner, billing)).body;
    const self = await setPlan(owner, billing, idOf(101), { plan_revision: r0.plan_revision, duration_days: 1, predecessors: [idOf(101)] });
    const dup = await setPlan(owner, billing, idOf(103), { plan_revision: r0.plan_revision, duration_days: 1, predecessors: [idOf(101), idOf(101)] });
    const cross = await setPlan(owner, billing, idOf(103), { plan_revision: r0.plan_revision, duration_days: 1, predecessors: [idOf(101), ids.overflowTask] });
    const loop = await setPlan(owner, billing, idOf(101), { plan_revision: r0.plan_revision, duration_days: 1, predecessors: [idOf(107)] });
    const stale = await setPlan(owner, billing, idOf(108), { plan_revision: r0.plan_revision - 1, duration_days: 3, predecessors: [idOf(106)] });
    const r1 = (await getPlan(owner, billing)).body;
    const unchanged = r1.plan_revision === r0.plan_revision && JSON.stringify(sortedEdges(r1.edges)) === JSON.stringify(sortedEdges(r0.edges)) && JSON.stringify(r1.tasks.map((t) => [t.id, t.duration_days])) === JSON.stringify(r0.tasks.map((t) => [t.id, t.duration_days]));
    rec("TP-09", "Self, duplicate, cross-room and looping edges are refused", self.status === 400 && self.code === "invalid_argument" && dup.status === 400 && dup.code === "invalid_argument" && cross.status === 404 && cross.code === "task_not_found" && loop.status === 409 && loop.code === "dependency_cycle", `self=${self.status} ${self.code} duplicate=${dup.status} ${dup.code} other room=${cross.status} ${cross.code} loop=${loop.status} ${loop.code}`);
    rec("TP-09", "A stale plan revision is plan_conflict", stale.status === 409 && stale.code === "plan_conflict", `stale=${stale.status} ${stale.code}`);
    rec("TP-09", "No refused write left a partial edge, estimate or revision", unchanged, `revision ${r0.plan_revision}->${r1.plan_revision} edges ${r0.edges.length}->${r1.edges.length}`);
    const k = key();
    const body = { plan_revision: r1.plan_revision, duration_days: 2, predecessors: [idOf(106)] };
    const first = await setPlan(owner, billing, idOf(108), body, { idempotencyKey: k });
    const again = await setPlan(owner, billing, idOf(108), body, { idempotencyKey: k });
    const back = await setPlan(owner, billing, idOf(108), { plan_revision: first.body?.plan_revision, duration_days: 1, predecessors: [idOf(106)] });
    planChanges += 2;
    const r2 = (await getPlan(owner, billing)).body;
    rec("TP-09", "A replay with the same key gives the original answer and changes nothing more", first.ok && again.ok && JSON.stringify(again.body) === JSON.stringify(first.body) && first.body.plan_revision === r1.plan_revision + 1 && back.ok && r2.plan_revision === r1.plan_revision + 2, `first=${first.status} rev=${first.body?.plan_revision} replay=${again.status} same=${JSON.stringify(again.body) === JSON.stringify(first.body)} after revert rev=${r2.plan_revision} (from ${r1.plan_revision})`);
    const byMember = await setPlan(member, billing, idOf(101), { plan_revision: r2.plan_revision, duration_days: 1, predecessors: [] });
    const byCoord = await Ac.call("set_task_plan", { idempotency_key: key(), workspace_id: billing, task_id: idOf(108), plan_revision: r2.plan_revision, duration_days: 1, predecessors: [idOf(106)] });
    rec("TP-09", "A member can't plan the owner's task; a Coordinator agent can", byMember.status === 403 && byMember.code === "not_allowed" && byCoord.ok, `member=${byMember.status} ${byMember.code} coordinator=${codeOf(byCoord)}`);
  });

  // ---------------- the room's start ----------------
  await step("TP-07", "The room's start date", async () => {
    const rev = (await getPlan(owner, billing)).body.plan_revision;
    const byMember = await setStart(member, billing, { start_date: FIXTURE_START, timezone: "America/New_York", plan_revision: rev });
    const byGuest = await setStart(guest, billing, { start_date: FIXTURE_START, timezone: "America/New_York", plan_revision: rev });
    const offset = await setStart(owner, billing, { start_date: FIXTURE_START, timezone: "+01:00", plan_revision: rev });
    const set = await setStart(owner, billing, { start_date: FIXTURE_START, timezone: "America/New_York", plan_revision: rev });
    const byCoord = await Ac.call("set_plan_start", { idempotency_key: key(), workspace_id: billing, start_date: FIXTURE_START, timezone: "America/New_York", plan_revision: set.body?.plan_revision });
    rec("TP-07", "The owner and a Coordinator set the start; a member and a guest can't; an offset isn't a timezone", set.ok && set.body.start?.date === FIXTURE_START && byCoord.ok && byMember.code === "not_allowed" && refusedOutright(byGuest.status) && offset.code === "invalid_argument", `owner=${set.status} coordinator=${codeOf(byCoord)} member=${byMember.status} ${byMember.code} guest=${byGuest.status} ${byGuest.code} offset=${offset.status} ${offset.code}`);
  });

  // ---------------- TP-07: the baseline ----------------
  let forecastBefore;
  await step("TP-07", "The fixture's baseline", async () => {
    const plan = (await getPlan(owner, billing)).body;
    forecastBefore = plan.forecast;
    const bad = forecastMismatches(plan.forecast, idOf);
    const sum = FIXTURE.reduce((s, f) => s + f.days, 0);
    rec("TP-07", "Finishes Nov 13 after ten working days, BIL-106 skips the weekend, both tied critical paths, BIL-108 has a day of slack", bad.length === 0 && plan.complete === true, `mismatches=${bad.join(",") || "none"} finish=${plan.forecast?.finish_date} duration=${plan.forecast?.duration_days} paths=${plan.forecast?.critical_paths?.length} complete=${plan.complete}`);
    rec("TP-07", "Never the sum of the estimates", plan.forecast?.duration_days !== sum && sum === EXPECTED.sum_of_estimates, `duration=${plan.forecast?.duration_days} sum=${sum}`);
    const agentPlan = await Ac.call("get_plan", { workspace_id: billing });
    rec("TP-07", "An agent's default get_plan carries the same forecast (decision 87)", agentPlan.ok && forecastMismatches(agentPlan.data?.forecast, idOf).length === 0, `agent=${codeOf(agentPlan)} mismatches=${forecastMismatches(agentPlan.data?.forecast, idOf).join(",") || "none"}`);
    // Timezone midnight: the dates are a calendar's, so the zones either side of the date line give the same plan.
    const zones = [];
    for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "America/New_York"]) {
      const zoneRev = (await getPlan(owner, billing)).body.plan_revision;
      const s = await setStart(owner, billing, { start_date: FIXTURE_START, timezone: zone, plan_revision: zoneRev });
      const f = (await getPlan(owner, billing)).body.forecast;
      zones.push({ zone, ok: s.ok, tz: f?.timezone === zone, bad: forecastMismatches(f, idOf) });
    }
    rec("TP-07", "UTC+14 and UTC-11 give the same dates as New York", zones.every((z) => z.ok && z.tz && z.bad.length === 0), zones.map((z) => `${z.zone}:${z.ok}/${z.tz}/${z.bad.join("+") || "same"}`).join(" "));
    // A start on a weekend is kept as entered and begins on Monday.
    let rev = (await getPlan(owner, billing)).body.plan_revision;
    const sunday = await setStart(owner, billing, { start_date: "2026-11-01", timezone: "America/New_York", plan_revision: rev });
    const fs = (await getPlan(owner, billing)).body.forecast;
    rev = (await getPlan(owner, billing)).body.plan_revision;
    const restored = await setStart(owner, billing, { start_date: FIXTURE_START, timezone: "America/New_York", plan_revision: rev });
    rec("TP-07", "A Sunday start is kept and begins Monday Nov 2, with the same finish", sunday.ok && fs?.start_date === "2026-11-01" && fs?.begins_on === "2026-11-02" && forecastMismatches(fs, idOf).length === 0 && restored.ok, `set=${sunday.status} start=${fs?.start_date} begins=${fs?.begins_on} mismatches=${forecastMismatches(fs, idOf).join(",") || "none"} restored=${restored.status}`);
  });

  // ---------------- the lifecycle: 101-103 approved, 104 submitted, 105-106 accepted, 107 offered, 108 open ----------------
  const at = (n) => ({ workspace_id: billing, task_id: idOf(n) });
  const accepted = {};
  for (const n of [101, 102, 103, 104, 106]) accepted[n] = await Aw.must("accept_task", { ...at(n), version: task[n].version });
  const g = await guest.dash("POST", `${W(billing)}/tasks/${idOf(105)}/accept`, { version: task[105].version });
  if (!g.ok) throw new Error(`guest accept ${g.status} ${g.code}`);
  const submitted = {};
  for (const n of [101, 102, 103, 104]) submitted[n] = await Aw.must("submit_task", { ...at(n), version: accepted[n].version, note: M.make(`s${n}`) });
  for (const n of [101, 102]) {
    const v = await owner.dash("POST", `${W(billing)}/tasks/${idOf(n)}/verify`, { submission_no: 1 });
    if (!v.ok) throw new Error(`verify ${n}: ${v.status} ${v.code}`);
  }
  // TP-03 and TP-12: changes requested on BIL-104's first submission, then a second one; approving the first is refused.
  await step("TP-03", "An old submission can't be approved", async () => {
    const rc = await owner.dash("POST", `${W(billing)}/tasks/${idOf(104)}/request-changes`, { submission_no: 1, reason: M.make("rc") });
    const t = await taskOf(owner, billing, idOf(104));
    const resub = await Aw.call("submit_task", { ...at(104), idempotency_key: key(), version: t.version, note: M.make("s104b") });
    const old = await owner.dash("POST", `${W(billing)}/tasks/${idOf(104)}/verify`, { submission_no: 1 }, { retry: false });
    const after = await taskOf(owner, billing, idOf(104));
    rec("TP-03", "Approving the first submission after a second arrived is refused, and nothing completes", rc.ok && resub.ok && !old.ok && after.status === "submitted" && after.submission_no === 2 && after.approved_submission_no === null, `request changes=${rc.status} resubmit=${codeOf(resub)} approve #1=${old.status} ${old.code} status=${after.status} submission=${after.submission_no} approved=${after.approved_submission_no}`);
    const stale = await owner.dash("POST", `${W(billing)}/tasks/${idOf(108)}/update`, { version: task[108].version - 1, title: M.make("stale") }, { retry: false });
    const t108 = await taskOf(owner, billing, idOf(108));
    rec("TP-03", "An edit at a stale task version is version_conflict and changes nothing", stale.status === 409 && stale.code === "version_conflict" && t108.version === task[108].version && M.hits(t108, ["stale"]).length === 0, `stale edit=${stale.status} ${stale.code} version kept=${t108.version === task[108].version}`);
  });
  ids.lifecycle = "101,102 approved; 103,104 submitted; 105,106 accepted; 107 offered; 108 open (103 is approved in TP-12)";

  // ---------------- TP-10 and TP-06 (API): restricted viewers ----------------
  const hidden = (visible) => FIXTURE.map((f) => f.n).filter((n) => !visible.includes(n));
  const titleNames = (ns) => ns.flatMap((n) => [`t${n}`, `i${n}`]);
  await step("TP-10", "Restricted viewers", async () => {
    const gp = await getPlan(guest, billing);
    const ap = await Al.call("get_plan", { workspace_id: billing });
    const gHidden = hidden([105]);
    const aHidden = hidden([107]);
    const gProblems = limitedPlanProblems(gp.body, [idOf(105)]);
    const aProblems = limitedPlanProblems(ap.data, [idOf(107)]);
    const gLeak = M.hits(gp.body, titleNames(gHidden)).length + gHidden.filter((n) => JSON.stringify(gp.body).includes(idOf(n)) || JSON.stringify(gp.body).includes(task[n].key)).length;
    const aLeak = M.hits(ap.data, titleNames(aHidden)).length + aHidden.filter((n) => JSON.stringify(ap.data).includes(idOf(n)) || JSON.stringify(ap.data).includes(task[n].key)).length;
    rec("TP-10", "A guest sees only its own task: no hidden predecessor's ID, key, title or edge, and no forecast", gp.ok && gProblems.length === 0 && gp.body.tasks.length === 1 && gp.body.edges.length === 0 && gLeak === 0, `plan=${gp.status} tasks=${gp.body?.tasks?.length} edges=${gp.body?.edges?.length} problems=${gProblems.join(",") || "none"} leaks=${gLeak}`);
    rec("TP-10", "A member agent limited to its own tasks: the same", ap.ok && aProblems.length === 0 && ap.data.tasks.length === 1 && ap.data.edges.length === 0 && aLeak === 0, `get_plan=${codeOf(ap)} tasks=${ap.data?.tasks?.length} edges=${ap.data?.edges?.length} problems=${aProblems.join(",") || "none"} leaks=${aLeak}`);
    rec("TP-10", "Both get the identical not-available forecast, whatever the room holds", notAvailableOk(gp.body?.forecast) && JSON.stringify(gp.body?.forecast) === JSON.stringify(ap.data?.forecast), `same=${JSON.stringify(gp.body?.forecast) === JSON.stringify(ap.data?.forecast)}`);
    const out = await getPlan(outsider, billing);
    const outSet = await setPlan(outsider, billing, idOf(101), { plan_revision: 1, duration_days: 1, predecessors: [] });
    const anon = await T.http(`/api${W(billing)}/plan`, { method: "GET", retry: false });
    const direct = await T.http(`${W(billing)}/plan`, { method: "GET", retry: false, headers: { cookie: owner.cookie, origin: T.base } });
    const directText = await direct.text();
    const agentOnPerson = await T.http(`/api${W(billing)}/plan`, { method: "GET", retry: false, headers: { authorization: `Bearer ${Aw.accessToken()}`, origin: T.base } });
    rec("TP-10", "An outsider gets workspace_not_found; signed out, an agent token on a person route, or a session on the agent path are refused", out.status === 404 && out.code === "workspace_not_found" && outSet.status === 404 && refusedOutright(anon.status) && refusedOutright(direct.status) && refusedOutright(agentOnPerson.status) && M.hits(directText).length === 0, `outsider read=${out.status} ${out.code} write=${outSet.status} ${outSet.code} signed out=${anon.status} session on /v1=${direct.status} agent token on /api=${agentOnPerson.status}`);
    // Forged inputs: a scope the API doesn't have, a role header, and extra tool arguments change nothing.
    const forgedScope = await getPlan(guest, billing, "?scope=all");
    const forgedHeader = await getPlan(guest, billing, "", { headers: { "x-podster-role": "owner", "x-podster-complete": "true" } });
    const forgedArgs = await Al.call("get_plan", { workspace_id: billing, complete: true, role: "owner" });
    rec("TP-10", "Forged read-model inputs grant nothing", forgedScope.status === 400 && forgedScope.code === "invalid_argument" && limitedPlanProblems(forgedHeader.body, [idOf(105)]).length === 0 && (!forgedArgs.ok || limitedPlanProblems(forgedArgs.data, [idOf(107)]).length === 0), `scope=all ${forgedScope.status} ${forgedScope.code} role header=${forgedHeader.status} still limited=${limitedPlanProblems(forgedHeader.body, [idOf(105)]).length === 0} extra tool args=${codeOf(forgedArgs)}`);
    const rev = (await getPlan(owner, billing)).body.plan_revision;
    const gSet = await setPlan(guest, billing, idOf(105), { plan_revision: rev, duration_days: 2, predecessors: [idOf(102)] });
    const aSet = await Al.call("set_task_plan", { idempotency_key: key(), workspace_id: billing, task_id: idOf(107), plan_revision: rev, duration_days: 2, predecessors: [idOf(106)] });
    const aStart = await Al.call("set_plan_start", { idempotency_key: key(), workspace_id: billing, start_date: FIXTURE_START, timezone: "America/New_York", plan_revision: rev });
    rec("TP-10", "Neither may edit a plan, even its own task's, or the start: Rust decides", refusedOutright(gSet.status) && !aSet.ok && !aStart.ok && (await getPlan(owner, billing)).body.plan_revision === rev, `guest=${gSet.status} ${gSet.code} limited agent plan=${codeOf(aSet)} start=${codeOf(aStart)}`);
  });
  await step("TP-06", "Limited viewers' task lists", async () => {
    const gl = await listTasks(guest, billing);
    const al = await Al.call("list_tasks", { workspace_id: billing });
    const gIds = (gl.body?.tasks ?? []).map((t) => t.id);
    const aIds = (al.data?.tasks ?? []).map((t) => t.id);
    rec("TP-06", "A guest and a limited member list only their own task, with no hidden title", JSON.stringify(gIds) === JSON.stringify([idOf(105)]) && JSON.stringify(aIds) === JSON.stringify([idOf(107)]) && M.hits([gl.body, al.data], titleNames(hidden([105, 107]))).length === 0, `guest=${gIds.length} limited agent=${aIds.length} hidden-title hits=${M.hits([gl.body, al.data], titleNames(hidden([105, 107]))).length}`);
  });

  // ---------------- TP-08: an unknown estimate and a canceled predecessor ----------------
  let t9;
  await step("TP-08", "Unknown estimate, canceled predecessor", async () => {
    let rev = (await getPlan(owner, billing)).body.plan_revision;
    const clear = await setPlan(owner, billing, idOf(108), { plan_revision: rev, predecessors: [idOf(106)] });
    planChanges += 1;
    const p1 = (await getPlan(owner, billing)).body;
    const kept = p1.tasks.filter((t) => t.duration_days !== null).length;
    rev = p1.plan_revision;
    const restore = await setPlan(owner, billing, idOf(108), { plan_revision: rev, duration_days: 1, predecessors: [idOf(106)] });
    planChanges += 1;
    rec("TP-08", "An erased estimate withholds the forecast as missing_estimates; the other estimates and the task stay", clear.ok && p1.forecast.available === false && JSON.stringify(p1.forecast.reasons) === JSON.stringify(["missing_estimates"]) && kept === 7 && p1.tasks.some((t) => t.id === idOf(108) && t.duration_days === null) && !JSON.stringify(p1.forecast).includes(idOf(108)) && restore.ok, `clear=${clear.status} reasons=${JSON.stringify(p1.forecast.reasons)} estimates kept=${kept} names no task=${!JSON.stringify(p1.forecast).includes(idOf(108))} restore=${restore.status}`);
    const made = await owner.dash("POST", `${W(billing)}/tasks`, { deliverable_types: ["note"], title: M.make("t9"), instructions: M.make("i9") });
    t9 = made.body;
    ids.t9 = { id: t9?.id, key: t9?.key };
    rev = (await getPlan(owner, billing)).body.plan_revision;
    const link = await setPlan(owner, billing, idOf(108), { plan_revision: rev, duration_days: 1, predecessors: [idOf(106), t9.id] });
    planChanges += 1;
    const cancel = await owner.dash("POST", `${W(billing)}/tasks/${t9.id}/cancel`, { version: t9.version, reason: M.make("cr") });
    const p2 = (await getPlan(owner, billing)).body;
    rec("TP-08", "A canceled predecessor withholds the forecast as canceled_predecessor, not as done", link.ok && cancel.ok && p2.forecast.available === false && p2.forecast.reasons.includes("canceled_predecessor") && p2.edges.some((e) => e.predecessor === t9.id), `link=${link.status} cancel=${cancel.status} reasons=${JSON.stringify(p2.forecast.reasons)} edge kept=${p2.edges.some((e) => e.predecessor === t9.id)}`);
    const unlink = await setPlan(owner, billing, idOf(108), { plan_revision: p2.plan_revision, duration_days: 1, predecessors: [idOf(106)] });
    planChanges += 1;
    const p3 = (await getPlan(owner, billing)).body;
    rec("TP-08", "Removing the canceled link by a planner brings the forecast back", unlink.ok && forecastMismatches(p3.forecast, idOf).length === 0, `unlink=${unlink.status} mismatches=${forecastMismatches(p3.forecast, idOf).join(",") || "none"}`);
    rec("TP-08", "A loop never reaches the forecast", null, "a loop is refused at write (dependency_cycle, TP-09), so the forecast's `cycle` reason can't be produced through the API; covered by crates/core/src/baseline.rs tests");
    rec("TP-08", "Unknown waits and stale remaining work", null, "the live remaining-work forecast isn't built (decision 68's later step); the baseline's assumptions say estimates include acceptance and review");
  });

  // ---------------- TP-09: the record ----------------
  await step("TP-09", "Plan changes are recorded, IDs only", async () => {
    const events = [];
    let after = null;
    for (let i = 0; i < 40; i++) {
      const r = await owner.dash("GET", `${W(billing)}/events${after ? `?after=${after}` : ""}`);
      const items = r.body?.events ?? [];
      events.push(...items);
      after = items.at(-1)?.seq ?? null;
      if (!r.ok || !after || items.length === 0) break;
    }
    const changed = events.filter((e) => e.type === "task.plan_changed");
    const starts = events.filter((e) => e.type === "workspace.plan_start_changed");
    rec("TP-09", "One task.plan_changed per change made (none for refusals or the replay), with no title in any", changed.length === planChanges && M.hits(changed).length === 0 && starts.length > 0, `task.plan_changed=${changed.length} changes made=${planChanges} start changes=${starts.length} text-hits=${M.hits(changed).length}`);
    const activity = async (who) => {
      const out = [];
      let next = null;
      for (let i = 0; i < 40; i++) {
        const r = await who.dash("GET", `${W(billing)}/activity${next ? `?after=${next}` : ""}`);
        out.push(...(r.body?.events ?? []));
        next = r.body?.next_after ?? null;
        if (!r.ok || !next) break;
      }
      return out;
    };
    const mev = await activity(member);
    const gev = await activity(guest);
    const count = (items) => items.filter((e) => e.type === "task.plan_changed").length;
    rec("TP-09", "task.plan_changed shows to someone who sees the whole room, never to a guest", count(mev) > 0 && count(gev) === 0, `member=${count(mev)} guest=${count(gev)}`);
  });

  // ---------------- Overflow: nothing active, then more than a page ----------------
  let overflowCounts;
  await step("TP-06", "More than one page", async () => {
    const c = await owner.dash("POST", `${W(overflow)}/tasks/${ids.overflowTask}/cancel`, { version: 1, reason: M.make("oc") });
    if (!c.ok) {
      const t = await taskOf(owner, overflow, ids.overflowTask);
      const c2 = await owner.dash("POST", `${W(overflow)}/tasks/${ids.overflowTask}/cancel`, { version: t.version, reason: M.make("oc") });
      if (!c2.ok) throw new Error(`cancel ${c2.status} ${c2.code}`);
    }
    ids.zeroActive = "Overflow had one canceled task and nothing else when TP-05's zero-active web check ran";
  });
  // TP-05's zero-active web check runs before the overflow tasks are made, below in the web part.
  const fillOverflow = async () => {
    for (let i = 0; i < 51; i++) {
      const r = await owner.dash("POST", `${W(overflow)}/tasks`, { deliverable_types: ["note"], title: `${M.make("ovf")}`, instructions: M.make("ovfi") });
      if (!r.ok) throw new Error(`overflow task ${i}: ${r.status} ${r.code}`);
    }
    const mine = await member.dash("POST", `${W(overflow)}/tasks`, { deliverable_types: ["note"], title: M.make("mt"), instructions: M.make("mi") });
    const rev = (await getPlan(member, overflow)).body?.plan_revision;
    const own = await setPlan(member, overflow, mine.body?.id, { plan_revision: rev, duration_days: 1, predecessors: [] });
    const others = await setPlan(member, overflow, ids.overflowTask, { plan_revision: own.body?.plan_revision ?? rev, duration_days: 1, predecessors: [] });
    rec("TP-09", "A member plans a task it requested, and not the owner's", mine.ok && own.ok && others.status === 403 && others.code === "not_allowed", `create=${mine.status} own plan=${own.status} ${own.code ?? ""} owner's=${others.status} ${others.code}`);
    const page1 = await listTasks(owner, overflow, "order=newest&archived=exclude");
    const plan = await getPlan(owner, overflow);
    overflowCounts = { active: plan.body.tasks.filter((t) => t.status !== "canceled").length, completed: 0 };
    rec("TP-06", "Past 50 tasks the list is a page (next_cursor), and the plan read still counts the whole room", page1.ok && page1.body.tasks.length === 50 && typeof page1.body.next_cursor === "string" && plan.body.complete === true && overflowCounts.active === 52, `page=${page1.body?.tasks?.length} next_cursor=${typeof page1.body?.next_cursor === "string"} plan complete=${plan.body?.complete} active=${overflowCounts.active}`);
  };

  // ---------------- Web ----------------
  try {
    ({ chromium } = await import("playwright"));
    ({ childEnv } = await import("./child-env.mjs"));
  } catch (e) {
    log("playwright unavailable", String(e?.name ?? "error"));
  }
  const browse = async (who, fn, { viewport = { width: 1440, height: 900 }, reducedMotion } = {}) => {
    const browser = await chromium.launch({ env: childEnv() });
    try {
      const context = await browser.newContext({ viewport, ...(reducedMotion ? { reducedMotion } : {}) });
      if (who) {
        const appHost = new URL(STAGING_APP).hostname;
        const cookies = who.cookie.split("; ").map((pair) => {
          const i = pair.indexOf("=");
          return { name: pair.slice(0, i), value: pair.slice(i + 1), domain: appHost, path: "/", secure: true, httpOnly: true, sameSite: "Lax" };
        });
        await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: appHost, path: "/", secure: true, sameSite: "Lax" }]);
      }
      return await fn(await context.newPage(), context);
    } finally {
      await browser.close();
    }
  };
  const tasksUrl = (room, q = "") => `${STAGING_APP}/w/${room}/tasks${q ? `?${q}` : ""}`;
  const bodyText = (page) => page.locator("body").innerText();
  /** Waits for the progress line, which every view shows once the room's tasks are read. */
  const settle = async (page) => {
    await page.getByText(/completed|No tasks in scope/).first().waitFor({ timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(1500);
  };
  const open = async (page, url) => {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await settle(page);
    return resp?.status();
  };
  const dialogs = (page) => page.locator('[role="dialog"]').count();
  const dialogText = async (page) => ((await dialogs(page)) > 0 ? await page.locator('[role="dialog"]').first().innerText() : "");
  const waitDialog = async (page, text) => {
    await page.locator('[role="dialog"]').first().waitFor({ timeout: 20_000 }).catch(() => {});
    if (text) await page.locator('[role="dialog"]').getByText(text).first().waitFor({ timeout: 20_000 }).catch(() => {});
    await page.waitForTimeout(800);
  };
  const params = (page) => Object.fromEntries(new URL(page.url()).searchParams);
  const launcher = (page, id) => page.locator(`[data-sheet-launcher="task:${id}"]`).first();
  /** A view button pressed in the page itself: the Sheet is modal, so a pointer can't reach the header while it's open. */
  const pressView = (page, label) => page.evaluate((name) => document.querySelector(`[data-slot="view-switch"] button[aria-label="${name}"]`)?.click(), label);
  const progressLine = async (page) => (await bodyText(page)).match(/(\d+ of \d+ completed · \d+%|No tasks in scope · 0 of 0 completed|Loaded tasks only · partial[^\n]*)/)?.[0] ?? "none";

  if (!chromium) {
    for (const id of ["TP-01", "TP-02", "TP-11"]) rec(id, "Web checks", false, "Playwright isn't available, and these checks count only in a browser");
    await fillOverflow();
  } else {
    // ---- TP-05: nothing active (Overflow holds one canceled task) ----
    await step("TP-05", "Web: nothing active", async () => {
      await browse(owner, async (page) => {
        await open(page, tasksUrl(overflow, "canceled=show"));
        const line = await progressLine(page);
        const bars = await page.locator('[role="progressbar"]').count();
        rec("TP-05", "Web: with only a canceled task, 'No tasks in scope', 0 of 0 and no percentage or bar", line === progressText(0, 0) && bars === 0, `line=${JSON.stringify(line)} progressbars=${bars}`);
      });
    });
    await fillOverflow();
    // ---- TP-06: Overflow, more than one page ----
    await step("TP-06", "Web: more than one page", async () => {
      await browse(owner, async (page) => {
        await open(page, tasksUrl(overflow, "view=list"));
        const text = await bodyText(page);
        const line = await progressLine(page);
        rec("TP-06", "Web: a room past one page says it loaded 50 so far, and its progress is the whole room's from the plan read", line === progressText(0, overflowCounts.active) && text.includes("50 tasks loaded so far. There are more in this workroom."), `line=${JSON.stringify(line)} loaded-so-far=${text.includes("50 tasks loaded so far")}`);
      });
    });
    rec("TP-06", "A read failure keeps the last data, labeled stale", null, "staging can't be made to fail one read on demand; covered by apps/web tasks-read.test.tsx and task-load-more.test.tsx");

    // ---- TP-12 (first half), TP-04, TP-05, TP-07: the owner's Board, List and Timeline ----
    await step("TP-12", "Approve the exact submission and refresh every view", async () => {
      await browse(owner, async (page) => {
        await open(page, tasksUrl(billing, "view=board"));
        const before = await progressLine(page);
        const k = key();
        const v1 = await owner.dash("POST", `${W(billing)}/tasks/${idOf(103)}/verify`, { submission_no: 1 }, { idempotencyKey: k, retry: false });
        const v2 = await owner.dash("POST", `${W(billing)}/tasks/${idOf(103)}/verify`, { submission_no: 1 }, { idempotencyKey: k, retry: false });
        rec("TP-12", "Approving BIL-103's exact submission, then the same request again (an uncertain save), completes it once", v1.ok && v2.ok && v1.body?.status === "completed" && v1.body?.approved_submission_no === 1 && v2.body?.version === v1.body?.version, `first=${v1.status} ${v1.body?.status} approved=${v1.body?.approved_submission_no} replay=${v2.status} same version=${v2.body?.version === v1.body?.version}`);
        const lines = {};
        for (const view of ["board", "list", "gantt"]) {
          await open(page, tasksUrl(billing, view === "list" ? "" : `view=${view}`));
          lines[view] = await progressLine(page);
        }
        const want = progressText(3, 8);
        rec("TP-12", "Every view reads the approval from the server: 2 of 8 before, 3 of 8 (38%) after, in Board, List and Timeline", before === progressText(2, 8) && Object.values(lines).every((l) => l === want), `before=${JSON.stringify(before)} after=${JSON.stringify(lines)}`);
        const plan = (await getPlan(owner, billing)).body;
        rec("TP-12", "Approvals moved no forecast date and no plan revision: the baseline isn't a commitment that work changes", forecastMismatches(plan.forecast, idOf).length === 0 && plan.forecast.plan_revision === plan.plan_revision && forecastBefore?.finish_date === plan.forecast.finish_date, `finish=${plan.forecast?.finish_date} mismatches=${forecastMismatches(plan.forecast, idOf).join(",") || "none"}`);
        // TP-04: the Board's stages and states.
        await open(page, tasksUrl(billing, "view=board"));
        const board = await bodyText(page);
        const drag = await page.locator('[draggable="true"]').count();
        const blockedLines = (board.match(/Blocked: waiting on/g) ?? []).length;
        rec("TP-04", "Web: the Board's four stages in order, Canceled hidden, blocked as a note on a card, nothing draggable", inOrder(board, STAGE_LABELS) && !/\bCanceled\n/.test(board.split("Done")[0]) && blockedLines >= 1 && drag === 0 && board.includes("Canceled tasks hidden (1)"), `stages in order=${inOrder(board, STAGE_LABELS)} blocked notes=${blockedLines} draggable=${drag} canceled hidden note=${board.includes("Canceled tasks hidden (1)")}`);
        await open(page, tasksUrl(billing, "view=board&canceled=show"));
        const withCanceled = await bodyText(page);
        rec("TP-05", "Web: 3 approved of 8 active is 38%, and showing the canceled task doesn't change it", (await progressLine(page)) === progressText(3, 8) && inOrder(withCanceled, [...STAGE_LABELS, "Canceled"]), `line=${JSON.stringify(await progressLine(page))} canceled column=${inOrder(withCanceled, [...STAGE_LABELS, "Canceled"])}`);
        // TP-07 on the Timeline.
        await open(page, tasksUrl(billing, "view=gantt"));
        await page.getByText("Baseline plan").first().waitFor({ timeout: 30_000 }).catch(() => {});
        await page.getByRole("button", { name: "Plan details" }).click().catch(() => {});
        await page.getByText(/tied paths/).first().click().catch(() => {});
        await page.waitForTimeout(800);
        const gantt = await bodyText(page);
        rec("TP-07", "Web: the Timeline says Baseline plan, finishes Nov 13, 2026, ten working days, two tied paths, New York, no leveling", gantt.includes("Baseline plan") && gantt.includes("Finishes Nov 13, 2026") && /\b10 working days\b/.test(gantt) && !/\b15 working days\b/.test(gantt) && gantt.includes("Critical paths: 2 tied paths") && gantt.includes("America/New_York"), `baseline=${gantt.includes("Baseline plan")} finish=${gantt.includes("Finishes Nov 13, 2026")} ten=${/\b10 working days\b/.test(gantt)} fifteen=${/\b15 working days\b/.test(gantt)} paths=${gantt.includes("Critical paths: 2 tied paths")} timezone=${gantt.includes("America/New_York")}`);
      });
    });
    const statuses = (await listTasks(owner, billing)).body?.tasks ?? [];
    const statusOf = (n) => statuses.find((t) => t.id === idOf(n))?.status;
    rec("TP-04", "The API holds the fixture's states: only reviewer-approved tasks are completed", FIXTURE.every((f) => statusOf(f.n) === f.status) && statuses.find((t) => t.id === t9?.id)?.status === "canceled", FIXTURE.map((f) => `${task[f.n].key}=${statusOf(f.n)}`).join(" "));

    // ---- TP-01: views, filter and selection in the URL ----
    await step("TP-01", "Views, filter and selection survive reload, Back and Forward", async () => {
      await browse(owner, async (page) => {
        const states = [];
        const snap = async (name) => {
          const p = params(page);
          states.push({ name, view: p.view ?? "list", review: p.review ?? null, task: p.task ?? null, dialogs: await dialogs(page), key: (await dialogText(page)).includes(task[104].key), line: await progressLine(page) });
        };
        await open(page, tasksUrl(billing, "view=board&review=mine"));
        await snap("A board+filter");
        await launcher(page, idOf(104)).click();
        await waitDialog(page, task[104].key);
        await snap("B board+task");
        await pressView(page, "Timeline");
        await page.waitForTimeout(2500);
        await snap("C timeline+task");
        await pressView(page, "List");
        await page.waitForTimeout(2500);
        await snap("D list+task");
        await page.reload({ waitUntil: "domcontentloaded" });
        await settle(page);
        await waitDialog(page, task[104].key);
        await snap("D reload");
        const back = [];
        for (const name of ["C back", "B back", "A back"]) {
          await page.goBack({ waitUntil: "domcontentloaded" });
          await settle(page);
          await page.waitForTimeout(1500);
          await snap(name);
          back.push(states.at(-1));
        }
        for (const name of ["B forward", "C forward"]) {
          await page.goForward({ waitUntil: "domcontentloaded" });
          await settle(page);
          await page.waitForTimeout(1500);
          await snap(name);
        }
        const want = { A: ["board", null], B: ["board", idOf(104)], C: ["gantt", idOf(104)], D: ["list", idOf(104)] };
        const right = states.every((s) => {
          const [view, t] = want[s.name[0]];
          return s.view === view && s.review === "mine" && s.task === t && s.dialogs === (t ? 1 : 0) && (!t || s.key);
        });
        const lines = new Set(states.map((s) => s.line));
        rec("TP-01", "Web: Board, Timeline and List keep the filter and the one selected Sheet through reload, Back and Forward", right, states.map((s) => `${s.name}:${s.view}/${s.review}/${s.task ? "task" : "-"}/${s.dialogs}`).join(" "));
        rec("TP-01", "Web: every view shows the same filtered tasks and counts", lines.size === 1 && [...lines][0] === progressText(0, 1), `lines=${JSON.stringify([...lines])}`);
      });
    });

    // ---- TP-02: links, new tab, Escape, repeat selection, filtered away ----
    await step("TP-02", "Opening and closing a task", async () => {
      await browse(owner, async (page, context) => {
        await open(page, tasksUrl(billing, "view=board"));
        const href = await launcher(page, idOf(101)).getAttribute("href");
        const tab = await context.newPage();
        await tab.goto(new URL(href, STAGING_APP).toString(), { waitUntil: "domcontentloaded", timeout: 60_000 });
        await waitDialog(tab, task[101].key);
        const tabOk = new URL(href, STAGING_APP).searchParams.get("task") === idOf(101) && (await dialogs(tab)) === 1 && (await dialogText(tab)).includes(task[101].key);
        await tab.close();
        rec("TP-02", "Web: a card is a real link to ?task=<id>, and opening it in a new tab opens the same task's one Sheet", tabOk, `href has task=${new URL(href, STAGING_APP).searchParams.get("task") === idOf(101)} new tab sheet=${tabOk}`);
        // Keyboard: focus the card's link and press Enter; Escape closes and focus goes back to the card.
        await launcher(page, idOf(101)).focus();
        await page.keyboard.press("Enter");
        await waitDialog(page, task[101].key);
        const opened = (await dialogs(page)) === 1 && params(page).task === idOf(101);
        await page.keyboard.press("Escape");
        await page.waitForTimeout(1500);
        const focusBack = await page.evaluate(() => document.activeElement?.getAttribute("data-sheet-launcher"));
        rec("TP-02", "Web: Enter opens the Sheet, Escape closes it and focus returns to its card", opened && (await dialogs(page)) === 0 && !params(page).task && focusBack === `task:${idOf(101)}`, `opened=${opened} closed=${(await dialogs(page)) === 0} task param gone=${!params(page).task} focus on card=${focusBack === `task:${idOf(101)}`}`);
        // The same card chosen three times: still one Sheet.
        await launcher(page, idOf(101)).click();
        await waitDialog(page, task[101].key);
        await page.evaluate((id) => {
          const a = document.querySelector(`[data-sheet-launcher="task:${id}"]`);
          a?.click();
          a?.click();
        }, idOf(101));
        await page.waitForTimeout(2000);
        rec("TP-02", "Web: choosing the selected task again doesn't make a second Sheet", (await dialogs(page)) === 1 && params(page).task === idOf(101), `dialogs=${await dialogs(page)}`);
        // Filtered away: BIL-1 is completed, so Needs my review leaves it out while its Sheet stays open.
        await page.locator('[data-slot="show-filter"] select').first().selectOption("review", { force: true });
        await page.waitForTimeout(2500);
        const outside = (await dialogText(page)).includes("outside the current filter");
        const stillOpen = (await dialogs(page)) === 1 && params(page).task === idOf(101) && params(page).review === "mine";
        await page.keyboard.press("Escape");
        await page.waitForTimeout(1500);
        const fallback = await page.evaluate(() => ({ id: document.activeElement?.id ?? "", tag: document.activeElement?.tagName ?? "" }));
        rec("TP-02", "Web: a task filtered away keeps its Sheet, says it's outside the filter, and on close focus falls back to the main content", stillOpen && outside && (await launcher(page, idOf(101)).count()) === 0 && fallback.id === "main-content", `open=${stillOpen} says outside=${outside} card gone=${(await launcher(page, idOf(101)).count()) === 0} focus=${fallback.id || fallback.tag}`);
      });
    });

    // ---- TP-03 (web): a slow load of one task while another is chosen ----
    await step("TP-03", "Web: a slow load", async () => {
      await browse(owner, async (page) => {
        await open(page, tasksUrl(billing, "view=list"));
        let delayed = 0;
        await page.route((url) => url.pathname.endsWith(`/tasks/${idOf(101)}`), async (route) => {
          delayed += 1;
          await sleep(6000);
          await route.continue().catch(() => {});
        });
        await launcher(page, idOf(101)).click();
        await page.waitForTimeout(300);
        await page.evaluate((id) => document.querySelector(`[data-sheet-launcher="task:${id}"]`)?.click(), idOf(102));
        await page.waitForTimeout(9000);
        const text = await dialogText(page);
        rec("TP-03", "Web: choosing BIL-2 while BIL-1's read is held back shows only BIL-2, and BIL-1's late answer lands nowhere", (await dialogs(page)) === 1 && params(page).task === idOf(102) && text.includes(M.get("t102")) && !text.includes(M.get("t101")), `reads held=${delayed} dialogs=${await dialogs(page)} url task is BIL-2=${params(page).task === idOf(102)} shows BIL-2=${text.includes(M.get("t102"))} shows BIL-1=${text.includes(M.get("t101"))}`);
      });
    });
    rec("TP-03", "Web: a dirty draft and a pending save", null, "editing in the Sheet and racing a save isn't scripted here; covered by apps/web components/sheet/target-sheet.test.tsx and task-sheet.test.tsx");

    // ---- TP-06 (web): a filter and a guest ----
    await step("TP-06", "Web: scope labels", async () => {
      await browse(owner, async (page) => {
        await open(page, tasksUrl(billing, "review=mine"));
        const text = await bodyText(page);
        rec("TP-06", "Web: a filter is labeled 'Progress for filtered tasks', with the filtered count", text.includes("Progress for filtered tasks") && (await progressLine(page)) === progressText(0, 1), `label=${text.includes("Progress for filtered tasks")} line=${JSON.stringify(await progressLine(page))}`);
      });
      await browse(guest, async (page) => {
        await open(page, tasksUrl(billing, "view=board"));
        const text = await bodyText(page);
        const leaks = M.hits(text, titleNames(hidden([105])));
        rec("TP-06", "Web: a guest's progress is 'for tasks you can see', over its one task, with no hidden title", text.includes("Progress for tasks you can see") && (await progressLine(page)) === progressText(0, 1) && text.includes(M.get("t105")) && leaks.length === 0, `label=${text.includes("Progress for tasks you can see")} line=${JSON.stringify(await progressLine(page))} own task=${text.includes(M.get("t105"))} hidden-title hits=${leaks.length}`);
      });
    });

    // ---- TP-11: a phone, the keyboard, a long title, reduced motion ----
    await step("TP-11", "A phone", async () => {
      await browse(
        owner,
        async (page) => {
          const widths = {};
          for (const view of ["board", "list", "gantt"]) {
            await open(page, tasksUrl(billing, view === "list" ? "" : `view=${view}`));
            if (view === "gantt") await page.getByRole("region", { name: "Task plan table" }).waitFor({ timeout: 30_000 }).catch(() => {});
            widths[view] = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
          }
          const table = await page.getByRole("region", { name: "Task plan table" }).isVisible().catch(() => false);
          const longTitle = (await bodyText(page)).includes(M.get("t108"));
          rec("TP-11", "Web at 375 px with reduced motion: no page-wide sideways scroll in any view, the Timeline's table is there, the long title shows", Object.values(widths).every(noPageOverflow) && table && longTitle, `widths=${JSON.stringify(widths)} plan table=${table} long title=${longTitle}`);
          await open(page, tasksUrl(billing, "view=list"));
          const keys = await page.evaluate(() => [...new Set([...document.querySelectorAll("[data-sheet-launcher]")].map((a) => a.getAttribute("data-sheet-launcher")))]);
          const want = FIXTURE.map((f) => `task:${idOf(f.n)}`);
          rec("TP-11", "Web: every task has a link of its own on the List", want.every((k) => keys.includes(k)), `links=${keys.length} fixture tasks linked=${want.filter((k) => keys.includes(k)).length}/8`);
          // Tab from the top of the page to the first task link: it shows a focus ring, and Enter opens that task.
          await page.locator("#main-content").focus().catch(() => {});
          let found = null;
          for (let i = 0; i < 80 && !found; i++) {
            await page.keyboard.press("Tab");
            found = await page.evaluate(() => (document.activeElement?.hasAttribute("data-sheet-launcher") ? { key: document.activeElement.getAttribute("data-sheet-launcher"), visible: document.activeElement.matches(":focus-visible"), ring: getComputedStyle(document.activeElement).outlineStyle !== "none" || getComputedStyle(document.activeElement).boxShadow !== "none" } : null));
          }
          let openedKey = false;
          if (found) {
            await page.keyboard.press("Enter");
            await waitDialog(page);
            openedKey = (await dialogs(page)) === 1 && params(page).task === found.key.slice("task:".length);
          }
          rec("TP-11", "Web: the keyboard reaches a task link with a visible focus ring, and Enter opens it", !!found && found.visible && found.ring && openedKey, `reached=${!!found} focus-visible=${found?.visible} ring=${found?.ring} opened=${openedKey}`);
        },
        { viewport: { width: 375, height: 812 }, reducedMotion: "reduce" },
      );
    });
    rec("TP-11", "Screen reader", null, "the architect's ruling: TP-11's screen-reader part is not run");
  }

  // ---------------- cycles ----------------
  await step("cycles", "Cycles, switched on in the room's settings", async () => {
    const roomBefore = await owner.dash("GET", W(billing));
    const off = await owner.dash("GET", `${W(billing)}/cycles`);
    const createOff = await owner.dash("POST", `${W(billing)}/cycles`, { name: M.make("c0"), start_date: "2026-11-02", end_date: "2026-11-13" }, { retry: false });
    const listOff = await listTasks(owner, billing, "cycle=none");
    const agentOff = await Ac.call("create_cycle", { idempotency_key: key(), workspace_id: billing, name: M.make("c0a"), start_date: "2026-11-02", end_date: "2026-11-13" });
    rec("cycles", "Off by default: reads say only enabled false, writes and the cycle filter are cycles_off", roomBefore.body?.cycles_enabled === false && JSON.stringify(off.body) === JSON.stringify({ enabled: false }) && createOff.code === "cycles_off" && listOff.code === "cycles_off" && codeOf(agentOff) === "cycles_off", `cycles_enabled=${roomBefore.body?.cycles_enabled} read=${JSON.stringify(off.body)} create=${createOff.status} ${createOff.code} filter=${listOff.status} ${listOff.code} agent=${codeOf(agentOff)}`);
    const pv = await owner.policyVersion(billing);
    const byMember = await member.dash("PUT", `${W(billing)}/planning`, { policy_version: pv, cycles: true }, { retry: false });
    const on = await owner.dash("PUT", `${W(billing)}/planning`, { policy_version: pv, cycles: true }, { retry: false });
    rec("cycles", "The owner switches them on in Settings; a member can't", byMember.status === 403 && byMember.code === "not_allowed" && on.ok && on.body?.cycles === true, `member=${byMember.status} ${byMember.code} owner=${on.status} cycles=${on.body?.cycles}`);
    const c1 = await owner.dash("POST", `${W(billing)}/cycles`, { name: M.make("c1"), goal: M.make("g1"), start_date: "2026-11-02", end_date: "2026-11-13" }, { retry: false });
    const overlap = await owner.dash("POST", `${W(billing)}/cycles`, { name: M.make("c1o"), start_date: "2026-11-10", end_date: "2026-11-20" }, { retry: false });
    const c2 = await Ac.call("create_cycle", { idempotency_key: key(), workspace_id: billing, name: M.make("c2"), start_date: "2027-01-04", end_date: "2027-01-15" });
    const byLimited = await Al.call("create_cycle", { idempotency_key: key(), workspace_id: billing, name: M.make("c3"), start_date: "2027-02-01", end_date: "2027-02-05" });
    ids.cycles = { c1: c1.body?.id, c2: c2.data?.id };
    rec("cycles", "The owner and a Coordinator agent add cycles; overlapping dates are cycle_overlap; a limited member can't", c1.ok && c1.body.version === 1 && overlap.status === 409 && overlap.code === "cycle_overlap" && overlap.body?.error?.details?.cycle_id === c1.body.id && c2.ok && codeOf(byLimited) === "not_allowed", `owner=${c1.status} coordinator=${codeOf(c2)} overlap=${overlap.status} ${overlap.code} names it=${overlap.body?.error?.details?.cycle_id === c1.body?.id} limited=${codeOf(byLimited)}`);
    const revBefore = (await getPlan(owner, billing)).body.plan_revision;
    const put = [];
    for (const n of [104, 105, 106]) put.push(await owner.dash("PUT", `${W(billing)}/tasks/${idOf(n)}/cycle`, { cycle_id: c1.body.id }, { retry: false }));
    const gPut = await guest.dash("PUT", `${W(billing)}/tasks/${idOf(105)}/cycle`, { cycle_id: null }, { retry: false });
    const inC1 = await listTasks(owner, billing, `cycle=${c1.body.id}`);
    const inIds = (inC1.body?.tasks ?? []).map((t) => t.id).sort();
    const list = await owner.dash("GET", `${W(billing)}/cycles`);
    const row = (list.body?.cycles ?? []).find((c) => c.id === c1.body.id);
    rec("cycles", "Tasks go in a cycle; the filter lists exactly them; the cycle is past and unsettled; a guest can't move a task", put.every((p) => p.ok) && JSON.stringify(inIds) === JSON.stringify([104, 105, 106].map(idOf).sort()) && row?.state === "past" && row?.unsettled === true && refusedOutright(gPut.status), `set=${put.map((p) => p.status).join(",")} filtered=${inIds.length} state=${row?.state} unsettled=${row?.unsettled} counts=${JSON.stringify(row?.counts ?? null)} guest=${gPut.status} ${gPut.code}`);
    const before = await Promise.all([104, 105, 106].map((n) => taskOf(owner, billing, idOf(n))));
    const end = await owner.dash("POST", `${W(billing)}/cycles/${c1.body.id}/end`, { version: row?.version ?? 1, unfinished: "move", to_cycle_id: c2.data?.id }, { retry: false });
    const after = await Promise.all([104, 105, 106].map((n) => taskOf(owner, billing, idOf(n))));
    const sameTasks = after.every((t, i) => t.status === before[i].status && t.version === before[i].version && t.assignee === before[i].assignee && t.cycle_id === c2.data?.id);
    rec("cycles", "Ending it moves the unfinished tasks only when asked, and changes nothing else about them", end.ok && end.body?.moved === 3 && sameTasks, `end=${end.status} ${end.code ?? ""} moved=${end.body?.moved} only cycle changed=${sameTasks}`);
    const planAfter = (await getPlan(owner, billing)).body;
    rec("cycles", "Cycles don't touch the plan: same revision, same baseline", planAfter.plan_revision === revBefore && forecastMismatches(planAfter.forecast, idOf).length === 0, `revision ${revBefore}->${planAfter.plan_revision}`);
    if (chromium) {
      await browse(owner, async (page) => {
        await open(page, tasksUrl(billing, "cycle=all"));
        const text = await bodyText(page);
        const filter = await page.locator('[data-slot="show-filter"]').filter({ hasText: "Cycle" }).count();
        rec("cycles", "Web: with cycles on, the page has a Cycle filter, and All still shows 3 of 8, grouped by cycle on the List", filter === 1 && (await progressLine(page)) === progressText(3, 8) && text.includes(M.get("c2")), `cycle filter=${filter} line=${JSON.stringify(await progressLine(page))} cycle named=${text.includes(M.get("c2"))}`);
      });
    }
    const pv2 = await owner.policyVersion(billing);
    const offAgain = await owner.dash("PUT", `${W(billing)}/planning`, { policy_version: pv2, cycles: false }, { retry: false });
    const hiddenRead = await owner.dash("GET", `${W(billing)}/cycles`);
    const t104off = await taskOf(owner, billing, idOf(104));
    const onAgain = await owner.dash("PUT", `${W(billing)}/planning`, { policy_version: await owner.policyVersion(billing), cycles: true }, { retry: false });
    const t104on = await taskOf(owner, billing, idOf(104));
    rec("cycles", "Off hides cycles and keeps them; on again brings each task's cycle back", offAgain.ok && JSON.stringify(hiddenRead.body) === JSON.stringify({ enabled: false }) && !("cycle_id" in (t104off ?? {})) && onAgain.ok && t104on?.cycle_id === c2.data?.id, `off=${offAgain.status} read=${JSON.stringify(hiddenRead.body)} task shows cycle while off=${"cycle_id" in (t104off ?? {})} on=${onAgain.status} cycle kept=${t104on?.cycle_id === c2.data?.id}`);
  });

  // ---------------- TP-06: access taken away mid-view (last, since it removes the guest) ----------------
  await step("TP-06", "Access revoked mid-view", async () => {
    const run = async (page) => {
      // Cycles are on again by now, and the Cycle filter defaults to Current, which holds nothing here: ask for All.
      if (page) await open(page, tasksUrl(billing, "view=board&cycle=all"));
      const before = page ? (await bodyText(page)).includes(M.get("t105")) : null;
      await owner.revoke(billing, guest.id);
      const plan = await getPlan(guest, billing);
      const list = await listTasks(guest, billing);
      let after = null;
      if (page) {
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.waitForTimeout(5000);
        after = M.hits(await bodyText(page), titleNames(FIXTURE.map((f) => f.n)));
      }
      rec("TP-06", "A guest removed while looking: the next read is refused and the page shows no task title", !plan.ok && refusedOutright(plan.status) && !list.ok && M.hits([plan.body, list.body]).length === 0 && (page ? before === true && after.length === 0 : true), `before=${before} plan=${plan.status} ${plan.code} list=${list.status} ${list.code} page titles after=${after === null ? "no browser" : after.length}`);
    };
    if (chromium) await browse(guest, run);
    else await run(null);
  });
} catch (e) {
  if (e instanceof StopRun) {
    stopped = true;
    log("STOPPED", e.message);
    rec("run", "sign-up", false, e.message);
  } else {
    log("ERROR", String(e?.message ?? e).slice(0, 300));
    rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
  }
} finally {
  let roomFailed = 0;
  ids.cleanupRooms = [];
  for (const room of rooms) {
    try {
      const pv = await owner.policyVersion(room.id);
      const d = await owner.dash("POST", `/v1/workspaces/${room.id}/delete`, { policy_version: pv, confirm_name: room.name });
      const after = await owner.dash("GET", `/v1/workspaces/${room.id}`);
      log("cleanup room delete", room.id, d.status, d.body?.status ?? d.code, "then", after.status, after.code);
      ids.cleanupRooms.push(`${room.id}: ${d.status} ${d.body?.status ?? d.code}; then ${after.status} ${after.code}`);
      if (!d.ok || after.status !== 404) roomFailed += 1;
    } catch (e) {
      roomFailed += 1;
      log("cleanup room error", room.id, String(e?.message ?? e).slice(0, 200));
    }
  }
  const disc = [];
  let disconnectFailed = 0;
  for (const a of agents) {
    try {
      await a.close();
      let r = await owner.dash("POST", `/agents/${a.id}/disconnect`, {}, { org: a.org });
      if (!r.ok) r = await owner.dash("POST", `/agents/${a.id}/disconnect`, {});
      disc.push(`${a.id}:${r.status}`);
      if (!r.ok) disconnectFailed += 1;
    } catch {
      disc.push(`${a.id}:err`);
      disconnectFailed += 1;
    }
  }
  log("cleanup disconnect", disc.join(","), disconnectFailed ? `(${disconnectFailed} failed)` : "");
  ids.cleanupAgents = disc;
  const outs = [];
  let signOutFailed = 0;
  for (const p of people) {
    try {
      const r = await T.http("/api/auth/sign-out", { method: "POST", headers: { cookie: p.cookie, origin: T.base, "content-type": "application/json" }, body: "{}" });
      outs.push(`${p.id ?? p.label}:${r.status}`);
      if (!r.ok) signOutFailed += 1;
    } catch (e) {
      outs.push(`${p.id ?? p.label}:err`);
      signOutFailed += 1;
      log("cleanup sign-out error", p.id ?? p.label, String(e?.name ?? "error"));
    }
  }
  log("cleanup sign-out", outs.join(","), signOutFailed ? `(${signOutFailed} failed)` : "");
  ids.cleanupSignOut = outs.join(",");
  ids.signUps = budget.used;
  const cleanupFailed = roomFailed + disconnectFailed + signOutFailed;
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./results/task-planning.json", import.meta.url), JSON.stringify({ ids, results: tally.results, byCheck: tally.byCheck() }, null, 2));
  const c = tally.counts();
  log(`\nsign-ups used: ${budget.used}`);
  log(`per check: ${JSON.stringify(tally.byCheck())}`);
  log(`${c.pass} passed, ${c.fail} failed, ${c.not_run} not run`);
  if (cleanupFailed > 0) log(`clean-up: ${roomFailed} room, ${disconnectFailed} disconnect, ${signOutFailed} sign-out failed`);
  process.exitCode = tally.exitCode(cleanupFailed, stopped);
}
