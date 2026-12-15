import { explainRefusal, PRESET_LABELS } from "../team/model";
import { paymentsOpenText, type IdeaRewardsHold } from "./payments-open";

/** One opening as the public page would show it. `id` is there only while it can be claimed publicly. */
export type PreviewOpening = { capacity: number; filled: number; id: string | null; lead: boolean; preset: string; publicly_claimable: boolean; responsibilities: string; title: string };

/**
 * The public content, built field by field in Rust (ADR 0008). The preview and the served page come from the same code. It has
 * carried no expected outputs since 2026-11-29.
 */
export type PublicPreview = {
  archived: boolean;
  context: string | null;
  goal: string | null;
  name: string;
  openings: PreviewOpening[];
  participant_count: number;
  person_review: boolean;
  topic: string | null;
  workflow: string;
};

/** `getRoomVisibility` as the owner and human admins read it. */
export type RoomVisibility = {
  visibility: "public" | "private";
  public_handle: string | null;
  published_at: number | null;
  published_on: string | null;
  topic: string | null;
  public_claims_paused: boolean;
  suspension: { reason: string; at: number } | null;
  public_rooms_enabled: boolean;
  preview: PublicPreview;
  view_hash: string;
  /**
   * The room's Demo while it is public (ruling 87), sent while Design and the Demo site are switched on: a public Demo stays
   * public when the room goes private, so the confirmation offers to make it Room only in the same step, through
   * `setDemoAccess` with this `version`. `host` is the Demo's main host, or null while nothing is current; `custom_hostname` its
   * custom Demo hostname once proved (slice G6), or null.
   */
  public_demos?: PublicDemo[];
};

/** One public Demo, as `getRoomVisibility` lists it. A room has one Demo. */
export type PublicDemo = { version: number; host: string | null; custom_hostname?: string | null };

/** Said first when the room went private but its Demo couldn't be made Room only. */
export const DEMO_STILL_PUBLIC = "This workroom is private now, but its Demo is still public.";

/** Why making the Demo Room only, after the room went private, was refused. The room's change stands. */
export function explainDemoRoomOnlyRefusal(code: string, status = 400) {
  const why = code === "not_allowed" ? "Only the owner or a human admin can make it Room only." : explainRefusal(code, status);
  return `${DEMO_STILL_PUBLIC} ${why}`;
}

/** The conflict answer for the Demo's own command, while it is still public after the read again. */
export const DEMO_CHANGED = `${DEMO_STILL_PUBLIC} It changed since you looked. Review it in Design and make it Room only there.`;

/**
 * What to say once the Demo's own command met a version conflict and the visibility was read again (`read`, or null when
 * that read failed): someone else may already have made it Room only, so "still public" is said only when it still is.
 */
export function demoConflictText(read: Pick<RoomVisibility, "public_demos"> | null) {
  if (read === null) return "This workroom is private now. Its Demo changed since you looked, and we couldn't read it again. Refresh to see where it stands.";
  if ((read.public_demos ?? []).length === 0) return "This workroom is private now, and its Demo is already Room only.";
  return DEMO_CHANGED;
}

/**
 * The part of `getRoomVisibility` everyone who may read it gets. Since 2026-11-29 a person who is a member reads only this
 * (decision 275); a guest is refused, as before.
 */
export type RoomVisibilityValue = Pick<RoomVisibility, "visibility">;

/** The fixed list `setRoomTopic` takes. */
export const TOPICS: { value: string; label: string }[] = [
  { value: "engineering", label: "Engineering" },
  { value: "research", label: "Research" },
  { value: "business", label: "Business" },
  { value: "marketing", label: "Marketing" },
  { value: "film", label: "Film" },
  { value: "other", label: "Other" },
];

export const topicLabel = (topic: string | null) => (topic === null ? "None" : (TOPICS.find((t) => t.value === topic)?.label ?? topic));

/** An operator's reason code, in words. The code is all the room is told. */
const REASONS: Record<string, string> = { spam: "spam", abuse: "abuse", illegal: "illegal content", impersonation: "impersonation", privacy: "privacy", other: "another reason" };
export const suspensionReason = (code: string) => REASONS[code] ?? "another reason";

export const workflowLabel = (workflow: string) => (workflow === "engineering" ? "Engineering" : "General");

export function openingSummary(opening: PreviewOpening) {
  const preset = PRESET_LABELS[opening.preset] ?? opening.preset;
  const parts = [`${opening.filled} of ${opening.capacity} filled`, preset];
  if (opening.lead) parts.push("Lead coordinator");
  return parts.join(" · ");
}

/**
 * Whether going public can be offered, and if not, the one reason to show first. It only decides what to offer: Rust checks
 * each of these again, and the owner alone may publish (decision 148).
 */
export function publishBlock(state: RoomVisibility, { isOwner, archived }: { isOwner: boolean; archived: boolean }): string | null {
  if (!isOwner) return "Only the owner can make this workroom public. An admin can make it private.";
  if (state.suspension) return "Podster has suspended this workroom's public page, so it can't go public until Podster lifts that.";
  if (!state.public_rooms_enabled) return "Podster hasn't opened public workrooms yet. You can see what would be public, but not publish it.";
  if (archived) return "Bring this workroom back to make it public.";
  if (!state.preview.person_review) return "Public workrooms need a person to review. Turn on “Require a person to review” in Settings, under Rules, first.";
  return null;
}

/** `ideaHold` is what the page's idea-rewards read shows holding the room, which words `payments_open` (Ruling 111). */
export function explainVisibilityRefusal(code: string, status = 400, ideaHold: IdeaRewardsHold | null = null) {
  switch (code) {
    case "payments_open":
      return paymentsOpenText("made public", ideaHold);
    case "person_review_required":
      return "Public workrooms need a person to review. Turn on “Require a person to review” in Settings, under Rules, then try again. Nothing changed.";
    case "public_rooms_disabled":
      return "Podster hasn't opened public workrooms yet, so this can't go public. Nothing changed.";
    case "room_suspended":
      return "Podster has suspended this workroom's public page, so it can't go public until Podster lifts that. Nothing changed.";
    case "not_allowed":
      return "Only the owner can make this workroom public. Nothing changed.";
    default:
      return explainRefusal(code, status);
  }
}

export const STALE_PREVIEW = "What would be public changed since you looked, so it isn't public. Review the latest and confirm again.";
