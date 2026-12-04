// A stand-in for Stripe's API (issue 846, docs/spec/PAID-TASKS.md section 9: "no live Stripe in CI"). It runs in the
// test runner, as the Workers' outbound service, so no test or CI run ever reaches `api.stripe.com`.
//
// **Its answers follow what the spike of 2026-12-03 saw in Stripe's test mode** (docs/spec/PAID-TASKS.md section 9): a
// read of a Checkout Session answered its `id`, `object: checkout.session` and `livemode: false`, and a write keyed
// `podster:pay_<hex>:checkout` was taken, its replay answering the same object. A PaymentIntent's and a transfer's read
// are assumed to answer the same way, from Stripe's API reference; the spike read those only as lists. A write here
// answers a made-up object.
//
// Everything is kept by object ID, so spec files running at the same time never see each other's. A test scripts how
// a read of one ID misbehaves through `stripe-fake.example.com`, and reads back every call it saw for that ID or path.
// Calls are recorded with whether they carried the test key, never the key itself.

/**
 * Test values only. Neither is a real key: Stripe has never issued either. Each is joined at run time, so no line holds a
 * whole key-shaped string for a secret scanner to take for a real one.
 */
export const FAKE_STRIPE = {
  testKey: ["rk", "test", "FakeKeyForPodsterTests000000000000"].join("_"),
  liveKey: ["rk", "live", "FakeKeyForPodsterTests000000000000"].join("_"),
};

/** How a read of one ID, or a write under one idempotency key, misbehaves, for its next `times` calls. */
type Fault = { id: string; times: number; kind: "status" | "live" | "other_id" | "wrong_object" };
type Call = { method: string; path: string; id: string | null; version: string | null; keyed: boolean; idempotencyKey: string | null; contentType: string | null; body: string };

const calls: Call[] = [];
const faults: Fault[] = [];
const OBJECTS: Record<string, string> = { "checkout/sessions": "checkout.session", payment_intents: "payment_intent", transfers: "transfer" };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function control(request: Request, url: URL) {
  if (url.pathname === "/fault") {
    faults.push((await request.json()) as Fault);
    return json({ ok: true });
  }
  if (url.pathname === "/calls") {
    const id = url.searchParams.get("id");
    const path = url.searchParams.get("path");
    return json(calls.filter((c) => (id === null || c.id === id) && (path === null || c.path === path)));
  }
  return json({ error: "unknown control" }, 404);
}

export async function fakeStripe(request: Request): Promise<Response | null> {
  const url = new URL(request.url);
  if (url.hostname === "stripe-fake.example.com") return control(request, url);
  if (url.hostname !== "api.stripe.com") return null;
  const read = /^\/v1\/(checkout\/sessions|payment_intents|transfers)\/([A-Za-z0-9_]+)$/.exec(url.pathname);
  const call: Call = {
    method: request.method,
    path: url.pathname,
    id: read?.[2] ?? null,
    version: request.headers.get("stripe-version"),
    keyed: request.headers.get("authorization") === `Bearer ${FAKE_STRIPE.testKey}`,
    idempotencyKey: request.headers.get("idempotency-key"),
    contentType: request.headers.get("content-type"),
    body: request.method === "GET" ? "" : await request.text(),
  };
  calls.push(call);
  if (!call.keyed) return json({ error: { type: "invalid_request_error" } }, 401);
  if (request.method === "POST") {
    // A write's fault is scripted by its idempotency key, which names Podster's record and the step.
    const fault = faults.find((f) => f.id === call.idempotencyKey && f.times > 0);
    if (fault) fault.times--;
    return json({ id: "obj_FakeWrite", object: "fake", ...(fault?.kind === "live" ? { livemode: true } : fault?.kind === "wrong_object" ? {} : { livemode: false }) });
  }
  if (request.method !== "GET" || !read) return json({ error: { type: "invalid_request_error" } }, 404);
  const [, kind, id] = read;
  const fault = faults.find((f) => f.id === id && f.times > 0);
  if (fault) fault.times--;
  if (fault?.kind === "status") return json({ error: { type: "api_error" } }, 500);
  return json({
    id: fault?.kind === "other_id" ? `${id}x` : id,
    object: fault?.kind === "wrong_object" ? "charge" : OBJECTS[kind],
    livemode: fault?.kind === "live",
  });
}
