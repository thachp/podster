import { notFound } from "next/navigation";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import { loadNames, loadTasks, orgNamesOf, orgRows } from "../../../tasks/load-tasks";
import type { Room } from "../../../tasks/task-model";
import { NEWEST_QUERY } from "../../../tasks/task-views";
import { membersOf } from "../../model";
import { workOf } from "./agent-model";
import { AgentScreen } from "./agent-screen";

const AGENT_ID = /^[\w-]{1,128}$/;

/**
 * An agent's page in the room (DEMO-TO-WEB.md slice 10, after `apps/demo`'s `agent()` at `efda2c06`): its work here, what
 * it may do here, and Discuss and Remove. Only an agent the room's own read lists for this viewer has a page; anything else
 * is the same not-found page as a room the viewer can't see, so it says nothing about whether the agent exists.
 *
 * Reads: the room (shared with the layout), one page of the newest tasks, which it filters to this agent's, and names
 * (agents and up to 5 organizations' people). There's no read of one agent's tasks in a room for its participants, so work
 * past that page shows on the Board, and the page says so. Track record (approvals, how fast it submits) is gated
 * (decision 270), and the agent's machine, model and spend are Runner-local, so none of them are shown.
 */
export default async function AgentInRoom({ params }: { params: Promise<{ id: string; agent: string }> }) {
  const { id, agent } = await params;
  if (!AGENT_ID.test(agent)) notFound();
  const room = await loadWorkroom(id);
  const member = membersOf(room).find((row) => row.principal_id === agent && row.kind === "agent");
  if (!member) notFound();
  const orgs = orgRows(await getOrganizations());
  const [identity, tasks, names] = await Promise.all([getIdentity(), loadTasks(gatewayQuery, id, NEWEST_QUERY), loadNames(gatewayQuery, orgs)]);
  return (
    <AgentScreen
      room={room as Room}
      member={member}
      me={identity.ok ? identity.data.id : null}
      viewer={identity.ok ? { id: identity.data.id, orgs: identity.data.orgs, adminOrgs: identity.data.admin_orgs } : null}
      names={names}
      orgNames={orgNamesOf(orgs)}
      work={tasks.ok ? { tasks: workOf(tasks.data.tasks, agent), partial: tasks.data.more } : null}
      // Shows the controls. The API refuses anyone else.
      policyVersion={canManageWorkroom(room) ? room.policy_version : null}
      archived={isArchived(room)}
    />
  );
}
