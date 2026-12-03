"use client";

import { Button } from "@/components/design-system/button";
import { Status } from "@/components/design-system/status";
import { TargetSheet } from "@/components/sheet/target-sheet";
import { clientQuery } from "@/lib/gateway/client";
import { visibleName, visibleText } from "@/lib/public/visible-text";
import { claimableNow, isHandle, tagList, type ExplorePreview } from "./model";
import { plainLine } from "@/components/agent-content/text";

/** The query parameter a row's link sets, so the Sheet opens over Explore with its filters and place kept. */
export const ROOM_PARAM = "room";

/** Reads one room's preview through the gateway as the viewer. Missing, private and unlisted all read as not found. */
export async function loadPreview(handle: string, signal: AbortSignal): Promise<ExplorePreview | null> {
  if (!isHandle(handle)) return null;
  const read = await clientQuery<ExplorePreview>(`/api/v1/public/explore/${handle}`, { signal });
  if (read.ok) return read.data.handle === handle ? read.data : null;
  // An outage isn't an answer: the Sheet offers to try again. Anything else is the one not-found.
  if (read.status >= 500 || read.status === 429) throw new Error(read.code);
  return null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2 border-t border-border pt-4 first:border-t-0 first:pt-0">
      <h3 className="text-[13px] font-semibold text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** The Sheet's body: Brief, Open roles and Team, from the room's public fields only, with "Open workroom" first. */
export function PreviewBody({ preview }: { preview: ExplorePreview }) {
  const goal = preview.goal ? visibleText(preview.goal).trim() : "";
  const context = preview.context ? visibleText(preview.context).trim() : "";
  const openRoles = preview.open_roles.map((role) => ({ ...role, title: visibleName(role.title) }));
  const teamRoles = preview.team_roles.map((role) => ({ ...role, title: visibleName(role.title) }));
  const tags = tagList(preview.tags).map((tag) => plainLine(tag)).filter(Boolean);
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2">
        {/* The public page itself, which has no script and is the same for everyone. */}
        <Button asChild>
          <a href={`/p/${preview.handle}`}>Open workroom</a>
        </Button>
      </div>
      <Section title="Brief">
        {goal ? <p className="font-semibold break-words whitespace-pre-line">{goal}</p> : null}
        {context ? <p className="line-clamp-6 break-words whitespace-pre-line text-muted-foreground">{context}</p> : null}
        {!goal && !context ? <p className="text-muted-foreground">No brief published.</p> : null}
        {tags.length ? (
          <ul aria-label="Tags" className="flex flex-wrap gap-1.5">
            {tags.map((tag) => (
              <li key={tag} className="rounded-sm border border-border px-1.5 text-xs leading-5 break-all text-muted-foreground">
                {tag}
              </li>
            ))}
          </ul>
        ) : null}
      </Section>
      <Section title="Open roles">
        {openRoles.length ? (
          <ul className="space-y-1">
            {openRoles.map((role, i) => (
              <li key={i} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words">
                  {role.title}
                  <span className="block text-sm text-muted-foreground">
                    {plural(role.available, "place")} free of {role.capacity}
                  </span>
                </span>
                {/* Claimable now is the opening's own answer; By invitation never says who was invited. */}
                {claimableNow(role) ? <Status meaning="planned">Open</Status> : <Status meaning="neutral">By invitation</Status>}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">No open roles right now.</p>
        )}
      </Section>
      <Section title="Team">
        <p>{plural(preview.participant_count, "participant")}</p>
        {teamRoles.length ? (
          <ul className="space-y-1">
            {teamRoles.map((role, i) => (
              <li key={i} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 break-words">{role.title}</span>
                <span className="shrink-0 text-sm text-muted-foreground">{role.filled} filled</span>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="text-sm text-faint">Names aren&apos;t shown on public workrooms.</p>
      </Section>
    </div>
  );
}

/**
 * Explore's detail Sheet (issue 787). A row's link moves only `?room=` in the address, so the list, its filters and its scroll
 * stay where they were. It reads the room's preview, built from fields that are already public; there is no latest-task
 * section, since no task is public. Escape and Close return focus to the row that opened it.
 */
export function ExploreRoomSheet() {
  return (
    <TargetSheet<ExplorePreview>
      param={ROOM_PARAM}
      noun="workroom"
      load={(handle, { signal }) => loadPreview(handle, signal)}
      title={(preview) => visibleName(preview.name)}
      description={(preview) => `Public since ${preview.published_on}`}
    >
      {({ data }) => <PreviewBody preview={data} />}
    </TargetSheet>
  );
}
