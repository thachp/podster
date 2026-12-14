import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmPass, alarmQuiet, manualAlarms } from "./alarm.ts";

// A Stripe dispute can be filed months after its room was erased (architect ruling 2026-12-13, part b; PR 1202 keeps a
// room only while a dispute is already open). Its nudge then reaches no room: the erasure took the room's
// `stripe_object_index` rows (PR 1201). Operators are told through their existing record, `takedown_finding`, read at
// `GET /v1/moderation/takedown-findings`: code `stripe_dispute_unrouted`, the dispute's ID as subject and the event's type
// as detail, one row for each dispute however often Stripe sends it. A dispute on a live room's charge still goes to the
// room and makes no finding. Only operators read the record. Stripe's stand-in (test/fake-stripe.ts) answers the dispute
// reads; no test reaches Stripe, and nothing here writes to it.
//
// What isn't `202` (the 2026-12-13 review of PR 1207): a dispute Podster couldn't read records nothing and answers 5xx, so
// Stripe sends it again; and a finding that isn't kept, because the record didn't write or this code's own 1,000 rows are
// full, answers 5xx too. A finding is never lost behind a `202`.

const BINDINGS = env as any;
let key: any;
type Who = { id: string; org: string; kind?: "person" | "agent" };
const ORG = "org_dur_room";
const OWNER: Who = { id: "per_DurOwner", org: ORG };
const OPERATOR: Who = { id: "per_operator_one", org: "org_podster" };
const AGENT: Who = { id: "agt_dur_member", org: ORG, kind: "agent" };
const NAME = "Dispute after erasure";
const DAY = 24 * 60 * 60 * 1000;
const CODE = "stripe_dispute_unrouted";

async function assertion(who: Who) {
  const at = Math.floor(Date.now() / 1000);
  const claims = who.kind === "agent"
    ? { kind: "agent", org: who.org, gen: 1 }
    : { kind: "person", org: who.org, orgs: [who.org], admin_orgs: [who.org], org_since: { [who.org]: 1 } };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(at).setExpirationTime(at + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${++counter}`;
async function api(who: Who, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  if (method !== "GET") headers["idempotency-key"] = `dur-key-${unique()}`;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
/** What the gateway sends for a verified Stripe delivery of `eventId`: the nudge, and an assertion for exactly that body. */
async function nudge(object: string, type: string, eventId = `evt_${unique()}`) {
  const body = JSON.stringify({ event_id: eventId, event_type: type, object_id: object, account_id: null });
  const at = Math.floor(Date.now() / 1000);
  const token = await new SignJWT({ kind: "provider_delivery", provider: "stripe", delivery: eventId, body_sha256: await sha256(body) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api")
    .setIssuedAt(at).setExpirationTime(at + 60).setJti(crypto.randomUUID()).sign(key);
  const res = await SELF.fetch("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "content-type": "application/json", "x-podster-assertion": token }, body });
  return { status: res.status, text: await res.text() };
}
const fault = (id: string, kind: string, times = 1) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, kind, times }) });
const script = (what: "charge" | "dispute", state: object) => fetch(`https://stripe-fake.example.com/${what}`, { method: "POST", body: JSON.stringify(state) });
const stripeCalls = async (id: string) => (await (await fetch(`https://stripe-fake.example.com/calls?id=${id}`)).json()) as { method: string; path: string }[];

/** The operators' record is answered while release is switched on, as on staging. */
async function switchedOn<T>(run: () => Promise<T>): Promise<T> {
  await BINDINGS.DB.prepare("CREATE TABLE test_releases_on (x INTEGER)").run();
  try { return await run(); } finally { await BINDINGS.DB.prepare("DROP TABLE test_releases_on").run(); }
}
type Finding = { code: string; subject: string; detail: string | null; seen: number };
const findingsAs = (who: Who) => switchedOn(() => api(who, "GET", "/v1/moderation/takedown-findings"));
const findingsOf = async (dispute: string) => {
  const read = await findingsAs(OPERATOR);
  expect(read.status, read.text).toBe(200);
  return (read.body.findings as Finding[]).filter((f) => f.subject === dispute);
};

/** The operators' record itself, in the Moderation object, read and written straight, past the operators' page of 200. */
const moderation = () => BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation"));
const inRecord = <T>(fn: (sql: any) => T) => runInDurableObject(moderation(), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const kept = (subject: string) => inRecord((sql) => sql.exec("SELECT code, seen FROM takedown_finding WHERE subject = ?", subject).toArray() as any[]);

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const all = (id: string, query: string, ...values: unknown[]) => inRoom(id, (sql) => sql.exec(query, ...values).toArray() as any[]);

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

async function room() {
  const made = await api(OWNER, "POST", "/v1/workspaces", { name: NAME });
  expect(made.status, made.text).toBe(200);
  const id: string = made.body.id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  return id;
}

/** Indexes a charge and its PaymentIntent for `task` in `room`, as a funded payment's reads do. */
const indexCharge = async (room: string, tag: string) => {
  const insert = "INSERT INTO stripe_object_index (object_id, kind, workspace_id, task_id, created_at) VALUES (?, ?, ?, ?, 1)";
  await BINDINGS.DB.batch([
    BINDINGS.DB.prepare(insert).bind(`ch_${tag}`, "charge", room, `tsk_${tag}`),
    BINDINGS.DB.prepare(insert).bind(`pi_${tag}`, "payment_intent", room, `tsk_${tag}`),
  ]);
};
const indexedFor = async (room: string) =>
  ((await BINDINGS.DB.prepare("SELECT count(*) AS n FROM stripe_object_index WHERE workspace_id = ?").bind(room).first()) as { n: number }).n;

/** Deletes the room as its owner, and erases it 7 days on, as room-erase-stripe-index.spec.ts does. */
async function erase(id: string) {
  const version = (await api(OWNER, "GET", `/v1/workspaces/${id}`)).body.policy_version;
  const deleted = await api(OWNER, "POST", `/v1/workspaces/${id}/delete`, { policy_version: version, confirm_name: NAME });
  expect(deleted.status, deleted.text).toBe(200);
  await alarmPass(stub(id));
  const deletedAt = (await all(id, "SELECT deleted_at FROM room_deletion"))[0].deleted_at as number;
  await inRoom(id, (sql) => {
    sql.exec("CREATE TABLE IF NOT EXISTS test_deletion_now (at INTEGER)");
    sql.exec("DELETE FROM test_deletion_now");
    sql.exec("INSERT INTO test_deletion_now (at) VALUES (?)", deletedAt + 7 * DAY + 1);
  });
  await alarmPass(stub(id));
  expect((await all(id, "SELECT erased_at FROM room_deletion"))[0].erased_at).not.toBeNull();
}

describe("a dispute whose room was erased", () => {
  it("is told to operators once, by IDs only, however often Stripe sends it, and nothing is sent to Stripe", async () => {
    const id = await room();
    const tag = `dur${unique()}`;
    await indexCharge(id, tag);
    await erase(id);
    expect(await indexedFor(id)).toBe(0);

    const dispute = `dp_${tag}`;
    await script("charge", { id: `ch_${tag}`, disputed: true });
    await script("dispute", { id: dispute, charge: `ch_${tag}`, payment_intent: `pi_${tag}`, status: "needs_response" });
    expect(await findingsOf(dispute)).toEqual([]);

    const created = `evt_${unique()}`;
    const first = await nudge(dispute, "charge.dispute.created", created);
    expect(first.status, first.text).toBe(202);
    const once = await findingsOf(dispute);
    expect(once).toHaveLength(1);
    expect(once[0]).toMatchObject({ code: CODE, subject: dispute, detail: "charge.dispute.created", seen: 1 });
    // IDs and the event's type only: no amount, name, email or room ID.
    expect(Object.keys(once[0]).sort()).toEqual(["code", "detail", "first_seen_at", "last_seen_at", "seen", "subject"]);
    expect(JSON.stringify(once[0])).not.toContain(id);

    // The same delivery again, and the dispute's later events: still the one row, counted.
    expect((await nudge(dispute, "charge.dispute.created", created)).status).toBe(202);
    await script("dispute", { id: dispute, status: "lost" });
    expect((await nudge(dispute, "charge.dispute.closed")).status).toBe(202);
    const after = await findingsOf(dispute);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ code: CODE, subject: dispute, detail: "charge.dispute.closed", seen: 3 });

    // Podster only read the dispute; no money call or any other write went to Stripe.
    const calls = await stripeCalls(dispute);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET" && c.path === `/v1/disputes/${dispute}`)).toBe(true);
    expect((await stripeCalls(`ch_${tag}`)).filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("is told the same way when no index row ever named its charge", async () => {
    const dispute = `dp_dur${unique()}`;
    await script("dispute", { id: dispute, charge: `ch_dur${unique()}`, status: "needs_response" });
    expect((await nudge(dispute, "charge.dispute.created")).status).toBe(202);
    expect(await findingsOf(dispute)).toMatchObject([{ code: CODE, subject: dispute, detail: "charge.dispute.created", seen: 1 }]);
  });
});

/** A live room with a funded payment on an indexed charge, and a dispute scripted on that charge. */
async function liveDispute() {
  const id = await room();
  const tag = `dur${unique()}`;
  await indexCharge(id, tag);
  const pay = `pay_${crypto.randomUUID().replaceAll("-", "")}`;
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Task', 'x', ?, ?, 'open', 1, 1, 1)", `tsk_${tag}`, OWNER.id, OWNER.id);
    sql.exec(
      `INSERT INTO task_payment (id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, checkout_session_id,
         payment_intent_id, charge_id, funded_at, created_at, updated_at) VALUES (?, ?, ?, 'per_DurPayee', 2500, 'usd', 0, 'funded', 3, ?, ?, ?, 5, 10, 20)`,
      pay, `tsk_${tag}`, OWNER.id, `cs_test_${tag}`, `pi_${tag}`, `ch_${tag}`);
  });
  const dispute = `dp_${tag}`;
  await script("charge", { id: `ch_${tag}`, disputed: true });
  await script("dispute", { id: dispute, charge: `ch_${tag}`, payment_intent: `pi_${tag}`, status: "needs_response" });
  const due = async () => (await all(id, "SELECT due_read_at FROM task_payment WHERE id = ?", pay))[0].due_read_at;
  expect(await due()).toBeNull();
  return { dispute, due };
}

describe("a dispute on a live room's charge", () => {
  it("still goes to the room, and makes no finding", async () => {
    const { dispute, due } = await liveDispute();
    expect((await nudge(dispute, "charge.dispute.created")).status).toBe(202);
    expect(await due()).not.toBeNull();
    expect(await findingsOf(dispute)).toEqual([]);
  });

  it("that Stripe won't let Podster read is answered 5xx with no finding, and goes to the room when Stripe sends it again", async () => {
    const { dispute, due } = await liveDispute();
    // One read refused: Podster makes one read of a dispute for each nudge.
    await fault(dispute, "status", 1);
    const event = `evt_${unique()}`;
    const failed = await nudge(dispute, "charge.dispute.created", event);
    expect(failed.status, failed.text).toBeGreaterThanOrEqual(500);
    expect(await kept(dispute)).toEqual([]);
    expect(await due()).toBeNull();

    const again = await nudge(dispute, "charge.dispute.created", event);
    expect(again.status, again.text).toBe(202);
    expect(await due()).not.toBeNull();
    expect(await kept(dispute)).toEqual([]);
  });
});

describe("a finding that isn't kept", () => {
  it("is answered 5xx while the record doesn't write, and kept once when Stripe sends it again", async () => {
    const dispute = `dp_dur${unique()}`;
    await script("dispute", { id: dispute, charge: `ch_dur${unique()}`, status: "needs_response" });
    await inRecord((sql) => sql.exec("CREATE TABLE test_finding_down (x INTEGER)"));
    const event = `evt_${unique()}`;
    try {
      const failed = await nudge(dispute, "charge.dispute.created", event);
      expect(failed.status, failed.text).toBeGreaterThanOrEqual(500);
      expect(await kept(dispute)).toEqual([]);
    } finally {
      await inRecord((sql) => sql.exec("DROP TABLE test_finding_down"));
    }
    expect((await nudge(dispute, "charge.dispute.created", event)).status).toBe(202);
    expect(await kept(dispute)).toEqual([{ code: CODE, seen: 1 }]);
  });

  it("is answered 5xx while this code's own 1,000 rows are full, which other kinds of finding don't fill", async () => {
    const dispute = `dp_dur${unique()}`;
    await script("dispute", { id: dispute, charge: `ch_dur${unique()}`, status: "needs_response" });
    // Other kinds of finding fill the shared rows: a dispute is still kept in its own.
    const other = `dp_dur${unique()}`;
    await script("dispute", { id: other, charge: `ch_dur${unique()}`, status: "needs_response" });
    await inRecord((sql) => {
      for (let n = 0; n < 1000; n++) sql.exec("INSERT INTO takedown_finding (code, subject, first_seen_at, last_seen_at) VALUES ('host_refused_test_fill', ?, 1, 1)", `fill-${n}.example`);
    });
    try {
      expect((await nudge(other, "charge.dispute.created")).status).toBe(202);
      expect(await kept(other)).toEqual([{ code: CODE, seen: 1 }]);
    } finally {
      await inRecord((sql) => sql.exec("DELETE FROM takedown_finding WHERE code = 'host_refused_test_fill'"));
    }

    // This code's own rows full: the finding isn't kept, and the nudge isn't answered 202.
    await inRecord((sql) => {
      const held = (sql.exec("SELECT count(*) AS n FROM takedown_finding WHERE code = ?", CODE).one() as { n: number }).n;
      for (let n = held; n < 1000; n++) sql.exec("INSERT INTO takedown_finding (code, subject, first_seen_at, last_seen_at) VALUES (?, ?, 1, 1)", CODE, `dp_fill${n}`);
    });
    const event = `evt_${unique()}`;
    try {
      const failed = await nudge(dispute, "charge.dispute.created", event);
      expect(failed.status, failed.text).toBeGreaterThanOrEqual(500);
      expect(await kept(dispute)).toEqual([]);
    } finally {
      await inRecord((sql) => {
        sql.exec("DELETE FROM takedown_finding WHERE code = ? AND subject LIKE 'dp_fill%'", CODE);
        sql.exec("DELETE FROM takedown_finding WHERE code = 'findings_full'");
      });
    }
    expect((await nudge(dispute, "charge.dispute.created", event)).status).toBe(202);
    expect(await kept(dispute)).toEqual([{ code: CODE, seen: 1 }]);
  });
});

describe("the operators' record", () => {
  it("isn't read by anyone else: a room owner and org admin, or an agent", async () => {
    const dispute = `dp_dur${unique()}`;
    await script("dispute", { id: dispute, charge: `ch_dur${unique()}`, status: "needs_response" });
    expect((await nudge(dispute, "charge.dispute.created")).status).toBe(202);
    expect(await findingsOf(dispute)).toHaveLength(1);
    for (const who of [OWNER, AGENT]) {
      const read = await findingsAs(who);
      expect(read.status, read.text).not.toBe(200);
      expect(read.body?.findings).toBeUndefined();
      expect(read.text).not.toContain(dispute);
    }
  });
});
