import { beforeEach, describe, expect, it, vi } from "vitest";

const env: Record<string, any> = {};
vi.mock("@/lib/gateway/env", () => ({ webEnv: () => env }));
const { GET } = await import("./route");
const { PUBLIC_CSP, PUBLIC_HEADERS } = await import("@/lib/public/headers");
const { clearPageCache } = await import("@/lib/public/page-cache");
const { GET: style } = await import("../../p-assets/style/route");

const HANDLE = `pub_${"a".repeat(32)}`;
const VIEW = { handle: HANDLE, published_on: "2026-11-09", content: { name: "Reef", goal: null, context: null, topic: null, workflow: "general", openings: [], participant_count: 1, person_review: true, archived: false } };
const get = (handle: string, init: RequestInit = {}) => GET(new Request(`https://app.test/p/${handle}`, init), { params: Promise.resolve({ handle }) });
const EXPECTED = { "x-robots-tag": "noindex, nofollow", "cache-control": "no-store, no-transform", "x-frame-options": "DENY", "referrer-policy": "same-origin" };

function expectPublicHeaders(response: Response) {
  for (const [name, value] of Object.entries(EXPECTED)) expect(response.headers.get(name), name).toBe(value);
  const csp = response.headers.get("content-security-policy") ?? "";
  for (const part of ["default-src 'none'", "script-src 'none'", "form-action 'none'", "frame-ancestors 'none'", "style-src 'self'", "base-uri 'none'"]) expect(csp).toContain(part);
}

beforeEach(() => {
  clearPageCache();
  for (const key of Object.keys(env)) delete env[key];
  env.PUBLIC_READS = { getWorkroom: vi.fn(async (handle: string) => (handle === HANDLE ? { status: 200, view: VIEW } : { status: 404 })) };
  env.PUBLIC_PAGE_LIMIT = { limit: vi.fn(async () => ({ success: true })) };
});

describe("GET /p/{handle}", () => {
  it("serves the page with no script and the public headers", async () => {
    const response = await get(HANDLE);
    expect(response.status).toBe(200);
    expectPublicHeaders(response);
    const body = await response.text();
    expect(body).toContain("<h1>Reef</h1>");
    expect(body).not.toMatch(/<script/i);
  });

  it("never draws a Mermaid diagram: a fence is escaped code, with no script, frame or image (MERMAID.md D1, MM-06)", async () => {
    const context = "## Data model\n\n```mermaid\nerDiagram\n  customers ||--o{ orders : places\n  A[\"<img src=x onerror=alert(1)>\"]\n```";
    env.PUBLIC_READS.getWorkroom = vi.fn(async () => ({ status: 200, view: { ...VIEW, content: { ...VIEW.content, context } } }));
    const body = await (await get(HANDLE)).text();
    expect(body).not.toMatch(/<script|<iframe|<img|data:image|frames\/mermaid/i);
    expect(body).toContain("customers ||--o{ orders : places");
  });

  it("is byte for byte the same with cookies, a session that doesn't check out, or other headers (M4-13)", async () => {
    const bodies = await Promise.all([
      get(HANDLE).then((r) => r.text()),
      get(HANDLE, { headers: { cookie: "better-auth.session_token=abc; podster-org=org_1" } }).then((r) => r.text()),
      get(HANDLE, { headers: { authorization: "Bearer x", "x-forwarded-host": "evil.example", host: "evil.example" } }).then((r) => r.text()),
    ]);
    expect(new Set(bodies).size).toBe(1);
  });

  it("answers one not-found page, with the same headers, for every way a handle fails (M4-02)", async () => {
    // The real room's read fails, a stranger's handle and an internal ID aren't public.
    env.PUBLIC_READS.getWorkroom = vi.fn(async (handle: string) => {
      if (handle === HANDLE) throw new Error("down");
      return { status: 404 };
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const answers = await Promise.all([get(`pub_${"b".repeat(32)}`), get("ws_1234"), get(HANDLE)]);
    const bodies = await Promise.all(answers.map((r) => r.text()));
    for (const r of answers) {
      expect(r.status).toBe(404);
      expectPublicHeaders(r);
    }
    expect(new Set(bodies).size).toBe(1);
    quiet.mockRestore();
  });

  it("refuses a view for another handle", async () => {
    env.PUBLIC_READS.getWorkroom = vi.fn(async () => ({ status: 200, view: { ...VIEW, handle: `pub_${"c".repeat(32)}` } }));
    expect((await get(HANDLE)).status).toBe(404);
  });

  it("limits each client address, says 429 with the same headers, and lets others through (M4-10)", async () => {
    env.PUBLIC_PAGE_LIMIT.limit = vi.fn(async ({ key }: { key: string }) => ({ success: key !== "203.0.113.9" }));
    const limited = await get(HANDLE, { headers: { "cf-connecting-ip": "203.0.113.9" } });
    expect(limited.status).toBe(429);
    expectPublicHeaders(limited);
    expect(limited.headers.get("retry-after")).toBe("60");
    expect(env.PUBLIC_READS.getWorkroom).not.toHaveBeenCalled();
    expect((await get(HANDLE, { headers: { "cf-connecting-ip": "198.51.100.1" } })).status).toBe(200);
  });

  it("limits an IPv6 client by its /64", async () => {
    env.PUBLIC_PAGE_LIMIT.limit = vi.fn(async ({ key }: { key: string }) => ({ success: key !== "2001:db8:1:2" }));
    expect((await get(HANDLE, { headers: { "cf-connecting-ip": "2001:db8:1:2::1" } })).status).toBe(429);
    expect((await get(HANDLE, { headers: { "cf-connecting-ip": "2001:db8:1:2:ffff::9" } })).status).toBe(429);
    expect((await get(HANDLE, { headers: { "cf-connecting-ip": "2001:db8:1:3::1" } })).status).toBe(200);
  });

  it("never serves a cached page once the view is gone", async () => {
    const shown = await get(HANDLE);
    expect(shown.status).toBe(200);
    expect(await shown.text()).toContain("Reef");
    env.PUBLIC_READS.getWorkroom = vi.fn(async () => ({ status: 404 }));
    const gone = await get(HANDLE);
    expect(gone.status).toBe(404);
    const body = await gone.text();
    expect(body).toContain("There's no public workroom at this address.");
    expect(body).not.toContain("Reef");
  });

  it("renders a view once while it's unchanged, and again when it changes", async () => {
    const first = await (await get(HANDLE)).text();
    const again = await (await get(HANDLE)).text();
    expect(again).toBe(first);
    env.PUBLIC_READS.getWorkroom = vi.fn(async () => ({ status: 200, view: { ...VIEW, content: { ...VIEW.content, name: "Reef renamed" } } }));
    expect(await (await get(HANDLE)).text()).toContain("Reef renamed");
  });

  it("fails open when the limiter fails", async () => {
    env.PUBLIC_PAGE_LIMIT.limit = vi.fn(async () => { throw new Error("limiter down"); });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await get(HANDLE, { headers: { "cf-connecting-ip": "203.0.113.9" } })).status).toBe(200);
    // Only that it failed: no address, key or handle.
    expect(quiet.mock.calls.flat().join(" ")).not.toMatch(/203\.0\.113\.9|pub_/);
    quiet.mockRestore();
  });

  describe("for a signed-in viewer (ruling 22 of 2026-12-03)", () => {
    const COOKIE = "better-auth.session_token=abc; podster-org=org_1";
    const OPEN = { ...VIEW, content: { ...VIEW.content, openings: [{ id: "role_open", title: "Surveyor", responsibilities: "", capacity: 1, filled: 0, preset: "guest", lead: false, publicly_claimable: true }] } };
    const sessionAsked: { url: string; headers: Headers }[] = [];
    beforeEach(() => {
      sessionAsked.length = 0;
      env.APP_URL = "https://app.test";
      env.PUBLIC_READS.getWorkroom = vi.fn(async (handle: string) => (handle === HANDLE ? { status: 200, view: OPEN } : { status: 404 }));
      env.GATEWAY = {
        fetch: vi.fn(async (url: string, init: RequestInit = {}) => {
          const headers = new Headers(init.headers);
          sessionAsked.push({ url, headers });
          return (headers.get("cookie") ?? "").includes("session_token=abc") ? Response.json({ user: { id: "per_1", name: "Sam Rivera", email: "sam@example.test" } }) : Response.json(null);
        }),
      };
    });

    it("renders their own page: account header, private and uncached, Vary: Cookie, and the same CSP", async () => {
      const response = await get(HANDLE, { headers: { cookie: COOKIE } });
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store, no-transform");
      expect(response.headers.get("vary")).toBe("Cookie");
      expect(response.headers.get("content-security-policy")).toBe(PUBLIC_CSP);
      for (const name of ["x-robots-tag", "x-frame-options", "referrer-policy", "x-content-type-options"]) expect(response.headers.get(name), name).toBe(PUBLIC_HEADERS.find(([n]) => n.toLowerCase() === name)![1]);
      const body = await response.text();
      expect(body).toContain('<span class="who">Sam Rivera</span>');
      expect(body).toContain("Apply for this role");
      expect(body).not.toContain('href="/sign-in"');
      expect(body).not.toMatch(/<script/i);
      // Only the name: never the email or the person's ID.
      expect(body).not.toContain("sam@example.test");
      expect(body).not.toContain("per_1");
      // The session read never slides the session, and passes the cookie on, nothing a client chose besides.
      expect(sessionAsked).toHaveLength(1);
      expect(sessionAsked[0]!.url).toBe("https://app.test/api/auth/get-session?disableRefresh=true");
      expect(sessionAsked[0]!.headers.get("cookie")).toBe(COOKIE);
      expect(sessionAsked[0]!.headers.get("origin")).toBeNull();
    });

    it("never puts a signed-in render in the shared cache, so the next anonymous viewer gets the anonymous page", async () => {
      const anonymousFirst = await (await get(HANDLE)).text();
      const signedIn = await (await get(HANDLE, { headers: { cookie: COOKIE } })).text();
      const anonymousAfter = await get(HANDLE);
      const after = await anonymousAfter.text();
      expect(signedIn).not.toBe(anonymousFirst);
      expect(after).toBe(anonymousFirst);
      expect(after).not.toContain("Sam Rivera");
      expect(anonymousAfter.headers.get("cache-control")).toBe("no-store, no-transform");
      expect(anonymousAfter.headers.get("vary")).toBeNull();
      // And the other way round: a signed-in viewer after an anonymous one still gets their own page.
      clearPageCache();
      await get(HANDLE);
      expect(await (await get(HANDLE, { headers: { cookie: COOKIE } })).text()).toContain("Sam Rivera");
    });

    it("asks nothing without a session cookie, and treats an ended session, a failed read or an outage as anonymous", async () => {
      const anonymous = await (await get(HANDLE)).text();
      await get(HANDLE, { headers: { cookie: "podster-org=org_1" } });
      expect(sessionAsked).toHaveLength(0);
      const ended = await get(HANDLE, { headers: { cookie: "better-auth.session_token=old" } });
      expect([await ended.text(), ended.headers.get("cache-control")]).toEqual([anonymous, "no-store, no-transform"]);
      for (const answer of [new Response("{}", { status: 429 }), new Response("{}", { status: 500 }), new Response("not json", { status: 200 })]) {
        env.GATEWAY.fetch = vi.fn(async () => answer);
        expect(await (await get(HANDLE, { headers: { cookie: COOKIE } })).text()).toBe(anonymous);
      }
      const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
      env.GATEWAY.fetch = vi.fn(async () => { throw new Error("down"); });
      expect(await (await get(HANDLE, { headers: { cookie: COOKIE } })).text()).toBe(anonymous);
      // Only that it failed: no cookie, handle or name.
      expect(quiet.mock.calls.flat().join(" ")).not.toMatch(/abc|pub_|Sam/);
      quiet.mockRestore();
    });

    it("follows no redirect from the session read, and treats any 3xx as anonymous", async () => {
      const anonymous = await (await get(HANDLE)).text();
      const inits: RequestInit[] = [];
      for (const status of [301, 302, 303, 307, 308]) {
        env.GATEWAY.fetch = vi.fn(async (_url: string, init: RequestInit = {}) => {
          inits.push(init);
          return new Response(JSON.stringify({ user: { name: "Sam Rivera" } }), { status, headers: { location: "https://evil.example/" } });
        });
        const response = await get(HANDLE, { headers: { cookie: COOKIE } });
        expect([await response.text(), response.headers.get("cache-control")], String(status)).toEqual([anonymous, "no-store, no-transform"]);
      }
      expect(inits.map((init) => init.redirect)).toEqual(Array(5).fill("manual"));
    });

    it("answers a not-found the same for everyone, and asks for no session first", async () => {
      const response = await get(`pub_${"b".repeat(32)}`, { headers: { cookie: COOKIE } });
      expect(response.status).toBe(404);
      expectPublicHeaders(response);
      expect(sessionAsked).toHaveLength(0);
    });
  });

  it("serves its stylesheet under the same headers", async () => {
    const css = style();
    expect(css.headers.get("content-type")).toContain("text/css");
    expectPublicHeaders(css);
  });
});
