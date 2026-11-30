import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { loadWorkroom } from "@/lib/workroom";
import { isOutage, loadCycles, loadNames, loadPlan, loadTasks, orgNamesOf, orgRows } from "./load-tasks";
import { planSummary } from "./plan-summary";
import { summaryOf, type Room } from "./task-model";
import { NEWEST_QUERY } from "./task-views";
import { KeptTasksScreen } from "./tasks-screen";

export async function TasksRead({ id }: { id: string }) {
  const orgs = orgRows(await getOrganizations());
  // Every read starts at once. Only the cycles read waits for the room's, which says whether cycles are on.
  const roomRead = loadWorkroom(id);
  const [room, identity, tasks, names, plan, cycles] = await Promise.all([roomRead, getIdentity(), loadTasks(gatewayQuery, id, NEWEST_QUERY), loadNames(gatewayQuery, orgs), loadPlan(gatewayQuery, id), roomRead.then((read) => loadCycles(gatewayQuery, id, read.cycles_enabled))]);
  if (tasks.ok && identity.ok) return <KeptTasksScreen key={id} read={{ room: room as Room, tasks: tasks.data.tasks.map(summaryOf), cursor: tasks.data.cursor, plan: plan.ok ? planSummary(plan.data, identity.data.id) : null, me: identity.data.id, names, orgNames: orgNamesOf(orgs), cycles }} />;
  // An outage isn't an empty list, and can keep what's on screen. Any other failure may mean access is gone, so the tasks go too.
  return [tasks, identity].every(isOutage) ? <KeptTasksScreen key={id} read={null} /> : <ReadFailure />;
}
