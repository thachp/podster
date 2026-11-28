import { useId } from "react";
import { cn } from "cn";

/**
 * One decision that waits on the viewer, as Today shows it. The caller renders it only when the server says the decision is
 * the viewer's, and passes that answer as `needsYou`; without it the card is drawn neutral, never orange. `kind` and `title`
 * are text only: agent-written titles never become markup here.
 */
export function DecisionCard({ kind, title, detail, actions, aside, needsYou, small = false }: { kind: string; title: string; detail?: React.ReactNode; actions?: React.ReactNode; aside?: React.ReactNode; needsYou: boolean; small?: boolean }) {
  const id = useId();
  return (
    <article
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-kind`}
      data-slot="decision-card"
      data-needs-you={needsYou}
      className={cn(
        "grid grid-cols-1 items-center gap-[22px] rounded-[14px] border bg-surface shadow-raised",
        needsYou ? "border-need-line" : "border-border",
        small ? "px-5 py-4 min-[761px]:grid-cols-[minmax(0,1fr)_auto]" : "p-4 min-[761px]:grid-cols-[220px_minmax(0,1fr)_auto]",
      )}
    >
      {!small && aside !== undefined ? <div className="min-w-0">{aside}</div> : null}
      <div className="flex min-w-0 flex-col gap-1">
        <p id={`${id}-kind`} className={cn("flex items-center gap-[7px] text-[12.5px] font-semibold", needsYou ? "text-need" : "text-muted-foreground")}>
          <span aria-hidden className={cn("inline-block size-2 rounded-full", needsYou ? "bg-need" : "bg-muted-foreground")} />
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
