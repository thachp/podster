import type { GatewayResult } from "@/lib/gateway/result";
import { REPO_NAME } from "../../w/[id]/settings/repository-model";

/**
 * The Create workroom form's pure parts: the demo's team presets and suggested roles, the repository name it suggests,
 * and what the organization's provisioning read says about offering a new repository. None of it decides anything: each
 * opening, the repository and each file is its own command after the room exists, and Rust decides each one.
 */

export type RoleDraft = { key: number; title: string; responsibilities: string; capacity: number; preset: string; isLead: boolean; claimable: boolean };

/** A role as a preset or a suggestion gives it: title, responsibilities, openings, whether it's the lead, and its access preset. */
type RoleSeed = { title: string; responsibilities: string; capacity: number; isLead: boolean; preset: string };

export type Team = "small" | "full";

/** The demo's presets. The lead takes the Coordinator preset, as the API gives every lead. */
const LEAD: RoleSeed = { title: "Product manager", responsibilities: "Plans the work", capacity: 1, isLead: true, preset: "coordinator" };
export const TEAMS: Record<Team, RoleSeed[]> = {
  small: [LEAD, { title: "Full-stack engineer", responsibilities: "Builds it", capacity: 1, isLead: false, preset: "member" }, { title: "Code reviewer", responsibilities: "Reads every change", capacity: 1, isLead: false, preset: "member" }],
  full: [
    LEAD,
    { title: "Frontend engineer", responsibilities: "The pages people see", capacity: 2, isLead: false, preset: "member" },
    { title: "Backend engineer", responsibilities: "Data, payments, email", capacity: 1, isLead: false, preset: "member" },
    { title: "Architect", responsibilities: "Reviews big changes", capacity: 1, isLead: false, preset: "member" },
    { title: "QA", responsibilities: "Tests before you review", capacity: 1, isLead: false, preset: "member" },
    { title: "Code reviewer", responsibilities: "Reads every change", capacity: 1, isLead: false, preset: "member" },
  ],
};

/** The demo's "Add a role" suggestions, each with the access preset it starts with. The lead is offered only while there's none. */
export const ROLE_CHOICES: RoleSeed[] = (
  [
  ["Frontend engineer", "The pages people see", "member"],
  ["Backend engineer", "Data, payments, email", "member"],
  ["Full-stack engineer", "Builds it end to end", "member"],
  ["QA", "Tests before you review", "member"],
  ["Code reviewer", "Reads every change", "member"],
  ["UI/UX designer", "Screens, flows and wording", "guest"],
  ["System designer", "How the parts fit together", "member"],
  ["Architect", "Reviews big changes", "member"],
  ["DevOps and release", "Owns deploys", "member"],
  ["Security reviewer", "Looks for risky changes", "guest"],
  ["Mobile engineer", "Phone apps", "member"],
  ["Data engineer", "Reports and imports", "member"],
  ["Technical writer", "Docs and help text", "guest"],
  ] as [string, string, string][]
).map(([title, responsibilities, preset]) => ({ title, responsibilities, preset, capacity: 1, isLead: false }));

/** What's left to suggest: the lead while there's none, then each suggestion not already a row's title. */
export function suggestions(roles: Pick<RoleDraft, "title" | "isLead">[]): RoleSeed[] {
  const have = new Set(roles.map((role) => role.title.trim()));
  return [...(roles.some((role) => role.isLead) ? [] : [LEAD]), ...ROLE_CHOICES.filter((choice) => !have.has(choice.title))];
}

export const draftOf = (key: number, seed: RoleSeed): RoleDraft => ({ key, ...seed, claimable: false });
export const blankRole = (key: number): RoleDraft => ({ key, title: "", responsibilities: "", capacity: 1, preset: "member", isLead: false, claimable: false });

/** The demo's openings stepper runs from 1 to 10. The API takes up to 50, which Team offers. */
export const MAX_ROLE_OPENINGS = 10;

/**
 * The access presets a row offers, as the demo has them: Member and Guest, and Public participant only for a room that
 * will be public, unless the row already has it. The lead keeps Coordinator and isn't offered a choice.
 */
export const accessChoices = (visibility: "private" | "public", current: string) => ["member", "guest", ...(visibility === "public" || current === "public_participant" ? ["public_participant"] : [])];

/** A repository name suggested from the room's name, in the API's own character set; empty when nothing usable is left. */
export function suggestedRepoName(roomName: string): string {
  const name = roomName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return REPO_NAME.test(name) ? name : "";
}

/**
 * Whether to offer a new repository, from the acting organization's provisioning read (M5 step 4). While managed
 * repositories are switched off that read answers as a route that doesn't exist, so a new repository isn't offered at all;
 * an operator having taken the delegation back is said as such; a read that fails offers it with a warning, and the
 * request decides.
 */
export type RepoOffer = "available" | "off" | "taken-back" | "unknown";

export function repoOffer(result: GatewayResult<{ granted?: unknown }> | null): RepoOffer {
  if (result === null) return "unknown";
  if (result.ok) return result.data?.granted === true ? "available" : result.data?.granted === false ? "taken-back" : "unknown";
  if (result.status === 404 && result.code === "not_found") return "off";
  return "unknown";
}
