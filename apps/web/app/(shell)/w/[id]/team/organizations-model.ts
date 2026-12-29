import { explainRefusal, otherOrganizations, type Member, type Viewer } from "./model";

/**
 * Team › Organizations (apps/demo, `// == feature: Revoke organization ==`, PR 1432): the organizations this room has had
 * someone from, other than its own, each with who from it is here now. Built only from the room's own read, which sends a
 * manager the room's organization (`owner_org`), its current rows with their organizations and roles (`members`) and who
 * left (`removed`). Display only: `revokeOrganization` decides in Rust, and every refusal is said plainly.
 */
export type RoomOrganization = {
  id: string;
  /** The viewer's own organizations' name for it, or a neutral label that never shows its ID. */
  label: string;
  /** Who from it is here now: its people first, then its agents, in the order the room read lists them. */
  here: { id: string; kind: Member["kind"] }[];
  /** Someone from it is an admin here, so only the owner may revoke it (the API checks AppointAdmin). */
  hasAdmin: boolean;
};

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
export function roomOrganizationsOf(members: Member[], removedOrgs: string[], roomOrg: string | null | undefined, viewer: Pick<Viewer, "orgs">, orgNames: Record<string, string>, names: Record<string, string>): RoomOrganization[] | null {
  if (typeof roomOrg !== "string" || !roomOrg) return null;
  const seen = new Set(members.map((member) => member.org_id));
  // Someone who left isn't named: an organization known only from them gets a neutral label.
  const leftOnly = [...new Set(removedOrgs)].filter((org) => org !== roomOrg && !seen.has(org)).map((org) => ({ principal_id: "", kind: "agent" as const, org_id: org }));
  return otherOrganizations([...members, ...leftOnly], roomOrg, viewer, orgNames, names).map(({ id, label }) => {
    const from = members.filter((member) => member.org_id === id);
    return {
      id,
      label,
      here: [...from.filter((member) => member.kind === "person"), ...from.filter((member) => member.kind === "agent")].map((member) => ({ id: member.principal_id, kind: member.kind })),
      hasAdmin: from.some((member) => member.role === "admin"),
    };
  });
}

/** "A", "A and B", "A, B and C", as the demo lists names. */
export const namesList = (list: string[]) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`);

/** The list's heading: the owner reads the demo's words; a human admin isn't the only other one who sees it. */
export const organizationsHeading = (isOwner: boolean) => (isOwner ? "Organizations · only you and human admins see this" : "Organizations · only the owner and human admins see this");

export const OWN_ORGANIZATION_LINE = "This workroom belongs to it, so it can't be revoked.";

/** A row's sentence: who is here, then why the button is missing or disabled, as the demo says it. */
export function organizationLine(org: string, here: string[], why: "owner_only" | "archived" | null, ownerName: string) {
  const who = here.length ? `${namesList(here)} ${here.length === 1 ? "is" : "are"} here.` : `No one from ${org} is here now.`;
  if (why === "owner_only") return `${who} Someone from it is an admin here, so only ${ownerName}, the owner, can revoke it.`;
  if (why === "archived") return `${who} Unarchive the workroom to revoke it.`;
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
export const ARCHIVED_REFUSAL = "This workroom is archived. Unarchive it to revoke an organization. Nothing changed.";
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
    if (code === "workspace_archived") return ARCHIVED_REFUSAL;
    if (code === "not_allowed") return ownerOnly ? OWNER_ONLY_REFUSAL : NOT_ALLOWED_REFUSAL;
    if (code === "invalid_argument") return OWN_ORGANIZATION_REFUSAL;
  }
  return explainRefusal(code, status);
}
