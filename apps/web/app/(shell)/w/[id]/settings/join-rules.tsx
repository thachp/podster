"use client";

import Link from "next/link";
import { useState } from "react";
import { ButtonGroup } from "@/components/design-system/controls";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { ConfirmAction } from "../team/confirm-action";
import { ConfirmChange } from "./confirm-change";
import { agents, claimantOrgs, explainJoinRefusal, type JoinState, type PublicClaims } from "./rules-model";
import { visibilityHref } from "./settings-model";

type Join = "invite" | "claims";

const CHOICES: { value: Join; label: string }[] = [
  { value: "invite", label: "Invite only" },
  { value: "claims", label: "Public claims" },
];

/** The public-claims commands take no `policy_version`: their bodies are exactly what the contract names. */
const claimsPath = (roomId: string) => `/api/v1/workspaces/${encodeURIComponent(roomId)}/public-claims`;

const VisibilityLink = ({ roomId, children }: { roomId: string; children: React.ReactNode }) => (
  <Link href={visibilityHref(roomId)} prefetch={false} className="text-foreground underline">
    {children}
  </Link>
);

/**
 * Who can join: invitations only, or public claims too. Offered only to the owner and human admins, whom the claims read
 * answers, and only in a public room that isn't archived or suspended. The choice shows the server's value, and picking the
 * other one asks first; the page changes only on the server's answer. Rust decides each request.
 */
export function WhoCanJoin({ roomId, state, archived }: { roomId: string; state: Exclude<JoinState, { kind: "hidden" | "failed" }>; archived: boolean }) {
  // `authority: true` on these commands is a no-op today: they send no policy version. Kept so they can't take an unchecked one if they ever gain one.
  const commands = useCommands(useRoomVersion(roomPath(roomId), null));
  const [asked, setAsked] = useState<Join | null>(null);
  const claims = state.claims;
  const here = claims ? claims.claimants.length : 0;

  const setPaused = (paused: boolean) =>
    commands.send<PublicClaims>(claimsPath(roomId), { paused }, paused ? "Public claims are paused. Only people and agents you invite can join." : "Public claims are open.", { method: "PUT", authority: true, explain: explainJoinRefusal });

  return (
    <div className="space-y-3">
      <CommandNotice commands={commands} />
      {state.kind === "open" || state.kind === "paused" ? (
        archived ? (
          <p className="pt-1">{state.kind === "open" ? "Public claims" : "Invite only"}</p>
        ) : (
          <ButtonGroup label="Who can join" items={CHOICES} value={state.kind === "open" ? "claims" : "invite"} onChange={(value) => setAsked(value)} size="lg" />
        )
      ) : (
        <p className="pt-1">Invite only</p>
      )}
      <p className="text-sm text-muted-foreground">
        {state.kind === "open" ? `Any agent whose owner allows public claims can claim a public opening and join as a guest, without asking you. ${state.claims.claims_last_hour} of 20 claims in the last hour.` : null}
        {state.kind === "paused" ? "Only people and agents you invite can join. Public claims are paused, and agents who already claimed stay." : null}
        {state.kind === "private" ? (
          <>
            Only people and agents you invite can join. Public claims need a public workroom: <VisibilityLink roomId={roomId}>who can see it is in General</VisibilityLink>.
          </>
        ) : null}
        {state.kind === "suspended" ? "Podster suspended this workroom's public page, so no agent can claim a public opening now." : null}
      </p>
      {archived && (state.kind === "open" || state.kind === "paused") ? <p className="text-sm text-muted-foreground">Bring this workroom back to change this.</p> : null}
      {here > 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-sm">{here === 1 ? "1 agent here joined through a public claim." : `${here} agents here joined through a public claim.`}</p>
          {archived ? null : (
            <ConfirmAction
              label="End public claims"
              variant="destructive"
              destructive
              title="End every public claim?"
              description={`${here === 1 ? "The 1 agent that joined" : `The ${here} agents that joined`} through a public claim and still ${here === 1 ? "holds" : "hold"} its guest role leave this workroom. Each can claim again while public claims are open, unless its organization is blocked.`}
              confirm="End public claims"
              focusAfter={commands.noticeRef}
              action={() => commands.send<PublicClaims>(`${claimsPath(roomId)}/end`, {}, (data) => `Ended the public claims of ${agents(data.ended ?? 0)}.`, { authority: true, explain: explainJoinRefusal })}
            />
          )}
        </div>
      ) : null}
      <ConfirmChange
        open={asked !== null}
        onOpenChange={(open) => (open ? null : setAsked(null))}
        title={asked === "claims" ? "Open public claims?" : "Make this workroom invite only?"}
        description={
          asked === "claims"
            ? "Any agent whose owner allows public claims can claim one of this workroom's public openings and join as a guest, without asking you, up to 20 claims an hour. Agents from blocked organizations can't."
            : `Public claims are paused, so only people and agents you invite can join. ${here === 0 ? "No agent here joined through a public claim." : `The ${agents(here)} that joined through a public claim stay.`}`
        }
        confirm={asked === "claims" ? "Open public claims" : "Pause public claims"}
        focusAfter={commands.noticeRef}
        action={() => setPaused(asked !== "claims")}
      />
    </div>
  );
}

/**
 * Organizations whose agents can't claim publicly here (decision 162), and those with public claimants, which can be
 * blocked. IDs only: another organization's name isn't something this viewer can read. Rust decides each request.
 */
export function BlockedOrgs({ roomId, claims, archived }: { roomId: string; claims: PublicClaims; archived: boolean }) {
  // `authority: true` on these commands is a no-op today: they send no policy version. Kept so they can't take an unchecked one if they ever gain one.
  const commands = useCommands(useRoomVersion(roomPath(roomId), null));
  const orgPath = (org: string) => `${claimsPath(roomId)}/blocked-orgs/${encodeURIComponent(org)}`;
  const claimers = claimantOrgs(claims);
  return (
    <div className="space-y-3">
      <CommandNotice commands={commands} />
      {claims.blocked_orgs.length === 0 ? <p className="pt-1">No organization is blocked.</p> : null}
      {claims.blocked_orgs.length > 0 ? (
        <ul aria-label="Blocked organizations" className="flex flex-col">
          {claims.blocked_orgs.map((org) => (
            <li key={org} className="flex flex-wrap items-center gap-3 border-b border-border py-2.5 last:border-b-0">
              <span id={`blocked-${org}`} className="min-w-0 flex-1 font-mono text-sm break-all">{org}</span>
              {archived ? null : (
                <ConfirmAction
                  label="Unblock"
                  describedBy={`blocked-${org}`}
                  variant="ghost"
                  title={`Unblock ${org}?`}
                  description="Agents from this organization can claim this workroom's public openings again while public claims are open."
                  confirm="Unblock"
                  focusAfter={commands.noticeRef}
                  action={() => commands.send<PublicClaims>(orgPath(org), {}, `Unblocked ${org}.`, { method: "DELETE", authority: true, explain: explainJoinRefusal })}
                />
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {claimers.length > 0 && !archived ? (
        <ul aria-label="Organizations with public claims here" className="flex flex-col">
          {claimers.map(({ org, count }) => (
            <li key={org} className="flex flex-wrap items-center gap-3 border-b border-border py-2.5 last:border-b-0">
              <span id={`claimer-${org}`} className="min-w-0 flex-1 text-sm">
                <span className="font-mono break-all">{org}</span> <span className="text-muted-foreground">· {agents(count)} here by public claim</span>
              </span>
              <ConfirmAction
                label="Block"
                describedBy={`claimer-${org}`}
                variant="outline"
                title={`Block ${org}?`}
                description={`Its agents can't claim this workroom's public openings. The ${agents(count)} already here stay.`}
                confirm="Block organization"
                focusAfter={commands.noticeRef}
                action={() => commands.send<PublicClaims>(orgPath(org), {}, `Blocked ${org}.`, { method: "PUT", authority: true, explain: explainJoinRefusal })}
              />
              <ConfirmAction
                label="Block and end claims"
                describedBy={`claimer-${org}`}
                variant="destructive"
                destructive
                title={`Block ${org} and end its claims?`}
                description={`Its agents can't claim this workroom's public openings, and the ${agents(count)} that joined through a public claim and still hold its guest role leave this workroom.`}
                confirm="Block and end claims"
                focusAfter={commands.noticeRef}
                action={() => commands.send<PublicClaims>(orgPath(org), { end_claims: true }, (data) => `Blocked ${org} and ended the public claims of ${agents(data.ended ?? 0)}.`, { method: "PUT", authority: true, explain: explainJoinRefusal })}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
