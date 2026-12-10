import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// Issue 892, slice 1 (decision 279; docs/spec/MANAGED-SERVICES-BUILD.md): a room's managed app services, D1 only. The
// room's owner and admins, as people, add, disconnect and reconnect them; never an agent. People and agents with a role but
// a guest's read binding names, kinds and states; guests and public-claim participants nothing. No command calls
// Cloudflare: making a database is `app-services-make.cases.ts`, inside `app-store.spec.ts`, which owns D1's stand-in.
// The routes are there only while `RELEASES` and `APP_SERVICES` are both on.
//
// The design's acceptance tests (MANAGED-SERVICES.md, section 10) this slice can show locally; none has run against
// staging, and none counts as passed until it has:
//   SVC-02 (writes) agents, members, guests and public-claim participants refused: here. No write capability exists:
//          the contract's person_only list.
//   SVC-03 (part) no read, event or audit carries a database's name or ID: here and in the make cases.
//   SVC-08 (part) the 3rd service (STORE counted), a reserved name, a name a variable has: here; the deployment ceiling in
//          the make cases.
// Slice 2 adds `renameAppService` here (who, its codes, what it leaves behind); binding at upload, rule 3(b), the
// approval's version and the rollback rule are in `app-store-make.cases.ts`, `script-bindings.cases.ts` and
// `release-approval.spec.ts`. Left for later slices: SVC-06, SVC-09, SVC-10, and every one against staging.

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
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `svc-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());

/** Release, app variables and managed services switched on while `run` runs; `services: false` leaves the last off. */
async function switchedOn<T>(run: () => Promise<T>, { releases = true, services = true } = {}): Promise<T> {
  const tables = ["test_app_env_on", releases && "test_releases_on", services && "test_app_services_on"].filter(Boolean) as string[];
  for (const table of tables) await BINDINGS.DB.prepare(`CREATE TABLE ${table} (x INTEGER)`).run();
  try { return await run(); } finally { for (const table of tables) await BINDINGS.DB.prepare(`DROP TABLE ${table}`).run(); }
}

const AGENT_ORG = "org_svc_agents";
const agents = {
  member: { id: "agt_svc_member", org: AGENT_ORG, kind: "agent" } as Who,
  admin: { id: "agt_svc_admin", org: AGENT_ORG, kind: "agent" } as Who,
  guest: { id: "agt_svc_guest", org: AGENT_ORG, kind: "agent" } as Who,
  claimed: { id: "agt_svc_claim", org: AGENT_ORG, kind: "agent" } as Who,
};
let rooms = 0;
const made: string[] = [];

type Room = { room: string; owner: Who; admin: Who; member: Who; guest: Who };
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_svc_${n}`;
  const owner: Who = { id: `per_svc_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "Managed services" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_svc_adm_${n}`, org };
  const member: Who = { id: `per_svc_mem_${n}`, org };
  const guest: Who = { id: `per_svc_gst_${n}`, org };
  await inRoom(id, (sql) => {
    const add = (who: Who, kind: string, role: string, joinedVia: string | null = null) =>
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at, joined_via) VALUES (?, ?, ?, ?, ?, 1, ?)", who.id, kind, who.org, role, owner.id, joinedVia);
    const grant = (who: Who, tasks: string, artifacts: string, conversations: string, review: string) =>
      sql.exec("INSERT INTO access_grant (principal_id, tasks, artifacts, conversations, review, granted_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1)", who.id, tasks, artifacts, conversations, review, owner.id);
    add(admin, "person", "admin");
    add(member, "person", "member");
    grant(member, "all_create", "all", "all", "when_named");
    add(guest, "person", "guest");
    grant(guest, "own", "own", "own", "when_named");
    add(agents.member, "agent", "member");
    grant(agents.member, "all_create", "all", "all", "when_named");
    add(agents.admin, "agent", "admin");
    add(agents.guest, "agent", "guest");
    grant(agents.guest, "all_create", "all", "all", "when_named");
    add(agents.claimed, "agent", "guest", "public_claim");
    grant(agents.claimed, "own", "shared", "own", "none");
  });
  return { room: id, owner, admin, member, guest };
}

const base = (r: Room) => `/v1/workspaces/${r.room}/app-services`;
const read = (r: Room, who: Who = r.owner, opts?: { releases?: boolean; services?: boolean }) => switchedOn(() => api(who, "GET", base(r)), opts);
const add = (r: Room, binding: string, expected_version: number, who: Who = r.owner, extra: Record<string, unknown> = {}, idempotencyKey?: string) =>
  switchedOn(() => api(who, "POST", base(r), { binding, kind: "d1", expected_version, ...extra }, idempotencyKey));
const act = (r: Room, binding: string, action: "disconnect" | "reconnect", expected_version: number, who: Who = r.owner) =>
  switchedOn(() => api(who, "POST", `${base(r)}/${binding}/${action}`, { expected_version }));
const rename = (r: Room, from: string, to: unknown, expected_version: number, who: Who = r.owner, extra: Record<string, unknown> = {}) =>
  switchedOn(() => api(who, "POST", `${base(r)}/${from}/rename`, { binding: to, expected_version, ...extra }));
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
const everything = (r: Room) => inRoom(r.room, (sql) => JSON.stringify(["app_service", "app_service_state", "app_service_change", "app_service_resource", "audit_event", "event", "outbox"].map((t) => sql.exec(`SELECT * FROM ${t}`).toArray())));
const LIMITS = { databases_per_app: 3, store_counted: true, changes_per_day: 20, database_bytes: 500_000_000 };
/** A person's view of a database never made: no size either. */
const NONE = { state: "none", failure: null, storage: null };

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_svc_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("the switch", () => {
  it("answers every route as an unknown one while APP_SERVICES or RELEASES is off, writing nothing", async () => {
    const r = await room();
    for (const opts of [{ services: false }, { releases: false }, { releases: false, services: false }]) {
      expect(refused(await read(r, r.owner, opts)), JSON.stringify(opts)).toEqual([404, "not_found"]);
      expect(refused(await switchedOn(() => api(r.owner, "POST", base(r), { binding: "ORDERS", kind: "d1", expected_version: 0 }), opts))).toEqual([404, "not_found"]);
      expect(refused(await switchedOn(() => api(r.owner, "POST", `${base(r)}/ORDERS/disconnect`, { expected_version: 0 }), opts))).toEqual([404, "not_found"]);
    }
    expect(await all(r.room, "SELECT * FROM app_service")).toEqual([]);
  });

  it("is set by no environment: staging waits for the owner's F-2, F-4, spike S and a security review", () => {
    const wrangler: string = BINDINGS.TEST_WRANGLER;
    expect(wrangler).not.toMatch(/"APP_SERVICES"\s*:/);
  });
});

describe("who may change them", () => {
  it("the owner and an admin, as people; the set's version rises on each change, and disconnecting keeps the service", async () => {
    const r = await room();
    expect((await read(r)).body).toEqual({ version: 0, services: [], store: { production: null, preview: null }, cleanup: { production: null, preview: null }, deletions: [], limits: LIMITS });
    const added = await add(r, "ORDERS", 0);
    expect(added.status, added.text).toBe(200);
    expect(added.body).toEqual({ version: 1, limits: LIMITS, store: { production: null, preview: null }, cleanup: { production: null, preview: null }, deletions: [], services: [
      { id: expect.stringMatching(/^svc_[0-9a-f]{32}$/), binding: "ORDERS", kind: "d1", state: "connected", added_by: r.owner.id, added_at: expect.any(Number), updated_at: expect.any(Number), preview: NONE, production: NONE },
    ] });
    const off = await act(r, "ORDERS", "disconnect", 1, r.admin);
    expect(off.body.version).toBe(2);
    expect(off.body.services[0]).toMatchObject({ binding: "ORDERS", state: "disconnected", id: added.body.services[0].id });
    // Already so: written as nothing, the version unchanged.
    expect((await act(r, "ORDERS", "disconnect", 2)).body.version).toBe(2);
    const on = await act(r, "ORDERS", "reconnect", 2);
    expect(on.body.version).toBe(3);
    expect(on.body.services[0].state).toBe("connected");
  });

  it("never an agent, a member or a guest, whatever their role: refused before the body is read, writing nothing", async () => {
    const r = await room();
    await add(r, "ORDERS", 0);
    const before = await everything(r);
    for (const who of [r.member, r.guest, ...Object.values(agents)]) {
      expect(refused(await add(r, "AUDIT", 1, who)), who.id).toEqual([403, "not_allowed"]);
      expect(refused(await switchedOn(() => api(who, "POST", base(r), { nonsense: true }))), who.id).toEqual([403, "not_allowed"]);
      expect(refused(await act(r, "ORDERS", "disconnect", 1, who)), who.id).toEqual([403, "not_allowed"]);
    }
    expect(await everything(r)).toBe(before);
  });

  it("replays a stored answer only to one who still may, and refuses in an archived room or with Ship off", async () => {
    const r = await room();
    const first = await add(r, "ORDERS", 0, r.admin, {}, "svc-replay");
    expect(first.status).toBe(200);
    expect(await add(r, "ORDERS", 0, r.admin, {}, "svc-replay")).toMatchObject({ status: 200, body: first.body });
    await inRoom(r.room, (sql) => void sql.exec("UPDATE member SET role = 'member' WHERE principal_id = ?", r.admin.id));
    expect(refused(await add(r, "ORDERS", 0, r.admin, {}, "svc-replay"))).toEqual([403, "not_allowed"]);
    await inRoom(r.room, (sql) => void sql.exec("INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1)", r.owner.id));
    expect(refused(await add(r, "AUDIT", 1))).toEqual([409, "ship_off"]);
    expect(refused(await act(r, "ORDERS", "disconnect", 1))).toEqual([409, "ship_off"]);
    await inRoom(r.room, (sql) => { sql.exec("DELETE FROM ship_setting"); sql.exec("UPDATE workspace SET status = 'archived'"); });
    expect(refused(await add(r, "AUDIT", 1))).toEqual([409, "workspace_archived"]);
    expect(await all(r.room, "SELECT binding FROM app_service")).toEqual([{ binding: "ORDERS" }]);
  });
});

describe("who may read them", () => {
  it("people and agents with a role but a guest's read names; guests and public claims nothing", async () => {
    const r = await room();
    await add(r, "ORDERS", 0);
    for (const who of [r.owner, r.admin, r.member, agents.member, agents.admin]) {
      const answer = await read(r, who);
      expect([answer.status, answer.body.services.map((s: any) => s.binding)], who.id).toEqual([200, ["ORDERS"]]);
    }
    for (const who of [r.guest, agents.guest, agents.claimed]) {
      expect(refused(await read(r, who)), who.id).toEqual([403, "not_allowed"]);
    }
  });

  it("gives agents names, kinds and states only: no service ID, who added it, times or deletions (the architect's ruling on PR 1018)", async () => {
    const r = await room();
    await add(r, "ORDERS", 0);
    const none = { state: "none", failure: null };
    for (const who of [agents.member, agents.admin]) {
      const answer = await read(r, who);
      expect(answer.body, who.id).toEqual({
        version: 1,
        services: [{ binding: "ORDERS", kind: "d1", state: "connected", preview: none, production: none }],
        limits: LIMITS,
      });
      expect(answer.text, who.id).not.toMatch(/svc_|"per_|added_|updated_|deletions|storage|"store"|"bytes"|read_at/);
    }
    // People keep the whole set.
    const whole = await read(r, r.member);
    expect(Object.keys(whole.body).sort()).toEqual(["cleanup", "deletions", "limits", "services", "store", "version"]);
    expect(Object.keys(whole.body.services[0]).sort()).toEqual(["added_at", "added_by", "binding", "id", "kind", "preview", "production", "state", "updated_at"]);
  });
});

describe("what a change may be", () => {
  it("refuses each by its own code, writing nothing", async () => {
    const r = await room();
    expect((await switchedOn(() => api(r.owner, "PUT", `/v1/workspaces/${r.room}/app-env/API_BASE`, { kind: "plain", value: "https://example.com", expected_version: 0 }))).status).toBe(200);
    await add(r, "ORDERS", 0);
    const before = await everything(r);
    const cases: [unknown, number, string][] = [
      [{ binding: "orders", kind: "d1", expected_version: 1 }, 400, "service_name_invalid"],
      [{ binding: "STORE", kind: "d1", expected_version: 1 }, 400, "service_name_reserved"],
      [{ binding: "PODSTER_DB", kind: "d1", expected_version: 1 }, 400, "service_name_reserved"],
      [{ binding: "ORDERS", kind: "d1", expected_version: 1 }, 409, "service_name_taken"],
      [{ binding: "API_BASE", kind: "d1", expected_version: 1 }, 409, "service_name_taken"],
      [{ binding: "AUDIT", kind: "d1", expected_version: 0 }, 409, "version_conflict"],
      [{ binding: "CACHE", kind: "kv", expected_version: 1 }, 409, "service_kind_unavailable"],
      [{ binding: "FILES", kind: "r2", expected_version: 1 }, 409, "service_kind_unavailable"],
      [{ binding: "JOBS", kind: "queue", expected_version: 1 }, 409, "service_kind_unavailable"],
      [{ binding: "AUDIT", kind: "postgres", expected_version: 1 }, 400, "invalid_argument"],
      [{ binding: "AUDIT", kind: "d1", expected_version: 1, id: "podster-svc-0" }, 400, "invalid_argument"],
    ];
    for (const [body, status, code] of cases) {
      expect(refused(await switchedOn(() => api(r.owner, "POST", base(r), body))), JSON.stringify(body)).toEqual([status, code]);
    }
    expect(refused(await act(r, "AUDIT", "disconnect", 1))).toEqual([404, "not_found"]);
    expect(await everything(r)).toBe(before);
    // An app variable can't take a name a service binds: they share `env`.
    expect(refused(await switchedOn(() => api(r.owner, "PUT", `/v1/workspaces/${r.room}/app-env/ORDERS`, { kind: "plain", value: "x", expected_version: 1 })))).toEqual([409, "env_name_taken"]);
  });

  it("holds an app to 3 databases with STORE counted, disconnected services included", async () => {
    const r = await room();
    await add(r, "ORDERS", 0);
    expect((await add(r, "AUDIT", 1)).status).toBe(200);
    await act(r, "AUDIT", "disconnect", 2);
    expect(refused(await add(r, "THIRD", 3))).toEqual([409, "service_limit"]);
  });

  it("allows 20 changes a rolling day", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => { for (let n = 0; n < 20; n++) sql.exec("INSERT INTO app_service_change (at) VALUES (?)", Date.now() - n * 1000); });
    expect(refused(await add(r, "ORDERS", 0))).toEqual([429, "service_rate_limited"]);
    await inRoom(r.room, (sql) => void sql.exec("UPDATE app_service_change SET at = at - 86400000"));
    expect((await add(r, "ORDERS", 0)).status).toBe(200);
  });

  it("audits the binding name and tells the room's people by IDs only", async () => {
    const r = await room();
    await add(r, "ORDERS", 0);
    await act(r, "ORDERS", "disconnect", 1);
    const audited = await all(r.room, "SELECT actor_id, action, target_id, prior_json, new_json FROM audit_event WHERE action LIKE 'app_service.%' ORDER BY seq");
    expect(audited.map((a: any) => [a.actor_id, a.action, a.target_id, a.prior_json && JSON.parse(a.prior_json), JSON.parse(a.new_json)])).toEqual([
      [r.owner.id, "app_service.added", "app_service", null, { id: expect.stringMatching(/^svc_/), binding: "ORDERS", kind: "d1", state: "connected", version: 1 }],
      [r.owner.id, "app_service.disconnected", "app_service", { binding: "ORDERS", kind: "d1", state: "connected" }, { id: expect.stringMatching(/^svc_/), binding: "ORDERS", kind: "d1", state: "disconnected", version: 2 }],
    ]);
    const events = await all(r.room, "SELECT id, type, actor_id, subject_id, task_id FROM event WHERE type LIKE 'app_service.%' ORDER BY seq");
    expect(events.map(({ id: _, ...e }: any) => e)).toEqual([
      { type: "app_service.added", actor_id: r.owner.id, subject_id: null, task_id: null },
      { type: "app_service.disconnected", actor_id: r.owner.id, subject_id: null, task_id: null },
    ]);
    const told = await all(r.room, "SELECT recipient_principal_id AS who FROM outbox WHERE event_id = ?", events[0].id);
    expect(told.map((o: any) => o.who)).toEqual([r.admin.id]);
    const dump = await inRoom(r.room, (sql) => JSON.stringify(["event", "outbox"].map((t) => sql.exec(`SELECT * FROM ${t}`).toArray())));
    expect(dump).not.toContain("ORDERS");
  });

  it("holds each database record to its forms", async () => {
    const r = await room();
    await add(r, "ORDERS", 0);
    await inRoom(r.room, (sql) => {
      const id = sql.exec("SELECT id FROM app_service").one().id;
      sql.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, state, updated_at) VALUES (?, 'preview', ?, 'creating', 1)", id, `podster-svc-${"a".repeat(32)}`);
    });
    // The step's checks hold a record to its forms.
    await expect(inRoom(r.room, (sql) => sql.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, state, updated_at) VALUES (?, 'production', 'my-db', 'creating', 1)", `svc_${"0".repeat(32)}`))).rejects.toThrow();
    await expect(inRoom(r.room, (sql) => sql.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, state, updated_at) VALUES (?, 'production', ?, 'made', 1)", `svc_${"0".repeat(32)}`, `podster-svc-${"b".repeat(32)}`))).rejects.toThrow();
    expect(await all(r.room, "SELECT count(*) AS n FROM app_service_resource")).toEqual([{ n: 1 }]);
  });
});

// Issue 892, slice 2 (the build plan's question 7): renaming a service's binding. The service keeps its ID and its
// databases; only the name the next release binds them under changes, so the version rises and a release asked under
// the earlier one ends `release_services_changed`.
describe("renaming a service", () => {
  it("keeps the service and its databases under a new name, connected or not, and raises the version", async () => {
    const r = await room();
    const added = await add(r, "ORDERS", 0);
    const id = added.body.services[0].id;
    await inRoom(r.room, (sql) => void sql.exec("INSERT INTO app_service_resource (service_id, environment, resource_name, resource_id, state, made_at, updated_at) VALUES (?, 'production', ?, ?, 'made', 1, 1)", id, `podster-svc-${"c".repeat(32)}`, "0123abcd-4567-89ef-0123-456789abcdef"));
    const renamed = await rename(r, "ORDERS", "SALES", 1, r.admin);
    expect(renamed.status, renamed.text).toBe(200);
    expect(renamed.body.version).toBe(2);
    expect(renamed.body.services).toEqual([expect.objectContaining({ id, binding: "SALES", state: "connected", production: { state: "made", failure: null, storage: null } })]);
    // To the name it has: written as nothing.
    expect((await rename(r, "SALES", "SALES", 2)).body.version).toBe(2);
    await act(r, "SALES", "disconnect", 2);
    const again = await rename(r, "SALES", "LEDGER", 3);
    expect(again.body.services).toEqual([expect.objectContaining({ id, binding: "LEDGER", state: "disconnected" })]);
    expect(await all(r.room, "SELECT count(*) AS n FROM app_service_resource WHERE service_id = ?", id)).toEqual([{ n: 1 }]);
  });

  it("refuses each by its own code, writing nothing, and never to an agent, a member or a guest", async () => {
    const r = await room();
    expect((await switchedOn(() => api(r.owner, "PUT", `/v1/workspaces/${r.room}/app-env/API_BASE`, { kind: "plain", value: "https://example.com", expected_version: 0 }))).status).toBe(200);
    await add(r, "ORDERS", 0);
    await add(r, "AUDIT", 1);
    const before = await everything(r);
    const cases: [string, unknown, number, Record<string, unknown>, number, string][] = [
      ["orders", "SALES", 2, {}, 400, "service_name_invalid"],
      ["ORDERS", "sales", 2, {}, 400, "service_name_invalid"],
      ["ORDERS", "STORE", 2, {}, 400, "service_name_reserved"],
      ["ORDERS", "CF_DB", 2, {}, 400, "service_name_reserved"],
      ["ORDERS", "SALES", 1, {}, 409, "version_conflict"],
      ["NOPE", "SALES", 2, {}, 404, "not_found"],
      ["ORDERS", "AUDIT", 2, {}, 409, "service_name_taken"],
      ["ORDERS", "API_BASE", 2, {}, 409, "service_name_taken"],
      ["ORDERS", 7, 2, {}, 400, "invalid_argument"],
      ["ORDERS", "SALES", 2, { kind: "d1" }, 400, "invalid_argument"],
    ];
    for (const [from, to, version, extra, status, code] of cases) {
      expect(refused(await rename(r, from, to, version, r.owner, extra)), `${from} -> ${JSON.stringify(to)}`).toEqual([status, code]);
    }
    for (const who of [r.member, r.guest, ...Object.values(agents)]) {
      expect(refused(await rename(r, "ORDERS", "SALES", 2, who)), who.id).toEqual([403, "not_allowed"]);
    }
    await inRoom(r.room, (sql) => void sql.exec("INSERT INTO ship_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 0, ?, 1)", r.owner.id));
    expect(refused(await rename(r, "ORDERS", "SALES", 2))).toEqual([409, "ship_off"]);
    expect(await everything(r)).toBe(before);
    // Behind both switches, as every route here.
    await inRoom(r.room, (sql) => void sql.exec("DELETE FROM ship_setting"));
    expect(refused(await switchedOn(() => api(r.owner, "POST", `${base(r)}/ORDERS/rename`, { binding: "SALES", expected_version: 2 }), { services: false }))).toEqual([404, "not_found"]);
  });

  it("counts toward the day's 20 changes", async () => {
    const r = await room();
    await add(r, "ORDERS", 0);
    await inRoom(r.room, (sql) => { for (let n = 0; n < 19; n++) sql.exec("INSERT INTO app_service_change (at) VALUES (?)", Date.now() - n * 1000); });
    expect(refused(await rename(r, "ORDERS", "SALES", 1))).toEqual([429, "service_rate_limited"]);
  });

  it("audits the old and new names and tells the room's people by IDs only", async () => {
    const r = await room();
    await add(r, "ORDERS", 0);
    await rename(r, "ORDERS", "SALES", 1);
    const [audited] = await all(r.room, "SELECT actor_id, action, prior_json, new_json FROM audit_event WHERE action = 'app_service.renamed'");
    expect([audited.actor_id, JSON.parse(audited.prior_json), JSON.parse(audited.new_json)]).toEqual([
      r.owner.id,
      { binding: "ORDERS", kind: "d1", state: "connected" },
      { id: expect.stringMatching(/^svc_/), binding: "SALES", kind: "d1", state: "connected", version: 2 },
    ]);
    const events = await all(r.room, "SELECT id, type, subject_id, task_id FROM event WHERE type = 'app_service.renamed'");
    expect(events.map(({ id: _, ...e }: any) => e)).toEqual([{ type: "app_service.renamed", subject_id: null, task_id: null }]);
    expect((await all(r.room, "SELECT recipient_principal_id AS who FROM outbox WHERE event_id = ?", events[0].id)).map((o: any) => o.who)).toEqual([r.admin.id]);
    const dump = await inRoom(r.room, (sql) => JSON.stringify(["event", "outbox"].map((t) => sql.exec(`SELECT * FROM ${t}`).toArray())));
    expect(dump).not.toContain("SALES");
  });
});
