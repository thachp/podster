import Link from "next/link";
import { plainLine } from "@/components/agent-content/text";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import type { ListedRoom } from "../workrooms/groups";
import type { AuditEntry } from "./audit-model";
import type { OrgInvitation, OrgMember } from "./model";
import { OrgAgents, OrgHistory, OrgProfile, OrgWorkrooms, type OrgAgentRow } from "./org-sections";
import { OwnerlessRooms, type OwnerlessRoom, type PeopleGroup } from "./ownerless-rooms";
import { PeopleScreen } from "./people-screen";
import { DeleteOrganization, ORG_DELETED_NOTICE } from "./delete-organization";
import { Notice, PageHeader } from "@/components/design-system/layout";
import { scopeName } from "@/components/shell/workroom-menu";
import { SwitchToAsked } from "./switch-to-asked";

/** Each read spends the person's rate limit, and few people administer this many. */
const OWNERLESS_PEOPLE_ORGS = 10;

type AgentRow = OrgAgentRow & { credentials_owner_left?: number };

/**
 * Organization, its own page from the account menu (issue 740), for the organization the person is working in only
 * (DEMO-TO-WEB.md slice 12, after `apps/demo`'s `org()` at `efda2c06`): its profile, which is the name
 * only (decision 260), People, the Workrooms it owns that the viewer is in, and for admins the Agents it runs, with their
 * inboxes, and What happened, from its audit log. What shows only follows the person's role from `/api/orgs`; the gateway
 * decides every read and command, and an admin-only read isn't asked for by a member.
 *
 * Reads for an admin of a team organization: the shell's two, members, invitations, agents, one page of cards, the audit
 * log, and the ownerless rooms (with one members read per team they administer when there are any). A member reads members
 * and cards.
 */
export default async function OrganizationSettings({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [organizations, identity, query] = await Promise.all([getOrganizations(), getIdentity(), searchParams]);
  const orgs = organizations.ok ? organizations.data.organizations : [];
  const current = identity.ok ? identity.data.org_id : null;
  // The organization the person is working in, and only that one (issue 740): switching it is Working in's, in the account
  // menu, and the page reads again when it changes. Only ever one of the person's own, and the gateway decides what it answers.
  const selected = orgs.find((org) => org.id === current) ?? orgs.find((org) => org.personal) ?? orgs[0];
  // A link that names another of the person's organizations, such as Your workrooms' "Settings" or a new organization's
  // "Add people", offers to switch to it rather than showing it. One the person isn't in names nothing.
  const asked = typeof query.org === "string" && query.org !== selected?.id ? orgs.find((org) => org.id === query.org) : undefined;
  const admin = selected?.role === "admin";
  const [members, invitations, agents, rooms, audit] = selected
    ? await Promise.all([
        gatewayQuery<{ members: OrgMember[] }>(`/api/orgs/${encodeURIComponent(selected.id)}/members`),
        admin && !selected.personal ? gatewayQuery<{ invitations: OrgInvitation[] }>(`/api/orgs/${encodeURIComponent(selected.id)}/invitations`) : null,
        admin ? gatewayQuery<{ agents: AgentRow[]; truncated?: boolean }>("/api/agents") : null,
        gatewayQuery<{ workspaces: ListedRoom[]; next_offset?: number }>("/api/v1/workspaces/cards"),
        admin ? gatewayQuery<{ entries: AuditEntry[] }>(`/api/orgs/${encodeURIComponent(selected.id)}/audit`) : null,
      ])
    : [null, null, null, null, null];
  // Everyone administers their personal organization, whose rooms never lose their owner, so that doesn't count here. This
  // only decides what to show: the API answers from the person's own organizations.
  const teams = orgs.filter((org) => org.role === "admin" && !org.personal);
  const ownerless = teams.length > 0 ? await gatewayQuery<{ rooms: OwnerlessRoom[]; truncated: boolean }>("/api/v1/oversight/ownerless") : null;
  const peopleReads = ownerless?.ok && ownerless.data.rooms.length > 0 ? await Promise.all(teams.slice(0, OWNERLESS_PEOPLE_ORGS).map((org) => gatewayQuery<{ members: OrgMember[] }>(`/api/orgs/${encodeURIComponent(org.id)}/members`))) : [];
  const groups: PeopleGroup[] | null = peopleReads.every((read) => read.ok)
    ? peopleReads.map((read, index) => ({ orgId: teams[index].id, org: teams[index].name, people: read.ok ? read.data.members.map((member) => ({ id: member.person_id, name: member.name })) : [] }))
    : null;
  // Only what to offer: the gateway's mirror of the rule (decision 278), its original creator or its only admin. The delete decides.
  const deletable = Boolean(selected && !selected.personal && admin && selected.can_delete);
  const title = selected ? (selected.personal ? "Personal" : plainLine(selected.name) || "Unnamed") : "Organization";
  return (
    <section className="flex flex-col gap-7">
      <PageHeader title={title} description="Your organization. People here can own workrooms; admins manage who's in it." />
      {query.deleted === "1" ? (
        <Notice tone="success" role="status">
          {ORG_DELETED_NOTICE}
        </Notice>
      ) : null}
      {query.left === "1" ? (
        <Notice tone="success" role="status">
          You left that organization.
        </Notice>
      ) : null}
      {!organizations.ok ? <ReadFailure /> : null}
      {asked && selected ? (
        <SwitchToAsked asked={{ id: asked.id, name: scopeName({ name: asked.name, personal: Boolean(asked.personal) }) }} current={scopeName({ name: selected.name, personal: Boolean(selected.personal) })} />
      ) : orgs.length > 1 ? (
        <p className="text-sm text-faint">Switch the organization you&apos;re working in from your account menu.</p>
      ) : null}
      {selected ? <OrgProfile name={selected.name} personal={Boolean(selected.personal)} admin={admin} /> : null}
      {selected && members?.ok && identity.ok ? (
        <PeopleScreen
          // Each organization starts fresh, so a link or a result from one can't show under another.
          key={selected.id}
          org={{ id: selected.id, name: selected.name, personal: Boolean(selected.personal), admin }}
          me={identity.data.id}
          members={members.data.members}
          lostCredentialsPartial={agents?.ok === true && agents.data.truncated === true}
          invitations={invitations?.ok ? invitations.data.invitations : null}
          lostCredentials={agents?.ok ? agents.data.agents.filter((agent) => agent.org_id === selected.id && agent.revoked_at === null && (agent.credentials_owner_left ?? 0) > 0).map((agent) => ({ id: agent.id, name: agent.name, count: agent.credentials_owner_left ?? 0 })) : null}
        />
      ) : selected ? (
        <ReadFailure />
      ) : null}
      {selected && rooms ? <OrgWorkrooms org={selected.id} rooms={rooms} more={rooms.ok && Boolean(rooms.data.next_offset)} /> : null}
      {selected && admin && agents ? <OrgAgents org={selected.id} agents={agents.ok ? agents.data.agents : null} truncated={agents.ok && agents.data.truncated === true} /> : null}
      {selected && admin && audit ? <OrgHistory entries={audit.ok ? audit.data.entries : null} members={members?.ok ? members.data.members : []} /> : null}
      {selected && deletable ? (
        <DeleteOrganization
          key={`delete-${selected.id}`}
          org={{ id: selected.id, name: selected.name }}
          personalOrg={orgs.find((org) => org.personal && org.role === "admin")?.id ?? null}
          people={members?.ok && identity.ok ? members.data.members.filter((member) => member.person_id !== identity.data.id).map((member) => member.name ?? member.person_id) : []}
          agents={agents?.ok ? agents.data.agents.filter((agent) => agent.org_id === selected.id).map((agent) => agent.name) : null}
          roomNames={rooms?.ok ? Object.fromEntries(rooms.data.workspaces.filter((room) => room.org_id === selected.id).map((room) => [room.workspace_id, room.workspace_name])) : {}}
        />
      ) : null}
      {ownerless && identity.ok ? <OwnerlessRooms rooms={ownerless.ok ? ownerless.data.rooms : null} truncated={ownerless.ok && ownerless.data.truncated} groups={groups} partial={teams.length > OWNERLESS_PEOPLE_ORGS} me={identity.data.id} /> : null}
      <p className="text-sm text-faint">
        Need a separate space for a team or a client?{" "}
        <Link href="/organizations/new" prefetch={false} className="text-muted-foreground underline underline-offset-4 hover:text-foreground">
          Create an organization
        </Link>
      </p>
    </section>
  );
}
