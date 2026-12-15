import Link from "next/link";
import { plainName } from "@/components/agent-content/text";
import { Notice } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, type Workroom } from "@/lib/workroom";
import { loadPeopleNames } from "../tasks/load-tasks";
import { membersOf } from "../team/model";
import { Group, ONLY_MANAGERS, ONLY_MEMBERS, settled } from "./group";
import { releaseAvailability, type ReleaseConfig } from "./release-model";
import { CompactRow } from "./compact-row";
import { FeatureToasts } from "./feature-toasts";
import { availability, type RoomRepository } from "./repository-model";
import { DisabledSwitch, PlanningSwitch } from "./planning-switch";
import { agentIdeasText, decisionsText, deliverablesText, designText, IDEAS_LIMIT_TEXT, ideasText, planningText, shipText, testingText } from "./planning-text";
import type { DesignSettings } from "../design/model";
import type { DeliverableSettings } from "../tasks/deliverable-model";
import type { TestingSettings } from "../testing/model";
import { IdeasLimit } from "./ideas-limit";
import { ideaRewardsRow } from "./idea-rewards-row";
import type { IdeaSettings } from "../ideas/model";
import { ShipSwitch } from "./ship-switch";
import { RoomControls } from "./room-controls";
import { settingsHref } from "./settings-model";
import { OwnershipRow } from "./transfer-ownership";
import { VisibilityControls } from "./visibility-controls";
import type { RoomVisibility, RoomVisibilityValue } from "./visibility-model";
import { WhenDone } from "./when-done";

const quiet = (text: string) => <span className="text-muted-foreground">{text}</span>;

/** Who may change who can see the room, in a button's words: the owner both ways, an admin only to private (decision 148). */
const visibilityAction = (isOwner: boolean, isPublic: boolean) => (isOwner || isPublic ? "Change" : "Details");

/**
 * Settings · General (after `apps/demo`'s `generalTab()`, 2026-11-29; compact rows since issue 739): the workroom at a glance,
 * its name and owner, Features' Cycles, Ideas, Decisions, Testing and Ship switches (issues 958 and 976), and "When it's done". Every value comes from a read another screen already
 * makes, and is shown only where that read answers this viewer: who can see it from the visibility read (a member gets the
 * value alone, decision 275; a guest is refused), the repository from its read (refused to anyone who doesn't see the whole
 * room), and where it goes live and who approves a release from release's configuration, which answers only the owner and
 * admins. Who can see it is changed here, behind its row's button, with the preview-then-confirm flow Brief had: Brief shows
 * only the value and links here, and Rules no longer repeats it. Renaming and transferring ownership were in Rules, and
 * archiving and deleting were in Team; each keeps exactly its gate, and Rust decides every command again.
 */
export async function generalSection(id: string, room: Workroom): Promise<React.ReactNode> {
  const archived = isArchived(room);
  // `policy_version` comes only to the owner and admins.
  const manages = canManageWorkroom(room) && room.policy_version !== null;
  const [identity, visibility, repositoryResult, releaseResult, ideasResult, testingResult, deliverablesResult, designResult] = await Promise.all([
    getIdentity(),
    settled(gatewayQuery<RoomVisibility | RoomVisibilityValue>(`/api/v1/workspaces/${id}/visibility`)),
    settled(gatewayQuery<RoomRepository>(`/api/v1/workspaces/${id}/repository`)),
    manages ? settled(gatewayQuery<ReleaseConfig>(`/api/v1/workspaces/${id}/release-config`)) : null,
    // Ideas (issue 919): its switch and limit, for any person in the room; the owner's read carries the policy version.
    settled(gatewayQuery<IdeaSettings>(`/api/v1/workspaces/${id}/ideas/settings`)),
    // Testing (issue 976): its switch, for any person in the room; the owner's and admins' read carries the policy version.
    settled(gatewayQuery<TestingSettings>(`/api/v1/workspaces/${id}/testing/settings`)),
    // Deliverables (issue 977): the "Require a deliverable on new tasks" switch, read only for the owner and admins, who
    // may change it; members don't see the row, as in the demo.
    manages ? settled(gatewayQuery<DeliverableSettings>(`/api/v1/workspaces/${id}/deliverables/settings`)) : null,
    // Design (issue 979): its switch, for any person in the room. A deployment without Design answers 404, and the row stays out.
    settled(gatewayQuery<DesignSettings>(`/api/v1/workspaces/${id}/design/settings`)),
  ]);
  const design = designResult.ok ? designResult.data : null;
  const designOutage = !designResult.ok && (designResult.status === 0 || designResult.status === 429 || designResult.status >= 500);
  const deliverables = deliverablesResult?.ok ? deliverablesResult.data : null;
  const deliverablesOutage = deliverablesResult !== null && !deliverablesResult.ok && (deliverablesResult.status === 0 || deliverablesResult.status === 429 || deliverablesResult.status >= 500);
  const testing = testingResult.ok ? testingResult.data : null;
  const testingOutage = !testingResult.ok && (testingResult.status === 0 || testingResult.status === 429 || testingResult.status >= 500);
  const ideas = ideasResult.ok ? ideasResult.data : null;
  // A refusal says this deployment or this person has no Ideas to show: the rows stay out. An outage says so in the row.
  const ideasOutage = !ideasResult.ok && (ideasResult.status === 0 || ideasResult.status === 429 || ideasResult.status >= 500);
  const isOwner = identity.ok && identity.data.id === room.owner;
  // The room's Ship switch (issue 891): on unless turned off, and off and locked on an existing repository.
  const shipLocked = room.ship_locked === true;
  const shipOn = room.ship_enabled !== false && !shipLocked;

  // Who could take over, offered only to the owner, as Rules offered it. Names are only worth a read for someone choosing one.
  const heirs = manages ? membersOf(room).filter((member) => member.role === "admin" && member.kind === "person" && member.org_id === room.owner_org) : [];
  const organizations = isOwner && heirs.length > 0 ? await getOrganizations() : null;
  const names = organizations?.ok ? await loadPeopleNames(gatewayQuery, organizations.data.organizations) : {};
  const candidates = heirs.map((member) => ({ id: member.principal_id, name: names[member.principal_id] ?? null }));

  const isPublic = visibility.ok ? visibility.data.visibility === "public" : false;
  // Idea rewards (issue 919 phase 2): under the Ideas rows while Ideas is on, and only while the API says rewards are on.
  const rewards = ideas?.enabled ? await ideaRewardsRow(id, isOwner, isPublic) : null;
  const rewardsRow = rewards?.row ?? null;
  // What that read shows holding the room, for a `payments_open` refusal's words (Ruling 111). No read of its own.
  const ideaHold = rewards?.hold ?? null;
  const suspended = visibility.ok && "suspension" in visibility.data ? visibility.data.suspension : null;
  // The whole visibility read comes only to the owner and admins. A member's carries the value alone, and offers no change.
  const full = manages && visibility.ok && "preview" in visibility.data ? visibility.data : null;
  const seen = visibility.ok ? <span>{suspended ? "Public, suspended by Podster" : isPublic ? "Public" : "Private"}</span> : visibility.code === "not_allowed" ? quiet(ONLY_MEMBERS) : <ReadFailure />;
  const changeSeen = full ? { label: visibilityAction(isOwner, isPublic), content: <VisibilityControls roomId={id} state={full} isOwner={isOwner} archived={archived} ideaHold={ideaHold} /> } : undefined;

  const repository = availability(repositoryResult);
  const repositoryRefused = !repositoryResult.ok && repositoryResult.status === 403 && repositoryResult.code === "not_allowed";
  const code =
    repository.kind === "on" ? (
      repository.data.repository ? (
        <span className="font-mono break-all">{repository.data.repository.full_name}</span>
      ) : (
        quiet("No repository yet. The owner or an admin sets one up in Code and releases.")
      )
    ) : repositoryRefused ? (
      quiet("Only those who see the whole workroom can see its repository.")
    ) : repository.kind === "off" ? (
      quiet("Not connected. Podster doesn't connect repositories on this deployment yet.")
    ) : (
      <ReadFailure />
    );

  // Release's configuration answers only the owner and admins, so anyone else is told so, and nothing about it is guessed.
  const release = releaseResult === null ? null : releaseAvailability(releaseResult);
  const host = release?.kind === "on" ? (release.data.custom_host ?? release.data.default_host) : null;
  const goesLive =
    release === null ? (
      quiet(ONLY_MANAGERS)
    ) : release.kind === "off" ? (
      quiet("Release isn't available on this Podster deployment, so this workroom doesn't go live.")
    ) : release.kind === "failed" ? (
      <ReadFailure />
    ) : !release.data.enabled ? (
      quiet("Nowhere yet. Release is off for this workroom.")
    ) : host ? (
      <span className="font-mono break-all">{host}</span>
    ) : (
      quiet("Release is on, and Podster hasn't named the app's address yet.")
    );
  const approves = release === null ? quiet(ONLY_MANAGERS) : release.kind === "on" ? <span>The owner or an admin, as a person. Never an agent.</span> : release.kind === "failed" ? <ReadFailure /> : quiet("No releases on this Podster deployment.");

  return (
    <>
      {/* Without knowing who the viewer is, the owner's controls can't be offered, so say why they're missing. */}
      {identity.ok ? null : <ReadFailure />}

      <Group id="general-workroom" label="Workroom">
        <CompactRow label="Name" action={manages ? { label: "Rename", content: <RoomControls roomId={id} name={room.name} policyVersion={room.policy_version as number} archived={archived} /> } : undefined}>
          <span className="break-words">{plainName(room.name)}</span>
        </CompactRow>
        <CompactRow id="general-visibility" label="Who can see it" action={changeSeen}>
          {seen}
        </CompactRow>
        <CompactRow label="Code">{code}</CompactRow>
        <CompactRow label="Goes live at">{shipLocked ? quiet("Not released by Podster") : goesLive}</CompactRow>
        <CompactRow label={shipOn ? "Approve and release" : "Approve"}>{approves}</CompactRow>
        <CompactRow label="Checks, approvers, releases">
          <Link href={settingsHref(id, "code")} prefetch={false} className="text-foreground underline">
            Code and releases
          </Link>
        </CompactRow>
        <CompactRow label="Environment variables and domains">
          {shipOn ? (
            <Link href={`/w/${encodeURIComponent(id)}/ship?section=settings`} prefetch={false} className="text-foreground underline">
              Ship settings
            </Link>
          ) : (
            quiet("Ship is off")
          )}
        </CompactRow>
        {manages ? (
          <OwnershipRow
            id="general-ownership"
            description={isOwner ? "The owner alone makes the workroom public and appoints admins." : "The owner alone makes the workroom public and appoints admins. Only this workroom's owner can transfer it."}
            roomId={id}
            name={room.name}
            policyVersion={room.policy_version as number}
            archived={archived}
            isOwner={isOwner}
            candidates={candidates}
            note={
              typeof room.owner_left_at === "number" ? (
                <Notice tone="warning">
                  The owner left this workroom's organization on {new Date(room.owner_left_at).toISOString().slice(0, 10)}. An admin of that organization can name a new owner from its settings, whether or not they're in this workroom.
                </Notice>
              ) : null
            }
          >
            <span className="break-all">{isOwner ? "You own this workroom." : room.owner}</span>
          </OwnershipRow>
        ) : null}
      </Group>

      {/* Features (issue 958, the demo's `featuresSection()`): the room's feature switches in one place, Cycles, Ideas, Decisions
          and Ship in that order. Each keeps its own rule for who may change it, and Rust decides each change again. A change says
          so in one toast once it saves, and a failure says so in a toast while the switch keeps the saved state. */}
      <FeatureToasts>
        <Group id="general-features" label="Features">
          {/* Cycles (CYCLES.md): off until the owner or a human admin turns them on, and read by everyone else in the room. */}
          <CompactRow label="Cycles" description={planningText(room.cycles_enabled === true)}>
            <PlanningSwitch roomId={id} on={room.cycles_enabled === true} policyVersion={room.policy_version} manages={manages} archived={archived} />
          </CompactRow>
          {/* Ideas (issue 919, IDEAS.md section 2; the demo's `ideasSettingRows()`): off by default, and the owner's alone, as the
              server's `can.switch` says. Its monthly limit shows while it's on. */}
          {ideas || ideasOutage ? (
            <CompactRow label="Ideas" description={ideasText(ideas?.enabled === true)}>
              {ideas ? <PlanningSwitch setting="ideas" roomId={id} on={ideas.enabled} policyVersion={ideas.policy_version ?? null} manages={ideas.can.switch && ideas.policy_version !== undefined} archived={archived} /> : <ReadFailure />}
            </CompactRow>
          ) : null}
          {/* Allow agent ideas (issue 952, the demo's row): off by default, the owner's alone, and shown while Ideas is on. */}
          {ideas?.enabled ? (
            <CompactRow label="Allow agent ideas" description={agentIdeasText(ideas.agents_enabled === true, ideas.agent_monthly_limit ?? 3)}>
              <PlanningSwitch setting="agentIdeas" roomId={id} on={ideas.agents_enabled === true} policyVersion={ideas.policy_version ?? null} manages={ideas.can.switch && ideas.policy_version !== undefined} archived={archived} />
            </CompactRow>
          ) : null}
          {ideas?.enabled ? (
            <CompactRow label="Ideas per person each month" description={IDEAS_LIMIT_TEXT}>
              <IdeasLimit roomId={id} limit={ideas.monthly_limit} policyVersion={ideas.policy_version ?? null} mayChange={ideas.can.switch} archived={archived} />
            </CompactRow>
          ) : null}
          {rewardsRow}
          {/* Decisions (issue 837, ruling 16): on unless the owner or a human admin turned it off. Off keeps every record. */}
          <CompactRow label="Decisions" description={decisionsText(room.decisions_enabled !== false)}>
            <PlanningSwitch setting="decisions" roomId={id} on={room.decisions_enabled !== false} policyVersion={room.policy_version} manages={manages} archived={archived} />
          </CompactRow>
          {/* Testing (issue 976, the demo's `testingSettingRow()`): off by default, the owner's or a human admin's, as the server's
              `can.change` says. Off refuses new reports and keeps every one. */}
          {testing || testingOutage ? (
            <CompactRow label="Testing" description={testingText(testing?.enabled === true)}>
              {testing ? <PlanningSwitch setting="testing" roomId={id} on={testing.enabled} policyVersion={testing.policy_version ?? null} manages={testing.can.change && testing.policy_version !== undefined} archived={archived} /> : <ReadFailure />}
            </CompactRow>
          ) : null}
          {/* Require a deliverable on new tasks (issue 977, the demo's `dlvSettingRow()`): the owner's and human admins' only, as
              the server's `can.change` says; members don't see it, as in the demo. It never touches an existing task. */}
          {(deliverables && (deliverables.can.change || manages)) || (deliverablesOutage && manages) ? (
            <CompactRow label="Require a deliverable on new tasks" description={deliverablesText(deliverables?.enabled === true)}>
              {deliverables ? <PlanningSwitch setting="deliverables" roomId={id} on={deliverables.enabled} policyVersion={deliverables.policy_version ?? null} manages={deliverables.can.change && deliverables.policy_version !== undefined} archived={archived} /> : <ReadFailure />}
            </CompactRow>
          ) : null}
          {/* Ship (issue 891, the demo's `shipRow()`): on by default, turned by the owner or a human admin, and off and locked in a
              room on an existing repository. Rust refuses every Ship write while it's off. */}
          <CompactRow label="Ship" description={shipText(shipOn, shipLocked)}>
            <ShipSwitch roomId={id} on={shipOn} locked={shipLocked} policyVersion={room.policy_version} manages={manages} archived={archived} />
          </CompactRow>
          {/* Design (issue 979, the demo's `designRow()`): off by default, the owner's or a human admin's as the server's `can.switch`
              says, and off and locked in a room on an existing repository, as Ship is. Ship never gates it. */}
          {design || designOutage ? (
            <CompactRow label="Design" description={designText(design?.enabled === true, design?.locked === true, design?.changed_by != null)}>
              {design?.locked ? (
                <DisabledSwitch label="Design" on={false} why="Locked: off in workrooms on your own repository" />
              ) : design && !(design.can.switch && manages && !archived) ? (
                <DisabledSwitch label="Design" on={design.enabled} why={archived && design.can.switch ? "Bring this workroom back to change this." : "The owner and human admins can change this."} />
              ) : design ? (
                <PlanningSwitch setting="design" roomId={id} on={design.enabled} policyVersion={room.policy_version} manages={design.can.switch && manages} archived={archived} />
              ) : (
                <ReadFailure />
              )}
            </CompactRow>
          ) : null}
        </Group>
      </FeatureToasts>

      {/* Archive and unarchive go to the owner and admins, whom the server sends a policy version; delete is the owner's alone. */}
      {manages ? <WhenDone base={`/api/v1/workspaces/${encodeURIComponent(id)}`} room={plainName(room.name)} name={room.name} archived={archived} policyVersion={room.policy_version as number} isOwner={isOwner} ideaHold={ideaHold} /> : null}
    </>
  );
}
