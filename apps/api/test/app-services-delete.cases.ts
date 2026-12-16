import { createExecutionContext, createScheduledController, env, runInDurableObject, SELF, waitOnExecutionContext } from "cloudflare:test";
// The Worker's own entry, as it is built: the scheduled handler is called on it directly, since no schedule calls it.
import ApiWorker from "../build/index.js";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, clearAlarm, manualAlarms, nextAlarm } from "./alarm";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Issue 892, slice 3 (decision 279; docs/spec/MANAGED-SERVICES-BUILD.md, section 6; docs/security/lifecycle-checklist.md):
// deleting a managed service and its databases, against D1's stand-in (`fake-stores.ts`). What these show:
//   - `deleteAppService`: the name typed again, refused `service_still_bound` while a release bound to it can still be
//     reached, then the service gone and both its environments' databases owed (SVC-06, locally).
//   - The room's job, behind `APP_SERVICES` and the D1-only credential: it settles first (a lost create found by a whole
//     list read by its name, a live one recorded made, a name never sent a create gone at once with its place given
//     back), and only then deletes by ID, never trusting the answer, gone only on two reads of D1's own not-found ten
//     minutes apart, and only then gives the ledger its place back. Nothing the room didn't record is touched.
//   - The operator's delete suspends a current app first, acts as Podster, and leaves a retired label's room alone.
//   - The reconcile's question names the room's service databases, so none is told as an orphan; stores count in the
//     deployment's ledger.
//   - A room erased while still owing deletions stays on the deleted-rooms index's owing list, and the Worker's hourly
//     schedule wakes it from there only while `APP_SERVICES` is on (the architect's ruling of 2026-12-12).
//
// These run inside `app-store.spec.ts` (`appServicesDeleteCases`), which owns D1's stand-in and resets it. The job runs on
// the release commands' clock (`test_release_clock`), so every ten-minute edge is the test's to cross. Nothing here has
// run against staging; SVC-06 and SVC-10 count only once they have.

const BINDINGS = env as any;
type Who = { id: string; org: string; kind?: "person" | "agent" };
const OPERATOR: Who = { id: "per_operator_one", org: "org_svc_ops" };
const T = 1_900_000_000_000;
const SPAN = 10 * 60 * 1000;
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
  if (method !== "GET") headers["idempotency-key"] = `svc-del-${++counter}-${crypto.randomUUID()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (id: string, query: string, ...values: unknown[]) => inRoom(id, (sql) => sql.exec(query, ...values).toArray()) as Promise<any[]>;
const principal = (name: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(name));
const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));

/** Release on and, unless `services` is false, managed services, while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>, { services = true } = {}): Promise<T> {
  const tables = ["test_releases_on", ...(services ? ["test_app_services_on"] : [])];
  for (const table of tables) await BINDINGS.DB.prepare(`CREATE TABLE IF NOT EXISTS ${table} (x INTEGER)`).run();
  try { return await run(); } finally { for (const table of tables) await BINDINGS.DB.prepare(`DROP TABLE IF EXISTS ${table}`).run(); }
}

const stores = (path: string, body?: unknown) =>
  fetch(`https://stores-fake.example.com${path}`, { method: "POST", body: JSON.stringify(body ?? {}) }).then((res) => res.json() as Promise<any>);
const storeState = () => stores("/state") as Promise<{ databases: { uuid: string; name: string }[]; calls: { op: string; token: string; key: string }[] }>;
/** The stand-in's calls but the creates the make step sent while a test set its room up. */
const calls = async () => (await storeState()).calls.filter((call) => call.op !== "create").map((call) => [call.op, call.key]);

type Room = { id: string; owner: Who; ledger: string; label: string };
let rooms = 0;
const made: string[] = [];

/** A room with a current label, one service, `ORDERS`, a ledger of its own, and the release commands' clock at `T`. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_svcdel_${n}`;
  const owner: Who = { id: `per_svcdel_owner_${n}`, org };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Managed services" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const ledger = `svc_ledger_del_${n}_${crypto.randomUUID()}`;
  const label = `sd${n.toString(36)}x${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  await inRoom(id, (sql) => {
    sql.exec("CREATE TABLE test_service_ledger (name TEXT)");
    sql.exec("INSERT INTO test_service_ledger (name) VALUES (?)", ledger);
    sql.exec("CREATE TABLE test_release_clock (now INTEGER)");
    sql.exec("INSERT INTO test_release_clock (now) VALUES (?)", T);
    sql.exec("CREATE TABLE test_content_provider_off (x INTEGER)");
    sql.exec("INSERT INTO app_label (label, current, created_at) VALUES (?, 1, 1)", label);
  });
  // The deployment's stores counted, as a whole store walk says (ruling 117, F-2): reservations decide by the limits.
  await principal(ledger).fetch("https://principal/internal/service-ledger-stores-counted", { method: "POST", body: JSON.stringify({ walk: 1 }) });
  await principal(ledger).fetch("https://principal/internal/service-ledger-listed-stores", { method: "POST", body: JSON.stringify({ names: [] }) });
  await BINDINGS.DB.prepare("INSERT INTO app_label_index (label, workspace_id, created_at) VALUES (?, ?, 1)").bind(label, id).run();
  const added = await switchedOn(() => api(owner, "POST", `/v1/workspaces/${id}/app-services`, { binding: "ORDERS", kind: "d1", expected_version: 0 }));
  expect(added.status).toBe(200);
  return { id, owner, ledger, label };
}

const make = (r: Room, environment: string, binding = "ORDERS") =>
  switchedOn(() => stub(r.id).fetch("https://do/internal/test-app-service-make", { method: "POST", body: JSON.stringify({ binding, environment }) }).then((res: Response) => res.json() as Promise<any>));
const version = async (r: Room) => (await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.id}/app-services`))).body.version as number;
async function del(r: Room, body?: unknown, who: Who = r.owner, binding = "ORDERS") {
  const asked = body ?? { confirm: binding, expected_version: await version(r) };
  return switchedOn(() => api(who, "POST", `/v1/workspaces/${r.id}/app-services/${binding}/delete`, asked));
}
const resources = (r: Room) => all(r.id, "SELECT environment, resource_name, resource_id, state FROM app_service_resource ORDER BY environment");
const owed = (r: Room) => all(r.id, "SELECT environment, resource_name, resource_id, create_sent_at, cause, first_gone_at, gone_at, place_released_at, attempts, next_at FROM app_service_deletion ORDER BY environment");
const held = (r: Room) => runInDurableObject(principal(r.ledger), (_: any, state: any) => {
  const sql = state.storage.sql;
  const exists = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'service_ledger'").toArray().length > 0;
  return exists ? sql.exec("SELECT resource_name FROM service_ledger ORDER BY resource_name").toArray().map((row: any) => row.resource_name) : [];
}) as Promise<string[]>;
/** One pass of the room's alarm at `now` on the release commands' clock, with `APP_SERVICES` on unless told. */
async function pass(r: Room, now: number, { services = true } = {}) {
  await inRoom(r.id, (sql) => void sql.exec("UPDATE test_release_clock SET now = ?", now));
  await switchedOn(() => alarmPass(stub(r.id)), { services });
}
const RELEASE = (n: number) => `rel_${n.toString(16).padStart(32, "a")}`;
/** A release of `label` (the room's, unless named), in `state`, whose record binds the room's `ORDERS` production database. */
async function boundRelease(r: Room, state: string, n = 1, label = r.label) {
  const [service] = await all(r.id, "SELECT id FROM app_service WHERE binding = 'ORDERS'");
  const [db] = await all(r.id, "SELECT resource_id FROM app_service_resource WHERE environment = 'production'");
  const id = RELEASE(n);
  await inRoom(r.id, (sql) => {
    sql.exec("INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, updated_at) VALUES (?, ?, ?, ?, 1, 0, ?, ?, 'per_x', 1, 'per_x', 1, 1)",
      id, "ab".repeat(20), state, label, `${label}.${id}`, id);
    sql.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 1, ?)", id,
      JSON.stringify([{ binding: "ORDERS", kind: "d1", service_id: service.id, resource_id: db.resource_id }]));
  });
  return id;
}

export function appServicesDeleteCases() {
  describe("deleting a managed service and its databases (issue 892, slice 3)", () => {
    beforeAll(async () => {
      key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
    });
    beforeEach(() => stores("/reset"));
    afterEach(async () => {
      for (const id of made.splice(0)) await alarmQuiet(stub(id));
    });

    describe("deleteAppService", () => {
      it("is refused while a release bound to it can be reached, then owes both databases and gives the ledger its place back only once D1 said gone twice", async () => {
        const r = await room();
        expect(await make(r, "preview")).toEqual({ code: "made" });
        expect(await make(r, "production")).toEqual({ code: "made" });
        const dbs = await resources(r);
        expect(await held(r)).toHaveLength(2);
        const other = { uuid: crypto.randomUUID(), name: `podster-svc-${"0".repeat(32)}` };
        await stores("/seed", { entries: [other] });
        const release = await boundRelease(r, "served");
        // Each refusal, beside the one change that passes it.
        const v = await version(r);
        expect((await del(r, { confirm: "ORDERS", expected_version: v })).code).toBe("service_still_bound");
        expect((await del(r, { confirm: "orders", expected_version: v })).code).toBe("invalid_argument");
        expect((await del(r, { confirm: "ORDERS", expected_version: v, extra: 1 })).code).toBe("invalid_argument");
        expect((await del(r, { confirm: "ORDERS", expected_version: v + 1 })).code).toBe("version_conflict");
        expect((await del(r, { confirm: "CARTS", expected_version: v }, r.owner, "CARTS")).code).toBe("not_found");
        expect((await del(r, { confirm: "ORDERS", expected_version: v }, { id: "agt_svcdel", org: r.owner.org, kind: "agent" })).status).not.toBe(200);
        // The script is kept for a rollback: still reachable.
        await inRoom(r.id, (sql) => {
          sql.exec("UPDATE release SET state = 'replaced' WHERE id = ?", release);
          sql.exec("INSERT INTO release_config (singleton, enabled, version, release_epoch, set_by, set_at, updated_at, kept_previous) VALUES (1, 1, 1, 0, ?, 1, 1, ?)", r.owner.id, `${r.label}.${release}`);
        });
        expect((await del(r)).code).toBe("service_still_bound");
        // Nothing can reach it now: deleted.
        await inRoom(r.id, (sql) => sql.exec("UPDATE release_config SET kept_previous = NULL"));
        const answer = await del(r);
        expect(answer.status).toBe(200);
        expect(answer.body.services).toEqual([]);
        expect(answer.body.version).toBe(v + 1);
        expect(answer.body.deletions.map((d: any) => [d.environment, d.state, d.cause, d.deleted_at])).toEqual([
          ["preview", "deleting", "owner_deleted", null], ["production", "deleting", "owner_deleted", null],
        ]);
        // No read carries a database's name or ID.
        expect(answer.text).not.toMatch(/podster-svc-/);
        for (const row of dbs) expect(answer.text).not.toContain(row.resource_id);
        expect(await resources(r)).toEqual([]);
        // Owed now, by the command's clock, so due at the job's next pass.
        expect((await owed(r)).map((row) => [row.resource_name, row.resource_id, row.next_at > 0 && row.next_at <= T])).toEqual(dbs.map((row) => [row.resource_name, row.resource_id, true]));
        // Told to the room's people, IDs only.
        const trail = JSON.stringify(await all(r.id, "SELECT * FROM event WHERE type LIKE 'app_service%'")) + JSON.stringify(await all(r.id, "SELECT * FROM audit_event WHERE action LIKE 'app_service%'"));
        expect(trail).toContain("app_service.deleted");
        expect(trail).not.toMatch(/podster-svc-/);
        for (const row of dbs) expect(trail).not.toContain(row.resource_id);
        // Off: the job asks nothing, and the work stays owed.
        await pass(r, T, { services: false });
        expect(await calls()).toEqual([]);
        // On: each is read first, so a delete goes only to the database the room recorded under its name (ruling 117,
        // F-5), deleted by its ID and read; the first not-found is noted, and the ledger still holds both places.
        await pass(r, T);
        expect((await calls()).sort()).toEqual(dbs.flatMap((row) => [["read", row.resource_id], ["delete", row.resource_id], ["read", row.resource_id]]).sort());
        expect((await owed(r)).map((row) => [row.first_gone_at, row.gone_at, row.next_at])).toEqual([[T, null, T + SPAN], [T, null, T + SPAN]]);
        expect(await held(r)).toHaveLength(2);
        // A millisecond inside the ten minutes: nothing is due.
        await pass(r, T + SPAN - 1);
        expect(await calls()).toHaveLength(6);
        // Ten minutes on: read gone again, gone, and only then is each place given back.
        await pass(r, T + SPAN);
        expect((await owed(r)).map((row) => [row.gone_at, row.place_released_at, row.next_at])).toEqual([[T + SPAN, T + SPAN, null], [T + SPAN, T + SPAN, null]]);
        expect(await held(r)).toEqual([]);
        expect((await switchedOn(() => api(r.owner, "GET", `/v1/workspaces/${r.id}/app-services`))).body.deletions.map((d: any) => d.state)).toEqual(["deleted", "deleted"]);
        // Only what the room recorded was ever touched; nothing more is sent.
        expect((await storeState()).databases).toEqual([other]);
        await pass(r, T + 5 * SPAN);
        expect(await calls()).toHaveLength(8);
        // The name is free again, and a new service makes new databases.
        expect((await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-services`, { binding: "ORDERS", kind: "d1", expected_version: v + 1 }))).status).toBe(200);
        expect(await make(r, "production")).toEqual({ code: "made" });
        const [fresh] = await resources(r);
        expect(dbs.map((row) => row.resource_name)).not.toContain(fresh.resource_name);
      });

      // Ruling 117, F-5 of the managed services review: the delete goes by ID, so the job first reads the ID's
      // description and sends the delete only when D1 names it exactly as the room recorded it.
      it("never deletes an ID D1 describes under another name: it stops, records the try and asks again later", async () => {
        const r = await room();
        expect(await make(r, "production")).toEqual({ code: "made" });
        const [db] = await resources(r);
        expect((await del(r)).status).toBe(200);
        await stores("/fault", { op: "read", kind: "otherName", times: 1 });
        await pass(r, T);
        // Read, never deleted; the database is still there, nothing is noted gone, and the try is counted.
        expect(await calls()).toEqual([["read", db.resource_id]]);
        expect((await storeState()).databases).toEqual([{ uuid: db.resource_id, name: db.resource_name }]);
        expect((await owed(r)).map((row) => [row.first_gone_at, row.gone_at, row.attempts, row.next_at > T])).toEqual([[null, null, 1, true]]);
        expect(await held(r)).toHaveLength(1);
        // Described as recorded once more: deleted, and read.
        const [{ next_at: next }] = await owed(r);
        await pass(r, next);
        expect(await calls()).toEqual([["read", db.resource_id], ["read", db.resource_id], ["delete", db.resource_id], ["read", db.resource_id]]);
        expect((await storeState()).databases).toEqual([]);
      });

      // Ruling 117's addendum on F-5 (the review of PRs 1273 and 1277): a delete stopped because D1 describes the recorded
      // ID under another name is a try that decided nothing, so twelve in a row reach operators as
      // `service_delete_failing`, by the database's name, and nothing is deleted.
      it("tells operators of a service database whose deletion keeps failing, a delete stopped on another name among them", async () => {
        const r = await room();
        expect(await make(r, "production")).toEqual({ code: "made" });
        const [db] = await resources(r);
        expect((await del(r)).status).toBe(200);
        const told = async () => ((await stub(r.id).fetch("https://do/internal/takedown-check", { method: "POST", body: JSON.stringify({ kind: "wake" }) }).then((res: Response) => res.json() as Promise<any>)).findings as any[])
          .filter((f) => f.code === "service_delete_failing");
        await inRoom(r.id, (sql) => sql.exec("UPDATE app_service_deletion SET attempts = 10"));
        await stores("/fault", { op: "read", kind: "otherName", times: 2 });
        // The eleventh try: not yet told.
        await pass(r, T);
        expect((await owed(r)).map((row) => row.attempts)).toEqual([11]);
        expect(await told()).toEqual([]);
        // The twelfth: told, `unconfirmed` since nothing can reach it, and still nothing deleted.
        const [{ next_at: next }] = await owed(r);
        await pass(r, next);
        expect((await owed(r)).map((row) => row.attempts)).toEqual([12]);
        expect(await told()).toEqual([{ code: "service_delete_failing", subject: db.resource_name, detail: "unconfirmed" }]);
        expect(await calls()).toEqual([["read", db.resource_id], ["read", db.resource_id]]);
        expect((await storeState()).databases).toEqual([{ uuid: db.resource_id, name: db.resource_name }]);
        // A served release whose record binds it: `held`. (The service is gone, so the record is written here.)
        const release = RELEASE(7);
        await inRoom(r.id, (sql) => {
          sql.exec("INSERT INTO release (id, commit_sha, state, label, config_version, release_epoch, script_name, script_release_id, requested_by, requested_at, approved_by, approved_at, updated_at) VALUES (?, ?, 'served', ?, 1, 0, ?, ?, 'per_x', 1, 'per_x', 1, 1)",
            release, "ab".repeat(20), r.label, `${r.label}.${release}`, release);
          sql.exec("INSERT INTO release_services (release_id, services_version, bindings_json) VALUES (?, 1, ?)", release,
            JSON.stringify([{ binding: "ORDERS", kind: "d1", service_id: `svc_${"0".repeat(32)}`, resource_id: db.resource_id }]));
        });
        expect(await told()).toEqual([{ code: "service_delete_failing", subject: db.resource_name, detail: "held" }]);
        // Described as recorded and nothing reaching it: deleted, read gone once, its count set back, and no longer told.
        await inRoom(r.id, (sql) => { sql.exec("DELETE FROM release_services"); sql.exec("DELETE FROM release"); });
        const [{ next_at: again }] = await owed(r);
        await pass(r, again);
        expect((await owed(r)).map((row) => [row.attempts, row.first_gone_at !== null])).toEqual([[0, true]]);
        expect(await told()).toEqual([]);
      });

      // Ruling 117's addendum on F-10 (the architect, 2026-12-15): Ship off refuses what publishes or changes what's
      // live, but deleting a service only takes away, as ruling 36 allows the other removals. So a room where Ship is
      // off, or locked off in an existing-repository room, can still delete a service added before. Who may is
      // unchanged.
      it("is allowed with Ship off, a removal, and still only to the room's owner and admins as people", async () => {
        const r = await room();
        await inRoom(r.id, (sql) => void sql.exec("INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1)", r.owner.id));
        const v = await version(r);
        // Adding is still refused: it changes what a release carries.
        expect((await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-services`, { binding: "AUDIT", kind: "d1", expected_version: v }))).code).toBe("ship_off");
        // An agent, and a person outside the room, still may not.
        for (const who of [{ id: "agt_svcdel_ship", org: r.owner.org, kind: "agent" as const }, { id: "per_svcdel_stranger", org: "org_svcdel_elsewhere" }]) {
          expect((await del(r, { confirm: "ORDERS", expected_version: v }, who)).status, who.id).not.toBe(200);
        }
        expect(await all(r.id, "SELECT binding FROM app_service")).toEqual([{ binding: "ORDERS" }]);
        const answer = await del(r, { confirm: "ORDERS", expected_version: v });
        expect([answer.status, answer.code]).toEqual([200, undefined]);
        expect(answer.body.services).toEqual([]);
        expect(await all(r.id, "SELECT count(*) AS n FROM app_service")).toEqual([{ n: 0 }]);
      });

      it("is allowed in an archived room, since it only takes away", async () => {
        const r = await room();
        await inRoom(r.id, (sql) => sql.exec("UPDATE workspace SET status = 'archived'"));
        expect((await del(r)).status).toBe(200);
        expect(await all(r.id, "SELECT count(*) AS n FROM app_service")).toEqual([{ n: 0 }]);
      });

      it("answers as an unknown route while APP_SERVICES is off", async () => {
        const r = await room();
        const off = await switchedOn(async () => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-services/ORDERS/delete`, { confirm: "ORDERS", expected_version: 1 }), { services: false });
        expect(off.status).toBe(404);
        expect(await all(r.id, "SELECT count(*) AS n FROM app_service")).toEqual([{ n: 1 }]);
      });
    });

    describe("the job settles first", () => {
      it("finds a lost create by its name, records a live one made, gives a never-sent name's place back at once, and only then deletes", async () => {
        const r = await room();
        // ORDERS production: a create whose answer and whose settling list were both lost. The database exists.
        await stores("/fault", { op: "create", kind: "lost", times: 1 });
        await stores("/fault", { op: "list", kind: "lost", times: 1 });
        expect(await make(r, "production")).toEqual({ code: "service_list_unknown" });
        // ORDERS preview: a name the ledger took, and no create ever sent.
        const never = `podster-svc-${"7".repeat(32)}`;
        const [orders] = await all(r.id, "SELECT id FROM app_service WHERE binding = 'ORDERS'");
        await inRoom(r.id, (sql) => sql.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, state, updated_at) VALUES (?, 'preview', ?, 'creating', 1)", orders.id, never));
        await principal(r.ledger).fetch("https://principal/internal/service-ledger-reserve", { method: "POST", body: JSON.stringify({ resource_name: never, workspace_id: r.id }) });
        // AUDIT production, live: lost the same way, and not owed.
        expect((await switchedOn(() => api(r.owner, "POST", `/v1/workspaces/${r.id}/app-services`, { binding: "AUDIT", kind: "d1", expected_version: 1 }))).status).toBe(200);
        await stores("/fault", { op: "create", kind: "lost", times: 1 });
        await stores("/fault", { op: "list", kind: "lost", times: 1 });
        expect(await make(r, "production", "AUDIT")).toEqual({ code: "service_list_unknown" });
        const lost = (await storeState()).databases;
        expect(lost).toHaveLength(2);
        expect(await held(r)).toHaveLength(3);
        await stores("/reset");
        await stores("/seed", { entries: lost });
        expect((await del(r)).status).toBe(200);
        expect((await owed(r)).map((row) => [row.environment, row.resource_id, row.create_sent_at === null])).toEqual([["preview", null, true], ["production", null, false]]);
        // Pass one: one whole list, before anything is deleted. The lost create is found by its name; the live one is
        // recorded made; the never-sent name is gone at once and its place given back.
        await pass(r, T);
        expect(await calls()).toEqual([["list", ""]]);
        const [preview, production] = await owed(r);
        expect(preview).toMatchObject({ gone_at: T, place_released_at: T });
        const ordersDb = lost.find((db) => db.name === production.resource_name)!;
        expect(production).toMatchObject({ resource_id: ordersDb.uuid, gone_at: null, next_at: T });
        expect((await resources(r)).map((row) => [row.state, row.resource_id])).toEqual([["made", lost.find((db) => db !== ordersDb)!.uuid]]);
        expect((await held(r)).sort()).toEqual([production.resource_name, lost.find((db) => db !== ordersDb)!.name].sort());
        // Pass two: now it is deleted by the ID found, and read.
        await pass(r, T);
        expect((await calls()).slice(1)).toEqual([["read", ordersDb.uuid], ["delete", ordersDb.uuid], ["read", ordersDb.uuid]]);
        await pass(r, T + SPAN);
        expect((await owed(r))[1]).toMatchObject({ gone_at: T + SPAN, place_released_at: T + SPAN });
        // The live database was never deleted.
        expect((await storeState()).databases.map((db) => db.name)).toEqual([lost.find((db) => db !== ordersDb)!.name]);
        expect(await held(r)).toHaveLength(1);
      });

      it("counts a lost create never made only on two whole lists without it, ten minutes apart", async () => {
        const r = await room();
        await stores("/fault", { op: "create", kind: "refused", times: 1 });
        expect(await make(r, "production")).toEqual({ code: "service_create_failed" });
        // A refused create records its time: settled by the list all the same, never trusted alone.
        expect((await del(r)).status).toBe(200);
        await pass(r, T);
        expect((await owed(r))[0]).toMatchObject({ first_gone_at: T, gone_at: null, next_at: T + SPAN });
        await pass(r, T + SPAN);
        expect((await owed(r))[0]).toMatchObject({ gone_at: T + SPAN, place_released_at: T + SPAN });
        expect((await calls()).filter(([op]) => op !== "create")).toEqual([["list", ""], ["list", ""]]);
      });

      it("holds a delete while anything can reach the database, whatever the cause", async () => {
        const r = await room();
        expect(await make(r, "production")).toEqual({ code: "made" });
        const release = await boundRelease(r, "replaced");
        // Owed by a retired label while a host still names the script: the job sends nothing.
        await inRoom(r.id, (sql) => {
          sql.exec("INSERT INTO serve_state (host, kind, label, label_current, release_id, script_name, version, updated_at) VALUES ('held.example', 'default', ?, 1, ?, ?, 2, 1)", r.label, release, `${r.label}.${release}`);
          sql.exec("INSERT INTO app_service_deletion (resource_name, service_id, environment, resource_id, create_sent_at, cause, owed_at, attempts, next_at, updated_at) SELECT resource_name, service_id, environment, resource_id, create_sent_at, 'label_retired', ?1, 0, ?1, ?1 FROM app_service_resource", T);
          sql.exec("DELETE FROM app_service_resource");
        });
        await pass(r, T);
        expect(await calls()).toEqual([]);
        expect((await owed(r))[0]).toMatchObject({ attempts: 1, next_at: T + 5_000 });
        // The host serves nothing now: deleted.
        await inRoom(r.id, (sql) => sql.exec("UPDATE serve_state SET label = NULL, label_current = NULL, release_id = NULL, script_name = NULL"));
        await pass(r, T + 5_000);
        expect((await calls()).map(([op]) => op)).toEqual(["read", "delete", "read"]);
      });
    });

    describe("the job matches a release's record by the database, not the service (PR 994's review, item 1)", () => {
      /** Owes the room's `environment` database as a retired label does, by the room's own transaction's move. */
      const retire = (r: Room, environment: string) => inRoom(r.id, (sql) => {
        sql.exec("INSERT INTO app_service_deletion (resource_name, service_id, environment, resource_id, create_sent_at, cause, owed_at, attempts, next_at, updated_at) SELECT resource_name, service_id, environment, resource_id, create_sent_at, 'label_retired', ?1, 0, ?1, ?1 FROM app_service_resource WHERE environment = ?2", T, environment);
        sql.exec("DELETE FROM app_service_resource WHERE environment = ?", environment);
      });

      it("deletes a deleted preview's database while production's, of the same service, is live", async () => {
        const r = await room();
        expect(await make(r, "preview")).toEqual({ code: "made" });
        expect(await make(r, "production")).toEqual({ code: "made" });
        const [preview, production] = await resources(r);
        await boundRelease(r, "served");
        await retire(r, "preview");
        await pass(r, T);
        expect(await calls()).toEqual([["read", preview.resource_id], ["delete", preview.resource_id], ["read", preview.resource_id]]);
        await pass(r, T + SPAN);
        expect((await owed(r))[0]).toMatchObject({ gone_at: T + SPAN, place_released_at: T + SPAN });
        // Production's, still served, is untouched.
        expect((await storeState()).databases.map((db) => db.uuid)).toEqual([production.resource_id]);
      });

      it("deletes the old production database once the app is republished under a new label with a new one", async () => {
        const r = await room();
        expect(await make(r, "production")).toEqual({ code: "made" });
        const [old] = await resources(r);
        // Unpublished for good: the label retires and its production database is owed.
        await boundRelease(r, "unpublished");
        await retire(r, "production");
        const label = `${r.label.slice(0, 20)}n`;
        await inRoom(r.id, (sql) => {
          sql.exec("UPDATE app_label SET current = NULL, retired_at = 2 WHERE label = ?", r.label);
          sql.exec("INSERT INTO app_label (label, current, created_at) VALUES (?, 1, 3)", label);
        });
        // Republished: the next release makes a new database for the same service and serves it.
        expect(await make(r, "production")).toEqual({ code: "made" });
        const [fresh] = await resources(r);
        await boundRelease(r, "served", 2, label);
        await pass(r, T);
        expect(await calls()).toEqual([["read", old.resource_id], ["delete", old.resource_id], ["read", old.resource_id]]);
        await pass(r, T + SPAN);
        expect((await owed(r))[0]).toMatchObject({ resource_id: old.resource_id, gone_at: T + SPAN });
        expect((await storeState()).databases.map((db) => db.uuid)).toEqual([fresh.resource_id]);
      });
    });

    describe("an operator's delete", () => {
      const ask = (label: string, who: Who = OPERATOR) => switchedOn(() => api(who, "POST", `/v1/moderation/apps/${label}/delete-services`, { reason: "abuse" }));

      it("suspends the current app first, then owes every service's databases as Podster's act", async () => {
        const r = await room();
        expect(await make(r, "production")).toEqual({ code: "made" });
        expect((await ask(r.label, r.owner)).code).toBe("not_allowed");
        expect((await switchedOn(() => api(OPERATOR, "POST", `/v1/moderation/apps/${r.label}/delete-services`, { reason: "abuse" }), { services: false })).status).toBe(404);
        const answer = await ask(r.label);
        expect(answer.status).toBe(200);
        expect(answer.body).toMatchObject({ label: r.label, services: 1 });
        expect(answer.body.deletions.map((d: any) => [d.environment, d.cause])).toEqual([["production", "operator_takedown"]]);
        expect(answer.text).not.toMatch(/podster-svc-/);
        expect(await all(r.id, "SELECT suspended_at IS NOT NULL AS suspended FROM app_label WHERE label = ?", r.label)).toEqual([{ suspended: 1 }]);
        expect(await all(r.id, "SELECT count(*) AS n FROM app_service")).toEqual([{ n: 0 }]);
        expect(await all(r.id, "SELECT actor_id, action FROM audit_event WHERE action LIKE 'app%' ORDER BY created_at, action")).toEqual([
          { actor_id: r.owner.id, action: "app_service.added" }, { actor_id: "podster", action: "app.suspended" }, { actor_id: "podster", action: "app_service.delete_owed" },
        ]);
        expect(JSON.stringify(await all(r.id, "SELECT * FROM event WHERE type LIKE 'app%'"))).not.toContain(OPERATOR.id);
        const actions = await runInDurableObject(moderation(), (_: any, state: any) => state.storage.sql.exec("SELECT action, outcome FROM operator_action WHERE subject = ?", r.label).toArray());
        expect(actions).toEqual([{ action: "delete_services", outcome: "done" }]);
        // Asking again changes nothing.
        expect((await ask(r.label)).body).toMatchObject({ services: 0 });
      });

      it("owes nothing more for a retired label, and leaves the room's current app alone", async () => {
        const r = await room();
        const retired = `${r.label}r`;
        await inRoom(r.id, (sql) => {
          sql.exec("UPDATE app_label SET current = NULL, retired_at = 1 WHERE label = ?", r.label);
          sql.exec("INSERT INTO app_label (label, current, created_at) VALUES (?, 1, 2)", retired);
        });
        const answer = await ask(r.label);
        expect(answer.body).toMatchObject({ label: r.label, services: 0, deletions: [] });
        expect(await all(r.id, "SELECT count(*) AS n FROM app_service")).toEqual([{ n: 1 }]);
        expect(await all(r.id, "SELECT count(*) AS n FROM app_label WHERE suspended_at IS NOT NULL")).toEqual([{ n: 0 }]);
      });
    });

    describe("rooms erased while still owing deletions (ruling of 2026-12-12)", () => {
      const DAY = 24 * 60 * 60 * 1000;
      const HOURLY = "0 * * * *";
      const INDEX = () => principal("deleted_rooms_index");
      const owingRow = (id: string) => runInDurableObject(INDEX(), (_: any, state: any) =>
        state.storage.sql.exec("SELECT owed, oldest_owed_at, noted_at, wake_attempts, next_wake_at FROM owing_room WHERE workspace_id = ?", id).toArray()) as Promise<any[]>;
      const owingList = async () => (await api(OPERATOR, "GET", "/v1/moderation/deleted-workspaces/owing")).body.workspaces as any[];
      /** The Worker's hourly schedule, with no content provider, so only the wake can call anything. */
      async function hourly() {
        const ctx = createExecutionContext();
        await new (ApiWorker as any)(ctx, { ...env, CONTENT_DOMAIN: undefined }).scheduled(createScheduledController({ cron: HOURLY, scheduledTime: new Date() }));
        await waitOnExecutionContext(ctx);
      }

      it("is woken from the index only while APP_SERVICES is on, and leaves the owing list after its last confirmed delete, databases and stores both", async () => {
        const r = await room();
        expect(await make(r, "production")).toEqual({ code: "made" });
        const [db] = await resources(r);
        // A retired label's store, owed its deletion, whose job a test switch holds until the databases are done.
        const store = { uuid: crypto.randomUUID(), name: `podster-store-${crypto.randomUUID().replace(/-/g, "")}` };
        await stores("/seed", { entries: [store] });
        const retired = `${r.label}r`;
        await inRoom(r.id, (sql) => {
          sql.exec("CREATE TABLE test_app_store_provider_off (x INTEGER)");
          sql.exec("INSERT INTO app_label (label, kind, current, created_at, retired_at) VALUES (?, 'production', NULL, 1, 2)", retired);
          sql.exec("INSERT INTO app_store (label, kind, store_name, store_id, recorded_at, create_sent_at, made_at, delete_owed_at, delete_cause, delete_next_at, updated_at) VALUES (?, 'd1', ?, ?, 1, 1, 2, ?, 'label_retired', ?, 1)", retired, store.name, store.uuid, T - 1000, T);
        });
        // The owner deletes the room, with APP_SERVICES off: the database is owed and nothing deletes it.
        const [{ name, policy_version }] = await all(r.id, "SELECT name, policy_version FROM workspace");
        expect((await api(r.owner, "POST", `/v1/workspaces/${r.id}/delete`, { confirm_name: name, policy_version })).status).toBe(200);
        await pass(r, T, { services: false });
        expect(await calls()).toEqual([]);
        // Seven days on, the erasure: noted as owing first, the database and the store both counted.
        const [{ deleted_at }] = await all(r.id, "SELECT deleted_at FROM room_deletion");
        await inRoom(r.id, (sql) => {
          sql.exec("CREATE TABLE test_deletion_now (at INTEGER)");
          sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deleted_at + 7 * DAY + 1);
        });
        await pass(r, T, { services: false });
        expect((await all(r.id, "SELECT erased_at IS NOT NULL AS erased FROM room_deletion"))[0].erased).toBe(1);
        const [{ owed_at }] = await all(r.id, "SELECT owed_at FROM app_service_deletion");
        expect((await owingList()).find((w) => w.workspace_id === r.id)).toEqual({ workspace_id: r.id, deleted_at, owed: 2, oldest_owed_at: Math.min(owed_at, T - 1000) });
        expect(await calls()).toEqual([]);
        // Off: the hourly schedule calls nothing, not the index, not the room, not D1, and the room's alarm stays unset.
        await runInDurableObject(stub(r.id), (_: any, state: any) => clearAlarm(state));
        const before = await owingRow(r.id);
        await hourly();
        expect(await owingRow(r.id)).toEqual(before);
        expect(await nextAlarm(stub(r.id))).toBeNull();
        expect(await calls()).toEqual([]);
        expect((await owed(r))[0]).toMatchObject({ resource_id: db.resource_id, gone_at: null, attempts: 0 });
        // On: the room is asked what it owes, which arms its alarm, and the index records its answer.
        await switchedOn(() => hourly());
        expect(await nextAlarm(stub(r.id))).not.toBeNull();
        const [woken] = await owingRow(r.id);
        expect(woken).toMatchObject({ owed: 2, wake_attempts: 0 });
        expect(woken.next_wake_at).toBeGreaterThan(before[0].next_wake_at);
        // Its deletion job runs: the database deleted by its ID and read gone twice, ten minutes apart, its place given back.
        await pass(r, T);
        expect(await calls()).toEqual([["read", db.resource_id], ["delete", db.resource_id], ["read", db.resource_id]]);
        await pass(r, T + SPAN);
        expect(await calls()).toEqual([["read", db.resource_id], ["delete", db.resource_id], ["read", db.resource_id], ["read", db.resource_id]]);
        expect((await owed(r))[0]).toMatchObject({ gone_at: T + SPAN, place_released_at: T + SPAN });
        expect(await held(r)).toEqual([]);
        // The store is still owed: the room stays listed, its count noted down.
        expect((await owingList()).find((w) => w.workspace_id === r.id)).toMatchObject({ owed: 1, oldest_owed_at: T - 1000 });
        // The store's job runs too; its confirmed delete is the last, and the room leaves the list.
        await inRoom(r.id, (sql) => void sql.exec("DROP TABLE test_app_store_provider_off"));
        await pass(r, T + SPAN);
        expect((await calls()).filter(([, key]) => key === store.uuid)).toEqual([["read", store.uuid], ["delete", store.uuid], ["read", store.uuid]]);
        expect(await owingRow(r.id)).toHaveLength(1);
        await pass(r, T + 2 * SPAN);
        expect(await all(r.id, "SELECT gone_at FROM app_store WHERE label = ?", retired)).toEqual([{ gone_at: T + 2 * SPAN }]);
        expect(await owingRow(r.id)).toEqual([]);
        expect((await owingList()).some((w) => w.workspace_id === r.id)).toBe(false);
        // Nothing more is sent, and a later wake finds nothing to ask.
        const sent = (await calls()).length;
        await switchedOn(() => hourly());
        expect(await calls()).toHaveLength(sent);
      });

      it("is migrated by its own alarm after a deploy while it owes a store, so the store's deletion goes on with APP_SERVICES off (PR 1154's review)", async () => {
        const r = await room();
        const store = { uuid: crypto.randomUUID(), name: `podster-store-${crypto.randomUUID().replace(/-/g, "")}` };
        await stores("/seed", { entries: [store] });
        const retired = `${r.label}r`;
        await inRoom(r.id, (sql) => {
          sql.exec("CREATE TABLE test_app_store_provider_off (x INTEGER)");
          sql.exec("INSERT INTO app_label (label, kind, current, created_at, retired_at) VALUES (?, 'production', NULL, 1, 2)", retired);
          sql.exec("INSERT INTO app_store (label, kind, store_name, store_id, recorded_at, create_sent_at, made_at, delete_owed_at, delete_cause, delete_next_at, updated_at) VALUES (?, 'd1', ?, ?, 1, 1, 2, ?, 'label_retired', ?, 1)", retired, store.name, store.uuid, T - 1000, T);
        });
        const [{ name, policy_version }] = await all(r.id, "SELECT name, policy_version FROM workspace");
        expect((await api(r.owner, "POST", `/v1/workspaces/${r.id}/delete`, { confirm_name: name, policy_version })).status).toBe(200);
        await pass(r, T, { services: false });
        const [{ deleted_at }] = await all(r.id, "SELECT deleted_at FROM room_deletion");
        await inRoom(r.id, (sql) => {
          sql.exec("CREATE TABLE test_deletion_now (at INTEGER)");
          sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deleted_at + 7 * DAY + 1);
        });
        await pass(r, T, { services: false });
        expect((await all(r.id, "SELECT erased_at IS NOT NULL AS erased FROM room_deletion"))[0].erased).toBe(1);
        expect((await owingRow(r.id)).map((row) => row.owed)).toEqual([1]);
        // A deploy adds a step the erased room hasn't run, and the store provider is configured.
        const newest = await inRoom(r.id, schemaVersionOf);
        await inRoom(r.id, (sql) => {
          rewindTo(sql, 111);
          sql.exec("DROP TABLE test_app_store_provider_off");
        });
        // Its own alarm migrates it, with APP_SERVICES off and no wake.
        await pass(r, T, { services: false });
        expect(await inRoom(r.id, schemaVersionOf)).toBe(newest);
        // Then the store's deletion runs, and its confirmed delete takes the room off the owing list.
        await pass(r, T, { services: false });
        expect((await calls()).filter(([, key]) => key === store.uuid)).toEqual([["read", store.uuid], ["delete", store.uuid], ["read", store.uuid]]);
        await pass(r, T + SPAN, { services: false });
        expect(await all(r.id, "SELECT gone_at FROM app_store WHERE label = ?", retired)).toEqual([{ gone_at: T + SPAN }]);
        expect(await owingRow(r.id)).toEqual([]);
      });

      it("takes a room off the owing list when its wake answers it owes nothing, a room never made included (ruling of 2026-12-12)", async () => {
        // A room the index lists whose own records owe nothing (as after a lost note of its last delete), and an unknown
        // room ID that answers the same.
        const r = await room();
        const ghost = `ws_ghost_${crypto.randomUUID().replace(/-/g, "")}`;
        for (const id of [r.id, ghost]) {
          await INDEX().fetch("https://principal/internal/deleted-rooms-owing", { method: "POST", body: JSON.stringify({ workspace_id: id, deleted_at: 1, owed: 1, oldest_owed_at: 1 }) });
        }
        await switchedOn(() => hourly());
        expect(await owingRow(r.id)).toEqual([]);
        expect(await owingRow(ghost)).toEqual([]);
      });
    });

    describe("the reconcile and the ledger", () => {
      it("the room's answer to the store reconcile names its service databases, made or owed and not yet gone", async () => {
        const r = await room();
        expect(await make(r, "preview")).toEqual({ code: "made" });
        expect(await make(r, "production")).toEqual({ code: "made" });
        const names = (await resources(r)).map((row) => row.resource_name).sort();
        const question = () => stub(r.id).fetch("https://do/internal/takedown-check", { method: "POST", body: JSON.stringify({ kind: "store", label: r.label }) }).then((res: Response) => res.json() as Promise<any>);
        expect((await question()).services).toEqual(names);
        await inRoom(r.id, (sql) => sql.exec("UPDATE app_service SET state = 'disconnected'"));
        expect((await del(r)).status).toBe(200);
        expect((await question()).services).toEqual(names);
        await inRoom(r.id, (sql) => sql.exec("UPDATE app_service_deletion SET gone_at = 1"));
        expect((await question()).services).toEqual([]);
      });

      it("counts stores toward the deployment's 200 databases and the owner's ceiling, never refusing a store", async () => {
        const ledger = `svc_ledger_stores_${crypto.randomUUID()}`;
        const call = (path: string, body: unknown) => principal(ledger).fetch(`https://principal/internal/service-ledger-${path}`, { method: "POST", body: JSON.stringify(body) })
          .then(async (res: Response) => ({ status: res.status, body: (await res.json().catch(() => null)) as any }));
        const store = (n: number) => `podster-store-${n.toString(16).padStart(32, "0")}`;
        const svc = (n: number) => `podster-svc-${n.toString(16).padStart(32, "0")}`;
        // Ruling 117, F-2: until a whole store walk has said the stores are counted, nothing is reserved, however
        // empty the ledger looks, and nothing is held for it.
        expect((await call("reserve", { resource_name: svc(0), workspace_id: "ws_a" })).body).toEqual({ reserved: false, reason: "stores_uncounted" });
        expect((await call("stores-counted", { walk: 0 })).status).toBe(400);
        expect((await call("stores-counted", {})).status).toBe(400);
        expect((await call("reserve", { resource_name: svc(0), workspace_id: "ws_a" })).body).toEqual({ reserved: false, reason: "stores_uncounted" });
        expect((await call("stores-counted", { walk: 3 })).body).toEqual({ counted: true });
        // Said again, it changes nothing.
        expect((await call("stores-counted", { walk: 4 })).body).toEqual({ counted: true });
        expect(await runInDurableObject(principal(ledger), (_: any, state: any) => state.storage.sql.exec("SELECT walk FROM stores_counted").toArray())).toEqual([{ walk: 3 }]);
        // Ruling 117's addendum on F-2: nor until a whole list of D1's databases has arrived, since stores D1 lists count.
        expect((await call("reserve", { resource_name: svc(0), workspace_id: "ws_a" })).body).toEqual({ reserved: false, reason: "stores_uncounted" });
        expect((await call("listed-stores", { names: [] })).body).toEqual({ listed: 0 });
        for (let n = 0; n < 50; n++) expect((await call("reserve", { resource_name: svc(n), workspace_id: "ws_a" })).body).toEqual({ reserved: true });
        // Two stores, noted: 52 databases, 24.96 USD a month. Noting is never refused, and once per name.
        expect((await call("note-store", { resource_name: store(1), workspace_id: "ws_a" })).body).toEqual({ noted: true });
        expect((await call("note-store", { resource_name: store(2), workspace_id: "ws_b" })).body).toEqual({ noted: true });
        expect((await call("note-store", { resource_name: store(2), workspace_id: "ws_a" })).body).toEqual({ noted: false });
        expect((await call("note-store", { resource_name: svc(99), workspace_id: "ws_a" })).status).toBe(400);
        // The 53rd database is refused, though only 50 are services.
        expect((await call("reserve", { resource_name: svc(50), workspace_id: "ws_a" })).body).toEqual({ reserved: false, reason: "spend_ceiling" });
        // A store's place goes back only to its own room; then the service fits.
        expect((await call("release", { resource_name: store(2), workspace_id: "ws_a" })).body).toEqual({ released: false });
        expect((await call("release", { resource_name: store(2), workspace_id: "ws_b" })).body).toEqual({ released: true });
        expect((await call("reserve", { resource_name: svc(50), workspace_id: "ws_a" })).body).toEqual({ reserved: true });
      });

      // Ruling 117's addendum on F-2 (the architect, 2026-12-15): orphans count against the ceiling. The store reconcile
      // sends each whole list's `podster-store-` names, and a reservation counts the stores the rooms record and the ones
      // D1 lists together, each name once.
      it("counts every store D1 lists, orphans no room records among them, each name once, and keeps the latest list", async () => {
        const ledger = `svc_ledger_listed_${crypto.randomUUID()}`;
        const call = (path: string, body: unknown) => principal(ledger).fetch(`https://principal/internal/service-ledger-${path}`, { method: "POST", body: JSON.stringify(body) })
          .then(async (res: Response) => ({ status: res.status, body: (await res.json().catch(() => null)) as any }));
        const store = (n: number) => `podster-store-${n.toString(16).padStart(32, "0")}`;
        const svc = (n: number) => `podster-svc-${n.toString(16).padStart(32, "0")}`;
        expect((await call("stores-counted", { walk: 1 })).body).toEqual({ counted: true });
        expect((await call("listed-stores", { names: [] })).body).toEqual({ listed: 0 });
        for (let n = 0; n < 49; n++) expect((await call("reserve", { resource_name: svc(n), workspace_id: "ws_a" })).body).toEqual({ reserved: true });
        // One store a room records, which D1 lists too, and two orphans no room records: 52 databases, each name once.
        expect((await call("note-store", { resource_name: store(1), workspace_id: "ws_a" })).body).toEqual({ noted: true });
        expect((await call("listed-stores", { names: [store(1), store(2), store(3)] })).body).toEqual({ listed: 3 });
        expect((await call("reserve", { resource_name: svc(49), workspace_id: "ws_a" })).body).toEqual({ reserved: false, reason: "spend_ceiling" });
        // A list that isn't of stores' names only, or is longer than the reconcile reads, is refused whole, and the list
        // before is kept.
        expect((await call("listed-stores", { names: [store(1), svc(5)] })).status).toBe(400);
        expect((await call("listed-stores", { names: [store(1), "app-db"] })).status).toBe(400);
        expect((await call("listed-stores", { names: Array.from({ length: 2001 }, (_, n) => store(n)) })).status).toBe(400);
        expect((await call("listed-stores", {})).status).toBe(400);
        expect((await call("reserve", { resource_name: svc(49), workspace_id: "ws_a" })).body).toEqual({ reserved: false, reason: "spend_ceiling" });
        // One orphan gone from the list: 51 databases, and the 52nd fits.
        expect((await call("listed-stores", { names: [store(1), store(2)] })).body).toEqual({ listed: 2 });
        expect((await call("reserve", { resource_name: svc(49), workspace_id: "ws_a" })).body).toEqual({ reserved: true });
      });
    });
  });
}
