import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Every room migration step from step 48 on (LEGACY_MIGRATIONS in apps/api/src/store.rs, then the files in
// apps/api/src/migrations/room) must run safely a second time, because tests rewind a room with `rewindTo(sql, K)` and
// its next request runs step K and every step after it again. A step that couldn't (a bare `ALTER TABLE ... ADD
// COLUMN`, PR 877) broke about 30 specs on 2026-12-03 before anyone named the rule. This spec holds it for each step,
// with no list of steps to keep: for every K, the run from step K on a fully migrated room must succeed.
//
// Why each K and not one rewind to the oldest: one long re-run would let an earlier step's re-run hide a later step's
// fault (a step that rebuilds a table drops the column a later step adds, so the later bare ADD COLUMN then passes).
//
// Running every K's whole run through a request cost one step more per step added, about 10 s in CI by step 133. So
// each step K runs alone first, its SQL straight on the fully migrated room in a transaction that is then rolled back.
// If it succeeds and leaves the room exactly as whole (every schema object and every row the same), the run from K is
// the run from K + 1 on that same room, which its own turn shows; only a step that changes the room has its whole run
// from K made through a request, as before. The run from FIRST_RERUN_STEP always goes through a request, so the real
// migration (in its transaction, references checked, the version set) brings the room back to the newest step. Steps
// run here are the source's own: the legacy list as vitest.config.ts reads it and the files, and from them an empty
// object must build the same schema the room's migration did.
//
// FIRST_RERUN_STEP: steps 1 to 47 came before the rule. They are bare `CREATE TABLE` and `ADD COLUMN`, and a spec
// that runs one of them again (step 16 and up) drops what that step made before it rewinds. Step 48 is the first written
// to run twice (`CREATE TABLE IF NOT EXISTS`), and every step since must. This number never moves up; it moves down
// only when an older step is rewritten to run twice.
const FIRST_RERUN_STEP = 48;

const BINDINGS = env as any;
let key: any;
const ORG = "org_mr_room";
const OWNER = { id: "per_MrOwner", org: ORG };

async function assertion() {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const read = async (id: string) => (await SELF.fetch(`https://api.internal/v1/workspaces/${id}`, { headers: { "x-podster-assertion": await assertion() } })).status;

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

async function room() {
  const made = await SELF.fetch("https://api.internal/v1/workspaces", {
    method: "POST",
    headers: { "x-podster-assertion": await assertion(), "content-type": "application/json", "idempotency-key": "mr-key-1" },
    body: JSON.stringify({ name: "Migration rerun" }),
  });
  expect(made.status).toBe(200);
  const id: string = ((await made.json()) as any).id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

/** Every step's SQL in order: step K is entry K - 1. */
function steps(): string[] {
  const files = Object.values(JSON.parse(BINDINGS.TEST_ROOM_STEPS) as Record<string, { step: number; sql: string }>).sort((a, b) => a.step - b.step);
  files.forEach((file, i) => expect(file.step).toBe(117 + i));
  return [...(JSON.parse(BINDINGS.TEST_LEGACY_ROOM_STEPS) as string[]), ...files.map((file) => file.sql)];
}

/** Tables a room's steps never make: the runtime's own, the version row and the test's alarm switch. */
const OUTSIDE_STEPS = "substr(name, 1, 4) <> '_cf_' AND name NOT IN ('schema_version', 'test_alarms_manual')";

/** The room's schema objects, as text. */
const schemaOf = (sql: any): string =>
  JSON.stringify(sql.exec(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE ${OUTSIDE_STEPS} ORDER BY type, name`).toArray());

/** The room's schema objects and every row of every table, as text. */
function wholeOf(sql: any): string {
  const tables = sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND ${OUTSIDE_STEPS} ORDER BY name`).toArray().map((row: any) => row.name as string);
  const rows = tables.map((name: string) => [name, sql.exec(`SELECT * FROM "${name}"`).toArray().map((row: unknown) => JSON.stringify(row)).sort()]);
  return JSON.stringify([schemaOf(sql), rows]);
}

class RolledBack extends Error {}

/** Runs one step's SQL on the room and rolls it back: whether it failed, or left the room as `whole` or changed. */
const stepAlone = (id: string, stepSql: string, whole: string) =>
  runInDurableObject(stub(id), (_: any, state: any) => {
    const sql = state.storage.sql;
    let outcome = "";
    try {
      state.storage.transactionSync(() => {
        try {
          sql.exec(stepSql);
          if (sql.exec("PRAGMA foreign_key_check").toArray().length > 0) outcome = "failed: a reference left unsatisfied";
          else outcome = wholeOf(sql) === whole ? "same" : "changed";
        } catch (e) {
          outcome = `failed: ${(e as Error).message}`;
        } finally {
          sql.exec("PRAGMA defer_foreign_keys = OFF");
        }
        throw new RolledBack();
      });
    } catch (e) {
      if (!(e instanceof RolledBack)) throw e;
    }
    return outcome;
  }) as Promise<string>;

describe("room migration steps", () => {
  it("each run again safely on a room that already holds them, and bring it back to the newest step", async () => {
    const id = await room();
    expect(await read(id)).toBe(200);
    const newest = await inRoom(id, schemaVersionOf);
    expect(newest).toBeGreaterThan(FIRST_RERUN_STEP);
    const all = steps();
    expect(all).toHaveLength(newest);
    // The steps run here are the room's: from nothing, they build the schema its own migration built.
    const built = await runInDurableObject(stub(`mr-steps-${crypto.randomUUID()}`), (_: any, state: any) => {
      state.storage.transactionSync(() => all.forEach((stepSql) => state.storage.sql.exec(stepSql)));
      return schemaOf(state.storage.sql);
    });
    expect(built).toBe(await inRoom(id, schemaOf));

    const whole = await inRoom(id, wholeOf);
    const failed: { step: number; status: number; version: number; alone?: string }[] = [];
    /** The run from `step` through a request, as a test's `rewindTo` makes it. */
    const runFrom = async (step: number) => {
      await inRoom(id, (sql) => rewindTo(sql, step));
      const status = await read(id);
      const version = await inRoom(id, schemaVersionOf);
      if (status !== 200 || version !== newest) {
        failed.push({ step, status, version });
        // A failed migration leaves nothing behind, so the room is still whole at the newest step's schema: mark it
        // there again to try the next step on the same room.
        await inRoom(id, (sql) => sql.exec("UPDATE schema_version SET version = ?", newest));
      }
    };
    for (let step = FIRST_RERUN_STEP; step <= newest; step++) {
      const alone = await stepAlone(id, all[step - 1], whole);
      if (alone.startsWith("failed")) failed.push({ step, status: 0, version: newest, alone });
      else if (alone === "changed") await runFrom(step);
    }
    expect(await inRoom(id, wholeOf)).toBe(whole);
    await runFrom(FIRST_RERUN_STEP);
    // A step listed here can't run twice: write it so it can (IF NOT EXISTS, a guarded rebuild, a new table instead of
    // ADD COLUMN), as the comment above LEGACY_MIGRATIONS says.
    expect(failed).toEqual([]);
    expect(await inRoom(id, schemaVersionOf)).toBe(newest);
  });
});
