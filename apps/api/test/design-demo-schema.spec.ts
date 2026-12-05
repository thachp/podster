import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Design and the Demo site (issue 979, docs/spec/DESIGN-DEMO.md section 9.1; slice G2): room step 110 and D1's
// `0014_app_label_kind_demo.sql`. Nothing reads or writes these until slice G4, so this holds only that the step reaches a
// fresh room and a populated room made before it, once, leaving what the room held as it was; that it runs again safely
// over rows it holds; that a room whose migration fails keeps no part of it; that the rows keep to the record's rules; and
// that D1's label kinds admit `demo` and keep every label's kind they held.

const STEP = 110;
const TABLES = ["design_setting", "demo_revision", "demo_config", "demo_grant", "task_design_ref"];
const BINDINGS = env as any;
let key: any;
const ORG = "org_dd_room";
const OWNER = { id: "per_DdOwner", org: ORG };

async function assertion() {
  // One clock reading signs the token's issue and expiry.
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const get = async (path: string) => (await SELF.fetch(`https://api.internal${path}`, { headers: { "x-podster-assertion": await assertion() } })).status;

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const refuses = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };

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
    headers: { "x-podster-assertion": await assertion(), "content-type": "application/json", "idempotency-key": `dd-key-${++counter}` },
    body: JSON.stringify({ name: "Design demo schema" }),
  });
  expect(made.status).toBe(200);
  const id: string = ((await made.json()) as any).id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

const TASK = "tsk_dd_1";
const REV = `drv_${"ab".repeat(16)}`;
const SHA = "a".repeat(40);
const TREE = "b".repeat(40);
const BLD = `bld_${"cd".repeat(16)}`;

/** A task, as a room before this step holds it. */
function seed(sql: any) {
  sql.exec(
    "INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Mock up checkout', 'x', ?, ?, 'open', 1, 1, 1)",
    TASK, OWNER.id, OWNER.id);
}

/** A draft revision just asked for, with `extra` over it. */
function revision(sql: any, extra: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = {
    id: REV, commit_sha: SHA, label: "dddraftlabel", task_id: TASK, source: "draft", state: "requested", requested_by: OWNER.id, requested_at: 10, ...extra,
  };
  const columns = Object.keys(row);
  sql.exec(`INSERT INTO demo_revision (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...Object.values(row));
}

/** What a served revision adds, and then approval. */
const SERVED = { state: "served", mockup_tree_sha: TREE, build_id: BLD, served_at: 20, expires_at: 20 + 30 * 86400, submission_no: 1 };
const APPROVED = { ...SERVED, state: "approved", approved_at: 30 };
/** A revision of the default branch, served. */
const MAIN = { task_id: null, source: "default_branch", state: "served", mockup_tree_sha: TREE, build_id: BLD, served_at: 20 };

const present = (sql: any) => TABLES.filter((name) => sql.exec("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?", name).one().n === 1);
const tasks = (sql: any) => sql.exec("SELECT * FROM task ORDER BY id").toArray();
const dropAll = (sql: any) => { for (const name of ["task_design_ref", "demo_config", "demo_grant", "demo_revision", "design_setting"]) sql.exec(`DROP TABLE ${name}`); };

describe(`room schema step ${STEP}, Design and the Demo site (DESIGN-DEMO.md section 9.1)`, () => {
  it("is in a fresh room, empty", async () => {
    const id = await room();
    expect(await inRoom(id, (sql) => ({ present: present(sql), rows: TABLES.map((name) => sql.exec(`SELECT count(*) AS n FROM ${name}`).one().n) })))
      .toEqual({ present: TABLES, rows: [0, 0, 0, 0, 0] });
  });

  it("reaches a populated room made before it once, leaves its tasks as they were, and runs again safely over rows it holds", async () => {
    const id = await room();
    const latest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, (sql) => {
      seed(sql);
      dropAll(sql);
      rewindTo(sql, STEP);
      return tasks(sql);
    });
    expect(await inRoom(id, present)).toEqual([]);
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), present: present(sql), tasks: tasks(sql) }))).toEqual({ version: latest, present: TABLES, tasks: before });
    const held = await inRoom(id, (sql) => {
      sql.exec("INSERT INTO design_setting (singleton, enabled, changed_by, changed_at) VALUES (1, 1, ?, 1)", OWNER.id);
      revision(sql, APPROVED);
      sql.exec("INSERT INTO demo_config (singleton, access, main_label, current_revision_id, version, set_by, set_at) VALUES (1, 'room', 'ddmainlabel', ?, 1, ?, 2)", REV, OWNER.id);
      sql.exec("INSERT INTO demo_grant (principal_id, granted_by, granted_at) VALUES ('agt_dd_designer', ?, 3)", OWNER.id);
      sql.exec("INSERT INTO task_design_ref (task_id, revision_id, linked_by, linked_at) VALUES (?, ?, ?, 4)", TASK, REV, OWNER.id);
      return TABLES.map((name) => sql.exec(`SELECT * FROM ${name}`).toArray());
    });
    // Again, over the rows it holds: kept whole.
    await inRoom(id, (sql) => rewindTo(sql, STEP));
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), rows: TABLES.map((name) => sql.exec(`SELECT * FROM ${name}`).toArray()), tasks: tasks(sql) })))
      .toEqual({ version: latest, rows: held, tasks: before });
  });

  it("fails closed when the room's migration fails: no part of the step is kept, and it applies once fixed", async () => {
    const id = await room();
    const latest = await inRoom(id, schemaVersionOf);
    await inRoom(id, (sql) => {
      seed(sql);
      dropAll(sql);
      rewindTo(sql, STEP);
      sql.exec("CREATE TABLE fail_migration (x INTEGER)");
    });
    expect(await get(`/v1/workspaces/${id}`)).toBe(500);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), present: present(sql) }))).toEqual({ version: STEP - 1, present: [] });
    await inRoom(id, (sql) => sql.exec("DROP TABLE fail_migration"));
    expect(await get(`/v1/workspaces/${id}`)).toBe(200);
    expect(await inRoom(id, (sql) => ({ version: schemaVersionOf(sql), present: present(sql) }))).toEqual({ version: latest, present: TABLES });
  });

  it("keeps a revision to its ID's form, a commit, a label, its source and states, and the facts each state needs", async () => {
    const id = await room();
    const result = await inRoom(id, (sql) => {
      seed(sql);
      const tries = (extra: Record<string, unknown>) => refuses(() => {
        revision(sql, extra);
        sql.exec("DELETE FROM demo_revision");
      });
      return {
        requested: tries({}),
        uploading: tries({ state: "uploading" }),
        served: tries(SERVED),
        approved: tries(APPROVED),
        failed: tries({ state: "failed", failure_code: "demo_path_outside" }),
        retiredByOwner: tries({ ...APPROVED, state: "retired", retired_at: 40, retired_by: OWNER.id }),
        expired: tries({ ...SERVED, state: "retired", retired_at: 40 }),
        main: tries(MAIN),
        badId: tries({ id: "drv_ABC" }),
        upperHexId: tries({ id: `drv_${"AB".repeat(16)}` }),
        otherPrefix: tries({ id: `rel_${"ab".repeat(16)}` }),
        shortCommit: tries({ commit_sha: "a".repeat(39) }),
        upperCommit: tries({ commit_sha: "A".repeat(40) }),
        badTree: tries({ ...SERVED, mockup_tree_sha: "z".repeat(40) }),
        badBuild: tries({ ...SERVED, build_id: "bld_xyz" }),
        badLabel: tries({ label: "Bad-Label" }),
        longLabel: tries({ label: "a".repeat(27) }),
        unknownSource: tries({ source: "branch" }),
        unknownState: tries({ state: "live" }),
        draftWithoutTask: tries({ task_id: null }),
        mainWithTask: tries({ ...MAIN, task_id: TASK }),
        mainApproved: tries({ ...MAIN, state: "approved", approved_at: 30 }),
        mainExpiring: tries({ ...MAIN, expires_at: 99 }),
        failedWithoutCode: tries({ state: "failed" }),
        codeOutsideFailed: tries({ failure_code: "demo_code_refused" }),
        upperCode: tries({ state: "failed", failure_code: "Demo" }),
        retiredWithoutTime: tries({ ...SERVED, state: "retired" }),
        timeOutsideRetired: tries({ ...SERVED, retired_at: 40 }),
        whoWithoutTime: tries({ ...SERVED, retired_by: OWNER.id }),
        approvedWithoutTime: tries({ ...SERVED, state: "approved" }),
        servedWithoutBuild: tries({ ...SERVED, build_id: null }),
        servedWithoutTree: tries({ ...SERVED, mockup_tree_sha: null }),
        servedWithoutTime: tries({ ...SERVED, served_at: null }),
        zeroSubmission: tries({ submission_no: 0 }),
        textTime: tries({ requested_at: "now" }),
      };
    });
    expect(result).toEqual({
      requested: false, uploading: false, served: false, approved: false, failed: false, retiredByOwner: false, expired: false, main: false,
      badId: true, upperHexId: true, otherPrefix: true, shortCommit: true, upperCommit: true, badTree: true, badBuild: true, badLabel: true,
      longLabel: true, unknownSource: true, unknownState: true, draftWithoutTask: true, mainWithTask: true, mainApproved: true, mainExpiring: true,
      failedWithoutCode: true, codeOutsideFailed: true, upperCode: true, retiredWithoutTime: true, timeOutsideRetired: true, whoWithoutTime: true,
      approvedWithoutTime: true, servedWithoutBuild: true, servedWithoutTree: true, servedWithoutTime: true, zeroSubmission: true, textTime: true,
    });
  });

  it("keeps the Demo's configuration, grants and references to their rules", async () => {
    const id = await room();
    const result = await inRoom(id, (sql) => {
      seed(sql);
      revision(sql, APPROVED);
      const config = (extra: Record<string, unknown>) => refuses(() => {
        const row: Record<string, unknown> = { singleton: 1, access: "room", version: 1, set_by: OWNER.id, set_at: 1, ...extra };
        const columns = Object.keys(row);
        sql.exec(`INSERT INTO demo_config (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`, ...Object.values(row));
        sql.exec("DELETE FROM demo_config");
      });
      const ref = (revisionId: string) => refuses(() => {
        sql.exec("INSERT INTO task_design_ref (task_id, revision_id, linked_by, linked_at) VALUES (?, ?, ?, 1)", TASK, revisionId, OWNER.id);
        sql.exec("DELETE FROM task_design_ref");
      });
      return {
        room: config({}),
        isPublic: config({ access: "public" }),
        current: config({ main_label: "ddmainlabel", current_revision_id: REV }),
        unknownAccess: config({ access: "org" }),
        twoRows: config({ singleton: 2 }),
        currentWithoutLabel: config({ current_revision_id: REV }),
        unknownCurrent: config({ main_label: "ddmainlabel", current_revision_id: `drv_${"ee".repeat(16)}` }),
        zeroVersion: config({ version: 0 }),
        negativeEpoch: config({ access_epoch: -1 }),
        badMainLabel: config({ main_label: "Main" }),
        defaultAccess: (() => {
          sql.exec("INSERT INTO demo_config (singleton, version, set_by, set_at) VALUES (1, 1, ?, 1)", OWNER.id);
          const row = sql.exec("SELECT access, access_epoch FROM demo_config").one();
          sql.exec("DELETE FROM demo_config");
          return [row.access, row.access_epoch];
        })(),
        grant: refuses(() => sql.exec("INSERT INTO demo_grant (principal_id, granted_by, granted_at) VALUES ('agt_dd_x', ?, 1)", OWNER.id)),
        grantTwice: refuses(() => sql.exec("INSERT INTO demo_grant (principal_id, granted_by, granted_at) VALUES ('agt_dd_x', ?, 2)", OWNER.id)),
        reference: ref(REV),
        unknownReference: ref(`drv_${"ff".repeat(16)}`),
      };
    });
    expect(result).toEqual({
      room: false, isPublic: false, current: false, unknownAccess: true, twoRows: true, currentWithoutLabel: true, unknownCurrent: true,
      zeroVersion: true, negativeEpoch: true, badMainLabel: true, defaultAccess: ["room", 0], grant: false, grantTwice: true, reference: false,
      unknownReference: true,
    });
  });
});

describe("D1 0014_app_label_kind_demo.sql (issue 979, slice G2)", () => {
  it("admits a Demo's labels beside production's and preview's, and still refuses any other kind", async () => {
    await BINDINGS.DB.prepare("INSERT INTO app_label_kind (label, kind) VALUES ('ddkindpreview', 'preview')").run();
    await BINDINGS.DB.prepare("INSERT INTO app_label_kind (label, kind) VALUES ('ddkinddemo', 'demo')").run();
    expect((await BINDINGS.DB.prepare("SELECT label, kind FROM app_label_kind WHERE label LIKE 'ddkind%' ORDER BY label").all()).results)
      .toEqual([{ label: "ddkinddemo", kind: "demo" }, { label: "ddkindpreview", kind: "preview" }]);
    for (const [label, kind] of [["ddkindx", "staging"], ["ddkindy", "Demo"], ["Bad-Label", "demo"]]) {
      await expect(BINDINGS.DB.prepare("INSERT INTO app_label_kind (label, kind) VALUES (?, ?)").bind(label, kind).run()).rejects.toThrow();
    }
    // A kind is written once: the label's one row.
    await expect(BINDINGS.DB.prepare("INSERT INTO app_label_kind (label, kind) VALUES ('ddkinddemo', 'preview')").run()).rejects.toThrow();
  });

  it("keeps every label's kind it held when it rebuilt the table", async () => {
    // The test schema runs every step, this one last; a row written by the step before it, as staging's rows were, is the
    // rebuilt table's too. Shown by running the rebuild again over a row written to the table it replaces.
    const statements = BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean);
    const rebuild = statements.slice(statements.findIndex((s: string) => s.startsWith("CREATE TABLE app_label_kind_next")));
    expect(rebuild.length).toBe(4);
    await BINDINGS.DB.prepare("INSERT INTO app_label_kind (label, kind) VALUES ('ddkeptprod', 'production')").run();
    await BINDINGS.DB.prepare("INSERT INTO app_label_kind (label, kind) VALUES ('ddkeptprev', 'preview')").run();
    for (const statement of rebuild) await BINDINGS.DB.prepare(statement).run();
    expect((await BINDINGS.DB.prepare("SELECT label, kind FROM app_label_kind WHERE label LIKE 'ddkept%' ORDER BY label").all()).results)
      .toEqual([{ label: "ddkeptprev", kind: "preview" }, { label: "ddkeptprod", kind: "production" }]);
  });
});
