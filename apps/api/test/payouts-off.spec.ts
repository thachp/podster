import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { alarmQuiet } from "./alarm.ts";

// Payouts with `PAID_TASKS` off, as it is in this pool and on staging (issue 846, docs/spec/PAID-TASKS.md section 6; slice
// P4). The kill switch refuses setting up payouts with `payments_off`, before approval is looked at and with no call to
// Stripe; the person's read of their standing and the operators' flags keep working. payouts.spec.ts holds the rest, in a
// pool with it on.

const BINDINGS = env as any;
let key: any;
const ORG = "org_pof";
const OPERATOR = "per_operator_one";

async function assertion(id: string) {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ kind: "person", org: ORG, orgs: [ORG], admin_orgs: [], org_since: { [ORG]: 1 } })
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
});
