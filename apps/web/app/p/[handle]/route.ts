import { webEnv } from "@/lib/gateway/env";
import { privateResponse, publicResponse } from "@/lib/public/headers";
import { underLimit } from "@/lib/public/limit";
import { cachedPage, viewKey } from "@/lib/public/page-cache";
import { limitedPage, notFoundPage, roomPage, type PublicView } from "@/lib/public/render";
import { pageViewer } from "@/lib/public/viewer";

/**
 * `GET /p/{handle}`: a public room's page, for anyone, signed in or not (M4 step 11(b), ADR 0008). It's built from the view
 * the gateway's PublicReads entrypoint gives, with no script. Everyone who isn't signed in gets the same bytes, rendered once
 * per view and kept for 30 seconds. A signed-in viewer (ruling 22 of 2026-12-03) gets their own render, with their account
 * in the header and Apply going straight to Explore: never kept here, and marked `private, no-store` with `Vary: Cookie`,
 * under the same CSP. Every way a handle can fail answers the same not-found page.
 */
export async function GET(request: Request, context: { params: Promise<{ handle: string }> }) {
  const env = webEnv();
  if (!(await underLimit(env.PUBLIC_PAGE_LIMIT, request))) {
    return publicResponse(limitedPage(), 429, undefined, [["Retry-After", "60"]]);
  }
  const { handle } = await context.params;
  if (!env.PUBLIC_READS) return publicResponse(notFoundPage(), 404);
  let answer;
  try {
    answer = await env.PUBLIC_READS.getWorkroom(handle);
  } catch {
    // The gateway couldn't answer. It's no different from a room that isn't public, so nothing is told apart.
    console.error("public page read failed");
    return publicResponse(notFoundPage(), 404);
  }
  if (answer.status !== 200 || (answer.view as { handle?: unknown }).handle !== handle) return publicResponse(notFoundPage(), 404);
  const view = answer.view as unknown as PublicView;
  const viewer = await pageViewer(request, env.GATEWAY, env.APP_URL);
  // Only the anonymous page is kept: its key is the view alone, and it has no viewer in it.
  if (viewer) return privateResponse(roomPage(view, viewer), 200);
  return publicResponse(cachedPage(await viewKey(handle, answer.view), () => roomPage(view)), 200);
}
