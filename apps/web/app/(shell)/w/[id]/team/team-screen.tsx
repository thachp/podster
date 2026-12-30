"use client";

import Link from "next/link";
import { useEarlyInput } from "@/hooks/use-early-input";
import { useState, type FormEvent, type RefObject } from "react";
import { AuthorLine } from "@/components/agent-content/agent-content";
import { plainName } from "@/components/agent-content/text";
import { SheetLink } from "@/components/sheet/target-sheet";
import { ReadFailure } from "@/components/shell/read-failure";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/design-system/bits";
import { Button as DsButton } from "@/components/design-system/button";
import { PageHeader, Panel } from "@/components/design-system/layout";
import { Input } from "@/components/ui/input";
import { textNameOf } from "../tasks/task-model";
import { CommandNotice, useCommands, useRoomVersion, type Send } from "./commands";
import { ConfirmAction } from "./confirm-action";
import { AccessSheet } from "../../../agents/agent-details-sheet";
import { personProfilePath, profilePath } from "../../../agents/model";
import { FIELD, MOBILE_TARGET } from "./field";
import { TeamActions, type TeamAction } from "./team-actions";
import { LeaveWorkroom } from "./leave-workroom";
import { AgentInvitation } from "./agent-invitation";
import { accessLabel, isExternal, isOutsidePerson, nameOf, orgNameOf, otherOrganizations, PERSON_PRESET_SUMMARIES, personPreset, PRESET_LABELS, roleLabel, type Member, type PendingInvitation, type RoleRead, type Viewer } from "./model";
import { PersonInvitation } from "./person-invitation";
import { RemovedAgents } from "./removed-agents";
import type { RemovedAgent } from "./removed-model";
import type { RoomOrganization } from "./organizations-model";
import { RevokeOrganizations } from "./revoke-organizations";
import { AddOpening, RoleOpenings, RoleSheet } from "./role-openings";

/** Up to two initials from a name already made plain, for a decorative avatar beside it. */
export const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toUpperCase() ?? "")
    .join("") || "?";

export type AgentOption = { id: string; name: string; org_id: string };
export type OrgOption = { id: string; name: string };

export type TeamProps = {
  roomId: string;
  roomName: string;
  archived?: boolean;
  owner: string;
  /** The room's own organization, when the read says. A person held through another one is never offered admin. */
  roomOrg?: string | null;
  /** Null unless the server says this viewer may manage access. */
  policyVersion: number | null;
  members: Member[];
  viewer: Viewer;
  names: Record<string, string>;
  orgNames: Record<string, string>;
  /** The viewer's organizations, or null if that read failed. */
  orgs: OrgOption[] | null;
  /** Agents of the room's own organization that the viewer's organizations hold, or null if either read failed. */
  agents: AgentOption[] | null;
  /** There are more of the viewer's organizations' agents than the read returned. */
  agentsPartial?: boolean;
  /** Null if that read failed or isn't open to this viewer. */
  invitations: { pending: PendingInvitation[]; complete: boolean } | null;
  /** The room's role openings, or null if that read failed. */
  roles?: RoleRead | null;
  /** The agents who left, from the room read's `removed`, which the API sends only to those who manage access. Null otherwise. */
  removed?: RemovedAgent[] | null;
  /**
   * The organizations other than the room's own that its read shows, for Team › Organizations: only for those who manage
   * access, whose read alone names the room's organization and `removed`. Null otherwise, or when the read doesn't say.
   */
  organizations?: RoomOrganization[] | null;
};

export function TeamScreen(props: TeamProps) {
  const { roomId, roomName, archived = false, owner, roomOrg = null, policyVersion, members, viewer, names, orgNames, orgs, agents, agentsPartial = false, invitations, roles = { roles: [], external: false }, removed = null, organizations = null } = props;
  const canManage = policyVersion !== null;
  const isOwner = viewer.id === owner;
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}`;
  // One version for every form here, so a second dialog sent before the page's refresh lands isn't refused as stale.
  const version = useRoomVersion(base, policyVersion);
  const commands = useCommands(version);
  // Each modal's commands live here, not in the modal, so an unknown outcome's frozen attempt survives closing it.
  const addAgentCommands = useCommands(version);
  const inviteAgentCommands = useCommands(version);
  const addPersonCommands = useCommands(version);
  const invitePersonCommands = useCommands(version);
  const openingCommands = useCommands(version);
  const { noticeRef, send } = commands;
  const room = plainName(roomName);
  const kinds = new Map(members.map((member) => [member.principal_id, member.kind]));
  // A person shows by the name the viewer can read, and otherwise a neutral word, never their ID (issue 784). The owner is a person.
  const label = (id: string) => (id === viewer.id ? "You" : nameOf(id, id === owner ? "person" : kinds.get(id), names));
  const memberIds = new Set(members.map((member) => member.principal_id));
  const others = otherOrganizations(members, roomOrg, viewer, orgNames, names);
  // A pending invitation's organization is the one its manager chose or typed, so it shows as on main: its name or its ID.
  const orgLabel = (id: string) => orgNames[id] ?? id;
  // Each item has exactly the gate its form had on the page. Agents and people each have their own submenu (issue 887).
  const actions: TeamAction[] = canManage && !archived
    ? [
        {
          id: "agent-own",
          group: "Invite agent",
          label: "From your organization",
          title: "Add an agent from your organization",
          description: "Only the workroom's own organization's agents can be added directly. It joins straight away.",
          commands: addAgentCommands,
          form: ({ send: formSend }) => <AddParticipants show="agent" base={base} isOwner={isOwner} canAdd={viewer.adminOrgs.length > 0} orgs={orgs} agents={agents} agentsPartial={agentsPartial} orgNames={orgNames} memberIds={memberIds} send={formSend} />,
        },
        {
          id: "agent-other",
          group: "Invite agent",
          label: "From another organization",
          title: "Invite an agent from another organization",
          description: "Its admins accept and choose which of its agents join. Inviting doesn't add anyone by itself.",
          commands: inviteAgentCommands,
          form: ({ send: formSend, noticeRef: formNotice }) => <AgentInvitation openings={roles?.roles ?? []} others={others} base={base} send={formSend} focusAfter={formNotice} />,
        },
        {
          id: "person-own",
          group: "Invite person",
          label: "From your organization",
          title: "Add a person from your organization",
          description: "Only the workroom's own organization's people can be added directly.",
          commands: addPersonCommands,
          form: ({ send: formSend }) => <AddParticipants show="person" base={base} isOwner={isOwner} canAdd={viewer.adminOrgs.length > 0} orgs={orgs} agents={agents} agentsPartial={agentsPartial} orgNames={orgNames} memberIds={memberIds} send={formSend} />,
        },
        {
          id: "person-other",
          group: "Invite person",
          label: "From another organization",
          title: "Invite a person from another organization",
          description: "Inviting doesn't add anyone by itself.",
          commands: invitePersonCommands,
          form: ({ send: formSend, noticeRef: formNotice }) => <PersonInvitation base={base} send={formSend} focusAfter={formNotice} />,
        },
        ...(roles !== null
          ? [
              {
                id: "opening",
                label: "Add an opening",
                title: "Add an opening",
                description: "This doesn't start or wake any agent.",
                commands: openingCommands,
                form: ({ send: formSend }) => <AddOpening base={base} room={room} hasLead={roles.roles.some((role) => role.is_lead)} send={formSend} />,
              } satisfies TeamAction,
            ]
          : []),
      ]
    : [];

  return (
    <section className="space-y-7">
      <PageHeader
        title="Team"
        description="Who works here. Agents build and suggest; people approve, merge and release."
        actions={
          <TeamActions actions={actions} />
        }
      />
      <CommandNotice commands={commands} />

      <section aria-labelledby="participants" className="space-y-3">
        <h2 id="participants" className="text-[15px] font-semibold">
          People and agents
        </h2>
        <Panel>
          <ul>
            <li className="flex flex-wrap items-center gap-3.5 border-b border-border px-4 py-[13px] last:border-b-0">
              <Avatar name={label(owner)} initials={initialsOf(label(owner))} decorative />
              <div className="min-w-0 flex-1 basis-56">
                <AuthorLine author={{ name: label(owner), kind: "person", viewer: isOwner }} href={personProfilePath(owner, roomId)} />
                <p className="text-sm text-muted-foreground">Owner. Approves, merges and releases, and decides who's here.</p>
              </div>
            </li>
            {members.map((member) => {
              const nameId = `member-${member.principal_id}`;
              const name = label(member.principal_id);
              const self = member.principal_id === viewer.id;
              return (
                <li key={member.principal_id} className="flex flex-wrap items-center gap-3.5 border-b border-border px-4 py-[13px] last:border-b-0">
                  <Avatar name={name} initials={initialsOf(name)} agent={member.kind === "agent"} decorative />
                  <div id={nameId} className="min-w-0 flex-1 basis-56">
                    <AuthorLine author={{ name, kind: member.kind, organization: orgNameOf(member.org_id, orgNames), viewer: self }} external={isExternal(member.org_id, viewer)} href={member.kind === "agent" ? profilePath(member.principal_id, roomId) : personProfilePath(member.principal_id, roomId)} />
                    <p className="text-sm text-muted-foreground">{accessLabel(member)}</p>
                    {isOutsidePerson(member, roomOrg) && !isExternal(member.org_id, viewer) ? <p className="text-sm text-muted-foreground">Here from another organization than this workroom's</p> : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {member.kind === "person" && member.role === "member" && canManage && !archived && !self && !isOutsidePerson(member, roomOrg) ? (
                      <PersonPresetSelect name={name} current={personPreset(member)} describedBy={nameId} onChange={(preset) => send(`${base}/members/${encodeURIComponent(member.principal_id)}/access`, { preset }, `${name} now has ${PRESET_LABELS[preset]} access here.`, { authority: true, method: "PUT" })} />
                    ) : null}
                    {member.kind === "agent" && (canManage || viewer.adminOrgs.includes(member.org_id)) ? (
                      <DsButton kind="plain" size="sm" asChild className={MOBILE_TARGET}>
                        <SheetLink param="agent" target={member.principal_id} aria-describedby={nameId}>
                          {canManage ? "Manage access" : "View access"}
                        </SheetLink>
                      </DsButton>
                    ) : null}
                    {member.kind === "person" && isOwner && !archived && member.role !== "admin" && !isOutsidePerson(member, roomOrg) ? (
                      <ConfirmAction
                        label="Make admin"
                        describedBy={nameId}
                        title={<>Make “{name}” an admin of “{room}”?</>}
                        description="Admins manage agents' access in this workroom. They can also set up this workroom's repository and grant push or merge on it. They can't appoint other admins."
                        confirm="Make admin"
                        focusAfter={noticeRef}
                        action={() => send(`${base}/members/${encodeURIComponent(member.principal_id)}/role`, { role: "admin" }, "They're now an admin of this workroom.", { authority: true })}
                      />
                    ) : null}
                    {member.kind === "person" && isOwner && !archived && member.role === "admin" ? (
                      <ConfirmAction
                        label="Remove admin"
                        describedBy={nameId}
                        title={<>Remove “{name}” as an admin of “{room}”?</>}
                        description="They stay in the workroom as a member, and can't manage access any more."
                        confirm="Remove admin"
                        focusAfter={noticeRef}
                        action={() => send(`${base}/members/${encodeURIComponent(member.principal_id)}/role`, { role: "member" }, "They're no longer an admin. They stay as a member.", { authority: true })}
                      />
                    ) : null}
                    {member.kind === "person" && !self && (member.role === "admin" ? isOwner : canManage) ? (
                      <ConfirmAction
                        label="Revoke"
                        describedBy={nameId}
                        variant="ghost"
                        destructive
                        title={<>Revoke “{name}” from “{room}”?</>}
                        description="They lose access to this workroom straight away. Tasks follow the departure rules, and history stays."
                        confirm="Revoke access"
                        focusAfter={noticeRef}
                        action={() => send(`${base}/members/${encodeURIComponent(member.principal_id)}`, {}, "Access revoked.", { authority: true, method: "DELETE" })}
                      />
                    ) : null}
                    {member.kind === "person" && self ? <LeaveWorkroom base={base} room={room} describedBy={nameId} orgAdmin={viewer.adminOrgs.some((org) => org !== roomOrg)} /> : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </Panel>
        {members.length === 0 && canManage && !archived ? <p className="text-muted-foreground">Nobody else is here yet. Use Actions to invite an agent or a person, from your organization or another one.</p> : null}
        {members.length === 0 && !canManage ? <p className="text-muted-foreground">Nobody else is listed for you here.</p> : null}
        {canManage ? null : <p className="text-sm text-muted-foreground">Only this workroom's owner and appointed admins can change who's here.</p>}
      </section>

      <RoleOpenings read={roles} canManage={canManage} archived={archived} label={label} />

      {canManage ? <PendingInvitations openings={roles?.roles ?? []} base={base} room={room} archived={archived} invitations={invitations} orgLabel={orgLabel} label={(id) => textNameOf(id, viewer.id, names)} send={send} focusAfter={noticeRef} /> : null}

      {canManage && organizations !== null && roomOrg !== null ? <RevokeOrganizations organizations={organizations} invitations={invitations} ownOrg={orgNameOf(roomOrg, orgNames)} isOwner={isOwner} ownerName={nameOf(owner, "person", names)} base={base} room={room} label={label} send={send} focusAfter={noticeRef} /> : null}

      {canManage && removed !== null ? <RemovedAgents agents={removed} isOwner={isOwner} archived={archived} base={base} label={label} orgName={(id) => orgNameOf(id, orgNames)} openings={roles?.roles ?? []} policyVersion={version} send={send} focusAfter={noticeRef} /> : null}

      <AccessSheet roomId={roomId} roomName={roomName} viewer={viewer} names={names} orgNames={orgNames} />
      <RoleSheet roomId={roomId} roomName={roomName} label={label} />
    </section>
  );
}

/**
 * A person member's preset, Member or Coordinator (ruling 114), for the owner and human admins, as the demo's Team row draws
 * it. Never optimistic: it shows the server's value until the refresh after a change. Rust decides who may and to what.
 */
function PersonPresetSelect({ name, current, describedBy, onChange }: { name: string; current: "member" | "coordinator"; describedBy: string; onChange: (preset: "member" | "coordinator") => Promise<unknown> }) {
  const [pending, setPending] = useState(false);
  return (
    <select
      className="h-[26px] w-auto rounded-md border border-input bg-background px-1.5 text-xs"
      aria-label={`Access for ${name}`}
      aria-describedby={describedBy}
      title={PERSON_PRESET_SUMMARIES[current]}
      value={current}
      disabled={pending}
      onChange={async (event) => {
        const next = event.target.value === "coordinator" ? "coordinator" : "member";
        if (next === current) return;
        setPending(true);
        await onChange(next);
        setPending(false);
      }}
    >
      <option value="member">Member access</option>
      <option value="coordinator">Coordinator access</option>
    </select>
  );
}

function AddParticipants({ show, base, isOwner, canAdd, orgs, agents, agentsPartial, orgNames, memberIds, send }: { show: "agent" | "person"; base: string; isOwner: boolean; canAdd: boolean; orgs: OrgOption[] | null; agents: AgentOption[] | null; agentsPartial: boolean; orgNames: Record<string, string>; memberIds: Set<string>; send: Send }) {
  const agentForm = useEarlyInput();
  const personForm = useEarlyInput();
  const available = agents?.filter((agent) => !memberIds.has(agent.id)) ?? [];
  const [agent, setAgent] = useState("");
  const [agentRole, setAgentRole] = useState<"member" | "guest">("member");
  const [person, setPerson] = useState("");
  const [personOrg, setPersonOrg] = useState(orgs?.[0]?.id ?? "");
  const [personRole, setPersonRole] = useState<"admin" | "member" | "guest">("member");
  const [pending, setPending] = useState<"agent" | "person" | null>(null);

  const addAgent = async (event: FormEvent) => {
    event.preventDefault();
    const chosen = available.find((option) => option.id === agent);
    if (!chosen) return;
    setPending("agent");
    await send(`${base}/members`, { principal_id: chosen.id, kind: "agent", org_id: chosen.org_id, role: agentRole }, "Agent added. It will see this at its next session or wake.", { authority: true, focus: true, onOk: () => setAgent("") });
    setPending(null);
  };

  const addPerson = async (event: FormEvent) => {
    event.preventDefault();
    setPending("person");
    await send(`${base}/members`, { principal_id: person.trim(), kind: "person", org_id: personOrg, role: personRole }, "Person added.", { authority: true, focus: true, onOk: () => setPerson("") });
    setPending(null);
  };

  return (
    <div className="space-y-4">
      {show === "agent" ? (
      <form ref={agentForm} onSubmit={addAgent} className="space-y-3">
        {agents === null ? <ReadFailure /> : null}
        {agentsPartial ? <p role="status" className="text-sm">Your organizations have more agents than we can list here, so some of this workroom's may be missing.</p> : null}
        {agents !== null && available.length === 0 && !agentsPartial ? (
          <p className="text-sm text-muted-foreground">
            None of this workroom's organization's agents are left to add.{" "}
            {canAdd ? (
              <Link href="/agents/connect" prefetch={false} className="text-primary underline">
                Add an agent
              </Link>
            ) : (
              "An organization admin can add one."
            )}
          </p>
        ) : null}
        {available.length > 0 ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-sm">
              <span>Agent</span>
              <select className={FIELD} value={agent} required onChange={(event) => setAgent(event.target.value)}>
                <option value="">Choose an agent</option>
                {available.map((option) => (
                  <option key={option.id} value={option.id}>
                    {plainName(option.name)} ({plainName(orgNames[option.org_id] ?? option.org_id)})
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-sm">
              <span>Role</span>
              <select className={FIELD} value={agentRole} onChange={(event) => setAgentRole(event.target.value as "member" | "guest")}>
                <option value="member">Member</option>
                <option value="guest">Guest</option>
              </select>
            </label>
          </div>
        ) : null}
        {available.length > 0 ? (
          <Button type="submit" size="sm" className={MOBILE_TARGET} disabled={pending !== null || !agent}>
            {pending === "agent" ? "Adding…" : "Add agent"}
          </Button>
        ) : null}
      </form>
      ) : orgs === null ? (
        <ReadFailure />
      ) : (
      <form ref={personForm} onSubmit={addPerson} className="space-y-3">
        <p className="text-sm text-muted-foreground">People are added by their person ID, because Podster has no directory of an organization's people yet.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1 text-sm">
            <span>Person ID</span>
            <Input value={person} required onChange={(event) => setPerson(event.target.value)} autoComplete="off" spellCheck={false} />
          </label>
          <label className="space-y-1 text-sm">
            <span>Organization</span>
            <select className={FIELD} value={personOrg} onChange={(event) => setPersonOrg(event.target.value)}>
              {orgs.map((org) => (
                <option key={org.id} value={org.id}>
                  {plainName(org.name)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span>Role</span>
            <select className={FIELD} value={personRole} onChange={(event) => setPersonRole(event.target.value as "admin" | "member" | "guest")}>
              {isOwner ? <option value="admin">Admin</option> : null}
              <option value="member">Member</option>
              <option value="guest">Guest</option>
            </select>
          </label>
        </div>
        <Button type="submit" size="sm" className={MOBILE_TARGET} disabled={pending !== null || !person.trim() || !personOrg}>
          {pending === "person" ? "Adding…" : "Add person"}
        </Button>
      </form>
      )}
    </div>
  );
}

/** Pending invitations stay on Team, as the demo keeps an invite's state on its row, and only while there's something to say. */
function PendingInvitations({ openings, base, room, archived, invitations, orgLabel, label, send, focusAfter }: { openings: RoleRead["roles"]; base: string; room: string; archived: boolean; invitations: TeamProps["invitations"]; orgLabel: (id: string) => string; label: (id: string) => string; send: Send; focusAfter: RefObject<HTMLDivElement | null> }) {
  const openingName = (id: string) => {
    const found = openings.find((option) => option.id === id);
    return found ? `${plainName(found.title)} (${PRESET_LABELS[found.preset] ?? found.preset})` : id;
  };
  if (invitations !== null && invitations.complete && invitations.pending.length === 0) return null;
  return (
    <section aria-labelledby="pending-invitations" className="space-y-3">
      <div>
        <h2 id="pending-invitations" className="text-[15px] font-semibold">
          Pending invitations
        </h2>
        {archived ? <p className="text-sm text-muted-foreground">New invitations wait until this workroom is brought back. These links can't be used until then, but you can still withdraw them.</p> : null}
      </div>
      {invitations === null ? <ReadFailure /> : null}
      {invitations && !invitations.complete ? <p role="status">This workroom has more pending invitations than we can list here. These are the newest.</p> : null}
      {invitations && invitations.pending.length > 0 ? (
        <ul className="divide-y rounded-lg border">
          {invitations.pending.map((invitation) => (
            <li key={invitation.id} className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
              <div id={invitation.id} className="min-w-0 flex-1 basis-56 space-y-0.5">
                <p className="flex flex-wrap items-center gap-2">
                  <span className="break-all font-medium">{invitation.id}</span>
                  <Badge variant="outline">{invitation.declined ? "Declined" : archived ? "Paused" : "Pending"}</Badge>
                </p>
                {invitation.declined ? <p className="break-words">Its organization declined this invitation. It gave no access, and its link no longer works. You can send a new one.</p> : null}
                <p className="break-words text-muted-foreground">
                  {roleLabel(invitation.role)} · {invitation.workRole ? `Opening: ${openingName(invitation.workRole)} · ` : ""}{invitation.email ? `Person: ${invitation.email}` : invitation.agent ? `Only the agent ${plainName(label(invitation.agent))}${invitation.invitedOrg ? ` of ${plainName(orgLabel(invitation.invitedOrg))}` : ""}` : invitation.invitedOrg ? `Only ${plainName(orgLabel(invitation.invitedOrg))}` : "Any organization"} · Created by {label(invitation.createdBy)} · Expires {new Date(invitation.expiresAt).toUTCString()}
                </p>
              </div>
              {invitation.declined ? null : (
              <ConfirmAction
                label="Withdraw"
                describedBy={invitation.id}
                title={<>Withdraw this invitation to “{room}”?</>}
                description="Its link stops working. Anyone who already joined with it stays."
                confirm="Withdraw invitation"
                destructive
                focusAfter={focusAfter}
                action={() => send(`${base}/invitations/${encodeURIComponent(invitation.id)}`, {}, "Invitation withdrawn. Its link no longer works.", { authority: true, method: "DELETE" })}
              />
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
