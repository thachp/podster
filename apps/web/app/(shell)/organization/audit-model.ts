/** A row of `listOrgAudit` (`/api/orgs/{org}/audit`): the newest 200, IDs only. */
export type AuditEntry = { id: string; actor_id: string; action: string; target_id: string | null; role: string | null; created_at: number };

/** How many the page shows. The rest stay in the log. */
export const AUDIT_SHOWN = 20;

const ROLE = (role: string | null) => (role === "admin" ? "admin" : role === "member" ? "member" : null);

/** Podster's own words for an action. Nothing here comes from a person or an agent. */
export function auditLabel(entry: Pick<AuditEntry, "action" | "role" | "actor_id" | "target_id">) {
  const role = ROLE(entry.role);
  switch (entry.action) {
    case "member.joined":
      return role ? `Joined as ${role === "admin" ? "an admin" : "a member"}` : "Joined";
    case "member.removed":
      return entry.actor_id === entry.target_id ? "Left the organization" : "Removed from the organization";
    case "member.role_changed":
      return role ? `Made ${role === "admin" ? "an admin" : "a member"}` : "Role changed";
    case "invitation.created":
      return role ? `Invitation created for ${role === "admin" ? "an admin" : "a member"}` : "Invitation created";
    case "invitation.withdrawn":
      return "Invitation withdrawn";
    case "invitation.ended":
      return "Invitation ended";
    case "credential.reconnected":
      return "An agent's credential linked again";
    case "workroom_invitation.declined":
      return "Declined a workroom's invitation";
    default:
      return "Organization changed";
  }
}
