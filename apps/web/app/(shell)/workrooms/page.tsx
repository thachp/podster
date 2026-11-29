import Link from "next/link";
import { plainLine } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { EmptyState, PageHeader, Panel, Row } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { roleLabel } from "../w/[id]/team/model";
import { listedRoles, outputsReady, roleTotal, type WorkroomCard } from "./cards";
import { groupNote, groupRooms, type ListedRoom, type RoomGroup } from "./groups";
import { AdminsOnly, createAccess, type CreateAccess } from "./new/access";

/** A name is data. One with nothing readable left still needs words. */
const named = (name: string) => plainLine(name) || "Unnamed";

function CardDetails({ card }: { card: WorkroomCard }) {
  const goal = card.goal ? plainLine(card.goal) : "";
  const listed = listedRoles(card.roles);
  const outputs = outputsReady(card.outputs);
  return (
    <>
      {goal ? (
        <span className="block break-words">
          <span className="text-faint">Goal: </span>
          {goal}
          {card.goal_cut ? "…" : ""}
        </span>
      ) : null}
      <span className="block">{[roleTotal(card.roles), outputs].filter(Boolean).join(" · ")}</span>
      {listed ? (
        <span className="block break-words">
          <span className="text-faint">Roles: </span>
          {listed}
        </span>
      ) : null}
    </>
  );
}

function RoomRow({ room }: { room: ListedRoom }) {
  return (
    <Row className="flex-wrap items-start">
      <span className="min-w-0 flex-1 basis-60">
        <Link href={`/w/${encodeURIComponent(room.workspace_id)}/overview`} prefetch={false} className="font-semibold break-words text-foreground underline-offset-4 hover:underline">
          {named(room.workspace_name)}
        </Link>
        <span className="mt-0.5 block text-sm text-muted-foreground">{room.card ? <CardDetails card={room.card} /> : "Couldn't load this workroom's goal and roles, or whether another organization owns it."}</span>
      </span>
      <span className="flex flex-wrap items-center gap-3">
        {room.status === "archived" ? <Status meaning="neutral">Archived</Status> : null}
        <span className="text-sm text-muted-foreground">{roleLabel(room.role)}</span>
      </span>
    </Row>
  );
}

/** What goes in an empty group, and Start one only where creating would put the room in this organization. */
function EmptyGroup({ group, current, access }: { group: Extract<RoomGroup, { kind: "org" }>; current: string | null; access: CreateAccess }) {
  const here = group.org.personal ? "Workrooms you start for yourself live here." : "Workrooms this organization owns live here.";
  // A room goes to the organization the person is acting in, so Start one is offered only for that one.
  const canStart = group.org.id === current && access.state !== "refused";
  const elsewhere = group.org.role === "admin" && group.org.id !== current;
  return (
    <EmptyState
      action={
        canStart ? (
          <Button kind="plain" asChild>
            <Link href="/workrooms/new" prefetch={false}>
              Start one
            </Link>
          </Button>
        ) : null
      }
    >
      <p>No workrooms here yet. {here}</p>
      {elsewhere ? <p className="mt-1 text-sm">Switch to it from your account menu to start one here.</p> : null}
      {group.org.role !== "admin" ? <p className="mt-1 text-sm">Its admins can start one and add you.</p> : null}
    </EmptyState>
  );
}

function Group({ group, current, access }: { group: RoomGroup; current: string | null; access: CreateAccess }) {
  const title = group.kind === "org" ? (group.org.personal ? "Personal" : named(group.org.name)) : group.kind === "external" ? "Other organizations" : "Other workrooms";
  const id = `group-${group.kind === "org" ? group.org.id : group.kind}`;
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <h2 id={id} className="min-w-0 flex-1 text-[13px] font-semibold break-words">
          {title} <span className="font-normal text-faint">· {groupNote(group)}</span>
        </h2>
        {group.kind === "org" && group.org.role === "admin" ? (
          <Link href={`/settings/organization?org=${encodeURIComponent(group.org.id)}`} prefetch={false} aria-label={`Settings for ${title}`} className="text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground">
            Settings
          </Link>
        ) : null}
      </div>
      {group.rooms.length > 0 ? (
        <Panel>
          {group.rooms.map((room) => (
            <RoomRow key={room.workspace_id} room={room} />
          ))}
        </Panel>
      ) : group.kind === "org" ? (
        <EmptyGroup group={group} current={current} access={access} />
      ) : null}
    </section>
  );
}

/**
 * Your workrooms (DEMO-TO-WEB.md slice 12, after `apps/demo`'s `rooms()` at `efda2c06`): grouped by the organization each
 * room counts under, Personal first, with the viewer's role in each. Reads: the shell's identity and organizations, and one
 * page of cards. Grouping only arranges what the server returned; each room still decides what it shows.
 */
export default async function YourWorkrooms({ searchParams }: { searchParams?: Promise<{ offset?: string }> } = {}) {
  const offset = (await searchParams)?.offset;
  const read = `/api/v1/workspaces/cards${offset ? `?${new URLSearchParams({ offset })}` : ""}`;
  const [rooms, identity, organizations] = await Promise.all([gatewayQuery<{ workspaces: ListedRoom[]; next_offset?: number }>(read), getIdentity(), getOrganizations()]);
  const access = createAccess(identity, organizations);
  const current = identity.ok ? identity.data.org_id : null;
  // Rows come off a page after it's cut, so empty groups mean something only on a first page with nothing after it.
  const firstPageIsAll = rooms.ok && !(Number(offset) > 0) && !rooms.data.next_offset;
  const groups = rooms.ok ? groupRooms(rooms.data.workspaces, organizations.ok ? organizations.data.organizations : [], !firstPageIsAll) : [];
  return (
    <section className="flex max-w-[860px] flex-col gap-7">
      <PageHeader
        title="Your workrooms"
        description="Grouped by who owns them."
        actions={
          access.state === "refused" ? null : (
            <Button asChild>
              <Link href="/workrooms/new" prefetch={false}>
                Start a workroom
              </Link>
            </Button>
          )
        }
      />
      {access.state === "refused" ? <AdminsOnly organization={access.organization} adminOf={access.adminOf} /> : null}
      {/* Without the organizations, rooms can't be grouped and an empty list would look like no organizations at all. */}
      {!rooms.ok || !organizations.ok ? <ReadFailure /> : null}
      {rooms.ok && rooms.data.workspaces.length === 0 && !firstPageIsAll ? <p className="text-muted-foreground">No workrooms to show on this page.</p> : null}
      {groups.map((group) => (
        <Group key={group.kind === "org" ? group.org.id : group.kind} group={group} current={current} access={access} />
      ))}
      {rooms.ok && rooms.data.next_offset ? (
        <Link href={`/workrooms?offset=${rooms.data.next_offset}`} prefetch={false} className="inline-flex min-h-6 items-center text-sm underline underline-offset-4">
          More workrooms
        </Link>
      ) : null}
      <p className="text-sm text-faint">
        A new workroom can take a moment to appear here. Need a separate space for a team or a client?{" "}
        <Link href="/organizations/new" prefetch={false} className="text-muted-foreground underline underline-offset-4 hover:text-foreground">
          Create an organization
        </Link>
      </p>
    </section>
  );
}
