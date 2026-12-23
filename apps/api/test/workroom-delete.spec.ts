import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms, nextAlarm } from "./alarm.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Deleting a workroom (decision 276): `POST /v1/workspaces/{ws}/delete`, the owner's alone, as a person. Who may, what it
// refuses, everything it ends in its one transaction, how a deleted room answers, and its alarm's work after: the
// organization's room slot given back, and the room's content erased 7 days on. The app's unpublish is in
// `release-triggers.spec.ts`, beside the other triggers'.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; orgs?: string[]; adminOrgs?: string[] };
// An organization the test build counts room slots for (`room_limit_applies`).
const ORG = "org_limit_del";
const OWNER: Who = { id: "per_del_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const ADMIN: Who = { id: "per_del_admin", kind: "person", org: ORG };
const MEMBER: Who = { id: "agt_del_member", org: ORG };
const GUEST: Who = { id: "agt_del_guest", org: ORG };
const OUTSIDER: Who = { id: "per_del_outsider", kind: "person", org: "org_del_x", adminOrgs: ["org_del_x"] };
const orgAdmin = (org: string): Who => ({ id: `per_del_orgadmin_${org}`, kind: "person", org, adminOrgs: [org] });
const NAME = "Billing v2";

async function assertion(who: Who, claims: object = {}) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: 1 } : { orgs: who.orgs ?? [who.org], admin_orgs: who.adminOrgs ?? [] }), ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}
/** What the gateway's `PublicReads` mints: `kind: public`, and no subject. */
async function publicAssertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "public" })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who | "public", method: string, path: string, body?: unknown, opts: { claims?: object; key?: string | null } = {}) {
  const token = who === "public" ? await publicAssertion() : await assertion(who, opts.claims ?? {});
  const headers: Record<string, string> = { "x-podster-assertion": token, "content-type": "application/json", "x-test-public-rooms": "on" };
  if (method !== "GET" && opts.key !== null) headers["idempotency-key"] = opts.key ?? `del-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const agent of [MEMBER.id, GUEST.id]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(orgAdmin(ORG)) }, body: JSON.stringify({ org_id: ORG, name: agent }) });
    if (res.status !== 200) throw new Error(`register: ${res.status}`);
  }
});

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (id: string, query: string, ...values: unknown[]) => inRoom(id, (sql) => sql.exec(query, ...values).toArray());
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version as number;
const drain = async (id: string) => {
  for (let n = 0; n < 5; n++) await alarmPass(stub(id));
};

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

/** A room with a human admin, a member agent and a guest agent, its alarms the test's. */
async function room() {
  const made = await api(OWNER, "POST", "/v1/workspaces", { name: NAME });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  for (const [who, role] of [[ADMIN, "admin"], [MEMBER, "member"], [GUEST, "guest"]] as const) {
    const claims = who.kind === "person" ? { target_member: { person: who.id, orgs: { [who.org]: 1 } } } : {};
    const r = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: who.kind ?? "agent", org_id: who.org, role, policy_version: await version(id) }, { claims });
    expect(r.status, `add ${who.id}: ${r.text}`).toBe(200);
  }
  await manualAlarms(stub(id));
  return id;
}
const del = async (id: string, who: Who, body: object = {}, opts: { key?: string | null } = {}) =>
  api(who, "POST", `/v1/workspaces/${id}/delete`, { policy_version: await version(id).catch(() => 0), confirm_name: NAME, ...body }, opts);

describe("who may delete a workroom", () => {
  it("is the owner alone, as a person", async () => {
    const id = await room();
    expect((await del(id, ADMIN)).code).toBe("not_allowed");
    expect((await del(id, MEMBER)).code).toBe("not_allowed");
    expect((await del(id, GUEST)).code).toBe("not_allowed");
    expect((await del(id, OUTSIDER)).code).toBe("workspace_not_found");
    // An admin of the room's organization with no place in it is an outsider here: org admins are out of scope.
    expect((await del(id, { id: "per_del_other_admin", kind: "person", org: ORG, adminOrgs: [ORG] })).code).toBe("workspace_not_found");
    // The owner, no longer in the room's organization, holds no owner authority and learns nothing.
    expect((await del(id, { ...OWNER, org: "org_del_elsewhere", orgs: ["org_del_elsewhere"], adminOrgs: [] })).code).toBe("workspace_not_found");
    expect(await all(id, "SELECT status FROM workspace")).toEqual([{ status: "active" }]);
    const done = await del(id, OWNER);
    expect(done.status, done.text).toBe(200);
    expect(done.body).toEqual({ status: "deleted" });
  });

  it("refuses a stale form, a wrong name, a suspended room, a missing name and a missing key", async () => {
    const id = await room();
    expect((await del(id, OWNER, { policy_version: (await version(id)) - 1 })).code).toBe("version_conflict");
    for (const typed of ["billing v2", ` ${NAME}`, `${NAME} `, "Billing", ""]) {
      const r = await del(id, OWNER, { confirm_name: typed });
      expect([r.status, r.code], typed).toEqual([409, "name_mismatch"]);
    }
    expect((await del(id, OWNER, { confirm_name: undefined })).code).toBe("invalid_argument");
    expect((await del(id, OWNER, {}, { key: null })).code).toBe("idempotency_key_required");
    await inRoom(id, (sql) => sql.exec("UPDATE workspace SET suspended_at = 1"));
    const suspended = await del(id, OWNER);
    expect([suspended.status, suspended.code]).toEqual([409, "workspace_suspended"]);
    await inRoom(id, (sql) => sql.exec("UPDATE workspace SET suspended_at = NULL"));
    expect(await all(id, "SELECT status FROM workspace")).toEqual([{ status: "active" }]);
    expect((await del(id, OWNER)).status).toBe(200);
  });

  it("deletes an archived room", async () => {
    const id = await room();
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    expect((await del(id, OWNER)).body).toEqual({ status: "deleted" });
  });
});

describe("a deleted workroom", () => {
  it("answers 404 to everyone on every route, and the owner's retry gets its answer", async () => {
    const id = await room();
    const key = `del-retry-${crypto.randomUUID()}`;
    const body = { policy_version: await version(id), confirm_name: NAME };
    const first = await api(OWNER, "POST", `/v1/workspaces/${id}/delete`, body, { key });
    expect(first.body).toEqual({ status: "deleted" });
    expect(await api(OWNER, "POST", `/v1/workspaces/${id}/delete`, body, { key })).toEqual(first);
    // Another key, or someone else's retry, finds no room.
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/delete`, body)).code).toBe("workspace_not_found");
    expect((await api(ADMIN, "POST", `/v1/workspaces/${id}/delete`, body, { key })).code).toBe("workspace_not_found");
    for (const who of [OWNER, ADMIN, MEMBER, GUEST, OUTSIDER]) {
      for (const [method, path, payload] of [
        ["GET", "", undefined],
        ["GET", "/tasks", undefined],
        ["GET", "/activity", undefined],
        ["POST", "/tasks", { title: "x", instructions: "y" }],
        ["PUT", "/name", { name: "Back", policy_version: 1 }],
        ["POST", "/unarchive", { policy_version: 1 }],
        ["POST", "/owner/recover", {}],
      ] as const) {
        const r = await api(who, method, `/v1/workspaces/${id}${path}`, payload);
        expect([r.status, r.code], `${who.id} ${method} ${path}`).toEqual([404, "workspace_not_found"]);
      }
    }
  });

  it("answers 404 on the release reads too, with release switched on", async () => {
    const id = await room();
    await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_releases_on (x INTEGER)").run();
    try {
      for (const path of ["/releases", "/app"]) {
        const before = await api(OWNER, "GET", `/v1/workspaces/${id}${path}`);
        expect(before.code, `${path}: ${before.text}`).not.toBe("workspace_not_found");
        expect(before.code, path).not.toBe("not_found");
      }
      expect((await del(id, OWNER)).status).toBe(200);
      for (const path of ["/releases", "/app"]) {
        for (const who of [OWNER, ADMIN, OUTSIDER]) {
          const r = await api(who, "GET", `/v1/workspaces/${id}${path}`);
          expect([r.status, r.code], `${who.id} ${path}`).toEqual([404, "workspace_not_found"]);
        }
        // An agent is refused these by its kind before any room is asked, so a deleted room answers it as any room does.
        const agent = await api(MEMBER, "GET", `/v1/workspaces/${id}${path}`);
        expect(agent.code, path).toBe((await api(MEMBER, "GET", `/v1/workspaces/ws_does_not_exist_anywhere${path}`)).code);
      }
    } finally {
      await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_releases_on").run();
    }
  });

  it("ends every place, claim, invite, invitation and opening in its one transaction, and keeps approved work as ID-only lines", async () => {
    const id = await room();
    const opening = await api(OWNER, "POST", `/v1/workspaces/${id}/roles`, { title: "Builder", responsibilities: "Build", preset: "member", policy_version: await version(id) });
    expect(opening.status, opening.text).toBe(200);
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/roles/${opening.body.id}/invites`, { principal_id: MEMBER.id, policy_version: await version(id) })).status).toBe(200);
    const claimed = await api(MEMBER, "POST", `/v1/workspaces/${id}/roles/${opening.body.id}/claim`, {});
    expect(claimed.status, claimed.text).toBe(200);
    const spare = await api(OWNER, "POST", `/v1/workspaces/${id}/roles`, { title: "Reviewer", responsibilities: "Read", preset: "guest", policy_version: await version(id) });
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/roles/${spare.body.id}/invites`, { principal_id: GUEST.id, policy_version: await version(id) })).status).toBe(200);
    const invitation = await api(OWNER, "POST", `/v1/workspaces/${id}/invitations`, { role: "guest", invited_org_id: "org_del_invited", policy_version: await version(id) });
    expect(invitation.status, invitation.text).toBe(200);
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_del_done', 'Done', 'x', ?, ?, ?, 'completed', 3, 1, 42)", OWNER.id, MEMBER.id, ADMIN.id);
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_del_open', 'Open', 'x', ?, ?, ?, 'accepted', 2, 1, 43)", OWNER.id, GUEST.id, ADMIN.id);
    });
    expect((await del(id, OWNER)).status).toBe(200);

    expect(await all(id, "SELECT status FROM workspace")).toEqual([{ status: "deleted" }]);
    expect(await all(id, "SELECT deleted_by, slot_released_at, erased_at FROM room_deletion")).toEqual([{ deleted_by: OWNER.id, slot_released_at: null, erased_at: null }]);
    expect(await all(id, "SELECT principal_id, revocation_reason FROM member WHERE revoked_at IS NOT NULL ORDER BY principal_id")).toEqual(
      [ADMIN.id, GUEST.id, MEMBER.id].sort().map((principal_id) => ({ principal_id, revocation_reason: "workspace_deleted" })));
    expect(await all(id, "SELECT count(*) AS n FROM member WHERE revoked_at IS NULL")).toEqual([{ n: 0 }]);
    expect(await all(id, "SELECT principal_id, status, end_reason FROM role_claim")).toEqual([{ principal_id: MEMBER.id, status: "revoked", end_reason: "workspace_deleted" }]);
    expect(await all(id, "SELECT count(*) AS n FROM work_role WHERE closed_at IS NULL")).toEqual([{ n: 0 }]);
    expect(await all(id, "SELECT count(*) AS n FROM role_invite")).toEqual([{ n: 0 }]);
    expect(await all(id, "SELECT status FROM invitation")).toEqual([{ status: "withdrawn" }]);
    // Approved work, as an ID-only line; work not approved leaves none.
    expect(await all(id, "SELECT * FROM room_track_record")).toEqual([{ task_id: "tsk_del_done", contributor_id: MEMBER.id, approved_at: 42 }]);
    expect(await all(id, "SELECT actor_id, action FROM audit_event WHERE action = 'workspace.deleted'")).toEqual([{ actor_id: OWNER.id, action: "workspace.deleted" }]);
  });

  it("removes both custom hostnames, as removing each does", async () => {
    const id = await room();
    await inRoom(id, (sql) => {
      for (const [rid, host, role] of [["hnr_del_app", "app.example.org", "production"], ["hnr_del_pre", "preview.example.org", "preview"]]) {
        sql.exec("INSERT INTO hostname_request (id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, updated_at) VALUES (?, ?, 'pending', ?, 1, ?, 0, ?, ?, ?, 1)",
          rid, host, role, "0".repeat(64), OWNER.id, Date.now(), Date.now() + 60_000);
      }
    });
    expect((await del(id, OWNER)).status).toBe(200);
    expect(await all(id, "SELECT id, state, open, end_reason FROM hostname_request ORDER BY id")).toEqual([
      { id: "hnr_del_app", state: "ended", open: null, end_reason: "hostname_unmapped" },
      { id: "hnr_del_pre", state: "ended", open: null, end_reason: "hostname_unmapped" },
    ]);
  });

  it("tells everyone in the room, IDs only, as the one event each inbox keeps from it", async () => {
    const id = await room();
    await drain(id);
    // Something already in the agent's inbox from this room, which the deletion clears.
    expect((await api(OWNER, "PUT", `/v1/workspaces/${id}/topic`, { topic: "research" })).status).toBe(200);
    await drain(id);
    const before = (await api(MEMBER, "GET", "/v1/inbox?limit=50")).body.events.filter((e: any) => e.workspace_id === id);
    expect(before.length).toBeGreaterThan(0);
    expect((await del(id, OWNER)).status).toBe(200);
    const event = await all(id, "SELECT id, actor_id, task_id, reason FROM event WHERE type = 'workspace.deleted'");
    expect(event).toEqual([{ id: expect.any(String), actor_id: OWNER.id, task_id: null, reason: null }]);
    expect((await all(id, "SELECT recipient_principal_id AS r FROM outbox WHERE event_id = ? ORDER BY r", event[0].id)).map((o: any) => o.r))
      .toEqual([ADMIN.id, GUEST.id, MEMBER.id, OWNER.id].sort());
    await drain(id);
    const after = (await api(MEMBER, "GET", "/v1/inbox?after=0&limit=50")).body.events.filter((e: any) => e.workspace_id === id);
    expect(after.map((e: any) => e.type)).toEqual(["workspace.deleted"]);
    expect(Object.keys(after[0]).sort()).toEqual(["actor_id", "created_at", "event_id", "seq", "task_id", "type", "workspace_id"]);
  });

  it("leaves the listing and gives its organization's room slot back", async () => {
    const id = await room();
    await drain(id);
    const listed = async (who: Who) => (await api(who, "GET", "/v1/workspaces")).body.workspaces.some((w: any) => w.workspace_id === id);
    expect(await listed(OWNER)).toBe(true);
    const slots = () => runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(ORG)), (_: any, state: any) =>
      state.storage.sql.exec("SELECT workspace_id FROM org_room WHERE workspace_id = ?", id).toArray());
    expect(await slots()).toEqual([{ workspace_id: id }]);
    expect((await del(id, OWNER)).status).toBe(200);
    await drain(id);
    expect(await listed(OWNER)).toBe(false);
    expect(await BINDINGS.DB.prepare("SELECT count(*) AS n FROM membership_index WHERE workspace_id = ?").bind(id).first()).toEqual({ n: 0 });
    expect(await slots()).toEqual([]);
    expect((await all(id, "SELECT slot_released_at IS NOT NULL AS released FROM room_deletion"))[0].released).toBe(1);
  });

  it("stops its public page and Explore entry at once", async () => {
    const id = await room();
    const handle = `pub_${crypto.randomUUID().replace(/-/g, "")}`;
    await inRoom(id, (sql) => {
      sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = ?, require_person_review = 1", handle, Date.now());
      sql.exec("INSERT INTO audit_event (id, actor_id, actor_kind, action, target_id, outcome, new_json, policy_version, created_at) VALUES ('aud_del_pub', ?, 'person', 'visibility.published', 'workspace', 'allowed', ?, 1, 1)", OWNER.id, JSON.stringify({ public_handle: handle }));
      sql.exec("INSERT INTO public_index_outbox (id, seq, pending) VALUES (1, (SELECT max(seq) FROM event), 1) ON CONFLICT (id) DO UPDATE SET pending = 1");
    });
    await drain(id);
    expect((await api("public", "GET", `/v1/public/workrooms/${handle}`)).status).toBe(200);
    expect(await BINDINGS.DB.prepare("SELECT resolvable FROM public_workroom_index WHERE workspace_id = ?").bind(id).first()).toEqual({ resolvable: 1 });
    expect((await del(id, OWNER)).status).toBe(200);
    // Before the index hears of it, the room itself refuses.
    expect((await api("public", "GET", `/v1/public/workrooms/${handle}`)).code).toBe("workspace_not_found");
    await drain(id);
    expect(await BINDINGS.DB.prepare("SELECT resolvable, listed, public_handle FROM public_workroom_index WHERE workspace_id = ?").bind(id).first())
      .toEqual({ resolvable: 0, listed: 0, public_handle: handle });
    expect((await api("public", "GET", `/v1/public/workrooms/${handle}`)).code).toBe("workspace_not_found");
    expect((await api(OUTSIDER, "GET", "/v1/public/explore")).body.workrooms.some((w: any) => w.handle === handle)).toBe(false);
  });

  const ENV_REL = `rel_${"de".repeat(16)}`;
  const APP_ENV_TABLES = ["app_env", "app_env_state", "app_env_change", "release_env"];
  // A room's cycles (CYCLES.md, section 2.1), a task's cycle naming the kept task: erased before the task it names.
  const CYCLE_TABLES = ["cycle_settings", "cycle", "task_cycle", "task_cycle_change"];
  // An existing repository's per-task records (EXISTING-REPO.md, section 9), each naming the kept task: erased before it.
  // And a link request's upstream (slice E5), which names a person's own repository: erased, though its request is kept.
  const UPSTREAM_TABLES = ["upstream_pr", "task_base", "repo_request_source"];
  // A room's decision log (DECISIONS.md, section 6): no command deletes a record, so the erasure is the only way they go. One
  // record supersedes the other, so the erasure must clear a record that names another.
  // The room's Decisions switch (issue 837) too, which names who last changed it.
  const DECISION_TABLES = ["decision_status_change", "decision_archive", "decision_settings"];
  // A no-code task's mark (step 83, issue 870), which names the task.
  const TASK_TABLES = ["task_no_code"];
  // The record of the Release branch's moves (issue 835), each naming a commit and the kept task whose merge made it.
  // And the branch settings, promotions and release candidates (step 89): branch names, commits and IDs.
  // And the setup job's record of a separate Release branch (step 92): branch names, a commit and times.
  const RELEASE_BRANCH_TABLES = ["release_branch_move", "release_branches", "release_promotion", "release_candidate", "release_branch_setup"];
  // A task's payment record (issue 846), which names the kept task: erased before it. And its funding row (step 97), which
  // names the record: erased before that, as are its review and transfer rows (step 98) and its refund, earlier-attempt and acceptance rows (step 99).
  // And its review cause, resumes and refund watch (step 100), an operator's close (step 102) and a remainder refund (step 105).
  const PAYMENT_TABLES = ["task_payment", "task_payment_funding", "task_payment_review", "task_payment_transfer", "task_payment_refund", "task_payment_refund_earlier", "task_payment_acceptance", "task_payment_review_cause", "task_payment_resume", "task_payment_refund_watch", "task_payment_close", "task_payment_remainder"];
  // The room's Ship switch (issue 891, step 91), which names who last changed it.
  const SHIP_TABLES = ["ship_setting"];
  // The room's managed services (issue 892, step 103): binding names and who added them. Each database's record is kept.
  // Since slice 3 the services themselves go with the delete, at once (`app_service`, below), and each database is owed.
  const SERVICE_TABLES = ["app_service_state", "app_service_change"];
  // The room's Ideas (IDEAS.md, section 10; step 93): a link naming the kept task, a file, a status change, a block and the
  // switch, one row each. Two ideas, one a duplicate of the other, so the erasure must clear an idea that names another.
  const IDEA_TABLES = ["task_from_idea", "idea_attachment", "idea_status_change", "idea_block", "idea_settings"];
  // The room's Testing (TESTING.md, section 9.5; step 108): the switch, a named tester, and a report on the kept task with an
  // item, a piece of evidence and a linked bug, one row each, every one naming the report or the task.
  const TESTING_TABLES = ["testing_setting", "task_tester", "qa_report", "qa_report_item", "qa_report_evidence", "qa_report_task", "qa_report_file"];
  // A submission and its Agent work log (issue 980, step 109): the agent's words, which name the submission, erased before it.
  const WORK_LOG_TABLES = ["submission", "submission_work_log"];
  // Design and the Demo site (issue 979, step 110): the switch, a Demo grant and a task's design reference, one row each. The
  // revision the reference names is kept, with the release records, for the takedown.
  const DESIGN_TABLES = ["design_setting", "demo_grant", "task_design_ref"];
  const DEMO_REV = `drv_${"de".repeat(16)}`;
  // A task's deliverable and the room's "Require a deliverable" switch (DELIVERABLES.md section 9.1; step 111), one row each,
  // and the provenance step 111 rebuilt: who wrote the kept task's deliverable, and its words' hash.
  const DELIVERABLE_TABLES = ["task_deliverable", "deliverable_setting", "task_input_author", "task_input_text"];

  it("keeps its content 7 days, then erases it, keeping only ID-only lines", async () => {
    const id = await room();
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_del_kept', 'SECRET title', 'SECRET', ?, ?, ?, 'completed', 3, 1, 7)", OWNER.id, MEMBER.id, ADMIN.id);
      sql.exec("INSERT INTO message (id, task_id, sender_id, sender_org, body, created_at) VALUES ('msg_del_1', 'tsk_del_kept', ?, ?, 'SECRET body', 1)", OWNER.id, ORG);
      sql.exec("UPDATE workspace SET goal = 'SECRET goal', context = 'SECRET context'");
      // The app's variables and a release's record of them (decision 277): kept until the erasure, then gone with it.
      sql.exec("INSERT INTO app_label (label, current, created_at) VALUES ('delenvlabel', 1, 1)");
      sql.exec("INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, requested_by, requested_at, updated_at) VALUES (?, ?, 'failed', 'delenvlabel', 1, 0, ?, 1, 1)", ENV_REL, "ab".repeat(20), OWNER.id);
      sql.exec("INSERT INTO app_env (name, kind, plain_value, preview_mode, change_no, set_by, updated_at) VALUES ('SHOP_TZ', 'plain', 'SECRET value', 'same', 1, ?, 1)", OWNER.id);
      sql.exec("INSERT INTO app_env_state (singleton, version) VALUES (1, 1)");
      sql.exec("INSERT INTO app_env_change (at) VALUES (1)");
      sql.exec("INSERT INTO release_env (release_id, env_version, bindings_json) VALUES (?, 1, '[]')", ENV_REL);
      sql.exec("INSERT INTO cycle_settings (singleton, enabled, changed_by, changed_at) VALUES (1, 1, ?, 1)", OWNER.id);
      sql.exec("INSERT INTO cycle (id, name, goal, start_date, end_date, version, created_by, created_at, updated_at) VALUES ('cyc_del_1', 'SECRET name', 'SECRET goal', '2026-11-23', '2026-11-27', 1, ?, 1, 1)", OWNER.id);
      sql.exec("INSERT INTO task_cycle (task_id, cycle_id, set_by, set_at) VALUES ('tsk_del_kept', 'cyc_del_1', ?, 1)", OWNER.id);
      sql.exec("INSERT INTO task_cycle_change (task_id, actor_id, old_cycle_id, new_cycle_id, via, created_at) VALUES ('tsk_del_kept', ?, NULL, 'cyc_del_1', 'set', 1)", OWNER.id);
      sql.exec("INSERT INTO upstream_pr (task_id, submission_no, pr_number, commit_sha, state, opened_at, observed_at) VALUES ('tsk_del_kept', 1, 12, ?, 'open', 1, 1)", "a".repeat(40));
      sql.exec("INSERT INTO task_base (task_id, base_sha, recorded_at) VALUES ('tsk_del_kept', ?, 1)", "b".repeat(40));
      sql.exec("INSERT INTO task_no_code (task_id) VALUES ('tsk_del_kept')");
      sql.exec("INSERT INTO repo_request (id, state, name, visibility, attempt, provider_name, requested_by, requested_at, updated_at) VALUES ('rr_del_1', 'failed', 'app', 'public', 1, 'app', ?, 1, 1)", OWNER.id);
      sql.exec("INSERT INTO repo_request_source (request_id, upstream_repo_id, upstream_installation_id, upstream_full_name) VALUES ('rr_del_1', 5, 6, 'someone/SECRET-repo')");
      const decision = (id: string, number: number, status: string, by: string | null) =>
        sql.exec("INSERT INTO decision (id, category, number, title, status, context, drivers, options, outcome, rationale, consequences, deciders_json, task_ids_json, references_json, superseded_by, author_id, version, created_at, updated_at) VALUES (?, 'architecture', ?, 'SECRET title', ?, 'SECRET context', '', '', 'SECRET outcome', 'r', 'c', '[\"SECRET decider\"]', '[\"tsk_del_kept\"]', '[]', ?, ?, 2, 1, 1)", id, number, status, by, OWNER.id);
      decision("dec_del_new", 2, "accepted", null);
      decision("dec_del_old", 1, "superseded", "dec_del_new");
      sql.exec("INSERT INTO decision_status_change (decision_id, actor_id, old_status, new_status, superseded_by, created_at) VALUES ('dec_del_old', ?, 'accepted', 'superseded', 'dec_del_new', 1)", OWNER.id);
      sql.exec("INSERT INTO decision_archive (decision_id, archived_by, archived_at) VALUES ('dec_del_old', ?, 1)", OWNER.id);
      sql.exec("INSERT INTO decision_settings (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1)", OWNER.id);
      sql.exec("INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1)", OWNER.id);
      sql.exec("INSERT INTO app_service (id, binding, kind, state, added_by, added_at, updated_at) VALUES (?, 'SECRET_DB', 'd1', 'connected', ?, 1, 1)", `svc_${"d".repeat(32)}`, OWNER.id);
      sql.exec("INSERT INTO app_service_state (singleton, version) VALUES (1, 1)");
      sql.exec("INSERT INTO app_service_change (at) VALUES (1)");
      sql.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, state, updated_at) VALUES (?, 'preview', ?, 'creating', 1)", `svc_${"d".repeat(32)}`, `podster-svc-${"d".repeat(32)}`);
      sql.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 1, ?)", ENV_REL,
        JSON.stringify([{ binding: "SECRET_DB", kind: "d1", service_id: `svc_${"d".repeat(32)}`, resource_id: "dddddddd-0000-4000-8000-dddddddddddd" }]));
      sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES ('release', ?, 'merge', 'tsk_del_kept', 1)", "c".repeat(40));
      sql.exec("INSERT INTO release_branches (singleton, release_branch, state, set_by, set_at) VALUES (1, 'SECRET-branch', 'ready', ?, 1)", OWNER.id);
      sql.exec("INSERT INTO release_promotion (id, expected_sha, merge_sha, state, requested_by, requested_at, updated_at) VALUES ('prm_del_1', ?, ?, 'merged', ?, 1, 1)", "c".repeat(40), "d".repeat(40), OWNER.id);
      sql.exec("INSERT INTO release_candidate (release_id, candidate_sha, branch_role, checked_at) VALUES (?, ?, 'release', 1)", ENV_REL, "d".repeat(40));
      sql.exec("INSERT INTO release_branch_setup (singleton, covered, moving, start_sha, passes, updated_at) VALUES (1, 'SECRET-branch', 0, ?, 1, 1)", "d".repeat(40));
      sql.exec("INSERT INTO task_payment (id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, funded_at, release_approved_by, release_approved_at, release_confirmed_by, release_confirmed_at, transferred_at, created_at, updated_at) VALUES (?, 'tsk_del_kept', ?, ?, 2500, 'usd', 0, 'paid_out', 7, 2, ?, 3, ?, 4, 5, 1, 7)", `pay_${"de".repeat(16)}`, OWNER.id, ADMIN.id, OWNER.id, ADMIN.id);
      sql.exec("INSERT INTO task_payment_funding (payment_id, checkout_attempt) VALUES (?, 1)", `pay_${"de".repeat(16)}`);
      sql.exec("INSERT INTO task_payment_review (payment_id, submission_no, reviewer_id, reviewer_person, reviewed_at) VALUES (?, 1, ?, ?, 3)", `pay_${"de".repeat(16)}`, ADMIN.id, ADMIN.id);
      sql.exec("INSERT INTO task_payment_transfer (payment_id, attempt, first_called_at, outcome, updated_at) VALUES (?, 1, 4, 'created', 5)", `pay_${"de".repeat(16)}`);
      sql.exec("INSERT INTO task_payment_refund (payment_id, cause, requested_by, requested_at, attempt, first_called_at, next_call_at, outcome, refund_id, updated_at) VALUES (?, 'operator', ?, 3, 2, 3, NULL, 'failed', NULL, 3)", `pay_${"de".repeat(16)}`, OWNER.id);
      sql.exec("INSERT INTO task_payment_refund_earlier (payment_id, attempt, cause, requested_by, outcome, refund_id, ended_at) VALUES (?, 1, 'operator', ?, 'failed', NULL, 3)", `pay_${"de".repeat(16)}`, OWNER.id);
      sql.exec("INSERT INTO task_payment_acceptance (payment_id, accepted_at) VALUES (?, 2)", `pay_${"de".repeat(16)}`);
      sql.exec("INSERT INTO task_payment_review_cause (payment_id, cause, set_at) VALUES (?, 'payment_failed_after_funding', 3)", `pay_${"de".repeat(16)}`);
      sql.exec("INSERT INTO task_payment_resume (payment_id, seq, operator_id, reason, ended_review, at) VALUES (?, 1, ?, 'reviewed', 'funded_thirty_days', 3)", `pay_${"de".repeat(16)}`, ADMIN.id);
      sql.exec("INSERT INTO task_payment_refund_watch (payment_id, refunded_at, watch_until) VALUES (?, 3, 4)", `pay_${"de".repeat(16)}`);
      sql.exec("INSERT INTO task_payment_close (payment_id, operator_id, reason, ended_review, finding, transfer, closed_at) VALUES (?, ?, 'reviewed', 'refunded_outside_podster', 'charge_refunded', 'made', 6)", `pay_${"de".repeat(16)}`, ADMIN.id);
      sql.exec("INSERT INTO task_payment_remainder (payment_id, attempt, operator_id, charge_minor, lost_minor, refunded_minor, amount_minor, requested_at) VALUES (?, 2, ?, 2500, 1000, 0, 1500, 6)", `pay_${"de".repeat(16)}`, ADMIN.id);
      sql.exec("INSERT INTO idea_settings (singleton, enabled, monthly_limit, changed_by, changed_at) VALUES (1, 1, 3, ?, 1)", OWNER.id);
      sql.exec("INSERT INTO idea (id, number, title, description, status, submitter_id, task_id, version, created_at, updated_at) VALUES ('idea_del_1', 1, 'SECRET idea', 'SECRET description', 'accepted', ?, 'tsk_del_kept', 2, 1, 1)", MEMBER.id);
      sql.exec("INSERT INTO idea (id, number, title, description, status, submitter_id, duplicate_of_idea, version, created_at, updated_at) VALUES ('idea_del_2', 2, 'SECRET again', 'SECRET', 'duplicate', ?, 'idea_del_1', 2, 1, 1)", MEMBER.id);
      // An idea's file names a stored file: one with no row under it is an upload that was dropped, which the room forgets.
      sql.exec("INSERT INTO stored_object (id, name, size, sha256, state, token_hash, uploaded_by, created_at, upload_expires_at, removed_at) VALUES ('ast_del_1', '', 1, ?, 'removed', '', 'per_del_x', 1, 1, 1)", "0".repeat(64));
      sql.exec("INSERT INTO idea_attachment (idea_id, asset_id) VALUES ('idea_del_1', 'ast_del_1')");
      sql.exec("INSERT INTO idea_status_change (idea_id, actor_id, old_status, new_status, created_at) VALUES ('idea_del_1', ?, 'new', 'accepted', 1)", OWNER.id);
      sql.exec("INSERT INTO idea_block (person_id, blocked_by, blocked_at) VALUES ('per_del_blocked', ?, 1)", OWNER.id);
      sql.exec("INSERT INTO task_from_idea (idea_id, task_id, linked_at) VALUES ('idea_del_1', 'tsk_del_kept', 1)");
      const report = `trp_${"de".repeat(16)}`;
      sql.exec("INSERT INTO testing_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 1, ?, 1)", OWNER.id);
      sql.exec("INSERT INTO task_tester (task_id, principal_id, named_by, named_at) VALUES ('tsk_del_kept', ?, ?, 1)", MEMBER.id, OWNER.id);
      sql.exec("INSERT INTO qa_report (id, task_id, task_version, criteria_text, criteria_sha256, reporter_id, reporter_kind, by_assignee, method, overall, target_kind, commit_sha, commit_match, notes, created_at) VALUES (?, 'tsk_del_kept', 3, '- SECRET criterion', ?, ?, 'person', 1, 'manual', 'fail', 'commit', ?, 'merge', 'SECRET notes', 2)", report, "e".repeat(64), MEMBER.id, "c".repeat(40));
      sql.exec("INSERT INTO qa_report_item (report_id, item_no, item_sha256, result, note) VALUES (?, 1, ?, 'failed', 'SECRET note')", report, "f".repeat(64));
      sql.exec("INSERT INTO qa_report_evidence (report_id, seq, link) VALUES (?, 1, 'https://SECRET.example/run')", report);
      sql.exec("INSERT INTO qa_report_task (report_id, task_id, relation, linked_by, linked_at) VALUES (?, 'tsk_del_kept', 'bug', ?, 2)", report, MEMBER.id);
      // A report's evidence file names a stored file too (slice T5).
      sql.exec("INSERT INTO stored_object (id, name, size, sha256, state, token_hash, uploaded_by, created_at, upload_expires_at, removed_at) VALUES ('ast_del_qa', '', 1, ?, 'removed', '', 'per_del_x', 1, 1, 1)", "0".repeat(64));
      sql.exec("INSERT INTO qa_report_file (asset_id, task_id, report_id) VALUES ('ast_del_qa', 'tsk_del_kept', ?)", report);
      sql.exec("INSERT INTO submission (task_id, submission_no, task_version, note, submitted_by, submitted_org, created_at) VALUES ('tsk_del_kept', 1, 2, 'SECRET note', ?, ?, 1)", MEMBER.id, ORG);
      sql.exec("INSERT INTO submission_work_log (task_id, submission_no, source, state, reported_json, has_excerpts, controller_id, attached_by, attached_at, shared_by, shared_at, version) VALUES ('tsk_del_kept', 1, 'mcp', 'shared', ?, 0, ?, ?, 1, ?, 2, 2)", JSON.stringify({ instructions: ["SECRET item"], choices: [], checked: [], unverified: [] }), OWNER.id, MEMBER.id, OWNER.id);
      sql.exec("INSERT INTO design_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 1, ?, 1)", OWNER.id);
      sql.exec("INSERT INTO demo_revision (id, commit_sha, mockup_tree_sha, build_id, label, task_id, submission_no, source, state, requested_by, requested_at, served_at, approved_at) VALUES (?, ?, ?, ?, 'deldemolabel', 'tsk_del_kept', 1, 'draft', 'approved', ?, 1, 2, 3)", DEMO_REV, "e".repeat(40), "f".repeat(40), `bld_${"de".repeat(16)}`, OWNER.id);
      sql.exec("INSERT INTO demo_grant (principal_id, granted_by, granted_at) VALUES (?, ?, 1)", MEMBER.id, OWNER.id);
      sql.exec("INSERT INTO task_design_ref (task_id, revision_id, linked_by, linked_at) VALUES ('tsk_del_kept', ?, ?, 4)", DEMO_REV, OWNER.id);
      sql.exec("INSERT INTO task_deliverable (task_id, types, text, written_at) VALUES ('tsk_del_kept', 'decision,other', 'SECRET deliverable', 5)");
      sql.exec("INSERT INTO deliverable_setting (singleton, required, changed_by, changed_at) VALUES (1, 1, ?, 5)", OWNER.id);
      sql.exec("INSERT INTO task_input_author (task_id, input, author_id, author_org, first_written_at, written_at) VALUES ('tsk_del_kept', 'deliverable', ?, ?, 5, 5)", OWNER.id, ORG);
      sql.exec("INSERT INTO task_input_text (task_id, input, text_sha256, written_at) VALUES ('tsk_del_kept', 'deliverable', ?, 5)", "d".repeat(64));
    });
    expect((await del(id, OWNER)).status).toBe(200);
    await drain(id);
    const deletedAt = (await all(id, "SELECT deleted_at FROM room_deletion"))[0].deleted_at as number;
    // Issue 892, slice 3: the room's services are gone with the delete, and every database is owed its deletion at once,
    // so an operator's restore brings the room back with none. The record moves; its name and ID are never in a read.
    expect(await all(id, "SELECT count(*) AS n FROM app_service")).toEqual([{ n: 0 }]);
    expect(await all(id, "SELECT count(*) AS n FROM app_service_resource")).toEqual([{ n: 0 }]);
    expect(await all(id, "SELECT service_id, environment, cause, owed_at, gone_at FROM app_service_deletion")).toEqual([
      { service_id: `svc_${"d".repeat(32)}`, environment: "preview", cause: "room_deleted", owed_at: deletedAt, gone_at: null },
    ]);
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    // Its next wake is the erasure, 7 days on.
    expect(await nextAlarm(stub(id))).toBe(deletedAt + sevenDays);
    const at = async (now: number) => {
      await inRoom(id, (sql) => {
        sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
        sql.exec("DELETE FROM test_deletion_now");
        sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", now);
      });
      await alarmPass(stub(id));
    };
    await at(deletedAt + sevenDays - 1);
    expect(await all(id, "SELECT erased_at FROM room_deletion")).toEqual([{ erased_at: null }]);
    expect(await all(id, "SELECT count(*) AS n FROM task")).toEqual([{ n: 1 }]);
    expect(await all(id, "SELECT count(*) AS n FROM message")).toEqual([{ n: 1 }]);
    for (const table of [...APP_ENV_TABLES, ...CYCLE_TABLES, ...UPSTREAM_TABLES, ...DECISION_TABLES, ...TASK_TABLES, ...RELEASE_BRANCH_TABLES, ...PAYMENT_TABLES, ...SHIP_TABLES, ...SERVICE_TABLES, ...IDEA_TABLES, ...TESTING_TABLES, ...WORK_LOG_TABLES, ...DESIGN_TABLES, ...DELIVERABLE_TABLES]) expect(await all(id, `SELECT count(*) AS n FROM ${table}`), table).toEqual([{ n: 1 }]);
    expect(await all(id, "SELECT count(*) AS n FROM decision")).toEqual([{ n: 2 }]);
    expect(await all(id, "SELECT count(*) AS n FROM idea")).toEqual([{ n: 2 }]);
    await at(deletedAt + sevenDays);
    expect(await all(id, "SELECT erased_at FROM room_deletion")).toEqual([{ erased_at: deletedAt + sevenDays }]);
    for (const table of ["task", "message", "work_role", "invitation", "idempotency", "decision", "idea", ...APP_ENV_TABLES, ...CYCLE_TABLES, ...UPSTREAM_TABLES, ...DECISION_TABLES, ...TASK_TABLES, ...RELEASE_BRANCH_TABLES, ...PAYMENT_TABLES, ...SHIP_TABLES, ...SERVICE_TABLES, ...IDEA_TABLES, ...TESTING_TABLES, ...WORK_LOG_TABLES, ...DESIGN_TABLES, ...DELIVERABLE_TABLES]) {
      expect(await all(id, `SELECT count(*) AS n FROM ${table}`), table).toEqual([{ n: 0 }]);
    }
    // A release's record of what it was bound to keeps its IDs and loses its binding names, so the deletion job still holds a
    // database a script the erasure left could reach (PR 994's review, item 3).
    expect((await all(id, "SELECT bindings_json FROM release_services")).map((row: any) => JSON.parse(row.bindings_json))).toEqual([
      [{ kind: "d1", service_id: `svc_${"d".repeat(32)}`, resource_id: "dddddddd-0000-4000-8000-dddddddddddd" }],
    ]);
    // A billed database is never forgotten: its record, IDs only, stays through the erasure for the deletion job (issue 892).
    expect(await all(id, "SELECT service_id, environment, cause FROM app_service_deletion")).toEqual([{ service_id: `svc_${"d".repeat(32)}`, environment: "preview", cause: "room_deleted" }]);
    // The Demo's revision records, IDs, a commit and a label only, stay for the takedown (issue 979).
    expect(await all(id, "SELECT id, label FROM demo_revision")).toEqual([{ id: DEMO_REV, label: "deldemolabel" }]);
    expect(await all(id, "SELECT name, goal, context, status FROM workspace")).toEqual([{ name: "", goal: null, context: null, status: "deleted" }]);
    expect(await all(id, "SELECT * FROM room_track_record")).toEqual([{ task_id: "tsk_del_kept", contributor_id: MEMBER.id, approved_at: 7 }]);
    const dump = JSON.stringify(await all(id, "SELECT * FROM audit_event")) + JSON.stringify(await all(id, "SELECT * FROM event"));
    expect(dump).not.toContain("SECRET");
    expect(dump).not.toContain(NAME);
    // Nothing more is owed, so nothing wakes it for this again.
    await alarmPass(stub(id));
    expect(await all(id, "SELECT erased_at FROM room_deletion")).toEqual([{ erased_at: deletedAt + sevenDays }]);
    expect((await del(id, OWNER)).code).toBe("workspace_not_found");
  });
});

describe("a room deleted before room step 111", () => {
  // Step 111 (issue 977) rebuilt `task_input_author_kept` so a deleted room's erasure may delete authors; step 54's refused
  // every delete, so the erasure of a room with a recorded author aborted. Such a room gets no request (each answers 404),
  // so its alarm migrates it, and only a room awaiting its erasure: any other room's alarm still doesn't migrate.
  const STEP = 111;
  const sevenDays = 7 * 24 * 60 * 60 * 1000;
  const at = async (id: string, now: number) => {
    await inRoom(id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("DELETE FROM test_deletion_now");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", now);
    });
    await alarmPass(stub(id));
  };
  /** Holds the room before step 111, under step 54's trigger. */
  const beforeTheStep = (sql: any) => {
    sql.exec("DROP TRIGGER task_input_author_kept");
    sql.exec("CREATE TRIGGER task_input_author_kept BEFORE DELETE ON task_input_author BEGIN SELECT RAISE(ABORT, 'a task input author is kept'); END");
    rewindTo(sql, STEP);
  };

  it("erases on its next alarm once due, with no request, migrating first", async () => {
    const id = await room();
    const newest = await inRoom(id, schemaVersionOf);
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_del_stuck', 'SECRET title', 'SECRET', ?, ?, ?, 'completed', 3, 1, 7)", OWNER.id, MEMBER.id, ADMIN.id);
      sql.exec("INSERT INTO task_input_author (task_id, input, author_id, author_org, first_written_at, written_at) VALUES ('tsk_del_stuck', 'title', ?, ?, 1, 1)", OWNER.id, ORG);
      sql.exec("INSERT INTO task_input_author (task_id, input, author_id, author_org, unknown, first_written_at, written_at) VALUES ('tsk_del_stuck', 'instructions', '', '', 1, 1, 1)");
      sql.exec("INSERT INTO task_input_text (task_id, input, text_sha256, written_at) VALUES ('tsk_del_stuck', 'title', ?, 1)", "a".repeat(64));
    });
    expect((await del(id, OWNER)).status).toBe(200);
    await drain(id);
    const deletedAt = (await all(id, "SELECT deleted_at FROM room_deletion"))[0].deleted_at as number;
    await inRoom(id, beforeTheStep);
    // Not yet due: the alarm migrates the room and erases nothing.
    await at(id, deletedAt + sevenDays - 1);
    expect(await inRoom(id, schemaVersionOf)).toBe(newest);
    expect(await all(id, "SELECT erased_at FROM room_deletion")).toEqual([{ erased_at: null }]);
    expect(await all(id, "SELECT count(*) AS n FROM task_input_author")).toEqual([{ n: 2 }]);
    // Held back again, as a room the alarm finds on the deploy's first pass once its erasure is due.
    await inRoom(id, beforeTheStep);
    await at(id, deletedAt + sevenDays);
    expect(await inRoom(id, schemaVersionOf)).toBe(newest);
    expect(await all(id, "SELECT erased_at FROM room_deletion")).toEqual([{ erased_at: deletedAt + sevenDays }]);
    for (const table of ["task", "task_input_author", "task_input_text"]) expect(await all(id, `SELECT count(*) AS n FROM ${table}`), table).toEqual([{ n: 0 }]);
  });

  it("leaves a room that isn't deleted unmigrated by its alarm", async () => {
    const id = await room();
    const newest = await inRoom(id, schemaVersionOf);
    await inRoom(id, (sql) => rewindTo(sql, STEP));
    await alarmPass(stub(id));
    expect(await inRoom(id, schemaVersionOf)).toBe(STEP - 1);
    // Its next request migrates it, as always.
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).status).toBe(200);
    expect(await inRoom(id, schemaVersionOf)).toBe(newest);
  });
});

describe("restoring a deleted workroom (decision 276)", () => {
  // Listed in the test configuration's OPERATORS.
  const OPERATOR: Who = { id: "per_operator_one", kind: "person", org: "org_podster" };
  const restore = (id: string, who: Who, key?: string) => api(who, "POST", `/v1/moderation/workspaces/${id}/restore`, {}, { key });
  /** Test builds only: a restore that skips the room's first question, as one that asked before another restore committed. */
  const lateRestore = async (id: string) => {
    const res = await SELF.fetch(`https://api.internal/v1/moderation/workspaces/${id}/restore`, {
      method: "POST",
      headers: { "x-podster-assertion": await assertion(OPERATOR), "content-type": "application/json", "idempotency-key": `late-${crypto.randomUUID()}`, "x-test-restore-unchecked": ORG },
      body: "{}",
    });
    const text = await res.text();
    return { status: res.status, code: (text ? JSON.parse(text) : null)?.error?.code as string | undefined };
  };
  const slots = (org = ORG) => runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(org)), (_: any, state: any) =>
    state.storage.sql.exec("SELECT workspace_id FROM org_room").toArray().map((row: any) => row.workspace_id as string));
  /** A deleted room with a task and a message in it, its slot given back and its listing rows gone. */
  async function deleted() {
    const id = await room();
    await inRoom(id, (sql) => {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_res_1', 'Kept title', 'Kept', ?, ?, ?, 'accepted', 2, 1, 5)", OWNER.id, MEMBER.id, ADMIN.id);
      sql.exec("INSERT INTO message (id, task_id, sender_id, sender_org, body, created_at) VALUES ('msg_res_1', 'tsk_res_1', ?, ?, 'Kept body', 1)", OWNER.id, ORG);
      sql.exec("UPDATE workspace SET goal = 'Kept goal', context = 'Kept context', visibility = 'public', public_handle = ?, published_at = 1", `pub_${crypto.randomUUID().replace(/-/g, "")}`);
    });
    expect((await del(id, OWNER)).status).toBe(200);
    await drain(id);
    expect(await slots()).not.toContain(id);
    return id;
  }

  it("is a Podster operator's: the owner, an admin, an agent and an outsider are refused, and the room stays deleted", async () => {
    const id = await deleted();
    for (const who of [OWNER, ADMIN, MEMBER, GUEST, OUTSIDER]) {
      const r = await restore(id, who);
      expect([r.status, r.code], who.id).toEqual([403, "not_allowed"]);
    }
    // An agent is never an operator, whatever ID it carries: `podster_policy::moderation::is_operator`.
    expect(await all(id, "SELECT status FROM workspace")).toEqual([{ status: "deleted" }]);
    expect((await api(OWNER, "POST", `/v1/moderation/workspaces/${id}/restore`, {}, { key: null })).code).toBe("not_allowed");
    expect((await api(OPERATOR, "POST", `/v1/moderation/workspaces/${id}/restore`, {}, { key: null })).code).toBe("idempotency_key_required");
    expect((await restore("ws_does_not_exist_anywhere", OPERATOR)).code).toBe("workspace_not_found");
  });

  it("lists deleted rooms for operators only, by ID and times, until a restore or the end of their 7 days (ruling 93)", async () => {
    const id = await deleted();
    const DAY = 24 * 60 * 60 * 1000;
    const list = (who: Who) => api(who, "GET", "/v1/moderation/deleted-workspaces");
    const [{ deleted_at }] = await all(id, "SELECT deleted_at FROM room_deletion");
    const listed = await list(OPERATOR);
    expect(listed.status, listed.text).toBe(200);
    const row = listed.body.workspaces.find((w: any) => w.workspace_id === id);
    // IDs and times only: never its name, owner, organization or anything it held.
    expect(row).toEqual({ workspace_id: id, deleted_at, restorable_until: deleted_at + 7 * DAY });
    expect(listed.text).not.toContain(NAME);
    expect(listed.text).not.toContain(OWNER.id);
    expect(listed.text).not.toContain(ORG);
    const times = listed.body.workspaces.map((w: any) => w.deleted_at);
    expect(times).toEqual([...times].sort((a: number, b: number) => b - a));
    // Nobody else reads it: not the owner, an admin, an agent or an outsider.
    for (const who of [OWNER, ADMIN, MEMBER, OUTSIDER]) {
      const refused = await list(who);
      expect([refused.status, refused.code], who.id).toEqual([403, "not_allowed"]);
      expect(refused.text).not.toContain(id);
    }
    // A restore takes it off; deleting it again lists it again, with its new time.
    expect((await restore(id, OPERATOR)).status).toBe(200);
    expect((await list(OPERATOR)).body.workspaces.some((w: any) => w.workspace_id === id)).toBe(false);
    await drain(id);
    expect((await del(id, OWNER)).status).toBe(200);
    await drain(id);
    const again = (await list(OPERATOR)).body.workspaces.find((w: any) => w.workspace_id === id);
    expect(again?.deleted_at).toBeGreaterThanOrEqual(deleted_at);
    // Past its 7 days it isn't listed, as no restore could succeed.
    const index = BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName("deleted_rooms_index"));
    await runInDurableObject(index, (_: any, state: any) => void state.storage.sql.exec("UPDATE deleted_room SET deleted_at = ? WHERE workspace_id = ?", Date.now() - 7 * DAY - 1, id));
    expect((await list(OPERATOR)).body.workspaces.some((w: any) => w.workspace_id === id)).toBe(false);
    expect(await runInDurableObject(index, (_: any, state: any) => state.storage.sql.exec("SELECT workspace_id FROM deleted_room WHERE workspace_id = ?", id).toArray())).toEqual([]);
  });

  const INDEX = () => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName("deleted_rooms_index"));
  const indexRows = (id: string) => runInDurableObject(INDEX(), (_: any, state: any) =>
    state.storage.sql.exec("SELECT workspace_id FROM deleted_room WHERE workspace_id = ?", id).toArray());
  const indexCall = (path: string, body: object) =>
    INDEX().fetch(`https://principal/internal/deleted-rooms-${path}`, { method: "POST", body: JSON.stringify(body) }).then((res: Response) => res.json() as Promise<any>);

  it("takes a room off the list before its erasure, and every note drops rows past 7 days, read or not (PR 1093's review)", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const id = await deleted();
    expect(await indexRows(id)).toEqual([{ workspace_id: id }]);
    // Another room's row already past its 7 days goes at the next note, with no operator read.
    const stale = `ws_stale_${crypto.randomUUID().replace(/-/g, "")}`;
    await runInDurableObject(INDEX(), (_: any, state: any) => void state.storage.sql.exec("INSERT INTO deleted_room (workspace_id, deleted_at, noted_at) VALUES (?, ?, 1)", stale, Date.now() - 7 * DAY - 1));
    expect(await indexCall("note", { workspace_id: `ws_fresh_${crypto.randomUUID().replace(/-/g, "")}`, deleted_at: Date.now() })).toEqual({ noted: true });
    expect(await indexRows(stale)).toEqual([]);
    // A note of a delete already past its 7 days lists nothing.
    expect(await indexCall("note", { workspace_id: stale, deleted_at: Date.now() - 7 * DAY - 1 })).toEqual({ noted: false });
    expect(await indexRows(stale)).toEqual([]);
    // The erasure, once due, waits for the room's row to go, then erases.
    const [{ deleted_at }] = await all(id, "SELECT deleted_at FROM room_deletion");
    await inRoom(id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("DELETE FROM test_deletion_now");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deleted_at + 7 * DAY + 1);
    });
    await drain(id);
    expect((await all(id, "SELECT erased_at IS NOT NULL AS erased FROM room_deletion"))[0].erased).toBe(1);
    expect(await indexRows(id)).toEqual([]);
  });

  it("erases the room even when the index can't be reached, and no list shows its row after (PR 1093's re-review)", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const id = await deleted();
    expect(await indexRows(id)).toEqual([{ workspace_id: id }]);
    const [{ deleted_at }] = await all(id, "SELECT deleted_at FROM room_deletion");
    await inRoom(id, (sql) => {
      sql.exec("CREATE TABLE test_deleted_rooms_down (x INTEGER)");
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("DELETE FROM test_deletion_now");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deleted_at + 7 * DAY + 1);
    });
    await alarmPass(stub(id));
    // Erased on the first due pass: the erasure never waits on the index.
    expect((await all(id, "SELECT erased_at IS NOT NULL AS erased FROM room_deletion"))[0].erased).toBe(1);
    expect(await indexRows(id)).toEqual([{ workspace_id: id }]);
    // Its row, past its 7 days, goes by the index's own pruning before any list.
    await runInDurableObject(INDEX(), (_: any, state: any) => void state.storage.sql.exec("UPDATE deleted_room SET deleted_at = ? WHERE workspace_id = ?", Date.now() - 7 * DAY - 1, id));
    expect((await api(OPERATOR, "GET", "/v1/moderation/deleted-workspaces")).body.workspaces.some((w: any) => w.workspace_id === id)).toBe(false);
    expect(await indexRows(id)).toEqual([]);
  });

  it("never lists a room again from a note its restore overtook, but lists it again once deleted again (PR 1093's review)", async () => {
    const id = await deleted();
    const [{ deleted_at }] = await all(id, "SELECT deleted_at FROM room_deletion");
    expect((await restore(id, OPERATOR)).status).toBe(200);
    expect(await indexRows(id)).toEqual([]);
    // The alarm's note of the delete that restore undid, arriving after it: refused, and nothing is listed.
    expect(await indexCall("note", { workspace_id: id, deleted_at })).toEqual({ noted: false });
    expect(await indexRows(id)).toEqual([]);
    expect((await api(OPERATOR, "GET", "/v1/moderation/deleted-workspaces")).body.workspaces.some((w: any) => w.workspace_id === id)).toBe(false);
    // Deleted again later: a later time, so it is listed.
    await drain(id);
    expect((await del(id, OWNER)).status).toBe(200);
    await drain(id);
    expect(await indexRows(id)).toEqual([{ workspace_id: id }]);
  });

  const owingRows = (id: string) => runInDurableObject(INDEX(), (_: any, state: any) =>
    state.storage.sql.exec("SELECT workspace_id, deleted_at, owed, oldest_owed_at, wake_attempts, next_wake_at FROM owing_room WHERE workspace_id = ?", id).toArray()) as Promise<any[]>;

  it("keeps a room erased while it still owes its app's deletions on an operators-only owing list, and its erasure waits for that note (ruling of 2026-12-12)", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const id = await deleted();
    // A retired label's store owed its deletion, which no store provider here will delete.
    const label = `ow${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const storeName = `podster-store-${crypto.randomUUID().replace(/-/g, "")}`;
    await inRoom(id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_app_store_provider_off (x INTEGER)");
      sql.exec("INSERT INTO app_label (label, kind, current, created_at, retired_at) VALUES (?, 'production', NULL, 1, 2)", label);
      sql.exec("INSERT INTO app_store (label, kind, store_name, store_id, recorded_at, create_sent_at, made_at, delete_owed_at, delete_cause, delete_next_at, updated_at) VALUES (?, 'd1', ?, ?, 1, 1, 2, 5, 'label_retired', 5, 5)", label, storeName, crypto.randomUUID());
    });
    const owing = (who: Who) => api(who, "GET", "/v1/moderation/deleted-workspaces/owing");
    const restorable = async () => (await api(OPERATOR, "GET", "/v1/moderation/deleted-workspaces")).body.workspaces.map((w: any) => w.workspace_id);
    // Inside its 7 days it is restorable, not owing.
    expect(await restorable()).toContain(id);
    expect((await owing(OPERATOR)).body.workspaces.some((w: any) => w.workspace_id === id)).toBe(false);
    // Due its erasure while the index can't be reached: the erasure waits, since what is owed must be recorded first.
    const [{ deleted_at }] = await all(id, "SELECT deleted_at FROM room_deletion");
    await inRoom(id, (sql) => {
      sql.exec("CREATE TABLE test_deleted_rooms_down (x INTEGER)");
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("DELETE FROM test_deletion_now");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deleted_at + 7 * DAY + 1);
    });
    await alarmPass(stub(id));
    expect((await all(id, "SELECT erased_at IS NOT NULL AS erased FROM room_deletion"))[0].erased).toBe(0);
    expect(await owingRows(id)).toEqual([]);
    // The index answers again: noted as owing, off the restorable list, then erased.
    await inRoom(id, (sql) => void sql.exec("DROP TABLE test_deleted_rooms_down"));
    await alarmPass(stub(id));
    expect((await all(id, "SELECT erased_at IS NOT NULL AS erased FROM room_deletion"))[0].erased).toBe(1);
    expect(await indexRows(id)).toEqual([]);
    expect(await restorable()).not.toContain(id);
    const listed = await owing(OPERATOR);
    expect(listed.status, listed.text).toBe(200);
    // IDs, counts and times only: never its name, owner, organization, label or the store's name or ID.
    expect(listed.body.workspaces.find((w: any) => w.workspace_id === id)).toEqual({ workspace_id: id, deleted_at, owed: 1, oldest_owed_at: 5 });
    for (const secret of [NAME, OWNER.id, ORG, label, storeName]) expect(listed.text).not.toContain(secret);
    // The store's record outlived the erasure, for its deletion job.
    expect(await all(id, "SELECT label FROM app_store")).toEqual([{ label }]);
    // Operators only: the owner, an admin, an agent and an outsider are refused, as on every operators' route.
    for (const who of [OWNER, ADMIN, MEMBER, OUTSIDER]) {
      const refused = await owing(who);
      expect([refused.status, refused.code], who.id).toEqual([403, "not_allowed"]);
      expect(refused.text).not.toContain(id);
    }
    // Past its 7 days, the index's pruning of restorable rooms leaves an owing room alone.
    await indexCall("note", { workspace_id: `ws_fresh_${crypto.randomUUID().replace(/-/g, "")}`, deleted_at: Date.now() });
    expect((await owingRows(id)).map((row) => row.owed)).toEqual([1]);
    // The room's own answer to the index's wake: what it owes, then nothing once its store is gone.
    const ask = () => stub(id).fetch("https://workspace/internal/room-deletion-owing", { method: "POST", body: "{}" }).then((res: Response) => res.json() as Promise<any>);
    expect(await ask()).toEqual({ owed: 1, oldest_owed_at: 5 });
    await inRoom(id, (sql) => void sql.exec("UPDATE app_store SET gone_at = 6, delete_next_at = NULL"));
    expect(await ask()).toEqual({ owed: 0, oldest_owed_at: null });
    // A room that was never made owes nothing.
    expect(await stub(`ws_never_${crypto.randomUUID().replace(/-/g, "")}`).fetch("https://workspace/internal/room-deletion-owing", { method: "POST", body: "{}" }).then((res: Response) => res.json())).toEqual({ owed: 0, oldest_owed_at: null });
  });

  it("migrates a restored room still owed its slot from its alarm after a deploy, and takes the slot again (PR 1154's merge with 1153)", async () => {
    const id = await deleted();
    expect((await restore(id, OPERATOR)).status).toBe(200);
    // The alarm gave the slot up before the restore, so the restored room owes taking it again.
    expect(await all(id, "SELECT id FROM room_slot_owed")).toEqual([{ id: 1 }]);
    const newest = await inRoom(id, schemaVersionOf);
    await inRoom(id, (sql) => rewindTo(sql, 111));
    await alarmPass(stub(id));
    expect(await inRoom(id, schemaVersionOf)).toBe(newest);
    expect(await all(id, "SELECT id FROM room_slot_owed")).toEqual([]);
    expect(await slots()).toContain(id);
  });

  it("erases a deleted room owing nothing without an owing note, and clears one an earlier uncommitted erasure left (ruling of 2026-12-12; PR 1154's review)", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const id = await deleted();
    const [{ deleted_at }] = await all(id, "SELECT deleted_at FROM room_deletion");
    // As an earlier pass leaves it when it noted owing and its erasure then didn't commit, and the room has since come to
    // owe nothing.
    expect(await indexCall("owing", { workspace_id: id, deleted_at, owed: 1, oldest_owed_at: 5 })).toEqual({ owing: true });
    await inRoom(id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("DELETE FROM test_deletion_now");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deleted_at + 7 * DAY + 1);
    });
    await alarmPass(stub(id));
    expect((await all(id, "SELECT erased_at IS NOT NULL AS erased FROM room_deletion"))[0].erased).toBe(1);
    expect(await indexRows(id)).toEqual([]);
    expect(await owingRows(id)).toEqual([]);
  });

  it("records an owing room's latest count, removes it at nothing owed, and backs off a wake that wasn't answered (ruling of 2026-12-12)", async () => {
    const room = () => `ws_owing_${crypto.randomUUID().replace(/-/g, "")}`;
    const [a, b, c] = [room(), room(), room()];
    // Noted as owing, due a wake at once; the restorable row it had goes.
    expect(await indexCall("note", { workspace_id: a, deleted_at: Date.now() })).toEqual({ noted: true });
    const before = Date.now();
    expect(await indexCall("owing", { workspace_id: a, deleted_at: 1, owed: 3, oldest_owed_at: 100 })).toEqual({ owing: true });
    expect(await indexRows(a)).toEqual([]);
    const [first] = await owingRows(a);
    expect(first).toMatchObject({ deleted_at: 1, owed: 3, oldest_owed_at: 100, wake_attempts: 0 });
    expect(first.next_wake_at).toBeGreaterThanOrEqual(before);
    // Noting again records what the room owes now, read from its own records, and keeps a wake already due.
    await indexCall("owing", { workspace_id: a, deleted_at: 1, owed: 3, oldest_owed_at: 100 });
    expect(await owingRows(a)).toEqual([first]);
    await indexCall("owing", { workspace_id: a, deleted_at: 1, owed: 2, oldest_owed_at: 150 });
    expect((await owingRows(a))[0]).toMatchObject({ owed: 2, oldest_owed_at: 150, next_wake_at: first.next_wake_at });
    // A note not of the form is refused, and changes nothing.
    for (const bad of [{ owed: 2 }, { owed: -1, oldest_owed_at: 1 }, { owed: 1.5, oldest_owed_at: 1 }, { owed: 2, oldest_owed_at: 0 }]) {
      const refused = await indexCall("owing", { workspace_id: a, deleted_at: 1, ...bad });
      expect(refused.error?.code, JSON.stringify(bad)).toBe("invalid_argument");
    }
    expect((await owingRows(a))[0]).toMatchObject({ owed: 2, oldest_owed_at: 150 });
    // Due rooms, longest waiting first; answers recorded: one answered, one didn't, one owes nothing.
    await indexCall("owing", { workspace_id: b, deleted_at: 1, owed: 1, oldest_owed_at: 1 });
    await indexCall("owing", { workspace_id: c, deleted_at: 1, owed: 1, oldest_owed_at: 1 });
    const due = (await indexCall("owing-due", {})).workspaces as string[];
    expect(due).toEqual(expect.arrayContaining([a, b, c]));
    const woke = Date.now();
    expect(await indexCall("owing-woken", { results: [
      { workspace_id: a, owed: 1, oldest_owed_at: 100 },
      { workspace_id: b, failed: true },
      { workspace_id: c, owed: 0, oldest_owed_at: null },
      { workspace_id: room(), owed: 4, oldest_owed_at: 9 },
    ] })).toEqual({ recorded: 3 });
    const HOUR = 55 * 60 * 1000;
    const [answered] = await owingRows(a);
    expect(answered).toMatchObject({ owed: 1, wake_attempts: 0 });
    expect(answered.next_wake_at).toBeGreaterThanOrEqual(woke + HOUR);
    const [missed] = await owingRows(b);
    expect(missed.wake_attempts).toBe(1);
    expect(missed.next_wake_at).toBeGreaterThanOrEqual(woke + 2 * HOUR);
    expect(await owingRows(c)).toEqual([]);
    // Neither is due again yet; a second miss doubles the wait, up to a day.
    const again = (await indexCall("owing-due", {})).workspaces as string[];
    expect(again).not.toContain(a);
    expect(again).not.toContain(b);
    for (let n = 0; n < 5; n++) await indexCall("owing-woken", { results: [{ workspace_id: b, failed: true }] });
    const last = Date.now();
    await indexCall("owing-woken", { results: [{ workspace_id: b, failed: true }] });
    const [capped] = await owingRows(b);
    expect(capped.wake_attempts).toBe(7);
    // At least a day on (55 minutes doubled seven times, capped at a day).
    expect(capped.next_wake_at).toBeGreaterThanOrEqual(last + 24 * 60 * 60 * 1000);
    // Nothing owed removes a room; noting it again is idempotent.
    expect(await indexCall("owing", { workspace_id: a, deleted_at: 1, owed: 0 })).toEqual({ owing: false });
    expect(await indexCall("owing", { workspace_id: a, deleted_at: 1, owed: 0 })).toEqual({ owing: false });
    expect(await owingRows(a)).toEqual([]);
    for (const id of [b]) await indexCall("owing", { workspace_id: id, deleted_at: 1, owed: 0 });
  });

  it("says a room that had an app comes back without its app's data (issue 892, the design's section 8; SVC-10's notice)", async () => {
    const id = await room();
    await inRoom(id, (sql) => void sql.exec("INSERT INTO app_label (label, current, created_at) VALUES (?, 1, 1)", `rs${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`));
    expect((await del(id, OWNER)).status).toBe(200);
    await drain(id);
    const restored = await restore(id, OPERATOR);
    expect(restored.status, restored.text).toBe(200);
    expect(restored.body).toEqual({
      status: "archived",
      visibility: "private",
      notice: "Restoring this room doesn’t bring back its app data. Its app’s store and databases were deleted when the room was deleted, or are still being deleted. Cloudflare keeps a recoverable copy for up to 7 days, which Podster doesn’t restore.",
    });
  });

  it("brings the room back archived and private, with its content and its owner's place, and nothing the delete ended", async () => {
    const id = await deleted();
    const key = `res-${crypto.randomUUID()}`;
    const first = await restore(id, OPERATOR, key);
    expect(first.status, first.text).toBe(200);
    // A room that never had an app: nothing to say of its data.
    expect(first.body).toEqual({ status: "archived", visibility: "private", notice: null });
    expect(await restore(id, OPERATOR, key)).toEqual(first);
    expect(await all(id, "SELECT name, goal, context, status, visibility FROM workspace")).toEqual([{ name: NAME, goal: "Kept goal", context: "Kept context", status: "archived", visibility: "private" }]);
    expect(await all(id, "SELECT * FROM room_deletion")).toEqual([]);
    // The owner reads it again, with its tasks and messages as they were.
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).status).toBe(200);
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}/tasks/tsk_res_1`)).body.task.title).toBe("Kept title");
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}/tasks/tsk_res_1/messages`)).body.messages.map((m: any) => m.body)).toEqual(["Kept body"]);
    // Everyone else's place stays ended.
    for (const who of [ADMIN, MEMBER, GUEST]) expect((await api(who, "GET", `/v1/workspaces/${id}`)).status, who.id).not.toBe(200);
    expect(await all(id, "SELECT count(*) AS n FROM member WHERE revoked_at IS NULL")).toEqual([{ n: 0 }]);
    // ID-only, told to the owner, and recorded in the room as Podster's act (decision 158): the operator is named only in the
    // operators' own record.
    const event = await all(id, "SELECT id, actor_id, task_id FROM event WHERE type = 'workspace.restored'");
    expect(event).toEqual([{ id: expect.any(String), actor_id: "podster", task_id: null }]);
    expect((await all(id, "SELECT recipient_principal_id AS r FROM outbox WHERE event_id = ?", event[0].id)).map((o: any) => o.r)).toEqual([OWNER.id]);
    expect(await all(id, "SELECT actor_id, actor_kind FROM audit_event WHERE action = 'workspace.restored'")).toEqual([{ actor_id: "podster", actor_kind: "system" }]);
    expect(JSON.stringify(await all(id, "SELECT * FROM audit_event")) + JSON.stringify(await all(id, "SELECT * FROM event"))).not.toContain(OPERATOR.id);
    // The organization's slot is held again, and the owner lists it once its row is written. The alarm had given the slot
    // up, so the room also records it as owed until its own alarm has confirmed it, which the Worker's reserve already did.
    expect(await slots()).toContain(id);
    expect(await all(id, "SELECT count(*) AS n FROM room_slot_owed")).toEqual([{ n: 1 }]);
    await drain(id);
    expect(await all(id, "SELECT count(*) AS n FROM room_slot_owed")).toEqual([{ n: 0 }]);
    expect(await slots()).toContain(id);
    const listed = (await api(OWNER, "GET", "/v1/workspaces")).body.workspaces.find((w: any) => w.workspace_id === id);
    expect(listed).toMatchObject({ workspace_id: id, status: "archived", role: "owner" });
    // Nothing runs until the owner unarchives, and nothing more is owed to the alarm.
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "x", instructions: "y" })).code).toBe("workspace_archived");
    expect((await restore(id, OPERATOR)).code).toBe("invalid_transition");
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/unarchive`, { policy_version: await version(id) })).status).toBe(200);
  });

  it("keeps every task input author again once restored", async () => {
    const id = await deleted();
    await inRoom(id, (sql) => sql.exec("INSERT INTO task_input_author (task_id, input, author_id, author_org, first_written_at, written_at) VALUES ('tsk_res_1', 'title', ?, ?, 1, 1)", OWNER.id, ORG));
    expect((await restore(id, OPERATOR)).status).toBe(200);
    const refused = await inRoom(id, (sql) => { try { sql.exec("DELETE FROM task_input_author"); return null; } catch (e) { return String(e); } });
    expect(String(refused)).toMatch(/kept/);
    expect(await all(id, "SELECT count(*) AS n FROM task_input_author")).toEqual([{ n: 1 }]);
  });

  it("is refused once 7 days have passed, or the erasure has run", async () => {
    const id = await deleted();
    const deletedAt = (await all(id, "SELECT deleted_at FROM room_deletion"))[0].deleted_at as number;
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    await inRoom(id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deletedAt + sevenDays);
    });
    // Due, and not yet erased: still closed.
    const due = await restore(id, OPERATOR);
    expect([due.status, due.code]).toEqual([409, "restore_window_closed"]);
    await alarmPass(stub(id));
    expect((await all(id, "SELECT erased_at IS NOT NULL AS erased FROM room_deletion"))[0].erased).toBe(1);
    await inRoom(id, (sql) => sql.exec("DROP TABLE test_deletion_now"));
    expect((await restore(id, OPERATOR)).code).toBe("restore_window_closed");
    expect(await all(id, "SELECT status FROM workspace")).toEqual([{ status: "deleted" }]);
    expect(await slots()).not.toContain(id);
  });

  it("never gives back the slot a restore that won a race took", async () => {
    const id = await deleted();
    expect((await restore(id, OPERATOR)).status).toBe(200);
    expect(await slots()).toContain(id);
    // A late restore finds the room already holding its slot, is refused, and takes nothing back.
    expect(await lateRestore(id)).toEqual({ status: 409, code: "invalid_transition" });
    expect(await slots()).toContain(id);
    // One that took the slot first and lost the race doesn't give it back either: the room isn't deleted any more.
    await runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(ORG)), (_: any, state: any) => state.storage.sql.exec("DELETE FROM org_room WHERE workspace_id = ?", id));
    expect(await lateRestore(id)).toEqual({ status: 409, code: "invalid_transition" });
    expect(await slots()).toContain(id);
  });

  it("gives back a slot it took when the room refuses and is still deleted", async () => {
    const id = await deleted();
    await inRoom(id, (sql) => sql.exec("UPDATE room_deletion SET erased_at = 1"));
    expect(await lateRestore(id)).toEqual({ status: 409, code: "restore_window_closed" });
    expect(await slots()).not.toContain(id);
  });

  it("takes the slot again when the alarm gave it up around the restore, and keeps trying while none is free", async () => {
    // Deleted, with the slot still held: the Worker's reserve would find it held and take nothing.
    const id = await room();
    expect((await del(id, OWNER)).status).toBe(200);
    expect(await slots()).toContain(id);
    // The alarm's release lands between that reserve and the restore.
    await runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(ORG)), (_: any, state: any) => state.storage.sql.exec("DELETE FROM org_room WHERE workspace_id = ?", id));
    await inRoom(id, (sql) => sql.exec("UPDATE room_deletion SET slot_released_at = 1"));
    const restored = await stub(id).fetch("https://do/internal/operator-room-restore", { method: "POST", body: JSON.stringify({ operator: OPERATOR.id, key: `race-${crypto.randomUUID()}` }) });
    expect(restored.status).toBe(200);
    expect(await slots()).not.toContain(id);
    expect(await all(id, "SELECT attempts FROM room_slot_owed")).toEqual([{ attempts: 0 }]);
    // The organization is full: the room stays owed, and says why.
    const principal = BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(ORG));
    const fillers = Array.from({ length: 20 - (await slots()).length }, (_, n) => `ws_owed_filler_${n}`);
    await runInDurableObject(principal, (_: any, state: any) => {
      for (const filler of fillers) state.storage.sql.exec("INSERT INTO org_room (workspace_id) VALUES (?)", filler);
    });
    try {
      await alarmPass(stub(id));
      expect(await all(id, "SELECT attempts, last_code FROM room_slot_owed")).toEqual([{ attempts: 1, last_code: "limit_exceeded" }]);
      expect(await nextAlarm(stub(id))).not.toBeNull();
    } finally {
      await runInDurableObject(principal, (_: any, state: any) => {
        for (const filler of fillers) state.storage.sql.exec("DELETE FROM org_room WHERE workspace_id = ?", filler);
      });
    }
    await alarmPass(stub(id));
    expect(await all(id, "SELECT count(*) AS n FROM room_slot_owed")).toEqual([{ n: 0 }]);
    expect(await slots()).toContain(id);
  });

  it("is refused when the organization has no room slot free, and takes none", async () => {
    const id = await deleted();
    const principal = BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(ORG));
    const held = (await slots()).length;
    const fillers = Array.from({ length: 20 - held }, (_, n) => `ws_res_filler_${n}`);
    await runInDurableObject(principal, (_: any, state: any) => {
      for (const filler of fillers) state.storage.sql.exec("INSERT INTO org_room (workspace_id) VALUES (?)", filler);
    });
    try {
      const full = await restore(id, OPERATOR);
      expect([full.status, full.code]).toEqual([409, "limit_exceeded"]);
      expect(await all(id, "SELECT status FROM workspace")).toEqual([{ status: "deleted" }]);
      expect(await slots()).not.toContain(id);
    } finally {
      await runInDurableObject(principal, (_: any, state: any) => {
        for (const filler of fillers) state.storage.sql.exec("DELETE FROM org_room WHERE workspace_id = ?", filler);
      });
    }
    expect((await restore(id, OPERATOR)).status).toBe(200);
  });
});

describe("a deleted room whose slot won't give back (the 2026-12-12 audit's Rooms row)", () => {
  // The erasure keeps its 7 days whatever the slot does; the deletion's own row, which the erasure keeps, goes on owing the
  // slot, so the alarm keeps asking, with its backoff, until the organization's object confirms, and then never again.
  const DAY = 24 * 60 * 60 * 1000;
  const STEP = 111;
  const principal = () => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(ORG));
  const holds = (id: string) => runInDurableObject(principal(), (_: any, state: any) =>
    state.storage.sql.exec("SELECT 1 AS held FROM org_room WHERE workspace_id = ?", id).toArray().length === 1) as Promise<boolean>;
  const released = async (id: string) => (await all(id, "SELECT slot_released_at FROM room_deletion"))[0].slot_released_at as number | null;
  const listed = (id: string) => runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName("deleted_rooms_index")), (_: any, state: any) =>
    state.storage.sql.exec("SELECT 1 AS listed FROM deleted_room WHERE workspace_id = ?", id).toArray().length === 1) as Promise<boolean>;

  /** A deleted room whose slot release fails on every pass, erased 7 days on, its organization still holding its slot. */
  async function erasedStillHeld() {
    const id = await room();
    expect(await holds(id)).toBe(true);
    expect((await del(id, OWNER)).status).toBe(200);
    await inRoom(id, (sql) => sql.exec("CREATE TABLE test_slot_release_down (x INTEGER)"));
    await drain(id);
    expect(await holds(id)).toBe(true);
    expect(await released(id)).toBeNull();
    const [{ deleted_at }] = await all(id, "SELECT deleted_at FROM room_deletion");
    await inRoom(id, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
      sql.exec("DELETE FROM test_deletion_now");
      sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", (deleted_at as number) + 7 * DAY + 1);
    });
    await alarmPass(stub(id));
    // Erased on time: the slot doesn't hold the erasure up.
    expect((await all(id, "SELECT erased_at IS NOT NULL AS erased FROM room_deletion"))[0].erased).toBe(1);
    expect(await all(id, "SELECT name FROM workspace")).toEqual([{ name: "" }]);
    expect(await holds(id)).toBe(true);
    expect(await released(id)).toBeNull();
    return id;
  }

  it("keeps trying after the erasure, then gives the slot back once and never again", async () => {
    const id = await erasedStillHeld();
    // Still failing: the alarm keeps coming back, and the slot stays owed.
    for (let n = 0; n < 3; n++) {
      expect(await nextAlarm(stub(id))).not.toBeNull();
      await alarmPass(stub(id));
      expect(await holds(id)).toBe(true);
      expect(await released(id)).toBeNull();
    }
    // The organization's object answers: the slot is given back and the release recorded.
    await inRoom(id, (sql) => sql.exec("DROP TABLE test_slot_release_down"));
    await alarmPass(stub(id));
    expect(await holds(id)).toBe(false);
    const at = await released(id);
    expect(at).not.toBeNull();
    // An erased room is never listed for the operators again by a later pass.
    expect(await listed(id)).toBe(false);
    // Never given back twice: with the organization holding this ID again, later passes leave it, and the record stands.
    await runInDurableObject(principal(), (_: any, state: any) => void state.storage.sql.exec("INSERT INTO org_room (workspace_id) VALUES (?)", id));
    await drain(id);
    expect(await holds(id)).toBe(true);
    expect(await released(id)).toBe(at);
    await runInDurableObject(principal(), (_: any, state: any) => void state.storage.sql.exec("DELETE FROM org_room WHERE workspace_id = ?", id));
  });

  it("is migrated by its alarm after a deploy while it still owes the slot, and gives it back", async () => {
    const id = await erasedStillHeld();
    const newest = await inRoom(id, schemaVersionOf);
    await inRoom(id, (sql) => {
      rewindTo(sql, STEP);
      sql.exec("DROP TABLE test_slot_release_down");
    });
    await alarmPass(stub(id));
    expect(await inRoom(id, schemaVersionOf)).toBe(newest);
    expect(await holds(id)).toBe(false);
    expect(await released(id)).not.toBeNull();
  });

  it("gives the slot back once when nothing fails, and later passes never ask again", async () => {
    const id = await room();
    expect((await del(id, OWNER)).status).toBe(200);
    await drain(id);
    expect(await holds(id)).toBe(false);
    const at = await released(id);
    expect(at).not.toBeNull();
    await runInDurableObject(principal(), (_: any, state: any) => void state.storage.sql.exec("INSERT INTO org_room (workspace_id) VALUES (?)", id));
    await drain(id);
    expect(await holds(id)).toBe(true);
    expect(await released(id)).toBe(at);
    await runInDurableObject(principal(), (_: any, state: any) => void state.storage.sql.exec("DELETE FROM org_room WHERE workspace_id = ?", id));
  });
});
