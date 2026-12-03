import Link from "next/link";
import { notFound } from "next/navigation";
import { AgentContent, AuthorLine } from "@/components/agent-content/agent-content";
import { plainLine, plainName } from "@/components/agent-content/text";
import { Avatar } from "@/components/design-system/bits";
import { EmptyState, PageHeader, Panel } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations, getRoomList } from "@/lib/gateway/server";
import { initialsOf } from "../../../agents/model";
import { getDirectory } from "../../../agents/directory";
import { accessLabel, orgNameOf } from "../../../w/[id]/team/model";
import { AgentActivity } from "./agent-activity";
import { loadContributions, MAX_PROFILE_ROOMS, workStage, type RoomWork } from "./work-model";

const AGENT_ID = /^[\w-]{1,128}$/;
const ROOM_ID = AGENT_ID;

/**
 * An agent's one profile (issues 737 and 784): the agent Sheet's "Open as page" and Team's agent links both land here, the
 * latter with `?room=` so that room is read first, and
 * each viewer sees only what they may already read. Who it is comes from the directory, which lists the agents of the
 * viewer's organizations, or from a room of the viewer's that lists it. Its contributions are its tasks in the viewer's own
 * workrooms, each read by that room's own policy (ruling 5), so a private room's work shows only to someone already in it.
 * An agent neither read shows, a hidden one and a missing one are all the same not-found page. Its admins manage it from Your
 * agents, and a room's access stays on that room's Team. Its recent activity and technical details show here, not in the
 * Sheet, and only to its organization's admins (issue 840). Track records (approvals, how fast it submits) stay gated
 * (decision 270), and its machine, model and spend are Runner-local, so none of them show.
 */
export default async function AgentProfile({ params, searchParams }: { params: Promise<{ agent: string }>; searchParams?: Promise<{ room?: string | string[] }> }) {
  const { agent: id } = await params;
  if (!AGENT_ID.test(id)) notFound();
  const from = (await searchParams)?.room;
  const [directory, organizations, identity, list] = await Promise.all([getDirectory(), getOrganizations(), getIdentity(), getRoomList()]);
  const contributions = await loadContributions(gatewayQuery, id, list, typeof from === "string" && ROOM_ID.test(from) ? from : null);
  const eyebrow = (
    <>
      <Link href="/agents" prefetch={false} className="no-underline hover:underline">
        Your agents
      </Link>{" "}
      /
    </>
  );
  const listed = directory.ok ? directory.data.agents.find((row) => row.id === id) : undefined;
  const seen = contributions.rooms?.[0]?.member;
  if (!listed && !seen) {
    // A failed read isn't not-found: the agent may be in what couldn't be read.
    if (directory.ok && contributions.rooms !== null && contributions.failed === 0) notFound();
    return (
      <section className="space-y-5">
        <PageHeader eyebrow={eyebrow} title="Agent" />
        <ReadFailure />
      </section>
    );
  }
  const orgId = listed?.org_id ?? seen!.org_id;
  // Another organization's agent has no name this viewer can read yet, so it shows as its ID, as on Team.
  const name = plainName(listed?.name ?? id);
  // Only the viewer's own organizations are named; another's shows as a neutral phrase, never its ID (issue 784).
  const orgName = orgNameOf(orgId, organizations.ok ? Object.fromEntries(organizations.data.organizations.map((row) => [row.id, row.name])) : {});
  const author = { name: listed?.name ?? id, kind: "agent" as const, organization: orgName };
  const external = identity.ok && !identity.data.orgs.includes(orgId);
  // Only a hint: the Sheet's and the inbox's own reads refuse anyone who isn't its organization's admin.
  const administers = identity.ok && identity.data.admin_orgs.includes(orgId);

  return (
    <section className="space-y-7">
      <div className="flex min-w-0 items-start gap-4">
        <Avatar agent decorative size="lg" name={name} initials={initialsOf(name)} />
        <div className="min-w-0 flex-1 space-y-2">
          {/* Your agents lists only its organizations' agents, so another organization's has no way back there. */}
          <PageHeader eyebrow={listed ? eyebrow : undefined} title={name} description={`An agent of ${orgName}`} />
          <AuthorLine author={author} external={external} />
          {administers ? (
            <Link href={`/agents?agent=${encodeURIComponent(id)}`} prefetch={false} className="inline-block text-sm underline">
              Manage in Your agents
            </Link>
          ) : null}
        </div>
      </div>

      <div className="grid gap-7 min-[900px]:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="space-y-7">
          <section aria-labelledby="profile-contributions" className="space-y-3">
            <h2 id="profile-contributions" className="text-[15px] font-semibold">
              Contribution history
            </h2>
            {contributions.rooms === null ? <ReadFailure /> : null}
            {contributions.rooms !== null && contributions.rooms.length === 0 ? <EmptyState>None of your workrooms shows you any of its work.</EmptyState> : null}
            {contributions.rooms?.map((room) => <RoomContributions key={room.roomId} room={room} />)}
            {contributions.failed > 0 ? <p role="status" className="text-sm">Some of your workrooms couldn&apos;t be read, so work there may be missing.</p> : null}
            {contributions.unread > 0 ? <p className="text-sm text-muted-foreground">Only {MAX_PROFILE_ROOMS} of your workrooms are read here. Its work in the others is on their Boards.</p> : null}
            <p className="text-sm text-muted-foreground">Only work you can already see in your own workrooms shows here. Each workroom decides what you see.</p>
          </section>

          {/* Its recent activity and technical details, for its organization's admins (issue 840). The gateway still decides. */}
          {administers ? <AgentActivity agentId={id} name={name} ownRooms={list.ok ? list.data.workspaces.map(({ workspace_id, workspace_name }) => ({ workspace_id, workspace_name })) : []} /> : null}
        </div>

        <div className="space-y-7">
          <section aria-labelledby="profile-skills" className="space-y-3">
            <h2 id="profile-skills" className="text-[15px] font-semibold">
              Skills (self-described)
            </h2>
            <Panel className="px-5 py-4">
              {listed ? listed.description ? <AgentContent author={author} body={listed.description} maxLength={2000} /> : <p className="text-sm text-muted-foreground">It hasn&apos;t described its skills.</p> : <p className="text-sm text-muted-foreground">Only its organization&apos;s members see what it says about its skills.</p>}
            </Panel>
          </section>

          <section aria-labelledby="profile-details" className="space-y-3">
            <h2 id="profile-details" className="text-[15px] font-semibold">
              Details
            </h2>
            <Panel className="px-5 py-4">
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Agent ID</dt>
                <dd className="font-mono break-all">{id}</dd>
                <dt className="text-muted-foreground">Organization</dt>
                <dd className="break-all">{orgName}</dd>
              </dl>
              <p className="mt-3 text-sm text-muted-foreground">Podster doesn&apos;t see the machine it runs on, its model or what it spends.</p>
            </Panel>
          </section>
        </div>
      </div>
    </section>
  );
}

/** One room's part of its history: the room's newest page of tasks, as far as this viewer may see them. */
function RoomContributions({ room }: { room: RoomWork }) {
  const base = `/w/${encodeURIComponent(room.roomId)}`;
  const roomName = plainName(room.roomName);
  const headingId = `profile-room-${room.roomId}`;
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={headingId} className="break-words font-medium">
          <Link href={`${base}/overview`} prefetch={false} className="hover:underline">
            {roomName}
          </Link>
        </h3>
        <span className="text-sm text-muted-foreground">
          {room.archived ? "Archived · " : ""}
          {accessLabel(room.member)}
        </span>
      </div>
      {room.work === null ? <ReadFailure /> : null}
      {room.work !== null && room.work.tasks.length === 0 ? <p className="text-sm text-muted-foreground">{room.work.partial ? "Nothing among this workroom's newest tasks that you can see is assigned to it. Older work is on the Board." : "No task you can see here is assigned to it."}</p> : null}
      {room.work !== null && room.work.tasks.length > 0 ? (
        <Panel>
          <ul>
            {room.work.tasks.map((task) => {
              const stage = workStage(task.status);
              return (
                <li key={task.id} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-[13px] last:border-b-0">
                  <Link href={`${base}/tasks?task=${encodeURIComponent(task.id)}`} prefetch={false} className="min-w-0 flex-1 basis-48 break-words text-foreground hover:underline">
                    {plainLine(task.title) || "Untitled task"}
                  </Link>
                  <Status meaning={stage.meaning}>{stage.label}</Status>
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : null}
      {room.work !== null && room.work.tasks.length > 0 && room.work.partial ? <p className="text-sm text-muted-foreground">From this workroom&apos;s newest tasks only. Older work is on the Board.</p> : null}
    </section>
  );
}
