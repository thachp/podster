"use client";

import { useEffect, useState, type RefObject } from "react";
import { Avatar } from "@/components/design-system/bits";
import { Button as DsButton } from "@/components/design-system/button";
import { Panel } from "@/components/design-system/layout";
import { AgentInvitation } from "./agent-invitation";
import { CommandNotice, useCommands, type RoomVersion, type Send } from "./commands";
import { ConfirmAction } from "./confirm-action";
import { MOBILE_TARGET } from "./field";
import { ANOTHER_ORGANIZATION, type RoleRead } from "./model";
import { explainClearRefusal, removedHeading, removedLine, removedWhen, STATE_LABELS, type RemovedAgent } from "./removed-model";

/** Up to two initials, for a decorative avatar beside a name already made plain. */
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toUpperCase() ?? "")
    .join("") || "?";

/**
 * Team › Removed (apps/demo, `// == feature: Removed agents ==`, PR 1336): the agents who left this room, for its owner and
 * human admins, the only people the room read sends `removed` to. An agent the room removed gets **Let it back**, which
 * calls `clearRemoval`; it doesn't rejoin by itself, because its organization still needs an invitation that one of its
 * admins accepts, choosing the agent (ruling 21). Once cleared, the row offers that invitation, bound to the agent's
 * organization. A withdrawal or disconnect by the agent's own organization isn't the room's to clear, so it gets no control.
 * The page shows what the read says and decides nothing: the API refuses anyone else, and a refusal is said plainly.
 */
export function RemovedAgents({ agents, isOwner, archived, base, label, orgName, openings, policyVersion, send, focusAfter }: { agents: RemovedAgent[]; isOwner: boolean; archived: boolean; base: string; label: (id: string) => string; orgName: (id: string) => string; openings: RoleRead["roles"]; policyVersion: number | null | RoomVersion; send: Send; focusAfter: RefObject<HTMLDivElement | null> }) {
  const [inviting, setInviting] = useState<string | null>(null);
  const inviteCommands = useCommands(policyVersion);
  // After the invite closes, focus goes back to the agent's "Let back" line, since the control that closed it is gone.
  const [returnTo, setReturnTo] = useState<string | null>(null);
  useEffect(() => {
    if (returnTo) document.getElementById(`removed-${returnTo}`)?.focus();
  }, [returnTo]);
  const closeInvite = (id: string) => {
    inviteCommands.clear();
    setInviting(null);
    setReturnTo(id);
  };
  if (agents.length === 0) return null;
  return (
    <section aria-labelledby="removed-agents" className="space-y-3">
      <h2 id="removed-agents" className="text-[15px] font-semibold">
        {removedHeading(isOwner)}
      </h2>
      <Panel>
        <ul>
          {agents.map((agent) => {
            const name = label(agent.id);
            const org = orgName(agent.orgId);
            // An organization the viewer's reads don't name is "Another organization", which a button can't say as a name.
            const known = org !== ANOTHER_ORGANIZATION;
            const nameId = `removed-${agent.id}`;
            const open = inviting === agent.id;
            return (
              <li key={agent.id} data-removed-row={agent.id} className="flex flex-wrap items-center gap-3.5 border-b border-border px-4 py-[13px] last:border-b-0">
                <Avatar name={name} initials={initials(name)} agent decorative />
                <div id={nameId} tabIndex={-1} className="min-w-0 flex-1 basis-56 rounded outline-none">
                  <p className="break-words">
                    <span className="font-semibold">{name}</span> <span className="text-muted-foreground">· {STATE_LABELS[agent.state]}</span>
                  </p>
                  <p className="break-words text-sm text-muted-foreground">{removedLine(agent.state, org, removedWhen(agent.at))}</p>
                </div>
                {agent.state === "removed" && !archived ? (
                  <ConfirmAction
                    label="Let it back"
                    variant="ghost"
                    describedBy={nameId}
                    title={<>Let {name} back?</>}
                    description={`This clears ${isOwner ? "your" : "the workroom's"} removal. It doesn't rejoin by itself: ${org} needs an invitation, and an admin there accepts it with ${name}.`}
                    confirm="Let it back"
                    focusAfter={focusAfter}
                    action={() => send(`${base}/members/${encodeURIComponent(agent.id)}/clear-removal`, {}, `Removal cleared. Invite ${known ? org : "its organization"} to bring ${name} back.`, { authority: true, explain: explainClearRefusal })}
                  />
                ) : null}
                {agent.state === "cleared" && !archived && !open ? (
                  <DsButton type="button" kind="plain" size="sm" className={MOBILE_TARGET} aria-describedby={nameId} onClick={() => {
                      setReturnTo(null);
                      setInviting(agent.id);
                    }}>
                    {known ? `Invite ${org}` : "Invite its organization"}
                  </DsButton>
                ) : null}
                {agent.state === "cleared" && open && !archived ? (
                  <div className="basis-full space-y-3 pl-[42px]">
                    <CommandNotice commands={inviteCommands} />
                    {/* The existing organization invitation, locked to the agent's own organization: an admin there chooses which agent comes. */}
                    <AgentInvitation openings={openings} others={[]} fixedOrg={{ id: agent.orgId, label: org }} base={base} send={inviteCommands.send} focusAfter={inviteCommands.noticeRef} onDone={() => closeInvite(agent.id)} />
                    <DsButton type="button" kind="plain" size="sm" className={MOBILE_TARGET} onClick={() => closeInvite(agent.id)}>
                      Close
                    </DsButton>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Panel>
    </section>
  );
}
