import { NextResponse, type NextRequest } from "next/server";
import { claimLinkMoved } from "./lib/claim-link";

/** Layouts can't see the URL, and sign-in needs it to come back. Set here, so a client's own value never counts. */
export function middleware(request: NextRequest) {
  // An approval link's code leaves the URL before anything reads the path, sign-in's `next` included.
  const moved = claimLinkMoved(request.nextUrl, request.method);
  if (moved) return moved;
  const headers = new Headers(request.headers);
  headers.set("x-podster-path", request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.next({ request: { headers } });
}

// GitHub's return from the upstream App's install (issue 741) is a route that passes it on, and its address holds a code and
// a `state`, so nothing here copies it into a header. Anchored, so only that exact path is left out.
export const config = { matcher: ["/((?!api/|_next/|github/upstream/callback$).*)"] };
