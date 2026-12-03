import { X } from "lucide-react";
import { cn } from "cn";

/**
 * What a status means, never what colour it is. Orange is `needs-you`, and it shows only when the caller passes the server's
 * answer as `needsYou` (the viewer is the named reviewer, the approval is theirs); without it the dot is neutral. A state name
 * alone never makes anything orange.
 */
export type Meaning = "planned" | "building" | "needs-you" | "done" | "failed" | "neutral";

/** Every meaning a model can give on its own: "needs you" comes only from the server's answer for this viewer. */
export type StatusMeaning = Exclude<Meaning, "needs-you">;

const DOTS: Record<Exclude<Meaning, "needs-you">, string> = {
  // `planned` is 2.96:1 on `sunk` in light, so a planned Status sits on a surface or the page, never on a well, a selected row
  // or a hover tint. Nothing in this folder puts one there.
  planned: "bg-planned",
  building: "bg-build",
  done: "bg-done",
  // Unused: a failure draws a cross, not a dot (below).
  failed: "bg-foreground",
  neutral: "bg-muted-foreground",
};

export type StatusProps = { children: React.ReactNode; className?: string } & ({ meaning: Exclude<Meaning, "needs-you">; needsYou?: never } | { meaning: "needs-you"; needsYou: boolean });

/**
 * A dot and a word. The word carries the meaning, so the dot is hidden from assistive technology. A failure stands apart from
 * neutral without orange: its word is in the text colour and medium weight, and a cross takes the dot's place.
 */
export function Status({ meaning, needsYou, children, className }: StatusProps) {
  const orange = meaning === "needs-you" && needsYou === true;
  const dot = meaning === "needs-you" ? (orange ? "bg-need" : DOTS.neutral) : DOTS[meaning];
  return (
    <span data-slot="status" data-meaning={orange ? "needs-you" : meaning === "needs-you" ? "neutral" : meaning} className={cn("inline-flex w-fit shrink-0 items-center gap-[7px] text-[13px] whitespace-nowrap", orange ? "text-need" : meaning === "failed" ? "font-medium text-foreground" : "text-muted-foreground", className)}>
      {meaning === "failed" ? <X aria-hidden data-mark="failed" strokeWidth={3} className="size-3 flex-none" /> : <span aria-hidden className={cn("inline-block size-2 flex-none rounded-full", dot)} />}
      {children}
    </span>
  );
}

const STEPS = ["Planned", "Being built", "Review", "Done"] as const;
export type TrackStage = "planned" | "building" | "review" | "done";

/**
 * The demo's four-step bar. It repeats the stage word beside it, so it's hidden from assistive technology. The review step is
 * orange only when the caller passes `needsYou`.
 */
export function Track({ stage, needsYou = false }: { stage: TrackStage; needsYou?: boolean }) {
  const at = ["planned", "building", "review", "done"].indexOf(stage);
  return (
    <span aria-hidden data-slot="track" className="inline-flex gap-[3px]">
      {STEPS.map((step, i) => {
        const tone = stage === "done" ? "bg-done" : i > at ? "bg-border" : i < at ? "bg-muted-foreground" : stage === "building" ? "bg-build" : stage === "review" ? (needsYou ? "bg-need" : "bg-muted-foreground") : "bg-muted-foreground";
        return <i key={step} data-step={step} className={cn("block h-1 w-[18px] rounded-[2px]", tone)} />;
      })}
    </span>
  );
}

/**
 * A count, only when something there needs the viewer: zero or `needsYou={false}` draws nothing. `label` names what is counted,
 * such as "3 need you", so a screen reader doesn't hear a bare number. `more` says there are more than `value`, which then
 * shows as "50+", for a count read from one page.
 */
export function Count({ value, label, needsYou, more = false }: { value: number; label: string; needsYou: boolean; more?: boolean }) {
  if (!needsYou || value <= 0) return null;
  return (
    <span data-slot="count" className="grid h-[22px] min-w-[22px] place-items-center rounded-full bg-need px-[7px] text-xs font-semibold text-need-foreground">
      <span aria-hidden>{value > 99 ? "99+" : more ? `${value}+` : value}</span>
      <span className="sr-only">{label}</span>
    </span>
  );
}
