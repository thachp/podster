import type { GatewayResult } from "@/lib/gateway/result";
import { describeCheck, describeHostname, explainReleaseRefusal, type HostnameRequest } from "../settings/release-model";
import { type HostnameSetup, isHostnameRequest } from "../ship/preview-model";

/**
 * The custom Demo hostname (issue 979, DESIGN-DEMO.md section 6 "Custom host", G6 decisions 1 and 7; the demo's
 * `designPage()` "Custom hostname"): what the web reads and how it words it. Display only: Rust decides every request.
 * Reading, asking for, checking and removing it are the room's **owner's alone**, as a person (G6 decision 1). Everyone else
 * who may see the main host is shown only a name that serves, and where its setup stands, on `getDemo`.
 */

/** `getDemoHostname`, as it answered the owner: the whole request, or none. Anything else that isn't an answer is a failure. */
export type DemoHostnameRead = { kind: "read"; request: HostnameRequest | null } | { kind: "refused" } | { kind: "failed" };

export function demoHostnameRead(result: GatewayResult<unknown>): DemoHostnameRead {
  if (result.ok) {
    const body = result.data;
    if (typeof body !== "object" || body === null || !("request" in body)) return { kind: "failed" };
    const request = (body as { request: unknown }).request;
    if (request === null) return { kind: "read", request: null };
    return isHostnameRequest(request) ? { kind: "read", request } : { kind: "failed" };
  }
  if (result.status === 403 && (result.code === "not_allowed" || result.code === "not_a_participant")) return { kind: "refused" };
  return { kind: "failed" };
}

/** Why a greyed hostname control is greyed, as the demo's tooltips say. */
export const ONLY_OWNER_HOSTNAME = "Only the owner can set the Demo's hostname";
export const ONLY_OWNER_REMOVE = "Only the owner can remove the Demo's hostname";

/**
 * The demo's DNS and TLS chips for a name `getDemo` shows someone other than the owner, worked out from its `setup_status`
 * alone, the one setup fact that read carries (`DemoHostnameView`). It adds nothing that read doesn't say: `getDemo` shows
 * only a claimed name, and a claim means Podster read the TXT record. An ended or failed status gets no chips. Display only.
 */
export function demoViewChips(setup: HostnameSetup): { dns: "proved" | "waiting"; tls: "active" | "waiting" } | null {
  if (setup === "proof_pending") return { dns: "waiting", tls: "waiting" };
  if (setup === "provider_pending") return { dns: "proved", tls: "waiting" };
  if (setup === "active") return { dns: "proved", tls: "active" };
  return null;
}

/** A Demo hostname request's state, in words: production's, except where those speak of the app. */
export function describeDemoHostname(request: HostnameRequest): ReturnType<typeof describeHostname> {
  const shown = describeHostname(request);
  if (request.state === "claimed" && request.setup_status === "active")
    return { ...shown, text: "This workroom holds the name, and Cloudflare reports it active. It serves the current Demo, with the same access setting as the Demo's main address. Keep both records published: Podster checks the TXT record every day." };
  if (request.state === "ending") return { ...shown, text: "This workroom has stopped using the name for its Demo, and Podster is removing it. It still counts as this workroom's one Demo hostname until that's done." };
  if (request.end_reason === "hostname_unpublished") return { ...shown, text: shown.text.replace("This workroom's app was unpublished.", "The Demo was taken down.") };
  if (request.end_reason === "hostname_unmapped") return { ...shown, text: shown.text.replace("The owner or an admin removed it.", "The owner removed it.") };
  return shown;
}

/** What "Check now" found for a Demo hostname: production's words, except where those speak of the app. */
export function describeDemoCheck(after: HostnameRequest | null, before?: HostnameRequest["setup_status"]): ReturnType<typeof describeCheck> {
  const found = describeCheck(after, before);
  if (before === "provider_pending" && after?.setup_status === "active") return { ...found, text: "Cloudflare reports the name active. It serves the current Demo." };
  return found;
}

/**
 * Refusals of `requestDemoHostname`, `checkDemoHostname` and `removeDemoHostname`, in words. Each writes nothing. Ship and
 * release never refuse these (DESIGN-DEMO.md section 2); Design's switch and an operator's hold refuse an ask or a check,
 * never a removal. Anything not listed is a hostname rule's, as production's custom domain says it.
 */
export function explainDemoHostnameRefusal(code: string, status = 400): string {
  switch (code) {
    case "not_allowed":
    case "not_a_participant":
      return "Only this workroom's owner, as a person, can set the Demo's hostname. Nothing changed.";
    case "design_off":
      return "Design is off in this workroom, so a Demo hostname can't be connected or checked. Removing it still works. Nothing changed.";
    case "design_locked":
      return "Design is off in workrooms on your own GitHub repository, so nothing changed.";
    case "hostname_unavailable":
      return "Podster can't use that name for the Demo. It may be this workroom's app or preview hostname, and one name can't be both. Nothing changed.";
    case "hostname_limit":
      return "This workroom already has its one Demo hostname. Remove it first. Nothing changed.";
    case "public_surface_suspended":
    case "app_suspended":
      return "Podster's operators have this workroom's published pages on hold, so its Demo hostname can't be connected or checked. Removing it still works. Nothing changed.";
    case "workspace_archived":
      return "This workroom is archived, so its Demo hostname can't be changed. Nothing changed.";
    case "organization_deleted":
      return "This workroom's organization has been deleted, so its Demo hostname can't be connected or checked. Nothing changed.";
    case "access_revoked":
      return "Your place in this workroom has ended, so you can't change its Demo hostname. Nothing changed.";
    case "requester_lost_authority":
      return "You no longer hold what this needs in this workroom's organization. Nothing changed.";
    case "not_found":
      return "Design isn't available on this Podster deployment. Nothing changed.";
    default:
      return explainReleaseRefusal(code, status);
  }
}
