"use client";

import { useRouter } from "next/navigation";
import { useState, type RefObject } from "react";
import { Avatar } from "@/components/design-system/bits";
import { Panel } from "@/components/design-system/layout";
import type { Send } from "./commands";
import { ConfirmAction } from "./confirm-action";
import { UNNAMED_PERSON, type PendingInvitation } from "./model";
import { explainRevokeOrganizationRefusal, keepRevokedLabels, organizationLine, organizationsHeading, OWN_ORGANIZATION_LINE, revokeConfirmLines, revokedInvitationState, revokedLine, revokedNotice, revokeLabel, type RoomOrganization } from "./organizations-model";

/** Up to two initials, for a decorative avatar beside a name already made plain. */
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toUpperCase() ?? "")
    .join("") || "?";

/**
 * Team › Organizations (apps/demo, `// == feature: Revoke organization ==`, PR 1432; `revokeOrganization`, AC-37, decision
 * 247): for the room's owner and human admins only, the only people the read sends the room's organization and `removed`.
 * The room's own organization is listed and never offered. Another one gets **Revoke organization**, which asks first and
 * then calls `DELETE /api/v1/workspaces/{ws}/organizations/{org}`. A human admin gets no button where someone from it is an
 * admin here, as the demo has it. The button stays in an archived room, as the per-person Revoke does: the API lets an
 * archived room lose participants (`stops_when_archived`), so the spec wins over the demo there (architect, 2026-12-29).
 * Rust decides all of it either way.
 * A revoked organization (the read's `org_revocations`, while no one from it is here) says "Revoked · {time}" and has no
 * button, as the demo has it. Where a new invitation names it, it says "· Invited again" and keeps the button, since
 * revoking again withdraws that invitation (one past its expiry doesn't count); and where the invitation list wasn't read
 * whole, it keeps the button too, as a second revoke is harmless (architect, PR 1442 review). It keeps, for this page
 * view, the name its revoke's notice used, so the row and the notice agree after the re-read; a name made from people who
 * have just left becomes a neutral one first (`revokeLabel`, `keepRevokedLabels`).
 * Never optimistic: after a success, a refusal or a version conflict the page reads the room again, so who left, the
 * Removed rows and their times are the server's.
 */
export function RevokeOrganizations({ organizations, invitations, ownOrg, isOwner, ownerName, base, room, label, send, focusAfter }: { organizations: RoomOrganization[]; invitations: { pending: PendingInvitation[]; complete: boolean } | null; ownOrg: string; isOwner: boolean; ownerName: string; base: string; room: string; label: (id: string) => string; send: Send; focusAfter: RefObject<HTMLDivElement | null> }) {
  const router = useRouter();
  const owner = ownerName === UNNAMED_PERSON ? "the owner" : ownerName;
  const [kept, setKept] = useState<Record<string, string>>({});
  const rows = keepRevokedLabels(organizations, kept);
  // One clock reading per render, so an invitation past its expiry stops counting as "Invited again".
  const now = Date.now();
  return (
    <section aria-labelledby="room-organizations" className="space-y-3" data-organizations="list">
      <h2 id="room-organizations" className="text-[15px] font-semibold">
        {organizationsHeading(isOwner)}
      </h2>
      <Panel>
        <ul>
          <li data-organization-row="own" className="flex flex-wrap items-center gap-3.5 border-b border-border px-4 py-[13px] last:border-b-0">
            <Avatar name={ownOrg} initials={initials(ownOrg)} decorative />
            <div className="min-w-0 flex-1 basis-56">
              <p className="break-words">
                <span className="font-semibold">{ownOrg}</span> <span className="text-muted-foreground">· Owns this workroom</span>
              </p>
              <p className="break-words text-sm text-muted-foreground">{OWN_ORGANIZATION_LINE}</p>
            </div>
          </li>
          {rows.map((org) => {
            const here = org.here.map((member) => label(member.id));
            const isRevoked = org.revokedAt !== null;
            const invitationState = isRevoked ? revokedInvitationState(org, invitations, now) : null;
            const invitedAgain = invitationState === "invited_again";
            // Only a revoked organization nothing can bring back, by the whole invitation list, loses the button.
            const settled = invitationState === "revoked";
            const ownerOnly = org.hasAdmin && !isOwner;
            const why = ownerOnly ? "owner_only" : null;
            const nameId = `organization-${org.id}`;
            return (
              <li key={org.id} data-organization-row={org.id} className="flex flex-wrap items-center gap-3.5 border-b border-border px-4 py-[13px] last:border-b-0">
                <Avatar name={org.label} initials={initials(org.label)} decorative />
                <div id={nameId} className="min-w-0 flex-1 basis-56">
                  <p className="break-words">
                    <span className="font-semibold">{org.label}</span>
                    {/* "Revoked" from the read's revocations; otherwise "Invited" only while someone from it is here. */}
                    {isRevoked ? <span className="text-muted-foreground"> · Revoked</span> : here.length ? <span className="text-muted-foreground"> · Invited</span> : null}
                  </p>
                  <p className="break-words text-sm text-muted-foreground">{org.revokedAt !== null ? revokedLine(org.revokedAt, invitedAgain) : organizationLine(org.label, here, why, owner)}</p>
                </div>
                {ownerOnly || settled ? null : (
                  <ConfirmAction
                    label="Revoke organization"
                    variant="ghost"
                    destructive
                    describedBy={nameId}
                    title={<>Revoke {org.label}?</>}
                    description={
                      <>
                        {revokeConfirmLines(org.label, room, here).map((line) => (
                          <span key={line} className="mt-2 block first:mt-0">
                            {line}
                          </span>
                        ))}
                      </>
                    }
                    confirm={`Revoke ${org.label}`}
                    focusAfter={focusAfter}
                    action={() =>
                      send<{ org_id?: string; revoked?: unknown }>(
                        `${base}/organizations/${encodeURIComponent(org.id)}`,
                        {},
                        (data) => {
                          // Who left is the API's own list, named in the row's order; anyone it names that the read didn't is added after.
                          const revoked = Array.isArray(data.revoked) ? data.revoked.filter((id): id is string => typeof id === "string") : [];
                          const ordered = [...org.here.map((member) => member.id).filter((id) => revoked.includes(id)), ...revoked.filter((id) => !org.here.some((member) => member.id === id))];
                          // The row keeps the name this notice uses once the re-read leaves no one to name it, never a leaver's.
                          const named = revokeLabel(org, rows);
                          setKept((before) => ({ ...before, [org.id]: named }));
                          return revokedNotice(named, ordered.map(label));
                        },
                        {
                          authority: true,
                          method: "DELETE",
                          explain: (code, status) => explainRevokeOrganizationRefusal(code, status, !isOwner),
                          // A success reads the room again by itself; a refusal or a conflict means the read is stale, so read it again too.
                          onDone: (outcome) => {
                            if (outcome.kind === "conflict" || outcome.kind === "refused") router.refresh();
                          },
                        },
                      )
                    }
                  />
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
    </section>
  );
}
