import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

// Issue 724: the gateway spends each Agent Auth host token that reaches a route with an effect here, before the plugin
// acts on it, so a captured host token can't be replayed. These tests sign as the gateway would.

const BINDINGS = env as any;
const OBJECT = "host-tokens";
let key: any;

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
});

const now = () => Math.floor(Date.now() / 1000);
const hex = () => [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");

async function spendAssertion(claims: Record<string, unknown>) {
  const at = now();
  return new SignJWT({ kind: "host_token_spend", ...claims })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setAudience("podster-api")
    .setIssuedAt(at).setExpirationTime(at + 60).setJti(crypto.randomUUID()).sign(key);
}

async function spend(tokenKey: string, tokenExp = now() + 90, assertion?: string) {
  const res = await SELF.fetch("https://api.internal/v1/host-tokens/spend", {
    method: "POST",
    headers: { "x-podster-assertion": assertion ?? (await spendAssertion({ token_key: tokenKey, token_exp: tokenExp })) },
  });
  const body = await res.json<any>();
  return { status: res.status, code: body?.error?.code, body };
}

const records = () =>
  runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(OBJECT)), (_: any, state: any) =>
    state.storage.sql.exec("SELECT key, expires_at FROM seen_host_jti ORDER BY key").toArray().map((r: any) => ({ ...r })));

describe("host token replay", () => {
  it("spends a fresh token, and refuses the same one again with jwt_replay", async () => {
    const token = hex();
    expect(await spend(token)).toMatchObject({ status: 200, body: { spent: true } });
    const again = await spend(token);
    expect(again.status).toBe(401);
    expect(again.code).toBe("jwt_replay");
    // Another token is its own.
    expect((await spend(hex())).status).toBe(200);
  });

  it("spends a token once, even when it's sent concurrently", async () => {
    const token = hex();
    const results = await Promise.all(Array.from({ length: 8 }, () => spend(token)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401 && r.code === "jwt_replay")).toHaveLength(7);
  });

  it("keeps each record only until the token's own bound, and clears the expired ones", async () => {
    const [kept, gone] = [hex(), hex()];
    const exp = now() + 90;
    expect((await spend(kept, exp)).status).toBe(200);
    expect((await records()).find((r: any) => r.key === kept)?.expires_at).toBe(exp);
    // A record whose token the plugin no longer accepts goes at the next spend, and the key could be spent again.
    await runInDurableObject(BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(OBJECT)), (_: any, state: any) =>
      void state.storage.sql.exec("INSERT INTO seen_host_jti (key, expires_at) VALUES (?, ?)", gone, now() - 1));
    expect((await spend(hex())).status).toBe(200);
    const left = (await records()).map((r: any) => r.key);
    expect(left).toContain(kept);
    expect(left).not.toContain(gone);
    expect((await spend(gone)).status).toBe(200);
    // No record outlives the bound the assertion allows: two minutes.
    expect((await records()).every((r: any) => r.expires_at <= now() + 120)).toBe(true);
  });

  it("refuses a record longer than the bound, a malformed key, and any other assertion, spending nothing", async () => {
    const token = hex();
    expect((await spend(token, now() + 600)).code).toBe("invalid_assertion");
    expect((await spend("AB".repeat(32))).code).toBe("invalid_assertion");
    expect((await spend(token, now() - 1)).code).toBe("invalid_assertion");
    const person = await new SignJWT({ kind: "person", org: "org_x", orgs: ["org_x"], admin_orgs: [], org_since: {} })
      .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject("per_x").setAudience("podster-api")
      .setIssuedAt(now()).setExpirationTime(now() + 60).setJti(crypto.randomUUID()).sign(key);
    expect((await spend(token, undefined, person)).code).toBe("invalid_assertion");
    expect((await records()).some((r: any) => r.key === token)).toBe(false);
    // A GET is no route at all.
    const get = await SELF.fetch("https://api.internal/v1/host-tokens/spend", { headers: { "x-podster-assertion": await spendAssertion({ token_key: token, token_exp: now() + 90 }) } });
    expect(get.status).not.toBe(200);
    expect((await spend(token)).status).toBe(200);
  });
});
