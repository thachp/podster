// The content Worker's whole behaviour (M6 step 4(b), ADR 0010's "Where content is served" and "What content can
// reach", and stage 1 of its proposed revision for the request rules). It routes and never authorizes: what a host
// serves was decided in Rust and written as a serve entry, and this reads it. Everything it can't confirm answers
// not-found, or for a method other than GET and HEAD, today's refusal of that method: it fails closed.
//
// For each request:
//   0. A path where a certificate authority validates a name (`isValidationPath`) is this Worker's own not-found, on
//      every host, over HTTP and HTTPS, for every method, before anything else: nothing is read and no app is asked.
//   1. A GET or HEAD that carries a `Service-Worker` header is refused.
//   2. The host must be an app's default host, `<label>.<content domain>`, or a custom hostname: a host off the content
//      domain (step 8c). Any other name on the content domain, anything that isn't a host, and every host while no
//      content domain is configured, is not-found, and nothing is read for it.
//   3. A request that arrived over plain HTTP is sent to the same host and path over HTTPS, and nothing is read.
//   4. The stop for the whole domain: read at most once every 30 seconds for each running copy, and kept in memory
//      between. Set, or unreadable, and every host answers not-found.
//   5. The serve entry for the request's exact host: one read. Missing, unreadable, not a script's name, or a script
//      under another label than the host's: not-found. The API's applier enforces the label when it writes; this is
//      the second lock, and the public one. A custom hostname's entry is read only in its own form, which names that
//      very host (`customEntryScript`); the API writes it only while the room holds the name's live claim and
//      Cloudflare reports it `active`, and the hostname's object agrees.
//   6. The host's kind, static or with code, from the mark on its entry alone (`podster_core::serve_entry`, copied in
//      `names.ts`): an entry with code begins with the mark, and a static entry carries none and is read exactly as
//      before. The rules for each kind are `requests.ts`, the mirror of `podster_core::app_requests`. A static
//      host takes GET and HEAD only, as it always has. A host with code meets the rules for its kind, and then the
//      code-apps switch, **on since 2026-11-25**: an allowed preflight is answered here and never sent on; every
//      request sent on is sent with the dispatch's limits (`limits.ts`), and with none configured it is refused and
//      nothing of the app runs; a read is sent to the app as a static host's is; a write that passes every rule is
//      counted against its app's write budget (`counter.ts`, by the app's label) and then sent to the app with its
//      body, and over the budget, or with a budget that can't be read, it is refused and the app never sees it. Before
//      it is counted, a write is refused `507 app_storage_full` while its label's storage-cap key is there (issue 892, a
//      managed database at 500 MB), and `503 app_storage_unknown` while that key can't be read; so is a read, before it
//      is counted, since an app's code can write while it handles one (ruling 117). Every
//      answer for a host with code is never kept and is readable by the origin `null` only. With the switch off, a
//      host with code serves nothing, as before 2026-11-25. A read to a host with code is counted against its app's
//      read-dispatch cap (`counter.ts`'s `readCounter`, by the app's label, F-1 option A) before it is sent on, and over
//      that cap, or with one that can't be read, it is refused and the app's code never runs. A static host's reads
//      are never counted.
//   7. The script that entry names, asked of the namespace, with a request built from nothing: three of the
//      visitor's headers and nothing else of the visitor's. For a static host, a script that isn't there and any other
//      rejection of the dispatch are both not-found: a cached entry can name a script a takedown just deleted.
//   8. The answer's headers are built from nothing: four of the app's pass, a same-host `Location` on a redirect, and
//      then this Worker's own fixed set, the sandbox among them.
//
// For any method but GET and HEAD with the code-apps switch off: the `405` right after step 3, before anything is read.
// With it on, every step before 6 that would refuse answers that `405` instead, and so does a static host. A static
// host's answers are exactly what they were before.
//
// An answer from a host with code is held before its headers are sent (`hold.ts`, C09): a body that ends within the
// hold is sent whole with its exact length, one that fails within it is `502 app_error`, and one that outgrows it is
// streamed and aborted, never ended cleanly, if the app's body fails later.
//
// **Preview hosts** (M8 step 8; `docs/m8-preview-plan.md`, 5.3 to 5.8): a default host whose entry is in the preview form
// (`preview.ts`) is served only through the preview namespace's binding, `PREVIEW_APPS`, and only behind the gate:
//   - `/__podster/` and everything under it, in any case, is this Worker's own on **every** host, for every method,
//     right after step 1 and before any gate or dispatch: no app is ever asked for it. On a preview host,
//     `/__podster/enter` is the fixed exchange page (`GET`, `HEAD`) and the exchange (`POST`); every other path and
//     method there, and the whole prefix on every other host, is not-found.
//   - With the binding, the public keys or the application host's origin not configured, previews are off: no entry
//     is read in the preview form, so a preview host is not-found exactly as any host with no entry, and every host
//     answers exactly as it did before M8.
//   - On a preview host, after its entry: `robots.txt` is this Worker's own; a write not from the same origin is
//     refused; then the gate, the session bound to the state cookie, or a navigation sent round the flow; only then
//     the rules for its kind, as above, with its own headers (`previewFixedHeaders`).
//   - **A production host's answers are exactly what they were,** but for the prefix: no cookie is read or set, and
//     its headers and policy are unchanged.
//
// One thing is logged, and only for a dispatch that failed: its fixed class and the release's ID (`DispatchLog`).
// Nothing else of a request is ever logged: no message, host, label, path, header or body (ADR 0010's "Logs").
import { BUDGET_REFUSAL_STATUS, retryAfterSeconds } from "./budget";
import { READ_BUDGET_REFUSAL_STATUS, type ReadGate, type ReadRefusal, type WriteGate } from "./counter";
import { HOLD_MS, holdBody } from "./hold";
import type { DispatchLimits } from "./limits";
import { customEntryKind, defaultEntryKind, defaultHostLabel, isHost, isWrittenHost, onDomain, scriptLabel, scriptRelease, STOP_KEY, STORAGE_FULL_VALUE, storageFullKey } from "./names";
import { DEMO_MARK, demoCustomEntry, demoEntry, demoSandboxPolicy, demoScriptLabel } from "./demo";
import { cookiePairs, ENTER_PAGE, ENTER_PATH, ENTER_POLICY, gateCookies, isPodsterPath, MARKER_HEADER, nextRound, PREVIEW_MARK, PREVIEW_ROBOTS, previewCustomEntry, previewEntry, type PreviewEntry, type PreviewKeys, previewSandboxPolicy, readState, refusalCode, returnPathOk, SESSION_COOKIE, SESSION_COOKIE_MAX_AGE_S, setCookie, STATE_COOKIE, STATE_COOKIE_MAX_AGE_S, stateHash, STOPPED_PAGE, base64url, checkClaims, type TokenRefusal, type TokenType, verifiedClaims, writeAllowed, writeState } from "./preview";
import { allowedMethods, bodyWithinCap, CODE_ALLOW_ORIGIN, checkPreflight, checkRequest, forwardedHeaders, type HostKind, isJsonContentType, READ_HEADERS, REFUSAL_STATUS, type RequestClass } from "./requests";

/**
 * **The code-apps switch, on since 2026-11-25** (the M6 plan's gate for apps with code, on spike H's evidence). On, a
 * host whose release carries code is served by the rules for its kind (step 6 above). **Setting it to `false` turns
 * it off again, in this one line:** a read and an allowed preflight are then refused `503 code_apps_off`, every other
 * method gets the `405` before anything is read, and no app's code is asked. It is a constant, read from no binding,
 * variable or setting, so no configuration can turn it either way; the package's configuration test holds it so.
 */
export const CODE_APPS_ENABLED: boolean = true;

// The two folders a certificate authority reads on a name to validate it over HTTP: ACME's HTTP-01 and the PKI file
// method. Since the content zone routes every host here (`*/*`, M6 step 8c), a custom hostname's validation would reach
// this Worker, and an app answering it could get a certificate issued for a customer's name. So no request at or under
// them is ever sent to an app, on any host. The zone also has routes on these paths that run no Worker
// (`scripts/deploy-content`), so Cloudflare's edge answers its own validations; this is the second lock.
// `podster_core::release_tree`'s `VALIDATION_DIRECTORIES` keeps a release from holding files there, the third.
export const VALIDATION_PATHS = ["/.well-known/acme-challenge", "/.well-known/pki-validation"] as const;

/** Whether a request's path is at or under one of `VALIDATION_PATHS`, in any case, as the URL parser hands it over. */
export function isValidationPath(pathname: string): boolean {
  const path = pathname.toLowerCase();
  return VALIDATION_PATHS.some((dir) => path === dir || path.startsWith(`${dir}/`));
}

/** How long a read of a serve entry or of the stop may be cached where it was read: the shortest a read may ask for. */
export const KV_CACHE_SECONDS = 30;
/** How long one running copy keeps what it last read of the stop. */
export const STOP_KEPT_MS = 30_000;

/** The serve entries' namespace, as much of it as is used: one read of one key. */
export interface Entries {
  get(key: string, options: { cacheTtl: number }): Promise<string | null>;
}
/** The dispatch namespace, as much of it as is used. */
export interface Apps {
  /** The script by its name; for a host with code, with the limits its run is given (`limits.ts`). */
  get(name: string, args?: Record<string, never>, options?: { limits: DispatchLimits }): { fetch(request: Request): Promise<Response> };
}
/**
 * The one line this Worker logs: a dispatch that failed. Its fixed class, and the release's ID from the script's name
 * (null if the name isn't a script's, which a confirmed entry never is). Never the rejection's message, the host, the
 * label, the path, a header or a body. It is the signal of a platform outage, which a static host answers as
 * not-found and so can't show by its status. `dispatch_stream_error` is a host with code's body that failed after its
 * headers were sent (`hold.ts`, C09); a body that fails while held is `dispatch_error`, as a dispatch that throws.
 */
export type DispatchLog = { event: "dispatch_missing" | "dispatch_error" | "dispatch_stream_error"; release: string | null };

/** What one running copy remembers of the stop. Only a read that answered is remembered. */
export interface StopMemory {
  read: { at: number; stopped: boolean } | null;
}
/**
 * What serving previews needs, all three configured (M8 step 8, decision 258), or nothing: the preview namespace's
 * binding, the public keys tokens are checked with, and the application host's origin, where a viewer with no session
 * is sent for a ticket. Until the owner's wizard sets them, `Deps.previews` is null and every preview host is not-found.
 */
export interface Previews {
  apps: Apps;
  keys: PreviewKeys;
  accessOrigin: string;
}
export interface Deps {
  entries: Entries;
  apps: Apps;
  /** The time now, in milliseconds. Passed in, so no test waits. */
  now: () => number;
  /** Settles once `ms` milliseconds have passed: how long an app's body is held (`hold.ts`). Passed in, so no test waits. */
  wait: (ms: number) => Promise<void>;
  stop: StopMemory;
  /** The content domain, from configuration. Not a host, and every request is not-found. */
  domain: string;
  /**
   * The code-apps switch, as this request sees it. The Worker's entry passes `CODE_APPS_ENABLED` and nothing else.
   * While it is off, any method but GET and HEAD gets the `405` before anything is read, so no host's kind is learned
   * for it, and no rule for hosts with code applies to it.
   */
  codeApps: boolean;
  /**
   * The limits every dispatch is given, from two settings (`limits.ts`), or null when they aren't configured: then
   * every request to a host with code that would reach its app is refused `503 app_limits_unknown` before the app is
   * asked, or a write counted, and a static host is asked with no limits, as before.
   */
  limits: DispatchLimits | null;
  /**
   * The write counter: asked once for each write to a host with code that passes every rule here, right before the
   * write is sent to the app, and never for anything else. With the switch off it is never asked.
   */
  writes: WriteGate;
  /**
   * The read-dispatch counter (F-1, option A): asked once for each `GET` or `HEAD` to a host with code that passes
   * every rule here, right before it is sent to the app's code, and never for anything else: not a static host's read,
   * not a preflight, not a read refused before dispatch. With the switch off it is never asked.
   */
  reads: ReadGate;
  /** Where a failed dispatch's line goes. The Worker's entry writes it to the Worker's log; a test keeps it. */
  log: (line: DispatchLog) => void;
  /** Previews, when configured; null and every preview host is not-found. A production host never reads it. */
  previews: Previews | null;
  /**
   * The Demo namespace's binding (issue 979, slice G5), once the owner's `scripts/deploy-content` bound it; null and every
   * Demo host is not-found. Demos also need `previews`, whose public keys and application host their gate uses.
   */
  demos: Apps | null;
  /** 32 random bytes, for a new state cookie. Passed in, so a test can tell one from another. */
  random: () => Uint8Array;
}

/** The visitor's headers that go through to an app with a read. Each calls only for answer headers let through below. */
export const FORWARDED_REQUEST_HEADERS = READ_HEADERS;
/** The app's headers that go through to the visitor. `Location` is handled apart, on a redirect only. */
export const PASSED_RESPONSE_HEADERS = ["content-type", "content-length", "etag", "last-modified"] as const;
/**
 * Headers that say the body isn't the plain file. No request header that calls for one is sent, so an app's answer
 * that carries one is not served: passing the body without the header would hand the visitor bytes it can't read.
 */
const UNSERVABLE_RESPONSE_HEADERS = ["content-encoding", "content-range"] as const;
const REDIRECTS = [301, 302, 303, 307, 308];

/**
 * The sandbox, for a page on `origin` (decision 216). One policy, stated here once.
 *
 * `sandbox` with scripts allowed and nothing else: the page's origin is opaque, so it has no cookies and no storage,
 * and can't read another room's. The sources name the host itself, never the keyword for "this origin", which
 * matches nothing in a sandboxed page (spike C). No other word is ever added to the `sandbox` directive here: any
 * such word is a change to decision 216's stance and is the owner's, and the one that would give the page its real
 * origin back is forbidden for good, by a test.
 */
export function sandboxPolicy(origin: string): string {
  return [
    "sandbox allow-scripts",
    `default-src ${origin}`,
    `script-src ${origin}`,
    `style-src ${origin} 'unsafe-inline'`,
    `img-src ${origin} data:`,
    `connect-src ${origin}`,
    "frame-ancestors 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
}

/**
 * Who may read an answer, as `Access-Control-Allow-Origin`: any page, for a static host's files, as a sandboxed page
 * needs to load its own (spike C); the origin `null` only, for a host with code; and nobody, for a refused preflight,
 * so the browser sends nothing further.
 */
type ReadableBy = "*" | typeof CODE_ALLOW_ORIGIN | null;

/**
 * The host an answer is for: its origin, which the sandbox names, and whether it is a custom hostname.
 */
type Site = { origin: string; custom: boolean; preview: boolean; demo?: boolean };

/**
 * `Strict-Transport-Security`, for a year. On the content domain, which is Podster's own, it covers every name under the
 * host too. **A custom hostname is a customer's name** (step 8c, Proposed): no `includeSubDomains`, which on an apex name
 * would pin every other name of the customer's to HTTPS for a year, and no `preload`.
 */
export function hstsFor(custom: boolean): string {
  return custom ? "max-age=31536000" : "max-age=31536000; includeSubDomains";
}

/** The headers this Worker sets on every answer, an app's and its own. `own` answers are never kept by a browser. */
function fixedHeaders(headers: Headers, site: Site, own: boolean, readableBy: ReadableBy = "*"): Headers {
  if (site.preview) return previewFixedHeaders(headers, site);
  const origin = site.origin;
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  headers.set("strict-transport-security", hstsFor(site.custom));
  headers.set("cache-control", own ? "no-store" : "max-age=60, no-transform");
  // A sandboxed page is cross-origin to its own host, so its own files need this to load (spike C).
  if (readableBy !== null) headers.set("access-control-allow-origin", readableBy);
  headers.set("content-security-policy", sandboxPolicy(origin));
  return headers;
}

/**
 * The headers on every answer from a preview host, an app's and this Worker's own (the plan's 5.8; step 7's
 * requirements): the production set, but never kept anywhere (`private, no-store`, with `no-transform` kept), readable
 * by no other origin (no `Access-Control-Allow-Origin` at all: nothing before this sets one on a preview answer, and an
 * app's never passes), never indexed, in its own agent cluster, and
 * **`Cross-Origin-Opener-Policy: same-origin` forced on every answer**, whatever an app sends, so no preview page keeps
 * a window handle across the hop through the application host. The policy is production's with the preview sandbox.
 */
function previewFixedHeaders(headers: Headers, site: Site): Headers {
  headers.set("referrer-policy", "no-referrer");
  headers.set("x-content-type-options", "nosniff");
  headers.set("strict-transport-security", hstsFor(site.custom));
  headers.set("cache-control", "private, no-store, no-transform");
  // A Demo host's policy is its own (issue 979, slice G5), with the same sandbox.
  headers.set("content-security-policy", site.demo ? demoSandboxPolicy(site.origin) : previewSandboxPolicy(sandboxPolicy(site.origin)));
  headers.set("x-robots-tag", "noindex, nofollow, noarchive");
  headers.set("origin-agent-cluster", "?1");
  headers.set("cross-origin-opener-policy", "same-origin");
  return headers;
}

function own(request: Request, site: Site, status: number, code: string, extra: Record<string, string> = {}, readableBy: ReadableBy = "*"): Response {
  const headers = new Headers({ "content-type": "text/plain; charset=utf-8", ...extra });
  fixedHeaders(headers, site, true, readableBy);
  return new Response(request.method === "HEAD" ? null : `${code}\n`, { status, headers });
}

/**
 * Not-found: no entry, the stop, or anything that couldn't be confirmed. It asks the browser to drop what it cached
 * for this host, as a best effort and never a control (ADR 0010's "Unpublishing"). Only the cache: under the sandbox
 * an app has no cookies or storage to clear, and the cookies directive is the one under which a browser cleared a
 * sibling host's cookies in spike C.
 */
const notFound = (request: Request, site: Site) => own(request, site, 404, "not_found", { "clear-site-data": '"cache"' });

/** Whether the domain is stopped. Unreadable counts as stopped, and isn't remembered. */
async function stopped(deps: Deps): Promise<boolean> {
  const now = deps.now();
  const kept = deps.stop.read;
  if (kept && now - kept.at >= 0 && now - kept.at < STOP_KEPT_MS) return kept.stopped;
  try {
    // The key's presence is the stop. Whatever it holds, it is there.
    const isSet = (await deps.entries.get(STOP_KEY, { cacheTtl: KV_CACHE_SECONDS })) !== null;
    deps.stop.read = { at: now, stopped: isSet };
    return isSet;
  } catch {
    deps.stop.read = null;
    return true;
  }
}

/** A redirect's target, as a path on the same host, or null: an absolute path, or this origin followed by one. */
function sameHostPath(location: string, origin: string): string | null {
  // No control character, space or backslash: browsers read some of those as part of a scheme or a host.
  if (/[\u0000- \\\u007f]/.test(location)) return null;
  const path = location.startsWith(`${origin}/`) ? location.slice(origin.length) : location;
  return path.startsWith("/") && !path.startsWith("//") ? path : null;
}

/**
 * The request the app is sent, built from nothing: the URL, the method, the visitor's headers for its class, and for a
 * write the body as this Worker read it. The visitor's request object is never passed on or copied, so nothing else
 * of it can reach an app: no other header, and none of its settings. A write's `Content-Length` is the body's own,
 * set by the runtime from the bytes, never the visitor's claim, which could understate them.
 */
function requestForApp(request: Request, url: URL, cls: RequestClass, body: Uint8Array<ArrayBuffer> | null = null): Request {
  const headers = new Headers();
  for (const name of forwardedHeaders(cls)) {
    if (name === "content-length") continue;
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  return new Request(url.toString(), { method: request.method, headers, redirect: "manual", body });
}

/**
 * The app's answer, from the dispatch namespace: the one place an app is asked. Asking the namespace for a script that
 * isn't there returns without error; the fetch is what rejects, with exactly this message (spikes A and C). Any other
 * rejection is an error, and nothing is served for it.
 *
 * **A static host answers both as not-found** (fix of 2026-11-24). A takedown removes the serve entry first and then
 * deletes the script, but this Worker reads the entry with an edge cache (`KV_CACHE_SECONDS`, and up to 60 seconds by
 * KV's documentation), so for some seconds a cached entry can still name a script that is deleted or being deleted.
 * Staging saw that window answer `502 app_error` for 3 to 14 seconds after a suspension and after an unpublish
 * (M6-R14, 2026-11-23 and 2026-11-24): the rejection's message there was, by inference, something other than this
 * one; no spike recorded it and nothing logged it. A static release's script has no code of the app's to throw, so any rejection
 * is the platform's, and a script that can't be reached is one this Worker can't confirm: not-found, as everything
 * else it can't confirm. Nothing is served either way. A host with code keeps the split, since there a rejection can
 * be the app's own exception.
 *
 * **Every failure is logged, for both kinds of host,** as one `DispatchLog`: so an outage of the namespace, which every
 * static host now answers as not-found, still shows. The line carries the class and the release's ID and nothing else;
 * the rejection's message is never logged, since it may hold anything. A log that fails changes no answer.
 */
async function dispatch(deps: Deps, script: string, request: Request, limits: DispatchLimits | null = null): Promise<Response | "missing" | "error"> {
  try {
    // Every dispatch is given the limits when they are configured, a static host's too: its script should run no code
    // of an app's, but a host whose entry lost its code mark must not run a module unlimited. Only with no limits
    // configured is a static host asked with no options, so a missing setting never stops static sites serving.
    const app = limits === null ? deps.apps.get(script) : deps.apps.get(script, {}, { limits: { cpuMs: limits.cpuMs, subRequests: limits.subRequests } });
    return await app.fetch(request);
  } catch (error) {
    const missing = error instanceof Error && error.message === "Worker not found.";
    try {
      deps.log({ event: missing ? "dispatch_missing" : "dispatch_error", release: scriptRelease(script) });
    } catch {
      // Nothing: the answer is the same with or without the line.
    }
    return missing ? "missing" : "error";
  }
}

/** Whether a method is one a static host takes: the only ones any host has ever been served for. */
const isRead = (method: string) => method === "GET" || method === "HEAD";

/**
 * A write's body, read up to the cap and no further: its bytes, or null at the first chunk over the cap. A body that
 * came with a `Content-Length` is counted too, so a length that understates it changes nothing.
 */
async function bodyWithin(request: Request): Promise<Uint8Array<ArrayBuffer> | null> {
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let counted = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      counted += value.byteLength;
      if (!bodyWithinCap(counted)) return null;
      chunks.push(value);
    }
  } finally {
    // Whatever is left is never read: a body over the cap is not taken in.
    reader.cancel().catch(() => {});
  }
  const body = new Uint8Array(counted);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

/**
 * The headers on a cap's refusal: for a spent cap, when to come back, as a `Retry-After` in whole seconds. The wait is
 * readable by the page, so it can tell its visitor when to try again. A preview page is same-origin, so it reads the
 * header with no exposure, and no preview answer carries any `Access-Control-` header.
 */
function budgetWait(refusal: { code: string; retryAfterMs?: bigint }, site: Site): Record<string, string> {
  if (refusal.retryAfterMs === undefined) return {};
  const expose: Record<string, string> = site.preview ? {} : { "access-control-expose-headers": "retry-after" };
  return { "retry-after": String(retryAfterSeconds(refusal.retryAfterMs)), ...expose };
}

/** The statuses of a request refused at the storage cap, a write or a code-running read: full, `507`; a cap that can't be read, `503`. */
export const STORAGE_REFUSAL_STATUS = { full: 507, unknown: 503 } as const;

/**
 * Whether a label's app may still run, by its storage-cap key (issue 892, `podster_core::app_storage`): `room` when the
 * key isn't there, `full` when it holds exactly `STORAGE_FULL_VALUE`, and `unknown` when it can't be read or holds
 * anything else. One read, cached as a serve entry's is.
 */
async function storageOf(deps: Deps, label: string): Promise<"room" | "full" | "unknown"> {
  const key = storageFullKey(label);
  if (key === null) return "unknown";
  try {
    const value = await deps.entries.get(key, { cacheTtl: KV_CACHE_SECONDS });
    return value === null ? "room" : value === STORAGE_FULL_VALUE ? "full" : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * The storage cap's refusal of a request that would run a label's code (issue 892, ruling 117): `507 app_storage_full`
 * while its key is there, `503 app_storage_unknown` while it can't be read or holds anything else, and null while the
 * app has room. A script with no label fails closed as unknown.
 */
async function storageRefusal(deps: Deps, label: string | null, asCode: (status: number, code: string) => Response): Promise<Response | null> {
  const storage = label === null ? "unknown" : await storageOf(deps, label);
  if (storage === "room") return null;
  return asCode(STORAGE_REFUSAL_STATUS[storage], storage === "full" ? "app_storage_full" : "app_storage_unknown");
}

/**
 * A request to a host whose release carries code. The rules for its kind come first, each refusal with its own code
 * and status, so a page can tell what it got wrong. Then, with the switch off, a read or an allowed preflight is
 * refused `503 code_apps_off` and nothing of the app runs. With it on:
 *
 * - **An allowed preflight** is answered here, `204` with the fixed allowance (`checkPreflight`), and never sent on.
 * - **Every request sent on** is sent with the dispatch's limits; with none configured it is refused
 *   `503 app_limits_unknown`, before a write is counted, and the app is never asked.
 * - **A read** is sent to the app with the read's three headers, at the visitor's exact path and query, as a static
 *   host's is. So the release marker's own request reaches the script at exactly the marker's path, where the
 *   platform serves the marker's static file before the app's code can answer it (spike H, item 1). The answer passes
 *   as a static host's does, the same four headers and a redirect only to a path on this host, but never kept.
 * - **A write** is counted against its app's write budget and then sent to the app, in that order: **the counter is
 *   asked before the app is**, so a write over the budget never reaches the app, and a write the app then fails still
 *   counts (the plan's S6). A write this Worker refuses itself, before the count, isn't counted. The count is the
 *   app's, by its label, the same across its releases and its hosts. Over the budget, `429` with when to come back; a
 *   budget that can't be read, `503`.
 * - **The storage cap** (issue 892) comes before either is counted: while the label's key says a managed database is
 *   full, a write and a read are both refused, `507 app_storage_full`, and a key that can't be read refuses both,
 *   `503 app_storage_unknown`. A read is refused too because an app's code can write while it handles one (ruling 117,
 *   F-1 of the managed services review); a code app's own static assets come through the same dispatch, so they are
 *   refused with it. A static host never comes here, so its files still serve.
 * - **A read** is counted first too, against its app's read-dispatch cap (F-1, option A), since an app's code can write
 *   to its store while it handles one. Over the cap, `429` with when to come back; a cap that can't be read, `503`; and
 *   the app's code is never asked. A static host's reads are never counted, so its files are still served.
 *
 * A script that isn't there is not-found; any other failure of the dispatch, an app that throws or passes a limit
 * among them, is `502 app_error`, with nothing of the app's message in it; so is an answer whose body fails while it is
 * held, before its headers are sent (`sendHeld`, C09). Every answer here is never kept and is
 * readable by the origin `null` only, an app's included, except a refused preflight's, which is readable by nobody,
 * so the browser sends nothing further.
 */
async function codeHost(request: Request, url: URL, site: Site, script: string, deps: Deps): Promise<Response> {
  const asCode = (status: number, code: string, extra: Record<string, string> = {}) => own(request, site, status, code, extra, CODE_ALLOW_ORIGIN);
  const checked = checkRequest("code", {
    method: request.method,
    contentType: request.headers.get("content-type"),
    contentLength: request.headers.get("content-length"),
    serviceWorker: request.headers.has("service-worker"),
    upgrade: request.headers.has("upgrade"),
  });
  if (!checked.ok) {
    const allow = checked.refusal === "method_not_allowed" ? { allow: allowedMethods("code").join(", ") } : undefined;
    return asCode(REFUSAL_STATUS[checked.refusal], checked.refusal, allow);
  }
  if (checked.value === "preflight") {
    const preflight = checkPreflight("code", request.headers.get("access-control-request-method"), request.headers.get("access-control-request-headers"));
    if (!preflight.ok) return own(request, site, 403, preflight.refusal, {}, null);
    if (!deps.codeApps) return own(request, site, 503, "code_apps_off", {}, null);
    // The allowance is fixed, whatever was asked, and readable by the origin `null`, so the browser sends the write.
    const headers = new Headers({
      "access-control-allow-methods": preflight.value.allowMethods,
      "access-control-allow-headers": preflight.value.allowHeaders,
    });
    fixedHeaders(headers, site, true, preflight.value.allowOrigin);
    return new Response(null, { status: 204, headers });
  }
  // A read with the switch off: nothing of the app runs.
  if (checked.value === "read" && !deps.codeApps) return asCode(503, "code_apps_off");
  // Everything from here reaches the app, so it runs only within the dispatch's limits.
  const limits = deps.limits;
  if (limits === null) return asCode(503, "app_limits_unknown");
  // The label is the script's, which a confirmed entry always has.
  const label = scriptLabel(script);
  if (checked.value === "write") {
    const body = await bodyWithin(request);
    if (body === null) return asCode(REFUSAL_STATUS.write_too_large, "write_too_large");
    // The storage cap first (issue 892): while the label's key says its managed database is full, the write is refused
    // before it is counted, and the app never sees it. A key that can't be read, or holds anything but the value the
    // private API writes, refuses too: it fails closed.
    const storage = await storageRefusal(deps, label, asCode);
    if (storage !== null) return storage;
    // Then counted.
    const budget = label === null ? null : await deps.writes.admit(label);
    if (budget === null || !budget.ok) {
      const refusal = budget === null ? ({ code: "write_budget_unknown" } as const) : budget.refusal;
      return asCode(BUDGET_REFUSAL_STATUS[refusal.code], refusal.code, budgetWait(refusal, site));
    }
    // Then sent on.
    const answer = await dispatch(deps, script, requestForApp(request, url, "write", body), limits);
    if (answer === "missing") return asCode(404, "not_found", { "clear-site-data": '"cache"' });
    if (answer === "error") return asCode(502, "app_error");
    // A write's answer is the app's, but never a redirect, a part, or a body that isn't the plain bytes.
    if (answer.status < 200 || answer.status === 206 || (answer.status >= 300 && answer.status < 400) || UNSERVABLE_RESPONSE_HEADERS.some((name) => answer.headers.has(name))) return asCode(502, "app_answer_unservable");
    // A status that can't carry a body gets none, and no length for the body that was dropped.
    const bodiless = [204, 205].includes(answer.status);
    const headers = new Headers();
    for (const name of PASSED_RESPONSE_HEADERS) {
      const value = answer.headers.get(name);
      if (value !== null && !(bodiless && name === "content-length")) headers.set(name, value);
    }
    fixedHeaders(headers, site, true, CODE_ALLOW_ORIGIN);
    return bodiless ? new Response(null, { status: answer.status, headers }) : await sendHeld(deps, script, answer, headers, () => asCode(502, "app_error"));
  }
  // A read runs the app's code too, and that code can write to its databases while it handles one, so the storage cap
  // refuses it the same way, before it is counted (ruling 117, F-1 of the managed services review). A code app's own
  // static assets reach it through the same dispatch and can't be told apart, so they are refused with it; a static
  // host's files never come here and still serve.
  const storage = await storageRefusal(deps, label, asCode);
  if (storage !== null) return storage;
  // Then counted against the app's read-dispatch cap (F-1 of the M6 review), so a read over it never runs the app's code.
  const counted = label === null ? null : await deps.reads.admit(label);
  if (counted === null || !counted.ok) {
    const refusal: ReadRefusal = counted === null ? { code: "read_budget_unknown" } : counted.refusal;
    return asCode(READ_BUDGET_REFUSAL_STATUS[refusal.code], refusal.code, budgetWait(refusal, site));
  }
  // Then sent on exactly as a static host's is: the visitor's URL, so its exact path and query, and three headers.
  const answer = await dispatch(deps, script, requestForApp(request, url, "read"), limits);
  if (answer === "missing") return asCode(404, "not_found", { "clear-site-data": '"cache"' });
  if (answer === "error") return asCode(502, "app_error");
  return await passRead(request, answer, site, CODE_ALLOW_ORIGIN, () => asCode(404, "not_found", { "clear-site-data": '"cache"' }), () => asCode(502, "app_answer_unservable"), (headers) => sendHeld(deps, script, answer, headers, () => asCode(502, "app_error")));
}

/**
 * A host with code's answer with a body, held before its headers are sent (`hold.ts`, C09). Whole: sent with its exact
 * length. Failed within the hold: `failed()`, this Worker's own error, and logged as a failed dispatch. Outgrown:
 * streamed, and errored, never ended cleanly, if the app's body fails later, which is logged too.
 */
async function sendHeld(deps: Deps, script: string, answer: Response, headers: Headers, failed: () => Response): Promise<Response> {
  if (answer.body === null) return new Response(null, { status: answer.status, headers });
  const log = (event: DispatchLog["event"]) => {
    try {
      deps.log({ event, release: scriptRelease(script) });
    } catch {
      // Nothing: the answer is the same with or without the line.
    }
  };
  // An event stream is meant to be read as it comes, so it isn't held for any time; it is still errored, never ended
  // cleanly, if the app's body fails.
  const eventStream = (answer.headers.get("content-type") ?? "").trim().toLowerCase().startsWith("text/event-stream");
  const held = await holdBody(answer.body, eventStream ? Promise.resolve() : deps.wait(HOLD_MS), () => log("dispatch_stream_error"));
  if (held.kind === "failed") {
    log("dispatch_error");
    return failed();
  }
  if (held.kind === "whole") {
    headers.set("content-length", String(held.length));
    return new Response(held.body, { status: answer.status, headers });
  }
  return new Response(held.body, { status: answer.status, headers });
}

/**
 * An app's answer to a read, as the visitor gets it: refused if it is an interim answer, a part or a body that isn't
 * the plain file; a redirect only to a path on this host, and otherwise `offHost`; then four of the app's headers and
 * this Worker's own. A static host's answer may be kept for a minute and read by any page; a host with code's
 * (`readableBy` the origin `null`) is never kept.
 */
function passRead(request: Request, answer: Response, site: Site, readableBy: ReadableBy, offHost: () => Response, unservable: () => Response, send?: (headers: Headers) => Promise<Response>): Response | Promise<Response> {
  const headers = new Headers();
  if (answer.status < 200 || answer.status === 206 || UNSERVABLE_RESPONSE_HEADERS.some((name) => answer.headers.has(name))) return unservable();
  if (answer.status >= 300 && answer.status < 400 && answer.status !== 304) {
    const path = REDIRECTS.includes(answer.status) ? sameHostPath(answer.headers.get("location") ?? "", site.origin) : null;
    // A redirect anywhere but a path on this host is never passed on.
    if (path === null) return offHost();
    headers.set("location", path);
  }
  for (const name of PASSED_RESPONSE_HEADERS) {
    const value = answer.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  // A host with code's answers are never kept (`CODE_CACHE_CONTROL`): this Worker can't tell its static files' from
  // its script's.
  fixedHeaders(headers, site, readableBy === CODE_ALLOW_ORIGIN, readableBy);
  // A status that can't carry a body gets none, whatever the app sent.
  const bodiless = request.method === "HEAD" || [204, 205, 304].includes(answer.status);
  // A host with code's body is held first (`sendHeld`); a static host's is passed as it comes.
  if (!bodiless && send) return send(headers);
  return new Response(bodiless ? null : answer.body, { status: answer.status, headers });
}

/** A static host's read: the one dispatch, and its answer passed as a static host's always is. */
async function staticRead(request: Request, url: URL, site: Site, script: string, deps: Deps): Promise<Response> {
  const answer = await dispatch(deps, script, requestForApp(request, url, "read"), deps.limits);
  // A static release's script runs no code of the app's, so a rejection can only be the platform's own, and it
  // can't be told from a script that is gone: not-found, whatever its message. See `dispatch`.
  if (answer === "missing" || answer === "error") return notFound(request, site);
  return passRead(request, answer, site, "*", () => notFound(request, site), () => own(request, site, 502, "app_answer_unservable"));
}

// ---------------------------------------------------------------------------------------------------------------------
// Preview hosts (M8 step 8)
// ---------------------------------------------------------------------------------------------------------------------

/**
 * A gated host's entry, confirmed: a preview's, in its own form with a script under this host's own label and previews
 * configured; or a Room-only Demo's (slice G5), whose `slot` is the room's Demo gate ID and `kind` static, with Demos and
 * previews configured. The gate reads only the slot and the epoch, so it is the same for both.
 */
type PreviewHost = { entry: Pick<PreviewEntry, "slot" | "epoch" | "kind" | "script">; previews: Previews };

/**
 * Which preview host a request is on: a default preview host by its label, or a custom preview hostname (M8 step 10),
 * a host off the content domain, by its own name.
 */
type PreviewAt = { label: string } | { custom: string };

/**
 * The entry read as a preview host's, or null: not the preview form, previews off, or on a default host a script under
 * another label, on a custom one an entry naming another host (`previewCustomEntry`). A custom hostname's script is the
 * API's applier's to hold to the slot's own label, as production's custom hostname's is.
 */
function confirmedPreview(value: string, at: PreviewAt, deps: Deps): PreviewHost | null {
  if (deps.previews === null) return null;
  const entry = "label" in at ? previewEntry(value) : previewCustomEntry(at.custom, value);
  if (entry === null || ("label" in at && scriptLabel(entry.script) !== at.label)) return null;
  return { entry, previews: deps.previews };
}

/**
 * Whether a request is a top-level navigation, the only kind the gate sends round the flow (the plan's 5.3, step 1):
 * `GET` with `Sec-Fetch-Mode: navigate`, or with no `Sec-Fetch-Mode` and an `Accept` that names `text/html`.
 */
function isNavigation(request: Request): boolean {
  if (request.method !== "GET") return false;
  const mode = request.headers.get("sec-fetch-mode");
  if (mode !== null) return mode === "navigate";
  return (request.headers.get("accept") ?? "").toLowerCase().includes("text/html");
}

/** The two cookies, or null when an exact name came twice: then nothing of either is used. */
function previewCookies(request: Request) {
  const found = gateCookies(cookiePairs(request.headers.get("cookie")));
  return found === "duplicate" ? null : found;
}

/** A token's claims if it verifies and passes every check for `typ` here; otherwise why not (null when unreadable). */
async function passes(token: string, typ: TokenType, request: Request, url: URL, host: PreviewHost, hash: string | null, deps: Deps): Promise<{ ok: true; sid: string | null; exp: number } | { ok: false; refusal: TokenRefusal | null }> {
  const claims = await verifiedClaims(token, host.previews.keys);
  if (claims === null) return { ok: false, refusal: null };
  const refusal = checkClaims(claims, typ, { host: url.hostname, now: deps.now(), entrySlot: host.entry.slot, entryEpoch: host.entry.epoch, stateHash: hash, path: url.pathname, method: request.method });
  return refusal === null ? { ok: true, sid: claims.sid, exp: claims.exp } : { ok: false, refusal };
}

/**
 * **The gate** (the plan's 5.3, steps 1 and 7, and 5.4): null when the request may go on to the app, or the answer.
 *
 * - A marker token, in `MARKER_HEADER`, for the release job's marker fetch: that path, with `GET`, and nothing else; a
 *   request that carries one is decided by it alone.
 * - Otherwise the session cookie, verified, for this host, slot and epoch, **and bound to this browser's state cookie**:
 *   its `st` must be the SHA-256 of the state sent with it.
 * - Refused, a navigation goes round the flow, at most twice a minute (the loop guard): a state cookie is set if there
 *   is none of its form, kept if there is, with the round recorded, and the browser is sent to the application host's
 *   `/preview-access` with this host, the state's hash and the path to come back to, none of them a credential.
 *   Past the guard, a fixed `401` page. Anything that isn't a navigation is `401`, never a redirect.
 */
async function gate(request: Request, url: URL, site: Site, host: PreviewHost, deps: Deps): Promise<Response | null> {
  const required = (code: string) => own(request, site, 401, code);
  const marker = request.headers.get(MARKER_HEADER);
  if (marker !== null) {
    const checked = await passes(marker, "marker", request, url, host, null, deps);
    return checked.ok ? null : required(refusalCode(checked.ok ? null : checked.refusal));
  }
  const cookies = previewCookies(request);
  const state = readState(cookies?.state ?? null);
  let refusal: TokenRefusal | null = null;
  if (cookies !== null && cookies.session !== null && state !== null) {
    const checked = await passes(cookies.session, "session", request, url, host, await stateHash(state.random), deps);
    if (checked.ok) return null;
    refusal = checked.refusal;
  }
  if (!isNavigation(request)) return required(refusalCode(refusal));
  const round = nextRound(state?.rounds ?? null, deps.now());
  if (round === "stop") {
    const headers = new Headers({ "content-type": "text/html; charset=utf-8" });
    fixedHeaders(headers, site, true);
    return new Response(STOPPED_PAGE, { status: 401, headers });
  }
  const random = state?.random ?? base64url(deps.random().slice(0, 32));
  const back = `${url.pathname}${url.search}`;
  const target = new URL("/preview-access", host.previews.accessOrigin);
  target.searchParams.set("host", url.hostname);
  target.searchParams.set("st", await stateHash(random));
  target.searchParams.set("r", returnPathOk(back) ? back : "/");
  const headers = new Headers({ "content-type": "text/plain; charset=utf-8", location: target.toString() });
  headers.append("set-cookie", setCookie(STATE_COOKIE, writeState({ random, rounds: round }), STATE_COOKIE_MAX_AGE_S));
  fixedHeaders(headers, site, true);
  return new Response(`preview_access_required\n`, { status: 303, headers });
}

/** The largest exchange body read: a ticket, a session and a return path, with room to spare. */
const MAX_EXCHANGE_BYTES = 16 * 1024;

/**
 * **The exchange** (the plan's 5.3, step 6): `POST /__podster/enter` with `{ t, s, r }`. Refused `403` unless
 * `Sec-Fetch-Site: same-origin` and `Origin` is exactly this host. Then the ticket and the session must each verify and
 * pass, for this host, slot and epoch and this browser's state cookie, and name the same session; only then is the
 * session set as its cookie, for no longer than it lives and at most an hour, the state cookie refreshed with its round
 * record cleared, and `200 { r }` answered, `r` a path on this host. Anything else is `401`, and sets nothing.
 */
async function exchange(request: Request, url: URL, site: Site, host: PreviewHost, deps: Deps): Promise<Response> {
  if (request.headers.get("sec-fetch-site") !== "same-origin" || request.headers.get("origin") !== `https://${url.hostname}`) return own(request, site, 403, "preview_exchange_not_same_origin");
  const refused = (refusal: TokenRefusal | null = null) => own(request, site, 401, refusalCode(refusal));
  const type = request.headers.get("content-type");
  if (type === null || !isJsonContentType(type)) return refused();
  const body = await bodyUpTo(request, MAX_EXCHANGE_BYTES);
  if (body === null) return refused();
  let asked: unknown;
  try {
    asked = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    return refused();
  }
  if (typeof asked !== "object" || asked === null || Array.isArray(asked)) return refused();
  const fields = asked as Record<string, unknown>;
  if (Object.keys(fields).sort().join() !== "r,s,t" || typeof fields.t !== "string" || typeof fields.s !== "string" || typeof fields.r !== "string") return refused();
  const cookies = previewCookies(request);
  const state = readState(cookies?.state ?? null);
  if (state === null) return refused("StateMismatch");
  const hash = await stateHash(state.random);
  const ticket = await passes(fields.t, "ticket", request, url, host, hash, deps);
  if (!ticket.ok) return refused(ticket.refusal);
  const session = await passes(fields.s, "session", request, url, host, hash, deps);
  if (!session.ok) return refused(session.refusal);
  if (ticket.sid === null || ticket.sid !== session.sid) return refused();
  const maxAge = Math.min(SESSION_COOKIE_MAX_AGE_S, Math.floor((session.exp - deps.now()) / 1000));
  if (maxAge < 1) return refused("Expired");
  const back = returnPathOk(fields.r) ? fields.r : "/";
  const headers = new Headers({ "content-type": "application/json" });
  headers.append("set-cookie", setCookie(SESSION_COOKIE, fields.s, maxAge));
  headers.append("set-cookie", setCookie(STATE_COOKIE, writeState({ random: state.random, rounds: null }), STATE_COOKIE_MAX_AGE_S));
  fixedHeaders(headers, site, true);
  return new Response(JSON.stringify({ r: back }), { status: 200, headers });
}

/** A body read up to `cap` bytes and no further: its bytes, or null past the cap. */
async function bodyUpTo(request: Request, cap: number): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let counted = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      counted += value.byteLength;
      if (counted > cap) return null;
      chunks.push(value);
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const body = new Uint8Array(counted);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.byteLength;
  }
  return body;
}

/**
 * **`/__podster/` and everything under it,** on every host and for every method, after the validation folders and the
 * service-worker refusal and before anything else (the plan's 5.3, P15). An app is never asked for any of it: this
 * returns this Worker's own answer in every case. Only a preview host's `/__podster/enter` is anything but not-found:
 * the fixed exchange page for `GET` and `HEAD`, the exchange for `POST`, and `405` for any other method there. The
 * host's entry is read only to tell a preview host from any other, so each answer carries its own kind's headers.
 */
async function podsterPath(request: Request, url: URL, site: Site, label: string | null, deps: Deps): Promise<Response> {
  if ((label === null && !site.custom) || url.protocol !== "https:" || (await stopped(deps))) return notFound(request, site);
  let value: string | null;
  try {
    value = await deps.entries.get(url.hostname, { cacheTtl: KV_CACHE_SECONDS });
  } catch {
    return notFound(request, site);
  }
  if (value === null || deps.previews === null) return notFound(request, site);
  const demo = value.startsWith(DEMO_MARK);
  if (!demo && !value.startsWith(PREVIEW_MARK)) return notFound(request, site);
  const previewSite: Site = { ...site, preview: true, demo };
  // A Demo host's way in exists only while it is behind the gate: an open one has nothing to exchange.
  const at: PreviewAt = label === null ? { custom: url.hostname } : { label };
  const host = demo ? confirmedDemo(value, at, deps, true)?.gated ?? null : confirmedPreview(value, at, deps);
  if (host === null || url.pathname !== ENTER_PATH) return notFound(request, previewSite);
  if (request.method === "POST") return await exchange(request, url, previewSite, host, deps);
  if (request.method !== "GET" && request.method !== "HEAD") return own(request, previewSite, 405, "method_not_allowed", { allow: "GET, HEAD, POST" });
  const headers = new Headers({ "content-type": "text/html; charset=utf-8" });
  fixedHeaders(headers, previewSite, true);
  headers.set("content-security-policy", ENTER_POLICY);
  headers.set("x-frame-options", "DENY");
  return new Response(request.method === "HEAD" ? null : ENTER_PAGE, { status: 200, headers });
}

/**
 * **A preview host's request**, after its entry was read and found in the preview form (the plan's 5.3 to 5.8). Not
 * confirmed, or previews off, and it is not-found. Then, in order: `robots.txt`, this Worker's own, before the gate; a
 * write not from this very origin, refused; the gate; and only then the rules for its kind, exactly as a production
 * host of that kind has them, dispatched through the preview namespace's binding and never production's, with this
 * host's own headers.
 */
async function previewHost(request: Request, url: URL, site: Site, at: PreviewAt, value: string, deps: Deps, methodRefused: () => Response): Promise<Response> {
  const host = confirmedPreview(value, at, deps);
  if (host === null) return isRead(request.method) ? notFound(request, site) : methodRefused();
  if (isRead(request.method) && url.pathname === "/robots.txt") {
    const headers = new Headers({ "content-type": "text/plain; charset=utf-8" });
    fixedHeaders(headers, site, true);
    return new Response(request.method === "HEAD" ? null : PREVIEW_ROBOTS, { status: 200, headers });
  }
  if (!writeAllowed(request.method, request.headers.get("sec-fetch-site"), request.headers.get("origin"), url.hostname)) return own(request, site, 403, "preview_write_not_same_origin");
  const refused = await gate(request, url, site, host, deps);
  if (refused !== null) return refused;
  // Through the preview namespace alone: the same handling as production's, with the other binding.
  const inPreview: Deps = { ...deps, apps: host.previews.apps };
  if (host.entry.kind === "code") return await codeHost(request, url, site, host.entry.script, inPreview);
  if (!isRead(request.method)) return methodRefused();
  return await staticRead(request, url, site, host.entry.script, inPreview);
}

// ---------------------------------------------------------------------------------------------------------------------
// Demo hosts (issue 979, slice G5)
// ---------------------------------------------------------------------------------------------------------------------

/** A Demo host's entry, confirmed, with the binding to dispatch through and, for a Room-only one, its gate. */
type DemoHost = { script: string; apps: Apps; gated: PreviewHost | null };

/**
 * The entry read as a Demo host's, or null: not the Demo form, Demos or previews not configured, on a default host a
 * script under another label than the host's, on a custom Demo hostname (slice G6) an entry naming another host
 * (`demoCustomEntry`). A custom hostname's script is the API's applier's to hold to the Demo's main label, as a custom
 * preview hostname's is. `roomOnly` asks only for a gated one.
 */
function confirmedDemo(value: string, at: PreviewAt, deps: Deps, roomOnly = false): DemoHost | null {
  if (deps.demos === null || deps.previews === null) return null;
  const entry = "label" in at ? demoEntry(value) : demoCustomEntry(at.custom, value);
  if (entry === null || ("label" in at && demoScriptLabel(entry.script) !== at.label)) return null;
  if (roomOnly && entry.gate !== "room") return null;
  const gated: PreviewHost | null = entry.gate === "room" ? { entry: { slot: entry.gateId, epoch: entry.epoch, kind: "static", script: entry.script }, previews: deps.previews } : null;
  return { script: entry.script, apps: deps.demos, gated };
}

/**
 * **A Demo host's request** (DESIGN-DEMO.md section 6), after its entry was read and found in the Demo form: not
 * confirmed, or Demos off, and it is not-found. Then, in order: `robots.txt`, this Worker's own; anything but `GET` and
 * `HEAD` refused, since a Demo is static; on a Room-only host the preview gate, unchanged, by the room's gate ID and the
 * Demo's epoch, its marker token included; and only then the static read, dispatched through the Demo namespace's
 * binding and never production's or the previews', with the preview hosts' headers and the Demo's own policy. An open
 * host has no gate: anyone with the link is served, still never indexed.
 */
async function demoHost(request: Request, url: URL, site: Site, at: PreviewAt, value: string, deps: Deps, methodRefused: () => Response): Promise<Response> {
  const host = confirmedDemo(value, at, deps);
  if (host === null) return isRead(request.method) ? notFound(request, site) : methodRefused();
  if (isRead(request.method) && url.pathname === "/robots.txt") {
    const headers = new Headers({ "content-type": "text/plain; charset=utf-8" });
    fixedHeaders(headers, site, true);
    return new Response(request.method === "HEAD" ? null : PREVIEW_ROBOTS, { status: 200, headers });
  }
  if (!isRead(request.method)) return methodRefused();
  if (host.gated !== null) {
    const refused = await gate(request, url, site, host.gated, deps);
    if (refused !== null) return refused;
  }
  return await staticRead(request, url, site, host.script, { ...deps, apps: host.apps });
}

export async function handle(request: Request, deps: Deps): Promise<Response> {
  const url = new URL(request.url);
  const host = url.hostname;
  const label = defaultHostLabel(host, deps.domain);
  // A custom hostname (step 8c): a host off the content domain, only while a content domain is configured, since
  // without one no host can be told from another.
  const custom = label === null && isHost(deps.domain) && isWrittenHost(host) && !onDomain(host, deps.domain);
  // The sandbox names the host, so a host that is no app's is named as nothing a page could be served from.
  const origin = label === null && !custom ? "'none'" : `https://${host}`;
  const site: Site = { origin, custom, preview: false };
  // Learned once the entry is confirmed, so an error after it is answered as that kind of host's own.
  let kind: HostKind | null = null;
  try {
    // Never an app's to answer, on any host or scheme, and before the redirect to HTTPS: see `VALIDATION_PATHS`.
    if (isValidationPath(url.pathname)) return notFound(request, site);
    const read = isRead(request.method);
    // Any other method is refused as it always was, unless the host is confirmed to have code: so a static host, and
    // anything that isn't confirmed, gets exactly today's answer.
    const methodRefused = () => own(request, site, 405, "method_not_allowed", { allow: allowedMethods("static").join(", ") });
    const unconfirmed = () => (read ? notFound(request, site) : methodRefused());
    // A browser fetches a service worker's script, and what it imports, with this header, and with no other request.
    // Under the sandbox a page can't register one at all, so nothing an app needs carries it: any request that has
    // the header is refused, whatever it holds. Refusing the script is what keeps an app from running on in a
    // browser after it is taken down, and it holds even if the sandbox were ever loosened.
    if (read && request.headers.has("service-worker")) return own(request, site, 403, "no_service_workers");
    // Podster's own prefix, on every host and for every method, before any gate or dispatch: see `podsterPath`.
    if (isPodsterPath(url.pathname)) return await podsterPath(request, url, site, label, deps);
    if (label === null && !custom) return unconfirmed();
    // An app is never served over plain HTTP, and this doesn't rest on the zone's own redirect. The scheme is read
    // from the request's URL, which is what Cloudflare's edge received and no header of the visitor's can change.
    // `X-Forwarded-Proto` isn't read: a header is the visitor's to send, and that Cloudflare overwrites it is its
    // documented behaviour toward an origin, which isn't shown here for a Worker.
    if (url.protocol !== "https:") return read ? own(request, site, 301, "moved_to_https", { location: `${origin}${url.pathname}${url.search}` }) : methodRefused();
    // With the switch off, no other method is looked at further: today's answer, and nothing read.
    if (!read && !deps.codeApps) return methodRefused();
    if (await stopped(deps)) return unconfirmed();

    let value: string | null;
    try {
      value = await deps.entries.get(host, { cacheTtl: KV_CACHE_SECONDS });
    } catch {
      return unconfirmed();
    }
    // A default host: only a script's name, and only one under this host's own label, so a host never serves another
    // app's script. A custom hostname: only its own form, naming this very host. Either may begin with the mark that
    // its script has code, which is the host's kind; anything else that looks like a mark is no entry.
    // A default host's entry in the preview form is a preview host's, served only through the preview namespace and
    // behind the gate. The production readers below never read that form, nor the preview reader any other.
    // While previews are off, nothing here is read in the preview form, so every host answers exactly as before.
    // A custom hostname's entry in the preview form is a custom preview hostname's (M8 step 10), behind the same gate,
    // with its own name as the tokens' `aud`.
    // A default host's entry in the Demo form is a Demo host's (issue 979, slice G5), served only through the Demo
    // namespace's binding. While Demos are off it is read by nothing here, so it is not-found as any host with no entry.
    // A custom hostname's entry in the Demo form is a custom Demo hostname's (slice G6), behind the same gate, with its
    // own name as the tokens' `aud`.
    if (value !== null && deps.demos !== null && deps.previews !== null && value.startsWith(DEMO_MARK) && (label !== null || custom)) {
      site.preview = true;
      site.demo = true;
      return await demoHost(request, url, site, label !== null ? { label } : { custom: host }, value, deps, methodRefused);
    }
    if (value !== null && deps.previews !== null && value.startsWith(PREVIEW_MARK) && (label !== null || custom)) {
      site.preview = true;
      return await previewHost(request, url, site, label !== null ? { label } : { custom: host }, value, deps, methodRefused);
    }
    const entry = value === null ? null : custom ? customEntryKind(host, value) : defaultEntryKind(value);
    if (entry === null || (!custom && scriptLabel(entry.script) !== label)) return unconfirmed();
    const script = entry.script;

    kind = entry.kind;
    if (kind === "code") return await codeHost(request, url, site, script, deps);
    // A static host: GET and HEAD, as always (`podster_core::app_requests`' rule for a static host).
    if (!read) return methodRefused();
    return await staticRead(request, url, site, script, deps);
  } catch {
    // Nothing above is expected to throw. If it does, the visitor still gets this Worker's own answer and headers.
    return own(request, site, 502, "error", {}, kind === "code" ? CODE_ALLOW_ORIGIN : "*");
  }
}
