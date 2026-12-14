import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf, step } from "./schema-steps.ts";

// The room step `runner_rules_held` (issue 1046; RUNNER-POLICY.md "Today's attention read"; the amendment to ruling 105):
// `runner_rules_held`, the ID-only marker of an accept the gate held for a never-confirmed proven Runner pairing. These hold
// that the step runs on a populated room, leaves every other table as it was with the new table empty (no backfill), and that
// the table's checks hold IDs, times and revisions only. migration-rerun.spec.ts holds that it runs again safely.

const BINDINGS = env as any;
let key: any;
const ORG = "org_rrh_room";
const OWNER = { id: "per_RrhOwner", org: ORG };

async function assertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `rrh-${crypto.randomUUID()}`;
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
  const made = await api("POST", "/v1/workspaces", { name: "Runner rules held step" });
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

describe("room step runner_rules_held", () => {
  it("runs on a populated room, adds the empty table and keeps every other table as it was", async () => {
    const id = await room();
    const newest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      sql.exec("INSERT INTO runner_rules_status (agent_id, applied_revision, failed_revision, failed_code, updated_at) VALUES ('agt_rrh_applied', 1, 0, NULL, 11)");
      // The room as it was before the step: no marker table.
      sql.exec("DROP TABLE runner_rules_held");
      rewindTo(sql, step("runner_rules_held"));
      return everyRowAsStored(sql);
    });
    expect(before["runner_rules_status.agent_id"]).toHaveLength(1);
    expect((await api("GET", `/v1/workspaces/${id}`)).status).toBe(200);
    await inRoom(id, (sql) => {
      expect(schemaVersionOf(sql)).toBe(newest);
      const after = everyRowAsStored(sql);
      for (const column of ["agent_id", "first_held_at", "last_held_at", "last_held_revision"]) {
        expect(after[`runner_rules_held.${column}`]).toEqual([]);
        delete after[`runner_rules_held.${column}`];
      }
      expect(after).toEqual(before);
    });
  });

  it("holds an agent ID, whole times in order and a revision of at least 1, and nothing else", async () => {
    const id = await room();
    const insert = (agent: unknown, first: unknown, last: unknown, revision: unknown) =>
      inRoom(id, (sql) => {
        try {
          sql.exec("INSERT INTO runner_rules_held (agent_id, first_held_at, last_held_at, last_held_revision) VALUES (?, ?, ?, ?)", agent, first, last, revision);
          return true;
        } catch {
          return false;
        }
      });
    expect(await insert("agt_rrh_a", 1, 2, 1)).toBe(true);
    expect(await insert("agt_rrh_b", 2, 1, 1)).toBe(false);
    expect(await insert("agt_rrh_c", 1, 1, 0)).toBe(false);
    expect(await insert("agt_rrh_d", 1.5, 2, 1)).toBe(false);
    expect(await insert("agt_rrh_e", 1, 2, "one")).toBe(false);
    expect(await insert("", 1, 2, 1)).toBe(false);
    expect(await insert("a".repeat(129), 1, 2, 1)).toBe(false);
    // One row per agent.
    expect(await insert("agt_rrh_a", 3, 4, 2)).toBe(false);
  });
});
