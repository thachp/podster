import { forwardedHeaders } from "@/lib/gateway/forward";
import type { PageViewer } from "./render";

// Who's reading a public room page, for its signed-in render (ruling 22 of 2026-12-03). The page itself stays script-free,
// and nothing here decides what's public: that's the room's view, the same for everyone. This only names the viewer in the
// header, and only for a page that's never cached.

/** Better Auth's session cookie, with or without the `__Secure-` prefix. A request without it is anonymous, with no call. */
const SESSION_COOKIE = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/;

export const mayHaveSession = (headers: Pick<Headers, "get">) => SESSION_COOKIE.test(headers.get("cookie") ?? "");

type Gateway = { fetch: (input: string, init?: RequestInit) => Promise<Response> };

/**
 * The signed-in viewer, from the gateway's own session read with the request's cookie, or null. Null for no cookie, an
 * ended or forged session, a rate limit and an outage alike: each gets the anonymous page, which carries nothing about anyone.
 * It never slides the session, since this answer can't pass a new cookie on.
 */
export async function pageViewer(request: Request, gateway: Gateway | undefined, appUrl: string | undefined): Promise<PageViewer> {
  if (!gateway || !appUrl || !mayHaveSession(request.headers)) return null;
  try {
    const headers = forwardedHeaders(request.headers);
    // A page read isn't a cross-site write, and the session read has no use for these.
    headers.delete("origin");
    headers.delete("content-type");
    // A redirect is never followed: anything but the session read's own 200, a 3xx included, is anonymous.
    const response = await gateway.fetch(new URL("/api/auth/get-session?disableRefresh=true", appUrl).toString(), { headers, redirect: "manual" });
    if (response.status !== 200) return null;
    const session = (await response.json()) as { user?: { name?: unknown } } | null;
    const name = session?.user?.name;
    return typeof name === "string" ? { name } : null;
  } catch {
    console.error("public page session read failed");
    return null;
  }
}
