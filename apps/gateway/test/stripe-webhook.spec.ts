import { env } from "cloudflare:test";
import { decodeJwt } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../src/index";
import { handleStripeWebhook, MAX_STRIPE_WEBHOOK_BYTES, normalize, parseSignature, STRIPE_WEBHOOK_PATH, TOLERANCE_SECONDS } from "../src/stripe-webhook";

// Issue 846, slice P3 (docs/spec/PAID-TASKS.md section 3.2; PT-05): Stripe's webhook deliveries. The gateway checks the
// `Stripe-Signature` header over the raw body and passes on four IDs; it decides nothing. Most tests stand a fake in for
// the API to see exactly what's sent. The last ones go through the whole Worker to the real API, whose test build holds
// no Stripe key, so it answers `payments_off` and the gateway says the delivery failed.

const BASE = "https://gateway.test";
// Made-up signing secrets, in Stripe's shape. Stripe never issued either. Each is joined at run time, so no line holds a
// whole secret-shaped string for a secret scanner to take for a real one.
const SECRET = ["whsec", "platformSecretForPodsterTestsOnly0123"].join("_");
const CONNECT = ["whsec", "connectSecretForPodsterTestsOnly01234"].join("_");
const e = env as unknown as Env & { TEST_WRANGLER: string; PAID_TASKS?: string };
const NOW = 1_800_000_000;
// What a payer or payee typed, and what Stripe knows about them. None of it may go any further than the gateway's memory.
const PRIVATE = ["2500", "payer@example.com", "Secret Payer Name", "https://checkout.stripe.com/c/pay/cs_test_secret", "4242", "SECRET-METADATA"];

const event = (over: Record<string, unknown> = {}) => ({
  id: "evt_1PodsterTest",
  object: "event",
  type: "checkout.session.completed",
  livemode: false,
  created: NOW,
  data: {
    object: {
      id: "cs_test_a1B2c3",
      object: "checkout.session",
      amount_total: 2500,
      currency: "usd",
      customer_details: { email: "payer@example.com", name: "Secret Payer Name" },
      url: "https://checkout.stripe.com/c/pay/cs_test_secret",
      payment_method_details: { card: { last4: "4242" } },
      metadata: { note: "SECRET-METADATA", workspace_id: "ws_not_from_here", task_id: "tsk_not_from_here" },
    },
  },
  ...over,
});

const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
async function v1(text: string, secret: string, timestamp: number) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${timestamp}.${text}`))));
}
const sha256 = async (text: string) => hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))));

type Options = { secret?: string; timestamp?: number; header?: string | null; method?: string; path?: string; now?: number; api?: (r: Request) => Promise<Response>; env?: Partial<Record<"STRIPE_WEBHOOK_SECRET" | "STRIPE_CONNECT_WEBHOOK_SECRET", string | undefined>>; raw?: BodyInit; headers?: Record<string, string> };
/** One delivery to the handler, with a fake API that records what it's sent. */
async function deliver(payload: unknown, options: Options = {}) {
  const text = typeof payload === "string" ? payload : JSON.stringify(payload);
  const seen: { url: string; method: string; headers: Headers; text: string }[] = [];
  const api = options.api ?? (async () => new Response('{"accepted":true}', { status: 202 }));
  const fetcher = { fetch: async (request: Request) => { seen.push({ url: request.url, method: request.method, headers: request.headers, text: await request.clone().text() }); return api(request); } } as unknown as Fetcher;
  const timestamp = options.timestamp ?? NOW;
  const header = options.header === undefined ? `t=${timestamp},v1=${await v1(text, options.secret ?? SECRET, timestamp)}` : options.header;
  const headers: Record<string, string> = { "content-type": "application/json", ...(options.headers ?? {}) };
  if (header !== null) headers["stripe-signature"] = header;
  const method = options.method ?? "POST";
  const request = new Request(`${BASE}${options.path ?? STRIPE_WEBHOOK_PATH}`, { method, headers, body: method === "GET" ? undefined : (options.raw ?? text), ...(options.raw instanceof ReadableStream ? { duplex: "half" } : {}) } as RequestInit);
  const secrets = { STRIPE_WEBHOOK_SECRET: SECRET, STRIPE_CONNECT_WEBHOOK_SECRET: CONNECT, ...(options.env ?? {}) };
  const response = await handleStripeWebhook(request, new URL(request.url), { API: fetcher, ASSERTION_SIGNING_JWK: e.ASSERTION_SIGNING_JWK, ...secrets }, options.now ?? NOW);
  const body = response ? ((await response.json().catch(() => null)) as any) : null;
  return { response, status: response?.status, code: body?.error?.code as string | undefined, body, seen };
}

afterEach(() => vi.restoreAllMocks());

describe("paid tasks' switch in the Worker's configuration", () => {
  it("is on for staging alone, for slice P10, and off at the top level, which these tests run on", () => {
    // The owner, 2026-12-05: "turn on PAID_TASKS for staging". This reads the file: a variable set by hand wouldn't show here.
    const config = JSON.parse(e.TEST_WRANGLER.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.vars?.PAID_TASKS).toBe("false");
    expect(Object.keys(config.env ?? {})).toContain("staging");
    for (const [name, environment] of Object.entries<any>(config.env ?? {})) expect(environment.vars?.PAID_TASKS, name).toBe(name === "staging" ? "true" : "false");
    expect(e.TEST_WRANGLER.match(/"PAID_TASKS"\s*:/g)).toHaveLength(1 + Object.keys(config.env ?? {}).length);
    expect(e.PAID_TASKS).toBe("false");
  });
});

describe("the Stripe webhook route", () => {
  it("leaves every other path alone", async () => {
    for (const path of ["/webhooks", "/webhooks/stripe/", "/webhooks/github", "/api/webhooks/stripe", "/v1/stripe/nudges"]) {
      const { response, seen } = await deliver(event(), { path });
      expect(response, path).toBeNull();
      expect(seen).toEqual([]);
    }
  });

  it("refuses everything while no usable secret is set, as a path that isn't there", async () => {
    const none = { STRIPE_WEBHOOK_SECRET: undefined, STRIPE_CONNECT_WEBHOOK_SECRET: undefined };
    for (const header of [undefined, null]) {
      const { status, code, seen } = await deliver(event(), { env: none, header });
      expect([status, code]).toEqual([404, "not_found"]);
      expect(seen).toEqual([]);
    }
    // A secret too short, or not in Stripe's shape, counts as none, even for a delivery signed with it.
    for (const secret of [["whsec", "short"].join("_"), "x".repeat(40), `WHSEC_${"a".repeat(40)}`]) {
      const { status, seen } = await deliver(event(), { env: { STRIPE_WEBHOOK_SECRET: secret, STRIPE_CONNECT_WEBHOOK_SECRET: undefined }, secret });
      expect(status, secret).toBe(404);
      expect(seen).toEqual([]);
    }
  });

  it("passes on a good delivery's four IDs and nothing else, with an assertion for exactly that body", async () => {
    const { status, body, seen } = await deliver(event());
    expect([status, body]).toEqual([200, { received: true }]);
    expect(seen.length).toBe(1);
    expect([seen[0].method, seen[0].url]).toEqual(["POST", "https://api.internal/v1/stripe/nudges"]);
    expect(JSON.parse(seen[0].text)).toEqual({ event_id: "evt_1PodsterTest", event_type: "checkout.session.completed", object_id: "cs_test_a1B2c3", account_id: null });
    const claims = decodeJwt(seen[0].headers.get("x-podster-assertion") ?? "");
    expect([claims.kind, claims.provider, claims.delivery, claims.body_sha256]).toEqual(["provider_delivery", "stripe", "evt_1PodsterTest", await sha256(seen[0].text)]);
    expect(Object.keys(claims).sort()).toEqual(["aud", "body_sha256", "delivery", "exp", "iat", "iss", "jti", "kind", "provider"]);
    for (const text of PRIVATE) expect(seen[0].text, text).not.toContain(text);
  });

  it("takes a connected account's ID only from the connected-accounts destination, which must name one", async () => {
    const account = event({ type: "account.updated", account: "acct_1Payee", data: { object: { id: "acct_1Payee", object: "account" } } });
    const connected = await deliver(account, { secret: CONNECT });
    expect(connected.status).toBe(200);
    expect(JSON.parse(connected.seen[0].text)).toEqual({ event_id: "evt_1PodsterTest", event_type: "account.updated", object_id: "acct_1Payee", account_id: "acct_1Payee" });
    // The same event under the platform's secret: an `account` field there is ignored.
    const platform = await deliver(account, { secret: SECRET });
    expect(JSON.parse(platform.seen[0].text).account_id).toBeNull();
    // A connected-accounts delivery that names no account isn't one.
    const missing = await deliver(event(), { secret: CONNECT });
    expect([missing.status, missing.code, missing.seen]).toEqual([400, "invalid_payload", []]);
  });

  it("refuses a bad, missing or v0-only signature, and checks every v1 against every secret", async () => {
    const text = JSON.stringify(event());
    const good = await v1(text, SECRET, NOW);
    for (const header of [null, "", `t=${NOW}`, `v1=${good}`, `t=${NOW},v1=${"0".repeat(64)}`, `t=${NOW},v0=${good}`, `t=${NOW},v1=${good.toUpperCase()}`, `t=${NOW},t=${NOW},v1=${good}`, `t=abc,v1=${good}`]) {
      const { status, code, seen } = await deliver(event(), { header });
      expect([status, code], String(header)).toEqual([401, "invalid_signature"]);
      expect(seen).toEqual([]);
    }
    // Signed under some other secret.
    expect((await deliver(event(), { secret: ["whsec", "someoneElsesSecretForTests0123456789"].join("_") })).status).toBe(401);
    // A body changed after signing.
    expect((await deliver(event(), { header: `t=${NOW},v1=${await v1(text.replace("2500", "2501"), SECRET, NOW)}` })).status).toBe(401);
    // Several signatures, as while a secret is rolled: one good one is enough, in any place, beside other schemes.
    const many = `t=${NOW},v0=${"1".repeat(64)},v1=${"0".repeat(64)},v1=${good}`;
    expect((await deliver(event(), { header: many })).status).toBe(200);
    expect(parseSignature(many)).toEqual({ timestamp: NOW, v1: ["0".repeat(64), good] });
  });

  it("refuses a timestamp more than five minutes from now, either way (PT-05)", async () => {
    for (const offset of [-TOLERANCE_SECONDS - 1, TOLERANCE_SECONDS + 1, -86_400]) {
      const { status, seen } = await deliver(event(), { timestamp: NOW + offset });
      expect(status, String(offset)).toBe(401);
      expect(seen).toEqual([]);
    }
    for (const offset of [-TOLERANCE_SECONDS, TOLERANCE_SECONDS]) expect((await deliver(event(), { timestamp: NOW + offset })).status, String(offset)).toBe(200);
  });

  it("refuses an oversized body without reading past the limit, by its length or as it streams", async () => {
    const big = JSON.stringify(event({ padding: "x".repeat(MAX_STRIPE_WEBHOOK_BYTES) }));
    const declared = await deliver(big);
    expect([declared.status, declared.code, declared.seen]).toEqual([413, "body_too_large", []]);
    const encoded = new TextEncoder().encode(big);
    const stream = new ReadableStream({ start(controller) { for (let at = 0; at < encoded.length; at += 64 * 1024) controller.enqueue(encoded.slice(at, at + 64 * 1024)); controller.close(); } });
    const streamed = await deliver(big, { raw: stream });
    expect([streamed.status, streamed.seen]).toEqual([413, []]);
  });

  it("refuses a payload that isn't a test-mode event naming its object", async () => {
    for (const payload of [event({ livemode: true }), event({ livemode: undefined }), event({ object: "charge" }), event({ id: "ev_1" }), event({ type: "Checkout" }), event({ data: { object: { id: "https://evil.example" } } }), event({ data: {} }), "not json"]) {
      const { status, code, seen } = await deliver(payload);
      expect([status, code], JSON.stringify(payload).slice(0, 80)).toEqual([400, "invalid_payload"]);
      expect(seen).toEqual([]);
    }
    expect(normalize("platform", null)).toBeNull();
  });

  it("answers anything but GET or POST as a method it doesn't take", async () => {
    expect((await deliver(event(), { method: "GET" })).status).toBe(405);
    expect((await deliver(event(), { method: "PUT" })).status).toBe(405);
  });

  it("tells Stripe a delivery failed when the API doesn't take it, and says nothing of why", async () => {
    for (const [status, expected] of [[404, 502], [500, 502], [504, 504]] as const) {
      const answer = await deliver(event(), { api: async () => new Response('{"error":{"code":"payments_off","message":"payments_off"}}', { status }) });
      expect([answer.status, answer.code], String(status)).toEqual([expected, "upstream_unavailable"]);
      expect(JSON.stringify(answer.body)).not.toContain("payments_off");
    }
    const thrown = await deliver(event(), { api: async () => { throw new Error("down"); } });
    expect(thrown.status).toBe(502);
  });

  it("logs the event's ID and a fixed code only", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args.map(String).join(" ")));
    await deliver(event());
    await deliver(event({ livemode: true }));
    await deliver(event(), { header: `t=${NOW},v1=${"0".repeat(64)}` });
    const logged = lines.join("\n");
    expect(logged).toContain('"event":"evt_1PodsterTest"');
    for (const text of [...PRIVATE, SECRET, CONNECT, "whsec_", "v1="]) expect(logged, text).not.toContain(text);
  });
});

describe("through the whole gateway, to the real API", () => {
  const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
  const post = async (over: { env?: object; host?: string } = {}) => {
    const text = JSON.stringify(event());
    const now = Math.floor(Date.now() / 1000);
    const headers = { "content-type": "application/json", "stripe-signature": `t=${now},v1=${await v1(text, SECRET, now)}` };
    const res = await worker.fetch(new Request(`${over.host ?? BASE}${STRIPE_WEBHOOK_PATH}`, { method: "POST", headers, body: text }), { ...e, BASE_URL: BASE, STRIPE_WEBHOOK_SECRET: SECRET, ...(over.env ?? {}) } as never, ctx);
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };

  it("reaches the API's nudge route, which refuses while it holds no test key, so Stripe sends it again", async () => {
    // The test build of the API holds no STRIPE_API_KEY: payments are off, nudges included.
    expect(await post()).toEqual({ status: 502, body: { error: { code: "upstream_unavailable", message: "upstream_unavailable" } } });
    expect((await post({ env: { STRIPE_WEBHOOK_SECRET: undefined } })).status).toBe(404);
    // The test configuration sets no secret. On staging they're the owner's to set (scripts/wizards/stripe-test-keys.sh).
    expect((e as any).STRIPE_WEBHOOK_SECRET).toBeUndefined();
    expect((e as any).STRIPE_CONNECT_WEBHOOK_SECRET).toBeUndefined();
  });

  it("isn't served on the application host", async () => {
    const APP = "https://app.test";
    const answered = await post({ host: APP, env: { APP_URL: APP } });
    // Not passed on to the API (which would answer 502 here), and not taken.
    expect(answered.status).not.toBe(502);
    expect(answered.status).toBeGreaterThanOrEqual(400);
  });
});
