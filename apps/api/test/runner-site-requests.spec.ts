import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf, step } from "./schema-steps.ts";

// Site requests to the machine's owner, the server slice (issue 1046, RUNNER-POLICY.md section 12; the architect's ruling
// 101): the room step, filing through a Runner pairing, the host's grammar, the durable limits, expiry and deletion, the
// controller's decline, Runner's own close, Today's attention read and departure. SR-03 to SR-07 where they apply to the
// server.

const BINDINGS = env as any;
let key: any;
type Pairing = { plugin_agent: string; capability: string };
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; pairing?: Pairing };
const ORG = "org_srq";
/** The room's owner, who also administers the agents' organization: a controller in the room. */
const OWNER: Who = { id: "per_srq_owner", kind: "person", org: ORG, adminOrgs: [ORG] };
const MEMBER: Who = { id: "per_srq_member", kind: "person", org: ORG, adminOrgs: [] };
/** A human admin of the room who doesn't administer the organization: no control of its agents. */
const ADMIN: Who = { id: "per_srq_admin", kind: "person", org: ORG, adminOrgs: [] };
/** Admin of the agents' organization with no place in the room: their controller (ruling 27). */
const CONTROLLER: Who = { id: "per_srq_controller", kind: "person", org: ORG, adminOrgs: [ORG] };
const STRANGER: Who = { id: "per_srq_stranger", kind: "person", org: "org_srq_x", adminOrgs: ["org_srq_x"] };
const PLUGIN = "srq_plugin_agent";
const CAPABILITY = "request_runner_site";
const RUNNER: Who = { id: "agt_srq_runner", org: ORG, pairing: { plugin_agent: PLUGIN, capability: CAPABILITY } };
/** The same agent through any other credential, MCP included: no claim. */
const RUNNER_BARE: Who = { id: RUNNER.id, org: ORG };
/** The same pairing calling with the confirmation's capability: not this one. */
const RUNNER_CONFIRMING: Who = { id: RUNNER.id, org: ORG, pairing: { plugin_agent: PLUGIN, capability: "confirm_runner_rules" } };
/** The same pairing closing its own request (RUNNER-POLICY.md 12.2, step 5). */
const RUNNER_CLOSING: Who = { id: RUNNER.id, org: ORG, pairing: { plugin_agent: PLUGIN, capability: "close_runner_site_request" } };
/** Another agent with a Runner pairing of its own, closing: in the room or in another. */
const OTHER_PLUGIN = "srq_other_runner_plugin";
const OTHER_RUNNER: Who = { id: "agt_srq_other_runner", org: ORG, pairing: { plugin_agent: OTHER_PLUGIN, capability: "close_runner_site_request" } };
/** A paired agent taking part only in another room. */
const FAR_PLUGIN = "srq_far_runner_plugin";
const FAR_RUNNER: Who = { id: "agt_srq_far_runner", org: ORG, pairing: { plugin_agent: FAR_PLUGIN, capability: "close_runner_site_request" } };
/** An agent with no pairing on its Principal, claiming one. */
const PLAIN: Who = { id: "agt_srq_plain", org: ORG, pairing: { plugin_agent: "srq_other_plugin", capability: CAPABILITY } };
const HOST = "registry.npmjs.org";
const DAY = 24 * 60 * 60 * 1000;

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  const claims = isAgent
    ? { kind: "agent", org: who.org, gen: 1, ...(who.pairing ? { runner_pairing: who.pairing } : {}) }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey?: string) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = idempotencyKey ?? `srq-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

const roomStub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = (id: string, fn: (sql: any) => unknown) => runInDurableObject(roomStub(id), (_: any, state: any) => fn(state.storage.sql));
const all = async (id: string, query: string, ...args: unknown[]) => (await inRoom(id, (sql) => sql.exec(query, ...args).toArray())) as any[];
const version = async (id: string) => (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version;

/** Gives an agent's Principal an activated Runner pairing session linking `plugin`, as the pairing's confirmation leaves it. */
async function seedPairing(agent: string, plugin: string) {
  await runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(agent)), (_: any, state: any) => {
    const sql = state.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS pairing_session (id INTEGER PRIMARY KEY CHECK (id = 1), agent_id TEXT NOT NULL, org_id TEXT NOT NULL,
      person_id TEXT NOT NULL, name TEXT NOT NULL, plugin_host_id TEXT NOT NULL, code_verifier TEXT NOT NULL, status TEXT NOT NULL,
      attempts INTEGER NOT NULL, key_thumbprint TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
    sql.exec("CREATE TABLE IF NOT EXISTS pairing_link (id INTEGER PRIMARY KEY CHECK (id = 1), plugin_agent_id TEXT NOT NULL, linked_at INTEGER NOT NULL)");
    sql.exec("DELETE FROM pairing_session");
    sql.exec("DELETE FROM pairing_link");
    sql.exec("INSERT INTO pairing_session VALUES (1, ?, ?, ?, 'runner', 'host_srq', 'v', 'activated', 0, 'thumb', 1, 9999999999999, 1)", agent, ORG, CONTROLLER.id);
    sql.exec("INSERT INTO pairing_link VALUES (1, ?, 1)", plugin);
  });
}

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  for (const who of [RUNNER, PLAIN, OTHER_RUNNER, FAR_RUNNER]) {
    const res = await SELF.fetch(`https://api.internal/v1/agents/${who.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(CONTROLLER) }, body: JSON.stringify({ org_id: ORG, name: who.id }) });
    if (res.status !== 200) throw new Error(`register ${who.id}: ${res.status}`);
  }
  await seedPairing(RUNNER.id, PLUGIN);
  await seedPairing(OTHER_RUNNER.id, OTHER_PLUGIN);
  await seedPairing(FAR_RUNNER.id, FAR_PLUGIN);
});

const madeRooms: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const id of madeRooms.splice(0)) await alarmQuiet(roomStub(id));
});

/** A room with both agents and two people, listed for the controllers' attention read, and a task RUNNER has accepted. */
async function room(name = "Sites room") {
  const made = await api(OWNER, "POST", "/v1/workspaces", { name });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(roomStub(id));
  for (const who of [RUNNER, PLAIN]) {
    const r = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id) });
    expect(r.status, `add ${who.id}: ${r.text}`).toBe(200);
    await BINDINGS.DB.prepare("INSERT OR IGNORE INTO membership_index (workspace_id, principal_id, org_id, role, workspace_name, removed, updated_seq) VALUES (?, ?, ?, 'member', 'Listed', 0, 1)").bind(id, who.id, ORG).run();
  }
  await inRoom(id, (sql) => {
    for (const [who, role] of [[MEMBER, "member"], [ADMIN, "admin"]] as const) {
      sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'person', ?, ?, ?, 1)", who.id, who.org, role, OWNER.id);
    }
  });
  const task = await acceptedTask(id);
  return { id, task };
}

async function acceptedTask(id: string, assignee: Who = RUNNER) {
  const offered = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Install the parser", instructions: "Do it.", assignee: assignee.id });
  expect(offered.status, offered.text).toBe(200);
  const accepted = await api(assignee.id === RUNNER.id ? RUNNER_BARE : assignee, "POST", `/v1/workspaces/${id}/tasks/${offered.body.id}/accept`, { version: offered.body.version });
  expect(accepted.status, accepted.text).toBe(200);
  return offered.body.id as string;
}

const RUN = () => crypto.randomUUID();
const sites = (id: string) => `/v1/workspaces/${id}/runner-site-requests`;
const file = (id: string, task: string, fields: Record<string, unknown> = {}, who: Who = RUNNER, idempotencyKey?: string) =>
  api(who, "POST", sites(id), { task_id: task, run_id: RUN(), host: HOST, room_lists: "listed", ...fields }, idempotencyKey);
const close = (id: string, request: string, outcome: unknown = "added", who: Who = RUNNER_CLOSING, idempotencyKey?: string, extra: Record<string, unknown> = {}) =>
  api(who, "POST", `${sites(id)}/${request}/close`, { outcome, ...extra }, idempotencyKey);
const decline = (id: string, request: string, who: Who = CONTROLLER, idempotencyKey?: string) => api(who, "POST", `${sites(id)}/${request}/decline`, {}, idempotencyKey);
const attention = async (who: Who, id: string) => {
  const read = await api(who, "GET", "/v1/me/runner-rules/attention");
  expect(read.status, read.text).toBe(200);
  return (read.body.site_requests as any[]).filter((row) => row.workspace_id === id);
};

/** Writes rows as the module would have, for the limits' counts. */
const seed = (id: string, rows: { host: string; state: string; created_at: number; closed_at?: number | null; expires_at?: number; task?: string; agent?: string }[]) =>
  inRoom(id, (sql) => {
    for (const row of rows) {
      sql.exec("INSERT INTO runner_site_request (id, agent_id, task_id, run_id, host, room_lists, state, created_at, expires_at, closed_at) VALUES (?, ?, ?, ?, ?, 'listed', ?, ?, ?, ?)",
        `srq_${crypto.randomUUID().replaceAll("-", "")}`, row.agent ?? RUNNER.id, row.task ?? "tsk_srq_seed", crypto.randomUUID(), row.host, row.state, row.created_at, row.expires_at ?? row.created_at + 7 * DAY, row.closed_at ?? null);
    }
  });

describe("room step runner_site_request (SR-07)", () => {
  it("runs on a populated room, makes the table empty and leaves every row the room held as it was", async () => {
    const { id } = await room();
    const newest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      sql.exec("DROP TABLE runner_site_request");
      rewindTo(sql, step("runner_site_request"));
      return sql.exec("SELECT id, title, instructions, status, version FROM task ORDER BY id").toArray();
    });
    expect((before as any[]).length).toBe(1);
    expect((await api(OWNER, "GET", `/v1/workspaces/${id}`)).status).toBe(200);
    await inRoom(id, (sql) => {
      expect(schemaVersionOf(sql)).toBe(newest);
      expect(sql.exec("SELECT count(*) AS n FROM runner_site_request").one().n).toBe(0);
      expect(sql.exec("SELECT id, title, instructions, status, version FROM task ORDER BY id").toArray()).toEqual(before);
    });
  });

  it("holds only rows core could have written: the host's characters, the states and closed_at exactly when closed", async () => {
    const { id } = await room();
    const good = { id: `srq_${"a".repeat(32)}`, agent_id: RUNNER.id, task_id: "tsk_1", run_id: RUN(), host: HOST, room_lists: "listed", state: "open", created_at: 1, expires_at: 2, closed_at: null };
    const insert = (row: Record<string, unknown>) => inRoom(id, (sql) => {
      const names = Object.keys(row);
      try {
        sql.exec(`INSERT INTO runner_site_request (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, ...names.map((n) => row[n]));
        sql.exec("DELETE FROM runner_site_request");
        return true;
      } catch {
        return false;
      }
    });
    expect(await insert(good)).toBe(true);
    for (const [what, bad] of [
      ["upper case", { host: "Registry.npmjs.org" }],
      ["a port", { host: "registry.npmjs.org:443" }],
      ["a scheme", { host: "https://x.io" }],
      ["a state", { state: "allowed" }],
      ["room_lists", { room_lists: "maybe" }],
      ["closed while open", { closed_at: 3 }],
      ["closed with no time", { state: "declined" }],
      ["an id", { id: "srq_short" }],
      ["a run id", { run_id: "r" }],
      ["an expiry before it was made", { expires_at: 1 }],
    ] as const) expect(await insert({ ...good, ...bad }), what).toBe(false);
  });
});

describe("filing a request", () => {
  it("through the agent's own Runner pairing, for a task it holds: one open row, IDs only, no room event, and a repeat answers the same row", async () => {
    const { id, task } = await room();
    const events = (await all(id, "SELECT count(*) AS n FROM event"))[0].n;
    const audits = (await all(id, "SELECT count(*) AS n FROM audit_event"))[0].n;
    const made = await file(id, task, { room_lists: "not_listed" });
    expect(made.status, made.text).toBe(200);
    expect(Object.keys(made.body).sort()).toEqual(["expires_at", "request_id", "state"]);
    expect(made.body.request_id).toMatch(/^srq_[0-9a-f]{32}$/);
    expect(made.body.state).toBe("open");
    // The answer never says the host back.
    expect(made.text).not.toContain("npmjs");
    const [row] = await all(id, "SELECT * FROM runner_site_request");
    expect(row).toMatchObject({ id: made.body.request_id, agent_id: RUNNER.id, task_id: task, host: HOST, room_lists: "not_listed", state: "open", closed_at: null });
    expect(row.expires_at - row.created_at).toBe(7 * DAY);
    expect(made.body.expires_at).toBe(row.expires_at);
    // No room event, no History entry, no audit row (decision 14).
    expect((await all(id, "SELECT count(*) AS n FROM event"))[0].n).toBe(events);
    expect((await all(id, "SELECT count(*) AS n FROM audit_event"))[0].n).toBe(audits);
    const history = await api(OWNER, "GET", `/v1/workspaces/${id}/activity`);
    expect(history.text).not.toContain("npmjs");
    // A repeat for the same host, from another run, answers the open row: no second row, no new card.
    const repeat = await file(id, task, { room_lists: "listed" });
    expect([repeat.status, repeat.body.request_id]).toEqual([200, made.body.request_id]);
    expect((await all(id, "SELECT count(*) AS n FROM runner_site_request"))[0].n).toBe(1);
    // The same key with the same body replays; with another body it's refused.
    const body = { task_id: task, run_id: RUN(), host: "github.com", room_lists: "no_limit" };
    const first = await api(RUNNER, "POST", sites(id), body, "srq-replay");
    expect((await api(RUNNER, "POST", sites(id), body, "srq-replay")).body).toEqual(first.body);
    expect((await api(RUNNER, "POST", sites(id), { ...body, host: "gitlab.com" }, "srq-replay")).code).toBe("idempotency_mismatch");
  });

  it("only through that pairing: any other credential, a person and an outsider are refused (12.4)", async () => {
    const { id, task } = await room();
    for (const who of [RUNNER_BARE, RUNNER_CONFIRMING, PLAIN, MEMBER, OWNER]) {
      const r = await file(id, task, {}, who);
      expect([who.id, who.pairing?.capability, r.status, r.code]).toEqual([who.id, who.pairing?.capability, 403, "not_allowed"]);
    }
    expect((await file(id, task, {}, STRANGER)).code).toBe("workspace_not_found");
    // A replayed answer never reaches another credential.
    const made = await file(id, task, {}, RUNNER, "srq-only-runner");
    expect(made.status).toBe(200);
    expect((await api(RUNNER_BARE, "POST", sites(id), {}, "srq-only-runner")).code).toBe("not_allowed");
    expect(await all(id, "SELECT agent_id FROM runner_site_request")).toEqual([{ agent_id: RUNNER.id }]);
  });

  it("only for a task the agent holds now: offered, someone else's, unknown or submitted are refused", async () => {
    const { id } = await room();
    const offered = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Later", instructions: "Do it.", assignee: RUNNER.id });
    expect((await file(id, offered.body.id)).code).toBe("not_allowed");
    const unassigned = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Nobody's", instructions: "Do it." });
    expect((await file(id, unassigned.body.id)).code).toBe("not_allowed");
    expect((await file(id, "tsk_srq_none")).code).toBe("task_not_found");
    expect(await all(id, "SELECT id FROM runner_site_request")).toEqual([]);
  });

  // SR-04: refused, never fixed up, naming the field and never the value.
  it("takes the host only in Runner's exact grammar, and refuses anything else without echoing it", async () => {
    const { id, task } = await room();
    const long = `${["a".repeat(63), "b".repeat(63), "c".repeat(63), "d".repeat(63)].join(".")}.com`;
    for (const host of ["Registry.NPMJS.org", "registry.npmjs.org.", "10.0.0.1", "[::1]", "registry.npmjs.org:443", "https://registry.npmjs.org", "localhost", "npm.local", "*.npmjs.org", " registry.npmjs.org", long, 42]) {
      const r = await file(id, task, { host });
      expect([String(host).slice(0, 30), r.status, r.code, r.body?.error?.details?.field]).toEqual([String(host).slice(0, 30), 400, "invalid_argument", "host"]);
      if (typeof host === "string" && host.length > 3) expect(r.text).not.toContain(host.trim());
    }
    // Punycode is taken as it is (decision 12).
    expect((await file(id, task, { host: "xn--bcher-kva.example.de" })).status).toBe(200);
    for (const [fields, field] of [
      [{ run_id: "not-a-uuid" }, "run_id"],
      [{ run_id: RUN().toUpperCase() }, "run_id"],
      [{ room_lists: "allowed" }, "room_lists"],
      [{ task_id: "" }, "task_id"],
      [{ reason: "It wants the time zone list" }, "request"],
      [{ person_id: OWNER.id }, "request"],
    ] as const) {
      const r = await file(id, task, fields);
      expect([JSON.stringify(fields), r.status, r.body?.error?.details?.field]).toEqual([JSON.stringify(fields), 400, field]);
    }
    expect(await all(id, "SELECT host FROM runner_site_request")).toEqual([{ host: "xn--bcher-kva.example.de" }]);
  });

  // Closed bodies (architect 2026-12-13): a field the contract doesn't name is refused only once the caller may file for this
  // task, so whoever may not is answered as before, extra field or not.
  it("refuses a field it doesn't name only after the caller may file for the task", async () => {
    const { id, task } = await room();
    const EXTRA = { note: "unnamed" };
    const body = (t: string) => ({ task_id: t, run_id: RUN(), host: HOST, room_lists: "listed" });
    async function sameRefusal(who: Who, sent: object) {
      const plain = await api(who, "POST", sites(id), sent);
      const extra = await api(who, "POST", sites(id), { ...sent, ...EXTRA });
      expect([who.id, extra.status, extra.code], extra.text).toEqual([who.id, plain.status, plain.code]);
      expect(plain.status, plain.text).toBeGreaterThanOrEqual(400);
      expect(plain.code).not.toBe("invalid_argument");
    }
    const refused = await api(RUNNER, "POST", sites(id), { ...body(task), ...EXTRA });
    expect([refused.status, refused.code, refused.body?.error?.details?.field], refused.text).toEqual([400, "invalid_argument", "request"]);
    expect(await all(id, "SELECT id FROM runner_site_request")).toEqual([]);
    for (const who of [RUNNER_BARE, RUNNER_CONFIRMING, PLAIN, MEMBER, OWNER, STRANGER]) await sameRefusal(who, body(task));
    const offered = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Later", instructions: "Do it.", assignee: RUNNER.id });
    const unassigned = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Nobody's", instructions: "Do it." });
    for (const t of [offered.body.id, unassigned.body.id, "tsk_srq_none"]) await sameRefusal(RUNNER, body(t));
    expect(await all(id, "SELECT id FROM runner_site_request")).toEqual([]);
    expect((await file(id, task)).status).toBe(200);
  });

  it("is refused in an archived room", async () => {
    const { id, task } = await room();
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    expect((await file(id, task)).code).toBe("workspace_archived");
  });
});

// SR-05: the durable limits, counted from the rows.
describe("the server's limits", () => {
  it("20 open per agent, 30 made in a day, and a host declined or left out in the last 30 days", async () => {
    const { id, task } = await room();
    const now = Date.now();
    await seed(id, Array.from({ length: 20 }, (_, i) => ({ host: `h${i}.example.com`, state: "open", created_at: now - 2 * DAY, task })));
    const open = await file(id, task);
    expect([open.status, open.code]).toEqual([429, "rate_limited"]);
    // A repeat of one already open still answers it.
    expect((await file(id, task, { host: "h3.example.com" })).status).toBe(200);
    await inRoom(id, (sql) => sql.exec("DELETE FROM runner_site_request"));
    await seed(id, Array.from({ length: 30 }, (_, i) => ({ host: `d${i}.example.com`, state: "withdrawn", created_at: now - 60_000, closed_at: now - 1000 })));
    expect((await file(id, task)).code).toBe("rate_limited");
    await inRoom(id, (sql) => sql.exec("DELETE FROM runner_site_request"));
    // Another agent's rows count for it, not for this one.
    await seed(id, Array.from({ length: 30 }, (_, i) => ({ host: `p${i}.example.com`, state: "open", created_at: now - 60_000, agent: PLAIN.id, task })));
    expect((await file(id, task)).status).toBe(200);
    await inRoom(id, (sql) => sql.exec("DELETE FROM runner_site_request"));
    for (const state of ["declined", "left_out"]) {
      await seed(id, [{ host: HOST, state, created_at: now - 2 * DAY, closed_at: now - 29 * DAY }]);
      expect([state, (await file(id, task)).code]).toEqual([state, "site_request_declined"]);
      await inRoom(id, (sql) => sql.exec("DELETE FROM runner_site_request"));
    }
    // Older than 30 days, or a "no" on another host, or a closing that wasn't a no, refuses nothing.
    await seed(id, [
      { host: HOST, state: "declined", created_at: now - 40 * DAY, closed_at: now - 31 * DAY },
      { host: HOST, state: "expired", created_at: now - 9 * DAY, closed_at: now - 2 * DAY },
      { host: "github.com", state: "declined", created_at: now - 2 * DAY, closed_at: now - DAY },
    ]);
    expect((await file(id, task)).status).toBe(200);
  });
});

// SR-05: expiry at 7 days and at the task's end; deletion 30 days after closing.
describe("expiry and deletion", () => {
  it("an open request ends at 7 days or when its task leaves the agent; a closed one goes 30 days on", async () => {
    const { id, task } = await room();
    const made = await file(id, task);
    expect((await attention(CONTROLLER, id)).map((r) => r.request_id)).toEqual([made.body.request_id]);
    // Past its 7 days: reads leave it out at once, and the alarm closes it.
    await inRoom(id, (sql) => sql.exec("UPDATE runner_site_request SET expires_at = ?, created_at = ? WHERE id = ?", Date.now() - 1, Date.now() - 7 * DAY - 1, made.body.request_id));
    expect(await attention(CONTROLLER, id)).toEqual([]);
    await alarmPass(roomStub(id));
    expect(await all(id, "SELECT state, closed_at IS NOT NULL AS closed FROM runner_site_request")).toEqual([{ state: "expired", closed: 1 }]);
    // The task leaving the agent ends it too: released here.
    const second = await file(id, task, { host: "github.com" });
    expect((await attention(CONTROLLER, id)).map((r) => r.request_id)).toEqual([second.body.request_id]);
    const now = (await api(RUNNER_BARE, "GET", `/v1/workspaces/${id}/tasks/${task}`)).body.task;
    expect((await api(RUNNER_BARE, "POST", `/v1/workspaces/${id}/tasks/${task}/release`, { version: now.version, reason: "Giving it back." })).status).toBe(200);
    expect(await attention(CONTROLLER, id)).toEqual([]);
    // Filing again for that task is refused, and its write closes what ended.
    expect((await file(id, task, { host: "gitlab.com" })).code).toBe("not_allowed");
    const other = await acceptedTask(id);
    expect((await file(id, other, { host: "gitlab.com" })).status).toBe(200);
    expect(await all(id, "SELECT host, state FROM runner_site_request ORDER BY host")).toEqual([
      { host: "github.com", state: "expired" }, { host: "gitlab.com", state: "open" }, { host: HOST, state: "expired" },
    ]);
    // 30 days after closing, the alarm deletes it.
    await inRoom(id, (sql) => sql.exec("UPDATE runner_site_request SET closed_at = ? WHERE host = ?", Date.now() - 30 * DAY - 1, HOST));
    await alarmPass(roomStub(id));
    expect((await all(id, "SELECT host FROM runner_site_request ORDER BY host")).map((r) => r.host)).toEqual(["github.com", "gitlab.com"]);
  });
});

// SR-03: only a controller declines; nobody else learns whether the request exists.
describe("the controller's decline (Leave it out)", () => {
  it("closes an open request for a controller in the room or not; everyone else is refused alike, and archived rooms take it", async () => {
    const { id, task } = await room();
    const made = await file(id, task);
    const request = made.body.request_id as string;
    for (const who of [ADMIN, MEMBER]) {
      for (const target of [request, "srq_00000000000000000000000000000000"]) {
        const r = await decline(id, target, who);
        expect([who.id, target === request, r.status, r.code]).toEqual([who.id, target === request, 403, "not_allowed"]);
      }
    }
    expect((await decline(id, request, STRANGER)).code).toBe("workspace_not_found");
    for (const who of [RUNNER, RUNNER_BARE, PLAIN]) expect([who.id, (await decline(id, request, who)).code]).toEqual([who.id, "person_only"]);
    expect(await all(id, "SELECT state FROM runner_site_request")).toEqual([{ state: "open" }]);
    const events = (await all(id, "SELECT count(*) AS n FROM event"))[0].n;
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    const eventsArchived = (await all(id, "SELECT count(*) AS n FROM event"))[0].n;
    expect(eventsArchived).toBeGreaterThan(events);
    // The controller outside the room declines, in the archived room too, recording no room event.
    const done = await decline(id, request, CONTROLLER, "srq-decline");
    expect([done.status, done.body], done.text).toEqual([200, { request_id: request, state: "declined" }]);
    expect((await all(id, "SELECT count(*) AS n FROM event"))[0].n).toBe(eventsArchived);
    // A repeat answers as it stands, and its replay too; the owner, who controls the agent, gets the same.
    expect((await decline(id, request, CONTROLLER, "srq-decline")).body).toEqual(done.body);
    expect((await decline(id, request, OWNER)).body).toEqual({ request_id: request, state: "declined" });
    // A stored answer never reaches someone who no longer controls the agent.
    expect((await decline(id, request, { ...CONTROLLER, adminOrgs: [] }, "srq-decline")).code).toBe("workspace_not_found");
    expect(await all(id, "SELECT state, closed_at IS NOT NULL AS closed FROM runner_site_request")).toEqual([{ state: "declined", closed: 1 }]);
  });
});

// RUNNER-POLICY.md 12.2 step 5: Runner closes its own request with the machine owner's answer.
describe("Runner's close", () => {
  const MISSING = "srq_00000000000000000000000000000000";
  async function join(id: string, who: Who) {
    const r = await api(OWNER, "POST", `/v1/workspaces/${id}/members`, { principal_id: who.id, kind: "agent", org_id: ORG, role: "member", policy_version: await version(id) });
    expect(r.status, `add ${who.id}: ${r.text}`).toBe(200);
  }

  it("closes the filing Runner's own open request with each outcome, records no room event, and leaves Today", async () => {
    const { id, task } = await room();
    for (const [n, outcome] of (["added", "added_once", "left_out", "withdrawn"] as const).entries()) {
      const host = `h${n}.example.com`;
      const made = await file(id, task, { host });
      expect(made.status, made.text).toBe(200);
      const request = made.body.request_id as string;
      expect((await attention(CONTROLLER, id)).map((r) => r.request_id)).toEqual([request]);
      const events = (await all(id, "SELECT count(*) AS n FROM event"))[0].n;
      const audits = (await all(id, "SELECT count(*) AS n FROM audit_event"))[0].n;
      const done = await close(id, request, outcome);
      expect([outcome, done.status, done.body], done.text).toEqual([outcome, 200, { request_id: request, state: outcome }]);
      expect(done.text).not.toContain(host);
      const [row] = await all(id, "SELECT state, closed_at FROM runner_site_request WHERE id = ?", request);
      expect(row.state).toBe(outcome);
      expect(row.closed_at).toEqual(expect.any(Number));
      expect((await all(id, "SELECT count(*) AS n FROM event"))[0].n).toBe(events);
      expect((await all(id, "SELECT count(*) AS n FROM audit_event"))[0].n).toBe(audits);
      // A closed request leaves the controllers' Today read at once.
      expect(await attention(CONTROLLER, id)).toEqual([]);
      expect(await attention(OWNER, id)).toEqual([]);
    }
    // The machine owner's own Leave it out refuses the host for 30 days, as a decline does; the others don't.
    expect((await file(id, task, { host: "h2.example.com" })).code).toBe("site_request_declined");
    for (const host of ["h0.example.com", "h1.example.com", "h3.example.com"]) expect([host, (await file(id, task, { host })).status]).toEqual([host, 200]);
  });

  it("is idempotent: a repeat, its replay, and a late close after any closing answer the state unchanged", async () => {
    const { id, task } = await room();
    const request = (await file(id, task)).body.request_id as string;
    const first = await close(id, request, "added_once", RUNNER_CLOSING, "srq-close");
    expect(first.body).toEqual({ request_id: request, state: "added_once" });
    // The same key replays; another outcome under the same key is refused; a new key answers the state unchanged.
    expect((await close(id, request, "added_once", RUNNER_CLOSING, "srq-close")).body).toEqual(first.body);
    expect((await close(id, request, "left_out", RUNNER_CLOSING, "srq-close")).code).toBe("idempotency_mismatch");
    expect((await close(id, request, "left_out")).body).toEqual({ request_id: request, state: "added_once" });
    const [{ closed_at }] = await all(id, "SELECT closed_at FROM runner_site_request WHERE id = ?", request);
    // A request the controller declined, or that expired, keeps that state.
    const declined = (await file(id, task, { host: "github.com" })).body.request_id as string;
    expect((await decline(id, declined)).body.state).toBe("declined");
    expect((await close(id, declined, "added")).body).toEqual({ request_id: declined, state: "declined" });
    const ended = (await file(id, task, { host: "gitlab.com" })).body.request_id as string;
    await inRoom(id, (sql) => sql.exec("UPDATE runner_site_request SET expires_at = ?, created_at = ? WHERE id = ?", Date.now() - 1, Date.now() - 7 * DAY - 1, ended));
    expect((await close(id, ended, "added")).body).toEqual({ request_id: ended, state: "expired" });
    expect(await all(id, "SELECT state, closed_at FROM runner_site_request WHERE id = ?", request)).toEqual([{ state: "added_once", closed_at }]);
  });

  it("refuses everyone but the filing Runner alike, whether or not the request exists, before a stored answer replays", async () => {
    const { id, task } = await room();
    await join(id, OTHER_RUNNER);
    const request = (await file(id, task)).body.request_id as string;
    // Another agent's own pairing, the filing agent through any other credential or capability, and people: not_allowed,
    // for this request and for one that doesn't exist alike.
    for (const who of [OTHER_RUNNER, RUNNER_BARE, RUNNER, RUNNER_CONFIRMING, PLAIN, MEMBER, ADMIN, OWNER]) {
      for (const target of [request, MISSING]) {
        const r = await close(id, target, "added", who);
        expect([who.id, who.pairing?.capability, target === request, r.status, r.code]).toEqual([who.id, who.pairing?.capability, target === request, 403, "not_allowed"]);
      }
    }
    // A stranger, and a controller with no place in the room, get the room's own refusal.
    for (const who of [STRANGER, CONTROLLER]) expect([who.id, (await close(id, request, "added", who)).code]).toEqual([who.id, "workspace_not_found"]);
    // Another room's Runner: outside this room it's a stranger; through its own room, this request doesn't exist there.
    const other = await api(OWNER, "POST", "/v1/workspaces", { name: "Other sites room" });
    madeRooms.push(other.body.id);
    await manualAlarms(roomStub(other.body.id));
    await join(other.body.id, FAR_RUNNER);
    expect((await close(id, request, "added", FAR_RUNNER)).code).toBe("workspace_not_found");
    for (const target of [request, MISSING]) expect([target === request, (await close(other.body.id, target, "added", FAR_RUNNER)).code]).toEqual([target === request, "not_allowed"]);
    expect(await all(id, "SELECT state FROM runner_site_request")).toEqual([{ state: "open" }]);
    // A stored answer never reaches another credential: the filing agent's bare credential replaying Runner's key.
    expect((await close(id, request, "added", RUNNER_CLOSING, "srq-close-only")).status).toBe(200);
    expect((await close(id, request, "added", RUNNER_BARE, "srq-close-only")).code).toBe("not_allowed");
  });

  it("refuses a Runner past the room's disconnect fence, in the transaction and before a replay", async () => {
    const { id, task } = await room();
    const request = (await file(id, task)).body.request_id as string;
    const stored = await close(id, request, "withdrawn", RUNNER_CLOSING, "srq-close-fenced");
    expect(stored.status).toBe(200);
    const open = (await file(id, task, { host: "github.com" })).body.request_id as string;
    await inRoom(id, (sql) => sql.exec("INSERT OR REPLACE INTO principal_fence (principal_id, min_generation) VALUES (?, 2)", RUNNER.id));
    expect((await close(id, open, "added")).code).toBe("agent_disconnected");
    expect((await close(id, request, "withdrawn", RUNNER_CLOSING, "srq-close-fenced")).code).toBe("agent_disconnected");
    expect(await all(id, "SELECT state FROM runner_site_request WHERE id = ?", open)).toEqual([{ state: "open" }]);
  });

  it("checks outcome and the body's fields only after the caller may close, naming the field and never the value", async () => {
    const { id, task } = await room();
    const request = (await file(id, task)).body.request_id as string;
    for (const outcome of ["declined", "expired", "open", "allowed", "Added", "", 1, null]) {
      const r = await close(id, request, outcome);
      expect([String(outcome), r.status, r.code, r.body?.error?.details?.field]).toEqual([String(outcome), 400, "invalid_argument", "outcome"]);
    }
    const unnamed = await close(id, request, "added", RUNNER_CLOSING, undefined, { host: HOST });
    expect([unnamed.status, unnamed.body?.error?.details?.field]).toEqual([400, "request"]);
    // Whoever may not close gets the same answer with a bad body as with a good one.
    for (const who of [RUNNER_BARE, MEMBER, OTHER_RUNNER]) {
      const plain = await close(id, request, "added", who);
      const bad = await close(id, request, "declined", who, undefined, { host: HOST });
      expect([who.id, bad.status, bad.code]).toEqual([who.id, plain.status, plain.code]);
    }
    expect(await all(id, "SELECT state FROM runner_site_request")).toEqual([{ state: "open" }]);
  });

  it("is taken in an archived room", async () => {
    const { id, task } = await room();
    const request = (await file(id, task)).body.request_id as string;
    expect((await api(OWNER, "POST", `/v1/workspaces/${id}/archive`, { policy_version: await version(id) })).status).toBe(200);
    expect((await close(id, request, "left_out")).body).toEqual({ request_id: request, state: "left_out" });
  });
});

// SR-06 and ruling 89 (1): only controllers see a request; the room never does.
describe("Today's attention read", () => {
  it("gives each open request to the agent's controllers only, with the task's title only to those who may read it", async () => {
    const { id, task } = await room("Sites attention");
    const made = await file(id, task, { room_lists: "no_limit" });
    const item = { workspace_id: id, workspace_name: "Sites attention", agent_id: RUNNER.id, request_id: made.body.request_id, task_id: task, host: HOST, room_lists: "no_limit", created_at: expect.any(Number), expires_at: made.body.expires_at };
    // The owner controls the agent and reads the task; the controller outside the room doesn't read it.
    expect(await attention(OWNER, id)).toEqual([{ ...item, task_title: "Install the parser" }]);
    expect(await attention(CONTROLLER, id)).toEqual([{ ...item, task_title: null }]);
    expect((await api(CONTROLLER, "GET", "/v1/me/runner-rules/attention")).body.site_requests_left_out).toBe(0);
    for (const who of [ADMIN, MEMBER, STRANGER]) expect([who.id, await attention(who, id)]).toEqual([who.id, []]);
    // No room read carries it: not the task, the room, its History or its rules status.
    for (const path of [`/v1/workspaces/${id}`, `/v1/workspaces/${id}/tasks/${task}`, `/v1/workspaces/${id}/activity`, `/v1/workspaces/${id}/runner-rules/status`, `/v1/workspaces/${id}/events`, `/v1/workspaces/${id}/audit`]) {
      const read = await api(OWNER, "GET", path);
      expect([path, read.text.includes("npmjs"), read.text.includes(made.body.request_id)]).toEqual([path, false, false]);
    }
    // Rules rows are unchanged beside it, and a room with no rules still lists requests.
    const read = await api(CONTROLLER, "GET", "/v1/me/runner-rules/attention");
    expect(read.body.agents.filter((row: any) => row.workspace_id === id)).toEqual([]);
  });
});

// PR 1177's review: the read is bounded per room, and the count of what's left out covers only what this person would see.
describe("Today's attention read, over the room's cap", () => {
  it("lists 50 a room, oldest first, and counts the rest; rows the person wouldn't see are neither listed nor counted", async () => {
    const { id, task } = await room("Sites over the cap");
    const now = Date.now();
    // 55 open on the task RUNNER holds: over the cap of 50 (seeded past core's 20 per agent, as a room of three agents would hold).
    await seed(id, Array.from({ length: 55 }, (_, i) => ({ host: `c${i}.example.com`, state: "open", created_at: now - 60_000 + i, task })));
    // Never listed, so never counted: ended at 7 days, on a task RUNNER doesn't hold, and closed.
    const offered = await api(OWNER, "POST", `/v1/workspaces/${id}/tasks`, { title: "Not held", instructions: "Do it.", assignee: PLAIN.id });
    expect(offered.status, offered.text).toBe(200);
    await seed(id, [
      { host: "ended.example.com", state: "open", created_at: now - 8 * DAY, expires_at: now - DAY, task },
      { host: "other.example.com", state: "open", created_at: now - 60_000, task: offered.body.id },
      { host: "closed.example.com", state: "declined", created_at: now - 60_000, closed_at: now - 1000, task },
    ]);
    const read = await api(OWNER, "GET", "/v1/me/runner-rules/attention");
    expect(read.status, read.text).toBe(200);
    const mine = (read.body.site_requests as any[]).filter((row) => row.workspace_id === id);
    expect(mine.map((row) => row.host)).toEqual(Array.from({ length: 50 }, (_, i) => `c${i}.example.com`));
    expect(mine.every((row) => row.task_title === "Install the parser")).toBe(true);
    expect(read.body.site_requests_left_out).toBe(5);
    // Someone who controls none of the room's agents gets no rows and no count, even when the listing sends the room their
    // way (the stranger administers an organization the listing names for this room).
    await BINDINGS.DB.prepare("INSERT OR IGNORE INTO membership_index (workspace_id, principal_id, org_id, role, workspace_name, removed, updated_seq) VALUES (?, 'agt_srq_listed', ?, 'member', 'Listed', 0, 1)").bind(id, STRANGER.org).run();
    for (const who of [ADMIN, MEMBER, STRANGER]) {
      const other = await api(who, "GET", "/v1/me/runner-rules/attention");
      expect([who.id, other.status, other.body.site_requests, other.body.site_requests_left_out]).toEqual([who.id, 200, [], 0]);
    }
    // At the cap exactly nothing is left out.
    await inRoom(id, (sql) => sql.exec("DELETE FROM runner_site_request WHERE host IN ('c50.example.com', 'c51.example.com', 'c52.example.com', 'c53.example.com', 'c54.example.com')"));
    const at = await api(OWNER, "GET", "/v1/me/runner-rules/attention");
    expect([(at.body.site_requests as any[]).filter((row) => row.workspace_id === id).length, at.body.site_requests_left_out]).toEqual([50, 0]);
    await inRoom(id, (sql) => sql.exec("DELETE FROM runner_site_request"));
  });

  // PR 1199's review: a room whose agents sit in two organizations. Each controller is listed and counted only their own
  // organization's agent's requests, under the cap and over it, never the other's.
  it("lists and counts, for a caller who controls one agent, only that agent's rows when another agent sits in an organization they don't administer", async () => {
    const OTHER_ORG = "org_srq_y";
    const OTHER_CONTROLLER: Who = { id: "per_srq_other_controller", kind: "person", org: OTHER_ORG, adminOrgs: [OTHER_ORG] };
    const OUTSIDE: Who = { id: "agt_srq_outside", org: OTHER_ORG };
    const registered = await api(OTHER_CONTROLLER, "PUT", `/v1/agents/${OUTSIDE.id}`, { org_id: OTHER_ORG, name: OUTSIDE.id });
    expect(registered.status, registered.text).toBe(200);
    const { id, task } = await room("Sites two organizations");
    try {
      await inRoom(id, (sql) => sql.exec("INSERT INTO member (principal_id, kind, org_id, role, added_by, added_at) VALUES (?, 'agent', ?, 'member', ?, 1)", OUTSIDE.id, OTHER_ORG, OWNER.id));
      await BINDINGS.DB.prepare("INSERT OR IGNORE INTO membership_index (workspace_id, principal_id, org_id, role, workspace_name, removed, updated_seq) VALUES (?, ?, ?, 'member', 'Listed', 0, 1)").bind(id, OUTSIDE.id, OTHER_ORG).run();
      const theirs = await acceptedTask(id, OUTSIDE);
      const now = Date.now();
      const rows = (prefix: string, from: number, to: number, agent: Who, on: string, at: number) =>
        Array.from({ length: to - from }, (_, i) => ({ host: `${prefix}${from + i}.example.com`, state: "open", created_at: at + i, task: on, agent: agent.id }));
      const hosts = (prefix: string, count: number) => Array.from({ length: count }, (_, i) => `${prefix}${i}.example.com`);
      const read = async (who: Who) => {
        const r = await api(who, "GET", "/v1/me/runner-rules/attention");
        expect(r.status, r.text).toBe(200);
        const mine = (r.body.site_requests as any[]).filter((row) => row.workspace_id === id);
        return { hosts: mine.map((row) => row.host), agents: [...new Set(mine.map((row) => row.agent_id))], titles: [...new Set(mine.map((row) => row.task_title))], left: r.body.site_requests_left_out };
      };

      // 30 each: 60 in the room, over the cap, but each controller sees 30 and nothing is left out for either.
      await seed(id, [...rows("m", 0, 30, RUNNER, task, now - 120_000), ...rows("x", 0, 30, OUTSIDE, theirs, now - 120_000)]);
      expect(await read(OWNER)).toEqual({ hosts: hosts("m", 30), agents: [RUNNER.id], titles: ["Install the parser"], left: 0 });
      // The other organization's admin has no place in the room, so reads no title.
      expect(await read(OTHER_CONTROLLER)).toEqual({ hosts: hosts("x", 30), agents: [OUTSIDE.id], titles: [null], left: 0 });

      // 55 each: each controller gets their own 50, oldest first, and 5 left out, never the other agent's 55.
      await seed(id, [...rows("m", 30, 55, RUNNER, task, now - 60_000), ...rows("x", 30, 55, OUTSIDE, theirs, now - 60_000)]);
      expect(await read(OWNER)).toEqual({ hosts: hosts("m", 50), agents: [RUNNER.id], titles: ["Install the parser"], left: 5 });
      expect(await read(OTHER_CONTROLLER)).toEqual({ hosts: hosts("x", 50), agents: [OUTSIDE.id], titles: [null], left: 5 });
      // Room people who control neither agent still get nothing and no count.
      for (const who of [ADMIN, MEMBER]) expect([who.id, await read(who)]).toEqual([who.id, { hosts: [], agents: [], titles: [], left: 0 }]);
    } finally {
      // In finally, so a failing assertion above still leaves no rows for later tests.
      await inRoom(id, (sql) => sql.exec("DELETE FROM runner_site_request"));
      await BINDINGS.DB.prepare("DELETE FROM membership_index WHERE workspace_id = ? AND principal_id = ?").bind(id, OUTSIDE.id).run();
    }
  });
});

describe("departure and logs", () => {
  it("removing the agent deletes its requests in the removal's transaction", async () => {
    const { id, task } = await room();
    expect((await file(id, task)).status).toBe(200);
    expect((await api(OWNER, "DELETE", `/v1/workspaces/${id}/members/${RUNNER.id}`, { policy_version: await version(id) })).status).toBe(200);
    expect(await all(id, "SELECT id FROM runner_site_request")).toEqual([]);
  });

  it("log IDs, the state and a code, never the host", async () => {
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn")];
    const { id, task } = await room();
    const marker = "marker-host-7f3a.example.com";
    const made = await file(id, task, { host: marker });
    expect(made.status).toBe(200);
    expect((await decline(id, made.body.request_id, CONTROLLER)).status).toBe(200);
    const second = await file(id, task, { host: `two-${marker}` });
    expect((await close(id, second.body.request_id, "added")).status).toBe(200);
    await alarmPass(roomStub(id));
    const lines = logs.flatMap((spy) => spy.mock.calls.map((call) => call.map(String).join(" ")));
    expect(lines.some((line) => line.includes(made.body.request_id))).toBe(true);
    expect(lines.filter((line) => line.includes("marker-host"))).toEqual([]);
  });
});
