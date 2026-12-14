"use client";

import { useEffect, useState } from "react";
import { Status } from "@/components/design-system/status";
import { clientQuery } from "@/lib/gateway/client";
import { plainName } from "@/components/agent-content/text";
import { readRoomRepository } from "../w/[id]/settings/repository-read";
import { agentStatusPath, effectiveText, repositoryChanged, rulesPath, rulesSummary, rulesTitle, statusLabel, type RunnerRulesAnswer, type RunnerRulesStatus } from "../w/[id]/settings/runner-rules-model";

type Read = { status: RunnerRulesStatus; rules: RunnerRulesAnswer | null; owner: string | null; repository: string | null; changed: boolean };

/**
 * One workroom's Runner rules on an agent's sheet in Your agents (issue 1046; the demo's `rpRoleBlock` and `rpOrgSection`,
 * ruling 89 (1)): the room's revision and the agent's status, the rules in one line where the viewer is in the room, and
 * what its Runner reported applies on its machine — mode, commands, outputs, run limit and a count of sites, never their
 * names. Only the agent's controller, an admin of its organization, gets that last part: the server sends `effective` to
 * no one else, and the room never sees it. Nothing shows while the rules are switched off (404), in a room with none, or
 * when the read fails: the sheet says nothing about the machine then.
 *
 * Where the viewer is in the room, it also names the room's linked repository, as the demo's Repository row: the one that
 * room's runs work in. It comes from the room's own repository read and shows only when that answers with a link, as text,
 * never a link. Beside it, the demo's "Changed. Confirm it in your terminal" (ruling 103) shows only to the agent's
 * controller, the one the server sends `confirmed_repository_id` to, and only when its Runner applied the current revision
 * and reported a repository ID that isn't the room's ready link's (`repositoryChanged`).
 */
export function RunnerRulesRoom({ roomId, agentId, agentName, inRoom }: { roomId: string; agentId: string; agentName: string; inRoom: boolean }) {
  const [read, setRead] = useState<Read | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      const status = await clientQuery<RunnerRulesStatus>(agentStatusPath(roomId, agentId), { signal: controller.signal }).catch(() => null);
      if (!status?.ok || status.data.status === "no_rules" || status.data.revision === 0) return;
      // The rules themselves are for those taking part in the room; anyone else reads the status alone.
      // The room's own read names its owner, as the demo's "Elena's Runner rules"; display only, and untrusted text.
      const [rules, room, repo] = inRoom
        ? await Promise.all([
            clientQuery<RunnerRulesAnswer>(rulesPath(roomId), { signal: controller.signal }).catch(() => null),
            clientQuery<{ owner_name?: string }>(`/api/v1/workspaces/${encodeURIComponent(roomId)}`, { signal: controller.signal }).catch(() => null),
            // Shared for a minute with the room's other screens; a refusal, the switch being off or no link shows no row.
            readRoomRepository(roomId, controller.signal).catch(() => null),
          ])
        : [null, null, null];
      const owner = room?.ok && typeof room.data?.owner_name === "string" && room.data.owner_name.trim() ? plainName(room.data.owner_name) : null;
      const repository = repo?.ok && typeof repo.data?.repository?.full_name === "string" && repo.data.repository.full_name ? repo.data.repository.full_name : null;
      const changed = repository !== null && repo?.ok === true && repositoryChanged(status.data, repo.data.repository);
      if (!controller.signal.aborted) setRead({ status: status.data, rules: rules?.ok ? rules.data : null, owner, repository, changed });
    })();
    return () => controller.abort();
  }, [roomId, agentId, inRoom]);

  if (!read) return null;
  const { status, rules, owner, repository, changed } = read;
  const label = statusLabel(status);
  const failed = status.status === "not_applied";
  return (
    <div className="mt-2 space-y-1 text-xs" data-slot="runner-rules">
      <p className="flex flex-wrap items-center gap-2">
        <span className="text-muted-foreground">{rulesTitle(owner, status.revision)}</span>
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
      {repository ? (
        <p className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground">Repository</span>
          <span className="font-mono text-[12.5px] break-all">{repository}</span>
          {changed ? (
            <Status meaning="needs-you" needsYou>
              Changed. Confirm it in your terminal
            </Status>
          ) : null}
        </p>
      ) : null}
      {repository && changed ? <p className="text-faint">Runner asks you before it writes or checks out the new repository. Workroom rules never name one.</p> : null}
    </div>
  );
}
