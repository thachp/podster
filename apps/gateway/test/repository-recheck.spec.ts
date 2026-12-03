import { env, SELF } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import type { Env } from "../src/index";
import { handleRepositoryRecheck } from "../src/repository-recheck";

// An operator's repository recheck through the gateway (M5 step 7b). Who may, and what the read-back does, are the API's,
// tested in apps/api (repo-readiness.spec.ts and others). This suite's real API has managed repositories off, so it answers
// every recheck as a route that doesn't exist (gateway.spec.ts, review A5); the operator's and a non-operator's answers are
// a stand-in API's here, to show the gateway passes each on as it came.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
const ROOM = `ws_${"a1".repeat(16)}`;
const person = { kind: "person" as const, id: "per_someone", org: "org_x", orgs: ["org_x"], adminOrgs: [], orgSince: {} };

type Asked = { path: string; method: string; key: string | null; body: string; assertion: boolean };
function standIn(status: number, body: unknown, headers: Record<string, string> = {}) {
  const asked: Asked[] = [];
  const api = {
    ...e,
    API: {
      fetch: async (request: Request) => {
        asked.push({ path: new URL(request.url).pathname, method: request.method, key: request.headers.get("idempotency-key"), body: await request.text(), assertion: !!request.headers.get("x-podster-assertion") });
        return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
      },
    },
  } as unknown as Env;
  return { api, asked };
}
const recheck = (ws: string, key: string | null = "recheck-1", method = "POST") => {
  const url = new URL(`${BASE}/api/v1/moderation/repositories/${ws}/recheck`);
  return { request: new Request(url, { method, headers: key ? { "idempotency-key": key } : {} }), url };
};

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("an operator's repository recheck", () => {
  it("forwards an operator's recheck with their identity and idempotency key, and answers what the API answered", async () => {
    const { api, asked } = standIn(200, { status: "ready", reason: null });
    const { request, url } = recheck(ROOM, "recheck-key-7");
    const answer = await handleRepositoryRecheck(request, url, api, person)!;
    expect([answer.status, await answer.json()]).toEqual([200, { status: "ready", reason: null }]);
    expect(asked).toEqual([{ path: `/v1/moderation/repositories/${ROOM}/recheck`, method: "POST", key: "recheck-key-7", body: "{}", assertion: true }]);
  });

  it("gives a non-operator exactly the API's refusal", async () => {
    const refusal = { error: { code: "not_allowed", message: "not_allowed" } };
    const { api, asked } = standIn(403, refusal);
    const { request, url } = recheck(ROOM);
    const answer = await handleRepositoryRecheck(request, url, api, person)!;
    expect([answer.status, await answer.json()]).toEqual([403, refusal]);
    expect(asked).toHaveLength(1);
  });

  it("passes on a missing key for the API to refuse, and a 429's wait", async () => {
    const { api, asked } = standIn(429, { error: { code: "rate_limited", message: "rate_limited" } }, { "retry-after": "30" });
    const { request, url } = recheck(ROOM, null);
    const answer = await handleRepositoryRecheck(request, url, api, person)!;
    expect([answer.status, answer.headers.get("retry-after")]).toEqual([429, "30"]);
    expect(asked[0].key).toBeNull();
  });

  it.each(["ws_1", `ws_${"A1".repeat(16)}`, `org_${"a1".repeat(16)}`, `ws_${"a1".repeat(16)}0`, "ws_.."])("refuses %s as a room ID with 400, asking the API nothing", async (ws) => {
    const { api, asked } = standIn(200, { status: "ready", reason: null });
    const { request, url } = recheck(ws);
    const answer = await handleRepositoryRecheck(request, url, api, person)!;
    expect([answer.status, (await answer.json<any>()).error.code]).toEqual([400, "invalid_argument"]);
    expect(asked).toEqual([]);
  });

  it("leaves other methods and paths to the rest of the gateway", () => {
    const { api } = standIn(200, {});
    for (const [path, method] of [[`/api/v1/moderation/repositories/${ROOM}/recheck`, "GET"], [`/api/v1/moderation/repositories/${ROOM}/recheck/x`, "POST"], [`/api/v1/moderation/organizations/org_x/restore`, "POST"]]) {
      const url = new URL(BASE + path);
      expect(handleRepositoryRecheck(new Request(url, { method }), url, api, person), `${method} ${path}`).toBeNull();
    }
  });

  it("is reached through the session's dashboard route, which refuses a malformed room ID before the API", async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/sign-up/email`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `recheck-${crypto.randomUUID()}@example.test`, password: "local-test-password-123", name: "Test person" }) });
    expect(res.status).toBe(200);
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
    const send = (ws: string) => SELF.fetch(`${BASE}/api/v1/moderation/repositories/${ws}/recheck`, { method: "POST", headers: { cookie, origin: BASE, "content-type": "application/json", "idempotency-key": crypto.randomUUID() }, body: "{}" });
    const bad = await send("ws_1");
    expect([bad.status, (await bad.json<any>()).error.code]).toEqual([400, "invalid_argument"]);
    // A well-formed one reaches the real API, which, with managed repositories off here, answers as a missing route.
    const good = await send(ROOM);
    expect([good.status, (await good.json<any>()).error.code]).toEqual([404, "not_found"]);
    // And a session request from another origin is refused before either.
    const cross = await SELF.fetch(`${BASE}/api/v1/moderation/repositories/${ROOM}/recheck`, { method: "POST", headers: { cookie, origin: "https://elsewhere.test", "idempotency-key": "k" }, body: "{}" });
    expect(cross.status).toBe(403);
  });
});
