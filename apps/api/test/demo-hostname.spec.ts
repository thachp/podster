import { env, runInDurableObject, SELF } from "cloudflare:test";
import { createHash } from "node:crypto";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";
import { fakeIds } from "./fake-ids";
import { txtData } from "./fake-resolver";
import { rewindTo, step as roomStep } from "./schema-steps.ts";

// A custom Demo hostname, slice G6 of issue 979 (docs/spec/DESIGN-DEMO.md section 6, "Custom host"): `getDemoHostname`,
// `requestDemoHostname`, `removeDemoHostname` and `checkDemoHostname`, the claim machinery's TXT proof, claim and
// Cloudflare for SaaS path with the claim's role `demo`; the owner alone, as a person; the Design switch and an operator's
// hold, never Ship or release; one name, one claim, whatever its role; the main Demo host's entry written on the name in
// the Demo's custom form, behind the same gate and epoch; and every takedown ending the claim the long way. Against the
// stand-ins only (fake-content.ts, fake-hostnames.ts, fake-resolver.ts, fake-github-release.ts). This file has a partition
// of the content provider's stand-in of its own (`demo-hostname` in `vitest.config.ts`), so its entry writes never meet
// another file's counts. Nothing here has run against staging.

const BINDINGS = env as any;
const FAKE = JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { domain: string; control: string };
let key: any;
let ticketKey: CryptoKey;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[] };
const OPERATOR: Who = { id: "per_operator_one", org: "org_dh_ops" };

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
  if (method !== "GET") headers["idempotency-key"] = `dh-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (id: string, query: string, ...values: unknown[]) => inRoom(id, (sql) => sql.exec(query, ...values).toArray());
const claimOf = (hostname: string) => BINDINGS.HOSTNAME_CLAIM.get(BINDINGS.HOSTNAME_CLAIM.idFromName(hostname));
const inClaim = <T>(hostname: string, fn: (sql: any) => T) => runInDurableObject(claimOf(hostname), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

/** A D1 switch table on for the test Worker while `run` runs: DESIGN_DEMOS, and RELEASES and PREVIEWS for a ticket. */
async function switchedOn<T>(run: () => Promise<T>, tables = ["test_design_demos_on"]): Promise<T> {
  for (const table of tables) await BINDINGS.DB.prepare(`CREATE TABLE IF NOT EXISTS ${table} (x INTEGER)`).run();
  try { return await run(); } finally { for (const table of tables) await BINDINGS.DB.prepare(`DROP TABLE IF EXISTS ${table}`).run(); }
}

// --- GitHub's stand-in, this file's own repository -------------------------------------------------------------------
const IDS = fakeIds("demo-hostname");
const REPO = IDS.id(0);
const HEAD = "a7".repeat(20);
const COMMIT = "c7".repeat(20);
const MOCKUP = "d7".repeat(20);
const github = (path: string, body?: unknown) => fetch(`https://github-release-fake.example.com${path}?repo=${REPO}`, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
async function seed() {
  const content = new TextEncoder().encode("<p>checkout</p>\n");
  const id = createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
  const top = [{ path: "mockup", mode: "040000", type: "tree", sha: MOCKUP }];
  await github("/reset");
  await github("/seed", {
    repo: REPO,
    trees: { [COMMIT]: { tree: top }, [MOCKUP]: { tree: [{ path: "index.html", mode: "100644", type: "blob", sha: id, size: content.length }] } },
    blobs: { [id]: Buffer.from(content).toString("base64") },
    compares: { [`${HEAD}...${COMMIT}`]: { status: "behind", ahead_by: 0, files: [] } },
  });
  await github("/branch", { heads: { main: HEAD } });
}

// --- the stand-ins: content, Cloudflare's custom hostnames and the resolver -------------------------------------------
const entries = async () => ((await (await fetch(`https://${FAKE.control}/state`)).json()) as { entries: Record<string, string> }).entries;
const answerWith = (name: string, value: string) => fetch("https://resolver-fake.example.com/set", { method: "POST", body: JSON.stringify({ name: `_podster-challenge.${name}`, answer: { body: { Status: 0, Answer: [{ name: `_podster-challenge.${name}`, type: 16, data: txtData(value) }] } } }) });
const cloudflare = async (name: string) => (await (await fetch(`https://hostnames-fake.example.com/state?hostname=${name}`)).json()) as { held: { id: string; status: string } | null; calls: string[] };
const setAtCloudflare = (name: string, status: string | null) => fetch(`https://hostnames-fake.example.com/set?hostname=${name}`, { method: "POST", body: JSON.stringify({ status }) });

const T = 1_800_000_000_000;
const made: string[] = [];
let rooms = 0;
let names = 0;
const newName = () => `dh${(++names).toString(36)}${crypto.randomUUID().slice(0, 8)}.example.org`;
type Room = { id: string; owner: Who; admin: Who; member: Who; agent: Who };

/** A room with Design on and a default-branch revision made current, so its main Demo host serves it. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_dh_${n}`;
  const owner: Who = { id: `per_dh_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Demo hostname" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const r: Room = { id, owner, admin: { id: `per_dh_adm_${n}`, org }, member: { id: `per_dh_mem_${n}`, org }, agent: { id: `agt_dh_${n}`, org, kind: "agent" } };
  // The agent is a registered, connected one, so it is refused for what it is, not for being unknown.
  const registered = await SELF.fetch(`https://api.internal/v1/agents/${r.agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(owner) }, body: JSON.stringify({ org_id: org, name: r.agent.id }) });
  expect(registered.status).toBe(200);
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'admin', ?, 1)", r.admin.id, org, owner.id);
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", r.member.id, org, owner.id);
    sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", r.agent.id, org, owner.id);
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_dh', 'rr_dh', 'github', ?, 4242, 'podsterdev/demohost', 'public', 'main', 'ready', ?, 1, 1, 1)", REPO, owner.id);
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
  });
  const version = (await api(owner, "GET", `/v1/workspaces/${id}`)).body.policy_version;
  expect((await api(owner, "PUT", `/v1/workspaces/${id}/design/settings`, { policy_version: version, enabled: true })).status).toBe(200);
  return r;
}
/** The room's default-branch revision published, served and made current: the main host's script. */
async function current(r: Room) {
  await seed();
  const published = await api(r.owner, "POST", `/v1/workspaces/${r.id}/demo/revisions`, { default_branch_commit: COMMIT });
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  const revision = published.body.revision_id as string;
  await alarmPass(stub(r.id));
  expect((await all(r.id, "SELECT state FROM demo_revision WHERE id = ?", revision))[0].state).toBe("served");
  expect((await api(r.owner, "POST", `/v1/workspaces/${r.id}/demo/revisions/${revision}/current`)).status).toBe(200);
  await alarmPass(stub(r.id));
  const [config] = await all(r.id, "SELECT main_label, current_revision_id FROM demo_config");
  expect(config.current_revision_id).toBe(revision);
  return { revision, script: `${config.main_label}.${revision}`, mainHost: `${config.main_label}.${FAKE.domain}` };
}

const gate = (r: Room) => `pvw_${createHash("sha256").update(`podster-demo-gate/v1:${r.id}`).digest("hex").slice(0, 32)}`;
const path = (r: Room) => `/v1/workspaces/${r.id}/demo-hostname`;
const ask = (r: Room, hostname: string, who: Who = r.owner) => api(who, "PUT", path(r), { hostname });
const requestRow = (r: Room, role = "demo") => inRoom(r.id, (sql) => sql.exec("SELECT id, hostname, role, state, open, end_reason FROM hostname_request WHERE role = ? ORDER BY requested_at DESC, id DESC LIMIT 1", role).toArray()[0] ?? null);
const hostRow = (r: Room, name: string) => inRoom(r.id, (sql) => sql.exec("SELECT open, applied_value, confirmed FROM demo_custom_host WHERE host = ?", name).toArray()[0] ?? null);
const fault = (body: unknown) => fetch(`https://${FAKE.control}/fault`, { method: "POST", body: JSON.stringify(body) });
const setAccess = async (r: Room, access: "room" | "public") => {
  const version = (await api(r.owner, "GET", `/v1/workspaces/${r.id}/demo`)).body.version;
  expect((await api(r.owner, "PUT", `/v1/workspaces/${r.id}/demo/access`, { version, access })).status).toBe(200);
};
const events = (r: Room) => all(r.id, "SELECT type FROM event WHERE type LIKE 'demo_hostname.%' ORDER BY seq").then((found) => found.map((e: any) => e.type));
/** The hostname job's turn made due now, and one pass of the room's alarm (as preview-hostname.spec.ts's `step`). */
const step = async (r: Room) => {
  await inRoom(r.id, (sql) => sql.exec("UPDATE hostname_request SET checked_at = min(updated_at - 61000, ?) WHERE checked_at IS NOT NULL", Date.now() - 7 * 3600_000));
  await inRoom(r.id, (sql) => sql.exec("UPDATE demo_custom_host SET next_at = NULL"));
  await alarmPass(stub(r.id));
};
/** Moves the custom hostname's create, last delete and first read of gone eleven minutes back, so a read of gone counts. */
const aged = (r: Room) => inRoom(r.id, (sql) => sql.exec("UPDATE hostname_provider SET create_sent_at = create_sent_at - 660000, deleted_at = deleted_at - 660000, first_gone_at = first_gone_at - 660000"));

/** The room's Demo current, and its custom hostname proved, claimed, made at Cloudflare, `active`, routed and written. */
async function routed(r: Room) {
  const demo = await current(r);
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
  return { ...demo, name };
}
/** The long end, after a claim was set ending: told at the object, read, deleted, read gone twice ten minutes apart, freed. */
async function longEnd(r: Room, name: string) {
  await step(r);
  await step(r);
  await aged(r);
  await step(r);
  await aged(r);
  await step(r);
  await step(r);
  expect(await inClaim(name, (sql) => sql.exec("SELECT count(*) AS n FROM claim WHERE held = 1").one().n)).toBe(0);
}

const fromB64url = (text: string) => Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4)), (c) => c.charCodeAt(0));
async function claimsOf(token: string) {
  const [payload, signature] = token.split(".");
  expect(await crypto.subtle.verify("Ed25519", ticketKey, fromB64url(signature), new TextEncoder().encode(`podster-preview-token/v1.${payload}`))).toBe(true);
  return JSON.parse(new TextDecoder().decode(fromB64url(payload)));
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  ticketKey = await crypto.subtle.importKey("raw", fromB64url(BINDINGS.TEST_PREVIEW_TICKET_PUBLIC), { name: "Ed25519" }, false, ["verify"]);
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});
afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});

describe("the custom Demo hostname's routes (issue 979, slice G6)", () => {
  it("answer as paths nobody defined while DESIGN_DEMOS is off", async () => {
    const r = await switchedOn(() => room());
    for (const [method, sub] of [["GET", ""], ["PUT", ""], ["DELETE", ""], ["POST", "/check"]]) {
      expect((await api(r.owner, method, `${path(r)}${sub}`, { hostname: newName() })).code, `${method}${sub}`).toBe("not_found");
    }
  });

  it("are the owner's alone, as a person: an admin, a member and every agent are refused, whatever role is stored", () => switchedOn(async () => {
    const r = await room();
    for (const who of [r.admin, r.member, r.agent]) {
      expect((await api(who, "GET", path(r))).code).toBe("not_allowed");
      expect((await ask(r, newName(), who)).code).toBe("not_allowed");
      // Closed bodies (architect 2026-12-13): the same answer with a field it doesn't take.
      expect((await api(who, "PUT", path(r), { hostname: newName(), role: "demo" })).code).toBe("not_allowed");
      expect((await api(who, "DELETE", path(r))).code).toBe("not_allowed");
      expect((await api(who, "POST", `${path(r)}/check`)).code).toBe("not_allowed");
    }
    expect((await api(r.owner, "GET", path(r))).body).toEqual({ request: null });
    expect(await requestRow(r)).toBeNull();
  }));

  it("refuse an ask or a check while Design is off, after who; removing still works; Ship off and release off never gate it", () => switchedOn(async () => {
    const r = await room();
    // Ship off, and release never switched on for this deployment: the Demo's name is still asked for.
    await inRoom(r.id, (sql) => sql.exec("INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1) ON CONFLICT (singleton) DO UPDATE SET enabled = 0", r.owner.id));
    const name = newName();
    const asked = await ask(r, name);
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(asked.body.request).toMatchObject({ hostname: name, state: "pending", setup_status: "proof_pending", requested_by: r.owner.id });
    expect(await requestRow(r)).toMatchObject({ role: "demo", state: "pending", open: 1 });
    expect(await all(r.id, "SELECT role FROM custom_hostname_role")).toEqual([{ role: "demo" }]);
    // A pending name the room hasn't proved is never shown to the Demo's viewers, the owner included (review L5).
    for (const who of [r.owner, r.member]) expect((await api(who, "GET", `/v1/workspaces/${r.id}/demo`)).body.custom_hostname).toBeNull();
    const version = (await api(r.owner, "GET", `/v1/workspaces/${r.id}`)).body.policy_version;
    expect((await api(r.owner, "PUT", `/v1/workspaces/${r.id}/design/settings`, { policy_version: version, enabled: false })).status).toBe(200);
    expect((await ask(r, newName())).code).toBe("design_off");
    // A field it doesn't take is asked after Design's switch (closed bodies, 2026-12-13).
    expect((await api(r.owner, "PUT", path(r), { hostname: newName(), role: "demo" })).code).toBe("design_off");
    expect((await api(r.owner, "POST", `${path(r)}/check`)).code).toBe("design_off");
    expect((await ask(r, newName(), r.admin)).code).toBe("not_allowed");
    const removed = await api(r.owner, "DELETE", path(r));
    expect(removed.status).toBe(200);
    expect(await requestRow(r)).toMatchObject({ state: "ended", end_reason: "hostname_unmapped" });
    expect(await events(r)).toEqual(["demo_hostname.requested", "demo_hostname.removed"]);
    // Events and their audit carry IDs and codes only.
    expect(JSON.stringify(await all(r.id, "SELECT * FROM event")) + JSON.stringify(await all(r.id, "SELECT * FROM audit_event"))).not.toContain(name);
  }));

  it("keep one name to one claim: a name the room holds for its app or its preview is refused, and one Demo name a room", () => switchedOn(async () => {
    const r = await room();
    const taken = newName();
    await inRoom(r.id, (sql) => sql.exec(
      "INSERT INTO hostname_request (id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, updated_at) VALUES ('hnr_00000000000000000000000000000001', ?, 'pending', 'production', 1, ?, 0, ?, ?, ?, ?)",
      taken, "0".repeat(64), r.owner.id, Date.now(), Date.now() + 3_600_000, Date.now()));
    expect((await ask(r, taken)).code).toBe("hostname_unavailable");
    // Closed bodies (architect 2026-12-13): a field it doesn't name is asked after what the room answers, so a name the
    // room holds is refused the same with one.
    expect((await api(r.owner, "PUT", path(r), { hostname: taken, role: "demo" })).code).toBe("hostname_unavailable");
    expect((await ask(r, "x.podster.site")).code).toBe("hostname_reserved");
    const before = (await all(r.id, "SELECT count(*) AS n FROM hostname_request"))[0].n;
    expect((await api(r.owner, "PUT", path(r), { hostname: newName(), role: "production" })).code).toBe("invalid_argument");
    expect((await all(r.id, "SELECT count(*) AS n FROM hostname_request"))[0].n).toBe(before);
    expect((await ask(r, newName())).status).toBe(200);
    expect((await ask(r, newName())).code).toBe("hostname_limit");
    expect((await api(r.owner, "PUT", path(r), { hostname: newName(), role: "production" })).code).toBe("hostname_limit");
  }));
});

describe("serving on a custom Demo hostname (slice G6)", () => {
  it("is proved and claimed with release off, and serves the main host's revision behind the same gate and epoch", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 1, confirmed: 1 });
    const value = `demo:room:${gate(r)}:0:${demo.script}@${demo.name}`;
    expect((await entries())[demo.name]).toBe(value);
    expect((await entries())[demo.mainHost]).toBe(`demo:room:${gate(r)}:0:${demo.script}`);
    expect((await api(r.owner, "GET", path(r))).body.request).toMatchObject({ hostname: demo.name, setup_status: "active", provider_status: "active" });
    expect(await events(r)).toEqual(["demo_hostname.requested", "demo_hostname.claimed"]);
    // Viewers see its name and setup status only; the owner's read has the rest.
    const read = (await api(r.member, "GET", `/v1/workspaces/${r.id}/demo`)).body;
    expect(read.custom_hostname).toEqual({ hostname: demo.name, setup_status: "active" });
    // Public: the name opens as the main host does. Room only again: the epoch rises on both.
    const version = read.version as number;
    expect((await api(r.owner, "PUT", `/v1/workspaces/${r.id}/demo/access`, { version, access: "public" })).status).toBe(200);
    await step(r);
    await step(r);
    expect((await entries())[demo.name]).toBe(`demo:open:${gate(r)}:0:${demo.script}@${demo.name}`);
    const visibility = (await api(r.owner, "GET", `/v1/workspaces/${r.id}/visibility`)).body;
    expect(visibility.public_demos).toEqual([{ version: version + 1, host: demo.mainHost, custom_hostname: demo.name }]);
    expect((await api(r.owner, "PUT", `/v1/workspaces/${r.id}/demo/access`, { version: version + 1, access: "room" })).status).toBe(200);
    await step(r);
    await step(r);
    expect((await entries())[demo.name]).toBe(`demo:room:${gate(r)}:1:${demo.script}@${demo.name}`);
    expect((await entries())[demo.mainHost]).toBe(`demo:room:${gate(r)}:1:${demo.script}`);
  }));

  it("gives a member a ticket bound to the name, and nobody else one", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    const st = createHash("sha256").update(crypto.getRandomValues(new Uint8Array(32))).digest("base64url");
    const granted = await api(r.member, "POST", "/v1/preview-access", { host: demo.name, st, r: "/" });
    expect(granted.status, JSON.stringify(granted.body)).toBe(200);
    const [before, fragment] = (granted.body.redirect as string).split("#");
    expect(before).toBe(`https://${demo.name}/__podster/enter`);
    const params = new URLSearchParams(fragment);
    expect(await claimsOf(params.get("t")!)).toMatchObject({ typ: "ticket", aud: demo.name, pvw: gate(r), ep: 0, st });
    expect(await claimsOf(params.get("s")!)).toMatchObject({ typ: "session", aud: demo.name, pvw: gate(r) });
    expect((await api({ id: "per_dh_outsider", org: "org_dh_other" }, "POST", "/v1/preview-access", { host: demo.name, st, r: "/" })).code).toBe("preview_access_refused");
    expect((await api(r.agent, "POST", "/v1/preview-access", { host: demo.name, st, r: "/" })).code).toBe("not_allowed");
    // Retiring the current revision leaves the name nothing to serve: its entry goes, and so does a ticket.
    expect((await api(r.owner, "POST", `/v1/workspaces/${r.id}/demo/revisions/${demo.revision}/retire`)).status).toBe(200);
    await step(r);
    await step(r);
    expect((await entries())[demo.name]).toBeUndefined();
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 1, applied_value: null, confirmed: 1 });
    expect((await api(r.member, "POST", "/v1/preview-access", { host: demo.name, st, r: "/" })).code).toBe("preview_access_refused");
  }, ["test_design_demos_on", "test_releases_on", "test_previews_on"]));
});

describe("the custom Demo host's applier (the security review of PR 1080)", () => {
  it("narrows or removes the entry while the hostname's object can't be read, and never widens it then (M1)", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    await setAccess(r, "public");
    await step(r);
    await step(r);
    expect((await entries())[demo.name]).toBe(`demo:open:${gate(r)}:0:${demo.script}@${demo.name}`);
    // The object can't be read from here on.
    await inRoom(r.id, (sql) => sql.exec("CREATE TABLE test_claim_object_unread (x INTEGER)"));
    // Back to Room only, its epoch up: narrowed at once.
    await setAccess(r, "room");
    await step(r);
    await step(r);
    expect((await entries())[demo.name]).toBe(`demo:room:${gate(r)}:1:${demo.script}@${demo.name}`);
    // Public again would serve more: it waits for the object, and the name stays Room only.
    await setAccess(r, "public");
    await step(r);
    await step(r);
    expect((await entries())[demo.name]).toBe(`demo:room:${gate(r)}:1:${demo.script}@${demo.name}`);
    // Nothing was sent: the row still holds the narrowed entry it confirmed, and the wider one stays owed.
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 1, confirmed: 1, applied_value: `demo:room:${gate(r)}:1:${demo.script}@${demo.name}` });
    // Removed: the entry goes whatever the object says.
    expect((await api(r.owner, "DELETE", path(r))).status).toBe(200);
    await step(r);
    expect((await entries())[demo.name]).toBeUndefined();
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 0, applied_value: null, confirmed: 1 });
  }));

  it("counts a write as made only when a read back finds it, and tries again until it does (L3)", () => switchedOn(async () => {
    const r = await room();
    const demo = await current(r);
    const name = newName();
    const asked = await ask(r, name);
    await answerWith(name, asked.body.request.challenge_value);
    await step(r);
    await step(r);
    await setAtCloudflare(name, "active");
    // The first read back after the write answers as if nothing were there.
    await fault({ op: "entry.get", times: 1, stale: true });
    await step(r);
    expect(await hostRow(r, name)).toMatchObject({ open: 1, confirmed: 0 });
    // Not confirmed, so the claim's end would still wait on it; the next pass writes it again and reads it back.
    expect(await inRoom(r.id, (sql) => sql.exec("SELECT 1 FROM demo_custom_host WHERE host = ? AND confirmed = 1", name).toArray().length)).toBe(0);
    await step(r);
    expect(await hostRow(r, name)).toMatchObject({ open: 1, confirmed: 1, applied_value: `demo:room:${gate(r)}:0:${demo.script}@${name}` });
    expect((await entries())[name]).toBe(`demo:room:${gate(r)}:0:${demo.script}@${name}`);
    // A delete the provider refused isn't gone either, and the claim isn't freed until it is.
    expect((await api(r.owner, "DELETE", path(r))).status).toBe(200);
    await fault({ op: "entry.delete", times: 1, status: 500 });
    await step(r);
    expect(await hostRow(r, name)).toMatchObject({ open: 0, applied_value: null, confirmed: 0 });
    expect((await entries())[name]).toBeDefined();
    await step(r);
    expect((await entries())[name]).toBeUndefined();
    expect(await hostRow(r, name)).toMatchObject({ open: 0, applied_value: null, confirmed: 1 });
  }));
});

// --- the 5-minute reconcile and the marker (G6 decision 8) ----------------------------------------------------------
const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inModeration = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
/** One 5-minute pass of the serve-entry reconcile, as the scheduled handler runs it. */
const reconcile = async () => {
  await BINDINGS.DB.prepare("CREATE TABLE IF NOT EXISTS test_releases_setting (value TEXT)").run();
  await BINDINGS.DB.prepare("INSERT INTO test_releases_setting (value) VALUES ('true')").run();
  try {
    await inModeration((sql) => sql.exec("DELETE FROM reconcile_pass"));
    return (await (await moderation().fetch("https://do/reconcile/entries", { method: "POST" })).json()) as any;
  } finally {
    await BINDINGS.DB.prepare("DROP TABLE test_releases_setting").run();
  }
};
const findingsFor = (subject: string) => inModeration((sql) => sql.exec("SELECT code FROM takedown_finding WHERE subject = ? ORDER BY code", subject).toArray().map((row: any) => row.code as string));
const seedEntry = (host: string, value: string) => fetch(`https://${FAKE.control}/seed`, { method: "POST", body: JSON.stringify({ entries: { [host]: value } }) });
const markerRow = (r: Room, name: string) => inRoom(r.id, (sql) => sql.exec("SELECT value, served_at, set_back_until, set_backs, last_code FROM demo_custom_marker WHERE host = ?", name).toArray()[0] ?? null);
const clockAt = (r: Room, at: number) => inRoom(r.id, (sql) => sql.exec("UPDATE test_release_clock SET now = ?", at));
const markerServe = (host: string, body: { status?: number; body?: string }) => fetch(`https://${FAKE.control}/marker-serve?host=${host}`, { method: "POST", body: JSON.stringify(body) });
const markerTokens = async (host: string) => ((await (await fetch(`https://${FAKE.control}/marker-tokens?host=${host}`)).json()) as { markerTokens: string[] }).markerTokens;

describe("the custom Demo host's reconcile (G6 decision 8)", () => {
  it("leaves an entry the room confirmed, narrows a drifted wider one at once, even while the object can't be read, and tells nothing of it", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    const value = `demo:room:${gate(r)}:0:${demo.script}@${demo.name}`;
    expect(await reconcile()).toMatchObject({ code: "ok" });
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 1, confirmed: 1, applied_value: value });
    // Something other than its applier opened the name to anyone with the link.
    await seedEntry(demo.name, `demo:open:${gate(r)}:0:${demo.script}@${demo.name}`);
    await reconcile();
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 1, confirmed: 0 });
    // Narrowing back to what the room confirmed never waits on the hostname's object (M1).
    await inRoom(r.id, (sql) => sql.exec("CREATE TABLE test_claim_object_unread (x INTEGER)"));
    await step(r);
    expect((await entries())[demo.name]).toBe(value);
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 1, confirmed: 1, applied_value: value });
    expect(await findingsFor(demo.name)).toEqual([]);
  }));

  it("never widens a drifted entry while the object can't be read, and writes it once routing's checks hold (M1)", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    await setAccess(r, "public");
    await step(r);
    await step(r);
    const open = `demo:open:${gate(r)}:0:${demo.script}@${demo.name}`;
    expect((await entries())[demo.name]).toBe(open);
    // Drifted to something that isn't the Demo's at all: the production form is asked of the room, and the Demo answers.
    await seedEntry(demo.name, `${demo.script}@${demo.name}`);
    await reconcile();
    expect(await hostRow(r, demo.name)).toMatchObject({ confirmed: 0 });
    await inRoom(r.id, (sql) => sql.exec("CREATE TABLE test_claim_object_unread (x INTEGER)"));
    await step(r);
    // Open may serve more than the drifted value: it waits, and nothing is written.
    expect((await entries())[demo.name]).toBe(`${demo.script}@${demo.name}`);
    await inRoom(r.id, (sql) => sql.exec("DROP TABLE test_claim_object_unread"));
    await step(r);
    expect((await entries())[demo.name]).toBe(open);
    expect(await hostRow(r, demo.name)).toMatchObject({ confirmed: 1, applied_value: open });
  }));

  it("removes a drifted entry where the room wants none", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    expect((await api(r.owner, "POST", `/v1/workspaces/${r.id}/demo/revisions/${demo.revision}/retire`)).status).toBe(200);
    await step(r);
    await step(r);
    expect((await entries())[demo.name]).toBeUndefined();
    // Written back by something else while the room serves nothing there.
    await seedEntry(demo.name, `demo:room:${gate(r)}:0:${demo.script}@${demo.name}`);
    await reconcile();
    expect(await hostRow(r, demo.name)).toMatchObject({ applied_value: null, confirmed: 0 });
    await inRoom(r.id, (sql) => sql.exec("CREATE TABLE test_claim_object_unread (x INTEGER)"));
    await step(r);
    expect((await entries())[demo.name]).toBeUndefined();
    expect(await hostRow(r, demo.name)).toMatchObject({ applied_value: null, confirmed: 1 });
  }));

  it("cleans a stale claim: the object's claim isn't live, so the room closes the host and its applier takes the entry down", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    await inClaim(demo.name, (sql) => sql.exec("UPDATE claim SET state = 'ending' WHERE held = 1"));
    await reconcile();
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 0 });
    await inRoom(r.id, (sql) => sql.exec("CREATE TABLE test_claim_object_unread (x INTEGER)"));
    await inRoom(r.id, (sql) => sql.exec("UPDATE demo_custom_host SET next_at = NULL"));
    await alarmPass(stub(r.id));
    expect((await entries())[demo.name]).toBeUndefined();
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 0, applied_value: null, confirmed: 1 });
  }));

  it("cleans an entry whose object holds no claim at all: told to operators, and the room its script names closes the host", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    await inClaim(demo.name, (sql) => sql.exec("DELETE FROM claim"));
    await reconcile();
    expect(await findingsFor(demo.name)).toEqual(["custom_entry_without_claim"]);
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 0 });
    await inRoom(r.id, (sql) => sql.exec("CREATE TABLE test_claim_object_unread (x INTEGER)"));
    await inRoom(r.id, (sql) => sql.exec("UPDATE demo_custom_host SET next_at = NULL"));
    await alarmPass(stub(r.id));
    expect((await entries())[demo.name]).toBeUndefined();
    // Logs and events never name the host.
    expect(JSON.stringify(await all(r.id, "SELECT * FROM event"))).not.toContain(demo.name);
  }));
});

describe("the custom Demo host's marker (G6 decision 8)", () => {
  it("is fetched through the name at once, with a marker token for that name and the room's gate, and records it served", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    const value = `demo:room:${gate(r)}:0:${demo.script}@${demo.name}`;
    expect(await markerRow(r, demo.name)).toMatchObject({ value, served_at: T, set_back_until: null, set_backs: 0, last_code: null });
    const [token] = await markerTokens(demo.name);
    expect(await claimsOf(token)).toMatchObject({ typ: "marker", aud: demo.name, pvw: gate(r), ep: 0 });
  }));

  it("sets the name back when its marker doesn't come back within the wait, takes the entry down, and writes it again after the wait", () => switchedOn(async () => {
    const r = await room();
    const demo = await current(r);
    const name = newName();
    const asked = await ask(r, name);
    await answerWith(name, asked.body.request.challenge_value);
    await step(r);
    await step(r);
    // Something else answers at the name.
    await markerServe(name, { status: 404 });
    await setAtCloudflare(name, "active");
    await step(r);
    const value = `demo:room:${gate(r)}:0:${demo.script}@${name}`;
    expect((await entries())[name]).toBe(value);
    expect(await markerRow(r, name)).toMatchObject({ value, served_at: null, last_code: "custom_marker_awaiting" });
    // Within the wait: fetched again, still waiting.
    await clockAt(r, T + 10_000);
    await step(r);
    expect(await markerRow(r, name)).toMatchObject({ served_at: null, set_back_until: null, last_code: "custom_marker_awaiting" });
    // The wait's end: set back, and the entry goes at once, even while the object can't be read.
    await clockAt(r, T + 30_000);
    await step(r);
    expect(await markerRow(r, name)).toMatchObject({ set_back_until: T + 90_000, set_backs: 1, last_code: "custom_marker_missing" });
    await inRoom(r.id, (sql) => sql.exec("CREATE TABLE test_claim_object_unread (x INTEGER)"));
    await step(r);
    expect((await entries())[name]).toBeUndefined();
    expect(await hostRow(r, name)).toMatchObject({ open: 1, applied_value: null, confirmed: 1 });
    await inRoom(r.id, (sql) => sql.exec("DROP TABLE test_claim_object_unread"));
    // Nothing is written again until the wait is over.
    await clockAt(r, T + 89_999);
    await step(r);
    expect((await entries())[name]).toBeUndefined();
    // Then it is, through routing's checks, and its marker is checked afresh: this time it comes back.
    await markerServe(name, {});
    await clockAt(r, T + 90_000);
    await step(r);
    expect((await entries())[name]).toBe(value);
    expect(await markerRow(r, name)).toMatchObject({ value, served_at: T + 90_000, set_back_until: null, set_backs: 0, last_code: null });
  }));

  it("checks the marker afresh when a closed name is opened again with the same entry (review of PR 1100)", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    const value = `demo:room:${gate(r)}:0:${demo.script}@${demo.name}`;
    expect(await markerRow(r, demo.name)).toMatchObject({ value, served_at: T });
    // The object's claim stops being live: the reconcile closes the name, and its entry goes.
    await inClaim(demo.name, (sql) => sql.exec("UPDATE claim SET state = 'ending' WHERE held = 1"));
    await reconcile();
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 0 });
    expect(await markerRow(r, demo.name)).toMatchObject({ served_at: null });
    await step(r);
    expect((await entries())[demo.name]).toBeUndefined();
    // Live again, and something else now answers at the name: routing opens it, the same entry is written, and the
    // marker is fetched afresh rather than taken as still served.
    await inClaim(demo.name, (sql) => sql.exec("UPDATE claim SET state = 'live' WHERE held = 1"));
    await markerServe(demo.name, { status: 404 });
    await clockAt(r, T + 1_000);
    await step(r);
    await step(r);
    expect((await entries())[demo.name]).toBe(value);
    expect(await markerRow(r, demo.name)).toMatchObject({ value, served_at: null, last_code: "custom_marker_awaiting" });
    // And once it answers with the revision's marker again, it is served.
    await markerServe(demo.name, {});
    await clockAt(r, T + 10_000);
    await step(r);
    expect(await markerRow(r, demo.name)).toMatchObject({ value, served_at: T + 10_000 });
  }));

  it("records nothing for a name that moved while its fetch was out", () => switchedOn(async () => {
    const r = await room();
    await current(r);
    const name = newName();
    const asked = await ask(r, name);
    await answerWith(name, asked.body.request.challenge_value);
    await step(r);
    await step(r);
    await markerServe(name, { status: 404 });
    await setAtCloudflare(name, "active");
    await step(r);
    expect(await markerRow(r, name)).toMatchObject({ served_at: null });
    // Removed, so the host closes and its entry goes: the marker's wait running out after that sets nothing back.
    expect((await api(r.owner, "DELETE", path(r))).status).toBe(200);
    await step(r);
    expect((await entries())[name]).toBeUndefined();
    await clockAt(r, T + 30_000);
    await step(r);
    expect(await markerRow(r, name)).toMatchObject({ served_at: null, set_back_until: null, set_backs: 0 });
  }));
});

describe("taking a custom Demo hostname down (slice G6)", () => {
  it("on removal: stops serving at once, deletes the name at Cloudflare, and frees the claim only once the entry is gone", () => switchedOn(async () => {
    const r = await room();
    const demo = await routed(r);
    const removed = await api(r.owner, "DELETE", path(r));
    expect(removed.body.request).toMatchObject({ state: "ending" });
    expect(await hostRow(r, demo.name)).toMatchObject({ open: 0 });
    await longEnd(r, demo.name);
    expect((await entries())[demo.name]).toBeUndefined();
    expect((await entries())[demo.mainHost]).toBeDefined();
    expect((await cloudflare(demo.name)).calls).toContain("delete");
    expect(await requestRow(r)).toMatchObject({ state: "ended", open: null, end_reason: "hostname_unmapped" });
    expect((await events(r)).slice(-2)).toEqual(["demo_hostname.removed", "demo_hostname.ended"]);
  }));

  for (const how of ["archive", "delete", "suspend room", "suspend label", "suspend host"] as const) {
    it(`when the room is taken down (${how}): the claim ends the long way and the entry goes`, () => switchedOn(async () => {
      const r = await room();
      const demo = await routed(r);
      if (how === "archive" || how === "delete") {
        const version = (await api(r.owner, "GET", `/v1/workspaces/${r.id}`)).body.policy_version;
        const body = how === "archive" ? { policy_version: version } : { policy_version: version, confirm_name: "Demo hostname" };
        const done = await api(r.owner, "POST", `/v1/workspaces/${r.id}/${how}`, body);
        expect(done.status, JSON.stringify(done.body)).toBe(200);
      } else if (how === "suspend room") {
        const handle = `pub_${crypto.randomUUID().replace(/-/g, "")}`;
        await inRoom(r.id, (sql) => sql.exec("UPDATE workspace SET visibility = 'public', public_handle = ?, published_at = 1", handle));
        await BINDINGS.DB.prepare("INSERT INTO public_workroom_index (workspace_id, public_handle, published_at, resolvable, listed, updated_seq) VALUES (?, ?, 1, 1, 1, 1)").bind(r.id, handle).run();
        const suspended = await api(OPERATOR, "POST", `/v1/moderation/rooms/${handle}/suspend`, { reason: "abuse" });
        expect([suspended.status, suspended.code]).toEqual([200, undefined]);
      } else if (how === "suspend label") {
        const label = demo.mainHost.split(".")[0];
        expect((await api(OPERATOR, "POST", `/v1/moderation/apps/${label}/suspend`, { reason: "abuse" })).status).toBe(200);
      } else {
        expect((await api(OPERATOR, "POST", `/v1/moderation/app-hosts/${demo.name}/suspend`, { reason: "abuse" })).status).toBe(200);
        // The hostname's object tells the room, which closes the host in that notice's transaction.
        await alarmPass(claimOf(demo.name));
      }
      const request = await requestRow(r);
      expect(request.state, how).toBe("ending");
      expect(request.end_reason, how).toBe(how === "suspend host" ? "hostname_suspended" : "hostname_unpublished");
      expect(await hostRow(r, demo.name)).toMatchObject({ open: 0 });
      await longEnd(r, demo.name);
      expect((await entries())[demo.name], how).toBeUndefined();
      expect(await requestRow(r), how).toMatchObject({ state: "ended", open: null });
    }));
  }
});

describe("the room step for the Demo role (step 119)", () => {
  it("admits demo in both role checks and keeps every request and role as it was", async () => {
    const r = await switchedOn(() => room());
    const step = roomStep("demo_hostname");
    await inRoom(r.id, (sql) => {
      sql.exec("INSERT INTO hostname_request (id, hostname, state, role, open, challenge, generation, requested_by, requested_at, expires_at, updated_at) VALUES ('hnr_00000000000000000000000000000002', 'kept.example.org', 'pending', 'preview', 1, ?, 3, ?, 5, 6, 7)", "1".repeat(64), r.owner.id);
      sql.exec("INSERT INTO custom_hostname_role (request_id, role) VALUES ('hnr_00000000000000000000000000000002', 'preview')");
      rewindTo(sql, step);
    });
    await api(r.owner, "GET", `/v1/workspaces/${r.id}`);
    expect(await all(r.id, "SELECT id, hostname, state, role, open, generation FROM hostname_request")).toEqual([{ id: "hnr_00000000000000000000000000000002", hostname: "kept.example.org", state: "pending", role: "preview", open: 1, generation: 3 }]);
    expect(await all(r.id, "SELECT role FROM custom_hostname_role")).toEqual([{ role: "preview" }]);
    await inRoom(r.id, (sql) => {
      sql.exec("UPDATE hostname_request SET role = 'demo' WHERE id = 'hnr_00000000000000000000000000000002'");
      sql.exec("UPDATE custom_hostname_role SET role = 'demo'");
      expect(() => sql.exec("UPDATE custom_hostname_role SET role = 'other'")).toThrow();
      expect(() => sql.exec("UPDATE hostname_request SET role = 'Demo'")).toThrow();
    });
  });
});
