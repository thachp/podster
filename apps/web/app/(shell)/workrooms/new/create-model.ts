import type { GatewayResult } from "@/lib/gateway/result";
import { REPO_NAME } from "../../w/[id]/settings/repository-model";
import { ROLE_CATALOG, type CatalogId } from "@/lib/role-catalog";

/**
 * The Create workroom form's pure parts: the demo's team presets and suggested roles, the repository name it suggests,
 * and what the organization's provisioning read says about offering a new repository. None of it decides anything: each
 * opening, the repository and each file is its own command after the room exists, and Rust decides each one.
 */

export type RoleDraft = { key: number; title: string; responsibilities: string; capacity: number; preset: string; isLead: boolean; claimable: boolean; catalogId: CatalogId | null };

/**
 * A role as a preset or a suggestion gives it: title, responsibilities, openings, whether it's the lead, its access preset,
 * and the shared catalog's ID it comes from (issue 749). A blank row has no ID, and none is ever worked out from a title.
 */
type RoleSeed = { title: string; responsibilities: string; capacity: number; isLead: boolean; preset: string; catalogId: CatalogId | null };

export type Team = "small" | "full";

/** A catalog role as a seed: its label is the title and its default preset the access, exactly as the catalog has them. */
export function seedOf(catalogId: CatalogId, responsibilities: string, capacity = 1, isLead = false): RoleSeed {
  const role = ROLE_CATALOG.find((entry) => entry.catalog_id === catalogId);
  if (!role || role.retired) throw new Error(`${catalogId}: not a role the catalog offers`);
  return { title: role.label, responsibilities, capacity, isLead, preset: role.default_preset, catalogId };
}

/** The demo's presets. The lead takes the Coordinator preset, as the API gives every lead and the catalog starts it with. */
const LEAD: RoleSeed = seedOf("product_manager", "Plans the work", 1, true);
export const TEAMS: Record<Team, RoleSeed[]> = {
  small: [LEAD, seedOf("full_stack_engineer", "Builds it"), seedOf("code_reviewer", "Reads every change")],
  full: [
    LEAD,
    seedOf("frontend_engineer", "The pages people see", 2),
    seedOf("backend_engineer", "Data, payments, email"),
    seedOf("architect", "Reviews big changes"),
    seedOf("qa", "Tests before you review"),
    seedOf("code_reviewer", "Reads every change"),
  ],
};

/** The demo's "Add a role" suggestions, each with the access preset the catalog starts it with. The lead is offered only while there's none. */
export const ROLE_CHOICES: RoleSeed[] = (
  [
    ["frontend_engineer", "The pages people see"],
    ["backend_engineer", "Data, payments, email"],
    ["full_stack_engineer", "Builds it end to end"],
    ["qa", "Tests before you review"],
    ["code_reviewer", "Reads every change"],
    ["ui_ux_designer", "Screens, flows and wording"],
    ["system_designer", "How the parts fit together"],
    ["architect", "Reviews big changes"],
    ["devops_release", "Owns deploys"],
    ["security_reviewer", "Looks for risky changes"],
    ["mobile_engineer", "Phone apps"],
    ["data_engineer", "Reports and imports"],
    ["technical_writer", "Docs and help text"],
  ] as [CatalogId, string][]
).map(([catalogId, responsibilities]) => seedOf(catalogId, responsibilities));

/**
 * What's left to suggest: the lead while there's none, then each suggestion whose words aren't already a row's title. This
 * only keeps the list from repeating what's on screen; it never gives a row a catalog ID.
 */
export function suggestions(roles: Pick<RoleDraft, "title" | "isLead">[]): RoleSeed[] {
  const have = new Set(roles.map((role) => role.title.trim()));
  return [...(roles.some((role) => role.isLead) ? [] : [LEAD]), ...ROLE_CHOICES.filter((choice) => !have.has(choice.title))];
}

export const draftOf = (key: number, seed: RoleSeed): RoleDraft => ({ key, ...seed, claimable: false });
export const blankRole = (key: number): RoleDraft => ({ key, title: "", responsibilities: "", capacity: 1, preset: "member", isLead: false, claimable: false, catalogId: null });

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
