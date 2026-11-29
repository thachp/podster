import Link from "next/link";
import { type AgentAuthor } from "@/components/agent-content/agent-content";
import { plainName } from "@/components/agent-content/text";
import { Panel, PageHeader } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { canManageWorkroom, isArchived, loadWorkroom } from "@/lib/workroom";
import type { FilePage } from "@/components/files/model";
import { mayManageAssets } from "@/components/files/model";
import { loadNames, loadTasks, orgRows } from "../tasks/load-tasks";
import { kindOf, nameOf, roleOf, textNameOf, type Room } from "../tasks/task-model";
import { VisibilityControls } from "../settings/visibility-controls";
import type { RoomVisibility } from "../settings/visibility-model";
import { BriefBodyEditor, GoalEditor } from "./brief-editor";
import { InputAssets, type TaskChoice } from "./input-assets";
import { membersOf, relationship, type RoleRead } from "../team/model";

/** Enough tasks to choose from and to name attachments by. Past this, an attachment shows its task's ID. */
const TASK_PAGES = 4;

const STATUS_LABELS: Record<string, string> = { active: "Active", archived: "Archived" };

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
 * the preview-then-confirm flow that was in Workroom Settings; and the way to expected outputs and artifacts, which belong
 * to the brief (decision 272).
 */
export default async function Brief({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [room, identity, roles] = await Promise.all([loadWorkroom(id), getIdentity(), gatewayQuery<RoleRead>(`/api/v1/workspaces/${id}/roles`)]);
  const lead = roles.ok ? roles.data.roles.find((role) => role.is_lead) : undefined;
  const canManage = canManageWorkroom(room);
  const archived = isArchived(room);
  const hasBrief = Boolean(room.goal || room.context);
  // Names are only worth a read when there's a brief to attribute. A failure leaves the ID.
  const names = (hasBrief && room.brief_by) || lead?.holders?.length ? await loadNames(gatewayQuery, orgRows(await getOrganizations())) : {};
  const me = identity.ok ? identity.data.id : "";
  const briefBy: AgentAuthor = room.brief_by ? { name: nameOf(room.brief_by, me, names), kind: kindOf(room.brief_by), viewer: room.brief_by === me } : { name: "Unknown", kind: "person" };
  const external = room.brief_external === true;
  const members = membersOf(room);
  const agents = members.filter((member) => member.kind === "agent").length;
  // A guest's read holds only their own row, so a count would be wrong for them, and an unknown viewer might be a guest.
  const isGuest = identity.ok && members.some((member) => member.principal_id === identity.data.id && member.role === "guest");
  const showCount = identity.ok && !isGuest;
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
            {hasBrief ? <p className="text-[13px] text-faint">The workroom&apos;s owner or an admin wrote this, and the name shown last changed it. It&apos;s information, and it gives no one any permission.</p> : null}
            {canManage && archived ? <p className="text-[13px] text-faint">This workroom is archived. Bring it back to change these.</p> : null}
            {canManage && !archived ? <p className="text-[13px] text-faint">Click either part to edit. Markdown works in the brief.</p> : null}
          </Panel>
          <Group id="brief-outputs" title="Expected outputs and artifacts">
            <Panel className="flex flex-col gap-2 px-[18px] py-4">
              <p className="text-muted-foreground">What this workroom is working toward, and the approved work that made each output Ready.</p>
              <Link href={`/w/${id}/artifacts`} prefetch={false} className="self-start underline underline-offset-2">
                See expected outputs
              </Link>
            </Panel>
          </Group>
          <Group id="brief-about" title="About this workroom">
            <Panel className="px-[18px] py-4">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2.5">
                <dt className="text-muted-foreground">Status</dt>
                <dd>{STATUS_LABELS[room.status] ?? plainName(room.status)}</dd>
                {identity.ok ? (
                  <>
                    <dt className="text-muted-foreground">You are</dt>
                    <dd>{relationship(room, { id: identity.data.id, orgs: identity.data.orgs, adminOrgs: identity.data.admin_orgs })}</dd>
                  </>
                ) : null}
                <dt className="text-muted-foreground">Lead</dt>
                <dd className="min-w-0 break-words">{!roles.ok ? "Couldn't load this." : !lead ? "No lead opening yet." : lead.holders?.length ? lead.holders.map((holder) => textNameOf(holder, me, names)).join(", ") : lead.holders ? `${plainName(lead.title)}: nobody holds it yet` : `${plainName(lead.title)}: ${lead.available ? "available" : "filled"}`}</dd>
                <dt className="text-muted-foreground">Person review</dt>
                <dd>{room.require_person_review ? "Required" : "Not required"}</dd>
                <dt className="text-muted-foreground">Workroom ID</dt>
                <dd className="font-mono text-[12.5px] break-all">{room.id}</dd>
                {!showCount ? null : (
                  <>
                    <dt className="text-muted-foreground">Participants</dt>
                    <dd>
                      {members.length - agents} {members.length - agents === 1 ? "person" : "people"} and {agents} {agents === 1 ? "agent" : "agents"}, plus the owner
                    </dd>
                  </>
                )}
              </dl>
              <Link href={`/w/${id}/team`} prefetch={false} className="mt-3 inline-block underline underline-offset-2">
                {canManage ? "Add agents or invite an organization" : "See who's here"}
              </Link>
            </Panel>
          </Group>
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
