import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf, step } from "./schema-steps.ts";

// The room step `runner_rules` (issue 1046; RUNNER-POLICY.md decisions 2, 6 and 11; ruling 89): `runner_rules` holds at
// most one row of the room's rules as core stores them, and `runner_rules_status` one row for each agent that has
// confirmed, either way. No route writes them yet; these hold the tables' own checks, which the server slice relies on,
// and that the step runs on a populated room and leaves every row it already held as it was. The room's erasure is held
// by room-erase.spec.ts, which reads both tables from this step's file.

const BINDINGS = env as any;
let key: any;
const ORG = "org_rrs_room";
const OWNER = { id: "per_RrsOwner", org: ORG };
const AGENT = "agt_rrs_agent";

async function assertion() {
  // One clock reading for the token's times.
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `rrs-${crypto.randomUUID()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, text };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

async function room() {
  const made = await api("POST", "/v1/workspaces", { name: "Runner rules step" });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

/** A room holding tasks, an edit and a message, as people's work would leave it. */
async function populated() {
  const id = await room();
  const tasks = `/v1/workspaces/${id}/tasks`;
  const first = await api("POST", tasks, { title: "Ship the parser", instructions: "Write it.", acceptance_criteria: "- Tests pass" });
  expect(first.status, first.text).toBe(200);
  const second = await api("POST", tasks, { title: "Second", instructions: "Ünïcode — kept byte for byte." });
  expect(second.status, second.text).toBe(200);
  const edited = await api("POST", `${tasks}/${first.body.id}/update`, { version: first.body.version, instructions: "Write it, properly." });
  expect(edited.status, edited.text).toBe(200);
  return id;
}

const NEW_TABLES = ["runner_rules", "runner_rules_status"];

/** Every other table's values, column by column, each as its stored bytes and storage class, sorted. */
function everyRowAsStored(sql: any) {
  const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").toArray()
    .map((r: any) => r.name as string)
    .filter((name: string) => !/^(sqlite_|_cf_|test_|fail_migration)/.test(name) && name !== "schema_version" && !NEW_TABLES.includes(name));
  const out: Record<string, string[]> = {};
  for (const table of tables) {
    const columns = sql.exec(`SELECT name FROM pragma_table_info('${table}')`).toArray().map((r: any) => r.name as string);
    // Column by column, since one expression over a wide table passes SQLite's depth limit.
    for (const c of columns) {
      out[`${table}.${c}`] = sql.exec(`SELECT quote("${c}") || ':' || typeof("${c}") AS cell FROM "${table}"`).toArray().map((r: any) => r.cell as string).sort();
    }
  }
  return out;
}

type Row = Record<string, string | number | null>;

/** Inserts a row, answering whether the table took it. */
const insert = (id: string, table: string, row: Row) =>
  inRoom(id, (sql) => {
    const names = Object.keys(row);
    try {
      sql.exec(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, ...names.map((n) => row[n]));
      return true;
    } catch {
      return false;
    }
  });

const RULES: Row = { singleton: 1, revision: 1, schema: 1, require_attended: 1, tools: "read,search,edit", network: "api.github.com,registry.npmjs.org", outputs_review: 0, max_run_minutes: 60, updated_at: 5 };
const APPLIED: Row = {
  agent_id: AGENT, applied_revision: 1, effective_attended: 1, effective_shell: 0, effective_outputs_held: 1,
  effective_run_limit_minutes: 60, effective_allowed_sites: 2, updated_at: 6,
};

describe("room step runner_rules", () => {
  it("runs on a populated room, makes both tables empty and leaves every row the room held as it was", async () => {
    const id = await populated();
    const newest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      for (const table of NEW_TABLES) sql.exec(`DROP TABLE ${table}`);
      rewindTo(sql, step("runner_rules"));
      return everyRowAsStored(sql);
    });
    expect(before["task.id"]).toHaveLength(2);
    expect((await api("GET", `/v1/workspaces/${id}`)).status).toBe(200);
    await inRoom(id, (sql) => {
      expect(schemaVersionOf(sql)).toBe(newest);
      for (const table of NEW_TABLES) expect(sql.exec(`SELECT count(*) AS n FROM ${table}`).one().n, table).toBe(0);
      expect(everyRowAsStored(sql)).toEqual(before);
    });
  });

  it("holds one row of rules in core's stored form", async () => {
    const id = await room();
    expect(await insert(id, "runner_rules", { ...RULES, revision: 0 }), "revision 0 is no row").toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, singleton: 2 })).toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, tools: "Read" }), "upper case").toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, tools: "read search" })).toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, network: "https://api.github.com" })).toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, network: "API.github.com" })).toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, max_run_minutes: 0 })).toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, max_run_minutes: 1441 })).toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, max_run_minutes: 60.5 }), "minutes not whole").toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, require_attended: 2 })).toBe(false);
    expect(await insert(id, "runner_rules", { ...RULES, schema: 0 })).toBe(false);
    expect(await insert(id, "runner_rules", RULES)).toBe(true);
    expect(await insert(id, "runner_rules", RULES), "a second row").toBe(false);
  });

  it("takes no narrowing, and an empty list that allows none, as different values", async () => {
    const id = await room();
    expect(await insert(id, "runner_rules", { ...RULES, tools: null, network: null, max_run_minutes: null, require_attended: 0 })).toBe(true);
    const other = await room();
    expect(await insert(other, "runner_rules", { ...RULES, tools: "", network: "" })).toBe(true);
  });

  it("holds an agent's status only once it confirmed, with a code only for a failure and an effective summary only whole and applied", async () => {
    const id = await room();
    expect(await insert(id, "runner_rules_status", { agent_id: AGENT, updated_at: 1 }), "a row with no confirmation").toBe(false);
    expect(await insert(id, "runner_rules_status", { agent_id: AGENT, failed_revision: 1, updated_at: 1 }), "a failure with no code").toBe(false);
    expect(await insert(id, "runner_rules_status", { agent_id: AGENT, applied_revision: 1, failed_code: "rules_invalid", updated_at: 1 }), "a code with no failure").toBe(false);
    expect(await insert(id, "runner_rules_status", { agent_id: AGENT, failed_revision: 1, failed_code: "policy_changed", updated_at: 1 }), "a code outside the list").toBe(false);
    expect(await insert(id, "runner_rules_status", { ...APPLIED, effective_shell: null }), "part of a summary").toBe(false);
    expect(await insert(id, "runner_rules_status", { ...APPLIED, applied_revision: 0, failed_revision: 1, failed_code: "rules_invalid" }), "a summary with nothing applied").toBe(false);
    expect(await insert(id, "runner_rules_status", { ...APPLIED, effective_allowed_sites: 51 })).toBe(false);
    expect(await insert(id, "runner_rules_status", { ...APPLIED, effective_run_limit_minutes: 0 })).toBe(false);
    expect(await insert(id, "runner_rules_status", { ...APPLIED, agent_id: "" })).toBe(false);
    expect(await insert(id, "runner_rules_status", APPLIED)).toBe(true);
    expect(await insert(id, "runner_rules_status", APPLIED), "a second row for the agent").toBe(false);
    expect(await insert(id, "runner_rules_status", { agent_id: "agt_rrs_other", applied_revision: 1, failed_revision: 2, failed_code: "runner_update_needed", updated_at: 2 })).toBe(true);
  });
});
