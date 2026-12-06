import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { loadWorkroom } from "@/lib/workroom";
import { loadNames, orgRows } from "../../load-tasks";
import { isArchivedRoom, roleOf, type Room } from "../../task-model";
import { WorkLogReviewPage } from "../../task-work-log";

/**
 * The demo's "Review work log" page (issue 980, `#k-wlog`): where the person who controls an agent checks its work-log
 * draft for the task's latest submission before anyone else sees it, or takes a shared one back. Today's card and the
 * `work_log_review` notification open it. The room and names are read here; the task and its log in the browser, and the
 * room decides who may read or move them.
 */
export default async function WorkLogPage({ params }: { params: Promise<{ id: string; task: string }> }) {
  const { id, task } = await params;
  const orgs = orgRows(await getOrganizations());
  const [room, identity, names] = await Promise.all([loadWorkroom(id), getIdentity(), loadNames(gatewayQuery, orgs)]);
  if (!identity.ok) return <ReadFailure />;
  const me = identity.data.id;
  return <WorkLogReviewPage key={task} workspace={id} roomName={(room as Room).name} task={task} me={me} names={names} role={roleOf(room as Room, me)} archived={isArchivedRoom(room as Room)} />;
}
