import { cn } from "cn";
import { Status, type StatusMeaning } from "./status";

/**
 * The demo's Board column: a dot and the stage's name, a count, and its cards. `needsYou` is the server's answer for this viewer
 * (they're the named reviewer of a card in it), never the stage's name, and only it makes the heading orange. The heading says
 * it in words too, so the colour is never the only sign.
 */
export function BoardColumn({ label, count, meaning, needsYou = false, children }: { label: string; count: string; meaning: StatusMeaning; needsYou?: boolean; children: React.ReactNode }) {
  return (
    <section data-slot="board-column" data-needs-you={needsYou || undefined} className="flex min-w-0 flex-col gap-2">
      <h2 className="flex flex-wrap items-center gap-x-2 gap-y-1 px-1 pb-1 text-[13px] font-semibold">
        {needsYou ? (
          <Status meaning="needs-you" needsYou className="font-semibold">
            {label}
          </Status>
        ) : (
          <Status meaning={meaning} className="font-semibold text-foreground">
            {label}
          </Status>
        )}{" "}
        <span className="font-medium text-faint">{count}</span>
        {needsYou ? <span className="sr-only">, waiting on you</span> : null}
      </h2>
      {children}
    </section>
  );
}

/**
 * A card on the Board, as a list item. Its content is the caller's; a card that waits on this viewer, by the server's answer, is
 * tinted. `selected` marks the task whose Sheet is open, by a line rather than a tint.
 */
export function BoardCard({ needsYou = false, selected = false, className, children }: { needsYou?: boolean; selected?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <li
      data-slot="board-card"
      data-needs-you={needsYou || undefined}
      className={cn("relative isolate flex flex-col gap-2.5 rounded-[11px] border px-[13px] py-3 hover:border-faint", needsYou ? "border-need-line bg-need-soft" : "border-border bg-surface", selected && "border-ring hover:border-ring", className)}
    >
      {children}
    </li>
  );
}
