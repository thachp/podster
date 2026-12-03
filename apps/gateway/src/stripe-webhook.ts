/**
 * Stripe's webhook deliveries (issue 846, docs/spec/PAID-TASKS.md section 3.2; slice P3). The gateway checks who sent one
 * and passes on what it's about; it decides nothing. A delivery is a nudge, and a nudge isn't a command.
 *
 * - **Who sent it:** the `Stripe-Signature` header, `t=<timestamp>,v1=<hex>,…`. Each `v1` is an HMAC-SHA256 of the
 *   timestamp, a `.` and the unmodified raw body, under the signing secret of one of the two event destinations:
 *   `STRIPE_WEBHOOK_SECRET` for Podster's own account, `STRIPE_CONNECT_WEBHOOK_SECRET` for connected accounts. Every `v1`
 *   is tried against every usable secret, compared in constant time by `crypto.subtle.verify`; any other scheme, `v0`
 *   included, is ignored. A timestamp more than five minutes from now, either way, is refused. With no usable secret the
 *   route refuses everything, as a path that isn't there.
 * - **What goes on:** the event's ID, its type, its object's ID, and the connected account's ID for a delivery signed
 *   with the connected-accounts secret. Nothing else: no amount, name, email, URL, card or bank detail, and no
 *   metadata. The payload is read once and dropped. A live-mode event is never passed on.
 * - **How:** over the service binding to `POST /v1/stripe/nudges`, with an assertion that names no one and binds the
 *   exact body sent. The API routes it by its own index and the room re-reads Stripe; nothing here is trusted.
 *
 * Logs carry the event's ID and a fixed code, and only for a delivery whose signature was good.
 */
import { mintProviderDelivery } from "./assertion";

export const STRIPE_WEBHOOK_PATH = "/webhooks/stripe";
/** Stripe's events for the objects Podster uses are a few kilobytes. A bigger body is refused without reading past this. */
export const MAX_STRIPE_WEBHOOK_BYTES = 256 * 1024;
/** Stripe's own libraries' default tolerance: five minutes. */
export const TOLERANCE_SECONDS = 300;
/** A signing secret is `whsec_` and a few dozen characters. A shorter one, or another shape, doesn't count as one. */
const MIN_SECRET_LENGTH = 32;
/** Stripe waits longer than this for an answer. */
const API_TIMEOUT_MS = 5_000;
const MAX_HEADER_BYTES = 4096;
const MAX_SIGNATURES = 8;
const V1 = /^[0-9a-f]{64}$/;
const TIMESTAMP = /^[0-9]{1,12}$/;
const EVENT_ID = /^evt_[A-Za-z0-9_]{1,250}$/;
const EVENT_TYPE = /^[a-z_]{1,64}(\.[a-z_]{1,64}){1,3}$/;
const OBJECT_ID = /^[a-z]{2,8}_[A-Za-z0-9_]{1,250}$/;
const ACCOUNT_ID = /^acct_[A-Za-z0-9_]{1,250}$/;

type StripeWebhookEnv = { API: Fetcher; ASSERTION_SIGNING_JWK: string; STRIPE_WEBHOOK_SECRET?: string; STRIPE_CONNECT_WEBHOOK_SECRET?: string };
/** Which event destination signed a delivery. */
export type Destination = "platform" | "connect";
/** What the API is sent, and all it's sent. */
export type StripeNudge = { event_id: string; event_type: string; object_id: string; account_id: string | null };

const answer = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "x-content-type-options": "nosniff", "cache-control": "no-store" } });
const refuse = (code: string, status: number) => answer({ error: { code, message: code } }, status);
const hex = (bytes: Uint8Array) => [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
const usable = (secret: string | undefined): secret is string => typeof secret === "string" && secret.startsWith("whsec_") && secret.length >= MIN_SECRET_LENGTH;

/** The usable secrets, each with the destination it belongs to. */
function secretsOf(env: StripeWebhookEnv): [Destination, string][] {
  const found: [Destination, string][] = [];
  if (usable(env.STRIPE_WEBHOOK_SECRET)) found.push(["platform", env.STRIPE_WEBHOOK_SECRET]);
  if (usable(env.STRIPE_CONNECT_WEBHOOK_SECRET)) found.push(["connect", env.STRIPE_CONNECT_WEBHOOK_SECRET]);
  return found;
}

/** The header's timestamp and every `v1` in it, or null if it has no single timestamp or no `v1`. Other schemes are dropped. */
export function parseSignature(header: string): { timestamp: number; v1: string[] } | null {
  if (header.length > MAX_HEADER_BYTES) return null;
  let timestamp: string | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    const key = part.slice(0, at).trim();
    const value = part.slice(at + 1).trim();
    if (key === "t") {
      if (timestamp !== null || !TIMESTAMP.test(value)) return null;
      timestamp = value;
    } else if (key === "v1" && V1.test(value)) {
      v1.push(value);
    }
  }
  if (timestamp === null || v1.length === 0 || v1.length > MAX_SIGNATURES) return null;
  return { timestamp: Number(timestamp), v1 };
}

/** Reads the stream as well as trusting the header, because a chunked body has no length. */
async function bounded(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  if (Number(request.headers.get("content-length") ?? 0) > limit) return null;
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = reader ? await reader.read() : { done: true as const, value: undefined };
    if (done || !value) break;
    size += value.length;
    if (size > limit) {
      await reader?.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  return body;
}

/**
 * The destination whose secret made one of the `v1` signatures over `<timestamp>.<body>`, or null. Every signature is
 * checked against every secret, and `verify` compares in constant time.
 */
export async function signedBy(secrets: [Destination, string][], timestamp: number, v1: string[], body: Uint8Array<ArrayBuffer>): Promise<Destination | null> {
  const prefix = new TextEncoder().encode(`${timestamp}.`);
  const signed = new Uint8Array(prefix.length + body.length);
  signed.set(prefix, 0);
  signed.set(body, prefix.length);
  let found: Destination | null = null;
  for (const [destination, secret] of secrets) {
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    for (const signatureHex of v1) {
      const signature = new Uint8Array(32);
      for (let i = 0; i < 32; i++) signature[i] = Number.parseInt(signatureHex.slice(i * 2, i * 2 + 2), 16);
      if ((await crypto.subtle.verify("HMAC", key, signature, signed)) && found === null) found = destination;
    }
  }
  return found;
}

/**
 * The IDs and the type an event is about, or null. Each field is taken by name and checked for its shape, so nothing else
 * in the payload can come along. A connected account's ID is taken only from a delivery the connected-accounts secret
 * signed, and that destination's events must name one.
 */
export function normalize(destination: Destination, payload: unknown): StripeNudge | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, any>;
  if (p.object !== "event" || p.livemode !== false) return null;
  const eventId = p.id;
  const eventType = p.type;
  const objectId = p.data?.object?.id;
  if (typeof eventId !== "string" || !EVENT_ID.test(eventId)) return null;
  if (typeof eventType !== "string" || !EVENT_TYPE.test(eventType)) return null;
  if (typeof objectId !== "string" || !OBJECT_ID.test(objectId)) return null;
  let accountId: string | null = null;
  if (destination === "connect") {
    if (typeof p.account !== "string" || !ACCOUNT_ID.test(p.account)) return null;
    accountId = p.account;
  }
  return { event_id: eventId, event_type: eventType, object_id: objectId, account_id: accountId };
}

const log = (event: string, outcome: string) => console.log(JSON.stringify({ at: "stripe.webhook", event, outcome }));

/** Null for any other path. `now` is in seconds. */
export async function handleStripeWebhook(request: Request, url: URL, env: StripeWebhookEnv, now: number = Math.floor(Date.now() / 1000)): Promise<Response | null> {
  if (url.pathname !== STRIPE_WEBHOOK_PATH) return null;
  // No secret, no route: nothing can be told apart from a path that doesn't exist, and nothing is read.
  const secrets = secretsOf(env);
  if (secrets.length === 0) return refuse("not_found", 404);
  if (request.method !== "POST") return refuse("method_not_allowed", 405);
  const signature = parseSignature(request.headers.get("stripe-signature") ?? "");
  if (!signature) return refuse("invalid_signature", 401);
  if (Math.abs(now - signature.timestamp) > TOLERANCE_SECONDS) return refuse("invalid_signature", 401);
  const body = await bounded(request, MAX_STRIPE_WEBHOOK_BYTES);
  if (!body) return refuse("body_too_large", 413);
  const destination = await signedBy(secrets, signature.timestamp, signature.v1, body);
  if (!destination) return refuse("invalid_signature", 401);

  // From here the sender is Stripe, under one of these secrets. What it sent still decides nothing.
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return refuse("invalid_payload", 400);
  }
  const nudge = normalize(destination, payload);
  if (!nudge) {
    const id = (payload as any)?.id;
    log(typeof id === "string" && EVENT_ID.test(id) ? id : "unknown", "invalid_payload");
    return refuse("invalid_payload", 400);
  }

  const sent = JSON.stringify(nudge);
  const digest = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sent))));
  const assertion = await mintProviderDelivery("stripe", nudge.event_id, digest, env.ASSERTION_SIGNING_JWK);
  let response: Response;
  try {
    response = await env.API.fetch(new Request("https://api.internal/v1/stripe/nudges", { method: "POST", headers: { "x-podster-assertion": assertion, "content-type": "application/json" }, body: sent, signal: AbortSignal.timeout(API_TIMEOUT_MS) }));
  } catch (error) {
    const timedOut = (error as Error)?.name === "TimeoutError";
    log(nudge.event_id, timedOut ? "upstream_timeout" : "upstream_unavailable");
    return refuse("upstream_unavailable", timedOut ? 504 : 502);
  }
  await response.body?.cancel();
  if (response.status !== 202) {
    log(nudge.event_id, "upstream_refused");
    // Stripe retries a failed delivery. Nothing of the API's answer goes back.
    return refuse("upstream_unavailable", response.status === 504 ? 504 : 502);
  }
  log(nudge.event_id, "accepted");
  return answer({ received: true }, 200);
}
