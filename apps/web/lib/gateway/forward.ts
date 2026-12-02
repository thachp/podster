/**
 * A person's Runner pairing routes (M7 step 5(b) and (c)): start, and one session's read, cancel and confirm. Exactly
 * these, so nothing else under `/api/pairing` reaches the gateway, and never Runner's redeem, which is the gateway's own
 * host's. The gateway checks the session and that a change comes from this origin.
 */
const PAIRING = [/^\/api\/pairing$/, /^\/api\/pairing\/[A-Za-z0-9_-]{1,128}(\/(cancel|activate))?$/];

/** The session paths a browser may use through this host. Agent Auth, capabilities and MCP stay on the gateway's host. */
const PERSON_AUTH = [/^\/api\/auth\/sign-in\/(social|email|magic-link)$/, /^\/api\/auth\/magic-link\/verify$/, /^\/api\/auth\/sign-up\/email$/, /^\/api\/auth\/sign-out$/, /^\/api\/auth\/callback\/[\w-]+$/, /^\/api\/auth\/get-session$/, /^\/api\/auth\/error$/];
/**
 * "Use my GitHub repository" (issue 741, EXISTING-REPO.md section 9): the install start, the installations and picker
 * reads, and the link. Exactly these. The gateway checks the session, the origin and the person's GitHub token, adds the
 * verified IDs to the assertion only on the link route, and the room decides.
 */
const UPSTREAM = [/^\/api\/github\/upstream\/(install|installations|repositories)$/, /^\/api\/workspaces\/[A-Za-z0-9_-]{1,128}\/repository\/link$/];
// An organization's delete (decision 278) is listed on its own: without it the delete dialog's request was refused here
// with `not_found` and never reached the gateway (issue 742). The gateway takes its lock, and Rust decides.
const DASHBOARD = [/^\/api\/v1\//, /^\/api\/orgs$/, /^\/api\/orgs\/org_[\w-]+\/(members|invitations)(\/[\w-]+)?$/, /^\/api\/orgs\/org_[\w-]+\/delete$/, /^\/api\/org-invitations\/(preview|accept)$/, /^\/api\/agents(\/|$)/, /^\/api\/consent$/, /^\/api\/claim$/, ...PAIRING, ...UPSTREAM];

export function isForwardable(path: string) {
  // A collapsed slash or dot segment could reach something the gateway's prefix checks didn't look at.
  if (path.includes("//") || path.includes("/./") || path.includes("/../") || /%2f|%5c|%2e/i.test(path)) return false;
  // A file's bytes have their own route, because this path reads a body whole. Near misses get no further than a refusal.
  if (path.startsWith("/api/v1/uploads")) return false;
  return PERSON_AUTH.some((route) => route.test(path)) || DASHBOARD.some((route) => route.test(path));
}

/**
 * GitHub's return from the upstream App's install page (issue 741). Its setup URL names this host, where the person's
 * session lives, and the gateway's own host has none (EXISTING-REPO.md section 9), so this path alone outside `/api` is
 * passed on, and only as a GET.
 */
export const UPSTREAM_CALLBACK_PATH = "/github/upstream/callback";

export const ORG_COOKIE = "podster-org";

export const readCookie = (header: string | null, name: string) =>
  header
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`))
    ?.slice(name.length + 1) || null;

/**
 * Only what the gateway needs. `origin` stays the browser's own, so the gateway's check still means something, and the
 * organization comes from our cookie: the gateway checks it against the person's memberships either way.
 */
export function forwardedHeaders(incoming: Headers) {
  const headers = new Headers();
  for (const name of ["cookie", "content-type", "accept", "idempotency-key", "origin", "sec-fetch-site", "cf-connecting-ip", "user-agent"]) {
    const value = incoming.get(name);
    if (value) headers.set(name, value);
  }
  const org = readCookie(incoming.get("cookie"), ORG_COOKIE);
  if (org) headers.set("x-podster-org", org);
  return headers;
}

/**
 * The largest body a dashboard route takes is one command, whose fields together stay under 200 KB, so this leaves room
 * for JSON escaping and still keeps an anonymous caller from making this Worker hold an unbounded body.
 */
export const MAX_FORWARDED_BODY_BYTES = 1024 * 1024;

/** Reads the stream as well as trusting the header, because a chunked body has no length. Null once it passes the limit. */
export async function boundedBody(request: Request, limit: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= limit)) {
    await request.body?.cancel().catch(() => undefined);
    return null;
  }
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

const tooLarge = () => Response.json({ error: { code: "body_too_large", message: "body_too_large" } }, { status: 413, headers: { "cache-control": "no-store" } });

/** The only way browser code reaches anything behind this Worker. The gateway authenticates, and Rust decides. */
export async function forwardToGateway(request: Request, gateway: Pick<Fetcher, "fetch">, appUrl: string): Promise<Response> {
  const url = new URL(request.url);
  if (!isForwardable(url.pathname)) return Response.json({ error: { code: "not_found", message: "not_found" } }, { status: 404 });
  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const sent = forwardedHeaders(request.headers);
  // Only here, where the gateway checks a sign-in link came from its landing page. A referrer can hold anything otherwise.
  const referer = request.headers.get("referer");
  if (url.pathname === "/api/auth/magic-link/verify" && referer) sent.set("referer", referer);
  const body = hasBody ? await boundedBody(request, MAX_FORWARDED_BODY_BYTES) : undefined;
  if (body === null) return tooLarge();
  const response = await gateway.fetch(new URL(url.pathname + url.search, appUrl).toString(), {
    method: request.method,
    headers: sent,
    body,
    redirect: "manual",
  });
  // Set-Cookie and Location pass through, so a session and a provider's redirect land on this host.
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}

/** Where the callback may send the browser: Start a workroom on this host, with one outcome word (the gateway's contract). */
const CALLBACK_OUTCOMES = new Set(["connected", "cancelled", "requested", "refused"]);

/**
 * Passes GitHub's return on to the gateway (issue 741, slice E9), with the person's cookie and the query exactly as GitHub
 * gave it: the gateway checks the `state`, exchanges the code and decides nothing about a room. Its answer is a redirect
 * to Start a workroom with an outcome word, and only that is passed back: any other redirect becomes `refused`, so this
 * host never sends the browser somewhere the gateway's contract doesn't name. The address held a code and a `state`, so
 * nothing keeps the answer and no referrer leaves it.
 */
export async function forwardUpstreamCallback(request: Request, gateway: Pick<Fetcher, "fetch">, appUrl: string): Promise<Response> {
  const url = new URL(request.url);
  const quiet = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
  if (url.pathname !== UPSTREAM_CALLBACK_PATH || request.method !== "GET") return Response.json({ error: { code: "not_found", message: "not_found" } }, { status: 404, headers: quiet });
  const sent = forwardedHeaders(request.headers);
  sent.delete("content-type");
  const response = await gateway.fetch(new URL(url.pathname + url.search, appUrl).toString(), { method: "GET", headers: sent, redirect: "manual" });
  if (response.status < 300 || response.status >= 400) {
    const headers = new Headers(response.headers);
    for (const [name, value] of Object.entries(quiet)) headers.set(name, value);
    return new Response(response.body, { status: response.status, headers });
  }
  await response.body?.cancel().catch(() => undefined);
  const own = new URL(appUrl);
  let outcome = "refused";
  try {
    const location = new URL(response.headers.get("location") ?? "", own);
    const word = location.searchParams.get("github") ?? "";
    if (location.origin === own.origin && location.pathname === "/workrooms/new" && [...location.searchParams.keys()].length === 1 && CALLBACK_OUTCOMES.has(word)) outcome = word;
  } catch {
    // An address that doesn't parse is treated as a refusal.
  }
  return new Response(null, { status: 302, headers: { location: `${own.origin}/workrooms/new?github=${outcome}`, ...quiet } });
}
