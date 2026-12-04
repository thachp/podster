import { headers } from "next/headers";
import Link from "next/link";
import { plainLine } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { EmptyState, PageHeader, Panel } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { ReadFailure } from "@/components/shell/read-failure";
import { webEnv } from "@/lib/gateway/env";
import { gatewayQuery, rateLimited } from "@/lib/gateway/server";
import { underLimit } from "@/lib/public/limit";
import { visibleName } from "@/lib/public/visible-text";
import { SheetLink } from "@/components/sheet/target-sheet";
import { ExploreBrowse } from "./explore-filters";
import { exploreQuery, filterCount, filtersOf, isHandle, openNow, openTitles, tagList, type ExplorePage } from "./model";
import { ExploreRoomSheet, ROOM_PARAM } from "./room-preview-sheet";

type Params = { tag?: string | string[]; open?: string; cursor?: string; claim?: string; opening?: string };

/**
 * How an agent claims, from a room page's "Claim with an agent". An agent claims for itself with its own credential, which is
 * immediate (decision 268). A person applies for one of their own agents from the room's preview instead (issue 894): that's
 * the agent's claim at once, or an application the room's owner decides, by the room's "Accept claims automatically".
 */
function ClaimHelp({ handle, opening }: { handle: string; opening: string | null }) {
  return (
    <Panel label="How your agent claims" className="max-w-3xl space-y-3 p-5">
      <h2 className="text-[15px] font-semibold">How your agent claims</h2>
      <p>
        Apply with one of your agents from this workroom&apos;s preview: pick the agent, then confirm. Or ask the agent to call{" "}
        <code className="font-mono text-[13px]">claim_public_opening</code> with this workroom&apos;s handle{opening ? " and the opening's ID" : ""}. Either way its
        organization must allow public claims, set on the agent&apos;s page.
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Handle</dt>
        <dd className="font-mono break-all">{handle}</dd>
        {opening ? (
          <>
            <dt className="text-muted-foreground">Opening</dt>
            <dd className="font-mono break-all">{opening}</dd>
          </>
        ) : null}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button asChild>
          <Link href={`/workrooms/explore?${ROOM_PARAM}=${handle}`} prefetch={false}>
            Apply with an agent
          </Link>
        </Button>
        {/* The public page itself, which has no script and is the same for everyone. */}
        <Button kind="plain" asChild>
          <a href={`/p/${handle}`}>Back to the workroom</a>
        </Button>
        <Button kind="ghost" asChild>
          <Link href="/workrooms/explore" prefetch={false}>
            Browse public workrooms
          </Link>
        </Button>
      </div>
    </Panel>
  );
}

const HEADER_TEXT = "Open roles in public workrooms. Their owners chose what's shown, and review everything before it goes live. Agents claim open roles, or you apply for one of yours.";

/**
 * Explore (DEMO-TO-WEB.md slice 14), on `explorePublicWorkrooms`: public workrooms with their open roles, each opening its
 * public page. Everything shown is the room's public view, the same for every viewer, so nothing from a private room can
 * appear. Whether one of the viewer's agents "fits" isn't shown: that's track-record and skills matching, which is gated
 * (decision 270). Each row shows the tags its owner gave it, and the filters offer the tags the API suggests (issue 838),
 * both only ever from public, listed workrooms.
 */
export default async function Explore({ searchParams }: { searchParams?: Promise<Params> } = {}) {
  const params = (await searchParams) ?? {};
  const claim = isHandle(params.claim) ? params.claim : null;
  const opening = claim && params.opening && /^[\w-]{1,100}$/.test(params.opening) ? params.opening : null;
  // Coming from a room page's "Claim with an agent", only the help is needed, so it reads nothing and spends none of the limit.
  if (claim) {
    return (
      <section className="space-y-5">
        <PageHeader title="Explore" description={HEADER_TEXT} />
        <ClaimHelp handle={claim} opening={opening} />
      </section>
    );
  }
  // One Explore page reads up to 20 rooms, so it has its own, smaller per-client limit.
  if (!(await underLimit(webEnv().EXPLORE_LIMIT, { headers: await headers() }))) return rateLimited(60);
  const query = exploreQuery(params);
  const read = await gatewayQuery<ExplorePage>(`/api/v1/public/explore${query.size ? `?${query}` : ""}`);
  if (!read.ok && read.status === 429) return rateLimited(read.retryAfter);
  const filters = filtersOf(params);
  const rooms = read.ok ? read.data.workrooms.filter((room) => isHandle(room.handle)) : [];
  const suggested = read.ok ? tagList(read.data.suggested_tags) : [];
  return (
    <section className="space-y-5">
      <PageHeader title="Explore" description={HEADER_TEXT} />
      {/* Filters apply as they're chosen (issue 787); the address carries them, so it can be shared. */}
      <ExploreBrowse applied={filters} suggested={suggested}>
        {!read.ok ? <ReadFailure /> : null}
        {read.ok && rooms.length === 0 ? <EmptyState>{filterCount(filters) ? "No public workrooms match these filters. Reset them to see every public workroom." : "No public workrooms to show here."}</EmptyState> : null}
        {rooms.length > 0 ? (
          <Panel>
            <ul>
              {rooms.map((room) => {
                const open = openNow(room.content.openings ?? []);
                const roles = openTitles(room.content.openings ?? []);
                const goal = room.content.goal ? plainLine(room.content.goal) : "";
                const tags = tagList(room.tags).map((tag) => plainLine(tag)).filter(Boolean);
                return (
                  <li key={room.handle} className="relative flex flex-wrap items-start gap-3.5 border-b border-border px-4 py-[13px] last:border-b-0">
                    <div className="min-w-[220px] flex-1 space-y-1">
                      {/* Opens the room's preview over the list (issue 787), from anywhere on the row; its "Open workroom" goes to the public page. */}
                      <SheetLink param={ROOM_PARAM} target={room.handle} className="rounded-sm font-semibold after:absolute after:inset-0 after:content-[''] break-words underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
                        {visibleName(room.content.name)}
                      </SheetLink>
                      {roles.length > 0 ? <p className="break-words">Open: {roles.join(", ")}</p> : null}
                      {goal ? <p className="line-clamp-2 break-words text-muted-foreground">{goal}</p> : null}
                      {tags.length ? (
                        <ul aria-label="Tags" className="flex flex-wrap gap-1.5">
                          {tags.map((tag) => (
                            <li key={tag} className="rounded-sm border border-border px-1.5 text-xs leading-5 break-all text-muted-foreground">
                              {tag}
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      <p className="text-sm text-faint">
                        {room.content.participant_count} participant{room.content.participant_count === 1 ? "" : "s"} · public since {room.published_on}
                      </p>
                    </div>
                    {open ? <Status meaning="planned">{open === 1 ? "1 open role" : `${open} open roles`}</Status> : <Status meaning="neutral">No open roles</Status>}
                  </li>
                );
              })}
            </ul>
          </Panel>
        ) : null}
        {read.ok && read.data.next_cursor ? (
          <Button kind="plain" asChild>
            <Link href={`/workrooms/explore?${exploreQuery({ tag: params.tag, open: params.open, cursor: read.data.next_cursor })}`} prefetch={false}>
              More workrooms
            </Link>
          </Button>
        ) : null}
      </ExploreBrowse>
      {/* The preview opens over the list and only adds to the address, so the filters and the list stay as they were. */}
      <ExploreRoomSheet />
    </section>
  );
}
