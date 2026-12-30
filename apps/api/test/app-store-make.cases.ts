import { env, runInDurableObject, SELF } from "cloudflare:test";
import { createHash } from "node:crypto";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";
import { fakeIds } from "./fake-ids";
import { recordMerges, syncBranch } from "./release-moves";

// M6 stage 1, S2 of the store plan: the release job makes its app's store, for a release whose manifest asks for one,
// once its recheck holds and before its upload. The room records the name it drew and when it sent the create before
// sending it; the create is sent only while the release path's gate allows (a test opens it per room with
// `test_app_store_create_open`); a lost answer is settled by a whole list read by the name; and a label never has two
// stores.
//
// These run inside `app-store.spec.ts` (`appStoreMakeCases`), which owns D1's stand-in (`fake-stores.ts`) and resets it:
// the stand-in keeps one account's databases for every spec file, so its tests must run in one file, in order. GitHub
// is `fake-github-release.ts` under this file's own repository, and the content provider's upload part keys everything
// by script name, each test's label its own. Each room's applier and delete job have no content provider, so nothing
// here asks that stand-in for anything but the upload.

const BINDINGS = env as any;
const FAKE = JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { domain: string };
let key: any;
type Who = { id: string; org: string };
const ORG = "org_as";
const OWNER: Who = { id: "per_as_owner", org: ORG };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: who.org, orgs: [who.org], admin_orgs: [who.org], org_since: { [who.org]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}
let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who), "idempotency-key": `as-key-${++counter}` };
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: JSON.stringify(body ?? {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inModeration = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
let on = 0;
let switching: Promise<unknown> = Promise.resolve();
const inTurn = (step: () => Promise<unknown>) => (switching = switching.then(step, step));
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await inTurn(async () => { if (on++ === 0) await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_releases_on (x INTEGER)").run(); });
  try { return await run(); } finally { await inTurn(async () => { if (--on === 0) await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_releases_on").run(); }); }
}

// --- GitHub's stand-in, for this file's own repository ---------------------------------------------------------------
const IDS = fakeIds("app-store");
const REPO = IDS.id(0);
const COMMIT = "a5".repeat(20);
const DIRECTORY = "b6".repeat(20);
const github = (path: string, body?: unknown) => fetch(`https://github-release-fake.example.com${path}?repo=${REPO}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
const githubCalls = async () => ((await (await github("/state")).json()) as { calls: unknown[] }).calls.length;
const bytes = (text: string) => new TextEncoder().encode(text);
const blobSha = (content: Uint8Array) => createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
const sha = (n: number) => n.toString(16).padStart(40, "0");
type Entry = { path: string; mode: string; type: string; sha: string; size?: number };
function repository(files: Record<string, string>) {
  const blobs: Record<string, string> = {};
  const directory: Entry[] = [];
  const folders = new Set<string>();
  for (const [path, text] of Object.entries(files)) {
    const content = bytes(text);
    const id = blobSha(content);
    blobs[id] = Buffer.from(content).toString("base64");
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i += 1) folders.add(parts.slice(0, i).join("/"));
    directory.push({ path, mode: "100644", type: "blob", sha: id, size: content.length });
  }
  let n = 0;
  for (const folder of folders) directory.push({ path: folder, mode: "040000", type: "tree", sha: sha(0xf000 + ++n) });
  const top: Entry[] = [{ path: "README.md", mode: "100644", type: "blob", sha: sha(1), size: 10 }, { path: "site", mode: "040000", type: "tree", sha: DIRECTORY }];
  return { repo: REPO, trees: { [COMMIT]: { tree: top }, [DIRECTORY]: { tree: directory } }, blobs };
}
/** An app that carries code, whose manifest says whether it asks for its store. */
const app = (store: boolean | string) => ({ "index.html": "<p>todo</p>\n", "podster-app.json": `{"main":"index.js","store":${store}}`, "worker/index.js": "export default {};\n" });
const STATIC = { "index.html": "<p>static</p>\n" };

// --- D1's stand-in ---------------------------------------------------------------------------------------------------
const stores = (path: string, body?: unknown) =>
  fetch(`https://stores-fake.example.com${path}`, { method: "POST", body: JSON.stringify(body ?? {}) }).then((res) => res.json() as Promise<any>);
const storeFault = (op: string, kind: string, times = 1) => stores("/fault", { op, kind, times });
type StoreState = { databases: { uuid: string; name: string }[]; calls: { op: string; token: string; key: string }[] };
const storeState = () => stores("/state") as Promise<StoreState>;
const creates = async () => (await storeState()).calls.filter((call) => call.op === "create");

// --- the content provider's upload stand-in --------------------------------------------------------------------------
const uploadCalls = async (script: string) =>
  ((await (await fetch(`https://content-fake.example.com/upload-state?script=${script}`)).json()) as { calls: { op: string }[] }).calls.map((call) => call.op);
/** Holds the provider's next call of one kind for this script until the test lets it go: no clock. */
async function providerGate(script: string, op: "session" | "script") {
  const at = (path: string, id?: number) => `https://content-fake.example.com/${path}?script=${script}${id === undefined ? "" : `&id=${id}`}`;
  const { id } = (await (await fetch(at("upload-gate"), { method: "POST", body: JSON.stringify({ op }) })).json()) as { id: number };
  return {
    arrived: async () => { await (await fetch(at("upload-arrived", id))).json(); },
    release: async () => { await (await fetch(at("upload-release", id))).json(); },
  };
}

// --- a room whose release is uploading --------------------------------------------------------------------------------
const REL = `rel_${"5a".repeat(16)}`;
const NEXT = `rel_${"5b".repeat(16)}`;
const PREV = `rel_${"5c".repeat(16)}`;
const TASK = "tsk_as_1";
const T = 1_900_000_000_000;
const MINUTE = 60_000;
let rooms = 0;
const made: string[] = [];
type Room = { room: string; label: string; script: string };

/**
 * A room where everything the recheck asks for holds, whose release `REL` is uploading under its own script, on the
 * release commands' clock at `T`. Its applier and delete job have no content provider; its upload has. `open` gives it
 * the test-only opening of the gate on making a store.
 */
async function uploading(opts: { open?: boolean; driver?: boolean; code?: boolean } = {}): Promise<Room> {
  const room: string = (await api(OWNER, "POST", "/v1/workspaces", { name: "Store" })).body.id;
  made.push(room);
  await manualAlarms(stub(room));
  const n = ++rooms;
  const requester = `per_as_req_${n}`;
  const admin = `per_as_adm_${n}`;
  const label = `${IDS.tag}${n.toString(36)}x${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const host = `${label}.${FAKE.domain}`;
  await inRoom(room, (sql) => {
    for (const [who, role] of [[requester, "member"], [admin, "admin"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who, ORG, role, OWNER.id);
    sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `as-${n}-${label}`);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podsterx/store', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO, OWNER.id);
    sql.exec("INSERT INTO provider_grant (id, principal_id, provider, provider_repo_id, action, delegated_by, created_at) VALUES ('pgr_as', ?, 'github', ?, 'deploy', ?, 1)", requester, REPO, OWNER.id);
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Ship it', 'x', ?, ?, 'completed', 1, 1, 1)", TASK, OWNER.id, admin);
    sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES (?, ?, 7, 1, 'succeeded', ?, 1, 1, ?, 1, 1)", TASK, REPO, COMMIT, admin);
    recordMerges(sql);
    sql.exec("INSERT INTO app_label (label, current, created_at) VALUES (?, 1, 1)", label);
    sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 3, 2, ?, 1, 1)", OWNER.id);
    const release = (id: string, state: string) => sql.exec(
      `INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, upload_started_at, updated_at)
         VALUES (?, ?, ?, ?, 3, 2, ?, ?, ?, ?, 1, ?, 1, ?, ?)`, id, COMMIT, state, label, TASK, `${label}.${id}`, id, requester, OWNER.id, T, T);
    release(PREV, "served");
    release(REL, "uploading");
    sql.exec("INSERT INTO serve_state (host, kind, label, label_current, release_id, script_name, version, updated_at) VALUES (?, 'default', ?, 1, ?, ?, 5, 1)", host, label, PREV, `${label}.${PREV}`);
    // The kind a real upload records before its script is written (S3): static.
    sql.exec("INSERT OR IGNORE INTO release_script_kind (release_id, script_name, kind, recorded_at) SELECT substr(s, -36), s, 'static', 1 FROM (SELECT script_name AS s FROM serve_state UNION SELECT flight_before FROM serve_state) WHERE s IS NOT NULL");
    sql.exec("INSERT INTO serve_apply (host, applied_version, applied_script, applied_at, updated_at) VALUES (?, 5, ?, 1, 1)", host, `${label}.${PREV}`);
    sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
    sql.exec("CREATE TABLE test_release_upload_provider (x INTEGER)");
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
    if (opts.open !== false) sql.exec("CREATE TABLE test_app_store_create_open (x INTEGER)");
    // The gate for apps with code is open since 2026-11-25; only the gate's own test closes it again, for its room.
    if (opts.code === false) sql.exec("CREATE TABLE test_code_release_closed (x INTEGER)");
    // With both gates open the store's create is open too; a test that shows it closed closes the release path's.
    if (opts.open === false) sql.exec("CREATE TABLE test_release_path_incomplete (x INTEGER)");
    if (opts.driver) {
      sql.exec("CREATE TABLE test_release_driver (from_alarm INTEGER)");
      sql.exec("INSERT INTO test_release_driver (from_alarm) VALUES (0)");
    }
  });
  await syncBranch(room);
  await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, ?, 1)").bind(label, room).run();
  return { room, label, script: `${label}.${REL}` };
}
type Answer = { status: number; body: any };
const upload = (room: string, release = REL): Promise<Answer> =>
  switchedOn(() => stub(room).fetch("https://do/internal/release-upload", { method: "POST", body: JSON.stringify({ release_id: release }) }).then(async (r: Response) => ({ status: r.status, body: (await r.json()) as any })));
const brief = (answer: Answer) => [answer.status, answer.body.state, answer.body.uploaded, answer.body.waiting ?? null, answer.body.reason ?? null];
const at = (room: string, now: number) => inRoom(room, (sql) => void sql.exec("UPDATE test_release_clock SET now = ?", now));
const record = (room: string) => inRoom(room, (sql) => sql.exec("SELECT label, kind, store_name, store_id, recorded_at, create_sent_at, made_at, updated_at FROM app_store").toArray() as any[]);
/** The record's first counted list without its name (S4's schema step), which S2 kept in `updated_at`. */
const firstGone = (room: string) => inRoom(room, (sql) => sql.exec("SELECT first_gone_at FROM app_store").one().first_gone_at as number | null);
const failure = (room: string, release = REL) => inRoom(room, (sql) => sql.exec("SELECT state, failure_code FROM release WHERE id = ?", release).one());
/** Another release of the same label, uploading under its own script. */
const another = (r: Room) => inRoom(r.room, (sql) => sql.exec(
  `INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, upload_started_at, updated_at)
     SELECT ?, commit_sha, 'uploading', label, config_version, release_epoch, task_id, ?, ?, requested_by, requested_at, approved_by, approved_at, upload_started_at, updated_at FROM release WHERE id = ?`,
  NEXT, `${r.label}.${NEXT}`, NEXT, REL));
const NAME = /^podster-store-[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function appStoreMakeCases() {
  describe("the release job makes its app's store (S2)", () => {
    beforeAll(async () => {
      key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
    });
    beforeEach(async () => {
      await stores("/reset");
      await github("/reset", {});
      // The moderation object's tables, made by its first call, then emptied.
      await moderation().fetch("https://do/release-reads", { method: "POST", body: JSON.stringify({ release_id: `rel_${"0".repeat(32)}`, reads: 1, owner_key: "room:ws_schema" }) });
      await inModeration((sql) => { sql.exec("DELETE FROM release_reads"); sql.exec("DELETE FROM release_read_owner"); });
    });
    afterEach(async () => { for (const room of made.splice(0)) await alarmQuiet(stub(room)); });

    it("makes one store for a release that asks, recording its name and the create's time before its ID, and no second for the label", async () => {
      await github("/seed", repository(app(true)));
      const r = await uploading();
      // The content provider's first call, the upload session, is held: by then the store is made and recorded.
      const gate = await providerGate(r.script, "session");
      const uploaded = upload(r.room);
      await gate.arrived();
      const [held] = await record(r.room);
      expect(held.store_id).toMatch(UUID);
      expect((await storeState()).databases).toEqual([{ uuid: held.store_id, name: held.store_name }]);
      await gate.release();
      expect(brief(await uploaded)).toEqual([200, "uploading", true, null, null]);
      const [row] = await record(r.room);
      expect(row).toEqual({ label: r.label, kind: "d1", store_name: held.store_name, store_id: held.store_id, recorded_at: T, create_sent_at: T, made_at: T, updated_at: T });
      expect(row.store_name).toMatch(NAME);
      expect((await creates()).map((call) => [call.token, call.key])).toEqual([["store", row.store_name]]);
      expect(await uploadCalls(r.script)).toContain("session");
      // A second release of the label that asks again makes none: its store is made.
      await another(r);
      expect(brief(await upload(r.room, NEXT))).toEqual([200, "uploading", true, null, null]);
      expect((await creates()).length).toBe(1);
      expect((await storeState()).databases.length).toBe(1);
      expect(await record(r.room)).toEqual([row]);
    });

    it("makes none for a release whose manifest asks for none, or doesn't say so whole, or that has no manifest", async () => {
      // *Since S3 (S2's question 2):* a manifest not read whole fails the release by its problem's code, rather than
      // uploading it as static files; it still makes no store.
      for (const [files, ending] of [
        [app(false), [200, "uploading", true, null, null]],
        [app('"true"'), [200, "failed", false, null, "release_manifest_value"]],
        [STATIC, [200, "uploading", true, null, null]],
      ] as const) {
        await github("/reset", {});
        await github("/seed", repository(files));
        const r = await uploading();
        expect(brief(await upload(r.room)), JSON.stringify(files)).toEqual(ending);
        expect(await record(r.room)).toEqual([]);
      }
      expect((await storeState()).calls).toEqual([]);
    });

    it("sends no create while the release path's gate is closed: nothing is recorded, sent or uploaded", async () => {
      await github("/seed", repository(app(true)));
      const r = await uploading({ open: false });
      expect(brief(await upload(r.room))).toEqual([200, "uploading", false, "store_create_incomplete", null]);
      expect(await record(r.room)).toEqual([]);
      expect((await storeState()).calls).toEqual([]);
      expect(await uploadCalls(r.script)).toEqual([]);
      // The control: the same room with the gate opened makes it.
      await inRoom(r.room, (sql) => sql.exec("CREATE TABLE test_app_store_create_open (x INTEGER)"));
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      expect((await creates()).length).toBe(1);
    });

    it("waits, recording and sending nothing, with no store provider", async () => {
      await github("/seed", repository(app(true)));
      const r = await uploading();
      await inRoom(r.room, (sql) => sql.exec("CREATE TABLE test_app_store_provider_off (x INTEGER)"));
      expect(brief(await upload(r.room))).toEqual([200, "uploading", false, "store_provider_missing", null]);
      expect(await record(r.room)).toEqual([]);
      expect((await storeState()).calls).toEqual([]);
    });

    it("settles a lost answer at once by a whole list, by the name, and goes on with the upload", async () => {
      await github("/seed", repository(app(true)));
      const r = await uploading();
      await storeFault("create", "lost");
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      const [row] = await record(r.room);
      const { databases, calls } = await storeState();
      expect(databases).toEqual([{ uuid: row.store_id, name: row.store_name }]);
      expect(calls.map((call) => call.op)).toEqual(["create", "list"]);
    });

    it("records the name before it sends: a lost answer the list can't settle yet leaves the name, and the store is found by it", async () => {
      await github("/seed", repository(app(true)));
      const r = await uploading();
      await storeFault("create", "lost");
      await storeFault("list", "lost");
      const first = await upload(r.room);
      expect(brief(first)).toEqual([200, "uploading", false, "store_create_unanswered", null]);
      // The create went out and made it; the room holds the name it was sent under, and no ID.
      const { databases } = await storeState();
      expect(databases.length).toBe(1);
      const name = databases[0].name;
      expect(await record(r.room)).toEqual([{ label: r.label, kind: "d1", store_name: name, store_id: null, recorded_at: T, create_sent_at: T, made_at: null, updated_at: T }]);
      expect(await uploadCalls(r.script)).toEqual([]);
      // The next step, after its read, settles it by the list, finds it by the name, and uploads, with no second create.
      await at(r.room, T + MINUTE);
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      expect(await record(r.room)).toEqual([{ label: r.label, kind: "d1", store_name: name, store_id: databases[0].uuid, recorded_at: T, create_sent_at: T, made_at: T + MINUTE, updated_at: T + MINUTE }]);
      expect((await creates()).length).toBe(1);
      expect((await storeState()).databases.length).toBe(1);
    });

    it("creates again only after two whole lists without the name, ten minutes apart, the first ten minutes after the create", async () => {
      await github("/seed", repository(app(true)));
      const r = await uploading();
      // A create that made nothing and whose answer was lost.
      await storeFault("create", "redirect");
      const first = await upload(r.room);
      expect(brief(first)).toEqual([200, "uploading", false, "store_create_unanswered", null]);
      expect(first.body.retry_at).toBe(T + 10 * MINUTE);
      const [{ store_name: name }] = await record(r.room);
      const step = async (now: number) => { await at(r.room, now); const answer = await upload(r.room); return [answer.body.waiting, answer.body.retry_at ?? null]; };
      // Before ten minutes from the create, a list without it counts for nothing.
      expect(await step(T + 10 * MINUTE - 1)).toEqual(["store_unsettled", T + 10 * MINUTE]);
      // The first that counts.
      expect(await step(T + 10 * MINUTE)).toEqual(["store_unsettled", T + 20 * MINUTE]);
      // A list that isn't whole decides nothing.
      await storeFault("list", "noInfo");
      expect(await step(T + 15 * MINUTE)).toEqual(["store_list_unknown", null]);
      // A second within ten minutes of the first counts for nothing.
      expect(await step(T + 20 * MINUTE - 1)).toEqual(["store_unsettled", T + 20 * MINUTE]);
      expect((await creates()).length).toBe(1);
      // The first counted list is noted in the record's own column (S4's schema step), and as its last change.
      expect(await record(r.room)).toEqual([{ label: r.label, kind: "d1", store_name: name, store_id: null, recorded_at: T, create_sent_at: T, made_at: null, updated_at: T + 10 * MINUTE }]);
      expect(await firstGone(r.room)).toBe(T + 10 * MINUTE);
      // Only that column counts: a later change to `updated_at` alone, as S2 read it, moves nothing.
      await inRoom(r.room, (sql) => sql.exec("UPDATE app_store SET updated_at = ?", T + 19 * MINUTE));
      expect(await step(T + 20 * MINUTE - 1)).toEqual(["store_unsettled", T + 20 * MINUTE]);
      expect((await creates()).length).toBe(1);
      // The second: the create made nothing, so it is created again at once, under the same name, recorded first
      // again, and the upload goes on.
      await at(r.room, T + 20 * MINUTE);
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      const [row] = await record(r.room);
      expect(row).toEqual({ label: r.label, kind: "d1", store_name: name, store_id: row.store_id, recorded_at: T, create_sent_at: T + 20 * MINUTE, made_at: T + 20 * MINUTE, updated_at: T + 20 * MINUTE });
      expect(row.store_id).toMatch(UUID);
      expect(await firstGone(r.room)).toBeNull();
      expect((await creates()).map((call) => call.key)).toEqual([name, name]);
      expect((await storeState()).databases).toEqual([{ uuid: row.store_id, name }]);
    });

    it("fails the release by its code on a definite refusal, and leaves the create outstanding to be settled", async () => {
      await github("/seed", repository(app(true)));
      const r = await uploading();
      await storeFault("create", "refused");
      const answer = await upload(r.room);
      expect([answer.status, answer.body.state, answer.body.uploaded]).toEqual([200, "failed", false]);
      expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "store_create_refused" });
      expect((await storeState()).databases).toEqual([]);
      expect(await record(r.room)).toEqual([{ label: r.label, kind: "d1", store_name: expect.stringMatching(NAME), store_id: null, recorded_at: T, create_sent_at: T, made_at: null, updated_at: T }]);
      expect(await uploadCalls(r.script)).toEqual([]);
    });

    it("reads D1's answer that the name is taken as unknown, and settles it by the list: the store is recorded and the release goes on", async () => {
      await github("/seed", repository(app(true)));
      const r = await uploading();
      // A create settled as having made nothing, whose store a list didn't show yet: the name is held at D1.
      const name = `podster-store-${crypto.randomUUID().replace(/-/g, "").slice(0, 31)}0`;
      await inRoom(r.room, (sql) => sql.exec("INSERT INTO app_store (label, kind, store_name, recorded_at, updated_at) VALUES (?, 'd1', ?, ?, ?)", r.label, name, T - 30 * MINUTE, T - 30 * MINUTE));
      await stores("/seed", { count: 1, prefix: name.slice(0, -1) });
      const [held] = (await storeState()).databases;
      expect(held.name).toBe(name);
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      expect(await failure(r.room)).toEqual({ state: "uploading", failure_code: null });
      expect(await record(r.room)).toEqual([{ label: r.label, kind: "d1", store_name: name, store_id: held.uuid, recorded_at: T - 30 * MINUTE, create_sent_at: T, made_at: T, updated_at: T }]);
      expect((await storeState()).calls.map((call) => call.op)).toEqual(["create", "list"]);
      expect((await storeState()).databases).toEqual([held]);
    });

    it("never holds a release that asks for no store, while its label's create is outstanding and can't be settled", async () => {
      for (const why of ["list lost", "no store provider"]) {
        await github("/reset", {});
        await github("/seed", repository(STATIC));
        const r = await uploading({ driver: true });
        const name = `podster-store-${crypto.randomUUID().replace(/-/g, "")}`;
        await inRoom(r.room, (sql) => {
          sql.exec("INSERT INTO app_store (label, kind, store_name, recorded_at, create_sent_at, updated_at) VALUES (?, 'd1', ?, ?, ?, ?)", r.label, name, T - 30 * MINUTE, T - 30 * MINUTE, T - 30 * MINUTE);
          if (why === "no store provider") sql.exec("CREATE TABLE test_app_store_provider_off (x INTEGER)");
        });
        if (why === "list lost") await storeFault("list", "lost", 10);
        const slots = () => inRoom(r.room, (sql) => sql.exec("SELECT COUNT(*) AS n FROM release_upload_attempt").one().n);
        // Through the driver: a slot, the read, and the upload, with nothing asked of D1.
        const passed = await switchedOn(() => stub(r.room).fetch("https://do/internal/test-release-drive", { method: "POST", body: "{}" }).then((res: Response) => res.json() as Promise<any>));
        expect([passed.outcome, passed.code], why).toEqual(["next", null]);
        expect(await slots(), why).toBe(1);
        expect(await inRoom(r.room, (sql) => sql.exec("SELECT COUNT(*) AS n FROM release_upload").one().n), why).toBe(1);
        // The record is as it was: the create stays outstanding for a release that asks.
        expect(await record(r.room), why).toEqual([{ label: r.label, kind: "d1", store_name: name, store_id: null, recorded_at: T - 30 * MINUTE, create_sent_at: T - 30 * MINUTE, made_at: null, updated_at: T - 30 * MINUTE }]);
        // And by the command alone, for another static release of the label.
        await another(r);
        expect(brief(await upload(r.room, NEXT)), why).toEqual([200, "uploading", true, null, null]);
        expect((await storeState()).calls, why).toEqual([]);
        await stores("/reset");
      }
    });

    /**
     * A driven room whose release asked for its store and last waited on it (`last_code`), with its label's create
     * outstanding, sent `ago` before `T`.
     */
    async function waitingOnStore(ago: number, lastCode = "store_unsettled") {
      await github("/seed", repository(app(true)));
      const r = await uploading({ driver: true });
      const name = `podster-store-${crypto.randomUUID().replace(/-/g, "")}`;
      await inRoom(r.room, (sql) => {
        sql.exec("INSERT INTO app_store (label, kind, store_name, recorded_at, create_sent_at, updated_at) VALUES (?, 'd1', ?, ?, ?, ?)", r.label, name, T - ago, T - ago, T - ago);
        sql.exec("INSERT INTO release_job (release_id, next_attempt_at, last_code, updated_at) VALUES (?, ?, ?, ?)", REL, T, lastCode, T - ago);
      });
      const slots = () => inRoom(r.room, (sql) => sql.exec("SELECT COUNT(*) AS n FROM release_upload_attempt").one().n);
      const pass = () => switchedOn(() => stub(r.room).fetch("https://do/internal/test-release-drive", { method: "POST", body: "{}" }).then((res: Response) => res.json() as Promise<any>));
      /** Statements the room runs once at a named point of the step. */
      const atPoint = (point: string, statement: string) => inRoom(r.room, (sql) => {
        sql.exec("CREATE TABLE IF NOT EXISTS test_release_at (point TEXT, statement TEXT)");
        sql.exec("INSERT INTO test_release_at (point, statement) VALUES (?, ?)", point, statement);
      });
      return { r, name, slots, pass, atPoint };
    }

    it("settles a create outstanding first, taking no upload slot and reading nothing from GitHub, through the driver", async () => {
      const { r, name, slots, pass } = await waitingOnStore(5 * MINUTE);
      const settling = await pass();
      expect([settling.outcome, settling.code, settling.next_attempt_at]).toEqual(["retry", "store_unsettled", T + 5 * MINUTE]);
      expect(await slots()).toBe(0);
      expect(await githubCalls()).toBe(0);
      expect((await storeState()).calls.map((call) => call.op)).toEqual(["list"]);
      // The control: once the create isn't outstanding, the same pass takes a slot and reads.
      await inRoom(r.room, (sql) => sql.exec("UPDATE app_store SET create_sent_at = NULL"));
      await at(r.room, T + 5 * MINUTE);
      const uploaded = await pass();
      expect(uploaded.outcome).toBe("next");
      expect(await slots()).toBe(1);
      expect(await githubCalls()).toBeGreaterThan(0);
      expect((await creates()).map((call) => call.key)).toEqual([name]);
    });

    it("reads nothing without an upload slot when settling is no longer due by the time the step reads the record", async () => {
      const { r, slots, pass, atPoint } = await waitingOnStore(5 * MINUTE);
      // Between the lease, which took no slot to settle, and the step's own read, the create stops being outstanding.
      await atPoint("store_first", "UPDATE app_store SET create_sent_at = NULL");
      const ended = await pass();
      expect([ended.outcome, ended.code]).toEqual(["retry", "store_upload_slot_needed"]);
      expect(await slots()).toBe(0);
      expect(await githubCalls()).toBe(0);
      expect((await storeState()).calls).toEqual([]);
      // The next lease takes a slot, and the step reads and uploads.
      await at(r.room, ended.next_attempt_at);
      const uploaded = await pass();
      expect(uploaded.outcome).toBe("next");
      expect(await slots()).toBe(1);
      expect(await githubCalls()).toBeGreaterThan(0);
    });

    it("answers the lease lost when the first counted list can't be noted, and notes nothing", async () => {
      const { r, name, pass, atPoint } = await waitingOnStore(15 * MINUTE);
      // After the list, before what is written of it, the step's lease runs out.
      await atPoint("store_listed", "UPDATE test_release_clock SET now = (SELECT next_attempt_at FROM release_job)");
      const lost = await pass();
      expect([lost.outcome, lost.code]).toEqual(["retry", "release_drive_lease_lost"]);
      expect(await record(r.room)).toEqual([{ label: r.label, kind: "d1", store_name: name, store_id: null, recorded_at: T - 15 * MINUTE, create_sent_at: T - 15 * MINUTE, made_at: null, updated_at: T - 15 * MINUTE }]);
      // The control: the same list with the lease holding is noted.
      await inRoom(r.room, (sql) => sql.exec("UPDATE test_release_clock SET now = ?", lost.next_attempt_at));
      const noted = await pass();
      expect([noted.outcome, noted.code]).toEqual(["retry", "store_unsettled"]);
      expect((await record(r.room))[0].updated_at).toBe(lost.next_attempt_at);
    });

    it("lets no file but the store's own module write the room's record of its store", () => {
      const sources = JSON.parse(BINDINGS.TEST_API_SOURCES) as Record<string, string>;
      // While a create is outstanding, the record's `updated_at` is when the first counted list without it was read:
      // any other writer would move it. S4's schema step adds `first_gone_at`.
      const writes = /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+app_store\b/i;
      const writers = Object.entries(sources).filter(([, source]) => writes.test(source)).map(([path]) => path);
      expect(writers).toEqual(["workspace/release_store.rs"]);
    });

    it("is gated by the release path's constant and the gate for apps with code, both, and logs only IDs and codes", () => {
      const sources = JSON.parse(BINDINGS.TEST_API_SOURCES) as Record<string, string>;
      const source = sources["workspace/release_store.rs"];
      const gate = source.slice(source.indexOf("fn store_create_open"), source.indexOf("fn store_provider"));
      expect(gate).toContain("if self.release_path_complete() && self.code_releases_open() {\n            return true;\n        }");
      expect(gate).toMatch(/#\[cfg\(feature = "failpoints"\)\]\n\s+\{\n\s+rows\(\n[^]*test_app_store_create_open/);
      expect(gate).toMatch(/#\[cfg\(not\(feature = "failpoints"\)\)\]\n\s+\{\n\s+false\n\s+\}/);
      // The create is sent in one place, after the record's transaction.
      expect(source.match(/provider\.create\(/g)?.length).toBe(1);
      expect(source.indexOf("INSERT INTO app_store")).toBeLessThan(source.indexOf("provider.create("));
      // One log line, by the room's and the release's IDs and a code.
      const logs = source.match(/console_(log|error|warn)!\([^;]*;/g) ?? [];
      expect(logs.length).toBe(1);
      expect(logs[0]).toContain('"release: the app\'s store: room={} release={} code={}"');
    });
  });
}

// --- S3 of the store plan: uploading a release's code, with its one binding ------------------------------------------
//
// A whole code release uploads its static files as files, its modules as the script's parts and its manifest as
// neither, with metadata Podster writes whole: the fixed assets configuration, `bindings` exactly none or the one
// store, `STORE`, whose ID comes only from the room's record of its store (rule 3(a)), core's compatibility date, no
// flag, and `main_module`. The room records the script's kind before it is written. These run here, beside S2's cases,
// since a release that asks for its store has it made against D1's stand-in, which this file's spec owns.

type Written = {
  files: Record<string, { hash: string; size: number; type: string; base64: string }>;
  metadata: any;
  metadataText: string;
  modules: Record<string, { filename: string; type: string; text: string }>;
  contentType: string;
  times: number;
};
type ProviderState = { calls: { op: string; status: number; query?: string; parts?: string[] }[]; written: Written | null };
const providerState = async (script: string) => (await (await fetch(`https://content-fake.example.com/upload-state?script=${script}`)).json()) as ProviderState;
/** The record of the uploading release's script's kind (the fixture records the release it serves, `PREV`, static). */
const scriptKind = (room: string) => inRoom(room, (sql) => sql.exec("SELECT release_id, script_name, kind, recorded_at FROM release_script_kind WHERE release_id = ?", REL).toArray() as any[]);
const uploadRow = (room: string) => inRoom(room, (sql) => sql.exec("SELECT files, bytes FROM release_upload WHERE release_id = ?", REL).toArray() as any[]);
const ASSETS = '{"html_handling":"auto-trailing-slash","not_found_handling":"none"}';
/** The metadata of a script with code, exactly: `bindings` as given, the entry module last. */
const codeMetadata = (token: string, bindings: string, main = "index.js") =>
  `{"assets":{"config":${ASSETS},"jwt":"${token}"},"bindings":${bindings},"compatibility_date":"2026-11-01","compatibility_flags":[],"main_module":"${main}"}`;
const storeBinding = (id: string) => `[{"type":"d1","name":"STORE","id":"${id}"}]`;
const MODULE_TYPE = "application/javascript+module";
/** A release with code: a page, a manifest, an entry module and one it imports. */
const codeApp = (store: boolean, main = "index.js") => ({
  "index.html": "<p>todo</p>\n",
  "podster-app.json": `{"main":"${main}","store":${store}}`,
  "worker/index.js": 'import { list } from "./lib/list.mjs";\nexport default { fetch() { return new Response(list()); } };\n',
  "worker/lib/list.mjs": 'export const list = () => "[]";\n',
});
/** A made store, recorded by hand: the room's record is all the upload binds from. */
const madeRecord = (r: Room, id: string, extra = "") => inRoom(r.room, (sql) => sql.exec(
  `INSERT INTO app_store (label, kind, store_name, store_id, recorded_at, create_sent_at, made_at, updated_at${extra ? ", delete_owed_at, delete_cause" : ""})
     VALUES (?, 'd1', ?, ?, ?, ?, ?, ?${extra ? ", ?, ?" : ""})`,
  ...[r.label, `podster-store-${crypto.randomUUID().replace(/-/g, "")}`, id, T - MINUTE, T - MINUTE, T - MINUTE, T - MINUTE, ...(extra ? [T - 1, extra] : [])]));
/** Statements the room runs after the files are sent and before it is asked again, just before the script's write. */
const beforeCheck = (room: string, ...statements: string[]) => inRoom(room, (sql) => {
  sql.exec("CREATE TABLE test_release_upload_before_check (statement TEXT)");
  for (const statement of statements) sql.exec("INSERT INTO test_release_upload_before_check (statement) VALUES (?)", statement);
});

export function appCodeUploadCases() {
  describe("the release job uploads a release's code with exactly its one binding (S3)", () => {
    beforeAll(async () => {
      key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
    });
    beforeEach(async () => {
      await stores("/reset");
      await github("/reset", {});
      await moderation().fetch("https://do/release-reads", { method: "POST", body: JSON.stringify({ release_id: `rel_${"0".repeat(32)}`, reads: 1, owner_key: "room:ws_schema" }) });
      await inModeration((sql) => { sql.exec("DELETE FROM release_reads"); sql.exec("DELETE FROM release_read_owner"); });
    });
    afterEach(async () => { for (const room of made.splice(0)) await alarmQuiet(stub(room)); });

    it("uploads the modules as the script and binds exactly STORE, by the ID the room recorded for the store it made", async () => {
      const files = codeApp(true);
      await github("/seed", repository(files));
      const r = await uploading();
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      const [store] = await record(r.room);
      expect(store.store_id).toMatch(UUID);
      const seen = await providerState(r.script);
      const written = seen.written!;
      // The metadata, byte for byte: the one binding, its ID the record's, and nothing from the release's files.
      expect(written.metadataText).toBe(codeMetadata(written.metadata.assets.jwt, storeBinding(store.store_id)));
      expect(written.metadata.bindings).toEqual([{ type: "d1", name: "STORE", id: store.store_id }]);
      // The assets configuration is the fixed one, so the marker's static file is served before the app's script
      // (spike H, item 1): never `run_worker_first`, whatever the release holds.
      expect(written.metadata.assets.config).toEqual({ html_handling: "auto-trailing-slash", not_found_handling: "none" });
      expect(written.metadataText).not.toContain("run_worker_first");
      // The modules, each as its own part, by its name under `worker/`, typed as a module, with its own bytes.
      expect(written.modules).toEqual({
        "index.js": { filename: "index.js", type: MODULE_TYPE, text: files["worker/index.js"] },
        "lib/list.mjs": { filename: "lib/list.mjs", type: MODULE_TYPE, text: files["worker/lib/list.mjs"] },
      });
      expect(seen.calls.find((call) => call.op === "script")!.parts).toEqual(["metadata", "index.js", "lib/list.mjs"]);
      expect(seen.calls.find((call) => call.op === "script")!.query).toBe("?excludeScript=true&bindings_inherit=strict");
      // A boundary drawn for this write, not the static upload's fixed one.
      expect(written.contentType).toMatch(/^multipart\/form-data; boundary=podster-script-[0-9a-f]{32}$/);
      // Served as files: the page and the job's marker. Never a module, and never the manifest.
      expect(Object.keys(written.files).sort()).toEqual(["/.well-known/podster-release.json", "/index.html"]);
      // The room recorded the script's kind before it wrote it, and the upload counts what it sent.
      expect(await scriptKind(r.room)).toEqual([{ release_id: REL, script_name: r.script, kind: "code", recorded_at: T }]);
      const marker = `{"release_id":"${REL}","commit":"${COMMIT}"}\n`;
      const sent = files["index.html"].length + files["worker/index.js"].length + files["worker/lib/list.mjs"].length + marker.length;
      expect(await uploadRow(r.room)).toEqual([{ files: 4, bytes: sent }]);
    });

    it("binds only from the record: a store recorded by hand is the one bound, and D1 is asked nothing", async () => {
      await github("/seed", repository(codeApp(true)));
      const r = await uploading();
      const id = "0123abcd-4567-89ef-0123-456789abcdef";
      await madeRecord(r, id);
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      const written = (await providerState(r.script)).written!;
      expect(written.metadataText).toBe(codeMetadata(written.metadata.assets.jwt, storeBinding(id)));
      expect((await storeState()).calls).toEqual([]);
    });

    it("binds nothing for a code release that asks for no store, though its label has one", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      await madeRecord(r, "0123abcd-4567-89ef-0123-456789abcdef");
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      const written = (await providerState(r.script)).written!;
      expect(written.metadataText).toBe(codeMetadata(written.metadata.assets.jwt, "[]"));
      expect(Object.keys(written.modules)).toEqual(["index.js", "lib/list.mjs"]);
      expect((await scriptKind(r.room)).map((row) => row.kind)).toEqual(["code"]);
      expect((await storeState()).calls).toEqual([]);
    });

    // Decision 277, stage 1: the room's plain variables, written by Podster beside STORE from the room's rows alone.
    const envVar = (r: Room, name: string, value: string, preview?: string) => inRoom(r.room, (sql) => sql.exec(
      "INSERT INTO app_env (name, kind, plain_value, preview_mode, preview_plain, change_no, set_by, updated_at) VALUES (?, 'plain', ?, ?, ?, 1, ?, 1)",
      name, value, preview === undefined ? "same" : "different", preview ?? null, OWNER.id));
    const envRecord = (r: Room, release = REL) => inRoom(r.room, (sql) => sql.exec("SELECT env_version, bindings_json FROM release_env WHERE release_id = ?", release).toArray() as any[]);
    const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
    const valueHash = (release: string, name: string, value: string) => sha256(`podster-app-env/1\0${release}\0${name}\0${value}\0`);

    it("binds the room's plain variables after STORE, sorted, escaped, and records their names and hashes, never a value", async () => {
      await github("/seed", repository(codeApp(true)));
      const r = await uploading();
      const id = "0123abcd-4567-89ef-0123-456789abcdef";
      await madeRecord(r, id);
      await envVar(r, "SUPPORT", 'help "desk"\n', "test@x.example");
      await envVar(r, "A_TZ", "UTC");
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      const written = (await providerState(r.script)).written!;
      // Production's values, never the preview's, byte for byte.
      expect(written.metadataText).toBe(codeMetadata(written.metadata.assets.jwt,
        `[{"type":"d1","name":"STORE","id":"${id}"},{"type":"plain_text","name":"A_TZ","text":"UTC"},{"type":"plain_text","name":"SUPPORT","text":"help \\"desk\\"\\n"}]`));
      expect(written.metadata.bindings.slice(1)).toEqual([
        { type: "plain_text", name: "A_TZ", text: "UTC" },
        { type: "plain_text", name: "SUPPORT", text: 'help "desk"\n' },
      ]);
      const [recorded] = await envRecord(r);
      expect(JSON.parse(recorded.bindings_json)).toEqual([
        { name: "A_TZ", kind: "plain", hash: await valueHash(REL, "A_TZ", "UTC") },
        { name: "SUPPORT", kind: "plain", hash: await valueHash(REL, "SUPPORT", 'help "desk"\n') },
      ]);
      expect(recorded.bindings_json).not.toContain("UTC");
      expect(recorded.bindings_json).not.toContain("desk");
    });

    // APP-ENV.md section 4 (the architect's ruling Q-B of 2026-12-30): a secret, set through the route and so sealed under
    // the test key, opened in the write's own transaction and written as secret_text, recorded by its write, never a hash.
    const setSecret = async (r: Room, name: string, value: string) => {
      await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_app_env_on (x INTEGER)").run();
      try {
        const answer = await switchedOn(() => api(OWNER, "PUT", `/v1/workspaces/${r.room}/app-env/${name}`, { kind: "secret", value, expected_version: 0 }));
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      } finally {
        await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_app_env_on").run();
      }
      // The release was asked under version 0: put the set's version back, as if the secret had been set before it.
      await inRoom(r.room, (sql) => void sql.exec("UPDATE app_env_state SET version = 0"));
    };
    const everyRow = (r: Room) => inRoom(r.room, (sql) => {
      const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray().map((t: any) => t.name as string);
      return JSON.stringify(Object.fromEntries(tables.map((t: string) => [t, sql.exec(`SELECT * FROM "${t}"`).toArray()])));
    });
    const roomKeys = (r: Room, current: string | null) => inRoom(r.room, (sql) => {
      sql.exec("CREATE TABLE IF NOT EXISTS test_app_env_keys (current TEXT, previous TEXT)");
      sql.exec("DELETE FROM test_app_env_keys");
      sql.exec("INSERT INTO test_app_env_keys (current, previous) VALUES (?, NULL)", current);
    });

    it("binds a sealed secret as secret_text after the plain variables, opened for the write alone, and records its write, never its value", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      const CANARY = "canary-upload-e40b";
      await setSecret(r, "API_KEY", CANARY);
      await envVar(r, "A_TZ", "UTC");
      expect(await everyRow(r)).not.toContain(CANARY);
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      const written = (await providerState(r.script)).written!;
      // The value reaches the script's metadata, and only there.
      expect(written.metadataText).toBe(codeMetadata(written.metadata.assets.jwt,
        `[{"type":"plain_text","name":"A_TZ","text":"UTC"},{"type":"secret_text","name":"API_KEY","text":"${CANARY}"}]`));
      const [recorded] = await envRecord(r);
      expect(JSON.parse(recorded.bindings_json)).toEqual([
        { name: "A_TZ", kind: "plain", hash: await valueHash(REL, "A_TZ", "UTC") },
        { name: "API_KEY", kind: "secret", written: 1 },
      ]);
      expect(await everyRow(r)).not.toContain(CANARY);
    });

    it("waits, writing nothing, while no key opens the room's secrets: secret_storage_unavailable with none, env_unsealable with another", async () => {
      for (const [current, code] of [[null, "secret_storage_unavailable"], ["5a".repeat(32), "env_unsealable"]] as const) {
        await github("/reset", {});
        await github("/seed", repository(codeApp(false)));
        const r = await uploading();
        await setSecret(r, "API_KEY", "canary-wait-1f2a");
        await roomKeys(r, current);
        const answer = await upload(r.room);
        expect(brief(answer), code).toEqual([200, "uploading", false, code, null]);
        const seen = await providerState(r.script);
        expect(seen.calls.map((call) => call.op), code).not.toContain("script");
        expect(seen.written, code).toBeNull();
        expect(await envRecord(r), code).toEqual([]);
      }
    });

    it("waits at the write itself when the key goes after the files were sent, writing no script and recording nothing", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      await setSecret(r, "API_KEY", "canary-late-7d3e");
      // The key holds when the step starts, and is gone by the write's own transaction, which opens the secrets.
      await beforeCheck(r.room, "CREATE TABLE test_app_env_keys (current TEXT, previous TEXT)", "INSERT INTO test_app_env_keys (current, previous) VALUES (NULL, NULL)");
      expect(brief(await upload(r.room))).toEqual([200, "uploading", false, "secret_storage_unavailable", null]);
      const seen = await providerState(r.script);
      expect(seen.calls.map((call) => call.op)).not.toContain("script");
      expect(seen.written).toBeNull();
      expect(await envRecord(r)).toEqual([]);
    });

    it("gives a static release none, whatever the room has, and records that it was given none", async () => {
      await github("/seed", repository(STATIC));
      const r = await uploading();
      await envVar(r, "A_TZ", "UTC");
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      const written = (await providerState(r.script)).written!;
      expect(written.metadataText).not.toContain("bindings");
      expect(written.metadataText).not.toContain("UTC");
      expect(await envRecord(r)).toEqual([{ env_version: 0, bindings_json: "[]" }]);
    });

    it("fails a release whose variables changed after it was asked for, read just before the write, and writes no script", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      await envVar(r, "A_TZ", "UTC");
      // The set's version moves after the files are sent: what was approved isn't what would be uploaded.
      await beforeCheck(r.room, "INSERT INTO app_env_state (singleton, version) VALUES (1, 1)");
      const answer = await upload(r.room);
      expect([answer.status, answer.body.state, answer.body.uploaded]).toEqual([200, "failed", false]);
      expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "release_env_changed" });
      const seen = await providerState(r.script);
      expect(seen.calls.map((call) => call.op)).not.toContain("script");
      expect(seen.written).toBeNull();
    });

    it("writes a static release exactly as before, recording its kind as static", async () => {
      await github("/seed", repository(STATIC));
      const r = await uploading();
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
      const seen = await providerState(r.script);
      expect(seen.written!.metadataText).toBe(`{"assets":{"config":${ASSETS},"jwt":"${seen.written!.metadata.assets.jwt}"},"compatibility_date":"2026-11-01","compatibility_flags":[]}`);
      expect(seen.written!.modules).toEqual({});
      expect(seen.written!.contentType).toBe("multipart/form-data; boundary=podster-release-upload");
      expect((await scriptKind(r.room)).map((row) => row.kind)).toEqual(["static"]);
    });

    it("fails a code release whose record binds nothing by that code, read just before the write, and writes no script", async () => {
      for (const [statement, code] of [
        ["UPDATE app_store SET delete_owed_at = 1, delete_cause = 'operator_takedown'", "store_delete_owed"],
        ["DELETE FROM app_store", "store_none"],
        ["UPDATE app_store SET store_id = NULL, made_at = NULL", "store_not_made"],
      ] as const) {
        await github("/reset", {});
        await github("/seed", repository(codeApp(true)));
        const r = await uploading();
        await madeRecord(r, "0123abcd-4567-89ef-0123-456789abcdef");
        // The record changes after the files are sent: the binding is the record's as it is at the write. (A record
        // core would call malformed can't be written past the table's own checks; core's tests show that refusal.)
        await beforeCheck(r.room, statement);
        const answer = await upload(r.room);
        expect([answer.status, answer.body.state, answer.body.uploaded], code).toEqual([200, "failed", false]);
        expect(await failure(r.room), code).toEqual({ state: "failed", failure_code: code });
        const seen = await providerState(r.script);
        expect(seen.calls.map((call) => call.op), code).not.toContain("script");
        expect(seen.written, code).toBeNull();
        expect(await scriptKind(r.room), code).toEqual([]);
      }
    });

    it("counts a release bound to its store as reaching it from the write check on, and never lets it go live once the store is owed a deletion", async () => {
      // S4's fix round, ruling B: the binding is fixed in the transaction just before the script's write.
      await github("/seed", repository(codeApp(true)));
      const r = await uploading();
      const id = "0123abcd-4567-89ef-0123-456789abcdef";
      await madeRecord(r, id);
      // Nothing else of the label serves: its host is confirmed down, so only this release can reach the store.
      await inRoom(r.room, (sql) => {
        sql.exec("UPDATE serve_state SET label = NULL, label_current = NULL, release_id = NULL, script_name = NULL, version = 6");
        sql.exec("UPDATE serve_apply SET applied_version = 6, applied_script = NULL");
      });
      const gate = await providerGate(r.script, "script");
      const uploading_ = upload(r.room);
      await gate.arrived();
      expect(await inRoom(r.room, (sql) => sql.exec("SELECT release_id, store_id FROM release_store_binding").toArray())).toEqual([{ release_id: REL, store_id: id }]);
      // Between the write check and the upload's record, the owner asks: refused, and nothing is owed.
      const asked = await switchedOn(() => api(OWNER, "POST", `/v1/workspaces/${r.room}/apps/${r.label}/delete-data`, { confirm: r.label }));
      expect([asked.status, asked.body.error.code]).toEqual([409, "app_still_served"]);
      expect(await inRoom(r.room, (sql) => sql.exec("SELECT delete_owed_at FROM app_store").one().delete_owed_at)).toBeNull();
      // Owed anyway meanwhile (as an operator's would): the upload is recorded, and the release never goes live.
      await inRoom(r.room, (sql) => sql.exec("UPDATE app_store SET delete_owed_at = ?, delete_cause = 'operator_takedown'", T));
      await gate.release();
      expect(brief(await uploading_)).toEqual([200, "uploading", true, null, null]);
      const live = await switchedOn(() => stub(r.room).fetch("https://do/internal/release-commit-live", { method: "POST", body: JSON.stringify({ release_id: REL }) }).then((res: Response) => res.json() as Promise<any>));
      expect(live.state).toBe("failed");
      expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "store_delete_owed" });
      expect(await inRoom(r.room, (sql) => sql.exec("SELECT script_name FROM serve_state").one().script_name)).toBeNull();
    });

    it("fails every release that carries code, or tries to, by release_code_not_available while the gate for apps with code is closed, and uploads a static one", async () => {
      const page = { "index.html": "<p>x</p>\n" };
      for (const files of [
        app(true),
        app(false),
        { ...codeApp(true), "worker/extra.ts": "export {};\n" },
        { ...page, "worker/index.js": "export default {};\n" },
        { ...page, "podster-app.json": "not json" },
      ]) {
        await github("/reset", {});
        await github("/seed", repository(files as Record<string, string>));
        const r = await uploading({ code: false });
        const answer = await upload(r.room);
        expect([answer.status, answer.body.state, answer.body.uploaded], JSON.stringify(files)).toEqual([200, "failed", false]);
        expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "release_code_not_available" });
        // Nothing was sent to the provider, and no store was recorded or asked for, though the store's gate is open.
        expect(await uploadCalls(r.script)).toEqual([]);
        expect(await record(r.room)).toEqual([]);
      }
      expect((await storeState()).calls).toEqual([]);
      // The control: a static release in a room with the gate closed uploads as before.
      await github("/reset", {});
      await github("/seed", repository(STATIC));
      const r = await uploading({ code: false });
      expect(brief(await upload(r.room))).toEqual([200, "uploading", true, null, null]);
    });

    it("keeps the gate for apps with code in core, open since 2026-11-25, and read in one place, with only a test build closing it", () => {
      const sources = JSON.parse(BINDINGS.TEST_API_SOURCES) as Record<string, string>;
      const source = sources["workspace/release_upload.rs"];
      const gate = source.slice(source.indexOf("fn code_releases_open"), source.indexOf("fn test_before_check"));
      // Test builds alone may close it, for a room a test names; every other build reads core's constant and nothing else.
      expect(gate).toMatch(/#\[cfg\(feature = "failpoints"\)\]\n\s+if rows\(\n[^]*test_code_release_closed'[^]*\{\n\s+return false;\n\s+\}\n\s+podster_core::app_code::CODE_RELEASES_COMPLETE\n\s+\}\n/);
      expect(gate).not.toContain("test_code_release_open");
      expect(Object.values(sources).join("\n")).not.toContain("test_code_release_open");
      // The upload asks the gate on the form, before its store and before anything is sent.
      expect(source).toContain("admit(first.form(), self.code_releases_open())");
      expect(source.indexOf("admit(first.form()")).toBeLessThan(source.indexOf(".store_before_upload("));
      expect(Object.values(sources).join("\n")).not.toMatch(/CODE_RELEASES_COMPLETE: bool/);
    });

    it("fails a code release that fails core's checks by the problem's code, and never uploads it as static files", async () => {
      const page = { "index.html": "<p>x</p>\n" };
      for (const [files, code] of [
        [{ ...codeApp(true), "worker/extra.ts": "export {};\n" }, "release_module_kind"],
        [codeApp(true, "other.js"), "release_main_not_a_module"],
        [{ ...page, "podster-app.json": '{"main":"index.js","store":true,"d1_databases":[]}', "worker/index.js": "export default {};\n" }, "release_manifest_config"],
        [{ ...page, "podster-app.json": '{"main":"a b.js","store":false}', "worker/a b.js": "export default {};\n" }, "release_module_name"],
        [{ ...page, "worker/index.js": "export default {};\n" }, "release_manifest_missing"],
        [{ ...codeApp(false), "wrangler.toml": "name = 'x'\n" }, "release_config_file"],
      ] as const) {
        await github("/reset", {});
        await github("/seed", repository(files as Record<string, string>));
        const r = await uploading();
        const answer = await upload(r.room);
        expect([answer.status, answer.body.state, answer.body.uploaded], code).toEqual([200, "failed", false]);
        expect(await failure(r.room), code).toEqual({ state: "failed", failure_code: code });
        // Nothing was sent to the provider: no session, no file and no script.
        expect(await uploadCalls(r.script), code).toEqual([]);
        expect(await record(r.room), code).toEqual([]);
      }
      expect((await storeState()).calls).toEqual([]);
    });

    it("fails a release whose script's kind was recorded otherwise, and writes nothing over it", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      await inRoom(r.room, (sql) => sql.exec("INSERT INTO release_script_kind (release_id, script_name, kind, recorded_at) VALUES (?, ?, 'static', 1)", REL, r.script));
      const answer = await upload(r.room);
      expect([answer.status, answer.body.state]).toEqual([200, "failed"]);
      expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "release_script_kind_changed" });
      expect((await providerState(r.script)).written).toBeNull();
      expect(await scriptKind(r.room)).toEqual([{ release_id: REL, script_name: r.script, kind: "static", recorded_at: 1 }]);
    });

    it("lets no file but the release commit's own write the record of a script's kind, and it is written before the script", () => {
      const sources = JSON.parse(BINDINGS.TEST_API_SOURCES) as Record<string, string>;
      const writes = /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+release_script_kind\b/i;
      const writers = Object.entries(sources).filter(([path, source]) => path !== "store.rs" && writes.test(source)).map(([path]) => path);
      expect(writers).toEqual(["workspace/release_commit.rs"]);
      // The upload records the kind and reads the binding in the transaction that rechecks, before the write.
      const upload = sources["workspace/release_upload.rs"];
      const checked = upload.search(/self\s*\.write_check\(/);
      expect(checked).toBeGreaterThan(0);
      expect(checked).toBeLessThan(upload.search(/\.write_script\(/));
      // The binding comes from the room's record alone: nothing in the upload names a store's ID or a binding's type.
      expect(upload).not.toMatch(/"d1"|store_id|"STORE"/);
    });

    it("leaves every script the serve state names with a record of its kind, through the real upload and commit", async () => {
      const unrecorded = (room: string) => inRoom(room, (sql) => sql.exec(
        "SELECT s FROM (SELECT script_name AS s FROM serve_state UNION SELECT flight_before FROM serve_state) WHERE s IS NOT NULL AND s NOT IN (SELECT script_name FROM release_script_kind)").toArray());
      const commitLive = (room: string) => switchedOn(() => stub(room).fetch("https://do/internal/release-commit-live", { method: "POST", body: JSON.stringify({ release_id: REL }) }).then(async (r: Response) => ({ status: r.status, body: (await r.json()) as any })));
      for (const [files, kind] of [[codeApp(true), "code"], [STATIC, "static"]] as const) {
        await github("/reset", {});
        await github("/seed", repository(files));
        const r = await uploading();
        expect(brief(await upload(r.room)), kind).toEqual([200, "uploading", true, null, null]);
        const live = await commitLive(r.room);
        expect([live.status, live.body.state], kind).toEqual([200, "live"]);
        expect(await inRoom(r.room, (sql) => sql.exec("SELECT script_name FROM serve_state").one().script_name), kind).toBe(r.script);
        expect(await unrecorded(r.room), kind).toEqual([]);
        expect((await scriptKind(r.room)).find((row) => row.script_name === r.script)?.kind, kind).toBe(kind);
      }
    });

    it("lets nothing but the upload's one path write a script, and that path records its kind first (a tripwire, not a proof)", () => {
      const sources = JSON.parse(BINDINGS.TEST_API_SOURCES) as Record<string, string>;
      // The provider's script write is named in three files: where it is defined, the upload's one call, and the Demo
      // job's (issue 979), which writes only through the Demo provider, never a release's script (its own tests).
      const named = Object.entries(sources).filter(([, source]) => /\bwrite_script\s*\(/.test(source)).map(([path]) => path).sort();
      expect(named).toEqual(["content_provider/upload.rs", "workspace/demo_job.rs", "workspace/release_upload.rs"]);
      // Its one provider is `demo_job::provider`, which is `Provider::for_demos` or none (a test's switch).
      expect(sources["workspace/demo_job.rs"]).toContain("Provider::for_demos(env)");
      expect(sources["workspace/demo_job.rs"]).toContain("provider(&self.env, &sql)");
      expect(sources["workspace/demo_job.rs"]).not.toMatch(/Provider::(from_env|for_previews)/);
      expect(sources["content_provider/upload.rs"].match(/\bfn write_script\s*\(/g)).toHaveLength(1);
      expect(sources["content_provider/upload.rs"].match(/\bwrite_script\s*\(/g)).toHaveLength(1);
      const upload = sources["workspace/release_upload.rs"];
      expect(upload.match(/\.write_script\s*\(/g)).toHaveLength(1);
      // That call is in `upload_of`, after its `write_check`, which records the kind and reads the binding.
      const body = upload.slice(upload.search(/async fn upload_of\(/));
      const checked = body.search(/self\s*\.write_check\(/);
      expect(checked).toBeGreaterThan(0);
      expect(checked).toBeLessThan(body.search(/\.write_script\s*\(/));
      // **Under another name:** a script is written by a `PUT` to its URL in the dispatch namespace. Only the provider's
      // two files build such a URL, and the one function that sends a `PUT` to it is `write_script`.
      const builders = Object.entries(sources).filter(([, source]) => source.includes("/workers/dispatch/namespaces/")).map(([path]) => path).sort();
      expect(builders).toEqual(["content_provider.rs"]);
      const functions = (source: string) => source.split(/\n\s*(?:pub(?:\([a-z]+\))? )?(?:async )?fn /).slice(1).map((text) => ({ name: text.slice(0, text.indexOf("(")), text }));
      const puts = ["content_provider.rs", "content_provider/upload.rs"].flatMap((path) =>
        functions(sources[path]).filter((fn) => /Method::Put/.test(fn.text) && /script_url\(|dispatch\/namespaces/.test(fn.text)).map((fn) => `${path}#${fn.name}`));
      expect(puts).toEqual(["content_provider/upload.rs#write_script"]);
    });
  });
}

// --- Issue 892, slice 2: a release's managed services, made in its upload and bound from the room's rows ------------
//
// For a release that carries code, once its files are read and its store made and before anything is sent to the
// provider, each connected service's database for the release's own environment is made against D1's stand-in, the
// deployment's ledger asked first (a room's own here, `test_service_ledger`); then, just before the script is written,
// the room's rows bind each by its name after `STORE`, and the release records what it was given. These run here since
// this file's spec owns D1's stand-in. `APP_SERVICES` is switched on by the D1 table `test_app_services_on`.

const SVC = `svc_${"6e".repeat(16)}`;
const principalNamed = (name: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(name));
/** A room's own ledger, so a test fills one without touching another's. */
async function ownLedger(r: Room) {
  const ledger = `svc_ledger_up_${crypto.randomUUID()}`;
  await inRoom(r.room, (sql) => {
    sql.exec("CREATE TABLE test_service_ledger (name TEXT)");
    sql.exec("INSERT INTO test_service_ledger (name) VALUES (?)", ledger);
  });
  // The deployment's stores counted, as a whole store walk says (ruling 117, F-2): reservations decide by the limits.
  await principalNamed(ledger).fetch("https://principal/internal/service-ledger-stores-counted", { method: "POST", body: JSON.stringify({ walk: 1 }) });
  await principalNamed(ledger).fetch("https://principal/internal/service-ledger-listed-stores", { method: "POST", body: JSON.stringify({ names: [] }) });
  return ledger;
}
const fillLedger = (ledger: string, count: number) => runInDurableObject(principalNamed(ledger), (_: any, state: any) => {
  const sql = state.storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS service_ledger (resource_name TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, reserved_at INTEGER NOT NULL) WITHOUT ROWID");
  for (let n = 0; n < count; n++) sql.exec("INSERT INTO service_ledger (resource_name, workspace_id, reserved_at) VALUES (?, 'ws_other', 1)", `podster-svc-${n.toString(16).padStart(32, "e")}`);
});
const emptyLedger = (ledger: string) => runInDurableObject(principalNamed(ledger), (_: any, state: any) => void state.storage.sql.exec("DELETE FROM service_ledger WHERE workspace_id = 'ws_other'"));
/** One service, `ORDERS`, as the room's add writes it, at the set's version 1, with the release asked under that version. */
const withService = (r: Room, state: "connected" | "disconnected" = "connected", release = REL) => inRoom(r.room, (sql) => {
  sql.exec("INSERT INTO app_service (id, binding, kind, state, added_by, added_at, updated_at) VALUES (?, 'ORDERS', 'd1', ?, ?, 1, 1)", SVC, state, OWNER.id);
  sql.exec("INSERT INTO app_service_state (singleton, version) VALUES (1, 1)");
  sql.exec("INSERT INTO release_services (release_id, services_version) VALUES (?, 1)", release);
});
const resources = (r: Room) => inRoom(r.room, (sql) => sql.exec("SELECT service_id, environment, resource_name, resource_id, state, failure FROM app_service_resource ORDER BY environment").toArray() as any[]);
const servicesRecord = (r: Room, release = REL) => inRoom(r.room, (sql) => sql.exec("SELECT services_version, bindings_json FROM release_services WHERE release_id = ?", release).toArray() as any[]);
async function servicesOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_app_services_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_app_services_on").run(); }
}
const SERVICE_NAME = /^podster-svc-[0-9a-f]{32}$/;

export function appServicesUploadCases() {
  describe("the release job makes and binds a release's managed services (issue 892, slice 2)", () => {
    beforeAll(async () => {
      key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
    });
    beforeEach(async () => {
      await stores("/reset");
      await github("/reset", {});
      await moderation().fetch("https://do/release-reads", { method: "POST", body: JSON.stringify({ release_id: `rel_${"0".repeat(32)}`, reads: 1, owner_key: "room:ws_schema" }) });
      await inModeration((sql) => { sql.exec("DELETE FROM release_reads"); sql.exec("DELETE FROM release_read_owner"); });
    });
    afterEach(async () => { for (const room of made.splice(0)) await alarmQuiet(stub(room)); });

    // Ruling 117, F-2 of the managed services review: whether or not APP_SERVICES is on, since a store made while it is
    // off must still count once it goes on. The ledger is Podster's own object, not a provider.
    it("notes the app's store in the deployment's ledger when its create is sent, whether or not APP_SERVICES is on (slice 3, ruling 117)", async () => {
      await github("/seed", repository(app(true)));
      const off = await uploading();
      const offLedger = await ownLedger(off);
      expect(brief(await upload(off.room))).toEqual([200, "uploading", true, null, null]);
      const noted = (ledger: string) => runInDurableObject(principalNamed(ledger), (_: any, state: any) => {
        const sql = state.storage.sql;
        return sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'store_ledger'").toArray().length
          ? sql.exec("SELECT resource_name, workspace_id FROM store_ledger").toArray() : [];
      });
      const [offRow] = await record(off.room);
      expect(await noted(offLedger)).toEqual([{ resource_name: offRow.store_name, workspace_id: off.room }]);
      await stores("/reset");
      const on = await uploading();
      const onLedger = await ownLedger(on);
      expect(brief(await servicesOn(() => upload(on.room)))).toEqual([200, "uploading", true, null, null]);
      const [row] = await record(on.room);
      expect(await noted(onLedger)).toEqual([{ resource_name: row.store_name, workspace_id: on.room }]);
    });

    it("makes production's database before anything is sent, and binds it after STORE by the ID it recorded (SVC-01, production part)", async () => {
      await github("/seed", repository(codeApp(true)));
      const r = await uploading();
      const ledger = await ownLedger(r);
      const store = "0123abcd-4567-89ef-0123-456789abcdef";
      await madeRecord(r, store);
      await withService(r);
      expect(brief(await servicesOn(() => upload(r.room)))).toEqual([200, "uploading", true, null, null]);
      const [made] = await resources(r);
      // Production's alone: a preview's database is a preview upload's, never this one's.
      expect(made).toMatchObject({ service_id: SVC, environment: "production", state: "made", failure: null });
      expect(made.resource_name).toMatch(SERVICE_NAME);
      expect(made.resource_id).toMatch(UUID);
      expect((await resources(r)).length).toBe(1);
      // Made with the D1-only credential, once, under the name the room drew.
      expect((await creates()).map((call) => [call.token, call.key])).toEqual([["store", made.resource_name]]);
      // The ledger took its place first, for this room.
      const held = await runInDurableObject(principalNamed(ledger), (_: any, state: any) => state.storage.sql.exec("SELECT resource_name, workspace_id FROM service_ledger").toArray());
      expect(held).toEqual([{ resource_name: made.resource_name, workspace_id: r.room }]);
      // The metadata, byte for byte: STORE, then ORDERS by the ID the room recorded, and nothing else.
      const written = (await providerState(r.script)).written!;
      expect(written.metadataText).toBe(codeMetadata(written.metadata.assets.jwt,
        `[{"type":"d1","name":"STORE","id":"${store}"},{"type":"d1","name":"ORDERS","id":"${made.resource_id}"}]`));
      // The release records what it was given, for rule 3(b) and the rollback rule.
      const [recorded] = await servicesRecord(r);
      expect(recorded.services_version).toBe(1);
      expect(JSON.parse(recorded.bindings_json)).toEqual([{ binding: "ORDERS", kind: "d1", service_id: SVC, resource_id: made.resource_id }]);
      // No read names the database: the room's own read answers only where it stands.
      const read = await switchedOn(() => servicesOn(async () => {
        const res = await SELF.fetch(`https://api.internal/v1/workspaces/${r.room}/app-services`, { headers: { "x-podster-assertion": await assertion(OWNER) } });
        return { status: res.status, body: (await res.json()) as any };
      }));
      expect(read.status).toBe(200);
      expect(read.body.services[0]).toMatchObject({ binding: "ORDERS", production: { state: "made", failure: null }, preview: { state: "none", failure: null } });
      expect(JSON.stringify(read.body)).not.toContain(made.resource_id);
      expect(JSON.stringify(read.body)).not.toContain(made.resource_name);
    });

    it("makes a preview's own database from preview rows, empty and apart from production's, and binds only it (SVC-01, preview part)", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      await ownLedger(r);
      await withService(r);
      const production = "fedcba98-7654-3210-fedc-ba9876543210";
      const previewLabel = `${r.label.slice(0, 20)}pv`;
      const script = `${previewLabel}.${REL}`;
      await inRoom(r.room, (sql) => {
        // The release is a preview: under a preview label of its own, and its record says so.
        sql.exec("INSERT INTO app_label (label, kind, created_at) VALUES (?, 'preview', 1)", previewLabel);
        sql.exec("INSERT INTO preview_slot (id, label, current, access_epoch, created_at, updated_at) VALUES (?, ?, 1, 0, 1, 1)", `pvw_${"8f".repeat(16)}`, previewLabel);
        // A preview is a person's who may make one: the room's admin asked for it.
        sql.exec("UPDATE release SET label = ?, script_name = ?, requested_by = (SELECT principal_id FROM member WHERE role = 'admin' LIMIT 1) WHERE id = ?", previewLabel, script, REL);
        sql.exec("INSERT INTO release_environment (release_id, environment) VALUES (?, 'preview')", REL);
        sql.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, resource_id, state, made_at, updated_at) VALUES (?, 'production', ?, ?, 'made', 1, 1)", SVC, `podster-svc-${"d".repeat(32)}`, production);
      });
      const answer = await servicesOn(() => upload(r.room));
      expect(brief(answer)).toEqual([200, "uploading", true, null, null]);
      const preview = (await resources(r)).find((row) => row.environment === "preview");
      expect(preview).toMatchObject({ service_id: SVC, state: "made" });
      expect(preview.resource_id).not.toBe(production);
      expect((await creates()).map((call) => call.key)).toEqual([preview.resource_name]);
      const bindings = (await providerState(script)).written!.metadata.bindings;
      expect(bindings).toEqual([{ type: "d1", name: "ORDERS", id: preview.resource_id }]);
      expect(JSON.stringify(bindings)).not.toContain(production);
    });

    // Ruling 117, F-7: a release's environment (`environment_of`, no row being production) and its label's kind must
    // agree, or no store, service database or script is made for it. The recheck's label rule holds it first, in the
    // upload's first transaction and again just before the write (`release_commit::label_live`): production needs the
    // room's current label, which the room's schema keeps a production label (`app_label`'s CHECK), and a preview needs
    // a live preview label, so a disagreement fails `release_label_retired` before anything is read, made or sent.
    // `store_environment_matches` in the write check stays behind it, unreachable while that rule holds.
    describe("refuses a release whose environment and label disagree (ruling 117, F-7)", () => {
      const nothingDone = async (r: Room, script: string) => {
        expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "release_label_retired" });
        expect(await creates()).toEqual([]);
        expect(await resources(r)).toEqual([]);
        expect(await record(r.room)).toEqual([]);
        const seen = await providerState(script);
        expect(seen.calls.map((call) => call.op)).not.toContain("session");
        expect(seen.written).toBeNull();
        expect(await servicesRecord(r)).toEqual([{ services_version: 1, bindings_json: null }]);
      };

      it("a preview release whose environment row is missing: read as production under a preview label", async () => {
        await github("/seed", repository(codeApp(true)));
        const r = await uploading();
        await ownLedger(r);
        await withService(r);
        const previewLabel = `${r.label.slice(0, 20)}pv`;
        const script = `${previewLabel}.${REL}`;
        await inRoom(r.room, (sql) => {
          sql.exec("INSERT INTO app_label (label, kind, created_at) VALUES (?, 'preview', 1)", previewLabel);
          sql.exec("INSERT INTO preview_slot (id, label, current, access_epoch, created_at, updated_at) VALUES (?, ?, 1, 0, 1, 1)", `pvw_${"8f".repeat(16)}`, previewLabel);
          // No release_environment row: the release reads as production, asked for by the requester with the grant.
          sql.exec("UPDATE release SET label = ?, script_name = ? WHERE id = ?", previewLabel, script, REL);
        });
        const answer = await servicesOn(() => upload(r.room));
        expect([answer.status, answer.body.state, answer.body.uploaded]).toEqual([200, "failed", false]);
        await nothingDone(r, script);
      });

      it("a preview release under the production label", async () => {
        await github("/seed", repository(codeApp(true)));
        const r = await uploading();
        await ownLedger(r);
        await withService(r);
        await inRoom(r.room, (sql) => {
          // A preview is a person's who may make one: the room's admin asked for it.
          sql.exec("UPDATE release SET requested_by = (SELECT principal_id FROM member WHERE role = 'admin' LIMIT 1) WHERE id = ?", REL);
          sql.exec("INSERT INTO release_environment (release_id, environment) VALUES (?, 'preview')", REL);
        });
        const answer = await servicesOn(() => upload(r.room));
        expect([answer.status, answer.body.state, answer.body.uploaded]).toEqual([200, "failed", false]);
        await nothingDone(r, r.script);
      });

      it("the write check alone: a disagreement the before-check hook sets after the files are sent is refused, and no script is written", async () => {
        await github("/seed", repository(codeApp(false)));
        const r = await uploading();
        await ownLedger(r);
        const previewLabel = `${r.label.slice(0, 20)}pv`;
        const script = `${previewLabel}.${REL}`;
        await inRoom(r.room, (sql) => {
          sql.exec("INSERT INTO app_label (label, kind, created_at) VALUES (?, 'preview', 1)", previewLabel);
          sql.exec("INSERT INTO preview_slot (id, label, current, access_epoch, created_at, updated_at) VALUES (?, ?, 1, 0, 1, 1)", `pvw_${"8f".repeat(16)}`, previewLabel);
          sql.exec("UPDATE release SET label = ?, script_name = ?, requested_by = (SELECT principal_id FROM member WHERE role = 'admin' LIMIT 1) WHERE id = ?", previewLabel, script, REL);
          sql.exec("INSERT INTO release_environment (release_id, environment) VALUES (?, 'preview')", REL);
          // The admin also holds the deploy grant, so the recheck holds whether the release reads as preview or production.
          sql.exec("INSERT INTO provider_grant (id, principal_id, provider, provider_repo_id, action, delegated_by, created_at) VALUES ('pgr_adm', (SELECT principal_id FROM member WHERE role = 'admin' LIMIT 1), 'github', ?, 'deploy', ?, 1)", REPO, OWNER.id);
        });
        await beforeCheck(r.room, `DELETE FROM release_environment WHERE release_id = '${REL}'`);
        const answer = await servicesOn(() => upload(r.room));
        expect([answer.status, answer.body.state, answer.body.uploaded]).toEqual([200, "failed", false]);
        expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "release_label_retired" });
        const seen = await providerState(script);
        expect(seen.calls.map((call) => call.op)).not.toContain("script");
        expect(seen.written).toBeNull();
      });
    });

    it("binds a made database again with no create, binds nothing for a disconnected service, and gives a static release none", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      await ownLedger(r);
      await withService(r);
      const id = "fedcba98-7654-3210-fedc-ba9876543210";
      await inRoom(r.room, (sql) => sql.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, resource_id, state, made_at, updated_at) VALUES (?, 'production', ?, ?, 'made', 1, 1)", SVC, `podster-svc-${"d".repeat(32)}`, id));
      expect(brief(await servicesOn(() => upload(r.room)))).toEqual([200, "uploading", true, null, null]);
      expect((await providerState(r.script)).written!.metadata.bindings).toEqual([{ type: "d1", name: "ORDERS", id }]);
      expect(await creates()).toEqual([]);

      await github("/reset", {});
      await github("/seed", repository(codeApp(false)));
      const off = await uploading();
      await ownLedger(off);
      await withService(off, "disconnected");
      expect(brief(await servicesOn(() => upload(off.room)))).toEqual([200, "uploading", true, null, null]);
      expect((await providerState(off.script)).written!.metadata.bindings).toEqual([]);
      expect(await resources(off)).toEqual([]);
      expect(JSON.parse((await servicesRecord(off))[0].bindings_json)).toEqual([]);

      await github("/reset", {});
      await github("/seed", repository(STATIC));
      const flat = await uploading();
      await ownLedger(flat);
      await withService(flat);
      expect(brief(await servicesOn(() => upload(flat.room)))).toEqual([200, "uploading", true, null, null]);
      expect((await providerState(flat.script)).written!.metadataText).not.toContain("bindings");
      expect(await resources(flat)).toEqual([]);
      expect(await creates()).toEqual([]);
    });

    it("fails the release service_quota_exceeded at the owner's ceiling, sending nothing, and tries again under the same name on a later release", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      const ledger = await ownLedger(r);
      await withService(r);
      // 52 databases at 48 cents are the owner's 25 USD a month.
      await fillLedger(ledger, 52);
      const answer = await servicesOn(() => upload(r.room));
      expect([answer.status, answer.body.state, answer.body.uploaded]).toEqual([200, "failed", false]);
      expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "service_quota_exceeded" });
      const [failed] = await resources(r);
      expect(failed).toMatchObject({ state: "failed", failure: "service_quota_exceeded", resource_id: null });
      expect(await creates()).toEqual([]);
      const seen = await providerState(r.script);
      expect(seen.calls.map((call) => call.op)).not.toContain("session");
      expect(seen.written).toBeNull();
      // A place frees, and a later release's upload tries again, under the name drawn first: nothing new is counted.
      await emptyLedger(ledger);
      await another(r);
      await inRoom(r.room, (sql) => sql.exec("INSERT INTO release_services (release_id, services_version) VALUES (?, 1)", NEXT));
      expect(brief(await servicesOn(() => upload(r.room, NEXT)))).toEqual([200, "uploading", true, null, null]);
      const [made] = await resources(r);
      expect(made).toMatchObject({ state: "made", failure: null, resource_name: failed.resource_name });
      expect((await creates()).map((call) => call.key)).toEqual([failed.resource_name]);
      expect((await providerState(`${r.label}.${NEXT}`)).written!.metadata.bindings).toEqual([{ type: "d1", name: "ORDERS", id: made.resource_id }]);
    });

    it("fails the release service_create_failed when D1 says it made nothing, giving the ledger its place back", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      const ledger = await ownLedger(r);
      await withService(r);
      await storeFault("create", "refused");
      const answer = await servicesOn(() => upload(r.room));
      expect([answer.status, answer.body.state]).toEqual([200, "failed"]);
      expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "service_create_failed" });
      expect(await runInDurableObject(principalNamed(ledger), (_: any, state: any) => state.storage.sql.exec("SELECT count(*) AS n FROM service_ledger").one().n)).toBe(0);
      expect((await providerState(r.script)).written).toBeNull();
    });

    it("while APP_SERVICES is off, asks D1 nothing: binds a database already made, and fails services_off for one that needs a create", async () => {
      await github("/seed", repository(codeApp(false)));
      const r = await uploading();
      await ownLedger(r);
      await withService(r);
      const answer = await upload(r.room);
      expect([answer.status, answer.body.state]).toEqual([200, "failed"]);
      expect(await failure(r.room)).toEqual({ state: "failed", failure_code: "services_off" });
      expect(await resources(r)).toEqual([]);
      expect((await storeState()).calls).toEqual([]);

      await github("/reset", {});
      await github("/seed", repository(codeApp(false)));
      const kept = await uploading();
      await withService(kept);
      const id = "fedcba98-7654-3210-fedc-ba9876543210";
      await inRoom(kept.room, (sql) => sql.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, resource_id, state, made_at, updated_at) VALUES (?, 'production', ?, ?, 'made', 1, 1)", SVC, `podster-svc-${"d".repeat(32)}`, id));
      expect(brief(await upload(kept.room))).toEqual([200, "uploading", true, null, null]);
      expect((await providerState(kept.script)).written!.metadata.bindings).toEqual([{ type: "d1", name: "ORDERS", id }]);
      expect((await storeState()).calls).toEqual([]);
    });

    it("fails a release whose services changed after it was asked for, or whose database went missing, read just before the write", async () => {
      for (const [statement, code] of [
        ["UPDATE app_service_state SET version = 2", "release_services_changed"],
        ["UPDATE app_service SET binding = 'SALES'", "release_services_changed"],
        ["DELETE FROM app_service_resource", "service_not_made"],
      ] as const) {
        await github("/reset", {});
        await github("/seed", repository(codeApp(false)));
        const r = await uploading();
        await ownLedger(r);
        await withService(r);
        if (code === "release_services_changed" && statement.includes("binding")) {
          // A rename raises the version in the same transaction; here the row moves alone, so the version is moved too.
          await beforeCheck(r.room, statement, "UPDATE app_service_state SET version = 2");
        } else {
          await beforeCheck(r.room, statement);
        }
        const answer = await servicesOn(() => upload(r.room));
        expect([answer.status, answer.body.state, answer.body.uploaded], statement).toEqual([200, "failed", false]);
        expect(await failure(r.room), statement).toEqual({ state: "failed", failure_code: code });
        const seen = await providerState(r.script);
        expect(seen.calls.map((call) => call.op), statement).not.toContain("script");
      }
    });

    it("logs only IDs and codes on the services' path: never a binding name, a database's name or ID", () => {
      const sources = JSON.parse(BINDINGS.TEST_API_SOURCES) as Record<string, string>;
      const source = sources["workspace/app_services.rs"];
      const logs = source.match(/console_(log|error|warn)!\([\s\S]*?\);/g) ?? [];
      expect(logs.length).toBeGreaterThan(0);
      for (const line of logs) expect(line).not.toMatch(/binding\s*[,)]|resource_name|resource_id|made_id|\bname\b\s*[,)]/);
    });
  });
}
