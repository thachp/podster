import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm";

// Decision 277, stage 1 (docs/spec/APP-ENV.md): the room's app environment variables, plain only. The room's owner and
// admins, as people, add, change and remove them; never an agent. People in the room and agents with the Member or
// Coordinator preset read values; other agents with a role read names and kinds; guests and public-claim participants
// nothing. Each change is versioned, audited without its value, and told by IDs only. The routes are there only while
// `RELEASES` and `APP_ENV` are both on. How a release binds them, names their version and ends when they change is in
// `release-approval.spec.ts` and `app-store-make.cases.ts`; rule 3(b)'s widened check in `script-bindings.cases.ts`.
//
// The design's acceptance tests (APP-ENV.md, section 12), as far as this slice can show them locally. None has run
// against staging, and none counts as passed until it has.
//   ENV-01 plain value bound to the app: `app-store-make.cases.ts` (the metadata's plain_text); a served app answering
//          it needs staging.
//   ENV-03 agents, members, guests refused set and remove: here; no write tool exists: gateway `deploy-release.spec.ts`.
//   ENV-04 a member and an agent read names and kinds, and plain values by preset: here.
//   ENV-05 a change between ask and approval, and between approval and upload: `release-approval.spec.ts`,
//          `app-store-make.cases.ts`.
//   ENV-06 a change with no release leaves the live app as it was: values bind only at upload (no route touches a
//          served script); shown on staging only.
//   ENV-07 (plain part) a preview's own value: `preview.spec.ts`. The secret placeholder is the secret slice's.
//   ENV-08 (plain part) a rollback by switch keeps the kept script and its values: unchanged switch path; the secret
//          rule (re-upload after a Replace) is the secret slice's.
//   ENV-09 a static release gets none: `app-store-make.cases.ts`; the dialog's words are the web's.
//   ENV-10 (plain part) a binding the release didn't record is foreign: `script-bindings.cases.ts`.
//   ENV-11 deletion with the room: `app_env::forget` is ready for room deletion, which isn't on main yet.
//   ENV-13 (plain part) a 33rd variable, a 5 KiB value, STORE, PODSTER_X: here. Secret to plain and a preview secret
//          equal to production are the secret slice's.
//   ENV-14 the idempotency record: a retry with another value under the same key is refused, the fingerprint keeps a
//          digest of each value (a secret's keyed), and a secret's replay answers the same body and holds no value: here.
//   Secrets (the architect's ruling Q-B of 2026-12-30): ENV-02's canary in no row, read or answer: here, and through the
//          upload in `app-store-make.cases.ts`; ENV-12 with no key and a malformed one: here; ENV-13's secret to plain and
//          a preview secret equal to production: here; ENV-08's secret half (no switch after a Replace):
//          `release-rollback.spec.ts`. ENV-07's secret preview, ENV-10 and ENV-15 need a provider: staging only.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent"; adminOrgs?: string[]; departure?: object };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 }, ...(who.departure ? { departure: who.departure } : {}) };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `ae-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (room: string, query: string, ...values: unknown[]) => inRoom(room, (sql) => sql.exec(query, ...values).toArray());

/** Release and app variables switched on for the test Worker while `run` runs; `appEnv: false` leaves the latter off. */
async function switchedOn<T>(run: () => Promise<T>, { releases = true, appEnv = true } = {}): Promise<T> {
  const tables = [releases && "test_releases_on", appEnv && "test_app_env_on"].filter(Boolean) as string[];
  for (const table of tables) await BINDINGS.DB.prepare(`CREATE TABLE ${table} (x INTEGER)`).run();
  try { return await run(); } finally { for (const table of tables) await BINDINGS.DB.prepare(`DROP TABLE ${table}`).run(); }
}

const AGENT_ORG = "org_ae_agents";
const agents = {
  member: { id: "agt_ae_member", org: AGENT_ORG, kind: "agent" } as Who,
  coordinator: { id: "agt_ae_coord", org: AGENT_ORG, kind: "agent" } as Who,
  narrowed: { id: "agt_ae_narrow", org: AGENT_ORG, kind: "agent" } as Who,
  admin: { id: "agt_ae_admin", org: AGENT_ORG, kind: "agent" } as Who,
  guest: { id: "agt_ae_guest", org: AGENT_ORG, kind: "agent" } as Who,
  claimed: { id: "agt_ae_claim", org: AGENT_ORG, kind: "agent" } as Who,
};
let rooms = 0;
const made: string[] = [];

type Room = { room: string; owner: Who; admin: Who; member: Who; guest: Who };
/** A room with an admin, a member and a guest who are people, and an agent in each place the table names. */
async function room(): Promise<Room> {
  const n = ++rooms;
  const org = `org_ae_${n}`;
  const owner: Who = { id: `per_ae_owner_${n}`, org, adminOrgs: [org] };
  const created = await api(owner, "POST", "/v1/workspaces", { name: "App variables" });
  expect(created.status).toBe(200);
  const id: string = created.body.id;
  made.push(id);
  await manualAlarms(stub(id));
  const admin: Who = { id: `per_ae_adm_${n}`, org };
  const member: Who = { id: `per_ae_mem_${n}`, org };
  const guest: Who = { id: `per_ae_gst_${n}`, org };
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
    add(agents.coordinator, "agent", "member");
    grant(agents.coordinator, "coordinate", "all", "all", "when_named");
    add(agents.narrowed, "agent", "member");
    grant(agents.narrowed, "own", "all", "all", "when_named");
    add(agents.admin, "agent", "admin");
    add(agents.guest, "agent", "guest");
    grant(agents.guest, "all_create", "all", "all", "when_named");
    add(agents.claimed, "agent", "guest", "public_claim");
    grant(agents.claimed, "own", "shared", "own", "none");
  });
  return { room: id, owner, admin, member, guest };
}

const base = (r: Room) => `/v1/workspaces/${r.room}/app-env`;
const read = (r: Room, who: Who = r.owner, opts?: { releases?: boolean; appEnv?: boolean }) => switchedOn(() => api(who, "GET", base(r)), opts);
const set = (r: Room, name: string, body: unknown, who: Who = r.owner, idempotencyKey?: string) =>
  switchedOn(() => api(who, "PUT", `${base(r)}/${name}`, body, idempotencyKey));
const remove = (r: Room, name: string, body: unknown, who: Who = r.owner) => switchedOn(() => api(who, "DELETE", `${base(r)}/${name}`, body));
const plain = (value: string, expected_version: number, preview?: string) =>
  ({ kind: "plain", value, expected_version, ...(preview === undefined ? {} : { preview: { mode: "different", value: preview } }) });
const refused = (answer: { status: number; code?: string }) => [answer.status, answer.code];
/** Everything a change writes, so a refusal can be shown to have written nothing. */
const everything = (r: Room) => inRoom(r.room, (sql) => JSON.stringify(["app_env", "app_env_state", "app_env_change", "audit_event", "event", "outbox"].map((t) => sql.exec(`SELECT * FROM ${t}`).toArray())));

/** Gives one room its own sealing keys for app secrets, or none (`null`), in place of the test Worker's `APP_ENV_KEY`. */
const roomKeys = (r: Room, current: string | null, previous: string | null = null) => inRoom(r.room, (sql) => {
  sql.exec("CREATE TABLE IF NOT EXISTS test_app_env_keys (current TEXT, previous TEXT)");
  sql.exec("DELETE FROM test_app_env_keys");
  sql.exec("INSERT INTO test_app_env_keys (current, previous) VALUES (?, ?)", current, previous);
});
/** Every row of every table in the room, as text: what a canary must never appear in. */
const everyRow = (r: Room) => inRoom(r.room, (sql) => {
  const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'").toArray().map((t: any) => t.name as string);
  return JSON.stringify(Object.fromEntries(tables.map((t: string) => [t, sql.exec(`SELECT * FROM "${t}"`).toArray()])));
});

afterEach(async () => {
  for (const id of made.splice(0)) await alarmQuiet(stub(id));
});
beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const registrar: Who = { id: "per_ae_registrar", org: AGENT_ORG, adminOrgs: [AGENT_ORG] };
  for (const agent of Object.values(agents)) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${agent.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(registrar) }, body: JSON.stringify({ org_id: AGENT_ORG, name: agent.id }) });
    if (res.status !== 200) throw new Error(`register ${agent.id}: ${res.status}`);
  }
});

describe("the switch", () => {
  it("answers every route as an unknown one while APP_ENV or RELEASES is off, writing nothing", async () => {
    const r = await room();
    for (const opts of [{ appEnv: false }, { releases: false }, { releases: false, appEnv: false }]) {
      expect(refused(await read(r, r.owner, opts)), JSON.stringify(opts)).toEqual([404, "not_found"]);
      expect(refused(await switchedOn(() => api(r.owner, "PUT", `${base(r)}/TZ`, plain("UTC", 0)), opts))).toEqual([404, "not_found"]);
      expect(refused(await switchedOn(() => api(r.owner, "DELETE", `${base(r)}/TZ`, { expected_version: 0 }), opts))).toEqual([404, "not_found"]);
    }
    expect(await all(r.room, "SELECT * FROM app_env")).toEqual([]);
    // Someone outside the room learns nothing more while it's on than the room's own answer.
    expect(refused(await read(r, { id: "per_ae_outsider", org: "org_ae_out" }))).toEqual([404, "workspace_not_found"]);
  });
  it("is switched on for staging alone, to exactly \"true\", by the owner's yes of 2026-11-29", () => {
    const wrangler: string = BINDINGS.TEST_WRANGLER;
    const config = JSON.parse(wrangler.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.env.staging.vars.APP_ENV).toBe("true");
    expect(Object.keys(config.vars ?? {})).not.toContain("APP_ENV");
    for (const [name, environment] of Object.entries(config.env) as [string, any][]) if (name !== "staging") expect(Object.keys(environment.vars ?? {}), name).not.toContain("APP_ENV");
    expect(wrangler.match(/"APP_ENV"\s*:/g)).toHaveLength(1);
    // The sealing key is a Worker secret the owner sets, never a variable in the configuration.
    expect(wrangler).not.toMatch(/"APP_ENV_KEY"\s*:/);
    expect(wrangler).not.toMatch(/"APP_ENV_KEY_PREVIOUS"\s*:/);
  });
});

describe("who may change them", () => {
  it("the owner and an admin, as people; the set's version rises on each change", async () => {
    const r = await room();
    expect((await read(r)).body).toEqual({ version: 0, variables: [] });
    const added = await set(r, "SHOP_TZ", plain("America/New_York", 0));
    expect(added.status, added.text).toBe(200);
    expect(added.body).toEqual({ version: 1, variables: [
      { name: "SHOP_TZ", kind: "plain", value: "America/New_York", preview: { mode: "same" }, set_by: r.owner.id, updated_at: expect.any(Number) },
    ] });
    const changed = await set(r, "SHOP_TZ", plain("UTC", 1, "Europe/Paris"), r.admin);
    expect(changed.body).toEqual({ version: 2, variables: [
      { name: "SHOP_TZ", kind: "plain", value: "UTC", preview: { mode: "different", value: "Europe/Paris" }, set_by: r.admin.id, updated_at: expect.any(Number) },
    ] });
    const removed = await remove(r, "SHOP_TZ", { expected_version: 2 }, r.admin);
    expect(removed.body).toEqual({ version: 3, variables: [] });
  });

  it("never an agent, a member or a guest, whatever their role: refused before the body is read, writing nothing", async () => {
    const r = await room();
    await set(r, "SHOP_TZ", plain("UTC", 0));
    const before = await everything(r);
    for (const who of [r.member, r.guest, ...Object.values(agents)]) {
      expect(refused(await set(r, "SHOP_TZ", plain("x", 1), who)), who.id).toEqual([403, "not_allowed"]);
      expect(refused(await set(r, "SHOP_TZ", { nonsense: true }, who)), who.id).toEqual([403, "not_allowed"]);
      expect(refused(await remove(r, "SHOP_TZ", { expected_version: 1 }, who)), who.id).toEqual([403, "not_allowed"]);
    }
    expect(await everything(r)).toBe(before);
  });

  it("refuses an admin who has left their organization, by their own record, and replays a stored answer only to one who still may", async () => {
    const r = await room();
    const first = await set(r, "SHOP_TZ", plain("UTC", 0), r.admin, "ae-replay");
    expect(first.status).toBe(200);
    expect(await set(r, "SHOP_TZ", plain("UTC", 0), r.admin, "ae-replay")).toMatchObject({ status: 200, body: first.body });
    await inRoom(r.room, (sql) => void sql.exec("UPDATE member SET role = 'member' WHERE principal_id = ?", r.admin.id));
    expect(refused(await set(r, "SHOP_TZ", plain("UTC", 0), r.admin, "ae-replay"))).toEqual([403, "not_allowed"]);
    await inRoom(r.room, (sql) => void sql.exec("UPDATE member SET role = 'admin' WHERE principal_id = ?", r.admin.id));
    const departed = { ...r.admin, departure: { person: r.admin.id, org: r.admin.org, left_at: Date.now() } };
    await api(departed, "POST", "/v1/org-departures", {});
    expect((await set(r, "OTHER", plain("x", 1), r.admin)).status).toBe(403);
    expect(await all(r.room, "SELECT name FROM app_env")).toEqual([{ name: "SHOP_TZ" }]);
  });

  it("is refused in an archived room", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => void sql.exec("UPDATE workspace SET status = 'archived'"));
    expect(refused(await set(r, "SHOP_TZ", plain("UTC", 0)))).toEqual([409, "workspace_archived"]);
  });
});

describe("who may read them", () => {
  it("people in the room and member or coordinator agents read values; other agents names and kinds; guests and public claims nothing", async () => {
    const r = await room();
    await set(r, "SHOP_TZ", plain("UTC", 0, "Europe/Paris"));
    const full = { version: 1, variables: [{ name: "SHOP_TZ", kind: "plain", value: "UTC", preview: { mode: "different", value: "Europe/Paris" }, set_by: r.owner.id, updated_at: expect.any(Number) }] };
    for (const who of [r.owner, r.admin, r.member, agents.member, agents.coordinator]) {
      const answer = await read(r, who);
      expect([answer.status, answer.body], who.id).toEqual([200, full]);
    }
    for (const who of [agents.narrowed, agents.admin]) {
      const answer = await read(r, who);
      expect([answer.status, answer.body], who.id).toEqual([200, { version: 1, variables: [{ name: "SHOP_TZ", kind: "plain", preview: { mode: "different" }, set_by: r.owner.id, updated_at: expect.any(Number) }] }]);
      // No value field at all, not even an empty one.
      expect(answer.text, who.id).not.toContain("UTC");
      expect(answer.text, who.id).not.toContain("Paris");
    }
    for (const who of [r.guest, agents.guest, agents.claimed]) {
      expect(refused(await read(r, who)), who.id).toEqual([403, "not_allowed"]);
    }
  });
});

describe("what a change may be", () => {
  it("refuses each by its own code, writing nothing", async () => {
    const r = await room();
    await set(r, "SHOP_TZ", plain("UTC", 0));
    const before = await everything(r);
    const cases: [string, unknown, number, string][] = [
      ["shop_tz", plain("x", 1), 400, "env_name_invalid"],
      ["STORE", plain("x", 1), 400, "env_name_reserved"],
      ["ASSETS", plain("x", 1), 400, "env_name_reserved"],
      ["PODSTER_X", plain("x", 1), 400, "env_name_reserved"],
      ["CF_X", plain("x", 1), 400, "env_name_reserved"],
      ["BIG", plain("x".repeat(4097), 1), 400, "env_value_too_large"],
      ["BIG", plain("x", 1, "y".repeat(4097)), 400, "env_value_too_large"],
      ["NUL", plain("a\u0000b", 1), 400, "invalid_argument"],
      ["SHOP_TZ", plain("x", 0), 409, "version_conflict"],
      ["SHOP_TZ", plain("UTC", 0), 409, "version_conflict"],
      ["SHOP_TZ", { kind: "secret", value: "x", expected_version: 1, preview: { mode: "same" } }, 400, "invalid_argument"],
      ["KEY", { kind: "plain", value: "x", expected_version: 1, preview: { mode: "placeholder" } }, 400, "invalid_argument"],
      ["KEY", { kind: "secret", value: "x", expected_version: 1, preview: { mode: "placeholder", value: "y" } }, 400, "invalid_argument"],
      ["KEY", { kind: "secret", value: "same-key", expected_version: 1, preview: { mode: "different", value: "same-key" } }, 409, "env_preview_matches_production"],
      ["KEY", { kind: "public", value: "x", expected_version: 1 }, 400, "invalid_argument"],
      ["KEY", { kind: "plain", value: "x", expected_version: 1, extra: 1 }, 400, "invalid_argument"],
      ["KEY", { kind: "plain", value: "x", expected_version: 1, preview: { mode: "different" } }, 400, "invalid_argument"],
      ["KEY", { kind: "plain", value: "x", expected_version: 1, preview: { mode: "same", value: "y" } }, 400, "invalid_argument"],
      ["KEY", { kind: "plain", expected_version: 1 }, 400, "invalid_argument"],
    ];
    for (const [name, body, status, code] of cases) {
      expect(refused(await set(r, name, body)), `${name} ${JSON.stringify(body).slice(0, 60)}`).toEqual([status, code]);
    }
    expect(refused(await remove(r, "OTHER", { expected_version: 1 }))).toEqual([404, "not_found"]);
    expect(refused(await remove(r, "SHOP_TZ", { expected_version: 0 }))).toEqual([409, "version_conflict"]);
    expect(refused(await remove(r, "SHOP_TZ", {}))).toEqual([400, "invalid_argument"]);
    expect(await everything(r)).toBe(before);
    // Exactly what is stored writes nothing, and the version doesn't move.
    expect((await set(r, "SHOP_TZ", plain("UTC", 1))).body.version).toBe(1);
    expect(await everything(r)).toBe(before);
  });

  it("allows 32 variables and 64 KiB in all, and refuses a 33rd or a byte more", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => {
      for (let i = 0; i < 32; i++) sql.exec("INSERT INTO app_env (name, kind, plain_value, preview_mode, change_no, set_by, updated_at) VALUES (?, 'plain', 'x', 'same', 1, ?, 1)", `V${i}`, r.owner.id);
      sql.exec("INSERT INTO app_env_state (singleton, version) VALUES (1, 32)");
    });
    expect(refused(await set(r, "ONE_MORE", plain("x", 32)))).toEqual([409, "env_limit"]);
    expect((await set(r, "V0", plain("y", 32))).status).toBe(200);
    const big = "x".repeat(4096);
    await inRoom(r.room, (sql) => {
      sql.exec("DELETE FROM app_env");
      for (let i = 0; i < 7; i++) sql.exec("INSERT INTO app_env (name, kind, plain_value, preview_mode, preview_plain, change_no, set_by, updated_at) VALUES (?, 'plain', ?, 'different', ?, 1, ?, 1)", `B${i}`, big, big, r.owner.id);
    });
    // 56 KiB stored: 8 KiB more fits exactly, and one byte more doesn't.
    expect(refused(await set(r, "LAST", plain(big, 33, `${big.slice(1)}xx`)))).toEqual([400, "env_value_too_large"]);
    expect(refused(await set(r, "LAST", { kind: "plain", value: big, expected_version: 33, preview: { mode: "different", value: big } }))).toEqual([200, undefined]);
    expect(refused(await set(r, "MORE", plain("x", 34)))).toEqual([409, "env_limit"]);
  });

  it("allows 60 changes in a rolling hour and refuses the 61st", async () => {
    const r = await room();
    await inRoom(r.room, (sql) => {
      for (let i = 0; i < 59; i++) sql.exec("INSERT INTO app_env_change (at) VALUES (?)", Date.now() - 1000 * i);
    });
    expect((await set(r, "SHOP_TZ", plain("UTC", 0))).status).toBe(200);
    expect(refused(await set(r, "SHOP_TZ", plain("x", 1)))).toEqual([429, "env_rate_limited"]);
    // An hour on, the old ones no longer count.
    await inRoom(r.room, (sql) => void sql.exec("UPDATE app_env_change SET at = at - 3600000"));
    expect((await set(r, "SHOP_TZ", plain("x", 1))).status).toBe(200);
  });
});

describe("what a change leaves behind", () => {
  it("audits the name, kind and preview mode, tells the room's people who may change them by IDs, and never writes a value", async () => {
    const r = await room();
    const VALUE = "canary-plain-7f3e";
    await set(r, "SHOP_TZ", plain(VALUE, 0, `${VALUE}-preview`));
    await remove(r, "SHOP_TZ", { expected_version: 1 });
    const audited = await all(r.room, "SELECT actor_id, action, target_id, prior_json, new_json FROM audit_event WHERE action LIKE 'app_env.%' ORDER BY seq");
    expect(audited.map((a: any) => [a.actor_id, a.action, a.target_id, a.prior_json && JSON.parse(a.prior_json), JSON.parse(a.new_json)])).toEqual([
      [r.owner.id, "app_env.set", "app_env", null, { name: "SHOP_TZ", kind: "plain", preview_mode: "different", version: 1 }],
      [r.owner.id, "app_env.removed", "app_env", { name: "SHOP_TZ", kind: "plain", preview_mode: "different" }, { name: "SHOP_TZ", version: 2 }],
    ]);
    const events = await all(r.room, "SELECT id, type, actor_id, reason, subject_id, task_id FROM event WHERE type LIKE 'app_env.%' ORDER BY seq");
    expect(events.map(({ id: _, ...e }: any) => e)).toEqual([
      { type: "app_env.set", actor_id: r.owner.id, reason: null, subject_id: null, task_id: null },
      { type: "app_env.removed", actor_id: r.owner.id, reason: null, subject_id: null, task_id: null },
    ]);
    // To the admin who is a person; never the agent holding the admin role, and never the owner, who did it.
    const told = await all(r.room, "SELECT recipient_principal_id AS who FROM outbox WHERE event_id = ?", events[0].id);
    expect(told.map((o: any) => o.who)).toEqual([r.admin.id]);
    // Nowhere but the variable's own row, which the removal deleted.
    const dump = await inRoom(r.room, (sql) => JSON.stringify(["audit_event", "event", "outbox", "app_env", "app_env_state", "app_env_change", "release_env"].map((t) => sql.exec(`SELECT * FROM ${t}`).toArray())));
    expect(dump).not.toContain(VALUE);
    // The idempotency records: the request's fingerprint never holds the value. A plain value is in the stored replay
    // answer, as in the read the same person makes; a secret's never is (APP-ENV.md, "Before secrets", item 1, below).
    const kept = await all(r.room, "SELECT key, request_hash, response_json FROM idempotency WHERE actor_id = ?", r.owner.id);
    const mine = kept.filter((row: any) => row.key.startsWith("ae-key-"));
    expect(mine.length).toBeGreaterThanOrEqual(2);
    for (const row of mine) {
      expect(row.request_hash).toMatch(/^[0-9a-f]{64}$/);
      expect(row.request_hash).not.toContain(VALUE);
      expect(row.key).not.toContain(VALUE);
    }
    expect(mine.some((row: any) => row.response_json.includes(VALUE))).toBe(true);
  });
});

// APP-ENV.md "Before secrets", item 1, and rule 4: the idempotency record and the request's fingerprint never hold a
// secret's value. The fingerprint keeps a digest of each value (a plain one unkeyed, any other kind keyed, and with no
// key, as now, nothing), so a retry is still told apart from a different request by its value.
describe("the idempotency record", () => {
  const kept = (r: Room, key: string) => all(r.room, "SELECT request_hash, response_json FROM idempotency WHERE actor_id = ? AND key = ?", r.owner.id, key);
  const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
  /** A plain value's digest, as `podster_core::app_env::fingerprint_digest` makes it. */
  const digest = (name: string, value: string) => sha256(`podster-app-env-fingerprint/1\0${name}\0${value}\0`);

  it("replays the same body under the same key, and refuses another value, preview value or kind under it, writing nothing", async () => {
    const r = await room();
    const first = await set(r, "SHOP_TZ", plain("America/New_York", 0, "Europe/Paris"), r.owner, "ae-idem-1");
    expect(first.status, first.text).toBe(200);
    expect(first.body.version).toBe(1);
    const before = await everything(r);
    // The same body, its keys in another order: the stored answer, and nothing written again.
    const again = await set(r, "SHOP_TZ", { expected_version: 0, preview: { value: "Europe/Paris", mode: "different" }, value: "America/New_York", kind: "plain" }, r.owner, "ae-idem-1");
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(await everything(r)).toBe(before);
    // Anything else under that key is a different request.
    const different: [string, unknown][] = [
      ["another value", plain("America/Chicago", 0, "Europe/Paris")],
      ["the value in another case", plain("america/new_york", 0, "Europe/Paris")],
      ["another preview value", plain("America/New_York", 0, "Europe/Berlin")],
      ["no preview value", plain("America/New_York", 0)],
      ["a secret of the same value", { kind: "secret", value: "America/New_York", expected_version: 0, preview: { mode: "different", value: "Europe/Paris" } }],
    ];
    for (const [what, body] of different) {
      expect(refused(await set(r, "SHOP_TZ", body, r.owner, "ae-idem-1")), what).toEqual([422, "idempotency_mismatch"]);
    }
    // The same body under another name is a different request too.
    expect(refused(await set(r, "SHOP_TY", plain("America/New_York", 0, "Europe/Paris"), r.owner, "ae-idem-1"))).toEqual([422, "idempotency_mismatch"]);
    expect(await everything(r)).toBe(before);
    const [record] = await kept(r, "ae-idem-1");
    // The fingerprint is the method, the path and the body with each value, live and preview, a digest under its name.
    const path = `${base(r)}/SHOP_TZ`;
    const fingerprint = { expected_version: 0, kind: "plain", preview: { mode: "different", value: await digest("SHOP_TZ", "Europe/Paris") }, value: await digest("SHOP_TZ", "America/New_York") };
    expect(record.request_hash).toBe(await sha256(`Put ${path} ${JSON.stringify(fingerprint)}`));
    expect(record.request_hash).not.toBe(await sha256(`Put ${path} ${JSON.stringify({ expected_version: 0, kind: "plain", preview: { mode: "different", value: "Europe/Paris" }, value: "America/New_York" })}`));
    // The plain values are in the stored answer, as the same person's read gives them.
    expect(JSON.parse(record.response_json)).toEqual(first.body);
  });

  it("keeps nothing of a secret's request while no key is set: refused 503 before any record, and the key is still free", async () => {
    const r = await room();
    await roomKeys(r, null);
    const CANARY = "canary-secret-5d1c";
    const secret = { kind: "secret", value: CANARY, expected_version: 0, preview: { mode: "different", value: `${CANARY}-preview` } };
    expect(refused(await set(r, "API_TOKEN", secret, r.owner, "ae-idem-secret"))).toEqual([503, "secret_storage_unavailable"]);
    // Asked again, refused again: never a stored answer.
    expect(refused(await set(r, "API_TOKEN", secret, r.owner, "ae-idem-secret"))).toEqual([503, "secret_storage_unavailable"]);
    expect(await kept(r, "ae-idem-secret")).toEqual([]);
    const everyRecord = JSON.stringify(await all(r.room, "SELECT * FROM idempotency"));
    expect(everyRecord).not.toContain(CANARY);
    expect(await everything(r)).not.toContain(CANARY);
    // Nothing was kept under the key, so a plain set may use it.
    const plainSet = await set(r, "API_TOKEN", plain("not-a-secret", 0), r.owner, "ae-idem-secret");
    expect(plainSet.status, plainSet.text).toBe(200);
    const [record] = await kept(r, "ae-idem-secret");
    expect(record.request_hash).not.toContain(CANARY);
    expect(record.response_json).not.toContain(CANARY);
  });
});

// Secrets (APP-ENV.md section 4; the architect's ruling Q-B of 2026-12-30, option B1): sealed under a subkey of
// APP_ENV_KEY, write-only, refused before anything is kept while no key is set, and never in any row but their seal.
describe("secrets", () => {
  const secret = (value: string, expected_version: number, preview?: string) =>
    ({ kind: "secret", value, expected_version, ...(preview === undefined ? {} : { preview: { mode: "different", value: preview } }) });
  const sealedRows = (r: Room) => all(r.room, "SELECT name, sealed_value, preview_sealed, written_version FROM app_env_sealed ORDER BY name");
  const SEALED = /^v1:[0-9a-f]{16}:[0-9a-f]+$/;

  it("is refused 503 secret_storage_unavailable before anything is stored while the key is unset or malformed, and plain ones still work", async () => {
    for (const current of [null, "not-a-key", "6b".repeat(31), `${"6b".repeat(31)}zz`]) {
      const r = await room();
      await roomKeys(r, current);
      await set(r, "SHOP_TZ", plain("UTC", 0));
      const before = await everything(r);
      const idempotency = JSON.stringify(await all(r.room, "SELECT * FROM idempotency"));
      const CANARY = `canary-nokey-${String(current).slice(0, 6)}`;
      const refusedSet = await set(r, "API_TOKEN", secret(CANARY, 1), r.owner, "ae-nokey");
      expect(refused(refusedSet), String(current)).toEqual([503, "secret_storage_unavailable"]);
      expect(refusedSet.text).not.toContain(CANARY);
      // Who is still asked first: a member learns nothing of the key.
      expect(refused(await set(r, "API_TOKEN", secret(CANARY, 1), r.member))).toEqual([403, "not_allowed"]);
      // Nothing written: no row, no seal, no version, no event, no audit, no idempotency record.
      expect(await everything(r)).toBe(before);
      expect(await sealedRows(r)).toEqual([]);
      expect(JSON.stringify(await all(r.room, "SELECT * FROM idempotency"))).toBe(idempotency);
      expect(await everyRow(r)).not.toContain(CANARY);
      // Plain variables work as before, and so does removing.
      expect((await set(r, "SHOP_TZ", plain("Europe/Paris", 1))).status).toBe(200);
      expect((await remove(r, "SHOP_TZ", { expected_version: 2 })).status).toBe(200);
      // Refused before the command is run at all: before the archived room's own refusal, which comes from inside it.
      await inRoom(r.room, (sql) => void sql.exec("UPDATE workspace SET status = 'archived'"));
      expect(refused(await set(r, "API_TOKEN", secret(CANARY, 3))), String(current)).toEqual([503, "secret_storage_unavailable"]);
      expect(refused(await set(r, "SHOP_TZ", plain("x", 3))), String(current)).toEqual([409, "workspace_archived"]);
    }
  });

  it("round-trips sealed: never in an answer, a read or any row of the room, ciphertext included", async () => {
    const r = await room();
    const CANARY = "canary-secret-a91f";
    const PREVIEW = "canary-preview-b72e";
    const added = await set(r, "API_TOKEN", secret(CANARY, 0, PREVIEW));
    expect(added.status, added.text).toBe(200);
    // The answer, and so the stored replay, names it and its kind, never a value.
    expect(added.body).toEqual({ version: 1, variables: [
      { name: "API_TOKEN", kind: "secret", preview: { mode: "different" }, set_by: r.owner.id, updated_at: expect.any(Number) },
    ] });
    expect(added.text).not.toContain("canary");
    // Every reader who sees the set sees no value, the owner included.
    for (const who of [r.owner, r.admin, r.member, agents.member, agents.coordinator, agents.narrowed, agents.admin]) {
      const answer = await read(r, who);
      expect(answer.status, who.id).toBe(200);
      expect(answer.body.variables, who.id).toEqual([{ name: "API_TOKEN", kind: "secret", preview: { mode: "different" }, set_by: r.owner.id, updated_at: expect.any(Number) }]);
      expect(answer.text, who.id).not.toContain("canary");
    }
    // Sealed: the room holds only the seals, under the test key's ID, and the write's version.
    const [row] = await sealedRows(r);
    expect(row).toMatchObject({ name: "API_TOKEN", written_version: 1 });
    expect(row.sealed_value).toMatch(SEALED);
    expect(row.preview_sealed).toMatch(SEALED);
    expect(row.sealed_value).not.toBe(row.preview_sealed);
    // Each seal's nonce (the 24 hex characters after the key ID) is drawn: never all zeros, and never the same twice.
    const nonceOf = (sealed: string) => sealed.split(":")[2].slice(0, 24);
    for (const sealed of [row.sealed_value, row.preview_sealed]) expect(nonceOf(sealed)).not.toBe("0".repeat(24));
    expect(nonceOf(row.sealed_value)).not.toBe(nonceOf(row.preview_sealed));
    expect(await all(r.room, "SELECT name, kind, plain_value, preview_mode, preview_plain FROM app_env")).toEqual([
      { name: "API_TOKEN", kind: "secret", plain_value: null, preview_mode: "different", preview_plain: null },
    ]);
    // ENV-02: the canaries are in no row of any table: not the variable's, the audit, events, the outbox, the idempotency
    // record or anything else. The seals are ciphertext.
    const rowsNow = await everyRow(r);
    expect(rowsNow).not.toContain(CANARY);
    expect(rowsNow).not.toContain(PREVIEW);
    expect(rowsNow).not.toContain([...new TextEncoder().encode(CANARY)].map((b) => b.toString(16).padStart(2, "0")).join(""));
    // The audit names the variable, its kind and preview mode; the event, IDs only.
    const audited = await all(r.room, "SELECT new_json FROM audit_event WHERE action = 'app_env.set'");
    expect(audited.map((a: any) => JSON.parse(a.new_json))).toEqual([{ name: "API_TOKEN", kind: "secret", preview_mode: "different", version: 1 }]);
    // Replacing it writes a new seal under a new version, and its placeholder needs no seal.
    const replaced = await set(r, "API_TOKEN", { kind: "secret", value: `${CANARY}-2`, expected_version: 1 });
    expect(replaced.body.variables).toEqual([{ name: "API_TOKEN", kind: "secret", preview: { mode: "placeholder" }, set_by: r.owner.id, updated_at: expect.any(Number) }]);
    const [again] = await sealedRows(r);
    expect(again).toMatchObject({ written_version: 2, preview_sealed: null });
    expect(again.sealed_value).not.toBe(row.sealed_value);
    // A secret is never made plain; plain to secret is, with the new value.
    expect(refused(await set(r, "API_TOKEN", plain("shown", 2)))).toEqual([409, "env_secret_to_plain"]);
    await set(r, "SHOP_TZ", plain("UTC", 2));
    const toSecret = await set(r, "SHOP_TZ", secret("now-hidden", 3));
    expect(toSecret.body.variables.find((v: any) => v.name === "SHOP_TZ")).toEqual({ name: "SHOP_TZ", kind: "secret", preview: { mode: "placeholder" }, set_by: r.owner.id, updated_at: expect.any(Number) });
    expect(await everyRow(r)).not.toContain("now-hidden");
    // Removing one removes its seal with it.
    expect((await remove(r, "API_TOKEN", { expected_version: 4 })).status).toBe(200);
    expect((await sealedRows(r)).map((x: any) => x.name)).toEqual(["SHOP_TZ"]);
    expect(await everyRow(r)).not.toContain("canary");
  });

  it("replays the same secret under the same key, and refuses another secret under it, keeping no value", async () => {
    const r = await room();
    const CANARY = "canary-replay-3c0d";
    const first = await set(r, "API_TOKEN", secret(CANARY, 0), r.owner, "ae-secret-replay");
    expect(first.status, first.text).toBe(200);
    const before = await everything(r);
    const sealedBefore = await sealedRows(r);
    const again = await set(r, "API_TOKEN", secret(CANARY, 0), r.owner, "ae-secret-replay");
    expect([again.status, again.body]).toEqual([200, first.body]);
    expect(await everything(r)).toBe(before);
    expect(await sealedRows(r)).toEqual(sealedBefore);
    // ENV-14: another secret under the key is a different request, and nothing is written.
    for (const body of [secret(`${CANARY}-x`, 0), secret(CANARY, 0, "a-preview"), plain(CANARY, 0)]) {
      expect(refused(await set(r, "API_TOKEN", body, r.owner, "ae-secret-replay")), JSON.stringify(body).slice(0, 50)).toEqual([422, "idempotency_mismatch"]);
    }
    expect(await everything(r)).toBe(before);
    // The record holds a keyed digest, never the value, and the replay answer holds none.
    const [record] = await all(r.room, "SELECT request_hash, response_json FROM idempotency WHERE key = ?", "ae-secret-replay");
    expect(record.response_json).not.toContain(CANARY);
    expect(await everyRow(r)).not.toContain(CANARY);
    // A record made under one key answers a retry made under another as a different request, never a replay.
    await roomKeys(r, "5a".repeat(32));
    expect(refused(await set(r, "API_TOKEN", secret(CANARY, 0), r.owner, "ae-secret-replay"))).toEqual([422, "idempotency_mismatch"]);
  });
});
