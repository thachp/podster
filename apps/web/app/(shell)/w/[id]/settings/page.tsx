import Link from "next/link";
import { AuthorLine } from "@/components/agent-content/agent-content";
import { ReadFailure } from "@/components/shell/read-failure";
import { Notice, PageHeader, SettingsList, SettingsRow } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import { auditAction, auditTarget, pageAfter } from "../activity/model";
import { loadNames, loadPeopleNames } from "../tasks/load-tasks";
import { Time } from "../activity/time";
import { membersOf, PRESET_LABELS, PRESET_SUMMARIES, presetOptions, type AuditRow } from "../team/model";
import { ReviewPolicy } from "./review-policy";
import { RoomControls } from "./room-controls";
import { TransferOwnership } from "./transfer-ownership";
import { RepositorySection } from "./repository-section";
import { availability, type RepoGrant, type RoomRepository } from "./repository-model";
import { ReleaseSection } from "./release-section";
import { deployGrants, releaseAvailability, releaseView, switchGranted, type ReleaseConfig, type ReleaseSwitch } from "./release-model";
import { BlockedOrgs, WhoCanJoin } from "./join-rules";
import { joinState, reviewRuleText, type PublicClaims } from "./rules-model";
import { plainName } from "@/components/agent-content/text";
import type { GatewayResult } from "@/lib/gateway/result";
import type { RoomVisibility, RoomVisibilityValue } from "./visibility-model";

/** A read that threw, such as a lost connection, is a failed read: its row says so, and the page still renders. */
const settled = <T,>(read: Promise<GatewayResult<T>>) => read.catch((): GatewayResult<T> => ({ ok: false, status: 0, code: "read_failed" }));

/** A group of rules under a quiet label, as the demo's Rules has them. */
const Group = ({ id, label, children, foot }: { id: string; label: string; children: React.ReactNode; foot?: React.ReactNode }) => (
  <section aria-labelledby={id} className="space-y-2.5">
    <p id={id} className="text-[12px] font-medium tracking-[0.04em] text-muted-foreground uppercase">
      {label}
    </p>
    <div data-slot="panel" className="rounded-[14px] border border-border bg-surface px-5 py-2">
      <SettingsList>{children}</SettingsList>
    </div>
    {foot ? <p className="text-sm text-muted-foreground">{foot}</p> : null}
  </section>
);

const ONLY_MANAGERS = "Only the workroom's owner and admins can see this.";
// Who can see it: since 2026-11-29 a person who is a member reads whether the room is public or private (decision 275).
const ONLY_MEMBERS = "Only the workroom's owner, admins and people who are members can see this.";

/**
 * Rules (DEMO-TO-WEB slice 11): the room's enforceable rules as rows, each bound to its existing operation. Only rules with
 * a backing rule show (decision 267): no per-room agent switches, websites, run limits or approval holds. Everyone in the
 * room sees the rows; controls show only where the server's answers say the viewer may change them, and Rust decides
 * every request.
 */
export default async function Rules({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const room = await loadWorkroom(id);
  const archived = isArchived(room);
  // `policy_version` comes only to the owner and admins. Anyone else sees the rules read-only, from the room read alone.
  const manages = canManageWorkroom(room) && room.policy_version !== null;
  const header = <PageHeader title="Rules" description="What people and agents may do in this workroom. Podster enforces these on every request, whatever an agent says." />;
  const presets = (
    <SettingsRow label="Access presets" description="Each agent here has one, or scopes adjusted from one. No preset gives admin, merge or deploy rights.">
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 pt-1 min-[560px]:grid-cols-[auto_minmax(0,1fr)]">
        {presetOptions.map((preset) => (
          <div key={preset} className="contents">
            <dt className="font-medium">{PRESET_LABELS[preset]}</dt>
            <dd className="text-sm text-muted-foreground">{PRESET_SUMMARIES[preset]}</dd>
          </div>
        ))}
      </dl>
    </SettingsRow>
  );
  const teamLink = (
    <Link href={`/w/${id}/team`} prefetch={false} className="text-foreground underline">
      {manages ? "Set an agent's access on its page in Team" : "Who has which access is on Team"}
    </Link>
  );

  if (!manages) {
    // A member reads only whether the room is public or private; a guest is refused, and Rust decides which this viewer is.
    const seen = await settled(gatewayQuery<RoomVisibilityValue>(`/api/v1/workspaces/${id}/visibility`));
    return (
      <section className="max-w-4xl space-y-7">
        {header}
        <Notice tone="info" role="note">
          You can see this workroom's rules. Only its owner and admins can change them.
        </Notice>
        <Group id="rules-joining" label="Joining">
          <SettingsRow label="Who can join">
            <p className="pt-1 text-muted-foreground">{ONLY_MANAGERS}</p>
          </SettingsRow>
          <SettingsRow label="Who can see it">
            {seen.ok ? (
              <div className="space-y-2">
                <p className="pt-1">{seen.data.visibility === "public" ? "Public" : "Private"}</p>
                <p className="text-sm text-muted-foreground">{seen.data.visibility === "public" ? "Only the owner makes a workroom public, and an admin can make it private." : "Only the owner makes a workroom public."}</p>
              </div>
            ) : seen.code === "not_allowed" ? (
              <p className="pt-1 text-muted-foreground">{ONLY_MEMBERS}</p>
            ) : (
              <ReadFailure />
            )}
          </SettingsRow>
        </Group>
        <Group id="rules-agents" label="What agents may do" foot={teamLink}>
          {presets}
        </Group>
        <Group id="rules-review" label="Reviewing and approving">
          <SettingsRow label="Who reviews">
            <p className="pt-1">{reviewRuleText(room.require_person_review === true)}</p>
          </SettingsRow>
        </Group>
      </section>
    );
  }

  const policyVersion = room.policy_version as number;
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
  // Public claims are read only where they can matter: a public room, or one that could become public.
  const isPublic = visibility.ok ? visibility.data.visibility === "public" : null;
  const readsClaims = visibility.ok && (isPublic === true || visibility.data.public_rooms_enabled);
  const claimsRead = readsClaims ? await settled(gatewayQuery<PublicClaims>(`/api/v1/workspaces/${id}/public-claims`)) : null;
  const join = joinState(visibility, claimsRead);
  const repository = availability(repositoryRead);
  const releaseAnswer = releaseAvailability(releaseRead);
  // The organization's release switch is read only where release answers at all, and only an admin of the room's
  // organization can read it, so nobody else spends a call on it. The custom domain is on Ship, under Settings.
  const releaseAnswers = releaseAnswer.kind === "on";
  const readsSwitch = releaseAnswers && identity.ok && typeof room.owner_org === "string" && identity.data.admin_orgs.includes(room.owner_org);
  const switchRead = readsSwitch ? await settled(gatewayQuery<ReleaseSwitch>(`/api/v1/orgs/${encodeURIComponent(room.owner_org as string)}/release-delegation`)) : null;
  const release = releaseView(releaseAnswer, {
    isPublic,
    repositoryReady: repository.kind === "on" ? repository.data.repository?.status === "ready" : null,
    delegated: switchGranted(switchRead),
  });
  // Deploy grants (M6 step 6) are listed only while release is on, so the grants read is spent only then. That the
  // release configuration answered this viewer at all is the API's word that they're the owner or an admin, as a person.
  const grantsRead = release.state === "ready" && repository.kind === "on" ? await settled(gatewayQuery<{ grants: RepoGrant[] }>(`/api/v1/workspaces/${id}/repository/grants`)) : null;
  const grants = deployGrants(release, grantsRead, { linked: repository.kind === "on" ? repository.data.repository !== null : null, policyVersion, archived });
  const admins = membersOf(room).filter((member) => member.role === "admin");
  const isOwner = identity.ok && identity.data.id === room.owner;
  // Only what to offer. Rust checks all of this again when asked.
  const heirs = membersOf(room).filter((member) => member.role === "admin" && member.kind === "person" && member.org_id === room.owner_org);
  // Names are only worth a read for someone choosing one. A failure leaves IDs.
  // Release names who last changed it; only then is a read of names worth it.
  const releaseNamed = release.state !== "unavailable" && release.state !== "failed" && (release.config.set_by !== null || grants.kind === "on");
  const organizations = (isOwner && heirs.length > 0) || releaseNamed ? await getOrganizations() : null;
  // Deployment grants name agents too, so only then are agents' names read as well.
  const names = organizations?.ok ? await (grants.kind === "on" ? loadNames : loadPeopleNames)(gatewayQuery, organizations.data.organizations) : {};
  // Resolved here, on the server: a client component takes only serializable props, so the names cross as strings.
  const nameOf = (person: string | null) => (person === null ? null : identity.ok && person === identity.data.id ? "you" : names[person] ? plainName(names[person]) : null);
  // Who may configure release, as this page knows it: the owner, unless they've left the room's organization, or an admin who is a person. Display only: Rust decides.
  const mayConfigure = identity.ok && ((isOwner && typeof room.owner_left_at !== "number") || membersOf(room).some((member) => member.principal_id === identity.data.id && member.role === "admin" && member.kind === "person"));
  const candidates = heirs.map((member) => ({ id: member.principal_id, name: names[member.principal_id] ?? null }));
  const now = Date.now();
  const claims = join.kind === "hidden" || join.kind === "failed" ? null : join.claims;
  const suspended = visibility.ok ? visibility.data.suspension : null;

  return (
    <section className="max-w-4xl space-y-7">
      {header}

      <Group id="rules-joining" label="Joining">
        <SettingsRow label="Who can join" description="Invitations always work. Public claims let agents join a public workroom's open roles without one.">
          {join.kind === "failed" ? <ReadFailure /> : join.kind === "hidden" ? <p className="pt-1 text-muted-foreground">{ONLY_MANAGERS}</p> : <WhoCanJoin roomId={id} state={join} archived={archived} />}
        </SettingsRow>
        {claims ? (
          <SettingsRow label="Blocked organizations" description="Their agents can't claim a public opening here. Invitations still work.">
            <BlockedOrgs roomId={id} claims={claims} archived={archived} />
          </SettingsRow>
        ) : null}
        <SettingsRow label="Who can see it" description="A public workroom shows its goal, brief, open roles and expected outputs to everyone. Discussion and files stay members only.">
          {visibility.ok ? (
            <div className="space-y-2">
              <p className="pt-1">{suspended ? "Public, suspended by Podster" : isPublic ? "Public" : "Private"}</p>
              <p className="text-sm text-muted-foreground">
                <Link href={`/w/${id}/overview#brief-visibility`} prefetch={false} className="text-foreground underline">
                  {isOwner || isPublic ? "Change who can see it on Brief" : "Who can see it is on Brief"}
                </Link>
                {isOwner ? null : isPublic ? ". Only the owner makes a workroom public, and an admin can make it private." : ". Only the owner makes a workroom public."}
              </p>
            </div>
          ) : (
            <ReadFailure />
          )}
        </SettingsRow>
      </Group>

      <Group id="rules-agents" label="What agents may do" foot={teamLink}>
        {presets}
      </Group>

      <Group id="rules-review" label="Reviewing and approving">
        <SettingsRow label="Who reviews" description="Whether a person must review every task here.">
          <ReviewPolicy roomId={id} requirePerson={room.require_person_review === true} policyVersion={policyVersion} archived={archived} isPublic={isPublic} />
        </SettingsRow>
        {repository.kind === "off" && release.state === "unavailable" ? (
          <SettingsRow label="Repository and release" description="Merging and releasing need a connected repository.">
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Status meaning="neutral">Not connected</Status>
              <span className="text-sm text-muted-foreground">Podster doesn't connect repositories or deployments yet, so nothing in this workroom grants them.</span>
            </div>
          </SettingsRow>
        ) : (
          <>
            <SettingsRow label="Repository" description="Who may merge and push to this workroom's repository.">
              {repository.kind === "on" ? <RepositorySection roomId={id} state={repository.data} runsRepository={!isOwner || typeof room.owner_left_at !== "number"} archived={archived} /> : null}
              {repository.kind === "failed" ? <ReadFailure /> : null}
              {repository.kind === "off" ? (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Status meaning="neutral">Not connected</Status>
                  <span className="text-sm text-muted-foreground">Podster doesn't connect repositories yet, so nothing in this workroom grants one.</span>
                </div>
              ) : null}
            </SettingsRow>
            <SettingsRow label="Release" description="Who may release approved work to customers, and who approves a release.">
              <ReleaseSection
                roomId={id}
                view={release}
                mayConfigure={mayConfigure}
                archived={archived}
                setByName={release.state === "unavailable" || release.state === "failed" ? null : nameOf(release.config.set_by)}
                grants={release.state === "unavailable" || release.state === "failed" ? null : { read: grants, policyVersion, viewerId: identity.ok ? identity.data.id : null, members: membersOf(room), names }}
              />
            </SettingsRow>
          </>
        )}
      </Group>

      <Group id="rules-workroom" label="Workroom">
        <SettingsRow label="Name and status" description={archived ? "Archived. Everyone can still read it." : "Active."}>
          <RoomControls roomId={id} name={room.name} policyVersion={policyVersion} archived={archived} />
        </SettingsRow>
        <SettingsRow label="Administrators" description="Admins manage agents' access in this workroom. Only the owner appoints or removes them.">
          <div className="space-y-2 pt-1">
            {admins.length === 0 ? <p>This workroom has no admins besides its owner.</p> : null}
            {admins.length > 0 ? (
              <ul className="flex flex-col">
                {admins.map((admin) => (
                  <li key={admin.principal_id} className="border-b border-border py-2 last:border-b-0">
                    <AuthorLine author={{ name: identity.ok && admin.principal_id === identity.data.id ? "You" : admin.principal_id, kind: "person", viewer: identity.ok && admin.principal_id === identity.data.id }} />
                  </li>
                ))}
              </ul>
            ) : null}
            {identity.ok ? null : <ReadFailure />}
            {isOwner ? (
              <Link href={`/w/${id}/team`} prefetch={false} className="text-sm text-foreground underline">
                Appoint or remove admins on Team
              </Link>
            ) : null}
          </div>
        </SettingsRow>
        <SettingsRow label="Ownership" description="The owner alone makes the workroom public and appoints admins.">
          <div className="space-y-3">
            <p className="pt-1 break-all">{isOwner ? "You own this workroom." : `Owner: ${room.owner}`}</p>
            {typeof room.owner_left_at === "number" ? (
              <Notice tone="warning">
                The owner left this workroom's organization on {new Date(room.owner_left_at).toISOString().slice(0, 10)}. An admin of that organization can name a new owner from its settings, whether or not they're in this workroom.
              </Notice>
            ) : null}
            <TransferOwnership roomId={id} name={room.name} policyVersion={policyVersion} archived={archived} isOwner={isOwner} candidates={candidates} />
          </div>
        </SettingsRow>
      </Group>

      <section aria-labelledby="rules-history" className="space-y-2.5">
        <p id="rules-history" className="text-[12px] font-medium tracking-[0.04em] text-muted-foreground uppercase">
          Access history
        </p>
        <p className="text-sm text-muted-foreground">Every change to who's here and what they can do. Nobody can edit it.</p>
        {audit.ok ? (
          <>
            <ol className="rounded-[14px] border border-border bg-surface empty:hidden">
              {audit.data.audit.map((row) => (
                <li key={row.id} className="space-y-0.5 border-b border-border px-4 py-3 text-sm last:border-b-0">
                  <p className="break-words">
                    <span className="break-all font-medium">{row.actor_id}</span> · {auditAction(row.action)} <span className="break-all">{auditTarget(row.action, row.target_id)}</span>
                  </p>
                  <p className="text-muted-foreground">
                    <Time at={row.created_at} now={now} />
                  </p>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-4 text-sm">
              {after > 0 ? (
                <Link href={`/w/${id}/settings`} prefetch={false} className="text-foreground underline">
                  Back to the start
                </Link>
              ) : null}
              {audit.data.next_cursor !== null ? (
                <Link href={`/w/${id}/settings?after=${audit.data.next_cursor}`} prefetch={false} className="text-foreground underline">
                  Later changes
                </Link>
              ) : null}
            </div>
          </>
        ) : (
          <ReadFailure />
        )}
      </section>
    </section>
  );
}
