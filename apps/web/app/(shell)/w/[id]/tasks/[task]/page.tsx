import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { loadWorkroom } from "@/lib/workroom";
import { loadNames, orgNamesOf, orgRows } from "../load-tasks";
import { TaskPage } from "../task-sheet";
import type { Room } from "../task-model";

/**
 * A task as a page of its own (DEMO-TO-WEB.md slice 6), with the same body and data as its Sheet. The room and the names are
 * read here, as the Board does, and the task itself in the browser, as the Sheet does, so a command reloads only the task.
 */
export default async function TaskOwnPage({ params }: { params: Promise<{ id: string; task: string }> }) {
  const { id, task } = await params;
  const orgs = orgRows(await getOrganizations());
  const [room, identity, names] = await Promise.all([loadWorkroom(id), getIdentity(), loadNames(gatewayQuery, orgs)]);
  if (!identity.ok) return <ReadFailure />;
  return <TaskPage key={task} me={identity.data.id} names={names} orgNames={orgNamesOf(orgs)} room={room as Room} task={task} />;
}
