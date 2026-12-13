import { Status } from "@/components/design-system/status";
import { dollars, REWARD_LABEL, type IdeaReward } from "./reward-model";

/**
 * A reward's state as a chip (the demo's `IRW_ST`): the amount and its state. Orange only for the one who has to act, the
 * payee waiting to set up payouts; every other "needs" state is Podster's operators' and reads neutral.
 */
export function RewardChip({ reward, own }: { reward: Pick<IdeaReward, "status" | "final_minor">; own: boolean }) {
  const [label, meaning] = REWARD_LABEL[reward.status];
  const text = `${dollars(reward.final_minor)} · ${label}`;
  return meaning === "needs-you" ? (
    <Status meaning="needs-you" needsYou={own && reward.status === "awaiting_payee"}>
      {text}
    </Status>
  ) : (
    <Status meaning={meaning}>{text}</Status>
  );
}
