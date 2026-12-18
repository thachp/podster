import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Ruling 125 (MODERATION-CLOSE-REPORT.md): an operator closes a report, a room's or an app's, without acting on it, with
// one of four fixed reasons. Each row of the design's failure table is here, then the queue's two new fields with
// release off and on, then the logs. The retention side (a closed app report pruned) is in moderation-retention.spec.ts.
// Reports are written into the Moderation object as its routes leave them, so no public room is needed.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const OPERATOR: Who = { id: "per_operator_one", kind: "person", org: "org_mc_ops" };
const AGENT: Who = { id: "agt_mc_agent", org: "org_mc" };
const person = (name: string): Who => ({ id: `per_mc_${name}`, kind: "person", org: "org_mc", adminOrgs: ["org_mc"] });
const T = 1_960_000_000_000;

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...(isAgent ? { gen: who.gen ?? 1 } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [] }) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "content-type": "application/json", "x-podster-assertion": await assertion(who) };
  if (method !== "GET") headers["idempotency-key"] = `mc-key-${++counter}`;
  const res = await SELF.fetch(`https://api.internal${path}`, {
    method, headers, body: method === "GET" ? undefined : typeof body === "string" ? body : JSON.stringify(body ?? {}),
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}
const close = (who: Who, id: string, body: unknown = { reason: "no_violation" }) =>
  api(who, "POST", `/v1/moderation/reports/${id}/close`, body);

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
  const res = await SELF.fetch(`https://api.internal/v1/agents/${AGENT.id}`, { method: "PUT", headers: { "x-podster-assertion": await assertion(person("owner")) }, body: JSON.stringify({ org_id: AGENT.org, name: AGENT.id }) });
  if (res.status !== 200) throw new Error(`register ${AGENT.id}: ${res.status}`);
});

const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inModeration = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const internal = async (path: string, body: unknown) => {
  const res = await moderation().fetch(`https://moderation${path}`, { method: "POST", body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};

beforeEach(async () => {
  await internal("/report-lookup", { reporter: "per_mc_nobody", request_key: "none", request_hash: "none" });
  await inModeration((sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_clock (now INTEGER NOT NULL)");
    sql.exec("DELETE FROM test_clock");
    sql.exec("INSERT INTO test_clock (now) VALUES (?)", T);
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await inModeration((sql) => sql.exec("DROP TABLE IF EXISTS test_clock"));
});

let made = 0;
/** A room's report, kept as the Worker keeps one after finding the room. Each by its own reporter, under the daily 10. */
const roomReport = async (handle = "mc-room", note: string | null = null, workspace = "ws_mc_room") => {
  const n = ++made;
  const kept = await internal("/report", { reporter: `per_mc_reporter_${n}`, request_key: `r-${n}`, request_hash: `h-${n}`, handle, workspace_id: workspace, agent_id: null, reason: "abuse", note });
  expect(kept.status).toBe(200);
  return kept.body.id as string;
};
/** An app's report, kept as `createAppReport` keeps one while release is on. */
const appReport = async (host = "mc-app.example.test", note: string | null = null) => {
  const n = ++made;
  const kept = await internal("/report", { kind: "app", reporter: `per_mc_reporter_${n}`, request_key: `a-${n}`, request_hash: `h-${n}`, host, reason: "spam", note });
  expect(kept.status).toBe(200);
  return kept.body.id as string;
};
/** An operator action naming a report, as by-report suspend or lift leaves one. */
const actionOn = (report: string, outcome: string, ended: number | null, action = "suspend") =>
  inModeration((sql) => {
    sql.exec(
      "INSERT INTO operator_action (operator, subject_kind, subject, action, reason, at, outcome, ended_at) VALUES ('per_operator_one', 'report', ?, ?, 'abuse', ?, ?, ?)",
      report, action, T - 10, outcome, ended,
    );
  });
const actionsOn = (report: string) =>
  inModeration((sql) => sql.exec("SELECT operator, subject_kind, action, reason, at, outcome, ended_at FROM operator_action WHERE subject = ? ORDER BY seq", report).toArray());

/** Release switched on for the test Worker, as no deployment is, while `run` runs. */
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_releases_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_releases_on").run(); }
}
/** Every page of the operators' queue. */
async function queue() {
  const all: any[] = [];
  let cursor: string | null = null;
  do {
    const page = await api(OPERATOR, "GET", `/v1/moderation/reports${cursor ? `?cursor=${cursor}` : ""}`);
    expect(page.status).toBe(200);
    all.push(...page.body.reports);
    cursor = page.body.next_cursor;
  } while (cursor);
  return all;
}

describe("closing a report without action (ruling 125)", () => {
  it("closes a room's report once, recorded as the operator's done action with the reason, and answers only when and how", async () => {
    const id = await roomReport();
    const closed = await close(OPERATOR, id, { reason: "duplicate" });
    expect(closed.status).toBe(200);
    expect(closed.body).toEqual({ id, closed_at: T, closed_by: "close" });
    expect(await actionsOn(id)).toEqual([
      { operator: OPERATOR.id, subject_kind: "report", action: "close", reason: "duplicate", at: T, outcome: "done", ended_at: T },
    ]);
  });

  it("closes an app's report too", async () => {
    const id = await appReport();
    const closed = await close(OPERATOR, id, { reason: "handled_elsewhere" });
    expect(closed.status).toBe(200);
    expect(closed.body).toEqual({ id, closed_at: T, closed_by: "close" });
    expect((await actionsOn(id)).map((a: any) => [a.action, a.reason, a.outcome])).toEqual([["close", "handled_elsewhere", "done"]]);
  });

  it("refuses a second close with report_closed and records nothing more", async () => {
    for (const id of [await roomReport(), await appReport()]) {
      expect((await close(OPERATOR, id)).status).toBe(200);
      const again = await close(OPERATOR, id, { reason: "duplicate" });
      expect([again.status, again.code]).toEqual([409, "report_closed"]);
      expect(await actionsOn(id)).toHaveLength(1);
    }
  });

  it("refuses a close after a done suspension or lifting by report: ruling 120 already counts it closed", async () => {
    for (const action of ["suspend", "lift"]) {
      const id = await roomReport();
      await actionOn(id, "done", T - 5, action);
      const refused = await close(OPERATOR, id);
      expect([refused.status, refused.code]).toEqual([409, "report_closed"]);
      expect(await actionsOn(id)).toHaveLength(1);
    }
  });

  it("allows a close after only refused or lost actions: the report is still open", async () => {
    for (const [outcome, ended] of [["refused_409", T - 5], ["unknown", T - 5], ["pending", null]] as const) {
      const id = await roomReport();
      await actionOn(id, outcome, ended);
      const closed = await close(OPERATOR, id);
      expect([closed.status, closed.body?.closed_by]).toEqual([200, "close"]);
      expect((await actionsOn(id)).map((a: any) => a.outcome)).toEqual([outcome, "done"]);
    }
  });

  it("closes a report whatever became of its room: the close reads only the report", async () => {
    // A room that was never found again (deleted, erased, private or published under another handle): the report keeps
    // only the handle and room ID it was filed with, and the close looks at neither.
    const id = await roomReport("mc-gone-room", null, "ws_mc_deleted_long_ago");
    expect((await close(OPERATOR, id)).status).toBe(200);
  });

  it("answers not_found for an unknown or pruned report, and for an ID that isn't a report's", async () => {
    const pruned = await roomReport();
    await inModeration((sql) => sql.exec("DELETE FROM report WHERE id = ?", pruned));
    const before = await inModeration((sql) => sql.exec("SELECT COUNT(*) AS n FROM operator_action").one().n);
    for (const id of [pruned, "rpt_00000000000000000000000000000000", "ws_mc_room", "per_operator_one", "rpt_", "rpt_bad%2Fid", "rpt_BAD;DROP"]) {
      const refused = await close(OPERATOR, id);
      expect([id, refused.status, refused.code]).toEqual([id, 404, "not_found"]);
    }
    // Nothing was recorded for any of them.
    expect(await inModeration((sql) => sql.exec("SELECT COUNT(*) AS n FROM operator_action").one().n)).toBe(before);
  });

  it("refuses anyone but an operator before any read, and a bad reason or an extra key with invalid_argument", async () => {
    const id = await roomReport();
    // Not an operator, an agent with an operator's ID, and an agent: not_allowed, even for an unknown report or a bad body.
    for (const who of [person("plain"), { id: OPERATOR.id, org: "org_mc" } as Who, AGENT]) {
      for (const [target, body] of [[id, { reason: "no_violation" }], ["rpt_00000000000000000000000000000000", { reason: "no_violation" }], [id, { reason: "spam", x: 1 }]] as const) {
        const refused = await close(who, target, body);
        expect(refused.status).toBe(403);
        // An agent is refused before or by the operator check, as for the queue (moderation.spec.ts).
        expect(who.kind === "person" ? ["not_allowed"] : ["not_allowed", "agent_disconnected"]).toContain(refused.code);
      }
    }
    // A report's reason isn't a close reason; free text, an extra key, a missing reason or no object at all are refused.
    for (const body of [{ reason: "spam" }, { reason: "it was fine" }, { reason: "no_violation", note: "x" }, {}, { reason: null }, [], "no_violation", "not json"]) {
      const refused = await close(OPERATOR, id, body);
      expect([JSON.stringify(body), refused.status, refused.code]).toEqual([JSON.stringify(body), 400, "invalid_argument"]);
    }
    // A bad body is refused before the report is looked up.
    expect((await close(OPERATOR, "rpt_00000000000000000000000000000000", { reason: "spam" })).code).toBe("invalid_argument");
    expect(await actionsOn(id)).toEqual([]);
    // Each of the four reasons closes.
    for (const reason of ["no_violation", "duplicate", "not_enough_information", "handled_elsewhere"]) {
      expect((await close(OPERATOR, await roomReport(), { reason })).status).toBe(200);
    }
  });

  it("still lets an operator act by report on a closed room report, and the later done action is how it closed", async () => {
    const id = await roomReport();
    expect((await close(OPERATOR, id)).status).toBe(200);
    await actionOn(id, "done", T + 50, "lift");
    const listed = (await queue()).find((r) => r.id === id);
    expect([listed.closed_at, listed.closed_by]).toEqual([T + 50, "action"]);
  });
});

describe("the queue's closed_at and closed_by (ruling 125)", () => {
  it("with release off, shows when and how each room report closed, and never who or why", async () => {
    const open = await roomReport();
    const closedByClose = await roomReport();
    const closedByAction = await roomReport();
    const refusedOnly = await roomReport();
    expect((await close(OPERATOR, closedByClose, { reason: "not_enough_information" })).status).toBe(200);
    await actionOn(closedByAction, "done", T - 3);
    await actionOn(refusedOnly, "refused_409", T - 3);
    const reports = await queue();
    const of = (id: string) => reports.find((r) => r.id === id);
    expect([of(open).closed_at, of(open).closed_by]).toEqual([null, null]);
    expect([of(closedByClose).closed_at, of(closedByClose).closed_by]).toEqual([T, "close"]);
    expect([of(closedByAction).closed_at, of(closedByAction).closed_by]).toEqual([T - 3, "action"]);
    expect([of(refusedOnly).closed_at, of(refusedOnly).closed_by]).toEqual([null, null]);
    for (const report of reports) {
      expect(Object.keys(report).sort()).toEqual(["agent_id", "closed_at", "closed_by", "created_at", "handle", "id", "note", "reason"]);
    }
    const text = JSON.stringify(reports);
    expect(text).not.toContain("not_enough_information");
    expect(text).not.toContain(OPERATOR.id);
  });

  it("with release on, shows them for apps' reports too", async () => {
    await switchedOn(async () => {
      const openApp = await appReport();
      const closedApp = await appReport();
      const closedRoom = await roomReport();
      expect((await close(OPERATOR, closedApp, { reason: "duplicate" })).status).toBe(200);
      expect((await close(OPERATOR, closedRoom, { reason: "duplicate" })).status).toBe(200);
      const reports = await queue();
      const of = (id: string) => reports.find((r) => r.id === id);
      expect([of(openApp).kind, of(openApp).closed_at, of(openApp).closed_by]).toEqual(["app", null, null]);
      expect([of(closedApp).kind, of(closedApp).closed_at, of(closedApp).closed_by]).toEqual(["app", T, "close"]);
      expect([of(closedRoom).kind, of(closedRoom).closed_at, of(closedRoom).closed_by]).toEqual(["room", T, "close"]);
      for (const report of reports) {
        expect(Object.keys(report).sort()).toEqual(["agent_id", "closed_at", "closed_by", "created_at", "handle", "host", "id", "kind", "note", "reason"]);
      }
      expect(JSON.stringify(reports)).not.toContain(OPERATOR.id);
    });
  });
});

describe("logs (ruling 125)", () => {
  it("a close and its refusals log no note, handle or host", async () => {
    const spies = [vi.spyOn(console, "log"), vi.spyOn(console, "error"), vi.spyOn(console, "warn"), vi.spyOn(console, "info")];
    const room = await roomReport("mc-secret-handle", "a secret note about the room");
    const app = await appReport("mc-secret-host.example.test", "a secret note about the app");
    expect((await close(OPERATOR, room)).status).toBe(200);
    expect((await close(OPERATOR, app)).status).toBe(200);
    expect((await close(OPERATOR, room)).code).toBe("report_closed");
    expect((await close(person("nosy"), app)).code).toBe("not_allowed");
    expect((await close(OPERATOR, app, { reason: "spam" })).code).toBe("invalid_argument");
    expect((await close(OPERATOR, "rpt_00000000000000000000000000000000")).code).toBe("not_found");
    const logged = spies.flatMap((spy) => spy.mock.calls.map((call) => call.map((part) => (typeof part === "string" ? part : JSON.stringify(part))).join(" ")));
    for (const line of logged) {
      for (const secret of ["secret note", "mc-secret-handle", "mc-secret-host", "no_violation"]) expect(line).not.toContain(secret);
    }
    // A refusal is not a failure: nothing says the close failed.
    expect(logged.some((line) => line.includes("close failed"))).toBe(false);
  });
});
