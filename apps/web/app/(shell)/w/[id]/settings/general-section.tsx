import Link from "next/link";
import { plainName } from "@/components/agent-content/text";
import { Notice, SettingsRow } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, type Workroom } from "@/lib/workroom";
import { loadPeopleNames } from "../tasks/load-tasks";
import { membersOf } from "../team/model";
import { Group, ONLY_MANAGERS, ONLY_MEMBERS, settled } from "./group";
import { releaseAvailability, type ReleaseConfig } from "./release-model";
import { availability, type RoomRepository } from "./repository-model";
import { PlanningSwitch } from "./planning-switch";
import { planningText } from "./planning-text";
import { RoomControls } from "./room-controls";
import { settingsHref } from "./settings-model";
import { TransferOwnership } from "./transfer-ownership";
import type { RoomVisibility, RoomVisibilityValue } from "./visibility-model";
import { WhenDone } from "./when-done";

const quiet = (text: string) => <p className="pt-1 text-muted-foreground">{text}</p>;

/**
 * Settings · General (after `apps/demo`'s `generalTab()`, 2026-11-29): the workroom at a glance, its name and owner, Planning's Cycles switch, and
 * "When it's done". Every value comes from a read another screen already makes, and is shown only where that read answers
 * this viewer: who can see it from the visibility read (a member gets the value alone, decision 275; a guest is refused),
 * the repository from its read (refused to anyone who doesn't see the whole room), and where it goes live and who approves a
 * release from release's configuration, which answers only the owner and admins. Renaming and transferring ownership were
 * in Rules, and archiving and deleting were in Team; each keeps exactly its gate, and Rust decides every command again.
 */
export async function generalSection(id: string, room: Workroom): Promise<React.ReactNode> {
  const archived = isArchived(room);
  // `policy_version` comes only to the owner and admins.
  const manages = canManageWorkroom(room) && room.policy_version !== null;
  const [identity, visibility, repositoryResult, releaseResult] = await Promise.all([
    getIdentity(),
    settled(gatewayQuery<RoomVisibility | RoomVisibilityValue>(`/api/v1/workspaces/${id}/visibility`)),
    settled(gatewayQuery<RoomRepository>(`/api/v1/workspaces/${id}/repository`)),
    manages ? settled(gatewayQuery<ReleaseConfig>(`/api/v1/workspaces/${id}/release-config`)) : null,
  ]);
  const isOwner = identity.ok && identity.data.id === room.owner;

  // Who could take over, offered only to the owner, as Rules offered it. Names are only worth a read for someone choosing one.
  const heirs = manages ? membersOf(room).filter((member) => member.role === "admin" && member.kind === "person" && member.org_id === room.owner_org) : [];
  const organizations = isOwner && heirs.length > 0 ? await getOrganizations() : null;
  const names = organizations?.ok ? await loadPeopleNames(gatewayQuery, organizations.data.organizations) : {};
  const candidates = heirs.map((member) => ({ id: member.principal_id, name: names[member.principal_id] ?? null }));

  const isPublic = visibility.ok ? visibility.data.visibility === "public" : null;
  const suspended = visibility.ok && "suspension" in visibility.data ? visibility.data.suspension : null;
  const seen = visibility.ok ? (
    <div className="space-y-2">
      <p className="pt-1">{suspended ? "Public, suspended by Podster" : isPublic ? "Public" : "Private"}</p>
      {manages ? (
        <p className="text-sm text-muted-foreground">
          <Link href={`/w/${id}/overview#brief-visibility`} prefetch={false} className="text-foreground underline">
            {isOwner || isPublic ? "Change who can see it on Brief" : "Who can see it is on Brief"}
          </Link>
        </p>
      ) : null}
    </div>
  ) : visibility.code === "not_allowed" ? (
    quiet(ONLY_MEMBERS)
  ) : (
    <ReadFailure />
  );

  const repository = availability(repositoryResult);
  const repositoryRefused = !repositoryResult.ok && repositoryResult.status === 403 && repositoryResult.code === "not_allowed";
  const code =
    repository.kind === "on" ? (
      repository.data.repository ? (
        <p className="pt-1 font-mono break-all">{repository.data.repository.full_name}</p>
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
      <p className="pt-1 font-mono break-all">{host}</p>
    ) : (
      quiet("Release is on, and Podster hasn't named the app's address yet.")
    );
  const approves = release === null ? quiet(ONLY_MANAGERS) : release.kind === "on" ? <p className="pt-1">The owner or an admin approves each release, as a person. An agent never does.</p> : release.kind === "failed" ? <ReadFailure /> : quiet("No releases on this Podster deployment.");

  return (
    <>
      {/* Without knowing who the viewer is, the owner's controls can't be offered, so say why they're missing. */}
      {identity.ok ? null : <ReadFailure />}

      <Group id="general-workroom" label="Workroom">
        <SettingsRow label="Name">{manages ? <RoomControls roomId={id} name={room.name} policyVersion={room.policy_version as number} archived={archived} /> : <p className="pt-1 break-words">{plainName(room.name)}</p>}</SettingsRow>
        <SettingsRow label="Who can see it">{seen}</SettingsRow>
        <SettingsRow label="Code">{code}</SettingsRow>
        <SettingsRow label="Goes live at">{goesLive}</SettingsRow>
        <SettingsRow label="Approve and release">{approves}</SettingsRow>
        <SettingsRow label="Checks, approvers, releases">
          <Link href={settingsHref(id, "code")} prefetch={false} className="inline-block pt-1 text-foreground underline">
            Code and releases
          </Link>
        </SettingsRow>
        <SettingsRow label="Environment variables and domains">
          <Link href={`/w/${encodeURIComponent(id)}/ship?section=settings`} prefetch={false} className="inline-block pt-1 text-foreground underline">
            Ship settings
          </Link>
        </SettingsRow>
        {manages ? (
          <SettingsRow label="Ownership" description="The owner alone makes the workroom public and appoints admins.">
            <div className="space-y-3">
              <p className="pt-1 break-all">{isOwner ? "You own this workroom." : `Owner: ${room.owner}`}</p>
              {typeof room.owner_left_at === "number" ? (
                <Notice tone="warning">
                  The owner left this workroom's organization on {new Date(room.owner_left_at).toISOString().slice(0, 10)}. An admin of that organization can name a new owner from its settings, whether or not they're in this workroom.
                </Notice>
              ) : null}
              <TransferOwnership roomId={id} name={room.name} policyVersion={room.policy_version as number} archived={archived} isOwner={isOwner} candidates={candidates} />
            </div>
          </SettingsRow>
        ) : null}
      </Group>

      {/* Cycles (CYCLES.md): off until the owner or a human admin turns them on, and read by everyone else in the room. */}
      <Group id="general-planning" label="Planning">
        <SettingsRow label="Cycles" description={planningText(room.cycles_enabled === true)}>
          <PlanningSwitch roomId={id} on={room.cycles_enabled === true} policyVersion={room.policy_version} manages={manages} archived={archived} />
        </SettingsRow>
      </Group>

      {/* Archive and unarchive go to the owner and admins, whom the server sends a policy version; delete is the owner's alone. */}
      {manages ? <WhenDone base={`/api/v1/workspaces/${encodeURIComponent(id)}`} room={plainName(room.name)} name={room.name} archived={archived} policyVersion={room.policy_version as number} isOwner={isOwner} /> : null}
    </>
  );
}
