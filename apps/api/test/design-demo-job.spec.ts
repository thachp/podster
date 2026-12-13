import { env, runInDurableObject, SELF } from "cloudflare:test";
import { createHash } from "node:crypto";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms, nextAlarm } from "./alarm";
import { fakeIds } from "./fake-ids";

// The Demo job, slice G4b-2 (issue 979, docs/spec/DESIGN-DEMO.md): against the stand-ins only (fake-github-release.ts for
// the release App's reads, fake-content.ts's Demo namespace for uploads and serve entries), never Cloudflare or GitHub.
// A draft's compare must change only mockup/, a default-branch revision must be on the branch, only the mockup directory
// is read, static only; a served revision's own host gets a `demo:` entry; making one current re-uploads it under the
// main label and switches only on a matching build; retiring takes the revision's host down, and the main host's when
// it was current; a draft past its 30 days is retired; archiving a room takes the Demo down. With DESIGN_DEMOS off the
// job does nothing. An upload's and a switch's tries are counted before their pass (the security review of PR 1066). A
// rewrite checks the operator hold before each write (issue 979 review).
// Nothing here has run against staging.

const BINDINGS = env as any;
const FAKE = JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { domain: string; demoNamespace: string };
let key: any;
type Who = { id: string; org: string; adminOrgs?: string[] };

async function assertion(who: Who) {
  // One clock reading signs the token's issue and expiry.
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}
let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  // Public rooms switched on for this test build's request, as moderation.spec.ts does, for the room suspension.
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who), "x-test-public-rooms": "on" };
  if (method !== "GET") headers["idempotency-key"] = `dj-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());

// --- GitHub's stand-in, this file's own repository -------------------------------------------------------------------
const IDS = fakeIds("design-demo-job");
const REPO = IDS.id(0);
const HEAD = "a1".repeat(20);
const COMMIT = "c3".repeat(20);
const MOCKUP = "d4".repeat(20);
const github = (path: string, body?: unknown) => fetch(`https://github-release-fake.example.com${path}?repo=${REPO}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
const bytes = (text: string) => new TextEncoder().encode(text);
const blobSha = (content: Uint8Array) => createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
const MOCKUP_FILES = { "index.html": "<p>checkout</p>\n", "css/app.css": "p { color: red }\n" };
type Compare = { status: string; ahead_by: number; files: { filename: string; previous_filename?: string }[] };
/** The repository at COMMIT: a top tree with `mockup` (and `src`), `mockup`'s own tree, and the compare from HEAD. */
async function seed(files: Record<string, string> = MOCKUP_FILES, compare: Compare = { status: "ahead", ahead_by: 1, files: [{ filename: "mockup/index.html" }] }) {
  const blobs: Record<string, string> = {};
  const tree: { path: string; mode: string; type: string; sha: string; size?: number }[] = [];
  const folders = new Set<string>();
  for (const [path, text] of Object.entries(files)) {
    const content = bytes(text);
    const id = blobSha(content);
    blobs[id] = Buffer.from(content).toString("base64");
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i += 1) folders.add(parts.slice(0, i).join("/"));
    tree.push({ path, mode: "100644", type: "blob", sha: id, size: content.length });
  }
  let n = 0;
  for (const folder of folders) tree.push({ path: folder, mode: "040000", type: "tree", sha: (0xe000 + ++n).toString(16).padStart(40, "0") });
  const top = [{ path: "src", mode: "040000", type: "tree", sha: "b5".repeat(20) }, { path: "mockup", mode: "040000", type: "tree", sha: MOCKUP }];
  await github("/reset");
  await github("/seed", { repo: REPO, trees: { [COMMIT]: { tree: top }, [MOCKUP]: { tree } }, blobs, compares: { [`${HEAD}...${COMMIT}`]: compare } });
  await github("/branch", { heads: { main: HEAD } });
}
const githubReads = async () => ((await (await github("/state")).json()) as { calls: { path: string }[] }).calls.map((call) => call.path.replace(String(REPO), "<repo>"));

// --- the content stand-in --------------------------------------------------------------------------------------------
type Upload = { namespaces: string[]; written: { files: Record<string, unknown> } | null; calls: { op: string }[] };
const uploadOf = async (script: string) => (await (await fetch(`https://content-fake.example.com/upload-state?script=${script}`)).json()) as Upload;
const entries = async () => ((await (await fetch("https://content-fake.example.com/state")).json()) as { entries: Record<string, string> }).entries;

/** DESIGN_DEMOS on for the test Worker while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_design_demos_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_design_demos_on").run(); }
}

/** The job's clock in every room here, which the release commands' clock reads (`test_release_clock`). */
const T = 1_800_000_000_000;
const made: string[] = [];
let rooms = 0;
type Room = { room: string; owner: Who; admin: Who };
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_dj_${n}`;
  const owner: Who = { id: `per_dj_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Demo job" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_dj_adm_${n}`, org };
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'admin', ?, 1)", admin.id, org, owner.id);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_dj', 'rr_dj', 'github', ?, 4242, 'podsterdev/demo', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO, owner.id);
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES ('tsk_dj_design', 'Mock up checkout', 'x', ?, ?, 'accepted', 1, 1, 1)", owner.id, owner.id);
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
  });
  return { room: id, owner, admin };
}
/** The room's Demo gate ID, as `podster_core::demo::demo_gate_id` derives it: every Demo entry it writes names it. */
const gate = (r: Room) => `pvw_${createHash("sha256").update(`podster-demo-gate/v1:${r.room}`).digest("hex").slice(0, 32)}`;
const path = (r: Room, rest: string) => `/v1/workspaces/${r.room}${rest}`;
const policyVersion = async (r: Room) => (await api(r.owner, "GET", path(r, ""))).body.policy_version as number;
const design = async (r: Room) => api(r.owner, "PUT", path(r, "/design/settings"), { policy_version: await policyVersion(r), enabled: true });
const publishDraft = async (r: Room) => (await api(r.owner, "POST", path(r, "/demo/revisions"), { task_id: "tsk_dj_design", commit_sha: COMMIT })).body.revision_id as string;
const rev = (r: Room, id: string) => all(r.room, "SELECT state, failure_code, build_id, mockup_tree_sha, label, expires_at FROM demo_revision WHERE id = ?", id).then((x: any) => x[0]);
const jobs = (r: Room) => all(r.room, "SELECT revision_id, kind, attempts FROM demo_job ORDER BY kind");
const events = (r: Room, type: string) => all(r.room, "SELECT subject_id, reason FROM event WHERE type = ? ORDER BY seq", type);

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("the Demo job (issue 979, slice G4b-2)", () => {
  it("does nothing while DESIGN_DEMOS is off: the job waits and nothing is asked of GitHub or the provider", async () => {
    const r = await room();
    await seed();
    const id = await switchedOn(async () => { await design(r); return publishDraft(r); });
    await alarmPass(stub(r.room));
    expect((await rev(r, id)).state).toBe("requested");
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "upload", attempts: 0 }]);
    expect(await githubReads()).toEqual([]);
  });

  it("serves a draft: the compare, mockup/ alone, the upload to the Demo namespace, and its own host's demo: entry", () => switchedOn(async () => {
    const r = await room();
    await seed();
    await design(r);
    const id = await publishDraft(r);
    await alarmPass(stub(r.room));
    const served = await rev(r, id);
    expect(served).toMatchObject({ state: "served", failure_code: null, mockup_tree_sha: MOCKUP });
    expect(served.build_id).toMatch(/^bld_[0-9a-f]{32}$/);
    expect(served.expires_at).toBe(T + 30 * 86_400_000);
    expect(await jobs(r)).toEqual([]);
    // Only the branch's head, the compare, mockup's two trees and its files were read: never src/.
    const reads = await githubReads();
    expect(reads.some((p) => p.includes("/compare/"))).toBe(true);
    expect(reads.some((p) => p.includes("b5".repeat(20)))).toBe(false);
    const script = `${served.label}.${id}`;
    const upload = await uploadOf(script);
    expect(upload.namespaces).toEqual(["demo", "demo"]);
    expect(Object.keys(upload.written!.files).sort()).toEqual(["/.well-known/podster-release.json", "/css/app.css", "/index.html"]);
    expect((await entries())[`${served.label}.${FAKE.domain}`]).toBe(`demo:room:${gate(r)}:0:${script}`);
    expect(await all(r.room, "SELECT subject_id FROM event WHERE type = 'demo.revision_served'")).toEqual([{ subject_id: id }]);
    expect(await BINDINGS.DB.prepare("SELECT k.kind FROM app_label_index i JOIN app_label_kind k ON k.label = i.label WHERE i.label = ? AND i.workspace_id = ?").bind(served.label, r.room).first()).toEqual({ kind: "demo" });
    // Events carry IDs and codes only.
    expect(JSON.stringify(await all(r.room, "SELECT * FROM event"))).not.toMatch(new RegExp(`${served.label}|apps-test|mockup/|checkout`));
  }));

  it("records served only once the revision's own host serves its marker, with a marker token for its gate, and doesn't upload again (G5)", () => switchedOn(async () => {
    const r = await room();
    await seed();
    await design(r);
    const id = await publishDraft(r);
    const { label } = await rev(r, id);
    const host = `${label}.${FAKE.domain}`;
    const marker = (body: unknown) => fetch(`https://content-fake.example.com/marker-serve?host=${host}`, { method: "POST", body: JSON.stringify(body) });
    // The host answers with someone else's marker: uploaded and written, but not served, and tried again.
    await marker({ body: '{"demo_revision":"drv_00000000000000000000000000000000","commit":"x"}' });
    await alarmPass(stub(r.room));
    const waiting = await rev(r, id);
    expect(waiting).toMatchObject({ state: "uploading", mockup_tree_sha: MOCKUP });
    expect(waiting.build_id).toMatch(/^bld_[0-9a-f]{32}$/);
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "upload", attempts: 1 }]);
    expect(await all(r.room, "SELECT 1 FROM event WHERE type = 'demo.revision_served'")).toEqual([]);
    const tokens = (await (await fetch(`https://content-fake.example.com/marker-tokens?host=${host}`)).json()) as { markerTokens: string[]; refusedNoToken: number; credentialed: number };
    expect(tokens).toMatchObject({ refusedNoToken: 0, credentialed: 0 });
    expect(tokens.markerTokens).toHaveLength(1);
    // The token is a marker token for this host, the room's gate and the Demo's epoch: the preview gate's form unchanged.
    const claims = JSON.parse(Buffer.from(tokens.markerTokens[0].split(".")[0], "base64url").toString("utf8"));
    expect(claims).toMatchObject({ typ: "marker", aud: host, pvw: gate(r), ep: 0 });
    // Now the host serves this revision's marker: the next try records it served without reading GitHub or uploading again.
    await marker({});
    const readsBefore = (await githubReads()).length;
    const uploadsBefore = (await uploadOf(`${label}.${id}`)).calls.length;
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_job SET next_at = 0"));
    await alarmPass(stub(r.room));
    expect((await rev(r, id)).state).toBe("served");
    expect(await jobs(r)).toEqual([]);
    expect((await githubReads()).length).toBe(readsBefore);
    expect((await uploadOf(`${label}.${id}`)).calls.length).toBe(uploadsBefore);
    expect(await all(r.room, "SELECT subject_id FROM event WHERE type = 'demo.revision_served'")).toEqual([{ subject_id: id }]);
  }));

  it("fails a draft that changes files outside mockup/, holds code, or that GitHub couldn't compare whole; nothing is uploaded", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    const cases: [Record<string, string>, Compare, string][] = [
      [MOCKUP_FILES, { status: "ahead", ahead_by: 2, files: [{ filename: "mockup/index.html" }, { filename: "src/app.ts" }] }, "demo_path_outside"],
      [MOCKUP_FILES, { status: "ahead", ahead_by: 1, files: [{ filename: "mockup/a.html", previous_filename: "src/a.html" }] }, "demo_path_outside"],
      [MOCKUP_FILES, { status: "ahead", ahead_by: 3, files: [] }, "demo_compare_too_large"],
      [{ "index.html": "<p>x</p>\n", "podster-app.json": "{}" }, { status: "ahead", ahead_by: 1, files: [{ filename: "mockup/index.html" }] }, "demo_code_refused"],
      [{ "_worker.js": "export default {}\n" }, { status: "ahead", ahead_by: 1, files: [{ filename: "mockup/_worker.js" }] }, "release_refused_name"],
    ];
    for (const [files, compare, code] of cases) {
      await seed(files, compare);
      const id = await publishDraft(r);
      await alarmPass(stub(r.room));
      const failed = await rev(r, id);
      expect([failed.state, failed.failure_code], code).toEqual(["failed", code]);
      expect((await uploadOf(`${failed.label}.${id}`)).calls, code).toEqual([]);
      expect((await events(r, "demo.revision_failed")).at(-1)).toEqual({ subject_id: id, reason: code });
      // A failure once the upload started is owed its retire, whatever the reason (the re-review of PR 1041): it finds
      // nothing to take down here, and is done.
      expect(await jobs(r), code).toEqual([{ revision_id: id, kind: "retire", attempts: 0 }]);
      await alarmPass(stub(r.room));
      expect(await jobs(r), code).toEqual([]);
    }
  }));

  it("fails a default-branch revision whose commit isn't on the default branch", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed(MOCKUP_FILES, { status: "ahead", ahead_by: 1, files: [] });
    const id = (await api(r.owner, "POST", path(r, "/demo/revisions"), { default_branch_commit: COMMIT })).body.revision_id;
    await alarmPass(stub(r.room));
    expect((await rev(r, id)).failure_code).toBe("demo_not_on_default_branch");
    // Its retire, owed once its upload had started, runs first.
    await alarmPass(stub(r.room));
    await seed(MOCKUP_FILES, { status: "behind", ahead_by: 0, files: [] });
    const ok = (await api(r.owner, "POST", path(r, "/demo/revisions"), { default_branch_commit: COMMIT })).body.revision_id;
    await alarmPass(stub(r.room));
    expect((await rev(r, ok)).state).toBe("served");
  }));

  it("makes a revision current by uploading it under the main label, only on a matching build, then retires it and the main host", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed();
    const id = await publishDraft(r);
    await alarmPass(stub(r.room));
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_revision SET state = 'approved', approved_at = 1, expires_at = NULL WHERE id = ?", id));
    // A build that doesn't match: the switch doesn't happen, and the owner and admins are told.
    const built = (await rev(r, id)).build_id;
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_revision SET build_id = ? WHERE id = ?", `bld_${"0".repeat(32)}`, id));
    expect((await api(r.owner, "POST", path(r, `/demo/revisions/${id}/current`))).body.state).toBe("switching");
    await alarmPass(stub(r.room));
    expect(await all(r.room, "SELECT current_revision_id FROM demo_config")).toEqual([{ current_revision_id: null }]);
    expect(await events(r, "demo.current_failed")).toEqual([{ subject_id: id, reason: "build_mismatch" }]);
    // The build it really has: switched.
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_revision SET build_id = ? WHERE id = ?", built, id));
    await api(r.owner, "POST", path(r, `/demo/revisions/${id}/current`));
    await alarmPass(stub(r.room));
    const [config] = await all(r.room, "SELECT current_revision_id, main_label FROM demo_config");
    expect(config.current_revision_id).toBe(id);
    const mainScript = `${config.main_label}.${id}`;
    expect((await entries())[`${config.main_label}.${FAKE.domain}`]).toBe(`demo:room:${gate(r)}:0:${mainScript}`);
    expect((await uploadOf(mainScript)).namespaces).toContain("demo");
    expect((await events(r, "demo.current_changed")).map((e: any) => e.subject_id)).toEqual([id]);
    // Retiring the current revision takes its own host and the main host down, with both scripts.
    const { label } = await rev(r, id);
    expect((await api(r.owner, "POST", path(r, `/demo/revisions/${id}/retire`))).body.state).toBe("retired");
    await alarmPass(stub(r.room));
    const now = await entries();
    expect(now[`${label}.${FAKE.domain}`]).toBeUndefined();
    expect(now[`${config.main_label}.${FAKE.domain}`]).toBeUndefined();
    expect((await uploadOf(`${label}.${id}`)).written).toBeNull();
    expect((await uploadOf(mainScript)).written).toBeNull();
    expect(await jobs(r)).toEqual([]);
  }));

  it("retires a draft past its 30 days and takes its host down", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed();
    const id = await publishDraft(r);
    await alarmPass(stub(r.room));
    const { label } = await rev(r, id);
    expect((await entries())[`${label}.${FAKE.domain}`]).toBeDefined();
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_revision SET expires_at = 1 WHERE id = ?", id));
    await alarmPass(stub(r.room));
    expect((await rev(r, id)).state).toBe("retired");
    expect(await all(r.room, "SELECT retired_by FROM demo_revision WHERE id = ?", id)).toEqual([{ retired_by: null }]);
    expect((await entries())[`${label}.${FAKE.domain}`]).toBeUndefined();
    expect(await jobs(r)).toEqual([]);
  }));

  it("takes the Demo down when the room is archived, and nothing waits to upload", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed();
    const id = await publishDraft(r);
    await alarmPass(stub(r.room));
    const { label } = await rev(r, id);
    const waiting = await publishDraft(r);
    const archived = await api(r.owner, "POST", path(r, "/archive"), { policy_version: await policyVersion(r) });
    expect(archived.status).toBe(200);
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "retire", attempts: 0 }]);
    expect((await rev(r, waiting)).failure_code).toBe("room_archived");
    await alarmPass(stub(r.room));
    expect((await entries())[`${label}.${FAKE.domain}`]).toBeUndefined();
    expect(await jobs(r)).toEqual([]);
  }));

  it("cleans up what an upload under way wrote when the room is archived meanwhile, and never serves it (H1)", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed();
    const id = await publishDraft(r);
    const { label } = await rev(r, id);
    const script = `${label}.${id}`;
    const at = (p: string, n?: number) => `https://content-fake.example.com/${p}?script=${script}${n === undefined ? "" : `&id=${n}`}`;
    const { id: gate } = (await (await fetch(at("upload-gate"), { method: "POST", body: JSON.stringify({ op: "script" }) })).json()) as { id: number };
    // The script's write is held while the room is archived; then it lands.
    const pass = alarmPass(stub(r.room));
    await (await fetch(at("upload-arrived", gate))).json();
    expect((await api(r.owner, "POST", path(r, "/archive"), { policy_version: await policyVersion(r) })).status).toBe(200);
    await (await fetch(at("upload-release", gate))).json();
    await pass;
    expect((await rev(r, id))).toMatchObject({ state: "failed", failure_code: "room_archived" });
    expect(await all(r.room, "SELECT count(*) AS n FROM event WHERE type = 'demo.revision_served'")).toEqual([{ n: 0 }]);
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "retire", attempts: 0 }]);
    // The next pass takes down the entry and the script it wrote.
    await alarmPass(stub(r.room));
    expect((await entries())[`${label}.${FAKE.domain}`]).toBeUndefined();
    expect((await uploadOf(script)).written).toBeNull();
    expect(await jobs(r)).toEqual([]);
  }));

  it("rewrites live entries when access changes and when the epoch rises (H2)", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed(MOCKUP_FILES, { status: "behind", ahead_by: 0, files: [] });
    const id = (await api(r.owner, "POST", path(r, "/demo/revisions"), { default_branch_commit: COMMIT })).body.revision_id;
    await alarmPass(stub(r.room));
    const { label } = await rev(r, id);
    const host = `${label}.${FAKE.domain}`;
    const script = `${label}.${id}`;
    expect((await entries())[host]).toBe(`demo:room:${gate(r)}:0:${script}`);
    const access = async (to: string) => api(r.owner, "PUT", path(r, "/demo/access"), { version: (await api(r.owner, "GET", path(r, "/demo"))).body.version, access: to });
    await inRoom(r.room, (sql) => sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `pub_${crypto.randomUUID().replace(/-/g, "")}`));
    expect((await access("public")).status).toBe(200);
    expect(await all(r.room, "SELECT count(*) AS n FROM demo_rewrite")).toEqual([{ n: 1 }]);
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBe(`demo:open:${gate(r)}:0:${script}`);
    expect(await all(r.room, "SELECT count(*) AS n FROM demo_rewrite")).toEqual([{ n: 0 }]);
    // Public → Room only: gated again, at a new epoch.
    expect((await access("room")).status).toBe(200);
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBe(`demo:room:${gate(r)}:1:${script}`);
    // A person removed raises the epoch, as the preview's: the entry is rewritten under it.
    expect((await api(r.owner, "DELETE", path(r, `/members/${r.admin.id}`), { policy_version: await policyVersion(r) })).status).toBe(200);
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBe(`demo:room:${gate(r)}:2:${script}`);
  }));

  it("takes down and rewrites with DESIGN_DEMOS off, while the Demo provider is configured (H3)", async () => {
    const r = await room();
    await seed();
    const [id, label] = await switchedOn(async () => {
      await design(r);
      const made = await publishDraft(r);
      await alarmPass(stub(r.room));
      return [made, (await rev(r, made)).label];
    });
    const host = `${label}.${FAKE.domain}`;
    expect((await entries())[host]).toBe(`demo:room:${gate(r)}:0:${label}.${id}`);
    // Off now. A rewrite owed still runs.
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO demo_config (singleton, version, set_by, set_at, access_epoch) VALUES (1, 1, 'system', 1, 5) ON CONFLICT (singleton) DO UPDATE SET access_epoch = 5");
      sql.exec("INSERT INTO demo_rewrite (singleton, owed_at) VALUES (1, 1)");
    });
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBe(`demo:room:${gate(r)}:5:${label}.${id}`);
    // And a retire.
    await inRoom(r.room, (sql) => {
      sql.exec("UPDATE demo_revision SET state = 'retired', retired_at = 1 WHERE id = ?", id);
      sql.exec("INSERT INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'retire', 'system', 1)", id);
    });
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBeUndefined();
    expect(await jobs(r)).toEqual([]);
  });

  it("takes the Demo down when an operator suspends the room's public surface or its app (M1)", () => switchedOn(async () => {
    const OPERATOR: Who = { id: "per_operator_one", org: "org_podster" };
    for (const how of ["room", "app"] as const) {
      const r = await room();
      await design(r);
      await seed();
      const id = await publishDraft(r);
      await alarmPass(stub(r.room));
      const { label } = await rev(r, id);
      expect((await entries())[`${label}.${FAKE.domain}`]).toBeDefined();
      if (how === "room") {
        const handle = `pub_${crypto.randomUUID().replace(/-/g, "")}`;
        await inRoom(r.room, (sql) => sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", handle));
        await BINDINGS.DB.prepare("INSERT INTO public_workroom_index (workspace_id, public_handle, published_at, resolvable, listed, updated_seq) VALUES (?, ?, 1, 1, 1, 1)").bind(r.room, handle).run();
        const suspended = await api(OPERATOR, "POST", `/v1/moderation/rooms/${handle}/suspend`, { reason: "abuse" });
        expect([suspended.status, suspended.code]).toEqual([200, undefined]);
      } else {
        const app = `${IDS.tag}${rooms}x${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
        await inRoom(r.room, (sql) => sql.exec("INSERT INTO app_label (label, current, created_at) VALUES (?, 1, 1)", app));
        await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, ?, 1)").bind(app, r.room).run();
        await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_releases_on (x INTEGER)").run();
        try {
          expect((await api(OPERATOR, "POST", `/v1/moderation/apps/${app}/suspend`, { reason: "abuse" })).status).toBe(200);
        } finally { await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_releases_on").run(); }
      }
      expect((await rev(r, id)).state, how).toBe("retired");
      expect(await jobs(r), how).toEqual([{ revision_id: id, kind: "retire", attempts: 0 }]);
      await alarmPass(stub(r.room));
      expect((await entries())[`${label}.${FAKE.domain}`], how).toBeUndefined();
      // **The suspension sticks** (the security review of PR 1041, HIGH): publishing, making current and changing access
      // are refused while it holds, by its own code.
      const code = how === "room" ? "public_surface_suspended" : "app_suspended";
      const again = await api(r.owner, "POST", path(r, "/demo/revisions"), { default_branch_commit: COMMIT });
      expect([again.status, again.code], how).toEqual([409, code]);
      const current = await api(r.owner, "POST", path(r, `/demo/revisions/${id}/current`));
      expect([current.status, current.code], how).toEqual([409, code]);
      const access = await api(r.owner, "PUT", path(r, "/demo/access"), { version: (await api(r.owner, "GET", path(r, "/demo"))).body.version, access: "public" });
      expect([access.status, access.code], how).toEqual([409, code]);
      // And the job serves nothing while it holds: a revision and a switch queued under it, as if they had raced it,
      // upload nothing, write no entry and fail.
      const before = (await (await fetch("https://content-fake.example.com/state")).json() as { calls: unknown[] }).calls?.length ?? 0;
      const raced = "drv_" + "7a".repeat(16);
      const servedRev = "drv_" + "7b".repeat(16);
      await inRoom(r.room, (sql) => {
        sql.exec("INSERT INTO demo_revision (id, commit_sha, label, source, state, requested_by, requested_at) VALUES (?, ?, ?, 'default_branch', 'requested', ?, 1)", raced, COMMIT, `${IDS.tag}race${rooms}`, r.owner.id);
        sql.exec("INSERT INTO demo_revision (id, commit_sha, mockup_tree_sha, build_id, label, source, state, requested_by, requested_at, served_at) VALUES (?, ?, ?, ?, ?, 'default_branch', 'served', ?, 1, 1)", servedRev, COMMIT, MOCKUP, `bld_${"e5".repeat(16)}`, `${IDS.tag}srv${rooms}`, r.owner.id);
        sql.exec("INSERT INTO demo_job (revision_id, kind, requested_by, requested_at) VALUES (?, 'upload', ?, 1), (?, 'current', ?, 1)", raced, r.owner.id, servedRev, r.owner.id);
      });
      for (let n = 0; n < 3; n += 1) await alarmPass(stub(r.room));
      expect((await rev(r, raced)).state, how).toBe("failed");
      expect((await all(r.room, "SELECT current_revision_id FROM demo_config"))[0]?.current_revision_id ?? null, how).not.toBe(servedRev);
      expect(Object.values(await entries()).filter((value) => value.includes(raced) || value.includes(servedRev)), how).toEqual([]);
      expect(await uploadOf(`${IDS.tag}race${rooms}.${raced}`).then((u) => u.written), how).toBeNull();
      void before;
    }
  }));

  it("gives an operator a lever on a private room's Demo: suspend one Demo label, it's taken down and held; lift, and the owner republishes", async () => {
    const OPERATOR: Who = { id: "per_operator_one", org: "org_podster" };
    const r = await room();
    await seed();
    const [id, label] = await switchedOn(async () => {
      await design(r);
      const made = await publishDraft(r);
      await alarmPass(stub(r.room));
      return [made, (await rev(r, made)).label as string];
    });
    const host = `${label}.${FAKE.domain}`;
    expect((await entries())[host]).toBeDefined();
    // Release is off (unset), as in every deployment: with DESIGN_DEMOS off too the lever isn't there at all.
    expect((await api(OPERATOR, "POST", `/v1/moderation/apps/${label}/suspend`, { reason: "abuse" })).status).toBe(404);
    await switchedOn(async () => {
      // A person reports the Demo host by its address.
      const report = await api(r.admin, "POST", "/v1/app-reports", { address: `https://${host}/`, reason: "abuse" });
      expect(report.status, JSON.stringify(report.body)).toBe(200);
      // The operator suspends its label: the whole Demo is taken down and held, in a private room with no app.
      const suspended = await api(OPERATOR, "POST", `/v1/moderation/apps/${label}/suspend`, { reason: "abuse" });
      expect([suspended.status, suspended.body.suspended, suspended.body.reason]).toEqual([200, true, "abuse"]);
      expect((await rev(r, id)).state).toBe("retired");
      await alarmPass(stub(r.room));
      expect((await entries())[host]).toBeUndefined();
      const refused = await api(r.owner, "POST", path(r, "/demo/revisions"), { task_id: "tsk_dj_design", commit_sha: COMMIT });
      expect([refused.status, refused.code]).toEqual([409, "app_suspended"]);
      // Asking again changes nothing.
      expect((await api(OPERATOR, "POST", `/v1/moderation/apps/${label}/suspend`, { reason: "abuse" })).body.suspended).toBe(true);
      // Lifted by its host: nothing is served again by itself.
      const lifted = await api(OPERATOR, "POST", `/v1/moderation/app-hosts/${host}/lift`, { reason: "other" });
      expect([lifted.status, lifted.body.suspended, lifted.body.host]).toEqual([200, false, host]);
      expect((await rev(r, id)).state).toBe("retired");
      expect((await entries())[host]).toBeUndefined();
      // The owner publishes again, and it is served on a new label.
      const again = await publishDraft(r);
      expect(again).toMatch(/^drv_/);
      for (let n = 0; n < 3; n += 1) await alarmPass(stub(r.room));
      const served = await rev(r, again);
      expect(served.state).toBe("served");
      expect((await entries())[`${served.label}.${FAKE.domain}`]).toBeDefined();
      // A label no room has is still not found, and an agent or a non-operator gets nothing.
      expect((await api(OPERATOR, "POST", "/v1/moderation/apps/nolabelhere/suspend", { reason: "abuse" })).status).toBe(404);
      expect((await api(r.owner, "POST", `/v1/moderation/apps/${label}/suspend`, { reason: "abuse" })).code).toBe("not_allowed");
    });
    // Audited and told as Podster's, IDs only.
    expect((await events(r, "app.suspended")).length).toBe(1);
    expect((await events(r, "app.suspension_lifted")).length).toBe(1);
  });

  it("arms the Demo's takedown on a Demo-only suspension while DESIGN_DEMOS is off and the provider is set", async () => {
    const OPERATOR: Who = { id: "per_operator_one", org: "org_podster" };
    const r = await room();
    await seed();
    const [id, label] = await switchedOn(async () => {
      await design(r);
      const made = await publishDraft(r);
      await alarmPass(stub(r.room));
      return [made, (await rev(r, made)).label as string];
    });
    const host = `${label}.${FAKE.domain}`;
    expect((await entries())[host]).toBeDefined();
    // DESIGN_DEMOS off; the route is there because release is on, as it may be in a deployment.
    await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_releases_on (x INTEGER)").run();
    try {
      const suspended = await api(OPERATOR, "POST", `/v1/moderation/apps/${label}/suspend`, { reason: "abuse" });
      expect([suspended.status, suspended.body.suspended]).toEqual([200, true]);
    } finally { await BINDINGS.DB.prepare("DROP TABLE IF EXISTS test_releases_on").run(); }
    expect((await rev(r, id)).state).toBe("retired");
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "retire", attempts: 0 }]);
    // The room's alarm is armed for it, and the retire runs with only the Demo provider.
    expect(await nextAlarm(stub(r.room))).not.toBeNull();
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBeUndefined();
    expect(await jobs(r)).toEqual([]);
  });

  it("takes down what an upload wrote when its marker never comes back: no entry and no script (MEDIUM)", () => switchedOn(async () => {
    const r = await room();
    await seed();
    await design(r);
    const id = await publishDraft(r);
    const { label } = await rev(r, id);
    const host = `${label}.${FAKE.domain}`;
    // The host never serves this revision's marker.
    await fetch(`https://content-fake.example.com/marker-serve?host=${host}`, { method: "POST", body: JSON.stringify({ status: 404 }) });
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBeDefined();
    // Its last try: then it fails, and what it wrote is owed its retire.
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_job SET attempts = 11, next_at = 0"));
    await alarmPass(stub(r.room));
    expect(await rev(r, id)).toMatchObject({ state: "failed", failure_code: "demo_upload_unavailable" });
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "retire", attempts: 0 }]);
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBeUndefined();
    expect(((await (await fetch("https://content-fake.example.com/state")).json()) as { demoScripts: string[] }).demoScripts).not.toContain(`${label}.${id}`);
    expect(await jobs(r)).toEqual([]);
    await fetch(`https://content-fake.example.com/marker-serve?host=${host}`, { method: "POST", body: JSON.stringify({}) });
  }));

  it("counts an upload's try before its pass, so a pass that dies holding mockup/ uses one up; out of tries it fails and the room isn't woken for it (PR 1066 review)", () => switchedOn(async () => {
    const r = await room();
    await seed();
    await design(r);
    const id = await publishDraft(r);
    const { label } = await rev(r, id);
    // Every pass dies once it holds mockup/, as one the runtime killed out of memory would.
    await inRoom(r.room, (sql) => sql.exec("CREATE TABLE test_demo_pass_dies (x INTEGER)"));
    await alarmPass(stub(r.room));
    // Its try was counted all the same, with the time of its next, and nothing was uploaded or served.
    expect(await rev(r, id)).toMatchObject({ state: "uploading", failure_code: null });
    expect(await all(r.room, "SELECT attempts, next_at FROM demo_job")).toEqual([{ attempts: 1, next_at: T + 60_000 }]);
    expect((await uploadOf(`${label}.${id}`)).written).toBeNull();
    expect((await entries())[`${label}.${FAKE.domain}`]).toBeUndefined();
    // Its last try dies too, and is counted.
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_job SET attempts = 11, next_at = 0"));
    await alarmPass(stub(r.room));
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "upload", attempts: 12 }]);
    expect(await events(r, "demo.revision_failed")).toEqual([]);
    // Out of tries: no pass runs, so nothing is read; the revision fails by the usual event, and its retire is owed.
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_job SET next_at = 0"));
    const reads = (await githubReads()).length;
    await alarmPass(stub(r.room));
    expect((await githubReads()).length).toBe(reads);
    expect(await rev(r, id)).toMatchObject({ state: "failed", failure_code: "demo_upload_unavailable" });
    expect(await events(r, "demo.revision_failed")).toEqual([{ subject_id: id, reason: "demo_upload_unavailable" }]);
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "retire", attempts: 0 }]);
    await alarmPass(stub(r.room));
    expect(await jobs(r)).toEqual([]);
    // Nothing of the Demo's wakes the room now: with the failure event's deliveries out of the way, no alarm is left.
    await inRoom(r.room, (sql) => sql.exec("DELETE FROM outbox"));
    await alarmPass(stub(r.room));
    expect(await jobs(r)).toEqual([]);
    expect(await nextAlarm(stub(r.room))).toBeNull();
  }));

  it("counts a switch's try before its pass too: out of tries it fails demo_upload_unavailable and the earlier current revision keeps serving (PR 1066 review)", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed();
    const id = await publishDraft(r);
    await alarmPass(stub(r.room));
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_revision SET state = 'approved', approved_at = 1, expires_at = NULL WHERE id = ?", id));
    expect((await api(r.owner, "POST", path(r, `/demo/revisions/${id}/current`))).body.state).toBe("switching");
    await inRoom(r.room, (sql) => sql.exec("CREATE TABLE test_demo_pass_dies (x INTEGER)"));
    await alarmPass(stub(r.room));
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "current", attempts: 1 }]);
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_job SET attempts = 11, next_at = 0"));
    await alarmPass(stub(r.room));
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "current", attempts: 12 }]);
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_job SET next_at = 0"));
    const reads = (await githubReads()).length;
    await alarmPass(stub(r.room));
    expect((await githubReads()).length).toBe(reads);
    expect(await jobs(r)).toEqual([]);
    expect(await events(r, "demo.current_failed")).toEqual([{ subject_id: id, reason: "demo_upload_unavailable" }]);
    expect(await all(r.room, "SELECT current_revision_id FROM demo_config")).toEqual([{ current_revision_id: null }]);
    expect((await rev(r, id)).state).toBe("approved");
  }));

  it("keeps the earlier current revision serving when a switch to another gives up after its tries (PR 1066 review)", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed();
    const first = await publishDraft(r);
    await alarmPass(stub(r.room));
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_revision SET state = 'approved', approved_at = 1, expires_at = NULL WHERE id = ?", first));
    await api(r.owner, "POST", path(r, `/demo/revisions/${first}/current`));
    await alarmPass(stub(r.room));
    const [config] = await all(r.room, "SELECT current_revision_id, main_label FROM demo_config");
    expect(config.current_revision_id).toBe(first);
    const mainHost = `${config.main_label}.${FAKE.domain}`;
    const firstScript = `${config.main_label}.${first}`;
    expect((await entries())[mainHost]).toBe(`demo:room:${gate(r)}:0:${firstScript}`);
    // A second revision, from the default branch, and a switch to it whose every pass dies.
    const second = "drv_" + "8c".repeat(16);
    const built = (await rev(r, first)).build_id;
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO demo_revision (id, commit_sha, mockup_tree_sha, build_id, label, source, state, requested_by, requested_at, served_at) VALUES (?, ?, ?, ?, ?, 'default_branch', 'served', ?, 1, 1)",
      second, COMMIT, MOCKUP, built, `${IDS.tag}second${rooms}`, r.owner.id));
    expect((await api(r.owner, "POST", path(r, `/demo/revisions/${second}/current`))).body.state).toBe("switching");
    await inRoom(r.room, (sql) => sql.exec("CREATE TABLE test_demo_pass_dies (x INTEGER)"));
    await alarmPass(stub(r.room));
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_job SET attempts = 12, next_at = 0"));
    await alarmPass(stub(r.room));
    // Out of tries: it fails, and the first stays current, its main host's entry and script untouched.
    expect(await jobs(r)).toEqual([]);
    expect(await events(r, "demo.current_failed")).toEqual([{ subject_id: second, reason: "demo_upload_unavailable" }]);
    expect(await all(r.room, "SELECT current_revision_id FROM demo_config")).toEqual([{ current_revision_id: first }]);
    expect((await entries())[mainHost]).toBe(`demo:room:${gate(r)}:0:${firstScript}`);
    expect((await uploadOf(firstScript)).written).not.toBeNull();
    expect((await uploadOf(`${config.main_label}.${second}`)).written).toBeNull();
    expect((await rev(r, first)).state).toBe("approved");
  }));

  it("writes the main host back to the current revision when the one it was switching to is retired mid-switch (PR 1039 re-review)", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed();
    const first = await publishDraft(r);
    await alarmPass(stub(r.room));
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_revision SET state = 'approved', approved_at = 1, expires_at = NULL WHERE id = ?", first));
    await api(r.owner, "POST", path(r, `/demo/revisions/${first}/current`));
    await alarmPass(stub(r.room));
    const [config] = await all(r.room, "SELECT current_revision_id, main_label FROM demo_config");
    expect(config.current_revision_id).toBe(first);
    const mainHost = `${config.main_label}.${FAKE.domain}`;
    const firstScript = `${config.main_label}.${first}`;
    expect((await entries())[mainHost]).toBe(`demo:room:${gate(r)}:0:${firstScript}`);
    // A second revision, and a switch to it whose upload under the main label is held while the second is retired.
    const second = "drv_" + "9d".repeat(16);
    const built = (await rev(r, first)).build_id;
    await inRoom(r.room, (sql) => sql.exec("INSERT INTO demo_revision (id, commit_sha, mockup_tree_sha, build_id, label, source, state, requested_by, requested_at, served_at) VALUES (?, ?, ?, ?, ?, 'default_branch', 'served', ?, 1, 1)",
      second, COMMIT, MOCKUP, built, `${IDS.tag}mid${rooms}`, r.owner.id));
    expect((await api(r.owner, "POST", path(r, `/demo/revisions/${second}/current`))).body.state).toBe("switching");
    const secondScript = `${config.main_label}.${second}`;
    const at = (p: string, n?: number) => `https://content-fake.example.com/${p}?script=${secondScript}${n === undefined ? "" : `&id=${n}`}`;
    const { id: held } = (await (await fetch(at("upload-gate"), { method: "POST", body: JSON.stringify({ op: "script" }) })).json()) as { id: number };
    const pass = alarmPass(stub(r.room));
    await (await fetch(at("upload-arrived", held))).json();
    expect((await api(r.owner, "POST", path(r, `/demo/revisions/${second}/retire`))).body.state).toBe("retired");
    await (await fetch(at("upload-release", held))).json();
    await pass;
    // The pass wrote the main host for the second before it saw the retire: never made current, its takedown owed, and
    // a rewrite owed for the first, which the room still names.
    expect((await entries())[mainHost]).toBe(`demo:room:${gate(r)}:0:${secondScript}`);
    expect(await all(r.room, "SELECT current_revision_id FROM demo_config")).toEqual([{ current_revision_id: first }]);
    expect(await jobs(r)).toEqual([{ revision_id: second, kind: "retire", attempts: 0 }]);
    expect(await all(r.room, "SELECT count(*) AS n FROM demo_rewrite")).toEqual([{ n: 1 }]);
    // The retire takes the second's main entry and script down; the rewrite then serves the first there again.
    await alarmPass(stub(r.room));
    expect((await uploadOf(secondScript)).written).toBeNull();
    await alarmPass(stub(r.room));
    expect((await entries())[mainHost]).toBe(`demo:room:${gate(r)}:0:${firstScript}`);
    expect((await uploadOf(firstScript)).written).not.toBeNull();
    expect(await jobs(r)).toEqual([]);
    expect(await all(r.room, "SELECT count(*) AS n FROM demo_rewrite")).toEqual([{ n: 0 }]);
  }));

  it("raises the Demo's epoch when an organization departure removes a person, and rewrites its live entries (PR 1039 re-review)", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed(MOCKUP_FILES, { status: "behind", ahead_by: 0, files: [] });
    const id = (await api(r.owner, "POST", path(r, "/demo/revisions"), { default_branch_commit: COMMIT })).body.revision_id;
    await alarmPass(stub(r.room));
    const { label } = await rev(r, id);
    const host = `${label}.${FAKE.domain}`;
    expect((await entries())[host]).toBe(`demo:room:${gate(r)}:0:${label}.${id}`);
    // The admin leaves the room's organization: the departure removes them, and who may view shrank.
    const org = `org_dj_${rooms}`;
    const left = await stub(r.room).fetch("https://workspace/internal/org-departure", { method: "POST", body: JSON.stringify({ person: r.admin.id, org, actor: r.owner.id, left_at: Date.now() }) });
    expect(left.status).toBe(200);
    expect(await all(r.room, "SELECT revocation_reason FROM member WHERE principal_id = ?", r.admin.id)).toEqual([{ revocation_reason: "org_departure" }]);
    expect(await all(r.room, "SELECT count(*) AS n FROM demo_rewrite")).toEqual([{ n: 1 }]);
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBe(`demo:room:${gate(r)}:1:${label}.${id}`);
  }));

  it("wakes a room whose Demo takedown was owed while CONTENT_DEMO_NAMESPACE was unset, once it is set again: the reconciles' walk asks it (issue 979 review)", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed();
    const id = await publishDraft(r);
    await alarmPass(stub(r.room));
    const { label } = await rev(r, id);
    const host = `${label}.${FAKE.domain}`;
    expect((await entries())[host]).toBeDefined();
    // The upload took its label in the deployment's index, which the reconciles' walk goes through, asking each room.
    expect(await BINDINGS.DB.prepare("SELECT workspace_id FROM app_label_index WHERE label = ?").bind(label).first("workspace_id")).toBe(r.room);
    // The namespace is unset: the retire is owed, nothing is taken down, and the room sets no alarm for it.
    await inRoom(r.room, (sql) => sql.exec("CREATE TABLE test_demo_provider_off (x INTEGER)"));
    expect((await api(r.owner, "POST", path(r, `/demo/revisions/${id}/retire`))).body.state).toBe("retired");
    await alarmPass(stub(r.room));
    expect(await jobs(r)).toEqual([{ revision_id: id, kind: "retire", attempts: 0 }]);
    expect((await entries())[host]).toBeDefined();
    await inRoom(r.room, (sql) => sql.exec("DELETE FROM outbox"));
    await alarmPass(stub(r.room));
    expect(await nextAlarm(stub(r.room))).toBeNull();
    // Set again: nothing of the room's own wakes it.
    await inRoom(r.room, (sql) => sql.exec("DROP TABLE test_demo_provider_off"));
    expect(await nextAlarm(stub(r.room))).toBeNull();
    // The walk's question, as `reconcile::wake_rooms` asks every room in the index: the room arms, and its alarm takes
    // the Demo down.
    const answer = await stub(r.room).fetch("https://do/internal/takedown-check", { method: "POST", body: JSON.stringify({ kind: "wake" }) }).then((x: Response) => x.json() as Promise<any>);
    expect(answer.known).toBe(true);
    expect(await nextAlarm(stub(r.room))).not.toBeNull();
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBeUndefined();
    expect((await uploadOf(`${label}.${id}`)).written).toBeNull();
    expect(await jobs(r)).toEqual([]);
  }));

  it("checks the hold again before each rewrite: one that lands mid-pass stops the rest (issue 979 review)", () => switchedOn(async () => {
    const r = await room();
    await design(r);
    await seed();
    const id = await publishDraft(r);
    await alarmPass(stub(r.room));
    await inRoom(r.room, (sql) => sql.exec("UPDATE demo_revision SET state = 'approved', approved_at = 1, expires_at = NULL WHERE id = ?", id));
    await api(r.owner, "POST", path(r, `/demo/revisions/${id}/current`));
    await alarmPass(stub(r.room));
    const [config] = await all(r.room, "SELECT current_revision_id, main_label FROM demo_config");
    expect(config.current_revision_id).toBe(id);
    const { label } = await rev(r, id);
    const ownHost = `${label}.${FAKE.domain}`;
    const mainHost = `${config.main_label}.${FAKE.domain}`;
    expect((await entries())[mainHost]).toBe(`demo:room:${gate(r)}:0:${config.main_label}.${id}`);
    // The epoch rises and a rewrite is owed; a hold lands right after the pass's first write (its own host's).
    await inRoom(r.room, (sql) => {
      sql.exec("UPDATE demo_config SET access_epoch = 4");
      sql.exec("INSERT OR REPLACE INTO demo_rewrite (singleton, owed_at) VALUES (1, 1)");
      sql.exec("CREATE TABLE test_demo_hold_lands (x INTEGER)");
    });
    await alarmPass(stub(r.room));
    // The first write went through; the main host's, after the hold, didn't, and the owing is dropped.
    expect((await entries())[ownHost]).toBe(`demo:room:${gate(r)}:4:${label}.${id}`);
    expect((await entries())[mainHost]).toBe(`demo:room:${gate(r)}:0:${config.main_label}.${id}`);
    expect(await all(r.room, "SELECT count(*) AS n FROM demo_rewrite")).toEqual([{ n: 0 }]);
  }));

  it("rewrites the entry of an upload still waiting for its marker when access changes (MEDIUM)", () => switchedOn(async () => {
    const r = await room();
    await seed();
    await design(r);
    const id = await publishDraft(r);
    const { label } = await rev(r, id);
    const host = `${label}.${FAKE.domain}`;
    await fetch(`https://content-fake.example.com/marker-serve?host=${host}`, { method: "POST", body: JSON.stringify({ status: 404 }) });
    await alarmPass(stub(r.room));
    expect((await rev(r, id)).state).toBe("uploading");
    expect((await entries())[host]).toBe(`demo:room:${gate(r)}:0:${label}.${id}`);
    // The epoch rises: the waiting upload's live entry is written again with it.
    await inRoom(r.room, (sql) => {
      sql.exec("INSERT INTO demo_config (singleton, version, set_by, set_at, access_epoch) VALUES (1, 1, 'system', 1, 4) ON CONFLICT (singleton) DO UPDATE SET access_epoch = 4");
      sql.exec("INSERT OR REPLACE INTO demo_rewrite (singleton, owed_at) VALUES (1, 1)");
    });
    await alarmPass(stub(r.room));
    expect((await entries())[host]).toBe(`demo:room:${gate(r)}:4:${label}.${id}`);
    await fetch(`https://content-fake.example.com/marker-serve?host=${host}`, { method: "POST", body: JSON.stringify({}) });
  }));
});
