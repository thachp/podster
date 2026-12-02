import type { GatewayResult } from "@/lib/gateway/result";
import { explainRepositoryRefusal } from "../../w/[id]/settings/repository-model";

/**
 * "Use my GitHub repository" at Start a workroom (issue 741, EXISTING-REPO.md section 3; slice E9). Every answer here is the
 * gateway's display read, made with the person's own GitHub token: it shows, never authorizes. The room's job reads
 * everything again before it forks, and Rust decides the link.
 */

/** `packages/contracts/existing-repositories.yaml`'s `UpstreamInstallationList`. */
export type UpstreamInstallation = { id: number; account_name: string };
export type UpstreamInstallationList = { installations: UpstreamInstallation[]; truncated: boolean };

/** Its `UpstreamRepository`. */
export type UpstreamRefusal = "private_upstream_not_supported" | "repository_too_large" | "upstream_archived" | "upstream_is_fork";
export type UpstreamRepository = { id: number; full_name: string; visibility: "public" | "private" | "internal"; default_branch: string; size_kb: number; archived: boolean; fork: boolean; pickable: boolean; refusal: UpstreamRefusal | null };
export type UpstreamRepositoryList = { installation_id: number; repositories: UpstreamRepository[]; truncated: boolean };

/** A picked repository: GitHub's IDs, which are all the link takes, and what the summary shows. */
export type UpstreamPick = { installation_id: number; repository: UpstreamRepository };

/**
 * Whether to show the choice, and where the person stands with GitHub, from the installations read. The web has no read
 * of the deployment's switches: each of the gateway's routes answers as one that doesn't exist while `EXISTING_REPOSITORIES`
 * is off, so the choice is shown only while that read answers. A sealed token lists installations (`connected`); none, or
 * an expired one, is `upstream_authorization_required` (`connect`); a GitHub read that failed is `unavailable`. Anything
 * else, a read that throws included, hides it.
 */
export type UpstreamOffer = { kind: "hidden" } | { kind: "connect" } | { kind: "unavailable" } | { kind: "connected"; installations: UpstreamInstallation[]; truncated: boolean };

const isInstallation = (value: unknown): value is UpstreamInstallation =>
  typeof value === "object" && value !== null && Number.isSafeInteger((value as UpstreamInstallation).id) && (value as UpstreamInstallation).id >= 1 && typeof (value as UpstreamInstallation).account_name === "string";

export function upstreamOffer(result: GatewayResult<UpstreamInstallationList> | null): UpstreamOffer {
  if (result === null) return { kind: "hidden" };
  if (result.ok) {
    const list = Array.isArray(result.data?.installations) ? result.data.installations.filter(isInstallation) : null;
    return list === null ? { kind: "unavailable" } : { kind: "connected", installations: list, truncated: result.data.truncated === true };
  }
  if (result.status === 401 && result.code === "upstream_authorization_required") return { kind: "connect" };
  if (result.status === 503 && result.code === "upstream_unavailable") return { kind: "unavailable" };
  return { kind: "hidden" };
}

/** The callback's outcome word, the only thing GitHub's return puts in the address. Anything else is ignored. */
export type CallbackOutcome = "connected" | "cancelled" | "requested" | "refused";
export const callbackOutcome = (word: unknown): CallbackOutcome | null => (word === "connected" || word === "cancelled" || word === "requested" || word === "refused" ? word : null);

/** Section 3's table, in its own words where it has them. */
export const NOT_YOURS = "That installation isn't one your GitHub account can use.";
export const PRIVATE_NEEDS_PLAN = "Private repositories need a plan Podster doesn't have yet.";
export const PRIVATE_INTO_PUBLIC = "A private repository can only be used by a private workroom.";
export const PUBLIC_ONLY = "Public repositories only, for now. Private ones are listed but can't be picked.";
/** The contract's size limit, proposed at 1 GB of GitHub's reported size. */
export const SIZE_LIMIT = "Up to 1 GB, as GitHub reports a repository's size. Larger ones are listed but can't be picked.";

export function outcomeNotice(outcome: CallbackOutcome): { tone: "success" | "warning"; text: string } {
  switch (outcome) {
    case "connected":
      return { tone: "success", text: "Podster can read your repositories now. Pick one." };
    case "cancelled":
      return { tone: "warning", text: "Nothing was connected." };
    case "requested":
      return { tone: "warning", text: "Your GitHub organization's owner has to approve Podster. Come back once they have." };
    case "refused":
      return { tone: "warning", text: `Nothing was connected. ${NOT_YOURS} Or the way back from GitHub took longer than 10 minutes, or started in another sign-in. Try Install on GitHub again.` };
  }
}

/** Why a listed repository can't be picked, one line each, from the picker's `refusal`. */
export function refusalLine(refusal: UpstreamRefusal | string | null): string | null {
  switch (refusal) {
    case null:
      return null;
    case "private_upstream_not_supported":
      return PRIVATE_NEEDS_PLAN;
    case "private_upstream_public_room":
      return PRIVATE_INTO_PUBLIC;
    case "repository_too_large":
      return "Over the 1 GB size limit.";
    case "upstream_archived":
      return "Archived on GitHub, so it can't be used.";
    case "upstream_is_fork":
      return "A fork already. Use the repository it was forked from.";
    default:
      return "Can't be used.";
  }
}

/** GitHub's size, in kilobytes, in plain words. */
export function sizeText(kb: number): string {
  if (!Number.isFinite(kb) || kb < 0) return "unknown";
  if (kb < 1024) return `${Math.max(1, Math.round(kb))} KB`;
  if (kb < 1024 * 1024) return `${(kb / 1024).toFixed(kb < 10 * 1024 ? 1 : 0)} MB`;
  return `${(kb / (1024 * 1024)).toFixed(1)} GB`;
}

/** The install start's answer is a page on github.com, and nowhere else is followed. */
export const isGithubInstallUrl = (url: unknown): url is string => {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === "github.com" && parsed.pathname.startsWith("/apps/");
  } catch {
    return false;
  }
};

/** The install start's refusals and the picker's, said on the screen. */
export function explainUpstreamRead(code: string, status: number): string {
  if (code === "upstream_authorization_required") return "Podster's access to your GitHub account has ended: it lasts an hour. Install on GitHub again to reconnect. Nothing was connected.";
  if (code === "installation_not_yours") return NOT_YOURS;
  if (code === "upstream_unavailable") return status === 503 ? "Podster couldn't reach GitHub, or GitHub isn't set up on this Podster deployment yet. Try again in a minute." : "Podster couldn't reach GitHub just now. Try again in a minute.";
  if (code === "rate_limited" || status === 429) return "Too many requests. Wait a minute and try again.";
  if (code === "not_found") return "Using your own GitHub repository isn't available on this Podster deployment right now.";
  return "Podster couldn't read your GitHub repositories just now. Try again in a minute.";
}

/**
 * The link's refusals (`gatewayLinkExistingRepository`, then the room's `linkExistingRepository`), each saying nothing was
 * linked. The room was made first, so it exists whatever this says.
 */
export function explainLinkRefusal(code: string, status = 400): string {
  switch (code) {
    case "upstream_authorization_required":
      return "Podster's access to your GitHub account ended before the link was asked for: it lasts an hour. Nothing was linked.";
    case "installation_not_yours":
      return `${NOT_YOURS} Nothing was linked.`;
    case "not_found":
      return "That repository isn't one both your GitHub account and the installation reach any more, or using your own repository was switched off. Nothing was linked.";
    case "upstream_link_unverified":
      return "Podster couldn't confirm the repository with GitHub. Nothing was linked.";
    case "upstream_unavailable":
      return "Podster couldn't reach GitHub to check the repository. Nothing was linked.";
    case "private_upstream_not_supported":
      return `${PRIVATE_NEEDS_PLAN} Nothing was linked.`;
    case "private_upstream_public_room":
      return `${PRIVATE_INTO_PUBLIC} Nothing was linked.`;
    case "repository_too_large":
      return "That repository is over the 1 GB size limit. Nothing was linked.";
    case "upstream_archived":
      return "That repository is archived on GitHub. Nothing was linked.";
    case "upstream_is_fork":
      return "That repository is a fork already. Nothing was linked.";
    case "invalid_argument":
      return "Podster couldn't read the repository you picked. Pick it again. Nothing was linked.";
    case "repo_request_exists":
      return "This workroom already has a repository request. Its Code and releases shows it.";
    default:
      return explainRepositoryRefusal(code, status).replace(/Nothing was created( or changed)?\./, "Nothing was linked.");
  }
}
