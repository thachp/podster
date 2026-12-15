import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// Issue 892, slice 1 (decision 279; docs/spec/MANAGED-SERVICES-BUILD.md): making a managed service's D1 database, one
// environment at a time, against D1's stand-in (`fake-stores.ts`). Nothing in production reaches this yet: a test build
// calls one step through the room's `/internal/test-app-service-make`. What these show:
//   - `APP_SERVICES` off: no call goes out, whatever else holds, and nothing is recorded.
//   - The ledger before any create: at the owner's 25 USD a month (52 databases at 48 cents) the record fails
//     `service_quota_exceeded` and nothing is sent; a definite refusal gives the place back.
//   - Preview and production each get their own database, under names that say nothing of the room, with the D1-only
//     credential; no read carries a name or an ID.
//   - A lost answer is settled by a whole list read by the name, never by sending again.
//
// These run inside `app-store.spec.ts` (`appServicesMakeCases`), which owns D1's stand-in and resets it: the stand-in keeps
// one account's databases for every spec file.

const BINDINGS = env as any;
type Who = { id: string; org: string };
let key: any;

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: who.org, orgs: [who.org], admin_orgs: [who.org], org_since: { [who.org]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}
let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `svc-make-${++counter}-${crypto.randomUUID()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const principal = (name: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(name));

/** Release on and, unless `services` is false, managed services, for the test Worker while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>, { services = true } = {}): Promise<T> {
  const tables = ["test_releases_on", ...(services ? ["test_app_services_on"] : [])];
  for (const table of tables) await BINDINGS.DB.prepare(`CREATE TABLE IF NOT EXISTS ${table} (x INTEGER)`).run();
  try { return await run(); } finally { for (const table of tables) await BINDINGS.DB.prepare(`DROP TABLE IF EXISTS ${table}`).run(); }
}

const stores = (path: string, body?: unknown) =>
  fetch(`https://stores-fake.example.com${path}`, { method: "POST", body: JSON.stringify(body ?? {}) }).then((res) => res.json() as Promise<any>);
const storeState = () => stores("/state") as Promise<{ databases: { uuid: string; name: string }[]; calls: { op: string; token: string; key: string }[] }>;

const SERVICE_NAME = /^podster-svc-[0-9a-f]{32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Room = { id: string; owner: Who; ledger: string };
let rooms = 0;
const made: string[] = [];

/** A room with one service, `ORDERS`, and a ledger of its own. */
async function room({ counted = true } = {}): Promise<Room> {
  const n = ++rooms;
  const org = `org_svcmk_${n}`;
  const owner: Who = { id: `per_svcmk_owner_${n}`, org };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Managed services" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const ledger = `svc_ledger_${n}_${crypto.randomUUID()}`;
  await inRoom(id, (sql) => {
    sql.exec("CREATE TABLE test_service_ledger (name TEXT)");
    sql.exec("INSERT INTO test_service_ledger (name) VALUES (?)", ledger);
  });
  // The deployment's stores counted, as a whole store walk says (ruling 117, F-2): reservations decide by the limits.
  if (counted) await principal(ledger).fetch("https://principal/internal/service-ledger-stores-counted", { method: "POST", body: JSON.stringify({ walk: 1 }) });
  if (counted) await principal(ledger).fetch("https://principal/internal/service-ledger-listed-stores", { method: "POST", body: JSON.stringify({ names: [] }) });
  const added = await switchedOn(() => api(owner, "POST", `/v1/workspaces/${id}/app-services`, { binding: "ORDERS", kind: "d1", expected_version: 0 }));
  expect(added.status).toBe(200);
  return { id, owner, ledger };
}

const make = (r: Room, environment: string, opts?: { services?: boolean }) =>
  switchedOn(() => stub(r.id).fetch("https://do/internal/test-app-service-make", { method: "POST", body: JSON.stringify({ binding: "ORDERS", environment }) }).then((res: Response) => res.json() as Promise<any>), opts);
const resources = (r: Room) => inRoom(r.id, (sql) => sql.exec("SELECT environment, resource_name, resource_id, state, failure, create_sent_at FROM app_service_resource ORDER BY environment").toArray()) as Promise<any[]>;
const held = (r: Room) => runInDurableObject(principal(r.ledger), (_: any, state: any) => {
  const sql = state.storage.sql;
  const exists = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'service_ledger'").toArray().length > 0;
  return exists ? sql.exec("SELECT resource_name, workspace_id FROM service_ledger ORDER BY resource_name").toArray() : [];
}) as Promise<{ resource_name: string; workspace_id: string }[]>;
/** Holds `count` of the ledger's places for another room, as the deployment's other rooms would. */
const fill = (r: Room, count: number) => runInDurableObject(principal(r.ledger), (_: any, state: any) => {
  const sql = state.storage.sql;
  sql.exec("CREATE TABLE IF NOT EXISTS service_ledger (resource_name TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, reserved_at INTEGER NOT NULL) WITHOUT ROWID");
  for (let n = 0; n < count; n++) sql.exec("INSERT INTO service_ledger (resource_name, workspace_id, reserved_at) VALUES (?, 'ws_other', 1)", `podster-svc-${n.toString(16).padStart(32, "f")}`);
});
const read = (r: Room) => switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.id}/app-services`));

export function appServicesMakeCases() {
  describe("making a managed service's database (issue 892, slice 1)", () => {
    beforeAll(async () => {
      key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
    });
    beforeEach(() => stores("/reset"));
    afterEach(async () => {
      for (const id of made.splice(0)) await alarmQuiet(stub(id));
    });

    it("sends nothing and records nothing while APP_SERVICES is off", async () => {
      const r = await room();
      expect(await make(r, "preview", { services: false })).toEqual({ code: "services_off" });
      expect(await make(r, "production", { services: false })).toEqual({ code: "services_off" });
      expect((await storeState()).calls).toEqual([]);
      expect(await resources(r)).toEqual([]);
      expect(await held(r)).toEqual([]);
      // The one change that makes it pass: the switch.
      expect(await make(r, "preview")).toEqual({ code: "made" });
    });

    it("makes preview's and production's databases apart, with the D1-only credential, each reserved in the ledger first", async () => {
      const r = await room();
      expect(await make(r, "preview")).toEqual({ code: "made" });
      expect(await make(r, "production")).toEqual({ code: "made" });
      const rows = await resources(r);
      expect(rows.map((row) => [row.environment, row.state, row.failure])).toEqual([["preview", "made", null], ["production", "made", null]]);
      for (const row of rows) {
        expect(row.resource_name).toMatch(SERVICE_NAME);
        expect(row.resource_id).toMatch(UUID);
      }
      expect(rows[0].resource_name).not.toBe(rows[1].resource_name);
      expect(rows[0].resource_id).not.toBe(rows[1].resource_id);
      const { calls, databases } = await storeState();
      expect(calls.map((c) => [c.op, c.token, c.key])).toEqual(rows.map((row) => ["create", "store", row.resource_name]));
      expect(databases.map((db) => db.uuid).sort()).toEqual(rows.map((row) => row.resource_id).sort());
      expect((await held(r)).map((h) => [h.resource_name, h.workspace_id]).sort()).toEqual(rows.map((row) => [row.resource_name, r.id]).sort());
      // Made once, it's done: nothing more is sent.
      expect(await make(r, "preview")).toEqual({ code: "made" });
      expect((await storeState()).calls).toHaveLength(2);
      // The read says where each stands, and never a name or an ID.
      const answer = await read(r);
      expect(answer.status).toBe(200);
      expect(answer.body.services[0]).toMatchObject({ binding: "ORDERS", kind: "d1", state: "connected", preview: { state: "made", failure: null }, production: { state: "made", failure: null } });
      expect(answer.text).not.toMatch(/podster-svc-/);
      for (const row of rows) expect(answer.text).not.toContain(row.resource_id);
    });

    it("refuses at the owner's spend ceiling before anything is sent, and the record says why", async () => {
      const r = await room();
      // 52 databases at 48 cents is 24.96 USD a month: the 53rd would pass 25.
      await fill(r, 52);
      expect(await make(r, "preview")).toEqual({ code: "service_quota_exceeded" });
      expect((await storeState()).calls).toEqual([]);
      expect((await resources(r)).map((row) => [row.state, row.failure, row.create_sent_at])).toEqual([["failed", "service_quota_exceeded", null]]);
      expect(await held(r)).toHaveLength(52);
      expect((await read(r)).body.services[0].preview).toEqual({ state: "failed", failure: "service_quota_exceeded", storage: null });
      // Failed for good in this slice: asked again, nothing is sent.
      expect(await make(r, "preview")).toEqual({ code: "service_failed" });
      expect((await storeState()).calls).toEqual([]);
      // One place fewer and the next environment is made.
      const s = await room();
      await fill(s, 51);
      expect(await make(s, "production")).toEqual({ code: "made" });
      expect(await held(s)).toHaveLength(52);
    });

    // Ruling 117, F-2 of the managed services review: before a whole store walk has counted the deployment's stores, the
    // ledger reserves nothing, and the room's make waits, sending nothing and failing nothing, until it does.
    it("waits, sending nothing and failing nothing, while the ledger hasn't counted the deployment's stores", async () => {
      const r = await room({ counted: false });
      for (let n = 0; n < 2; n++) expect(await make(r, "production")).toEqual({ code: "service_ledger_unready" });
      expect((await resources(r)).map((row) => [row.state, row.failure, row.create_sent_at])).toEqual([["creating", null, null]]);
      expect(await held(r)).toEqual([]);
      expect((await storeState()).calls).toEqual([]);
      await principal(r.ledger).fetch("https://principal/internal/service-ledger-stores-counted", { method: "POST", body: JSON.stringify({ walk: 1 }) });
      await principal(r.ledger).fetch("https://principal/internal/service-ledger-listed-stores", { method: "POST", body: JSON.stringify({ names: [] }) });
      expect(await make(r, "production")).toEqual({ code: "made" });
      expect((await held(r)).map((row) => row.workspace_id)).toEqual([r.id]);
    });

    it("gives the ledger its place back when D1 says it made nothing", async () => {
      const r = await room();
      await stores("/fault", { op: "create", kind: "refused", times: 1 });
      expect(await make(r, "preview")).toEqual({ code: "service_create_failed" });
      expect((await resources(r)).map((row) => [row.state, row.failure])).toEqual([["failed", "service_create_failed"]]);
      expect(await held(r)).toEqual([]);
      expect((await storeState()).databases).toEqual([]);
    });

    it("settles a lost answer by a whole list read by the name, never by sending again", async () => {
      const r = await room();
      await stores("/fault", { op: "create", kind: "lost", times: 1 });
      expect(await make(r, "preview")).toEqual({ code: "made" });
      const [row] = await resources(r);
      expect(row.state).toBe("made");
      const { calls, databases } = await storeState();
      expect(calls.map((c) => c.op)).toEqual(["create", "list"]);
      expect(databases).toEqual([{ uuid: row.resource_id, name: row.resource_name }]);
      // A lost answer the list can't settle stays creating, its place kept, and is only ever listed again.
      const s = await room();
      await stores("/fault", { op: "create", kind: "lost", times: 1 });
      await stores("/fault", { op: "list", kind: "lost", times: 1 });
      expect(await make(s, "production")).toEqual({ code: "service_list_unknown" });
      expect((await resources(s)).map((x) => x.state)).toEqual(["creating"]);
      expect(await held(s)).toHaveLength(1);
      expect(await make(s, "production")).toEqual({ code: "made" });
      expect((await storeState()).calls.filter((c) => c.op === "create")).toHaveLength(2);
    });

    it("gives the ledger its place back at once when the service is disconnected after the ledger took it, before any create", async () => {
      const r = await room();
      await inRoom(r.id, (sql) => sql.exec("CREATE TABLE test_service_disconnect_after_reserve (x INTEGER)"));
      expect(await make(r, "preview")).toEqual({ code: "service_disconnected" });
      expect((await storeState()).calls).toEqual([]);
      expect((await resources(r)).map((row) => [row.state, row.create_sent_at])).toEqual([["creating", null]]);
      expect(await held(r)).toEqual([]);
      // Reconnected, the same name is reserved again and made.
      await inRoom(r.id, (sql) => sql.exec("DROP TABLE test_service_disconnect_after_reserve"));
      expect((await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-services/ORDERS/reconnect`, { expected_version: 1 }))).status).toBe(200);
      expect(await make(r, "preview")).toEqual({ code: "made" });
      const [row] = await resources(r);
      expect((await held(r)).map((h) => h.resource_name)).toEqual([row.resource_name]);
    });

    it("gives a place back only to the room that holds it", async () => {
      const r = await room();
      expect(await make(r, "preview")).toEqual({ code: "made" });
      const [row] = await resources(r);
      const release = (workspace_id: string) => principal(r.ledger).fetch("https://principal/internal/service-ledger-release", { method: "POST", body: JSON.stringify({ resource_name: row.resource_name, workspace_id }) }).then((res: Response) => res.json() as Promise<any>);
      expect(await release("ws_another_room")).toEqual({ released: false });
      expect(await held(r)).toHaveLength(1);
      expect(await release(r.id)).toEqual({ released: true });
      expect(await held(r)).toEqual([]);
    });

    it("makes nothing for a disconnected service, with Ship off, or in an archived room", async () => {
      const r = await room();
      expect((await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-services/ORDERS/disconnect`, { expected_version: 1 }))).status).toBe(200);
      expect(await make(r, "preview")).toEqual({ code: "service_disconnected" });
      expect((await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-services/ORDERS/reconnect`, { expected_version: 2 }))).status).toBe(200);
      await inRoom(r.id, (sql) => sql.exec("INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1)", r.owner.id));
      expect(await make(r, "preview")).toEqual({ code: "ship_off" });
      await inRoom(r.id, (sql) => { sql.exec("DELETE FROM ship_setting"); sql.exec("UPDATE workspace SET status = 'archived'"); });
      expect(await make(r, "preview")).toEqual({ code: "workspace_closed" });
      expect((await storeState()).calls).toEqual([]);
      expect(await resources(r)).toEqual([]);
      expect(await held(r)).toEqual([]);
    });
  });
}
