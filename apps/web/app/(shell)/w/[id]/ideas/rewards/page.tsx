import Link from "next/link";
import { plainName } from "@/components/agent-content/text";
import { EmptyState, Notice, PageHeader, Panel } from "@/components/design-system/layout";
import { ReadFailure } from "@/components/shell/read-failure";
import { gatewayQuery, getIdentity, getOrganizations } from "@/lib/gateway/server";
import { isArchived, loadWorkroom } from "@/lib/workroom";
import { settingsHref } from "../../settings/settings-model";
import { dayOf } from "../../tasks/payment-model";
import { TestModeTag } from "../../tasks/task-payment";
import { loadNames, orgRows } from "../../tasks/load-tasks";
import { roomPeopleNamesOf } from "../../team/model";
import { ideasHref, pageHref, type IdeaSettings } from "../model";
import { RewardChip } from "../reward-bits";
import { dollars, endedLine, PUBLIC_ROOM, rewardWhy, type IdeaRewards } from "../reward-model";
import type { RoomVisibilityValue } from "../../settings/visibility-model";
import { CloseRound, OpenRound } from "./round-controls";

const ROW = "grid gap-x-4 gap-y-0.5 border-b border-border py-2.5 last:border-b-0 sm:grid-cols-[10rem_minmax(0,1fr)]";

function Facts({ label, rows }: { label: string; rows: [string, React.ReactNode][] }) {
  return (
    <Panel label={label} className="max-w-[720px] px-[18px] py-1 text-sm">
      <dl className="flex flex-col">
        {rows.map(([name, value]) => (
          <div key={name} className={ROW}>
            <dt className="text-muted-foreground">{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

/**
 * Rewards for ideas (issue 919 phase 2, slice R8; the demo's `irwPage`, Ideas / Rewards): the room's owner opens one funded
 * round, pays it on Stripe's own Checkout page, watches what's promised and set aside, and closes it. The server answers
 * this page to the owner alone (`not_allowed` to anyone else, human admins and Coordinators included), and only in Stripe's
 * test mode (`rewards_off`, 404, otherwise). Every figure is the room's own; the web adds nothing up. `can` says what to
 * offer, and Rust decides every command again.
 */
export default async function IdeaRewardsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const base = `/api/v1/workspaces/${encodeURIComponent(id)}/ideas`;
  const [room, read, settingsRead, identity, visibilityRead] = await Promise.all([
    loadWorkroom(id),
    gatewayQuery<IdeaRewards>(`${base}/rewards`),
    gatewayQuery<IdeaSettings>(`${base}/settings`),
    getIdentity(),
    // Idea rewards are for private rooms only (the owner's Q1). The owner's read of who can see the room says which it is.
    gatewayQuery<RoomVisibilityValue>(`/api/v1/workspaces/${encodeURIComponent(id)}/visibility`),
  ]);
  const isPublic = visibilityRead.ok && visibilityRead.data.visibility === "public";
  const header = (
    <PageHeader
      title="Rewards for ideas"
      eyebrow={
        <Link href={ideasHref(id)} prefetch={false} className="underline">
          Ideas
        </Link>
      }
      description="Pay the people who send ideas you accept, from one funded round. Stripe test mode: no real money moves."
      actions={<TestModeTag />}
    />
  );
  if (!read.ok) {
    const outage = read.status === 0 || read.status === 429 || read.status >= 500;
    return (
      <section className="flex flex-col gap-6">
        {header}
        {outage ? (
          <ReadFailure />
        ) : read.status === 403 && read.code !== "person_only" ? (
          <EmptyState>Only the workroom&apos;s owner funds rewards and sees this page. The people who triage see the reward on each idea.</EmptyState>
        ) : (
          <EmptyState>Idea rewards aren&apos;t available in this workroom.</EmptyState>
        )}
      </section>
    );
  }
  const rewards = read.data;
  const me = identity.ok ? identity.data.id : "";
  const archived = isArchived(room);
  const ideasOn = settingsRead.ok ? settingsRead.data.enabled : null;
  const round = rewards.round;

  const names = { ...(rewards.owed.length > 0 ? await loadNames(gatewayQuery, orgRows(await getOrganizations())) : {}), ...roomPeopleNamesOf(room) };
  const nameOf = (person: string) => (person === me ? "You" : plainName(names[person] ?? "A person in this workroom"));
  const firstOf = (person: string) => nameOf(person).split(" ")[0] || nameOf(person);

  const off = !rewards.switched_on ? (
    <Notice tone="warning" as="div" className="max-w-[720px]">
      <span className="font-medium">Idea rewards are switched off on Podster.</span> No new round, funding or rewarded idea for now. Rewards already promised are still paid, and refunds still work.
    </Notice>
  ) : null;

  let roundPart: React.ReactNode;
  // Every ended round still settling shows, an open round or not, so nothing hides a pending refund (getIdeaRewards).
  const ended = rewards.ended_rounds.map((last) => <Facts key={last.id} label="Last round" rows={[["Last round", endedLine(last)]]} />);
  if (round === null) {
    roundPart = (
      <>
        {ideasOn === false && rewards.switched_on ? (
          <Notice tone="info" className="max-w-[720px]">
            Turn Ideas on in{" "}
            <Link href={settingsHref(id)} prefetch={false} className="underline">
              Settings
            </Link>{" "}
            first.
          </Notice>
        ) : null}
        {isPublic ? (
          <Notice tone="info" className="max-w-[720px]">
            {PUBLIC_ROOM}
          </Notice>
        ) : (
          <OpenRound roomId={id} enabled={rewards.can.open && rewards.switched_on && ideasOn !== false && !archived} />
        )}
      </>
    );
  } else if (round.status === "checkout_open") {
    roundPart = (
      <Panel label="Waiting for Stripe" className="flex max-w-[720px] flex-col gap-2.5 px-5 py-[18px]">
        <b className="font-semibold">Waiting for Stripe</b>
        <span className="text-sm text-muted-foreground">
          {dollars(round.budget_minor)} on Stripe&apos;s Checkout page. The round opens when Podster reads that the payment went through, not when the page closes. New ideas have no reward until then.
        </span>
      </Panel>
    );
  } else {
    roundPart = (
      <>
        <Facts
          label="This round"
          rows={[
            ["Reward", `${dollars(round.base_minor)} for each accepted idea`],
            ["Funded", round.funded_at === null ? dollars(round.funded_minor) : `${dollars(round.funded_minor)} · ${dayOf(round.funded_at)}`],
            ["Promised", dollars(round.committed_minor)],
            ["Set aside", `${dollars(round.reserved_minor)} for ideas nobody has decided on`],
            ["Left to promise", `${dollars(round.available_minor)}${round.available_minor < round.base_minor ? " · new ideas go out with no reward" : ""}`],
            ["Closes", round.closes_at === null ? "30 days after funding" : `${dayOf(round.closes_at)}, 30 days after funding`],
          ]}
        />
        {rewards.can.close && !archived ? <CloseRound roomId={id} round={{ id: round.id, version: round.version, committed_minor: round.committed_minor }} /> : null}
      </>
    );
  }

  const owed =
    rewards.owed.length > 0 ? (
      <section aria-labelledby="irw-owed" className="flex max-w-[720px] flex-col gap-2.5">
        <h2 id="irw-owed" className="text-xs font-semibold tracking-wide text-faint uppercase">
          Promised rewards
        </h2>
        <Panel>
          <ul aria-label="Promised rewards">
            {rewards.owed.map((reward) => (
              <li key={reward.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-4 py-3 text-sm last:border-b-0">
                <Link href={pageHref(id, { idea: reward.idea_id })} prefetch={false} className="w-[84px] flex-none font-mono text-[13px] text-muted-foreground underline">
                  {reward.idea_key}
                </Link>
                <span className="min-w-[180px] flex-1">
                  {nameOf(reward.payee_id)} · {dollars(reward.final_minor)}
                  {reward.shown_minor !== null && reward.final_minor > reward.shown_minor ? <span className="text-faint"> (raised from {dollars(reward.shown_minor)})</span> : null}
                </span>
                <RewardChip reward={reward} own={reward.payee_id === me} />
                {reward.status === "needs_review" || reward.status === "transfer_failed" ? <span className="basis-full text-[12.5px] text-faint">{rewardWhy(reward, reward.payee_id === me, firstOf(reward.payee_id), "you")}</span> : null}
              </li>
            ))}
          </ul>
        </Panel>
        <p className="text-[13px] text-faint">Each transfer comes from its round&apos;s payment, so together they can never pass what you paid. Paid out shows once Podster can read it from Stripe.</p>
      </section>
    ) : null;

  return (
    <section className="flex flex-col gap-6">
      {header}
      {off}
      {ended}
      {roundPart}
      {owed}
    </section>
  );
}
