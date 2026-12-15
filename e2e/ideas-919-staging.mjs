// Staging check for issue 919's Ideas, phase 1 (slice I7): ID-01 to ID-08 in docs/spec/IDEAS.md section 12, and
// phase 1's erase, withdraw, archive and restore, blocks and recognition (sections 7.1, 8 and 10), without rewards.
// The report is docs/ideas-919-staging-report.md.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="<staging's test sign-up secret>" node ideas-919-staging.mjs
//
// It signs up five test people on staging (owner, admin, member, guest, outsider), connects three MCP agents (member,
// coordinator, guest) as the owner, then a sixth person (an organization admin, a plain member of the room) and their
// agent, so a block on that person can be seen to reach their agent's ideas, and last a seventh (a member person of the
// owner's organization, made Coordinator) and an eighth (a visitor from another organization, invited by email): eight
// test sign-ups in all. It runs the checks and then deletes the room, disconnects the agents and signs the people out.
// Output: IDs, statuses, codes, counts and booleans only. Every idea title, description, reject reason and file name
// is a random marker that is never printed. Web checks use Playwright with child-env.mjs's environment.
//
// Architect's rulings for this run (2026-12-15): ID-06 is checked as amended by issue 952 (IDEAS.md section 3.1): an
// agent is refused everything but `submit_idea`, which works only while the room's "Allow agent ideas" is on. ID-02's
// "new month" half can't run on staging (nothing moves a room's clock), so it's recorded as not run and covered by API
// tests. IDEA_REWARDS and every other gateway switch are left alone: rewards are phase 2.
//
// Who may triage: the owner and human admins, and person Coordinators. Since ruling 114 (as amended) the owner or an admin
// makes a member person of the room's own organization Coordinator through setMemberAccess; the "coordinator" block checks
// that person's triage, and that a person from another organization is refused.
//
// Exit code: 0 when every check that ran passed; 1 when any check failed or errored, or a clean-up step failed (making
// the room private, deleting it, disconnecting an agent or signing a person out); 2 for a bad argument or no secret.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { agentAnswerOk, codeOf, erasedOk, isIdeaEvent, Markers, oneWins, onlySubmitTool, ideaTools, parseArgs, personPresetOk, recognitionOk, refusedOutright, STAGING, STAGING_APP, takeSecret, Tally, textFields, USAGE } from "./ideas-919-staging-lib.mjs";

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
const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12);
const hex = (n) => randomBytes(n).toString("hex");
const M = new Markers(() => hex(6));
const ids = {};
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tally = new Tally(log);
const rec = tally.rec.bind(tally);
const step = tally.step.bind(tally);
const people = [];
/** Markers the run writes as a task's own title or instructions (a triager's words), not as an idea's text. */
const TASK_TEXT = ["ta", "ti", "ex", "exi", "race1", "racei1", "race2", "racei2", "agt", "agi", "agtt", "agti", "kt", "ki", "kct", "kci"];
const agents = [];

async function newPerson(label) {
  const cookie = await Person.testSessionCookie(T, label, taken.secret);
  const p = await Person.fromCookie(T, label, cookie);
  people.push(p);
  return p;
}

let owner, admin, member, guest, outsider, room, roomName, team;
let published = false;
try {
  owner = await newPerson("qa919-owner");
  await owner.useNewOrg(`qa919 ${stamp}`);
  team = owner.org;
  admin = await newPerson("qa919-admin");
  member = await newPerson("qa919-member");
  guest = await newPerson("qa919-guest");
  outsider = await newPerson("qa919-outsider");
  // The admin, member and guest join the owner's organization, so the room can hold them as people.
  for (const p of [admin, member, guest]) {
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await p.must("POST", "/org-invitations/accept", { token });
    p.actingOrg = team;
  }
  Object.assign(ids, { owner: owner.id, admin: admin.id, member: member.id, guest: guest.id, outsider: outsider.id, org: team });
  roomName = `qa919 ${stamp}`;
  room = await owner.createRoom(roomName);
  ids.room = room;
  log("room", room);
  const W = `/v1/workspaces/${room}`;
  const addPerson = async (p, role) => owner.must("POST", `${W}/members`, { principal_id: p.id, kind: "person", org_id: team, role, policy_version: await owner.policyVersion(room) });
  await addPerson(admin, "admin");
  await addPerson(member, "member");
  await addPerson(guest, "guest");

  const connect = async (label) => {
    const a = await McpAgent.connect(T, owner, label, { org: team });
    agents.push(a);
    return a;
  };
  const Am = await connect("qa919 member agent");
  const Ac = await connect("qa919 coordinator agent");
  const Ag = await connect("qa919 guest agent");
  Object.assign(ids, { Am: Am.id, Ac: Ac.id, Ag: Ag.id });
  await owner.addAgent(room, Am, "member");
  await owner.addAgent(room, Ac, "member");
  await owner.addAgent(room, Ag, "guest");
  const coord = await owner.dash("PUT", `${W}/members/${Ac.id}/access`, { preset: "coordinator", policy_version: await owner.policyVersion(room) });
  rec("setup", "Coordinator preset on Ac", coord.ok && coord.body?.access?.tasks === "coordinate", `${coord.status} ${coord.code ?? ""} tasks=${coord.body?.access?.tasks}`);
  log("agents", JSON.stringify({ Am: Am.id, Ac: Ac.id, Ag: Ag.id }));

  // ---- helpers ----
  const settingsOf = (who) => who.dash("GET", `${W}/ideas/settings`);
  const setSettings = async (body) => owner.dash("PUT", `${W}/ideas/settings`, { policy_version: await owner.policyVersion(room), ...body });
  const submit = (who, title, description) => who.dash("POST", `${W}/ideas`, { title, description }, { retry: false });
  const read = (who, idea) => who.dash("GET", `${W}/ideas/${idea}`);
  const act = (who, idea, verb, body) => who.dash("POST", `${W}/ideas/${idea}/${verb}`, body, { retry: false });
  const list = (who, view) => who.dash("GET", `${W}/ideas${view ? `?view=${view}` : ""}`);
  const agentSubmit = (a, title, description) => a.call("submit_idea", { idempotency_key: key(), workspace_id: room, title, description });
  /** Each idea's submit key, by marker name, so a replay after an erase can be checked. */
  const submitKeys = {};
  const newIdea = async (who, name) => {
    submitKeys[name] = key();
    const s = await who.dash("POST", `${W}/ideas`, { title: M.make(`${name}t`), description: `What I tried: ${M.make(`${name}d`)}` }, { retry: false, idempotencyKey: submitKeys[name] });
    if (!s.ok) throw new Error(`submit ${name}: ${s.status} ${s.code}`);
    return s.body;
  };
  const taskOf = async (who, t) => (await who.dash("GET", `${W}/tasks/${t}`)).body?.task;
  const sha256 = (b) => createHash("sha256").update(b).digest("hex");

  // ---------------- switch on ----------------
  const before = await settingsOf(guest);
  const off = await submit(guest, M.make("off0t"), M.make("off0d"));
  const adminOn = await admin.dash("PUT", `${W}/ideas/settings`, { policy_version: await owner.policyVersion(room), enabled: true });
  const on = await setSettings({ enabled: true, monthly_limit: 3 });
  rec("setup", "Ideas off by default; the owner alone turns it on", before.ok && before.body.enabled === false && off.code === "ideas_off" && adminOn.code === "not_allowed" && on.ok && on.body?.enabled === true, `default enabled=${before.body?.enabled} submit while off=${off.status} ${off.code} admin switch=${adminOn.status} ${adminOn.code} owner switch=${on.status} enabled=${on.body?.enabled} limit=${on.body?.monthly_limit}`);

  // ---------------- ID-01: submit with and without attachments, and blanks ----------------
  let ideaA, ideaB, fileA;
  await step("ID-01", "Submit with and without attachments", async () => {
    ideaA = await newIdea(guest, "a");
    ideaB = await newIdea(guest, "b");
    Object.assign(ids, { ideaA: ideaA.id, ideaB: ideaB.id });
    rec("ID-01", "Submit without attachments", ideaA.status === "new" && /^IDEA-\d{4,}$/.test(ideaA.key) && ideaA.submitter_id === guest.id && ideaB.status === "new", `A=${ideaA.key} ${ideaA.status} submitter=${ideaA.submitter_id === guest.id ? "guest" : "?"} B=${ideaB.key} ${ideaB.status}`);
    // A file on idea A: an ordinary upload with idea_id, sent by its sender, scanned before anyone can download it.
    const bytes = Buffer.from(`Screenshot stand-in for an idea ${hex(16)}\n`);
    const name = `${M.make("file")}.txt`;
    const created = await guest.dash("POST", `${W}/uploads`, { name, size: bytes.length, sha256: sha256(bytes), idea_id: ideaA.id });
    if (!created.ok) throw new Error(`createUpload ${created.status} ${created.code}`);
    fileA = created.body.id;
    ids.fileA = fileA;
    const put = await T.http(created.body.upload_path, { method: "PUT", headers: { authorization: `Bearer ${created.body.token}` }, body: bytes, signal: AbortSignal.timeout(120_000) });
    let state = "scanning";
    const deadline = Date.now() + 180_000;
    while (Date.now() < deadline) {
      const f = await guest.dash("GET", `${W}/files/${fileA}`);
      state = f.body?.state ?? `http_${f.status}`;
      if (state !== "scanning" && state !== "uploading" && state !== "pending") break;
      await sleep(3000);
    }
    const withFile = await read(guest, ideaA.id);
    const atts = withFile.body?.attachments ?? [];
    const agentUp = await Am.call("create_upload", { idempotency_key: key(), workspace_id: room, name: "x.txt", size: 3, sha256: "a".repeat(64), idea_id: ideaA.id });
    const memberUp = await member.dash("POST", `${W}/uploads`, { name: "x.txt", size: 3, sha256: "a".repeat(64), idea_id: ideaA.id });
    const triagerUp = await owner.dash("POST", `${W}/uploads`, { name: "x.txt", size: 3, sha256: "a".repeat(64), idea_id: ideaA.id });
    rec("ID-01", "Submit with an attachment: scanned, listed on the idea, only its sender may add one", put.status === 200 && state === "ready" && atts.length === 1 && atts[0]?.id === fileA && !memberUp.ok && !triagerUp.ok && !agentUp.ok, `PUT=${put.status} state=${state} attachments=${atts.length} member=${memberUp.status} ${memberUp.code} owner(triager)=${triagerUp.status} ${triagerUp.code} agent=${codeOf(agentUp)}`);
    const blanks = await Promise.all([
      submit(guest, "   ", M.make("bl1d")),
      submit(guest, M.make("bl2t"), "   "),
      submit(guest, "", M.make("bl3d")),
      submit(guest, `Two\nlines ${M.make("bl4t")}`, M.make("bl4d")),
    ]);
    const after = await settingsOf(guest);
    rec("ID-01", "Blank title or description is invalid_argument and isn't counted", blanks.every((b) => b.code === "invalid_argument") && after.body?.sent_this_month === 2, `blank title=${blanks[0].code} blank description=${blanks[1].code} empty title=${blanks[2].code} two-line title=${blanks[3].code} sent_this_month=${after.body?.sent_this_month}`);
  });

  // ---------------- ID-02: the fourth idea in a month ----------------
  let ideaC;
  await step("ID-02", "Fourth idea with the limit at 3", async () => {
    ideaC = await newIdea(guest, "c");
    ids.ideaC = ideaC.id;
    const left = await settingsOf(guest);
    const fourth = await submit(guest, M.make("c4t"), M.make("c4d"));
    const resets = fourth.body?.error?.details?.resets_at;
    const now = new Date();
    const want = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
    rec("ID-02", "Fourth idea is idea_limit with the next month's start", left.body?.remaining === 0 && fourth.status === 429 && fourth.code === "idea_limit" && resets === want, `remaining after three=${left.body?.remaining} fourth=${fourth.status} ${fourth.code} resets_at is next 1st UTC=${resets === want}`);
    const own = await member.dash("POST", `${W}/ideas`, { title: M.make("m0t"), description: M.make("m0d") }, { retry: false });
    rec("ID-02", "Another person's month is their own", own.ok, `member submit=${own.status} ${own.code ?? ""}`);
    ids.ideaM0 = own.body?.id;
    rec("ID-02", "New month: allowed again", null, "staging's clock can't move to a new month; covered by apps/api/test/ideas.spec.ts (\"counts a person's month ... and resets with the calendar month\") and crates/core/tests/ideas.rs (months_are_calendar_months_in_utc)");
    // A higher limit applies from the next idea (section 2), so the run can go on with the same guest.
    const raised = await setSettings({ monthly_limit: 6 });
    const after = await settingsOf(guest);
    rec("ID-02", "Raising the limit applies from the next idea", raised.ok && after.body?.remaining === 3 && after.body?.monthly_limit === 6, `raise=${raised.status} remaining=${after.body?.remaining} limit=${after.body?.monthly_limit}`);
  });

  // ---------------- ID-03: accept into a new task, into an existing task, reject, duplicate ----------------
  let taskA, existing;
  await step("ID-03", "Accept into a new task", async () => {
    const tBefore = (await owner.dash("GET", `${W}/tasks`)).body?.tasks?.length ?? 0;
    const acc = await act(admin, ideaA.id, "accept", { version: ideaA.version, title: M.make("ta"), instructions: M.make("ti"), deliverable_types: ["note"], attachments: [fileA] });
    taskA = acc.body?.task?.id;
    ids.taskA = taskA;
    const t = taskA ? await taskOf(owner, taskA) : null;
    const tAfter = (await owner.dash("GET", `${W}/tasks`)).body?.tasks?.length ?? 0;
    const files = taskA ? await owner.dash("GET", `${W}/files/${fileA}`) : null;
    rec("ID-03", "Accept into a new task: one task, unassigned, requested by the triager, linked both ways", acc.ok && acc.body.status === "accepted" && t && t.assignee === null && t.requester === admin.id && JSON.stringify(t.from_ideas) === JSON.stringify([ideaA.id]) && tAfter === tBefore + 1, `accept=${acc.status} ${acc.body?.status ?? acc.code} tasks ${tBefore}->${tAfter} assignee=${t?.assignee} requester=${t?.requester === admin.id ? "admin" : t?.requester} from_ideas=${JSON.stringify(t?.from_ideas)}`);
    rec("ID-03", "The ticked file is linked to the task", files?.ok && (files.body?.linked_tasks ?? []).includes(taskA), `file=${files?.status} linked_tasks has task=${(files?.body?.linked_tasks ?? []).includes(taskA)}`);
    const own = await read(guest, ideaA.id);
    rec("ID-03", "Accepted: the sender sees accepted, no reward on the idea", own.ok && own.body.status === "accepted" && own.body.reward === undefined, `sender read=${own.status} ${own.body?.status} reward=${own.body?.reward === undefined ? "absent" : "present"}`);
    const again = await act(owner, ideaA.id, "reject", { version: acc.body?.version });
    rec("ID-03", "Accepted is final", again.code === "already_triaged", `reject after accept=${again.status} ${again.code}`);
  });
  await step("ID-03", "Accept into an existing task", async () => {
    const made = await owner.dash("POST", `${W}/tasks`, { title: M.make("ex"), instructions: M.make("exi"), deliverable_types: ["note"] });
    existing = made.body?.id;
    ids.existing = existing;
    const tBefore = (await owner.dash("GET", `${W}/tasks`)).body?.tasks?.length ?? 0;
    const acc = await act(owner, ideaB.id, "accept", { version: ideaB.version, task_id: existing });
    const t = await taskOf(owner, existing);
    const tAfter = (await owner.dash("GET", `${W}/tasks`)).body?.tasks?.length ?? 0;
    rec("ID-03", "Accept into an existing task: no new task, one link", made.ok && acc.ok && acc.body.task?.id === existing && JSON.stringify(t?.from_ideas) === JSON.stringify([ideaB.id]) && tAfter === tBefore, `create=${made.status} accept=${acc.status} ${acc.code ?? acc.body?.status} task is existing=${acc.body?.task?.id === existing} tasks ${tBefore}->${tAfter} from_ideas=${JSON.stringify(t?.from_ideas)}`);
  });
  await step("ID-03", "Reject with a reason, duplicate", async () => {
    const reason = M.make("rr");
    const rj = await act(admin, ideaC.id, "reject", { version: ideaC.version, reason: `Not this season ${reason}` });
    const seen = await read(guest, ideaC.id);
    rec("ID-03", "Reject: the reason is shown to the sender, no reward", rj.ok && rj.body.status === "rejected" && seen.ok && seen.body.status === "rejected" && (seen.body.reject_reason ?? "").includes(reason) && seen.body.reward === undefined, `reject=${rj.status} ${rj.body?.status} sender sees reason=${(seen.body?.reject_reason ?? "").includes(reason)} reward=${seen.body?.reward === undefined ? "absent" : "present"}`);
    const re = await act(owner, ideaC.id, "reopen", { version: rj.body?.version });
    const rj2 = await act(owner, ideaC.id, "reject", { version: re.body?.version });
    rec("ID-03", "A rejected idea reopens to new and can be rejected again", re.ok && re.body.status === "new" && re.body.reject_reason === null && rj2.ok, `reopen=${re.status} ${re.body?.status} reason cleared=${re.body?.reject_reason === null} reject again=${rj2.status}`);
    const m0 = await read(owner, ids.ideaM0);
    const dup = await act(admin, ids.ideaM0, "duplicate", { version: m0.body?.version, of_idea: ideaA.id });
    const seenM = await read(member, ids.ideaM0);
    rec("ID-03", "Duplicate: names the target for the triager, hides it from a sender who can't read it, no reward", dup.ok && dup.body.status === "duplicate" && dup.body.duplicate_of?.id === ideaA.id && seenM.ok && seenM.body.duplicate_of?.kind === "idea" && seenM.body.duplicate_of?.id === null && seenM.body.reward === undefined && M.hits(seenM.body, ["at", "ad"]).length === 0, `duplicate=${dup.status} ${dup.body?.status} triager sees target=${dup.body?.duplicate_of?.id === ideaA.id} sender sees kind=${seenM.body?.duplicate_of?.kind} id=${seenM.body?.duplicate_of?.id} target text to sender=${M.hits(seenM.body, ["at", "ad"]).length} reward=${seenM.body?.reward === undefined ? "absent" : "present"}`);
    const self = await newIdea(admin, "s");
    const selfRj = await act(admin, self.id, "reject", { version: self.version });
    const ownerRj = await act(owner, self.id, "reject", { version: self.version });
    rec("ID-03", "A triager never triages their own idea", selfRj.code === "self_triage" && ownerRj.ok, `admin on own=${selfRj.status} ${selfRj.code} owner on admin's=${ownerRj.status}`);
    const nonTriager = await act(member, ideaB.id, "reject", { version: 1 });
    rec("ID-03", "A person who doesn't triage is refused", nonTriager.code === "not_allowed", `member reject=${nonTriager.status} ${nonTriager.code}`);
  });

  // ---------------- ID-04: two triagers accept the same idea at once ----------------
  await step("ID-04", "Two triagers accept at once", async () => {
    const idea = await newIdea(member, "r");
    ids.ideaRace = idea.id;
    const tBefore = (await owner.dash("GET", `${W}/tasks`)).body?.tasks?.length ?? 0;
    const body = (n) => ({ version: idea.version, title: M.make(`race${n}`), instructions: M.make(`racei${n}`), deliverable_types: ["note"] });
    const [a, b] = await Promise.all([act(owner, idea.id, "accept", body(1)), act(admin, idea.id, "accept", body(2))]);
    const tAfter = (await owner.dash("GET", `${W}/tasks`)).body?.tasks?.length ?? 0;
    const after = await read(owner, idea.id);
    rec("ID-04", "One succeeds, the other version_conflict; one task", oneWins(a, b) && tAfter === tBefore + 1 && after.body?.status === "accepted" && after.body?.history?.length === 1, `owner=${a.status} ${a.code ?? a.body?.status} admin=${b.status} ${b.code ?? b.body?.status} tasks ${tBefore}->${tAfter} history moves=${after.body?.history?.length}`);
  });

  // ---------------- ID-06 (first part): agents, before and while Allow agent ideas is on ----------------
  // Checked as amended by issue 952 (IDEAS.md section 3.1): only submit_idea, only for member agents, only while on.
  const inboxBefore = (await list(owner, "inbox")).body?.ideas?.length ?? -1;
  await step("ID-06", "Agents' tools and person routes", async () => {
    const toolsBy = {};
    for (const a of [Am, Ac, Ag]) toolsBy[a.id] = await a.tools();
    rec("ID-06", "Every agent is offered submit_idea and no other Ideas tool", [Am, Ac, Ag].every((a) => onlySubmitTool(toolsBy[a.id])), `idea tools: member=${ideaTools(toolsBy[Am.id]).join(",")} coordinator=${ideaTools(toolsBy[Ac.id]).join(",")} guest=${ideaTools(toolsBy[Ag.id]).join(",")}`);
    // Names the person routes would have as tools: none exists, so each call is refused before reaching the room.
    const guesses = ["list_ideas", "get_idea", "accept_idea", "reject_idea", "set_idea_settings", "get_idea_settings", "erase_idea", "block_idea_sender"];
    const answers = [];
    for (const a of [Am, Ac]) for (const tool of guesses) answers.push(await a.call(tool, { workspace_id: room, idea_id: ideaB.id }));
    rec("ID-06", "Calls to Ideas tools that don't exist are refused", answers.every((x) => !x.ok) && M.hits(answers).length === 0, `refused ${answers.filter((x) => !x.ok).length}/${answers.length} text-hits=${M.hits(answers).length}`);
    // An agent's own MCP credential, sent to the person routes: refused before the room is reached.
    const bearer = async (method, path, body) => {
      const r = await T.http(`/api${path}`, { method, retry: false, headers: { authorization: `Bearer ${Am.accessToken()}`, origin: T.base, ...(body ? { "content-type": "application/json", "idempotency-key": key() } : {}) }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, text: await r.text() };
    };
    const calls = [
      await bearer("GET", `${W}/ideas`),
      await bearer("GET", `${W}/ideas?view=inbox`),
      await bearer("GET", `${W}/ideas/${ideaB.id}`),
      await bearer("GET", `${W}/ideas/settings`),
      await bearer("POST", `${W}/ideas`, { title: M.make("bt"), description: M.make("bd") }),
      await bearer("POST", `${W}/ideas/${ids.ideaRace}/reopen`, { version: 2 }),
      await bearer("PUT", `${W}/ideas/settings`, { policy_version: 1, enabled: false }),
    ];
    rec("ID-06", "An agent's MCP token on the person routes is refused", calls.every((c) => refusedOutright(c.status)) && M.hits(calls.map((c) => c.text)).length === 0, `statuses=${calls.map((c) => c.status).join(",")} text-hits=${M.hits(calls.map((c) => c.text)).length}`);
    const offAnswer = await agentSubmit(Am, M.make("ag0t"), M.make("ag0d"));
    rec("ID-06", "With Allow agent ideas off, submit_idea is agent_ideas_off", codeOf(offAnswer) === "agent_ideas_off", `member agent=${codeOf(offAnswer)}`);
  });
  await step("ID-06", "Agent ideas on", async () => {
    const adminSwitch = await admin.dash("PUT", `${W}/ideas/settings`, { policy_version: await owner.policyVersion(room), agents_enabled: true });
    const sw = await setSettings({ agents_enabled: true });
    rec("ID-06", "Allow agent ideas is the owner's switch", adminSwitch.code === "not_allowed" && sw.ok, `admin=${adminSwitch.status} ${adminSwitch.code} owner=${sw.status}`);
    const m1 = await agentSubmit(Am, M.make("ag1t"), M.make("ag1d"));
    const c1 = await agentSubmit(Ac, M.make("ag2t"), M.make("ag2d"));
    const g1 = await agentSubmit(Ag, M.make("ag3t"), M.make("ag3d"));
    ids.agentIdeaM = m1.data?.id;
    ids.agentIdeaC = c1.data?.id;
    rec("ID-06", "Member and coordinator agents send; the answer is the ID and their month only", m1.ok && c1.ok && agentAnswerOk(m1.data) && agentAnswerOk(c1.data) && m1.data.remaining === 2 && m1.data.monthly_limit === 3 && M.hits([m1, c1]).length === 0, `member=${codeOf(m1)} keys=${Object.keys(m1.data ?? {}).sort().join(",")} remaining=${m1.data?.remaining} coordinator=${codeOf(c1)} keys=${Object.keys(c1.data ?? {}).sort().join(",")} text-hits=${M.hits([m1, c1]).length}`);
    rec("ID-06", "A guest agent is refused not_allowed", codeOf(g1) === "not_allowed", `guest agent=${codeOf(g1)}`);
    const m2 = await agentSubmit(Am, M.make("ag4t"), M.make("ag4d"));
    const m3 = await agentSubmit(Am, M.make("ag5t"), M.make("ag5d"));
    const m4 = await agentSubmit(Am, M.make("ag6t"), M.make("ag6d"));
    rec("ID-06", "An agent's own allowance is 3 a month: the fourth is idea_limit", m2.ok && m3.ok && m3.data?.remaining === 0 && codeOf(m4) === "idea_limit", `second=${codeOf(m2)} third=${codeOf(m3)} remaining=${m3.data?.remaining} fourth=${codeOf(m4)}`);
    const inbox = (await list(owner, "inbox")).body?.ideas ?? [];
    const agentRows = inbox.filter((i) => i.submitter_kind === "agent");
    rec("ID-06", "Agent ideas reach the inbox labelled an agent's; refused sends left nothing", agentRows.length === 4 && inbox.length === inboxBefore + 4, `inbox ${inboxBefore}->${inbox.length} agent rows=${agentRows.length}`);
    // The owner connected these agents, so the owner is their controller and never triages their ideas; the admin does.
    const ag = await read(owner, ids.agentIdeaM);
    const selfT = await act(owner, ids.agentIdeaM, "accept", { version: ag.body?.version, title: M.make("agtt"), instructions: M.make("agti"), deliverable_types: ["note"] });
    const accA = await act(admin, ids.agentIdeaM, "accept", { version: ag.body?.version, title: M.make("agt"), instructions: M.make("agi"), deliverable_types: ["note"] });
    const tId = accA.body?.task?.id;
    const seen = tId ? await Am.call("get_task", { workspace_id: room, task_id: tId }) : null;
    rec("ID-06", "The agent's controller can't triage it; another triager accepts; the agent sees from_ideas as an ID", selfT.code === "self_triage" && accA.ok && JSON.stringify(seen?.data?.task?.from_ideas) === JSON.stringify([ids.agentIdeaM]) && M.hits(seen?.data, ["ag1t", "ag1d"]).length === 0, `owner (controller)=${selfT.status} ${selfT.code} admin accept=${accA.status} agent get_task from_ideas=${JSON.stringify(seen?.data?.task?.from_ideas) === JSON.stringify([ids.agentIdeaM]) ? "[agent's idea]" : JSON.stringify(seen?.data?.task?.from_ideas)} idea text in task=${M.hits(seen?.data, ["ag1t", "ag1d"]).length}`);
  });

  // ---------------- ID-05: Ideas off, then on ----------------
  await step("ID-05", "Ideas off, then on", async () => {
    const pending = await newIdea(member, "p");
    ids.ideaPending = pending.id;
    const listBefore = (await list(owner, "inbox")).body?.ideas ?? [];
    const sw = await setSettings({ enabled: false });
    const s = await submit(guest, M.make("o1t"), M.make("o1d"));
    const ag = await agentSubmit(Ac, M.make("o2t"), M.make("o2d"));
    const up = await guest.dash("POST", `${W}/uploads`, { name: "y.txt", size: 3, sha256: "b".repeat(64), idea_id: pending.id });
    rec("ID-05", "Off: person and agent submissions refused ideas_off", sw.ok && sw.body?.enabled === false && s.status === 409 && s.code === "ideas_off" && codeOf(ag) === "ideas_off", `switch=${sw.status} enabled=${sw.body?.enabled} person=${s.status} ${s.code} agent=${codeOf(ag)} (a file on a new idea while off=${up.status} ${up.code ?? "ok"})`);
    const listOff = (await list(owner, "inbox")).body?.ideas ?? [];
    const rj = await act(admin, pending.id, "reject", { version: pending.version, reason: M.make("pr") });
    const mine = (await list(member, "mine")).body?.ideas ?? [];
    rec("ID-05", "Off: triage still works, nothing lost, senders still read theirs", listOff.length === listBefore.length && rj.ok && rj.body.status === "rejected" && mine.some((i) => i.id === pending.id), `inbox ${listBefore.length}->${listOff.length} reject while off=${rj.status} ${rj.body?.status} member's own list has it=${mine.some((i) => i.id === pending.id)}`);
    const back = await setSettings({ enabled: true });
    const listOn = (await list(owner, "inbox")).body?.ideas ?? [];
    const s2 = await submit(guest, M.make("o3t"), M.make("o3d"));
    ids.ideaAfterOn = s2.body?.id;
    const st = await settingsOf(guest);
    rec("ID-05", "On again: submit works, nothing lost, the limit kept", back.ok && listOn.length === listBefore.length && s2.ok && st.body?.monthly_limit === 6 && st.body?.agents_enabled !== false, `switch=${back.status} inbox ${listBefore.length}->${listOn.length} submit=${s2.status} limit=${st.body?.monthly_limit}`);
    rec("ID-05", "Committed rewards unchanged", null, "rewards are phase 2 and IDEA_REWARDS stays off on staging (architect 2026-12-15); no reward exists to change");
  });

  // ---------------- ID-07: who reads an idea ----------------
  await step("ID-07", "Readers", async () => {
    const ownA = await read(guest, ideaA.id);
    const memberA = await read(member, ideaA.id);
    const guestM = await read(guest, ids.ideaM0);
    const memberM = await read(member, ids.ideaM0);
    const outsiderA = await read(outsider, ideaA.id);
    const unknown = await read(owner, `idea_${"0".repeat(28)}ffff`);
    rec("ID-07", "Senders read their own; a member or guest gets 404 idea_not_found for another's", ownA.ok && memberM.ok && memberA.status === 404 && memberA.code === "idea_not_found" && guestM.status === 404 && guestM.code === "idea_not_found" && M.hits([memberA.body, guestM.body]).length === 0, `guest own=${ownA.status} member own=${memberM.status} member on guest's=${memberA.status} ${memberA.code} guest on member's=${guestM.status} ${guestM.code} text-hits=${M.hits([memberA.body, guestM.body]).length}`);
    rec("ID-07", "An outsider gets 404; an unknown ID is idea_not_found", outsiderA.status === 404 && unknown.status === 404 && unknown.code === "idea_not_found" && M.hits(outsiderA.body).length === 0, `outsider=${outsiderA.status} ${outsiderA.code} unknown=${unknown.status} ${unknown.code}`);
    const mineG = (await list(guest, "mine")).body?.ideas ?? [];
    const inboxG = await list(guest, "inbox");
    const inboxM = await list(member, "inbox");
    const outsiderList = await list(outsider);
    rec("ID-07", "Lists: own only; the inbox is the triagers'", mineG.length > 0 && mineG.every((i) => i.submitter_id === guest.id) && inboxG.code === "not_allowed" && inboxM.code === "not_allowed" && outsiderList.status === 404, `guest mine=${mineG.length} all own=${mineG.every((i) => i.submitter_id === guest.id)} guest inbox=${inboxG.status} ${inboxG.code} member inbox=${inboxM.status} ${inboxM.code} outsider list=${outsiderList.status} ${outsiderList.code}`);
    const triagers = [await read(owner, ideaA.id), await read(admin, ideaA.id)];
    rec("ID-07", "The owner and a human admin read every idea", triagers.every((x) => x.ok && x.body.id === ideaA.id), `owner=${triagers[0].status} admin=${triagers[1].status}`);
    const anon = await T.http(`/api${W}/ideas/${ideaA.id}`, { method: "GET", retry: false });
    const anonText = await anon.text();
    const anonList = await T.http(`/api${W}/ideas`, { method: "GET", retry: false });
    const anonListText = await anonList.text();
    rec("ID-07", "A signed-out visitor is refused the idea routes", refusedOutright(anon.status) && refusedOutright(anonList.status) && M.hits(anonText + anonListText).length === 0, `idea=${anon.status} list=${anonList.status} text-hits=${M.hits(anonText + anonListText).length}`);
    const fileByMember = await member.dash("GET", `${W}/files/${fileA}`);
    rec("ID-07", "An accepted idea's linked file follows the task; the idea itself stays hidden", fileByMember.ok === true && memberA.status === 404, `member reads the linked file=${fileByMember.status} member reads the idea=${memberA.status}`);
  });

  // ---------------- Web ----------------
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
      if (who) {
        const appHost = new URL(STAGING_APP).hostname;
        const cookies = who.cookie.split("; ").map((pair) => {
          const at = pair.indexOf("=");
          return { name: pair.slice(0, at), value: pair.slice(at + 1), domain: appHost, path: "/", secure: true, httpOnly: true, sameSite: "Lax" };
        });
        await context.addCookies([...cookies, { name: "podster-org", value: who.actingOrg ?? who.org, domain: appHost, path: "/", secure: true, sameSite: "Lax" }]);
      }
      return await fn(await context.newPage());
    } finally {
      await browser.close();
    }
  };
  const pageText = async (page, url, wait) => {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    if (wait) await page.getByText(wait).filter({ visible: true }).first().waitFor({ timeout: 30_000 }).catch(() => {});
    await page.waitForTimeout(3000);
    return { status: resp?.status(), text: await page.locator("body").innerText() };
  };
  const ideasUrl = (q = "") => `${STAGING_APP}/w/${room}/ideas${q}`;
  if (chromium) {
    await step("ID-07", "Web: the owner's inbox and an idea's sheet", async () => {
      await browse(owner, async (page) => {
        const inbox = await pageText(page, `${ideasUrl()}?show=all`, "Ideas");
        const sheet = await pageText(page, `${ideasUrl()}?show=all&idea=${ids.ideaAfterOn}`, M.get("o3t"));
        rec("ID-07", "Web: the owner's inbox lists ideas and opens one", inbox.text.includes(M.get("o3t")) && sheet.text.includes(M.get("o3d")), `inbox=${inbox.status} new idea listed=${inbox.text.includes(M.get("o3t"))} sheet description=${sheet.text.includes(M.get("o3d"))}`);
      });
    });
    await step("ID-07", "Web: a member opening another's idea", async () => {
      await browse(member, async (page) => {
        const own = await pageText(page, `${ideasUrl()}?tab=mine`, "Ideas");
        const other = await pageText(page, `${ideasUrl()}?idea=${ids.ideaAfterOn}`, "Ideas");
        rec("ID-07", "Web: a member sees their own ideas and nothing of another's", own.text.includes(M.get("m0t")) && M.hits(other.text, ["o3t", "o3d", "at", "ad", "bt", "bd"]).length === 0 && M.hits(own.text, ["at", "bt", "ct", "o3t"]).length === 0, `own listed=${own.text.includes(M.get("m0t"))} others' text on the page=${M.hits(other.text, ["o3t", "o3d", "at", "ad", "bt", "bd"]).length + M.hits(own.text, ["at", "bt", "ct", "o3t"]).length}`);
      });
    });
  } else {
    rec("ID-07", "Web checks", null, "Playwright isn't installed in e2e/node_modules");
  }

  // ---------------- Phase 1's other parts: erase, withdraw, archive and restore, blocks, recognition ----------------
  // ID-01 to ID-08 don't name these, but phase 1 has them (IDEAS.md sections 7.1, 8 and 10, and the contract's routes).
  // They run after ID-07's reads, since erasing idea A changes what it shows, and before ID-08, so its event, history and
  // notification checks cover their events too. Rewards stay out (IDEA_REWARDS is off). A person Coordinator follows them.
  const roomy = await setSettings({ monthly_limit: 12 });
  rec("setup", "Raise the monthly limit for the remaining checks", roomy.ok && roomy.body?.monthly_limit === 12, `limit=${roomy.status} ${roomy.body?.monthly_limit}`);

  await step("erase", "Erase a new idea", async () => {
    const e = await newIdea(guest, "e");
    ids.ideaErase = e.id;
    const sentBefore = (await settingsOf(guest)).body?.sent_this_month;
    const triager = await act(owner, e.id, "erase", { version: e.version });
    const er = await act(guest, e.id, "erase", { version: e.version });
    const own = await read(guest, e.id);
    const tri = await read(owner, e.id);
    // The same submit, with the same key and body: the room answers its first answer, with the text scrubbed.
    const replay = await guest.dash("POST", `${W}/ideas`, { title: M.get("et"), description: `What I tried: ${M.get("ed")}` }, { retry: false, idempotencyKey: submitKeys.e });
    const again = await act(guest, e.id, "erase", { version: er.body?.version });
    const sentAfter = (await settingsOf(guest)).body?.sent_this_month;
    const hits = M.hits([er.body, own.body, tri.body, replay.body], ["et", "ed"]);
    rec("erase", "A triager can't erase another's idea", triager.status === 403 && triager.code === "not_allowed", `owner on guest's=${triager.status} ${triager.code}`);
    rec("erase", "Erasing a new idea withdraws it and empties its text, for its sender and the triagers", er.ok && er.body?.status === "withdrawn" && erasedOk(er.body) && own.ok && erasedOk(own.body) && tri.ok && erasedOk(tri.body) && tri.body.status === "withdrawn" && hits.length === 0, `erase=${er.status} ${er.body?.status} erased=${erasedOk(er.body)} sender read=${own.status} erased=${erasedOk(own.body)} triager read=${tri.status} ${tri.body?.status} erased=${erasedOk(tri.body)} text-hits=${hits.join(",") || "none"}`);
    rec("erase", "A replayed submit answers the idea without its text", replay.ok && replay.body?.id === e.id && replay.body?.title === null && replay.body?.description === null && M.hits(replay.body, ["et", "ed"]).length === 0, `replay=${replay.status} same idea=${replay.body?.id === e.id} title null=${replay.body?.title === null} description null=${replay.body?.description === null} text-hits=${M.hits(replay.body, ["et", "ed"]).length}`);
    rec("erase", "Once only, and the month's count stays", again.status === 409 && again.code === "invalid_transition" && sentAfter === sentBefore, `erase again=${again.status} ${again.code} sent_this_month ${sentBefore}->${sentAfter}`);
  });

  await step("erase", "Erase an accepted idea", async () => {
    const a0 = await read(guest, ideaA.id);
    const er = await act(guest, ideaA.id, "erase", { version: a0.body?.version });
    const tri = await read(admin, ideaA.id);
    const replay = await guest.dash("POST", `${W}/ideas`, { title: M.get("at"), description: `What I tried: ${M.get("ad")}` }, { retry: false, idempotencyKey: submitKeys.a });
    const t = await taskOf(owner, taskA);
    const inbox = (await list(owner, "inbox")).body?.ideas ?? [];
    const row = inbox.find((i) => i.id === ideaA.id);
    const hits = M.hits([er.body, tri.body, replay.body, row], ["at", "ad", "file"]);
    rec("erase", "Erasing past new leaves an ID-only row: status, history and task kept, text and files gone", er.ok && er.body?.status === "accepted" && erasedOk(er.body) && tri.ok && erasedOk(tri.body) && tri.body.status === "accepted" && (tri.body.history ?? []).length >= 1 && tri.body.task?.id === taskA && hits.length === 0, `erase=${er.status} ${er.body?.status} erased=${erasedOk(er.body)} triager read=${tri.status} ${tri.body?.status} history moves=${tri.body?.history?.length} task kept=${tri.body?.task?.id === taskA} attachments=${tri.body?.attachments?.length} in inbox=${!!row} text-hits=${hits.join(",") || "none"}`);
    rec("erase", "The replayed submit of the accepted idea carries no text", replay.ok && replay.body?.id === ideaA.id && M.hits(replay.body, ["at", "ad", "file"]).length === 0, `replay=${replay.status} same idea=${replay.body?.id === ideaA.id} title null=${replay.body?.title === null} text-hits=${M.hits(replay.body, ["at", "ad", "file"]).length}`);
    rec("erase", "The task made from it keeps the triager's words and its link", t && (t.title ?? "").includes(M.get("ta")) && JSON.stringify(t.from_ideas) === JSON.stringify([ideaA.id]), `task title kept=${(t?.title ?? "").includes(M.get("ta"))} from_ideas=${JSON.stringify(t?.from_ideas) === JSON.stringify([ideaA.id]) ? "[idea A]" : JSON.stringify(t?.from_ideas)}`);
    const file = await owner.dash("GET", `${W}/files/${fileA}`);
    log("erase: idea A's file afterwards", file.status, file.body?.state ?? file.code, "name marker", M.hits(file.body, ["file"]).length);
  });

  await step("withdraw-archive", "Withdraw", async () => {
    const w = await newIdea(guest, "w");
    ids.ideaWithdraw = w.id;
    const triager = await act(owner, w.id, "withdraw", { version: w.version });
    const other = await act(member, w.id, "withdraw", { version: w.version });
    const wd = await act(guest, w.id, "withdraw", { version: w.version });
    const again = await act(guest, w.id, "withdraw", { version: wd.body?.version });
    const c0 = await read(guest, ideaC.id);
    const notNew = await act(guest, ideaC.id, "withdraw", { version: c0.body?.version });
    const seen = await read(guest, w.id);
    rec("withdraw-archive", "Its sender withdraws a new idea; a triager can't, and a member who can't read it gets 404", wd.ok && wd.body?.status === "withdrawn" && seen.ok && seen.body.status === "withdrawn" && seen.body.erased === false && triager.status === 403 && triager.code === "not_allowed" && other.status === 404 && other.code === "idea_not_found", `withdraw=${wd.status} ${wd.body?.status} text kept=${seen.body?.erased === false} owner=${triager.status} ${triager.code} member=${other.status} ${other.code}`);
    rec("withdraw-archive", "Withdrawn is final; a triaged idea can't be withdrawn", again.status === 409 && again.code === "invalid_transition" && notNew.status === 409 && notNew.code === "already_triaged", `withdraw again=${again.status} ${again.code} withdraw a rejected idea=${notNew.status} ${notNew.code}`);
  });

  await step("withdraw-archive", "Archive and restore", async () => {
    const n = await newIdea(guest, "n");
    const archNew = await act(admin, n.id, "archive", { version: n.version });
    rec("withdraw-archive", "A new idea can't be archived", archNew.status === 409 && archNew.code === "invalid_transition", `archive a new idea=${archNew.status} ${archNew.code}`);
    const c0 = await read(admin, ideaC.id);
    const ar = await act(admin, ideaC.id, "archive", { version: c0.body?.version });
    const archived = (await list(owner, "archived")).body?.ideas ?? [];
    const inboxA = (await list(owner, "inbox")).body?.ideas ?? [];
    const byId = await read(guest, ideaC.id);
    const arAgain = await act(admin, ideaC.id, "archive", { version: ar.body?.version });
    rec("withdraw-archive", "Archive: leaves the inbox for the archived view, readable by ID, status unchanged", ar.ok && typeof ar.body?.archived_at === "number" && ar.body.status === "rejected" && archived.some((i) => i.id === ideaC.id) && !inboxA.some((i) => i.id === ideaC.id) && byId.ok && byId.body.status === "rejected" && arAgain.status === 409 && arAgain.code === "invalid_transition", `archive=${ar.status} status=${ar.body?.status} archived_at set=${typeof ar.body?.archived_at === "number"} in archived view=${archived.some((i) => i.id === ideaC.id)} in inbox=${inboxA.some((i) => i.id === ideaC.id)} sender read=${byId.status} ${byId.body?.status} archive again=${arAgain.status} ${arAgain.code}`);
    const rs = await act(admin, ideaC.id, "restore", { version: ar.body?.version });
    const inboxR = (await list(owner, "inbox")).body?.ideas ?? [];
    const rsAgain = await act(admin, ideaC.id, "restore", { version: rs.body?.version });
    rec("withdraw-archive", "Restore: back in the inbox as it was; restoring again is invalid_transition", rs.ok && rs.body?.archived_at === null && rs.body.status === "rejected" && inboxR.some((i) => i.id === ideaC.id) && rsAgain.status === 409 && rsAgain.code === "invalid_transition", `restore=${rs.status} status=${rs.body?.status} archived_at cleared=${rs.body?.archived_at === null} in inbox=${inboxR.some((i) => i.id === ideaC.id)} restore again=${rsAgain.status} ${rsAgain.code}`);
    // The admin's own idea (rejected by the owner in ID-03): the admin can neither archive nor restore it.
    const self = ((await list(admin, "mine")).body?.ideas ?? []).find((i) => i.submitter_id === admin.id);
    if (!self) throw new Error("the admin's own idea isn't in their list");
    const s0 = await read(owner, self.id);
    const selfAr = await act(admin, self.id, "archive", { version: s0.body?.version });
    const ownerAr = await act(owner, self.id, "archive", { version: s0.body?.version });
    const selfRs = await act(admin, self.id, "restore", { version: ownerAr.body?.version });
    const ownerRs = await act(owner, self.id, "restore", { version: ownerAr.body?.version });
    rec("withdraw-archive", "A triager can't archive or restore their own idea (self_triage); another triager can", selfAr.status === 403 && selfAr.code === "self_triage" && ownerAr.ok && selfRs.status === 403 && selfRs.code === "self_triage" && ownerRs.ok && ownerRs.body?.archived_at === null, `admin archive own=${selfAr.status} ${selfAr.code} owner archive=${ownerAr.status} admin restore own=${selfRs.status} ${selfRs.code} owner restore=${ownerRs.status}`);
  });

  await step("block", "Blocks", async () => {
    // A sixth person, a plain member of the room who administers the owner's organization (staging lets only an
    // organization's admins consent an agent into it), connects an agent, so a block on that person can be seen to reach
    // their agent's ideas (submitAgentIdea). Blocks follow the room role, so their organization role changes nothing here.
    let ctl = null;
    let Actl = null;
    try {
      ctl = await newPerson("qa919-controller");
      const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "admin" });
      await ctl.must("POST", "/org-invitations/accept", { token });
      ctl.actingOrg = team;
      await addPerson(ctl, "member");
      Actl = await McpAgent.connect(T, ctl, "qa919 controller's agent", { org: team });
      agents.push(Actl);
      await owner.addAgent(room, Actl, "member");
      Object.assign(ids, { controller: ctl.id, Actl: Actl.id });
      log("controller and agent", ctl.id, Actl.id);
    } catch (e) {
      log("controller's agent not connected", String(e?.message ?? e).slice(0, 120));
    }
    const byMember = await member.dash("PUT", `${W}/ideas/blocks/${guest.id}`, {});
    const ownerBlocked = await admin.dash("PUT", `${W}/ideas/blocks/${owner.id}`, {});
    const adminBlocked = await owner.dash("PUT", `${W}/ideas/blocks/${admin.id}`, {});
    const agentBlocked = await owner.dash("PUT", `${W}/ideas/blocks/${Am.id}`, {});
    rec("block", "Only the owner or a human admin blocks; nobody blocks the owner or a human admin; an agent's ID is invalid", byMember.status === 403 && byMember.code === "not_allowed" && ownerBlocked.status === 403 && ownerBlocked.code === "not_allowed" && adminBlocked.status === 403 && adminBlocked.code === "not_allowed" && agentBlocked.code === "invalid_argument", `member blocks guest=${byMember.status} ${byMember.code} admin blocks owner=${ownerBlocked.status} ${ownerBlocked.code} owner blocks admin=${adminBlocked.status} ${adminBlocked.code} owner blocks an agent=${agentBlocked.status} ${agentBlocked.code}`);

    // The owner blocks the member; the admin lifts it.
    const b = await owner.dash("PUT", `${W}/ideas/blocks/${member.id}`, {});
    const ms = await submit(member, M.make("bm1t"), M.make("bm1d"));
    const mSettings = await settingsOf(member);
    const oSettings = await settingsOf(owner);
    const mine = (await list(member, "mine")).body?.ideas ?? [];
    const ownStill = await read(member, ids.ideaM0);
    rec("block", "Owner blocks the member: their next idea is idea_blocked; no idea hidden, no place removed", b.ok && b.body?.person_id === member.id && b.body?.blocked === true && ms.status === 403 && ms.code === "idea_blocked" && mSettings.body?.blocked === true && JSON.stringify(oSettings.body ?? {}).includes(member.id) && mine.some((i) => i.id === ids.ideaM0) && ownStill.ok, `block=${b.status} blocked=${b.body?.blocked} member submit=${ms.status} ${ms.code} member settings blocked=${mSettings.body?.blocked} owner's settings name the block=${JSON.stringify(oSettings.body ?? {}).includes(member.id)} member's list kept=${mine.some((i) => i.id === ids.ideaM0)} member reads own=${ownStill.status}`);
    const ub = await admin.dash("DELETE", `${W}/ideas/blocks/${member.id}`, {});
    const ms2 = await submit(member, M.make("bm2t"), M.make("bm2d"));
    rec("block", "The admin unblocks the member: they send again", ub.ok && ub.body?.person_id === member.id && ub.body?.blocked === false && ms2.ok, `unblock=${ub.status} blocked=${ub.body?.blocked} member submit=${ms2.status} ${ms2.code ?? ""}`);

    // The agent's controller: blocked by the owner, their agent is refused too; unblocked by the admin, it sends again.
    if (Actl) {
      const before = await agentSubmit(Actl, M.make("cb0t"), M.make("cb0d"));
      const bc = await owner.dash("PUT", `${W}/ideas/blocks/${ctl.id}`, {});
      const own = await submit(ctl, M.make("cb1t"), M.make("cb1d"));
      const during = await agentSubmit(Actl, M.make("cb2t"), M.make("cb2d"));
      const uc = await admin.dash("DELETE", `${W}/ideas/blocks/${ctl.id}`, {});
      const after = await agentSubmit(Actl, M.make("cb3t"), M.make("cb3d"));
      rec("block", "A blocked person's own agent is refused idea_blocked too (submitAgentIdea), and sends again once unblocked", codeOf(before) === "ok" && bc.ok && bc.body?.blocked === true && own.code === "idea_blocked" && codeOf(during) === "idea_blocked" && uc.ok && uc.body?.blocked === false && codeOf(after) === "ok" && M.hits([before, during, after]).length === 0, `agent before=${codeOf(before)} block=${bc.status} controller submit=${own.status} ${own.code} agent while blocked=${codeOf(during)} unblock=${uc.status} agent after=${codeOf(after)} text-hits=${M.hits([before, during, after]).length}`);
    } else {
      rec("block", "A blocked person's own agent is refused idea_blocked too (submitAgentIdea), and sends again once unblocked", null, "the controller's agent couldn't be connected");
    }

    // The admin blocks the guest; the owner lifts it.
    const bg = await admin.dash("PUT", `${W}/ideas/blocks/${guest.id}`, {});
    const gs = await submit(guest, M.make("bg1t"), M.make("bg1d"));
    const ug = await owner.dash("DELETE", `${W}/ideas/blocks/${guest.id}`, {});
    const gs2 = await submit(guest, M.make("bg2t"), M.make("bg2d"));
    rec("block", "The admin blocks the guest (idea_blocked) and the owner unblocks them", bg.ok && bg.body?.blocked === true && gs.status === 403 && gs.code === "idea_blocked" && ug.ok && ug.body?.blocked === false && gs2.ok, `admin block=${bg.status} guest submit=${gs.status} ${gs.code} owner unblock=${ug.status} blocked=${ug.body?.blocked} guest submit=${gs2.status}`);
  });

  await step("recognition", "Recognition", async () => {
    const recog = (who, person) => who.dash("GET", `${W}/ideas/recognition?person=${encodeURIComponent(person)}`);
    // The guest's ideas A (erased since, still accepted) and B were accepted; the member's race idea was.
    const guestByMember = await recog(member, guest.id);
    const guestByOwner = await recog(owner, guest.id);
    const memberByGuest = await recog(guest, member.id);
    const outsiderNone = await recog(owner, outsider.id);
    const bodies = [guestByMember.body, guestByOwner.body, memberByGuest.body, outsiderNone.body];
    const freeText = bodies.flatMap((b) => textFields(b ?? {}));
    rec("recognition", "Counts and times only, never a title, for anyone in the room", guestByMember.ok && recognitionOk(guestByMember.body, guest.id) && guestByMember.body.accepted === 2 && guestByMember.body.accepted_at.length === 2 && recognitionOk(guestByOwner.body, guest.id) && memberByGuest.ok && recognitionOk(memberByGuest.body, member.id) && memberByGuest.body.accepted === 1 && recognitionOk(outsiderNone.body, outsider.id) && outsiderNone.body.accepted === 0 && M.hits(bodies).length === 0 && freeText.length === 0, `guest by member=${guestByMember.status} accepted=${guestByMember.body?.accepted} times=${guestByMember.body?.accepted_at?.length} keys=${Object.keys(guestByMember.body ?? {}).sort().join(",")} by owner=${guestByOwner.status} member by guest=${memberByGuest.status} accepted=${memberByGuest.body?.accepted} no-ideas person=${outsiderNone.status} accepted=${outsiderNone.body?.accepted} text-hits=${M.hits(bodies).length} non-ID fields=${freeText.join(",") || "none"}`);
    const agentId = await recog(owner, Am.id);
    const byOutsider = await recog(outsider, guest.id);
    const anon = await T.http(`/api${W}/ideas/recognition?person=${encodeURIComponent(guest.id)}`, { method: "GET", retry: false });
    rec("recognition", "An agent's ID is refused; an outsider and a signed-out visitor are refused", agentId.code === "invalid_argument" && byOutsider.status === 404 && refusedOutright(anon.status), `agent ID=${agentId.status} ${agentId.code} outsider=${byOutsider.status} ${byOutsider.code} signed out=${anon.status}`);
  });

  // ---------------- A person Coordinator (ruling 114, as amended) ----------------
  // Two more people: the Coordinator, a plain member person of the owner's organization, and a visitor from another
  // organization, invited into the room by email as a member (decision 239). The visitor's address is read from their own
  // session, only to address the invitation, and never printed. Before ID-08, so its checks also cover these moves.
  await step("coordinator", "A person Coordinator", async () => {
    const coord = await newPerson("qa919-coordinator");
    const { token } = await owner.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await coord.must("POST", "/org-invitations/accept", { token });
    coord.actingOrg = team;
    await addPerson(coord, "member");
    ids.coordinator = coord.id;
    const access = async (who, target, preset) => who.dash("PUT", `${W}/members/${target.id}/access`, { preset, policy_version: await owner.policyVersion(room) }, { retry: false });

    const k1 = await newIdea(guest, "k1");
    const k2 = await newIdea(member, "k2");
    Object.assign(ids, { ideaK1: k1.id, ideaK2: k2.id });
    const inboxBefore = await list(coord, "inbox");
    const rejectBefore = await act(coord, k2.id, "reject", { version: k2.version });
    const byMember = await access(member, coord, "coordinator");
    rec("coordinator", "Before: a plain member person has no inbox and can't triage; a member can't make anyone Coordinator", inboxBefore.code === "not_allowed" && rejectBefore.code === "not_allowed" && byMember.status === 403 && byMember.code === "not_allowed", `inbox=${inboxBefore.status} ${inboxBefore.code} reject=${rejectBefore.status} ${rejectBefore.code} member sets Coordinator=${byMember.status} ${byMember.code}`);

    const set = await access(owner, coord, "coordinator");
    const self = await access(coord, coord, "member");
    rec("coordinator", "The owner makes a same-organization member person Coordinator (role stays member); they can't change their own", set.ok && personPresetOk(set.body, coord.id, "coordinator") && self.status === 403 && self.code === "not_allowed", `set=${set.status} ${set.code ?? ""} role=${set.body?.role} preset=${set.body?.access?.preset} tasks=${set.body?.access?.tasks} own change=${self.status} ${self.code}`);

    const inbox = await list(coord, "inbox");
    const rows = inbox.body?.ideas ?? [];
    const readOther = await read(coord, k1.id);
    rec("coordinator", "The Coordinator reads the Ideas inbox and others' ideas", inbox.ok && rows.some((i) => i.id === k1.id) && rows.some((i) => i.id === k2.id) && readOther.ok && readOther.body?.id === k1.id, `inbox=${inbox.status} rows=${rows.length} has both new ideas=${rows.some((i) => i.id === k1.id) && rows.some((i) => i.id === k2.id)} read guest's idea=${readOther.status}`);

    const acc = await act(coord, k1.id, "accept", { version: k1.version, title: M.make("kt"), instructions: M.make("ki"), deliverable_types: ["note"] });
    const taskK = acc.body?.task?.id;
    ids.taskK = taskK;
    const t = taskK ? await taskOf(owner, taskK) : null;
    const rj = await act(coord, k2.id, "reject", { version: k2.version, reason: M.make("kr") });
    const seenK2 = await read(member, k2.id);
    rec("coordinator", "The Coordinator accepts someone else's idea into a new task and rejects another's", acc.ok && acc.body?.status === "accepted" && t?.requester === coord.id && JSON.stringify(t?.from_ideas) === JSON.stringify([k1.id]) && rj.ok && rj.body?.status === "rejected" && seenK2.ok && seenK2.body?.status === "rejected", `accept=${acc.status} ${acc.body?.status ?? acc.code} requester is Coordinator=${t?.requester === coord.id} from_ideas=${JSON.stringify(t?.from_ideas) === JSON.stringify([k1.id]) ? "[k1]" : JSON.stringify(t?.from_ideas)} reject=${rj.status} ${rj.body?.status ?? rj.code} sender sees=${seenK2.body?.status}`);

    const own = await newIdea(coord, "kc");
    ids.ideaKc = own.id;
    const ownRj = await act(coord, own.id, "reject", { version: own.version });
    const ownAcc = await act(coord, own.id, "accept", { version: own.version, title: M.make("kct"), instructions: M.make("kci"), deliverable_types: ["note"] });
    rec("coordinator", "The Coordinator is refused self_triage on their own idea", ownRj.status === 403 && ownRj.code === "self_triage" && ownAcc.status === 403 && ownAcc.code === "self_triage", `reject own=${ownRj.status} ${ownRj.code} accept own=${ownAcc.status} ${ownAcc.code}`);

    const block = await coord.dash("PUT", `${W}/ideas/blocks/${guest.id}`, {}, { retry: false });
    const unblock = await coord.dash("DELETE", `${W}/ideas/blocks/${member.id}`, {}, { retry: false });
    const guestSends = await settingsOf(guest);
    rec("coordinator", "The Coordinator can't block or unblock (owner and human admins only)", block.status === 403 && block.code === "not_allowed" && unblock.status === 403 && unblock.code === "not_allowed" && guestSends.body?.blocked !== true, `block=${block.status} ${block.code} unblock=${unblock.status} ${unblock.code} guest blocked=${guestSends.body?.blocked}`);

    // The visitor: another organization's person, a member here through a person invitation.
    const visitor = await newPerson("qa919-visitor");
    ids.visitor = visitor.id;
    const session = await T.http("/api/auth/get-session", { headers: { cookie: visitor.cookie, origin: T.base } });
    const email = (await session.json().catch(() => null))?.user?.email;
    if (typeof email !== "string" || !email.includes("@")) throw new Error(`the visitor's session gave no address (${session.status})`);
    const inv = await owner.dash("POST", `${W}/invitations`, { policy_version: await owner.policyVersion(room), role: "member", invitee: { kind: "person", email } });
    if (!inv.ok || typeof inv.body?.token !== "string") throw new Error(`person invitation ${inv.status} ${inv.code}`);
    const joined = await visitor.dash("POST", "/v1/invitations/accept", { token: inv.body.token, org_id: visitor.personalOrg });
    let inRoom = await visitor.dash("GET", W);
    for (let i = 0; i < 10 && !inRoom.ok; i++) {
      await sleep(2000);
      inRoom = await visitor.dash("GET", W);
    }
    const visitorCoord = await access(owner, visitor, "coordinator");
    const visitorCoordByAdmin = await access(admin, visitor, "coordinator");
    const visitorMember = await access(owner, visitor, "member");
    const visitorInbox = await list(visitor, "inbox");
    rec("coordinator", "A person from another organization can't be made Coordinator, or even Member, by this route (not_allowed)", joined.ok && inRoom.ok && visitor.personalOrg !== team && visitorCoord.status === 403 && visitorCoord.code === "not_allowed" && visitorCoordByAdmin.status === 403 && visitorCoordByAdmin.code === "not_allowed" && visitorMember.status === 403 && visitorMember.code === "not_allowed" && visitorInbox.code === "not_allowed", `invite=${inv.status} accept=${joined.status} ${joined.code ?? ""} in room=${inRoom.status} own org is another=${visitor.personalOrg !== team} owner Coordinator=${visitorCoord.status} ${visitorCoord.code} admin Coordinator=${visitorCoordByAdmin.status} ${visitorCoordByAdmin.code} owner Member=${visitorMember.status} ${visitorMember.code} visitor inbox=${visitorInbox.status} ${visitorInbox.code}`);

    // Back to Member, by the admin: the inbox and triage go with it; their own idea stays theirs.
    const back = await access(admin, coord, "member");
    const k3 = await newIdea(guest, "k3");
    ids.ideaK3 = k3.id;
    const inboxAfter = await list(coord, "inbox");
    const rejectAfter = await act(coord, k3.id, "reject", { version: k3.version });
    const readAfter = await read(coord, k1.id);
    const ownAfter = await read(coord, own.id);
    const k3After = await read(owner, k3.id);
    rec("coordinator", "Set back to Member: no inbox, no triage, others' ideas hidden; their own still readable", back.ok && personPresetOk(back.body, coord.id, "member") && inboxAfter.code === "not_allowed" && rejectAfter.code === "not_allowed" && k3After.body?.status === "new" && readAfter.status === 404 && readAfter.code === "idea_not_found" && ownAfter.ok && M.hits([inboxAfter.body, readAfter.body], ["k1t", "k1d", "k3t", "k3d"]).length === 0, `back=${back.status} ${back.code ?? ""} preset=${back.body?.access?.preset} tasks=${back.body?.access?.tasks} inbox=${inboxAfter.status} ${inboxAfter.code} reject=${rejectAfter.status} ${rejectAfter.code} idea still new=${k3After.body?.status === "new"} read guest's=${readAfter.status} ${readAfter.code} read own=${ownAfter.status}`);
  });

  // ---------------- ID-08: events, notifications, inboxes ----------------
  await step("ID-08", "Events, notifications and inboxes", async () => {
    await sleep(30_000); // notices go out from the room's outbox alarm
    const pages = async (who, path, listKey, nextKey) => {
      const out = [];
      let after = null;
      for (let i = 0; i < 50; i++) {
        const r = await who.dash("GET", `${path}${after ? `${path.includes("?") ? "&" : "?"}after=${after}` : ""}`);
        if (!r.ok) return { ok: false, status: r.status, items: out };
        const items = r.body?.[listKey] ?? [];
        out.push(...items);
        // listEvents has no cursor field: its next page starts after the last event's seq.
        after = nextKey === "seq" ? (items.at(-1)?.seq ?? null) : (r.body?.[nextKey] ?? null);
        if (!after || items.length === 0) break;
      }
      return { ok: true, items: out };
    };
    const evs = await pages(owner, `${W}/events`, "events", "seq");
    const ideaEvs = evs.items.filter((e) => isIdeaEvent(e.type));
    const types = {};
    for (const e of ideaEvs) types[e.type] = (types[e.type] ?? 0) + 1;
    const freeText = [...new Set(ideaEvs.flatMap((e) => textFields(e)))];
    rec("ID-08", "Room events: Ideas events carry IDs and codes, no idea text or file name", evs.ok && ideaEvs.length > 0 && M.hits(evs.items).length === 0, `events=${evs.items.length} idea events=${JSON.stringify(types)} text-hits=${M.hits(evs.items).length} non-ID string fields=${freeText.join(",") || "none"}`);
    const PHASE1_MOVES = ["idea.erased", "idea.withdrawn", "idea.archived", "idea.restored", "idea.blocked", "idea.unblocked"];
    rec("ID-08", "Room events record the erase, withdraw, archive, restore, block and unblock moves", PHASE1_MOVES.every((t) => (types[t] ?? 0) > 0), `missing=${PHASE1_MOVES.filter((t) => !types[t]).join(",") || "none"}`);
    const actOwner = await pages(owner, `${W}/activity`, "events", "next_after");
    const actMember = await pages(member, `${W}/activity`, "events", "next_after");
    const actGuest = await pages(guest, `${W}/activity`, "events", "next_after");
    const agentAct = [];
    for (const a of [Am, Ac, Ag]) agentAct.push(await a.call("list_activity", { workspace_id: room }));
    const ideaIn = (items) => items.filter((e) => isIdeaEvent(e.type)).length;
    const agentIdea = agentAct.map((r) => ideaIn(r.data?.events ?? []));
    // Task titles and instructions are the triager's own text in an ordinary task, which history may show; only the idea's
    // text (title, description, reason, file name) must never appear.
    const allHits = M.hits([actOwner.items, actMember.items, actGuest.items, agentAct]);
    const ideaHits = allHits.filter((name) => !TASK_TEXT.includes(name));
    rec("ID-08", "History: triagers see Ideas events; members, guests and agents don't; no idea text", ideaIn(actOwner.items) > 0 && ideaIn(actMember.items) === 0 && ideaIn(actGuest.items) === 0 && agentAct.every((r) => r.ok) && agentIdea.every((n) => n === 0) && ideaHits.length === 0, `owner=${ideaIn(actOwner.items)} member=${ideaIn(actMember.items)} guest=${ideaIn(actGuest.items)} agents=${agentIdea.join(",")} idea-text hits=${ideaHits.join(",") || "none"} task-text hits (allowed)=${allHits.filter((name) => TASK_TEXT.includes(name)).join(",") || "none"}`);
    const inboxTypes = {};
    let inboxLeaks = 0;
    for (const a of [Am, Ac, Ag]) {
      const ev = await a.inbox();
      for (const e of ev) if (isIdeaEvent(e.type)) inboxTypes[e.type] = (inboxTypes[e.type] ?? 0) + 1;
      inboxLeaks += M.hits(ev).length;
    }
    rec("ID-08", "No Ideas event reaches any agent's inbox", Object.keys(inboxTypes).length === 0 && inboxLeaks === 0, `agent inbox idea events=${JSON.stringify(inboxTypes)} text-hits=${inboxLeaks}`);
    const notes = {};
    let noteLeaks = 0;
    const noteFields = new Set();
    for (const [label, p] of [["owner", owner], ["admin", admin], ["member", member], ["guest", guest], ["outsider", outsider]]) {
      const unread = await p.dash("GET", "/v1/notifications");
      const done = await p.dash("GET", "/v1/notifications?view=done");
      const items = [...(unread.body?.items ?? unread.body?.notifications ?? []), ...(done.body?.items ?? done.body?.notifications ?? [])];
      const kinds = {};
      for (const n of items) if (/idea/.test(n.kind ?? "")) {
        kinds[n.kind] = (kinds[n.kind] ?? 0) + 1;
        for (const f of textFields(n)) noteFields.add(f);
      }
      notes[label] = kinds;
      noteLeaks += M.hits([unread.body, done.body]).length;
    }
    const k = (who, kind) => notes[who]?.[kind] ?? 0;
    rec("ID-08", "Notifications: triagers told of new ideas, senders of outcomes, IDs only", k("owner", "idea_submitted") > 0 && k("admin", "idea_submitted") > 0 && k("guest", "idea_accepted") >= 1 && k("guest", "idea_rejected") >= 1 && k("member", "idea_duplicate") >= 1 && k("member", "idea_submitted") === 0 && k("guest", "idea_submitted") === 0 && Object.keys(notes.outsider).length === 0 && noteLeaks === 0, `kinds=${JSON.stringify(notes)} text-hits=${noteLeaks} non-ID string fields=${[...noteFields].join(",") || "none"}`);
    rec("ID-08", "Worker logs carry IDs and codes only", null, "reading staging's Worker logs needs Cloudflare access, which this run doesn't use");
  });

  // ---------------- ID-07 (public room): last, since publishing turns person review on ----------------
  await step("ID-07", "Public room", async () => {
    const vis = await owner.dash("GET", `${W}/visibility`);
    if (vis.body?.public_rooms_enabled !== true) {
      rec("ID-07", "Public room: a signed-out visitor and Explore", null, `PUBLIC_ROOMS is off on staging (${vis.status})`);
      return;
    }
    await owner.dash("PUT", `${W}/review-policy`, { require_person: true, policy_version: await owner.policyVersion(room) });
    const vis2 = await owner.dash("GET", `${W}/visibility`);
    const pub = await owner.dash("PUT", `${W}/visibility`, { visibility: "public", view_hash: vis2.body?.view_hash });
    published = pub.ok;
    const handle = pub.body?.public_handle;
    ids.handle = handle;
    if (!pub.ok || !handle) {
      rec("ID-07", "Publish the room", false, `${pub.status} ${pub.code} handle=${!!handle}`);
      return;
    }
    const exp = await T.http("/api/v1/public/explore", { method: "GET" });
    const prev = await T.http(`/api/v1/public/explore/${handle}`, { method: "GET" });
    const anon = await T.http(`/api${W}/ideas/${ideaA.id}`, { method: "GET", retry: false });
    const texts = [await exp.text(), await prev.text(), await anon.text()];
    const ideaKey = (t) => /"ideas?"|idea_[0-9a-f]{32}|IDEA-\d{4}/.test(t);
    // The gateway hostname serves no public view (M4-15) and answers 401; the web checks below read the real pages.
    rec("ID-07", "Public room: the gateway's public reads and the idea route carry no idea", M.hits(texts).length === 0 && !ideaKey(texts[0]) && !ideaKey(texts[1]) && refusedOutright(anon.status), `explore=${exp.status} preview=${prev.status} idea route=${anon.status} text-hits=${M.hits(texts).length} idea fields=${ideaKey(texts[0]) || ideaKey(texts[1])}`);
    if (chromium) {
      await step("ID-07", "Web: Explore", async () => {
        await browse(outsider, async (page) => {
          const p = await pageText(page, `${STAGING_APP}/workrooms/explore`);
          rec("ID-07", "Web: Explore (signed in as the outsider) shows no idea", p.status === 200 && M.hits(p.text).length === 0 && !/IDEA-\d{4}/.test(p.text), `status=${p.status} text-hits=${M.hits(p.text).length} idea keys=${/IDEA-\d{4}/.test(p.text)}`);
        });
      });
    }
    const outsiderRead = await read(outsider, ideaA.id);
    rec("ID-07", "Public room: an outsider is still refused the idea", outsiderRead.status === 404 && M.hits(outsiderRead.body).length === 0, `outsider=${outsiderRead.status} ${outsiderRead.code}`);
    if (chromium) {
      await step("ID-07", "Web: signed-out public page", async () => {
        await browse(null, async (page) => {
          const p = await pageText(page, `${STAGING_APP}/p/${handle}`);
          rec("ID-07", "Web: the signed-out public page shows no idea", p.status === 200 && M.hits(p.text).length === 0 && !/IDEA-\d{4}/.test(p.text), `status=${p.status} text-hits=${M.hits(p.text).length} idea keys=${/IDEA-\d{4}/.test(p.text)}`);
        });
      });
    }
    const back = await owner.dash("PUT", `${W}/visibility`, { visibility: "private" });
    published = !back.ok;
    log("room private again", back.status);
  });
} catch (e) {
  log("ERROR", String(e?.message ?? e).slice(0, 300));
  rec("run", "harness", false, String(e?.message ?? e).slice(0, 200));
} finally {
  let roomFailed = 0;
  try {
    if (published && room) {
      const back = await owner.dash("PUT", `/v1/workspaces/${room}/visibility`, { visibility: "private" });
      log("cleanup private", back.status);
      if (!back.ok) roomFailed += 1;
    }
    if (room) {
      const pv = await owner.policyVersion(room);
      const d = await owner.dash("POST", `/v1/workspaces/${room}/delete`, { policy_version: pv, confirm_name: roomName });
      const after = await owner.dash("GET", `/v1/workspaces/${room}`);
      log("cleanup room delete", d.status, d.body?.status ?? d.code, "then", after.status, after.code);
      ids.cleanupRoom = `${d.status} ${d.body?.status ?? d.code}; then ${after.status} ${after.code}`;
      if (!d.ok || after.status !== 404) roomFailed += 1;
    }
  } catch (e) {
    roomFailed += 1;
    log("cleanup room error", String(e?.message ?? e).slice(0, 200));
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
  const cleanupFailed = roomFailed + disconnectFailed + signOutFailed;
  mkdirSync(new URL("./results/", import.meta.url), { recursive: true });
  writeFileSync(new URL("./results/ideas-919.json", import.meta.url), JSON.stringify({ ids, results: tally.results, byCheck: tally.byCheck() }, null, 2));
  const c = tally.counts();
  log(`\nper check: ${JSON.stringify(tally.byCheck())}`);
  log(`${c.pass} passed, ${c.fail} failed, ${c.not_run} not run`);
  if (cleanupFailed > 0) log(`clean-up: ${roomFailed} room, ${disconnectFailed} disconnect, ${signOutFailed} sign-out failed`);
  process.exitCode = tally.exitCode(cleanupFailed);
}
