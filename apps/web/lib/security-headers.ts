// The browser enforces what the inert renderer already does: no remote images, frames or connections, even if a bug lets
// agent text become markup. vinext's hydration bootstrap is an inline script, so scripts can't be limited to files yet.
// Chromium applies form-action to a form's redirects too, so a form can't lead to an outside host: use fetch, then navigate.
// `frame-src 'self'` (issue 1027, docs/spec/MERMAID.md 3e) spells out what `default-src 'self'` already allows, the diagram renderer
// frame, so a later tightening of `default-src` can't break diagrams by accident. It loosens nothing.
export const CSP = ["default-src 'self'", "script-src 'self' 'unsafe-inline'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data:", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-ancestors 'none'", "form-action 'self'", "frame-src 'self'"].join("; ");

export const SECURITY_HEADERS: [string, string][] = [
  ["Content-Security-Policy", CSP],
  ["X-Frame-Options", "DENY"],
  ["X-Content-Type-Options", "nosniff"],
  // Not no-referrer: under it, Chromium sends `Origin: null` on a form's POST, which the gateway refuses.
  ["Referrer-Policy", "same-origin"],
];

/**
 * What `/api` answers get, since next.config's rule leaves them out: its headers would replace the route's own, and a file's
 * download carries its own stricter ones, a sandboxing CSP and no referrer. Each applies only where the gateway sent none.
 */
export function withSecurityHeaders(response: Response): Response {
  const missing = SECURITY_HEADERS.filter(([name]) => !response.headers.has(name));
  if (missing.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const [name, value] of missing) headers.set(name, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/**
 * The Mermaid renderer frame's page, `/frames/mermaid` (docs/spec/MERMAID.md 3e), which next.config's rule leaves out. It runs
 * only its own script file, makes no connection, loads no font and can be framed only by the dashboard. No X-Frame-Options:
 * DENY would stop the dashboard framing it, and `frame-ancestors 'self'` already limits who can. The dashboard frames it with
 * `sandbox="allow-scripts"`, so it has an opaque origin, with no cookies, storage or same-origin reads. Its CSP says the same
 * (`sandbox allow-scripts`), so it's sandboxed even when opened on its own, outside the dashboard's frame.
 */
export const FRAME_PAGE_CSP = ["default-src 'none'", "script-src 'self'", "style-src 'unsafe-inline'", "img-src data:", "font-src 'none'", "connect-src 'none'", "form-action 'none'", "base-uri 'none'", "frame-ancestors 'self'", "sandbox allow-scripts"].join("; ");

export const FRAME_PAGE_HEADERS: [string, string][] = [
  ["Content-Type", "text/html; charset=utf-8"],
  ["Content-Security-Policy", FRAME_PAGE_CSP],
  ["Referrer-Policy", "no-referrer"],
  ["X-Content-Type-Options", "nosniff"],
  // `no-transform` keeps the edge from changing the page: without it, Cloudflare Web Analytics adds its own beacon script on a
  // browser's navigation, and the frame must serve exactly one script, its own (ruling 85). Same as the public pages' headers.
  ["Cache-Control", "no-store, no-transform"],
];
