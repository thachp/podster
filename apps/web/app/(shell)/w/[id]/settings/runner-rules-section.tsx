import { plainName } from "@/components/agent-content/text";
import { Status } from "@/components/design-system/status";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, type Workroom } from "@/lib/workroom";
import { Group, settled } from "./group";
import { RunnerRulesForm, RunnerRulesView } from "./runner-rules";
import { NOT_AVAILABLE, rulesPath, statusDetail, statusLabel, statusListPath, switchedOff, type RunnerRulesAnswer, type RunnerRulesStatusList } from "./runner-rules-model";

const MACHINES_FOOT = (revision: number) =>
  `Each status is what that agent's Runner reports for revision ${revision}. Podster can't check a machine, and you never see whose machine it is or how it's set up. Agents not run by Podster Runner, and machines that are offline or on an older Runner, stay Pending.`;

/**
 * The demo's Machines list (issue 1046, RUNNER-POLICY.md decisions 6 and 7), for the owner and human admins: each agent taking
 * part, by name, with Applied, Pending or Couldn't apply for the room's current revision, and when it last reported. Nothing
 * about a machine. Status is what each Runner reports, never proof, and the words say so.
 */
function Machines({ list, names }: { list: RunnerRulesStatusList; names: Record<string, string> }) {
  return (
    <section aria-labelledby="rules-machines" className="space-y-2.5">
      <p id="rules-machines" className="text-[12px] font-medium tracking-[0.04em] text-muted-foreground uppercase">
        Machines
      </p>
      <div data-slot="panel" className="rounded-[14px] border border-border bg-surface px-5 py-1">
        {list.agents.length === 0 ? (
          <p className="py-3 text-muted-foreground">No agent takes part in this workroom.</p>
        ) : (
          <ul className="divide-y divide-border">
            {list.agents.map((row) => {
              const label = statusLabel(row);
              return (
                <li key={row.agent_id} className="flex flex-wrap items-center gap-3 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium break-words">{plainName(names[row.agent_id] ?? row.agent_id)}</span>
                    <span className="block text-[12.5px] text-faint">{statusDetail(row, list.revision)}</span>
                  </span>
                  <Status meaning={label.meaning}>{label.text}</Status>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{MACHINES_FOOT(list.revision)}</p>
    </section>
  );
}

/**
 * Settings › Rules' Podster Runner rules and Machines list (issue 1046; the demo's `rpSection`). Shown only while the server
 * answers the rules: a deployment with them switched off answers 404, and this says they aren't available here yet, as
 * Design's page does. Everyone in the room reads the rules; the owner and human admins change them and read the Machines
 * list. Rust decides every request.
 */
export async function runnerRulesSection(id: string, room: Workroom): Promise<React.ReactNode> {
  const read = await settled(gatewayQuery<RunnerRulesAnswer>(rulesPath(id)));
  if (switchedOff(read)) {
    return (
      <Group id="rules-runner" label="Podster Runner">
        <p className="py-3 text-muted-foreground">{NOT_AVAILABLE}</p>
      </Group>
    );
  }
  if (!read.ok) {
    return (
      <Group id="rules-runner" label="Podster Runner">
        <div className="py-3">
          <ReadFailure />
        </div>
      </Group>
    );
  }
  const answer = read.data;
  const archived = isArchived(room);
  const may = answer.can?.change === true && typeof answer.policy_version === "number";
  const rules = may && !archived ? <RunnerRulesForm roomId={id} answer={answer} policyVersion={answer.policy_version as number} /> : <RunnerRulesView answer={answer} note={may || (archived && canManageWorkroom(room)) ? "Bring this workroom back to change its Runner rules." : "Only the workroom's owner and human admins can change these."} />;

  // The status list is the owner's and human admins' alone: anyone else would be refused, so it isn't asked for.
  if (!canManageWorkroom(room)) return rules;
  const [statuses, agents] = await Promise.all([settled(gatewayQuery<RunnerRulesStatusList>(statusListPath(id))), settled(gatewayQuery<{ agents: { id: string; name: string }[] }>("/api/agents"))]);
  // Agents are named from the viewer's own directory, as on Team; any other shows as its ID.
  const names = agents.ok && Array.isArray(agents.data?.agents) ? Object.fromEntries(agents.data.agents.map((agent) => [agent.id, agent.name])) : {};
  return (
    <>
      {rules}
      {statuses.ok && statuses.data.revision === 0 ? null : statuses.ok ? (
        <Machines list={statuses.data} names={names} />
      ) : statuses.status === 403 ? null : (
        <section aria-label="Machines" className="space-y-2.5">
          <ReadFailure />
        </section>
      )}
    </>
  );
}
