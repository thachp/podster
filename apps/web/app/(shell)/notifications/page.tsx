import Link from "next/link";
import { EmptyState, Notice, PageHeader } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations, getRoomList } from "@/lib/gateway/server";
import { loadNames, orgRows } from "../w/[id]/tasks/load-tasks";
import { textNameOf } from "../w/[id]/tasks/task-model";
import { NotificationsList } from "./notifications-list";
import type { GatewayResult } from "@/lib/gateway/result";
import { beforeOf, emptyOf, hrefOf, MAX_READS, PAGE_SIZE, pagePath, shownItems, viewOf, VIEWS, type NotificationPage, type NotificationView } from "./notifications-model";

export const metadata = { title: "Notifications · Podster" };

type Search = Record<string, string | string[] | undefined>;

/**
 * The person's own notifications (issue 790), from the account menu, as the demo's `mail()` is. Today stays the short
 * briefing and a workroom's History its whole log; this is what was addressed to the person, older items included. The API
 * rechecks each item with its room on every read, so nothing shows from a room they can no longer see.
 */
/**
 * A page of items, read again with its cursor while it comes back short and has one: the API fills pages itself, but stops
 * after a bounded amount of reading, and a short page with a cursor isn't the end. At most `MAX_READS` reads a render.
 */
async function loadPage(view: NotificationView, before: number | null): Promise<GatewayResult<NotificationPage>> {
  const first = await gatewayQuery<NotificationPage>(pagePath(view, before));
  if (!first.ok) return first;
  const page: NotificationPage = { ...first.data, items: [...first.data.items] };
  for (let read = 1; read < MAX_READS && page.items.length < PAGE_SIZE && page.next_before; read += 1) {
    const more = await gatewayQuery<NotificationPage>(pagePath(view, page.next_before));
    if (!more.ok) break;
    page.items.push(...more.data.items);
    page.incomplete ||= more.data.incomplete;
    page.next_before = more.data.next_before;
  }
  return { ...first, data: page };
}

export default async function Notifications({ searchParams }: { searchParams?: Promise<Search> } = {}) {
  const search = (await searchParams) ?? {};
  const view = viewOf(search.view);
  const before = beforeOf(search.before);
  const identity = await getIdentity();
  if (!identity.ok) return <ReadFailure />;
  const [page, rooms, names] = await Promise.all([loadPage(view, before), getRoomList(), getOrganizations().then((orgs) => loadNames(gatewayQuery, orgRows(orgs)))]);
  const roomNames = rooms.ok ? Object.fromEntries(rooms.data.workspaces.map((room) => [room.workspace_id, room.workspace_name])) : {};
  const me = identity.data.id;

  return (
    <section className="flex flex-col gap-6">
      <PageHeader title="Notifications" description="Mentions, review requests and approvals for you. Marking one done only tidies this list: it changes nothing in the workroom." />
      <nav aria-label="Notification views" className="flex gap-2">
        {VIEWS.map((tab) => (
          <Link key={tab.view} href={hrefOf(tab.view)} prefetch={false} aria-current={tab.view === view ? "page" : undefined} className={`rounded-md px-3 py-1.5 text-sm ${tab.view === view ? "bg-sunk font-medium text-foreground" : "text-muted-foreground hover:bg-sunk"}`}>
            {tab.label}
          </Link>
        ))}
      </nav>
      {!page.ok ? (
        <ReadFailure />
      ) : (
        <div className="flex max-w-[760px] flex-col gap-4">
          {page.data.incomplete ? <Notice tone="warning">Some workrooms didn&apos;t answer, so this may not show everything. Reload to try again.</Notice> : null}
          {(() => {
            const shown = shownItems(page.data).map((item) => ({ item, actor: textNameOf(item.actor_id, me, names), room: roomNames[item.workspace_id] ?? "A workroom" }));
            return shown.length ? <NotificationsList shown={shown} /> : <EmptyState>{emptyOf(view)}</EmptyState>;
          })()}
          {page.data.next_before ? (
            <Link href={hrefOf(view, page.data.next_before)} prefetch={false} className="self-start text-sm text-primary underline">
              Older
            </Link>
          ) : null}
          {before !== null ? (
            <Link href={hrefOf(view)} prefetch={false} className="self-start text-sm text-muted-foreground underline">
              Back to the newest
            </Link>
          ) : null}
          <p className="text-sm text-muted-foreground">
            What needs you now is in{" "}
            <Link href="/attention" prefetch={false} className="text-primary underline">
              Today
            </Link>
            , and everything that happened in a workroom is in its History. Podster doesn&apos;t send email yet.
          </p>
        </div>
      )}
    </section>
  );
}
