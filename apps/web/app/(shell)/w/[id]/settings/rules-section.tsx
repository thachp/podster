import Link from "next/link";
import { ReadFailure } from "@/components/shell/read-failure";
import { Notice, SettingsRow } from "@/components/design-system/layout";
import { gatewayQuery, getIdentity } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, type Workroom } from "@/lib/workroom";
import { PRESET_LABELS, PRESET_SUMMARIES, presetOptions } from "../team/model";
import { Group, ONLY_MANAGERS, ONLY_MEMBERS, settled } from "./group";
import { ReviewPolicy } from "./review-policy";
import { BlockedOrgs, WhoCanJoin } from "./join-rules";
import { joinState, reviewRuleText, type PublicClaims } from "./rules-model";
import { settingsHref } from "./settings-model";
import type { RoomVisibility, RoomVisibilityValue } from "./visibility-model";

/**
 * Settings · Rules (DEMO-TO-WEB slice 11): the room's enforceable rules as rows, each bound to its existing operation. Only
 * rules with a backing rule show (decision 267): no per-room agent switches, websites, run limits or approval holds. Everyone
 * in the room sees the rows; controls show only where the server's answers say the viewer may change them, and Rust decides
 * every request. Renaming and ownership moved to General on 2026-11-29, with the demo's one Settings item.
 */
export async function rulesSection(id: string, room: Workroom): Promise<React.ReactNode> {
  const archived = isArchived(room);
  // `policy_version` comes only to the owner and admins. Anyone else sees the rules read-only, from the room read alone.
  const manages = canManageWorkroom(room) && room.policy_version !== null;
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

  // As the demo's Rules has it: checks, approvers and releases are Settings' Code and releases.
  const codeLink = (
    <SettingsRow label="Reviewing and approving" description="Checks, code reviewer, who can approve, releases">
      <Link href={settingsHref(id, "code")} prefetch={false} className="inline-block pt-1 text-foreground underline">
        Code and releases
      </Link>
    </SettingsRow>
  );

  if (!manages) {
    // A member reads only whether the room is public or private; a guest is refused, and Rust decides which this viewer is.
    const seen = await settled(gatewayQuery<RoomVisibilityValue>(`/api/v1/workspaces/${id}/visibility`));
    return (
      <>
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
      </>
    );
  }

  const policyVersion = room.policy_version as number;
  const [identity, visibility] = await Promise.all([getIdentity(), gatewayQuery<RoomVisibility>(`/api/v1/workspaces/${id}/visibility`)]);
  // Public claims are read only where they can matter: a public room, or one that could become public.
  const isPublic = visibility.ok ? visibility.data.visibility === "public" : null;
  const readsClaims = visibility.ok && (isPublic === true || visibility.data.public_rooms_enabled);
  const claimsRead = readsClaims ? await settled(gatewayQuery<PublicClaims>(`/api/v1/workspaces/${id}/public-claims`)) : null;
  const join = joinState(visibility, claimsRead);
  const isOwner = identity.ok && identity.data.id === room.owner;
  const claims = join.kind === "hidden" || join.kind === "failed" ? null : join.claims;
  const suspended = visibility.ok ? visibility.data.suspension : null;

  return (
    <>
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
        <SettingsRow label="Who can see it" description="A public workroom shows its goal, brief and open roles to everyone. Discussion and files stay members only.">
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
    </>
  );
}
