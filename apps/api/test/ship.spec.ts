import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { recordMerges, syncBranch } from "./release-moves";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Issue 891 (the architect's rulings 23, 31 and 32 of 2026-12-03): the room's Ship switch, `setShip`
// (`PUT /v1/workspaces/{ws}/ship`). On by default, off and locked in a room on an existing repository, and turned by the
// owner or a human admin, people only. While it's off every Ship write answers 409 `ship_off` after who is asking, and
// turning it on is the one Ship write still allowed. Turning it off takes nothing down and deletes nothing.
//
// The rooms are release-request.spec.ts's: release on, a ready repository, a member holding a `deploy` grant, a completed
// task whose merge Podster confirmed, and the provider switched off. Nothing here has run against staging.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };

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
  if (method !== "GET") headers["idempotency-key"] = `ship-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());

/** Release, previews and app variables switched on for the test Worker, as on staging, while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  const tables = ["test_releases_on", "test_previews_on", "test_app_env_on"];
  for (const t of tables) await BINDINGS.DB.prepare(`CREATE TABLE ${t} (x INTEGER)`).run();
  try { return await run(); } finally { for (const t of tables) await BINDINGS.DB.prepare(`DROP TABLE ${t}`).run(); }
}

/** An agent, registered once, made a member of each room. */
const AGENT: Who = { id: "agt_ship_agent", org: "org_ship_agents", kind: "agent" };

const SHA = "e1".repeat(20);
const REPO_ID = 987650891;
const TASK = "tsk_ship_1";
const T = 1_800_000_000_000;
let rooms = 0;
const made: string[] = [];

type Room = { room: string; owner: Who; admin: Who; requester: Who; guest: Who };
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_ship_${n}`;
  const owner: Who = { id: `per_ship_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Ship" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  const requester: Who = { id: `per_ship_req_${n}`, org };
  const admin: Who = { id: `per_ship_adm_${n}`, org };
  const guest: Who = { id: `per_ship_guest_${n}`, org: `org_ship_guest_${n}` };
  await inRoom(id, (sql) => {
    for (const [who, role] of [[requester, "member"], [admin, "admin"], [guest, "guest"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, who.org, role, owner.id);
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", AGENT.id, AGENT.org, owner.id);
    sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `ship-${n}`);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podsterx/ship', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO_ID, owner.id);
    sql.exec("INSERT INTO provider_grant (id, principal_id, provider, provider_repo_id, action, delegated_by, created_at) VALUES ('pgr_ship', ?, 'github', ?, 'deploy', ?, 1)", requester.id, REPO_ID, owner.id);
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Ship it', 'x', ?, ?, 'completed', 1, 1, 1)", TASK, requester.id, admin.id);
    sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES (?, ?, 7, 1, 'succeeded', ?, 1, 1, ?, 1, 1)", TASK, REPO_ID, SHA, admin.id);
    recordMerges(sql);
    sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 3, 2, ?, 1, 1)", owner.id);
    sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
  });
  await syncBranch(id);
  await manualAlarms(stub(id));
  return { room: id, owner, admin, requester, guest };
}

const path = (r: Room, rest = "") => `/v1/workspaces/${r.room}${rest}`;
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const read = (r: Room, who: Who = r.owner) => api(who, "GET", path(r));
const policyVersion = async (r: Room) => (await read(r)).body.policy_version as number;
const setShip = async (r: Room, on: boolean, who: Who = r.owner) => api(who, "PUT", path(r, "/ship"), { policy_version: await policyVersion(r), ship: on });
const shipOf = (body: any) => [body.ship_enabled, body.ship_locked, body.ship_off_by];
/** What a Ship write could change, so a refusal can be shown to have changed nothing. */
const everything = (r: Room) => inRoom(r.room, (sql) => JSON.stringify(["release", "release_config", "app_label", "app_env_var", "audit_event", "event", "outbox", "serve_state", "script_delete", "unpublish", "preview_slot", "hostname_request"]
  .filter((t) => sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", t).toArray().length)
  .map((table) => sql.exec(`SELECT * FROM ${table}`).toArray())));

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_ship_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

describe("the room's Ship switch (issue 891, ruling 23)", () => {
  it("is on by default, and only the owner or a human admin turns it, never a member, a guest or an agent", async () => {
    const r = await room();
    expect(shipOf((await read(r)).body)).toEqual([true, false, null]);
    for (const who of [r.requester, r.guest, AGENT]) expect(refused(await setShip(r, false, who)), who.id).toEqual([403, "not_allowed"]);
    const outbox = await all(r.room, "SELECT count(*) AS n FROM outbox");
    const version = await policyVersion(r);
    const off = await setShip(r, false);
    expect(off.status, off.text).toBe(200);
    expect(off.body).toEqual({ ship: false, locked: false, policy_version: version + 1 });
    // Saving the value already there changes nothing.
    expect((await setShip(r, false, r.admin)).body).toEqual({ ship: false, locked: false, policy_version: version + 1 });
    expect((await setShip(r, true, r.admin)).body).toEqual({ ship: true, locked: false, policy_version: version + 2 });
    expect(refused(await api(r.owner, "PUT", path(r, "/ship"), { policy_version: version, ship: false }))).toEqual([409, "version_conflict"]);
    expect(refused(await api(r.owner, "PUT", path(r, "/ship"), { policy_version: version + 2, ship: "no" }))).toEqual([400, "invalid_argument"]);
    expect(refused(await api(r.owner, "PUT", path(r, "/ship"), { policy_version: version + 2, ship: false, extra: 1 }))).toEqual([400, "invalid_argument"]);
    expect(await all(r.room, "SELECT actor_id, action, prior_json, new_json FROM audit_event WHERE action = 'workspace.ship_changed' ORDER BY seq")).toEqual([
      { actor_id: r.owner.id, action: "workspace.ship_changed", prior_json: '{"ship":true}', new_json: '{"ship":false}' },
      { actor_id: r.admin.id, action: "workspace.ship_changed", prior_json: '{"ship":false}', new_json: '{"ship":true}' },
    ]);
    // IDs only: no task, no subject, nothing about which way, and nobody is notified. Everyone in the room sees it.
    expect(await all(r.room, "SELECT actor_id, task_id, subject_id, reason FROM event WHERE type = 'workspace.ship_changed' ORDER BY seq")).toEqual([
      { actor_id: r.owner.id, task_id: null, subject_id: null, reason: null }, { actor_id: r.admin.id, task_id: null, subject_id: null, reason: null },
    ]);
    expect(await all(r.room, "SELECT count(*) AS n FROM outbox")).toEqual(outbox);
    const seen = (await api(r.guest, "GET", path(r, "/activity?order=newest"))).body.events.map((e: any) => e.type);
    expect(seen).toContain("workspace.ship_changed");
  });

  it("tells everyone in the room whether it's on, and names who turned it off only to people who aren't guests", async () => {
    const r = await room();
    expect((await setShip(r, false, r.admin)).status).toBe(200);
    for (const who of [r.owner, r.admin, r.requester]) expect(shipOf((await read(r, who)).body), who.id).toEqual([false, false, r.admin.id]);
    for (const who of [r.guest, AGENT]) expect(shipOf((await read(r, who)).body), who.id).toEqual([false, false, null]);
    expect((await setShip(r, true)).status).toBe(200);
    expect(shipOf((await read(r, r.requester)).body)).toEqual([true, false, null]);
  });

  it("refuses every write that publishes, extends or changes what's live with ship_off after who is asking, and changes nothing", async () => {
    const r = await room();
    await switchedOn(async () => {
      // A release awaiting approval from before Ship went off, which stays awaiting it.
      const waiting = await api(r.requester, "POST", path(r, "/releases"), { task_id: TASK, commit_sha: SHA });
      expect(waiting.status, waiting.text).toBe(200);
      expect((await setShip(r, false)).status).toBe(200);
      const before = await everything(r);
      const rel = waiting.body.id as string;
      const label = (await all(r.room, "SELECT label FROM app_label"))[0].label as string;
      const writes: [Who, string, string, unknown][] = [
        [r.requester, "POST", "/releases", { task_id: TASK, commit_sha: SHA }],
        [r.owner, "POST", `/releases/${rel}/approve`, {}],
        [r.requester, "POST", `/releases/rel_${"ab".repeat(16)}/rollback`, {}],
        [r.owner, "POST", `/tasks/${TASK}/preview`, { commit_sha: SHA }],
        [r.owner, "PUT", "/release-config", { enabled: true, expected_version: 3 }],
        [r.owner, "PUT", "/app-env/API_URL", { kind: "plain", value: "https://example.com", expected_version: 0 }],
        [r.owner, "DELETE", "/app-env/API_URL", { expected_version: 0 }],
        [r.owner, "PUT", "/app-hostname", { hostname: "app.example.com" }],
        [r.owner, "POST", "/app-hostname/check", {}],
        [r.owner, "PUT", "/preview-hostname", { hostname: "preview.example.com" }],
        [r.owner, "POST", "/preview-hostname/check", {}],
      ];
      for (const [who, method, rest, body] of writes) {
        expect(refused(await api(who, method, path(r, rest), body)), `${method} ${rest}`).toEqual([409, "ship_off"]);
      }
      // Who is asking comes first: someone who may not ask is told that, not that Ship is off.
      for (const [method, rest, body] of [["PUT", "/release-config", { enabled: false, expected_version: 3 }], ["POST", `/releases/${rel}/approve`, {}], ["PUT", "/app-hostname", { hostname: "app.example.com" }]] as const) {
        expect(refused(await api(r.requester, method, path(r, rest), body)), `${method} ${rest}`).toEqual([403, "not_allowed"]);
      }
      expect(await everything(r)).toBe(before);
      // Turning it on is the one Ship write allowed, and then the same request goes ahead.
      expect((await setShip(r, true)).status).toBe(200);
      const approved = await api(r.owner, "POST", path(r, `/releases/${rel}/approve`), {});
      expect(approved.status, approved.text).toBe(200);
      expect(approved.body.state).toBe("queued");
    });
  });

  it("lets every takedown through while Ship is off (ruling 36): decline, delete the preview and the app's data, remove a hostname, switch release off", async () => {
    const r = await room();
    await switchedOn(async () => {
      const waiting = await api(r.requester, "POST", path(r, "/releases"), { task_id: TASK, commit_sha: SHA });
      expect(waiting.status, waiting.text).toBe(200);
      const label = (await all(r.room, "SELECT label FROM app_label"))[0].label as string;
      expect((await setShip(r, false)).status).toBe(200);
      const declined = await api(r.owner, "POST", path(r, `/releases/${waiting.body.id}/decline`), {});
      expect([declined.status, declined.body?.state], declined.text).toEqual([200, "declined"]);
      for (const [method, rest, body] of [["DELETE", "/preview", {}], ["DELETE", "/app-hostname", {}], ["DELETE", "/preview-hostname", {}], ["POST", `/apps/${label}/delete-data`, { confirm: label }]] as const) {
        const answer = await api(r.owner, method, path(r, rest), body);
        expect(answer.code, `${method} ${rest}: ${answer.text}`).not.toBe("ship_off");
        expect(answer.status, `${method} ${rest}: ${answer.text}`).toBe(200);
      }
      const off = await api(r.owner, "PUT", path(r, "/release-config"), { enabled: false, expected_version: 3 });
      expect([off.status, off.body?.enabled, off.body?.version], off.text).toEqual([200, false, 4]);
      // Switching it back on is not a takedown, so it waits for Ship.
      expect(refused(await api(r.owner, "PUT", path(r, "/release-config"), { enabled: true, expected_version: 4 }))).toEqual([409, "ship_off"]);
    });
  });

  it("takes nothing down: release stays on, a queued release stays queued, and nothing is unpublished or ended", async () => {
    const r = await room();
    await switchedOn(async () => {
      const asked = await api(r.requester, "POST", path(r, "/releases"), { task_id: TASK, commit_sha: SHA });
      expect(asked.status, asked.text).toBe(200);
      const approved = await api(r.owner, "POST", path(r, `/releases/${asked.body.id}/approve`), {});
      expect(approved.status, approved.text).toBe(200);
      const tables = () => all(r.room, "SELECT (SELECT json_group_array(json_array(id, state, finished_at)) FROM release) AS releases, (SELECT json_array(enabled, version, release_epoch) FROM release_config) AS config, (SELECT count(*) FROM unpublish) AS unpublished, (SELECT count(*) FROM script_delete) AS deletes");
      const before = await tables();
      expect((await setShip(r, false)).status).toBe(200);
      expect(await tables()).toEqual(before);
      expect(await all(r.room, "SELECT state FROM release WHERE id = ?", asked.body.id)).toEqual([{ state: "queued" }]);
      // The configuration still reads as it was, release on, for those who read it.
      const config = await api(r.owner, "GET", path(r, "/release-config"));
      expect([config.status, config.body.enabled, config.body.version]).toEqual([200, true, 3]);
    });
  });

  it("is off and locked in a room on an existing repository, and can't be turned on there", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO repo_link_source (link_id, source, upstream_repo_id, upstream_owner_id, upstream_installation_id, upstream_default_branch, upstream_visibility) VALUES ('rl_1', 'upstream', 77, 78, 79, 'main', 'public')"));
    expect(shipOf((await read(r)).body)).toEqual([false, true, null]);
    expect(shipOf((await read(r, r.requester)).body)).toEqual([false, true, null]);
    expect(refused(await setShip(r, true))).toEqual([409, "ship_locked"]);
    // Off is already so: it answers as it is and writes nothing.
    const version = await policyVersion(r);
    expect((await setShip(r, false)).body).toEqual({ ship: false, locked: true, policy_version: version });
    expect(await all(r.room, "SELECT count(*) AS n FROM ship_setting")).toEqual([{ n: 0 }]);
    await switchedOn(async () => {
      expect(refused(await api(r.requester, "POST", path(r, "/releases"), { task_id: TASK, commit_sha: SHA }))).toEqual([409, "ship_off"]);
    });
  });

  it("is off and locked while a request for an existing repository's working copy is on its way, before any link (ruling 40)", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO repo_request (id, state, name, visibility, attempt, provider_name, requested_by, requested_at, updated_at) VALUES ('rr_up', 'pending', 'order-tracker', 'public', 1, 'order-tracker', ?, 1, 1)", r.owner.id);
      sql.exec("INSERT INTO repo_request_source (request_id, upstream_repo_id, upstream_installation_id) VALUES ('rr_up', 77, 79)");
    });
    expect(shipOf((await read(r)).body)).toEqual([false, true, null]);
    expect(refused(await setShip(r, true))).toEqual([409, "ship_locked"]);
    // A request that failed locks nothing: the room is as its own setting says.
    await inRoom(r.room, (sql) => sql.exec("UPDATE repo_request SET state = 'failed', reason = 'name_taken' WHERE id = 'rr_up'"));
    expect(shipOf((await read(r)).body)).toEqual([true, false, null]);
  });

  it("is each room's own, and refused in an archived room", async () => {
    const [a, b] = [await room(), await room()];
    expect((await setShip(a, false)).status).toBe(200);
    expect(shipOf((await read(b)).body)).toEqual([true, false, null]);
    expect((await api(b.owner, "POST", path(b, "/archive"), { policy_version: await policyVersion(b) })).status).toBe(200);
    expect(refused(await setShip(b, false))).toEqual([409, "workspace_archived"]);
  });

  it("gets its table when the room runs step 91, and runs it again keeping what it holds", async () => {
    const r = await room();
    expect((await setShip(r, false)).status).toBe(200);
    const newest = await inRoom(r.room, (sql) => {
      const version = schemaVersionOf(sql);
      rewindTo(sql, 91);
      return version;
    });
    expect(shipOf((await read(r)).body)).toEqual([false, false, r.owner.id]);
    expect(await inRoom(r.room, (sql) => schemaVersionOf(sql))).toBe(newest);
    // A room from before the step has no table, and gets it empty: Ship is on.
    const fresh = await room();
    await inRoom(fresh.room, (sql) => {
      sql.exec("DROP TABLE ship_setting");
      rewindTo(sql, 91);
    });
    expect(shipOf((await read(fresh)).body)).toEqual([true, false, null]);
    expect(await all(fresh.room, "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'ship_setting'")).toEqual([{ name: "ship_setting" }]);
  });

  it("holds only what its table allows", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => {
      const row = "INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (?, ?, ?, ?)";
      for (const values of [[2, 0, "per_x", 1], [1, 2, "per_x", 1], [1, 0, "", 1], [1, 0, "per_x", 1.5]]) expect(() => sql.exec(row, ...values), JSON.stringify(values)).toThrow();
      sql.exec(row, 1, 0, "per_x", 1);
    });
  });
});
