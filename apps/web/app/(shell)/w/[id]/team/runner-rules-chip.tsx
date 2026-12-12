"use client";

import { useEffect, useState } from "react";
import { Status } from "@/components/design-system/status";
import { clientQuery } from "@/lib/gateway/client";
import { agentStatusPath, statusLabel, type RunnerRulesStatus } from "../settings/runner-rules-model";

/**
 * Team › agent's Runner rules chip (issue 1046; the demo's `rpAgentChip`): "Runner rules, revision N" and the agent's
 * Applied, Pending or Couldn't apply for the room's current revision, beside what it may do here. For the room's owner and
 * human admins only, as in the demo: a member never asks. The status is what the agent's Runner reports, never proof, and
 * nothing about its machine shows here: `effective` goes only to the agent's controller, on their agent sheet. Nothing
 * shows while the rules are switched off (404), in a room with none, or when the read fails or is refused.
 */
export function RunnerRulesChip({ roomId, agentId, manages }: { roomId: string; agentId: string; manages: boolean }) {
  const [status, setStatus] = useState<RunnerRulesStatus | null>(null);
  useEffect(() => {
    setStatus(null);
    if (!manages) return;
    const controller = new AbortController();
    void clientQuery<RunnerRulesStatus>(agentStatusPath(roomId, agentId), { signal: controller.signal })
      .then((read) => {
        if (controller.signal.aborted || !read.ok || read.data.status === "no_rules" || read.data.revision === 0) return;
        setStatus(read.data);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [roomId, agentId, manages]);

  if (!status) return null;
  const label = statusLabel(status);
  return (
    <span data-slot="runner-rules-chip" title="Reported by its Runner. Podster can't check it." className="inline-flex flex-wrap items-center gap-2 text-[13px]">
      <span className="text-faint">Runner rules, revision {status.revision}</span>
      <Status meaning={label.meaning}>{label.text}</Status>
    </span>
  );
}
