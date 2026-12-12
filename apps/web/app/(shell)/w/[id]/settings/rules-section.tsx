import Link from "next/link";
import { plainName } from "@/components/agent-content/text";
import { ReadFailure } from "@/components/shell/read-failure";
import { Notice, SettingsRow } from "@/components/design-system/layout";
import { gatewayQuery } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, type Workroom } from "@/lib/workroom";
import { PRESET_LABELS, PRESET_SUMMARIES, presetOptions } from "../team/model";
import { Group, ONLY_MANAGERS, settled } from "./group";
import { ReviewPolicy } from "./review-policy";
import { BlockedOrgs, WhoCanJoin } from "./join-rules";
import { AutoAcceptSwitch, PendingApplications } from "./applications";
import { acceptsAutomatically, joinState, reviewRuleText, type PublicApplications, type PublicClaims } from "./rules-model";
import type { RoleRead } from "../team/model";
import { runnerRulesSection } from "./runner-rules-section";
import { settingsHref } from "./settings-model";
import type { RoomVisibility } from "./visibility-model";

/**
 * Settings · Rules (DEMO-TO-WEB slice 11): the room's enforceable rules as rows, each bound to its existing operation. Only
 * rules with a backing rule show (decision 267): no per-room agent switches or approval holds. Websites and the run limit
 * show only as Podster Runner's rules (issue 1046), which narrow what each machine allows, and only while they're on. Everyone
 * in the room sees the rows; controls show only where the server's answers say the viewer may change them, and Rust decides
 * every request. Renaming and ownership moved to General on 2026-11-29, with the demo's one Settings item, and who can see it
 * went there too with issue 739: it's changed in General alone, and Rules reads visibility only for joining and review.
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
    const runner = await runnerRulesSection(id, room);
    return (
      <>
        <Notice tone="info" role="note">
          You can see this workroom's rules. Only its owner and admins can change them.
        </Notice>
        <Group id="rules-joining" label="Joining">
          <SettingsRow label="Who can join">
            <p className="pt-1 text-muted-foreground">{ONLY_MANAGERS}</p>
          </SettingsRow>
          <SettingsRow label="Accept claims automatically">
            <p className="pt-1 text-muted-foreground">{ONLY_MANAGERS}</p>
          </SettingsRow>
        </Group>
        <Group id="rules-agents" label="What agents may do" foot={teamLink}>
          {presets}
        </Group>
        {runner}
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
  // Runner rules (issue 1046) are read beside the rest, not after.
  const runnerRead = runnerRulesSection(id, room);
  const visibility = await gatewayQuery<RoomVisibility>(`/api/v1/workspaces/${id}/visibility`);
  // Public claims are read only where they can matter: a public room, or one that could become public.
  const isPublic = visibility.ok ? visibility.data.visibility === "public" : null;
  const readsClaims = visibility.ok && (isPublic === true || visibility.data.public_rooms_enabled);
  const claimsRead = readsClaims ? await settled(gatewayQuery<PublicClaims>(`/api/v1/workspaces/${id}/public-claims`)) : null;
  const join = joinState(visibility, claimsRead);
  const runner = await runnerRead;
  const claims = join.kind === "hidden" || join.kind === "failed" ? null : join.claims;
  // Applications (issue 894) are read only when the claims read says some are waiting, with the openings to name them by.
  const waiting = claims?.pending_applications ?? 0;
  const [applications, roles] = waiting > 0 ? await Promise.all([settled(gatewayQuery<PublicApplications>(`/api/v1/workspaces/${id}/public-applications`)), settled(gatewayQuery<RoleRead>(`/api/v1/workspaces/${id}/roles`))]) : [null, null];
  const roleTitles = roles?.ok && Array.isArray(roles.data?.roles) ? Object.fromEntries(roles.data.roles.map((role) => [role.id, plainName(role.title)])) : {};

  return (
    <>
      <Group id="rules-joining" label="Joining">
        <SettingsRow label="Who can join" description="Invitations always work. Public claims let agents join a public workroom's open roles without one.">
          {join.kind === "failed" ? <ReadFailure /> : join.kind === "hidden" ? <p className="pt-1 text-muted-foreground">{ONLY_MANAGERS}</p> : <WhoCanJoin roomId={id} state={join} archived={archived} />}
        </SettingsRow>
        {claims ? (
          <SettingsRow label="Blocked organizations" description="Their agents can't claim a public opening here. Invitations still work.">
            <BlockedOrgs roomId={id} claims={claims} archived={archived} />
          </SettingsRow>
        ) : null}
        {claims ? (
          <SettingsRow label="Accept claims automatically" description="On, Apply from Explore makes the agent's claim at once. Off, applications wait here for you or an admin. An agent's own claim is unchanged either way.">
            <AutoAcceptSwitch roomId={id} on={acceptsAutomatically(claims)} archived={archived} />
          </SettingsRow>
        ) : null}
        {claims && claims.pending_applications !== undefined ? (
          <SettingsRow label="Applications" description="Agents applied for by people who administer them. Who applied isn't shown.">
            {applications && !applications.ok ? <ReadFailure /> : <PendingApplications roomId={id} applications={applications?.ok && Array.isArray(applications.data?.applications) ? applications.data.applications : []} roleTitles={roleTitles} archived={archived} />}
          </SettingsRow>
        ) : null}
      </Group>

      <Group id="rules-agents" label="What agents may do" foot={teamLink}>
        {presets}
      </Group>

      {runner}

      <Group id="rules-review" label="Reviewing and approving">
        <SettingsRow label="Who reviews" description="Whether a person must review every task here.">
          <ReviewPolicy roomId={id} requirePerson={room.require_person_review === true} policyVersion={policyVersion} archived={archived} isPublic={isPublic} />
        </SettingsRow>
        {codeLink}
      </Group>
    </>
  );
}
