import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm";

// Issue 892's storage cap (decision 279, question 2; docs/spec/MANAGED-SERVICES.md section 6; the architect's ruling 88 of
// 2026-12-08), against D1's stand-in (`fake-stores.ts`) and the serve entries' stand-in (`fake-content.ts`). What these show:
//   - The room's job reads each made service database's size from D1's own metadata, by its ID, with the D1 credential
//     alone: one `GET` of the database, never a query. Hourly; a read that decides nothing keeps the last size.
//   - At 500 MB the label's storage-cap key is written to the serve entries' namespace with the routing credential, and
//     removed once nothing of that environment is at the cap: a database shrunk, deleted, or its label retired. Production
//     and the preview are told apart, each by its own label.
//   - People read each database's size; agents never do.
//   - With `APP_SERVICES` off nothing is asked of D1 or written to the namespace.
// A key write whose answer isn't confirmed is tried again (`podster_core::app_storage::flag_step`, core's tests): faulting
// the shared serve entries' stand-in here could take another spec file's call. The content Worker's refusal of a write
// while the key is there is apps/content's (`handle.test.ts`). These run inside
// `app-store.spec.ts`, which owns D1's stand-in and resets it. SVC-09 counts only once it has run against staging.

const BINDINGS = env as any;
const FAKE = JSON.parse(BINDINGS.TEST_FAKE_CONTENT) as { routingToken: string; control: string };
type Who = { id: string; org: string; kind?: "person" | "agent" };
const T = 1_950_000_000_000;
const HOUR = 60 * 60 * 1000;
const CAP = 500_000_000;
let key: any;

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: [who.org], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}
let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `svc-size-${++counter}-${crypto.randomUUID()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (id: string, query: string, ...values: unknown[]) => inRoom(id, (sql) => sql.exec(query, ...values).toArray()) as Promise<any[]>;

async function switchedOn<T>(run: () => Promise<T>, { services = true } = {}): Promise<T> {
  const tables = ["test_releases_on", ...(services ? ["test_app_services_on"] : [])];
  for (const table of tables) await BINDINGS.DB.prepare(`CREATE TABLE IF NOT EXISTS ${table} (x INTEGER)`).run();
  try { return await run(); } finally { for (const table of tables) await BINDINGS.DB.prepare(`DROP TABLE IF EXISTS ${table}`).run(); }
}

const stores = (path: string, body?: unknown) =>
  fetch(`https://stores-fake.example.com${path}`, { method: "POST", body: JSON.stringify(body ?? {}) }).then((res) => res.json() as Promise<any>);
/** The D1 stand-in's calls but the creates the make step sent while a test set its room up. */
const d1Calls = async () => ((await stores("/state")).calls as { op: string; token: string; key: string }[]).filter((call) => call.op !== "create");
const content = (path: string, body?: unknown) =>
  fetch(`https://${FAKE.control}${path}`, { method: "POST", body: JSON.stringify(body ?? {}) }).then((res) => res.json() as Promise<any>);
/** The serve entries' stand-in: the storage-cap keys of these labels, as written. */
const keysOf = async (...labels: string[]) => {
  const entries = (await content("/state")).entries as Record<string, string>;
  return Object.fromEntries(labels.map((label) => [label, entries[`_full:${label}`] ?? null]));
};
/** The calls the serve entries' stand-in saw for these labels' keys. */
const keyCalls = async (...labels: string[]) =>
  ((await content("/state")).calls as { op: string; name: string; status: number }[])
    .filter((call) => labels.some((label) => call.name === `_full:${label}`))
    .map((call) => [call.op, call.name, call.status]);

type Room = { id: string; owner: Who; label: string; preview: string };
let rooms = 0;
const made: string[] = [];
const freshLabel = (tag: string) => `${tag}${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;

/** A room with a current label, a current preview slot, one service, `ORDERS`, its own ledger, and the release clock at `T`. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_svcsize_${n}`;
  const owner: Who = { id: `per_svcsize_owner_${n}`, org };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Managed services" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const label = freshLabel("zp");
  const preview = freshLabel("zv");
  const ledger = `svc_ledger_size_${n}_${crypto.randomUUID()}`;
  // The deployment's stores counted, as a whole store walk says (ruling 117, F-2): reservations decide by the limits.
  await BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(ledger)).fetch("https://principal/internal/service-ledger-stores-counted", { method: "POST", body: JSON.stringify({ walk: 1 }) });
  await BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(ledger)).fetch("https://principal/internal/service-ledger-listed-stores", { method: "POST", body: JSON.stringify({ names: [] }) });
  await inRoom(id, (sql) => {
    sql.exec("CREATE TABLE test_service_ledger (name TEXT)");
    sql.exec("INSERT INTO test_service_ledger (name) VALUES (?)", ledger);
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
    sql.exec("CREATE TABLE test_service_size_on (x INTEGER)");
    sql.exec("INSERT INTO app_label (label, current, created_at) VALUES (?, 1, 1)", label);
    sql.exec("INSERT INTO preview_slot (id, label, current, created_at, updated_at) VALUES (?, ?, 1, 1, 1)", `pvw_${crypto.randomUUID().replace(/-/g, "")}`, preview);
  });
  await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, ?, 1)").bind(label, id).run();
  const added = await switchedOn(() => api(owner, "POST", `/v1/workspaces/${id}/app-services`, { binding: "ORDERS", kind: "d1", expected_version: 0 }));
  expect(added.status).toBe(200);
  return { id, owner, label, preview };
}

const make = (r: Room, environment: string) =>
  switchedOn(() => stub(r.id).fetch("https://do/internal/test-app-service-make", { method: "POST", body: JSON.stringify({ binding: "ORDERS", environment }) }).then((res: Response) => res.json() as Promise<any>));
const dbOf = async (r: Room, environment: string) =>
  (await all(r.id, "SELECT resource_id FROM app_service_resource WHERE environment = ? AND state = 'made'", environment))[0].resource_id as string;
const size = (uuid: string, file_size: unknown) => stores("/size", { uuid, file_size });
async function pass(r: Room, now: number, { services = true } = {}) {
  await inRoom(r.id, (sql) => void sql.exec("UPDATE test_release_clock SET now = ?", now));
  await switchedOn(() => alarmPass(stub(r.id)), { services });
}
const sizes = (r: Room) => all(r.id, "SELECT resource_id, bytes, read_at, next_at, attempts FROM app_service_size ORDER BY resource_id");
const flags = (r: Room) => all(r.id, "SELECT label, wanted, written, attempts FROM app_storage_flag ORDER BY label");
const read = (r: Room, who: Who = r.owner) => switchedOn(() => api(who, "GET", `/v1/workspaces/${r.id}/app-services`));

export function appServicesSizeCases() {
  describe("the storage cap of a managed database (issue 892)", () => {
    beforeAll(async () => {
      key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
    });
    beforeEach(() => stores("/reset"));
    afterEach(async () => {
      for (const id of made.splice(0)) await alarmQuiet(stub(id));
    });

    it("reads each made database's size from D1's metadata by its ID alone, hourly, and shows it to people only", async () => {
      const r = await room();
      expect(await make(r, "production")).toEqual({ code: "made" });
      const db = await dbOf(r, "production");
      await size(db, 16_384);
      await pass(r, T);
      // One read of the database by its ID, with the D1 credential: never a query, a list or a write.
      expect((await d1Calls()).map((call) => [call.op, call.token, call.key])).toEqual([["read", "store", db]]);
      expect(await sizes(r)).toEqual([{ resource_id: db, bytes: 16_384, read_at: T, next_at: T + HOUR, attempts: 0 }]);
      // Not again within the hour.
      await pass(r, T + HOUR - 1);
      expect(await d1Calls()).toHaveLength(1);
      await size(db, 20_480);
      await pass(r, T + HOUR);
      expect(await d1Calls()).toHaveLength(2);
      expect((await sizes(r))[0]).toMatchObject({ bytes: 20_480, read_at: T + HOUR });
      // A person reads it beside the database; an agent never does.
      const whole = await read(r);
      expect(whole.body.services[0].production).toEqual({ state: "made", failure: null, storage: { bytes: 20_480, read_at: T + HOUR, full: false } });
      expect(whole.body.services[0].preview).toEqual({ state: "none", failure: null, storage: null });
      expect(whole.body.limits.database_bytes).toBe(CAP);
      // No STORE made: its sizes are null, never left out.
      expect(whole.body.store).toEqual({ production: null, preview: null });
      expect(whole.text).not.toContain(db);
      const agent: Who = { id: "agt_svcsize_member", org: "org_svcsize_agents", kind: "agent" };
      await inRoom(r.id, (sql) => {
        sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", agent.id, agent.org, r.owner.id);
        sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", agent.id, r.owner.id);
      });
      await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion({ id: "per_svcsize_registrar", org: agent.org }) }, body: JSON.stringify({ org_id: agent.org, name: agent.id }) });
      const names = await read(r, agent);
      expect(names.status, names.text).toBe(200);
      expect(names.body.services[0].production).toEqual({ state: "made", failure: null });
      expect(names.text).not.toMatch(/storage|"bytes"|read_at/);
      expect(names.body).not.toHaveProperty("store");
      // Nothing was written to the serve entries: nothing is full.
      expect(await keysOf(r.label, r.preview)).toEqual({ [r.label]: null, [r.preview]: null });
    });

    it("writes the label's key at 500 MB, so its writes are refused and reads go on, and removes it once below", async () => {
      const r = await room();
      await make(r, "production");
      const db = await dbOf(r, "production");
      await size(db, CAP - 1);
      await pass(r, T);
      expect(await keysOf(r.label)).toEqual({ [r.label]: null });
      expect(await flags(r)).toEqual([]);
      // At the cap: the key, holding exactly its value, written with the routing credential.
      await size(db, CAP);
      await pass(r, T + HOUR);
      expect(await keysOf(r.label, r.preview)).toEqual({ [r.label]: "full", [r.preview]: null });
      expect(await keyCalls(r.label)).toEqual([["entry.put", `_full:${r.label}`, 200]]);
      expect(await flags(r)).toEqual([{ label: r.label, wanted: 1, written: 1, attempts: 0 }]);
      expect((await read(r)).body.services[0].production.storage).toEqual({ bytes: CAP, read_at: T + HOUR, full: true });
      // Nothing is deleted at the cap: no delete was sent to D1.
      expect((await d1Calls()).map((call) => call.op)).toEqual(["read", "read"]);
      // Still full an hour later: nothing written again.
      await pass(r, T + 2 * HOUR);
      expect(await keyCalls(r.label)).toHaveLength(1);
      // Below the cap again: the key goes, and so does the row.
      await size(db, 1_000);
      await pass(r, T + 3 * HOUR);
      expect(await keysOf(r.label)).toEqual({ [r.label]: null });
      expect((await keyCalls(r.label)).at(-1)).toEqual(["entry.delete", `_full:${r.label}`, 200]);
      expect(await flags(r)).toEqual([]);
    });

    it("tells production and the preview apart, each by its own label", async () => {
      const r = await room();
      await make(r, "production");
      await make(r, "preview");
      await size(await dbOf(r, "preview"), CAP + 1);
      await pass(r, T);
      expect(await keysOf(r.label, r.preview)).toEqual({ [r.label]: null, [r.preview]: "full" });
      // The preview deleted: its label is no longer current, so its key goes.
      await inRoom(r.id, (sql) => void sql.exec("UPDATE preview_slot SET current = NULL, deleted_at = 2"));
      await pass(r, T + 1);
      expect(await keysOf(r.preview)).toEqual({ [r.preview]: null });
      expect(await flags(r)).toEqual([]);
    });

    it("keeps the last size, and the key, when a read decides nothing, and asks again sooner", async () => {
      const r = await room();
      await make(r, "production");
      const db = await dbOf(r, "production");
      await size(db, CAP);
      await pass(r, T);
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      for (const kind of ["lost", "otherId", "notJson", "notFoundOtherCode"]) {
        await stores("/fault", { op: "read", kind, times: 1 });
      }
      await pass(r, T + HOUR);
      expect((await sizes(r))[0]).toMatchObject({ bytes: CAP, read_at: T, attempts: 1, next_at: T + HOUR + 5_000 });
      await pass(r, T + HOUR + 5_000);
      await pass(r, T + HOUR + 15_000);
      await pass(r, T + HOUR + 35_000);
      expect((await sizes(r))[0]).toMatchObject({ bytes: CAP, read_at: T, attempts: 4 });
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      // A size that isn't a whole number of bytes decides nothing either.
      await size(db, "12288");
      await pass(r, T + HOUR + 75_000);
      expect((await sizes(r))[0]).toMatchObject({ bytes: CAP, attempts: 5 });
      // The next read that answers settles it.
      await size(db, 4_096);
      await pass(r, T + HOUR + 155_000);
      expect((await sizes(r))[0]).toMatchObject({ bytes: 4_096, read_at: T + HOUR + 155_000, attempts: 0 });
      expect(await keysOf(r.label)).toEqual({ [r.label]: null });
    });

    it("asks nothing of D1 or the namespace while APP_SERVICES is off, and a key written stays", async () => {
      const r = await room();
      await make(r, "production");
      const db = await dbOf(r, "production");
      await pass(r, T, { services: false });
      expect(await d1Calls()).toEqual([]);
      expect(await sizes(r)).toEqual([]);
      await size(db, CAP);
      await pass(r, T);
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      await size(db, 0);
      await pass(r, T + HOUR, { services: false });
      expect(await d1Calls()).toHaveLength(1);
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
    });

    it("removes the key once the full database is deleted, its label retired, or the room deleted", async () => {
      // The service deleted: its database is owed, no longer the room's to size.
      const a = await room();
      await make(a, "production");
      await size(await dbOf(a, "production"), CAP);
      await pass(a, T);
      expect(await keysOf(a.label)).toEqual({ [a.label]: "full" });
      const version = (await read(a)).body.version;
      const deleted = await switchedOn(() => api(a.owner, "POST", `/v1/workspaces/${a.id}/app-services/ORDERS/delete`, { confirm: "ORDERS", expected_version: version }));
      expect(deleted.status, deleted.text).toBe(200);
      // The answer carries the owner's 2026-11-17 words once nothing can reach the database.
      expect(deleted.body.deletions.map((d: any) => d.notice)).toEqual([
        "Your app’s data is deleted now, and nothing can read it. Cloudflare keeps a recoverable copy for up to 7 days; after that it’s gone for good.",
      ]);
      await pass(a, T + 1);
      expect(await keysOf(a.label)).toEqual({ [a.label]: null });
      expect(await sizes(a)).toEqual([]);
      // The label retired: no current label, so its key goes.
      const b = await room();
      await make(b, "production");
      await size(await dbOf(b, "production"), CAP);
      await pass(b, T);
      await inRoom(b.id, (sql) => void sql.exec("UPDATE app_label SET current = NULL, retired_at = 2"));
      await pass(b, T + 1);
      expect(await keysOf(b.label)).toEqual({ [b.label]: null });
      // The room deleted: every key goes, and the flag table is kept until then.
      const c = await room();
      await make(c, "production");
      await size(await dbOf(c, "production"), CAP);
      await pass(c, T);
      expect(await keysOf(c.label)).toEqual({ [c.label]: "full" });
      const name = (await all(c.id, "SELECT name, policy_version FROM workspace"))[0];
      const gone = await api(c.owner, "POST", `/v1/workspaces/${c.id}/delete`, { confirm_name: name.name, policy_version: name.policy_version });
      expect(gone.status, gone.text).toBe(200);
      await pass(c, T + 1);
      expect(await keysOf(c.label)).toEqual({ [c.label]: null });
      expect(await flags(c)).toEqual([]);
    });

    it("lets the owner open a 30-minute cleanup window on a full environment, once a day (ruling 93)", async () => {
      const r = await room();
      await make(r, "production");
      const db = await dbOf(r, "production");
      const cleanup = (who: Who, environment = "production", body: unknown = {}) =>
        switchedOn(() => api(who, "POST", `/v1/workspaces/${r.id}/app-storage/${environment}/cleanup`, body));
      const events = () => all(r.id, "SELECT type, actor_id, reason FROM event WHERE type = 'app.storage_cleanup_started' ORDER BY created_at");
      // Not full: nothing to clean, and nothing written.
      await size(db, CAP - 1);
      await pass(r, T);
      expect([(await cleanup(r.owner)).status, (await cleanup(r.owner)).code]).toEqual([409, "storage_not_full"]);
      // The preview has no database: not full either.
      expect((await cleanup(r.owner, "preview")).code).toBe("storage_not_full");
      expect((await cleanup(r.owner, "staging")).code).toBe("not_found");
      // Full: the key is written.
      await size(db, CAP);
      await pass(r, T + HOUR);
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      // Only the owner or an admin, as a person: a member and an agent are refused, and the body takes nothing.
      const member: Who = { id: "per_svcsize_cleanup_member", org: "org_svcsize_cleanup_member" };
      const agent: Who = { id: "agt_svcsize_cleanup", org: "org_svcsize_cleanup_agents", kind: "agent" };
      await inRoom(r.id, (sql) => {
        sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, 'member', ?, 1)", member.id, member.org, r.owner.id);
        sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'admin', ?, 1)", agent.id, agent.org, r.owner.id);
      });
      await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion({ id: "per_svcsize_cleanup_registrar", org: agent.org }) }, body: JSON.stringify({ org_id: agent.org, name: agent.id }) });
      expect((await cleanup(member)).code).toBe("not_allowed");
      expect((await cleanup(agent)).code).toBe("not_allowed");
      expect((await cleanup(r.owner, "production", { minutes: 60 })).code).toBe("invalid_argument");
      expect(await events()).toEqual([]);
      // Ship off doesn't refuse it: it publishes nothing.
      await inRoom(r.id, (sql) => void sql.exec("INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1)", r.owner.id));
      await inRoom(r.id, (sql) => void sql.exec("UPDATE test_release_clock SET now = ?", T + HOUR + 1));
      const opened = await cleanup(r.owner);
      expect(opened.status, opened.text).toBe(200);
      const window = { started_at: T + HOUR + 1, ends_at: T + HOUR + 1 + 30 * 60_000, open: true, next_start_at: T + HOUR + 1 + 24 * HOUR };
      expect(opened.body.cleanup).toEqual({ production: window, preview: null });
      expect(opened.text).not.toContain(r.label);
      // Recorded once, IDs only: the environment, never the label or a database.
      expect(await events()).toEqual([{ type: "app.storage_cleanup_started", actor_id: r.owner.id, reason: "production" }]);
      const trail = JSON.stringify(await all(r.id, "SELECT * FROM event WHERE type = 'app.storage_cleanup_started'")) + JSON.stringify(await all(r.id, "SELECT * FROM audit_event WHERE action = 'app.storage_cleanup_started'"));
      expect(trail).not.toContain(r.label);
      expect(trail).not.toContain(db);
      expect((await all(r.id, "SELECT actor_id, new_json FROM audit_event WHERE action = 'app.storage_cleanup_started'")).map((row) => [row.actor_id, JSON.parse(row.new_json)])).toEqual([
        [r.owner.id, { environment: "production", started_at: window.started_at, ends_at: window.ends_at }],
      ]);
      // The size job takes the key away: the app's writes go through.
      await pass(r, T + HOUR + 2);
      expect(await keysOf(r.label)).toEqual({ [r.label]: null });
      // Asking again inside the window answers it as it is: not extended, not recorded again.
      await inRoom(r.id, (sql) => void sql.exec("UPDATE test_release_clock SET now = ?", T + HOUR + 10 * 60_000));
      const again = await cleanup(r.owner);
      expect(again.body.cleanup.production).toEqual(window);
      expect(await events()).toHaveLength(1);
      // A member sees the window, with no control; an agent's read has none of it.
      expect((await read(r, member)).body.cleanup.production).toEqual({ ...window, open: true });
      await inRoom(r.id, (sql) => void sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", agent.id, r.owner.id));
      const names = await read(r, agent);
      expect(names.status, names.text).toBe(200);
      expect(names.body).not.toHaveProperty("cleanup");
      // At its end the sizes are read again in the same pass: still full, so the key comes back.
      const reads = (await d1Calls()).length;
      await pass(r, window.ends_at);
      expect((await d1Calls()).length).toBe(reads + 1);
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      expect((await read(r)).body.cleanup.production).toEqual({ ...window, open: false });
      // Once a day: refused until 24 hours after the start, with when.
      const soon = await cleanup(r.owner);
      expect([soon.status, soon.code, soon.body.error.details]).toEqual([409, "storage_cleanup_too_soon", { retry_after: window.next_start_at }]);
      // An archived room refuses it; a suspended app does too.
      await inRoom(r.id, (sql) => void sql.exec("UPDATE workspace SET status = 'archived'"));
      expect((await cleanup(r.owner)).code).toBe("workspace_archived");
      await inRoom(r.id, (sql) => { sql.exec("UPDATE workspace SET status = 'active'"); sql.exec("UPDATE app_label SET suspended_at = 1, suspension_reason = 'abuse' WHERE label = ?", r.label); });
      await inRoom(r.id, (sql) => void sql.exec("UPDATE test_release_clock SET now = ?", window.next_start_at));
      expect((await cleanup(r.owner)).code).toBe("app_suspended");
      await inRoom(r.id, (sql) => void sql.exec("UPDATE app_label SET suspended_at = NULL, suspension_reason = NULL WHERE label = ?", r.label));
      // A day after the last start, a new window opens; this time the cleanup worked, so at its end the key stays away.
      const next = await cleanup(r.owner);
      expect(next.status, next.text).toBe(200);
      expect(next.body.cleanup.production).toMatchObject({ started_at: window.next_start_at, open: true });
      await pass(r, window.next_start_at + 1);
      expect(await keysOf(r.label)).toEqual({ [r.label]: null });
      await size(db, 1_000);
      await pass(r, window.next_start_at + 30 * 60_000);
      expect(await keysOf(r.label)).toEqual({ [r.label]: null });
      expect(await flags(r)).toEqual([]);
      // The row goes once the daily rule no longer needs it.
      await pass(r, window.next_start_at + 24 * HOUR);
      expect(await all(r.id, "SELECT label FROM app_storage_cleanup")).toEqual([]);
      // With APP_SERVICES off, the route is an unknown path.
      const off = await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-storage/production/cleanup`, {}), { services: false });
      expect(off.status).toBe(404);
    });

    it("refuses a cleanup window archived first, then suspended, then too soon, when all three hold at once (issue 892)", async () => {
      const r = await room();
      await make(r, "production");
      await size(await dbOf(r, "production"), CAP);
      await pass(r, T);
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      const cleanup = () => switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-storage/production/cleanup`, {}));
      const opened = await cleanup();
      expect(opened.status, opened.text).toBe(200);
      const next = opened.body.cleanup.production.next_start_at as number;
      // The window ends, still full, so the key comes back; the next start is a day away.
      await pass(r, opened.body.cleanup.production.ends_at);
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      // All three at once: the room archived (the command's own check), the app suspended, and too soon.
      await inRoom(r.id, (sql) => {
        sql.exec("UPDATE workspace SET status = 'archived'");
        sql.exec("UPDATE app_label SET suspended_at = 1, suspension_reason = 'abuse' WHERE label = ?", r.label);
        sql.exec("UPDATE test_release_clock SET now = ?", next - 1);
      });
      const archived = await cleanup();
      expect([archived.status, archived.code]).toEqual([409, "workspace_archived"]);
      // Archive lifted: the suspension comes next, before the daily rule.
      await inRoom(r.id, (sql) => void sql.exec("UPDATE workspace SET status = 'active'"));
      const suspended = await cleanup();
      expect([suspended.status, suspended.code]).toEqual([409, "app_suspended"]);
      // Suspension lifted: too soon, with when.
      await inRoom(r.id, (sql) => void sql.exec("UPDATE app_label SET suspended_at = NULL, suspension_reason = NULL WHERE label = ?", r.label));
      const soon = await cleanup();
      expect([soon.status, soon.code, soon.body.error.details]).toEqual([409, "storage_cleanup_too_soon", { retry_after: next }]);
      // Nothing was opened by any refusal.
      expect(await all(r.id, "SELECT type FROM event WHERE type = 'app.storage_cleanup_started'")).toHaveLength(1);
    });

    it("counts the owner's day by environment, so a new preview slot's label doesn't reset it (amendment to ruling 99)", async () => {
      const r = await room();
      await make(r, "preview");
      await size(await dbOf(r, "preview"), CAP);
      await pass(r, T);
      expect(await keysOf(r.preview)).toEqual({ [r.preview]: "full" });
      const cleanup = () => switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-storage/preview/cleanup`, {}));
      const opened = await cleanup();
      expect(opened.status, opened.text).toBe(200);
      await pass(r, T + 30 * 60_000);
      expect(await keysOf(r.preview)).toEqual({ [r.preview]: "full" });
      // The preview deleted and a new one asked for: a fresh label, its environment still full.
      const fresh = freshLabel("zv");
      await inRoom(r.id, (sql) => {
        sql.exec("UPDATE preview_slot SET current = NULL, deleted_at = 2");
        sql.exec("INSERT INTO preview_slot (id, label, current, created_at, updated_at) VALUES (?, ?, 1, 3, 3)", `pvw_${crypto.randomUUID().replace(/-/g, "")}`, fresh);
      });
      await pass(r, T + 30 * 60_000 + 1);
      expect(await keysOf(fresh)).toEqual({ [fresh]: "full" });
      // Refused as too soon: the day counts from the start on the earlier label.
      const soon = await cleanup();
      expect([soon.status, soon.code, soon.body.error.details]).toEqual([409, "storage_cleanup_too_soon", { retry_after: T + 24 * HOUR }]);
      expect(await keysOf(fresh)).toEqual({ [fresh]: "full" });
      // Production is its own environment, with its own day: not full here, so refused for that reason only.
      expect((await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-storage/production/cleanup`, {}))).code).toBe("storage_not_full");
      // A day after the first start, the new label may open one.
      await inRoom(r.id, (sql) => void sql.exec("UPDATE test_release_clock SET now = ?", T + 24 * HOUR));
      const next = await cleanup();
      expect(next.status, next.text).toBe(200);
      expect(next.body.cleanup.preview).toMatchObject({ started_at: T + 24 * HOUR, open: true });
    });

    it("lets an operator open the same window as Podster, not counted against the owner's day (ruling 93)", async () => {
      const r = await room();
      await make(r, "production");
      await make(r, "preview");
      await size(await dbOf(r, "preview"), CAP);
      await pass(r, T);
      expect(await keysOf(r.label, r.preview)).toEqual({ [r.label]: null, [r.preview]: "full" });
      // The lookup table routes a preview's label to its room too (M8 step 5).
      await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, ?, 1)").bind(r.preview, r.id).run();
      const operator: Who = { id: "per_operator_one", org: "org_podster" };
      const asOperator = (label: string, who: Who = operator) =>
        switchedOn(() => api(who, "POST", `/v1/moderation/apps/${label}/storage-cleanup`, { reason: "other" }));
      expect((await asOperator(r.preview, r.owner)).code).toBe("not_allowed");
      // Production isn't full.
      expect((await asOperator(r.label)).code).toBe("storage_not_full");
      expect((await asOperator("zzunknownlabel")).code).toBe("not_found");
      const opened = await asOperator(r.preview);
      expect(opened.status, opened.text).toBe(200);
      expect(opened.body).toEqual({ label: r.preview, environment: "preview", started_at: T, ends_at: T + 30 * 60_000, open: true });
      // Recorded as Podster's act: the operator's own ID is in neither the room's events nor its audit.
      const trail = JSON.stringify(await all(r.id, "SELECT * FROM event WHERE type = 'app.storage_cleanup_started'")) + JSON.stringify(await all(r.id, "SELECT * FROM audit_event WHERE action = 'app.storage_cleanup_started'"));
      expect(trail).not.toContain(operator.id);
      expect(await all(r.id, "SELECT actor_id, reason FROM event WHERE type = 'app.storage_cleanup_started'")).toEqual([{ actor_id: "podster", reason: "preview" }]);
      await pass(r, T + 1);
      expect(await keysOf(r.preview)).toEqual({ [r.preview]: null });
      // The owner's day isn't spent: after the operator's window, the owner may open one at once.
      await pass(r, T + 30 * 60_000);
      expect(await keysOf(r.preview)).toEqual({ [r.preview]: "full" });
      expect((await read(r)).body.cleanup.preview).toMatchObject({ open: false, next_start_at: null });
      const owners = await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-storage/preview/cleanup`, {}));
      expect(owners.status, owners.text).toBe(200);
      expect(owners.body.cleanup.preview).toMatchObject({ started_at: T + 30 * 60_000, open: true });
    });

    it("holds the label's STORE to the same cap, by its own size read (decision 279 counts it as a database)", async () => {
      const r = await room();
      const store = { uuid: crypto.randomUUID(), name: `podster-store-${crypto.randomUUID().replace(/-/g, "")}` };
      await stores("/seed", { entries: [store] });
      await inRoom(r.id, (sql) => void sql.exec("INSERT INTO app_store (label, kind, store_name, store_id, recorded_at, create_sent_at, made_at, updated_at) VALUES (?, 'd1', ?, ?, 1, 1, 2, 2)", r.label, store.name, store.uuid));
      await size(store.uuid, CAP);
      await pass(r, T);
      expect((await d1Calls()).map((call) => [call.op, call.token, call.key])).toEqual([["read", "store", store.uuid]]);
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      // People read the store's size beside the databases (PR 1088's demo), never its name or ID; an agent never does.
      const whole = await read(r);
      expect(whole.body.store).toEqual({ production: { bytes: CAP, read_at: T, full: true }, preview: null });
      expect(whole.text).not.toContain(store.uuid);
      expect(whole.text).not.toContain(store.name);
      const agent: Who = { id: "agt_svcsize_store_reader", org: "org_svcsize_store_agents", kind: "agent" };
      await inRoom(r.id, (sql) => {
        sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", agent.id, agent.org, r.owner.id);
        sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, 'all_create', 'all', 'all', 'when_named', ?, 1)", agent.id, r.owner.id);
      });
      await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion({ id: "per_svcsize_store_registrar", org: agent.org }) }, body: JSON.stringify({ org_id: agent.org, name: agent.id }) });
      const names = await read(r, agent);
      expect(names.status, names.text).toBe(200);
      expect(names.body).not.toHaveProperty("store");
      expect(names.text).not.toMatch(/storage|"bytes"|read_at/);
      // The store owed its deletion: no longer sized, and the key goes.
      await inRoom(r.id, (sql) => void sql.exec("UPDATE app_store SET delete_owed_at = 3, delete_cause = 'owner_deleted' WHERE label = ?", r.label));
      await pass(r, T + 1);
      expect(await keysOf(r.label)).toEqual({ [r.label]: null });
      expect(await sizes(r)).toEqual([]);
      expect((await read(r)).body.store).toEqual({ production: null, preview: null });
    });

    it("tells an owed deletion's words by whether the deletion can run here (PR 1079's review, M1)", async () => {
      const r = await room();
      await make(r, "production");
      const version = (await read(r)).body.version;
      const deleted = await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-services/ORDERS/delete`, { confirm: "ORDERS", expected_version: version }));
      expect(deleted.status, deleted.text).toBe(200);
      expect(deleted.body.deletions.map((d: any) => d.notice)).toEqual([
        "Your app’s data is deleted now, and nothing can read it. Cloudflare keeps a recoverable copy for up to 7 days; after that it’s gone for good.",
      ]);
      // No D1 credential: nothing would delete it, so the owner's words would be false.
      await inRoom(r.id, (sql) => void sql.exec("CREATE TABLE test_app_store_provider_off (x INTEGER)"));
      expect((await read(r)).body.deletions.map((d: any) => d.notice)).toEqual([
        "Your app’s data is owed its deletion, and no new release can read it. Podster deletes it once managed services are available here; until then it is kept.",
      ]);
    });

    it("never cancels an owed deletion when an operator restores the room (ruling 90)", async () => {
      const r = await room();
      await make(r, "production");
      const [{ name, policy_version }] = await all(r.id, "SELECT name, policy_version FROM workspace");
      expect((await api(r.owner, "POST", `/v1/workspaces/${r.id}/delete`, { confirm_name: name, policy_version })).status).toBe(200);
      const owedBefore = await all(r.id, "SELECT resource_name, cause, owed_at, next_at FROM app_service_deletion");
      expect(owedBefore.map((row) => row.cause)).toEqual(["room_deleted"]);
      await pass(r, T + 1);
      const operator: Who = { id: "per_operator_one", org: "org_podster" };
      const restored = await api(operator, "POST", `/v1/moderation/workspaces/${r.id}/restore`, {});
      expect(restored.status, restored.text).toBe(200);
      expect(restored.body.notice).toBe("Restoring this room doesn’t bring back its app data. Its app’s store and databases were deleted when the room was deleted, or are still being deleted. Cloudflare keeps a recoverable copy for up to 7 days, which Podster doesn’t restore.");
      expect((await all(r.id, "SELECT resource_name, cause FROM app_service_deletion")).map((row) => [row.resource_name, row.cause])).toEqual(owedBefore.map((row) => [row.resource_name, row.cause]));
      expect(await all(r.id, "SELECT * FROM app_service_resource")).toEqual([]);
      expect(await all(r.id, "SELECT * FROM app_service")).toEqual([]);
    });

    it("tells operators when D1 refuses the size read's credential, so a cap that never applies is noticed (PR 1079's review)", async () => {
      const r = await room();
      await make(r, "production");
      const db = await dbOf(r, "production");
      await size(db, CAP);
      const operator: Who = { id: "per_operator_one", org: "org_podster" };
      const unread = async () =>
        ((await switchedOn(() => api(operator, "GET", "/v1/moderation/takedown-findings"))).body.findings as any[])
          .filter((finding) => finding.code === "storage_cap_unread");
      // A mis-scoped token: D1 answers 403. Nothing is sized, so nothing is full, and operators are told by the setting's
      // name, never the room, a label, a database or the token.
      await stores("/fault", { op: "read", kind: "refused", times: 1 });
      await pass(r, T);
      expect(await sizes(r)).toEqual([{ resource_id: db, bytes: null, read_at: null, next_at: T + 5_000, attempts: 1 }]);
      expect(await keysOf(r.label)).toEqual({ [r.label]: null });
      const told = await unread();
      expect(told.map((finding) => [finding.subject, finding.detail])).toEqual([["CONTENT_STORE_TOKEN", "refused"]]);
      expect(JSON.stringify(told)).not.toContain(r.id);
      expect(JSON.stringify(told)).not.toContain(db);
      expect(JSON.stringify(told)).not.toContain(r.label);
      // The next try answers: the size is read, the cap applies, and nothing more is told.
      const seen = told[0].seen;
      await pass(r, T + 5_000);
      expect((await sizes(r))[0]).toMatchObject({ bytes: CAP, attempts: 0 });
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      expect((await unread())[0].seen).toBe(seen);
    });

    it("tells operators when no D1 credential is configured for the size read, and waits with the same backoff (PR 1102's missing path)", async () => {
      const r = await room();
      await make(r, "production");
      const db = await dbOf(r, "production");
      await size(db, CAP);
      const operator: Who = { id: "per_operator_one", org: "org_podster" };
      const unread = async () =>
        ((await switchedOn(() => api(operator, "GET", "/v1/moderation/takedown-findings"))).body.findings as any[])
          .filter((finding) => finding.code === "storage_cap_unread");
      // No credential the API may use (test builds only: this room has no store provider). Nothing is asked of D1, the
      // database waits as a read that decided nothing, nothing is full, and operators are told by the setting's name.
      await inRoom(r.id, (sql) => void sql.exec("CREATE TABLE test_app_store_provider_off (x INTEGER)"));
      await pass(r, T);
      expect(await d1Calls()).toEqual([]);
      expect(await sizes(r)).toEqual([{ resource_id: db, bytes: null, read_at: null, next_at: T + 5_000, attempts: 1 }]);
      expect(await keysOf(r.label)).toEqual({ [r.label]: null });
      const told = await unread();
      expect(told.map((finding) => [finding.subject, finding.detail])).toEqual([["CONTENT_STORE_TOKEN", "missing"]]);
      expect(JSON.stringify(told)).not.toContain(r.id);
      expect(JSON.stringify(told)).not.toContain(db);
      expect(JSON.stringify(told)).not.toContain(r.label);
      // Not due before its wait: no second try, nothing told again.
      const seen = told[0].seen;
      await pass(r, T + 4_999);
      expect((await sizes(r))[0]).toMatchObject({ attempts: 1, next_at: T + 5_000 });
      expect((await unread())[0].seen).toBe(seen);
      // The credential back: the size is read, the cap applies, and nothing more is told.
      await inRoom(r.id, (sql) => void sql.exec("DROP TABLE test_app_store_provider_off"));
      await pass(r, T + 5_000);
      expect((await d1Calls()).map((call) => [call.op, call.key])).toEqual([["read", db]]);
      expect((await sizes(r))[0]).toMatchObject({ bytes: CAP, attempts: 0 });
      expect(await keysOf(r.label)).toEqual({ [r.label]: "full" });
      expect((await unread())[0].seen).toBe(seen);
    });

    it("answers the serve reconcile whether it holds a label's key, so an orphan key is told", async () => {
      const r = await room();
      await make(r, "production");
      await size(await dbOf(r, "production"), CAP);
      const ask = (label: string) => stub(r.id).fetch("https://do/internal/takedown-check", { method: "POST", body: JSON.stringify({ kind: "storage_key", label }) }).then((res: Response) => res.json() as Promise<any>);
      expect(await ask(r.label)).toEqual({ held: false });
      await pass(r, T);
      expect(await ask(r.label)).toEqual({ held: true });
      expect(await ask(r.preview)).toEqual({ held: false });
    });
  });
}
