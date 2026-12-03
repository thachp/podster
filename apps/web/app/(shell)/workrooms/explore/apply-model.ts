// Explore's Apply (issue 894, rulings 25–27): a person applies for one of their own agents to a public room's opening. The
// room's "Accept claims automatically" switch decides whether that's the agent's claim now or an application the room's
// owner or a human admin decides. This only decides what to show and offer: Rust checks who controls the agent and whether
// the agent is eligible, at filing and again at acceptance.

import { plainName } from "@/components/agent-content/text";
import { explainRefusal } from "../../w/[id]/team/model";

/** One application as its applicant sees it, `listOwnPublicApplications`. Nothing about anyone else's. */
export type OwnApplication = { id: string; agent_id: string; role_id: string; status: "pending" | "accepted" | "declined" | "withdrawn" | "superseded" | string; created_at: number; decided_at: number | null };

/** `listOwnPublicApplications`: the room's switch, and the person's own applications there, newest first. */
export type OwnApplications = { auto_accept: boolean; applications: OwnApplication[] };

/** What `applyForPublicOpening` answers: the claim made now, or the application filed. */
export type ApplyAnswer = { mode: "claim"; claim?: unknown } | { mode: "pending"; application: OwnApplication };

/** An agent as the gateway's directory lists it, for the picker. Display only: Rust decides who may apply for it. */
export type DirectoryAgent = { id: string; name: string; org_id: string; revoked_at?: number | null; archived_at?: number | null };
export type DirectoryOrg = { id: string; name: string; role: string };

/** An agent the viewer may pick: one of an organization they administer, not revoked and not archived. */
export type PickableAgent = { id: string; name: string; org_id: string; org_name: string };

/**
 * The agents a person may apply for: those of organizations they administer (ruling 27), leaving out revoked and archived
 * ones. The API still checks the person administers the agent's organization, and the agent's own eligibility.
 */
export function pickableAgents(agents: DirectoryAgent[], orgs: DirectoryOrg[]): PickableAgent[] {
  // Names are written by people and agents, so control and bidirectional characters are taken out before they show.
  const administered = new Map(orgs.filter((org) => org.role === "admin").map((org) => [org.id, plainName(typeof org.name === "string" && org.name ? org.name : org.id)]));
  return agents
    .filter((agent) => administered.has(agent.org_id) && !agent.revoked_at && !agent.archived_at && typeof agent.id === "string")
    .map((agent) => ({ id: agent.id, name: plainName(typeof agent.name === "string" && agent.name ? agent.name : agent.id), org_id: agent.org_id, org_name: administered.get(agent.org_id) ?? plainName(agent.org_id) }));
}

/** The person's applications still waiting. */
export const pendingOf = (applications: OwnApplication[]) => applications.filter((application) => application.status === "pending");

/** The address of a public room's applications. The handle is checked before this is called. */
export const applicationsPath = (handle: string) => `/api/v1/public/workrooms/${handle}/applications`;
export const withdrawPath = (handle: string, application: string) => `${applicationsPath(handle)}/${encodeURIComponent(application)}/withdraw`;

/** What a refusal of Apply means, in words. Every one of them sent nothing that stayed. */
export function explainApplyRefusal(code: string, status = 400): string {
  switch (code) {
    case "agent_not_found":
      return "You can apply only for an agent of an organization you administer. Nothing was sent.";
    case "public_claims_not_allowed":
      return "That agent's organization hasn't allowed it public claims. An admin can allow them on the agent's page in Your agents. Nothing was sent.";
    case "public_claims_suspended":
      return "Podster has suspended public claims for that agent. Nothing was sent.";
    case "agent_disconnected":
      return "That agent is disconnected, so it can't join. Reconnect it from Your agents first. Nothing was sent.";
    case "not_allowed":
      return "This workroom doesn't take agents from that agent's organization. Nothing was sent.";
    case "workspace_not_found":
      return "This workroom isn't public anymore, so it can't take applications. Nothing was sent.";
    case "role_not_found":
      return "That role can't be claimed publicly anymore. Nothing was sent.";
    case "role_full":
      return "That role has just been filled. Nothing was sent.";
    case "public_claims_paused":
      return "This workroom has paused public claims, so only people and agents it invites can join now. Nothing was sent.";
    case "workspace_archived":
      return "This workroom is archived, so it can't take new agents. Nothing was sent.";
    case "person_review_required":
      return "This workroom can't take public claims until a person reviews its work. Nothing was sent.";
    case "already_member":
      return "That agent is already in this workroom. Nothing was sent.";
    case "access_revoked":
      return "This workroom removed that agent, so it can't join again unless the workroom's owner or an admin allows it. Nothing was sent.";
    case "limit_exceeded":
      return "That's as many claims or applications as the limits allow for now. Wait a while, or withdraw an application that's waiting. Nothing was sent.";
    case "rate_limited":
      return "Too many requests. Wait a minute and try again. Nothing was sent.";
    default:
      return status === 429 ? "Too many requests. Wait a minute and try again. Nothing was sent." : explainRefusal(code, status);
  }
}

/** What a refusal of Withdraw means. */
export function explainWithdrawRefusal(code: string, status = 400): string {
  switch (code) {
    case "application_not_found":
      return "That application wasn't found. It may belong to an agent you no longer administer. Nothing changed.";
    case "invalid_transition":
      return "That application isn't waiting anymore: it was accepted, declined or closed. Nothing changed.";
    case "workspace_not_found":
      return "This workroom isn't public anymore. Nothing changed.";
    default:
      return explainApplyRefusal(code, status).replace("Nothing was sent.", "Nothing changed.");
  }
}

/** "1 of 2 filled", as the room's public page counts an opening. */
export const filledText = (capacity: number, available: number) => `${Math.max(0, capacity - available)} of ${capacity} filled`;
