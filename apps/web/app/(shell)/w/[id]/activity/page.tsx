import Link from "next/link";
import { PageHeader } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { loadWorkroom, type Workroom } from "@/lib/workroom";
import { loadNames, orgNamesOf, orgRows } from "../tasks/load-tasks";
import { ActivityList, type RoomEvent } from "./activity-list";
import { CollaborationView } from "./collaboration-view";
import { HistoryControls } from "./history-controls";
import { historyViewOf, safeId } from "./model";

/**
 * History (DEMO-TO-WEB.md slice 9, following `apps/demo` at efda2c06): what happened, grouped by day, with "Show", and who
 * works with whom as the second layout. Each layout reads only what it shows. Like the demo, it has no Participant or Task
 * filter (owner, 2026-11-29), and it fills the page's width.
 */
export default async function History({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const room = await loadWorkroom(id);
  const view = historyViewOf(query.view);
  if (view === "map") {
    return (
      <section className="flex flex-col gap-6">
        <PageHeader title="History" description="Who works with whom here. Open a line to see what passed between them." view={<HistoryControls view="map" />} />
        {/* Called, not mounted, so the tests that render this page's result render it too. */}
        {await CollaborationView({ id, room })}
      </section>
    );
  }
  return feed(id, room, query);
}

async function feed(id: string, room: Workroom, query: Record<string, string | string[] | undefined>) {
  const before = safeId(query.before);
  const read = new URLSearchParams({ order: "newest", ...(before ? { before } : {}) });
  // Filtered for this viewer by the room itself, and reading it acknowledges nothing.
  const events = await gatewayQuery<{ events: RoomEvent[]; next_before: string | null }>(`/api/v1/workspaces/${id}/activity?${read}`);
  const now = Date.now();
  const [identity, organizations] = await Promise.all([getIdentity(), getOrganizations()]);
  const me = identity.ok ? identity.data.id : "";
  const orgs = orgRows(organizations);
  const orgNames = orgNamesOf(orgs);
  const rows = events.ok ? events.data.events : [];
  // Names only make rows readable, so a failure leaves IDs.
  const names = await loadNames(gatewayQuery, orgs);
  const base = `/w/${id}/activity`;
  return (
    <section className="flex flex-col gap-4">
      <PageHeader title="History" description="Everything that happened here, newest first, as far as you may see it. Days are in UTC. Reading this changes nothing in anyone's inbox." view={<HistoryControls view="list" />} />
      {events.ok ? (
        <>
          {rows.length === 0 ? <p className="text-muted-foreground">{before ? "Nothing before this point." : "Nothing has happened here yet."}</p> : null}
          {/* Keyed on what it was first given, so a new first page never joins pages already held. */}
          <ActivityList
            key={`${id}|${before ?? ""}|${rows[0]?.id ?? ""}|${events.data.next_before ?? ""}`}
            roomId={id}
            filters=""
            first={rows}
            nextBefore={events.data.next_before}
            newest={base}
            fromOlder={before !== null}
            me={me}
            names={names}
            orgNames={orgNames}
            now={now}
          />
        </>
      ) : events.status === 400 ? (
        <p className="text-muted-foreground">
          That page isn't available.{" "}
          <Link href={base} prefetch={false} className="text-primary underline">
            Back to the newest
          </Link>
        </p>
      ) : (
        <ReadFailure />
      )}
    </section>
  );
}
