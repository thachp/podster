import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";
import { recordMerges, syncBranch } from "./release-moves";
import { fakeIds } from "./fake-ids";

// M6 step 6, 6f: a person approves or declines a release awaiting approval (`approveRelease`, `declineRelease`), the
// second half of ADR 0010's "a `deploy_release` command, then a person's approval". Approval reads every outside fact
// again for itself, runs core's whole recheck, and queues the release for the driver only when every check holds;
// a fact read and failing ends the release `failed` with its code, and one that couldn't be read writes nothing.
// Before a release is queued, its label's row is in D1's lookup table and its default host has a serve row with no
// script. Declining needs no gate.
//
// Each room's provider is switched off, so the gate on the release path is open, except in the gate's own test.

const BINDINGS = env as any;
const FAKE = JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { domain: string };
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[]; departure?: object };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 }, ...(who.departure ? { departure: who.departure } : {}) };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `ra-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());
const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inModeration = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

/** Release switched on for the test Worker, as no deployment is, while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_releases_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_releases_on").run(); }
}

/** An agent, registered once: it never approves, refused by its kind before the room is asked. */
const AGENT: Who = { id: "agt_ra_agent", org: "org_ra_agents", kind: "agent" };
/** Agents placed in a room to read its app variables: a member with the Member preset, one with the Guest preset, an admin, and one here through a public claim. */
const ENV_AGENTS = {
  member: { id: "agt_ra_env_member", org: AGENT.org, kind: "agent" } as Who,
  guestPreset: { id: "agt_ra_env_guestp", org: AGENT.org, kind: "agent" } as Who,
  admin: { id: "agt_ra_env_admin", org: AGENT.org, kind: "agent" } as Who,
  claimed: { id: "agt_ra_env_claim", org: AGENT.org, kind: "agent" } as Who,
};

const SHA = "a7".repeat(20);
const REPO_ID = fakeIds("release-approval").id(0);
const TASK = "tsk_ra_1";
const T = 1_800_000_000_000;
let rooms = 0;
/** Every room a test made, quieted after each test. */
const made: string[] = [];

type Room = { room: string; owner: Who; admin: Who; requester: Who; org: string; release: string; label: string };
/**
 * A public room where a release may be approved: release on at version 3 and epoch 2, a ready repository, a member
 * holding a `deploy` grant the owner gave, a completed task whose reviewed commit Podster's merge confirmed, and a
 * release of it that member asked for, through the route, awaiting approval. Its label isn't in D1's lookup table yet.
 * The room's provider is switched off. `requesterRole` makes the one who asks an admin, to approve their own.
 */
async function room(opts: { org?: string; admin?: string; requesterRole?: "member" | "admin"; envVersion?: number; before?: (sql: any) => void } = {}): Promise<Room> {
  const n = ++rooms;
  const org = opts.org ?? `org_ra_${n}`;
  const owner: Who = { id: `per_ra_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Release approval" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  const requester: Who = { id: `per_ra_req_${n}`, org };
  const admin: Who = { id: opts.admin ?? `per_ra_adm_${n}`, org };
  await inRoom(id, (sql) => {
    for (const [who, role] of [[requester, opts.requesterRole ?? "member"], [admin, "admin"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, org, role, owner.id);
    sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `ra-${n}`);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podsterx/approval', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO_ID, owner.id);
    sql.exec("INSERT INTO provider_grant (id, principal_id, provider, provider_repo_id, action, delegated_by, created_at) VALUES ('pgr_ra', ?, 'github', ?, 'deploy', ?, 1)", requester.id, REPO_ID, owner.id);
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Ship it', 'x', ?, ?, 'completed', 1, 1, 1)", TASK, requester.id, admin.id);
    sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES (?, ?, 7, 1, 'succeeded', ?, 1, 1, ?, 1, 1)", TASK, REPO_ID, SHA, admin.id);
    recordMerges(sql);
    sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 3, 2, ?, 1, 1)", owner.id);
    sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
    // The app's plain variables (decision 277), set before the release is asked for, at this version.
    if (opts.envVersion !== undefined) {
      sql.exec("INSERT INTO app_env (name, kind, plain_value, preview_mode, change_no, set_by, updated_at) VALUES ('SHOP_TZ', 'plain', 'UTC', 'same', 1, ?, 1)", owner.id);
      sql.exec("INSERT INTO app_env_state (singleton, version) VALUES (1, ?)", opts.envVersion);
    }
    opts.before?.(sql);
  });
  await syncBranch(id);
  // The room's alarms are the test's from here on.
  await manualAlarms(stub(id));
  const asked = await switchedOn(() => api(requester, "POST", `/v1/workspaces/${id}/releases`, { task_id: TASK, commit_sha: SHA }));
  expect(asked.status, asked.text).toBe(200);
  const [{ label }] = await all(id, "SELECT label FROM release WHERE id = ?", asked.body.id);
  return { room: id, owner, admin, requester, org, release: asked.body.id, label };
}

const path = (r: Room, verb: "approve" | "decline", release = r.release) => `/v1/workspaces/${r.room}/releases/${release}/${verb}`;
const approve = (r: Room, who: Who = r.owner, idempotencyKey?: string) => switchedOn(() => api(who, "POST", path(r, "approve"), undefined, idempotencyKey));
const decline = (r: Room, who: Who = r.owner, idempotencyKey?: string) => switchedOn(() => api(who, "POST", path(r, "decline"), undefined, idempotencyKey));
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const releaseRow = (r: Room) => inRoom(r.room, (sql) => sql.exec("SELECT state, approved_by, approved_at, declined_by, declined_at, failure_code, finished_at FROM release WHERE id = ?", r.release).one());
/** The label's row in D1's lookup table, if any. */
const indexRow = (label: string) => BINDINGS.DB.prepare("SELECT label, workspace_id, created_at FROM app_label_index WHERE label = ?").bind(label).first();
/** Everything the room could write, so a refusal can be shown to have written nothing in the room. */
const everything = (r: Room) => inRoom(r.room, (sql) => JSON.stringify(["release", "app_label", "audit_event", "event", "outbox", "serve_state", "serve_apply", "script_delete", "unpublish", "release_job"].map((table) => sql.exec(`SELECT * FROM ${table}`).toArray())));
const recipients = async (r: Room, type: string) => {
  const [event] = await all(r.room, "SELECT id FROM event WHERE type = ? AND subject_id = ?", type, r.release);
  return (await all(r.room, "SELECT recipient_principal_id AS who FROM outbox WHERE event_id = ? ORDER BY who", event.id)).map((o: any) => o.who);
};
/** The operators' finding that a label's lookup row is another room's, if they were told. */
const finding = (label: string) => inModeration((sql) => sql.exec("SELECT code, subject FROM takedown_finding WHERE code = 'app_label_taken' AND subject = ?", label).toArray());
const departs = (who: Who) => api({ ...who, departure: { person: who.id, org: who.org, left_at: Date.now() } }, "POST", "/v1/org-departures", {});
/** The content domain's stop, set or cleared in its home, the Moderation object. */
async function stop(stopped: boolean) {
  await moderation().fetch("https://do/content-stop");
  await inModeration((s) => void s.exec(
    "INSERT INTO content_stop (singleton, stopped, reason, at, version, updated_at) VALUES (1, ?, ?, ?, 1, 1) ON CONFLICT (singleton) DO UPDATE SET stopped = excluded.stopped, reason = excluded.reason, at = excluded.at, version = version + 1",
    stopped ? 1 : 0, stopped ? "illegal" : null, stopped ? 1 : null,
  ));
}

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_ra_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  for (const agent of [AGENT, ...Object.values(ENV_AGENTS)]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("approving a release (M6 step 6, 6f)", () => {
  it("queues it for the driver once every check holds, with the app's address made first", async () => {
    const r = await room();
    // An agent holding the admin role, which must hear nothing of it.
    await inRoom(r.room, (s) => void s.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", AGENT.id, AGENT.org, r.owner.id));
    expect(await indexRow(r.label)).toBeNull();
    const answer = await approve(r);
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).toEqual({
      id: r.release, commit_sha: SHA, environment: "production", state: "queued", requested_by: r.requester.id, requested_at: T,
      approved_by: r.owner.id, approved_at: T, declined_by: null, declined_at: null, result_url: null, failure_code: null, finished_at: null, rollback_to: null,
    });
    // The address: the label's lookup row, this room's, recorded in the room; and the default host's serve row, which
    // names no script, so it serves nothing.
    expect(await indexRow(r.label)).toEqual({ label: r.label, workspace_id: r.room, created_at: T });
    expect(await all(r.room, "SELECT indexed_at FROM app_label WHERE label = ?", r.label)).toEqual([{ indexed_at: T }]);
    expect(await all(r.room, "SELECT host, kind, label, release_id, script_name, version, closed FROM serve_state")).toEqual([
      { host: `${r.label}.${FAKE.domain}`, kind: "default", label: null, release_id: null, script_name: null, version: 1, closed: 0 },
    ]);
    // On the trail: the approval by the owner, told to the other people who may approve and to whoever asked; never
    // to the agent, and never to the owner, who did it.
    const audited = await all(r.room, "SELECT actor_id, action, target_id, prior_json, new_json FROM audit_event WHERE action = 'release.approved'");
    expect(audited).toEqual([{ actor_id: r.owner.id, action: "release.approved", target_id: r.release, prior_json: '{"state":"awaiting_approval"}', new_json: '{"state":"queued"}' }]);
    expect(await recipients(r, "release.approved")).toEqual([r.admin.id, r.requester.id].sort());
    // The job owns it now: its recheck takes it up, and holds.
    const pass = await switchedOn(() => stub(r.room).fetch("https://do/internal/release-recheck", { method: "POST", body: JSON.stringify({ release_id: r.release }) }).then((res: Response) => res.json()));
    expect(pass).toEqual({ release_id: r.release, state: "queued", rechecked: true, reason: null });
    // It is no longer offered for approval.
    expect((await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.room}/release-approvals`))).body).toEqual({ releases: [], more: false });
  });

  it("lets a person who may approve approve their own request, as ruled", async () => {
    const r = await room({ requesterRole: "admin" });
    const answer = await approve(r, r.requester);
    expect([answer.status, answer.body?.state, answer.body?.approved_by], answer.text).toEqual([200, "queued", r.requester.id]);
    expect(await recipients(r, "release.approved")).toEqual([r.admin.id, r.owner.id].sort());
  });

  it("answers a retry with the same key as the first time, writing nothing more", async () => {
    const r = await room();
    const first = await approve(r, r.owner, "ra-same");
    const after = await everything(r);
    const again = await approve(r, r.owner, "ra-same");
    expect(again.body).toEqual(first.body);
    expect(await everything(r)).toBe(after);
    // A new key: the release isn't awaiting approval any more.
    expect(refused(await approve(r))).toEqual([409, "invalid_transition"]);
  });

  it("gives a stored answer back only to someone who may still approve, by what was read for that retry", async () => {
    const r = await room();
    const first = await approve(r, r.admin, "ra-replay");
    expect(first.status, first.text).toBe(200);
    // Demoted, then the same request again under the same key.
    await inRoom(r.room, (s) => void s.exec("UPDATE member SET role = 'member' WHERE principal_id = ?", r.admin.id));
    const before = await everything(r);
    const replay = await approve(r, r.admin, "ra-replay");
    expect(refused(replay)).toEqual([403, "not_allowed"]);
    expect(replay.text).not.toContain(r.release);
    expect(await everything(r)).toBe(before);
    // An admin again, but their own record now says they left their organization: refused by that, too.
    await inRoom(r.room, (s) => void s.exec("UPDATE member SET role = 'admin' WHERE principal_id = ?", r.admin.id));
    await departs(r.admin);
    expect(refused(await approve(r, r.admin, "ra-replay"))).toEqual([403, "not_allowed"]);
    expect(await everything(r)).toBe(before);
  });

  it("refuses a replay whose approver's own record can't answer, writing nothing", async () => {
    const r = await room({ admin: `per_unavailable_ra_${rooms + 1}` });
    // Test builds: a person whose ID has this prefix has a `Principal` that doesn't answer the departure question,
    // so their own first approval is undecided too.
    const before = await everything(r);
    expect(refused(await approve(r, r.admin, "ra-silent"))).toEqual([503, "standing_unknown"]);
    expect(await everything(r)).toBe(before);
    // The owner approves; a replay of that answer under the owner's key still asks the owner's record.
    const first = await approve(r, r.owner, "ra-owner");
    expect(first.body.state).toBe("queued");
    expect((await approve(r, r.owner, "ra-owner")).body).toEqual(first.body);
  });
});

describe("who may approve or decline", () => {
  it("only the room's owner or an admin, as a person, still in their organization", async () => {
    for (const verb of ["approve", "decline"] as const) {
      const cases: [string, (r: Room) => unknown, (r: Room) => Who, [number, string]][] = [
        ["the member who asked", () => undefined, (r) => r.requester, [403, "not_allowed"]],
        ["an agent holding the admin role", (r) => inRoom(r.room, (s) => void s.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", AGENT.id, AGENT.org, r.owner.id)), () => AGENT, [403, "not_allowed"]],
        ["an admin removed from the room", (r) => inRoom(r.room, (s) => void s.exec("UPDATE member SET revoked_at = 1 WHERE principal_id = ?", r.admin.id)), (r) => r.admin, [403, "access_revoked"]],
        ["an admin who left their organization", (r) => departs(r.admin), (r) => r.admin, [403, "not_allowed"]],
      ];
      for (const [why, change, who, want] of cases) {
        const r = await room();
        await change(r);
        const before = await everything(r);
        const answer = await (verb === "approve" ? approve : decline)(r, who(r));
        expect(refused(answer), `${verb}: ${why}: ${answer.text}`).toEqual(want);
        // Closed bodies (architect 2026-12-13): an approval with a field it doesn't take is answered the same.
        if (verb === "approve") expect(refused(await switchedOn(() => api(who(r), "POST", path(r, "approve"), { bogus: true }))), `${why}: extra`).toEqual(want);
        expect(await everything(r), `${verb}: ${why}`).toBe(before);
      }
    }
  });

  it("reads the approver's own record before anything else outside the room, and writes nothing to D1 for one who left", async () => {
    for (const [why, admin, change, want] of [
      ["left their organization", undefined, (r: Room) => departs(r.admin), [403, "not_allowed"]],
      ["their record doesn't answer", `per_unavailable_ra_s5_${rooms + 1}`, async () => undefined, [503, "standing_unknown"]],
    ] as const) {
      const r = await room({ admin });
      await change(r);
      // Test builds: each round of the release's outside reads, which apply the deployment's setting and the
      // organization's switch, is counted here.
      await inRoom(r.room, (s) => void s.exec("CREATE TABLE test_release_reads_seen (release_id TEXT)"));
      const before = await everything(r);
      expect(refused(await approve(r, r.admin)), why).toEqual(want);
      expect(await all(r.room, "SELECT * FROM test_release_reads_seen"), why).toEqual([]);
      expect(await indexRow(r.label), why).toBeNull();
      expect(await everything(r), why).toBe(before);
      // The control: the owner's approval makes those reads.
      expect((await approve(r)).body.state, why).toBe("queued");
      expect(await all(r.room, "SELECT release_id FROM test_release_reads_seen"), why).toEqual([{ release_id: r.release }]);
    }
  });

  it("refuses a decline whose decider's own record can't answer, writing nothing", async () => {
    const r = await room({ admin: `per_unavailable_ra_dec_${rooms + 1}` });
    const before = await everything(r);
    expect(refused(await decline(r, r.admin))).toEqual([503, "standing_unknown"]);
    expect(await everything(r)).toBe(before);
  });

  it("refuses a release that isn't awaiting approval, or that the room doesn't have", async () => {
    const r = await room();
    await inRoom(r.room, (s) => void s.exec("UPDATE release SET state = 'declined', declined_by = ?, declined_at = 1 WHERE id = ?", r.owner.id, r.release));
    const before = await everything(r);
    expect(refused(await approve(r))).toEqual([409, "invalid_transition"]);
    expect(refused(await switchedOn(() => api(r.owner, "POST", path(r, "approve"), { bogus: true })))).toEqual([409, "invalid_transition"]);
    expect(refused(await decline(r))).toEqual([409, "invalid_transition"]);
    const missing = `rel_${"0".repeat(32)}`;
    expect(refused(await switchedOn(() => api(r.owner, "POST", path(r, "approve", missing))))).toEqual([404, "not_found"]);
    expect(refused(await switchedOn(() => api(r.owner, "POST", path(r, "decline", "rel_notone"))))).toEqual([404, "not_found"]);
    expect(await everything(r)).toBe(before);
  });

  it("isn't there while release is switched off for the deployment: answered as an unknown route, writing nothing", async () => {
    const r = await room();
    const before = await everything(r);
    for (const verb of ["approve", "decline"] as const) {
      const real = await api(r.owner, "POST", path(r, verb), {});
      const unknown = await api(r.owner, "POST", `${path(r, verb)}x`, {});
      expect([real.status, real.code], verb).toEqual([404, "not_found"]);
      expect([real.status, real.text], verb).toEqual([unknown.status, unknown.text]);
    }
    expect(await everything(r)).toBe(before);
  });
});

describe("approval reads every outside fact again, and runs core's whole recheck", () => {
  // One test per fact, each with its own room: as one test the eleven rooms ran past two thirds of the test's bound on
  // a slow runner (CI run 49149161682).
  const cases: [string, (r: Room) => Promise<unknown>, string][] = [
    // Each of these was read and held when the release was asked for.
    ["the requester has left their organization", (r) => departs(r.requester), "requester_lost_authority"],
    ["the requester's grant was revoked", (r) => inRoom(r.room, (s) => void s.exec("UPDATE provider_grant SET revoked_at = 1")), "requester_lost_authority"],
    ["the organization's provisioning delegation was taken back", (r) => inRoom(r.room, (s) => { s.exec("CREATE TABLE test_release_delegation_answer (answer TEXT)"); s.exec("INSERT INTO test_release_delegation_answer (answer) VALUES (?)", '{"granted":false}'); }), "release_not_delegated"],
    ["the room was made private", (r) => inRoom(r.room, (s) => void s.exec("UPDATE workspace SET visibility = 'private'")), "release_needs_public_room"],
    // Archived and suspended by direct writes, which move no epoch, so the recheck itself is what refuses.
    ["the room was archived", (r) => inRoom(r.room, (s) => void s.exec("UPDATE workspace SET status = 'archived'")), "workspace_archived"],
    ["the app was suspended by an operator", (r) => inRoom(r.room, (s) => void s.exec("UPDATE app_label SET suspended_at = 1, suspension_reason = 'abuse' WHERE label = ?", r.label)), "app_suspended"],
    ["the repository's link isn't ready", (r) => inRoom(r.room, (s) => void s.exec("UPDATE repo_link SET status = 'degraded'")), "repo_not_ready"],
    ["the room now requires a person as reviewer", (r) => inRoom(r.room, (s) => { s.exec("UPDATE workspace SET require_person_review = 1"); s.exec("UPDATE task_change SET reviewer_id = 'agt_ra_reviewer'"); }), "reviewer_rule_changed"],
    // The release's configuration version and epoch must still be the room's current ones.
    ["the room's release configuration changed", (r) => inRoom(r.room, (s) => void s.exec("UPDATE release_config SET version = 4")), "release_config_changed"],
    ["the release's epoch isn't the room's", (r) => inRoom(r.room, (s) => void s.exec("UPDATE release SET release_epoch = 3 WHERE id = ?", r.release)), "release_epoch_moved"],
    // Issue 835: another task merged on the Release branch between the request and the approval, so this release would
    // omit it. A release of the newer merge is asked for instead.
    ["a newer merge on the Release branch", (r) => inRoom(r.room, (s) => void s.exec("INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES ('release', ?, 'merge', 'tsk_ra_newer', 2)", "9d".repeat(20))), "release_candidate_stale"],
  ];
  it.each(cases)("ends the release failed with its code when a fact read now fails, told to people only: %s", async (why, change, code) => {
    const r = await room();
    await inRoom(r.room, (s) => void s.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", AGENT.id, AGENT.org, r.owner.id));
    await change(r);
    const answer = await approve(r);
    expect([answer.status, answer.body?.state, answer.body?.failure_code, answer.body?.approved_by], `${why}: ${answer.text}`).toEqual([200, "failed", code, null]);
    expect(await releaseRow(r), why).toMatchObject({ state: "failed", failure_code: code, finished_at: T, approved_by: null });
    // Nothing queued and nothing toward serving it.
    expect(await all(r.room, "SELECT * FROM serve_state"), why).toEqual([]);
    expect(await all(r.room, "SELECT action FROM audit_event WHERE action = 'release.approved'"), why).toEqual([]);
    // Told to the people who may approve, and to whoever asked; not to the agent.
    expect(await recipients(r, "release.failed"), why).toEqual([r.admin.id, r.requester.id].sort());
  });

  it("fails it while the whole content domain is stopped, which the request never read", async () => {
    const r = await room();
    try {
      await stop(true);
      const answer = await approve(r);
      expect([answer.body?.state, answer.body?.failure_code], answer.text).toEqual(["failed", "release_stopped"]);
    } finally { await stop(false); }
  });

  it("decides nothing, and writes nothing in the room, when a fact can't be read and nothing read fails", async () => {
    // The stop unreadable.
    const r = await room();
    const before = await everything(r);
    await moderation().fetch("https://do/content-stop");
    try {
      await inModeration((s) => void s.exec("CREATE TABLE test_stop_unreadable (x INTEGER)"));
      expect(refused(await approve(r))).toEqual([503, "standing_unknown"]);
    } finally { await inModeration((s) => void s.exec("DROP TABLE IF EXISTS test_stop_unreadable")); }
    expect(await everything(r)).toBe(before);
    expect(await releaseRow(r)).toMatchObject({ state: "awaiting_approval", approved_by: null });
    // The control: readable again, and the same release is approved.
    expect((await approve(r)).body.state).toBe("queued");

    // The requester's own record not answering, and the organization's delegation not a yes or a no.
    for (const which of ["requester", "delegation"] as const) {
      const q = await room();
      if (which === "requester") {
        const silent = `per_unavailable_ra_req_${rooms}`;
        await inRoom(q.room, (s) => {
          s.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", silent, q.org, q.owner.id);
          s.exec("UPDATE release SET requested_by = ? WHERE id = ?", silent, q.release);
          s.exec("UPDATE provider_grant SET principal_id = ?", silent);
        });
      } else {
        await inRoom(q.room, (s) => { s.exec("CREATE TABLE test_release_delegation_answer (answer TEXT)"); s.exec("INSERT INTO test_release_delegation_answer (answer) VALUES ('{}')"); });
      }
      const qBefore = await everything(q);
      expect(refused(await approve(q)), which).toEqual([503, "standing_unknown"]);
      expect(await everything(q), which).toBe(qBefore);
    }
  });

  it("fails it on a fact that was read even while another couldn't be", async () => {
    const r = await room();
    await inRoom(r.room, (s) => void s.exec("UPDATE workspace SET visibility = 'private'"));
    await moderation().fetch("https://do/content-stop");
    try {
      await inModeration((s) => void s.exec("CREATE TABLE test_stop_unreadable (x INTEGER)"));
      const answer = await approve(r);
      expect([answer.body?.state, answer.body?.failure_code], answer.text).toEqual(["failed", "release_needs_public_room"]);
    } finally { await inModeration((s) => void s.exec("DROP TABLE IF EXISTS test_stop_unreadable")); }
  });
});

describe("the app's address", () => {
  it("refuses for good, telling operators, while the label's lookup row names another room; never replaced", async () => {
    const r = await room();
    await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, 'ws_ra_someone_else', 1)").bind(r.label).run();
    const before = await everything(r);
    expect(refused(await approve(r))).toEqual([409, "release_label_taken"]);
    expect(await everything(r)).toBe(before);
    expect(await indexRow(r.label)).toEqual({ label: r.label, workspace_id: "ws_ra_someone_else", created_at: 1 });
    expect(await finding(r.label)).toEqual([{ code: "app_label_taken", subject: r.label }]);
    // The control: once the row is gone, the same release is approved, and the row is this room's.
    await BINDINGS.DB.prepare("DELETE FROM app_label_index WHERE label = ?").bind(r.label).run();
    expect((await approve(r)).body.state).toBe("queued");
    expect(await indexRow(r.label)).toMatchObject({ workspace_id: r.room });
  });

  it("waits, writing nothing in the room, while D1 can't be written", async () => {
    const r = await room();
    const create = (BINDINGS.TEST_D1_SCHEMA as string).split(";").map((x) => x.trim()).filter((x) => /^(CREATE TABLE\s+app_label_index|ALTER TABLE\s+app_label_index)\b/i.test(x));
    expect(create).toHaveLength(2);
    const kept = (await BINDINGS.DB.prepare("SELECT * FROM app_label_index").all()).results;
    const before = await everything(r);
    await BINDINGS.DB.prepare("DROP TABLE app_label_index").run();
    try {
      expect(refused(await approve(r))).toEqual([503, "release_address_pending"]);
    } finally {
      for (const statement of create) await BINDINGS.DB.prepare(statement).run();
      for (const row of kept as any[]) await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at, approved_at) VALUES (?, ?, ?, ?)").bind(row.label, row.workspace_id, row.created_at, row.approved_at).run();
    }
    expect(await everything(r)).toBe(before);
    expect(await all(r.room, "SELECT indexed_at FROM app_label")).toEqual([{ indexed_at: null }]);
    expect((await approve(r)).body.state).toBe("queued");
  });

  it("answers release_not_available, writing nothing in the room, where no content domain is configured", async () => {
    const r = await room();
    await inRoom(r.room, (s) => void s.exec("CREATE TABLE test_content_domain_unset (x INTEGER)"));
    const before = await everything(r);
    expect(refused(await approve(r))).toEqual([409, "release_not_available"]);
    expect(await everything(r)).toBe(before);
    expect(await all(r.room, "SELECT indexed_at FROM app_label")).toEqual([{ indexed_at: null }]);
  });

  describe("an earlier address, from a label an unpublish retired", () => {
    /** A room whose earlier default host, `old`, was taken down at version 4, and whatever its applier says of it. */
    async function earlier(apply: string | null) {
      const r = await room();
      const oldLabel = `raold${rooms}`;
      const old = `${oldLabel}.${FAKE.domain}`;
      await inRoom(r.room, (s) => {
        s.exec("INSERT INTO app_label (label, current, retired_at, created_at, indexed_at) VALUES (?, NULL, 1, 1, 1)", oldLabel);
        s.exec("INSERT INTO serve_state (host, kind, version, updated_at) VALUES (?, 'default', 4, 1)", old);
        if (apply) s.exec(apply, ...[old, `${oldLabel}.rel_${"1".repeat(32)}`].slice(0, apply.split("?").length - 1));
      });
      return { r, old };
    }
    const STILL_SERVING = "INSERT INTO serve_apply (host, applied_version, applied_script, applied_at, updated_at) VALUES (?, 3, ?, 1, 1)";

    it("waits while it may still serve something, writing nothing", async () => {
      const { r } = await earlier(STILL_SERVING);
      const before = await everything(r);
      expect(refused(await approve(r))).toEqual([503, "release_address_pending"]);
      expect(await everything(r)).toBe(before);
    });

    it("counts it down when the applier confirmed it, when the provider refused that version, or when no applier ever wrote it", async () => {
      for (const [why, apply] of [
        ["applied, with nothing served", "INSERT INTO serve_apply (host, applied_version, applied_script, applied_at, updated_at) VALUES (?, 4, NULL, 1, 1)"],
        ["refused at that version", "INSERT INTO serve_apply (host, refused_version, last_code, updated_at) VALUES (?, 4, 'host_not_this_rooms', 1)"],
        ["never written, as with no provider", null],
      ] as const) {
        const { r, old } = await earlier(apply);
        const answer = await approve(r);
        expect([answer.status, answer.body?.state], `${why}: ${answer.text}`).toEqual([200, "queued"]);
        // The new address is the room's default host; the earlier one is kept, retired, for its applier to answer for.
        expect(await all(r.room, "SELECT host, script_name FROM serve_state ORDER BY host = ?", old), why).toEqual([
          { host: `${r.label}.${FAKE.domain}`, script_name: null }, { host: old, script_name: null },
        ]);
        expect(await all(r.room, "SELECT host, retired_at FROM serve_retired"), why).toEqual([{ host: old, retired_at: T }]);
      }
    });

    it("keeps the earlier host's rows, so a write to it that lands late is still put right", async () => {
      const { r, old } = await earlier("INSERT INTO serve_apply (host, applied_version, applied_script, applied_at, updated_at) VALUES (?, 4, NULL, 1, 1)");
      expect((await approve(r)).body.state).toBe("queued");
      // The rows are still there, and the reconcile's question about the old host gets the room's answer: nothing.
      expect(await all(r.room, "SELECT host, version FROM serve_state WHERE host = ?", old)).toEqual([{ host: old, version: 4 }]);
      expect(await all(r.room, "SELECT host, applied_version FROM serve_apply WHERE host = ?", old)).toEqual([{ host: old, applied_version: 4 }]);
      // A late write landed: the room forgets it applied the host, as the reconcile does, and its applier is due for
      // it again, wanting nothing there.
      await inRoom(r.room, (s) => void s.exec("UPDATE serve_apply SET applied_version = NULL, applied_at = NULL WHERE host = ?", old));
      const due = await inRoom(r.room, (s) => s.exec("SELECT s.host, s.script_name FROM serve_state s LEFT JOIN serve_apply a ON a.host = s.host WHERE a.applied_version IS NULL OR a.applied_version != s.version ORDER BY s.host = ?", old).toArray());
      expect(due).toContainEqual({ host: old, script_name: null });
    });

    it("takes back the host it retired when the content domain is changed and changed back, inserting nothing twice", async () => {
      const r = await room();
      const here = `${r.label}.${FAKE.domain}`;
      const there = `${r.label}.changed.example`;
      /** The queued release ended, as the job would end it, and another asked for under the same label. */
      const another = async (): Promise<Room> => {
        await inRoom(r.room, (s) => void s.exec("UPDATE release SET state = 'failed', failure_code = 'release_upload_expired', finished_at = 1 WHERE state = 'queued'"));
        const asked = await switchedOn(() => api(r.requester, "POST", `/v1/workspaces/${r.room}/releases`, { task_id: TASK, commit_sha: SHA }));
        expect(asked.status, asked.text).toBe(200);
        return { ...r, release: asked.body.id };
      };
      const hosts = () => all(r.room, "SELECT s.host, s.script_name, s.version, r.host IS NOT NULL AS retired FROM serve_state s LEFT JOIN serve_retired r ON r.host = s.host ORDER BY s.host");
      expect((await approve(r)).body.state).toBe("queued");
      expect(await hosts()).toEqual([{ host: here, script_name: null, version: 1, retired: 0 }]);
      // The content domain changed: the next approval names the address on it, and the earlier one is retired.
      await inRoom(r.room, (s) => { s.exec("CREATE TABLE test_content_domain (domain TEXT)"); s.exec("INSERT INTO test_content_domain (domain) VALUES ('changed.example')"); });
      expect((await approve(await another())).body.state).toBe("queued");
      expect(await hosts()).toEqual([{ host: there, script_name: null, version: 1, retired: 0 }, { host: here, script_name: null, version: 1, retired: 1 }].sort((a, b) => (a.host < b.host ? -1 : 1)));
      // And changed back: the host on it is the room's already, retired, so it is taken back as it is, never inserted.
      await inRoom(r.room, (s) => void s.exec("DROP TABLE test_content_domain"));
      const back = await approve(await another());
      expect([back.status, back.body?.state], back.text).toEqual([200, "queued"]);
      expect(await hosts()).toEqual([{ host: there, script_name: null, version: 1, retired: 1 }, { host: here, script_name: null, version: 1, retired: 0 }].sort((a, b) => (a.host < b.host ? -1 : 1)));
      expect(await all(r.room, "SELECT COUNT(*) AS n FROM serve_retired")).toEqual([{ n: 1 }]);
    });
  });
});

describe("the labels' upkeep", () => {
  it("writes nothing to D1 while release is off, or while the gate on the release path is closed", async () => {
    const r = await room();
    // Release off for the deployment: the alarm writes nothing.
    await alarmPass(stub(r.room));
    expect(await indexRow(r.label)).toBeNull();
    expect(await all(r.room, "SELECT indexed_at FROM app_label")).toEqual([{ indexed_at: null }]);
    // Release on, and a provider configured, with the release path incomplete (a test build's closing, since the path
    // is complete): nothing either.
    await inRoom(r.room, (s) => { s.exec("DROP TABLE test_content_provider_off"); s.exec("CREATE TABLE test_release_path_incomplete (x INTEGER)"); });
    try {
      await switchedOn(() => alarmPass(stub(r.room)));
    } finally { await inRoom(r.room, (s) => { s.exec("CREATE TABLE test_content_provider_off (x INTEGER)"); s.exec("DROP TABLE test_release_path_incomplete"); }); }
    expect(await indexRow(r.label)).toBeNull();
    expect(await all(r.room, "SELECT indexed_at FROM app_label")).toEqual([{ indexed_at: null }]);
    // The control: on, with the gate open, the label is written, by the release commands' clock.
    await switchedOn(() => alarmPass(stub(r.room)));
    expect(await indexRow(r.label)).toEqual({ label: r.label, workspace_id: r.room, created_at: T });
    expect(await all(r.room, "SELECT indexed_at FROM app_label")).toEqual([{ indexed_at: T }]);
  });

  it("leaves a label unmarked, to be tried again, when D1 doesn't answer: only another room's row marks it refused", async () => {
    const r = await room();
    const create = (BINDINGS.TEST_D1_SCHEMA as string).split(";").map((x) => x.trim()).filter((x) => /^(CREATE TABLE\s+app_label_index|ALTER TABLE\s+app_label_index)\b/i.test(x));
    const kept = (await BINDINGS.DB.prepare("SELECT * FROM app_label_index").all()).results;
    await BINDINGS.DB.prepare("DROP TABLE app_label_index").run();
    try {
      await switchedOn(() => alarmPass(stub(r.room)));
    } finally {
      for (const statement of create) await BINDINGS.DB.prepare(statement).run();
      for (const row of kept as any[]) await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at, approved_at) VALUES (?, ?, ?, ?)").bind(row.label, row.workspace_id, row.created_at, row.approved_at).run();
    }
    expect(await all(r.room, "SELECT indexed_at FROM app_label")).toEqual([{ indexed_at: null }]);
    await switchedOn(() => alarmPass(stub(r.room)));
    expect(await all(r.room, "SELECT indexed_at FROM app_label")).toEqual([{ indexed_at: T }]);
  });

  it("marks a label another room holds refused, tells operators, and an approval then refuses for good", async () => {
    const other = await room();
    await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, 'ws_ra_someone_else', 1)").bind(other.label).run();
    await switchedOn(() => alarmPass(stub(other.room)));
    expect(await all(other.room, "SELECT indexed_at FROM app_label")).toEqual([{ indexed_at: 0 }]);
    expect(await indexRow(other.label)).toMatchObject({ workspace_id: "ws_ra_someone_else" });
    expect(await finding(other.label)).toEqual([{ code: "app_label_taken", subject: other.label }]);
    expect(refused(await approve(other))).toEqual([409, "release_label_taken"]);
  });

  it("counts toward the repository-unpublish ceiling only a room an approval held for", async () => {
    // The ceiling's own query, as the source has it.
    const source = (JSON.parse(BINDINGS.TEST_API_SOURCES) as Record<string, string>)["repo_ceiling.rs"];
    const from = source.slice(source.indexOf("fn rooms_with_apps"));
    const query = /\.prepare\("([^"]*)"\)/.exec(from)![1];
    expect(query).toContain("app_label_index");
    const count = async () => ((await BINDINGS.DB.prepare(query).first()) as any).n as number;
    const asked = await room();
    const approved = await room();
    const start = await count();
    // Both labels written to the lookup table; only one has had an approval.
    await switchedOn(() => alarmPass(stub(asked.room)));
    await switchedOn(() => alarmPass(stub(approved.room)));
    expect(await count()).toBe(start);
    expect((await approve(approved)).body.state).toBe("queued");
    await switchedOn(() => alarmPass(stub(approved.room)));
    expect(await count()).toBe(start + 1);
    expect(await all(approved.room, "SELECT approved_at, indexed_at FROM app_label_approval")).toEqual([{ approved_at: T, indexed_at: T }]);
    expect(await BINDINGS.DB.prepare("SELECT approved_at FROM app_label_index WHERE label = ?").bind(asked.label).first()).toEqual({ approved_at: null });
  });
});

describe("an operator retiring a label another room's lookup row holds (6f's open item 3)", () => {
  const OPERATOR: Who = { id: "per_operator_one", org: "org_ra_ops" };
  const SOMEONE_ELSE = "ws_ra_someone_else";
  const retire = (label: string, body: unknown, who: Who = OPERATOR) => switchedOn(() => api(who, "POST", `/v1/moderation/apps/${label}/retire`, body));
  /** A room whose label's lookup row another room holds, refused at approval, as operators were told. */
  async function taken() {
    const r = await room();
    await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, ?, 1)").bind(r.label, SOMEONE_ELSE).run();
    expect(refused(await approve(r))).toEqual([409, "release_label_taken"]);
    return r;
  }
  const labelRow = (r: Room) => all(r.room, "SELECT label, current, retired_at FROM app_label WHERE label = ?", r.label);
  const operatorLog = (label: string) => inModeration((sql) => sql.exec("SELECT operator, subject_kind, action, reason, outcome FROM operator_action WHERE subject = ? ORDER BY seq", label).toArray());

  it("tells operators which room can't release under the label, by its ID", async () => {
    const r = await taken();
    expect(await inModeration((sql) => sql.exec("SELECT subject, detail FROM takedown_finding WHERE code = 'app_label_taken' AND subject = ?", r.label).toArray())).toEqual([{ subject: r.label, detail: r.room }]);
  });

  it("retires it, ends what awaited approval under it, and the room's next request draws a new label", async () => {
    const r = await taken();
    await inRoom(r.room, (s) => void s.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", AGENT.id, AGENT.org, r.owner.id));
    const answer = await retire(r.label, { reason: "other", room: r.room });
    expect([answer.status, answer.body], answer.text).toEqual([200, { label: r.label, retired: true, retired_at: T }]);
    expect(await labelRow(r)).toEqual([{ label: r.label, current: null, retired_at: T }]);
    expect(await releaseRow(r)).toMatchObject({ state: "failed", failure_code: "release_label_retired", finished_at: T, approved_by: null });
    // Podster's act in the room, the reason with it, never the operator's ID; the operator is in the operators' log.
    expect(await all(r.room, "SELECT actor_id, action, target_id, prior_json, new_json FROM audit_event WHERE action = 'app.label_retired'")).toEqual([
      { actor_id: "podster", action: "app.label_retired", target_id: "app", prior_json: '{"current":true}', new_json: '{"current":false,"reason":"other"}' },
    ]);
    expect(JSON.stringify(await all(r.room, "SELECT * FROM audit_event"))).not.toContain(OPERATOR.id);
    // Told to the room's managers by Podster, as a suspension is, with nothing of the label.
    const [told] = await all(r.room, "SELECT id, actor_id FROM event WHERE type = 'app.label_retired'");
    expect(told.actor_id).toBe("podster");
    expect((await all(r.room, "SELECT recipient_principal_id AS who FROM outbox WHERE event_id = ? ORDER BY who", told.id)).map((o: any) => o.who)).toContain(r.owner.id);
    expect(JSON.stringify(await all(r.room, "SELECT * FROM event WHERE type = 'app.label_retired'"))).not.toContain(r.label);
    expect(await operatorLog(r.label)).toEqual([{ operator: OPERATOR.id, subject_kind: "app", action: "retire_label", reason: "other", outcome: "done" }]);
    // Nothing was unpublished: no epoch moved, and nothing serves or was queued for deletion.
    expect(await all(r.room, "SELECT release_epoch FROM release_config")).toEqual([{ release_epoch: 2 }]);
    expect(await all(r.room, "SELECT (SELECT COUNT(*) FROM unpublish) AS unpublished, (SELECT COUNT(*) FROM serve_state) AS hosts, (SELECT COUNT(*) FROM script_delete) AS deletes")).toEqual([{ unpublished: 0, hosts: 0, deletes: 0 }]);
    // Asking again changes nothing, and answers the same.
    const before = await everything(r);
    const again = await retire(r.label, { reason: "other", room: r.room });
    expect([again.status, again.body]).toEqual([200, { label: r.label, retired: true, retired_at: T }]);
    expect(await everything(r)).toBe(before);
    // The room asks again: a new label, never the retired one, and its approval holds.
    const asked = await switchedOn(() => api(r.requester, "POST", `/v1/workspaces/${r.room}/releases`, { task_id: TASK, commit_sha: SHA }));
    expect(asked.status, asked.text).toBe(200);
    const [{ label }] = await all(r.room, "SELECT label FROM release WHERE id = ?", asked.body.id);
    expect(label).not.toBe(r.label);
    expect((await approve({ ...r, release: asked.body.id, label })).body.state).toBe("queued");
    expect(await indexRow(label)).toMatchObject({ workspace_id: r.room });
    expect(await indexRow(r.label)).toMatchObject({ workspace_id: SOMEONE_ELSE });
  });

  it("refuses, changing nothing, a label the room may still release under or one an approval held for", async () => {
    // D1's row is this room's, or there is none: approvals would hold.
    const free = await room();
    let before = await everything(free);
    expect(refused(await retire(free.label, { reason: "other", room: free.room }))).toEqual([409, "app_label_not_taken"]);
    expect(await everything(free)).toBe(before);
    expect((await approve(free)).body.state).toBe("queued");
    // An approval held for it, and only then did the row come to name another room.
    await BINDINGS.DB.prepare("UPDATE app_label_index SET workspace_id = ? WHERE label = ?").bind(SOMEONE_ELSE, free.label).run();
    before = await everything(free);
    expect(refused(await retire(free.label, { reason: "other", room: free.room }))).toEqual([409, "app_label_not_taken"]);
    expect(await everything(free)).toBe(before);
    // The same with only one of the room's own marks: the label recorded as its own in the lookup table, so its
    // approvals hold, an approval recorded, or a release past awaiting approval.
    for (const [why, mark] of [
      ["recorded as the room's own in the lookup table", () => "UPDATE app_label SET indexed_at = 1"],
      ["an approval recorded", (r: Room) => `INSERT INTO app_label_approval (label, approved_at) VALUES ('${r.label}', 1)`],
      ["a release past awaiting approval", () => "UPDATE release SET state = 'queued'"],
      ["a release an approval held for, failed since", () => "UPDATE release SET state = 'failed', failure_code = 'release_upload_expired', finished_at = 1, approved_by = 'per_x', approved_at = 1"],
    ] as const) {
      const r = await taken();
      await inRoom(r.room, (s) => void s.exec(mark(r)));
      before = await everything(r);
      expect(refused(await retire(r.label, { reason: "other", room: r.room })), why).toEqual([409, "app_label_not_taken"]);
      expect(await everything(r), why).toBe(before);
    }
  });

  it("acts only on the room named, for a label that is its own, for an operator, with exactly a reason and a room", async () => {
    const r = await taken();
    const other = await room();
    const before = await everything(r);
    const cases: [string, string, unknown, Who, [number, string]][] = [
      ["another room's label", other.label, { reason: "other", room: r.room }, OPERATOR, [404, "not_found"]],
      ["the label, named in another room", r.label, { reason: "other", room: other.room }, OPERATOR, [404, "not_found"]],
      ["a room that doesn't exist", r.label, { reason: "other", room: `ws_${"0".repeat(32)}` }, OPERATOR, [404, "not_found"]],
      ["the room's owner, not an operator", r.label, { reason: "other", room: r.room }, r.owner, [403, "not_allowed"]],
      ["no room", r.label, { reason: "other" }, OPERATOR, [400, "invalid_argument"]],
      ["a room that isn't a room's ID", r.label, { reason: "other", room: "ws_RA" }, OPERATOR, [400, "invalid_argument"]],
      ["no reason", r.label, { room: r.room }, OPERATOR, [400, "invalid_argument"]],
      ["another field", r.label, { reason: "other", room: r.room, label: other.label }, OPERATOR, [400, "invalid_argument"]],
      ["a label of the wrong form", "NOT-A-LABEL", { reason: "other", room: r.room }, OPERATOR, [404, "not_found"]],
    ];
    for (const [why, label, body, who, want] of cases) expect(refused(await retire(label, body, who)), why).toEqual(want);
    expect(await everything(r)).toBe(before);
    expect(await labelRow(other)).toEqual([{ label: other.label, current: 1, retired_at: null }]);
  });

  it("answers release_not_available, writing nothing, while the release path is incomplete and a provider is configured; and is no route while release is off", async () => {
    const r = await taken();
    await inRoom(r.room, (s) => void s.exec("DROP TABLE test_content_provider_off"));
    // The path is complete since 2026-11-23; a test build closes it for this room alone, to show what it refused.
    await inRoom(r.room, (s) => void s.exec("CREATE TABLE test_release_path_incomplete (x INTEGER)"));
    const before = await everything(r);
    try {
      expect(refused(await retire(r.label, { reason: "other", room: r.room }))).toEqual([409, "release_not_available"]);
    } finally { await inRoom(r.room, (s) => void s.exec("CREATE TABLE test_content_provider_off (x INTEGER)")); }
    expect(await everything(r)).toBe(before);
    const off = await api(OPERATOR, "POST", `/v1/moderation/apps/${r.label}/retire`, { reason: "other", room: r.room });
    expect(refused(off)).toEqual([404, "not_found"]);
    expect(await everything(r)).toBe(before);
  });
});

describe("declining a release", () => {
  it("ends it declined, nothing indexed or served, told to people only", async () => {
    const r = await room();
    await inRoom(r.room, (s) => void s.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", AGENT.id, AGENT.org, r.owner.id));
    const answer = await decline(r, r.admin);
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body).toMatchObject({ id: r.release, state: "declined", declined_by: r.admin.id, declined_at: T, approved_by: null, finished_at: T, failure_code: null });
    expect(await all(r.room, "SELECT * FROM serve_state")).toEqual([]);
    expect(await indexRow(r.label)).toBeNull();
    expect(await all(r.room, "SELECT actor_id, action, new_json FROM audit_event WHERE action = 'release.declined'")).toEqual([{ actor_id: r.admin.id, action: "release.declined", new_json: '{"state":"declined"}' }]);
    expect(await recipients(r, "release.declined")).toEqual([r.owner.id, r.requester.id].sort());
  });

  it("is allowed wherever the room is still there: private, archived, release off", async () => {
    for (const statement of ["UPDATE workspace SET visibility = 'private'", "UPDATE workspace SET status = 'archived'", "UPDATE release_config SET enabled = 0"]) {
      const r = await room();
      await inRoom(r.room, (s) => void s.exec(statement));
      const answer = await decline(r);
      expect([answer.status, answer.body?.state], `${statement}: ${answer.text}`).toEqual([200, "declined"]);
    }
  });

  it("gives a stored answer back only to someone who may still decline", async () => {
    const r = await room();
    const first = await decline(r, r.admin, "ra-decline");
    expect(first.body.state).toBe("declined");
    expect((await decline(r, r.admin, "ra-decline")).body).toEqual(first.body);
    await inRoom(r.room, (s) => void s.exec("UPDATE member SET role = 'member' WHERE principal_id = ?", r.admin.id));
    const before = await everything(r);
    expect(refused(await decline(r, r.admin, "ra-decline"))).toEqual([403, "not_allowed"]);
    expect(await everything(r)).toBe(before);
  });
});

describe("the gate on the release path", () => {
  it("refuses approval where release is on and a provider is configured, before anything is read or written; declining passes", async () => {
    const r = await room();
    // The path is complete since 2026-11-23; a test build closes it for this room alone, to show what it refused.
    await inRoom(r.room, (s) => void s.exec("CREATE TABLE test_release_path_incomplete (x INTEGER)"));
    const before = await everything(r);
    // This room's provider is configured, as the test Worker's is, and release is switched on for the command.
    await inRoom(r.room, (s) => void s.exec("DROP TABLE test_content_provider_off"));
    try {
      expect(refused(await approve(r))).toEqual([409, "release_not_available"]);
      expect(await everything(r)).toBe(before);
      // Nothing written outside the room either: the lookup row is written only after the gate.
      expect(await indexRow(r.label)).toBeNull();
      // Declining only takes away: no gate.
      expect((await decline(r)).body.state).toBe("declined");
    } finally { await inRoom(r.room, (s) => void s.exec("CREATE TABLE test_content_provider_off (x INTEGER)")); }
    // The constant is true since 2026-11-23, and the gate comes before any read.
    const sources = JSON.parse(BINDINGS.TEST_API_SOURCES) as Record<string, string>;
    expect(sources["workspace/release_commit.rs"]).toContain("pub(crate) const RELEASE_PATH_COMPLETE: bool = true;");
    const source = sources["workspace/release_approval.rs"];
    const reads = source.slice(source.indexOf("async fn approval_reads"));
    expect(reads.indexOf("self.release_path_open().await?")).toBeGreaterThan(-1);
    expect(reads.indexOf("self.release_path_open().await?")).toBeLessThan(reads.indexOf("self.release_reads_as("));
  });
});

describe("the app's variables (decision 277): an approval names their version, and a change ends the release", () => {
  const approveWith = (r: Room, body: unknown) => switchedOn(() => api(r.owner, "POST", path(r, "approve"), body));
  const bump = (r: Room) => inRoom(r.room, (s) => void s.exec("UPDATE app_env_state SET version = version + 1"));

  it("records the version a release was asked under, and the dialog shows it with what differs from the live release", async () => {
    const r = await room({ envVersion: 2 });
    expect(await all(r.room, "SELECT release_id, env_version, bindings_json FROM release_env")).toEqual([{ release_id: r.release, env_version: 2, bindings_json: null }]);
    const listed = await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.room}/release-approvals`));
    expect(listed.body.releases[0]).toMatchObject({
      id: r.release, env_version: 2, env_changes: { added: ["SHOP_TZ"], changed: [], removed: [] }, rollback_env_version: null,
    });
    // Never a value.
    expect(listed.text).not.toContain("UTC");
  });

  it("requires the version while the room has any variable, and refuses one that isn't the release's, writing nothing", async () => {
    const r = await room({ envVersion: 2 });
    const before = await everything(r);
    expect(refused(await approveWith(r, {}))).toEqual([400, "invalid_argument"]);
    expect(refused(await approveWith(r, { env_version: "2" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await approveWith(r, { env_version: 1 }))).toEqual([409, "release_env_changed"]);
    expect(await everything(r)).toBe(before);
    const answer = await approveWith(r, { env_version: 2 });
    expect([answer.status, answer.body?.state], answer.text).toEqual([200, "queued"]);
  });

  it("ends the release when the variables change between the ask and the approval, and between the approval and the job", async () => {
    const asked = await room({ envVersion: 2 });
    await bump(asked);
    const answer = await approveWith(asked, { env_version: 2 });
    expect([answer.status, answer.body?.state, answer.body?.failure_code], answer.text).toEqual([200, "failed", "release_env_changed"]);
    expect(await recipients(asked, "release.failed")).toEqual([asked.admin.id, asked.requester.id].sort());

    const approved = await room({ envVersion: 2 });
    expect((await approveWith(approved, { env_version: 2 })).body?.state).toBe("queued");
    await bump(approved);
    const pass = await switchedOn(() => stub(approved.room).fetch("https://do/internal/release-recheck", { method: "POST", body: JSON.stringify({ release_id: approved.release }) }).then((res: Response) => res.json()));
    expect(pass).toMatchObject({ release_id: approved.release, state: "failed", reason: "release_env_changed" });
  });

  /** Makes the room's request a rollback to a kept release written as `kind`, which was given `given` (name to value). */
  async function rollbackTo(r: Room, kind: "code" | "static", given: Record<string, string>, opts: { switches?: boolean } = {}) {
    const target = `rel_${"9c".repeat(16)}`;
    const recorded = await Promise.all(Object.entries(given).map(async ([name, value]) => ({ name, kind: "plain", hash: await valueHash(target, name, value) })));
    await inRoom(r.room, (s) => {
      s.exec(`INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, updated_at)
                VALUES (?, ?, 'replaced', ?, 3, 2, ?, ?, ?, ?, 1, 1)`, target, SHA, r.label, TASK, `${r.label}.${target}`, target, r.requester.id);
      s.exec("INSERT INTO release_env (release_id, env_version, bindings_json) VALUES (?, 1, ?)", target, JSON.stringify(recorded));
      s.exec("INSERT INTO release_script_kind (release_id, script_name, kind, recorded_at) VALUES (?, ?, ?, 1)", target, `${r.label}.${target}`, kind);
      s.exec("INSERT INTO release_rollback (release_id, rollback_to) VALUES (?, ?)", r.release, target);
      // The room keeps the target's script, so the rollback would switch back to it; otherwise it would upload again.
      if (opts.switches !== false) s.exec("UPDATE release_config SET kept_previous = ?", `${r.label}.${target}`);
    });
  }
  const valueHash = async (release: string, name: string, value: string) =>
    [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`podster-app-env/1\0${release}\0${name}\0${value}\0`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const listedOne = async (r: Room) => (await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.room}/release-approvals`))).body.releases[0];

  it("describes a rollback by the values the kept script was given, and how the room's differ now, by name", async () => {
    const r = await room({ envVersion: 2 });
    // The room has SHOP_TZ = UTC now. The kept release was given SHOP_TZ = Europe/Paris and SUPPORT, since removed.
    await rollbackTo(r, "code", { SHOP_TZ: "Europe/Paris", SUPPORT: "help@x.example" });
    const listed = await listedOne(r);
    expect(listed).toMatchObject({
      services_switch: true,
      env_static: false,
      rollback_env_version: 1,
      rollback_env: { names: ["SHOP_TZ", "SUPPORT"], changed_since: ["SHOP_TZ"], removed_since: ["SUPPORT"], added_since: [] },
    });
    expect(JSON.stringify(listed)).not.toMatch(/UTC|Paris|help@/);
  });

  it("describes a rollback that would upload again by today's variables, never the target's (it binds the room's values now)", async () => {
    const r = await room({ envVersion: 2 });
    await rollbackTo(r, "code", { SHOP_TZ: "Europe/Paris", SUPPORT: "help@x.example" }, { switches: false });
    const listed = await listedOne(r);
    expect(listed).toMatchObject({
      env_version: 2,
      env_static: false,
      env_changes: { added: ["SHOP_TZ"], changed: [], removed: [] },
      // Still a rollback for the web, by the target's version, but with nothing restored.
      rollback_env_version: 1,
      rollback_env: null,
      services_switch: false,
    });
    expect(JSON.stringify(listed)).not.toMatch(/UTC|Paris|help@/);
  });

  it("says a release known to be static gets no variables, whatever the room has (ENV-09)", async () => {
    const r = await room({ envVersion: 2 });
    await rollbackTo(r, "static", {});
    expect(await listedOne(r)).toMatchObject({
      env_static: true,
      env_changes: { added: [], changed: [], removed: [] },
      rollback_env: { names: [], changed_since: [], removed_since: [], added_since: ["SHOP_TZ"] },
    });
  });

  /**
   * A room whose task's commit is already live, as release `LIVE`, which was asked under `liveVersion` and given `given`,
   * and then a variable change: SHOP_TZ = UTC at version 2. The room's request asks for that same commit again.
   */
  const LIVE = `rel_${"5e".repeat(16)}`;
  async function liveFirst(liveVersion: number, given: Record<string, string>) {
    const recorded = await Promise.all(Object.entries(given).map(async ([name, value]) => ({ name, kind: "plain", hash: await valueHash(LIVE, name, value) })));
    return room({
      envVersion: 2,
      before: (s) => {
        s.exec("INSERT INTO app_label (label, current, created_at) VALUES ('liveapp', 1, 1)");
        s.exec(`INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, served_at, updated_at)
                  VALUES (?, ?, 'served', 'liveapp', 3, 2, ?, ?, ?, 'per_ra_earlier', 1, 'per_ra_earlier', 1, 1, 1)`, LIVE, SHA, TASK, `liveapp.${LIVE}`, LIVE);
        s.exec("INSERT INTO release_env (release_id, env_version, bindings_json) VALUES (?, ?, ?)", LIVE, liveVersion, JSON.stringify(recorded));
      },
    });
  }
  const readEnv = (r: Room, who: Who = r.owner) => switchedOn(async () => {
    await BINDINGS.DB.prepare("CREATE TABLE test_app_env_on (x INTEGER)").run();
    try { return await api(who, "GET", `/v1/workspaces/${r.room}/app-env`); } finally { await BINDINGS.DB.prepare("DROP TABLE test_app_env_on").run(); }
  });

  it("lets a release of the live commit carry only variable changes: the read names them, the commit is asked again, and approval queues it", async () => {
    const r = await liveFirst(0, {});
    const env = await readEnv(r);
    expect([env.status, env.body.live], env.text).toEqual([200, { env_version: 0, static: null, changes: { added: ["SHOP_TZ"], changed: [], removed: [] } }]);
    // The read names, never values.
    expect(JSON.stringify(env.body.live)).not.toContain("UTC");
    // The same commit was asked for again (in `room`), and the dialog names the same difference and the version.
    expect(await listedOne(r)).toMatchObject({ id: r.release, commit_sha: SHA, env_version: 2, env_changes: { added: ["SHOP_TZ"], changed: [], removed: [] } });
    const answer = await approveWith(r, { env_version: 2 });
    expect([answer.status, answer.body?.state], answer.text).toEqual([200, "queued"]);
  });

  it("says nothing differs once the live release was given the room's variables as they are", async () => {
    const r = await liveFirst(2, { SHOP_TZ: "UTC" });
    expect((await readEnv(r)).body.live).toEqual({ env_version: 2, static: null, changes: { added: [], changed: [], removed: [] } });
    const changed = await liveFirst(1, { SHOP_TZ: "Europe/Paris", OLD: "x" });
    expect((await readEnv(changed)).body.live).toEqual({ env_version: 1, static: null, changes: { added: [], changed: ["SHOP_TZ"], removed: ["OLD"] } });
  });

  it("gives `live` only to whoever listReleases lists the live release to: the owner and a member person shown its task", async () => {
    const r = await liveFirst(0, {});
    const guest: Who = { id: `per_ra_env_guest_${r.room.slice(-6)}`, org: r.org };
    const claimedPerson: Who = { id: `per_ra_env_claim_${r.room.slice(-6)}`, org: r.org };
    const hiddenMember: Who = { id: `per_ra_env_own_${r.room.slice(-6)}`, org: r.org };
    await inRoom(r.room, (s) => {
      const add = (who: Who, kind: string, role: string, joinedVia: string | null = null) =>
        s.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at, joined_via) VALUES (?, ?, ?, ?, ?, 1, ?)", who.id, kind, who.org, role, r.owner.id, joinedVia);
      const grant = (who: Who, tasks: string, artifacts: string, conversations: string, review: string) =>
        s.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1)", who.id, tasks, artifacts, conversations, review, r.owner.id);
      add(ENV_AGENTS.member, "agent", "member");
      grant(ENV_AGENTS.member, "all_create", "all", "all", "when_named");
      add(ENV_AGENTS.guestPreset, "agent", "member");
      grant(ENV_AGENTS.guestPreset, "own", "own", "own", "when_named");
      add(ENV_AGENTS.admin, "agent", "admin");
      add(ENV_AGENTS.claimed, "agent", "guest", "public_claim");
      grant(ENV_AGENTS.claimed, "own", "shared", "own", "none");
      add(guest, "person", "guest");
      grant(guest, "own", "own", "own", "when_named");
      add(claimedPerson, "person", "guest", "public_claim");
      grant(claimedPerson, "own", "shared", "own", "none");
      add(hiddenMember, "person", "member");
      grant(hiddenMember, "own", "own", "own", "when_named");
    });
    for (const who of [r.owner, r.admin, r.requester]) {
      const answer = await readEnv(r, who);
      expect([answer.status, answer.body?.live?.changes], `${who.id} ${answer.text}`).toEqual([200, { added: ["SHOP_TZ"], changed: [], removed: [] }]);
    }
    // Agents of every kind, a guest, a public claim, and a member person not shown the live release's task: the set alone,
    // or the read's own refusal, and never `live`.
    for (const who of [ENV_AGENTS.member, ENV_AGENTS.guestPreset, ENV_AGENTS.admin, ENV_AGENTS.claimed, guest, claimedPerson, hiddenMember]) {
      const answer = await readEnv(r, who);
      expect([answer.status === 200 || answer.status === 403, answer.text.includes("live")], `${who.id} ${answer.status} ${answer.text}`).toEqual([true, false]);
    }
  });

  it("says whether the live release is static, and names nothing for one that is", async () => {
    const r = await liveFirst(0, {});
    await inRoom(r.room, (s) => void s.exec("INSERT INTO release_script_kind (release_id, script_name, kind, recorded_at) VALUES (?, ?, 'static', 1)", LIVE, `liveapp.${LIVE}`));
    expect((await readEnv(r)).body.live).toEqual({ env_version: 0, static: true, changes: { added: [], changed: [], removed: [] } });
    const code = await liveFirst(0, {});
    await inRoom(code.room, (s) => void s.exec("INSERT INTO release_script_kind (release_id, script_name, kind, recorded_at) VALUES (?, ?, 'code', 1)", LIVE, `liveapp.${LIVE}`));
    expect((await readEnv(code)).body.live).toEqual({ env_version: 0, static: false, changes: { added: ["SHOP_TZ"], changed: [], removed: [] } });
  });

  it("refuses a second variables-only ask of the live commit while one is pending, and ends a pending one when the variables change", async () => {
    const r = await liveFirst(0, {});
    const again = await switchedOn(() => api(r.requester, "POST", `/v1/workspaces/${r.room}/releases`, { task_id: TASK, commit_sha: SHA }));
    expect(refused(again)).toEqual([409, "release_pending"]);
    await bump(r);
    const answer = await approveWith(r, { env_version: 2 });
    expect([answer.status, answer.body?.state, answer.body?.failure_code], answer.text).toEqual([200, "failed", "release_env_changed"]);
  });

  it("leaves `live` out of the read while nothing is live", async () => {
    const r = await room({ envVersion: 2 });
    const env = await readEnv(r);
    expect([env.status, "live" in env.body], env.text).toEqual([200, false]);
  });

  it("takes no version in a room without variables, as before, and the version it was asked under if sent", async () => {
    const r = await room();
    expect(await all(r.room, "SELECT env_version FROM release_env")).toEqual([{ env_version: 0 }]);
    expect((await approveWith(r, { env_version: 0 })).body?.state).toBe("queued");
  });
});

describe("GitHub's word on the Release branch, read again for an approval (issue 835, slice R3)", () => {
  const github = (path: string, body?: unknown) => fetch(`https://github-release-fake.example.com${path}?repo=${REPO_ID}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
  const ELSEWHERE = "c3".repeat(20);
  const unexpectedFinding = (r: Room) => inModeration((sql) => sql.exec("SELECT code, subject FROM takedown_finding WHERE code = 'release_branch_unexpected' AND subject = ?", r.room).toArray());

  it("ends the release release_branch_unexpected when GitHub's head moved since the request, telling operators and the room's people", async () => {
    const r = await room();
    await github("/branch", { heads: { main: ELSEWHERE } });
    try {
      const answer = await approve(r);
      expect(answer.status, answer.text).toBe(200);
      expect(answer.body).toMatchObject({ state: "failed", failure_code: "release_branch_unexpected" });
      expect(await unexpectedFinding(r)).toEqual([{ code: "release_branch_unexpected", subject: r.room }]);
      expect(await recipients(r, "release.failed")).toEqual([r.admin.id, r.requester.id].sort());
      // No branch name or commit in what the room told anyone. Each is matched as a whole word, never inside an ID:
      // a random hex ID such as rel_f7c9ac3c3… once matched an unanchored /main|c3c3/.
      const leak = /(?<!\w)(?:main|c3c3[0-9a-f]*)(?!\w)/;
      expect(["rel_f7c9ac3c3c3c3", "evt_c3c3c3c3", "per_xmainx"].filter((text) => leak.test(text))).toEqual([]);
      expect(["heads/main", `moved to ${ELSEWHERE}`, '"c3c3c3c"'].every((text) => leak.test(text))).toBe(true);
      expect(JSON.stringify(await all(r.room, "SELECT * FROM event WHERE type = 'release.failed'"))).not.toMatch(leak);
    } finally {
      await syncBranch(r.room);
    }
  });

  it("decides nothing, writing nothing, while GitHub can't be read, and approves once it can, comparing nothing with nothing live", async () => {
    const r = await room();
    await github("/fault", { ref: 502 });
    try {
      const before = await everything(r);
      expect(refused(await approve(r))).toEqual([503, "standing_unknown"]);
      expect(await everything(r)).toBe(before);
    } finally {
      await github("/fault", {});
    }
    const compares = async () => ((await (await github("/state")).json()) as { calls: { path: string }[] }).calls.filter((call) => call.path.includes("/compare/")).length;
    const earlier = await compares();
    expect((await approve(r)).body.state).toBe("queued");
    expect(await compares()).toBe(earlier);
  });
});

// Issue 892, slice 2 (decision 279; MANAGED-SERVICES.md section 4, step 3): an approval names the managed services'
// version it was shown, and a service added, disconnected, reconnected or renamed after the ask ends the release
// `release_services_changed`, as the app variables' version does. Approving makes no database.
describe("the app's managed services: an approval names their version, and a change ends the release", () => {
  const SVC = `svc_${"7d".repeat(16)}`;
  /** A room with one connected service, ORDERS, at version `version`, set before the release is asked for. */
  const withService = (version: number) => room({
    before: (s) => {
      s.exec("INSERT INTO app_service (id, binding, kind, state, added_by, added_at, updated_at) VALUES (?, 'ORDERS', 'd1', 'connected', 'per_ra_x', 1, 1)", SVC);
      s.exec("INSERT INTO app_service_state (singleton, version) VALUES (1, ?)", version);
    },
  });
  const approveWith = (r: Room, body: unknown) => switchedOn(() => api(r.owner, "POST", path(r, "approve"), body));
  const bump = (r: Room) => inRoom(r.room, (s) => void s.exec("UPDATE app_service_state SET version = version + 1"));

  it("records the version a release was asked under, and the dialog shows it with the names the live release lacks", async () => {
    const r = await withService(3);
    expect(await all(r.room, "SELECT release_id, services_version, bindings_json FROM release_services")).toEqual([{ release_id: r.release, services_version: 3, bindings_json: null }]);
    const listed = await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.room}/release-approvals`));
    // ORDERS has no database made yet, so it is new and not ready (the architect's ruling of 2026-12-12).
    expect(listed.body.releases[0]).toMatchObject({ id: r.release, services_version: 3, services_changes: { added: ["ORDERS"], removed: [], repointed: [], not_ready: ["ORDERS"] } });
    // A room with no service shows version 0 and no change.
    const plain = await room();
    const none = await switchedOn(() => api(plain.owner, "GET", `/v1/workspaces/${plain.room}/release-approvals`));
    expect(none.body.releases[0]).toMatchObject({ services_version: 0, services_changes: { added: [], removed: [], repointed: [], not_ready: [] } });
  });

  it("requires the version while the room has any service, refuses one that isn't the release's, writing nothing, and makes no database", async () => {
    const r = await withService(3);
    const before = await everything(r);
    expect(refused(await approveWith(r, {}))).toEqual([400, "invalid_argument"]);
    expect(refused(await approveWith(r, { services_version: "3" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await approveWith(r, { services_version: 2 }))).toEqual([409, "release_services_changed"]);
    expect(await everything(r)).toBe(before);
    const answer = await approveWith(r, { services_version: 3 });
    expect([answer.status, answer.body?.state], answer.text).toEqual([200, "queued"]);
    expect(await all(r.room, "SELECT * FROM app_service_resource")).toEqual([]);
    // A room with no service takes none, or 0.
    const plain = await room();
    expect((await approveWith(plain, { services_version: 0 })).body?.state).toBe("queued");
  });

  it("ends the release when the services change between the ask and the approval, and between the approval and the job", async () => {
    const asked = await withService(3);
    await bump(asked);
    const answer = await approveWith(asked, { services_version: 3 });
    expect([answer.status, answer.body?.state, answer.body?.failure_code], answer.text).toEqual([200, "failed", "release_services_changed"]);

    const approved = await withService(3);
    expect((await approveWith(approved, { services_version: 3 })).body?.state).toBe("queued");
    await bump(approved);
    const pass = await switchedOn(() => stub(approved.room).fetch("https://do/internal/release-recheck", { method: "POST", body: JSON.stringify({ release_id: approved.release }) }).then((res: Response) => res.json()));
    expect(pass).toMatchObject({ release_id: approved.release, state: "failed", reason: "release_services_changed" });
  });
});
