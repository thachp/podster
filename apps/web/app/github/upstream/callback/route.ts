import { webEnv } from "@/lib/gateway/env";
import { forwardUpstreamCallback } from "@/lib/gateway/forward";
import { withSecurityHeaders } from "@/lib/security-headers";

/**
 * GitHub's return from the upstream App's install page (issue 741, EXISTING-REPO.md section 9). The App's setup URL names
 * this host, where the person's session lives, so it's passed on to the gateway, which checks it and decides nothing. It
 * sets its own headers, `no-referrer` and `no-store` among them, so next.config's rule leaves it out.
 */
export const GET = async (request: Request) => withSecurityHeaders(await forwardUpstreamCallback(request, webEnv().GATEWAY, webEnv().APP_URL));
