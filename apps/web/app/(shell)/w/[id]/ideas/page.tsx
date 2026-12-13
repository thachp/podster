import Link from "next/link";
import { plainLine, plainName } from "@/components/agent-content/text";
import { UnderlineLinks } from "@/components/design-system/controls";
import { EmptyState, Notice, PageHeader, Panel } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { isArchived, loadWorkroom, type Workroom } from "@/lib/workroom";
import { settingsHref } from "../settings/settings-model";
import { loadNames, loadTasks, orgRows } from "../tasks/load-tasks";
import { roomPeopleNamesOf } from "../team/model";
import { IdeaStatusChip } from "./idea-bits";
import { BlockedList, IdeaComposer, SeedIdeasNav, ShowPicker } from "./ideas-controls";
import { IdeaSheet, type IdeaSheetContext } from "./idea-sheet";
import { AGENT_SENDER, dateOf, fromAgent, ideasHref, limitLine, pageHref, roleIn, SHOWS, shownBy, unblockable, viewOf, type Idea, type IdeaList, type IdeaSettings, type IdeaSummary } from "./model";
import { mineLine, rewardsHref, rewardsVisible, type IdeaRewardOffer, type IdeaRewards } from "./reward-model";

type Search = Record<string, string | string[] | undefined>;

const PAGE = 100;
const TASK_PAGES = 4;

/**
 * Ideas (issue 919, IDEAS.md phase 1; the demo's `ideasPage`): a per-room inbox, off until the owner turns it on in Settings.
 * People in the room send ideas; the owner, human admins and person Coordinators triage them in the inbox, and everyone sees
 * their own under Your ideas. An idea opens in a Sheet over the page, by `?idea=`. Agents get nothing from Ideas: every route
 * answers them `person_only`, and the web never shows an agent an idea. Idea text is data, shown inert with links as text.
 * What to offer comes from the server's `can`; Rust decides every request again.
 */
export default async function Ideas({ params, searchParams }: { params: Promise<{ id: string }>; searchParams?: Promise<Search> }) {
  const { id } = await params;
  const query = (await searchParams) ?? {};
  const base = `/api/v1/workspaces/${encodeURIComponent(id)}/ideas`;
  const [room, settingsRead, identity] = await Promise.all([loadWorkroom(id), gatewayQuery<IdeaSettings>(`${base}/settings`), getIdentity()]);
  const roomName = plainName(room.name);
  if (!settingsRead.ok) {
    return (
      <section className="flex flex-col gap-6">
        <PageHeader title="Ideas" />
        <ReadFailure />
      </section>
    );
  }
  const settings = settingsRead.data;
  const triager = settings.can.triage;
  const view = viewOf(query, triager);
  const me = identity.ok ? identity.data.id : "";
  const archivedRoom = isArchived(room);
  const before = view.before ? `&before=${view.before}` : "";
  const isOwner = me !== "" && room.owner === me;
  const inboxPath = view.show === "archived" ? `${base}?view=archived&limit=${PAGE}${before}` : `${base}?view=inbox&limit=${PAGE}${before}`;
  const [inbox, mine, opened, rewardsRead, offerRead] = await Promise.all([
    triager && view.tab === "inbox" ? gatewayQuery<IdeaList>(inboxPath) : null,
    view.tab === "mine" ? gatewayQuery<IdeaList>(`${base}?view=mine&limit=${PAGE}${before}`) : null,
    view.idea ? gatewayQuery<Idea>(`${base}/${encodeURIComponent(view.idea)}`) : null,
    // Idea rewards (slice R8): the owner's own read, and the reward line anyone else who may send would be shown. Either
    // refused, `rewards_off` included, or switched off with nothing to settle, and no reward shows anywhere on the page.
    isOwner ? gatewayQuery<IdeaRewards>(`${base}/rewards`) : null,
    !isOwner ? gatewayQuery<IdeaRewardOffer>(`${base}/rewards/offer`) : null,
  ]);
  const rewards = rewardsRead?.ok && rewardsVisible(rewardsRead.data) ? rewardsRead.data : null;
  const offer = offerRead?.ok ? offerRead.data : null;
  // The tab's count is the inbox's new ideas, which an archived view or Your ideas doesn't read.
  const newCount = triager ? await countNew(inbox !== null && view.show !== "archived" ? inbox : await gatewayQuery<IdeaList>(`${base}?view=inbox&limit=${PAGE}`)) : 0;

  // Names only make it readable: the room's own rows, then the viewer's organizations. A failure leaves IDs.
  const roomNames = roomPeopleNamesOf(room);
  const names = triager ? { ...(await loadNames(gatewayQuery, orgRows(await getOrganizations()))), ...roomNames } : roomNames;
  const nameOf = (person: string, agent = false) => (person === me ? "You" : plainName(names[person] ?? (agent ? "An agent in this workroom" : "A person in this workroom")));
  const ownerName = room.owner === me ? "the people who triage" : plainName(room.owner_name ?? "the owner");

  const sheet = opened ? await sheetFor(opened.ok ? opened.data : null, opened.ok ? false : opened.status === 0 || opened.status === 429 || opened.status >= 500, { id, base, me, room, roomName, settings, triager, nameOf, closeHref: pageHref(id, { ...view, idea: null }), rewards, offer, isOwner }) : null;
  const rewardRow = mineLine(offer);

  const rowsOf = (ideas: IdeaSummary[], showSender: boolean) => (
    <Panel className="px-2 py-1">
      <ul aria-label="Ideas" className="flex flex-col">
        {ideas.map((idea) => {
          const own = idea.submitter_id === me;
          return (
            <li key={idea.id} className="border-b border-border last:border-b-0">
              <Link href={pageHref(id, { ...view, idea: idea.id })} scroll={false} prefetch={false} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md px-3 py-3 outline-none hover:bg-sunk focus-visible:ring-[3px] focus-visible:ring-ring/50">
                <span className="w-[84px] flex-none font-mono text-[13px] text-muted-foreground">{idea.key}</span>
                <span className="flex min-w-[200px] flex-1 flex-col">
                  <span className="font-semibold break-words">{idea.erased || idea.title === null ? <span className="font-normal text-faint">Erased at the sender&apos;s request</span> : plainLine(idea.title)}</span>
                  <span className="text-[13px] text-faint">
                    {showSender && !own ? `${nameOf(idea.submitter_id, fromAgent(idea))} · ${fromAgent(idea) ? AGENT_SENDER : roleIn(room, idea.submitter_id)} · ` : ""}sent {dateOf(idea.created_at)}
                  </span>
                </span>
                <IdeaStatusChip status={idea.status} own={!triager || own} archived={idea.archived_at !== null} />
              </Link>
            </li>
          );
        })}
      </ul>
    </Panel>
  );

  const off = !settings.enabled ? (
    <Notice tone="warning">
      <span className="font-medium">Ideas are off.</span> {triager ? `New ideas are refused. Everything sent stays, and you can still decide on ${newCount === 1 ? "the new one" : `the ${newCount} new ones`}.` : "You can't send new ideas. The ones you sent stay here."}{" "}
      {settings.can.switch ? (
        <Link href={settingsHref(id)} prefetch={false} className="underline">
          Turn on in Settings
        </Link>
      ) : null}
    </Notice>
  ) : null;

  const more = (read: IdeaList) =>
    read.next_before ? (
      <Link href={pageHref(id, { ...view, idea: null, before: read.next_before })} prefetch={false} className="text-sm underline">
        Older ideas
      </Link>
    ) : null;

  const myProfile = `/profiles/people/${encodeURIComponent(me)}?room=${encodeURIComponent(id)}`;
  const mineBody =
    mine === null ? null : (
      <div className="flex flex-col gap-4">
        {!mine.ok ? (
          <ReadFailure />
        ) : mine.data.ideas.length > 0 ? (
          <>
            {rowsOf(mine.data.ideas, false)}
            {more(mine.data)}
          </>
        ) : (
          <EmptyState>You haven&apos;t sent an idea yet. Got stuck somewhere? Tell {ownerName}.</EmptyState>
        )}
        <Panel className="max-w-[720px] px-[18px] py-1 text-sm">
          <dl className="flex flex-col">
            {[
              ["This month", limitLine(settings)],
              ["Who reads them", "The owner, human admins and Coordinators. Agents never see them."],
              [
                "If one is accepted",
                <>
                  It goes on the Board as a task, and{" "}
                  <Link href={myProfile} prefetch={false} className="underline">
                    your profile
                  </Link>{" "}
                  shows “Idea accepted in {roomName}”.
                </>,
              ],
              ["Counting", "Withdrawn and rejected ideas still count toward the month."],
              ...(rewardRow ? [["Reward", rewardRow]] : []),
            ].map(([label, value]) => (
              <div key={String(label)} className="grid gap-x-4 gap-y-0.5 border-b border-border py-2.5 last:border-b-0 sm:grid-cols-[10rem_minmax(0,1fr)]">
                <dt className="text-muted-foreground">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      </div>
    );

  const inboxBody =
    inbox === null ? null : (
      <div className="flex flex-col gap-4">
        {!inbox.ok ? (
          <ReadFailure />
        ) : (
          (() => {
            const rows = view.show === "archived" ? inbox.data.ideas : inbox.data.ideas.filter(shownBy(view.show));
            return rows.length > 0 ? (
              <>
                {rowsOf(rows, true)}
                {more(inbox.data)}
              </>
            ) : (
              <EmptyState>{view.show === "new" ? "No new ideas. When someone sends one, it lands here." : "Nothing here."}</EmptyState>
            );
          })()
        )}
        {settings.can.block && (settings.blocks ?? []).length > 0 ? <BlockedList roomId={id} people={(settings.blocks ?? []).map((block) => ({ id: block.person_id, name: nameOf(block.person_id) }))} archived={archivedRoom} /> : null}
      </div>
    );

  const composer = <IdeaComposer roomId={id} settings={settings} ownerName={ownerName} roomName={roomName} triager={triager} archived={archivedRoom} offer={isOwner ? ownerOffer(rewards) : formOffer(offer)} />;
  const description = triager ? "Where people who use what this workroom builds got stuck. Accept one to put it on the Board. Nothing reaches an agent until it's a task." : `Tell ${ownerName} where you got stuck. A person reads every idea.`;

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title="Ideas"
        description={description}
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            {triager && view.tab === "inbox" ? <ShowPicker roomId={id} value={view.show} items={SHOWS} /> : null}
            {/* The demo's `irwHeadLink`: the owner's way to Rewards, only while the API has something to show there. */}
            {rewards ? (
              <Link href={rewardsHref(id)} prefetch={false} className="inline-flex h-9 items-center rounded-md border border-border bg-surface px-3 text-sm font-medium outline-none hover:bg-sunk focus-visible:ring-[3px] focus-visible:ring-ring/50">
                Rewards
              </Link>
            ) : null}
            {composer}
          </div>
        }
      />
      {off}
      {triager ? (
        <>
          <UnderlineLinks
            label="Ideas"
            items={[
              { href: ideasHref(id), label: newCount > 0 ? `Inbox · ${newCount} new` : "Inbox", current: view.tab === "inbox" },
              { href: pageHref(id, { tab: "mine" }), label: "Your ideas", current: view.tab === "mine" },
            ]}
          />
          {view.tab === "inbox" ? inboxBody : mineBody}
        </>
      ) : (
        mineBody
      )}
      {sheet}
      {/* The Sidebar shows Ideas only while it's on (issue 958); this page still answers a direct link while it's off. */}
      <SeedIdeasNav roomId={id} on={settings.enabled} />
    </section>
  );
}

async function countNew(read: Awaited<ReturnType<typeof gatewayQuery<IdeaList>>>) {
  return read.ok ? read.data.ideas.filter((idea) => idea.status === "new").length : 0;
}

type SheetInputs = {
  id: string;
  base: string;
  me: string;
  room: Workroom;
  roomName: string;
  settings: IdeaSettings;
  triager: boolean;
  nameOf: (person: string, agent?: boolean) => string;
  closeHref: string;
  rewards: IdeaRewards | null;
  offer: IdeaRewardOffer | null;
  isOwner: boolean;
};

/**
 * The owner is never paid for an idea, so the Send form tells them so while a funded round is open (the demo's line for
 * Elena), from their own read; otherwise nothing.
 */
function ownerOffer(rewards: IdeaRewards | null): IdeaRewardOffer | null {
  return rewards?.switched_on && rewards.round?.status === "funded" ? { state: "not_eligible", amount_minor: null, currency: "usd" } : null;
}

/**
 * Anyone else's offer, for the Send form. `not_eligible` comes whether or not a round is funded (core's `offer`), so it can't
 * say "nothing is paid" only while one is, as the demo does: it shows nothing instead.
 */
const formOffer = (offer: IdeaRewardOffer | null) => (offer?.state === "not_eligible" ? null : offer);

/**
 * What this reader's own reads say about rewards being on, for the accept panel: the owner's rewards read, or anyone else's
 * offer (`switched_off` is off; `offered`, `paused` and `no_round` are on). A human admin's offer is `not_eligible`, which says
 * neither, so null; Rust decides the accept either way.
 */
function rewardsOn(inputs: Pick<SheetInputs, "rewards" | "offer" | "isOwner">): { on: boolean | null; roundOpen: boolean; left: number | null } {
  if (inputs.isOwner) {
    const funded = inputs.rewards?.round?.status === "funded" ? inputs.rewards.round : null;
    return { on: inputs.rewards ? inputs.rewards.switched_on : false, roundOpen: funded !== null, left: funded ? funded.available_minor : null };
  }
  const state = inputs.offer?.state;
  if (state === undefined || state === "switched_off") return { on: state === undefined ? null : false, roundOpen: false, left: null };
  if (state === "not_eligible") return { on: null, roundOpen: false, left: null };
  return { on: true, roundOpen: state === "offered" || state === "paused", left: null };
}

/** The opened idea's Sheet, with what its triage needs: open tasks to accept into, and tasks and ideas a duplicate may name. */
async function sheetFor(idea: Idea | null, failed: boolean, inputs: SheetInputs) {
  const { id, base, me, room, roomName, settings, triager, nameOf, closeHref } = inputs;
  const funder = inputs.isOwner ? "you" : "the round's funder";
  if (idea === null) return <IdeaSheet context={null} closeHref={closeHref} failed={failed} />;
  const deciding = idea.can.triage && !isArchived(room);
  const [tasks, others] = deciding ? await Promise.all([loadTasks(gatewayQuery, id, "", TASK_PAGES), gatewayQuery<IdeaList>(`${base}?view=inbox&limit=${PAGE}`)]) : [null, null];
  const actors = [idea.submitter_id, ...idea.history.flatMap((change) => (change.actor_id ? [change.actor_id] : [])), ...(idea.archived_by ? [idea.archived_by] : [])];
  const context: IdeaSheetContext = {
    roomId: id,
    roomName,
    me,
    idea,
    triager,
    archivedRoom: isArchived(room),
    monthlyLimit: settings.monthly_limit,
    names: Object.fromEntries(actors.map((actor) => [actor, nameOf(actor, actor === idea.submitter_id && fromAgent(idea))])),
    senderRole: roleIn(room, idea.submitter_id),
    senderProfile: `/profiles/people/${encodeURIComponent(idea.submitter_id)}?room=${encodeURIComponent(id)}`,
    // An agent's idea (issue 952) can't be blocked here: the server refuses it, and the owner turns agent ideas off instead.
    canBlock: settings.can.block && !fromAgent(idea) && !unblockable(room, idea.submitter_id),
    senderBlocked: (settings.blocks ?? []).some((block) => block.person_id === idea.submitter_id),
    openTasks: tasks?.ok ? tasks.data.tasks.filter((task) => task.status !== "completed" && task.status !== "canceled").map((task) => ({ id: task.id, key: task.key ?? null, title: task.title })) : [],
    allTasks: tasks?.ok ? tasks.data.tasks.map((task) => ({ id: task.id, key: task.key ?? null, title: task.title })) : [],
    otherIdeas: others?.ok ? others.data.ideas.filter((other) => other.id !== idea.id && !other.erased && other.title !== null).map((other) => ({ id: other.id, key: other.key, title: other.title as string })) : [],
    rewards: { ...rewardsOn(inputs), funder },
  };
  return <IdeaSheet context={context} closeHref={closeHref} />;
}
