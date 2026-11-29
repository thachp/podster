import Link from "next/link";
import { ReadFailure } from "@/components/shell/read-failure";
import { Notice, PageHeader, SettingsList, SettingsRow } from "@/components/design-system/layout";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import { loadPeopleNames } from "../tasks/load-tasks";
import { membersOf, PRESET_LABELS, PRESET_SUMMARIES, presetOptions } from "../team/model";
import { ReviewPolicy } from "./review-policy";
import { RoomControls } from "./room-controls";
import { TransferOwnership } from "./transfer-ownership";
import { BlockedOrgs, WhoCanJoin } from "./join-rules";
import { joinState, reviewRuleText, type PublicClaims } from "./rules-model";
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
export default async function Rules({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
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

  // As the demo's Rules has it: checks, approvers and releases live on Team's Code and releases.
  const codeLink = (
    <SettingsRow label="Checks, approvers and releases" description="Who may merge and push, and how approved work goes live.">
      <Link href={`/w/${id}/team/code`} prefetch={false} className="inline-block pt-1 text-foreground underline">
        Code and releases
      </Link>
    </SettingsRow>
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
          {codeLink}
        </Group>
      </section>
    );
  }

  const policyVersion = room.policy_version as number;
  // Since 2026-11-29 Rules holds only what the demo's Rules shows: the repository, release and deploy grants are on Team's
  // Code and releases, linked below, and Access history went (the owner: "panels that just aren't supposed to be there").
  const [identity, visibility] = await Promise.all([getIdentity(), gatewayQuery<RoomVisibility>(`/api/v1/workspaces/${id}/visibility`)]);
  // Public claims are read only where they can matter: a public room, or one that could become public.
  const isPublic = visibility.ok ? visibility.data.visibility === "public" : null;
  const readsClaims = visibility.ok && (isPublic === true || visibility.data.public_rooms_enabled);
  const claimsRead = readsClaims ? await settled(gatewayQuery<PublicClaims>(`/api/v1/workspaces/${id}/public-claims`)) : null;
  const join = joinState(visibility, claimsRead);
  const isOwner = identity.ok && identity.data.id === room.owner;
  // Only what to offer. Rust checks all of this again when asked.
  const heirs = membersOf(room).filter((member) => member.role === "admin" && member.kind === "person" && member.org_id === room.owner_org);
  // Names are only worth a read for someone choosing one. A failure leaves IDs.
  const organizations = isOwner && heirs.length > 0 ? await getOrganizations() : null;
  const names = organizations?.ok ? await loadPeopleNames(gatewayQuery, organizations.data.organizations) : {};
  const candidates = heirs.map((member) => ({ id: member.principal_id, name: names[member.principal_id] ?? null }));
  const claims = join.kind === "hidden" || join.kind === "failed" ? null : join.claims;
  const suspended = visibility.ok ? visibility.data.suspension : null;

  return (
    <section className="max-w-4xl space-y-7">
      {header}
      {/* Without knowing who the viewer is, the owner's controls can't be offered, so say why they're missing. */}
      {identity.ok ? null : <ReadFailure />}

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
        {codeLink}
      </Group>

      <Group id="rules-workroom" label="Workroom">
        <SettingsRow label="Name and status" description={archived ? "Archived. Everyone can still read it." : "Active."}>
          <RoomControls roomId={id} name={room.name} policyVersion={policyVersion} archived={archived} />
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
    </section>
  );
}
