import { useId } from "react";
import { cn } from "cn";

/**
 * One decision that waits on the viewer, as Today shows it. The caller renders it only when the server says the decision is
 * the viewer's, and passes that answer as `needsYou`; without it the card is drawn neutral, never orange. `kind` and `title`
 * are text only: agent-written titles never become markup here.
 */
export function DecisionCard({ kind, title, detail, actions, aside, needsYou, small = false, quiet = false }: { kind: string; title: string; detail?: React.ReactNode; actions?: React.ReactNode; aside?: React.ReactNode; needsYou: boolean; small?: boolean; /** The demo's waiting card (`rpHoldCard`): no shadow and the planned dot. Never with `needsYou`. */ quiet?: boolean }) {
  const id = useId();
  return (
    <article
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-kind`}
      data-slot="decision-card"
      data-needs-you={needsYou}
      className={cn(
        "grid grid-cols-1 items-center gap-[22px] rounded-[14px] border bg-surface",
        quiet && !needsYou ? "shadow-none" : "shadow-raised",
        needsYou ? "border-need-line" : "border-border",
        small ? "px-5 py-4 min-[761px]:grid-cols-[minmax(0,1fr)_auto]" : "p-4 min-[761px]:grid-cols-[220px_minmax(0,1fr)_auto]",
      )}
    >
      {!small && aside !== undefined ? <div className="min-w-0">{aside}</div> : null}
      <div className="flex min-w-0 flex-col gap-1">
        <p id={`${id}-kind`} className={cn("flex items-center gap-[7px] text-[12.5px] font-semibold", needsYou ? "text-need" : "text-muted-foreground")}>
          <span aria-hidden className={cn("inline-block size-2 rounded-full", needsYou ? "bg-need" : quiet ? "bg-planned" : "bg-muted-foreground")} />
          {kind}
        </p>
        <h3 id={`${id}-title`} className="text-[17px] font-semibold tracking-[-0.01em] break-words">
          {title}
        </h3>
        {detail ? <div className="text-muted-foreground">{detail}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2 min-[761px]:justify-end">{actions}</div> : null}
    </article>
  );
}

/**
 * The demo's `.callout`: a problem on the viewer's own agents that only they can fix, such as Runner needing an update. Always
 * orange, so the caller renders it only when the server's answer makes it the viewer's. `kind` is text only.
 */
export function Callout({ kind, children }: { kind: string; children: React.ReactNode }) {
  return (
    <section aria-label={kind} data-slot="callout" data-needs-you="true" className="flex min-w-0 flex-col gap-2.5 rounded-xl border border-need-line bg-need-soft px-4 py-3.5">
      <p className="flex items-center gap-[7px] text-[12.5px] font-semibold text-need">
        <span aria-hidden className="inline-block size-2 rounded-full bg-need" />
        {kind}
      </p>
      {children}
    </section>
  );
}
