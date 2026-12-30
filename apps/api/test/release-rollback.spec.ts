import { env, runInDurableObject, SELF } from "cloudflare:test";
import { createHash } from "node:crypto";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { fakeIds } from "./fake-ids";
import { recordMerges, syncBranch } from "./release-moves";

// M6 step 6, 6h: rolling back to an earlier release (`rollbackRelease`; ADR 0010's "Rollback", decision 203). A rollback
// is its own release record, asked for by a person with their own live `deploy` grant and approved as any release is.
// Once approved, the job switches the room's hosts back to the kept script with no upload, only when the room's rows
// allow it and Cloudflare's own read of that script, made at the switch, says it exists; otherwise it is a new release
// of that commit, uploaded again.
//
// **How a test drives it,** as `release-marker.spec.ts` does: the driver runs only in a room that opts in, one pass at
// a time on `/internal/test-release-drive`. **Time** is the release commands' clock. **The applier** has no provider
// here (`test_content_provider_off`, which also keeps the gate on the release path open): a test writes what it would
// have recorded. **The provider** for the switch's read and for an upload is `fake-content.ts`, by script name; a kept
// script it is told of exists, one it isn't told of reads as gone.

const BINDINGS = env as any;
const FAKE = JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { domain: string; account: string; namespace: string; scriptsToken: string };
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
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `rb-key-${++counter}`;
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
/** Release switched on for the test Worker while `run` is out, counted. */
let on = 0;
let switching: Promise<unknown> = Promise.resolve();
const inTurn = (step: () => Promise<unknown>) => (switching = switching.then(step, step));
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await inTurn(async () => { if (on++ === 0) await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_releases_on (x INTEGER)").run(); });
  try { return await run(); } finally { await inTurn(async () => { if (--on === 0) await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_releases_on").run(); }); }
}

/** An agent, registered once: it never asks here, refused by its kind. */
const AGENT: Who = { id: "agt_rb_agent", org: "org_rb_agents", kind: "agent" };

// --- GitHub's stand-in, for this file's own repository ---------------------------------------------------------------
const IDS = fakeIds("release-rollback");
const REPO = IDS.id(0);
const OLD = "a1".repeat(20);
const NEW = "b2".repeat(20);
const DIRECTORY = "d5".repeat(20);
const github = (path: string, body?: unknown) => fetch(`https://github-release-fake.example.com${path}?repo=${REPO}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
const blobSha = (content: Uint8Array) => createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
const sha = (n: number) => n.toString(16).padStart(40, "0");
/** The repository at `OLD`: one file under `site`. */
function repository() {
  const content = new TextEncoder().encode("<p>the old one</p>\n");
  const top = [{ path: "README.md", mode: "100644", type: "blob", sha: sha(1), size: 10 }, { path: "site", mode: "040000", type: "tree", sha: DIRECTORY }];
  const directory = [{ path: "index.html", mode: "100644", type: "blob", sha: blobSha(content), size: content.length }];
  return { repo: REPO, trees: { [OLD]: { tree: top }, [DIRECTORY]: { tree: directory } }, blobs: { [blobSha(content)]: Buffer.from(content).toString("base64") } };
}

// --- the provider's stand-in --------------------------------------------------------------------------------------------
const content = (path: string, query: string, body?: unknown) =>
  fetch(`https://content-fake.example.com/${path}?${query}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
/**
 * The provider holds `script`: it is written through the stand-in's upload part, with no files, so its read answers
 * with a script object. That part is kept by script name and no other spec's reset touches it; a script never written
 * there reads as gone (`"script": null`).
 */
async function exists(script: string) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${FAKE.account}/workers/dispatch/namespaces/${FAKE.namespace}/scripts/${script}`;
  const auth = { authorization: `Bearer ${FAKE.scriptsToken}` };
  const session = (await (await fetch(`${base}/assets-upload-session`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ manifest: {} }) })).json()) as { result: { jwt: string } };
  const form = new FormData();
  form.set("metadata", JSON.stringify({ assets: { jwt: session.result.jwt } }));
  const put = await fetch(base, { method: "PUT", headers: auth, body: form });
  expect(put.status).toBe(200);
}
/** What the provider's upload part holds for `script`: every call, and whether it was written. */
const uploadState = async (script: string) => (await (await content("upload-state", `script=${script}`)).json()) as { calls: { op: string }[]; written: unknown };
/** How many times the provider was asked to read `script`, a script `exists` wrote. */
const reads = async (script: string) => (await uploadState(script)).calls.filter((c) => c.op === "read").length;
const serve = (host: string, body: string) => content("marker-serve", `host=${host}`, { body });
const marker = (release: string, commit: string) => `{"release_id":"${release}","commit":"${commit}"}\n`;

// --- a room with an app that served `OLD`, then `NEW` ----------------------------------------------------------------
const OLD_TASK = "tsk_rb_old";
const NEW_TASK = "tsk_rb_new";
const T = 1_900_000_000_000;
const DAY = 24 * 3_600_000;
let rooms = 0;
const made: string[] = [];
type Room = { room: string; owner: Who; admin: Who; requester: Who; label: string; host: string; old: string; now: string; kept: string; live: string };

/**
 * A public room where everything a release needs holds. Release `old` of commit `OLD` was served and then replaced by
 * `now`, of commit `NEW`, which the default host serves at version 5; `old`'s script is the one the room keeps. The
 * provider holds the kept script unless `keptExists` is false. The driver is on for the room, from the test's passes.
 */
async function room(opts: { keptExists?: boolean } = {}): Promise<Room> {
  const n = ++rooms;
  const org = `org_rb_${n}`;
  const owner: Who = { id: `per_rb_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Rollback" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  const requester: Who = { id: `per_rb_req_${n}`, org };
  const admin: Who = { id: `per_rb_adm_${n}`, org };
  const label = `${IDS.tag}${n.toString(36)}x${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const host = `${label}.${FAKE.domain}`;
  const old = `rel_${crypto.randomUUID().replace(/-/g, "")}`;
  const now = `rel_${crypto.randomUUID().replace(/-/g, "")}`;
  await inRoom(id, (sql) => {
    for (const [who, role] of [[requester, "member"], [admin, "admin"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, org, role, owner.id);
    sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `rb-${n}-${label}`);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podsterx/rollback', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO, owner.id);
    sql.exec("INSERT INTO provider_grant (id, principal_id, provider, provider_repo_id, action, delegated_by, created_at) VALUES ('pgr_rb', ?, 'github', ?, 'deploy', ?, 1)", requester.id, REPO, owner.id);
    for (const [task, commit, pr] of [[OLD_TASK, OLD, 7], [NEW_TASK, NEW, 8]] as const) {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Ship it', 'x', ?, ?, 'completed', 1, 1, 1)", task, requester.id, admin.id);
      sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES (?, ?, ?, 1, 'succeeded', ?, 1, 1, ?, 1, 1)", task, REPO, pr, commit, admin.id);
      recordMerges(sql);
    }
    sql.exec("INSERT INTO app_label (label, current, created_at, indexed_at) VALUES (?, 1, 1, 1)", label);
    sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at, kept_previous) VALUES (1, 1, 3, 2, ?, 1, 1, ?)", owner.id, `${label}.${old}`);
    const insert = `INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, upload_started_at, served_at, finished_at, updated_at)
      VALUES (?, ?, ?, ?, 3, 2, ?, ?, ?, ?, 1, ?, 1, 1, 1, ?, 1)`;
    sql.exec(insert, old, OLD, "replaced", label, OLD_TASK, `${label}.${old}`, old, requester.id, owner.id, 2);
    sql.exec(insert, now, NEW, "served", label, NEW_TASK, `${label}.${now}`, now, requester.id, owner.id, null);
    sql.exec("INSERT INTO serve_state (host, kind, label, label_current, release_id, script_name, version, updated_at) VALUES (?, 'default', ?, 1, ?, ?, 5, 1)", host, label, now, `${label}.${now}`);
    // The kind a real upload records before its script is written (S3): static.
    sql.exec("INSERT OR IGNORE INTO release_script_kind (release_id, script_name, kind, recorded_at) SELECT substr(s, -36), s, 'static', 1 FROM (SELECT script_name AS s FROM serve_state UNION SELECT flight_before FROM serve_state) WHERE s IS NOT NULL");
    sql.exec("INSERT INTO serve_apply (host, applied_version, applied_script, applied_at, updated_at) VALUES (?, 5, ?, 1, 1)", host, `${label}.${now}`);
    sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
    sql.exec("CREATE TABLE test_release_upload_provider (x INTEGER)");
    sql.exec("CREATE TABLE test_release_driver (from_alarm INTEGER)");
    sql.exec("INSERT INTO test_release_driver (from_alarm) VALUES (0)");
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
  });
  await syncBranch(id);
  await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, ?, 1)").bind(label, id).run();
  if (opts.keptExists !== false) await exists(`${label}.${old}`);
  // The room's alarms are the test's from here on.
  await manualAlarms(stub(id));
  return { room: id, owner, admin, requester, label, host, old, now, kept: `${label}.${old}`, live: `${label}.${now}` };
}

/** What a kept release recorded it was bound to: one managed service's database (issue 892, slice 2). */
const KEPT_SERVICES = JSON.stringify([{ binding: "ORDERS", kind: "d1", service_id: `svc_${"5".repeat(32)}`, resource_id: "0123abcd-4567-89ef-0123-456789abcdef" }]);
const path = (r: Room, target = r.old) => `/v1/workspaces/${r.room}/releases/${target}/rollback`;
const rollback = (r: Room, opts: { target?: string; who?: Who; key?: string } = {}) => switchedOn(() => api(opts.who ?? r.requester, "POST", path(r, opts.target), undefined, opts.key));
const approve = (r: Room, release: string) => switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.room}/releases/${release}/approve`));
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
type Pass = { release_id?: string | null; outcome: string; code?: string | null; state?: string };
const pass = (id: string): Promise<Pass> => switchedOn(() => stub(id).fetch("https://do/internal/test-release-drive", { method: "POST", body: "{}" }).then(async (res: Response) => {
  if (res.status !== 200) throw new Error(`a pass answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as Pass;
}));
const releaseOf = (r: Room, id: string) => inRoom(r.room, (sql) => sql.exec("SELECT state, script_name, script_release_id, failure_code FROM release WHERE id = ?", id).one());
const defaultHost = (r: Room) => inRoom(r.room, (sql) => sql.exec("SELECT script_name, version FROM serve_state WHERE kind = 'default'").one());
const config = (r: Room) => inRoom(r.room, (sql) => sql.exec("SELECT kept_previous, in_flight_release, in_flight_script FROM release_config").one());
const queuedScripts = (r: Room) => all(r.room, "SELECT script_name FROM script_delete ORDER BY script_name");
const everything = (r: Room) => inRoom(r.room, (sql) => JSON.stringify(["release", "release_rollback", "app_label", "audit_event", "event", "outbox", "serve_state", "script_delete"].map((table) => sql.exec(`SELECT * FROM ${table}`).toArray())));
const switchHost = (r: Room) => inRoom(r.room, (sql) => void sql.exec("UPDATE serve_apply SET applied_version = (SELECT version FROM serve_state WHERE kind = 'default'), applied_script = (SELECT script_name FROM serve_state WHERE kind = 'default'), applied_at = 1"));

/** A rollback to `old`, asked for and approved: queued for the driver. */
async function approved(r: Room): Promise<string> {
  const asked = await rollback(r);
  expect(asked.status, asked.text).toBe(200);
  const queued = await approve(r, asked.body.id);
  expect([queued.status, queued.body?.state], queued.text).toEqual([200, "queued"]);
  return asked.body.id;
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_rb_registrar", org: AGENT.org, adminOrgs: [AGENT.org] };
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});
beforeEach(async () => {
  await github("/reset", {});
  await moderation().fetch("https://do/release-reads", { method: "POST", body: JSON.stringify({ release_id: `rel_${"0".repeat(32)}`, reads: 1, owner_key: "room:ws_schema" }) });
  await inModeration((sql) => { sql.exec("DELETE FROM release_reads"); sql.exec("DELETE FROM release_read_owner"); });
});
afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

describe("asking to roll back (M6 step 6, 6h)", () => {
  it("records its own release, awaiting approval, naming the release it rolls back to and releasing its commit", async () => {
    const r = await room();
    await inRoom(r.room, (s) => void s.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", AGENT.id, AGENT.org, r.owner.id));
    const answer = await rollback(r);
    expect(answer.status, answer.text).toBe(200);
    const id = answer.body.id;
    expect(answer.body).toEqual({
      id, commit_sha: OLD, environment: "production", state: "awaiting_approval", requested_by: r.requester.id, requested_at: T,
      approved_by: null, approved_at: null, declined_by: null, declined_at: null, result_url: null, failure_code: null, finished_at: null, rollback_to: r.old,
    });
    expect(await all(r.room, "SELECT release_id, rollback_to FROM release_rollback")).toEqual([{ release_id: id, rollback_to: r.old }]);
    expect(await all(r.room, "SELECT task_id, label, release_epoch, script_name FROM release WHERE id = ?", id)).toEqual([{ task_id: OLD_TASK, label: r.label, release_epoch: 2, script_name: null }]);
    const [audited] = await all(r.room, "SELECT actor_id, new_json FROM audit_event WHERE action = 'release.requested'");
    expect(audited.actor_id).toBe(r.requester.id);
    expect(JSON.parse(audited.new_json)).toEqual({ state: "awaiting_approval", task_id: OLD_TASK, commit_sha: OLD, rollback_to: r.old });
    // Told to those who may approve it, who are people; never the agent holding the admin role.
    const [event] = await all(r.room, "SELECT id FROM event WHERE type = 'release.requested' AND subject_id = ?", id);
    expect((await all(r.room, "SELECT recipient_principal_id AS who FROM outbox WHERE event_id = ? ORDER BY who", event.id)).map((o: any) => o.who)).toEqual([r.admin.id, r.owner.id].sort());
    // Nothing starts until a person approves it.
    expect((await pass(r.room)).outcome).toBe("not_due");
    expect((await releaseOf(r, id)).state).toBe("awaiting_approval");
  });

  it("is refused for a release the room didn't serve and leave, or doesn't have, writing nothing", async () => {
    const r = await room();
    const declined = `rel_${"de".repeat(16)}`;
    await inRoom(r.room, (s) => void s.exec(`INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, requested_by, requested_at, declined_by, declined_at, updated_at)
      VALUES (?, ?, 'declined', ?, 3, 2, ?, ?, 1, ?, 1, 1)`, declined, OLD, r.label, OLD_TASK, r.requester.id, r.owner.id));
    const before = await everything(r);
    expect(refused(await rollback(r, { target: r.now })), "the release served now").toEqual([409, "rollback_target_invalid"]);
    expect(refused(await rollback(r, { target: declined })), "a release never served").toEqual([409, "rollback_target_invalid"]);
    expect(refused(await rollback(r, { target: `rel_${"0".repeat(32)}` }))).toEqual([404, "not_found"]);
    expect(refused(await switchedOn(() => api(r.requester, "POST", `/v1/workspaces/${r.room}/releases/rel_notone/rollback`)))).toEqual([404, "not_found"]);
    expect(await everything(r)).toBe(before);
  });

  it("needs the requester's own live deploy grant, decided before the release named is looked at, on every attempt", async () => {
    const r = await room();
    // The owner, with no grant of their own, as anyone: even naming a release the room doesn't have.
    expect(refused(await rollback(r, { who: r.owner, target: `rel_${"0".repeat(32)}` }))).toEqual([403, "grant_required"]);
    expect(refused(await rollback(r, { who: AGENT }))).toEqual([403, "not_allowed"]);
    // A stored answer goes back only to someone who still holds a grant.
    const first = await rollback(r, { key: "rb-replay" });
    expect(first.status, first.text).toBe(200);
    expect((await rollback(r, { key: "rb-replay" })).body).toEqual(first.body);
    await inRoom(r.room, (s) => void s.exec("UPDATE provider_grant SET revoked_at = 1"));
    const before = await everything(r);
    const replay = await rollback(r, { key: "rb-replay" });
    expect(refused(replay)).toEqual([403, "grant_required"]);
    expect(replay.text).not.toContain(first.body.id);
    expect(await everything(r)).toBe(before);
  });

  it("counts toward the room's 20 asks a day, and waits behind a release of the same commit", async () => {
    const r = await room();
    const first = await rollback(r);
    expect(first.status, first.text).toBe(200);
    expect(refused(await rollback(r))).toEqual([409, "release_pending"]);
    await inRoom(r.room, (s) => {
      s.exec("UPDATE release SET state = 'failed', failure_code = 'x', finished_at = ? WHERE id = ?", T, first.body.id);
      for (let i = 0; i < 18; i++) s.exec(`INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, requested_by, requested_at, failure_code, finished_at, updated_at)
        VALUES (?, ?, 'failed', ?, 3, 2, ?, ?, 'x', ?, ?)`, `rel_${i.toString(16).padStart(32, "f")}`, NEW, r.label, r.requester.id, T - DAY + 1, T, T);
    });
    // The room's two releases from long ago don't count; one rollback and eighteen more in the day do: one more fits.
    const twentieth = await rollback(r);
    expect(twentieth.status, twentieth.text).toBe(200);
    await inRoom(r.room, (s) => void s.exec("UPDATE release SET state = 'failed', failure_code = 'x', finished_at = ? WHERE id = ?", T, twentieth.body.id));
    expect(refused(await rollback(r))).toEqual([429, "release_limit"]);
  });

  it("still fits at 15 to 19 asks of previews, kept for production, and is refused at 20 (decision 274)", async () => {
    const r = await room();
    const churn = (from: number, to: number) => inRoom(r.room, (s) => {
      s.exec("INSERT OR IGNORE INTO app_label (label, kind, current, created_at) VALUES ('rbpreview', 'preview', NULL, 1)");
      for (let i = from; i < to; i++) {
        const id = `rel_${i.toString(16).padStart(32, "c")}`;
        s.exec(`INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, requested_by, requested_at, failure_code, finished_at, updated_at)
          VALUES (?, ?, 'failed', 'rbpreview', 3, 2, ?, ?, 'x', ?, ?)`, id, NEW, r.owner.id, T - 1, T, T);
        s.exec("INSERT INTO release_environment (release_id, environment) VALUES (?, 'preview')", id);
      }
    });
    const fail = (id: string) => inRoom(r.room, (s) => void s.exec("UPDATE release SET state = 'failed', failure_code = 'x', finished_at = ? WHERE id = ?", T, id));
    // Fifteen previews in the day, where previews stop: a rollback is still accepted.
    await churn(0, 15);
    const sixteenth = await rollback(r);
    expect(sixteenth.status, sixteenth.text).toBe(200);
    await fail(sixteenth.body.id);
    await churn(15, 18);
    const twentieth = await rollback(r);
    expect(twentieth.status, twentieth.text).toBe(200);
    await fail(twentieth.body.id);
    expect(refused(await rollback(r))).toEqual([429, "release_limit"]);
  });

  it("is refused by the gate on the release path before anything is read or written, and isn't there while release is off", async () => {
    const r = await room();
    // The path is complete since 2026-11-23; a test build closes it for this room alone, to show what it refused.
    await inRoom(r.room, (s) => void s.exec("CREATE TABLE test_release_path_incomplete (x INTEGER)"));
    const before = await everything(r);
    await inRoom(r.room, (s) => void s.exec("DROP TABLE test_content_provider_off"));
    try {
      expect(refused(await rollback(r))).toEqual([409, "release_not_available"]);
    } finally { await inRoom(r.room, (s) => void s.exec("CREATE TABLE test_content_provider_off (x INTEGER)")); }
    expect(await everything(r)).toBe(before);
    const real = await api(r.requester, "POST", path(r));
    const unknown = await api(r.requester, "POST", `${path(r)}x`);
    expect([real.status, real.text]).toEqual([unknown.status, unknown.text]);
    expect(real.code).toBe("not_found");
    expect(await everything(r)).toBe(before);
  });
});

describe("switching back to the kept script", () => {
  it("switches every host back, with nothing read from GitHub or uploaded, and the read of the script made at the switch", async () => {
    const r = await room();
    const id = await approved(r);
    // Approval reads nothing of the script, and nor does the start.
    expect(await reads(r.kept)).toBe(0);
    expect((await pass(r.room)).outcome).toBe("next");
    expect(await releaseOf(r, id)).toEqual({ state: "uploading", script_name: r.kept, script_release_id: r.old, failure_code: null });
    expect(await reads(r.kept)).toBe(0);
    // The switch: one read of the kept script, then the stage, the outside reads and the confirm.
    const switched = await pass(r.room);
    expect([switched.outcome, switched.state]).toEqual(["done", "live"]);
    expect(await reads(r.kept)).toBe(1);
    expect(await defaultHost(r)).toEqual({ script_name: r.kept, version: 6 });
    expect(await config(r)).toEqual({ kept_previous: r.kept, in_flight_release: id, in_flight_script: r.kept });
    // Nothing read from GitHub, no upload attempt, no read reserved, no script of its own.
    expect(await all(r.room, "SELECT * FROM release_upload_attempt")).toEqual([]);
    expect(await all(r.room, "SELECT * FROM release_upload")).toEqual([]);
    expect(await inModeration((s) => s.exec("SELECT release_id FROM release_reads").toArray())).toEqual([]);
    expect((await uploadState(`${r.label}.${id}`)).calls).toEqual([]);
    // Its marker is the kept script's own release's. Once it comes back, the rollback is served, the release rolled away
    // from is kept in its place, and nothing is deleted.
    await switchHost(r);
    await serve(r.host, marker(r.old, OLD));
    expect((await pass(r.room)).outcome).toBe("served");
    expect(await releaseOf(r, id)).toMatchObject({ state: "served" });
    expect(await releaseOf(r, r.now)).toMatchObject({ state: "replaced" });
    expect(await releaseOf(r, r.old)).toMatchObject({ state: "replaced" });
    expect(await config(r)).toEqual({ kept_previous: r.live, in_flight_release: null, in_flight_script: null });
    expect(await queuedScripts(r)).toEqual([]);
  });

  // Issue 835: a rollback goes back on purpose, so the release candidate never holds it, whatever merged since. Its own
  // commit is older than the head here, a newer merge is recorded between its approval and the job's passes, and then
  // the room's record names no head at all: it still goes live, and stays a rollback.
  it("isn't held to the release candidate: it goes through after newer merges, and with no head recorded", async () => {
    const r = await room();
    const move = (kind: string, sha: string | null) => inRoom(r.room, (sql) => void sql.exec("INSERT INTO release_branch_move (branch_role, sha, kind, task_id, recorded_at) VALUES ('release', ?, ?, ?, 3)", sha, kind, NEW_TASK));
    await move("merge", "c3".repeat(20));
    const id = await approved(r);
    await move("merge", "c4".repeat(20));
    expect((await pass(r.room)).outcome).toBe("next");
    await move("ambiguous", null);
    const switched = await pass(r.room);
    expect([switched.outcome, switched.state]).toEqual(["done", "live"]);
    await switchHost(r);
    await serve(r.host, marker(r.old, OLD));
    expect((await pass(r.room)).outcome).toBe("served");
    expect(await releaseOf(r, id)).toMatchObject({ state: "served", failure_code: null });
    expect(await all(r.room, "SELECT rollback_to FROM release_rollback WHERE release_id = ?", id)).toEqual([{ rollback_to: r.old }]);
  });

  it("sets back, deleting nothing, when its marker never comes", async () => {
    const r = await room();
    const id = await approved(r);
    await pass(r.room);
    expect((await pass(r.room)).state).toBe("live");
    await switchHost(r);
    // The host serves the release rolled away from: not this rollback's marker. Fetched at the switch, then past the wait.
    await serve(r.host, marker(r.now, NEW));
    expect((await pass(r.room)).outcome).toBe("retry");
    await inRoom(r.room, (s) => void s.exec("UPDATE test_release_clock SET now = ?", T + 30_000));
    expect((await pass(r.room)).outcome).toBe("set_back");
    expect(await releaseOf(r, id)).toMatchObject({ state: "failed", failure_code: "release_marker_missing" });
    expect(await defaultHost(r)).toEqual({ script_name: r.live, version: 7 });
    expect(await config(r)).toEqual({ kept_previous: r.kept, in_flight_release: null, in_flight_script: null });
    expect(await queuedScripts(r)).toEqual([]);
  });
});

describe("a rollback that can't switch back", () => {
  /** Approved and started as a switch, then `change` before the switch's pass. */
  async function atSwitch(change: (r: Room) => Promise<unknown>, keptExists = true) {
    const r = await room({ keptExists });
    const id = await approved(r);
    expect((await pass(r.room)).outcome).toBe("next");
    expect((await releaseOf(r, id)).script_release_id).toBe(r.old);
    await change(r);
    return { r, id, after: await pass(r.room) };
  }

  it("is uploaded again when Cloudflare's read at the switch says the kept script is gone, though the room's rows said it could switch", async () => {
    await github("/seed", repository());
    // The start chose the switch on the room's rows alone; only the read at the switch finds the script gone.
    const { r, id, after } = await atSwitch(async () => undefined, false);
    expect(after.outcome).toBe("next");
    const own = `${r.label}.${id}`;
    expect(await releaseOf(r, id)).toEqual({ state: "uploading", script_name: own, script_release_id: id, failure_code: null });
    expect(await defaultHost(r)).toEqual({ script_name: r.live, version: 5 });
    expect(JSON.parse((await all(r.room, "SELECT new_json FROM audit_event WHERE action = 'release.rollback_uploads'"))[0].new_json)).toEqual({ state: "uploading", reason: "rollback_script_gone" });
    // Uploaded as any release: an upload attempt of the room's, and the deployment's read budget.
    const uploaded = await pass(r.room);
    expect(uploaded.outcome, JSON.stringify(uploaded)).toBe("next");
    expect(await all(r.room, "SELECT release_id FROM release_upload_attempt")).toEqual([{ release_id: id }]);
    expect(await inModeration((s) => s.exec("SELECT release_id FROM release_reads WHERE release_id = ?", id).toArray())).toEqual([{ release_id: id }]);
    expect((await uploadState(own)).written).not.toBeNull();
    expect((await pass(r.room)).state).toBe("live");
    expect(await defaultHost(r)).toEqual({ script_name: own, version: 6 });
  });

  it("starts as an upload when the room's rows already say it can't switch", async () => {
    for (const [why, statement] of [
      ["nothing kept", "UPDATE release_config SET kept_previous = NULL"],
      ["the kept script queued for deletion", "INSERT INTO script_delete (script_name, label, queued_at, next_attempt_at) SELECT kept_previous, (SELECT label FROM app_label WHERE current = 1), 1, 1 FROM release_config"],
      // Issue 892, slice 2: the kept script was bound to a managed service's database the room no longer binds.
      ["a service the kept script is bound to since disconnected or gone", `INSERT INTO release_services (release_id, services_version, bindings_json) SELECT substr(kept_previous, -36), 0, '${KEPT_SERVICES}' FROM release_config`],
    ] as const) {
      const r = await room();
      const asked = await rollback(r);
      await inRoom(r.room, (s) => void s.exec(statement));
      expect((await approve(r, asked.body.id)).body.state, why).toBe("queued");
      expect((await pass(r.room)).outcome, why).toBe("next");
      expect(await releaseOf(r, asked.body.id), why).toMatchObject({ script_name: `${r.label}.${asked.body.id}`, script_release_id: asked.body.id });
      expect(await reads(r.kept), why).toBe(0);
    }
  });

  // APP-ENV.md section 5 (ENV-08's secret half): a switch back to release 2's script is refused once a secret release 2
  // was given has been replaced or removed, since a replaced secret is often a leaked one; a plain change, or a secret
  // left alone, keeps the switch. Judged by the set's version at the secret's write, which needs no key.
  it("starts as an upload once a secret release 2 was given is replaced or removed, and switches while it is untouched", async () => {
    const SEAL = `v1:${"ab".repeat(8)}:${"00".repeat(28)}`;
    for (const [why, written, switches] of [["untouched", 1, true], ["replaced since", 2, false], ["removed since", null, false]] as const) {
      const r = await room();
      const asked = await rollback(r);
      await inRoom(r.room, (s) => {
        s.exec("INSERT OR REPLACE INTO release_env (release_id, env_version, bindings_json) VALUES (?, 1, ?)", r.old, JSON.stringify([{ name: "API_KEY", kind: "secret", written: 1 }]));
        if (written !== null) {
          s.exec("INSERT INTO app_env (name, kind, preview_mode, change_no, set_by, updated_at) VALUES ('API_KEY', 'secret', 'same', 1, ?, 1)", r.owner.id);
          s.exec("INSERT INTO app_env_sealed (name, sealed_value, written_version) VALUES ('API_KEY', ?, ?)", SEAL, written);
        }
      });
      // The room has a variable now, so the approval names the set's version the rollback was asked under.
      const approved = await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.room}/releases/${asked.body.id}/approve`, { env_version: 0 }));
      expect(approved.body.state, `${why} ${JSON.stringify(approved.body)}`).toBe("queued");
      expect((await pass(r.room)).outcome, why).toBe("next");
      expect(await releaseOf(r, asked.body.id), why).toMatchObject(switches
        ? { script_name: r.kept, script_release_id: r.old }
        : { script_name: `${r.label}.${asked.body.id}`, script_release_id: asked.body.id });
    }
  });

  it("is uploaded again when the room's rows change before the switch, or a takedown finding is open against the script", async () => {
    for (const [why, change, code] of [
      ["the kept script queued for deletion", (r: Room) => inRoom(r.room, (s) => void s.exec("INSERT INTO script_delete (script_name, label, queued_at, next_attempt_at) VALUES (?, ?, 1, 1)", r.kept, r.label)), "rollback_script_deleting"],
      ["another script kept", (r: Room) => inRoom(r.room, (s) => void s.exec("UPDATE release_config SET kept_previous = ?", `${r.label}.rel_${"9".repeat(32)}`)), "rollback_not_kept"],
      ["a takedown finding against it", (r: Room) => inModeration((s) => void s.exec("INSERT INTO takedown_finding (code, subject, first_seen_at, last_seen_at) VALUES ('script_without_room', ?, 1, 1)", r.kept)), "rollback_finding_open"],
      // Issue 892, slice 2: a service the kept script is bound to, disconnected (or renamed, or gone) before the switch.
      ["a service the kept script is bound to, disconnected", (r: Room) => inRoom(r.room, (s) => void s.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 0, ?)", r.old, KEPT_SERVICES)), "rollback_services_changed"],
    ] as const) {
      const { r, id, after } = await atSwitch(change);
      expect(after.outcome, why).toBe("next");
      expect(await releaseOf(r, id), why).toMatchObject({ state: "uploading", script_release_id: id });
      expect(await defaultHost(r), why).toEqual({ script_name: r.live, version: 5 });
      const [audited] = await all(r.room, "SELECT new_json FROM audit_event WHERE action = 'release.rollback_uploads'");
      expect(JSON.parse(audited.new_json).reason, why).toBe(code);
    }
  });

  it("decides nothing while Cloudflare's read gives no answer, and switches nothing", async () => {
    // The provider answers this script's next read with a 500.
    const { r, id, after } = await atSwitch((r) => content("upload-fault", `script=${r.kept}`, { op: "read", times: 1, status: 500 }));
    expect([after.outcome, after.code]).toEqual(["retry", "rollback_script_unread"]);
    expect(await releaseOf(r, id)).toMatchObject({ state: "uploading", script_name: r.kept, script_release_id: r.old });
    expect(await defaultHost(r)).toEqual({ script_name: r.live, version: 5 });
    expect(await config(r)).toMatchObject({ in_flight_release: null });
  });

  it("waits while the operators' record is full and can't say no finding is open, then switches once it can", async () => {
    // The record turned a finding away: "none" can't be said of any script (the review of #412, S2).
    await inModeration((s) => void s.exec("INSERT INTO takedown_finding (code, subject, first_seen_at, last_seen_at) VALUES ('findings_full', 'script', 1, 1)"));
    try {
      const { r, id, after } = await atSwitch(async () => undefined);
      expect([after.outcome, after.code]).toEqual(["retry", "rollback_finding_unread"]);
      expect(await releaseOf(r, id)).toMatchObject({ state: "uploading", script_name: r.kept, script_release_id: r.old });
      expect(await defaultHost(r)).toEqual({ script_name: r.live, version: 5 });
      // The control: the record no longer full, the same rollback switches at its next turn.
      await inModeration((s) => void s.exec("DELETE FROM takedown_finding WHERE code = 'findings_full'"));
      await inRoom(r.room, (s) => void s.exec("UPDATE test_release_clock SET now = ?", T + 60_000));
      expect((await pass(r.room)).state).toBe("live");
      expect(await defaultHost(r)).toEqual({ script_name: r.kept, version: 6 });
    } finally {
      await inModeration((s) => void s.exec("DELETE FROM takedown_finding WHERE code = 'findings_full'"));
    }
  });

  it("ends failed with its hosts back, not uploaded again, when a switch it already staged reads a refusal on its retry", async () => {
    const r = await room();
    const id = await approved(r);
    expect((await pass(r.room)).outcome).toBe("next");
    // The switch is staged, but its confirm can't decide: the content domain's stop can't be read.
    await moderation().fetch("https://do/content-stop");
    await inModeration((s) => void s.exec("CREATE TABLE IF NOT EXISTS test_stop_unreadable (x INTEGER)"));
    try {
      const staged = await pass(r.room);
      expect([staged.outcome, staged.code]).toEqual(["retry", "standing_unknown"]);
    } finally { await inModeration((s) => void s.exec("DROP TABLE IF EXISTS test_stop_unreadable")); }
    expect(await defaultHost(r)).toEqual({ script_name: r.kept, version: 6 });
    expect(await config(r)).toMatchObject({ in_flight_release: id, in_flight_script: r.kept });
    // Before its retry, a takedown finding is opened against the kept script: the staged switch can't stand.
    await inModeration((s) => void s.exec("INSERT INTO takedown_finding (code, subject, first_seen_at, last_seen_at) VALUES ('script_without_room', ?, 1, 1)", r.kept));
    await inRoom(r.room, (s) => void s.exec("UPDATE test_release_clock SET now = ?", T + 60_000));
    await pass(r.room);
    expect(await releaseOf(r, id)).toMatchObject({ state: "failed", failure_code: "rollback_finding_open", script_release_id: r.old });
    expect(await defaultHost(r)).toEqual({ script_name: r.live, version: 7 });
    expect(await config(r)).toEqual({ kept_previous: r.kept, in_flight_release: null, in_flight_script: null });
    expect(await queuedScripts(r)).toEqual([]);
    expect(await all(r.room, "SELECT 1 FROM audit_event WHERE action = 'release.rollback_uploads'")).toEqual([]);
  });

  it("fails, switching nothing, on the release's own recheck: the epoch, the commit and the reviewer rule", async () => {
    for (const [why, statement, code] of [
      ["the room's epoch moved", "UPDATE release_config SET release_epoch = 3", "release_epoch_moved"],
      ["the commit isn't releasable", "UPDATE task_change SET merge_state = 'failed' WHERE task_id = 'tsk_rb_old'", "commit_not_releasable"],
      ["the room now requires a person as reviewer", "UPDATE workspace SET require_person_review = 1; UPDATE task_change SET reviewer_id = 'agt_rb_reviewer' WHERE task_id = 'tsk_rb_old'", "reviewer_rule_changed"],
      ["the app suspended", "UPDATE app_label SET suspended_at = 1, suspension_reason = 'abuse'", "app_suspended"],
    ] as const) {
      const { r, id } = await atSwitch((r) => inRoom(r.room, (s) => { for (const one of statement.split("; ")) s.exec(one); }));
      expect(await releaseOf(r, id), why).toMatchObject({ state: "failed", failure_code: code });
      // Never switched: the host is as it was, at its version, and the kept script is still kept, not queued.
      expect(await defaultHost(r), why).toEqual({ script_name: r.live, version: 5 });
      expect(await config(r), why).toMatchObject({ kept_previous: r.kept, in_flight_release: null });
      expect(await queuedScripts(r), why).toEqual([]);
    }
  });
});

// Issue 892, slice 4 (owed from PR 991's security review, item 1): the approval dialog's `services_changes` for a rollback
// that would switch back to the kept script names what that script was bound to, against the live release, not the
// room's services now; one that would be uploaded again names the room's connected services, as any release.
describe("the approval dialog's managed services for a rollback", () => {
  const ORDERS = `svc_${"5".repeat(32)}`;
  const PAYMENTS = `svc_${"6".repeat(32)}`;
  const ORDERS_DB = "0123abcd-4567-89ef-0123-456789abcdef";
  const PAYMENTS_DB = "1123abcd-4567-89ef-0123-456789abcdef";
  const LIVE_SERVICES = JSON.stringify([{ binding: "SESSIONS", kind: "d1", service_id: `svc_${"7".repeat(32)}`, resource_id: "2123abcd-4567-89ef-0123-456789abcdef" }]);
  const shown = async (r: Room, id: string) => {
    const listed = await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.room}/release-approvals`));
    expect(listed.status, listed.text).toBe(200);
    const release = listed.body.releases.find((x: { id: string }) => x.id === id);
    return { services_changes: release.services_changes, services_switch: release.services_switch };
  };

  it("compares the kept script's bindings with the live release's while it would switch, and the room's services once it wouldn't", async () => {
    const r = await room();
    await inRoom(r.room, (s) => {
      for (const [id, binding, db, n] of [[ORDERS, "ORDERS", ORDERS_DB, "a"], [PAYMENTS, "PAYMENTS", PAYMENTS_DB, "b"]] as const) {
        s.exec("INSERT INTO app_service (id, binding, kind, state, added_by, added_at, updated_at) VALUES (?, ?, 'd1', 'connected', ?, 1, 1)", id, binding, r.owner.id);
        s.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, resource_id, state, create_sent_at, made_at, updated_at) VALUES (?, 'production', ?, ?, 'made', 1, 1, 1)", id, `podster-svc-${n.repeat(32)}`, db);
      }
      s.exec("INSERT INTO app_service_state (singleton, version) VALUES (1, 2)");
      // The kept release was bound to ORDERS alone; the live one to SESSIONS, a service since deleted.
      s.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 1, ?)", r.old, KEPT_SERVICES);
      s.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 0, ?)", r.now, LIVE_SERVICES);
    });
    const asked = await rollback(r);
    expect(asked.status, asked.text).toBe(200);
    // It would switch: what goes live is the kept script, bound to ORDERS only, never PAYMENTS, added since.
    expect(await shown(r, asked.body.id)).toEqual({ services_switch: true, services_changes: { added: ["ORDERS"], removed: ["SESSIONS"], repointed: [], not_ready: [] } });
    // ORDERS disconnected: the kept script can't be switched back to, so the rollback would upload again under the room's
    // connected services now, PAYMENTS alone.
    await inRoom(r.room, (s) => void s.exec("UPDATE app_service SET state = 'disconnected' WHERE id = ?", ORDERS));
    expect(await shown(r, asked.body.id)).toEqual({ services_switch: false, services_changes: { added: ["PAYMENTS"], removed: ["SESSIONS"], repointed: [], not_ready: [] } });
    // A kept record the room can't read: nothing to compare with, and it wouldn't switch.
    await inRoom(r.room, (s) => {
      s.exec("UPDATE app_service SET state = 'connected' WHERE id = ?", ORDERS);
      s.exec("UPDATE release_services SET bindings_json = '{}' WHERE release_id = ?", r.old);
    });
    expect(await shown(r, asked.body.id)).toEqual({ services_switch: false, services_changes: { added: ["ORDERS", "PAYMENTS"], removed: ["SESSIONS"], repointed: [], not_ready: [] } });
  });

  it("names a binding whose database changed under the same name, as a rename swap does, and never an ID (the review of PR 1018, item 1)", async () => {
    const r = await room();
    // The live release bound ORDERS to one database and CARTS to the other; the two services were since renamed into each
    // other's names, so every name is the same and each now reaches the other database.
    const live = JSON.stringify([
      { binding: "ORDERS", kind: "d1", service_id: ORDERS, resource_id: ORDERS_DB },
      { binding: "CARTS", kind: "d1", service_id: PAYMENTS, resource_id: PAYMENTS_DB },
    ]);
    await inRoom(r.room, (s) => {
      for (const [id, binding, db, n] of [[ORDERS, "CARTS", ORDERS_DB, "a"], [PAYMENTS, "ORDERS", PAYMENTS_DB, "b"]] as const) {
        s.exec("INSERT INTO app_service (id, binding, kind, state, added_by, added_at, updated_at) VALUES (?, ?, 'd1', 'connected', ?, 1, 1)", id, binding, r.owner.id);
        s.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, resource_id, state, create_sent_at, made_at, updated_at) VALUES (?, 'production', ?, ?, 'made', 1, 1, 1)", id, `podster-svc-${n.repeat(32)}`, db);
      }
      s.exec("INSERT INTO app_service_state (singleton, version) VALUES (1, 4)");
      s.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 2, ?)", r.now, live);
      // Nothing kept, so the rollback uploads again under the room's services now, as any release.
      s.exec("UPDATE release_config SET kept_previous = NULL");
    });
    const asked = await rollback(r);
    expect(asked.status, asked.text).toBe(200);
    expect(await shown(r, asked.body.id)).toEqual({ services_switch: false, services_changes: { added: [], removed: [], repointed: ["CARTS", "ORDERS"], not_ready: [] } });
    const listed = await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.room}/release-approvals`));
    expect(listed.text).not.toMatch(new RegExp(`${ORDERS_DB}|${PAYMENTS_DB}|svc_`));
  });

  it("names every connected binding whose production database isn't made now as not ready, never repointed (the 1018 delta review, L2; ruling of 2026-12-12)", async () => {
    const r = await room();
    // The live release bound ORDERS alone; PAYMENTS was added since.
    const live = JSON.stringify([{ binding: "ORDERS", kind: "d1", service_id: ORDERS, resource_id: ORDERS_DB }]);
    await inRoom(r.room, (s) => {
      for (const [id, binding] of [[ORDERS, "ORDERS"], [PAYMENTS, "PAYMENTS"]] as const) {
        s.exec("INSERT INTO app_service (id, binding, kind, state, added_by, added_at, updated_at) VALUES (?, ?, 'd1', 'connected', ?, 1, 1)", id, binding, r.owner.id);
      }
      // ORDERS's production database failed to be made again; PAYMENTS's is being made. Neither has a database to bind.
      s.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, resource_id, state, failure, create_sent_at, made_at, updated_at) VALUES (?, 'production', ?, NULL, 'failed', 'service_create_failed', 1, NULL, 1)", ORDERS, `podster-svc-${"a".repeat(32)}`);
      s.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, resource_id, state, create_sent_at, made_at, updated_at) VALUES (?, 'production', ?, NULL, 'creating', 1, NULL, 1)", PAYMENTS, `podster-svc-${"b".repeat(32)}`);
      s.exec("INSERT INTO app_service_state (singleton, version) VALUES (1, 4)");
      s.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 2, ?)", r.now, live);
      s.exec("UPDATE release_config SET kept_previous = NULL");
    });
    const asked = await rollback(r);
    expect(asked.status, asked.text).toBe(200);
    // PAYMENTS is new, so it is added, and not ready too: the live release never bound it, but this one can't be given it.
    expect(await shown(r, asked.body.id)).toEqual({ services_switch: false, services_changes: { added: ["PAYMENTS"], removed: [], repointed: [], not_ready: ["ORDERS", "PAYMENTS"] } });
    // PAYMENTS made: still added, now ready.
    await inRoom(r.room, (s) => void s.exec("UPDATE app_service_resource SET state = 'made', resource_id = ?, made_at = 2 WHERE service_id = ?", PAYMENTS_DB, PAYMENTS));
    expect(await shown(r, asked.body.id)).toEqual({ services_switch: false, services_changes: { added: ["PAYMENTS"], removed: [], repointed: [], not_ready: ["ORDERS"] } });
    // ORDERS made again, a different database from the live release's: now it is repointed, not not ready.
    await inRoom(r.room, (s) => void s.exec("UPDATE app_service_resource SET state = 'made', failure = NULL, resource_id = ?, made_at = 2 WHERE service_id = ?", "3123abcd-4567-89ef-0123-456789abcdef", ORDERS));
    expect(await shown(r, asked.body.id)).toEqual({ services_switch: false, services_changes: { added: ["PAYMENTS"], removed: [], repointed: ["ORDERS"], not_ready: [] } });
  });
});

describe("rolling back to a rollback that switched (issue 892, the kept script's own release's services)", () => {
  const ORDERS = `svc_${"5".repeat(32)}`;
  const ORDERS_DB = "0123abcd-4567-89ef-0123-456789abcdef";
  const OTHER_DB = "4123abcd-4567-89ef-0123-456789abcdef";
  // The approver sends back the services' version they were shown (decision 279).
  const approveShown = (r: Room, id: string) => switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.room}/releases/${id}/approve`, { services_version: 1 }));
  const shownSwitch = async (r: Room, id: string) => {
    const listed = await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.room}/release-approvals`));
    expect(listed.status, listed.text).toBe(200);
    return listed.body.releases.find((x: { id: string }) => x.id === id).services_switch;
  };

  /**
   * Releases 2 (`old`, bound to ORDERS), 3, 4 and 5 (`now`, live): 4 was a rollback to 2 that switched back to 2's script
   * with no upload of its own, so it recorded no bindings. The script the room keeps is still 2's. ORDERS is still
   * connected to the same production database.
   */
  async function chained(before: (r: Room, back: string) => Promise<unknown> = async () => undefined) {
    const r = await room();
    const mid = `rel_${crypto.randomUUID().replace(/-/g, "")}`;
    const back = `rel_${crypto.randomUUID().replace(/-/g, "")}`;
    await inRoom(r.room, (s) => {
      const insert = `INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, upload_started_at, served_at, finished_at, updated_at)
        VALUES (?, ?, 'replaced', ?, 3, 2, ?, ?, ?, ?, 1, ?, 1, 1, 1, 2, 1)`;
      s.exec(insert, mid, NEW, r.label, NEW_TASK, `${r.label}.${mid}`, mid, r.requester.id, r.owner.id);
      s.exec(insert, back, OLD, r.label, OLD_TASK, r.kept, r.old, r.requester.id, r.owner.id);
      s.exec("INSERT INTO release_rollback (release_id, rollback_to) VALUES (?, ?)", back, r.old);
      s.exec("INSERT INTO app_service (id, binding, kind, state, added_by, added_at, updated_at) VALUES (?, 'ORDERS', 'd1', 'connected', ?, 1, 1)", ORDERS, r.owner.id);
      s.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, resource_id, state, create_sent_at, made_at, updated_at) VALUES (?, 'production', ?, ?, 'made', 1, 1, 1)", ORDERS, `podster-svc-${"a".repeat(32)}`, ORDERS_DB);
      s.exec("INSERT INTO app_service_state (singleton, version) VALUES (1, 1)");
      s.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 1, ?)", r.old, KEPT_SERVICES);
      // A switch uploads nothing, so its record names no bindings (`app_services::record_asked`).
      s.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 1, NULL)", back);
      s.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 1, ?)", r.now, KEPT_SERVICES);
    });
    await before(r, back);
    const asked = await rollback(r, { target: back });
    expect(asked.status, asked.text).toBe(200);
    return { r, back, id: asked.body.id as string };
  }

  it("switches back to release 2's script with no upload while release 2's services are unchanged, as the dialog says", async () => {
    const { r, id } = await chained();
    expect(await shownSwitch(r, id)).toBe(true);
    expect((await approveShown(r, id)).body.state).toBe("queued");
    expect((await pass(r.room)).outcome).toBe("next");
    expect(await releaseOf(r, id)).toEqual({ state: "uploading", script_name: r.kept, script_release_id: r.old, failure_code: null });
    const switched = await pass(r.room);
    expect([switched.outcome, switched.state], JSON.stringify(switched)).toEqual(["done", "live"]);
    expect(await defaultHost(r)).toEqual({ script_name: r.kept, version: 6 });
    expect(await all(r.room, "SELECT * FROM release_upload_attempt")).toEqual([]);
  });

  it("starts as an upload, as the dialog says, when release 2's database was disconnected or repointed", async () => {
    for (const [why, statement] of [
      ["ORDERS disconnected", `UPDATE app_service SET state = 'disconnected' WHERE id = '${ORDERS}'`],
      ["ORDERS given another database", `UPDATE app_service_resource SET resource_id = '${OTHER_DB}' WHERE service_id = '${ORDERS}'`],
    ] as const) {
      const { r, id } = await chained();
      await inRoom(r.room, (s) => void s.exec(statement));
      expect(await shownSwitch(r, id), why).toBe(false);
      expect((await approveShown(r, id)).body.state, why).toBe("queued");
      expect((await pass(r.room)).outcome, why).toBe("next");
      expect(await releaseOf(r, id), why).toMatchObject({ script_name: `${r.label}.${id}`, script_release_id: id });
      expect(await reads(r.kept), why).toBe(0);
    }
  });

  it("is uploaded again with rollback_services_changed when release 2's database is disconnected or repointed before the switch", async () => {
    for (const [why, statement] of [
      ["ORDERS disconnected", `UPDATE app_service SET state = 'disconnected' WHERE id = '${ORDERS}'`],
      ["ORDERS given another database", `UPDATE app_service_resource SET resource_id = '${OTHER_DB}' WHERE service_id = '${ORDERS}'`],
    ] as const) {
      const { r, id } = await chained();
      expect(await shownSwitch(r, id), why).toBe(true);
      expect((await approveShown(r, id)).body.state, why).toBe("queued");
      expect((await pass(r.room)).outcome, why).toBe("next");
      expect((await releaseOf(r, id)).script_release_id, why).toBe(r.old);
      await inRoom(r.room, (s) => void s.exec(statement));
      expect((await pass(r.room)).outcome, why).toBe("next");
      expect(await releaseOf(r, id), why).toMatchObject({ state: "uploading", script_name: `${r.label}.${id}`, script_release_id: id });
      expect(await defaultHost(r), why).toEqual({ script_name: r.live, version: 5 });
      const [audited] = await all(r.room, "SELECT new_json FROM audit_event WHERE action = 'release.rollback_uploads'");
      expect(JSON.parse(audited.new_json).reason, why).toBe("rollback_services_changed");
    }
  });

  it("shows the variables release 2 was given, by release 2's own hashes and version, while it would switch", async () => {
    const valueHash = async (release: string, name: string, value: string) =>
      [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`podster-app-env/1\0${release}\0${name}\0${value}\0`)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const { r, id } = await chained(async (r, back) => {
      // Release 2 (code) was given SHOP_TZ = Europe/Paris and SUPPORT; the room has SHOP_TZ = UTC now and no SUPPORT.
      // Release 4, the switch, recorded no variables, under another version.
      const given = [
        { name: "SHOP_TZ", kind: "plain", hash: await valueHash(r.old, "SHOP_TZ", "Europe/Paris") },
        { name: "SUPPORT", kind: "plain", hash: await valueHash(r.old, "SUPPORT", "help@x.example") },
      ];
      await inRoom(r.room, (s) => {
        s.exec("INSERT INTO app_env (name, kind, plain_value, preview_mode, change_no, set_by, updated_at) VALUES ('SHOP_TZ', 'plain', 'UTC', 'same', 1, ?, 1)", r.owner.id);
        s.exec("INSERT INTO app_env_state (singleton, version) VALUES (1, 3)");
        s.exec("INSERT INTO release_env (release_id, env_version, bindings_json) VALUES (?, 1, ?)", r.old, JSON.stringify(given));
        s.exec("INSERT INTO release_env (release_id, env_version, bindings_json) VALUES (?, 2, NULL)", back);
        s.exec("INSERT OR REPLACE INTO release_script_kind (release_id, script_name, kind, recorded_at) VALUES (?, ?, 'code', 1)", r.old, r.kept);
      });
    });
    const listed = await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.room}/release-approvals`));
    const release = listed.body.releases.find((x: { id: string }) => x.id === id);
    expect(release, listed.text).toMatchObject({
      services_switch: true,
      env_static: false,
      rollback_env_version: 1,
      rollback_env: { names: ["SHOP_TZ", "SUPPORT"], changed_since: ["SHOP_TZ"], removed_since: ["SUPPORT"], added_since: [] },
    });
    expect(listed.text).not.toMatch(/UTC|Paris|help@/);
  });
});
