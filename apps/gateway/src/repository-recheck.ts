import type { Identity } from "./assertion";
import { callApi, denied, passthroughHeaders, type Env } from "./index";

/** A room's ID as the API makes one: `ws_` and a v4 UUID's 32 lower-case hex digits. */
export const ROOM_ID = /^ws_[0-9a-f]{32}$/;

const ROUTE = /^\/api\/v1\/moderation\/repositories\/([^/]+)\/recheck$/;

/**
 * An operator's repository recheck (M5 step 7b): `POST /api/v1/moderation/repositories/{ws}/recheck`. The gateway decides
 * nothing: Rust's `recheckRepository` decides who may, needs the idempotency key and answers as a route that doesn't exist
 * while managed repositories are off, and its answer, refusal or not, goes back as it came. Only a room ID that isn't one
 * is refused here, with 400, before anything is asked. Null for any other request, so the caller goes on.
 */
export function handleRepositoryRecheck(request: Request, url: URL, env: Env, identity: Identity): Promise<Response> | null {
  const match = url.pathname.match(ROUTE);
  if (!match || request.method !== "POST") return null;
  const ws = match[1];
  if (!ROOM_ID.test(ws)) return Promise.resolve(denied("invalid_argument", 400));
  const path = `/v1/moderation/repositories/${ws}/recheck`;
  return callApi(env, identity, { method: "POST", path, body: "{}", idempotencyKey: request.headers.get("idempotency-key") ?? undefined }).then(
    (response) => new Response(response.body, { status: response.status, headers: passthroughHeaders(response, path) }),
  );
}
