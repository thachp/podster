import { env, runInDurableObject, SELF } from "cloudflare:test";
import { createHash } from "node:crypto";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";
import { fakeIds } from "./fake-ids";
import { txtData } from "./fake-resolver";
import { recordMerges, syncBranch } from "./release-moves";
import { rewindTo } from "./schema-steps.ts";

// M8 step 10, a custom preview hostname (docs/m8-preview-plan.md, sections 5.9 and 7; decisions 201, 207 and 257):
// `getPreviewHostname`, `requestPreviewHostname`, `removePreviewHostname` and `checkPreviewHostname`, the same TXT proof,
// claim and Cloudflare for SaaS path as production's with the claim's role `preview`, its own DNS and TLS status, one
// name one claim whatever its role, the preview entry written in the preview form on the custom host so the content
// Worker's gate covers it with `aud` that host, the route gone on removal, and the viewer's narrow view beside the
// owner's and admins' whole one. **Production is held untouched throughout.**
//
// This file has a partition of the content provider's stand-in of its own (`preview-hostname` in `vitest.config.ts`).
// Cloudflare's custom hostnames are the stand-in in `fake-hostnames.ts`, the resolver the one in `fake-resolver.ts`.

const BINDINGS = env as any;
const FAKE = JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { domain: string; control: string };
let key: any;
let ticketKey: CryptoKey;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[] };
const ORG = "org_ph";
const OWNER: Who = { id: "per_ph_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const ADMIN: Who = { id: "per_ph_admin", kind: "person", org: ORG };
const MEMBER: Who = { id: "per_ph_member", kind: "person", org: ORG };
const AGENT: Who = { id: "agt_ph_agent", kind: "agent", org: ORG };
const OUTSIDER: Who = { id: "per_ph_outsider", kind: "person", org: "org_ph_other" };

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
async function api(who: Who, method: string, path: string, body?: unknown, idempotency?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who), "idempotency-key": idempotency ?? `ph-key-${++counter}` };
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (id: string, query: string, ...bindings: unknown[]) => inRoom(id, (sql) => sql.exec(query, ...bindings).toArray());
const claimOf = (hostname: string) => BINDINGS.HOSTNAME_CLAIM.get(BINDINGS.HOSTNAME_CLAIM.idFromName(hostname));
const inClaim = <T>(hostname: string, fn: (sql: any) => T) => runInDurableObject(claimOf(hostname), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

async function switches(on: { releases?: boolean; previews?: boolean }) {
  for (const table of ["test_releases_on", "test_previews_on", "test_previews_setting"]) await BINDINGS.DB.prepare(`DROP TABLE IF EXISTS ${table}`).run();
  if (on.releases) await BINDINGS.DB.prepare("CREATE TABLE test_releases_on (x INTEGER)").run();
  if (on.previews) await BINDINGS.DB.prepare("CREATE TABLE test_previews_on (x INTEGER)").run();
}

// --- GitHub's stand-in, for this file's own repository ---------------------------------------------------------------
const IDS = fakeIds("preview-hostname");
const REPO = IDS.id(0);
const COMMIT_A = "a6".repeat(20);
const COMMIT_B = "b6".repeat(20);
const DIR_A = "d6".repeat(20);
const DIR_B = "e6".repeat(20);
const github = (path: string, body?: unknown) => fetch(`https://github-release-fake.example.com${path}?repo=${REPO}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
const bytes = (text: string) => new TextEncoder().encode(text);
const blobSha = (content: Uint8Array) => createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
const sha = (n: number) => n.toString(16).padStart(40, "0");
function tree(files: Record<string, string>, blobs: Record<string, string>) {
  return Object.entries(files).map(([path, text]) => {
    const content = bytes(text);
    blobs[blobSha(content)] = Buffer.from(content).toString("base64");
    return { path, mode: "100644", type: "blob", sha: blobSha(content), size: content.length };
  });
}
function repository() {
  const blobs: Record<string, string> = {};
  const top = (dir: string) => ({ tree: [{ path: "README.md", mode: "100644", type: "blob", sha: sha(1), size: 10 }, { path: "site", mode: "040000", type: "tree", sha: dir }] });
  return {
    repo: REPO,
    trees: { [COMMIT_A]: top(DIR_A), [COMMIT_B]: top(DIR_B), [DIR_A]: { tree: tree({ "index.html": "<p>host A</p>\n" }, blobs) }, [DIR_B]: { tree: tree({ "index.html": "<p>host B</p>\n" }, blobs) } },
    blobs,
  };
}

// --- the stand-ins: content, Cloudflare's custom hostnames and the resolver -------------------------------------------
const control = (path: string, body?: unknown, query = "") =>
  fetch(`https://${FAKE.control}${path}${query}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
const entries = async () => ((await (await control("/state")).json()) as { entries: Record<string, string> }).entries;
const serveMarker = (host: string, script: string) => control("/marker-serve", { script }, `?host=${host}`);
const answerWith = (name: string, value: string) => fetch("https://resolver-fake.example.com/set", { method: "POST", body: JSON.stringify({ name: `_podster-challenge.${name}`, answer: { body: { Status: 0, Answer: [{ name: `_podster-challenge.${name}`, type: 16, data: txtData(value) }] } } }) });
const cloudflare = async (name: string) => (await (await fetch(`https://hostnames-fake.example.com/state?hostname=${name}`)).json()) as { held: { id: string; status: string } | null; calls: string[] };
const setAtCloudflare = (name: string, status: string | null) => fetch(`https://hostnames-fake.example.com/set?hostname=${name}`, { method: "POST", body: JSON.stringify({ status }) });

// --- a room with a production release served, and two merged tasks a preview may show --------------------------------
const PROD = `rel_${"8e".repeat(16)}`;
const TASK_A = "tsk_ph_a";
const TASK_B = "tsk_ph_b";
const T = 1_750_000_000_000;
const made: string[] = [];
let rooms = 0;
let names = 0;
const newName = () => `p${(++names).toString(36)}${crypto.randomUUID().slice(0, 8)}.example.org`;
type Room = { id: string; prodLabel: string; prodHost: string; prodScript: string };

async function room(opts: { visibility?: "public" | "private" } = {}): Promise<Room> {
  const id: string = (await api(OWNER, "POST", "/v1/workspaces", { name: "Preview hostname room" })).body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const n = ++rooms;
  const prodLabel = `${IDS.tag}${n.toString(36)}h${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
  const prodHost = `${prodLabel}.${FAKE.domain}`;
  const prodScript = `${prodLabel}.${PROD}`;
  await inRoom(id, (sql) => {
    for (const [who, role] of [[ADMIN, "admin"], [MEMBER, "member"]] as const) sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, ORG, role, OWNER.id);
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", AGENT.id, ORG, OWNER.id);
    if ((opts.visibility ?? "public") === "public") sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", `ph-${n}-${prodLabel}`);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_1', 'rr_1', 'github', ?, 4242, 'podsterx/previewhost', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO, OWNER.id);
    for (const [task, commit, pr] of [[TASK_A, COMMIT_A, 7], [TASK_B, COMMIT_B, 8]] as const) {
      sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Ship it', 'x', ?, ?, 'completed', 1, 1, 1)", task, OWNER.id, ADMIN.id);
      sql.exec("INSERT INTO task_change (task_id, provider_repo_id, pr_number, submission_no, merge_state, merge_sha, merge_called_at, merge_finished_at, reviewer_id, created_at, updated_at) VALUES (?, ?, ?, 1, 'succeeded', ?, 1, 1, ?, 1, 1)", task, REPO, pr, commit, ADMIN.id);
      recordMerges(sql);
    }
    sql.exec("INSERT INTO app_label (label, current, created_at, indexed_at) VALUES (?, 1, 1, 1)", prodLabel);
    sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at) VALUES (1, 1, 3, 2, ?, 1, 1)", OWNER.id);
    sql.exec(`INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, task_id, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, upload_started_at, served_at, updated_at)
      VALUES (?, ?, 'served', ?, 3, 2, ?, ?, ?, ?, 1, ?, 1, 1, 1, 1)`, PROD, COMMIT_A, prodLabel, TASK_A, prodScript, PROD, OWNER.id, OWNER.id);
    sql.exec("INSERT INTO serve_state (host, kind, label, label_current, release_id, script_name, version, updated_at) VALUES (?, 'default', ?, 1, ?, ?, 5, 1)", prodHost, prodLabel, PROD, prodScript);
    sql.exec("INSERT INTO release_script_kind (release_id, script_name, kind, recorded_at) VALUES (?, ?, 'static', 1)", PROD, prodScript);
    sql.exec("INSERT INTO serve_apply (host, applied_version, applied_script, applied_at, updated_at) VALUES (?, 5, ?, 1, 1)", prodHost, prodScript);
    sql.exec("CREATE TABLE test_managed_repositories_on (x INTEGER)");
    sql.exec("CREATE TABLE test_release_driver (from_alarm INTEGER)");
    sql.exec("INSERT INTO test_release_driver (from_alarm) VALUES (0)");
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
  });
  await syncBranch(id);
  await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, ?, 1)").bind(prodLabel, id).run();
  await control("/seed", { entries: { [prodHost]: prodScript }, scripts: [prodScript] });
  return { id, prodLabel, prodHost, prodScript };
}

/** Everything of production's in the room and at the provider: compared before and after. */
async function production(r: Room) {
  const rows = await inRoom(r.id, (sql) => ({
    serve: sql.exec("SELECT * FROM serve_state ORDER BY host").toArray(),
    apply: sql.exec("SELECT * FROM serve_apply ORDER BY host").toArray(),
    releases: sql.exec("SELECT id, state, script_name FROM release WHERE id NOT IN (SELECT release_id FROM release_environment WHERE environment = 'preview') ORDER BY seq").toArray(),
  }));
  return { rows, entry: (await entries())[r.prodHost] };
}

type Pass = { outcome: string; state?: string; step?: string };
const pass = (r: Room): Promise<Pass> => stub(r.id).fetch("https://do/internal/test-release-drive", { method: "POST", body: "{}" }).then(async (res: Response) => {
  if (res.status !== 200) throw new Error(`a pass answered ${res.status}: ${await res.text()}`);
  return (await res.json()) as Pass;
});
const slot = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT * FROM preview_slot ORDER BY current IS NULL, deleted_at DESC LIMIT 1").toArray()[0] ?? null);
const previewHost = (label: string) => `${label}.${FAKE.domain}`;

/** A preview of `task` asked for and taken through upload, commit, its entry and its marker: served. */
async function served(r: Room, task = TASK_A, commit = COMMIT_A) {
  const asked = await api(OWNER, "POST", `/v1/workspaces/${r.id}/tasks/${task}/preview`, { commit_sha: commit });
  expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  await alarmPass(stub(r.id));
  expect((await pass(r)).outcome).toBe("next");
  expect((await pass(r)).outcome).toBe("next");
  expect((await pass(r)).state).toBe("live");
  const s = await slot(r);
  const script = `${s.label}.${asked.body.id}`;
  await applied(r);
  await serveMarker(previewHost(s.label), script);
  const marked = await pass(r);
  expect([marked.outcome, marked.step], JSON.stringify(marked)).toEqual(["served", "marker"]);
  return { id: asked.body.id as string, label: s.label as string, slot: s.id as string, script };
}

const path = (r: Room) => `/v1/workspaces/${r.id}/preview-hostname`;
const ask = (r: Room, hostname: string, who: Who = OWNER, key?: string) => api(who, "PUT", path(r), { hostname }, key);
const requestRow = (r: Room, role = "preview") => inRoom(r.id, (sql) => sql.exec("SELECT id, hostname, role, state, open, end_reason FROM hostname_request WHERE role = ? ORDER BY requested_at DESC, id DESC LIMIT 1", role).toArray()[0] ?? null);
const events = (r: Room) => all(r.id, "SELECT type FROM event WHERE type LIKE 'preview_hostname.%' OR type LIKE 'app_hostname.%' ORDER BY seq").then((found) => found.map((e: any) => e.type));
/**
 * The hostname job's turn made due now, and one pass of the room's alarm: its last try set a minute and a second before
 * its last change, and seven hours back at least, so a routed claim's six-hour read is due too.
 */
const step = async (r: Room) => {
  await inRoom(r.id, (sql) => sql.exec("UPDATE hostname_request SET checked_at = min(updated_at - 61000, ?) WHERE checked_at IS NOT NULL", Date.now() - 7 * 3600_000));
  await alarmPass(stub(r.id));
};
/** The preview applier's turn for every host, now, and one pass of the room's alarm. */
const applied = async (r: Room) => {
  await inRoom(r.id, (sql) => sql.exec("UPDATE preview_apply SET next_attempt_at = 0 WHERE next_attempt_at IS NOT NULL"));
  await alarmPass(stub(r.id));
};
/** Moves the custom hostname's create, last delete and first read of gone eleven minutes back, so a read of gone counts. */
const aged = (r: Room) => inRoom(r.id, (sql) => sql.exec("UPDATE hostname_provider SET create_sent_at = create_sent_at - 660000, deleted_at = deleted_at - 660000, first_gone_at = first_gone_at - 660000"));

/** A served preview whose custom hostname is claimed, made at Cloudflare and `active`, routed, and its entry written. */
async function routed(r: Room) {
  const preview = await served(r);
  const name = newName();
  const asked = await ask(r, name);
  expect(asked.status, JSON.stringify(asked.body)).toBe(200);
  await answerWith(name, asked.body.request.challenge_value);
  await step(r);
  expect(await requestRow(r)).toMatchObject({ state: "claimed" });
  await step(r);
  expect((await cloudflare(name)).calls).toEqual(["create"]);
  await setAtCloudflare(name, "active");
  await step(r);
  await applied(r);
  return { ...preview, name, request: asked.body.request };
}

const fromB64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4)), (c) => c.charCodeAt(0));
const stateHash = async () => createHash("sha256").update(crypto.getRandomValues(new Uint8Array(32))).digest("base64url");
async function claimsOf(token: string) {
  const [payload, signature] = token.split(".");
  const message = new TextEncoder().encode(`podster-preview-token/v1.${payload}`);
  expect(await crypto.subtle.verify("Ed25519", ticketKey, fromB64url(signature), message)).toBe(true);
  return JSON.parse(new TextDecoder().decode(fromB64url(payload)));
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  ticketKey = await crypto.subtle.importKey("raw", fromB64url(BINDINGS.TEST_PREVIEW_TICKET_PUBLIC), { name: "Ed25519" }, false, ["verify"]);
  const registered = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(OWNER) }, body: JSON.stringify({ org_id: ORG, name: AGENT.id }) });
  if (registered.status !== 200) throw new Error(`register: ${registered.status}`);
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});
beforeEach(async () => {
  await control("/reset", {});
  await github("/reset", {});
  await github("/seed", repository());
  await switches({ releases: true, previews: true });
});
afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
  await switches({});
});

describe("the preview hostname routes (M8 step 10)", () => {
  it("answer as routes nobody defined while release is off, and previews_off after who while previews are off", async () => {
    const r = await room();
    await switches({ previews: true });
    for (const [method, sub] of [["GET", ""], ["PUT", ""], ["DELETE", ""], ["POST", "/check"]]) {
      expect((await api(OWNER, method, `${path(r)}${sub}`, { hostname: "a.example.org" })).code, `${method}${sub}`).toBe("not_found");
      expect((await api(OUTSIDER, method, `${path(r)}${sub}`, { hostname: "a.example.org" })).code, `${method}${sub}`).toBe("workspace_not_found");
    }
    await switches({ releases: true });
    for (const [method, sub] of [["GET", ""], ["PUT", ""], ["POST", "/check"]]) {
      expect((await api(OWNER, method, `${path(r)}${sub}`, { hostname: "a.example.org" })).code, `${method}${sub}`).toBe("previews_off");
      expect((await api(MEMBER, method, `${path(r)}${sub}`, { hostname: "a.example.org" })).code, `${method}${sub}`).toBe("not_allowed");
      expect((await api(AGENT, method, `${path(r)}${sub}`, { hostname: "a.example.org" })).code, `${method}${sub}`).toBe("not_allowed");
    }
    // Removing passes no gate: there is nothing to remove.
    expect((await api(OWNER, "DELETE", path(r))).body).toEqual({ request: null });
  });

  it("are the room's owner's and admins' as people: members, viewers and every agent are refused, whatever role is stored", async () => {
    const r = await room();
    await served(r);
    for (const who of [MEMBER, AGENT]) {
      expect((await api(who, "GET", path(r))).code).toBe("not_allowed");
      expect((await ask(r, newName(), who)).code).toBe("not_allowed");
      // Closed bodies (architect 2026-12-13): the same answer with a field it doesn't take.
      expect((await api(who, "PUT", path(r), { hostname: newName(), role: "preview" })).code).toBe("not_allowed");
      expect((await api(who, "DELETE", path(r))).code).toBe("not_allowed");
      expect((await api(who, "POST", `${path(r)}/check`)).code).toBe("not_allowed");
    }
    expect((await api(OWNER, "GET", path(r))).body).toEqual({ request: null });
    expect((await ask(r, newName(), ADMIN)).status).toBe(200);
  });

  it("refuse a name that can't be one before anything, and a preview hostname before the room has a preview", async () => {
    const r = await room();
    expect((await ask(r, "*.example.org")).code).toBe("hostname_wildcard");
    expect((await ask(r, "x.podster.site")).code).toBe("hostname_reserved");
    // A field it doesn't name is asked only after what the room answers (closed bodies, 2026-12-13): here, no preview.
    expect((await api(OWNER, "PUT", path(r), { hostname: newName(), role: "preview" })).code).toBe("preview_none");
    expect((await ask(r, newName())).code).toBe("preview_none");
    expect(await requestRow(r)).toBeNull();
  });

  it("let a private room ask: release_needs_public_room is never the answer (decision 251)", async () => {
    const r = await room({ visibility: "private" });
    await served(r);
    const asked = await ask(r, newName());
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(asked.body.request).toMatchObject({ state: "pending", setup_status: "proof_pending", requested_by: OWNER.id });
    expect(await requestRow(r)).toMatchObject({ role: "preview", state: "pending", open: 1 });
    // Production's route still needs a public room, as before.
    expect((await api(OWNER, "PUT", `/v1/workspaces/${r.id}/app-hostname`, { hostname: newName() })).code).toBe("release_needs_public_room");
  });
});

describe("one name, one claim, whatever its role (M8 step 10)", () => {
  it("lets a room hold one hostname of each role at once, and refuses a second of either", async () => {
    const r = await room();
    await served(r);
    const preview = newName();
    const prod = newName();
    expect((await ask(r, preview)).status).toBe(200);
    expect((await api(OWNER, "PUT", `/v1/workspaces/${r.id}/app-hostname`, { hostname: prod })).status).toBe(200);
    expect((await ask(r, newName())).code).toBe("hostname_limit");
    expect((await api(OWNER, "PUT", `/v1/workspaces/${r.id}/app-hostname`, { hostname: newName() })).code).toBe("hostname_limit");
    expect(await requestRow(r, "preview")).toMatchObject({ hostname: preview, open: 1 });
    expect(await requestRow(r, "production")).toMatchObject({ hostname: prod, open: 1 });
    // Each role's own read shows its own request only.
    expect((await api(OWNER, "GET", path(r))).body.request.hostname).toBe(preview);
    expect((await api(OWNER, "GET", `/v1/workspaces/${r.id}/app-hostname`)).body.request.hostname).toBe(prod);
    expect(await events(r)).toEqual(["preview_hostname.requested", "app_hostname.requested"]);
  });

  it("refuses a name the room asks for in the other role, both ways round", async () => {
    const r = await room();
    await served(r);
    const prod = newName();
    expect((await api(OWNER, "PUT", `/v1/workspaces/${r.id}/app-hostname`, { hostname: prod })).status).toBe(200);
    expect((await ask(r, prod)).code).toBe("hostname_unavailable");
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${r.id}/app-hostname`)).status).toBe(200);
    const preview = newName();
    expect((await ask(r, preview)).status).toBe(200);
    expect((await api(OWNER, "PUT", `/v1/workspaces/${r.id}/app-hostname`, { hostname: preview })).code).toBe("hostname_unavailable");
  });

  it("refuses at the hostname's object a name another room holds in either role", async () => {
    const a = await room();
    const b = await room();
    await served(b);
    const name = newName();
    // Room A claims the name for production.
    const held = await api(OWNER, "PUT", `/v1/workspaces/${a.id}/app-hostname`, { hostname: name });
    await answerWith(name, held.body.request.challenge_value);
    await step(a);
    expect(await requestRow(a, "production")).toMatchObject({ state: "claimed" });
    // Room B asks for it as its preview's: proved, and refused by the object.
    const asked = await ask(b, name);
    expect(asked.status).toBe(200);
    await answerWith(name, asked.body.request.challenge_value);
    await step(b);
    expect(await requestRow(b)).toMatchObject({ state: "refused", open: null, end_reason: "hostname_claimed" });
    expect(await events(b)).toEqual(["preview_hostname.requested", "preview_hostname.refused"]);
  });
});

describe("a custom preview hostname, claimed, routed and removed (M8 step 10)", () => {
  it("is proved, claimed and made at Cloudflare as production's is, with its own setup status shown narrowly to viewers", async () => {
    const r = await room();
    const before = await production(r);
    await served(r);
    const name = newName();
    const asked = await ask(r, name);
    expect(asked.body.request).toMatchObject({ hostname: name, state: "pending", setup_status: "proof_pending", challenge_name: `_podster-challenge.${name}` });
    // A viewer sees the name and where its setup stands, and nothing else.
    expect((await api(MEMBER, "GET", `/v1/workspaces/${r.id}/preview`)).body.preview.custom_host).toEqual({ hostname: name, setup_status: "proof_pending" });
    await answerWith(name, asked.body.request.challenge_value);
    await step(r);
    expect(await requestRow(r)).toMatchObject({ state: "claimed", open: 1 });
    expect(await inClaim(name, (sql) => sql.exec("SELECT workspace_id, state FROM claim WHERE held = 1").one())).toMatchObject({ workspace_id: r.id, state: "live" });
    await step(r);
    expect((await cloudflare(name)).calls).toEqual(["create"]);
    // Waiting for Cloudflare: DNS proved, TLS not yet. Its own status, apart from production's (which has none).
    const waiting = await api(OWNER, "GET", path(r));
    expect(waiting.body.request).toMatchObject({ state: "claimed", setup_status: "provider_pending", provider_status: "pending" });
    expect((await api(OWNER, "GET", `/v1/workspaces/${r.id}/app-hostname`)).body).toEqual({ request: null });
    // Nothing is routed until Cloudflare reports it active.
    expect((await slot(r)).custom_host).toBeNull();
    expect((await entries())[name]).toBeUndefined();
    expect(await events(r)).toEqual(["preview_hostname.requested", "preview_hostname.claimed"]);
    expect(await production(r)).toEqual(before);
  });

  it("serves the preview on the name in the preview form, behind the gate with aud the custom host, once Cloudflare reports it active", async () => {
    const r = await room();
    const before = await production(r);
    const preview = await routed(r);
    const s = await slot(r);
    expect(s).toMatchObject({ custom_host: preview.name, custom_closed: 0, custom_release_id: preview.id });
    const entry = (await entries())[preview.name];
    expect(entry).toBe(`preview:${preview.slot}:${s.access_epoch}:${preview.script}@${preview.name}`);
    // The default preview host keeps its own entry, and production is untouched.
    expect((await entries())[previewHost(preview.label)]).toBe(`preview:${preview.slot}:${s.access_epoch}:${preview.script}`);
    expect(await production(r)).toEqual(before);
    expect((await api(MEMBER, "GET", `/v1/workspaces/${r.id}/preview`)).body.preview.custom_host).toEqual({ hostname: preview.name, setup_status: "active" });
    expect((await api(OWNER, "GET", path(r))).body.request).toMatchObject({ setup_status: "active", provider_status: "active" });
    // A ticket for the custom host is bound to it: `aud` is the name, the slot and epoch the preview's.
    const st = await stateHash();
    const granted = await api(MEMBER, "POST", "/v1/preview-access", { host: preview.name, st, r: "/" });
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    const [before_, fragment] = (granted.body.redirect as string).split("#");
    expect(before_).toBe(`https://${preview.name}/__podster/enter`);
    const params = new URLSearchParams(fragment);
    expect(await claimsOf(params.get("t")!)).toMatchObject({ typ: "ticket", aud: preview.name, pvw: preview.slot, ep: s.access_epoch, st });
    expect(await claimsOf(params.get("s")!)).toMatchObject({ typ: "session", aud: preview.name, pvw: preview.slot });
    // Nobody outside the room, no agent, and no other name gets one: every refusal is one answer.
    expect((await api(OUTSIDER, "POST", "/v1/preview-access", { host: preview.name, st, r: "/" })).code).toBe("preview_access_refused");
    expect((await api(MEMBER, "POST", "/v1/preview-access", { host: newName(), st, r: "/" })).code).toBe("preview_access_refused");
    expect((await api(MEMBER, "POST", "/v1/preview-access", { host: preview.name.toUpperCase(), st, r: "/" })).code).toBe("preview_access_refused");
  });

  it("gives a production custom hostname no preview ticket", async () => {
    const r = await room();
    await served(r);
    const name = newName();
    const held = await api(OWNER, "PUT", `/v1/workspaces/${r.id}/app-hostname`, { hostname: name });
    await answerWith(name, held.body.request.challenge_value);
    await step(r);
    expect(await requestRow(r, "production")).toMatchObject({ state: "claimed" });
    expect((await api(MEMBER, "POST", "/v1/preview-access", { host: name, st: await stateHash(), r: "/" })).code).toBe("preview_access_refused");
  });

  it("moves a replacement onto the name only once its default host's marker confirms it", async () => {
    const r = await room();
    const first = await routed(r);
    const asked = await api(OWNER, "POST", `/v1/workspaces/${r.id}/tasks/${TASK_B}/preview`, { commit_sha: COMMIT_B });
    expect(asked.status).toBe(200);
    await alarmPass(stub(r.id));
    await pass(r);
    await pass(r);
    expect((await pass(r)).state).toBe("live");
    await applied(r);
    const next = `${first.label}.${asked.body.id}`;
    // Live and its marker not back: the default host has it, the custom host keeps the confirmed preview.
    expect((await entries())[previewHost(first.label)]).toContain(next);
    expect((await entries())[first.name]).toContain(`${first.script}@${first.name}`);
    await serveMarker(previewHost(first.label), next);
    expect((await pass(r)).outcome).toBe("served");
    await applied(r);
    expect((await entries())[first.name]).toContain(`${next}@${first.name}`);
  });

  it("raises the access epoch on the name at once while a replacement is in flight, not when the flight ends (review F-4)", async () => {
    const r = await room();
    const first = await routed(r);
    const asked = await api(OWNER, "POST", `/v1/workspaces/${r.id}/tasks/${TASK_B}/preview`, { commit_sha: COMMIT_B });
    expect(asked.status).toBe(200);
    await alarmPass(stub(r.id));
    await pass(r);
    await pass(r);
    expect((await pass(r)).state).toBe("live");
    await applied(r);
    const next = `${first.label}.${asked.body.id}`;
    const epoch = (await slot(r)).access_epoch as number;
    expect((await entries())[first.name]).toBe(`preview:${first.slot}:${epoch}:${first.script}@${first.name}`);
    // A member is removed while the replacement's marker is still owed.
    const version = (await all(r.id, "SELECT policy_version FROM workspace"))[0].policy_version;
    const removed = await api(OWNER, "DELETE", `/v1/workspaces/${r.id}/members/${MEMBER.id}`, { policy_version: version });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect((await slot(r)).access_epoch).toBe(epoch + 1);
    await applied(r);
    // Both hosts carry the new epoch now: the default host on the flight's script, the name still on the confirmed one.
    expect((await entries())[previewHost(first.label)]).toBe(`preview:${first.slot}:${epoch + 1}:${next}`);
    expect((await entries())[first.name]).toBe(`preview:${first.slot}:${epoch + 1}:${first.script}@${first.name}`);
    // And the name moves to the replacement once it is served, at the same epoch.
    await serveMarker(previewHost(first.label), next);
    expect((await pass(r)).outcome).toBe("served");
    await applied(r);
    expect((await entries())[first.name]).toBe(`preview:${first.slot}:${epoch + 1}:${next}@${first.name}`);
  });

  it("stops serving on removal, takes the route down, deletes the name at Cloudflare and frees the claim only once it reads gone", async () => {
    const r = await room();
    const before = await production(r);
    const preview = await routed(r);
    const removed = await api(OWNER, "DELETE", path(r));
    expect(removed.body.request).toMatchObject({ state: "ending" });
    expect(await slot(r)).toMatchObject({ custom_host: preview.name, custom_closed: 1, custom_release_id: null });
    await applied(r);
    expect((await entries())[preview.name]).toBeUndefined();
    // The default preview host goes on serving.
    expect((await entries())[previewHost(preview.label)]).toContain(preview.script);
    // The long end: told ending at the object, read, deleted, read gone twice ten minutes apart, then freed.
    await step(r);
    await step(r);
    expect((await cloudflare(preview.name)).calls).toEqual(["create", "read", "read", "delete"]);
    await aged(r);
    await step(r);
    await aged(r);
    await step(r);
    await step(r);
    expect(await requestRow(r)).toMatchObject({ state: "ended", open: null, end_reason: "hostname_unmapped" });
    expect(await inClaim(preview.name, (sql) => sql.exec("SELECT count(*) AS n FROM claim WHERE held = 1").one().n)).toBe(0);
    expect((await events(r)).slice(-2)).toEqual(["preview_hostname.removed", "preview_hostname.ended"]);
    expect(await production(r)).toEqual(before);
    // The name is the room's to ask for again, in either role.
    expect((await ask(r, preview.name)).status).toBe(200);
  });

  it("ends its claim when the preview is deleted, the long way, and production keeps serving", async () => {
    const r = await room();
    const before = await production(r);
    const preview = await routed(r);
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${r.id}/preview`)).status).toBe(200);
    expect(await requestRow(r)).toMatchObject({ state: "ending", end_reason: "hostname_unpublished" });
    await applied(r);
    expect((await entries())[preview.name]).toBeUndefined();
    expect((await entries())[previewHost(preview.label)]).toBeUndefined();
    expect(await production(r)).toEqual(before);
    expect((await api(MEMBER, "POST", "/v1/preview-access", { host: preview.name, st: await stateHash(), r: "/" })).code).toBe("preview_access_refused");
  });

  it("ends a pending request when the preview is deleted, recorded by its IDs and code alone", async () => {
    const r = await room();
    await served(r);
    const name = newName();
    expect((await ask(r, name)).status).toBe(200);
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${r.id}/preview`)).status).toBe(200);
    const request = await requestRow(r);
    expect(request).toMatchObject({ state: "ended", open: null, end_reason: "hostname_unpublished" });
    expect(await events(r)).toEqual(["preview_hostname.requested", "preview_hostname.refused"]);
    const audit = await all(r.id, "SELECT action, target_id, new_json FROM audit_event WHERE action = 'preview_hostname.refused'");
    expect(audit.map((row: any) => ({ ...row, new_json: JSON.parse(row.new_json) }))).toEqual([{ action: "preview_hostname.refused", target_id: "preview_hostname", new_json: { request_id: request.id, state: "ended", reason: "hostname_unpublished" } }]);
    expect(JSON.stringify(audit)).not.toContain(name);
  });

  it("takes the host down when Cloudflare stops reporting it active, and Check now reads it at once", async () => {
    const r = await room();
    const preview = await routed(r);
    await setAtCloudflare(preview.name, "pending");
    await step(r);
    expect((await api(OWNER, "GET", path(r))).body.request).toMatchObject({ setup_status: "provider_pending" });
    expect(await slot(r)).toMatchObject({ custom_closed: 1 });
    await applied(r);
    expect((await entries())[preview.name]).toBeUndefined();
    await setAtCloudflare(preview.name, "active");
    await inRoom(r.id, (sql) => sql.exec("UPDATE hostname_request SET checked_at = checked_at - 31000"));
    expect((await api(OWNER, "POST", `${path(r)}/check`)).body.request).toMatchObject({ setup_status: "active" });
    await applied(r);
    expect((await entries())[preview.name]).toContain(`${preview.script}@${preview.name}`);
  });
});

describe("Workspace step 67 (M8 step 10)", () => {
  it("reaches a room made before it, keeping every request, a live claimed production hostname's with its child rows, all production's", async () => {
    const r = await room();
    const CLAIMED = "hnr_" + "1".repeat(32);
    const ENDED = "hnr_" + "2".repeat(32);
    const challenge = "c".repeat(64);
    const requests = [
      { id: CLAIMED, hostname: "live.example.dev", state: "claimed", open: 1, challenge, generation: 3, requested_by: OWNER.id, requested_at: 10, expires_at: 20, claimed_at: 12, proved_at: 11, checked_at: 13, definite_no_since: null, ended_at: null, end_reason: null, updated_at: 14 },
      { id: ENDED, hostname: "gone.example.dev", state: "ended", open: null, challenge, generation: 1, requested_by: ADMIN.id, requested_at: 1, expires_at: 2, claimed_at: null, proved_at: null, checked_at: 1, definite_no_since: null, ended_at: 2, end_reason: "hostname_unmapped", updated_at: 2 },
    ];
    // The room as it stood before step 67: `hostname_request` in its earlier shape, `open` unique a room.
    await inRoom(r.id, (sql) => {
      sql.exec("DROP TABLE hostname_request");
      sql.exec(`CREATE TABLE hostname_request (id TEXT PRIMARY KEY, hostname TEXT NOT NULL, state TEXT NOT NULL CHECK (state IN ('pending', 'claimed', 'ending', 'refused', 'expired', 'ended')),
        open INTEGER UNIQUE CHECK (open = 1), challenge TEXT NOT NULL, generation INTEGER NOT NULL, requested_by TEXT NOT NULL, requested_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
        claimed_at INTEGER, proved_at INTEGER, checked_at INTEGER, definite_no_since INTEGER, ended_at INTEGER, end_reason TEXT, updated_at INTEGER NOT NULL,
        CHECK ((open IS NOT NULL) = (state IN ('pending', 'claimed', 'ending'))))`);
      for (const row of requests) sql.exec(`INSERT INTO hostname_request (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`, ...Object.values(row));
      sql.exec("INSERT INTO hostname_provider (request_id, release_epoch, create_sent_at, provider_id, provider_status) VALUES (?, 2, 12, ?, 'active')", CLAIMED, "0123abcd-0123-4567-89ab-0123456789ab");
      sql.exec("INSERT INTO hostname_recheck (request_id, rechecked_at) VALUES (?, 13)", CLAIMED);
      sql.exec("INSERT INTO hostname_provider (request_id, release_epoch) VALUES (?, 1)", ENDED);
      rewindTo(sql, 67);
    });
    const children = (sql: any) => ({ provider: sql.exec("SELECT * FROM hostname_provider ORDER BY request_id").toArray(), recheck: sql.exec("SELECT * FROM hostname_recheck ORDER BY request_id").toArray() });
    const before = await inRoom(r.id, children);
    const check = async () => {
      expect((await api(OWNER, "GET", `/v1/workspaces/${r.id}/app-hostname`)).status).toBe(200);
      const after = await inRoom(r.id, (sql) => ({
        rows: sql.exec("SELECT * FROM hostname_request ORDER BY id").toArray(),
        ...children(sql),
        references: sql.exec("PRAGMA foreign_key_check").toArray(),
        unique: sql.exec("SELECT sql FROM sqlite_master WHERE name = 'hostname_request'").one().sql as string,
      }));
      expect(after.rows).toEqual(requests.map((row) => ({ ...row, role: "production" })));
      expect({ provider: after.provider, recheck: after.recheck }).toEqual(before);
      expect(after.references).toEqual([]);
      expect(after.unique).toContain("UNIQUE (role, open)");
      return after;
    };
    const first = await check();
    // Run again, it changes nothing.
    await inRoom(r.id, (sql) => rewindTo(sql, 67));
    expect(await check()).toEqual(first);
    // The live production claim still reads claimed and routed facts as before.
    expect((await api(OWNER, "GET", `/v1/workspaces/${r.id}/app-hostname`)).body.request).toMatchObject({ id: CLAIMED, state: "claimed", provider_status: "active" });
  });

  it("holds one open request of each role, and runs again keeping each request's role", async () => {
    const r = await room();
    await served(r);
    const preview = newName();
    expect((await ask(r, preview)).status).toBe(200);
    expect((await api(OWNER, "PUT", `/v1/workspaces/${r.id}/app-hostname`, { hostname: newName() })).status).toBe(200);
    const refuses = await inRoom(r.id, (sql) => {
      try {
        sql.exec("INSERT INTO hostname_request (id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, updated_at) VALUES ('hnr_x', 'x.example.org', 'pending', 'preview', 1, ?, 0, 'per_x', 1, 2, 1)", "0".repeat(64));
        return false;
      } catch {
        return true;
      }
    });
    expect(refuses).toBe(true);
    await inRoom(r.id, (sql) => rewindTo(sql, 67));
    expect((await api(OWNER, "GET", path(r))).body.request.hostname).toBe(preview);
    expect(await all(r.id, "SELECT role, count(*) AS n FROM hostname_request WHERE open = 1 GROUP BY role ORDER BY role")).toEqual([{ role: "preview", n: 1 }, { role: "production", n: 1 }]);
  });
});
