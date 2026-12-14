import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf, step } from "./schema-steps.ts";

// The room step `runner_rules_repo` (issue 1046; RUNNER-POLICY.md decision 7 as the architect ruled it on 2026-12-14,
// ruling 103): `runner_rules_status` is rebuilt with `confirmed_repo_id`, the GitHub repository ID an agent's Runner last
// confirmed at the terminal. These hold that the step runs on a populated room, keeps every status row byte for byte with
// the new column empty (not reported), leaves every other table as it was, and that the column's checks hold an ID in
// range beside an applied revision only. migration-rerun.spec.ts holds that it runs again safely.

const BINDINGS = env as any;
let key: any;
const ORG = "org_rrr_room";
const OWNER = { id: "per_RrrOwner", org: ORG };

async function assertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `rrr-${crypto.randomUUID()}`;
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
  const made = await api("POST", "/v1/workspaces", { name: "Runner rules repository step" });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  const task = await api("POST", `/v1/workspaces/${id}/tasks`, { title: "Ship the parser", instructions: "Ünïcode — kept byte for byte." });
  expect(task.status, task.text).toBe(200);
  return id;
}

/** Every table's values, column by column, each as its stored bytes and storage class, sorted. */
function everyRowAsStored(sql: any) {
  const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").toArray()
    .map((r: any) => r.name as string)
    .filter((name: string) => !/^(sqlite_|_cf_|test_|fail_migration)/.test(name) && name !== "schema_version");
  const out: Record<string, string[]> = {};
  for (const table of tables) {
    const columns = sql.exec(`SELECT name FROM pragma_table_info('${table}')`).toArray().map((r: any) => r.name as string);
    for (const c of columns) {
      out[`${table}.${c}`] = sql.exec(`SELECT quote("${c}") || ':' || typeof("${c}") AS cell FROM "${table}"`).toArray().map((r: any) => r.cell as string).sort();
    }
  }
  return out;
}

const STATUS_COLUMNS = "agent_id, applied_revision, failed_revision, failed_code, effective_attended, effective_shell, effective_outputs_held, effective_run_limit_minutes, effective_allowed_sites, updated_at";

describe("room step runner_rules_repo", () => {
  it("runs on a populated room, keeps every status row as it was with no repository reported, and every other table", async () => {
    const id = await room();
    const newest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      sql.exec(`INSERT INTO runner_rules_status (${STATUS_COLUMNS}) VALUES ('agt_rrr_applied', 3, 0, NULL, 1, 0, 1, 45, 2, 11)`);
      sql.exec(`INSERT INTO runner_rules_status (${STATUS_COLUMNS}) VALUES ('agt_rrr_failed', 1, 2, 'rules_invalid', NULL, NULL, NULL, NULL, NULL, 12)`);
      // The room as it was before the step: the table without the column.
      sql.exec(`CREATE TABLE status_before AS SELECT ${STATUS_COLUMNS} FROM runner_rules_status`);
      sql.exec("DROP TABLE runner_rules_status");
      sql.exec(`CREATE TABLE runner_rules_status AS SELECT * FROM status_before`);
      sql.exec("DROP TABLE status_before");
      rewindTo(sql, step("runner_rules_repo"));
      return everyRowAsStored(sql);
    });
    expect(before["runner_rules_status.agent_id"]).toHaveLength(2);
    expect((await api("GET", `/v1/workspaces/${id}`)).status).toBe(200);
    await inRoom(id, (sql) => {
      expect(schemaVersionOf(sql)).toBe(newest);
      const after = everyRowAsStored(sql);
      expect(after["runner_rules_status.confirmed_repo_id"]).toEqual(["NULL:null", "NULL:null"]);
      delete after["runner_rules_status.confirmed_repo_id"];
      expect(after).toEqual(before);
      expect(sql.exec("SELECT name FROM sqlite_master WHERE name = 'runner_rules_status_copy'").toArray()).toEqual([]);
    });
  });

  it("holds a repository ID only in range and only beside an applied revision", async () => {
    const id = await room();
    const insert = (agent: string, applied: number, failed: number, code: string | null, repo: unknown) =>
      inRoom(id, (sql) => {
        try {
          sql.exec("INSERT INTO runner_rules_status (agent_id, applied_revision, failed_revision, failed_code, confirmed_repo_id, updated_at) VALUES (?, ?, ?, ?, ?, 1)", agent, applied, failed, code, repo);
          return true;
        } catch {
          return false;
        }
      });
    expect(await insert("agt_rrr_a", 1, 0, null, 0)).toBe(false);
    expect(await insert("agt_rrr_b", 1, 0, null, 9007199254740992)).toBe(false);
    expect(await insert("agt_rrr_c", 1, 0, null, "podsterdev/order-tracker")).toBe(false);
    expect(await insert("agt_rrr_d", 1, 0, null, 4.5)).toBe(false);
    expect(await insert("agt_rrr_e", 0, 1, "rules_invalid", 41)).toBe(false);
    expect(await insert("agt_rrr_f", 1, 0, null, 41)).toBe(true);
    expect(await insert("agt_rrr_g", 1, 2, "rules_invalid", 9007199254740991)).toBe(true);
    expect(await insert("agt_rrr_h", 0, 1, "rules_invalid", null)).toBe(true);
  });
});
