import { type AgentAuthor } from "@/components/agent-content/agent-content";
import { Panel, PageHeader } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import type { FilePage } from "@/components/files/model";
import { mayManageAssets } from "@/components/files/model";
import { loadNames, loadTasks, orgRows } from "../tasks/load-tasks";
import { kindOf, nameOf, roleOf, type Room } from "../tasks/task-model";
import { VisibilityControls } from "../settings/visibility-controls";
import type { RoomVisibility } from "../settings/visibility-model";
import { BriefBodyEditor, GoalEditor } from "./brief-editor";
import { InputAssets, type TaskChoice } from "./input-assets";

/** Enough tasks to choose from and to name attachments by. Past this, an attachment shows its task's ID. */
const TASK_PAGES = 4;

const LABEL = "text-xs font-semibold tracking-wide text-faint uppercase";

/** A titled group in Brief's columns, as the demo lays them out: a small label over its panel. */
const Group = ({ id, title, children }: { id: string; title: string; children: React.ReactNode }) => (
  <section id={id} aria-labelledby={`${id}-heading`} className="flex min-w-0 scroll-mt-20 flex-col gap-2.5">
    <h2 id={`${id}-heading`} className={LABEL}>
      {title}
    </h2>
    {children}
  </section>
);

/**
 * Brief (DEMO-TO-WEB slice 8, following `apps/demo` at efda2c06): the goal on one line and the brief as one Markdown body,
 * each edited in place by those the server lets manage the room; the files agents can read; who can see the workroom, with
 * the preview-then-confirm flow that was in Workroom Settings. Since 2026-11-29 it holds only what the demo's Brief shows:
 * the outputs link and "About this workroom" went (the owner: "we don't need the extra stuff from staging").
 */
export default async function Brief({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [room, identity] = await Promise.all([loadWorkroom(id), getIdentity()]);
  const canManage = canManageWorkroom(room);
  const archived = isArchived(room);
  // Names are only worth a read when there's a brief to attribute. A failure leaves the ID.
  const names = (room.goal || room.context) && room.brief_by ? await loadNames(gatewayQuery, orgRows(await getOrganizations())) : {};
  const me = identity.ok ? identity.data.id : "";
  const briefBy: AgentAuthor = room.brief_by ? { name: nameOf(room.brief_by, me, names), kind: kindOf(room.brief_by), viewer: room.brief_by === me } : { name: "Unknown", kind: "person" };
  const external = room.brief_external === true;
  const canManageAssets = identity.ok && mayManageAssets(roleOf(room as Room, me));
  const isOwner = identity.ok && identity.data.id === room.owner;
  const [files, taskRead, visibility] = await Promise.all([
    gatewayQuery<FilePage>(`/api/v1/workspaces/${encodeURIComponent(id)}/files`),
    // Only those who attach files need a list to choose from. Anyone else reads tasks only to name what's attached.
    canManageAssets ? loadTasks(gatewayQuery, id, "", TASK_PAGES) : null,
    // Visibility answers only the owner and admins, so nobody else spends a call on it.
    canManage ? gatewayQuery<RoomVisibility>(`/api/v1/workspaces/${encodeURIComponent(id)}/visibility`) : null,
  ]);
  const linked = files.ok && files.data.files.some((file) => file.linked_tasks.length > 0);
  const tasks = taskRead ?? (linked ? await loadTasks(gatewayQuery, id, "", TASK_PAGES) : null);
  const taskChoices: TaskChoice[] = tasks?.ok ? tasks.data.tasks.map((task) => ({ id: task.id, title: task.title, status: task.status })) : [];
  const editable = { roomId: id, policyVersion: room.policy_version, canEdit: canManage && !archived, author: briefBy, external };
  return (
    <section className="flex flex-col gap-7">
      <PageHeader title="Brief" description="What this workroom is for. Everyone in it, people and agents, reads the same brief." />
      {identity.ok ? null : <ReadFailure />}
      <div className="grid items-start gap-7 min-[900px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-7">
          <Panel label="Goal and brief" className="flex flex-col gap-5 px-[22px] py-5">
            <GoalEditor {...editable} goal={room.goal ?? null} />
            <BriefBodyEditor {...editable} context={room.context ?? null} viewerName="You" />
            {canManage && archived ? <p className="text-[13px] text-faint">This workroom is archived. Bring it back to change these.</p> : null}
            {canManage && !archived ? <p className="text-[13px] text-faint">Click either part to edit. Markdown works in the brief.</p> : null}
          </Panel>
        </div>
        <div className="flex min-w-0 flex-col gap-7">
          <Panel className="px-[18px] py-4">
            <InputAssets workspace={id} initial={files.ok ? files.data : null} tasks={taskChoices} tasksComplete={tasks?.ok === true && !tasks.data.more} canManage={canManageAssets} archived={archived} />
          </Panel>
          {visibility ? (
            <Group id="brief-visibility" title="Who can see it">
              <Panel className="px-[18px] py-4">{visibility.ok ? <VisibilityControls roomId={id} state={visibility.data} isOwner={isOwner} archived={archived} /> : <ReadFailure />}</Panel>
            </Group>
          ) : null}
        </div>
      </div>
    </section>
  );
}
