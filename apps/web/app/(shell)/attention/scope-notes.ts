import type { Attention } from "./load-attention";

/**
 * Today scoped to one room (`?room=`, "This workroom") shows only that room's cards, so its notes about what it couldn't read
 * keep only what concerns that room: a room it couldn't check, or one past a limit, elsewhere hides nothing shown here. Each
 * count becomes the count for this room, from the rooms the loader recorded behind it (`gaps`), and the same narrowed
 * counts decide whether Today may say it's all caught up. `here` says the counts are now about this room, so the screen
 * words them as "this workroom". Without `gaps` nothing is narrowed, which can only say more than it needs to, never less.
 *
 * This narrows what's shown and decides nothing: every count is still the loader's, from the person's own reads.
 */
export function scopeAttention(attention: Attention, room: string | null): { attention: Attention; here: boolean } {
  const gaps = attention.gaps;
  if (!room || !gaps) return { attention, here: false };
  const count = (rooms: string[]) => rooms.filter((workspace) => workspace === room).length;
  const { approvals, live } = attention;
  return {
    here: true,
    attention: {
      ...attention,
      failedRooms: count(gaps.reviewsFailed),
      fullRooms: count(gaps.reviewsFull),
      uncheckedRooms: count(gaps.reviewsUnchecked),
      approvals: approvals.state === "read" ? { ...approvals, failedRooms: count(gaps.approvalsFailed), fullRooms: count(gaps.approvalsFull), uncheckedRooms: count(gaps.approvalsUnchecked) } : approvals,
      live: live.state === "read" ? { ...live, failed: count(gaps.liveFailed), unchecked: count(gaps.liveUnchecked), failedRooms: count(gaps.liveFailedRooms), uncheckedRooms: count(gaps.liveUncheckedRooms) } : live,
    },
  };
}
