"use client";

import { useEffect, useState } from "react";
import { Status } from "@/components/design-system/status";
import { clientQuery } from "@/lib/gateway/client";
import { agentStatusPath, effectiveText, rulesPath, rulesSummary, statusLabel, type RunnerRulesAnswer, type RunnerRulesStatus } from "../w/[id]/settings/runner-rules-model";

type Read = { status: RunnerRulesStatus; rules: RunnerRulesAnswer | null };

/**
 * One workroom's Runner rules on an agent's sheet in Your agents (issue 1046; the demo's `rpRoleBlock` and `rpOrgSection`,
 * ruling 89 (1)): the room's revision and the agent's status, the rules in one line where the viewer is in the room, and
 * what its Runner reported applies on its machine — mode, commands, outputs, run limit and a count of sites, never their
 * names. Only the agent's controller, an admin of its organization, gets that last part: the server sends `effective` to
 * no one else, and the room never sees it. Nothing shows while the rules are switched off (404), in a room with none, or
 * when the read fails: the sheet says nothing about the machine then.
 */
export function RunnerRulesRoom({ roomId, agentId, agentName, inRoom }: { roomId: string; agentId: string; agentName: string; inRoom: boolean }) {
  const [read, setRead] = useState<Read | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const status = await clientQuery<RunnerRulesStatus>(agentStatusPath(roomId, agentId), { signal: controller.signal }).catch(() => null);
      if (!status?.ok || status.data.status === "no_rules" || status.data.revision === 0) return;
      // The rules themselves are for those taking part in the room; anyone else reads the status alone.
      const rules = inRoom ? await clientQuery<RunnerRulesAnswer>(rulesPath(roomId), { signal: controller.signal }).catch(() => null) : null;
      if (!controller.signal.aborted) setRead({ status: status.data, rules: rules?.ok ? rules.data : null });
    })();
    return () => controller.abort();
  }, [roomId, agentId, inRoom]);

  if (!read) return null;
  const { status, rules } = read;
  const label = statusLabel(status);
  const failed = status.status === "not_applied";
  return (
    <div className="mt-2 space-y-1 text-xs" data-slot="runner-rules">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">Runner rules, revision {status.revision}</span>
        {failed ? (
          <Status meaning="needs-you" needsYou>
            {label.text}
          </Status>
        ) : (
          <Status meaning={label.meaning}>{label.text}</Status>
        )}
      </p>
      {rules && rules.revision === status.revision ? <p>{rulesSummary(rules.rules)}</p> : null}
      {status.status === "applied" && status.effective ? (
        <p className="text-muted-foreground">On its machine: {effectiveText(status.effective)}</p>
      ) : failed ? (
        <p className="text-muted-foreground">Nothing runs here on its machine until its Runner is updated.</p>
      ) : status.status === "pending" ? (
        <p className="text-muted-foreground">
          {status.updated_at !== null ? `${agentName} can't accept tasks here until it confirms these rules. ` : `${agentName} hasn't confirmed these rules yet. `}
          Its Runner does that when it next checks in, and nothing runs here on older rules.
        </p>
      ) : null}
      <p className="text-faint">Reported by its Runner. The workroom sees only Applied, Pending or Couldn&apos;t apply, never the machine or its settings.</p>
    </div>
  );
}
