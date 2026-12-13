import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { alarmPass, alarmQuiet } from "./alarm.ts";

// Payout onboarding (issue 846, docs/spec/PAID-TASKS.md sections 2.1, 3.4 and 4.2; slice P4, with P2c's Principal schema
// folded in). This file's pool switches `PAID_TASKS` on (vitest.config.ts); payouts-off.spec.ts holds what answers while
// it's off, and stripe-live-key.spec.ts what a live key does. Stripe's stand-in (test/fake-stripe.ts) makes and reads the
// accounts and Account Links, and records every call, so "no call" is seen, not assumed.
//
// - People only: an agent, a coordinator's credential included, is `person_only` on every route, before anything else.
// - Operators set and clear the flags, never their own; anyone else is answered as a route that doesn't exist. Each change
//   is audited by ID and reason code, in the person's object and in the operators' record.
// - Only an approved person sets up payouts: a US account with the Express-equivalent controller properties and only
//   `transfers` requested, made once, indexed for its nudges, and a fresh Account Link for that person alone (PT-02).
// - Readiness comes only from Podster's own reads: when the person reads their standing after coming back, and after an
//   `account.updated` nudge, in the alarm. Restricted only after ready; a failed read moves nothing (PT-02, PT-04).
// - Only persons get payout tables, made when first needed. Logs carry IDs and codes, never a link (PT-12).

const BINDINGS = env as any;
let key: any;
const ORG = "org_po";
const OP1 = "per_operator_one";
const OP2 = "per_operator_two";
type Who = { id: string; kind?: "agent" | "person"; adminOrgs?: string[] };
const ADMIN: Who = { id: "per_PoAdmin", adminOrgs: [ORG] };

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = who.kind === "agent";
  return new SignJWT({ kind: who.kind ?? "person", org: ORG, ...(isAgent ? { gen: 1 } : { orgs: [ORG], admin_orgs: who.adminOrgs ?? [], org_since: { [ORG]: 1 } }) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
const unique = () => `${Date.now().toString(36)}${++counter}`;

async function api(who: Who, method: string, path: string, body?: unknown, idempotencyKey: string | null = `po-${unique()}`) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(who), "content-type": "application/json" };
  if (idempotencyKey !== null && method !== "GET") headers["idempotency-key"] = idempotencyKey;
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: method === "GET" ? undefined : body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined, text };
}

const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const inPrincipal = <T>(id: string, fn: (sql: any) => T) => runInDurableObject(principal(id), (_: any, state: any) => fn(state.storage.sql)) as Promise<T>;
const tables = (id: string) => inPrincipal(id, (sql) => sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray().map((r: any) => r.name as string));
const record = (id: string) => inPrincipal(id, (sql) => ({ ...sql.exec("SELECT * FROM payout_account").toArray()[0] }));
const events = (id: string) => inPrincipal(id, (sql) => sql.exec("SELECT type, actor_id, reason FROM payout_event ORDER BY seq").toArray().map((r: any) => ({ ...r })));
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];
const scriptAccount = (id: string, state: object) => fetch("https://stripe-fake.example.com/account", { method: "POST", body: JSON.stringify({ id, ...state }) });
const fault = (id: string, kind: string, times = 1) => fetch("https://stripe-fake.example.com/fault", { method: "POST", body: JSON.stringify({ id, kind, times }) });
/** Hands back the oldest call a `hold` fault is keeping, or every one, and clears the fault. */
const release = (id: string, all = false) => fetch("https://stripe-fake.example.com/release", { method: "POST", body: JSON.stringify({ id, all }) });
const WAIT = { timeout: 15_000, interval: 50 };
const READY = { country: "US", transfers: "active", currently_due: [], past_due: [], disabled_reason: null };
const actions = (subject: string) => runInDurableObject(BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation")), (_: any, state: any) => state.storage.sql.exec("SELECT operator, subject_kind, subject, action, reason FROM operator_action WHERE subject = ? ORDER BY seq", subject).toArray().map((r: any) => ({ ...r })));

const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");
async function deliver(nudge: { event_id: string; event_type: string; object_id: string; account_id: string | null }) {
  const text = JSON.stringify(nudge);
  // One clock reading for `iat` and `exp`: two can fall either side of a second, a 61-second lifetime the API refuses.
  const now = Math.floor(Date.now() / 1000);
  const signed = await new SignJWT({ kind: "provider_delivery", provider: "stripe", delivery: nudge.event_id, body_sha256: await sha256(text) })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api").setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
  const res = await SELF.fetch("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "x-podster-assertion": signed, "content-type": "application/json" }, body: text });
  return res.status;
}
const accountUpdated = (account: string) => ({ event_id: `evt_${unique()}`, event_type: "account.updated", object_id: account, account_id: account });

const touched: string[] = [];
const newPerson = () => {
  const id = `per_Po${unique()}`;
  touched.push(id);
  return { id } as Who;
};
afterEach(async () => {
  for (const id of touched.splice(0)) await alarmQuiet(principal(id));
  vi.restoreAllMocks();
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

const flag = (by: string, person: string, which: "payouts" | "payer", approved: boolean, reason = "pilot_invite", idempotencyKey?: string) =>
  api({ id: by }, "POST", `/v1/operator/people/${person}/${which}`, { approved, reason }, idempotencyKey ?? `po-${unique()}`);
const standing = (who: Who) => api(who, "GET", "/v1/me/payouts");
const onboard = (who: Who, idempotencyKey?: string) => api(who, "POST", "/v1/me/payouts/onboarding", undefined, idempotencyKey ?? `po-${unique()}`);

/** An approved person who has set up payouts, and their account's ID. */
async function onboarded() {
  const who = newPerson();
  expect((await flag(OP1, who.id, "payouts", true)).status).toBe(200);
  const link = await onboard(who);
  expect(link.status, link.text).toBe(200);
  const account: string = (await record(who.id)).stripe_account_id;
  expect(account).toMatch(/^acct_Fake/);
  return { who, account, link };
}

describe("an agent", () => {
  it("is person_only on every payout route, a coordinator's credential included, and makes nothing", async () => {
    const agent: Who = { id: `agt_po_${unique()}`, kind: "agent" };
    touched.push(agent.id);
    const made = await api(ADMIN, "PUT", `/v1/agents/${agent.id}`, { org_id: ORG, name: agent.id }, null);
    expect(made.status, made.text).toBe(200);
    const target = newPerson();
    for (const [method, path, body] of [
      ["GET", "/v1/me/payouts", undefined],
      ["POST", "/v1/me/payouts/onboarding", undefined],
      ["POST", `/v1/operator/people/${target.id}/payouts`, { approved: true, reason: "other" }],
      ["POST", `/v1/operator/people/${target.id}/payer`, { approved: true, reason: "other" }],
      ["POST", `/v1/operator/people/${agent.id}/payouts`, { approved: true, reason: "other" }],
    ] as const) {
      const answer = await api(agent, method, path, body);
      expect([answer.status, answer.code], path).toEqual([403, "person_only"]);
    }
    for (const id of [agent.id, target.id]) {
      const found = await tables(id);
      for (const table of ["payout_account", "payer_flag", "payout_event"]) expect(found, `${id} ${table}`).not.toContain(table);
    }
  });
});

describe("an operator's flags", () => {
  it("are an operator's only, never on themself, with a reason code and a key", async () => {
    const who = newPerson();
    // Someone who isn't an operator, the person themself included, is answered as a route that doesn't exist.
    for (const by of [who.id, ADMIN.id]) {
      for (const which of ["payouts", "payer"] as const) expect((await flag(by, who.id, which, true)).code).toBe("not_found");
    }
    // An operator on themself, by either flag.
    for (const which of ["payouts", "payer"] as const) expect((await flag(OP1, OP1, which, true)).code).toBe("not_allowed");
    // A body of anything else, a free-text reason, or no key.
    for (const body of [{ approved: true }, { approved: "yes", reason: "other" }, { approved: true, reason: "because I said so" }, { approved: true, reason: "other", note: "x" }, "[]", "not json"]) {
      expect((await api({ id: OP1 }, "POST", `/v1/operator/people/${who.id}/payouts`, body)).code, JSON.stringify(body)).toBe("invalid_argument");
    }
    expect((await api({ id: OP1 }, "POST", `/v1/operator/people/${who.id}/payouts`, { approved: true, reason: "other" }, null)).code).toBe("idempotency_key_required");
    // A path that isn't a person.
    // `per_` then letters, digits and `_` only: narrower than a room ID, as a Stripe idempotency key's record is.
    for (const target of ["agt_po_x", "org_po", "per_", "per_a-b"]) expect((await flag(OP1, target, "payouts", true)).code, target).toBe("not_found");
    // Nothing above made the person a record.
    expect(await tables(who.id)).not.toContain("payout_account");
    expect((await standing(who)).body).toEqual({ payouts_approved: false, paid_tasks_payer: false, readiness: "none" });
    expect(await tables(who.id)).not.toContain("payout_account");
  });

  it("set and clear each flag, audited by ID and reason code, and a retried key answers the first change", async () => {
    const who = newPerson();
    const first = await flag(OP1, who.id, "payouts", true, "pilot_invite", "po-flag-key");
    expect(first.status, first.text).toBe(200);
    expect(first.body).toEqual({ person_id: who.id, approved: true, reason: "pilot_invite", at: expect.any(Number) });
    expect(await flag(OP1, who.id, "payouts", true, "pilot_invite", "po-flag-key")).toMatchObject({ status: 200, body: first.body });
    expect((await flag(OP1, who.id, "payouts", false, "other", "po-flag-key")).code).toBe("idempotency_mismatch");
    expect((await flag(OP2, who.id, "payer", true, "reviewed")).status).toBe(200);
    expect((await standing(who)).body).toEqual({ payouts_approved: true, paid_tasks_payer: true, readiness: "none" });
    expect((await flag(OP2, who.id, "payouts", false, "fraud_suspected")).body).toMatchObject({ approved: false, reason: "fraud_suspected" });
    expect((await flag(OP1, who.id, "payer", false, "pilot_ended")).status).toBe(200);
    expect((await standing(who)).body).toEqual({ payouts_approved: false, paid_tasks_payer: false, readiness: "none" });
    expect(await events(who.id)).toEqual([
      { type: "payouts.approved", actor_id: OP1, reason: "pilot_invite" },
      { type: "paid_tasks_payer.set", actor_id: OP2, reason: "reviewed" },
      { type: "payouts.revoked", actor_id: OP2, reason: "fraud_suspected" },
      { type: "paid_tasks_payer.cleared", actor_id: OP1, reason: "pilot_ended" },
    ]);
    const row = await record(who.id);
    expect(row).toMatchObject({ person_id: who.id, payouts_approved: 0, approved_by: OP1, revoked_by: OP2, readiness: "none", stripe_account_id: null });
    expect(await actions(who.id)).toEqual([
      { operator: OP1, subject_kind: "person", subject: who.id, action: "payouts.approved", reason: "pilot_invite" },
      { operator: OP2, subject_kind: "person", subject: who.id, action: "paid_tasks_payer.set", reason: "reviewed" },
      { operator: OP2, subject_kind: "person", subject: who.id, action: "payouts.revoked", reason: "fraud_suspected" },
      { operator: OP1, subject_kind: "person", subject: who.id, action: "paid_tasks_payer.cleared", reason: "pilot_ended" },
    ]);
  });
});

describe("an operator's record", () => {
  it("is written on a retry with the same key when the first write didn't land, and only once after (review N2)", async () => {
    const who = newPerson();
    const first = await flag(OP1, who.id, "payouts", true, "reviewed", "po-n2-key");
    expect(first.status, first.text).toBe(200);
    // As if the operators' record had failed to take the first write: the person's change stands, the record is owed.
    await runInDurableObject(BINDINGS.MODERATION.get(BINDINGS.MODERATION.idFromName("moderation")), (_: any, state: any) => state.storage.sql.exec("DELETE FROM operator_action WHERE subject = ?", who.id));
    await inPrincipal(who.id, (sql) => sql.exec("UPDATE payout_command SET recorded = 0"));
    for (let i = 0; i < 2; i++) expect(await flag(OP1, who.id, "payouts", true, "reviewed", "po-n2-key")).toMatchObject({ status: 200, body: first.body });
    expect(await actions(who.id)).toEqual([{ operator: OP1, subject_kind: "person", subject: who.id, action: "payouts.approved", reason: "reviewed" }]);
    expect((await events(who.id)).filter((e) => e.type === "payouts.approved")).toHaveLength(1);
  });
});

describe("a person ID", () => {
  it("with a character a Stripe idempotency key's record can't hold is refused on the person's own routes (review N4)", async () => {
    const who: Who = { id: `per_Po-${unique()}` };
    touched.push(who.id);
    expect((await standing(who)).code).toBe("not_found");
    expect((await onboard(who)).code).toBe("not_found");
    expect(await tables(who.id)).not.toContain("payout_account");
  });
});

describe("setting up payouts", () => {
  it("is refused to a person no operator approved, or whose approval was cleared, with no call to Stripe (PT-02)", async () => {
    const who = newPerson();
    expect((await onboard(who)).code).toBe("not_allowed");
    expect(await tables(who.id)).not.toContain("payout_account");
    await flag(OP1, who.id, "payer", true);
    expect((await onboard(who)).code).toBe("not_allowed");
    await flag(OP1, who.id, "payouts", true);
    await flag(OP2, who.id, "payouts", false, "other");
    expect((await onboard(who)).code).toBe("not_allowed");
    expect((await stripeCalls(`path=/v1/accounts`)).filter((c) => c.idempotencyKey === `podster:${who.id}:create_account`)).toEqual([]);
  });

  it("takes no body but an empty one, and needs a key", async () => {
    const who = newPerson();
    await flag(OP1, who.id, "payouts", true);
    for (const body of [{ country: "GB" }, { return_url: "https://evil.example" }, "[]", "nope"]) {
      expect((await api(who, "POST", "/v1/me/payouts/onboarding", body)).code, JSON.stringify(body)).toBe("invalid_argument");
    }
    expect((await api(who, "POST", "/v1/me/payouts/onboarding", undefined, null)).code).toBe("idempotency_key_required");
    expect((await api(who, "POST", "/v1/me/payouts/onboarding", {})).status).toBe(200);
  });

  it("makes one US account with only transfers requested, indexes it, and hands a fresh link to the person alone", async () => {
    const { who, account, link } = await onboarded();
    expect(link.body).toEqual({ url: expect.stringMatching(/^https:\/\/connect\.stripe\.com\//), expires_at: 2_000_000_000_000 });
    const made = (await stripeCalls("path=/v1/accounts")).filter((c) => c.idempotencyKey === `podster:${who.id}:create_account`);
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ method: "POST", keyed: true, version: "2026-11-18.endive", contentType: "application/x-www-form-urlencoded" });
    const fields = Object.fromEntries(new URLSearchParams(made[0].body));
    expect(fields).toEqual({
      country: "US",
      "controller[stripe_dashboard][type]": "express",
      "controller[fees][payer]": "application",
      "controller[losses][payments]": "application",
      "controller[requirement_collection]": "stripe",
      "capabilities[transfers][requested]": "true",
    });
    // The index routes the account's nudges to this person, and names nothing else.
    const row = await BINDINGS.DB.prepare("SELECT kind, workspace_id, task_id, person_id FROM stripe_object_index WHERE object_id = ?").bind(account).first();
    expect({ ...row }).toEqual({ kind: "account", workspace_id: null, task_id: null, person_id: who.id });
    const links = (await stripeCalls("path=/v1/account_links")).filter((c) => (c.idempotencyKey ?? "").startsWith(`podster:${who.id}:link_`));
    expect(links).toHaveLength(1);
    const asked = Object.fromEntries(new URLSearchParams(links[0].body));
    expect(asked).toEqual({ account, type: "account_onboarding", refresh_url: "http://app.localhost:3000/account?payouts=refresh", return_url: "http://app.localhost:3000/account?payouts=return" });
    // The client's key isn't sent to Stripe: only a hash of it.
    expect(links[0].idempotencyKey).toMatch(/^podster:per_\w+:link_[0-9a-f]{24}$/);
    expect(await events(who.id)).toContainEqual({ type: "payouts.account_created", actor_id: who.id, reason: null });
    // Nothing of the link is kept.
    const kept = await inPrincipal(who.id, (sql) => JSON.stringify(sql.exec("SELECT * FROM payout_account").toArray()) + JSON.stringify(sql.exec("SELECT * FROM payout_event").toArray()) + JSON.stringify(sql.exec("SELECT * FROM payout_command").toArray()));
    expect(kept).not.toContain("connect.stripe.com");
  });

  it("makes no second account, and a retried key gets the same link while a new key gets a new one", async () => {
    const { who, account, link } = await onboarded();
    const again = await onboard(who, "po-same-link");
    const retried = await onboard(who, "po-same-link");
    expect(again.status).toBe(200);
    expect(retried.body.url).toBe(again.body.url);
    expect(again.body.url).not.toBe(link.body.url);
    expect((await stripeCalls("path=/v1/accounts")).filter((c) => c.idempotencyKey === `podster:${who.id}:create_account`)).toHaveLength(1);
    expect((await record(who.id)).stripe_account_id).toBe(account);
  });

  it("answers provider_unavailable and records nothing when Stripe doesn't make the account, and takes only a US test account", async () => {
    for (const kind of ["status", "live", "wrong_object"]) {
      const who = newPerson();
      await flag(OP1, who.id, "payouts", true);
      await fault(`podster:${who.id}:create_account`, kind);
      expect((await onboard(who)).code, kind).toBe("provider_unavailable");
      expect((await record(who.id)).stripe_account_id, kind).toBeNull();
      // Once Stripe answers, it's made.
      expect((await onboard(who)).status, kind).toBe(200);
      expect((await record(who.id)).stripe_account_id, kind).toMatch(/^acct_Fake/);
    }
  });

  it("records no account and hands out no link when approval is cleared while Stripe answers (review N3)", async () => {
    // Cleared while the account is made.
    const who = newPerson();
    await flag(OP1, who.id, "payouts", true);
    const made = `podster:${who.id}:create_account`;
    await fault(made, "hold");
    const asking = onboard(who);
    await vi.waitFor(async () => expect((await stripeCalls("path=/v1/accounts")).filter((c) => c.idempotencyKey === made)).toHaveLength(1), WAIT);
    expect((await flag(OP2, who.id, "payouts", false, "fraud_suspected")).status).toBe(200);
    await release(made);
    const refused = await asking;
    expect([refused.status, refused.code]).toEqual([403, "not_allowed"]);
    expect((await record(who.id)).stripe_account_id).toBeNull();
    expect((await stripeCalls("path=/v1/account_links")).filter((c) => (c.idempotencyKey ?? "").startsWith(`podster:${who.id}:`))).toEqual([]);

    // Cleared while the link is made, for an account already held.
    const { who: other, account } = await onboarded();
    const idempotencyKey = `po-held-link-${unique()}`;
    const step = `podster:${other.id}:link_${(await sha256(`payout-link\u0000${idempotencyKey}`)).slice(0, 24)}`;
    await fault(step, "hold");
    const linking = onboard(other, idempotencyKey);
    await vi.waitFor(async () => expect((await stripeCalls("path=/v1/account_links")).filter((c) => c.idempotencyKey === step)).toHaveLength(1), WAIT);
    expect((await flag(OP2, other.id, "payouts", false, "other")).status).toBe(200);
    await release(step);
    const answer = await linking;
    expect([answer.status, answer.code]).toEqual([403, "not_allowed"]);
    expect(answer.text).not.toContain("connect.stripe.com");
    expect((await record(other.id)).stripe_account_id).toBe(account);
  });

  it("hands back no link that isn't Stripe's onboarding", async () => {
    const who = newPerson();
    await flag(OP1, who.id, "payouts", true);
    for (const kind of ["other_id", "wrong_object", "status"]) {
      const idempotencyKey = `po-bad-link-${kind}-${unique()}`;
      const hash = (await sha256(`payout-link\u0000${idempotencyKey}`)).slice(0, 24);
      await fault(`podster:${who.id}:link_${hash}`, kind);
      const answer = await onboard(who, idempotencyKey);
      expect([answer.status, answer.code], kind).toEqual([502, "provider_unavailable"]);
      expect(answer.text, kind).not.toContain("evil.example");
    }
  });
});

describe("readiness", () => {
  it("is read on the person's return, and comes only from Podster's read of the account (PT-02)", async () => {
    const { who, account } = await onboarded();
    // Coming back from Stripe proves nothing: a new account reads as pending.
    expect((await standing(who)).body).toEqual({ payouts_approved: true, paid_tasks_payer: false, readiness: "pending" });
    const reads = (await stripeCalls(`id=${account}`)).length;
    expect(reads).toBe(1);
    // Read again only a while later, so a page that polls doesn't call Stripe each time.
    await scriptAccount(account, READY);
    expect((await standing(who)).body.readiness).toBe("pending");
    expect((await stripeCalls(`id=${account}`)).length).toBe(reads);
    await inPrincipal(who.id, (sql) => sql.exec("UPDATE payout_account SET last_read_at = 0"));
    expect((await standing(who)).body.readiness).toBe("ready");
    expect((await stripeCalls(`id=${account}`)).length).toBe(reads + 1);
    // Ready isn't read again on each look.
    expect((await standing(who)).body.readiness).toBe("ready");
    expect((await stripeCalls(`id=${account}`)).length).toBe(reads + 1);
    const read = (await stripeCalls(`id=${account}`))[0];
    expect(read).toMatchObject({ method: "GET", path: `/v1/accounts/${account}`, keyed: true, version: "2026-11-18.endive" });
  });

  it("follows account.updated nudges through the alarm, restricted only after ready, and never ready outside the US", async () => {
    const { who, account } = await onboarded();
    const steps: [object, string][] = [
      [{ transfers: "pending", currently_due: [], disabled_reason: null }, "pending"],
      [READY, "ready"],
      [{ ...READY, currently_due: ["external_account"] }, "restricted"],
      [{ ...READY, past_due: ["individual.verification.document"] }, "restricted"],
      [{ ...READY, disabled_reason: "rejected.fraud" }, "restricted"],
      [READY, "ready"],
      [{ ...READY, country: "GB" }, "restricted"],
    ];
    for (const [state, expected] of steps) {
      await scriptAccount(account, state);
      expect(await deliver(accountUpdated(account))).toBe(202);
      await alarmPass(principal(who.id));
      expect((await record(who.id)).readiness, JSON.stringify(state)).toBe(expected);
      expect((await record(who.id)).due_read_at, JSON.stringify(state)).toBeNull();
    }
    const changes = (await events(who.id)).filter((e) => e.type === "payouts.readiness_changed").map((e) => e.reason);
    // A made account starts pending, so only the moves are recorded.
    expect(changes).toEqual(["ready", "restricted", "ready", "restricted"]);
    // A payout's nudge names the account only as its account: it's routed by that and read the same way.
    await scriptAccount(account, READY);
    expect(await deliver({ event_id: `evt_${unique()}`, event_type: "payout.failed", object_id: `po_${unique()}`, account_id: account })).toBe(202);
    await alarmPass(principal(who.id));
    expect((await record(who.id)).readiness).toBe("ready");
  });

  it("marks nothing for a nudge naming an account the person doesn't hold, or a person with no record", async () => {
    const { who } = await onboarded();
    const stranger = newPerson();
    const other = `acct_PoOther${unique()}`;
    await BINDINGS.DB.prepare("INSERT INTO stripe_object_index (object_id, kind, person_id, created_at) VALUES (?, 'account', ?, 1)").bind(other, who.id).run();
    const strangers = `acct_PoStranger${unique()}`;
    await BINDINGS.DB.prepare("INSERT INTO stripe_object_index (object_id, kind, person_id, created_at) VALUES (?, 'account', ?, 1)").bind(strangers, stranger.id).run();
    const before = await record(who.id);
    expect(await deliver(accountUpdated(other))).toBe(202);
    expect(await deliver(accountUpdated(strangers))).toBe(202);
    expect(await record(who.id)).toEqual(before);
    expect(await tables(stranger.id)).not.toContain("payout_account");
    expect(await stripeCalls(`id=${other}`)).toEqual([]);
  });

  it("moves nothing on a failed or live read, and stops after repeated failures until the next nudge (PT-04)", async () => {
    const { who, account } = await onboarded();
    await scriptAccount(account, READY);
    for (const kind of ["status", "live", "other_id", "wrong_object"]) {
      // A nudge never brings a due time earlier, so each try starts from an account nothing has marked.
      await inPrincipal(who.id, (sql) => sql.exec("UPDATE payout_account SET due_read_at = NULL"));
      await fault(account, kind);
      expect(await deliver(accountUpdated(account))).toBe(202);
      await alarmPass(principal(who.id));
      const after = await record(who.id);
      expect(after.readiness, kind).toBe("pending");
      expect(after.read_failures, kind).toBe(1);
      expect(after.due_read_at, kind).toBeGreaterThan(Date.now());
    }
    // The twelfth failure in a row stops the reads; the next nudge starts them again.
    await inPrincipal(who.id, (sql) => sql.exec("UPDATE payout_account SET read_failures = 11, due_read_at = 1"));
    await fault(account, "status");
    await alarmPass(principal(who.id));
    expect(await record(who.id)).toMatchObject({ read_failures: 12, due_read_at: null, readiness: "pending" });
    expect(await deliver(accountUpdated(account))).toBe(202);
    await alarmPass(principal(who.id));
    expect(await record(who.id)).toMatchObject({ read_failures: 0, due_read_at: null, readiness: "ready" });
  });

  it("keeps the account due when a nudge lands while the person's own read is under way (review F1)", async () => {
    const { who, account } = await onboarded();
    await scriptAccount(account, READY);
    // The person's read is held with the answer it got, ready. Any read the alarm starts meanwhile is held too.
    await fault(account, "hold", 2);
    const before = (await stripeCalls(`id=${account}`)).length;
    const reading = standing(who);
    await vi.waitFor(async () => expect((await stripeCalls(`id=${account}`)).length).toBe(before + 1), WAIT);
    // The account changes, and Stripe says so while that read waits.
    await scriptAccount(account, { ...READY, currently_due: ["external_account"] });
    expect(await deliver(accountUpdated(account))).toBe(202);
    const due = (await record(who.id)).due_read_at;
    expect(typeof due).toBe("number");
    await release(account);
    expect((await reading).body.readiness).toBe("ready");
    // That read found nothing due, so it settles nothing: the nudge's read is still owed.
    expect((await record(who.id)).due_read_at).toBe(due);
    await release(account, true);
    await alarmPass(principal(who.id));
    expect(await record(who.id)).toMatchObject({ readiness: "restricted", due_read_at: null });
  });

  it("drops a read that began before one already applied", async () => {
    const { who, account } = await onboarded();
    await scriptAccount(account, READY);
    // As if a later read had already been applied while this one was under way.
    await inPrincipal(who.id, (sql) => sql.exec("UPDATE payout_account SET applied_seq = read_seq + 1, readiness = 'pending', last_read_at = 0"));
    expect((await standing(who)).body.readiness).toBe("pending");
    expect((await record(who.id)).readiness).toBe("pending");
  });
});

describe("logs", () => {
  it("carry IDs and fixed codes only: never a link, a key or Stripe's answer (PT-12)", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    const { who, account, link } = await onboarded();
    await standing(who);
    await fault(account, "status");
    await deliver(accountUpdated(account));
    await alarmPass(principal(who.id));
    const logged = lines.join("\n");
    expect(logged).toContain('"at":"payouts.read_failed"');
    for (const banned of ["connect.stripe.com", link.body.url, "rk_test_", "Bearer", "api.stripe.com", "currently_due", "external_account"]) expect(logged, banned).not.toContain(banned);
  });

  it("name Stripe's status, error type and code when Stripe refuses a call, by IDs only, and answer as before (P10)", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    const failed = () => lines.filter((line) => line.includes('"at":"stripe.failed"')).map((line) => JSON.parse(line));

    // A key missing Accounts write, as P10's staging run had: the person is still answered provider_unavailable.
    const who = newPerson();
    await flag(OP1, who.id, "payouts", true);
    await fault(`podster:${who.id}:create_account`, "permission");
    const refused = await onboard(who);
    expect([refused.status, refused.code]).toEqual([502, "provider_unavailable"]);
    expect(refused.text).not.toContain("permission");
    expect(failed()).toEqual([
      { at: "stripe.failed", endpoint: "accounts.create", failure: "status", status: 403, type: "invalid_request_error", code: "more_permissions_required", room: null, payment: null, person: who.id },
    ]);

    // A read of the account refused the same way names the read, and the person whose account it is.
    const { who: other, account } = await onboarded();
    lines.length = 0;
    await fault(account, "permission");
    await deliver(accountUpdated(account));
    await alarmPass(principal(other.id));
    expect(failed()).toEqual([
      { at: "stripe.failed", endpoint: "accounts.retrieve", failure: "status", status: 403, type: "invalid_request_error", code: "more_permissions_required", room: null, payment: null, person: other.id },
    ]);

    // A type or code that isn't a fixed lower-case word is logged as `other`, never as Stripe wrote it.
    const odd = newPerson();
    await flag(OP1, odd.id, "payouts", true);
    lines.length = 0;
    await fault(`podster:${odd.id}:create_account`, "odd_error");
    expect((await onboard(odd)).code).toBe("provider_unavailable");
    expect(failed()).toEqual([
      { at: "stripe.failed", endpoint: "accounts.create", failure: "status", status: 403, type: "other", code: "other", room: null, payment: null, person: odd.id },
    ]);

    const logged = lines.join("\n");
    for (const banned of ["required permissions", "rk_test_", "acct_FakePlatform", account, "stripe.com", "req_FakeLog", "podster:", "Invalid Request", "Bearer"]) expect(logged, banned).not.toContain(banned);
  });
});

describe("closed bodies (architect 2026-12-13)", () => {
  it("an operator's flags, onboarding and the dashboard link refuse an unnamed field only to someone who may act", async () => {
    const who = newPerson();
    const extra = { bogus: true };
    for (const which of ["payouts", "payer"] as const) {
      const path = `/v1/operator/people/${who.id}/${which}`;
      const body = { approved: true, reason: "pilot_invite" };
      // Someone who isn't an operator: the same answer, extra field or not.
      for (const sent of [body, { ...body, ...extra }]) expect((await api(ADMIN, "POST", path, sent)).code, which).toBe("not_found");
      expect((await api({ id: OP1 }, "POST", path, { ...body, ...extra })).code, which).toBe("invalid_argument");
    }
    // Nothing was set, and no operator's action was written.
    expect((await standing(who)).body).toEqual({ payouts_approved: false, paid_tasks_payer: false, readiness: "none" });
    expect(await actions(who.id)).toEqual([]);

    // Onboarding and the dashboard link: an agent is refused the same either way; the person's extra field is refused, and
    // nothing is asked of Stripe.
    const agent: Who = { id: "agt_po_closed", kind: "agent" };
    for (const path of ["/v1/me/payouts/onboarding", "/v1/me/payouts/dashboard"]) {
      const plain = await api(agent, "POST", path, {});
      expect(plain.status, path).toBeGreaterThanOrEqual(400);
      expect(plain.code, path).not.toBe("invalid_argument");
      expect((await api(agent, "POST", path, extra)).code, path).toBe(plain.code);
    }
    await flag(OP1, who.id, "payouts", true);
    for (const path of ["/v1/me/payouts/onboarding", "/v1/me/payouts/dashboard"]) {
      expect((await api(who, "POST", path, extra)).code, path).toBe("invalid_argument");
    }
    expect((await stripeCalls("path=/v1/accounts")).filter((c) => (c.idempotencyKey ?? "").includes(who.id))).toEqual([]);
  });
});
