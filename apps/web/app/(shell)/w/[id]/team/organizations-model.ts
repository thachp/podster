import { ANOTHER_ORGANIZATION, explainRefusal, otherOrganizations, type Member, type PendingInvitation, type Viewer } from "./model";
import { removedWhen } from "./removed-model";

/**
 * Team › Organizations (apps/demo, `// == feature: Revoke organization ==`, PR 1432): the organizations this room has had
 * someone from, other than its own, each with who from it is here now. Built only from the room's own read, which sends a
 * manager the room's organization (`owner_org`), its current rows with their organizations and roles (`members`) and who
 * left (`removed`), and which organizations it revoked and when (`org_revocations`). Display only: `revokeOrganization`
 * decides in Rust, and every refusal is said plainly.
 */
export type RoomOrganization = {
  id: string;
  /** The viewer's own organizations' name for it, or a neutral label that never shows its ID. */
  label: string;
  /** Who from it is here now: its people first, then its agents, in the order the room read lists them. */
  here: { id: string; kind: Member["kind"] }[];
  /** Someone from it is an admin here, so only the owner may revoke it (the API checks AppointAdmin). */
  hasAdmin: boolean;
  /**
   * When the room revoked it, while no one from it is here: the read's `org_revocations` time, else null. Someone here
   * means a new invitation let it back (a revoke removes everyone from it), so it shows as here, not revoked.
   */
  revokedAt: number | null;
};

/**
 * The room read's `org_revocations` (owner and human admins only), as organization ID to when it was revoked. Empty when
 * the read has none, as it hasn't for anyone else. IDs and times only; a malformed row is skipped.
 */
export function orgRevocationsOf(room: { org_revocations?: unknown }): Record<string, number> {
  if (!Array.isArray(room.org_revocations)) return {};
  const found: Record<string, number> = {};
  for (const row of room.org_revocations) {
    if (typeof row !== "object" || row === null) continue;
    const { org_id, revoked_at } = row as { org_id?: unknown; revoked_at?: unknown };
    if (typeof org_id === "string" && typeof revoked_at === "number" && Number.isFinite(revoked_at) && !(org_id in found)) found[org_id] = revoked_at;
  }
  return found;
}

/** The organizations of the room read's `removed` rows, people's and agents', newest first as the API sends them. */
export function removedOrgIdsOf(room: { removed?: unknown }): string[] {
  if (!Array.isArray(room.removed)) return [];
  return room.removed.flatMap((row) => (typeof row === "object" && row !== null && typeof (row as { org_id?: unknown }).org_id === "string" ? [(row as { org_id: string }).org_id] : []));
}

/**
 * Every organization other than the room's own that the read shows: those with someone here now, in the order they joined,
 * then those known only from who left. Null when the read doesn't say which organization holds the room, since then the
 * page can't tell which one isn't to be offered.
 */
export function roomOrganizationsOf(members: Member[], removedOrgs: string[], roomOrg: string | null | undefined, viewer: Pick<Viewer, "orgs">, orgNames: Record<string, string>, names: Record<string, string>, revocations: Record<string, number> = {}): RoomOrganization[] | null {
  if (typeof roomOrg !== "string" || !roomOrg) return null;
  const seen = new Set(members.map((member) => member.org_id));
  // Someone who left isn't named: an organization known only from them, or only from its revocation, gets a neutral label.
  const leftOnly = [...new Set([...removedOrgs, ...Object.keys(revocations)])].filter((org) => org !== roomOrg && !seen.has(org)).map((org) => ({ principal_id: "", kind: "agent" as const, org_id: org }));
  return otherOrganizations([...members, ...leftOnly], roomOrg, viewer, orgNames, names).map(({ id, label }) => {
    const from = members.filter((member) => member.org_id === id);
    return {
      id,
      label,
      here: [...from.filter((member) => member.kind === "person"), ...from.filter((member) => member.kind === "agent")].map((member) => ({ id: member.principal_id, kind: member.kind })),
      hasAdmin: from.some((member) => member.role === "admin"),
      revokedAt: from.length === 0 && id in revocations ? revocations[id] : null,
    };
  });
}

const NEUTRAL = new RegExp(`^${ANOTHER_ORGANIZATION} (\\d+)$`);

/**
 * Keeps, for this page view, the name the viewer saw an organization under when they revoked it. After the re-read nobody
 * from it is left to name it, so "Organization of Lee Chen" would turn into "Another organization 1" under a notice still
 * saying the old name. `kept` holds the label each revoke used, and applies only while no one from it is here. The
 * other neutral labels are numbered again, skipping numbers a kept label holds, so two rows never share a label. Never an ID.
 */
export function keepRevokedLabels(organizations: RoomOrganization[], kept: Record<string, string>): RoomOrganization[] {
  const keeps = (org: RoomOrganization) => org.here.length === 0 && kept[org.id] !== undefined;
  const used = new Set(organizations.filter(keeps).map((org) => kept[org.id]));
  if (used.size === 0) return organizations;
  let next = 0;
  return organizations.map((org) => {
    if (keeps(org)) return { ...org, label: kept[org.id] };
    if (!NEUTRAL.test(org.label)) return org;
    do next += 1;
    while (used.has(`${ANOTHER_ORGANIZATION} ${next}`));
    return { ...org, label: `${ANOTHER_ORGANIZATION} ${next}` };
  });
}

/** A label made from the names of who is here from it ("Organization of …"), as `otherOrganizations` words it. */
const NAMED_AFTER_PEOPLE = "Organization of ";

/**
 * The name a revoke's notice uses, and the row then keeps (`keepRevokedLabels`). A revoke removes everyone from the
 * organization, so a label made from their names would name people who have just left: it becomes the next neutral
 * "Another organization n" no row on the page holds, which the row keeps after the re-read. Any other label stays.
 */
export function revokeLabel(org: Pick<RoomOrganization, "label">, rows: Pick<RoomOrganization, "label">[]) {
  if (!org.label.startsWith(NAMED_AFTER_PEOPLE)) return org.label;
  const used = new Set(rows.map((row) => row.label));
  let next = 1;
  while (used.has(`${ANOTHER_ORGANIZATION} ${next}`)) next += 1;
  return `${ANOTHER_ORGANIZATION} ${next}`;
}

/**
 * Where a revoked organization stands with invitations, from the room's invitation list (owner and human admins read it):
 * `invited_again` when a pending invitation names it, made after the revoke (older ones were withdrawn, and can't bring
 * it back) and not yet expired at `now`; `revoked` when the complete list has none; `unknown` when the list wasn't read or
 * was cut short. Display only.
 * An invitation still marked pending past its `expiresAt` can't bring anyone in, so it doesn't count. It has expired once
 * `expiresAt <= now`, the API's own boundary: it treats an invitation as live only while `expires_at > now`. `now` is the
 * page's clock (`Date.now()` where it renders), as Team's repository-grant expiry already uses.
 */
export function revokedInvitationState(org: Pick<RoomOrganization, "id" | "revokedAt">, invitations: { pending: PendingInvitation[]; complete: boolean } | null, now: number): "invited_again" | "revoked" | "unknown" {
  const at = org.revokedAt;
  if (at !== null && invitations?.pending.some((invitation) => invitation.invitedOrg === org.id && !invitation.declined && invitation.createdAt > at && invitation.expiresAt > now)) return "invited_again";
  return invitations?.complete ? "revoked" : "unknown";
}

/**
 * A revoked organization's sentence, as the demo words it, with the room's own time for it, and "Invited again" while a new
 * invitation names it (architect, PR 1442 review).
 */
export const revokedLine = (at: number, invitedAgain = false) => `Revoked · ${removedWhen(at)}${invitedAgain ? " · Invited again" : ""}. Its agents are under Removed: each needs Let it back before it can return. Only a new invitation lets new agents in.`;

/** "A", "A and B", "A, B and C", as the demo lists names. */
export const namesList = (list: string[]) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`);

/** The list's heading: the owner reads the demo's words; a human admin isn't the only other one who sees it. */
export const organizationsHeading = (isOwner: boolean) => (isOwner ? "Organizations · only you and human admins see this" : "Organizations · only the owner and human admins see this");

export const OWN_ORGANIZATION_LINE = "This workroom belongs to it, so it can't be revoked.";

/** A row's sentence: who is here, then why the button is missing or disabled, as the demo says it. */
export function organizationLine(org: string, here: string[], why: "owner_only" | null, ownerName: string) {
  const who = here.length ? `${namesList(here)} ${here.length === 1 ? "is" : "are"} here.` : `No one from ${org} is here now.`;
  if (why === "owner_only") return `${who} Someone from it is an admin here, so only ${ownerName}, the owner, can revoke it.`;
  return who;
}

/** The confirm, exactly as the demo words it: who leaves, then what can and can't bring the organization back. */
export function revokeConfirmLines(org: string, room: string, here: string[]) {
  return [
    here.length ? `${namesList(here)} ${here.length === 1 ? "leaves" : "leave"} ${room} now. Tasks they're working on go back to Planned, and work they handed in can still be reviewed. History stays.` : `No one from ${org} is in ${room} now.`,
    `Every agent ${org} has had here, including any that already left, needs Let it back before it can return. ${org} saying yes isn't enough.`,
    `Invitations already sent to ${org} stop working. Only a new invitation lets new agents in.`,
    `Admins of ${org} can no longer see what its agents do here. Any of them who have been in this workroom themselves never get it, even if ${org} returns.`,
  ];
}

/** What a successful revoke says: who left, from the API's own `revoked` list, in the row's order. */
export function revokedNotice(org: string, left: string[]) {
  return left.length ? `${org} revoked. ${namesList(left)} left.` : `${org} revoked.`;
}

export const OWNER_ONLY_REFUSAL = "Only the owner can revoke an organization that has an admin here. Nothing changed.";
export const NOT_ALLOWED_REFUSAL = "Only the workroom's owner and human admins can revoke an organization. Nothing changed.";
export const OWN_ORGANIZATION_REFUSAL = `${OWN_ORGANIZATION_LINE} Nothing changed.`;

/**
 * What a refused `revokeOrganization` says. The API answers `not_allowed` both to someone who doesn't manage access and to a
 * human admin where the organization has an admin here (AppointAdmin). Only those the read says manage access get the
 * button, so for one who isn't the owner, `ownerOnly`, it means an admin from it is here now, as the demo says to a stale
 * click; the page reads the room again either way. `invalid_argument` is the room's own organization. Each changed nothing.
 */
export function explainRevokeOrganizationRefusal(code: string, status: number, ownerOnly: boolean) {
  if (status < 500) {
    if (code === "not_allowed") return ownerOnly ? OWNER_ONLY_REFUSAL : NOT_ALLOWED_REFUSAL;
    if (code === "invalid_argument") return OWN_ORGANIZATION_REFUSAL;
  }
  return explainRefusal(code, status);
}
