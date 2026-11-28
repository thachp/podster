// The parts of m8-preview-staging.mjs that touch nothing: its arguments, the plan of checks and the run's exit code, the
// app it previews and publishes, the content Worker's preview figures it holds staging to, and how it judges a preview
// host's and a production host's answers. Kept apart so m8-preview-staging-selftest.mjs can check them without a
// network, a secret or the e2e packages.
//
// The run is M8's staging acceptance (docs/m8-preview-plan.md, section 11 and step 12; issue 635's last criterion): with
// a disposable workroom, preview build B while production still serves build A, check both preview hostname paths and
// the access rules, then approve B and check production serves exactly that build.
import { createHash } from "node:crypto";
import { CONTENT_DOMAIN, STAGING, STAGING_APP, stagingOnly, WAITS } from "./m6-release-staging-lib.mjs";
export { CONTENT_DOMAIN, contentNotFoundProblem, defaultHostProblem, DEPLOY_GRANT, deployGrantProblem, markerBody, markerProblem, MARKER_PATH, RELEASE_DIRECTORY, REFUSED_SITE, secretProblem, slowestLine, STAGING, STAGING_APP, STAGING_ORG, unknownLabel } from "./m6-release-staging-lib.mjs";
export { codeHeaderProblems } from "./m6-code-app-staging-lib.mjs";
import { RELEASE_DIRECTORY } from "./m6-release-staging-lib.mjs";
import { codeHeaderProblems } from "./m6-code-app-staging-lib.mjs";

// ---- the content Worker's preview figures (apps/content/src/preview.ts and handle.ts; the self-test reads them there) ----

/** The two cookies the gate reads, by their exact names, and nothing else. */
export const SESSION_COOKIE = "__Host-podster_preview";
export const STATE_COOKIE = "__Host-podster_preview_state";
/** The state cookie's lifetime, and the session cookie's longest. */
export const STATE_COOKIE_MAX_AGE_S = 12 * 60 * 60;
export const SESSION_COOKIE_MAX_AGE_S = 60 * 60;
/** How long a ticket lives. */
export const TICKET_TTL_MS = 60_000;
/** The exchange page and the exchange. */
export const ENTER_PATH = "/__podster/enter";
/** The paths P15 asks for, on both kinds of host. The content Worker answers the whole prefix itself. */
export const PODSTER_PATHS = [ENTER_PATH, "/__podster/x", "/__podster/"];
/** Every method P15 sends to each of them. */
export const PODSTER_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
/** The one `sandbox` directive a preview answer carries, and production's. */
export const PREVIEW_SANDBOX = "sandbox allow-scripts allow-same-origin";
export const PRODUCTION_SANDBOX = "sandbox allow-scripts";
/** `robots.txt` on every preview host. */
export const PREVIEW_ROBOTS = "User-agent: *\nDisallow: /\n";
/** The exchange page's title, which nothing of an app's carries. */
export const ENTER_TITLE = "Opening the preview";
/** The start of the exchange page's own policy. */
export const ENTER_POLICY_START = "default-src 'none'";
/** `/v1/preview-access`'s limit for one person, counted before the host is looked at. */
export const ACCESS_PER_MINUTE = 30;
/** The application host's one page for every refusal (apps/web/lib/preview-access.ts). */
export const ACCESS_REFUSED_TITLE = "You can't open this preview";
/** The browsers spike P1 used, and the plan's "in each engine". */
export const ENGINES = ["chromium", "firefox", "webkit"];

/**
 * The production policy for a page on `origin` (`sandboxPolicy` in apps/content/src/handle.ts, decision 216), directive
 * for directive. A preview's is the same with `PREVIEW_SANDBOX` in place of its first directive.
 */
export function productionPolicy(origin) {
  return [PRODUCTION_SANDBOX, `default-src ${origin}`, `script-src ${origin}`, `style-src ${origin} 'unsafe-inline'`, `img-src ${origin} data:`, `connect-src ${origin}`, "frame-ancestors 'none'", "form-action 'none'", "base-uri 'none'"].join("; ");
}
export const previewPolicy = (origin) => productionPolicy(origin).replace(PRODUCTION_SANDBOX, PREVIEW_SANDBOX);

/** The headers every preview answer carries (the plan's 5.8; `previewFixedHeaders`), exactly. */
export function previewFixed(host) {
  return {
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "strict-transport-security": "max-age=31536000; includeSubDomains",
    "cache-control": "private, no-store, no-transform",
    "content-security-policy": previewPolicy(`https://${host}`),
    "x-robots-tag": "noindex, nofollow, noarchive",
    "origin-agent-cluster": "?1",
    "cross-origin-opener-policy": "same-origin",
  };
}

/** The app's headers that must never reach a visitor, as the module sends them. */
export const APP_HEADERS = ["set-cookie", "access-control-allow-credentials", "x-app-probe"];

/**
 * What's wrong with one answer from a preview host against the preview's fixed headers: each exactly, no
 * `Access-Control-Allow-Origin` at all, and none of the app's own headers. `exchangePage` checks the exchange page's
 * own policy instead of the app's. `cookies` allows a `Set-Cookie`, which only the gate and the exchange set.
 */
export function previewHeaderProblems(headers, host, { exchangePage = false, cookies = false } = {}) {
  const h = new Headers(headers);
  const problems = [];
  for (const [name, want] of Object.entries(previewFixed(host))) {
    if (name === "content-security-policy" && exchangePage) {
      const csp = h.get(name) ?? "";
      if (!csp.startsWith(ENTER_POLICY_START) || !csp.includes("frame-ancestors 'none'") || !csp.endsWith(PREVIEW_SANDBOX)) problems.push("the exchange page's policy isn't its own");
    } else if (h.get(name) !== want) problems.push(`${name} is ${JSON.stringify(h.get(name))}, not the preview's`);
  }
  if (h.has("access-control-allow-origin")) problems.push("it carries Access-Control-Allow-Origin");
  for (const name of APP_HEADERS) if (h.has(name) && !(cookies && name === "set-cookie")) problems.push(`it carries ${name}`);
  if (exchangePage && h.get("x-frame-options") !== "DENY") problems.push("the exchange page may be framed");
  return problems;
}

/**
 * What's wrong with one answer from a production host with code, against what it was before M8: the fixed headers,
 * `no-store`, readable by the origin `null` only, the production policy exactly (no `allow-same-origin`), no cookie, and
 * none of the headers only a preview answer carries.
 */
export function productionHeaderProblems(headers, host) {
  const h = new Headers(headers);
  const problems = codeHeaderProblems(headers);
  if (h.get("content-security-policy") !== productionPolicy(`https://${host}`)) problems.push("the policy isn't production's exactly");
  for (const name of ["x-robots-tag", "origin-agent-cluster", "cross-origin-opener-policy"]) if (h.has(name)) problems.push(`it carries ${name}, which only a preview answer may`);
  if (h.has("set-cookie")) problems.push("it set a cookie");
  return problems;
}

// ---- cookies, the state hash, and the flow's addresses ----

/** base64url with no padding. */
export const base64url = (bytes) => Buffer.from(bytes).toString("base64").replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

/** The state hash the API binds a ticket and a session to: SHA-256 of the state's random part, base64url. */
export const stateHash = (random) => base64url(createHash("sha256").update(random).digest());

/** The state cookie's random part, or null: 43 base64url characters, then optionally the round record. */
export function stateRandom(value) {
  const match = /^([A-Za-z0-9_-]{43})(?:\.[1-9][0-9]{0,2}\.(?:0|[1-9][0-9]{0,15}))?$/.exec(String(value ?? ""));
  return match ? match[1] : null;
}

/** One `Set-Cookie` of `name` from a list: its value and its attributes, lowercased, or null. */
export function cookieFrom(setCookies, name) {
  for (const line of setCookies ?? []) {
    const [pair, ...rest] = String(line).split(";");
    const at = pair.indexOf("=");
    if (at < 0 || pair.slice(0, at).trim() !== name) continue;
    return { value: pair.slice(at + 1).trim(), attrs: rest.map((a) => a.trim().toLowerCase()).filter(Boolean) };
  }
  return null;
}

/**
 * Why a preview cookie as set isn't host-only by the `__Host-` prefix, HttpOnly, Secure and `SameSite=Lax`, for at most
 * `maxAge` seconds, or null. Never prints the value.
 */
export function previewCookieProblem(cookie, maxAge) {
  if (!cookie) return "it wasn't set";
  const { attrs } = cookie;
  if (!attrs.includes("path=/")) return "it isn't for Path=/";
  if (!attrs.includes("secure")) return "it isn't Secure";
  if (!attrs.includes("httponly")) return "it isn't HttpOnly";
  if (!attrs.includes("samesite=lax")) return "it isn't SameSite=Lax";
  if (attrs.some((a) => a.startsWith("domain="))) return "it names a Domain";
  const age = attrs.find((a) => a.startsWith("max-age="));
  const seconds = age ? Number(age.slice("max-age=".length)) : NaN;
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > maxAge) return `its Max-Age isn't 1 to ${maxAge}`;
  return null;
}

/**
 * Where the gate sent a navigation with no session, judged: the application host's `/preview-access`, with this host,
 * a state hash and the path to come back to, and nothing else. Answers `{ problem, st }`.
 */
export function accessRedirect(location, host, back = "/") {
  let url;
  try {
    url = new URL(String(location));
  } catch {
    return { problem: "the redirect isn't an address" };
  }
  if (url.origin !== STAGING_APP || url.pathname !== "/preview-access") return { problem: "the redirect isn't the application host's /preview-access" };
  if (url.hash) return { problem: "the redirect carries a fragment" };
  if ([...url.searchParams.keys()].sort().join() !== "host,r,st") return { problem: "the redirect's query isn't host, st and r alone" };
  if (url.searchParams.get("host") !== host) return { problem: "the redirect names another host" };
  const st = url.searchParams.get("st");
  if (!/^[A-Za-z0-9_-]{43}$/.test(st)) return { problem: "the redirect's st isn't a state hash" };
  if (url.searchParams.get("r") !== back) return { problem: "the redirect's return path isn't the one asked for" };
  return { problem: null, st };
}

/**
 * The parts of `/v1/preview-access`'s answer: `https://<host>/__podster/enter#t=…&s=…&r=…`, with no query and the two
 * tokens only after `#`. Answers `{ problem, t, s, r }`.
 */
export function enterParts(redirect, host) {
  if (typeof redirect !== "string") return { problem: "no redirect" };
  const hash = redirect.indexOf("#");
  if (hash < 0) return { problem: "the redirect has no fragment" };
  if (redirect.slice(0, hash) !== `https://${host}${ENTER_PATH}`) return { problem: "the redirect isn't this host's exchange page, with no query" };
  const fragment = new URLSearchParams(redirect.slice(hash + 1));
  if ([...fragment.keys()].join() !== "t,s,r") return { problem: "the fragment isn't t, s and r" };
  const [t, s, r] = ["t", "s", "r"].map((name) => fragment.get(name));
  if (!TOKEN.test(t) || !TOKEN.test(s)) return { problem: "a token in the fragment isn't of its form" };
  return { problem: null, t, s, r };
}
/** A token: base64url claims, a dot, a base64url Ed25519 signature. */
const TOKEN = /^[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{86}$/;

/**
 * The same token with one character of its signature changed, well inside it: the last character of 64 bytes in
 * base64url carries padding bits a decoder may ignore, so changing it could leave the signature the same.
 */
export function forged(token) {
  const dot = token.indexOf(".");
  const at = dot + 11;
  const c = token[at];
  return `${token.slice(0, at)}${c === "A" ? "B" : "A"}${token.slice(at + 1)}`;
}

/** A `Cookie` header from name and value pairs, in order. */
export const cookieHeader = (pairs) => pairs.map(([name, value]) => (name === "" ? value : `${name}=${value}`)).join("; ");

/**
 * Whether a URL a browser asked for carries a token outside a fragment: a `t` or `s` in its query on a preview host, or
 * anything but `host`, `st` and `r` in `/preview-access`'s. A browser never puts a fragment in a request.
 */
export function urlCarriesToken(url, previewHosts) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const keys = [...parsed.searchParams.keys()];
  if (previewHosts.includes(parsed.hostname)) return keys.includes("t") || keys.includes("s");
  if (parsed.origin === STAGING_APP && parsed.pathname === "/preview-access") return keys.some((k) => !["host", "st", "r"].includes(k));
  return false;
}

/** The capabilities a signed-out discovery lists that reach a preview: none may (decision 253). An invitation's own preview is something else. */
export const previewCapabilities = (names) => names.filter((name) => /preview/i.test(name) && !/^preview_?invitation$/i.test(name));

// ---- the preview's state ----

/**
 * Why a room's preview isn't serving `releaseId` at `commit` with a build ID, or null. `replacement` is what the latest
 * attempt must be: null for none, or `{ id, state: "failed" }`.
 */
export function previewProblem(preview, { releaseId, commit, replacement }) {
  if (!preview || typeof preview !== "object") return "the room has no preview";
  if (preview.state !== "active") return `the preview is ${preview.state}`;
  const s = preview.serving;
  if (!s) return "nothing is serving";
  if (s.id !== releaseId) return "another preview release is serving";
  if (s.state !== "served" || s.commit_sha !== commit) return `the serving release is ${s.state} at another commit`;
  if (!/^bld_[0-9a-f]{32}$/.test(s.build_id ?? "")) return "the serving release has no build ID";
  if (replacement === null && preview.replacement !== null) return "a replacement is reported";
  if (replacement) {
    const r = preview.replacement;
    if (!r || r.id !== replacement.id) return "the replacement isn't the one asked for";
    if (r.state !== replacement.state) return `the replacement is ${r.state}, not ${replacement.state}`;
    if (replacement.state === "failed" && !/^[a-z][a-z0-9_]*$/.test(r.failure_code ?? "")) return "the failed replacement has no reason code";
  }
  return null;
}

/** The preview release states the job leaves for good. */
export const PREVIEW_SETTLED = ["served", "replaced", "unpublished", "failed"];

// ---- the app ----

/** The manifest: the entry module, by its name under worker/, and the app's one store. */
export const MANIFEST = { main: "index.js", store: true };

/** Whether `tag` is one this run writes into its app. */
const TAG = /^[a-z0-9-]{1,40}$/;

/**
 * The app's one module, as committed: plain JavaScript, nothing of Podster's in it, since the repository is public. It
 * answers **every** path it is asked for with JSON naming itself, the run's tag, the method and the path: so any answer
 * from the content Worker that is the app's is told by its body (P15). Every answer carries headers the content
 * Worker must drop. It reports its bindings' names, never their values.
 */
export function moduleSource(tag) {
  if (!TAG.test(tag)) throw new Error("not a tag");
  return String.raw`const TAG = ${JSON.stringify(tag)};
const DROPPED = { "set-cookie": "app_probe=1; Path=/; Secure", "access-control-allow-origin": "*", "access-control-allow-credentials": "true", "cache-control": "public, max-age=3600", "x-app-probe": "1" };
const json = (value) => new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json", ...DROPPED } });
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const base = { from: "module", tag: TAG, method: request.method, path: url.pathname, env: Object.keys(env || {}).sort() };
    if (url.pathname === "/api/echo" && request.method === "POST") {
      let received = null;
      try {
        received = await request.json();
      } catch {
        received = "unreadable";
      }
      return json({ ...base, received });
    }
    return json(base);
  },
};
`;
}

/** The page's text that names the build: the tag, in a page with nothing else of Podster's. */
export const pageOf = (tag) => `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>Build</title></head><body><h1 id="build">${tag}</h1></body></html>\n`;

/** The app's files for one build, by path in the repository: a page, the manifest and the module. */
export function appFiles(tag) {
  return {
    [`${RELEASE_DIRECTORY}/index.html`]: pageOf(tag),
    [`${RELEASE_DIRECTORY}/podster-app.json`]: `${JSON.stringify(MANIFEST)}\n`,
    [`${RELEASE_DIRECTORY}/worker/index.js`]: moduleSource(tag),
  };
}

/** The module's JSON answer, or null when the body isn't one from the module with this tag. */
export function moduleAnswer(body, tag) {
  try {
    const value = JSON.parse(body);
    return value?.from === "module" && value.tag === tag ? value : null;
  } catch {
    return null;
  }
}

/** Whether a body is anything the app gave, from either build: its module's JSON or its page. */
export const fromApp = (body, tags) => tags.some((tag) => moduleAnswer(body, tag) !== null || String(body).includes(`<h1 id="build">${tag}</h1>`));

// ---- P15: the prefix ----

/**
 * What the content Worker itself answers for `method` on `path` (P15): on a preview host, `/__podster/enter` is the
 * exchange page for GET and HEAD, the exchange for POST (refused here, since the run sends it cross-site), and 405 for
 * anything else; every other path under the prefix, and the whole prefix on a production host, is not-found.
 * Answers `{ status, body }`, the body null for the exchange page and for HEAD.
 */
export function podsterExpected(kind, path, method) {
  const bodyOf = (code) => (method === "HEAD" ? "" : `${code}\n`);
  if (kind === "preview" && path === ENTER_PATH) {
    if (method === "GET") return { status: 200, body: null, page: true };
    if (method === "HEAD") return { status: 200, body: "" };
    if (method === "POST") return { status: 403, body: bodyOf("preview_exchange_not_same_origin") };
    return { status: 405, body: bodyOf("method_not_allowed") };
  }
  return { status: 404, body: bodyOf("not_found") };
}

/** Why an answer under the prefix isn't the content Worker's own, or null. `tags` are the builds whose answers would be the app's. */
export function podsterProblem(answer, kind, path, method, tags) {
  if (fromApp(answer.body, tags)) return `${method} ${path} reached the app`;
  const want = podsterExpected(kind, path, method);
  if (answer.status !== want.status) return `${method} ${path} answered ${answer.status}, not ${want.status}`;
  if (want.page) return String(answer.body).includes(`<title>${ENTER_TITLE}</title>`) ? null : `${method} ${path} isn't the exchange page`;
  if (answer.body !== want.body) return `${method} ${path}'s body isn't the content Worker's own`;
  return null;
}

// ---- the plan ----

/** The test sign-up's takes one run spends, of 6 a minute and 40 a day across every run. The agent takes none. */
export const SIGN_UPS = [
  { who: "the room's owner", why: "owns the organization, the room and its repository, links the coding agent, asks for the previews, approves the releases, and goes through the preview flow from this machine. Taken only after the signed-out preflight" },
  { who: "the room's admin", why: "reviews and merges the tasks, and asks for both production releases with a deploy grant. Taken only once the owner's room shows release and previews answer" },
  { who: "a room member", why: "goes through the preview flow in each browser and from this machine, then is removed from the room, so the access epoch rises" },
  { who: "a person in another organization", why: "is refused the preview, in each browser and from this machine, and spends its own share of /v1/preview-access's limit" },
];

/** Engines named in a check's title. */
const each = "in Chromium, Firefox and WebKit";

/**
 * Every check, in the order it runs. A `notShown` check always says NOT SHOWN, with why, and doesn't change the exit
 * code. Every other check must pass for exit 0. IDs are the plan's (docs/m8-preview-plan.md, section 11), with `B` for
 * the real-browser cases and `X` for those this run adds.
 */
export const PLAN = [
  ["M8-P01", "Signed out: capabilities discovery lists no preview tool, and an unknown host on the content domain answers the content Worker's own not found"],
  ["M8-P02", "Build A is released to production through the real path (merged, asked for by a person with a deploy grant, approved, served); the default host serves A's marker, page and module"],
  ["M8-P03", "A preview of build B: queued at once, then served with B's commit and a build ID on a preview host of its own, while production's marker names A's release and commit throughout and after"],
  ["M8-P04", "Anonymous, from this machine: a navigation to the preview host is 303 to the application host's /preview-access with this host, the state's hash and the path, and sets a __Host- state cookie (HttpOnly, Secure, SameSite=Lax, no Domain); a fetch-style request is 401 preview_access_required; neither shows anything of B"],
  ["M8-P04B", `Anonymous, ${each}: opening the preview host ends on the application host's sign-in page, never B's content, and no request carried a token`],
  ["M8-P05", "The owner, from this machine: /v1/preview-access answers the host's exchange page with the ticket and session only in the fragment; the exchange page carries its own policy, COOP and DENY, and the edge injected nothing into it (spike P1's item owed to the edge); the exchange sets __Host-podster_preview (HttpOnly, Secure, SameSite=Lax, no Domain, at most an hour); then B's page, byte for byte, its marker, a read and a same-origin write reach the preview; every answer has noindex, private no-store, COOP same-origin, Origin-Agent-Cluster ?1, the preview CSP with allow-same-origin and no Access-Control-Allow-Origin; robots.txt disallows all"],
  ["M8-P05B", `A room member, ${each}: the preview host sends the browser through the application host and back through the fragment-ticket exchange to B's page; the session cookie is host-only, HttpOnly, Secure and Lax; a read and a write from the page reach B's module; no request carried a token outside a fragment, and the address keeps no fragment`],
  ["M8-X01", "Production's answers are unchanged by M8: the fixed headers, no-store, readable by origin null only, the production CSP exactly (no allow-same-origin), no cookie, and no X-Robots-Tag, COOP or Origin-Agent-Cluster"],
  ["M8-P06", "A person in another organization: /v1/preview-access answers preview_access_refused (404), the same as for an unknown host and for the production host"],
  ["M8-P06B", `A person in another organization, ${each}: opening the preview host ends on the application host's one refusal page, never B's content`],
  ["M8-P07", "Refused: a ticket exchanged with another state cookie, an expired ticket, a ticket taken to another host, a forged signature; the session cookie with another state cookie or with none; hand-set cookies without the prefix and with a __host- spelling; a duplicate session cookie; an exchange not from the same origin; /v1/preview-access without st"],
  ["M8-P07N", "A nameless cookie whose value reads __Host-podster_preview=…", { notShown: "on the wire it is the same Cookie header as the real cookie, so no request from outside a browser can show anything (spike P1, item 2): the browsers' refusal to store one from a sibling is the protection, and spike P1 saw all three refuse" }],
  ["M8-P07L", `/v1/preview-access past ${ACCESS_PER_MINUTE} asks a minute from one person answers 429 preview_access_limit with Retry-After, and preview_access_refused before it`],
  ["M8-P07b", "A write to the preview with a valid session, from a sibling's origin (Sec-Fetch-Site: same-site), is refused 403 preview_write_not_same_origin and never reaches the app"],
  ["M8-P15", `Every method (${PODSTER_METHODS.join(", ")}) to ${PODSTER_PATHS.join(", ")}, on the preview host with a valid session and on the production host, gets the content Worker's own answer, never the app's body, though the app answers every path`],
  ["M8-X02", "A request carrying Service-Worker: script is refused 403 no_service_workers on the preview host, with a valid session, and on the production host"],
  ["M8-X03", `Popups and frames, ${each}, from a page on no origin of Podster's: the preview host and the application host's /preview-access framed show nothing of B and make no exchange; a popup's opener handle to the preview is closed by COOP; a popup sent through /preview-access with a forced state hash is exchanged for nothing (401), and its handle is closed too`],
  ["M8-P08", "The member is removed from the room: within the wait their session is refused, and they get no new ticket (preview_access_refused)"],
  ["M8-P08B", `The removed member, ${each}: opening the preview host ends on the application host's one refusal page, never B's content`],
  ["M8-P09", "Data: a write on the preview isn't visible on production, and the reverse", { notShown: "not in step 12's brief: the preview's store is a different D1 database by construction (the plan's section 8), and showing it needs a store write and read path in the app this run doesn't carry" }],
  ["M8-P11", "A custom preview hostname, on the CI-only test domain: proof, active, the flow on that host, then disconnect", { notShown: "PR 650 (M8 step 10, the custom preview hostname) hadn't merged when this run was written; the change that follows it adds this check with the staging-dns environment's DNS token, as m6-custom-domain-staging.mjs does" }],
  ["M8-P12", "Publish B: a person's request names the preview release; the approval list shows B's build; approving with another build is 409 release_build_changed, and with none 400 invalid_argument; approving with B's build is served; production's marker then names the new release and B's commit, and its page and module are B's"],
  ["M8-P13", "Replace the preview after a publish request and before its approval: the approval still binds to the old build", { notShown: "not in step 12's brief, and the room's 2 upload attempts an hour would add another hour to the run; the binding is the API's specs' (release-approval)" }],
  ["M8-P10", "A failed replacement (a commit whose site holds _headers, which the release job refuses by name): the preview's replacement fails with a reason code, the preview goes on serving B, and production goes on serving the published B"],
  ["M8-P14", "Delete the preview: the preview host answers the content Worker's not found within the wait, the room reports no active preview, and production still serves the published B"],
].map(([id, title, flags = {}]) => ({ id, title, notShown: flags.notShown ?? null }));

const LABELS = { pass: "PASS", fail: "FAIL", notShown: "NOT SHOWN" };

/** Results by ID, printed as they come: PASS, FAIL or NOT SHOWN. */
export class Results {
  results = [];
  #say;
  #known;

  constructor(plan = PLAN, say = console.log) {
    this.#known = new Map(plan.map((entry) => [entry.id, entry]));
    this.#say = say;
  }

  /** `status` is `pass`, `fail` or `notShown`. Each planned ID gets one result, and no other ID gets any. */
  add(id, status, detail = "") {
    const entry = this.#known.get(id);
    if (!entry) throw new Error(`${id} isn't in the plan`);
    if (this.has(id)) throw new Error(`${id} already has a result`);
    if (!LABELS[status]) throw new Error(`${status} isn't a result`);
    if ((status === "notShown") !== Boolean(entry.notShown)) throw new Error(`${id} ${entry.notShown ? "is never shown" : "is judged"}`);
    this.results.push({ id, status, detail });
    this.#say(`${LABELS[status]} ${id.padEnd(8)} ${entry.title}${detail ? `\n              ${detail}` : ""}`);
  }

  has(id) {
    return this.results.some((r) => r.id === id);
  }

  passed(id) {
    return this.results.some((r) => r.id === id && r.status === "pass");
  }

  summary() {
    const count = (status) => this.results.filter((r) => r.status === status).length;
    return `${count("pass")} passed, ${count("fail")} failed, ${count("notShown")} not shown`;
  }
}

/** The run's exit code, and what it didn't show. 0 only when every judged check passed; NOT SHOWN never changes it. */
export function runOutcome(results, plan = PLAN) {
  const status = new Map(results.results.map((r) => [r.id, r.status]));
  const judged = plan.filter((entry) => !entry.notShown);
  const failed = judged.filter((entry) => status.get(entry.id) === "fail").map((entry) => entry.id);
  const unshown = judged.filter((entry) => status.get(entry.id) !== "pass").map((entry) => entry.id);
  return { code: failed.length || unshown.length || judged.length === 0 ? 1 : 0, failed, unshown, notShown: plan.filter((entry) => entry.notShown).map((entry) => entry.id) };
}

/** Exit codes, named once: the same as the M6 staging runs'. 3 here also means previews aren't on. */
export const EXIT = { passed: 0, failed: 1, refused: 2, notOn: 3 };

// ---- arguments ----

/**
 * The waits, in seconds, by flag: the M6 runs' four, and three of this run's own. `--upload-wait` is how long a release
 * may wait to be served once the room has used its 2 upload attempts in the rolling hour (`MAX_UPLOAD_ATTEMPTS_PER_ROOM_PER_HOUR`):
 * production A and preview B take both, so the publish and the failed replacement each wait for the first two to
 * leave the hour.
 */
export const RUN_WAITS = {
  ...WAITS,
  "--upload-wait": ["uploadWait", 4200, 7200],
  "--revoke-wait": ["revokeWait", 180, 600],
};
/** The room's upload attempts in a rolling hour, over its releases and previews together (decision 257). */
export const UPLOADS_PER_HOUR = 2;

export function parseArgs(argv, env = {}) {
  const options = { base: undefined, dryRun: false, help: false, contract: undefined, engines: [...ENGINES] };
  const limits = {};
  for (const [flag, spec] of Object.entries(RUN_WAITS)) {
    options[spec[0]] = spec[1];
    limits[flag] = spec[2] ?? 1800;
  }
  for (let at = 0; at < argv.length; at++) {
    const flag = argv[at];
    if (flag === "--dry-run") options.dryRun = true;
    else if (flag === "--help" || flag === "-h") options.help = true;
    else if (flag === "--base-url" || flag === "--contract" || flag === "--engines" || RUN_WAITS[flag]) {
      const value = argv[++at];
      if (value === undefined || value.startsWith("--")) return { error: `${flag} needs a value` };
      if (flag === "--base-url") options.base = value;
      else if (flag === "--contract") options.contract = value;
      else if (flag === "--engines") {
        const names = value.split(",");
        if (!names.length || names.some((name) => !ENGINES.includes(name)) || new Set(names).size !== names.length) return { error: `--engines takes a comma-separated list of ${ENGINES.join(", ")}` };
        options.engines = ENGINES.filter((name) => names.includes(name));
      } else {
        if (!/^\d+$/.test(value) || Number(value) < 10 || Number(value) > limits[flag]) return { error: `${flag} takes whole seconds from 10 to ${limits[flag]}` };
        options[RUN_WAITS[flag][0]] = Number(value);
      }
    } else return { error: `unknown argument ${flag}` };
  }
  if (options.help) return { options };
  options.base ??= env.PODSTER_E2E_BASE_URL;
  if (!options.base) return { error: "pass --base-url, or set PODSTER_E2E_BASE_URL" };
  const refusal = stagingOnly(options.base);
  if (refusal) return { error: refusal };
  options.base = STAGING;
  return { options };
}

export const USAGE = `Usage: node m8-preview-staging.mjs --base-url ${STAGING} [--dry-run] [--contract FILE] [--engines chromium,firefox,webkit]
       [--setup-wait S] [--merge-wait S] [--release-wait S] [--takedown-wait S] [--upload-wait S] [--revoke-wait S]

M8's staging acceptance run for previews (docs/m8-preview-plan.md, section 11 and step 12; issue 635). With a
disposable workroom: build A is released to production through the real path; a preview of build B is served while
production keeps serving A; the preview host's access rules are checked from this machine and in a real browser
(Chromium, Firefox and WebKit, started with child-env.mjs's environment); B is approved for publishing with its exact
build; production then serves B; a failed replacement keeps B on the preview; the preview is deleted. Run from GitHub
Actions (.github/workflows/m8-preview-staging.yml): the owner's machine can't reach ${CONTENT_DOMAIN}.

  --dry-run         check the configuration and the contract, and print the plan. Sends nothing anywhere.
  --contract        the OpenAPI contract read for the deploy grant's route. Defaults to packages/contracts/openapi.yaml.
  --engines         the browsers to drive, of ${ENGINES.join(", ")} (default all three). A browser case passes only when
                    every one named passes.
  --setup-wait      seconds to wait for the room's repository to be ready (default ${RUN_WAITS["--setup-wait"][1]}).
  --merge-wait      seconds to wait for each merge (default ${RUN_WAITS["--merge-wait"][1]}).
  --release-wait    seconds to wait for production A and preview B to be served (default ${RUN_WAITS["--release-wait"][1]}).
  --takedown-wait   seconds to wait for a host's answer to change (default ${RUN_WAITS["--takedown-wait"][1]}).
  --upload-wait     seconds to wait for the publish and the failed replacement, each of which waits for the room's
                    ${UPLOADS_PER_HOUR} upload attempts in the rolling hour (default ${RUN_WAITS["--upload-wait"][1]}, at most ${RUN_WAITS["--upload-wait"][2]}).
  --revoke-wait     seconds to wait for the removed member's session to be refused (default ${RUN_WAITS["--revoke-wait"][1]}).

  PODSTER_E2E_SIGNUP_SECRET     staging's test sign-up secret. Needed. Never printed.

  Refuses to start, exit 3, unless the contract's grant route gives a deploy grant; signed out, staging lists
  deploy_release; and ${CONTENT_DOMAIN} answers an unknown host with the content Worker's own not found. Then, after the
  owner's sign-up only: the room answers its release configuration and its preview (not previews_off), a request isn't
  refused release_not_available, and /v1/preview-access is a route (PREVIEW_TICKET_KEY set).

  It takes ${SIGN_UPS.length} test sign-ups, makes one public repository in podsterdev, merges three tasks, and uploads
  four times: production A, preview B, the publish of B and the failed replacement, so it waits up to an hour for the
  room's upload attempts. It cleans up: the preview deleted, release off (which unpublishes the app), the room private,
  grants taken back, the agent disconnected, sessions signed out. It can't delete the repository: it prints its name for
  the owner to archive or delete. Output carries IDs, statuses and reason codes only: person IDs print as their role,
  hosts as [app host], and no label, ticket, session or cookie is printed.

  Exit 0 only when every judged check passed (NOT SHOWN aside); 1 otherwise; 2 for a refused configuration or a failed
  preflight, with no sign-up taken; 3 when release or previews aren't on, with at most the owner's sign-up.`;
