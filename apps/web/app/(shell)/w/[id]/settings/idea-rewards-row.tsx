import Link from "next/link";
import { gatewayQuery } from "@/lib/gateway/server";
import { TestModeTag } from "../tasks/task-payment";
import { PUBLIC_ROOM, rewardsHref, rewardsVisible, settingState, SETTING_RULE, type IdeaRewardOffer, type IdeaRewards } from "../ideas/reward-model";
import { CompactRow } from "./compact-row";

/**
 * Settings → General's "Rewards for accepted ideas" (issue 919 phase 2, slice R8; the demo's `irwSettingRow`), under the
 * Ideas rows while Ideas is on. The owner reads the round's figures and gets Manage, to the Rewards page; anyone else reads
 * only their own offer and sees the rule. While idea rewards are off (a refusal, `rewards_off` included, or the API saying
 * they're switched off with nothing left to settle) the row stays out, as everything about rewards does.
 */
export async function ideaRewardsRow(roomId: string, isOwner: boolean, isPublic = false): Promise<React.ReactNode> {
  const base = `/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas`;
  let state = "";
  let manage = isOwner;
  if (isOwner) {
    const read = await gatewayQuery<IdeaRewards>(`${base}/rewards`);
    if (!read.ok || !rewardsVisible(read.data)) return null;
    // A public room can't open a round (private rooms only): the owner is told why, and Manage stays only while money settles.
    const settling = read.data.round !== null || read.data.ended_rounds.length > 0 || read.data.owed.length > 0;
    state = isPublic ? `${PUBLIC_ROOM} ` : settingState(read.data);
    manage = !isPublic || settling;
  } else {
    const read = await gatewayQuery<IdeaRewardOffer>(`${base}/rewards/offer`);
    if (!read.ok || read.data.state === "switched_off") return null;
  }
  return (
    <CompactRow
      label="Rewards for accepted ideas"
      description={isOwner && isPublic ? state.trim() : (
        <>
          {state}
          {SETTING_RULE}
        </>
      )}
    >
      <span className="flex flex-wrap items-center gap-2.5">
        <TestModeTag />
        {manage ? (
          <Link href={rewardsHref(roomId)} prefetch={false} className="inline-flex h-8 items-center rounded-md border border-border bg-surface px-3 text-sm font-medium outline-none hover:bg-sunk focus-visible:ring-[3px] focus-visible:ring-ring/50">
            Manage
          </Link>
        ) : null}
      </span>
    </CompactRow>
  );
}
