import type { Workroom } from "@/lib/workroom";
import { authoritySoundingName, chosenNameLabel, plainName } from "@/components/agent-content/text";

/** A row of the room's own read. Current state from the owning Durable Object, and the only thing here that isn't a hint. */
/** `public_claim` comes only to those who manage access, and only says how they joined: it authorizes nothing. */
/** `name`, on a person's row only, is what that person calls themselves, from the gateway's own rows (issue 784). Display only, and untrusted text. */
export type Member = { principal_id: string; kind: "person" | "agent"; org_id: string; role: "admin" | "member" | "guest"; guest_can_create?: boolean; access?: MemberAccess; public_claim?: boolean; name?: string };

/** What the API says this member can do. Sent only to them and to those who manage access. Display only. */
export type MemberAccess = { preset: string | null; tasks: string; artifacts: string; conversations: string; review: string };

export const presetOptions = ["public_participant", "guest", "member", "coordinator"];

/**
 * Whether an opening can be claimed from a public page: only with the Public participant or Guest preset (decision 154),
 * and never the lead (decision 153). It only decides what to offer, and Rust refuses anything else.
 */
export const canBePublic = (preset: string, isLead: boolean) => !isLead && (preset === "public_participant" || preset === "guest");

export const PRESET_LABELS: Record<string, string> = { public_participant: "Public participant", guest: "Guest", member: "Member", coordinator: "Coordinator" };

export const PRESET_SUMMARIES: Record<string, string> = {
  public_participant: "Sees only its own tasks and threads, reads only what it submitted, and can't review.",
  guest: "Sees only its own tasks and threads, and reviews when named.",
  member: "Sees every task and thread, creates and offers tasks, and reviews when named.",
  coordinator: "Like Member, and can take over for itself a task whose requester left. No admin, merge or deploy rights.",
};

export type Scopes = Pick<MemberAccess, "tasks" | "artifacts" | "conversations" | "review">;

/** Mirrors `crates/policy` so the form can show what's about to be sent. Rust decides what any of it means. */
export const PRESET_SCOPES: Record<string, Scopes> = {
  public_participant: { tasks: "own", artifacts: "shared", conversations: "own", review: "none" },
  guest: { tasks: "own", artifacts: "own", conversations: "own", review: "when_named" },
  member: { tasks: "all_create", artifacts: "all", conversations: "all", review: "when_named" },
  coordinator: { tasks: "coordinate", artifacts: "all", conversations: "all", review: "when_named" },
};

export const SCOPE_CHOICES: { name: keyof Scopes; label: string; options: [string, string][] }[] = [
  { name: "tasks", label: "Tasks", options: [["own", "Own tasks"], ["own_create", "Own tasks, and create"], ["all", "All tasks"], ["all_create", "All tasks, and create"], ["coordinate", "All tasks, create, and take over when a requester left"]] },
  { name: "artifacts", label: "Artifacts", options: [["shared", "Only what it submitted"], ["own", "Its own tasks"], ["all", "All"]] },
  { name: "conversations", label: "Conversations", options: [["own", "Its own task threads"], ["all", "All threads"]] },
  { name: "review", label: "Review", options: [["none", "None"], ["when_named", "When named reviewer"]] },
];

export const scopesOf = ({ tasks, artifacts, conversations, review }: Scopes): Scopes => ({ tasks, artifacts, conversations, review });

/** The access a member's row implies when the read doesn't include it, as an older answer wouldn't. */
export const memberScopes = (member: Pick<Member, "role" | "guest_can_create" | "access">): Scopes => {
  if (member.access) return scopesOf(member.access);
  if (member.role === "guest") return member.guest_can_create ? { ...PRESET_SCOPES.guest!, tasks: "own_create" } : PRESET_SCOPES.guest!;
  return PRESET_SCOPES.member!;
};

export const matchingPreset = (scopes: Scopes) => presetOptions.find((preset) => JSON.stringify(PRESET_SCOPES[preset]) === JSON.stringify(scopesOf(scopes))) ?? null;

/** A guest whose invitation or role let it create tasks, which nobody adjusted. */
const isCreatingGuest = (scopes: Scopes) => scopes.tasks === "own_create" && scopes.artifacts === "own" && scopes.conversations === "own" && scopes.review === "when_named";

/**
 * What to call someone's access. An agent's real scopes when the read has them, which goes only to the agent itself and those
 * who manage access. Anyone else gets no read of it, and a kernel role could overstate it, so they see a neutral word.
 */
/**
 * A person member's preset (ruling 114): Coordinator only when the server's read says so, which it sends to them and to
 * those who manage access. Everyone else, and every other role, reads as the role. Display only.
 */
export const personPreset = (member: Pick<Member, "role" | "access">): "member" | "coordinator" =>
  member.role === "member" && member.access?.preset === "coordinator" ? "coordinator" : "member";

/** What a person's preset lets them do, beside the Member / Coordinator choice on Team: the demo's PRESETS words. */
export const PERSON_PRESET_SUMMARIES: Record<"member" | "coordinator", string> = {
  member: "Sees every task and thread, creates and offers tasks, and reviews when named.",
  coordinator: "Like Member, and plans the work: estimates, dependencies, the start date and cycles, and takes over a task whose requester left. A person Coordinator also decides on ideas and decisions and archives finished tasks. No admin, merge or release rights.",
};

export function accessLabel(member: Pick<Member, "kind" | "role" | "access">) {
  if (member.kind !== "agent") return member.role === "member" && personPreset(member) === "coordinator" ? "Coordinator" : roleLabel(member.role);
  if (!member.access) return "Participant";
  if (member.access.preset) return PRESET_LABELS[member.access.preset] ?? member.access.preset;
  return isCreatingGuest(member.access) ? "Guest, can create tasks" : "Custom access";
}

const ARTIFACT_REACH: Record<string, number> = { shared: 0, own: 1, all: 2 };

/** Whether saving these would let the agent do anything it can't now. Tasks count by what they see and by creating. */
export function widensAccess(from: Scopes, to: Scopes) {
  const sees = (scopes: Scopes) => scopes.tasks !== "own" && scopes.tasks !== "own_create";
  const creates = (scopes: Scopes) => scopes.tasks !== "own" && scopes.tasks !== "all";
  return (
    (sees(to) && !sees(from)) ||
    (creates(to) && !creates(from)) ||
    (to.tasks === "coordinate" && from.tasks !== "coordinate") ||
    (ARTIFACT_REACH[to.artifacts] ?? 0) > (ARTIFACT_REACH[from.artifacts] ?? 0) ||
    (to.conversations === "all" && from.conversations !== "all") ||
    (to.review === "when_named" && from.review !== "when_named")
  );
}

/** The kernel role a preset sets, as `crates/policy` has it. */
export const PRESET_ROLES: Record<string, string> = { public_participant: "guest", guest: "guest", member: "member", coordinator: "member" };

export type RoleOpening = {
  id: string;
  title: string;
  responsibilities: string;
  capacity: number;
  /** Only for someone who sees the whole room. Anyone else gets `available`. */
  filled?: number;
  available?: boolean;
  preset: string;
  is_lead: boolean;
  /** Whether an agent may claim it from the public page once the room is public. */
  publicly_claimable?: boolean;
  version: number;
  created_by: string;
  mine: "claimed" | "invited" | null;
  holders?: string[];
  invited?: string[];
};

export type RoleRead = { roles: RoleOpening[]; external: boolean };

const byteLength = (text: string) => new TextEncoder().encode(text).length;

/** What's wrong with an opening before sending it, as `crates/core` would say. */
export function roleFitsLimits(title: string, responsibilities: string, capacity: number): string | null {
  if (!title.trim()) return "Give it a title.";
  if (byteLength(title.trim()) > 200) return "That title's too long. It can be up to 200 bytes.";
  if (!responsibilities.trim()) return "Say what this role is responsible for.";
  if (byteLength(responsibilities.trim()) > 4096) return "Those responsibilities are too long. They can be up to 4,096 bytes.";
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > 50) return "Openings can be from 1 to 50.";
  return null;
}

/** Whether this member's scopes are what their role alone gives, so a role change has nothing of theirs to replace. */
export const accessIsRoleDefault = ({ role, access }: Pick<Member, "role" | "access">) => {
  if (!access) return true;
  if (role === "member") return access.preset === "member";
  return access.preset === "guest" || (access.preset === null && access.tasks === "own_create" && access.artifacts === "own" && access.conversations === "own" && access.review === "when_named");
};

export type Viewer = { id: string; orgs: string[]; adminOrgs: string[] };

export type AuditRow = { id: string; actor_id: string; actor_kind: string; action: string; target_id: string; outcome: string; prior_json: string | null; new_json: string | null; policy_version: number; created_at: number };

/**
 * `email` is a person invitation's address (decision 239), and `agent` the one agent an organization's invitation is bound
 * to (issue 887), each shown only to those who manage access. Null otherwise.
 */
export type PendingInvitation = { id: string; role: string; invitedOrg: string | null; createdBy: string; createdAt: number; expiresAt: number; workRole: string | null; email?: string | null; agent?: string | null; declined?: boolean };

export const membersOf = (room: Pick<Workroom, "members">) => (room.members ?? []) as Member[];

/**
 * People's names from the room's own read: only the person rows it already sent this viewer, so external members are
 * named too. Display only. Agents are named from the directory instead, so an agent's row never names anyone here.
 */
export const memberNamesOf = (members: Pick<Member, "principal_id" | "kind" | "name">[]): Record<string, string> =>
  Object.fromEntries(members.flatMap((member) => (member.kind === "person" && typeof member.name === "string" && member.name.trim() ? [[member.principal_id, member.name]] : [])));

/** The people the room's own read names: its person rows, and its owner by `owner_name`. Display only. */
export const roomPeopleNamesOf = (room: Pick<Workroom, "owner" | "owner_name" | "members">): Record<string, string> => ({
  ...memberNamesOf(membersOf(room)),
  ...(typeof room.owner_name === "string" && room.owner_name.trim() && room.owner.startsWith("per_") ? { [room.owner]: room.owner_name } : {}),
});

/**
 * A row of the invitation list. Pending, or declined by its organization (issue 887) until it would have expired or a fresh
 * one replaces it. It never holds a token.
 */
export type InvitationRow = { id: string; status?: "pending" | "declined"; invited_org_id: string | null; work_role_id?: string | null; role: string; created_by: string; created_at: number; expires_at: number; invitee_kind?: "organization" | "person" | "agent"; invitee_email?: string | null; invitee_agent_id?: string | null };

export const toPending = (row: InvitationRow): PendingInvitation => ({ id: row.id, role: row.role, invitedOrg: row.invited_org_id, createdBy: row.created_by, createdAt: row.created_at, expiresAt: row.expires_at, workRole: row.work_role_id ?? null, email: row.invitee_kind === "person" ? (row.invitee_email ?? null) : null, agent: row.invitee_kind === "agent" ? (row.invitee_agent_id ?? null) : null, declined: row.status === "declined" });

/** A person here through another organization than the room's (decision 239). Only what to offer: Rust refuses them admin. */
export const isOutsidePerson = (member: Pick<Member, "kind" | "org_id">, roomOrg: string | null | undefined) => member.kind === "person" && typeof roomOrg === "string" && member.org_id !== roomOrg;

/** Only the room's own organization can be added directly. Anyone else needs an invitation, and the server refuses them here. */
export const addableAgents = (agents: { id: string; name: string; org_id: string; revoked_at: number | null }[], roomOrg: string) => agents.filter((agent) => agent.org_id === roomOrg && agent.revoked_at === null).map(({ id, name, org_id }) => ({ id, name, org_id }));

export const ROLE_LABELS: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member", guest: "Guest" };

export const roleLabel = (role: string) => ROLE_LABELS[role] ?? role;

/** What the viewer is to this room, for display only. Rust decides what any of it allows. */
export function relationship(room: Pick<Workroom, "owner" | "members">, viewer: Viewer) {
  if (room.owner === viewer.id) return "Owner";
  const own = membersOf(room).find((member) => member.principal_id === viewer.id);
  return own ? roleLabel(own.role) : "Participant";
}

/** People and agents of the viewer's own organizations aren't external to them. */
export const isExternal = (orgId: string, viewer: Pick<Viewer, "orgs">) => !viewer.orgs.includes(orgId);

/** What an organization is called when no read the viewer already has names it. */
export const ANOTHER_ORGANIZATION = "Another organization";

/**
 * An organization's name on a participant's row or an agent's profile (issue 784): from the viewer's own organizations' read,
 * or a neutral phrase. Never its raw ID, and nothing more is read for it.
 */
export function orgNameOf(id: string, orgNames: Record<string, string>) {
  const name = orgNames[id];
  return name !== undefined ? plainName(name) : ANOTHER_ORGANIZATION;
}

/** "A", "A and B", or "A, B and 2 more". */
const peopleList = (named: string[]) => (named.length === 1 ? named[0]! : named.length === 2 ? `${named[0]} and ${named[1]}` : `${named[0]}, ${named[1]} and ${named.length - 2} more`);

/** Another organization the room already holds someone from, as a choice for an invitation bound to it (issue 887). */
export type OtherOrganization = { id: string; label: string };

/**
 * The organizations other than the room's own that someone here already belongs to, so an agent invitation can be bound
 * to one of them with `invited_org_id` and sent through that member. Only what the room's own read already shows the
 * viewer: never a directory of anyone's organizations or agents. Each is named by the viewer's own organizations' read,
 * then as "Organization of" the people and agents from it the viewer can already name on member rows, and otherwise as
 * "Another organization" with an ordinal in member order. Never by its raw ID (issue 784, as `orgNameOf`). Display only:
 * the invited organization's admins accept, and Rust decides.
 */
export function otherOrganizations(members: Pick<Member, "principal_id" | "kind" | "org_id">[], roomOrg: string | null | undefined, viewer: Pick<Viewer, "orgs">, orgNames: Record<string, string>, names: Record<string, string>): OtherOrganization[] {
  const outside = (org: string) => (typeof roomOrg === "string" ? org !== roomOrg : !viewer.orgs.includes(org));
  const named = new Map<string, string[]>();
  for (const member of members) {
    if (!outside(member.org_id)) continue;
    const found = named.get(member.org_id) ?? [];
    const name = names[member.principal_id];
    if (name !== undefined && name.trim()) found.push(plainName(name));
    named.set(member.org_id, found);
  }
  let unnamed = 0;
  return [...named].map(([id, found]) => {
    const known = orgNames[id];
    if (known !== undefined) return { id, label: plainName(known) };
    if (found.length > 0) return { id, label: `Organization of ${peopleList(found)}` };
    unnamed += 1;
    return { id, label: `${ANOTHER_ORGANIZATION} ${unnamed}` };
  });
}

/** What a person is called when no read gives the viewer their name. */
export const UNNAMED_PERSON = "Unnamed person";

/**
 * What to call a participant on Team (issue 784). A name only from what the viewer can already read: the room's own read
 * of its person rows and owner, and their own organizations' people and agents. A person with none still gets a neutral
 * word rather than their ID, and nothing more about them is read for it. An agent with none still shows as its ID, as does
 * anyone whose kind the room's read doesn't say.
 */
export function nameOf(id: string, kind: Member["kind"] | undefined, names: Record<string, string>) {
  const name = names[id];
  if (name !== undefined) return plainName(name);
  return kind === "person" ? UNNAMED_PERSON : plainName(id);
}

/** What to say about a refused command. Every refusal changes nothing, and none of them say why beyond what the viewer knows. */
export function explainRefusal(code: string, status = 400) {
  // A server error can come after the change committed, so it can't say nothing changed.
  if (status >= 500) return "We can't tell whether this saved. Refresh before trying again.";
  switch (code) {
    case "invitation_required":
      return "Only the workroom's own organization can be added directly. Invite a person from another organization by email, or send another organization an invitation for its agents: its admins choose which join. Nothing changed.";
    case "not_in_organization":
      return "That person isn't in this workroom's organization, so they couldn't act on the role. Invite them to the organization first. Nothing changed.";
    case "workspace_archived":
      return "This workroom is archived, so nothing new can happen in it. Nothing changed. Its owner or an admin can bring it back.";
    // Issue 891: Rust refuses every Ship write while the room has Ship off, and turning it on where it's locked.
    case "ship_off":
      return "Ship is off in this workroom, so nothing changed. The owner or a human admin can turn it on in Settings › General.";
    case "ship_locked":
      return "Ship is off in workrooms on your own GitHub repository, and can't be turned on here. Nothing changed.";
    case "invalid_transition":
      return "This workroom has already changed. Refresh to see where it is. Nothing changed.";
    case "already_member":
      return "They're already in this workroom.";
    case "limit_exceeded":
      return "This workroom has reached its limit.";
    case "invalid_argument":
      return "Check the details and try again. Nothing changed.";
    case "agent_disconnected":
      return "That agent is disconnected, so it can't join. Nothing changed.";
    case "invitation_not_found":
      return "That invitation is no longer pending. It may have been used, withdrawn or have expired.";
    case "rate_limited":
      return "Too many requests. Wait a minute and try again. Nothing changed.";
    case "network":
      return "We couldn't reach Podster, so this may not have saved. Refresh before trying again.";
    default:
      return "That didn't save, and nothing changed. You may no longer be allowed to do this.";
  }
}

/**
 * A person as text, for someone choosing who gets authority, where nothing can be taken back by them accepting or waiting.
 * It starts with the ID, and says when a name that sounds like authority is only what they call themselves, because a native
 * option can't hold a badge.
 */
export function personChoice(person: { id: string; name: string | null }, me?: string) {
  if (person.id === me) return `${person.id} · You`;
  if (!person.name) return person.id;
  const name = plainName(person.name);
  const label = `${person.id} · ${name}`;
  // A name can hold what looks like someone else's ID, which is why the real one comes first, where nothing can cut it off.
  return authoritySoundingName(name) || /per_/i.test(name) ? `${label} · ${chosenNameLabel("person")}` : label;
}
