import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf, step } from "./schema-steps.ts";

// The room step `repo_link_branch_rules` (F-6 of the M7 security review; AGENT-TOKEN-RULESETS.md; ruling 130): when a
// link's three F-6 rulesets read back exactly, and the backfill's failed passes in a row. These hold that the step runs on a
// populated room with a link, leaves every other table as it was with the new table empty (no row, so every existing link
// starts backfilling), and that the table's checks hold a link, a whole time or null, and a count of at least 0.
// migration-rerun.spec.ts holds that it runs again safely.

const BINDINGS = env as any;
let key: any;
const ORG = "org_rlbr_room";
const OWNER = { id: "per_RlbrOwner", org: ORG };

async function assertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `rlbr-${crypto.randomUUID()}`;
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

/** A room with a task and a ready link, as a room set up before the step holds them. */
async function room() {
  const made = await api("POST", "/v1/workspaces", { name: "Branch rules step" });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  const task = await api("POST", `/v1/workspaces/${id}/tasks`, { title: "Ship the parser", instructions: "Ünïcode — kept byte for byte." });
  expect(task.status, task.text).toBe(200);
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO repo_link (id, request_id, provider, provider_repo_id, provider_org_id, full_name, visibility, default_branch, status, created_by, created_at, verified_at, updated_at) VALUES ('rl_rlbr', 'rr_rlbr', 'github', 4321, 4242, 'podster-test-org/engineering', 'public', 'main', 'ready', ?, 1, 1, 1)", OWNER.id);
  });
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

describe("room step repo_link_branch_rules", () => {
  it("runs on a populated room, adds the empty table and keeps every other table as it was", async () => {
    const id = await room();
    const newest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      // The room as it was before the step: no table.
      sql.exec("DROP TABLE repo_link_branch_rules");
      rewindTo(sql, step("repo_link_branch_rules"));
      return everyRowAsStored(sql);
    });
    expect(before["repo_link.id"]).toEqual(["'rl_rlbr':text"]);
    expect((await api("GET", `/v1/workspaces/${id}`)).status).toBe(200);
    await inRoom(id, (sql) => {
      expect(schemaVersionOf(sql)).toBe(newest);
      const after = everyRowAsStored(sql);
      for (const column of ["link_id", "branch_rules_at", "failed_passes"]) {
        expect(after[`repo_link_branch_rules.${column}`]).toEqual([]);
        delete after[`repo_link_branch_rules.${column}`];
      }
      expect(after).toEqual(before);
    });
  });

  it("holds a link the room has, a whole time or none, and a count of at least 0, one row a link", async () => {
    const id = await room();
    const insert = (link: unknown, at: unknown, failed: unknown) =>
      inRoom(id, (sql) => {
        try {
          sql.exec("INSERT INTO repo_link_branch_rules (link_id, branch_rules_at, failed_passes) VALUES (?, ?, ?)", link, at, failed);
          return true;
        } catch {
          return false;
        }
      });
    expect(await insert("rl_rlbr", null, 0)).toBe(true);
    expect(await insert("rl_rlbr", 5, 0)).toBe(false);
    await inRoom(id, (sql) => sql.exec("DELETE FROM repo_link_branch_rules"));
    expect(await insert("rl_rlbr", 5, 2)).toBe(true);
    await inRoom(id, (sql) => sql.exec("DELETE FROM repo_link_branch_rules"));
    expect(await insert("rl_rlbr", 1.5, 0)).toBe(false);
    expect(await insert("rl_rlbr", "soon", 0)).toBe(false);
    expect(await insert("rl_rlbr", null, -1)).toBe(false);
    expect(await insert("rl_rlbr", null, 1.5)).toBe(false);
    // A link the room doesn't have: the room enforces its foreign keys.
    expect(await insert("rl_other", null, 0)).toBe(false);
  });
});
