import { env, runInDurableObject, SELF } from "cloudflare:test";
import { importJWK, SignJWT } from "jose";
import { beforeAll, describe, expect, it } from "vitest";

// An agent's A2A endpoint (M3 step 11): set, delete and status on its Principal, the signing secret shown once, the bearer
// token sealed and write-only, the registration version, and three failures switching it off (ADR 0007, decisions 119,
// 122 and 134).

const BINDINGS = env as any;
let key: any;
type Who = { id: string; kind?: "agent" | "person"; org: string; adminOrgs?: string[]; gen?: number };
const ORG = "org_ep";
const ADMIN: Who = { id: "per_ep_admin", kind: "person", org: ORG, adminOrgs: [ORG] };
const OTHER_ADMIN: Who = { id: "per_ep_other_admin", kind: "person", org: "org_ep_other", adminOrgs: ["org_ep_other"] };
const URL_A = "https://agent.acme.dev/a2a";
const URL_B = "https://other.acme.dev/a2a";
const TOKEN = "tok_live_abc.DEF-123";

async function assertion(who: Who) {
  const now = Math.floor(Date.now() / 1000);
  const isAgent = (who.kind ?? "agent") === "agent";
  // An agent's credential was linked by ADMIN, and a person's membership began at 1: step 12 records who set an endpoint.
  const facts = isAgent ? { gen: who.gen ?? 1, linker: { person: ADMIN.id, since: 1 } } : { orgs: [who.org], admin_orgs: who.adminOrgs ?? [], org_since: { [who.org]: 1 } };
  return new SignJWT({ kind: who.kind ?? "agent", org: who.org, ...facts })
    .setProtectedHeader({ alg: "EdDSA", kid: "test" }).setIssuer("podster-gateway").setSubject(who.id).setAudience("podster-api")
    .setIssuedAt(now).setExpirationTime(now + 60).setJti(crypto.randomUUID()).sign(key);
}

async function api(who: Who, method: string, path: string, body?: unknown) {
  const res = await SELF.fetch(`https://api.internal${path}`, {
    method,
    headers: { "x-podster-assertion": await assertion(who), "content-type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) : null;
  return { status: res.status, body: parsed, code: parsed?.error?.code, text };
}

let counter = 0;
/** A newly registered agent of ORG, so each test starts with no endpoint. */
async function newAgent(): Promise<Who> {
  const agent: Who = { id: `agt_ep_${++counter}_${crypto.randomUUID().slice(0, 8)}`, org: ORG };
  const res = await api(ADMIN, "PUT", `/v1/agents/${agent.id}`, { org_id: ORG, name: agent.id });
  expect(res.status, res.text).toBe(200);
  return agent;
}

const stub = (agent: Who) => BINDINGS.PRINCIPAL.get(BINDINGS.PRINCIPAL.idFromName(agent.id));
const internal = async (agent: Who, path: string, body: unknown = {}) => {
  const res = await stub(agent).fetch(`https://principal.internal${path}`, { method: "POST", body: JSON.stringify(body) });
  return res.json() as Promise<any>;
};
const claim = (agent: Who) => internal(agent, "/internal/a2a-endpoint-claim");
const report = (agent: Who, version: number, ok: boolean, used: Record<string, unknown> = {}) =>
  internal(agent, "/internal/a2a-endpoint-report", { version, ok, ...used });
const storedRow = (agent: Who) => runInDurableObject(stub(agent), (_: any, state: any) => state.storage.sql.exec("SELECT * FROM a2a_endpoint").toArray()[0]);
const set = (agent: Who, body: unknown) => api(agent, "PUT", "/v1/inbox/a2a-endpoint", body);
const status = async (agent: Who) => (await api(agent, "GET", "/v1/inbox/a2a-endpoint")).body;
const principalSql = (agent: Who, query: string, ...args: unknown[]) =>
  runInDurableObject(stub(agent), (_: any, state: any) => state.storage.sql.exec(query, ...args).toArray()) as Promise<any[]>;
const tokenAudit = (agent: Who) => principalSql(agent, "SELECT type, actor_id, version, reason FROM a2a_token_audit ORDER BY seq");
const NEXT = "tok_next_ghi.JKL-456";
const DAY = 24 * 60 * 60 * 1000;

beforeAll(async () => {
  key = await importJWK(JSON.parse(BINDINGS.TEST_SIGNING_JWK), "EdDSA");
  for (const statement of BINDINGS.TEST_D1_SCHEMA.split(";").map((x: string) => x.trim()).filter(Boolean)) await BINDINGS.DB.prepare(statement).run();
});

describe("setting an endpoint", () => {
  it("makes version 1 and shows the signing secret once", async () => {
    const agent = await newAgent();
    const made = await set(agent, { url: URL_A });
    expect(made.status, made.text).toBe(200);
    expect(made.body).toMatchObject({ url: URL_A, version: 1, enabled: true, consecutive_failures: 0, has_token: false });
    expect(made.body.signing_secret).toMatch(/^a2asec_[0-9a-f]{64}$/);
    const read = await status(agent);
    expect(read).toMatchObject({ url: URL_A, version: 1, enabled: true, has_token: false });
    expect(read).not.toHaveProperty("signing_secret");
    const identity = await api(agent, "GET", `/v1/agents/${agent.id}`);
    expect(identity.body.a2a_endpoint).toMatchObject({ url: URL_A, version: 1 });
    expect(identity.text).not.toContain(made.body.signing_secret);
    // Setting it doesn't touch wake.
    expect(identity.body.wake).toBeNull();
  });

  it("refuses every URL wake refuses, and anything but url and token", async () => {
    const agent = await newAgent();
    for (const url of ["http://agent.acme.dev/a2a", "https://10.0.0.1/a2a", "https://agent.acme.dev:8443/a2a", "https://u:p@agent.acme.dev/a2a", "https://podster.dev/a2a", "https://localhost/a2a", "not a url"]) {
      expect((await set(agent, { url })).code, url).toBe("invalid_endpoint_url");
    }
    for (const body of [{}, { url: 7 }, { url: URL_A, extra: 1 }, { url: URL_A, token: "has space" }, { url: URL_A, token: 5 }, { url: URL_A, token: "x".repeat(4097) }, "[]"]) {
      expect((await set(agent, body)).code, JSON.stringify(body)).toBe("invalid_argument");
    }
    expect(await status(agent)).toBeNull();
  });

  it("keeps the version and secret for the same URL, and turns a switched-off endpoint back on", async () => {
    const agent = await newAgent();
    const first = await set(agent, { url: URL_A });
    for (let n = 0; n < 3; n++) await report(agent, 1, false);
    expect(await status(agent)).toMatchObject({ enabled: false, consecutive_failures: 3 });
    const again = await set(agent, { url: URL_A });
    expect(again.body).toMatchObject({ version: 1, enabled: true, consecutive_failures: 0 });
    expect(again.body).not.toHaveProperty("signing_secret");
    expect((await storedRow(agent)).signing_secret).toBe(first.body.signing_secret);
  });

  it("makes a new secret for the same URL on rotate_secret, keeping the version and token", async () => {
    const agent = await newAgent();
    const first = await set(agent, { url: URL_A, token: TOKEN });
    const rotated = await set(agent, { url: URL_A, rotate_secret: true });
    expect(rotated.body).toMatchObject({ version: 1, has_token: true });
    expect(rotated.body.signing_secret).toMatch(/^a2asec_/);
    expect(rotated.body.signing_secret).not.toBe(first.body.signing_secret);
    expect(await claim(agent)).toMatchObject({ version: 1, signing_secret: rotated.body.signing_secret, token: TOKEN });
    expect((await set(agent, { url: URL_A, rotate_secret: false })).body).not.toHaveProperty("signing_secret");
    expect((await set(agent, { url: URL_A, rotate_secret: "yes" })).code).toBe("invalid_argument");
  });

  it("moves the version and makes a new secret for a new URL, or the same one after a delete", async () => {
    const agent = await newAgent();
    const first = await set(agent, { url: URL_A });
    const moved = await set(agent, { url: URL_B });
    expect(moved.body.version).toBe(2);
    expect(moved.body.signing_secret).toBeTruthy();
    expect(moved.body.signing_secret).not.toBe(first.body.signing_secret);
    expect((await api(agent, "DELETE", "/v1/inbox/a2a-endpoint")).body).toEqual({ deleted: true });
    expect(await status(agent)).toBeNull();
    const back = await set(agent, { url: URL_B });
    expect(back.body.version).toBe(3);
    expect(back.body.signing_secret).not.toBe(moved.body.signing_secret);
    // Deleting nothing is fine.
    expect((await api(await newAgent(), "DELETE", "/v1/inbox/a2a-endpoint")).status).toBe(200);
  });
});

describe("the bearer token", () => {
  it("is sealed, never returned, and opened only for a send", async () => {
    const agent = await newAgent();
    const made = await set(agent, { url: URL_A, token: TOKEN });
    expect(made.body).toMatchObject({ has_token: true, token_state: "stored" });
    expect(made.text).not.toContain(TOKEN);
    const row = await storedRow(agent);
    expect(row.token_sealed).toMatch(/^v1:[0-9a-f]+$/);
    expect(row.token_sealed).not.toContain(TOKEN);
    for (const read of [await api(agent, "GET", "/v1/inbox/a2a-endpoint"), await api(agent, "GET", `/v1/agents/${agent.id}`), await api(ADMIN, "GET", `/v1/agents/${agent.id}/a2a-endpoint`)]) {
      expect(read.status).toBe(200);
      expect(read.text).not.toContain(TOKEN);
      expect(read.text).not.toContain(row.token_sealed);
    }
    expect(await claim(agent)).toEqual({
      send: true, agent_id: agent.id, org_id: ORG, generation: 1, url: URL_A, version: 1, signing_secret: made.body.signing_secret, token: TOKEN,
      token_seq: 1, secret_seq: 1, setter: { person: ADMIN.id, org: ORG, since: 1 },
    });
  });

  it("is kept for the same URL unless replaced or cleared, and cleared by a new URL or a delete", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    expect((await set(agent, { url: URL_A })).body.has_token).toBe(true);
    expect((await claim(agent)).token).toBe(TOKEN);
    expect((await set(agent, { url: URL_A, token: "tok_second" })).body.has_token).toBe(true);
    expect((await claim(agent)).token).toBe("tok_second");
    expect((await set(agent, { url: URL_A, token: null })).body.has_token).toBe(false);
    expect((await claim(agent)).token).toBeNull();
    await set(agent, { url: URL_A, token: TOKEN });
    expect((await set(agent, { url: URL_B })).body.has_token).toBe(false);
    expect((await storedRow(agent)).token_sealed).toBeNull();
    await set(agent, { url: URL_B, token: TOKEN });
    await api(agent, "DELETE", "/v1/inbox/a2a-endpoint");
    const row = await storedRow(agent);
    expect([row.url, row.signing_secret, row.token_sealed]).toEqual(["", "", null]);
  });

  it("can't be opened once it's moved to another version or agent", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    const sealed = (await storedRow(agent)).token_sealed;
    // A sealed value copied onto another agent, or kept past a version change, sends nothing.
    const other = await newAgent();
    await set(other, { url: URL_A });
    await runInDurableObject(stub(other), (_: any, state: any) => state.storage.sql.exec("UPDATE a2a_endpoint SET token_sealed = ?", sealed));
    expect(await claim(other)).toEqual({ send: false, reason: "token_unavailable" });
    // The read says so too, so nobody takes a stored token for a working one.
    expect(await status(other)).toMatchObject({ has_token: true, token_state: "unreadable" });
    expect(await status(agent)).toMatchObject({ has_token: true, token_state: "stored" });
    await runInDurableObject(stub(agent), (_: any, state: any) => state.storage.sql.exec("UPDATE a2a_endpoint SET version = version + 1"));
    expect(await claim(agent)).toEqual({ send: false, reason: "token_unavailable" });
  });
});

describe("who may set it", () => {
  it("is the agent or its organization's admin, and nobody else", async () => {
    const agent = await newAgent();
    const path = `/v1/agents/${agent.id}/a2a-endpoint`;
    const made = await api(ADMIN, "PUT", path, { url: URL_A });
    expect(made.status, made.text).toBe(200);
    expect(made.body.signing_secret).toBeTruthy();
    expect((await api(ADMIN, "GET", path)).body).toMatchObject({ url: URL_A, version: 1 });
    expect((await status(agent))).toMatchObject({ url: URL_A });
    const stranger = await newAgent();
    for (const who of [OTHER_ADMIN, stranger]) {
      for (const method of ["GET", "PUT", "DELETE"]) {
        const refused = await api(who, method, path, method === "PUT" ? { url: URL_B } : undefined);
        expect(refused.code, `${who.id} ${method}`).toBe("agent_not_found");
      }
    }
    expect((await api(ADMIN, "DELETE", path)).status).toBe(200);
    expect(await status(agent)).toBeNull();
  });
});

describe("disconnecting", () => {
  it("deletes the endpoint with its secret and token, and nothing can be set until reconnected", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    const off = await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`);
    expect(off.status, off.text).toBe(200);
    const row = await storedRow(agent);
    expect([row.url, row.signing_secret, row.token_sealed, row.enabled]).toEqual(["", "", null, 0]);
    expect((await api(ADMIN, "PUT", `/v1/agents/${agent.id}/a2a-endpoint`, { url: URL_A })).code).toBe("agent_disconnected");
    expect((await claim(agent)).send).toBe(false);
  });
});

describe("reports and claims", () => {
  it("switches off after three failures in a row, and a success resets the count", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A });
    expect(await report(agent, 1, false)).toEqual({ outcome: "counted" });
    expect(await report(agent, 1, false)).toEqual({ outcome: "counted" });
    expect(await report(agent, 1, true)).toEqual({ outcome: "reset" });
    expect((await status(agent)).consecutive_failures).toBe(0);
    for (let n = 0; n < 2; n++) await report(agent, 1, false);
    expect(await report(agent, 1, false)).toEqual({ outcome: "switched_off" });
    expect(await status(agent)).toMatchObject({ enabled: false, consecutive_failures: 3 });
    expect(await claim(agent)).toEqual({ send: false, reason: "switched_off" });
    // Reports after it's off change nothing more.
    expect(await report(agent, 1, true)).toEqual({ outcome: "ignored" });
  });

  it("ignores a report for an older version, so an old URL's failures don't count against a new one", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A });
    await set(agent, { url: URL_B });
    for (let n = 0; n < 3; n++) expect(await report(agent, 1, false)).toEqual({ outcome: "ignored" });
    expect(await status(agent)).toMatchObject({ version: 2, enabled: true, consecutive_failures: 0 });
  });

  it("sends nothing with no endpoint, and refuses a malformed report", async () => {
    const agent = await newAgent();
    expect(await claim(agent)).toEqual({ send: false, reason: "no_endpoint" });
    expect(await report(agent, 1, false)).toEqual({ outcome: "ignored" });
    const bad = await stub(agent).fetch("https://principal.internal/internal/a2a-endpoint-report", { method: "POST", body: JSON.stringify({ version: "1", ok: false }) });
    expect(bad.status).toBe(400);
    await bad.text();
  });
});

describe("a disconnect while a set's body is still arriving", () => {
  /** Sends a PUT straight to the agent's Principal with a body held open, then disconnects it, then finishes the body. */
  async function setDuringDisconnect(agent: Who, path: string, body: unknown) {
    let finish: (() => void) | undefined;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        finish = () => {
          controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
          controller.close();
        };
      },
    });
    const pending = stub(agent).fetch(`https://principal.internal${path}`, {
      method: "PUT",
      headers: { "x-podster-caller": JSON.stringify({ id: agent.id, kind: "agent", org: ORG, gen: 1 }) },
      body: stream,
      duplex: "half",
    } as RequestInit);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const off = await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`);
    expect(off.status, off.text).toBe(200);
    finish?.();
    const res = await pending;
    return { status: res.status, body: (await res.json()) as any };
  }

  it("refuses the endpoint, so nothing survives a reconnect", async () => {
    const agent = await newAgent();
    const res = await setDuringDisconnect(agent, "/v1/inbox/a2a-endpoint", { url: URL_A, token: TOKEN });
    expect(res.body.error?.code).toBe("agent_disconnected");
    expect(await api(ADMIN, "POST", `/v1/agents/${agent.id}/reconnect`)).toMatchObject({ status: 200 });
    // The agent's old credentials ended with the disconnect, so its admin reads.
    expect((await api(ADMIN, "GET", `/v1/agents/${agent.id}/a2a-endpoint`)).body).toBeNull();
    expect(await claim(agent)).toEqual({ send: false, reason: "no_endpoint" });
  });

  it("refuses wake the same way", async () => {
    const agent = await newAgent();
    const res = await setDuringDisconnect(agent, "/v1/inbox/wake", { url: "https://hooks.acme.dev/wake" });
    expect(res.body.error?.code).toBe("agent_disconnected");
    expect(await api(ADMIN, "POST", `/v1/agents/${agent.id}/reconnect`)).toMatchObject({ status: 200 });
    expect((await api(ADMIN, "GET", `/v1/agents/${agent.id}`)).body.wake).toBeNull();
  });
});

describe("rotating the token with an overlap (ruling 122)", () => {
  it("stages a next token beside the current one, sealed under its own binding and never shown", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    const before = Date.now();
    const staged = await set(agent, { url: URL_A, next_token: NEXT });
    expect(staged.status, staged.text).toBe(200);
    expect(staged.body).toMatchObject({ version: 1, has_token: true, token_state: "stored", next_token_state: "stored" });
    expect(staged.body).not.toHaveProperty("signing_secret");
    expect(staged.body.next_expires_at).toBeGreaterThanOrEqual(before + 7 * DAY);
    expect(staged.body.next_expires_at).toBeLessThanOrEqual(Date.now() + 7 * DAY);
    const row = await storedRow(agent);
    expect(row.next_token_sealed).toMatch(/^v1:[0-9a-f]+$/);
    expect(row.next_seq).toBe(1);
    for (const read of [staged, await api(agent, "GET", "/v1/inbox/a2a-endpoint"), await api(agent, "GET", `/v1/agents/${agent.id}`), await api(ADMIN, "GET", `/v1/agents/${agent.id}/a2a-endpoint`)]) {
      expect(read.text).not.toContain(NEXT);
      expect(read.text).not.toContain(TOKEN);
      expect(read.text).not.toContain(row.next_token_sealed);
    }
    // Only the consumer's claim opens it, beside the current one.
    expect(await claim(agent)).toMatchObject({ send: true, token: TOKEN, token_seq: 1, next_token: NEXT, next_seq: 1 });
    // A staged value moved into the current slot doesn't open: its binding is the next token's.
    await principalSql(agent, "UPDATE a2a_endpoint SET token_sealed = next_token_sealed");
    expect(await claim(agent)).toEqual({ send: false, reason: "token_unavailable" });
    expect(await tokenAudit(agent)).toEqual([{ type: "next_set", actor_id: ADMIN.id, version: 1, reason: "explicit" }]);
  });

  it("restages, withdraws, promotes and clears, never holding more than two tokens", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    await set(agent, { url: URL_A, next_token: "tok_first_next" });
    // Staging again replaces the staged one and moves its number.
    await set(agent, { url: URL_A, next_token: NEXT });
    expect(await claim(agent)).toMatchObject({ token: TOKEN, next_token: NEXT, next_seq: 2 });
    // Withdrawn: the current one alone is left.
    expect((await set(agent, { url: URL_A, next_token: null })).body).toMatchObject({ has_token: true, next_token_state: "none", next_expires_at: null });
    expect(await claim(agent)).not.toHaveProperty("next_token");
    // Promoted outright: the staged one is current, sealed again under the current binding, and nothing is staged.
    await set(agent, { url: URL_A, next_token: NEXT });
    const promoted = await set(agent, { url: URL_A, promote_next: true });
    expect(promoted.body).toMatchObject({ has_token: true, token_state: "stored", next_token_state: "none" });
    const after = await claim(agent);
    expect(after).toMatchObject({ token: NEXT, token_seq: 2 });
    expect(after).not.toHaveProperty("next_token");
    expect((await storedRow(agent)).next_token_sealed).toBeNull();
    // token: null clears both.
    await set(agent, { url: URL_A, next_token: "tok_third" });
    expect((await set(agent, { url: URL_A, token: null })).body).toMatchObject({ has_token: false, next_token_state: "none" });
    const cleared = await claim(agent);
    expect(cleared.token).toBeNull();
    expect(cleared).not.toHaveProperty("next_token");
    expect((await tokenAudit(agent)).map((r: any) => `${r.type}:${r.reason}`)).toEqual([
      "next_set:explicit", "next_dropped:replaced", "next_set:explicit", "next_dropped:explicit", "next_set:explicit", "promoted:explicit",
      "next_set:explicit", "next_dropped:cleared",
    ]);
  });

  it("refuses a next token with the current one, with a new registration, and a promotion with nothing staged", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    for (const body of [
      { url: URL_A, token: "tok_new", next_token: NEXT }, { url: URL_A, token: null, next_token: NEXT }, { url: URL_A, token: "tok_new", promote_next: true },
      { url: URL_B, next_token: NEXT }, { url: URL_A, delivery: "nudge", next_token: NEXT }, { url: URL_B, next_token: null },
      { url: URL_A, promote_next: true }, { url: URL_A, next_token: NEXT, promote_next: true }, { url: URL_A, promote_next: "yes" },
      { url: URL_A, next_token: "has space" }, { url: URL_A, next_token: 5 }, { url: URL_A, next_token: "x".repeat(4097) },
    ]) {
      expect((await set(agent, body)).code, JSON.stringify(body)).toBe("invalid_argument");
    }
    // Nothing changed.
    expect(await claim(agent)).toMatchObject({ url: URL_A, version: 1, token: TOKEN });
    expect(await claim(agent)).not.toHaveProperty("next_token");
    // A first registration has nothing to overlap either.
    expect((await set(await newAgent(), { url: URL_A, next_token: NEXT })).code).toBe("invalid_argument");
  });

  it("drops a staged token with a new URL, a direct replace, a delete or a disconnect", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    await set(agent, { url: URL_A, next_token: NEXT });
    expect((await set(agent, { url: URL_B, token: TOKEN })).body).toMatchObject({ version: 2, next_token_state: "none" });
    await set(agent, { url: URL_B, next_token: NEXT });
    expect((await set(agent, { url: URL_B, token: "tok_direct" })).body).toMatchObject({ next_token_state: "none" });
    expect((await claim(agent)).token).toBe("tok_direct");
    await set(agent, { url: URL_B, next_token: NEXT });
    await api(agent, "DELETE", "/v1/inbox/a2a-endpoint");
    expect((await storedRow(agent)).next_token_sealed).toBeNull();
    const again = await set(agent, { url: URL_B, token: TOKEN });
    expect(again.body).toMatchObject({ version: 3, next_token_state: "none" });
    await set(agent, { url: URL_B, next_token: NEXT });
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`)).status).toBe(200);
    const row = await storedRow(agent);
    expect([row.token_sealed, row.next_token_sealed, row.next_expires_at]).toEqual([null, null, null]);
    expect((await tokenAudit(agent)).filter((r: any) => r.type === "next_dropped").map((r: any) => [r.reason, r.actor_id, r.version])).toEqual([
      ["url_changed", ADMIN.id, 1], ["replaced", ADMIN.id, 2], ["deleted", null, 2], ["deleted", null, 3],
    ]);
  });

  it("drops a staged token not promoted within 7 days, on the next claim, read or set, and keeps the current one", async () => {
    for (const step of ["claim", "read", "set"] as const) {
      const agent = await newAgent();
      await set(agent, { url: URL_A, token: TOKEN });
      await set(agent, { url: URL_A, next_token: NEXT });
      await principalSql(agent, "UPDATE a2a_endpoint SET next_expires_at = ?", Date.now() - 1);
      // An expired one is never shown or sent, even before anything drops it.
      expect((await api(agent, "GET", `/v1/agents/${agent.id}`)).body.a2a_endpoint).toMatchObject({ next_token_state: "none", next_expires_at: null });
      if (step === "claim") expect(await claim(agent)).not.toHaveProperty("next_token");
      if (step === "read") expect(await status(agent)).toMatchObject({ next_token_state: "none" });
      if (step === "set") expect((await set(agent, { url: URL_A })).body).toMatchObject({ next_token_state: "none" });
      expect((await storedRow(agent)).next_token_sealed, step).toBeNull();
      expect((await claim(agent)).token).toBe(TOKEN);
      expect((await tokenAudit(agent)).at(-1), step).toEqual({ type: "next_dropped", actor_id: null, version: 1, reason: "expired" });
    }
  });

  it("leaves out a next token that can't be opened, as after a key change, and sends with the current one", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    await set(agent, { url: URL_A, next_token: NEXT });
    // Bound to its number: one that no longer matches is as unreadable as one sealed under another key.
    await principalSql(agent, "UPDATE a2a_endpoint SET next_seq = next_seq + 1");
    expect(await status(agent)).toMatchObject({ token_state: "stored", next_token_state: "unreadable" });
    const claimed = await claim(agent);
    expect(claimed).toMatchObject({ send: true, token: TOKEN });
    expect(claimed).not.toHaveProperty("next_token");
    expect((await set(agent, { url: URL_A, promote_next: true })).code).toBe("token_storage_unavailable");
    expect((await claim(agent)).token).toBe(TOKEN);
  });
});

describe("reports during a rotation (ruling 122)", () => {
  async function rotating() {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    await set(agent, { url: URL_A, next_token: NEXT });
    return agent;
  }
  const usedOf = (c: any, accepted?: string) => ({ token_seq: c.token_seq, next_seq: c.next_seq, ...(accepted ? { accepted } : {}) });

  it("promotes the staged token when a send was accepted with it, in the transaction that counts the report", async () => {
    const agent = await rotating();
    const held = await claim(agent);
    expect(await report(agent, 1, true, usedOf(held, "next"))).toEqual({ outcome: "reset", promoted: true });
    const after = await claim(agent);
    expect(after).toMatchObject({ token: NEXT, token_seq: held.token_seq + 1 });
    expect(after).not.toHaveProperty("next_token");
    expect(await status(agent)).toMatchObject({ token_state: "stored", next_token_state: "none" });
    expect((await tokenAudit(agent)).at(-1)).toEqual({ type: "promoted", actor_id: null, version: 1, reason: "accepted" });
    // A second report of the same accepted send promotes nothing more and counts for nothing.
    expect(await report(agent, 1, false, usedOf(held, "next"))).toEqual({ outcome: "ignored" });
    // Accepted with the current one: nothing is promoted.
    await set(agent, { url: URL_A, next_token: "tok_later" });
    const again = await claim(agent);
    expect(await report(agent, 1, true, usedOf(again, "current"))).toEqual({ outcome: "reset" });
    expect((await claim(agent)).next_token).toBe("tok_later");
  });

  it("doesn't promote a token restaged or withdrawn while the send was in flight", async () => {
    const agent = await rotating();
    const held = await claim(agent);
    await set(agent, { url: URL_A, next_token: "tok_restaged" });
    expect(await report(agent, 1, true, usedOf(held, "next"))).toEqual({ outcome: "ignored" });
    expect(await claim(agent)).toMatchObject({ token: TOKEN, next_token: "tok_restaged" });
    const second = await claim(agent);
    await set(agent, { url: URL_A, next_token: null });
    expect(await report(agent, 1, true, usedOf(second, "next"))).toEqual({ outcome: "ignored" });
    expect((await claim(agent)).token).toBe(TOKEN);
  });

  it("doesn't count an in-flight send with a token replaced since, nor one after a delete or a new URL", async () => {
    const agent = await rotating();
    const held = await claim(agent);
    await set(agent, { url: URL_A, token: "tok_direct" });
    for (let n = 0; n < 3; n++) expect(await report(agent, 1, false, usedOf(held))).toEqual({ outcome: "ignored" });
    expect(await status(agent)).toMatchObject({ enabled: true, consecutive_failures: 0 });
    // Both tries refused is one report, so one failure, for the token in force.
    const now = await claim(agent);
    expect(await report(agent, 1, false, usedOf(now))).toEqual({ outcome: "counted" });
    expect((await status(agent)).consecutive_failures).toBe(1);
    // Deleted, then set again at a new version: a report for the old one finds nothing to promote or count.
    await set(agent, { url: URL_A, next_token: NEXT });
    const before = await claim(agent);
    await api(agent, "DELETE", "/v1/inbox/a2a-endpoint");
    await set(agent, { url: URL_A, token: TOKEN });
    expect(await report(agent, 1, true, usedOf(before, "next"))).toEqual({ outcome: "ignored" });
    expect((await claim(agent)).token).toBe(TOKEN);
  });

  it("refuses a malformed rotation report", async () => {
    const agent = await rotating();
    for (const extra of [{ accepted: "both" }, { token_seq: "1" }, { next_seq: -1 }]) {
      const res = await stub(agent).fetch("https://principal.internal/internal/a2a-endpoint-report", { method: "POST", body: JSON.stringify({ version: 1, ok: true, ...extra }) });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      await res.text();
    }
  });
});

describe("rotating the signing secret with an overlap (ruling 124)", () => {
  const SECRET = /^a2asec_[0-9a-f]{64}$/;
  async function staged() {
    const agent = await newAgent();
    const made = await set(agent, { url: URL_A, token: TOKEN });
    const stage = await set(agent, { url: URL_A, next_secret: "stage" });
    expect(stage.status, stage.text).toBe(200);
    return { agent, current: made.body.signing_secret as string, next: stage.body.next_signing_secret as string, stage };
  }

  it("stages a second secret, shown once and sealed, while the current one keeps signing", async () => {
    const before = Date.now();
    const { agent, current, next, stage } = await staged();
    expect(next).toMatch(SECRET);
    expect(next).not.toBe(current);
    // The current secret isn't shown again, and the registration doesn't move.
    expect(stage.body).not.toHaveProperty("signing_secret");
    expect(stage.body).toMatchObject({ version: 1, token_state: "stored", next_secret_state: "staged", next_secret_answering: false, next_token_state: "none" });
    expect(stage.body.next_secret_expires_at).toBeGreaterThanOrEqual(before + 7 * DAY);
    expect(stage.body.next_secret_expires_at).toBeLessThanOrEqual(Date.now() + 7 * DAY);
    // Never again: no read has it.
    for (const read of [await status(agent), (await api(agent, "GET", `/v1/agents/${agent.id}`)).body.a2a_endpoint]) {
      expect(read).toMatchObject({ next_secret_state: "staged" });
      expect(JSON.stringify(read)).not.toContain(next);
      expect(read).not.toHaveProperty("next_signing_secret");
    }
    const row = await storedRow(agent);
    expect(row.signing_secret).toBe(current);
    expect(row.next_secret_sealed).toMatch(/^v1:[0-9a-f]+$/);
    expect(row.next_secret_sealed).not.toContain(next);
    // The consumer gets both, and signs with the current one.
    expect(await claim(agent)).toMatchObject({ send: true, signing_secret: current, secret_seq: row.secret_seq, next_signing_secret: next, next_secret_seq: 1 });
    expect(await tokenAudit(agent)).toEqual([{ type: "secret_next_set", actor_id: ADMIN.id, version: 1, reason: "explicit" }]);
    // The audit and the logs name no secret.
    expect(JSON.stringify(await principalSql(agent, "SELECT * FROM a2a_token_audit"))).not.toContain(next);
  });

  it("restages, withdraws and promotes, never holding more than two secrets", async () => {
    const { agent, current, next } = await staged();
    const again = (await set(agent, { url: URL_A, next_secret: "stage" })).body;
    expect(again.next_signing_secret).toMatch(SECRET);
    expect(again.next_signing_secret).not.toBe(next);
    expect(await claim(agent)).toMatchObject({ signing_secret: current, next_signing_secret: again.next_signing_secret, next_secret_seq: 2 });
    expect((await set(agent, { url: URL_A, next_secret: "withdraw" })).body).toMatchObject({ next_secret_state: "none", next_secret_expires_at: null });
    expect(await claim(agent)).not.toHaveProperty("next_signing_secret");
    const third = (await set(agent, { url: URL_A, next_secret: "stage" })).body.next_signing_secret;
    const held = await claim(agent);
    const promoted = await set(agent, { url: URL_A, next_secret: "promote" });
    expect(promoted.body).toMatchObject({ version: 1, next_secret_state: "none", token_state: "stored" });
    expect(promoted.body).not.toHaveProperty("signing_secret");
    const after = await claim(agent);
    expect(after).toMatchObject({ signing_secret: third, secret_seq: held.secret_seq + 1, token: TOKEN });
    expect(after).not.toHaveProperty("next_signing_secret");
    expect((await tokenAudit(agent)).map((r: any) => [r.type, r.reason])).toEqual([
      ["secret_next_set", "explicit"], ["secret_next_dropped", "replaced"], ["secret_next_set", "explicit"],
      ["secret_next_dropped", "explicit"], ["secret_next_set", "explicit"], ["secret_promoted", "explicit"],
    ]);
  });

  it("refuses a next secret with another rotation or a new registration, and promote or withdraw with nothing staged", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A });
    for (const asked of ["promote", "withdraw"]) expect((await set(agent, { url: URL_A, next_secret: asked })).code, asked).toBe("invalid_argument");
    for (const body of [
      { url: URL_A, next_secret: "rotate" }, { url: URL_A, next_secret: true },
      { url: URL_A, next_secret: "stage", rotate_secret: true }, { url: URL_A, next_secret: "stage", next_token: NEXT },
      { url: URL_A, next_secret: "stage", next_token: null }, { url: URL_A, next_secret: "stage", promote_next: true },
      { url: URL_B, next_secret: "stage" }, { url: URL_A, next_secret: "stage", delivery: "nudge" },
    ]) expect((await set(agent, body)).code, JSON.stringify(body)).toBe("invalid_argument");
    expect(await status(agent)).toMatchObject({ version: 1, next_secret_state: "none" });
  });

  it("stages one rotation at a time: a token and a secret are never staged together", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    await set(agent, { url: URL_A, next_token: NEXT });
    const pending = await set(agent, { url: URL_A, next_secret: "stage" });
    expect([pending.status, pending.code]).toEqual([409, "rotation_pending"]);
    expect(await status(agent)).toMatchObject({ next_token_state: "stored", next_secret_state: "none" });
    await set(agent, { url: URL_A, next_token: null });
    await set(agent, { url: URL_A, next_secret: "stage" });
    const other = await set(agent, { url: URL_A, next_token: "tok_other" });
    expect([other.status, other.code]).toEqual([409, "rotation_pending"]);
    // Changing the current token, withdrawing a token that isn't staged, or the secret's own withdraw are all still fine.
    expect((await set(agent, { url: URL_A, token: "tok_direct" })).body).toMatchObject({ next_secret_state: "staged" });
    expect((await set(agent, { url: URL_A, next_token: null })).status).toBe(200);
    expect((await set(agent, { url: URL_A, next_secret: "withdraw" })).status).toBe(200);
    expect((await set(agent, { url: URL_A, next_token: NEXT })).body).toMatchObject({ next_token_state: "stored" });
  });

  it("drops a staged secret with rotate_secret, a new URL, a delete or a disconnect", async () => {
    const { agent, next } = await staged();
    const rotated = await set(agent, { url: URL_A, rotate_secret: true });
    expect(rotated.body).toMatchObject({ version: 1, next_secret_state: "none" });
    expect(rotated.body.signing_secret).toMatch(SECRET);
    expect(rotated.body.signing_secret).not.toBe(next);
    expect((await claim(agent)).signing_secret).toBe(rotated.body.signing_secret);
    await set(agent, { url: URL_A, next_secret: "stage" });
    expect((await set(agent, { url: URL_B })).body).toMatchObject({ version: 2, next_secret_state: "none" });
    await set(agent, { url: URL_B, next_secret: "stage" });
    await api(agent, "DELETE", "/v1/inbox/a2a-endpoint");
    expect((await storedRow(agent)).next_secret_sealed).toBeNull();
    await set(agent, { url: URL_B });
    await set(agent, { url: URL_B, next_secret: "stage" });
    expect((await api(ADMIN, "POST", `/v1/agents/${agent.id}/disconnect`)).status).toBe(200);
    const row = await storedRow(agent);
    expect([row.signing_secret, row.next_secret_sealed, row.next_secret_expires_at]).toEqual(["", null, null]);
    expect((await tokenAudit(agent)).filter((r: any) => r.type === "secret_next_dropped").map((r: any) => [r.reason, r.actor_id, r.version])).toEqual([
      ["replaced", ADMIN.id, 1], ["url_changed", ADMIN.id, 1], ["deleted", null, 2], ["deleted", null, 3],
    ]);
  });

  it("drops a staged secret not promoted within 7 days, on the next claim, read or set, and keeps the current one", async () => {
    for (const step of ["claim", "read", "set"] as const) {
      const { agent, current } = await staged();
      await principalSql(agent, "UPDATE a2a_endpoint SET next_secret_expires_at = ?", Date.now() - 1);
      expect((await api(agent, "GET", `/v1/agents/${agent.id}`)).body.a2a_endpoint).toMatchObject({ next_secret_state: "none", next_secret_expires_at: null });
      if (step === "claim") expect(await claim(agent)).not.toHaveProperty("next_signing_secret");
      if (step === "read") expect(await status(agent)).toMatchObject({ next_secret_state: "none" });
      if (step === "set") expect((await set(agent, { url: URL_A })).body).toMatchObject({ next_secret_state: "none" });
      expect((await storedRow(agent)).next_secret_sealed, step).toBeNull();
      expect((await claim(agent)).signing_secret).toBe(current);
      expect((await tokenAudit(agent)).at(-1), step).toEqual({ type: "secret_next_dropped", actor_id: null, version: 1, reason: "expired" });
      // Dropped, never promoted: promoting now has nothing to promote.
      expect((await set(agent, { url: URL_A, next_secret: "promote" })).code).toBe("invalid_argument");
    }
  });

  it("leaves out a staged secret that can't be opened, and can't promote it", async () => {
    const { agent, current } = await staged();
    await principalSql(agent, "UPDATE a2a_endpoint SET next_secret_seq = next_secret_seq + 1");
    expect(await status(agent)).toMatchObject({ next_secret_state: "unreadable" });
    const claimed = await claim(agent);
    expect(claimed).toMatchObject({ send: true, signing_secret: current });
    expect(claimed).not.toHaveProperty("next_signing_secret");
    expect((await set(agent, { url: URL_A, next_secret: "promote" })).code).toBe("token_storage_unavailable");
    expect((await claim(agent)).signing_secret).toBe(current);
  });
});

describe("reports during a secret rotation (ruling 124)", () => {
  async function rotating() {
    const agent = await newAgent();
    const current = (await set(agent, { url: URL_A, token: TOKEN })).body.signing_secret as string;
    const next = (await set(agent, { url: URL_A, next_secret: "stage" })).body.next_signing_secret as string;
    return { agent, current, next };
  }
  const usedOf = (c: any, accepted?: string) => ({ token_seq: c.token_seq, secret_seq: c.secret_seq, next_secret_seq: c.next_secret_seq, ...(accepted ? { accepted } : {}) });

  it("promotes the staged secret when a send was accepted under it, and deletes the old one", async () => {
    const { agent, current, next } = await rotating();
    const held = await claim(agent);
    expect(await report(agent, 1, true, usedOf(held, "next_secret"))).toEqual({ outcome: "reset", secret_promoted: true });
    const after = await claim(agent);
    expect(after).toMatchObject({ signing_secret: next, secret_seq: held.secret_seq + 1, token: TOKEN });
    expect(after).not.toHaveProperty("next_signing_secret");
    expect(JSON.stringify(await storedRow(agent))).not.toContain(current);
    expect(await status(agent)).toMatchObject({ next_secret_state: "none" });
    expect((await tokenAudit(agent)).at(-1)).toEqual({ type: "secret_promoted", actor_id: null, version: 1, reason: "accepted" });
    // The same accepted send reported again promotes nothing and counts for nothing.
    expect(await report(agent, 1, false, usedOf(held, "next_secret"))).toEqual({ outcome: "ignored" });
    // A send still signing with the retired secret, from a claim made before the promotion, counts for nothing.
    for (let n = 0; n < 3; n++) expect(await report(agent, 1, false, usedOf(held))).toEqual({ outcome: "ignored" });
    expect(await status(agent)).toMatchObject({ enabled: true, consecutive_failures: 0 });
  });

  it("doesn't promote a secret restaged or withdrawn while the send was in flight", async () => {
    const { agent, current } = await rotating();
    const held = await claim(agent);
    const restaged = (await set(agent, { url: URL_A, next_secret: "stage" })).body.next_signing_secret;
    expect(await report(agent, 1, true, usedOf(held, "next_secret"))).toEqual({ outcome: "ignored" });
    expect(await claim(agent)).toMatchObject({ signing_secret: current, next_signing_secret: restaged });
    const second = await claim(agent);
    await set(agent, { url: URL_A, next_secret: "withdraw" });
    expect(await report(agent, 1, true, usedOf(second, "next_secret"))).toEqual({ outcome: "ignored" });
    expect((await claim(agent)).signing_secret).toBe(current);
  });

  it("ignores a report for a staged secret once the endpoint changed, and counts both refused as one failure", async () => {
    const { agent } = await rotating();
    const held = await claim(agent);
    expect(await report(agent, 1, false, usedOf(held))).toEqual({ outcome: "counted" });
    expect(await status(agent)).toMatchObject({ consecutive_failures: 1, next_secret_state: "staged" });
    await set(agent, { url: URL_B });
    expect(await report(agent, 1, true, usedOf(held, "next_secret"))).toEqual({ outcome: "ignored" });
    expect(await status(agent)).toMatchObject({ version: 2, next_secret_state: "none" });
  });

  it("refuses a malformed secret report", async () => {
    const { agent } = await rotating();
    for (const extra of [{ accepted: "secret" }, { secret_seq: "1" }, { next_secret_seq: -1 }]) {
      const res = await stub(agent).fetch("https://principal.internal/internal/a2a-endpoint-report", { method: "POST", body: JSON.stringify({ version: 1, ok: true, ...extra }) });
      expect(res.status, JSON.stringify(extra)).toBe(400);
      await res.text();
    }
  });
});

describe("a Principal made before rotation", () => {
  it("adds the rotation columns to an existing row, keeping its token", async () => {
    const agent = await newAgent();
    await set(agent, { url: URL_A, token: TOKEN });
    const old = await storedRow(agent);
    await principalSql(agent, "DROP TABLE a2a_endpoint");
    await principalSql(agent, "DROP TABLE IF EXISTS a2a_token_audit");
    await principalSql(agent, `CREATE TABLE a2a_endpoint (id INTEGER PRIMARY KEY CHECK (id = 1), url TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 0,
      signing_secret TEXT NOT NULL DEFAULT '', token_sealed TEXT, enabled INTEGER NOT NULL DEFAULT 0, consecutive_failures INTEGER NOT NULL DEFAULT 0,
      set_at INTEGER, last_report_at INTEGER, set_by TEXT, set_by_org TEXT, set_by_since INTEGER, delivery TEXT NOT NULL DEFAULT 'offers',
      verified_at INTEGER, challenge TEXT, verify_attempts INTEGER NOT NULL DEFAULT 0, nudge_version INTEGER, nudge_by TEXT,
      nudge_by_org TEXT, nudge_by_since INTEGER, nudge_set_at INTEGER)`);
    await principalSql(agent, `INSERT INTO a2a_endpoint (id, url, version, signing_secret, token_sealed, enabled, set_at, set_by, set_by_org, set_by_since)
      VALUES (1, ?, 1, ?, ?, 1, 1, ?, ?, 1)`, URL_A, old.signing_secret, old.token_sealed, ADMIN.id, ORG);
    // Before any write: read and claim as before.
    expect(await status(agent)).toMatchObject({ token_state: "stored", next_token_state: "none" });
    expect(await claim(agent)).toMatchObject({ send: true, token: TOKEN, token_seq: 0 });
    expect(await report(agent, 1, false, { token_seq: 0 })).toEqual({ outcome: "counted" });
    // The first set adds the columns, and the token stays.
    expect((await set(agent, { url: URL_A, next_token: NEXT })).status).toBe(200);
    expect(await claim(agent)).toMatchObject({ token: TOKEN, token_seq: 0, next_token: NEXT, next_seq: 1 });
  });
});
