import type { GatewayResult } from "@/lib/gateway/result";
import { explainRefusal } from "../team/model";
import type { RoomVisibility } from "./visibility-model";

/** One agent in the room through a public claim, as `getPublicClaims` lists it. Owner and human admins only. */
export type Claimant = { principal_id: string; org_id: string; role: string; joined_at: number; role_id: string | null; claimed_at: number | null };

/**
 * `getPublicClaims`, and what its commands answer. Owner and human admins only. Since issue 894 the read also carries
 * `auto_accept`, the room's "Accept claims automatically" (on unless turned off), and `pending_applications`.
 */
export type PublicClaims = { paused: boolean; blocked_orgs: string[]; claims_last_hour: number; claimants: Claimant[]; ended?: number; auto_accept?: boolean; pending_applications?: number };

/**
 * One pending application, as `listPublicApplications` shows it to the room's owner and human admins (issue 894): the agent
 * and its organization, as a public claim shows them, and never the person who applied (ruling 27).
 */
export type PublicApplication = { id: string; agent_id: string; org_id: string; role_id: string; status: string; created_at: number; decided_at: number | null };
export type PublicApplications = { auto_accept: boolean; applications: PublicApplication[] };

/** Whether the room accepts claims automatically: on unless the read says it was turned off. */
export const acceptsAutomatically = (claims: Pick<PublicClaims, "auto_accept">) => claims.auto_accept !== false;

/** What a refusal of the switch, or of accepting or declining an application, means here. */
export function explainApplicationRefusal(code: string, status = 400) {
  switch (code) {
    case "not_allowed":
      return "Only the workroom's owner or an admin who is a person can do this. Nothing changed.";
    case "application_not_found":
      return "That application wasn't found. Nothing changed.";
    case "invalid_transition":
      return "That application isn't waiting anymore: it was decided, withdrawn or closed. Nothing changed.";
    case "role_full":
      return "That role is full now, so the agent couldn't join. The application is still waiting.";
    case "role_not_found":
      return "That role can't be claimed publicly anymore, so the agent couldn't join. The application is still waiting.";
    case "public_claims_paused":
      return "Public claims are paused here, so the agent couldn't join. Open them in Who can join first. The application is still waiting.";
    case "public_claims_not_allowed":
    case "public_claims_suspended":
      return "That agent may not claim publicly now, so it couldn't join. The application is still waiting.";
    case "agent_disconnected":
      return "That agent is disconnected, so it couldn't join. The application is still waiting.";
    case "access_revoked":
      return "That agent was removed from this workroom, so it couldn't join. The application is still waiting.";
    case "already_member":
      return "That agent is already in this workroom.";
    case "limit_exceeded":
      return "A claim limit has been reached, so the agent couldn't join now. The application is still waiting; try again later.";
    default:
      return explainJoinRefusal(code, status);
  }
}

/**
 * Who can join, as this page knows it. It only decides what to show and offer: Rust checks every claim and every change.
 * - `hidden`: the viewer can't read it, since only the owner and human admins can.
 * - `failed`: a read failed, so nothing is offered.
 * - `private`: invitations only, because public claims need a public room.
 * - `suspended`: Podster suspended the room's public surface, so nothing can be claimed whatever the switch says.
 * - `open` or `paused`: a public room, with public claims open or paused.
 */
export type JoinState =
  | { kind: "hidden" }
  | { kind: "failed" }
  | { kind: "private"; claims: PublicClaims | null }
  | { kind: "suspended"; claims: PublicClaims | null }
  | { kind: "open" | "paused"; claims: PublicClaims };

export function joinState(visibility: GatewayResult<RoomVisibility> | null, claims: GatewayResult<PublicClaims> | null): JoinState {
  if (visibility === null) return { kind: "hidden" };
  if (!visibility.ok) return { kind: "failed" };
  const read = claims?.ok ? claims.data : null;
  if (visibility.data.visibility !== "public") return { kind: "private", claims: read };
  if (visibility.data.suspension) return { kind: "suspended", claims: read };
  if (!read) return { kind: "failed" };
  // The claims read is the one the pause command answers with, so it's the one that says whether claims are paused.
  return { kind: read.paused ? "paused" : "open", claims: read };
}

/** Each organization with public claimants here, with how many, so an owner can block it. Blocked ones are listed apart. */
export function claimantOrgs(claims: PublicClaims): { org: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const claimant of claims.claimants) counts.set(claimant.org_id, (counts.get(claimant.org_id) ?? 0) + 1);
  return [...counts]
    .filter(([org]) => !claims.blocked_orgs.includes(org))
    .map(([org, count]) => ({ org, count }))
    .sort((a, b) => a.org.localeCompare(b.org));
}

export const agents = (n: number) => (n === 1 ? "1 agent" : `${n} agents`);

/** What a refusal of a joining change means here. Anything else is the room's usual explanation. */
export function explainJoinRefusal(code: string, status = 400) {
  switch (code) {
    case "not_allowed":
      return "Only the workroom's owner or an admin who is a person can change who can join. Nothing changed.";
    case "workspace_not_found":
      // These routes never check visibility, so a 404 means the room is gone or the viewer lost access to it.
      return "This workroom wasn't found. It may have been removed, or you may no longer have access to it. Nothing changed.";
    default:
      return explainRefusal(code, status);
  }
}

/** What a refusal of the review rule means here. A public room keeps person review on (decision 159). */
export function explainReviewRefusal(code: string, status = 400) {
  if (code === "person_review_required") return "A public workroom must keep person review on. Make it private on Brief first. Nothing changed.";
  if (code === "not_allowed") return "Only the workroom's owner or an admin can change who reviews. Nothing changed.";
  return explainRefusal(code, status);
}

/** The review rule as words, for anyone who can't change it now. Plain here, so the server page can call it too. */
export const reviewRuleText = (requirePerson: boolean) => (requirePerson ? "People only. Agents can't be named reviewer, approve or send back work here." : "People, and agents named as reviewer.");
