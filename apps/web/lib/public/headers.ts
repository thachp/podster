// What every public response carries, a not-found and a refusal included (ADR 0008, M4-11). The page has no script, so its
// own CSP allows none, and it loads only its stylesheet from this host.
export const PUBLIC_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'self'",
  "img-src 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

export const PUBLIC_HEADERS: [string, string][] = [
  ["Content-Security-Policy", PUBLIC_CSP],
  ["X-Robots-Tag", "noindex, nofollow"],
  // `no-transform` asks the edge in front of this app to leave the body as it is. Without it, Cloudflare Web Analytics adds
  // its own script element to an HTML answer, which this page must not have and which makes it differ between viewers.
  ["Cache-Control", "no-store, no-transform"],
  ["X-Frame-Options", "DENY"],
  ["X-Content-Type-Options", "nosniff"],
  ["Referrer-Policy", "same-origin"],
];

export function publicResponse(body: string, status: number, contentType = "text/html; charset=utf-8", extra: [string, string][] = []): Response {
  const headers = new Headers([...PUBLIC_HEADERS, ["Content-Type", contentType], ...extra]);
  return new Response(body, { status, headers });
}

/**
 * A signed-in viewer's own render of a public page (ruling 22 of 2026-12-03): the same CSP and every other public header,
 * but `private, no-store` and `Vary: Cookie`, so no cache between them and Podster keeps or shares it. It carries their name.
 */
export const PRIVATE_CACHE_CONTROL = "private, no-store, no-transform";

export function privateResponse(body: string, status: number): Response {
  const headers = new Headers([...PUBLIC_HEADERS.filter(([name]) => name !== "Cache-Control"), ["Cache-Control", PRIVATE_CACHE_CONTROL], ["Vary", "Cookie"], ["Content-Type", "text/html; charset=utf-8"]]);
  return new Response(body, { status, headers });
}
