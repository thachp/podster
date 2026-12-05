import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet, clearAlarm, expectNoAlarmSooner, manualAlarms, nextAlarm } from "./alarm.ts";

// Stripe nudges and the Stripe client (issue 846, docs/spec/PAID-TASKS.md sections 3.1 and 3.2; slice P3). The gateway
// has verified Stripe's signature by the time anything arrives here, and says so with an assertion that names no one.
// A nudge is routed by `stripe_object_index`, marks the room's payment record as due a read, and changes nothing else;
// the room's alarm then reads the record's own objects back from Stripe's stand-in (test/fake-stripe.ts) with the
// pinned version. Payment records and index rows are written straight into the room and D1, because nothing in the API
// makes one until slices P4 to P6. PT-04's duplicate and out-of-order nudges are here; the live key's refusal is in
// stripe-live-key.spec.ts, whose pool holds a live key.

const BINDINGS = env as any;
let key: any;
const ORG = "org_sn_room";
const OWNER = { id: "per_SnOwner", org: ORG };
const PAYEE = "per_SnPayee";
const ROUTE = "/v1/stripe/nudges";
const VERSION = "2026-11-18.endive";
const RETRY_MS = 5 * 60 * 1000;
/** A record holding money is read again this often even with no nudge (slice P7), so a dispute on its charge is seen. */
const HOLDING_RECHECK_MS = 6 * 60 * 60 * 1000;

const signed = (claims: object) => {
  const at = Math.floor(Date.now() / 1000);
  return new SignJWT({ ...claims }).setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api").setIssuedAt(at).setExpirationTime(at + 60).setJti(crypto.randomUUID());
};
const person = () => signed({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [ORG], org_since: { [ORG]: 1 } }).setSubject(OWNER.id).sign(key);
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

let counter = 0;
const unique = () => `${Date.now().toString(36)}${++counter}`;
type Nudge = { event_id: string; event_type: string; object_id: string; account_id: string | null; [extra: string]: unknown };
const nudgeFor = (object: string, type = "checkout.session.completed", account: string | null = null): Nudge => ({ event_id: `evt_${unique()}`, event_type: type, object_id: object, account_id: account });

/** Sends what the gateway would: the nudge, and an assertion for exactly that body. `claims` and `assertion` let a test lie. */
async function deliver(nudge: Nudge | string, options: { claims?: object; assertion?: string | null } = {}) {
  const text = typeof nudge === "string" ? nudge : JSON.stringify(nudge);
  const delivery = typeof nudge === "string" ? "evt_raw" : nudge.event_id;
  const assertion = options.assertion === undefined
    ? await signed({ kind: "provider_delivery", provider: "stripe", delivery, body_sha256: await sha256(text), ...(options.claims ?? {}) }).sign(key)
    : options.assertion;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (assertion !== null) headers["x-podster-assertion"] = assertion;
  const res = await SELF.fetch(`https://api.internal${ROUTE}`, { method: "POST", headers, body: text });
  const answer = await res.text();
  const parsed = answer ? JSON.parse(answer) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}

const stub = (id: string) => BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(id));
const inRoom = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(stub(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const index = (object: string, row: { workspace_id?: string; task_id?: string; person_id?: string; kind?: string }) =>
  BINDINGS.DB.prepare("INSERT INTO stripe_object_index (object_id, kind, workspace_id, task_id, person_id, created_at) VALUES (?, ?, ?, ?, ?, 1)")
    .bind(object, row.kind ?? "checkout_session", row.workspace_id ?? null, row.task_id ?? null, row.person_id ?? null).run();
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];
const fault = (id: string, kind: string, times = 1) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, kind, times }) });

const madeRooms: string[] = [];
afterEach(async () => {
  for (const id of madeRooms.splice(0)) await alarmQuiet(stub(id));
  vi.restoreAllMocks();
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

type Ids = { task: string; pay: string; cs: string; pi: string; ch: string; tr: string };
/** A room with one task and a funded payment record whose Stripe IDs no other test uses, funded now, so none of slice P7's sweeps is due. */
async function room(): Promise<{ id: string; ids: Ids }> {
  const made = await SELF.fetch("https://api.internal/v1/workspaces", {
    method: "POST",
    headers: { "x-podster-assertion": await person(), "content-type": "application/json", "idempotency-key": `sn-key-${unique()}` },
    body: JSON.stringify({ name: "Stripe nudges" }),
  });
  expect(made.status).toBe(200);
  const id: string = ((await made.json()) as any).id;
  madeRooms.push(id);
  await manualAlarms(stub(id));
  const tag = unique();
  const ids: Ids = { task: `tsk_sn_${tag}`, pay: `pay_${crypto.randomUUID().replaceAll("-", "")}`, cs: `cs_test_${tag}`, pi: `pi_${tag}`, ch: `ch_${tag}`, tr: `tr_${tag}` };
  await inRoom(id, (sql) => {
    sql.exec("INSERT INTO task (id, title, instructions, requester_id, reviewer_id, status, version, created_at, updated_at) VALUES (?, 'Task', 'x', ?, ?, 'open', 1, 1, 1)", ids.task, OWNER.id, OWNER.id);
    sql.exec(
      `INSERT INTO task_payment (id, task_id, payer_person_id, payee_person_id, amount_minor, currency, fee_minor, status, version, checkout_session_id,
         payment_intent_id, charge_id, transfer_id, funded_at, created_at, updated_at) VALUES (?, ?, ?, ?, 2500, 'usd', 0, 'funded', 3, ?, ?, ?, ?, ?, 10, 20)`,
      ids.pay, ids.task, OWNER.id, PAYEE, ids.cs, ids.pi, ids.ch, ids.tr, Date.now());
  });
  return { id, ids };
}

const record = (id: string, pay: string) => inRoom(id, (sql) => sql.exec("SELECT status, version, due_read_at, last_read_at, updated_at FROM task_payment WHERE id = ?", pay).toArray()[0] as any);

describe("the nudge route", () => {
  it("takes only the gateway's assertion for a Stripe delivery, for exactly the body sent", async () => {
    const nudge = nudgeFor("cs_test_route");
    expect((await deliver(nudge, { assertion: null })).code).toBe("invalid_assertion");
    expect((await deliver(nudge, { assertion: await person() })).code).toBe("invalid_assertion");
    expect((await deliver(nudge, { claims: { provider: "github" } })).code).toBe("invalid_assertion");
    expect((await deliver(nudge, { claims: { body_sha256: "0".repeat(64) } })).code).toBe("invalid_assertion");
    // A delivery ID that isn't the event's, or any field the contract doesn't list, such as an amount.
    expect((await deliver(nudge, { claims: { delivery: "evt_other" } })).code).toBe("invalid_argument");
    expect((await deliver({ ...nudge, amount: 2500 })).code).toBe("invalid_argument");
    for (const bad of [{ event_id: "ev_1" }, { object_id: "https://evil.example" }, { object_id: "cs_test/../x" }, { event_type: "Checkout" }, { account_id: "acc_1" }]) {
      const sent = { ...nudge, ...bad };
      expect((await deliver(sent)).code, JSON.stringify(bad)).toBe("invalid_argument");
    }
    expect((await deliver("not json")).code).toBe("invalid_argument");
  });

  it("answers the same 202 for a nudge that names nothing Podster made, and nothing changes or is read", async () => {
    const { id, ids } = await room();
    const before = await record(id, ids.pay);
    // Not in the index; in the index for this room but not one of the record's own objects; a person's object, routed to
    // a person with no payout record (payouts.spec.ts holds one who has); an index row naming another task.
    await index(`cs_test_stray_${ids.task}`, { workspace_id: id, task_id: ids.task });
    await index(`acct_${ids.task}`, { person_id: PAYEE, kind: "account" });
    await index(ids.ch, { workspace_id: id, task_id: `${ids.task}_other`, kind: "charge" });
    for (const nudge of [nudgeFor(`cs_test_unknown_${ids.task}`), nudgeFor(`cs_test_stray_${ids.task}`), nudgeFor(`acct_${ids.task}`, "account.updated", `acct_${ids.task}`), nudgeFor(ids.ch, "charge.refunded")]) {
      const answer = await deliver(nudge);
      expect([answer.status, answer.body], nudge.object_id).toEqual([202, { accepted: true }]);
    }
    // A type the room doesn't act on, for the record's own object.
    await index(ids.cs, { workspace_id: id, task_id: ids.task });
    expect((await deliver(nudgeFor(ids.cs, "customer.created"))).status).toBe(202);
    expect(await record(id, ids.pay)).toEqual(before);
    await alarmPass(stub(id));
    expect(await stripeCalls(`id=${ids.cs}`)).toEqual([]);
    expect(await record(id, ids.pay)).toEqual(before);
  });
});

describe("a nudge for a record's own object", () => {
  it("marks the record due, and the alarm reads its objects back from Stripe with the pinned version, moving nothing else", async () => {
    const { id, ids } = await room();
    await index(ids.cs, { workspace_id: id, task_id: ids.task });
    const before = await record(id, ids.pay);
    const sent = Date.now();
    expect((await deliver(nudgeFor(ids.cs))).status).toBe(202);
    const due = await record(id, ids.pay);
    expect(due.due_read_at).toBeGreaterThanOrEqual(sent);
    // That the nudge arms the room is shown where the due time is ahead (the last test below). Here it's due at once, and
    // under load the runtime can take that alarm before the room's handler records it as held, so `nextAlarm` may read
    // none in between (CI run 47260102087). The test's own pass runs the job either way.
    expect(await stripeCalls(`id=${ids.cs}`)).toEqual([]);

    await alarmPass(stub(id));
    for (const [object, path] of [[ids.cs, `/v1/checkout/sessions/${ids.cs}`], [ids.pi, `/v1/payment_intents/${ids.pi}`], [ids.tr, `/v1/transfers/${ids.tr}`]]) {
      const calls = await stripeCalls(`id=${object}`);
      expect(calls.map((c) => [c.method, c.path, c.version, c.keyed, c.idempotencyKey])).toEqual([["GET", path, VERSION, true, null]]);
    }
    // A funded record's charge is read too, for a dispute (slice P7).
    expect((await stripeCalls(`id=${ids.ch}`)).map((c) => [c.method, c.path, c.version, c.keyed, c.idempotencyKey])).toEqual([["GET", `/v1/charges/${ids.ch}`, VERSION, true, null]]);
    const after = await record(id, ids.pay);
    // A record holding money is read again in six hours, not before (slice P7).
    expect(after.due_read_at).toBeGreaterThanOrEqual(sent + HOLDING_RECHECK_MS);
    expect(after.last_read_at).toBeGreaterThanOrEqual(sent);
    expect([after.status, after.version, after.updated_at]).toEqual([before.status, before.version, before.updated_at]);
    // Nothing is due before then, so nothing reads it again now.
    await alarmPass(stub(id));
    expect((await stripeCalls(`id=${ids.pi}`)).length).toBe(1);
  });

  it("converges whatever the order and however often the same nudges come (PT-04)", async () => {
    const finals = [];
    for (const order of [[0, 1, 2, 1, 0], [2, 2, 0, 1, 0]]) {
      const { id, ids } = await room();
      for (const [object, kind] of [[ids.cs, "checkout_session"], [ids.pi, "payment_intent"], [ids.tr, "transfer"]]) await index(object, { workspace_id: id, task_id: ids.task, kind });
      const nudges = [nudgeFor(ids.cs), nudgeFor(ids.pi, "payment_intent.succeeded"), nudgeFor(ids.tr, "transfer.created")];
      for (const at of order) expect((await deliver(nudges[at])).status).toBe(202);
      await alarmPass(stub(id));
      const after = await record(id, ids.pay);
      expect(after.due_read_at).toBeGreaterThan(Date.now());
      // One read of each object for all those nudges.
      for (const object of [ids.cs, ids.pi, ids.tr]) expect((await stripeCalls(`id=${object}`)).length, object).toBe(1);
      finals.push([after.status, after.version, after.due_read_at > Date.now(), after.last_read_at !== null]);
      // The same nudge again after the read is one more read, and the same state.
      expect((await deliver(nudges[order[0]])).status).toBe(202);
      await alarmPass(stub(id));
      const again = await record(id, ids.pay);
      expect([again.status, again.version, again.due_read_at > Date.now()]).toEqual([after.status, after.version, true]);
    }
    expect(finals[0]).toEqual(finals[1]);
    expect(finals[0]).toEqual(["funded", 3, true, true]);
  });

  it("keeps the record due after a read that failed or wasn't the test-mode object asked for, and tries again later", async () => {
    for (const kind of ["status", "live", "other_id", "wrong_object"]) {
      const { id, ids } = await room();
      await index(ids.pi, { workspace_id: id, task_id: ids.task, kind: "payment_intent" });
      await fault(ids.pi, kind);
      expect((await deliver(nudgeFor(ids.pi, "payment_intent.succeeded"))).status).toBe(202);
      const started = Date.now();
      await alarmPass(stub(id));
      const after = await record(id, ids.pay);
      expect(after.last_read_at, kind).toBeNull();
      expect(after.due_read_at, kind).toBeGreaterThanOrEqual(started + RETRY_MS);
      expect([after.status, after.version], kind).toEqual(["funded", 3]);
      // Not straight back in a loop: the room's next wake is the record's retry, exactly.
      await expectNoAlarmSooner(stub(id), 60_000);
      expect(await nextAlarm(stub(id)), kind).toBe(after.due_read_at);
      // A nudge while the record waits keeps it due no earlier than that, and arms the room for it, with nothing else
      // setting the wake: the alarm is cleared first.
      await runInDurableObject(stub(id), (_: any, state: any) => clearAlarm(state));
      expect(await nextAlarm(stub(id)), kind).toBeNull();
      expect((await deliver(nudgeFor(ids.pi, "payment_intent.succeeded"))).status).toBe(202);
      const nudged = await record(id, ids.pay);
      expect(nudged.due_read_at, kind).toBe(after.due_read_at + 1);
      expect(await nextAlarm(stub(id)), kind).toBe(nudged.due_read_at);
    }
  });

  it("logs IDs and fixed codes only", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    const { id, ids } = await room();
    await index(ids.cs, { workspace_id: id, task_id: ids.task });
    await deliver(nudgeFor(ids.cs));
    await alarmPass(stub(id));
    const ours = lines.filter((line) => line.includes('"at":"stripe.') || line.includes('"at":"payments.'));
    expect(ours.some((line) => line.includes('"outcome":"marked_due"') && line.includes(id))).toBe(true);
    expect(ours.some((line) => line.includes('"outcome":"read"') && line.includes(ids.pay))).toBe(true);
    const logged = lines.join("\n");
    for (const banned of ["2500", "rk_test_", "Bearer", "api.stripe.com", OWNER.id, PAYEE]) expect(logged, banned).not.toContain(banned);
  });
});

describe("the Stripe client's writes", () => {
  it("carry an idempotency key from the record's ID and the step, and the pinned version, form-encoded", async () => {
    const pay = `pay_${crypto.randomUUID().replaceAll("-", "")}`;
    const path = `/v1/transfers`;
    const write = async (body: object) => (await (await SELF.fetch("https://api.internal/test/stripe-write", { method: "POST", body: JSON.stringify(body) })).json()) as any;
    const before = (await stripeCalls(`path=${path}`)).length;
    for (let i = 0; i < 2; i++) expect((await write({ path, record: pay, step: "transfer", fields: [["amount", "2500"], ["transfer_group", pay]] })).answer.id).toBe("obj_FakeWrite");
    const calls = (await stripeCalls(`path=${path}`)).slice(before);
    expect(calls.map((c) => [c.method, c.version, c.keyed, c.idempotencyKey, c.contentType, c.body])).toEqual(
      Array(2).fill(["POST", VERSION, true, `podster:${pay}:transfer`, "application/x-www-form-urlencoded", `amount=2500&transfer_group=${pay}`]),
    );
    // A record that isn't Podster's, a step that isn't a plain name, or a path off Stripe's `/v1/`: nothing is sent.
    for (const body of [{ path, record: "someone@example.com", step: "transfer" }, { path, record: pay, step: "Transfer!" }, { path: "/v1/../x", record: pay, step: "transfer" }, { path: "https://evil.example/v1/x", record: pay, step: "transfer" }]) {
      expect((await write(body)).failure, JSON.stringify(body)).toBe("refused");
    }
    expect((await stripeCalls(`path=${path}`)).length - before).toBe(2);
  });

  it("takes a write's answer only as a test-mode object, as a read's (F4.4)", async () => {
    const write = async (body: object) => (await (await SELF.fetch("https://api.internal/test/stripe-write", { method: "POST", body: JSON.stringify(body) })).json()) as any;
    for (const kind of ["live", "wrong_object"]) {
      const pay = `pay_${crypto.randomUUID().replaceAll("-", "")}`;
      await fault(`podster:${pay}:transfer`, kind);
      expect((await write({ path: "/v1/transfers", record: pay, step: "transfer", fields: [] })).failure, kind).toBe("unreadable");
      // The same write again, now answered in test mode, is taken.
      expect((await write({ path: "/v1/transfers", record: pay, step: "transfer", fields: [] })).answer?.id, kind).toBe("obj_FakeWrite");
    }
  });
});
