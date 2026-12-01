import { generateKeypair, signHostJWT } from "@auth/agent";
import { env, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { allowedPassthrough, hostTokenSpend, spendHostToken, type Env } from "../src/index";

// Issue 724: a host JWT on agent registration is spent in the API's host token object before the plugin acts on it, so a
// captured one can't register again within its 60 seconds. The plugin's own guard lasts one request here. The API's own
// record and its bounds are in apps/api/test/host-tokens.spec.ts; this drives registration through the real API.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

const register = (jwt: string) =>
  SELF.fetch(`${BASE}/api/auth/agent/register`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, authorization: `Bearer ${jwt}` },
    body: JSON.stringify({ name: "agent", mode: "delegated", capabilities: ["get_identity"], preferred_method: "device_authorization" }),
  });
const agentsOfHost = async (hostId: string) => (await e.DB.prepare("SELECT COUNT(*) AS n FROM agent WHERE hostId = ?").bind(hostId).first<{ n: number }>())?.n;
const now = () => Math.floor(Date.now() / 1000);

describe("host token replay on registration", () => {
  it("registers with a fresh host token, and refuses the same token again with jwt_replay, registering nothing more", async () => {
    const [host, agentKey] = [await generateKeypair(), await generateKeypair()];
    const jwt = await signHostJWT({ hostKeypair: host, audience: BASE, agentPublicKey: agentKey.publicKey, hostName: "test-host" } as never);
    const first = await register(jwt);
    expect(first.status).toBe(200);
    const { host_id: hostId } = await first.json<any>();
    const again = await register(jwt);
    expect(again.status).toBe(401);
    expect((await again.json<any>()).error.code).toBe("jwt_replay");
    expect(await agentsOfHost(hostId)).toBe(1);
    // A fresh token from the same host, for another agent, still registers.
    const next = await generateKeypair();
    expect((await register(await signHostJWT({ hostKeypair: host, audience: BASE, agentPublicKey: next.publicKey, hostName: "test-host" } as never))).status).toBe(200);
    expect(await agentsOfHost(hostId)).toBe(2);
  });

  it("lets one of several concurrent copies through, and refuses the rest", async () => {
    const [host, agentKey] = [await generateKeypair(), await generateKeypair()];
    const jwt = await signHostJWT({ hostKeypair: host, audience: BASE, agentPublicKey: agentKey.publicKey, hostName: "test-host" } as never);
    const results = await Promise.all(Array.from({ length: 5 }, () => register(jwt)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const refused = results.filter((r) => r.status === 401);
    expect(refused).toHaveLength(4);
    for (const r of refused) expect((await r.json<any>()).error.code).toBe("jwt_replay");
  });

  it("refuses a host token with no ID or no issue time, which couldn't be tracked, before the plugin reads it", async () => {
    const [host, agentKey] = [await generateKeypair(), await generateKeypair()];
    const key = await importJWK(host.privateKey as never, "EdDSA");
    const sign = (omit: "jti" | "iat") => {
      let jwt = new SignJWT({ host_public_key: host.publicKey, agent_public_key: agentKey.publicKey, host_name: "test-host" })
        .setProtectedHeader({ alg: "EdDSA", typ: "host+jwt" }).setIssuer(host.publicKey.kid ?? "dynamic").setAudience(BASE).setExpirationTime(now() + 60);
      if (omit !== "jti") jwt = jwt.setJti(crypto.randomUUID());
      if (omit !== "iat") jwt = jwt.setIssuedAt(now());
      return jwt.sign(key);
    };
    for (const omit of ["jti", "iat"] as const) {
      const res = await register(await sign(omit));
      expect(res.status, omit).toBe(401);
      expect((await res.json<any>()).error.code, omit).toBe("invalid_jwt");
    }
  });

  it("keeps each record no longer than the plugin accepts the token, with a margin, and keys it by issuer and ID", async () => {
    const t = now();
    const b64 = (v: unknown) => btoa(JSON.stringify(v)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const token = (claims: object) => `Bearer ${b64({ alg: "EdDSA", typ: "host+jwt" })}.${b64(claims)}.sig`;
    const fresh = await hostTokenSpend(token({ iss: "h1", jti: "j1", iat: t }), t);
    expect(fresh?.expiresAt).toBe(t + 90);
    expect(fresh?.key).toMatch(/^[0-9a-f]{64}$/);
    // An issue time in the future can't push the record out: the plugin refuses such a token anyway.
    expect((await hostTokenSpend(token({ iss: "h1", jti: "j1", iat: t + 1_000 }), t))?.expiresAt).toBe(t + 90);
    // An older token's record goes sooner, as the plugin stops accepting it sooner.
    expect((await hostTokenSpend(token({ iss: "h1", jti: "j1", iat: t - 50 }), t))?.expiresAt).toBe(t + 40);
    // The same ID from another issuer is another token; a long issuer or ID still makes a key of the same size.
    expect((await hostTokenSpend(token({ iss: "h2", jti: "j1", iat: t }), t))?.key).not.toBe(fresh?.key);
    expect((await hostTokenSpend(token({ iss: "h".repeat(5_000), jti: "j".repeat(5_000), iat: t }), t))?.key).toMatch(/^[0-9a-f]{64}$/);
    // A token older than the plugin accepts is refused here, with nothing to record.
    expect(await hostTokenSpend(token({ iss: "h1", jti: "j1", iat: t - 100 }), t)).toBeNull();
    for (const claims of [{ iss: "h1", iat: t }, { iss: "h1", jti: "", iat: t }, { iss: "h1", jti: "j1" }, { iss: "h1", jti: "j1", iat: "soon" }]) {
      expect(await hostTokenSpend(token(claims), t)).toBeNull();
    }
    expect(await hostTokenSpend("Bearer junk", t)).toBeNull();
  });

  it("fails closed when the API doesn't answer", async () => {
    const down = { ...e, API: { fetch: async () => { throw new Error("down"); } } } as unknown as Env;
    const refused = await spendHostToken(down, { key: "ab".repeat(32), expiresAt: now() + 90 });
    expect(refused?.status).toBe(502);
    expect((await refused!.json<any>()).error.code).toBe("upstream_unavailable");
    const odd = { ...e, API: { fetch: async () => new Response("{}", { status: 500 }) } } as unknown as Env;
    expect((await spendHostToken(odd, { key: "ab".repeat(32), expiresAt: now() + 90 }))?.status).toBe(502);
  });

  it("never passes a signed-in person's request on to the spend route, or anything under it", async () => {
    const res = await SELF.fetch(`${BASE}/api/auth/sign-up/email`, { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `p-${crypto.randomUUID().slice(0, 8)}@example.test`, password: "local-test-password-123", name: "Test person" }) });
    expect(res.status).toBe(200);
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
    for (const [method, path] of [["POST", "/v1/host-tokens/spend"], ["GET", "/v1/host-tokens/spend"], ["POST", "/v1/host-tokens"], ["POST", "/v1/host-tokens/x/y"]]) {
      const refused = await SELF.fetch(`${BASE}/api${path}`, { method, headers: { cookie, origin: BASE, "content-type": "application/json" }, body: method === "POST" ? "{}" : undefined });
      expect(refused.status, `${method} ${path}`).toBe(404);
      expect((await refused.json<any>()).error.code, `${method} ${path}`).toBe("not_found");
    }
    expect(allowedPassthrough("/v1/host-tokens/spend")).toBe(false);
    expect(allowedPassthrough("/v1/host-tokens")).toBe(false);
  });
});
