import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// The architect's ruling 120: the Moderation object keeps a closed report or operator action 400 days after it closed,
// and at most 10,000 rows in each table, removing the oldest closed rows first and never an open one. It prunes where
// the release-read budget prunes its old reservations, a bounded batch a pass. Every window is tried with the object's
// test clock, never by waiting; rows are written straight into the object's tables, as its routes would leave them.
// A pass runs at most once an hour (the ruling's addendum); every test but the throttle's own turns that off with the
// object's test-only `test_prune_unthrottled` table, so it can run many passes at one time.

const BINDINGS = env as any;
const DAY = 24 * 60 * 60 * 1000;
const KEEP = 400 * DAY;
const CAP = 10_000;
const BATCH = 100;
const T = 1_950_000_000_000;
const HOUR = 60 * 60 * 1000;

const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inModeration = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const internal = async (path: string, body: unknown) => {
  const res = await moderation().fetch(`https://moderation${path}`, { method: "POST", body: JSON.stringify(body) });
  return { status: res.status, body: (await res.json()) as any };
};

let releases = 0;
const rel = () => `rel_${(++releases).toString(16).padStart(32, "0")}`;
/** One pass: a release reserves a read at the object's clock, which prunes after it. Answers the reservation. */
const pass = async () => {
  const answer = await internal("/release-reads", { release_id: rel(), reads: 1, owner_key: "room:ws_mr_owner" });
  expect(answer.status).toBe(200);
  expect(answer.body.fits).toBe(true);
  return answer.body;
};
const setClock = (now: number) =>
  inModeration((sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_clock (now INTEGER NOT NULL)");
    sql.exec("DELETE FROM test_clock");
    sql.exec("INSERT INTO test_clock (now) VALUES (?)", now);
  });

let reportN = 0;
/** A room's report, made at `at`. Answers its ID. */
const report = (at: number) =>
  inModeration((sql) => {
    const id = `rpt_mr${(++reportN).toString(16).padStart(26, "0")}`;
    sql.exec(
      "INSERT INTO report (id, reporter, request_key, request_hash, handle, workspace_id, agent_id, reason, note, created_at) VALUES (?, 'per_mr_reporter', ?, 'h', 'mr-room', 'ws_mr_room', NULL, 'spam', NULL, ?)",
      id, `k-${id}`, at,
    );
    return id;
  });
/** An app's report, made at `at`. */
const appReport = (at: number) =>
  inModeration((sql) => {
    const id = `rpt_ma${(++reportN).toString(16).padStart(26, "0")}`;
    sql.exec(
      "INSERT INTO app_report (id, reporter, request_key, request_hash, host, reason, note, created_at) VALUES (?, 'per_mr_reporter', ?, 'h', 'app.example.test', 'spam', NULL, ?)",
      id, `k-${id}`, at,
    );
    return id;
  });
/** An operator's action on a subject, begun at `at` and ended at `ended` with `outcome`, or still pending. */
const action = (kind: string, subject: string, at: number, outcome: string, ended: number | null) =>
  inModeration((sql) => {
    sql.exec(
      "INSERT INTO operator_action (operator, subject_kind, subject, action, reason, at, outcome, ended_at) VALUES ('per_mr_operator', ?, ?, 'suspend', 'other', ?, ?, ?)",
      kind, subject, at, outcome, ended,
    );
    return sql.exec("SELECT last_insert_rowid() AS seq").one().seq as number;
  });
/** Many closed operator actions at once, on rooms unless `kind` and `subject` say otherwise, the `n`th ended at `from + n`. */
const manyActions = (count: number, from: number, kind = "room", subject = "mr-room") =>
  inModeration((sql) => {
    for (let n = 0; n < count; n++) {
      sql.exec(
        "INSERT INTO operator_action (operator, subject_kind, subject, action, reason, at, outcome, ended_at) VALUES ('per_mr_operator', ?, ?, 'suspend', 'other', ?, 'done', ?)",
        kind, subject, from + n, from + n,
      );
    }
  });
/** An operator's close of a report without action (ruling 125), at `at`, as the close route records it. */
const closeAction = (subject: string, at: number) =>
  inModeration((sql) => {
    sql.exec(
      "INSERT INTO operator_action (operator, subject_kind, subject, action, reason, at, outcome, ended_at) VALUES ('per_mr_operator', 'report', ?, 'close', 'no_violation', ?, 'done', ?)",
      subject, at, at,
    );
    return sql.exec("SELECT last_insert_rowid() AS seq").one().seq as number;
  });
const appReportIds = () => inModeration((sql) => sql.exec("SELECT id FROM app_report ORDER BY seq").toArray().map((r: any) => r.id as string));
const reportIds = () => inModeration((sql) => sql.exec("SELECT id FROM report ORDER BY seq").toArray().map((r: any) => r.id as string));
const actionSeqs = () => inModeration((sql) => sql.exec("SELECT seq FROM operator_action ORDER BY seq").toArray().map((r: any) => r.seq as number));
const count = (table: string) => inModeration((sql) => sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one().n as number);

beforeEach(async () => {
  // Any request makes the schema; then each test starts from empty tables.
  await internal("/report-lookup", { reporter: "per_mr_nobody", request_key: "none", request_hash: "none" });
  await inModeration((sql) => {
    for (const table of ["report", "app_report", "operator_action", "release_reads", "release_read_owner"]) sql.exec(`DELETE FROM ${table}`);
    sql.exec("CREATE TABLE IF NOT EXISTS test_prune_unthrottled (x INTEGER)");
  });
});
afterEach(async () => {
  await inModeration((sql) => {
    sql.exec("DROP TABLE IF EXISTS test_clock");
    sql.exec("DROP TABLE IF EXISTS test_prune_unthrottled");
  });
});

describe("Moderation retention (ruling 120)", () => {
  it("removes a closed report and its actions exactly 400 days after it closed, and nothing a millisecond earlier", async () => {
    const closedAt = T - 2 * KEEP;
    const id = await report(closedAt - DAY);
    const suspended = await action("report", id, closedAt - DAY, "done", closedAt - DAY);
    // The report closes at its latest done action.
    const lifted = await action("report", id, closedAt, "done", closedAt);
    const room = await action("room", "mr-room", closedAt + 10, "done", closedAt + 10);

    await setClock(closedAt + KEEP - 1);
    await pass();
    expect(await reportIds()).toEqual([id]);
    expect(await actionSeqs()).toEqual([suspended, lifted, room]);

    // At 400 days the report goes, then, in the same pass, the actions on it, now tied to nothing.
    await setClock(closedAt + KEEP);
    await pass();
    expect(await reportIds()).toEqual([]);
    expect(await actionSeqs()).toEqual([room]);

    await setClock(closedAt + 10 + KEEP);
    await pass();
    expect(await actionSeqs()).toEqual([]);
  });

  it("never removes an open report, an app's report, a pending action, or an action on a report still kept", async () => {
    const long = T - 5 * KEEP;
    // Open: never acted on, or only acted on without a done outcome.
    const untouched = await report(long);
    const refusedOnly = await report(long);
    const refused = await action("report", refusedOnly, long, "refused_409", long);
    const unknownOnly = await report(long);
    const unknown = await action("report", unknownOnly, long, "unknown", long);
    const pendingOnly = await report(long);
    const pending = await action("report", pendingOnly, long, "pending", null);
    const roomPending = await action("room", "mr-room", long, "pending", null);
    const app = await appReport(long);

    await setClock(T);
    await pass();
    expect(await reportIds()).toEqual([untouched, refusedOnly, unknownOnly, pendingOnly]);
    expect(await actionSeqs()).toEqual([refused, unknown, pending, roomPending]);
    expect(await inModeration((sql) => sql.exec("SELECT id FROM app_report").toArray().map((r: any) => r.id))).toEqual([app]);
  });

  it("past 10,000 rows removes the oldest closed rows first, even inside their 400 days, and keeps open ones past the cap", async () => {
    await setClock(T);
    // Three pending actions, oldest of all, then 10,005 closed ones, all inside their time.
    const pendings = [];
    for (let n = 0; n < 3; n++) pendings.push(await action("room", "mr-room", T - 3 * DAY, "pending", null));
    await manyActions(CAP + 5, T - 2 * DAY);
    expect(await count("operator_action")).toBe(CAP + 8);

    await pass();
    // Eight over: the eight oldest closed go, never the pending ones.
    expect(await count("operator_action")).toBe(CAP);
    const oldest = await inModeration((sql) => sql.exec("SELECT min(ended_at) AS t FROM operator_action WHERE ended_at IS NOT NULL").one().t);
    expect(oldest).toBe(T - 2 * DAY + 8);
    const left = await actionSeqs();
    for (const seq of pendings) expect(left).toContain(seq);

    // A table of open rows only stays over the cap.
    for (let n = 0; n < 3; n++) await report(T - DAY);
    await inModeration((sql) => {
      for (let n = 0; n < CAP; n++) {
        sql.exec(
          "INSERT INTO report (id, reporter, request_key, request_hash, handle, workspace_id, agent_id, reason, note, created_at) VALUES (?, 'per_mr_reporter', ?, 'h', 'mr-room', 'ws_mr_room', NULL, 'spam', NULL, ?)",
          `rpt_mb${n.toString(16).padStart(26, "0")}`, `kb-${n}`, T - DAY,
        );
      }
    });
    await pass();
    expect(await count("report")).toBe(CAP + 3);
  });

  it("removes at most 100 rows from a table in one pass, and the next passes take the rest", async () => {
    await setClock(T);
    await manyActions(250, T - 2 * KEEP);
    await pass();
    expect(await count("operator_action")).toBe(250 - BATCH);
    // The oldest went first.
    expect(await inModeration((sql) => sql.exec("SELECT min(ended_at) AS t FROM operator_action").one().t)).toBe(T - 2 * KEEP + BATCH);
    await pass();
    expect(await count("operator_action")).toBe(50);
    await pass();
    expect(await count("operator_action")).toBe(0);
  });

  it("is idempotent: a pass repeated at the same time removes nothing more, and the reservation answers as it did", async () => {
    await setClock(T);
    const old = await report(T - 2 * KEEP);
    await action("report", old, T - 2 * KEEP, "done", T - 2 * KEEP);
    const recent = await report(T - DAY);
    const recentDone = await action("report", recent, T - DAY, "done", T - DAY);
    const release = rel();
    const reserve = () => internal("/release-reads", { release_id: release, reads: 1, owner_key: "room:ws_mr_owner" });

    const first = await reserve();
    expect(first.body).toEqual({ fits: true, reads: 1, reserved_at: T });
    const afterFirst = { reports: await reportIds(), actions: await actionSeqs() };
    expect(afterFirst).toEqual({ reports: [recent], actions: [recentDone] });

    const again = await reserve();
    expect(again.body).toEqual(first.body);
    expect({ reports: await reportIds(), actions: await actionSeqs() }).toEqual(afterFirst);
  });

  it("measures the cap only over actions that may go: many on a report still kept never push recent actions out", async () => {
    await setClock(T);
    // A report closed yesterday, so kept, with more actions on it than the cap; none of them may go while it is kept.
    const kept = await report(T - 2 * DAY);
    await manyActions(CAP + 50, T - 2 * DAY, "report", kept);
    // Two room actions past their 400 days, and three recent ones.
    const old = [await action("room", "mr-room", T - 2 * KEEP, "done", T - 2 * KEEP), await action("room", "mr-room", T - 2 * KEEP + 1, "done", T - 2 * KEEP + 1)];
    const recent = [];
    for (let n = 0; n < 3; n++) recent.push(await action("room", "mr-room", T - DAY + n, "done", T - DAY + n));

    await pass();
    // Only the two old ones go: the table counts 5 that may go, far under the cap.
    const left = await actionSeqs();
    for (const seq of old) expect(left).not.toContain(seq);
    for (const seq of recent) expect(left).toContain(seq);
    expect(await count("operator_action")).toBe(CAP + 50 + 3);
    expect(await reportIds()).toEqual([kept]);
  });

  it("never removes an operator action on a person, by age or by the cap, nor counts it toward the cap", async () => {
    await setClock(T);
    // Payout records on people, older than everything, then exactly two room actions over the cap.
    const people = [];
    for (let n = 0; n < 3; n++) people.push(await action("person", "per_mr_payee", T - 5 * KEEP + n, "done", T - 5 * KEEP + n));
    await manyActions(CAP + 2, T - 2 * DAY);

    await pass();
    const left = await actionSeqs();
    for (const seq of people) expect(left).toContain(seq);
    // Two over the cap among the actions that may go: the two oldest room actions went, and no more.
    expect(await count("operator_action")).toBe(CAP + 3);
    expect(await inModeration((sql) => sql.exec("SELECT min(ended_at) AS t FROM operator_action WHERE subject_kind = 'room'").one().t)).toBe(T - 2 * DAY + 2);

    // Far later, the people's records still stand.
    await setClock(T + 10 * KEEP);
    await pass();
    await pass();
    for (const seq of people) expect(await actionSeqs()).toContain(seq);
  });

  it("skips a pass until an hour has passed since the last one", async () => {
    await inModeration((sql) => sql.exec("DROP TABLE IF EXISTS test_prune_unthrottled"));
    // A time no other test reaches, so this object's last pass is long before it.
    const at = T + 20 * KEEP;
    await setClock(at);
    await pass();

    const old = await action("room", "mr-room", at - 2 * KEEP, "done", at - 2 * KEEP);
    await setClock(at + HOUR - 1);
    // The reservation answers, and no pass runs.
    expect(await pass()).toEqual({ fits: true, reads: 1, reserved_at: at + HOUR - 1 });
    expect(await actionSeqs()).toEqual([old]);

    await setClock(at + HOUR);
    await pass();
    expect(await actionSeqs()).toEqual([]);
  });

  it("only prunes on the budget's own trigger: a refused reservation removes nothing", async () => {
    await setClock(T);
    const old = await report(T - 2 * KEEP);
    await action("report", old, T - 2 * KEEP, "done", T - 2 * KEEP);
    const refused = await internal("/release-reads", { release_id: "not-a-release", reads: 1, owner_key: "room:ws_mr_owner" });
    expect(refused.status).toBe(400);
    expect(await reportIds()).toEqual([old]);
    await pass();
    expect(await reportIds()).toEqual([]);
  });
});

describe("Moderation retention of closed reports (ruling 125)", () => {
  it("removes a closed app report exactly 400 days after its close, and its close in the same pass", async () => {
    const closedAt = T - 2 * KEEP;
    const id = await appReport(closedAt - DAY);
    const closed = await closeAction(id, closedAt);
    const open = await appReport(closedAt - DAY);

    await setClock(closedAt + KEEP - 1);
    await pass();
    expect(await appReportIds()).toEqual([id, open]);
    expect(await actionSeqs()).toEqual([closed]);

    await setClock(closedAt + KEEP);
    await pass();
    expect(await appReportIds()).toEqual([open]);
    // Its close went with it, now naming nothing kept, since it ended as long ago.
    expect(await actionSeqs()).toEqual([]);

    // The open one is never removed, however late.
    await setClock(closedAt + 10 * KEEP);
    await pass();
    expect(await appReportIds()).toEqual([open]);
  });

  it("removes a room report closed without action as one closed by an action", async () => {
    const closedAt = T - 2 * KEEP;
    const id = await report(closedAt - DAY);
    await closeAction(id, closedAt);
    await setClock(closedAt + KEEP - 1);
    await pass();
    expect(await reportIds()).toEqual([id]);
    await setClock(closedAt + KEEP);
    await pass();
    expect(await reportIds()).toEqual([]);
    expect(await actionSeqs()).toEqual([]);
  });

  it("past 10,000 app reports removes the oldest closed ones first, even inside their 400 days, never an open one", async () => {
    await setClock(T);
    const open = [await appReport(T - 5 * DAY), await appReport(T - 5 * DAY)];
    await inModeration((sql) => {
      for (let n = 0; n < CAP; n++) {
        const id = `rpt_mc${n.toString(16).padStart(26, "0")}`;
        sql.exec(
          "INSERT INTO app_report (id, reporter, request_key, request_hash, host, reason, note, created_at) VALUES (?, 'per_mr_reporter', ?, 'h', 'app.example.test', 'spam', NULL, ?)",
          id, `kc-${n}`, T - 3 * DAY,
        );
        // Closed yesterday, the nth a millisecond after the one before.
        sql.exec(
          "INSERT INTO operator_action (operator, subject_kind, subject, action, reason, at, outcome, ended_at) VALUES ('per_mr_operator', 'report', ?, 'close', 'duplicate', ?, 'done', ?)",
          id, T - DAY + n, T - DAY + n,
        );
      }
    });
    expect(await count("app_report")).toBe(CAP + 2);
    await pass();
    // Two over the cap: the two earliest closed go, and their closes stay until a pass finds them naming nothing kept.
    expect(await count("app_report")).toBe(CAP);
    const left = await appReportIds();
    for (const id of open) expect(left).toContain(id);
    expect(left).not.toContain(`rpt_mc${(0).toString(16).padStart(26, "0")}`);
    expect(left).not.toContain(`rpt_mc${(1).toString(16).padStart(26, "0")}`);
    expect(left).toContain(`rpt_mc${(2).toString(16).padStart(26, "0")}`);
  });

  it("keeps operator actions naming a kept app report, by age and by the cap, and lets them go once the report has gone", async () => {
    await setClock(T);
    // An open app report with more ended actions naming it than the cap, all long past 400 days, none of them done, so
    // the report stays open.
    const kept = await appReport(T - 2 * DAY);
    await inModeration((sql) => {
      for (let n = 0; n < CAP + 5; n++) {
        sql.exec(
          "INSERT INTO operator_action (operator, subject_kind, subject, action, reason, at, outcome, ended_at) VALUES ('per_mr_operator', 'report', ?, 'suspend', 'other', ?, 'refused_404', ?)",
          kept, T - 3 * KEEP + n, T - 3 * KEEP + n,
        );
      }
    });
    const room = await action("room", "mr-room", T - DAY, "done", T - DAY);
    await pass();
    // None may go while the report is kept, and none counts toward the cap: the recent room action stays too.
    expect(await appReportIds()).toEqual([kept]);
    expect(await count("operator_action")).toBe(CAP + 6);
    expect(await actionSeqs()).toContain(room);

    // Once its report has gone, they go, a batch a pass, oldest first.
    await inModeration((sql) => sql.exec("DELETE FROM app_report WHERE id = ?", kept));
    await pass();
    expect(await count("operator_action")).toBe(CAP + 6 - BATCH);
    expect(await actionSeqs()).toContain(room);
  });
});
