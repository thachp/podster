"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/design-system/button";
import { TargetSheet } from "@/components/sheet/target-sheet";
import { clientQuery } from "@/lib/gateway/client";
import { visibleName, visibleText } from "@/lib/public/visible-text";
import { isHandle, tagList, type ExplorePreview } from "./model";
import { OpenRoles } from "./open-roles";
import { plainLine } from "@/components/agent-content/text";

/** The query parameter a row's link sets, so the preview opens over Explore with its filters and place kept. */
export const ROOM_PARAM = "room";
/**
 * The opening a link means to apply for, beside `room`: the public page's Apply, and sign-in's way back to it (issue 894).
 * It only opens that opening's Apply step, when it's claimable now. Nothing is sent before the viewer confirms.
 */
export const OPENING_PARAM = "opening";

const ROOM_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The signed-in room for a viewer who's already in it, from the preview's `member_workspace_id`, which the room sets only
 * for the caller's own membership. Anything else is no link.
 */
export const memberRoomHref = (preview: Pick<ExplorePreview, "member_workspace_id">) =>
  typeof preview.member_workspace_id === "string" && ROOM_ID.test(preview.member_workspace_id) ? `/w/${encodeURIComponent(preview.member_workspace_id)}` : null;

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

/**
 * The preview's body: Brief, Open roles and Team, from the room's public fields only, then a footer with the public page,
 * and for a viewer already in the room a quiet "Open workroom" beside Close (issue 894).
 */
export function PreviewBody({ preview, refresh, close, applyFor = null }: { preview: ExplorePreview; refresh?: () => void; close?: () => void; applyFor?: string | null }) {
  const goal = preview.goal ? visibleText(preview.goal).trim() : "";
  const context = preview.context ? visibleText(preview.context).trim() : "";
  const teamRoles = preview.team_roles.map((role) => ({ ...role, title: visibleName(role.title) }));
  const tags = tagList(preview.tags).map((tag) => plainLine(tag)).filter(Boolean);
  const memberHref = memberRoomHref(preview);
  return (
    <div className="space-y-5">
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
        {/* Apply (issue 894) lives with the openings it applies to. */}
        <OpenRoles handle={preview.handle} openings={preview.open_roles} onClaimed={refresh} applyFor={applyFor} />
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
      <div className="flex flex-wrap items-center gap-2 border-t border-border pt-4">
        {/* The public page itself, which has no script. */}
        <a href={`/p/${preview.handle}`} className="mr-auto text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          Public page
        </a>
        {memberHref ? (
          <Button kind="ghost" size="sm" asChild>
            <Link href={memberHref} prefetch={false}>
              Open workroom
            </Link>
          </Button>
        ) : null}
        {close ? (
          <Button kind="plain" size="sm" onClick={close}>
            Close
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Explore's room preview (issues 787 and 894), a centred modal as the demo's. A row's link moves only `?room=` in the
 * address, so the list, its filters and its scroll stay where they were. It reads the room's preview, built from fields that
 * are already public; there is no latest-task section, since no task is public. Escape and Close return focus to the row
 * that opened it.
 */
export function ExploreRoomSheet() {
  const search = useSearchParams();
  const opening = search.get(OPENING_PARAM);
  const applyFor = opening && /^[\w-]{1,100}$/.test(opening) ? opening : null;
  return (
    <TargetSheet<ExplorePreview>
      param={ROOM_PARAM}
      layout="modal"
      noun="workroom"
      load={(handle, { signal }) => loadPreview(handle, signal)}
      title={(preview) => visibleName(preview.name)}
      description={(preview) => `Public since ${preview.published_on}`}
    >
      {({ data, refresh, close }) => <PreviewBody preview={data} refresh={refresh} close={close} applyFor={applyFor} />}
    </TargetSheet>
  );
}
