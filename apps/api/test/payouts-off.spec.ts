import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet, manualAlarms } from "./alarm.ts";

// Payouts with `PAID_TASKS` off, as it is in this pool and at the top level (issue 846, docs/spec/PAID-TASKS.md section 6; slice
// P4). The kill switch refuses setting up payouts with `payments_off`, before approval is looked at and with no call to
// Stripe; the person's read of their standing and the operators' flags keep working. payouts.spec.ts holds the rest, in a
// pool with it on. A task's budget and its checkout (slice P5) answer `payments_off` too, and its payment's read and an
// unfunded budget's removal keep working; payments.spec.ts holds the rest. A release and its confirmation (slice P6) answer
// `payments_off` too; payment-release.spec.ts holds the rest. A refund (slice P7) keeps working; payment-refunds.spec.ts
// holds the rest.

const BINDINGS = env as any;
let key: any;
const ORG = "org_pof";
const OPERATOR = "per_operator_one";

async function assertion(id: string) {
  const now = Math.floor(Date.now() / 1000);
  // A room's owner (slice P5's test) is an admin of the organization; nobody else here is.
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: id.startsWith("per_PofOwner") ? [ORG] : [], org_since: { [ORG]: 1 } })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

let counter = 0;
async function api(id: string, method: string, path: string, body?: unknown) {
  const headers: Record<string, string> = { "x-podster-assertion": await assertion(id), "content-type": "application/json", "idempotency-key": `pof-${Date.now().toString(36)}-${++counter}` };
  const res = await SELF.fetch(`https://api.internal${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code as string | undefined };
}
const principal = (id: string) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(id));
const stripeCalls = async (query: string) => (await (await fetch(`https://stripe-fake.example.com/calls?${query}`)).json()) as any[];

const touched: string[] = [];
afterEach(async () => {
  for (const id of touched.splice(0)) await alarmQuiet(principal(id));
});

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
});

describe("with PAID_TASKS off", () => {
  it("refuses setting up payouts, even for an approved person, and calls Stripe for nothing", async () => {
    const person = `per_Pof${Date.now().toString(36)}`;
    touched.push(person);
    // Neither approved nor not: the switch answers first.
    expect((await api(person, "POST", "/v1/me/payouts/onboarding")).code).toBe("payments_off");
    // The operators' flags keep working.
    const approved = await api(OPERATOR, "POST", `/v1/operator/people/${person}/payouts`, { approved: true, reason: "pilot_invite" });
    expect([approved.status, approved.body?.approved]).toEqual([200, true]);
    expect((await api(OPERATOR, "POST", `/v1/operator/people/${person}/payer`, { approved: true, reason: "reviewed" })).status).toBe(200);
    // The read keeps working.
    const standing = await api(person, "GET", "/v1/me/payouts");
    expect([standing.status, standing.body]).toEqual([200, { payouts_approved: true, paid_tasks_payer: true, readiness: "none" }]);
    expect((await api(person, "POST", "/v1/me/payouts/onboarding")).code).toBe("payments_off");
    expect((await stripeCalls("path=/v1/accounts")).filter((c) => (c.idempotencyKey ?? "").includes(person))).toEqual([]);
    expect((await stripeCalls("path=/v1/account_links")).filter((c) => (c.idempotencyKey ?? "").includes(person))).toEqual([]);
    const made = await runInDurableObject(principal(person), (_: any, state: any) => state.storage.sql.exec("SELECT stripe_account_id FROM payout_account").toArray()[0].stripe_account_id);
    expect(made).toBeNull();
  });

  it("refuses a task's budget and its checkout, keeps its payment's read and removal working, and calls Stripe for nothing", async () => {
    const owner = `per_PofOwner${Date.now().toString(36)}`;
    const room = await api(owner, "POST", "/v1/workspaces", { name: "Paid work off" });
    expect(room.status).toBe(200);
    const stub = BINDINGS.WORKSPACE.get(BINDINGS.WORKSPACE.idFromName(room.body.id));
    await manualAlarms(stub);
    const task = await api(owner, "POST", `/v1/workspaces/${room.body.id}/tasks`, { title: "Paid", instructions: "x" });
    expect(task.status).toBe(200);
    const at = (tail: string) => `/v1/workspaces/${room.body.id}/tasks/${task.body.id}/payment${tail}`;
    expect((await api(owner, "PUT", at(""), { amount_minor: 2500, currency: "usd", version: null })).code).toBe("payments_off");
    expect((await api(owner, "POST", at("/checkout"), { version: 1 })).code).toBe("payments_off");
    // Slice P6: the payer's release and an operator's confirmation are refused too, before any record is looked at.
    expect((await api(owner, "POST", at("/release"), { version: 1 })).code).toBe("payments_off");
    expect((await api(OPERATOR, "POST", `/v1/operator/payments/pay_${"ab".repeat(16)}/confirm`, { version: 1 })).code).toBe("payments_off");
    expect((await stripeCalls("path=/v1/transfers")).filter((c) => (c.body ?? "").includes("ab".repeat(16)))).toEqual([]);
    // Slice P7: a refund keeps working while the switch is off. With no record there's nothing to refund, and nothing is
    // sent to Stripe.
    expect((await api(owner, "POST", at("/refund"), { version: 1 })).code).toBe("not_found");
    expect((await stripeCalls("path=/v1/refunds")).filter((c) => (c.idempotencyKey ?? "").includes(task.body.id))).toEqual([]);
    const read = await api(owner, "GET", at(""));
    expect([read.status, read.body]).toEqual([200, { paid: false, funded: false }]);
    expect((await api(owner, "DELETE", at(""), { version: 1 })).code).toBe("not_found");
    expect((await stripeCalls("path=/v1/checkout/sessions")).filter((c) => (c.body ?? "").includes(task.body.id))).toEqual([]);
    await alarmQuiet(stub);
  });
});
