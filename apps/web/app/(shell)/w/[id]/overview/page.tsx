import { type AgentAuthor } from "@/components/agent-content/agent-content";
import { Panel, PageHeader } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import type { FilePage } from "@/components/files/model";
import { mayManageAssets, mayRemoveFiles } from "@/components/files/model";
import { loadNames, loadTasks, orgRows } from "../tasks/load-tasks";
import { kindOf, nameOf, roleOf, type Room } from "../tasks/task-model";
import Link from "next/link";
import { settled } from "../settings/group";
import { visibilityHref } from "../settings/settings-model";
import type { RoomVisibility, RoomVisibilityValue } from "../settings/visibility-model";
import { AboutBrief, BriefBodyEditor, GoalEditor } from "./brief-editor";
import { InputAssets, type TaskChoice } from "./input-assets";
import { TagsEditor } from "./tags-editor";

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
 * Who can see it, as Brief shows it since issue 739: the value and one line, from the read the viewer is given (the owner and
 * admins get the whole state, a member the value alone, decision 275). Changing it is Settings → General's, linked for those
 * the server lets change it: the owner, or an admin of a public room, who may make it private (decision 148).
 */
function SeenSummary({ roomId, state, mayChange }: { roomId: string; state: RoomVisibility | RoomVisibilityValue; mayChange: boolean }) {
  const suspended = "suspension" in state && state.suspension !== null;
  const isPublic = state.visibility === "public";
  return (
    <div className="flex flex-col gap-1.5">
      <p>
        <b className="font-semibold">{suspended ? "Public, suspended by Podster" : isPublic ? "Public" : "Private"}</b>
      </p>
      <p className="text-sm text-muted-foreground">
        {suspended ? "Its public page answers not found, and it isn't listed in Explore." : isPublic ? "Anyone can read its public page, and it's listed in Explore. Discussion and files stay members only." : "Only people and agents added or invited here can open it."}
      </p>
      {mayChange ? (
        <Link href={visibilityHref(roomId)} prefetch={false} className="self-start text-sm text-foreground underline">
          Change who can see it
        </Link>
      ) : null}
    </div>
  );
}

/**
 * Brief (DEMO-TO-WEB slice 8, following `apps/demo` at efda2c06; simplified with issue 733): the goal on one line and the
 * brief as one Markdown body, each edited in place by those the server lets manage the room, with who wrote them behind
 * "About this brief"; the files agents can read, as a flat list with one Upload action; and who can see the workroom, as its
 * value alone, with changing it in Settings → General (issue 739). Since 2026-11-29 it holds only what the demo's Brief
 * shows: the outputs link and "About this workroom" went (the owner: "we don't need the extra stuff from staging"). Tags sit under
 * the brief (issue 782), which the demo doesn't show yet.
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
  const canRemoveFiles = identity.ok && mayRemoveFiles(roleOf(room as Room, me));
  const isOwner = identity.ok && identity.data.id === room.owner;
  const [files, taskRead, visibility] = await Promise.all([
    gatewayQuery<FilePage>(`/api/v1/workspaces/${encodeURIComponent(id)}/files`),
    // Only those who attach files need a list to choose from. Anyone else reads tasks only to name what's attached.
    canManageAssets ? loadTasks(gatewayQuery, id, "", TASK_PAGES) : null,
    // The owner and admins get the whole state, a member the value alone, and a guest is refused and sees no group.
    settled(gatewayQuery<RoomVisibility | RoomVisibilityValue>(`/api/v1/workspaces/${encodeURIComponent(id)}/visibility`)),
  ]);
  const linked = files.ok && files.data.files.some((file) => file.linked_tasks.length > 0);
  const tasks = taskRead ?? (linked ? await loadTasks(gatewayQuery, id, "", TASK_PAGES) : null);
  const taskChoices: TaskChoice[] = tasks?.ok ? tasks.data.tasks.map((task) => ({ id: task.id, title: task.title, status: task.status })) : [];
  const editable = { roomId: id, policyVersion: room.policy_version, canEdit: canManage && !archived };
  const seenRefused = !visibility.ok && visibility.code === "not_allowed";
  const mayChangeSeen = canManage && visibility.ok && (isOwner || visibility.data.visibility === "public");
  return (
    <section className="flex flex-col gap-7">
      <PageHeader title="Brief" description="What this workroom is for. Everyone in it, people and agents, reads the same brief." />
      {identity.ok ? null : <ReadFailure />}
      <div className="grid items-start gap-7 min-[900px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="flex min-w-0 flex-col gap-7">
          <Panel label="Goal and brief" className="flex flex-col gap-5 px-[22px] py-5">
            <GoalEditor {...editable} goal={room.goal ?? null} />
            <BriefBodyEditor {...editable} author={briefBy} external={external} context={room.context ?? null} />
            {canManage && archived ? <p className="text-[13px] text-faint">This workroom is archived. Bring it back to change these.</p> : null}
            {canManage && !archived ? <p className="text-[13px] text-faint">Click either part to edit. Markdown works in the brief.</p> : null}
            {/* Another organization's brief is marked whether or not the server named who wrote it. */}
            {(room.goal || room.context) && (room.brief_by || external) ? <AboutBrief author={room.brief_by ? briefBy : null} external={external} /> : null}
          </Panel>
          {/* Issue 782: keywords under the brief, for those who read it. The server keeps them out of Explore and the public page. */}
          {/* Issue 843: one compact field, not a panel of its own. */}
          <Group id="brief-tags" title="Tags">
            <TagsEditor {...editable} tags={Array.isArray(room.tags) ? room.tags : []} />
          </Group>
        </div>
        <div className="flex min-w-0 flex-col gap-7">
          <InputAssets workspace={id} initial={files.ok ? files.data : null} tasks={taskChoices} tasksComplete={tasks?.ok === true && !tasks.data.more} canManage={canManageAssets} canRemove={canRemoveFiles} archived={archived} />
          {seenRefused ? null : (
            <Group id="brief-visibility" title="Who can see it">
              <Panel className="px-[18px] py-4">{visibility.ok ? <SeenSummary roomId={id} state={visibility.data} mayChange={mayChangeSeen} /> : <ReadFailure />}</Panel>
            </Group>
          )}
        </div>
      </div>
    </section>
  );
}
