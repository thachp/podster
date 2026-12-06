import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Every room migration step from step 48 on (LEGACY_MIGRATIONS in apps/api/src/store.rs, then the files in
// apps/api/src/migrations/room) must run safely a second time, because tests rewind a room with `rewindTo(sql, K)` and
// its next request runs step K and every step after it again. A step that couldn't (a bare `ALTER TABLE ... ADD
// COLUMN`, PR 877) broke about 30 specs on 2026-12-03 before anyone named the rule. This spec holds it for each step,
// with no list of steps to keep: for every K, it rewinds one fully migrated room to just before step K and lets a
// request migrate it forward again.
//
// Why each K and not one rewind to the oldest: one long re-run would let an earlier step's re-run hide a later step's
// fault (a step that rebuilds a table drops the column a later step adds, so the later bare ADD COLUMN then passes).
// Rewinding to each K in turn runs step K first, on a room holding every step's effects, as a spec that names step K
// does. It costs about half a second for the whole set.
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

describe("room migration steps", () => {
  it("each run again safely on a room that already holds them, and bring it back to the newest step", async () => {
    const id = await room();
    expect(await read(id)).toBe(200);
    const newest = await inRoom(id, schemaVersionOf);
    expect(newest).toBeGreaterThan(FIRST_RERUN_STEP);
    const failed: { step: number; status: number; version: number }[] = [];
    for (let step = FIRST_RERUN_STEP; step <= newest; step++) {
      await inRoom(id, (sql) => rewindTo(sql, step));
      const status = await read(id);
      const version = await inRoom(id, schemaVersionOf);
      if (status !== 200 || version !== newest) {
        failed.push({ step, status, version });
        // A failed migration leaves nothing behind, so the room is still whole at the newest step's schema: mark it
        // there again to try the next step on the same room.
        await inRoom(id, (sql) => sql.exec("UPDATE schema_version SET version = ?", newest));
      }
    }
    // A step listed here can't run twice: write it so it can (IF NOT EXISTS, a guarded rebuild, a new table instead of
    // ADD COLUMN), as the comment above LEGACY_MIGRATIONS says.
    expect(failed).toEqual([]);
    expect(await inRoom(id, schemaVersionOf)).toBe(newest);
  });
});
