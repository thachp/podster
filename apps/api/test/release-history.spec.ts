import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// The architect's ruling of 2026-11-29, for Ship: two reads.
//
// `listReleases` is the room's own production release records, newest first, 50 a page: to a person in the room who
// isn't a guest, each release only if they are shown its task's change (as `getTaskReleaseStatus` decides), and release
// numbers only to whoever sees the whole room. `getRoomApp` is what Podster bound to the room's live release, for its
// owner and admins alone. Both are reads: they grant nothing, ask nobody's `Principal` and write nothing.
//
// Each room is given its rows through the test pool, as in `release-approvals.spec.ts`. Its provider is switched off, so
// what is read is the room's own state.

const BINDINGS = env as any;
const DOMAIN = (JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { domain: string }).domain;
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
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who), "x-test-public-rooms": "on" };
  if (method !== "GET") headers["idempotency-key"] = `rh-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

/** Release switched on for the test Worker while `run` is out, counted with every other file's. */
let on = 0;
let switching: Promise<unknown> = Promise.resolve();
const inTurn = (step: () => Promise<unknown>) => (switching = switching.then(step, step));
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await inTurn(async () => { if (on++ === 0) await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_releases_on (x INTEGER)").run(); });
  try { return await run(); } finally { await inTurn(async () => { if (--on === 0) await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_releases_on").run(); }); }
}

/** An agent, registered once: it never reads either, refused by its kind before the room is asked. */
const AGENT: Who = { id: "agt_rh_agent", org: "org_rh_agents", kind: "agent" };
const OUTSIDER: Who = { id: "per_rh_outsider", org: "org_rh_other", adminOrgs: ["org_rh_other"] };

const SHA = (n: number) => n.toString(16).padStart(2, "0").repeat(20);
const rel = (n: number) => `rel_${n.toString(16).padStart(32, "0")}`;
const STORE_ID = "0123abcd-0123-4567-89ab-0123456789ab";
let rooms = 0;
const made: string[] = [];

type Room = { room: string; owner: Who; admin: Who; member: Who; narrowed: Who; guest: Who; label: string; host: string };
/**
 * A public room with release on, a label, and two tasks: `tsk_rh_a`, whose assignee is the narrowed member, and
 * `tsk_rh_b`, which isn't theirs. The member sees the whole room; the narrowed member, a person with no access grant,
 * sees only their own tasks; the guest is a person invited as a guest.
 */
async function room(org: string): Promise<Room> {
  const owner: Who = { id: `per_rh_owner_${org}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Release history" });
  expect(created.status, org).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const n = ++rooms;
  const who = (part: string): Who => ({ id: `per_rh_${part}_${n}`, org });
  const [admin, member, narrowed, guest] = [who("adm"), who("mem"), who("nar"), who("gst")];
  const label = `rh${n.toString(36)}x${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const handle = `pub_${crypto.randomUUID().replace(/-/g, "")}`;
  await inRoom(id, (sql) => {
    sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", handle);
    sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
    for (const [w, role] of [[admin, "admin"], [member, "member"], [narrowed, "member"], [guest, "guest"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", w.id, org, role, owner.id);
    sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", member.id, owner.id);
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_rh_a', 'Ship it', 'x', ?, ?, ?, 'completed', 1, 1, 1)", owner.id, narrowed.id, admin.id);
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_rh_b', 'Ship more', 'x', ?, ?, 'completed', 1, 1, 1)", owner.id, admin.id);
    sql.exec("INSERT INTO app_label (label, current, created_at) VALUES (?, 1, 1)", label);
    sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 3, 2, ?, 1, 1)", owner.id);
  });
  return { room: id, owner, admin, member, narrowed, guest, label, host: `${label}.${DOMAIN}` };
}

/** A release row as no command writes one here: awaiting approval unless `extra` says otherwise. */
const release = (r: Room, n: number, extra: Record<string, unknown> = {}) => inRoom(r.room, (sql) => {
  const row = { id: rel(n), commit_sha: SHA(n), state: "awaiting_approval", label: r.label, config_version: 3, release_epoch: 2, task_id: "tsk_rh_b", requested_by: r.owner.id, requested_at: 1000 + n, updated_at: 1000 + n, ...extra };
  sql.exec(`INSERT INTO release (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`, ...Object.values(row));
});
/** What a release past approval carries: its script (its own, or `of`'s for a rollback onto a kept one) and approval. */
const scripted = (r: Room, n: number, of = n) => ({ script_name: `${r.label}.${rel(of)}`, script_release_id: rel(of), approved_by: r.owner.id, approved_at: 2000 + n });
/** The room's default host, set to serve `n`'s script, recorded with `kind`. */
const serve = (r: Room, n: number, kind = "static") => inRoom(r.room, (sql) => {
  sql.exec("INSERT INTO serve_state (host, kind, label, label_current, release_id, script_name, version, updated_at) VALUES (?, 'default', ?, 1, ?, ?, 5, 1)", r.host, r.label, rel(n), `${r.label}.${rel(n)}`);
  sql.exec("INSERT INTO release_script_kind (release_id, script_name, kind, recorded_at) VALUES (?, ?, ?, 1)", rel(n), `${r.label}.${rel(n)}`, kind);
});

/**
 * The history every test of the list reads: 1 replaced (a stale failure code kept on it), 2 failed (tsk_rh_a), 3 a
 * preview of tsk_rh_a's commit, 4 served and what the default host serves, 5 a rollback to 1 asked for tsk_rh_a, and 6
 * live, its marker not yet back.
 */
async function history(r: Room) {
  await release(r, 1, { ...scripted(r, 1), state: "replaced", served_at: 3000, finished_at: 3001, failure_code: "stale_code" });
  await release(r, 2, { state: "failed", task_id: "tsk_rh_a", failure_code: "release_epoch_moved", finished_at: 3002 });
  await release(r, 3, { task_id: "tsk_rh_a" });
  await inRoom(r.room, (sql) => sql.exec("INSERT INTO release_environment (release_id, environment) VALUES (?, 'preview')", rel(3)));
  await release(r, 4, { ...scripted(r, 4), state: "served", served_at: 3004 });
  await release(r, 5, { task_id: "tsk_rh_a", commit_sha: SHA(1) });
  await inRoom(r.room, (sql) => sql.exec("INSERT INTO release_rollback (release_id, rollback_to) VALUES (?, ?)", rel(5), rel(1)));
  await release(r, 6, { ...scripted(r, 6), state: "live" });
  await serve(r, 4);
}
const record = (n: number, number: number | null, fields: Record<string, unknown> = {}) => ({
  id: rel(n), number, task_id: "tsk_rh_b", commit_sha: SHA(n), state: "awaiting_approval", served: false, requested_at: 1000 + n,
  approved_at: null, served_at: null, finished_at: null, rollback_to: null, failure_code: null, ...fields,
});
const expected = (numbered: boolean) => {
  const at = (number: number) => (numbered ? number : null);
  return {
    6: record(6, at(5), { state: "awaiting_confirmation", approved_at: 2006 }),
    5: record(5, at(4), { task_id: "tsk_rh_a", commit_sha: SHA(1), rollback_to: rel(1) }),
    4: record(4, at(3), { state: "served", served: true, approved_at: 2004, served_at: 3004 }),
    2: record(2, at(2), { task_id: "tsk_rh_a", state: "failed", finished_at: 3002, failure_code: "release_epoch_moved" }),
    1: record(1, at(1), { state: "replaced", approved_at: 2001, served_at: 3000, finished_at: 3001 }),
  };
};

const releases = (r: Room) => `/v1/workspaces/${r.room}/releases`;
const list = (r: Room, who: Who = r.owner, cursor?: string) => api(who, "GET", cursor === undefined ? releases(r) : `${releases(r)}?cursor=${cursor}`);
const appPath = (r: Room) => `/v1/workspaces/${r.room}/app`;

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_rh_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

describe("the room's release history (listReleases, 2026-11-29)", () => {
  it("lists production's releases newest first, numbered, to whoever sees the whole room", async () => {
    const r = await room("org_rh_whole");
    await history(r);
    const want = expected(true);
    await switchedOn(async () => {
      for (const who of [r.owner, r.admin, r.member]) {
        const read = await list(r, who);
        expect(read.status, who.id).toBe(200);
        // Never the preview, and its number isn't counted: 4 is r3.
        expect(read.body, who.id).toEqual({ releases: [want[6], want[5], want[4], want[2], want[1]], next_cursor: null });
      }
    });
  });

  it("lists someone narrowed to their own tasks only those tasks' releases, unnumbered", async () => {
    const r = await room("org_rh_narrow");
    await history(r);
    const want = expected(false);
    await switchedOn(async () => {
      const read = await list(r, r.narrowed);
      expect(read.status).toBe(200);
      // The rollback's target is a release they aren't listed (no command writes such a pair), so it isn't named.
      expect(read.body).toEqual({ releases: [{ ...want[5], rollback_to: null }, want[2]], next_cursor: null });
      for (const hidden of [1, 3, 4, 6]) expect(read.text).not.toContain(rel(hidden));
      // A cursor naming a release they aren't listed, or a preview, can't confirm it exists.
      for (const [who, cursor] of [[r.narrowed, rel(4)], [r.narrowed, rel(3)], [r.owner, rel(3)], [r.owner, rel(99)]] as const) {
        const resumed = await list(r, who, cursor);
        expect([resumed.status, resumed.code], `${who.id} ${cursor}`).toEqual([400, "invalid_argument"]);
      }
      expect((await list(r, r.narrowed, rel(5))).body).toEqual({ releases: [want[2]], next_cursor: null });
    });
  });

  it("is refused to a guest, every agent, and anyone outside the room, and says nothing of a release", async () => {
    const r = await room("org_rh_who");
    await history(r);
    await switchedOn(async () => {
      for (const [who, want] of [[r.guest, [403, "not_allowed"]], [AGENT, [403, "not_allowed"]], [OUTSIDER, [404, "workspace_not_found"]]] as const) {
        const read = await list(r, who);
        expect([read.status, read.code], who.id).toEqual(want);
        for (const n of [1, 2, 4, 5, 6]) {
          expect(read.text, who.id).not.toContain(rel(n));
          expect(read.text, who.id).not.toContain(SHA(n));
        }
      }
    });
  });

  it("pages 50 at a time by the last release's ID", async () => {
    const r = await room("org_rh_pages");
    for (let n = 1; n <= 51; n += 1) await release(r, n);
    await switchedOn(async () => {
      const first = await list(r);
      expect(first.body.releases).toHaveLength(50);
      expect(first.body.releases[0]).toEqual(record(51, 51));
      expect(first.body.releases[49]).toEqual(record(2, 2));
      expect(first.body.next_cursor).toBe(rel(2));
      expect((await list(r, r.owner, first.body.next_cursor)).body).toEqual({ releases: [record(1, 1)], next_cursor: null });
    });
  });

  it("says nothing is served while the room is private, held or suspended, or release is off in it", async () => {
    const r = await room("org_rh_served");
    await history(r);
    const served = async () => (await switchedOn(() => list(r))).body.releases.filter((x: any) => x.served).map((x: any) => x.id);
    expect(await served()).toEqual([rel(4)]);
    for (const [change, undo] of [
      ["UPDATE workspace SET visibility = 'private'", "UPDATE workspace SET visibility = 'public'"],
      ["UPDATE release_config SET enabled = 0", "UPDATE release_config SET enabled = 1"],
      ["UPDATE app_label SET suspended_at = 1, suspension_reason = 'other'", "UPDATE app_label SET suspended_at = NULL, suspension_reason = NULL"],
      ["UPDATE serve_state SET release_id = NULL, script_name = NULL, label = NULL, label_current = NULL", null],
    ] as const) {
      await inRoom(r.room, (sql) => sql.exec(change));
      expect(await served(), change).toEqual([]);
      if (undo) await inRoom(r.room, (sql) => sql.exec(undo));
    }
  });

  it("writes nothing", async () => {
    const r = await room("org_rh_read");
    await history(r);
    const counts = () => inRoom(r.room, (sql) => ["release", "event", "outbox", "audit_event", "idempotency"].map((table) => sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n));
    const before = await counts();
    await switchedOn(async () => {
      await list(r);
      await list(r, r.narrowed);
      await list(r, r.guest);
      await api(r.owner, "GET", appPath(r));
    });
    expect(await counts()).toEqual(before);
  });

  it("isn't there while release is switched off for the deployment", async () => {
    const r = await room("org_rh_gone");
    await history(r);
    for (const path of [releases(r), appPath(r)]) {
      const [real, unknown] = [await api(r.owner, "GET", path), await api(r.owner, "GET", `${path}x`)];
      expect([real.status, real.code], path).toEqual([404, "not_found"]);
      expect([real.status, real.text], path).toEqual([unknown.status, unknown.text]);
    }
  });
});

describe("what the room's app is bound to (getRoomApp, 2026-11-29)", () => {
  it("says so when nothing is live, and still names the app's hosts", async () => {
    const r = await room("org_rh_none");
    const read = await switchedOn(() => api(r.owner, "GET", appPath(r)));
    expect([read.status, read.body]).toEqual([200, { live: false, release_id: null, kind: null, store: { exists: false, state: null }, hosts: [{ host: r.host, kind: "default" }] }]);
  });

  it("names the live release, its kind, and whether Podster bound it to the app's store, to the owner and its admins", async () => {
    const r = await room("org_rh_app");
    await history(r);
    await switchedOn(async () => {
      for (const who of [r.owner, r.admin]) {
        const read = await api(who, "GET", appPath(r));
        expect([read.status, read.body], who.id).toEqual([200, { live: true, release_id: rel(4), kind: "static", store: { exists: false, state: null }, hosts: [{ host: r.host, kind: "default" }] }]);
      }
    });
  });

  it("says code and the store's state, and never the store's name or ID", async () => {
    const r = await room("org_rh_code");
    await release(r, 1, { ...scripted(r, 1), state: "served", served_at: 3000 });
    await serve(r, 1, "code");
    const store = `podster-store-${"ab".repeat(16)}`;
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO app_store (label, kind, store_name, store_id, recorded_at, create_sent_at, made_at, updated_at) VALUES (?, 'd1', ?, ?, 1, 1, 2, 2)", r.label, store, STORE_ID);
      sql.exec("INSERT INTO release_store_binding (release_id, label, store_id, recorded_at) VALUES (?, ?, ?, 1)", rel(1), r.label, STORE_ID);
    });
    const read = () => switchedOn(() => api(r.owner, "GET", appPath(r)));
    const ready = await read();
    expect(ready.body).toEqual({ live: true, release_id: rel(1), kind: "code", store: { exists: true, state: "ready" }, hosts: [{ host: r.host, kind: "default" }] });
    expect(ready.text).not.toContain(STORE_ID);
    expect(ready.text).not.toContain(store);
    await inRoom(r.room, (sql) => sql.exec("UPDATE app_store SET delete_owed_at = 3, delete_cause = 'operator_takedown', updated_at = 3"));
    expect((await read()).body.store).toEqual({ exists: true, state: "deleting" });
  });

  it("names a rollback onto a kept script as the live release", async () => {
    const r = await room("org_rh_roll");
    await release(r, 1, { ...scripted(r, 1), state: "replaced", served_at: 3000 });
    await release(r, 2, { ...scripted(r, 2, 1), state: "served", served_at: 3002 });
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO release_rollback (release_id, rollback_to) VALUES (?, ?)", rel(2), rel(1)));
    await serve(r, 1);
    expect((await switchedOn(() => api(r.owner, "GET", appPath(r)))).body).toMatchObject({ live: true, release_id: rel(2), kind: "static" });
  });

  it("is refused to everyone else in the room, every agent, and anyone outside it", async () => {
    const r = await room("org_rh_app_who");
    await history(r);
    await switchedOn(async () => {
      for (const [who, want] of [[r.member, [403, "not_allowed"]], [r.narrowed, [403, "not_allowed"]], [r.guest, [403, "not_allowed"]], [AGENT, [403, "not_allowed"]], [OUTSIDER, [404, "workspace_not_found"]]] as const) {
        const read = await api(who, "GET", appPath(r));
        expect([read.status, read.code], who.id).toEqual(want);
        expect(read.text, who.id).not.toContain(rel(4));
        expect(read.text, who.id).not.toContain(r.host);
      }
    });
  });
});
