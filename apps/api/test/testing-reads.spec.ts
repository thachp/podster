import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// Three reads beside the room's Testing (docs/spec/TESTING.md, issue 976): an organization admin's read-only oversight of
// its agent's task reports (decided as getOverseenTask, never through a tester row), a person's named-tester tasks with no
// report yet, and the versions a report on a task may name, each only to whoever an existing read already shows it to.
// Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

/** One clock reading signs each token: `iat` and `exp` come from the same `now`. */
async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `trd-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inModeration = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

const AGENT_ORG = "org_trd_agents";
const agents = {
  member: { id: "agt_trd_member", org: AGENT_ORG, kind: "agent" } as Who,
  guest: { id: "agt_trd_guest", org: AGENT_ORG, kind: "agent" } as Who,
};
/** An admin of the agents' organization, with no place in any room: read-only oversight of its agents. */
const overseer: Who = { id: "per_trd_overseer", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
const SHA = "a1".repeat(20);
const OTHER_SHA = "b2".repeat(20);
const MERGE_SHA = "c3".repeat(20);
const CRITERIA = "- Orders save after a reload\n- The list shows newest first";
let rooms = 0;
const made: string[] = [];

type Room = { id: string; owner: Who; member: Who; guest: Who; outsider: Who };
/** A room with a person member, a person guest, a member agent and a guest agent. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_trd_${n}`;
  const owner: Who = { id: `per_trd_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Testing reads" });
  expect(created.status, created.text).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const member: Who = { id: `per_trd_mem_${n}`, org };
  const guest: Who = { id: `per_trd_gst_${n}`, org };
  const outsider: Who = { id: `per_trd_out_${n}`, org: `org_trd_out_${n}` };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, ?, ?, ?, ?, 1)", who.id, kind, who.org, role, owner.id);
    const grant = (who: Who, tasks: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, 'all', 'all', 'when_named', ?, 1)", who.id, tasks, owner.id);
    add(member, "person", "member");
    grant(member, "all_create");
    add(guest, "person", "guest");
    add(agents.member, "agent", "member");
    grant(agents.member, "all_create");
    add(agents.guest, "agent", "guest");
  });
  return { id, owner, member, guest, outsider };
}

const path = (r: Room, tail = "") => `/v1/workspaces/${r.id}${tail}`;
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r))).body.policy_version as number;
const switchOn = async (r: Room) => {
  const on = await api(r.owner, "PUT", path(r, "/testing/settings"), { policy_version: await policyVersion(r), enabled: true });
  expect(on.status, on.text).toBe(200);
};
const task = async (r: Room, extra: object = {}) => {
  const made = await api(r.owner, "POST", path(r, "/tasks"), { title: "Order list", instructions: "Build it", acceptance_criteria: CRITERIA, ...extra });
  expect(made.status, made.text).toBe(200);
  return made.body as { id: string; version: number };
};
/** A submission the room records, with a commit, as a submit would leave it. */
const submitted = (r: Room, taskId: string, no = 1, sha = SHA) => inRoom(r.id, (sql) => sql.exec(
  "INSERT INTO submission (task_id, submission_no, task_version, note, commit_sha, submitted_by, submitted_org, created_at) VALUES (?, ?, 1, NULL, ?, ?, ?, 1)",
  taskId, no, sha, r.owner.id, r.owner.org));
const passing = (version: number) => ({
  task_version: version, results: [{ item_no: 1, result: "passed" }, { item_no: 2, result: "passed" }], overall: "pass", method: "manual",
  target: { kind: "commit", commit_sha: SHA },
});
const report = async (r: Room, taskId: string, who: Who = r.member) => {
  const read = await api(r.owner, "GET", path(r, `/tasks/${taskId}`));
  const filed = await api(who, "POST", path(r, `/tasks/${taskId}/test-reports`), passing(read.body.task.version));
  expect(filed.status, filed.text).toBe(200);
  return filed.body as { id: string };
};
const testers = async (r: Room, taskId: string, list: string[]) => {
  const read = await api(r.owner, "GET", path(r, `/tasks/${taskId}`));
  const named = await api(r.owner, "PUT", path(r, `/tasks/${taskId}/testers`), { version: read.body.task.version, testers: list });
  expect(named.status, named.text).toBe(200);
};
const overseen = (r: Room, tail: string, agent: Who = agents.guest) => path(r, `/agents/${agent.id}/tasks/${tail}`);

/** Release switched on for the deployment while `run` runs, as a test build allows (releases.rs, `test_releases_on`). */
async function withReleases<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_releases_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_releases_on").run(); }
}

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_trd_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("oversight of an agent's task reports", () => {
  it("reads reports where the agent sees the task, never through a tester row, with linked tasks the agent sees", async () => {
    const r = await room();
    await switchOn(r);
    // The guest agent's own task, and one it reads only as a named tester.
    const own = await task(r, { assignee: agents.guest.id });
    const named = await task(r);
    const bug = await task(r);
    await submitted(r, own.id);
    await submitted(r, named.id);
    await testers(r, named.id, [agents.guest.id]);
    const filed = await report(r, own.id);
    const linked = await api(r.member, "POST", path(r, `/tasks/${own.id}/test-reports/${filed.id}/tasks`), { task_id: bug.id });
    expect(linked.status, linked.text).toBe(200);
    expect(linked.body.linked_tasks).toEqual([{ task_id: bug.id, relation: "bug" }]);
    const onNamed = await report(r, named.id);

    const list = await api(overseer, "GET", overseen(r, `${own.id}/test-reports`));
    expect(list.status, list.text).toBe(200);
    expect(list.body.status).toMatchObject({ status: "passed", report_id: filed.id, reports: 1 });
    expect(list.body.reports.map((x: any) => x.id)).toEqual([filed.id]);
    // The bug is a task the agent doesn't see, so oversight doesn't either.
    expect(list.body.reports[0].linked_tasks).toEqual([]);
    const one = await api(overseer, "GET", overseen(r, `${own.id}/test-reports/${filed.id}`));
    expect(one.status, one.text).toBe(200);
    expect(one.body).toMatchObject({ id: filed.id, task_id: own.id, reporter_id: r.member.id, linked_tasks: [] });
    // A report of another task under this task's path, and an unknown one, are both not found.
    expect((await api(overseer, "GET", overseen(r, `${own.id}/test-reports/${onNamed.id}`))).code).toBe("report_not_found");
    expect((await api(overseer, "GET", overseen(r, `${own.id}/test-reports/trp_${"0".repeat(32)}`))).code).toBe("report_not_found");

    // The agent itself reads the named task's reports as a tester; oversight never does.
    expect((await api(agents.guest, "GET", path(r, `/tasks/${named.id}/test-reports`))).status).toBe(200);
    expect((await api(overseer, "GET", overseen(r, `${named.id}/test-reports`))).code).toBe("task_not_found");
    expect((await api(overseer, "GET", overseen(r, `${named.id}/test-reports/${onNamed.id}`))).code).toBe("report_not_found");
    expect((await api(overseer, "GET", overseen(r, `tsk_${"0".repeat(32)}/test-reports`))).code).toBe("task_not_found");
  });

  it("refuses whoever oversight isn't for, as getOverseenTask does", async () => {
    const r = await room();
    await switchOn(r);
    const own = await task(r, { assignee: agents.guest.id });
    await submitted(r, own.id);
    const filed = await report(r, own.id);
    const overseenTask = await api(overseer, "GET", overseen(r, own.id));
    expect(overseenTask.status, overseenTask.text).toBe(200);
    for (const tail of [`${own.id}/test-reports`, `${own.id}/test-reports/${filed.id}`]) {
      expect((await api(overseer, "GET", overseen(r, tail))).status).toBe(200);
      // Someone in the room, person or agent, is told no; someone outside it learns nothing.
      expect((await api(r.member, "GET", overseen(r, tail))).code).toBe("not_allowed");
      expect((await api(agents.member, "GET", overseen(r, tail))).code).toBe("not_allowed");
      expect((await api(r.outsider, "GET", overseen(r, tail))).code).toBe("workspace_not_found");
      // An admin of another organization oversees nothing of this agent.
      const stranger: Who = { id: "per_trd_stranger", org: "org_trd_other", adminOrgs: ["org_trd_other"] };
      expect((await api(stranger, "GET", overseen(r, tail))).code).toBe("workspace_not_found");
    }
  });
});

describe("a person's named-tester tasks with no report yet", () => {
  it("lists only the caller's own untested named tasks, people only", async () => {
    const r = await room();
    await switchOn(r);
    const untested = await task(r);
    const tested = await task(r);
    const elsewhere = await task(r);
    await submitted(r, tested.id);
    await testers(r, untested.id, [r.guest.id]);
    await testers(r, tested.id, [r.guest.id]);
    await testers(r, elsewhere.id, [r.member.id]);
    await report(r, tested.id, r.guest);

    const read = await api(r.guest, "GET", path(r, "/testing/named-tasks"));
    expect(read.status, read.text).toBe(200);
    const { key } = (await api(r.owner, "GET", path(r, `/tasks/${untested.id}`))).body.task;
    expect(read.body).toEqual({
      truncated: false,
      tasks: [{ task_id: untested.id, key, title: "Order list", testing: { status: "untested", report_id: null, reports: 0, tester_ids: [r.guest.id] } }],
    });
    expect((await api(r.owner, "GET", path(r, "/testing/named-tasks"))).body).toEqual({ tasks: [], truncated: false });
    // A canceled task isn't one to report on, so it isn't listed.
    const canceled = await task(r);
    await testers(r, canceled.id, [r.guest.id]);
    await inRoom(r.id, (sql) => sql.exec("UPDATE task SET status = 'canceled' WHERE id = ?", canceled.id));
    expect((await api(r.guest, "GET", path(r, "/testing/named-tasks"))).body.tasks.map((t: any) => t.task_id)).toEqual([untested.id]);
    expect((await api(r.member, "GET", path(r, "/testing/named-tasks"))).body.tasks.map((t: any) => t.task_id)).toEqual([elsewhere.id]);
    expect((await api(agents.guest, "GET", path(r, "/testing/named-tasks"))).code).toBe("person_only");
    expect((await api(r.outsider, "GET", path(r, "/testing/named-tasks"))).code).toBe("workspace_not_found");
    // Leaving deletes the rows, so nothing shows when they come back.
    const left = await api(r.owner, "DELETE", path(r, `/members/${r.guest.id}`), { policy_version: await policyVersion(r) });
    expect(left.status, left.text).toBe(200);
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT task_id FROM task_tester WHERE principal_id = ?", r.guest.id).toArray())).toEqual([]);
  });
});

describe("the versions a report may name", () => {
  /** A task with two submissions, a merge, a served preview containing it, a live release made for it, and a live release of a task the guest can't see. */
  async function seeded() {
    const r = await room();
    await switchOn(r);
    const t = await task(r);
    const hidden = await task(r);
    await submitted(r, t.id, 1, SHA);
    await submitted(r, t.id, 2, OTHER_SHA);
    const preview = `rel_${"d4".repeat(16)}`;
    const build = `bld_${"e5".repeat(16)}`;
    const live = `rel_${"f6".repeat(16)}`;
    const other = `rel_${"a7".repeat(16)}`;
    await inRoom(r.id, (sql) => {
      sql.exec("CREATE TABLE test_managed_repositories_on (x INTEGER)");
      sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, created_at, updated_at) VALUES (?, 7, 7, 2, 'succeeded', ?, 1, 1)", t.id, MERGE_SHA);
      sql.exec("INSERT INTO app_label (label, current, created_at) VALUES ('trdlabel', 1, 1)");
      const release = (id: string, taskId: string, state: string, seq: number) =>
        sql.exec("INSERT INTO release (id, seq, commit_sha, task_id, state, label, config_version, release_epoch, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, served_at, updated_at) VALUES (?, ?, ?, ?, ?, 'trdlabel', 1, 0, 'trdlabel.' || ?, ?, ?, 1, ?, 1, 2, 2)", id, seq, MERGE_SHA, taskId, state, id, id, r.owner.id, r.owner.id);
      release(other, hidden.id, "replaced", 1);
      release(live, t.id, "live", 2);
      release(preview, t.id, "served", 3);
      sql.exec("INSERT INTO release_environment (release_id, environment) VALUES (?, 'preview')", preview);
      sql.exec("INSERT INTO release_build (release_id, build_id, tree_sha, form_version) VALUES (?, ?, ?, 'v1')", preview, build, MERGE_SHA);
    });
    await testers(r, t.id, [r.guest.id]);
    return { r, t, hidden, preview, build, live, other };
  }

  it("lists each version to whoever already reads it, and marks the current target", async () => {
    const { r, t, preview, build, live, other } = await seeded();
    await withReleases(async () => {
      const read = await api(r.member, "GET", path(r, `/tasks/${t.id}/test-versions`));
      expect(read.status, read.text).toBe(200);
      expect(read.body.versions).toEqual([
        { kind: "preview", release_id: preview, build_id: build, commit_sha: MERGE_SHA, contains_task: true, current: true, serving: false },
        { kind: "release", release_id: live, commit_sha: MERGE_SHA, number: 2, live: false, contains_task: true, current: false },
        { kind: "release", release_id: other, commit_sha: MERGE_SHA, number: 1, live: false, contains_task: true, current: false },
        { kind: "commit", commit_sha: OTHER_SHA, commit_match: "submission", submission_no: 2, current: false },
        { kind: "commit", commit_sha: SHA, commit_match: "submission", submission_no: 1, current: false },
        { kind: "commit", commit_sha: MERGE_SHA, commit_match: "merge", current: false },
        { kind: "submission", submission_no: 2, current: false },
        { kind: "submission", submission_no: 1, current: false },
      ]);
      // A guest named tester: the submissions and the preview it may open, never the merge or a production release.
      const guest = await api(r.guest, "GET", path(r, `/tasks/${t.id}/test-versions`));
      expect(guest.status, guest.text).toBe(200);
      expect(guest.body.versions.map((v: any) => `${v.kind}:${v.release_id ?? v.commit_sha ?? v.submission_no}`)).toEqual([
        `preview:${preview}`, `commit:${OTHER_SHA}`, `commit:${SHA}`, "submission:2", "submission:1",
      ]);
      expect(guest.body.versions.some((v: any) => v.commit_match === "merge")).toBe(false);
      // An agent names commits from the task it reads; this read is people's.
      expect((await api(agents.member, "GET", path(r, `/tasks/${t.id}/test-versions`))).code).toBe("person_only");
    });
  });

  /**
   * `seeded`, with the room public and its release on: the live release served on the default host, the preview slot serving
   * the served preview, an earlier preview build of the task replaced, and a person who reads only their own tasks, the
   * task's reviewer.
   */
  async function liveRoom() {
    const seed = await seeded();
    const { r, t, preview, live } = seed;
    const older = `rel_${"b8".repeat(16)}`;
    const olderBuild = `bld_${"c9".repeat(16)}`;
    // Reads only its own tasks: the reviewer of the task, so it's listed that task's release, but not the room's numbers.
    const own: Who = { id: `${r.member.id}_own`, org: r.member.org };
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `pub_${crypto.randomUUID().replace(/-/g, "")}`);
      sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
      sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 1, 0, ?, 1, 1)", r.owner.id);
      // The live release's marker came back, and the room's default host serves its script.
      sql.exec("UPDATE release SET state = 'served' WHERE id = ?", live);
      sql.exec("INSERT INTO serve_state (host, kind, label, label_current, release_id, script_name, version, updated_at) VALUES ('trdlabel.trd.example', 'default', 'trdlabel', 1, ?, ?, 1, 1)", live, `trdlabel.${live}`);
      // An earlier preview build of the task, replaced: the preview slot serves the newer one.
      sql.exec("INSERT INTO app_label (label, kind, created_at) VALUES ('trdpv', 'preview', 1)");
      sql.exec("INSERT INTO release (id, seq, commit_sha, task_id, state, label, config_version, release_epoch, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, served_at, updated_at) VALUES (?, 4, ?, ?, 'replaced', 'trdpv', 1, 0, ?, ?, ?, 1, ?, 1, 2, 2)", older, MERGE_SHA, t.id, `trdpv.${older}`, older, r.owner.id, r.owner.id);
      sql.exec("INSERT INTO release_environment (release_id, environment) VALUES (?, 'preview')", older);
      sql.exec("INSERT INTO release_build (release_id, build_id, tree_sha, form_version) VALUES (?, ?, ?, 'v1')", older, olderBuild, MERGE_SHA);
      sql.exec("UPDATE release SET label = 'trdpv', script_name = ? WHERE id = ?", `trdpv.${preview}`, preview);
      sql.exec("INSERT INTO preview_slot (id, label, current, default_release_id, default_version, created_at, updated_at) VALUES (?, 'trdpv', 1, ?, 1, 1, 1)", `pvw_${"ab".repeat(16)}`, preview);
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", own.id, own.org, r.owner.id);
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'own', 'all', 'all', 'when_named', ?, 1)", own.id, r.owner.id);
      sql.exec("UPDATE task SET reviewer_id = ? WHERE id = ?", own.id, t.id);
    });
    return { ...seed, older, olderBuild, own };
  }

  it("numbers releases only for whoever sees the whole room, and says which release is live and which preview build serves now", async () => {
    const { r, t, preview, build, live, other, older, olderBuild, own } = await liveRoom();
    await withReleases(async () => {
      const shown = (v: any) => [v.kind, v.release_id, v.build_id ?? null, v.number ?? null, v.live ?? null, v.serving ?? null];
      const read = await api(r.member, "GET", path(r, `/tasks/${t.id}/test-versions`));
      expect(read.status, read.text).toBe(200);
      expect(read.body.versions.filter((v: any) => v.release_id).map(shown)).toEqual([
        ["preview", older, olderBuild, null, null, false],
        ["preview", preview, build, null, null, true],
        ["release", live, null, 2, true, null],
        ["release", other, null, 1, false, null],
      ]);
      // A caller listed only its own tasks' releases gets no number, so no gap counts a release hidden from it.
      const narrow = await api(own, "GET", path(r, `/tasks/${t.id}/test-versions`));
      expect(narrow.status, narrow.text).toBe(200);
      expect(narrow.body.versions.filter((v: any) => v.kind === "release").map(shown)).toEqual([["release", live, null, null, true, null]]);
      expect(narrow.text).not.toContain(other);
      // The guest named tester still gets the previews, with whether each serves, and no release.
      const guest = await api(r.guest, "GET", path(r, `/tasks/${t.id}/test-versions`));
      expect(guest.body.versions.filter((v: any) => v.release_id).map(shown)).toEqual([
        ["preview", older, olderBuild, null, null, false],
        ["preview", preview, build, null, null, true],
      ]);
      // Agents still get no previews: the read stays people's.
      expect((await api(agents.member, "GET", path(r, `/tasks/${t.id}/test-versions`))).code).toBe("person_only");
      // Once the room's release is off, nothing is said live.
      await inRoom(r.id, (sql) => sql.exec("UPDATE release_config SET enabled = 0"));
      const off = await api(r.member, "GET", path(r, `/tasks/${t.id}/test-versions`));
      expect(off.body.versions.filter((v: any) => v.kind === "release").map((v: any) => v.live)).toEqual([false, false]);
    });
  });

  it("says no release is live while the content domain's stop reads stopped, or can't be read", async () => {
    const { r, t, live, other } = await liveRoom();
    const lives = async () => {
      const read = await api(r.member, "GET", path(r, `/tasks/${t.id}/test-versions`));
      expect(read.status, read.text).toBe(200);
      return read.body.versions.filter((v: any) => v.kind === "release").map((v: any) => [v.release_id, v.live]);
    };
    await withReleases(async () => {
      expect(await lives()).toEqual([[live, true], [other, false]]);
      await moderation().fetch("https://do/content-stop");
      await inModeration((sql) => void sql.exec("INSERT INTO content_stop (singleton, stopped, reason, at, version, updated_at) VALUES (1, 1, 'illegal', 1, 1, 1) ON CONFLICT (singleton) DO UPDATE SET stopped = 1, reason = 'illegal', at = 1, version = version + 1"));
      try {
        expect(await lives()).toEqual([[live, false], [other, false]]);
      } finally {
        await inModeration((sql) => void sql.exec("UPDATE content_stop SET stopped = 0, reason = NULL, at = NULL, version = version + 1"));
      }
      await inModeration((sql) => void sql.exec("CREATE TABLE IF NOT EXISTS test_stop_unreadable (x INTEGER)"));
      try {
        expect(await lives()).toEqual([[live, false], [other, false]]);
      } finally {
        await inModeration((sql) => void sql.exec("DROP TABLE IF EXISTS test_stop_unreadable"));
      }
      expect(await lives()).toEqual([[live, true], [other, false]]);
    });
  });

  it("asks outside the room only for a caller it answers, and the stop only when a release it lists could be live", async () => {
    const { r, t, hidden } = await liveRoom();
    await inRoom(r.id, (sql) => void sql.exec("CREATE TABLE test_versions_outside_reads (what TEXT)"));
    await inModeration((sql) => void sql.exec("CREATE TABLE IF NOT EXISTS test_stop_reads (n INTEGER)"));
    const stops = () => inModeration((sql) => sql.exec("SELECT count(*) AS n FROM test_stop_reads").one().n as number);
    const outside = () => inRoom(r.id, (sql) => sql.exec("SELECT count(*) AS n FROM test_versions_outside_reads").one().n as number);
    const read = (who: Who, taskId = t.id) => api(who, "GET", path(r, `/tasks/${taskId}/test-versions`));
    try {
      await withReleases(async () => {
        // Control: a member listed the live release, so the switches are read and the stop is asked once.
        const before = await stops();
        expect((await read(r.member)).status).toBe(200);
        expect([await outside(), await stops()]).toEqual([1, before + 1]);
        // Refused before the switches, managed repositories or the stop are read: an agent, a task the caller can't
        // read, a task that doesn't exist, and someone outside the room.
        expect((await read(agents.member)).code).toBe("person_only");
        expect((await read(r.guest, hidden.id)).code).toBe("task_not_found");
        expect((await read(r.member, `tsk_${"0".repeat(32)}`)).code).toBe("task_not_found");
        expect((await read(r.outsider)).code).toBe("workspace_not_found");
        expect([await outside(), await stops()]).toEqual([1, before + 1]);
        // A guest named tester is answered, but listReleases doesn't let it in, so the stop isn't asked.
        const guest = await read(r.guest);
        expect(guest.status, guest.text).toBe(200);
        expect([await outside(), await stops()]).toEqual([2, before + 1]);
        // Newer preview attempts push the room's production releases out of what the read looks at: no release row, and
        // the stop isn't asked, though the room could still be serving one.
        await inRoom(r.id, (sql) => {
          sql.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 500)
            INSERT INTO release (id, commit_sha, task_id, state, label, config_version, release_epoch, requested_by, requested_at, updated_at)
            SELECT 'rel_' || printf('%032x', 4096 + i), ?, ?, 'awaiting_approval', 'trdpv', 1, 0, ?, 1, 1 FROM n`, MERGE_SHA, t.id, r.owner.id);
          sql.exec("INSERT INTO release_environment (release_id, environment) SELECT id, 'preview' FROM release WHERE seq > 4");
        });
        const pushed = await read(r.member);
        expect(pushed.status, pushed.text).toBe(200);
        expect(pushed.body.versions.some((v: any) => v.kind === "release")).toBe(false);
        expect([await outside(), await stops()]).toEqual([3, before + 1]);
      });
    } finally {
      await inModeration((sql) => void sql.exec("DROP TABLE IF EXISTS test_stop_reads"));
    }
  });

  it("lists only the submissions getTask lists to a caller with a narrow artifact view", async () => {
    const { r, t } = await seeded();
    const narrow: Who = { id: `${r.member.id}_narrow`, org: r.member.org };
    await inRoom(r.id, (sql) => {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", narrow.id, narrow.org, r.owner.id);
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'own', 'all', 'when_named', ?, 1)", narrow.id, r.owner.id);
      sql.exec("INSERT INTO submission (task_id, submission_no, task_version, note, commit_sha, submitted_by, submitted_org, created_at) VALUES (?, 3, 1, NULL, ?, ?, ?, 1)", t.id, "d4".repeat(20), narrow.id, narrow.org);
    });
    const task = await api(narrow, "GET", path(r, `/tasks/${t.id}`));
    expect(task.status, task.text).toBe(200);
    expect(task.body.submissions.map((x: any) => x.submission_no)).toEqual([3]);
    const read = await api(narrow, "GET", path(r, `/tasks/${t.id}/test-versions`));
    expect(read.status, read.text).toBe(200);
    expect(read.body.versions.filter((v: any) => v.kind === "commit" || v.kind === "submission")).toEqual([
      { kind: "commit", commit_sha: "d4".repeat(20), commit_match: "submission", submission_no: 3, current: false },
      { kind: "commit", commit_sha: MERGE_SHA, commit_match: "merge", current: false },
      { kind: "submission", submission_no: 3, current: false },
    ]);
    expect(read.text).not.toContain(SHA);
    expect(read.text).not.toContain(OTHER_SHA);
  });

  it("hides previews and releases while release is switched off, and the task from whoever can't read its reports", async () => {
    const { r, t, hidden } = await seeded();
    const read = await api(r.member, "GET", path(r, `/tasks/${t.id}/test-versions`));
    expect(read.status, read.text).toBe(200);
    expect(read.body.versions.map((v: any) => v.kind)).toEqual(["commit", "commit", "commit", "submission", "submission"]);
    // The served preview is still the task's current target, as its status reads it, so nothing listed here is marked current.
    expect(read.body.versions.some((v: any) => v.current)).toBe(false);
    expect((await api(r.guest, "GET", path(r, `/tasks/${hidden.id}/test-versions`))).code).toBe("task_not_found");
    expect((await api(r.guest, "GET", path(r, `/tasks/tsk_${"0".repeat(32)}/test-versions`))).code).toBe("task_not_found");
    expect((await api(r.outsider, "GET", path(r, `/tasks/${t.id}/test-versions`))).code).toBe("workspace_not_found");
  });
});
