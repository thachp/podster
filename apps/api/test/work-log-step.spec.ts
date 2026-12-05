import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// Room step 109 (issue 980, AGENT-WORK-LOG.md section 9.1): `submission_work_log` keeps one log a submission, names the
// submission it belongs to, holds text only while `draft` or `shared`, and keeps an ID-only row once a log is omitted,
// withdrawn or removed. No route writes it yet; these hold the table's own checks, which every later slice relies on.

const BINDINGS = env as any;
let key: any;
const ORG = "org_wls_room";
const OWNER = { id: "per_WlsOwner", org: ORG };
const AGENT = "agt_wls_agent";

async function assertion() {
  // One clock reading for the token's times.
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OWNER.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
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

/** A room holding one task with one submission by the agent, as a submit would leave it. */
async function room() {
  const made = await SELF.fetch("https://api.internal/v1/workspaces", {
    method: "POST",
    headers: { "x-podster-assertion": await assertion(), "content-type": "application/json", "idempotency-key": `wls-${crypto.randomUUID()}` },
    body: JSON.stringify({ name: "Work log step" }),
  });
  expect(made.status).toBe(200);
  const id: string = ((await made.json()) as any).id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, assignee_id, reviewer_id, status, version, submission_no, created_at, updated_at) VALUES ('tsk_wls', 't', 'i', ?, ?, ?, 'submitted', 3, 1, 1, 1)", OWNER.id, AGENT, OWNER.id);
    sql.exec("INSERT INTO submission (task_id, submission_no, task_version, note, submitted_by, submitted_org, created_at) VALUES ('tsk_wls', 1, 3, 'n', ?, ?, 1)", AGENT, ORG);
  });
  return id;
}

const REPORTED = JSON.stringify({ instructions: ["Read the brief."], choices: [], checked: [], unverified: [] });
type Row = Record<string, string | number | null>;
const DRAFT: Row = { task_id: "tsk_wls", submission_no: 1, source: "mcp", state: "draft", reported_json: REPORTED, has_excerpts: 0, controller_id: OWNER.id, attached_by: AGENT, attached_at: 5, version: 1 };

/** Inserts a row, answering whether the table took it. */
const insert = (id: string, row: Row) =>
  inRoom(id, (sql) => {
    const names = Object.keys(row);
    try {
      sql.exec(`INSERT INTO submission_work_log (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`, ...names.map((n) => row[n]));
      return true;
    } catch {
      return false;
    }
  });

describe("room step 109: submission_work_log", () => {
  it("takes one draft a submission, for a submission that exists", async () => {
    const id = await room();
    expect(await insert(id, DRAFT)).toBe(true);
    expect(await insert(id, { ...DRAFT, source: "runner" }), "a second log for the same submission").toBe(false);
    expect(await insert(id, { ...DRAFT, submission_no: 2 }), "a submission that doesn't exist").toBe(false);
  });

  it("holds text only while draft or shared, and an ended log is an ID-only row", async () => {
    const id = await room();
    const ended = { ...DRAFT, reported_json: null, ended_by: OWNER.id, ended_at: 9 };
    expect(await insert(id, { ...DRAFT, state: "omitted", ended_by: OWNER.id, ended_at: 9 }), "omitted with its text").toBe(false);
    expect(await insert(id, { ...ended, state: "omitted", excerpts_json: '["x"]' }), "omitted with an excerpt").toBe(false);
    expect(await insert(id, { ...ended, state: "withdrawn" }), "withdrawn but never shared").toBe(false);
    expect(await insert(id, { ...DRAFT, reported_json: null }), "a draft with no text").toBe(false);
    expect(await insert(id, { ...ended, state: "omitted" })).toBe(true);
  });

  it("refuses a state, source or part the design doesn't have", async () => {
    const id = await room();
    expect(await insert(id, { ...DRAFT, state: "published" })).toBe(false);
    expect(await insert(id, { ...DRAFT, source: "a2a" })).toBe(false);
    expect(await insert(id, { ...DRAFT, observed_json: "{}" }), "an observed part on an MCP log").toBe(false);
    expect(await insert(id, { ...DRAFT, reported_json: "not json" })).toBe(false);
    expect(await insert(id, { ...DRAFT, has_excerpts: 1 }), "an excerpt flag with no excerpts").toBe(false);
    expect(await insert(id, { ...DRAFT, commit_sha: "ABC" })).toBe(false);
    expect(await insert(id, { ...DRAFT, state: "shared" }), "shared with no one who shared it").toBe(false);
    expect(await insert(id, { ...DRAFT, state: "shared", shared_by: OWNER.id, shared_at: 6, commit_sha: "ab".repeat(20), has_excerpts: 1, excerpts_json: '["Make it work offline."]' })).toBe(true);
  });
});
