import { PageHeader } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { getIdentity, getOrganizations, gatewayQuery } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import { loadPeopleNames } from "../tasks/load-tasks";
import { addableAgents, membersOf, roomPeopleNamesOf, toPending, type InvitationRow, type RoleRead } from "./model";
import { removedAgentsOf } from "./removed-model";
import { orgRevocationsOf, removedOrgIdsOf, roomOrganizationsOf } from "./organizations-model";
import { TeamScreen, type AgentOption } from "./team-screen";

type AgentRow = AgentOption & { revoked_at: number | null };

/**
 * Team (DEMO-TO-WEB.md slice 10, after `apps/demo`'s `team()` at `efda2c06`): who works here, the open roles and the
 * invitations. Repository grants are in Settings' Code and releases, so this page doesn't read the repository, and archiving and
 * deleting the room are in Settings' General.
 */
export default async function Team({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const room = await loadWorkroom(id);
  const canManage = canManageWorkroom(room);
  const [identity, organizations, agents, invitations, roles] = await Promise.all([
    getIdentity(),
    getOrganizations(),
    gatewayQuery<{ agents: AgentRow[]; truncated?: boolean }>("/api/agents"),
    canManage ? gatewayQuery<{ invitations: InvitationRow[]; truncated: boolean }>(`/api/v1/workspaces/${id}/invitations`) : null,
    gatewayQuery<RoleRead>(`/api/v1/workspaces/${id}/roles`),
  ]);
  if (!identity.ok) {
    return (
      <section className="space-y-4">
        <PageHeader title="Team" />
        <ReadFailure />
      </section>
    );
  }
  const orgs = organizations.ok ? organizations.data.organizations : [];
  const agentRows = agents.ok ? agents.data.agents : [];
  const people = await loadPeopleNames(gatewayQuery, orgs);
  const roomOrg = room.owner_org ?? null;
  const members = membersOf(room);
  // People are named by the room's own read, which names its owner and every person row it sends, external members
  // included; the viewer's organizations' member reads fill in anyone else. Agents are named from the directory.
  const names = { ...people, ...roomPeopleNamesOf(room), ...Object.fromEntries(agentRows.map((agent) => [agent.id, agent.name])) };
  return (
    <TeamScreen
      roomId={id}
      roomName={room.name}
      archived={isArchived(room)}
      owner={room.owner}
      roomOrg={roomOrg}
      policyVersion={canManage ? room.policy_version : null}
      members={members}
      viewer={{ id: identity.data.id, orgs: identity.data.orgs, adminOrgs: identity.data.admin_orgs }}
      // People on the rows the viewer can see, and the viewer's own organizations. A person neither names shows as a neutral
      // word, never their ID; other organizations' agents show as IDs.
      names={names}
      orgNames={Object.fromEntries(orgs.map((org) => [org.id, org.name]))}
      orgs={organizations.ok ? orgs.map(({ id: orgId, name }) => ({ id: orgId, name })) : null}
      // Without knowing the room's organization, listing every agent would offer ones the server refuses, so this reads as a failure.
      agents={agents.ok && roomOrg ? addableAgents(agentRows, roomOrg) : null}
      agentsPartial={agents.ok && agents.data.truncated === true}
      roles={roles.ok ? roles.data : null}
      // Only those who manage access get the room read's `removed`; anyone else's read has none, so nothing shows.
      removed={canManage ? removedAgentsOf(room) : null}
      // Team › Organizations, from the same read: the room's organization, who is here, who left and which it revoked. Only a manager's read has them.
      organizations={canManage ? roomOrganizationsOf(members, removedOrgIdsOf(room), roomOrg, { orgs: identity.data.orgs }, Object.fromEntries(orgs.map((org) => [org.id, org.name])), names, orgRevocationsOf(room)) : null}
      invitations={invitations?.ok ? { pending: invitations.data.invitations.map(toPending), complete: !invitations.data.truncated } : null}
    />
  );
}
