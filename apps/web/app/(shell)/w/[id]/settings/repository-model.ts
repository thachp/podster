import type { StatusMeaning } from "@/components/design-system/status";
import type { GatewayResult } from "@/lib/gateway/result";
import { explainRefusal } from "../team/model";

/** M5 managed repositories (ADR 0009). Every field here is what the room's read said; none of it decides anything. */
/**
 * `source` (issue 741, slice E5): `managed`, a new repository Podster made, or `upstream`, a working copy of the person's
 * own GitHub repository. Optional, so a read from before it renders as `managed`.
 */
export type RepoSource = "managed" | "upstream";
export type RepoRequest = { id: string; state: "pending" | "ready" | "failed" | "uncertain"; name: string; visibility: "public" | "private"; reason: string | null; requested_by: string; requested_at: number; updated_at: number; attempts_left: number; source?: RepoSource };
/** For `upstream`: the upstream's name and visibility as GitHub last reported them, display only, and when the copy last synced (slice E6). */
export type RepoLink = {
  id: string;
  provider: "github";
  provider_repo_id: number;
  full_name: string;
  visibility: "public" | "private";
  default_branch: string;
  status: "ready" | "degraded" | "suspended";
  status_reason: string | null;
  created_at: number;
  verified_at: number | null;
  updated_at: number;
  source?: RepoSource;
  upstream_full_name?: string | null;
  upstream_visibility?: "public" | "private" | null;
  synced_at?: number | null;
};
/**
 * A pull request Podster opened on the person's own repository for a task's reviewed commit (issue 741, slice E7), as
 * Podster last read it. GitHub is the source of truth; display only.
 */
export type UpstreamPullRequest = { task_id: string; submission_no: number; pr_number: number; commit_sha: string; state: "open" | "merged" | "closed"; opened_at: number; observed_at: number };
/**
 * `delegated` is present only for the room's owner and admins, and only when the API could read it. `may_request` is the
 * API's word on whether this person could ask for the repository or retry its setup: an owner or admin whom this
 * deployment lets ask. Display only, both: the commands decide.
 */
export type RoomRepository = {
  request: RepoRequest | null;
  repository: RepoLink | null;
  delegated?: boolean;
  may_request?: boolean;
  /** The GitHub organization Podster's repositories are made in, as the server's configuration names it. Null or absent while it isn't configured. */
  organization?: string | null;
  /** Each task's pull request on the upstream, in a room whose link is `upstream`. Optional, so an older read still renders. */
  upstream_pull_requests?: UpstreamPullRequest[];
};

/** Whether the room's repository is a working copy of the person's own GitHub repository, by the link's or the request's `source`. */
export const isUpstream = (state: Pick<RoomRepository, "request" | "repository"> | null | undefined) => (state?.repository?.source ?? state?.request?.source) === "upstream";

/** Shown to an owner or admin the deployment doesn't let ask, in place of the controls. */
export const REQUESTS_CLOSED = "Creating a repository isn't available to your account on this Podster deployment yet, so one can't be created or set up again from here.";

/** Display only. The API checks every grant again, from current authority, at each use; `state` can lag. */
export type RepoGrant = { id: string; principal_id: string; action: "push" | "merge" | "deploy"; delegated_by: string; created_at: number; expires_at: number | null; revoked_at: number | null; state: "live" | "expired" | "stale" | "revoked" };

/**
 * What a repository read says about the feature. Managed repositories are behind a server-side switch, and while it's off
 * every repository route answers as a route that doesn't exist. That answer is the only signal: nothing on the client
 * decides it. Anything else that isn't an answer is a read failure, not "off".
 */
export type Availability<T> = { kind: "off" } | { kind: "on"; data: T } | { kind: "failed" };

export function availability<T>(result: GatewayResult<T>): Availability<T> {
  if (result.ok) return { kind: "on", data: result.data };
  if (result.status === 404 && result.code === "not_found") return { kind: "off" };
  return { kind: "failed" };
}

/** The API's own rule for a name (`crates/core`): lower-case letters, digits and hyphens, starting with a letter or digit, at most 64. */
export const REPO_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function nameProblem(name: string): string | null {
  if (name === "") return "Enter a name.";
  if (name.length > 64) return "Use at most 64 characters.";
  if (!REPO_NAME.test(name)) return "Use lower-case letters, digits and hyphens, starting with a letter or a digit.";
  return null;
}

/** The one link built from provider data: only `owner/name` in GitHub's own character set, else none. */
const FULL_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

export function repositoryUrl(fullName: string): string | null {
  if (!FULL_NAME.test(fullName) || fullName.endsWith("/.") || fullName.endsWith("/..")) return null;
  return `https://github.com/${fullName}`;
}

/**
 * The confirmation, before anything is created (the M5 security review's F11). It says only what's true today: the
 * repository is public, it's in Podster's GitHub organization, which `organization` names as the server's read gave it,
 * nobody at Podster can delete it for the room, and any agent given a push grant can publish files there.
 */
export function publicWarning(organization: string | null | undefined): string[] {
  const where = organization ? `Podster's GitHub organization, ${organization}` : "Podster's GitHub organization";
  return [
    `The repository will be public on GitHub, in ${where}, not in yours: anyone can read it.`,
    "Any agent given a push grant can publish files there. Anything it pushes to a task branch is public as soon as it's pushed, before anyone reviews it.",
    "Podster can't delete it for you today. It stays on GitHub after this workroom is archived.",
  ];
}

/** Why setup ended, from the request's reason code. Never the provider's own text. */
const REASONS: Record<string, string> = {
  managed_repositories_off: "Podster had switched repositories off when setup ran.",
  provisioning_not_configured: "Podster's GitHub setup wasn't complete when this ran.",
  token_refused: "GitHub refused Podster's access when setup started.",
  not_delegated: "A Podster operator had taken managed repositories away from this workroom's organization.",
  repository_requests_closed: "Creating repositories wasn't available to the person who asked when setup ran.",
  delegation_unavailable: "Podster couldn't confirm this workroom's organization holds the delegation.",
  room_archived: "The workroom was archived before setup ran.",
  requester_not_owner: "The person who asked was no longer this workroom's owner when setup ran.",
  requester_lost_authority: "The person who asked was no longer this workroom's owner or an admin when setup ran.",
  name_taken: "A repository with that name already exists in Podster's GitHub organization.",
  provider_refused: "GitHub refused to create the repository.",
  wrong_owner: "GitHub created it somewhere other than Podster's organization, so it wasn't linked.",
  creation_outcome_unknown: "GitHub's answer to the creation call was lost.",
  read_back_failed: "Podster couldn't read the repository's settings back from GitHub.",
  setup_call_failed: "A setup call to GitHub failed.",
  repository_gone: "GitHub says the repository isn't there any more: it was deleted, or Podster's GitHub App no longer reaches it.",
  wrong_repository: "GitHub described a different repository than the one Podster created.",
  visibility_differs: "The repository's visibility isn't what was asked for.",
  archived: "The repository is archived on GitHub.",
  no_initial_commit: "The repository has no first commit.",
  actions_enabled: "GitHub Actions are on for the repository, and Podster needs them off.",
  actions_unreadable: "Podster couldn't read the repository's Actions setting.",
  ruleset_missing: "A protection rule Podster needs is missing.",
  ruleset_inactive: "A protection rule Podster needs isn't active.",
  ruleset_differs: "A protection rule isn't set the way Podster needs.",
  bypass_differs: "Someone can bypass a protection rule who shouldn't.",
  unexpected_ruleset: "The repository has a rule Podster didn't set.",
  settings_differ: "The repository's issues, wiki, projects, discussions or merge settings aren't set the way Podster needs.",
  workflow_permissions_differ: "Workflows in the repository can write or approve pull requests, and Podster needs them read-only.",
  provider_rate_limited: "GitHub kept limiting Podster's calls for a day, so setup stopped. No attempt was used up: a retry is taken once GitHub's limit resets.",
  retry_limit_reached: "Setup has run as many times as a workroom is allowed.",
  authority_lost: "The authority to set it up ended before setup finished.",
  internal_error: "Something went wrong in Podster.",
  // A working copy of the person's own repository (issue 741).
  existing_repositories_off: "Podster had switched using your own GitHub repository off when setup ran.",
  fork_app_not_configured: "Podster's GitHub setup for copying repositories wasn't complete when this ran.",
  fork_exists: "Podster's GitHub organization already holds a copy of this repository, so it didn't make another.",
  fork_check_incomplete: "Your repository has more copies on GitHub than Podster reads, so it couldn't rule out one of its own.",
  private_upstream_not_supported: "Private repositories need a plan Podster doesn't have yet.",
  private_upstream_public_room: "A private repository can only be used by a private workroom.",
  repository_too_large: "Your repository is over the 1 GB size limit.",
  upstream_archived: "Your repository is archived on GitHub.",
  upstream_empty: "Your repository is empty, so there was nothing to copy.",
  upstream_gone: "GitHub says your repository isn't there any more.",
  upstream_access_lost: "Podster's GitHub App no longer reaches your repository: it was uninstalled or suspended, or the repository was taken off it.",
  network_changed: "Your repository's visibility changed on GitHub.",
  fork_not_allowed: "Your organization doesn't allow forks of private repositories. An owner can change that on GitHub.",
  upstream_is_fork: "Your repository is itself a fork.",
  sync_diverged: "The copy's default branch no longer follows yours, so Podster stopped bringing it up to date. It never force-updates.",
  sync_refused: "GitHub refused to bring the copy's default branch up to date with yours, though nothing on it had changed. Podster needs to check the copy's rules.",
};

export const reasonSentence = (code: string | null) => (code && REASONS[code]) ?? (code ? `Setup stopped (${code}).` : "Setup stopped.");

/** The room's repository state in plain words: a short label for the badge, and what it means. */
export function describe(state: RoomRepository): { label: string; meaning: StatusMeaning; text: string } {
  const { request, repository } = state;
  const upstream = isUpstream(state);
  if (repository) {
    if (repository.status === "ready" && upstream)
      return { label: "Ready", meaning: "done", text: "Agents with a push grant work in Podster's copy of your repository. Approved work is sent to your repository on GitHub as a pull request, and you merge it there." };
    if (repository.status === "ready") return { label: "Ready", meaning: "done", text: "Agents with a push grant can work on tasks in this repository." };
    if (upstream && repository.status_reason && REASONS[repository.status_reason])
      return { label: repository.status === "degraded" ? "Degraded" : "Suspended", meaning: "failed", text: `${REASONS[repository.status_reason]} Coding tasks are blocked until that's fixed. Nothing in it was deleted.` };
    if (repository.status === "degraded")
      return { label: "Degraded", meaning: "failed", text: "Podster found the repository's rules or settings differ from what it needs, so coding tasks are blocked until that's fixed." };
    return { label: "Suspended", meaning: "failed", text: "This repository is marked suspended, so coding tasks are blocked. Nothing in it was deleted." };
  }
  if (!request) return { label: "None", meaning: "neutral", text: "This workroom has no repository." };
  if (request.state === "pending" && upstream) return { label: "Setting up", meaning: "building", text: "Setting up the working copy: Podster is copying your repository into its GitHub organization and setting its rules. This page shows the result when you reload it." };
  if (request.state === "pending") return { label: "Setting up", meaning: "building", text: "Podster is creating the repository and setting its rules. This page shows the result when you reload it." };
  if (request.state === "uncertain")
    return {
      label: "Outcome unknown",
      meaning: "failed",
      text: "GitHub's answer was lost, so a repository may or may not have been created. Podster won't adopt one by its name, and a retry uses a new name. Coding tasks are blocked meanwhile.",
    };
  if (request.state === "failed") return { label: "Setup failed", meaning: "failed", text: `${reasonSentence(request.reason)} Coding tasks are blocked until setup succeeds.` };
  return { label: "Ready", meaning: "done", text: "The repository is set up." };
}

/** Whether a retry can be asked for at all, from what the read says. The API decides, and may still say it's too soon. */
export const retryOffered = (state: RoomRepository) => !state.repository && (state.request?.state === "failed" || state.request?.state === "uncertain") && (state.request?.attempts_left ?? 0) > 0;

export function explainRepositoryRefusal(code: string, status = 400) {
  switch (code) {
    case "name_reserved":
      return "That name is reserved, because it would read as Podster's own. Choose another. Nothing was created.";
    case "not_delegated":
      return "A Podster operator has taken managed repositories away from this workroom's organization. Nothing was created.";
    case "repository_requests_closed":
      return "Creating a repository isn't available to your account on this Podster deployment yet. Nothing was created or changed.";
    case "delegation_unavailable":
      return "Podster couldn't check this request against today's limits just now. Nothing was created. Try again.";
    case "repository_request_limit":
      return "That's the limit for today: five repository requests in 24 hours for an organization, and the same for one person. Try again tomorrow. Nothing was created.";
    case "private_unavailable":
      return "Private repositories aren't available yet. Nothing was created.";
    case "repo_request_exists":
      return "This workroom already has a repository request. Reload to see it.";
    case "retry_limit_reached":
      return "Setup has run as many times as a workroom is allowed, and it can't be reset yet. Nothing changed.";
    case "retry_too_soon":
      return "It's too soon to retry. Setup waits a minute after a run, doubling up to an hour, and after GitHub's limit until it resets. Nothing changed.";
    case "repo_request_not_found":
      return "This workroom has no repository request to retry. Reload to see where it stands.";
    case "setup_in_progress":
      return "Setup is already running. Reload in a minute to see the result.";
    case "already_ready":
      return "The repository is already set up. Reload to see it.";
    case "not_allowed":
      return "Only this workroom's owner and admins can do this. Nothing changed.";
    case "not_found":
      return "Repositories aren't available right now. Nothing changed.";
    default:
      return explainRefusal(code, status);
  }
}

export function explainGrantRefusal(code: string, status = 400) {
  switch (code) {
    case "grantee_not_participant":
      return "They're no longer in this workroom, so they can't hold repository access. Nothing changed.";
    case "grantee_public":
      return "They joined from the public page, so they can't hold repository access. Choose a participant who joined by invitation or was added directly. Nothing changed.";
    case "repo_not_linked":
      return "This workroom has no linked repository yet. Nothing changed.";
    case "grant_not_found":
      return "That grant is gone, or you can't take it back. Reload to see the current grants.";
    case "invalid_argument":
      return "Check the expiry: it must be after now and at most a year ahead. Nothing changed.";
    case "not_allowed":
      return "Only this workroom's owner and admins can grant repository access, and take back another's. Nothing changed.";
    case "not_found":
      return "Repositories aren't available right now. Nothing changed.";
    default:
      return explainRefusal(code, status);
  }
}

// `deploy` (M6 step 6) is listed only while release is switched on. Team's form offers push and merge; a deploy grant is
// given under Release in Settings (2026-11-27), and this names one wherever it's listed.
export const ACTION_LABELS: Record<RepoGrant["action"], string> = { push: "Push", merge: "Merge", deploy: "Deploy" };

/** Display only, labelled as such where it's shown. */
export const GRANT_STATE_LABELS: Record<RepoGrant["state"], string> = { live: "Live", expired: "Expired", stale: "Its giver no longer holds the delegation", revoked: "Taken back" };

/** A year ahead, as the API counts it, from a day picked in the browser: the end of that day in UTC. */
export const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

export function expiryFromDay(day: string, now: number): { at: number | null; problem: string | null } {
  if (day === "") return { at: null, problem: null };
  const at = Date.parse(`${day}T23:59:59.000Z`);
  if (Number.isNaN(at)) return { at: null, problem: "Enter a date." };
  // The API takes an expiry after now. A day ends at 23:59:59 UTC, so today counts until then.
  if (at <= now) return { at: null, problem: "Choose a day that hasn't ended yet, in UTC." };
  if (at > now + YEAR_MS) return { at: null, problem: "Choose a day at most a year from now." };
  return { at, problem: null };
}

export const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** A day and a time, in UTC, as the room's repository panel says when the copy last synced. */
export const minuteOf = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/**
 * Whether this viewer is offered the repository grant form, as a hint: the API decides who may give each grant. Here, in a
 * module with no "use client", because Code and releases' server render calls it: from the grant list's client module it
 * would be a client reference on the server, not this function, and the whole section failed to load (issue 836).
 */
export const mayGrantRepository = ({ runsRepository, linked, archived, policyVersion }: { runsRepository: boolean; linked: boolean | null; archived: boolean; policyVersion: number | null }) =>
  runsRepository && linked === true && !archived && policyVersion !== null;
