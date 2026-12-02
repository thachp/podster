import { env, SELF } from "cloudflare:test";
import { decodeJwt } from "jose";
import { beforeAll, describe, expect, it } from "vitest";
import { mintAssertion, type Identity } from "../src/assertion";
import { allowedPassthrough, type Env } from "../src/index";
import { handleUpstreamApi, handleUpstreamCallback, UPSTREAM_STATE_SECONDS, UPSTREAM_TOKEN_SECONDS, type UpstreamSession } from "../src/upstream";

// "Use my GitHub repository" (issue 741, EXISTING-REPO.md sections 3, 8 and 9), slice E4: the gateway's setup flow. It
// authenticates and translates, and decides nothing about a room. GitHub is stubbed here: no real upstream App exists yet.

const BASE = "https://gateway.test";
const e = env as unknown as Env & { TEST_DIRECTORY_SCHEMA: string; TEST_AUTH_SCHEMA: string; TEST_API_SCHEMA: string; TEST_GATEWAY_SOURCES: string; TEST_WRANGLER: string; API_DB: D1Database };
const statements = (sql: string) => sql.split(";").map((s) => s.trim()).filter(Boolean);
let counter = 0;
const unique = (prefix: string) => `${prefix}-${++counter}-${crypto.randomUUID().slice(0, 8)}`;

const TOKEN = "ghu_stubbed_person_token_0001";
const OTHER_TOKEN = "ghu_stubbed_other_person_0002";
const MINE = 111;
const NOT_MINE = 222;
const T0 = 1_900_000_000_000;

type Repo = { id: number; full_name: string; private: boolean; visibility?: string; default_branch: string; size: number; archived: boolean; fork: boolean };
const repo = (id: number, over: Partial<Repo> = {}): Repo => ({ id, full_name: `acme/repo-${id}`, private: false, visibility: "public", default_branch: "main", size: 120, archived: false, fork: false, ...over });

/** GitHub, stubbed: the OAuth exchange, `GET /user/installations` and one installation's repositories for the person. */
function github({ repos = [repo(1)], total = undefined as number | undefined, installations = { [TOKEN]: [MINE], [OTHER_TOKEN]: [NOT_MINE] } as Record<string, number[]>, exchange = TOKEN as string | null } = {}) {
  const seen: { method: string; url: string; authorization: string | null; body?: string }[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = request.method === "POST" ? new TextDecoder().decode(await request.arrayBuffer()) : undefined;
    seen.push({ method: request.method, url: request.url, authorization: request.headers.get("authorization"), body });
    if (url.origin === "https://github.com" && url.pathname === "/login/oauth/access_token" && request.method === "POST") {
      const sent = Object.fromEntries(new URLSearchParams(body));
      if (sent.client_id !== "upstream-client" || sent.client_secret !== "upstream-secret" || sent.code !== "good-code" || !exchange) return Response.json({ error: "bad_verification_code" });
      return Response.json({ access_token: exchange, token_type: "bearer", expires_in: 28800 });
    }
    if (url.origin !== "https://api.github.com") return new Response("not stubbed", { status: 599 });
    const token = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    if (!(token in installations)) return Response.json({ message: "Bad credentials" }, { status: 401 });
    if (url.pathname === "/user/installations") {
      const page = Number(url.searchParams.get("page") ?? "1");
      const per = Number(url.searchParams.get("per_page") ?? "30");
      const all = installations[token].map((id) => ({ id, app_id: 9, account: { login: `acct-${id}`, id: id * 10, type: "Organization" }, access_tokens_url: "https://api.github.com/x", permissions: { contents: "read" } }));
      return Response.json({ total_count: all.length, installations: all.slice((page - 1) * per, page * per) });
    }
    const listed = url.pathname.match(/^\/user\/installations\/(\d+)\/repositories$/);
    if (listed && installations[token].includes(Number(listed[1]))) {
      const page = Number(url.searchParams.get("page") ?? "1");
      const per = Number(url.searchParams.get("per_page") ?? "30");
      return Response.json({ total_count: total ?? repos.length, repositories: repos.slice((page - 1) * per, page * per) });
    }
    return Response.json({ message: "Not Found" }, { status: 404 });
  }) as typeof fetch;
  return { fetcher, seen };
}

const on = (over: Partial<Env> = {}): Env => ({ ...e, EXISTING_REPOSITORIES: "true", UPSTREAM_APP_CLIENT_ID: "upstream-client", UPSTREAM_APP_CLIENT_SECRET: "upstream-secret", UPSTREAM_APP_SLUG: "podster-test-upstream", ...over });
const who = (): UpstreamSession => ({ session: unique("ses"), user: unique("usr") });
const person = (user: string): Extract<Identity, { kind: "person" }> => ({ kind: "person", id: `per_${user}`, org: "org_test", orgs: ["org_test"], adminOrgs: ["org_test"], orgSince: { org_test: 1 } });
const get = (path: string) => new Request(BASE + path, { method: "GET" });
const post = (path: string, body?: unknown, headers: Record<string, string> = {}) => new Request(BASE + path, { method: "POST", headers: { origin: BASE, "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });

async function api(request: Request, environment: Env, session: UpstreamSession, deps: Parameters<typeof handleUpstreamApi>[5] = {}) {
  const response = await handleUpstreamApi(request, new URL(request.url), environment, session, person(session.user), deps);
  if (!response) return { status: 0, body: null as any, code: undefined as string | undefined };
  const body = await response.json<any>();
  return { status: response.status, body, code: body?.error?.code as string | undefined };
}
async function callback(query: Record<string, string>, environment: Env, session: UpstreamSession | null, deps: Parameters<typeof handleUpstreamCallback>[4] = {}) {
  const request = get(`/github/upstream/callback?${new URLSearchParams(query)}`);
  return handleUpstreamCallback(request, new URL(request.url), environment, session, deps);
}
/** The install link's `state`, as the web would send the person to GitHub with it. */
async function started(environment: Env, session: UpstreamSession, deps: Parameters<typeof handleUpstreamApi>[5] = {}) {
  const res = await api(post("/api/github/upstream/install"), environment, session, deps);
  expect(res.status).toBe(200);
  const link = new URL(res.body.url);
  expect(`${link.origin}${link.pathname}`).toBe("https://github.com/apps/podster-test-upstream/installations/new");
  expect([...link.searchParams.keys()]).toEqual(["state"]);
  return link.searchParams.get("state")!;
}
/** A person who came back from GitHub with a sealed token. */
async function connected(environment: Env, session: UpstreamSession, deps: Parameters<typeof handleUpstreamApi>[5] = {}) {
  const state = await started(environment, session, deps);
  const back = await callback({ installation_id: String(MINE), setup_action: "install", code: "good-code", state }, environment, session, deps);
  expect(back?.headers.get("location")).toBe(`${BASE}/workrooms/new?github=connected`);
}

beforeAll(async () => {
  for (const sql of statements(e.TEST_AUTH_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_DIRECTORY_SCHEMA)) await e.DB.prepare(sql).run();
  for (const sql of statements(e.TEST_API_SCHEMA)) await e.API_DB.prepare(sql).run();
});

describe("existing repositories behind EXISTING_REPOSITORIES", () => {
  it("answers each route as one that doesn't exist while the switch is off, as it is by default", async () => {
    const res = await SELF.fetch(BASE + "/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `${unique("p")}@example.test`, password: "local-test-password-123", name: "Test person" }) });
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
    const call = (method: string, path: string, body?: unknown) => SELF.fetch(BASE + path, { method, redirect: "manual", headers: { cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k") }, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const [method, path, body] of [
      ["GET", `/github/upstream/callback?installation_id=${MINE}&setup_action=install&code=good-code&state=x`],
      ["POST", "/api/github/upstream/install"],
      ["GET", `/api/github/upstream/repositories?installation=${MINE}`],
      ["GET", "/api/github/upstream/installations"],
      ["POST", "/api/workspaces/ws_1/repository/link", { upstream_repo_id: 1, installation_id: MINE }],
    ] as const) {
      const answer = await call(method, path, body);
      expect([answer.status, (await answer.json<any>()).error?.code], path).toEqual([404, "not_found"]);
    }
    // Directly, with the switch set to anything but exactly "true".
    for (const value of [undefined, "", "TRUE", "1", "yes"]) {
      const off = on({ EXISTING_REPOSITORIES: value });
      expect((await api(post("/api/github/upstream/install"), off, who())).status, String(value)).toBe(404);
      expect((await callback({ code: "good-code", state: "x" }, off, who()))?.status, String(value)).toBe(404);
    }
  });

  it("is switched on for staging only in the Worker's configuration (question 11, for E10)", () => {
    // The architect decided question 11 on 2026-11-30: on for staging once E1 to E9 merged and E10's plan was reviewed.
    // The top level, which these tests run on, stays off. This reads the file: a variable set by hand wouldn't show here.
    const config = JSON.parse(e.TEST_WRANGLER.replace(/^\s*\/\/.*$/gm, ""));
    expect(config.vars?.EXISTING_REPOSITORIES).toBeUndefined();
    expect(Object.keys(config.env ?? {})).toContain("staging");
    for (const [name, environment] of Object.entries<any>(config.env ?? {})) expect(environment.vars?.EXISTING_REPOSITORIES, name).toBe(name === "staging" ? "true" : undefined);
    expect(e.TEST_WRANGLER.match(/"EXISTING_REPOSITORIES"\s*:/g)).toHaveLength(1);
    expect(e.EXISTING_REPOSITORIES).toBeUndefined();
  });

  it("leaves every other path to the rest of the gateway", async () => {
    expect(await handleUpstreamApi(get("/api/v1/me"), new URL(BASE + "/api/v1/me"), on(), who(), person("u"))).toBeNull();
    expect(await handleUpstreamCallback(get("/github/other"), new URL(BASE + "/github/other"), on(), who())).toBeNull();
  });
});

describe("the dashboard passthrough never reaches the link command", () => {
  it("refuses the link path, and still passes the room's other repository paths", async () => {
    for (const path of ["/v1/workspaces/ws_1/repository/link", "/v1/workspaces/ws_1/repository/link/", "/v1/workspaces/ws_1/repository/link/x"]) expect(allowedPassthrough(path), path).toBe(false);
    for (const path of ["/v1/workspaces/ws_1/repository", "/v1/workspaces/ws_1/repository/request", "/v1/workspaces/ws_1/repository/links"]) expect(allowedPassthrough(path), path).toBe(true);
  });

  it("answers the passthrough's link path not_found for a signed-in person", async () => {
    const res = await SELF.fetch(BASE + "/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json", origin: BASE }, body: JSON.stringify({ email: `${unique("p")}@example.test`, password: "local-test-password-123", name: "Test person" }) });
    const cookie = (res.headers.get("set-cookie") ?? "").split(";")[0];
    const answer = await SELF.fetch(BASE + "/api/v1/workspaces/ws_1/repository/link", { method: "POST", headers: { cookie, origin: BASE, "content-type": "application/json", "idempotency-key": unique("k") }, body: JSON.stringify({ upstream_repo_id: 1, installation_id: MINE }) });
    expect([answer.status, (await answer.json<any>()).error?.code]).toEqual([404, "not_found"]);
  });
});

describe("the assertion's upstream_link", () => {
  it("is signed only when the identity carries it, as exactly the two IDs", async () => {
    const plain = decodeJwt(await mintAssertion(person("u1"), e.ASSERTION_SIGNING_JWK));
    expect(plain.upstream_link).toBeUndefined();
    const linked = decodeJwt(await mintAssertion({ ...person("u1"), upstreamLink: { installation_id: MINE, upstream_repo_id: 7 } }, e.ASSERTION_SIGNING_JWK));
    expect(linked.upstream_link).toEqual({ installation_id: MINE, upstream_repo_id: 7 });
  });
});

describe("starting the install", () => {
  it("binds a single-use state to the session and links to the upstream App's install page", async () => {
    const session = who();
    const a = await started(on(), session);
    const b = await started(on(), session);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("is unavailable while the upstream App isn't configured", async () => {
    for (const missing of ["UPSTREAM_APP_SLUG", "UPSTREAM_APP_CLIENT_ID", "UPSTREAM_APP_CLIENT_SECRET"] as const) {
      const res = await api(post("/api/github/upstream/install"), on({ [missing]: undefined }), who());
      expect([res.status, res.code], missing).toEqual([503, "upstream_unavailable"]);
    }
  });

  it("is a POST only", async () => {
    expect((await api(get("/api/github/upstream/install"), on(), who())).status).toBe(405);
  });
});

describe("GitHub's callback", () => {
  const outcome = (response: Response | null) => new URL(response!.headers.get("location")!).searchParams.get("github");

  it("keeps the person's token, sealed, only after a state from this session and an installation their token lists", async () => {
    const session = who();
    const { fetcher, seen } = github();
    const state = await started(on(), session);
    const back = await callback({ installation_id: String(MINE), setup_action: "install", code: "good-code", state }, on(), session, { github: fetcher });
    expect(back!.status).toBe(302);
    // Only an outcome word: never the code, the state, the token or the installation.
    expect(back!.headers.get("location")).toBe(`${BASE}/workrooms/new?github=connected`);
    expect(seen.map((s) => `${s.method} ${new URL(s.url).origin}${new URL(s.url).pathname}`)).toEqual(["POST https://github.com/login/oauth/access_token", "GET https://api.github.com/user/installations"]);
    expect(seen[1].authorization).toBe(`Bearer ${TOKEN}`);
    // It's sealed: nothing stored under the gateway's keys holds the token or the session in the clear.
    const stored = await e.OAUTH_KV.list({ prefix: "upstream-" });
    expect(stored.keys.length).toBeGreaterThan(0);
    for (const { name } of stored.keys) {
      expect(name).not.toContain(session.session);
      const value = (await e.OAUTH_KV.get(name)) ?? "";
      expect(value).not.toContain(TOKEN);
      expect(value).not.toContain(session.session);
    }
    // The picker can now use it.
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: fetcher })).status).toBe(200);
    // The state was single-use.
    const again = await callback({ installation_id: String(MINE), setup_action: "install", code: "good-code", state }, on(), session, { github: fetcher });
    expect(outcome(again)).toBe("refused");
  });

  it("trusts nothing in the URL: an installation the person's token doesn't list keeps nothing", async () => {
    const session = who();
    const { fetcher } = github();
    const state = await started(on(), session);
    const back = await callback({ installation_id: String(NOT_MINE), setup_action: "install", code: "good-code", state }, on(), session, { github: fetcher });
    expect(outcome(back)).toBe("refused");
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: fetcher })).code).toBe("upstream_authorization_required");
  });

  it("refuses a state from another session, an unknown one, an old one, or none, before reading anything from GitHub", async () => {
    const mine = who();
    const { fetcher, seen } = github();
    const theirs = await started(on(), who());
    const old = await started(on(), mine, { now: () => T0 });
    const cases: [Record<string, string>, UpstreamSession | null, number][] = [
      [{ state: theirs }, mine, T0],
      [{ state: "made-up-state" }, mine, T0],
      [{}, mine, T0],
      [{ state: old }, mine, T0 + (UPSTREAM_STATE_SECONDS + 1) * 1000],
      [{ state: await started(on(), mine) }, null, T0],
    ];
    for (const [query, session, now] of cases) {
      const back = await callback({ installation_id: String(MINE), setup_action: "install", code: "good-code", ...query }, on(), session, { github: fetcher, now: () => now });
      expect([back!.status, outcome(back)], JSON.stringify(query)).toEqual([302, "refused"]);
    }
    expect(seen).toEqual([]);
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), mine, { github: fetcher })).code).toBe("upstream_authorization_required");
  });

  it("keeps nothing when GitHub sent no code, or the install waits on the organization's owner", async () => {
    const session = who();
    const { fetcher, seen } = github();
    expect(outcome(await callback({ state: await started(on(), session) }, on(), session, { github: fetcher }))).toBe("cancelled");
    expect(outcome(await callback({ setup_action: "request", code: "good-code", state: await started(on(), session) }, on(), session, { github: fetcher }))).toBe("requested");
    // A request for the organization's owner's approval often comes back with no code at all: it's still `requested`.
    expect(outcome(await callback({ setup_action: "request", state: await started(on(), session) }, on(), session, { github: fetcher }))).toBe("requested");
    expect(seen).toEqual([]);
  });

  it("keeps nothing when the code doesn't exchange, or there's no installation to check", async () => {
    const session = who();
    const { fetcher } = github({ exchange: null });
    expect(outcome(await callback({ installation_id: String(MINE), code: "good-code", state: await started(on(), session) }, on(), session, { github: fetcher }))).toBe("refused");
    expect(outcome(await callback({ code: "good-code", state: await started(on(), session) }, on(), session, { github: github().fetcher }))).toBe("refused");
    expect(outcome(await callback({ installation_id: "not-a-number", code: "good-code", state: await started(on(), session) }, on(), session, { github: github().fetcher }))).toBe("refused");
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: github().fetcher })).code).toBe("upstream_authorization_required");
  });

  it("returns to the application host's Start a workroom", async () => {
    const session = who();
    const environment = on({ BASE_URL: "https://app.test" });
    const state = await started(environment, session);
    const back = await callback({ installation_id: String(MINE), code: "good-code", state }, environment, session, { github: github().fetcher });
    expect(back!.headers.get("location")).toBe("https://app.test/workrooms/new?github=connected");
  });
});

describe("the picker's read", () => {
  it("lists the installation's repositories for the person, each by GitHub's ID, and says which can't be picked and why", async () => {
    const session = who();
    const repos = [
      repo(1),
      repo(2, { private: true, visibility: "private" }),
      repo(3, { private: true, visibility: "internal" }),
      repo(4, { size: 1024 * 1024 + 1 }),
      repo(5, { archived: true }),
      repo(6, { fork: true }),
      repo(7, { size: 0 }),
      // The first reason that applies, in the contract's order.
      repo(8, { private: true, visibility: "private", fork: true, archived: true }),
      repo(9, { size: 1024 * 1024 }),
      repo(10, { private: true, visibility: undefined }),
    ];
    const { fetcher } = github({ repos });
    await connected(on(), session, { github: fetcher });
    const res = await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: fetcher });
    expect(res.status).toBe(200);
    expect(res.body.installation_id).toBe(MINE);
    expect(res.body.truncated).toBe(false);
    expect(res.body.repositories[0]).toEqual({ id: 1, full_name: "acme/repo-1", visibility: "public", default_branch: "main", size_kb: 120, archived: false, fork: false, pickable: true, refusal: null });
    expect(res.body.repositories.map((r: any) => [r.id, r.pickable, r.refusal])).toEqual([
      [1, true, null],
      [2, false, "private_upstream_not_supported"],
      [3, false, "private_upstream_not_supported"],
      [4, false, "repository_too_large"],
      [5, false, "upstream_archived"],
      [6, false, "upstream_is_fork"],
      // No "empty" guess: a reported size of 0 is offered, and the room's job refuses an empty repository (slice E5).
      [7, true, null],
      [8, false, "private_upstream_not_supported"],
      [9, true, null],
      [10, false, "private_upstream_not_supported"],
    ]);
    expect(res.body.repositories[9].visibility).toBe("private");
  });

  it("reads at most 1,000 and says when there were more", async () => {
    const session = who();
    const repos = Array.from({ length: 1001 }, (_, i) => repo(i + 1));
    const { fetcher, seen } = github({ repos });
    await connected(on(), session, { github: fetcher });
    const res = await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: fetcher });
    expect([res.status, res.body.repositories.length, res.body.truncated]).toEqual([200, 1000, true]);
    expect(seen.filter((s) => s.url.includes(`/user/installations/${MINE}/repositories`)).length).toBe(10);
  });

  it("refuses without a sealed token, with one past its hour, or for an installation the token doesn't list", async () => {
    const session = who();
    const { fetcher } = github();
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: fetcher })).code).toBe("upstream_authorization_required");
    await connected(on(), session, { github: fetcher, now: () => T0 });
    const at = (ms: number) => api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: fetcher, now: () => ms });
    expect((await at(T0 + UPSTREAM_TOKEN_SECONDS * 1000 - 1000)).status).toBe(200);
    expect([(await at(T0 + UPSTREAM_TOKEN_SECONDS * 1000 + 1000)).status, (await at(T0 + UPSTREAM_TOKEN_SECONDS * 1000 + 1000)).code]).toEqual([401, "upstream_authorization_required"]);
    const other = who();
    await connected(on(), other, { github: fetcher });
    expect(await api(get(`/api/github/upstream/repositories?installation=${NOT_MINE}`), on(), other, { github: fetcher })).toMatchObject({ status: 403, code: "installation_not_yours" });
  });

  it("is bound to the session: another session of the same person has no token", async () => {
    const session = who();
    const { fetcher } = github();
    await connected(on(), session, { github: fetcher });
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), { session: unique("ses"), user: session.user }, { github: fetcher })).code).toBe("upstream_authorization_required");
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), { session: session.session, user: unique("usr") }, { github: fetcher })).code).toBe("upstream_authorization_required");
  });

  it("drops a token GitHub no longer accepts", async () => {
    const session = who();
    await connected(on(), session, { github: github().fetcher });
    const revoked = github({ installations: {} }).fetcher;
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: revoked })).code).toBe("upstream_authorization_required");
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: github().fetcher })).code).toBe("upstream_authorization_required");
  });

  it("takes only an installation's ID", async () => {
    const session = who();
    await connected(on(), session, { github: github().fetcher });
    for (const bad of ["", "abc", "-1", "1.5", "0x10", "123456789012345678901"]) {
      expect((await api(get(`/api/github/upstream/repositories?installation=${encodeURIComponent(bad)}`), on(), session, { github: github().fetcher })).code, bad).toBe("invalid_argument");
    }
    expect((await api(get("/api/github/upstream/repositories"), on(), session, { github: github().fetcher })).code).toBe("invalid_argument");
  });

  it("says GitHub is unavailable when it fails, without passing on what it said", async () => {
    const session = who();
    await connected(on(), session, { github: github().fetcher });
    const failing = (async () => new Response("secret upstream text", { status: 502 })) as unknown as typeof fetch;
    const res = await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: failing });
    expect([res.status, res.code]).toEqual([503, "upstream_unavailable"]);
    expect(JSON.stringify(res.body)).not.toContain("secret upstream text");
  });
});

describe("the installations read", () => {
  const installations = (session: UpstreamSession, deps: Parameters<typeof handleUpstreamApi>[5] = {}) => api(get("/api/github/upstream/installations"), on(), session, deps);

  it("lists the person's installations of the upstream App, with IDs and account names only", async () => {
    const session = who();
    const { fetcher, seen } = github({ installations: { [TOKEN]: [MINE, 333] } });
    await connected(on(), session, { github: fetcher });
    const before = seen.length;
    const res = await installations(session, { github: fetcher });
    expect([res.status, res.body]).toEqual([200, { installations: [{ id: MINE, account_name: `acct-${MINE}` }, { id: 333, account_name: "acct-333" }], truncated: false }]);
    expect(seen.slice(before).map((s) => [new URL(s.url).pathname, s.authorization])).toEqual([["/user/installations", `Bearer ${TOKEN}`]]);
  });

  it("reads at most 1,000 and says when there were more", async () => {
    const session = who();
    const many = Array.from({ length: 1001 }, (_, i) => i + 1);
    const { fetcher } = github({ installations: { [TOKEN]: [MINE, ...many] } });
    await connected(on(), session, { github: fetcher });
    const res = await installations(session, { github: fetcher });
    expect([res.status, res.body.installations.length, res.body.truncated]).toEqual([200, 1000, true]);
  });

  it("refuses without a sealed token, drops one GitHub refuses, and passes on no GitHub text", async () => {
    const session = who();
    expect(await installations(session, { github: github().fetcher })).toMatchObject({ status: 401, code: "upstream_authorization_required" });
    await connected(on(), session, { github: github().fetcher });
    const failing = (async () => new Response("secret upstream text", { status: 502 })) as unknown as typeof fetch;
    const down = await installations(session, { github: failing });
    expect([down.status, down.code, JSON.stringify(down.body).includes("secret upstream text")]).toEqual([503, "upstream_unavailable", false]);
    expect((await installations(session, { github: github({ installations: {} }).fetcher })).code).toBe("upstream_authorization_required");
    expect((await installations(session, { github: github().fetcher })).code).toBe("upstream_authorization_required");
  });

  it("is a GET only", async () => {
    expect((await api(post("/api/github/upstream/installations"), on(), who())).status).toBe(405);
  });
});

describe("the link route", () => {
  /** The API's binding, recording what reached it and answering `answer`. */
  function apiStub(answer: () => Response) {
    const reached: { url: string; assertion: string | null; key: string | null; body: string }[] = [];
    const binding = { fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      reached.push({ url: request.url, assertion: request.headers.get("x-podster-assertion"), key: request.headers.get("idempotency-key"), body: await request.text() });
      return answer();
    } } as unknown as Fetcher;
    return { binding, reached };
  }
  const link = (environment: Env, session: UpstreamSession, body: unknown, deps: Parameters<typeof handleUpstreamApi>[5] = {}, key: string | null = unique("k"), ws = "ws_1") =>
    api(post(`/api/workspaces/${ws}/repository/link`, body, key === null ? {} : { "idempotency-key": key }), environment, session, deps);

  it("re-verifies both IDs with the person's token, then asks the room with them in the signed assertion", async () => {
    const session = who();
    const { fetcher, seen } = github({ repos: [repo(5), repo(7)] });
    await connected(on(), session, { github: fetcher });
    const { binding, reached } = apiStub(() => Response.json({ request: { status: "pending" }, repository: null }));
    const before = seen.length;
    const res = await link(on({ API: binding }), session, { upstream_repo_id: 7, installation_id: MINE }, { github: fetcher }, "key-1");
    expect([res.status, res.body]).toEqual([200, { request: { status: "pending" }, repository: null }]);
    expect(seen.slice(before).map((s) => new URL(s.url).pathname)).toEqual(["/user/installations", `/user/installations/${MINE}/repositories`]);
    expect(reached).toHaveLength(1);
    expect(new URL(reached[0].url).pathname).toBe("/v1/workspaces/ws_1/repository/link");
    expect(reached[0].key).toBe("key-1");
    expect(JSON.parse(reached[0].body)).toEqual({ upstream_repo_id: 7, installation_id: MINE });
    const claims = decodeJwt(reached[0].assertion!);
    expect(claims.sub).toBe(`per_${session.user}`);
    expect(claims.upstream_link).toEqual({ installation_id: MINE, upstream_repo_id: 7 });
    expect(reached[0].body).not.toContain(TOKEN);
    expect(reached[0].assertion).not.toContain(TOKEN);
    // Recorded: the token is dropped.
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: fetcher })).code).toBe("upstream_authorization_required");
  });

  it("passes the room's refusal on as it is, and keeps the token while nothing was recorded", async () => {
    const session = who();
    const { fetcher } = github();
    await connected(on(), session, { github: fetcher });
    // The real API: the link command isn't built yet (slice E5), so it answers as a route that doesn't exist.
    const res = await link(on(), session, { upstream_repo_id: 1, installation_id: MINE }, { github: fetcher });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.code).toBeTruthy();
    const { binding } = apiStub(() => Response.json({ error: { code: "repo_request_exists", message: "repo_request_exists" } }, { status: 409 }));
    expect(await link(on({ API: binding }), session, { upstream_repo_id: 1, installation_id: MINE }, { github: fetcher })).toMatchObject({ status: 409, code: "repo_request_exists" });
    expect((await api(get(`/api/github/upstream/repositories?installation=${MINE}`), on(), session, { github: fetcher })).status).toBe(200);
  });

  it("refuses an installation the token doesn't list, and a repository its list for the person doesn't hold, reaching no room", async () => {
    const session = who();
    const { fetcher } = github({ repos: [repo(1)] });
    await connected(on(), session, { github: fetcher });
    const { binding, reached } = apiStub(() => Response.json({}));
    expect(await link(on({ API: binding }), session, { upstream_repo_id: 1, installation_id: NOT_MINE }, { github: fetcher })).toMatchObject({ status: 403, code: "installation_not_yours" });
    expect(await link(on({ API: binding }), session, { upstream_repo_id: 2, installation_id: MINE }, { github: fetcher })).toMatchObject({ status: 404, code: "not_found" });
    expect(reached).toEqual([]);
  });

  it("finds a repository past the first page", async () => {
    const session = who();
    const { fetcher } = github({ repos: Array.from({ length: 250 }, (_, i) => repo(i + 1)) });
    await connected(on(), session, { github: fetcher });
    const { binding, reached } = apiStub(() => Response.json({}));
    expect((await link(on({ API: binding }), session, { upstream_repo_id: 240, installation_id: MINE }, { github: fetcher })).status).toBe(200);
    expect(reached).toHaveLength(1);
  });

  it("takes exactly the two IDs before anything else, then a key, then a sealed token", async () => {
    const session = who();
    const { fetcher, seen } = github();
    const { binding, reached } = apiStub(() => Response.json({}));
    const environment = on({ API: binding });
    for (const body of [{}, { upstream_repo_id: 1 }, { upstream_repo_id: 1, installation_id: MINE, name: "acme/repo" }, { upstream_repo_id: "1", installation_id: MINE }, { upstream_repo_id: 0, installation_id: MINE }, { upstream_repo_id: 1.5, installation_id: MINE }, { upstream_repo_id: 2 ** 53, installation_id: MINE }, [1, 2], null, "not json"]) {
      expect((await link(environment, session, body, { github: fetcher })).code, JSON.stringify(body)).toBe("invalid_argument");
    }
    expect((await link(environment, session, { upstream_repo_id: 1, installation_id: MINE }, { github: fetcher }, null)).code).toBe("idempotency_key_required");
    expect(await link(environment, session, { upstream_repo_id: 1, installation_id: MINE }, { github: fetcher })).toMatchObject({ status: 401, code: "upstream_authorization_required" });
    expect((await link(environment, session, { upstream_repo_id: 1, installation_id: MINE }, { github: fetcher }, unique("k"), "bad%2Fws")).code).toBe("not_found");
    expect(seen).toEqual([]);
    expect(reached).toEqual([]);
  });

  it("is a POST only", async () => {
    expect((await api(get("/api/workspaces/ws_1/repository/link"), on(), who())).status).toBe(405);
  });
});

describe("what the setup flow writes down", () => {
  it("has no log line at all, so no token, code, state or repository name can reach one", () => {
    const sources = e.TEST_GATEWAY_SOURCES.split(/^\/\/ FILE: /m);
    const upstream = sources.find((s) => s.startsWith("upstream.ts\n"));
    expect(upstream).toBeTruthy();
    expect(upstream).not.toMatch(/\bconsole\b/);
  });
});
