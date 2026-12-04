import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthorLine } from "@/components/agent-content/agent-content";
import { plainLine, plainName } from "@/components/agent-content/text";
import { Avatar } from "@/components/design-system/bits";
import { EmptyState, PageHeader, Panel } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations, getRoomList, getSession } from "@/lib/gateway/server";
import { initialsOf } from "../../../agents/model";
import { isExternal, orgNameOf, roleLabel, UNNAMED_PERSON } from "../../../w/[id]/team/model";
import { workStage } from "../../agents/[agent]/work-model";
import { loadPersonContributions, MAX_PROFILE_ROOMS, PART_LABELS, PERSON_ID, type PersonRoom } from "./people-model";

const ROOM_ID = /^[\w-]{1,128}$/;

export const metadata = { title: "Profile · Podster" };

/**
 * A person's profile (issue 842). Ruling 15: it's open to the person and to signed-in people who share a workroom with
 * them, and anyone else gets the same not-found page as a person who doesn't exist. Whether they share one comes only from
 * the viewer's own room list and each room's own read, which Rust answers from current membership; the `?room=` a Team
 * link adds only says which room to read first. It shows a display name and initials, never an email, an image or their
 * ID, and only the work each room already shows this viewer. Account settings stay the private place for email and sign-in.
 */
export default async function PersonProfile({ params, searchParams }: { params: Promise<{ person: string }>; searchParams?: Promise<{ room?: string | string[] }> }) {
  const { person } = await params;
  if (!PERSON_ID.test(person)) notFound();
  const from = (await searchParams)?.room;
  const [identity, organizations, list, session] = await Promise.all([getIdentity(), getOrganizations(), getRoomList(), getSession()]);
  const contributions = await loadPersonContributions(gatewayQuery, person, list, typeof from === "string" && ROOM_ID.test(from) ? from : null);
  const self = identity.ok && identity.data.id === person;
  const rooms = contributions.rooms ?? [];
  if (!self && rooms.length === 0) {
    // A failed read isn't not-found: they may share a room that couldn't be read. Either way nothing about them shows.
    if (identity.ok && contributions.rooms !== null && contributions.failed === 0) notFound();
    return (
      <section className="space-y-5">
        <PageHeader title="Profile" />
        <ReadFailure />
      </section>
    );
  }

  const ownName = self && session?.user.name?.trim() ? session.user.name : null;
  const name = plainName(ownName ?? rooms.find((room) => room.name !== null)?.name ?? UNNAMED_PERSON);
  // Only the viewer's own organizations are named; another's is a neutral phrase, never its ID (issue 784).
  const orgId = rooms.find((room) => room.member !== null)?.member?.org_id;
  const orgName = orgId ? orgNameOf(orgId, organizations.ok ? Object.fromEntries(organizations.data.organizations.map((row) => [row.id, row.name])) : {}) : undefined;
  const external = !self && identity.ok && orgId !== undefined && isExternal(orgId, { orgs: identity.data.orgs });
  const anyWork = rooms.some((room) => (room.work !== null && room.work.tasks.length > 0) || room.ideasAccepted.length > 0);

  return (
    <section className="space-y-7">
      <div className="flex min-w-0 items-start gap-4">
        <Avatar decorative size="lg" name={name} initials={initialsOf(name) || "?"} />
        <div className="min-w-0 flex-1 space-y-2">
          <PageHeader title={name} description={self ? "Your profile, as people who share a workroom with you see it." : "A person you share a workroom with."} />
          <AuthorLine author={{ name, kind: "person", organization: orgName, viewer: self }} external={external} />
          {self ? (
            <Link href="/account" prefetch={false} className="inline-block text-sm underline">
              Account settings
            </Link>
          ) : null}
        </div>
      </div>

      <section aria-labelledby="profile-contributions" className="space-y-3">
        <h2 id="profile-contributions" className="text-[15px] font-semibold">
          Contribution history
        </h2>
        {contributions.rooms === null ? <ReadFailure /> : null}
        {contributions.rooms !== null && !anyWork ? <EmptyState>{self ? "No task you can see names you yet." : "No task you can see names them yet."}</EmptyState> : null}
        {rooms.map((room) => (
          <RoomContributions key={room.roomId} room={room} self={self} />
        ))}
        {contributions.failed > 0 ? <p role="status" className="text-sm">Some of your workrooms couldn&apos;t be read, so work there may be missing.</p> : null}
        {contributions.unread > 0 ? <p className="text-sm text-muted-foreground">Only {MAX_PROFILE_ROOMS} of your workrooms are read here. Work in the others is on their Boards.</p> : null}
        <p className="text-sm text-muted-foreground">Only work you can already see in your own workrooms shows here. Each workroom decides what you see. An accepted idea shows that it was accepted, never what it said.</p>
      </section>
    </section>
  );
}

/** One shared room's part of their history: the room's newest page of tasks that name them, as far as this viewer may see them. */
function RoomContributions({ room, self }: { room: PersonRoom; self: boolean }) {
  const base = `/w/${encodeURIComponent(room.roomId)}`;
  const roomName = plainName(room.roomName);
  const headingId = `profile-room-${room.roomId}`;
  const role = room.member ? roleLabel(room.member.role) : "Owner";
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
          {role}
        </span>
      </div>
      {/* Issue 919: that an idea was accepted here, never what it said (the demo's person page). */}
      {room.ideasAccepted.length > 0 ? (
        <Panel>
          <ul aria-label={`Ideas accepted in ${roomName}`}>
            {room.ideasAccepted.map((at, index) => (
              <li key={`${at}-${index}`} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-[13px] last:border-b-0">
                <span aria-hidden className="inline-block size-2 flex-none rounded-full bg-done" />
                <span className="min-w-0 flex-1 basis-48 font-semibold break-words">Idea accepted in {roomName}</span>
                <span className="text-sm text-faint">{new Date(at).toISOString().slice(0, 10)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}
      {room.work === null ? <ReadFailure /> : null}
      {room.work !== null && room.work.tasks.length === 0 && room.ideasAccepted.length === 0 ? <p className="text-sm text-muted-foreground">{room.work.partial ? "Nothing among this workroom's newest tasks that you can see names " + (self ? "you" : "them") + ". Older work is on the Board." : "No task you can see here names " + (self ? "you" : "them") + "."}</p> : null}
      {room.work !== null && room.work.tasks.length > 0 ? (
        <Panel>
          <ul>
            {room.work.tasks.map(({ task, parts }) => {
              const stage = workStage(task.status);
              return (
                <li key={task.id} className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-[13px] last:border-b-0">
                  <Link href={`${base}/tasks?task=${encodeURIComponent(task.id)}`} prefetch={false} className="min-w-0 flex-1 basis-48 break-words text-foreground hover:underline">
                    {plainLine(task.title) || "Untitled task"}
                  </Link>
                  <span className="text-sm text-muted-foreground">{parts.map((part) => PART_LABELS[part]).join(" · ")}</span>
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
