import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";
import { rewindTo, schemaVersionOf } from "./schema-steps.ts";

// Room step 111 (issue 977, DELIVERABLES.md section 9.1; the architect's ruling 81): `task_deliverable` and
// `deliverable_setting`, and the provenance tables of step 54 rebuilt so their closed `input` check takes `deliverable`.
// Ruling 81 asks for the rebuild to be shown on a populated room: every input row a room held before the step is still
// there, byte for byte, the checks still refuse a name core doesn't have, and the tables' triggers still keep each author.
// No route writes the new tables yet (slice V3); these hold the tables' own checks, which every later slice relies on.

const STEP = 111;
const BINDINGS = env as any;
let key: any;
const ORG = "org_dls_room";
const OWNER = { id: "per_DlsOwner", org: ORG };

async function assertion() {
  // One clock reading for the token's times.
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `dls-${crypto.randomUUID()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  return { status: res.status, body: (await res.json()) as any };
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

/** An empty room, as the owner made it. */
async function room() {
  const made = await api("POST", "/v1/workspaces", { name: "Deliverable step" });
  expect(made.status).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

/**
 * A room holding provenance of every kind step 54's tables keep: tasks made and edited through the API (title,
 * instructions and criteria, each with its recorded author and hash), plus, written directly, a change request's record
 * naming its event, a lasting unknown author, and an organization and times that only survive a copy kept byte for byte.
 */
async function populated() {
  const id = await room();
  const tasks = `/v1/workspaces/${id}/tasks`;
  const first = await api("POST", tasks, { title: "Design billing", instructions: "Write the design.", acceptance_criteria: "- A note in the Brief" });
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  const second = await api("POST", tasks, { title: "Second", instructions: "No criteria here." });
  expect(second.status, JSON.stringify(second.body)).toBe(200);
  const edited = await api("POST", `${tasks}/${first.body.id}/update`, { version: first.body.version, instructions: "Write the design, properly." });
  expect(edited.status, JSON.stringify(edited.body)).toBe(200);
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO task_input_text (task_id, input, event_id, written_at) VALUES (?, 'change_request', 'evt_dls_request', 9007199254740991)", first.body.id);
    sql.exec("INSERT INTO task_input_author (task_id, input, author_id, author_org, unknown, first_written_at, written_at) VALUES (?, 'change_request', '', '', 1, 3, 3)", first.body.id);
    sql.exec("INSERT INTO task_input_author (task_id, input, author_id, author_org, first_written_at, written_at) VALUES (?, 'change_request', 'agt_dls_reviewer', 'org_dls_ü—ïntl', -5, 7)", first.body.id);
  });
  return { id, tasks, ids: [first.body.id as string, second.body.id as string] };
}

/** Every row of both provenance tables, each column as its stored bytes and its storage class, in key order. */
function rowsAsStored(sql: any) {
  const author = sql.exec(`SELECT hex(task_id) AS task_id, hex(input) AS input, hex(author_id) AS author_id, hex(author_org) AS author_org,
      unknown, typeof(unknown) AS unknown_t, first_written_at, typeof(first_written_at) AS first_t, written_at, typeof(written_at) AS written_t
    FROM task_input_author ORDER BY task_id, input, author_id, author_org`).toArray();
  const text = sql.exec(`SELECT hex(task_id) AS task_id, hex(input) AS input, quote(text_sha256) AS text_sha256, typeof(text_sha256) AS sha_t,
      quote(event_id) AS event_id, typeof(event_id) AS event_t, written_at, typeof(written_at) AS written_t
    FROM task_input_text ORDER BY task_id, input`).toArray();
  return { author, text };
}

/**
 * Puts the room's provenance tables back as they were before step 111: the same rows under step 54's check, which names
 * no `deliverable`, and step 54's triggers, whose `task_input_author_kept` refused every delete, a deleted room's erasure
 * included. The tables' own schema, from the room, with only the check's list and that trigger's exception taken out.
 */
function asBeforeTheStep(sql: any) {
  const triggers = sql.exec("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'task_input_author' ORDER BY name").toArray().map((r: any) => r.sql as string);
  expect(triggers).toHaveLength(2);
  for (const table of ["task_input_author", "task_input_text"]) {
    const made = sql.exec("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?", table).one().sql as string;
    const old = made.replace("'acceptance_criteria', 'deliverable', 'change_request'", "'acceptance_criteria', 'change_request'");
    expect(old, `${table}: the step's check, read back`).not.toBe(made);
    sql.exec(`ALTER TABLE ${table} RENAME TO ${table}_held`);
    sql.exec(old);
    sql.exec(`INSERT INTO ${table} SELECT * FROM ${table}_held`);
    sql.exec(`DROP TABLE ${table}_held`);
  }
  for (const trigger of triggers) {
    const old = trigger.replace(/\s*WHEN NOT EXISTS \(SELECT 1 FROM room_deletion WHERE erased_at IS NULL\)/, "");
    expect(old === trigger, trigger).toBe(!trigger.includes("task_input_author_kept"));
    sql.exec(old);
  }
  rewindTo(sql, STEP);
}

/** Whether the table took the row. */
const takes = (id: string, statement: string, ...bindings: unknown[]) =>
  inRoom(id, (sql) => {
    try {
      sql.exec(statement, ...bindings);
      return true;
    } catch {
      return false;
    }
  });

/** The error a statement raised, or null if it ran. */
const refusal = (id: string, statement: string, ...bindings: unknown[]) =>
  inRoom(id, (sql) => {
    try {
      sql.exec(statement, ...bindings);
      return null;
    } catch (e) {
      return String(e);
    }
  });

describe("room step 111: the provenance tables rebuilt for `deliverable`", () => {
  it("keeps every input row of a populated room byte for byte, and the read it makes", async () => {
    const { id, tasks, ids } = await populated();
    const newest = await inRoom(id, schemaVersionOf);
    const before = await inRoom(id, rowsAsStored);
    expect(before.author.length).toBeGreaterThanOrEqual(7);
    expect(before.text.length).toBeGreaterThanOrEqual(6);
    const reads = async () => Promise.all(ids.map(async (t) => (await api("GET", `${tasks}/${t}`)).body.provenance));
    const readBefore = await reads();
    await inRoom(id, asBeforeTheStep);
    // The room is now as step 54 left it: its check refuses the new name, as every room's did before this step.
    expect(await takes(id, "INSERT INTO task_input_text (task_id, input, text_sha256, written_at) VALUES (?, 'deliverable', ?, 1)", ids[1], "a".repeat(64))).toBe(false);
    // Its next request runs the step.
    expect((await api("GET", `/v1/workspaces/${id}`)).status).toBe(200);
    expect(await inRoom(id, schemaVersionOf)).toBe(newest);
    expect(await inRoom(id, rowsAsStored)).toEqual(before);
    expect(await reads()).toEqual(readBefore);
    // Step 54's trigger was replaced: a deleted room's erasure may delete authors, and nothing else may.
    expect(await inRoom(id, (sql) => sql.exec("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'task_input_author_kept'").one().sql)).toContain("room_deletion WHERE erased_at IS NULL");
    // No task got a deliverable, or an author of one, from the step.
    for (const table of ["task_deliverable", "deliverable_setting"]) expect(await inRoom(id, (sql) => sql.exec(`SELECT count(*) AS n FROM ${table}`).one().n), table).toBe(0);
    expect(await inRoom(id, (sql) => sql.exec("SELECT count(*) AS n FROM task_input_author WHERE input = 'deliverable'").one().n)).toBe(0);
    // Nothing of the rebuild is left behind.
    expect(await inRoom(id, (sql) => sql.exec("SELECT name FROM sqlite_master WHERE name IN ('task_input_author_next', 'task_input_text_next', 'task_input_author_held', 'task_input_text_held')").toArray())).toEqual([]);
  });

  it("runs again safely, keeping every row", async () => {
    const { id } = await populated();
    const before = await inRoom(id, rowsAsStored);
    for (let run = 0; run < 2; run++) {
      await inRoom(id, (sql) => rewindTo(sql, STEP));
      expect((await api("GET", `/v1/workspaces/${id}`)).status).toBe(200);
      expect(await inRoom(id, rowsAsStored)).toEqual(before);
    }
  });

  it("takes `deliverable` and still refuses any name core doesn't have", async () => {
    const { id, ids } = await populated();
    const [task] = ids;
    for (const input of ["design", "Deliverable", "deliverables", "deliverable_text", ""]) {
      expect(await takes(id, "INSERT INTO task_input_author (task_id, input, author_id, author_org, first_written_at, written_at) VALUES (?, ?, 'per_x', '', 1, 1)", task, input), input).toBe(false);
      expect(await takes(id, "INSERT INTO task_input_text (task_id, input, text_sha256, written_at) VALUES (?, ?, ?, 1)", task, input, "b".repeat(64)), input).toBe(false);
    }
    expect(await takes(id, "INSERT INTO task_input_author (task_id, input, author_id, author_org, first_written_at, written_at) VALUES (?, 'deliverable', ?, ?, 1, 1)", task, OWNER.id, ORG)).toBe(true);
    // A deliverable's record is its words' hash, never an event, as every input but a change request is.
    expect(await takes(id, "INSERT INTO task_input_text (task_id, input, event_id, written_at) VALUES (?, 'deliverable', 'evt_x', 1)", task)).toBe(false);
    expect(await takes(id, "INSERT INTO task_input_text (task_id, input, text_sha256, written_at) VALUES (?, 'deliverable', ?, 1)", task, "c".repeat(64))).toBe(true);
  });

  it("keeps every author as written: the triggers came back with the table", async () => {
    const { id, ids } = await populated();
    expect(String(await refusal(id, "DELETE FROM task_input_author WHERE task_id = ?", ids[0]))).toMatch(/kept/);
    expect(String(await refusal(id, "UPDATE task_input_author SET author_org = 'org_other' WHERE task_id = ? AND unknown = 0", ids[0]))).toMatch(/kept as written/);
    expect(await refusal(id, "UPDATE task_input_author SET written_at = written_at + 1 WHERE task_id = ?", ids[0])).toBeNull();
  });
});

describe("room step 111: task_deliverable and deliverable_setting", () => {
  const add = (id: string, task: string, types: string, text: string | null) =>
    takes(id, "INSERT INTO task_deliverable (task_id, types, text, written_at) VALUES (?, ?, ?, 1)", task, types, text);

  it("takes 1 to 4 codes as a plain comma list, for a task that exists, one row a task", async () => {
    const { id, ids } = await populated();
    expect(await add(id, ids[0], "decision,document", null)).toBe(true);
    expect(await add(id, ids[0], "pull_request", null), "a second deliverable for the same task").toBe(false);
    expect(await add(id, "tsk_dls_missing", "note", null), "a task that doesn't exist").toBe(false);
    expect(await add(id, ids[1], "pull_request,code_review,test_report,task_plan", "Open the PR, then review it.")).toBe(true);
  });

  it("refuses a list that isn't one, and `other` without text", async () => {
    const { id, ids } = await populated();
    for (const types of ["", "PR", ",note", "note,", "note,,other", "note other", "note;other", "x".repeat(65)]) expect(await add(id, ids[0], types, "t"), JSON.stringify(types)).toBe(false);
    expect(await add(id, ids[0], "decision,other", null), "other with no text").toBe(false);
    expect(await add(id, ids[0], "other", " "), "blank text").toBe(false);
    expect(await add(id, ids[0], "other", ""), "empty text").toBe(false);
    expect(await add(id, ids[0], "note", "é".repeat(2049)), "over 4 KiB as UTF-8").toBe(false);
    expect(await add(id, ids[0], "other", "é".repeat(2048))).toBe(true);
  });

  it("keeps the switch as one row, on or off, with who changed it", async () => {
    const { id } = await populated();
    const set = (singleton: number, required: number, by: string | null) =>
      takes(id, "INSERT OR REPLACE INTO deliverable_setting (singleton, required, changed_by, changed_at) VALUES (?, ?, ?, 1)", singleton, required, by);
    expect(await set(2, 1, OWNER.id)).toBe(false);
    expect(await set(1, 2, OWNER.id)).toBe(false);
    expect(await set(1, 1, null)).toBe(false);
    expect(await set(1, 1, OWNER.id)).toBe(true);
    expect(await set(1, 0, OWNER.id)).toBe(true);
    expect(await inRoom(id, (sql) => sql.exec("SELECT count(*) AS n FROM deliverable_setting").one().n)).toBe(1);
  });
});
