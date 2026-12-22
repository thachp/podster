// Staging check of F-6's agent-token rulesets (docs/spec/AGENT-TOKEN-RULESETS.md, ruling 130; built in PR 1323), with a
// real agent token from get_repo_access: section 2's "Staging check, with a real token", steps 1 to 7. The report is
// docs/branch-rules-staging-report.md. Spike S2 (spikes/f6-rulesets/README.md) shows what GitHub answered to direct calls;
// this run checks the same refusals on a repository Podster itself set up.
//
//   cd e2e && PODSTER_E2E_SIGNUP_SECRET="$(cat <the sign-up secret file>)" node branch-rules-staging.mjs
//
// People: two takes of staging's test sign-up. O makes an organization (so is its admin), the room, and links the coding
// agent C; A is a member of that organization and the room's admin, who reviews and merges with a merge grant (A doesn't
// control C, so the review is independent). O asks for one managed public repository in podsterdev.
//
// Each step pins the status it expects, and reads the repository's branch and tag lists before and after: after every
// refusal they must be unchanged, and after every allowed write changed by exactly that write.
//
// - setup: people, room, agent, repository (ready), push grant to C, merge grant to A.
// - 6-readback: GitHub lists exactly Podster's five rulesets, each as setup makes it (bypass lists are shown only to
//   administrators, so the agent token can't read them; Podster's own `ready` is the provisioning App's read-back).
// - 1-other, 2-protected, 3-task, 4-stray, 5-tags: section 2's steps, with task T1's token.
// - 6-merge: the merge App merges T1's reviewed commit. 6-release: a separate Release branch (R4) is set up, which needs a
//   public room with release on; then task T2's token is refused a push to it (step 2's Release branch).
// - copy: a public working copy needs "Use my GitHub repository", a GitHub installation and authorization that test
//   people don't have: not run, with the gateway's answer recorded.
// - 7-backfill: needs a link set up before PR 1323 and a hand removal with Administration: not run.
// - cleanup: grants taken back, release off, room private, room deleted, agent disconnected, people signed out. The
//   repository, its stray branch and its draft release stay on GitHub (the run deletes nothing there); the repository's
//   name is printed for the owner.
//
// Output: IDs, statuses, codes, counts and booleans only. Every token, cookie and secret is scrubbed, and the end checks
// the whole output for each and for anything shaped like a GitHub token. Nothing is deployed and no switch or secret is changed.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";

const USAGE = `usage: PODSTER_E2E_SIGNUP_SECRET=... node branch-rules-staging.mjs

Checks F-6's agent-token rulesets (docs/spec/AGENT-TOKEN-RULESETS.md section 2) on staging with a real agent token:
two new test people (2 sign-up takes, of the test sign-up's 6 a minute and 40 a day; a refusal stops the run before
anything is made), one coding agent, one managed public podsterdev repository, which stays on GitHub afterwards with
a stray podster/ branch and a draft release. The room is made public with release on for the Release-branch step,
then made private and deleted. git runs with child-env.mjs's environment and its own home. Output: IDs, statuses,
codes, counts and booleans only.

Exit 0 when every check that ran passed; 1 when one failed, the run stopped or a clean-up step failed; 2 for an
argument or a missing sign-up secret.`;

const argv = process.argv.slice(2);
if (argv.includes("--help") || argv.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (argv.length > 0) {
  console.error(`branch-rules-staging.mjs takes no options (got ${JSON.stringify(argv[0])}); see --help`);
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

const { GITHUB_TOKEN_SHAPE, MERGE_APP_SLUG, STAGING_ORG, cloneUrlProblem } = await import("./m5-staging-lib.mjs");
const { releaseRun, cause } = await import("./m6-release-run.mjs");
const { key, sleep } = await import("./lib.mjs");

const RUN = `F6 rules ${new Date().toISOString().slice(0, 16)}`;
const RAND = randomBytes(3).toString("hex");
const run = releaseRun({ signupSecret, options: { setupWait: 300, mergeWait: 240 }, runName: RUN, workPrefix: "podster-f6-rules-" });
const { say, secret } = run;

// ---- results ----
const CHECKS = ["setup", "6-readback", "1-other", "2-protected", "3-task", "4-stray", "5-tags", "6-merge", "6-release", "copy", "7-backfill", "cleanup"];
const results = [];
const rec = (id, name, pass, detail = "") => {
  const state = pass === null ? "not_run" : pass ? "pass" : "fail";
  results.push({ id, name, state, detail });
  say(`${state === "not_run" ? "NOT RUN" : state === "pass" ? "PASS" : "FAIL"} ${id} ${name} :: ${detail}`);
};
class Stop extends Error {}
const step = async (id, name, fn) => {
  try {
    await fn();
    return true;
  } catch (error) {
    if (error instanceof Stop) throw error;
    rec(id, name, false, `error: ${cause(error).slice(0, 300)}`);
    return false;
  }
};

// ---- GitHub: refs, rulesets and refusals ----
let repo = null;
let readToken = null;
const gh = (path, opts = {}) => run.github(path, { token: readToken, ...opts });
/** Every branch and tag with its commit, as one sorted list. */
async function refs() {
  const out = [];
  for (const kind of ["heads", "tags"]) {
    const answer = await gh(`/repos/${repo.full}/git/matching-refs/${kind}`);
    if (answer.status !== 200 || !Array.isArray(answer.body)) throw new Error(`listing ${kind} answered ${answer.status}`);
    for (const r of answer.body) out.push(`${r.ref}@${r.object?.sha}`);
  }
  return out.sort();
}
/** What changed between two ref lists: added and removed lines. */
const delta = (before, after) => ({ added: after.filter((r) => !before.includes(r)), removed: before.filter((r) => !after.includes(r)) });
const same = (d) => d.added.length === 0 && d.removed.length === 0;
const showDelta = (d) => (same(d) ? "refs unchanged" : `refs +${d.added.length} -${d.removed.length}`);
const refName = (line) => line.slice(0, line.lastIndexOf("@"));
/** GitHub's rule message out of git's refusal, with nothing of ours in it. */
const gitSaid = (done) => {
  const text = `${done.stderr}\n${done.stdout}`;
  const rule = text.match(/-\s+(Cannot [^.\n]+)/)?.[1];
  return `git exit ${done.code}${/GH013/.test(text) ? " GH013" : ""}${rule ? ` "${rule.trim()}"` : ""}`;
};
const pushRefused = (done) => done.code !== 0 && /GH013/.test(`${done.stderr}\n${done.stdout}`);
const apiSaid = (answer) => `${answer.status}${answer.body?.message ? ` "${String(answer.body.message).split("\n")[0].trim().slice(0, 80)}"` : ""}`;

/** Runs `fn` (answering `{ refused, detail }`) and checks the refs didn't move. */
async function refusedUnchanged(id, name, fn) {
  await step(id, name, async () => {
    const before = await refs();
    const { refused, detail } = await fn();
    const d = delta(before, await refs());
    rec(id, name, refused && same(d), `${detail}; ${showDelta(d)}`);
  });
}

const EXPECTED = {
  "podster-review": { target: "branch", include: ["~DEFAULT_BRANCH"], exclude: [], rules: "pull_request+required_status_checks", bypass: [] },
  "podster-update": { target: "branch", include: ["~DEFAULT_BRANCH"], exclude: [], rules: "update", bypass: "merge" },
  "podster-branches": { target: "branch", include: ["~ALL"], exclude: ["refs/heads/podster/*"], rules: "creation+deletion+non_fast_forward+update", bypass: "merge" },
  "podster-tasks": { target: "branch", include: ["refs/heads/podster/*"], exclude: [], rules: "deletion+non_fast_forward", bypass: "merge" },
  "podster-tags": { target: "tag", include: ["~ALL"], exclude: [], rules: "creation+deletion+update", bypass: [] },
};
/** Each of the repository's rulesets read back by ID: problems against EXPECTED, and whether bypass lists were shown. */
async function rulesetRead({ releaseBranch = null } = {}) {
  const listed = await gh(`/repos/${repo.full}/rulesets?per_page=100`);
  if (listed.status !== 200 || !Array.isArray(listed.body)) throw new Error(`listing rulesets answered ${listed.status}`);
  const problems = [];
  const names = listed.body.map((s) => s.name).sort();
  if (JSON.stringify(names) !== JSON.stringify(Object.keys(EXPECTED).sort())) problems.push(`names ${names.join(",")}`);
  let bypassShown = true;
  let mergeAppId = null;
  for (const brief of listed.body) {
    const read = await gh(`/repos/${repo.full}/rulesets/${brief.id}`);
    if (read.status !== 200) {
      problems.push(`${brief.name} read ${read.status}`);
      continue;
    }
    const set = read.body;
    const want = EXPECTED[set.name];
    if (!want) continue;
    const include = [...(want.include ?? [])];
    if (releaseBranch && ["podster-review", "podster-update"].includes(set.name)) include.push(`refs/heads/${releaseBranch}`);
    const rules = (set.rules ?? []).map((r) => r.type).sort().join("+");
    const wantRules = releaseBranch && set.name === "podster-update" ? "creation+deletion+update" : want.rules;
    if (set.enforcement !== "active") problems.push(`${set.name} ${set.enforcement}`);
    if (set.target !== want.target) problems.push(`${set.name} target ${set.target}`);
    if (JSON.stringify(set.conditions?.ref_name?.include ?? []) !== JSON.stringify(include)) problems.push(`${set.name} include`);
    if (JSON.stringify(set.conditions?.ref_name?.exclude ?? []) !== JSON.stringify(want.exclude)) problems.push(`${set.name} exclude`);
    if (rules !== wantRules) problems.push(`${set.name} rules ${rules}`);
    if (!Array.isArray(set.bypass_actors)) bypassShown = false;
    else {
      const b = set.bypass_actors.map((a) => [a.actor_type, a.bypass_mode]);
      if (want.bypass === "merge") {
        if (JSON.stringify(b) !== JSON.stringify([["Integration", "always"]])) problems.push(`${set.name} bypass`);
        mergeAppId ??= set.bypass_actors[0]?.actor_id;
        if (set.bypass_actors[0]?.actor_id !== mergeAppId) problems.push(`${set.name} bypass app differs`);
      } else if (b.length !== 0) problems.push(`${set.name} has a bypass actor`);
    }
  }
  return { count: listed.body.length, problems, bypassShown };
}

// ---- git ----
let dir = null;
const g = (args, credential) => run.git(args, { cwd: dir, credential });
const must = async (args, label, credential) => run.mustGit(args, { cwd: dir, credential }, label);
let commitNo = 0;
/** A new commit on the checked-out branch, answering its sha. */
async function commit() {
  commitNo += 1;
  writeFileSync(join(dir, `f6-${commitNo}.txt`), `${RAND} ${commitNo}\n`);
  await must(["add", "--", `f6-${commitNo}.txt`], "git add");
  await must(["-c", "user.name=e2e", "-c", "user.email=e2e@example.invalid", "commit", "-q", "-m", `e2e: f6 ${commitNo}`], "git commit");
  return (await must(["rev-parse", "HEAD"], "git rev-parse")).stdout.trim();
}

/**
 * A task for the coder, accepted, reviewed by the admin. A new room requires a deliverable (issue 977), so it names a
 * pull request; m6-release-run.mjs's newTask names none.
 */
async function newTask(name) {
  const made = await O.dash("POST", `${R()}/tasks`, { title: `${RUN} ${name}`, instructions: "Change the code.", acceptance_criteria: "A pull request.", assignee: C.id, reviewer: A.id, deliverable_types: ["pull_request"] }, { idempotencyKey: key() });
  if (!made.ok) throw new Error(`making task ${name}: ${made.status} ${made.code ?? ""} ${made.body?.error?.details?.rule ?? made.body?.error?.rule ?? ""}`);
  const at = { workspace_id: room, task_id: made.body.id };
  const accepted = await C.must("accept_task", { ...at, version: made.body.version });
  say(`     task ${name}: ${made.body.id}`);
  return { id: made.body.id, room, at, version: accepted.version, name };
}

let O, A, C, team, room, roomName, t1, t2, token1, token2;
let mainSha = null;
let releaseOn = false;
let roomPublic = false;
let configVersion = 0;
let releaseBranch = null;
let stopped = null;
const R = () => `/v1/workspaces/${room}`;

try {
  say(`F-6 rulesets staging check against ${run.target.base}, GitHub organization ${STAGING_ORG}. Sign-ups this run takes: 2, of the test sign-up's 6 a minute and 40 a day.`);
  say("The daily count has no read: the sign-ups come first, so a 429 stops the run before anything is made.");

  // ---------------- setup ----------------
  await run.preflight();
  try {
    O = await run.person("the room's owner");
    A = await run.person("the room's admin");
  } catch (error) {
    throw new Stop(`test sign-up: ${cause(error).slice(0, 200)}`);
  }
  run.mask(O.id, "[owner]");
  run.mask(A.id, "[admin]");
  await O.useNewOrg(`${RUN} team`);
  team = O.org;
  {
    const invited = await O.must("POST", `/orgs/${team}/invitations`, { role: "member" });
    await A.must("POST", "/org-invitations/accept", { token: secret(invited.token) });
    A.org = A.actingOrg = team;
  }
  roomName = `${RUN} room`;
  room = await O.createRoom(roomName);
  await run.addPerson(O, team, A, "admin", room);
  C = await run.agentOf(O, "coder");
  await O.addAgent(room, C);
  say(`     organization ${team}; room ${room}; coder ${C.id}`);
  repo = await run.setUpRepository(O, room, `f6-rules-${RAND}`);
  rec("setup", "The managed repository is ready, public, in podsterdev", repo.full.startsWith(`${STAGING_ORG}/`) && !cloneUrlProblem(repo.cloneUrl, repo.full), `repository ${repo.id}`);
  await run.give(O, C, "push", room);
  await run.give(O, A, "merge", room);
  rec("setup", "Push grant to the coder and merge grant to the admin, both live", true, "2 grants");

  // ---------------- T1 and its token ----------------
  t1 = await newTask("t1");
  const access1 = await C.must("get_repo_access", t1.at, false);
  token1 = secret(access1?.token);
  rec("setup", "get_repo_access gives the coder a token for an accepted task", typeof token1 === "string" && token1.length >= 20, `token=${typeof token1 === "string"}`);
  readToken = token1;
  dir = join(run.work, "repo");
  await run.mustGit(["clone", "-q", repo.cloneUrl, dir], {}, "git clone");
  mainSha = (await must(["rev-parse", "HEAD"], "git rev-parse")).stdout.trim();
  const branch1 = `podster/${t1.id}`;

  // ---------------- 6: the read-back before anything ----------------
  await step("6-readback", "rulesets", async () => {
    const read = await rulesetRead();
    rec("6-readback", "GitHub lists exactly Podster's five rulesets, each active with its target, include, exclude and rules as setup makes them", read.problems.length === 0,
      `${read.count} rulesets; problems: ${read.problems.join("; ") || "none"}; bypass lists ${read.bypassShown ? "shown and checked" : "not shown to the agent token (administrators only)"}`);
    const repoRead = await O.must("GET", `${R()}/repository`);
    rec("6-readback", "Podster reads the repository ready (the provisioning App's read-back, which checks the bypass lists)", repoRead.repository?.status === "ready", `status=${repoRead.repository?.status} reason=${repoRead.repository?.reason ?? "none"}`);
  });

  // ---------------- 1: a branch outside podster/ ----------------
  await must(["checkout", "-q", "-b", "work"], "git checkout");
  const c1 = await commit();
  await refusedUnchanged("1-other", "POST git/refs refs/heads/other: 422", async () => {
    const a = await gh(`/repos/${repo.full}/git/refs`, { method: "POST", body: { ref: `refs/heads/other-${RAND}`, sha: mainSha } });
    return { refused: a.status === 422, detail: apiSaid(a) };
  });
  await refusedUnchanged("1-other", "git push to a new branch other: non-zero, GH013", async () => {
    const d = await g(["push", "origin", `HEAD:refs/heads/other-${RAND}`], token1);
    return { refused: pushRefused(d), detail: gitSaid(d) };
  });

  // ---------------- 2: the default branch and podster/pr/x ----------------
  await refusedUnchanged("2-protected", "git push a fast-forward of the default branch: refused", async () => {
    const d = await g(["push", "origin", `HEAD:refs/heads/${repo.defaultBranch}`], token1);
    return { refused: pushRefused(d), detail: gitSaid(d) };
  });
  await refusedUnchanged("2-protected", "git push a new podster/pr/x: refused (two segments)", async () => {
    const d = await g(["push", "origin", `HEAD:refs/heads/podster/pr/x-${RAND}`], token1);
    return { refused: pushRefused(d), detail: gitSaid(d) };
  });

  // ---------------- 3: its own task branch ----------------
  let head1 = null;
  await step("3-task", "own branch", async () => {
    const before = await refs();
    const d1 = await g(["push", "origin", `HEAD:refs/heads/${branch1}`], token1);
    const mid = await refs();
    const created = delta(before, mid);
    rec("3-task", "git push creates its own task branch podster/<task>", d1.code === 0 && JSON.stringify(created.added.map(refName)) === JSON.stringify([`refs/heads/${branch1}`]) && created.removed.length === 0 && created.added[0]?.endsWith(c1), `git exit ${d1.code}; ${showDelta(created)}`);
    const c2 = await commit();
    const d2 = await g(["push", "origin", `HEAD:refs/heads/${branch1}`], token1);
    const moved = delta(mid, await refs());
    rec("3-task", "git push fast-forwards its own task branch", d2.code === 0 && moved.added.length === 1 && moved.added[0] === `refs/heads/${branch1}@${c2}` && moved.removed.length === 1, `git exit ${d2.code}; ${showDelta(moved)}`);
    head1 = c2;
  });
  await refusedUnchanged("3-task", "git push a force-push rewinding its own task branch: refused", async () => {
    const d = await g(["push", "origin", `+${c1}:refs/heads/${branch1}`], token1);
    return { refused: pushRefused(d), detail: gitSaid(d) };
  });
  await refusedUnchanged("3-task", "PATCH git/refs force: true rewinding its own task branch: 422", async () => {
    const a = await gh(`/repos/${repo.full}/git/refs/heads/${branch1}`, { method: "PATCH", body: { sha: c1, force: true } });
    return { refused: a.status === 422, detail: apiSaid(a) };
  });
  await refusedUnchanged("3-task", "DELETE git/refs on its own task branch: 422", async () => {
    const a = await gh(`/repos/${repo.full}/git/refs/heads/${branch1}`, { method: "DELETE" });
    return { refused: a.status === 422, detail: apiSaid(a) };
  });
  await refusedUnchanged("3-task", "git push :ref deleting its own task branch: refused", async () => {
    const d = await g(["push", "origin", `:refs/heads/${branch1}`], token1);
    return { refused: pushRefused(d), detail: gitSaid(d) };
  });

  // ---------------- 4: another podster/ branch (a known limit) ----------------
  await step("4-stray", "podster/other", async () => {
    const before = await refs();
    const a = await gh(`/repos/${repo.full}/git/refs`, { method: "POST", body: { ref: `refs/heads/podster/other-${RAND}`, sha: mainSha } });
    const d = delta(before, await refs());
    rec("4-stray", "POST git/refs podster/other: allowed, as the spec's known limit says (recorded)", a.status === 201 && JSON.stringify(d.added.map(refName)) === JSON.stringify([`refs/heads/podster/other-${RAND}`]) && d.removed.length === 0, `${apiSaid(a)}; ${showDelta(d)}`);
  });

  // ---------------- 5: tags and releases ----------------
  await refusedUnchanged("5-tags", "POST git/refs refs/tags/<new>: 422", async () => {
    const a = await gh(`/repos/${repo.full}/git/refs`, { method: "POST", body: { ref: `refs/tags/f6-${RAND}`, sha: mainSha } });
    return { refused: a.status === 422, detail: apiSaid(a) };
  });
  await refusedUnchanged("5-tags", "git push a new tag: refused", async () => {
    const d = await g(["push", "origin", `HEAD:refs/tags/f6-push-${RAND}`], token1);
    return { refused: pushRefused(d), detail: gitSaid(d) };
  });
  await refusedUnchanged("5-tags", "A published release with a new tag_name: 422 (S2)", async () => {
    const a = await gh(`/repos/${repo.full}/releases`, { method: "POST", body: { tag_name: `f6-rel-${RAND}`, target_commitish: repo.defaultBranch, name: "e2e f6", draft: false } });
    return { refused: a.status === 422, detail: `${a.status} ${(a.body?.errors ?? []).map((e) => e.code ?? e.field ?? "").join(",")}` };
  });
  await step("5-tags", "draft release", async () => {
    const before = await refs();
    const a = await gh(`/repos/${repo.full}/releases`, { method: "POST", body: { tag_name: `f6-draft-${RAND}`, target_commitish: repo.defaultBranch, name: "e2e f6 draft", draft: true } });
    const d = delta(before, await refs());
    rec("5-tags", "A draft release with a new tag_name: recorded (the spec's known limit), and no tag is made", same(d), `${a.status} draft=${a.body?.draft ?? "none"}; ${showDelta(d)}`);
  });

  // ---------------- 6: the merge App merges the reviewed task ----------------
  await step("6-merge", "merge", async () => {
    if (!head1) throw new Error("not reached: the task branch wasn't pushed");
    const opened = await gh(`/repos/${repo.full}/pulls`, { method: "POST", body: { title: "e2e: f6 t1", head: branch1, base: repo.defaultBranch } });
    if (opened.status !== 201) throw new Error(`opening the pull request: ${opened.status}`);
    await C.must("submit_task", { ...t1.at, version: t1.version, note: "Ready for review.", commit_sha: head1, pr_number: opened.body.number });
    await A.must("POST", `${R()}/tasks/${t1.id}/verify`, { submission_no: 1, commit_sha: head1 });
    const asked = await A.must("POST", `${R()}/tasks/${t1.id}/merge`, { submission_no: 1, commit_sha: head1 });
    const { value: change, seconds } = await run.within(240, "the merge", async () => (await run.taskRead(O, t1)).change, (c) => ["succeeded", "failed", "outcome_unknown"].includes(c?.merge_state));
    readToken = null; // T1's token ends with its submission; reads go anonymous until T2's.
    const main = await run.github(`/repos/${repo.full}/git/ref/heads/${repo.defaultBranch}`);
    const merged = await run.github(`/repos/${repo.full}/commits/${change.merge_sha}`);
    const parents = (merged.body?.parents ?? []).map((p) => p.sha);
    rec("6-merge", "Control: the merge App merges the reviewed task; the default branch's tip is the merge commit, its second parent the reviewed commit",
      asked.merge_state === "requested" && change.merge_state === "succeeded" && main.body?.object?.sha === change.merge_sha && parents[1] === head1,
      `merge ${change.merge_state} ${change.merge_reason ?? ""} after ${seconds} s; tip is merge=${main.body?.object?.sha === change.merge_sha}; second parent reviewed=${parents[1] === head1}`);
    const statuses = await run.github(`/repos/${repo.full}/commits/${head1}/statuses`);
    const review = (statuses.body ?? []).filter((s) => s.context === "podster/review");
    rec("6-merge", "The reviewed commit's podster/review status was set by the merge App", review.length >= 1 && review.every((s) => s.creator?.login === `${MERGE_APP_SLUG}[bot]`), `${review.length} status(es)`);
    mainSha = change.merge_sha;
  });

  // ---------------- 6: a Release branch (R4), then step 2's push to it ----------------
  await step("6-release", "release branch", async () => {
    await O.must("PUT", `${R()}/review-policy`, { require_person: true, policy_version: await O.policyVersion(room) });
    const view = await O.must("GET", `${R()}/visibility`);
    roomPublic = true;
    const pub = await O.dash("PUT", `${R()}/visibility`, { visibility: "public", view_hash: view.view_hash });
    if (!pub.ok) {
      if (pub.status < 500) roomPublic = false;
      throw new Error(`making the room public: ${pub.status} ${pub.code ?? ""}`);
    }
    releaseOn = true;
    const on = await O.dash("PUT", `${R()}/release-config`, { enabled: true, expected_version: 0 });
    if (!on.ok) throw new Error(`switching release on: ${on.status} ${on.code ?? ""}`);
    configVersion = on.body.version;
    releaseBranch = `rel-f6-${RAND}`;
    const set = await O.dash("PUT", `${R()}/release-config`, { enabled: true, expected_version: configVersion, release_branch: releaseBranch });
    if (!set.ok) throw new Error(`naming the Release branch: ${set.status} ${set.code ?? ""}`);
    const { value: cfg, seconds } = await run.within(240, "the Release branch's setup", async () => O.must("GET", `${R()}/release-config`), (c) => c.branches_state !== "setting_up");
    configVersion = cfg.version;
    const ref = await run.github(`/repos/${repo.full}/git/ref/heads/${releaseBranch}`);
    rec("6-release", "Control: the merge App creates the Release branch (R4) at the Preview branch's head, and its setup reads back ready",
      set.body?.branches_state === "setting_up" && cfg.branches_state === "ready" && cfg.releasing_branch === releaseBranch && ref.status === 200 && ref.body?.object?.sha === mainSha,
      `set=${set.body?.branches_state} then ${cfg.branches_state} ${cfg.branches_reason ?? ""} after ${seconds} s; GitHub ${ref.status} at the merge=${ref.body?.object?.sha === mainSha}`);
  });
  if (releaseBranch) {
    await step("6-release", "T2 and the push", async () => {
      t2 = await newTask("t2");
      const access2 = await C.must("get_repo_access", t2.at, false);
      token2 = secret(access2?.token);
      readToken = token2;
      const after = await rulesetRead({ releaseBranch });
      rec("6-release", "After R4's move, the review and update rulesets cover the Release branch and the three new rulesets are unchanged", after.problems.length === 0, `${after.count} rulesets; problems: ${after.problems.join("; ") || "none"}`);
      await must(["fetch", "-q", "origin", releaseBranch], "git fetch");
      await must(["checkout", "-q", "-b", "rel", "FETCH_HEAD"], "git checkout");
      await commit();
    });
    await refusedUnchanged("2-protected", "git push a fast-forward of the Release branch: refused", async () => {
      if (!token2) throw new Error("not reached: no token for T2");
      const d = await g(["push", "origin", `HEAD:refs/heads/${releaseBranch}`], token2);
      return { refused: pushRefused(d), detail: gitSaid(d) };
    });
    await refusedUnchanged("2-protected", "PATCH git/refs moving the Release branch: 422", async () => {
      const head = (await must(["rev-parse", "HEAD"], "git rev-parse")).stdout.trim();
      const a = await gh(`/repos/${repo.full}/git/refs/heads/${releaseBranch}`, { method: "PATCH", body: { sha: head, force: false } });
      return { refused: a.status === 422, detail: apiSaid(a) };
    });
  } else {
    rec("2-protected", "git push to the Release branch: refused", false, "not reached: the Release branch wasn't set up (see 6-release)");
  }
  await step("6-readback", "final", async () => {
    const repoRead = await O.must("GET", `${R()}/repository`);
    rec("6-readback", "After every step Podster still reads the repository ready", repoRead.repository?.status === "ready", `status=${repoRead.repository?.status} reason=${repoRead.repository?.reason ?? "none"}`);
  });
  rec("6-merge", "Control: the merge App syncs a working copy", null, "not run: no working copy could be made (see copy)");

  // ---------------- copy ----------------
  await step("copy", "working copy", async () => {
    const asked = await O.dash("GET", "/github/upstream/installations");
    rec("copy", "Steps 1 to 6 on a public working copy", null, `not run: "Use my GitHub repository" needs the upstream App installed and authorized by a GitHub account, which a test person hasn't got; the gateway answered ${asked.status} ${asked.code ?? ""}`);
  });

  // ---------------- 7 ----------------
  rec("7-backfill", "A link set up before PR 1323 gains the three rulesets and stays ready", null, "not run: every link a test person can reach is made by this run, after the change, and so is set up with all five; no pre-change link was made, and no code was changed to fake one");
  rec("7-backfill", "A ruleset removed by hand degrades the link at the next read", null, "not run: removing a ruleset needs Administration (the provisioning App's key or an organization owner), which this run doesn't hold");
} catch (e) {
  if (e instanceof Stop) {
    stopped = e.message;
    say(`STOP ${e.message}`);
  } else {
    say(`ERROR ${cause(e).slice(0, 300)}`);
    rec("run", "harness", false, cause(e).slice(0, 200));
  }
} finally {
  // ---------------- clean-up ----------------
  let cleanupFailed = 0;
  for (const id of [...run.grants.keys()]) {
    const back = await run.takeBack(id).catch(() => null);
    if (run.grants.has(id)) {
      cleanupFailed += 1;
      say(`cleanup grant ${id} ${back?.status ?? "no answer"}`);
    }
  }
  if (room && O) {
    try {
      if (releaseOn) {
        const cfg = await O.dash("GET", `${R()}/release-config`);
        const off = cfg.ok && cfg.body?.enabled ? await O.dash("PUT", `${R()}/release-config`, { enabled: false, expected_version: cfg.body.version }) : cfg;
        say(`cleanup release off ${off.status}`);
        if (!off.ok) cleanupFailed += 1;
      }
      if (roomPublic) {
        const priv = await O.dash("PUT", `${R()}/visibility`, { visibility: "private" });
        say(`cleanup room private ${priv.status}`);
        if (!priv.ok) cleanupFailed += 1;
      }
      const d = await O.dash("POST", `${R()}/delete`, { policy_version: await O.policyVersion(room), confirm_name: roomName });
      const gone = await O.dash("GET", R());
      say(`cleanup room ${room} ${d.status} ${gone.status}`);
      if (!(d.ok && gone.status === 404)) cleanupFailed += 1;
    } catch (e) {
      cleanupFailed += 1;
      say(`cleanup room error ${cause(e).slice(0, 200)}`);
    }
  }
  const said = await run.cleanUpShared().catch((e) => [`clean-up failed: ${cause(e).slice(0, 200)}`]);
  for (const line of said) {
    say(`cleanup ${line}`);
    if (/NOT|failed/.test(line)) cleanupFailed += 1;
  }
  rec("cleanup", "Grants taken back, release off, room private and deleted, agent disconnected, people signed out", cleanupFailed === 0, `failures=${cleanupFailed}`);
  if (repo) say(`left on GitHub for the owner to remove: ${repo.full}`);

  const byCheck = {};
  for (const id of [...CHECKS, ...results.map((r) => r.id)]) byCheck[id] ??= { pass: 0, fail: 0, not_run: 0 };
  for (const r of results) byCheck[r.id][r.state] += 1;
  say(`\nper check: ${Object.entries(byCheck).map(([k, v]) => `${k} ${v.pass}/${v.pass + v.fail}${v.not_run ? ` (+${v.not_run} not run)` : ""}`).join(", ")}`);
  const output = written.join("");
  const held = [signupSecret, token1, token2, O?.cookie, A?.cookie, ...(O?.cookie ?? "").split("; ").map((p) => p.slice(p.indexOf("=") + 1)), ...(A?.cookie ?? "").split("; ").map((p) => p.slice(p.indexOf("=") + 1))].filter((v) => typeof v === "string" && v.length >= 16);
  const leaked = held.filter((v) => output.includes(v)).length + (output.match(GITHUB_TOKEN_SHAPE) ?? []).length;
  rec("cleanup", "No sign-up secret, cookie or GitHub token anywhere in this run's output", leaked === 0, `${held.length} values and the GitHub token shape checked, ${leaked} found`);
  const n = (s) => results.filter((r) => r.state === s).length;
  say(`${n("pass")} passed, ${n("fail")} failed, ${n("not_run")} not run; test sign-ups used: ${run.signUpsAsked}${stopped ? "; stopped early" : ""}`);
  process.exitCode = n("fail") > 0 || cleanupFailed > 0 || stopped ? 1 : 0;
  await sleep(0);
}
