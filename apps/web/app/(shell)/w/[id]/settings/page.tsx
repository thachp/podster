import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthorLine } from "@/components/agent-content/agent-content";
import { ReadFailure } from "@/components/shell/read-failure";
import { Badge } from "@/components/ui/badge";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import { auditAction, auditTarget, pageAfter } from "../activity/model";
import { loadNames, loadPeopleNames } from "../tasks/load-tasks";
import { Time } from "../activity/time";
import { membersOf, type AuditRow } from "../team/model";
import { BriefControls } from "./brief-controls";
import { ReviewPolicy } from "./review-policy";
import { RoomControls } from "./room-controls";
import { TransferOwnership } from "./transfer-ownership";
import { VisibilityControls } from "./visibility-controls";
import { RepositorySection } from "./repository-section";
import { availability, type RepoGrant, type RoomRepository } from "./repository-model";
import { ReleaseSection } from "./release-section";
import { deployGrants, hostnameAvailability, releaseAvailability, releaseView, switchGranted, type AppHostname, type ReleaseConfig, type ReleaseSwitch } from "./release-model";
import { plainName } from "@/components/agent-content/text";
import type { GatewayResult } from "@/lib/gateway/result";
import type { RoomVisibility } from "./visibility-model";
import { Notice } from "@/components/design-system/layout";

/** A read that threw, such as a lost connection, is a failed read: its section says so, and the page still renders. */
const settled = <T,>(read: Promise<GatewayResult<T>>) => read.catch((): GatewayResult<T> => ({ ok: false, status: 0, code: "read_failed" }));

const Section = ({ id, title, children }: { id: string; title: string; children: React.ReactNode }) => (
  <section aria-labelledby={id} className="space-y-2">
    <h2 id={id} className="text-lg font-medium">
      {title}
    </h2>
    {children}
  </section>
);

export default async function Settings({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const room = await loadWorkroom(id);
  // Owner and admins only. For anyone else this page isn't there; the API refuses the writes either way.
  if (!canManageWorkroom(room) || room.policy_version === null) notFound();
  const after = pageAfter(query.after);
  // The repository read is also how this page learns whether managed repositories are switched on: off, it answers as a
  // route that doesn't exist, and the page stays as it was before them.
  // Release's configuration read says the same of release (M6): off, it answers as a route that doesn't exist.
  const [identity, audit, visibility, repositoryRead, releaseRead] = await Promise.all([
    getIdentity(),
    gatewayQuery<{ audit: AuditRow[]; next_cursor: number | null }>(`/api/v1/workspaces/${id}/audit?after=${after}`),
    gatewayQuery<RoomVisibility>(`/api/v1/workspaces/${id}/visibility`),
    gatewayQuery<RoomRepository>(`/api/v1/workspaces/${id}/repository`),
    settled(gatewayQuery<ReleaseConfig>(`/api/v1/workspaces/${id}/release-config`)),
  ]);
  const repository = availability(repositoryRead);
  const releaseAnswer = releaseAvailability(releaseRead);
  // The custom domain, and the organization's release switch, are read only where release answers at all. The switch only
  // an admin of the room's organization can read, so nobody else spends a call on it.
  const releaseAnswers = releaseAnswer.kind === "on";
  const readsSwitch = releaseAnswers && identity.ok && typeof room.owner_org === "string" && identity.data.admin_orgs.includes(room.owner_org);
  const [hostnameRead, switchRead] = await Promise.all([
    releaseAnswers ? settled(gatewayQuery<AppHostname>(`/api/v1/workspaces/${id}/app-hostname`)) : null,
    readsSwitch ? settled(gatewayQuery<ReleaseSwitch>(`/api/v1/orgs/${encodeURIComponent(room.owner_org as string)}/release-delegation`)) : null,
  ]);
  const release = releaseView(releaseAnswer, {
    isPublic: visibility.ok ? visibility.data.visibility === "public" : null,
    repositoryReady: repository.kind === "on" ? repository.data.repository?.status === "ready" : null,
    delegated: switchGranted(switchRead),
  });
  const hostname = hostnameRead === null ? null : hostnameAvailability(hostnameRead);
  // Deploy grants (M6 step 6) are listed only while release is on, so the grants read is spent only then. That the
  // release configuration answered this viewer at all is the API's word that they're the owner or an admin, as a person.
  const grantsRead = release.state === "ready" && repository.kind === "on" ? await settled(gatewayQuery<{ grants: RepoGrant[] }>(`/api/v1/workspaces/${id}/repository/grants`)) : null;
  const grants = deployGrants(release, grantsRead, { linked: repository.kind === "on" ? repository.data.repository !== null : null, policyVersion: room.policy_version, archived: isArchived(room) });
  const admins = membersOf(room).filter((member) => member.role === "admin");
  const isOwner = identity.ok && identity.data.id === room.owner;
  // Only what to offer. Rust checks all of this again when asked.
  const heirs = membersOf(room).filter((member) => member.role === "admin" && member.kind === "person" && member.org_id === room.owner_org);
  // Names are only worth a read for someone choosing one. A failure leaves IDs.
  // Release names who last changed it and who asked for a hostname; only then is a read of names worth it.
  const releaseNamed = release.state !== "unavailable" && release.state !== "failed" && (release.config.set_by !== null || (hostname !== null && typeof hostname === "object" && hostname.request !== null) || grants.kind === "on");
  const organizations = (isOwner && heirs.length > 0) || releaseNamed ? await getOrganizations() : null;
  // Deployment grants name agents too, so only then are agents' names read as well.
  const names = organizations?.ok ? await (grants.kind === "on" ? loadNames : loadPeopleNames)(gatewayQuery, organizations.data.organizations) : {};
  // Resolved here, on the server: a client component takes only serializable props, so the names cross as strings.
  const nameOf = (person: string | null) => (person === null ? null : identity.ok && person === identity.data.id ? "you" : names[person] ? plainName(names[person]) : null);
  // Who may configure release, as this page knows it: the owner, unless they've left the room's organization, or an admin who is a person. Display only: Rust decides.
  const mayConfigure = identity.ok && ((isOwner && typeof room.owner_left_at !== "number") || membersOf(room).some((member) => member.principal_id === identity.data.id && member.role === "admin" && member.kind === "person"));
  const candidates = heirs.map((member) => ({ id: member.principal_id, name: names[member.principal_id] ?? null }));
  const now = Date.now();
  return (
    <section className="max-w-3xl space-y-6">
      <h1 className="text-2xl font-semibold">Settings</h1>

      <Section id="settings-general" title="General">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
          <dt className="text-muted-foreground">Status</dt>
          <dd>{isArchived(room) ? "Archived" : "Active"}</dd>
          <dt className="text-muted-foreground">Visibility</dt>
          <dd>{visibility.ok ? (visibility.data.visibility === "public" ? "Public" : "Private") : "Couldn't read it"}</dd>
        </dl>
        <RoomControls roomId={id} name={room.name} policyVersion={room.policy_version} archived={isArchived(room)} />
      </Section>

      <Section id="settings-visibility" title="Visibility">
        {visibility.ok ? <VisibilityControls roomId={id} state={visibility.data} isOwner={isOwner} archived={isArchived(room)} /> : <ReadFailure />}
      </Section>

      <Section id="settings-brief" title="Goal and context">
        <BriefControls roomId={id} goal={room.goal ?? null} context={room.context ?? null} policyVersion={room.policy_version} archived={isArchived(room)} />
      </Section>

      <Section id="settings-review" title="Review">
        <ReviewPolicy roomId={id} requirePerson={room.require_person_review === true} policyVersion={room.policy_version} archived={isArchived(room)} />
      </Section>

      <Section id="settings-admins" title="Administrators">
        <p className="text-sm text-muted-foreground">Admins manage agents' access in this workroom. Only the owner appoints or removes them.</p>
        {admins.length === 0 ? <p>This workroom has no admins besides its owner.</p> : null}
        {admins.length > 0 ? (
          <ul className="divide-y rounded-lg border">
            {admins.map((admin) => (
              <li key={admin.principal_id} className="p-3">
                <AuthorLine author={{ name: identity.ok && admin.principal_id === identity.data.id ? "You" : admin.principal_id, kind: "person", viewer: identity.ok && admin.principal_id === identity.data.id }} />
              </li>
            ))}
          </ul>
        ) : null}
        {identity.ok ? null : <ReadFailure />}
        {isOwner ? (
          <Link href={`/w/${id}/team`} prefetch={false} className="text-primary underline">
            Appoint or remove admins on Team
          </Link>
        ) : null}
      </Section>

      <Section id="settings-ownership" title="Ownership">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2">
          <dt className="text-muted-foreground">Owner</dt>
          <dd className="break-all">{isOwner ? "You" : room.owner}</dd>
        </dl>
        {typeof room.owner_left_at === "number" ? (
          <Notice tone="warning">
            The owner left this workroom's organization on {new Date(room.owner_left_at).toISOString().slice(0, 10)}. An admin of that organization can name a new owner from its settings, whether or not they're in this workroom.
          </Notice>
        ) : null}
        <TransferOwnership roomId={id} name={room.name} policyVersion={room.policy_version} archived={isArchived(room)} isOwner={isOwner} candidates={candidates} />
      </Section>

      {repository.kind === "off" && release.state === "unavailable" ? (
        <Section id="settings-services" title="Repository and release">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">Not connected</Badge>
            <span className="text-sm text-muted-foreground">Podster doesn't connect repositories or deployments yet, so nothing in this workroom grants them.</span>
          </div>
        </Section>
      ) : (
        <>
          <Section id="settings-repository" title="Repository">
            {repository.kind === "on" ? <RepositorySection roomId={id} state={repository.data} runsRepository={!isOwner || typeof room.owner_left_at !== "number"} archived={isArchived(room)} /> : null}
            {repository.kind === "failed" ? <ReadFailure /> : null}
            {repository.kind === "off" ? (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">Not connected</Badge>
                <span className="text-sm text-muted-foreground">Podster doesn't connect repositories yet, so nothing in this workroom grants one.</span>
              </div>
            ) : null}
          </Section>
          <Section id="settings-release" title="Release">
            <ReleaseSection
              roomId={id}
              view={release}
              hostname={hostname}
              mayConfigure={mayConfigure}
              archived={isArchived(room)}
              setByName={release.state === "unavailable" || release.state === "failed" ? null : nameOf(release.config.set_by)}
              requestedByName={hostname !== null && typeof hostname === "object" && hostname.request ? nameOf(hostname.request.requested_by) : null}
              grants={release.state === "unavailable" || release.state === "failed" ? null : { read: grants, policyVersion: room.policy_version, viewerId: identity.ok ? identity.data.id : null, members: membersOf(room), names }}
            />
          </Section>
        </>
      )}

      <Section id="settings-history" title="Access history">
        <p className="text-sm text-muted-foreground">Every change to who's here and what they can do. Nobody can edit it.</p>
        {audit.ok ? (
          <>
            <ol className="divide-y rounded-lg border empty:hidden">
              {audit.data.audit.map((row) => (
                <li key={row.id} className="space-y-0.5 p-3 text-sm">
                  <p className="break-words">
                    <span className="break-all font-medium">{row.actor_id}</span> · {auditAction(row.action)} <span className="break-all">{auditTarget(row.action, row.target_id)}</span>
                  </p>
                  <p className="text-muted-foreground">
                    <Time at={row.created_at} now={now} />
                  </p>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-4">
              {after > 0 ? (
                <Link href={`/w/${id}/settings`} prefetch={false} className="text-primary underline">
                  Back to the start
                </Link>
              ) : null}
              {audit.data.next_cursor !== null ? (
                <Link href={`/w/${id}/settings?after=${audit.data.next_cursor}`} prefetch={false} className="text-primary underline">
                  Later changes
                </Link>
              ) : null}
            </div>
          </>
        ) : (
          <ReadFailure />
        )}
      </Section>
    </section>
  );
}
