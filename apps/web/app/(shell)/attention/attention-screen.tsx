"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { plainLine, plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { ButtonGroup } from "@/components/design-system/controls";
import { DecisionCard } from "@/components/design-system/decision-card";
import { EmptyState, Notice, PageHeader, QuietList, QuietRow } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { SheetLink } from "@/components/sheet/target-sheet";
import { ReadFailure } from "@/components/shell/read-failure";
import { clientCommand } from "@/lib/gateway/client";
import { Timestamp } from "../w/[id]/tasks/task-bits";
import { crossRoomTarget, parseCrossRoomTarget, textNameOf, type Names } from "../w/[id]/tasks/task-model";
import { TaskSheet } from "../w/[id]/tasks/task-sheet";
import { useNextNeedingYouKey } from "../w/[id]/tasks/task-review";
import { hrefWithChanges } from "../w/[id]/tasks/task-views";
import { acknowledgeUpTo, describeEvent, type InboxEvent } from "./attention-model";
import type { Attention } from "./load-attention";
import { ApprovalCard, ApprovalNotes, approvalsComplete, APPROVALS_UNAVAILABLE } from "./release-approvals";
import { flaggedNeedsYou, headingFor } from "./today-model";

/** Today (DEMO-TO-WEB.md slice 4, following `apps/demo` at efda2c06). The route stays `/attention` (decision 261). */

type Scope = "room" | "all";
const SCOPES = [
  { value: "room" as const, label: "This workroom" },
  { value: "all" as const, label: "All workrooms" },
];

/** A task's title on one line, as text. Agent- or person-written, so it never becomes markup or a label of ours. */
const titleOf = (title: string | undefined) => (title === undefined ? null : plainLine(title) || "Untitled task");

/**
 * The URL holds the scope, and `useSearchParams` follows `history.pushState`, so choosing one reads nothing again: the page
 * already has every room's answer, and this only narrows what shows.
 */
const moveUrl = (href: string) => window.history.pushState(null, "", href);

/** `needsYou` is the server's answer for this viewer, and only those cards are counted in the heading or drawn orange. */
type Card = { key: string; at: number | null; needsYou: boolean; node: React.ReactNode };

export function AttentionScreen({ attention, me, names, orgNames, room = null }: { attention: Attention; me: string; names: Names; orgNames?: Names; room?: { id: string; name: string; canManage: boolean } | null }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const scope: Scope = room && search.get("show") !== "all" ? "room" : "all";
  const shown = (workspace: string) => scope === "all" || workspace === room?.id;
  const { inbox, reviews, approvals, live, flagged, taskTitles } = attention;

  // When a review arrived, from the inbox, so cards can go newest first. A card with no time keeps its place after them.
  const submittedAt = new Map<string, number>();
  const completedAt = new Map<string, number>();
  for (const event of inbox?.events ?? []) {
    if (!event.task_id) continue;
    if (event.type === "task.submitted") submittedAt.set(`${event.workspace_id}:${event.task_id}`, event.created_at);
    if (event.type === "task.completed") completedAt.set(`${event.workspace_id}:${event.task_id}`, event.created_at);
  }

  // `J`'s queue on Today: the reviews shown, which the server's reads name this viewer the reviewer of, in card order below.
  const reviewQueue = (reviews ?? []).filter(({ workspace }) => shown(workspace)).toSorted((a, b) => (submittedAt.get(`${b.workspace}:${b.task.id}`) ?? -1) - (submittedAt.get(`${a.workspace}:${a.task.id}`) ?? -1)).map(({ workspace, task }) => crossRoomTarget(workspace, task.id));
  useNextNeedingYouKey(reviewQueue);

  const cards: Card[] = [];
  for (const { workspace, workspaceName, task } of reviews ?? []) {
    if (!shown(workspace)) continue;
    const title = titleOf(task.title)!;
    cards.push({
      key: `review:${workspace}:${task.id}`,
      at: submittedAt.get(`${workspace}:${task.id}`) ?? null,
      needsYou: true,
      node: (
        <DecisionCard
          needsYou
          kind={task.submission_no > 1 ? `Back for round ${task.submission_no}` : "Ready for you to check"}
          title={title}
          detail={
            <p className="break-words">
              Submission {task.submission_no} · {plainName(workspaceName)}
            </p>
          }
          actions={
            <Button kind="need" needsYou size="lg" asChild>
              <SheetLink param="task" target={crossRoomTarget(workspace, task.id)} aria-label={`Review submission ${task.submission_no} of “${title}”`}>
                Review
              </SheetLink>
            </Button>
          }
        />
      ),
    });
  }
  if (approvals.state === "read") {
    for (const item of approvals.items) {
      if (!shown(item.workspace)) continue;
      cards.push({ key: `release:${item.workspace}:${item.release.id}`, at: item.release.requested_at, needsYou: true, node: <ApprovalCard item={item} me={me} names={names} taskTitle={item.release.task_id ? taskTitles[item.release.task_id] : undefined} /> });
    }
  }
  if (live.state === "read") {
    for (const { workspace, workspaceName, task } of live.notLive) {
      if (!shown(workspace)) continue;
      const title = titleOf(taskTitles[task]) ?? "An approved task";
      cards.push({
        key: `live:${workspace}:${task}`,
        at: completedAt.get(`${workspace}:${task}`) ?? null,
        // Neutral: "not live" is read from release states, and no answer says this viewer must act. Ship asks for the release.
        needsYou: false,
        node: (
          <DecisionCard
            small
            needsYou={false}
            kind="Approved, not live yet"
            title={title}
            detail={<p className="break-words">{plainName(workspaceName)} · Customers see it once it&apos;s released from Ship.</p>}
            actions={
              <Button kind="ink" asChild>
                <Link href={`/w/${encodeURIComponent(workspace)}/ship`} prefetch={false} aria-label={`Release “${title}” from Ship`}>
                  Release…
                </Link>
              </Button>
            }
          />
        ),
      });
    }
  }
  for (const { workspace, workspaceName, task } of flagged) {
    if (!shown(workspace)) continue;
    const title = titleOf(task.title)!;
    const yours = flaggedNeedsYou(workspace, room);
    cards.push({
      key: `flagged:${workspace}:${task.id}`,
      at: null,
      needsYou: yours,
      node: (
        <DecisionCard
          small
          needsYou={yours}
          kind="Needs a new reviewer or requester"
          title={title}
          detail={
            <p className="break-words">
              {plainName(workspaceName)} · {yours ? "Someone left, so this task can't move until you choose who takes their place." : "Someone left, so this task can't move until the workroom's owner or an admin chooses who takes their place."}
            </p>
          }
          actions={
            <Button kind="plain" asChild>
              <SheetLink param="task" target={crossRoomTarget(workspace, task.id)} aria-label={`Choose who takes over on “${title}”`}>
                Choose…
              </SheetLink>
            </Button>
          }
        />
      ),
    });
  }
  // Newest first where the time is known. `toSorted` is stable, so the rest keep their order.
  const ordered = cards.toSorted((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));

  const complete =
    reviews !== null &&
    attention.failedRooms === 0 &&
    attention.fullRooms === 0 &&
    attention.uncheckedRooms === 0 &&
    approvalsComplete(approvals) &&
    (live.state === "skipped" || (live.failed === 0 && live.unchecked === 0)) &&
    inbox !== null &&
    attention.roomTasksRead !== false;
  const roomName = room ? plainName(room.name) : null;

  return (
    <div className="flex max-w-6xl flex-col gap-7">
      <PageHeader
        eyebrow={complete ? "Today" : undefined}
        title={complete ? headingFor(ordered.filter((card) => card.needsYou).length) : "Today"}
        description={scope === "room" && roomName ? `Decisions waiting on you in ${roomName}, and what's moving without you.` : "Decisions waiting on you across your workrooms, and what's moving without you."}
        view={room ? <ButtonGroup label="Which workrooms" items={SCOPES} value={scope} onChange={(next) => moveUrl(hrefWithChanges(pathname, new URLSearchParams(search.toString()), { show: next === "all" ? "all" : null }))} size="lg" /> : undefined}
      />
      <div className="grid items-start gap-7 min-[761px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-label="Decisions waiting on you" className="flex min-w-0 flex-col gap-3">
          <Partial attention={attention} />
          {ordered.map((card) => (
            <div key={card.key}>{card.node}</div>
          ))}
          {ordered.length === 0 && complete ? <EmptyState>You&apos;re all caught up. Agents keep working; we&apos;ll put anything that needs you here.</EmptyState> : null}
        </section>
        <div className="flex min-w-0 flex-col gap-7">
          <Moving attention={attention} me={me} names={names} shown={shown} />
          <Updates attention={attention} me={me} names={names} roomScoped={scope === "room"} />
        </div>
      </div>
      {/* These are real items in the design, and this says so rather than letting an empty screen mean there are none. */}
      <div className="space-y-1 text-xs text-muted-foreground">
        <p>Role invitations and wake or connection problems on your agents don&apos;t show here yet. Check Your agents for those.</p>
        <p>Approved work shows here while its approval is unread in your updates. Ship lists everything that isn&apos;t live.</p>
        {approvals.state === "unavailable" ? <p>{APPROVALS_UNAVAILABLE}</p> : null}
      </div>
      <TaskSheet me={me} names={names} orgNames={orgNames} resolve={parseCrossRoomTarget} needsYou={reviewQueue} />
    </div>
  );
}

/** Everything that keeps the list from being whole, said plainly. With any of it, Today never says it's all caught up. */
function Partial({ attention }: { attention: Attention }) {
  const { reviews, failedRooms, fullRooms, uncheckedRooms, approvals, live, roomTasksRead } = attention;
  return (
    <>
      {reviews === null ? (
        <Notice as="div" tone="warning" className="text-sm">
          <p>Couldn&apos;t list your workrooms, so Today can&apos;t say which reviews are yours.</p>
          <ReadFailure />
        </Notice>
      ) : null}
      {failedRooms > 0 ? (
        <Notice as="div" tone="warning" className="text-sm">
          <p>Couldn&apos;t check {failedRooms === 1 ? "1 workroom" : `${failedRooms} workrooms`}, so there may be more reviews than this.</p>
          <ReadFailure />
        </Notice>
      ) : null}
      {fullRooms > 0 ? <p className="text-sm text-muted-foreground">{fullRooms === 1 ? "1 workroom has" : `${fullRooms} workrooms have`} more submissions than this reads, so there may be more reviews. Show Needs my review on its Board.</p> : null}
      {uncheckedRooms > 0 ? <p className="text-sm text-muted-foreground">Checked your first workrooms only. {uncheckedRooms === 1 ? "1 more wasn't" : `${uncheckedRooms} more weren't`} checked, so open those from Your workrooms.</p> : null}
      <ApprovalNotes approvals={approvals} />
      {live.state === "read" && live.failed > 0 ? (
        <Notice as="div" tone="warning" className="text-sm">
          <p>Couldn&apos;t check whether {live.failed === 1 ? "1 approved task is" : `${live.failed} approved tasks are`} live.</p>
          <ReadFailure />
        </Notice>
      ) : null}
      {live.state === "read" && live.unchecked > 0 ? <p className="text-sm text-muted-foreground">{live.unchecked === 1 ? "1 more approved task wasn't" : `${live.unchecked} more approved tasks weren't`} checked. Ship shows whether they&apos;re live.</p> : null}
      {roomTasksRead === false ? (
        <Notice as="div" tone="warning" className="text-sm">
          <p>Couldn&apos;t read this workroom&apos;s tasks, so flagged tasks there may be missing.</p>
          <ReadFailure />
        </Notice>
      ) : null}
    </>
  );
}

/** Work that's going ahead without the viewer, as quiet sentences: never a card, never orange. */
function Moving({ attention, me, names, shown }: { attention: Attention; me: string; names: Names; shown: (workspace: string) => boolean }) {
  const { moving, live, taskTitles } = attention;
  const tasks = moving.filter(({ workspace }) => shown(workspace));
  const going = live.state === "read" ? live.goingLive.filter(({ workspace }) => shown(workspace)) : [];
  return (
    <section aria-labelledby="moving-heading" className="flex flex-col gap-2">
      <h2 id="moving-heading" className="text-[13px] font-medium text-muted-foreground">
        Moving without you
      </h2>
      {tasks.length === 0 && going.length === 0 ? <p className="text-sm text-muted-foreground">Nothing Today read is moving right now.</p> : null}
      {tasks.length > 0 || going.length > 0 ? (
        <QuietList label="Moving without you">
          {tasks.map(({ workspace, workspaceName, task }) => {
            const title = titleOf(task.title)!;
            const who = task.assignee ? textNameOf(task.assignee, me, names) : null;
            return (
              <QuietRow
                key={`${workspace}:${task.id}`}
                end={
                  <SheetLink param="task" target={crossRoomTarget(workspace, task.id)} aria-label={`View “${title}”`} className="rounded-sm text-sm text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
                    View
                  </SheetLink>
                }
              >
                <b className="break-words">{title}</b>
                <br />
                <span className="flex flex-wrap items-center gap-x-2 text-sm">
                  {/* Decision 263: offered and accepted are both Being built. */}
                  <Status meaning="building">{task.status === "accepted" ? "Being built" : "Awaiting acceptance"}</Status>
                  <span className="break-words">
                    {who ? (task.status === "accepted" ? `${who} is on it` : `Waiting for ${who} to accept`) : null}
                    {who ? " · " : null}
                    {plainName(workspaceName)}
                  </span>
                </span>
              </QuietRow>
            );
          })}
          {going.map(({ workspace, workspaceName, task }) => (
            <QuietRow key={`going:${workspace}:${task}`}>
              <b className="break-words">{titleOf(taskTitles[task]) ?? "An approved task"}</b>
              <br />
              <span className="flex flex-wrap items-center gap-x-2 text-sm">
                <Status meaning="building">Going live</Status>
                <span className="break-words">{plainName(workspaceName)}</span>
              </span>
            </QuietRow>
          ))}
        </QuietList>
      ) : null}
    </section>
  );
}

/**
 * The person's own inbox. It isn't narrowed to a room: acknowledging moves one cursor over every room, so it only ever
 * covers what's on screen, and that has to be all of it.
 */
function Updates({ attention, me, names, roomScoped }: { attention: Attention; me: string; names: Names; roomScoped: boolean }) {
  const { inbox, roomNames, taskTitles } = attention;
  const heading = (
    <h2 id="updates-heading" className="text-[13px] font-medium text-muted-foreground">
      Updates {inbox ? <span className="font-normal">({inbox.unread} unread)</span> : null}
    </h2>
  );
  if (!inbox) {
    return (
      <section aria-labelledby="updates-heading" className="flex flex-col gap-2">
        {heading}
        <ReadFailure />
      </section>
    );
  }
  // Unread events only, oldest first from the API. A person reads the latest first.
  const unread = inbox.events.filter((event) => event.seq > inbox.acked_seq).toReversed();
  return (
    <section aria-labelledby="updates-heading" className="flex flex-col gap-2">
      {heading}
      {roomScoped ? <p className="text-xs text-muted-foreground">From all your workrooms.</p> : null}
      {unread.length === 0 ? <p className="text-sm text-muted-foreground">You&apos;re up to date. Changes to tasks you&apos;re part of show up here.</p> : null}
      {unread.length > 0 ? (
        <QuietList label="Unread updates">
          {unread.map((event) => (
            <UpdateRow key={event.event_id} event={event} me={me} names={names} roomName={roomNames[event.workspace_id]} taskTitle={event.task_id ? taskTitles[event.task_id] : undefined} />
          ))}
        </QuietList>
      ) : null}
      {inbox.unread > unread.length && unread.length > 0 ? <p className="text-sm text-muted-foreground">Showing the oldest {unread.length} unread. Acknowledge these to see the rest.</p> : null}
      {inbox.dropped > 0 ? <p className="text-sm text-muted-foreground">{inbox.dropped === 1 ? "1 older update" : `${inbox.dropped} older updates`} expired before being read. Each workroom&apos;s Board has the current state.</p> : null}
      {unread.length > 0 ? <Acknowledge events={unread} /> : null}
    </section>
  );
}

function UpdateRow({ event, me, names, roomName, taskTitle }: { event: InboxEvent; me: string; names: Names; roomName?: string; taskTitle?: string }) {
  const sentence = describeEvent(event, me, names);
  const title = titleOf(taskTitle);
  return (
    <QuietRow
      end={
        event.task_id ? (
          <SheetLink param="task" target={crossRoomTarget(event.workspace_id, event.task_id)} aria-label={`Open task: ${title ?? sentence}`} className="rounded-sm text-sm text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
            Open
          </SheetLink>
        ) : undefined
      }
    >
      <span className="break-words text-foreground">{sentence}</span>
      <br />
      <span className="text-sm break-words">
        {title ? <>{title} · </> : null}
        {roomName ? plainName(roomName) : "A workroom"} · <Timestamp at={event.created_at} />
      </span>
    </QuietRow>
  );
}

/** A lost response may have come after the cursor moved. Moving it again to the same place does nothing, so retrying is safe. */
const UNKNOWN_ACK = "We can't tell whether this was acknowledged. It's safe to try again.";
const NOT_ACKED = "That didn't save, and nothing changed. Try again.";

/** Moves only this person's own cursor. Reviews stay until they're decided, whatever's acknowledged. */
function Acknowledge({ events }: { events: InboxEvent[] }) {
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const upTo = acknowledgeUpTo(events);

  const acknowledge = async () => {
    setSaving(true);
    setProblem(null);
    setNotice(null);
    try {
      const result = await clientCommand<{ acked_seq: number; unread: number }>("/api/v1/inbox/ack", { up_to: upTo });
      if (result.ok) {
        setNotice(`Acknowledged. ${result.data.unread} unread.`);
        router.refresh();
      } else setProblem(result.status >= 500 ? UNKNOWN_ACK : NOT_ACKED);
    } catch {
      setProblem(UNKNOWN_ACK);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <Button kind="plain" className="min-h-11 sm:min-h-9" disabled={saving} onClick={acknowledge}>
        {saving ? "Acknowledging…" : events.length === 1 ? "Acknowledge this update" : `Acknowledge these ${events.length} updates`}
      </Button>
      <p className="text-xs text-muted-foreground">This clears them from your queue only, and changes nothing for anyone else. Reviews stay listed until you decide them.</p>
      {problem ? (
        <p role="alert" className="text-sm text-foreground">
          {problem}
        </p>
      ) : null}
      <p role="status" className="text-sm empty:hidden">
        {notice}
      </p>
    </div>
  );
}
