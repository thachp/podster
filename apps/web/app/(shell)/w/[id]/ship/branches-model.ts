import type { StatusMeaning } from "@/components/design-system/status";
import type { ReleaseConfig } from "../settings/release-model";
import { explainReleaseRefusal } from "../settings/release-model";

/**
 * Ship · Settings · Branches (issue 835, slice R4; docs/spec/RELEASE-BRANCHES.md section 2; the demo's `branchSection`).
 * The Preview branch is the repository's default branch and can't be changed yet; the Release branch is the same one, or a
 * separate one that only Podster's promotions write. Everything here is what `getReleaseConfig` said, which only the room's
 * owner and admins as people can read, so a branch name never reaches anyone else. Rust decides every change again.
 */
export type Branches = {
  /** The Preview branch: the repository's default branch, as Podster recorded it. */
  preview: string;
  /** A separate Release branch, or null for the Preview branch. */
  release: string | null;
  state: "ready" | "setting_up" | "failed";
  reason: string | null;
  /** The branch releases come from now: an earlier separate branch while a new one sets up or after it failed (spec section 2), else the Preview branch. */
  releasingFrom: string;
  version: number;
};

/** The branches as the configuration names them, or null where there's nothing to show: release off, or no repository. */
export function branchesOf(config: ReleaseConfig | null): Branches | null {
  if (!config || !config.enabled || !config.preview_branch) return null;
  const state = config.branches_state === "setting_up" || config.branches_state === "failed" ? config.branches_state : "ready";
  return { preview: config.preview_branch, release: config.release_branch, state, reason: state === "failed" ? config.branches_reason : null, releasingFrom: config.releasing_branch ?? config.preview_branch, version: config.version };
}

/** The Release branch row's chip, shown only for a separate branch. */
export function stateChip(state: Branches["state"]): { label: string; meaning: StatusMeaning } {
  if (state === "setting_up") return { label: "Setting up", meaning: "building" };
  if (state === "failed") return { label: "Couldn't set up", meaning: "failed" };
  return { label: "Ready", meaning: "done" };
}

/**
 * What a failed setup's reason code means, in a sentence. A code the page doesn't know still says it failed, and that
 * releases still come from the Preview branch.
 */
export function setupReason(code: string | null): string {
  switch (code) {
    case "release_branch_exists":
      return "A branch of that name appeared on GitHub before Podster could make it, and Podster doesn't release from a branch it didn't make.";
    case "no_reviewed_build":
      return "There's no reviewed build to start it from yet. Merge a task first.";
    case "preview_branch_unexpected":
      return "The preview branch on GitHub isn't where Podster left it, so Podster didn't start the release branch from it.";
    case "branch_create_refused":
      return "GitHub refused to create the branch.";
    case "branch_unconfirmed":
      return "GitHub didn't show the branch where Podster made it.";
    case "room_not_ready":
      return "Release or the repository wasn't ready any more.";
    case "setup_unavailable":
      return "Podster couldn't reach GitHub for long enough to finish.";
    default:
      return "GitHub didn't confirm the protection Podster asked for, so Podster won't release from it.";
  }
}

/** Mirrors crates/core's branch-name rule, so most mistakes are caught before anything is sent. The server checks again. */
export function branchNameProblem(name: string, preview: string): string {
  if (!name) return "Give the branch a name.";
  if (name.length > 100) return "Use 100 characters or fewer.";
  if (!/^[A-Za-z0-9._/-]+$/.test(name)) return "Use letters, numbers, dots, dashes, underscores and slashes.";
  if (/^[-/.]/.test(name) || /\.\.|\/\/|@\{/.test(name) || /(\/|\.lock|\.)$/.test(name) || name === "HEAD" || name.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))) return "Git doesn't accept that as a branch name.";
  if (name.toLowerCase() === "podster" || /^podster\//i.test(name)) return "Names under podster/ are taken: the agents' task branches live there.";
  if (name === preview) return `${preview} is the preview branch. To release from it, use the same branch.`;
  return "";
}

/** A refusal of a branch change, in words. The name is the one this person typed; nothing from the server is shown. */
export function explainBranchRefusal(code: string, status: number, name: string | null): string {
  switch (code) {
    case "release_branch_exists":
      return `A branch named ${name ?? "that"} already exists. Pick a name that doesn't exist yet. Podster creates the branch from a reviewed build. Nothing changed.`;
    case "branch_setup_in_flight":
      return "Podster is still setting up the release branch. Wait until it's ready or couldn't be set up, then try again. Nothing changed.";
    case "invalid_argument":
      return "Podster can't use that branch name. Check it and try again. Nothing changed.";
    case "ship_off":
      return "Ship is off in this workroom, so its branches can't be changed. Turn Ship on first. Nothing changed.";
    case "release_off":
      return "Release is off in this workroom, so its branches can't be changed. Nothing changed.";
    default:
      return explainReleaseRefusal(code, status);
  }
}

export const branchesConflict = "Release settings changed while you were looking. Nothing was changed; reload to see them.";
