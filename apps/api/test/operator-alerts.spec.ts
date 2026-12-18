import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Emailing operators when a finding appears (docs/spec/OPERATOR-ALERTS.md, architect ruling 123), the API's half. The
// Moderation object decides in core and keeps an outbox in the same transaction as the finding; the gateway's cron claims
// rows under its `operator_alerts` service assertion, sends, and acks. Off unless OPERATOR_ALERTS is exactly "true", which
// no environment sets: here a test switches it on with the object's `test_operator_alerts_on` table, moves its clock with
// `test_clock`, and changes who the operators are with `test_operators`. Nothing here sends email.

const BINDINGS = env as any;
let key: any;
const OPERATOR_ONE = "per_operator_one";
const OPERATOR_TWO = "per_operator_two";
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HOST = "shop.alerts-test.example.com";

const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inRecord = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (query: string, ...values: unknown[]) => inRecord((sql) => sql.exec(query, ...values).toArray() as any[]);
const outbox = () => all("SELECT seq, code, subject, detail, kind, tier, count, flaps, claimed_until FROM operator_alert_outbox ORDER BY seq");

const TEST_TABLES = ["test_operator_alerts_on", "test_clock", "test_operators", "test_alert_outbox_down"];

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
});

/** Each test starts with an empty record and no alert state, switched off, on the real clock. */
async function reset() {
  // A request makes the object's schema.
  await finding("stop_key_differs", "_reset");
  await inRecord((sql) => {
    for (const table of TEST_TABLES) sql.exec(`DROP TABLE IF EXISTS ${table}`);
    for (const table of ["takedown_finding", "operator_alert", "operator_alert_outbox", "operator_alert_delivered", "operator_alert_meta"]) sql.exec(`DELETE FROM ${table}`);
  });
}
beforeEach(reset);
afterEach(async () => {
  await inRecord((sql) => {
    for (const table of TEST_TABLES) sql.exec(`DROP TABLE IF EXISTS ${table}`);
  });
});

const switchOn = () => inRecord((sql) => sql.exec("CREATE TABLE IF NOT EXISTS test_operator_alerts_on (x INTEGER)"));
async function clockAt(now: number) {
  await inRecord((sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_clock (now INTEGER NOT NULL)");
    sql.exec("DELETE FROM test_clock");
    sql.exec("INSERT INTO test_clock (now) VALUES (?)", now);
  });
}
async function operators(value: string) {
  await inRecord((sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_operators (value TEXT)");
    sql.exec("DELETE FROM test_operators");
    sql.exec("INSERT INTO test_operators (value) VALUES (?)", value);
  });
}

/** A finding as another object sends one: through the record's one write, `reconcile::record`. */
async function finding(code: string, subject: string, detail?: string) {
  const res = await moderation().fetch("https://moderation/takedown-finding", { method: "POST", body: JSON.stringify({ code, subject, ...(detail ? { detail } : {}) }) });
  return { status: res.status, text: await res.text() };
}

const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
async function serviceAssertion(route: string, body: string, claims: object = {}) {
  const at = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "operator_alerts", route, body_sha256: await sha256(body), ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api")
    .setIssuedAt(at).setExpirationTime(at + 60).setJti(crypto.randomUUID()).sign(key);
}
/** What the gateway's cron sends: one of the two routes, with an assertion bound to it and to the exact body. */
async function call(route: "claim" | "ack", body: object, token?: string) {
  const text = JSON.stringify(body);
  const res = await SELF.fetch(`https://api.internal/v1/operator-alerts/${route}`, { method: "POST", headers: { "content-type": "application/json", "x-podster-assertion": token ?? (await serviceAssertion(route, text)) }, body: text });
  const answer = await res.text();
  return { status: res.status, body: answer ? JSON.parse(answer) : null, text: answer };
}
const claim = (digest = false) => call("claim", { digest });
type Share = { person_id: string; seqs: number[] };
/** What the gateway acks after a run: by default, each operator in `done` was emailed. */
const ack = (done: Share[], failure: string | null = null, { failed = [] as Share[], sent = done.length } = {}) => call("ack", { done, failed, sent, failure });

describe("operator alerts, switched off", () => {
  it("is set nowhere in the API's configuration", () => {
    const wrangler: string = BINDINGS.TEST_WRANGLER;
    expect(wrangler).not.toMatch(/"OPERATOR_ALERTS"\s*:/);
    expect(BINDINGS.OPERATOR_ALERTS).toBeUndefined();
  });

  it("queues nothing, answers the routes as a path nobody defined, and leaves findings as they were", async () => {
    expect((await finding("stop_key_differs", "_stop")).status).toBe(200);
    expect((await finding("app_label_taken", "my-label", "ws_0123")).status).toBe(200);
    const claimed = await claim(true);
    expect([claimed.status, claimed.body?.error?.code]).toEqual([404, "not_found"]);
    expect((await ack([], "unavailable")).status).toBe(404);
    expect(await outbox()).toEqual([]);
    expect(await all("SELECT * FROM operator_alert")).toEqual([]);
    expect(await all("SELECT * FROM operator_alert_meta")).toEqual([]);
    expect((await all("SELECT code FROM takedown_finding ORDER BY code")).map((r) => r.code)).toEqual(["app_label_taken", "stop_key_differs"]);
  });
});

describe("operator alerts, switched on", () => {
  it("takes only its own service assertion, bound to the route and the body", async () => {
    await switchOn();
    const body = JSON.stringify({ digest: false });
    const wrongRoute = await call("claim", { digest: false }, await serviceAssertion("ack", body));
    expect([wrongRoute.status, wrongRoute.body.error.code]).toEqual([401, "invalid_assertion"]);
    const otherBody = await call("claim", { digest: false }, await serviceAssertion("claim", JSON.stringify({ digest: true })));
    expect(otherBody.status).toBe(401);
    const at = Math.floor(Date.now() / 1000);
    const person = await new SignJWT({ kind: "person", org: "org_x", orgs: ["org_x"], admin_orgs: [], org_since: { org_x: 1 } })
      .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(OPERATOR_ONE).setAudience("podster-api")
      .setIssuedAt(at).setExpirationTime(at + 60).setJti(crypto.randomUUID()).sign(key);
    expect((await call("claim", { digest: false }, person)).status).toBe(401);
    // A field the body doesn't name is refused.
    expect((await call("claim", { digest: false, to: "someone" })).status).toBe(400);
    expect((await call("ack", { done: [], failed: [], sent: 0, failure: null, extra: 1 })).status).toBe(400);
    expect((await call("ack", { done: [{ person_id: OPERATOR_ONE, seqs: [], note: "x" }], failed: [], sent: 0, failure: null })).status).toBe(400);
    expect((await call("ack", { done: [], failed: [{ person_id: OPERATOR_ONE, seqs: [], note: "x" }], sent: 0, failure: null })).status).toBe(400);
    expect((await call("ack", { done: [], failed: [], sent: 0, failure: "some_reason" })).status).toBe(400);
    expect((await call("ack", { done: [], failed: [], failure: null })).status).toBe(400);
    expect((await call("ack", { done: [], failed: [], sent: -1, failure: null })).status).toBe(400);
  });

  it("records what is open at switch-on silently and sends one summary with counts by code", async () => {
    // Open before the switch: three findings of two tiered codes, one of a pulled-only code.
    await finding("stop_key_differs", "_stop");
    await finding("app_label_taken", "label-one", "ws_aaa");
    await finding("app_label_taken", "label-two", "ws_bbb");
    await finding("script_delete_queued", "app-script", "queued");
    await switchOn();
    const claimed = await claim(true);
    expect(claimed.status, claimed.text).toBe(200);
    expect(claimed.body.operators).toEqual([OPERATOR_ONE, OPERATOR_TWO]);
    const shown = claimed.body.alerts.map((a: any) => [a.kind, a.code, a.subject, a.count]);
    expect(shown).toEqual([["summary", "app_label_taken", null, 2], ["summary", "stop_key_differs", null, 1]]);
    // Each open key is known from now; nothing was queued for any alone.
    expect((await all("SELECT code FROM operator_alert ORDER BY code, subject")).map((r) => r.code)).toEqual(["app_label_taken", "app_label_taken", "stop_key_differs"]);
    expect((await outbox()).filter((r) => r.kind !== "summary")).toEqual([]);
  });

  it("queues a new finding in the same transaction as the record's write, and only for a tiered code", async () => {
    await switchOn();
    await claim(); // Seeds the empty record.
    expect((await finding("stop_key_differs", "_stop")).status).toBe(200);
    expect((await finding("host_refused", HOST, "hostname_not_claimed")).status).toBe(200);
    expect((await finding("script_delete_queued", "app-script", "queued")).status).toBe(200);
    // Seen again: nothing more.
    expect((await finding("stop_key_differs", "_stop")).status).toBe(200);
    const rows = await outbox();
    expect(rows.map((r) => [r.kind, r.code, r.tier])).toEqual([["appeared", "stop_key_differs", "a"], ["appeared", "host_refused", "b"]]);
    // The five-minute run takes tier A only; the hourly run's digest takes tier B too.
    const fiveMinute = await claim(false);
    expect(fiveMinute.body.alerts.map((a: any) => a.code)).toEqual(["stop_key_differs"]);
    const hourly = await claim(true);
    expect(hourly.body.alerts.map((a: any) => a.code)).toEqual(["host_refused"]);
  });

  it("rolls the finding back when its alert can't be queued", async () => {
    await switchOn();
    await claim();
    await inRecord((sql) => sql.exec("CREATE TABLE test_alert_outbox_down (x INTEGER)"));
    const refused = await finding("stop_key_differs", "_stop");
    expect(refused.status).toBe(500);
    expect(await all("SELECT * FROM takedown_finding WHERE code = 'stop_key_differs'")).toEqual([]);
    expect(await all("SELECT * FROM operator_alert WHERE code = 'stop_key_differs'")).toEqual([]);
    await inRecord((sql) => sql.exec("DROP TABLE test_alert_outbox_down"));
    expect((await finding("stop_key_differs", "_stop")).status).toBe(200);
    expect((await outbox()).map((r) => r.code)).toEqual(["stop_key_differs"]);
  });

  it("shows codes and IDs only: a name-like subject as a reference, and no detail that isn't a code", async () => {
    await switchOn();
    await claim();
    await finding("app_label_taken", "secret-label", "ws_0123456789abcdef0123456789abcdef");
    await finding("host_refused", HOST, "hostname_not_claimed");
    await finding("stripe_dispute_unrouted", "dp_1AlertsTest", "charge.dispute.created");
    await finding("repo_unpublish_held", "ws_fedcba9876543210fedcba9876543210");
    const claimed = await claim(true);
    const answer = JSON.stringify(claimed.body);
    expect(answer).not.toContain("secret-label");
    expect(answer).not.toContain(HOST);
    expect(answer).not.toContain("charge.dispute");
    const byCode = Object.fromEntries(claimed.body.alerts.map((a: any) => [a.code, a]));
    expect(byCode.app_label_taken.subject).toMatch(/^ref:[0-9a-f]{12}$/);
    expect(byCode.app_label_taken.detail).toBe("ws_0123456789abcdef0123456789abcdef");
    expect(byCode.host_refused.subject).toBe(`ref:${(await sha256(HOST)).slice(0, 12)}`);
    expect(byCode.host_refused.detail).toBe("hostname_not_claimed");
    expect(byCode.stripe_dispute_unrouted).toMatchObject({ subject: "dp_1AlertsTest", detail: null, tier: "a", kind: "appeared", seen: 1, flaps: 0 });
    expect(byCode.repo_unpublish_held.subject).toBe("ws_fedcba9876543210fedcba9876543210");
    for (const alert of claimed.body.alerts) expect(Object.keys(alert).sort()).toEqual(["code", "count", "detail", "first_seen_at", "flaps", "kind", "last_seen_at", "seen", "seq", "subject", "tier", "to"]);
  });

  it("leases what it claims, and drops a row once every current operator has it", async () => {
    const now = Date.now();
    await switchOn();
    await clockAt(now);
    await claim();
    await finding("stop_key_differs", "_stop");
    const first = await claim();
    expect(first.body.alerts).toHaveLength(1);
    const [{ seq, to }] = first.body.alerts;
    expect(to).toEqual([OPERATOR_ONE, OPERATOR_TWO]);
    // Leased: another run inside 10 minutes gets nothing.
    expect((await claim()).body.alerts).toEqual([]);
    // One operator got it, the other was over a limit.
    expect((await ack([{ person_id: OPERATOR_ONE, seqs: [seq] }])).body).toEqual({ settled: 0, gave_up: 0 });
    // Someone who isn't an operator counts for nothing.
    await ack([{ person_id: "per_not_an_operator", seqs: [seq] }]);
    await clockAt(now + 10 * MINUTE + 1);
    const again = await claim();
    expect(again.body.alerts.map((a: any) => [a.seq, a.to])).toEqual([[seq, [OPERATOR_TWO]]]);
    expect((await ack([{ person_id: OPERATOR_TWO, seqs: [seq] }])).body).toEqual({ settled: 1, gave_up: 0 });
    expect(await outbox()).toEqual([]);
  });

  it("reads who receives from OPERATORS at claim time", async () => {
    await switchOn();
    await claim();
    await finding("stop_key_differs", "_stop");
    await operators("per_someone_new");
    const claimed = await claim();
    expect(claimed.body.operators).toEqual(["per_someone_new"]);
    expect(claimed.body.alerts[0].to).toEqual(["per_someone_new"]);
    await ack([{ person_id: "per_someone_new", seqs: [claimed.body.alerts[0].seq] }]);
    expect(await outbox()).toEqual([]);
  });

  it("with no operator, leases nothing, emails nobody else, and tells operators' record", async () => {
    await switchOn();
    await claim();
    await finding("stop_key_differs", "_stop");
    await operators("");
    const claimed = await claim();
    expect(claimed.body).toEqual({ operators: [], alerts: [] });
    expect(await all("SELECT code, subject, detail FROM takedown_finding WHERE code = 'operator_alerts_failing'")).toEqual([{ code: "operator_alerts_failing", subject: "EMAIL", detail: "no_recipients" }]);
    expect((await outbox()).map((r) => [r.code, r.claimed_until])).toEqual([["stop_key_differs", null]]);
    // The failing finding is pulled only: no alert of its own.
    expect((await outbox()).some((r) => r.code === "operator_alerts_failing")).toBe(false);
  });

  it("tells operators' record from the twelfth failed run in a row, and a clean run takes it away", async () => {
    await switchOn();
    await claim();
    await finding("stop_key_differs", "_stop");
    const failing = () => all("SELECT detail FROM takedown_finding WHERE code = 'operator_alerts_failing'");
    for (let run = 1; run <= 11; run++) await ack([], "unavailable");
    expect(await failing()).toEqual([]);
    await ack([], "unavailable");
    expect(await failing()).toEqual([{ detail: "unavailable" }]);
    // The rows still wait.
    expect((await outbox()).map((r) => r.code)).toEqual(["stop_key_differs"]);
    // No verified address, or no sender: told at once.
    await ack([], "no_sender");
    expect(await failing()).toEqual([{ detail: "no_sender" }]);
    const claimed = await claim();
    await ack([{ person_id: OPERATOR_ONE, seqs: [claimed.body.alerts[0].seq] }, { person_id: OPERATOR_TWO, seqs: [claimed.body.alerts[0].seq] }]);
    expect(await failing()).toEqual([]);
    expect((await all("SELECT failed_runs FROM operator_alert_meta"))[0].failed_runs).toBe(0);
  });

  it("reminds once a day while a tier A finding is seen, and clears it an hour after its row goes", async () => {
    const now = Date.now();
    await switchOn();
    await clockAt(now);
    await claim();
    await finding("stop_key_differs", "_stop");
    const sent = async (seqs: number[]) => ack([OPERATOR_ONE, OPERATOR_TWO].map((person_id) => ({ person_id, seqs })));
    await sent((await claim()).body.alerts.map((a: any) => a.seq));
    // Seen again 20 hours on, swept a day on: one reminder, carrying the flap count.
    await inRecord((sql) => sql.exec("UPDATE takedown_finding SET last_seen_at = ? WHERE code = 'stop_key_differs'", now + 20 * HOUR));
    await clockAt(now + DAY + MINUTE);
    const reminded = await claim();
    expect(reminded.body.alerts.map((a: any) => [a.kind, a.code, a.subject])).toEqual([["reminder", "stop_key_differs", "_stop"]]);
    await sent(reminded.body.alerts.map((a: any) => a.seq));
    // Not again the same day.
    await clockAt(now + DAY + 2 * HOUR);
    expect((await claim()).body.alerts).toEqual([]);
    // Its row goes, whichever path took it: the first sweep notes it, a sweep an hour on clears it.
    await inRecord((sql) => sql.exec("DELETE FROM takedown_finding WHERE code = 'stop_key_differs'"));
    await clockAt(now + DAY + 3 * HOUR);
    expect((await claim()).body.alerts).toEqual([]);
    await clockAt(now + DAY + 4 * HOUR);
    const cleared = await claim();
    expect(cleared.body.alerts.map((a: any) => [a.kind, a.code, a.detail])).toEqual([["cleared", "stop_key_differs", null]]);
  });

  it("counts a finding that comes back within a day as a flap and sends nothing at once", async () => {
    const now = Date.now();
    await switchOn();
    await clockAt(now);
    await claim();
    await finding("stop_key_differs", "_stop");
    const sent = async (seqs: number[]) => ack([OPERATOR_ONE, OPERATOR_TWO].map((person_id) => ({ person_id, seqs })));
    await sent((await claim()).body.alerts.map((a: any) => a.seq));
    await inRecord((sql) => sql.exec("DELETE FROM takedown_finding WHERE code = 'stop_key_differs'"));
    await clockAt(now + HOUR);
    await claim();
    await clockAt(now + 2 * HOUR);
    await sent((await claim()).body.alerts.map((a: any) => a.seq)); // Cleared.
    // Back: the sweep sees it again within a day of its Appeared.
    await finding("stop_key_differs", "_stop");
    await clockAt(now + 3 * HOUR);
    expect((await claim()).body.alerts).toEqual([]);
    expect((await all("SELECT flaps, closed_at FROM operator_alert WHERE code = 'stop_key_differs'"))[0]).toEqual({ flaps: 1, closed_at: null });
  });

  it("caps the outbox at 500 rows and drops a row undelivered for 7 days, counting both", async () => {
    const now = Date.now();
    await switchOn();
    await clockAt(now);
    await claim();
    await inRecord((sql) => {
      for (let n = 0; n < 500; n++) sql.exec("INSERT INTO operator_alert_outbox (code, subject, kind, tier, queued_at) VALUES ('app_label_taken', ?, 'appeared', 'b', ?)", `label-${n}`, now);
    });
    await finding("stop_key_differs", "_stop");
    await finding("stripe_dispute_unrouted", "dp_1Overflow");
    let rows = await outbox();
    expect(rows).toHaveLength(501);
    expect(rows.filter((r) => r.kind === "overflow").map((r) => [r.code, r.count])).toEqual([["alerts_overflow", 2]]);
    // Seven days on, the 500 rows go, counted on the overflow row no run holds.
    await inRecord((sql) => sql.exec("UPDATE operator_alert_outbox SET queued_at = ? WHERE kind != 'overflow'", now - 7 * DAY - 1));
    const claimed = await claim();
    rows = await outbox();
    expect(rows.filter((r) => r.kind !== "overflow")).toEqual([]);
    const overflowed = claimed.body.alerts.filter((a: any) => a.kind === "overflow");
    expect(overflowed.map((a: any) => [a.code, a.subject])).toEqual([["alerts_overflow", null]]);
    expect(rows.filter((r) => r.kind === "overflow").reduce((sum, r) => sum + r.count, 0)).toBe(502);
  });

  it("gives up an operator's share after six failed sends, and newer alerts still reach the others", async () => {
    const now = Date.now();
    await switchOn();
    await clockAt(now);
    await claim();
    await finding("stop_key_differs", "_stop");
    const failing = () => all("SELECT detail FROM takedown_finding WHERE code = 'operator_alerts_failing'");
    let at = now;
    // X (operator one) keeps failing; Y (operator two) gets each alert.
    const [{ seq: stuck }] = (await claim()).body.alerts;
    await ack([{ person_id: OPERATOR_TWO, seqs: [stuck] }], "unavailable", { failed: [{ person_id: OPERATOR_ONE, seqs: [stuck] }], sent: 1 });
    for (let send = 2; send <= 5; send++) {
      at += 11 * MINUTE;
      await clockAt(at);
      const claimed = await claim();
      expect(claimed.body.alerts.map((a: any) => [a.seq, a.to])).toEqual([[stuck, [OPERATOR_ONE]]]);
      await ack([], "unavailable", { failed: [{ person_id: OPERATOR_ONE, seqs: [stuck] }], sent: 0 });
    }
    expect(await failing()).toEqual([]);
    // A new alert, while X's backlog waits: Y still gets it.
    await finding("stripe_dispute_unrouted", "dp_1Starved");
    at += 11 * MINUTE;
    await clockAt(at);
    const claimed = await claim();
    const fresh = claimed.body.alerts.find((a: any) => a.code === "stripe_dispute_unrouted");
    expect(fresh.to).toEqual([OPERATOR_ONE, OPERATOR_TWO]);
    await ack([{ person_id: OPERATOR_TWO, seqs: [fresh.seq] }], "unavailable", { failed: [{ person_id: OPERATOR_ONE, seqs: [stuck, fresh.seq] }], sent: 1 });
    // The sixth failed send to X: X's share of the stuck row is given up, and the row goes.
    expect((await outbox()).map((r) => r.seq)).toEqual([fresh.seq]);
    expect(await failing()).toEqual([{ detail: "operator_gave_up" }]);
  });

  it("claims rows tried fewer times first, so a stuck backlog doesn't hold newer alerts back", async () => {
    const now = Date.now();
    await switchOn();
    await clockAt(now);
    await claim();
    await inRecord((sql) => {
      for (let n = 0; n < 60; n++) sql.exec("INSERT INTO operator_alert_outbox (code, subject, kind, tier, queued_at, tries) VALUES ('app_label_taken', ?, 'appeared', 'a', ?, 5)", `label-${n}`, now);
    });
    await finding("stop_key_differs", "_stop");
    const claimed = await claim();
    expect(claimed.body.alerts).toHaveLength(50);
    expect(claimed.body.alerts[0].code).toBe("stop_key_differs");
  });

  it("resets the failing state only when a run emailed someone", async () => {
    await switchOn();
    await claim();
    await finding("stop_key_differs", "_stop");
    const failing = () => all("SELECT detail FROM takedown_finding WHERE code = 'operator_alerts_failing'");
    await ack([], "no_sender");
    expect(await failing()).toEqual([{ detail: "no_sender" }]);
    const [{ seq }] = (await claim()).body.alerts;
    // Done-marks for an operator with no verified address aren't a send.
    await ack([{ person_id: OPERATOR_ONE, seqs: [seq] }], null, { sent: 0 });
    expect(await failing()).toEqual([{ detail: "no_sender" }]);
    expect((await all("SELECT failed_runs FROM operator_alert_meta"))[0].failed_runs).toBe(1);
    await ack([{ person_id: OPERATOR_TWO, seqs: [seq] }], null, { sent: 1 });
    expect(await failing()).toEqual([]);
    expect((await all("SELECT failed_runs FROM operator_alert_meta"))[0].failed_runs).toBe(0);
  });

  it("counts a failed claim towards the failing finding", async () => {
    await switchOn();
    await claim();
    const failing = () => all("SELECT detail FROM takedown_finding WHERE code = 'operator_alerts_failing'");
    for (let run = 1; run <= 11; run++) expect((await ack([], "claim_failed", { sent: 0 })).status).toBe(200);
    expect(await failing()).toEqual([]);
    await ack([], "claim_failed", { sent: 0 });
    expect(await failing()).toEqual([{ detail: "claim_failed" }]);
  });

  it("counts an ack's outcome only against an operator's own live lease, once", async () => {
    await switchOn();
    await claim();
    await finding("stop_key_differs", "_stop");
    const sends = () => all("SELECT person, sends FROM operator_alert_failed ORDER BY person");
    const [{ seq }] = (await claim()).body.alerts;
    // The same seq six times, and the same operator twice, count once: no give-up.
    const six = [seq, seq, seq, seq, seq, seq];
    const repeated = await ack([], "unavailable", { failed: [{ person_id: OPERATOR_ONE, seqs: six }, { person_id: OPERATOR_ONE, seqs: six }], sent: 0 });
    expect(repeated.body).toEqual({ settled: 0, gave_up: 0 });
    expect(await sends()).toEqual([{ person: OPERATOR_ONE, sends: 1 }]);
    // The same ack again: its lease is spent, so nothing more counts.
    await ack([], "unavailable", { failed: [{ person_id: OPERATOR_ONE, seqs: [seq] }], sent: 0 });
    expect(await sends()).toEqual([{ person: OPERATOR_ONE, sends: 1 }]);
    // Operator two gets it; a failed entry for that row afterwards, or a replayed done, is ignored.
    await ack([{ person_id: OPERATOR_TWO, seqs: [seq] }]);
    await ack([], "unavailable", { failed: [{ person_id: OPERATOR_TWO, seqs: [seq] }], sent: 0 });
    expect(await sends()).toEqual([{ person: OPERATOR_ONE, sends: 1 }]);
    expect((await ack([{ person_id: OPERATOR_TWO, seqs: [seq] }])).body).toEqual({ settled: 0, gave_up: 0 });
    // A row never claimed for an operator can't be marked done by them.
    await finding("stripe_dispute_unrouted", "dp_1Unclaimed");
    const [unclaimed] = (await outbox()).filter((r) => r.code === "stripe_dispute_unrouted");
    await ack([{ person_id: OPERATOR_ONE, seqs: [unclaimed.seq] }, { person_id: OPERATOR_TWO, seqs: [unclaimed.seq] }]);
    expect((await outbox()).map((r) => r.seq)).toContain(unclaimed.seq);
    expect(await all("SELECT * FROM operator_alert_delivered WHERE seq = ?", unclaimed.seq)).toEqual([]);
  });

  it("never resets the failing state from a forged shape: a failed send, or more sent than operators settled", async () => {
    await switchOn();
    await claim();
    await finding("stop_key_differs", "_stop");
    const failing = () => all("SELECT detail FROM takedown_finding WHERE code = 'operator_alerts_failing'");
    await ack([], "no_sender");
    expect(await failing()).toEqual([{ detail: "no_sender" }]);
    const [{ seq }] = (await claim()).body.alerts;
    // No failure named, but a failed send listed: no reset, whatever `sent` says.
    await ack([{ person_id: OPERATOR_TWO, seqs: [seq] }], null, { failed: [{ person_id: OPERATOR_ONE, seqs: [seq] }], sent: 50 });
    expect(await failing()).toEqual([{ detail: "no_sender" }]);
    // `sent` with nothing settled: capped at none, so no reset.
    await finding("stripe_dispute_unrouted", "dp_1Forged");
    await ack([{ person_id: OPERATOR_ONE, seqs: [999999] }], null, { sent: 50 });
    expect(await failing()).toEqual([{ detail: "no_sender" }]);
    expect((await all("SELECT failed_runs FROM operator_alert_meta"))[0].failed_runs).toBe(1);
  });
});
