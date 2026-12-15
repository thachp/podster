import { generateKeypair, signAgentJWT, signHostJWT } from "@auth/agent";
import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { capabilitiesFor } from "../src/capabilities";
import worker, { capabilityRetryAfter, type Env } from "../src/index";

// An API refusal to be asked again too soon (`rate_limited`, 429) reaches an Agent Auth or Runner client as 429 with the
// API's `Retry-After`, not as 500 (PR 1256's staging run). The API is the real one, except for the one answer each case
// puts in front of `getMe`; everything else the call needs goes through to it.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
const call = (path: string, init: RequestInit = {}) => SELF.fetch(BASE + path, { redirect: "manual", ...init });

async function signUp() {
  const res = await call("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `p-${crypto.randomUUID().slice(0, 8)}@example.test`, password: "local-test-password-123", name: "Test person" }) });
  expect(res.status).toBe(200);
  const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
  const me = await (await call("/api/v1/me", { headers: { cookie, origin: BASE } })).json<any>();
  return { cookie, org: me.org_id as string };
}

/** An Agent Auth agent claimed into its person's Personal organization, and a call of `get_identity` with the API's `getMe` answered by `answer`. */
async function claimedAgent() {
  const who = await signUp();
  const host = await generateKeypair();
  const keypair = await generateKeypair();
  const jwt = await signHostJWT({ hostKeypair: host, audience: BASE, agentPublicKey: keypair.publicKey, hostName: "test-host" } as never);
  const res = await call("/api/auth/agent/register", { method: "POST", headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${jwt}` }, body: JSON.stringify({ name: "agent", mode: "delegated", capabilities: capabilitiesFor(e).map((c) => c.name), preferred_method: "device_authorization" }) });
  const registered = await res.json<any>();
  const claimed = await call("/claim", { method: "POST", headers: { "content-type": "application/json", origin: BASE, cookie: who.cookie }, body: JSON.stringify({ agent_id: registered.agent_id, user_code: registered.approval?.user_code, org_id: who.org }) });
  expect(claimed.status).toBe(200);
  return async (answer: () => Response) => {
    const api = { fetch: (request: Request) => (request.method === "GET" && new URL(request.url).pathname === "/v1/me" ? answer() : e.API.fetch(request)) };
    const token = await signAgentJWT({ agentKeypair: keypair, agentId: registered.agent_id, audience: BASE, capabilities: ["get_identity"] });
    const request = new Request(`${BASE}/api/auth/capability/execute`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify({ capability: "get_identity", arguments: {} }) });
    return worker.fetch(request, { ...e, API: api } as never, ctx);
  };
}

const refusal = (status: number, code: string, headers: Record<string, string> = {}) => () => new Response(JSON.stringify({ error: { code, message: code } }), { status, headers: { "content-type": "application/json", ...headers } });

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("an API 429 through Agent Auth's capability execute", () => {
  it("answers 429 with the API's Retry-After and the rate_limited code", async () => {
    const execute = await claimedAgent();
    const limited = await execute(refusal(429, "rate_limited", { "retry-after": "17", "x-other": "1" }));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("17");
    expect(limited.headers.get("x-other")).toBeNull();
    expect(await limited.json<any>()).toMatchObject({ code: "rate_limited", message: "rate_limited" });
    // An HTTP date is kept as sent; no Retry-After, or one that is neither, leaves the answer without one.
    const dated = await execute(refusal(429, "rate_limited", { "retry-after": "Wed, 21 Oct 2026 07:28:00 GMT" }));
    expect([dated.status, dated.headers.get("retry-after")]).toEqual([429, "Wed, 21 Oct 2026 07:28:00 GMT"]);
    for (const headers of [{}, { "retry-after": "1.5" }, { "retry-after": "123456" }]) {
      const res = await execute(refusal(429, "rate_limited", headers as Record<string, string>));
      expect([res.status, res.headers.get("retry-after")], JSON.stringify(headers)).toEqual([429, null]);
      expect((await res.json<any>()).code).toBe("rate_limited");
    }
  });

  it("still fails a status it doesn't map as 500, and keeps Retry-After off every answer but a 429", async () => {
    const execute = await claimedAgent();
    const odd = await execute(refusal(418, "teapot", { "retry-after": "17" }));
    expect([odd.status, odd.headers.get("retry-after")]).toEqual([500, null]);
    const conflict = await execute(refusal(409, "invalid_transition", { "retry-after": "17" }));
    expect([conflict.status, conflict.headers.get("retry-after")]).toEqual([409, null]);
    expect((await conflict.json<any>()).code).toBe("invalid_transition");
  });
});

describe("the capability path's Retry-After", () => {
  it("keeps whole seconds or an HTTP date on a 429 only", () => {
    const answer = (status: number, value: string) => new Response("{}", { status, headers: { "retry-after": value } });
    expect(capabilityRetryAfter(answer(429, "60"))).toBe("60");
    expect(capabilityRetryAfter(answer(429, "Sun, 06 Nov 1994 08:49:37 GMT"))).toBe("Sun, 06 Nov 1994 08:49:37 GMT");
    expect(capabilityRetryAfter(answer(503, "60"))).toBeUndefined();
    for (const odd of ["", "-1", "1.5", "123456", "Sunday, 06-Nov-94 08:49:37 GMT", "Sun, 06 Nov 1994 08:49:37 UTC", "60s"]) expect(capabilityRetryAfter(answer(429, odd)), JSON.stringify(odd)).toBeUndefined();
  });
});
