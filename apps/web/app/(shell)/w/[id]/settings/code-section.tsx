import Link from "next/link";
import { plainName } from "@/components/agent-content/text";
import { Panel, SettingsList, SettingsRow } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, type Workroom } from "@/lib/workroom";
import { loadNames } from "../tasks/load-tasks";
import { ReleaseSection } from "./release-section";
import { deployGrants, releaseAvailability, releaseView, switchGranted, type Prerequisites, type ReleaseConfig, type ReleaseSwitch } from "./release-model";
import { RepositorySection } from "./repository-section";
import { availability, isUpstream, mayGrantRepository, type RepoGrant, type RoomRepository } from "./repository-model";
import { PlanningSwitch } from "./planning-switch";
import { mergeWhenApprovedText } from "./planning-text";
import { settingsHref } from "./settings-model";
import { ReviewPolicy } from "./review-policy";
import type { RoomVisibility } from "./visibility-model";
import { membersOf } from "../team/model";
import { RepositoryGrants } from "../team/repository-grants";
import { SettingsActions } from "./settings-actions";
import { settled } from "./group";
import { callbackOutcome, upstreamOffer, type UpstreamInstallationList } from "../../../workrooms/new/upstream-model";
import type { Relink } from "./repository-section";

/**
 * Settings · Code and releases (DEMO-TO-WEB.md slice 10, after `apps/demo`'s `repo()` at `efda2c06`; under Team until
 * 2026-11-29, when the demo's one Settings item took it in, and `/team/code` became a redirect here): where the code lives,
 * who approves and merges it, and how it goes live. Everyone in the room sees it; the controls show only where the server's
 * reads say the viewer runs them, and Rust decides every command again. What only the owner and admins can read, release's
 * configuration and the room's visibility, isn't asked for anyone else, so their reads aren't spent.
 */
export async function codeSection(id: string, room: Workroom, query: Record<string, string | string[] | undefined> = {}): Promise<{ body: React.ReactNode; actions: React.ReactNode }> {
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

  // Linking the person's own repository again, after Start a workroom's link was refused once the room existed (issue 741,
  // EXISTING-REPO.md section 3), or back from GitHub for it. Only where the panel could offer it: someone who runs the
  // repository, a room with no request and no repository, and the address asking for it. The installations read is spent
  // only then, and, as at Start a workroom, it alone says whether the choice is on. The room decides the link.
  const outcome = callbackOutcome(query.github);
  const asksRelink = query.repository === "link-refused" || outcome !== null;
  const empty = repository.kind === "on" && repository.data.request === null && repository.data.repository === null;
  // A link that failed is offered the same choice without the address asking: another repository, or a new one, replaces it.
  const failedLink = repository.kind === "on" && repository.data.repository === null && repository.data.request?.state === "failed" && repository.data.request.source === "upstream";
  const installations = ((asksRelink && empty) || failedLink) && runsRepository && !archived ? await gatewayQuery<UpstreamInstallationList>("/api/github/upstream/installations").catch(() => null) : null;
  const offer = upstreamOffer(installations);
  const relink: Relink | null = offer.kind === "hidden" ? null : { offer, outcome };

  // Release, for the owner and admins only. The organization's switch is read only by an admin of the room's organization.
  const releaseAnswer = releaseResult === null ? null : releaseAvailability(releaseResult);
  const readsSwitch = releaseAnswer?.kind === "on" && identity.ok && typeof room.owner_org === "string" && identity.data.admin_orgs.includes(room.owner_org);
  const switchRead = readsSwitch ? await settled(gatewayQuery<ReleaseSwitch>(`/api/v1/orgs/${encodeURIComponent(room.owner_org as string)}/release-delegation`)) : null;
  const prerequisites: Prerequisites = {
    isPublic: visibility?.ok ? visibility.data.visibility === "public" : null,
    repositoryReady: repository.kind === "on" ? repository.data.repository?.status === "ready" : null,
    delegated: switchGranted(switchRead),
  };
  const release =
    releaseAnswer === null
      ? null
      : releaseView(releaseAnswer, prerequisites);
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

  // Settings' Actions menu (issue 789) offers each grant exactly where its form was offered inline: repository access under
  // its row, and a deployment grant under Release. Neither read is spent again, and the API decides each grant.
  const ownerId = typeof room.owner_left_at === "number" ? null : room.owner;
  const repositoryPolicyVersion = canManage ? room.policy_version : null;
  const grantsRepository = showsGrants && grants.kind === "on" && repositoryPolicyVersion !== null && mayGrantRepository({ runsRepository, linked, archived, policyVersion: repositoryPolicyVersion });
  const releaseShown = release !== null && !nothingConnected && release.state !== "unavailable" && release.state !== "failed";
  const grantsDeployment = releaseShown && deploy.kind === "on" && deploy.mayGive && room.policy_version !== null;
  const actions =
    grantsRepository || grantsDeployment ? (
      <SettingsActions
        repository={grantsRepository ? { roomId: id, viewerId: viewerId ?? "", members, ownerId, names, policyVersion: repositoryPolicyVersion as number } : null}
        deploy={grantsDeployment ? { roomId: id, viewerId, members, ownerId, roomOrg: room.owner_org ?? null, names, policyVersion: room.policy_version as number } : null}
      />
    ) : null;

  const body = (
    <>
      <Panel label="Code" className="px-6 py-2">
        <SettingsList>
          <SettingsRow label="Repository" description="The workroom's GitHub repository, which Podster creates and keeps.">
            {repository.kind === "on" ? <RepositorySection roomId={id} state={repository.data} runsRepository={runsRepository} archived={archived} relink={relink} /> : null}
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
          <SettingsRow label="Approve" description={room.merge_when_approved === true && repository.kind === "on" && linked ? "A task's named reviewer approves its work or sends it back. Approving never releases it, and merges it only as Merge when approved says." : "A task's named reviewer approves its work or sends it back. Approving never merges or releases it."}>
            {canManage ? (
              <ReviewPolicy roomId={id} requirePerson={room.require_person_review === true} policyVersion={room.policy_version as number} archived={archived} isPublic={visibility?.ok ? visibility.data.visibility === "public" : null} />
            ) : (
              <div className="space-y-1 pt-1">
                <p>{room.require_person_review === true ? "A person must review here. Agents can't be named reviewer." : "The owner, a member, or an agent whose access lets it review can be named reviewer."}</p>
                <p className="text-sm text-muted-foreground">Only this workroom&apos;s owner and admins can change who may review.</p>
              </div>
            )}
          </SettingsRow>
          {repository.kind === "on" && linked ? (
            // The owner's decision of 2026-12-03: the owner's alone, as a toggle row like the demo's on this page. Everyone else
            // reads whether it's on. Rust decides the switch and every merge an approval asks for again.
            <SettingsRow label="Merge when approved" description={mergeWhenApprovedText(room.merge_when_approved === true, isUpstream(repository.data))}>
              <PlanningSwitch
                setting="mergeWhenApproved"
                roomId={id}
                on={room.merge_when_approved === true}
                policyVersion={room.policy_version}
                manages={isOwner && typeof room.owner_left_at !== "number" && room.policy_version !== null}
                archived={archived}
              />
            </SettingsRow>
          ) : null}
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
            {room.ship_enabled === false || room.ship_locked === true ? (
              // Issue 891: one Ship switch, in General. While it's off nothing here can change, and the configuration keeps.
              <div className="flex flex-col gap-1 pt-1">
                <p>Ship is off</p>
                <p className="text-[12.5px] text-muted-foreground">
                  {room.ship_locked === true ? "Off and locked in workrooms on your own repository." : "Nothing new is released. The live release keeps serving."}{" "}
                  {room.ship_locked === true ? null : (
                    <Link href={settingsHref(id, "general")} prefetch={false} className="text-foreground underline">
                      Change in General
                    </Link>
                  )}
                </p>
              </div>
            ) : release === null ? (
              <p className="pt-1 text-muted-foreground">Only this workroom&apos;s owner and admins can see and change release. What&apos;s waiting to go live is on Ship.</p>
            ) : nothingConnected ? (
              <p className="pt-1 text-muted-foreground">Not connected. Podster doesn&apos;t connect repositories or deployments on this deployment yet, so nothing in this workroom grants them.</p>
            ) : (
              <ReleaseSection
                key={id}
                roomId={id}
                view={release}
                prerequisites={prerequisites}
                mayConfigure={mayConfigure}
                archived={archived}
                setByName={release.state === "unavailable" || release.state === "failed" ? null : nameOf(release.config.set_by)}
                grants={release.state === "unavailable" || release.state === "failed" ? null : { read: deploy, policyVersion: room.policy_version, viewerId, members, ownerId: typeof room.owner_left_at === "number" ? null : room.owner, roomOrg: room.owner_org ?? null, names }}
              />
            )}
          </SettingsRow>
        </SettingsList>
      </Panel>
    </>
  );
  return { body, actions };
}
