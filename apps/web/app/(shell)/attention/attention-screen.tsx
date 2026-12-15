"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { plainLine, plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { ButtonGroup } from "@/components/design-system/controls";
import { DecisionCard } from "@/components/design-system/decision-card";
import { EmptyState, Notice, PageHeader, QuietList, QuietRow } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { SheetLink } from "@/components/sheet/target-sheet";
import { ReadFailure } from "@/components/shell/read-failure";
import { Timestamp } from "../w/[id]/tasks/task-bits";
import { crossRoomTarget, parseCrossRoomTarget, textNameOf, type Names } from "../w/[id]/tasks/task-model";
import { TaskSheet } from "../w/[id]/tasks/task-sheet";
import { useNextNeedingYouKey } from "../w/[id]/tasks/task-review";
import { hrefWithChanges } from "../w/[id]/tasks/task-views";
import { headlineOf, hrefOf, linkOf, type NotificationItem } from "../notifications/notifications-model";
import type { Attention } from "./load-attention";
import { ApprovalCard, ApprovalNotes, approvalsComplete, APPROVALS_UNAVAILABLE } from "./release-approvals";
import { flaggedNeedsYou, headingFor, paymentCardText, sendersText, UPDATES_SHOWN } from "./today-model";
import { PAYMENT_HEADLINE } from "../notifications/notifications-model";
import { TestModeTag } from "../w/[id]/tasks/task-payment";
import { reviewHref } from "../w/[id]/tasks/task-work-log";
import { RunnerRulesCards, RunnerRulesNotes } from "./runner-rules-cards";
import { rulesCardsOf, siteGroupsOf } from "./runner-rules-today";
import { SiteRequestCards, SiteRequestsLeftOut } from "./site-request-cards";
import { scopeAttention } from "./scope-notes";
import { TestReportCards } from "./test-report-cards";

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

export function AttentionScreen({ attention: everything, me, names, orgNames, room = null }: { attention: Attention; me: string; names: Names; orgNames?: Names; room?: { id: string; name: string; canManage: boolean } | null }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const scope: Scope = room && search.get("show") !== "all" ? "room" : "all";
  // Scoped to a room, what Today couldn't read elsewhere hides nothing shown here, so only this room's gaps are said.
  const { attention, here } = scopeAttention(everything, scope === "room" ? (room?.id ?? null) : null);
  const shown = (workspace: string) => scope === "all" || workspace === room?.id;
  const { inbox, reviews, approvals, live, flagged, taskTitles } = attention;

  // When a review arrived, from the inbox, so cards can go newest first. A card with no time keeps its place after them.
  const submittedAt = new Map<string, number>();
  for (const event of inbox?.events ?? []) {
    if (event.task_id && event.type === "task.submitted") submittedAt.set(`${event.workspace_id}:${event.task_id}`, event.created_at);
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
      // A room with Ship off (issue 891, ruling 40) offers Decline only: approving there is refused `ship_off`.
      const declineOnly = attention.shipOff?.includes(item.workspace) ?? false;
      cards.push({ key: `release:${item.workspace}:${item.release.id}`, at: item.release.requested_at, needsYou: true, node: <ApprovalCard item={item} me={me} names={names} taskTitle={item.release.task_id ? taskTitles[item.release.task_id] : undefined} declineOnly={declineOnly} /> });
    }
  }
  if (live.state === "read") {
    for (const { workspace, workspaceName, task, at } of live.notLive) {
      if (!shown(workspace)) continue;
      const title = titleOf(taskTitles[task]) ?? "An approved task";
      cards.push({
        key: `live:${workspace}:${task}`,
        at,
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
  // A paid task's decisions for its payer (issue 846, slice P9b). The API sends these notices only to the record's payer, and
  // only while they apply, so each is the viewer's. Open only opens the task: nothing here funds or releases.
  for (const card of attention.payments ?? []) {
    const { item } = card;
    if (!shown(item.workspace_id)) continue;
    const title = titleOf(card.title ?? undefined) ?? "A paid task";
    const sentence = paymentCardText(item.kind, { amount: card.amount, assignee: card.assignee ? textNameOf(card.assignee, me, names) : null, payee: card.payee ? textNameOf(card.payee, me, names) : null });
    cards.push({
      key: `payment:${item.workspace_id}:${item.task_id}:${item.kind}`,
      at: item.created_at,
      needsYou: true,
      node: (
        <DecisionCard
          small
          needsYou
          kind={PAYMENT_HEADLINE[item.kind]}
          title={title}
          detail={
            <p className="break-words">
              {plainName(card.workspaceName)} · {sentence} <TestModeTag />
            </p>
          }
          actions={
            <Button kind="ink" asChild>
              <SheetLink param="task" target={crossRoomTarget(item.workspace_id, item.task_id)} aria-label={`Open “${title}”`}>
                Open
              </SheetLink>
            </Button>
          }
        />
      ),
    });
  }
  // A work log to check before it's shared (issue 980), for the person who controls the agent: the demo's card, opening the
  // review page. Nothing here shares or changes it.
  for (const { item, workspaceName, title: taskTitle, reviewer } of attention.workLogs ?? []) {
    if (!shown(item.workspace_id) || !item.task_id) continue;
    const title = titleOf(taskTitle ?? undefined) ?? "A submitted task";
    // The demo's card: the agent is the notice's actor, the one that sent the log; the reviewer, where Today knows them.
    const agent = textNameOf(item.actor_id, me, names);
    const before = reviewer === null ? "anyone else sees it" : reviewer === me ? "you see it" : `${textNameOf(reviewer, me, names)} sees it`;
    cards.push({
      key: `work-log:${item.workspace_id}:${item.task_id}`,
      at: item.created_at,
      needsYou: true,
      node: (
        <DecisionCard
          small
          needsYou
          kind={`${agent} sent a work log · check it before ${before}`}
          title={title}
          detail={
            <p className="break-words">
              {plainName(workspaceName)}. Only you and {agent} can see the draft. It&apos;s erased in 7 days if you don&apos;t share it.
            </p>
          }
          actions={
            <Button kind="need" needsYou asChild>
              <Link href={reviewHref(item.workspace_id, item.task_id)} aria-label={`Review the work log on “${title}”`}>
                Review work log
              </Link>
            </Button>
          }
        />
      ),
    });
  }
  // New ideas in rooms the person triages (ruling 112): the demo's `ideaCard`, one a room, counted. Its room's own read
  // answered it, so it's theirs; Review ideas only opens the room's Ideas page, where every decision is asked again.
  for (const card of attention.ideas ?? []) {
    if (!shown(card.workspace)) continue;
    const first = card.title === null ? "An idea" : plainLine(card.title) || "An idea";
    const others = card.count - 1;
    // With another page unread, how many more isn't known, so it says only that there are more.
    const title = card.more ? `${first} and more` : others > 0 ? `${first} and ${others} more` : first;
    const from = sendersText(card.senders.map((sender) => textNameOf(sender, me, names)));
    cards.push({
      key: `ideas:${card.workspace}`,
      at: card.at,
      needsYou: true,
      node: (
        <DecisionCard
          small
          needsYou
          kind={`Ideas · ${card.count}${card.more ? "+" : ""} new`}
          title={title}
          detail={
            <p className="break-words">
              {plainName(card.workspaceName)} · {from ? `From ${from}. ` : ""}Accept one to put it on the Board.
            </p>
          }
          actions={
            <Button kind="need" needsYou asChild>
              <Link href={`/w/${encodeURIComponent(card.workspace)}/ideas`} prefetch={false} aria-label={`Review ideas in ${plainName(card.workspaceName)}`}>
                Review ideas
              </Link>
            </Button>
          }
        />
      ),
    });
  }
  // Newest first where the time is known. `toSorted` is stable, so the rest keep their order.
  const ordered = cards.toSorted((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity));
  // Runner rules holding the viewer's own agents (issue 1046): first, as the demo puts `rpCard` and `rpHoldCard` above the rest.
  const rules = attention.runnerRules;
  const rulesCards = rules?.state === "read" ? rulesCardsOf(rules.rows).filter((card) => shown(card.workspace)) : [];
  // The demo counts both its Runner rules cards in Today's heading (`nAll`), the hold card included.
  // Site requests of the viewer's own agents (RUNNER-POLICY.md section 12): each card needs the person, as the demo counts `rpSiteCard`.
  const siteGroups = rules?.state === "read" ? siteGroupsOf(rules.sites.filter((row) => shown(row.workspace_id))) : [];
  const siteCards = siteGroups.reduce((sum, group) => sum + group.shown.length, 0);
  const sitesLeftOut = rules?.state === "read" ? rules.sitesLeftOut : 0;
  const rulesNeedYou = rulesCards.length + siteCards;

  const complete =
    reviews !== null &&
    attention.failedRooms === 0 &&
    attention.fullRooms === 0 &&
    attention.uncheckedRooms === 0 &&
    approvalsComplete(approvals) &&
    // Approved tasks past `MAX_LIVE_CHECKS` aren't a gap: Today checks only the most recently created, says so below, and those cards are
    // never counted in the heading. The inbox orders review cards and finds no card of its own.
    (live.state === "skipped" || (live.failed === 0 && live.failedRooms === 0 && live.uncheckedRooms === 0)) &&
    attention.roomTasksRead !== false &&
    // A rules read that failed, or says rooms are missing, keeps Today from saying it's all caught up. Switched off, it says nothing.
    rules?.state !== "failed" &&
    !(rules?.state === "read" && (rules.incomplete || rules.truncated));
  const roomName = room ? plainName(room.name) : null;

  return (
    <div className="flex flex-col gap-7">
      <PageHeader
        eyebrow={complete ? "Today" : undefined}
        title={complete ? headingFor(ordered.filter((card) => card.needsYou).length + rulesNeedYou) : "Today"}
        description={scope === "room" && roomName ? `Decisions waiting on you in ${roomName}, and what's moving without you.` : "Decisions waiting on you across your workrooms, and what's moving without you."}
        view={room ? <ButtonGroup label="Which workrooms" items={SCOPES} value={scope} onChange={(next) => moveUrl(hrefWithChanges(pathname, new URLSearchParams(search.toString()), { show: next === "all" ? "all" : null }))} size="lg" /> : undefined}
      />
      <div className="grid items-start gap-7 min-[761px]:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section aria-label="Decisions waiting on you" className="flex min-w-0 flex-col gap-3">
          <Partial attention={attention} here={here} />
          <RunnerRulesNotes rules={rules} roomScoped={scope === "room"} />
          <RunnerRulesCards cards={rulesCards} me={me} names={names} roomNames={attention.roomNames} />
          <SiteRequestCards groups={siteGroups} me={me} names={names} roomNames={attention.roomNames} />
          <SiteRequestsLeftOut count={sitesLeftOut} roomScoped={scope === "room"} />
          {ordered.map((card) => (
            <div key={card.key}>{card.node}</div>
          ))}
          {/* With approved tasks left unchecked, "all caught up" would claim more than Today read. */}
          {ordered.length === 0 && rulesCards.length === 0 && siteCards === 0 && sitesLeftOut === 0 && complete ? (
            live.state === "read" && live.unchecked > 0 ? (
              <EmptyState>Nothing here needs you. Some approved tasks weren&apos;t checked, so Ship shows whether they&apos;re live.</EmptyState>
            ) : (
              <EmptyState>You&apos;re all caught up. Agents keep working; we&apos;ll put anything that needs you here.</EmptyState>
            )
          ) : null}
          {/* Neutral and never counted (ruling 110), so under the cards that need the viewer, as the demo puts `tstNoticeCard`. */}
          <TestReportCards cards={(attention.testReports ?? []).filter(({ item }) => shown(item.workspace_id))} me={me} names={names} />
        </section>
        <div className="flex min-w-0 flex-col gap-7">
          <Moving attention={attention} me={me} names={names} shown={shown} />
          <Updates attention={attention} me={me} names={names} roomScoped={scope === "room"} />
        </div>
      </div>
      {/* These are real items in the design, and this says so rather than letting an empty screen mean there are none. */}
      <div className="space-y-1 text-xs text-muted-foreground">
        <p>Role invitations and wake or connection problems on your agents don&apos;t show here yet. Check Your agents for those.</p>
        {/* Approved work is read from each room's completed tasks newest-created first (issue 845): once those are live, an older approval can be past what's checked. */}
        <p>
          Today checks only your most recently created completed tasks, in workrooms you own or administer.{" "}
          {room ? (
            <>
              <Link href={`/w/${encodeURIComponent(room.id)}/ship`} prefetch={false} className="underline underline-offset-4">
                Ship
              </Link>{" "}
              lists
            </>
          ) : (
            "Each workroom's Ship lists"
          )}{" "}
          everything that isn&apos;t live.
        </p>
        {approvals.state === "unavailable" ? <p>{APPROVALS_UNAVAILABLE}</p> : null}
      </div>
      <TaskSheet me={me} names={names} orgNames={orgNames} resolve={parseCrossRoomTarget} needsYou={reviewQueue} />
    </div>
  );
}

/** Everything that keeps the list from being whole, said plainly. With any of it, Today never says it's all caught up. */
function Partial({ attention, here }: { attention: Attention; here: boolean }) {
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
          <p>Couldn&apos;t check {here ? "this workroom" : failedRooms === 1 ? "1 workroom" : `${failedRooms} workrooms`}, so there may be more reviews than this.</p>
          <ReadFailure />
        </Notice>
      ) : null}
      {fullRooms > 0 ? <p className="text-sm text-muted-foreground">{here ? "This workroom has" : fullRooms === 1 ? "1 workroom has" : `${fullRooms} workrooms have`} more submissions than this reads, so there may be more reviews. Show Needs my review on its Board.</p> : null}
      {uncheckedRooms > 0 ? <p className="text-sm text-muted-foreground">Checked your first workrooms only. {here ? "This one wasn't checked, so open it from Your workrooms." : `${uncheckedRooms === 1 ? "1 more wasn't" : `${uncheckedRooms} more weren't`} checked, so open those from Your workrooms.`}</p> : null}
      <ApprovalNotes approvals={approvals} here={here} />
      {live.state === "read" && live.failed > 0 ? (
        <Notice as="div" tone="warning" className="text-sm">
          <p>Couldn&apos;t check whether {live.failed === 1 ? "1 approved task is" : `${live.failed} approved tasks are`} live.</p>
          <ReadFailure />
        </Notice>
      ) : null}
      {live.state === "read" && live.failedRooms > 0 ? (
        <Notice as="div" tone="warning" className="text-sm">
          <p>Couldn&apos;t check {here ? "this workroom" : live.failedRooms === 1 ? "1 workroom" : `${live.failedRooms} workrooms`} for approved work that isn&apos;t live yet.</p>
          <ReadFailure />
        </Notice>
      ) : null}
      {live.state === "read" && live.uncheckedRooms > 0 ? (
        <p className="text-sm text-muted-foreground">
          {here ? "This workroom wasn't" : live.uncheckedRooms === 1 ? "1 more workroom wasn't" : `${live.uncheckedRooms} more workrooms weren't`} checked for approved work that isn&apos;t live yet. {here ? "Its" : "Each workroom's"} Ship lists it.
        </p>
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
 * The newest unread notifications (issue 845): the same store, items and meaning as Notifications' Unread view, at most
 * `UPDATES_SHOWN`, and a link there for everything else. It isn't narrowed to a room, as Notifications isn't. Nothing here
 * marks anything read or done: opening Today, or this list, leaves every item as it was.
 */
function Updates({ attention, me, names, roomScoped }: { attention: Attention; me: string; names: Names; roomScoped: boolean }) {
  const { updates, roomNames, taskTitles } = attention;
  const all = (
    <Link href={hrefOf("unread")} prefetch={false} className="self-start rounded-sm text-sm text-foreground underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
      View all notifications
    </Link>
  );
  return (
    <section aria-labelledby="updates-heading" className="flex flex-col gap-2">
      <h2 id="updates-heading" className="text-[13px] font-medium text-muted-foreground">
        Unread updates
      </h2>
      {!updates ? (
        <ReadFailure />
      ) : (
        <>
          {roomScoped ? <p className="text-xs text-muted-foreground">From all your workrooms.</p> : null}
          {updates.incomplete ? <p className="text-sm text-muted-foreground">Some workrooms didn&apos;t answer, so there may be more.</p> : null}
          {updates.items.length === 0 && !updates.incomplete && !updates.maybeMore ? <p className="text-sm text-muted-foreground">You&apos;re up to date. Mentions, review requests and approvals for you show up here.</p> : null}
          {updates.items.length > 0 ? (
            <QuietList label="Unread updates">
              {updates.items.map((item) => (
                <UpdateRow key={item.id} item={item} actor={textNameOf(item.actor_id, me, names)} roomName={roomNames[item.workspace_id]} taskTitle={item.task_id ? taskTitles[item.task_id] : undefined} />
              ))}
            </QuietList>
          ) : null}
          {updates.more ? <p className="text-sm text-muted-foreground">Showing the newest {UPDATES_SHOWN}. The rest are in Notifications.</p> : null}
        </>
      )}
      {all}
    </section>
  );
}

function UpdateRow({ item, actor, roomName, taskTitle }: { item: NotificationItem; actor: string; roomName?: string; taskTitle?: string }) {
  const headline = headlineOf(item, actor);
  const link = linkOf(item);
  const title = titleOf(taskTitle);
  return (
    <QuietRow
      end={
        <Link href={link.href} prefetch={false} aria-label={`${link.label}: ${title ?? headline}`} className="rounded-sm text-sm text-foreground underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/50">
          {link.label}
        </Link>
      }
    >
      <span className="break-words text-foreground">{headline}</span>
      <br />
      <span className="text-sm break-words">
        {title ? <>{title} · </> : null}
        {roomName ? plainName(roomName) : "A workroom"} · <Timestamp at={item.created_at} />
      </span>
    </QuietRow>
  );
}
