import Link from "next/link";
import { plainName } from "@/components/agent-content/text";
import { PageHeader, Panel, SettingsList, SettingsRow } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import type { GatewayResult } from "@/lib/gateway/result";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import { loadNames } from "../../tasks/load-tasks";
import { ReleaseSection } from "../../settings/release-section";
import { deployGrants, releaseAvailability, releaseView, switchGranted, type ReleaseConfig, type ReleaseSwitch } from "../../settings/release-model";
import { RepositorySection } from "../../settings/repository-section";
import { availability, type RepoGrant, type RoomRepository } from "../../settings/repository-model";
import { ReviewPolicy } from "../../settings/review-policy";
import type { RoomVisibility } from "../../settings/visibility-model";
import { membersOf } from "../model";
import { RepositoryGrants } from "../repository-grants";

/** A read that threw, such as a lost connection, is a failed read: its row says so, and the page still renders. */
const settled = <T,>(read: Promise<GatewayResult<T>>) => read.catch((): GatewayResult<T> => ({ ok: false, status: 0, code: "read_failed" }));

/**
 * Code and releases, under Team (DEMO-TO-WEB.md slice 10, after `apps/demo`'s `repo()` at `efda2c06`): where the code lives,
 * who approves and merges it, and how it goes live. Everyone in the room sees it; the controls show only where the server's
 * reads say the viewer runs them, and Rust decides every command again. What only the owner and admins can read, release's
 * configuration and the room's visibility, isn't asked for anyone else, so their reads aren't spent.
 */
export default async function CodeAndReleases({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const room = await loadWorkroom(id);
  const canManage = canManageWorkroom(room);
  const archived = isArchived(room);
  // The repository read also says whether managed repositories are switched on: off, it answers as a route that doesn't
  // exist, and then the grants read isn't spent. Release's configuration read says the same of release.
  const repositoryRead = settled(gatewayQuery<RoomRepository>(`/api/v1/workspaces/${id}/repository`));
  const grantsRead = repositoryRead.then((read) => (availability(read).kind === "off" ? null : settled(gatewayQuery<{ grants: RepoGrant[] }>(`/api/v1/workspaces/${id}/repository/grants`))));
  const [identity, repositoryResult, grantsResult, releaseResult, visibility] = await Promise.all([
    getIdentity(),
    repositoryRead,
    grantsRead,
    canManage ? settled(gatewayQuery<ReleaseConfig>(`/api/v1/workspaces/${id}/release-config`)) : null,
    canManage ? settled(gatewayQuery<RoomVisibility>(`/api/v1/workspaces/${id}/visibility`)) : null,
  ]);
  const viewerId = identity.ok ? identity.data.id : null;
  const members = membersOf(room);
  const repository = availability(repositoryResult);
  // Someone who doesn't see the whole room is refused the repository read, which means it's there: the feature is on.
  const repositoryRefused = !repositoryResult.ok && repositoryResult.status === 403 && repositoryResult.code === "not_allowed";
  const featureOn = repository.kind === "on" || repositoryRefused;
  const grants = grantsResult === null ? ({ kind: "off" } as const) : availability(grantsResult);
  const linked = repository.kind === "on" ? repository.data.repository !== null : null;
  const isOwner = viewerId !== null && viewerId === room.owner;
  // The room's owner and its admins run its repository. An owner the room records as having left their organization is offered nothing.
  const runsRepository = canManage && (!isOwner || typeof room.owner_left_at !== "number");

  // Release, for the owner and admins only. The organization's switch is read only by an admin of the room's organization.
  const releaseAnswer = releaseResult === null ? null : releaseAvailability(releaseResult);
  const readsSwitch = releaseAnswer?.kind === "on" && identity.ok && typeof room.owner_org === "string" && identity.data.admin_orgs.includes(room.owner_org);
  const switchRead = readsSwitch ? await settled(gatewayQuery<ReleaseSwitch>(`/api/v1/orgs/${encodeURIComponent(room.owner_org as string)}/release-delegation`)) : null;
  const release =
    releaseAnswer === null
      ? null
      : releaseView(releaseAnswer, {
          isPublic: visibility?.ok ? visibility.data.visibility === "public" : null,
          repositoryReady: repository.kind === "on" ? repository.data.repository?.status === "ready" : null,
          delegated: switchGranted(switchRead),
        });
  const deploy = release ? deployGrants(release, grantsResult, { linked, policyVersion: room.policy_version, archived }) : ({ kind: "off" } as const);
  // Who may configure release, as this page knows it: the owner, unless they've left the room's organization, or an admin who is a person.
  const mayConfigure = identity.ok && ((isOwner && typeof room.owner_left_at !== "number") || members.some((member) => member.principal_id === identity.data.id && member.role === "admin" && member.kind === "person"));

  // Names are worth their reads only where someone is named: a grant, or who last changed release.
  const releaseNamed = release !== null && release.state !== "unavailable" && release.state !== "failed" && release.config.set_by !== null;
  const named = (grants.kind === "on" && grants.data.grants.length > 0) || releaseNamed || deploy.kind === "on";
  const organizations = named ? await getOrganizations() : null;
  const names = organizations?.ok ? await loadNames(gatewayQuery, organizations.data.organizations) : {};
  const nameOf = (person: string | null) => (person === null ? null : person === viewerId ? "you" : names[person] ? plainName(names[person]) : null);

  // Deploy grants are listed under Release where it shows them, so the repository's list keeps push and merge there.
  const repoGrants = grants.kind === "on" ? grants.data.grants.filter((grant) => deploy.kind !== "on" || grant.action !== "deploy") : [];
  const showsGrants = grants.kind === "on" ? linked === true || repoGrants.length > 0 : grants.kind === "failed" && featureOn;
  const nothingConnected = repository.kind === "off" && (release === null || release.state === "unavailable");

  return (
    <section className="max-w-4xl space-y-7">
      <PageHeader
        eyebrow={
          <>
            <Link href={`/w/${id}/team`} prefetch={false} className="no-underline hover:underline">
              Team
            </Link>{" "}
            /
          </>
        }
        title="Code and releases"
        description="Where the code lives, who can approve and merge it, and how it goes live."
      />

      <Panel label="Code" className="px-6 py-2">
        <SettingsList>
          <SettingsRow label="Repository" description="The workroom's GitHub repository, which Podster creates and keeps.">
            {repository.kind === "on" ? <RepositorySection roomId={id} state={repository.data} runsRepository={runsRepository} archived={archived} /> : null}
            {repository.kind === "failed" && !repositoryRefused ? <ReadFailure /> : null}
            {repositoryRefused ? <p className="pt-1 text-muted-foreground">Only those who see the whole workroom can see its repository.</p> : null}
            {repository.kind === "off" ? <p className="pt-1 text-muted-foreground">Not connected. Podster doesn&apos;t connect repositories on this deployment yet, so nothing in this workroom grants one.</p> : null}
          </SettingsRow>
          {repository.kind === "on" && linked ? (
            <SettingsRow label="Required checks" description="What has to pass before Podster merges a task.">
              <p className="pt-1 text-muted-foreground">Podster sets the main branch&apos;s protections when it creates the repository, and reads them back. It doesn&apos;t read which checks they require yet, so none are listed here. A repository whose protections no longer match shows as degraded above, and Podster won&apos;t merge into it.</p>
            </SettingsRow>
          ) : null}
        </SettingsList>
      </Panel>

      <Panel label="Who can approve and merge" className="px-6 py-2">
        <SettingsList>
          <SettingsRow label="Approve" description="A task's named reviewer approves its work or sends it back. Approving never merges or releases it.">
            {canManage ? (
              <ReviewPolicy roomId={id} requirePerson={room.require_person_review === true} policyVersion={room.policy_version as number} archived={archived} isPublic={visibility?.ok ? visibility.data.visibility === "public" : null} />
            ) : (
              <div className="space-y-1 pt-1">
                <p>{room.require_person_review === true ? "A person must review here. Agents can't be named reviewer." : "The owner, a member, or an agent whose access lets it review can be named reviewer."}</p>
                <p className="text-sm text-muted-foreground">Only this workroom&apos;s owner and admins can change who may review.</p>
              </div>
            )}
          </SettingsRow>
          {showsGrants ? (
            <SettingsRow label="Repository access" description="Who may push to their task branches, and who may ask Podster to merge an approved task.">
              {grants.kind === "on" ? (
                <RepositoryGrants
                  roomId={id}
                  grants={repoGrants}
                  linked={linked}
                  runsRepository={runsRepository}
                  isOrgAdmin={identity.ok && typeof room.owner_org === "string" && identity.data.admin_orgs.includes(room.owner_org)}
                  viewerId={viewerId ?? ""}
                  policyVersion={canManage ? room.policy_version : null}
                  archived={archived}
                  members={members}
                  // The owner isn't in the members list. An owner who left their organization is offered nothing; the API refuses it too.
                  ownerId={typeof room.owner_left_at === "number" ? null : room.owner}
                  names={names}
                  titled={false}
                />
              ) : (
                <ReadFailure />
              )}
            </SettingsRow>
          ) : null}
        </SettingsList>
      </Panel>

      <Panel label="Releases" className="px-6 py-2">
        <SettingsList>
          <SettingsRow label="Release" description="Approving never puts work live on its own. A release is its own decision, made from Ship.">
            {release === null ? (
              <p className="pt-1 text-muted-foreground">Only this workroom&apos;s owner and admins can see and change release. What&apos;s waiting to go live is on Ship.</p>
            ) : nothingConnected ? (
              <p className="pt-1 text-muted-foreground">Not connected. Podster doesn&apos;t connect repositories or deployments on this deployment yet, so nothing in this workroom grants them.</p>
            ) : (
              <ReleaseSection
                roomId={id}
                view={release}
                mayConfigure={mayConfigure}
                archived={archived}
                setByName={release.state === "unavailable" || release.state === "failed" ? null : nameOf(release.config.set_by)}
                grants={release.state === "unavailable" || release.state === "failed" ? null : { read: deploy, policyVersion: room.policy_version, viewerId, members, names }}
              />
            )}
          </SettingsRow>
        </SettingsList>
      </Panel>
    </section>
  );
}
