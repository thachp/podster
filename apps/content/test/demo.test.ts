import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import fixture from "../../../packages/contracts/serve-entry.fixture.json";
import { DEMO_MARK, demoCustomEntry, demoEntry, demoSandboxPolicy, demoScriptLabel, isDemoScriptName } from "../src/demo";
import { type Deps, handle } from "../src/handle";
import { customEntryKind, defaultEntryKind } from "../src/names";
import { base64url, ENTER_PAGE, MARKER_HEADER, PREVIEW_ROBOTS, previewCustomEntry, previewEntry, publicKeysFromSetting, SESSION_COOKIE, STATE_COOKIE, webCryptoKeys } from "../src/preview";

// Demo hosts (issue 979, slice G5; docs/spec/DESIGN-DEMO.md section 6), through the content Worker's handler, against
// stand-ins for its bindings. The entry's parse is held to `packages/contracts/serve-entry.fixture.json`'s vectors, which
// core reads too, and its mark to the Rust source. Tokens are signed here with a key pair made for this file, in the
// API's wire form, the room's Demo gate ID in `pvw`, and checked by the Worker with the public half only.

const RUST_DEMO = readFileSync(new URL("../../../crates/core/src/demo.rs", import.meta.url), "utf8");

const DOMAIN = "apps-test.example";
const LABEL = "dm7q2";
const HOST = `${LABEL}.${DOMAIN}`;
const ORIGIN = `https://${HOST}`;
const SCRIPT = `${LABEL}.drv_0123456789abcdef0123456789abcdef`;
const GATE = "pvw_3412a3d64241af7f3bce1cad94611468";
const OTHER_GATE = "pvw_8cad9c4ea81bb6a617fa72afaa6eb78b";
const OPEN_LABEL = "dmopen1";
const OPEN_HOST = `${OPEN_LABEL}.${DOMAIN}`;
const OPEN_SCRIPT = `${OPEN_LABEL}.drv_fedcba9876543210fedcba9876543210`;
const PROD_LABEL = "k3v9q2";
const PROD_HOST = `${PROD_LABEL}.${DOMAIN}`;
const PROD_SCRIPT = `${PROD_LABEL}.rel_0123456789abcdef0123456789abcdef`;
const SID = "pvs_00112233445566778899aabbccddeeff";
const KID = "test-kid";
const EPOCH = 5;
const ACCESS = "https://app-test.example.org";
const NOW = 1_800_000_000_000;
const RANDOM = "A".repeat(42) + "E";

let signer: CryptoKey;
let publicHex: string;
beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  signer = pair.privateKey;
  publicHex = Buffer.from(await crypto.subtle.exportKey("raw", pair.publicKey)).toString("hex");
});

const ST = () => createHash("sha256").update(RANDOM).digest("base64url");
type Claims = { typ: string; aud?: string; pvw?: string; ep?: number; iat?: number; exp?: number };
/** The payload's JSON exactly as Rust writes it, for the Demo host and its gate by default. */
function json(c: Claims): string {
  const browser = c.typ !== "marker";
  const iat = c.iat ?? NOW - 1000;
  const exp = c.exp ?? iat + (c.typ === "session" ? 3_600_000 : 60_000);
  let out = `{"typ":"${c.typ}","kid":"${KID}","aud":"${c.aud ?? HOST}","pvw":"${c.pvw ?? GATE}"`;
  if (browser) out += `,"sid":"${SID}"`;
  out += `,"ep":${c.ep ?? EPOCH},"iat":${iat},"exp":${exp}`;
  if (browser) out += `,"st":"${ST()}"`;
  return `${out}}`;
}
async function token(c: Claims): Promise<string> {
  const payload = Buffer.from(json(c)).toString("base64url");
  const signature = new Uint8Array(await crypto.subtle.sign({ name: "Ed25519" }, signer, new TextEncoder().encode(`podster-preview-token/v1.${payload}`)));
  return `${payload}.${base64url(signature)}`;
}

type Via = "APPS" | "PREVIEW_APPS" | "DEMO_APPS";
type World = { deps: Deps; kv: Map<string, string>; sent: { script: string; via: Via }[]; logged: unknown[] };

function world(opts: { demos?: boolean; previews?: boolean } = {}): World {
  const w: World = { kv: new Map(), sent: [], logged: [], deps: undefined as unknown as Deps };
  w.kv.set(HOST, `demo:room:${GATE}:${EPOCH}:${SCRIPT}`);
  w.kv.set(OPEN_HOST, `demo:open:${GATE}:${EPOCH}:${OPEN_SCRIPT}`);
  w.kv.set(PROD_HOST, PROD_SCRIPT);
  const app = (script: string, via: Via) => ({
    async fetch(_request: Request) {
      w.sent.push({ script, via });
      return new Response(`APP BODY ${script}`, { headers: { "content-type": "text/html", "set-cookie": "a=b", "access-control-allow-origin": "*" } });
    },
  });
  const keys = publicKeysFromSetting(`${KID}:${publicHex}`);
  if (keys === null) throw new Error("the test's key isn't read");
  w.deps = {
    entries: { get: async (key) => w.kv.get(key) ?? null },
    apps: { get: (script) => app(script, "APPS") },
    now: () => NOW,
    wait: () => new Promise(() => {}),
    stop: { read: null },
    domain: DOMAIN,
    codeApps: true,
    limits: { cpuMs: 50, subRequests: 5 },
    writes: { admit: async () => ({ ok: true }) },
    reads: { admit: async () => ({ ok: true }) },
    log: (line) => w.logged.push(line),
    previews: opts.previews === false ? null : { apps: { get: (script) => app(script, "PREVIEW_APPS") }, keys: webCryptoKeys(keys), accessOrigin: ACCESS },
    demos: opts.demos === false ? null : { get: (script) => app(script, "DEMO_APPS") },
    random: () => new Uint8Array(32).fill(7),
  };
  return w;
}

const req = (w: World, path: string, init: RequestInit = {}, host = HOST) => handle(new Request(`https://${host}${path}`, init), w.deps);
const cookie = (session: string) => `${SESSION_COOKIE}=${session}; ${STATE_COOKIE}=${RANDOM}`;
const nav = (cookies = "") => ({ headers: { "sec-fetch-mode": "navigate", accept: "text/html", ...(cookies ? { cookie: cookies } : {}) } });
const headersOf = (response: Response) => Object.fromEntries([...response.headers.entries()].filter(([name]) => name !== "set-cookie").sort());

/** Every header a Demo host's answer carries: the preview hosts' set, with the Demo's own policy. */
const DEMO_FIXED = (origin: string) => ({
  "cache-control": "private, no-store, no-transform",
  "content-security-policy": demoSandboxPolicy(origin),
  "cross-origin-opener-policy": "same-origin",
  "origin-agent-cluster": "?1",
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive",
});

describe("the Demo entry: core's form, held to the fixture", () => {
  it("has core's mark and the fixture's", () => {
    expect(fixture.demo_mark).toBe(DEMO_MARK);
    expect(RUST_DEMO).toContain(`pub const DEMO_MARK: &str = "${DEMO_MARK}";`);
    expect(new RegExp(fixture.demo_script_name_pattern).source).toBe("^[a-z0-9]{1,26}[.]drv_[0-9a-f]{32}$");
  });

  it("reads every valid vector back, part for part, and refuses every invalid one", () => {
    expect(fixture.valid_demo_entries.length).toBeGreaterThanOrEqual(5);
    for (const value of fixture.valid_demo_entries) {
      const entry = demoEntry(value);
      expect(entry, value).not.toBeNull();
      expect(`${DEMO_MARK}${entry!.gate}:${entry!.gateId}:${entry!.epoch}:${entry!.script}`).toBe(value);
      expect(isDemoScriptName(entry!.script)).toBe(true);
    }
    expect(fixture.invalid_demo_entries.length).toBeGreaterThanOrEqual(40);
    for (const value of fixture.invalid_demo_entries) expect(demoEntry(value), JSON.stringify(value)).toBeNull();
  });

  it("never reads a production or preview entry as a Demo's, nor the reverse", () => {
    for (const value of [...fixture.valid_script_names, ...fixture.valid_code_entries, ...fixture.valid_preview_entries, ...fixture.valid_custom_entries, ...fixture.valid_preview_custom_entries]) expect(demoEntry(value), value).toBeNull();
    for (const value of fixture.valid_demo_entries) {
      expect(defaultEntryKind(value), value).toBeNull();
      expect(previewEntry(value), value).toBeNull();
    }
    expect(demoScriptLabel(SCRIPT)).toBe(LABEL);
    expect(demoScriptLabel(PROD_SCRIPT)).toBeNull();
  });

  it("builds the Demo's policy by its own function: the preview sandbox and the host's own origin, no other", () => {
    expect(demoSandboxPolicy(ORIGIN)).toBe(
      `sandbox allow-scripts allow-same-origin; default-src ${ORIGIN}; script-src ${ORIGIN}; style-src ${ORIGIN} 'unsafe-inline'; img-src ${ORIGIN} data:; connect-src ${ORIGIN}; frame-ancestors 'none'; form-action 'none'; base-uri 'none'`,
    );
  });
});

describe("a Room-only Demo host: the preview gate, by the room's gate ID", () => {
  it("serves a valid session through the Demo namespace alone, with the Demo's headers", async () => {
    const w = world();
    const response = await req(w, "/index.html", nav(cookie(await token({ typ: "session" }))));
    expect([response.status, await response.text()]).toEqual([200, `APP BODY ${SCRIPT}`]);
    expect(w.sent).toEqual([{ script: SCRIPT, via: "DEMO_APPS" }]);
    expect(headersOf(response)).toEqual({ ...DEMO_FIXED(ORIGIN), "content-type": "text/html" });
  });

  it("sends a navigation with no session round the flow to the application host, and refuses anything else 401", async () => {
    const w = world();
    const response = await req(w, "/index.html", nav());
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") ?? "");
    expect(`${location.origin}${location.pathname}`).toBe(`${ACCESS}/preview-access`);
    expect(location.searchParams.get("host")).toBe(HOST);
    expect((await req(w, "/data.json", { headers: { "sec-fetch-mode": "cors" } })).status).toBe(401);
    expect(w.sent).toEqual([]);
  });

  it("refuses a session for another room's gate, an epoch below the entry's, another host, or a preview's slot", async () => {
    for (const claims of [{ pvw: OTHER_GATE }, { ep: EPOCH - 1 }, { aud: OPEN_HOST }, { pvw: "pvw_0123456789abcdef0123456789abcdef" }]) {
      const w = world();
      const response = await req(w, "/index.html", { headers: { "sec-fetch-mode": "cors", cookie: cookie(await token({ typ: "session", ...claims })) } });
      expect(response.status, JSON.stringify(claims)).toBe(401);
      expect(w.sent).toEqual([]);
    }
  });

  it("opens the marker's path with GET to a marker token for its gate and epoch, and nothing else", async () => {
    const w = world();
    const marker = await token({ typ: "marker" });
    const ok = await req(w, "/.well-known/podster-release.json", { headers: { [MARKER_HEADER]: marker } });
    expect(ok.status).toBe(200);
    expect((await req(w, "/index.html", { headers: { [MARKER_HEADER]: marker } })).status).toBe(401);
    expect((await req(w, "/.well-known/podster-release.json", { headers: { [MARKER_HEADER]: await token({ typ: "marker", pvw: OTHER_GATE }) } })).status).toBe(401);
    expect(w.sent).toEqual([{ script: SCRIPT, via: "DEMO_APPS" }]);
  });

  it("serves the exchange page and exchanges a ticket for the session cookie, as a preview host does", async () => {
    const w = world();
    const page = await req(w, "/__podster/enter", nav());
    expect([page.status, await page.text()]).toEqual([200, ENTER_PAGE]);
    const t = await token({ typ: "ticket" });
    const s = await token({ typ: "session" });
    const exchanged = await req(w, "/__podster/enter", {
      method: "POST",
      headers: { "sec-fetch-site": "same-origin", origin: ORIGIN, "content-type": "application/json", cookie: `${STATE_COOKIE}=${RANDOM}` },
      body: JSON.stringify({ t, s, r: "/" }),
    });
    expect([exchanged.status, await exchanged.json()]).toEqual([200, { r: "/" }]);
    expect(exchanged.headers.getSetCookie()[0]).toContain(`${SESSION_COOKIE}=${s};`);
    expect(w.sent).toEqual([]);
  });

  it("answers robots.txt itself, and refuses every method but GET and HEAD, gate or no gate", async () => {
    const w = world();
    const robots = await req(w, "/robots.txt");
    expect([robots.status, await robots.text()]).toEqual([200, PREVIEW_ROBOTS]);
    for (const method of ["POST", "PUT", "DELETE"]) {
      expect((await req(w, "/", { method, headers: { "sec-fetch-site": "same-origin", cookie: cookie(await token({ typ: "session" })) } })).status, method).toBe(405);
    }
    expect(w.sent).toEqual([]);
  });
});

describe("an open Demo host, and Demos off", () => {
  it("serves anyone with the link through the Demo namespace, never indexed, with no way in to exchange", async () => {
    const w = world();
    const response = await req(w, "/", {}, OPEN_HOST);
    expect([response.status, await response.text()]).toEqual([200, `APP BODY ${OPEN_SCRIPT}`]);
    expect(w.sent).toEqual([{ script: OPEN_SCRIPT, via: "DEMO_APPS" }]);
    expect(headersOf(response)).toEqual({ ...DEMO_FIXED(`https://${OPEN_HOST}`), "content-type": "text/html" });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect((await req(w, "/__podster/enter", nav(), OPEN_HOST)).status).toBe(404);
  });

  it("is not-found while the Demo namespace isn't bound or previews aren't configured, and never reaches another namespace", async () => {
    for (const opts of [{ demos: false }, { previews: false }]) {
      const w = world(opts);
      for (const host of [HOST, OPEN_HOST]) {
        expect((await req(w, "/", nav(cookie(await token({ typ: "session" }))), host)).status, `${host} ${JSON.stringify(opts)}`).toBe(404);
        expect((await req(w, "/__podster/enter", nav(), host)).status).toBe(404);
      }
      expect(w.sent).toEqual([]);
    }
  });

  it("refuses an entry naming a script under another label, a malformed one, and a default host's Demo form on a custom host", async () => {
    const w = world();
    w.kv.set(HOST, `demo:open:${GATE}:${EPOCH}:${OPEN_SCRIPT}`);
    expect((await req(w, "/")).status).toBe(404);
    w.kv.set(HOST, `demo:open:${GATE}:${EPOCH}:${PROD_SCRIPT}`);
    expect((await req(w, "/")).status).toBe(404);
    w.kv.set("demo.customer.example", `demo:open:${GATE}:${EPOCH}:${SCRIPT}`);
    expect((await req(w, "/", {}, "demo.customer.example")).status).toBe(404);
    // A production host is still production's, through its own binding.
    expect((await req(w, "/", {}, PROD_HOST)).status).toBe(200);
    expect(w.sent).toEqual([{ script: PROD_SCRIPT, via: "APPS" }]);
    expect(w.logged).toEqual([]);
  });
});

// A custom Demo hostname (slice G6): the main host's entry in the custom form, `@` and the very host, behind the same gate
// with the custom host as the tokens' `aud`.
const CUSTOM = "demo.customer.example";
const CUSTOM_ORIGIN = `https://${CUSTOM}`;

describe("a custom Demo hostname (slice G6)", () => {
  it("reads every valid custom vector for its host alone, and refuses every invalid one", () => {
    const host = fixture.custom_entry_host;
    expect(fixture.valid_demo_custom_entries.length).toBeGreaterThanOrEqual(3);
    for (const value of fixture.valid_demo_custom_entries) {
      const entry = demoCustomEntry(host, value);
      expect(entry, value).not.toBeNull();
      expect(`${DEMO_MARK}${entry!.gate}:${entry!.gateId}:${entry!.epoch}:${entry!.script}@${host}`).toBe(value);
      expect(demoCustomEntry("other.example.com", value), value).toBeNull();
      expect(demoEntry(value), value).toBeNull();
      expect(customEntryKind(host, value), value).toBeNull();
      expect(previewCustomEntry(host, value), value).toBeNull();
    }
    expect(fixture.invalid_demo_custom_entries.length).toBeGreaterThanOrEqual(20);
    for (const value of [...fixture.invalid_demo_custom_entries, ...fixture.valid_demo_entries, ...fixture.valid_custom_entries, ...fixture.valid_preview_custom_entries]) {
      expect(demoCustomEntry(host, value), JSON.stringify(value)).toBeNull();
    }
  });

  it("serves a Room-only custom host to a session for that very host, through the Demo namespace, and sends anyone else round the flow", async () => {
    const w = world();
    w.kv.set(CUSTOM, `demo:room:${GATE}:${EPOCH}:${SCRIPT}@${CUSTOM}`);
    const ok = await req(w, "/index.html", nav(cookie(await token({ typ: "session", aud: CUSTOM }))), CUSTOM);
    expect([ok.status, await ok.text()]).toEqual([200, `APP BODY ${SCRIPT}`]);
    // The customer's own domain: HSTS without includeSubDomains, as on every custom hostname.
    expect(headersOf(ok)).toEqual({ ...DEMO_FIXED(CUSTOM_ORIGIN), "strict-transport-security": "max-age=31536000", "content-type": "text/html" });
    // A session for the default host, another room's gate, or an older epoch isn't one for this host.
    for (const claims of [{ aud: HOST }, { aud: CUSTOM, pvw: OTHER_GATE }, { aud: CUSTOM, ep: EPOCH - 1 }]) {
      const refused = await req(w, "/index.html", { headers: { "sec-fetch-mode": "cors", cookie: cookie(await token({ typ: "session", ...claims })) } }, CUSTOM);
      expect(refused.status, JSON.stringify(claims)).toBe(401);
    }
    const round = await req(w, "/index.html", nav(), CUSTOM);
    expect(round.status).toBe(303);
    expect(new URL(round.headers.get("location") ?? "").searchParams.get("host")).toBe(CUSTOM);
    expect(w.sent).toEqual([{ script: SCRIPT, via: "DEMO_APPS" }]);
  });

  it("opens the marker's path on a Room-only custom host to a marker token for that very host, as the API's marker check sends it (G6 decision 8)", async () => {
    const w = world();
    w.kv.set(CUSTOM, `demo:room:${GATE}:${EPOCH}:${SCRIPT}@${CUSTOM}`);
    const ok = await req(w, "/.well-known/podster-release.json", { headers: { [MARKER_HEADER]: await token({ typ: "marker", aud: CUSTOM }) } }, CUSTOM);
    expect(ok.status).toBe(200);
    // A marker token for the default host, another room's gate or an older epoch isn't one for this name; nor is any path but the marker's.
    for (const claims of [{ aud: HOST }, { aud: CUSTOM, pvw: OTHER_GATE }, { aud: CUSTOM, ep: EPOCH - 1 }]) {
      const refused = await req(w, "/.well-known/podster-release.json", { headers: { [MARKER_HEADER]: await token({ typ: "marker", ...claims }) } }, CUSTOM);
      expect(refused.status, JSON.stringify(claims)).toBe(401);
    }
    expect((await req(w, "/index.html", { headers: { [MARKER_HEADER]: await token({ typ: "marker", aud: CUSTOM }) } }, CUSTOM)).status).toBe(401);
    expect(w.sent).toEqual([{ script: SCRIPT, via: "DEMO_APPS" }]);
  });

  it("has the exchange page while Room only, and serves an open custom host to anyone, never indexed", async () => {
    const w = world();
    w.kv.set(CUSTOM, `demo:room:${GATE}:${EPOCH}:${SCRIPT}@${CUSTOM}`);
    const page = await req(w, "/__podster/enter", nav(), CUSTOM);
    expect([page.status, await page.text()]).toEqual([200, ENTER_PAGE]);
    w.kv.set(CUSTOM, `demo:open:${GATE}:${EPOCH}:${SCRIPT}@${CUSTOM}`);
    const open = await req(w, "/", {}, CUSTOM);
    expect([open.status, await open.text()]).toEqual([200, `APP BODY ${SCRIPT}`]);
    expect(open.headers.get("x-robots-tag")).toBe("noindex, nofollow, noarchive");
    expect((await req(w, "/__podster/enter", nav(), CUSTOM)).status).toBe(404);
    expect(w.sent).toEqual([{ script: SCRIPT, via: "DEMO_APPS" }]);
  });

  it("refuses an entry naming another host, the default host's form, and anything while Demos are off", async () => {
    const w = world();
    w.kv.set(CUSTOM, `demo:open:${GATE}:${EPOCH}:${SCRIPT}@other.customer.example`);
    expect((await req(w, "/", {}, CUSTOM)).status).toBe(404);
    w.kv.set(CUSTOM, `demo:open:${GATE}:${EPOCH}:${SCRIPT}`);
    expect((await req(w, "/", {}, CUSTOM)).status).toBe(404);
    // The custom form is never read on a default host.
    w.kv.set(HOST, `demo:open:${GATE}:${EPOCH}:${SCRIPT}@${HOST}`);
    expect((await req(w, "/")).status).toBe(404);
    for (const opts of [{ demos: false }, { previews: false }]) {
      const off = world(opts);
      off.kv.set(CUSTOM, `demo:open:${GATE}:${EPOCH}:${SCRIPT}@${CUSTOM}`);
      expect((await req(off, "/", {}, CUSTOM)).status, JSON.stringify(opts)).toBe(404);
      expect(off.sent).toEqual([]);
    }
    expect(w.sent).toEqual([]);
  });
});
