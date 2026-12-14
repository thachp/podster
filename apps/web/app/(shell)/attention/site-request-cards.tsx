"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { plainLine, plainName } from "@/components/agent-content/text";
import { CommandLine } from "@/components/design-system/bits";
import { Button } from "@/components/design-system/button";
import { DecisionCard } from "@/components/design-system/decision-card";
import { clientCommand } from "@/lib/gateway/client";
import { textNameOf, type Names } from "../w/[id]/tasks/task-model";
import { isPunycode, SITE_CONFIG_COMMAND, SITE_ROOM_SENTENCE, type SiteGroup, type SiteRequestRow } from "./runner-rules-today";

/** What a Leave it out answered, in words. A refusal changes nothing, and says so. */
export function explainSiteDecline(code: string, status: number): string {
  if (status >= 500) return "We can't tell whether this was recorded. Reload to see where the request stands.";
  switch (code) {
    case "not_found":
      return "Site requests aren't available on this Podster deployment. Nothing changed.";
    case "not_allowed":
    case "person_only":
      return "Only a person who controls this agent can leave a site out. Nothing changed.";
    case "workspace_not_found":
      return "That workroom isn't there any more. Nothing changed.";
    default:
      return "Couldn't leave this site out. Nothing changed. Reload and try again.";
  }
}

const declinePath = (row: SiteRequestRow) => `/api/v1/workspaces/${encodeURIComponent(row.workspace_id)}/runner-site-requests/${encodeURIComponent(row.request_id)}/decline`;

/**
 * Today's site request cards (issue 1046; RUNNER-POLICY.md section 12, ruling 101), the demo's `rpSiteCard`: at most three per
 * agent per room, then "and N more". Rows are the API's answer for the viewer as the agent's controller; nothing here decides
 * who sees one. The host and every name are inert text, never a link. There's no Allow on the web: only the machine's owner
 * adds a site, at the terminal; the card's one action is Leave it out (`declineRunnerSiteRequest`).
 */
export function SiteRequestCards({ groups, me, names, roomNames }: { groups: SiteGroup[]; me: string; names: Names; roomNames: Record<string, string> }) {
  return (
    <>
      {groups.map((group) => {
        const roomName = plainName(group.workspaceName ?? roomNames[group.workspace] ?? "") || "A workroom";
        const agent = textNameOf(group.agent, me, names);
        return (
          <div key={`site:${group.workspace}:${group.agent}`} className="flex flex-col gap-3">
            {group.shown.map((row) => (
              <SiteCard key={row.request_id} row={row} agent={agent} roomName={roomName} />
            ))}
            {group.more > 0 ? (
              <p className="text-sm text-muted-foreground">
                And {group.more} more {group.more === 1 ? "site" : "sites"} {agent} tried to reach in {roomName}.
              </p>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

function SiteCard({ row, agent, roomName }: { row: SiteRequestRow; agent: string; roomName: string }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // One key per request, so a retry after a lost answer is the same request.
  const key = useRef(crypto.randomUUID());
  const title = row.task_title === null ? "" : plainLine(row.task_title);
  // Decision 5: the task's title only when the viewer may read it; otherwise "a task in <room>".
  const task = title ? `“${title}”` : `a task in ${roomName}`;

  const leaveOut = async () => {
    setSaving(true);
    setProblem(null);
    try {
      const result = await clientCommand<{ state?: string }>(declinePath(row), undefined, { idempotencyKey: key.current });
      // Declined, or already closed some other way: either way it has left the read, so Today reads again.
      if (result.ok) router.refresh();
      else setProblem(explainSiteDecline(result.code, result.status));
    } catch {
      setProblem(explainSiteDecline("unknown", 500));
    } finally {
      setSaving(false);
    }
  };

  return (
    <DecisionCard
      small
      needsYou
      kind={`${agent} tried to reach a new site · ${task}`}
      title={`Add ${row.host} on your machine`}
      detail={
        <div className="flex flex-col gap-2">
          <p className="break-words">
            Its run tried to reach <span className="font-mono break-all">{row.host}</span>, which your machine doesn&apos;t allow yet. Only you can add a site: Podster doesn&apos;t see or change your machine&apos;s list, and a workroom&apos;s rules can only narrow it. {SITE_ROOM_SENTENCE[row.room_lists]}
          </p>
          {isPunycode(row.host) ? <p className="text-sm">This name is in punycode (xn--), so it may stand for a name written in another script. Check it before you add it.</p> : null}
          <CommandLine command={SITE_CONFIG_COMMAND} label="the command to answer site requests" />
          {problem ? (
            <p role="alert" className="text-sm text-foreground">
              {problem}
            </p>
          ) : null}
        </div>
      }
      actions={
        <Button kind="ghost" onClick={() => void leaveOut()} disabled={saving} aria-label={`Leave ${row.host} out`}>
          Leave it out
        </Button>
      }
    />
  );
}

/** How many site requests the read counted but didn't list (`site_requests_left_out`). The demo has no words for it. */
export function SiteRequestsLeftOut({ count, roomScoped = false }: { count: number; roomScoped?: boolean }) {
  if (count <= 0) return null;
  const what = count === 1 ? "1 more site request from your agents isn't shown" : `${count} more site requests from your agents aren't shown`;
  return <p className="text-sm text-muted-foreground">{roomScoped ? `${what}, across your workrooms. Today can't tell whether any are in this workroom.` : `${what}.`}</p>;
}
