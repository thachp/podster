import { useId } from "react";
import { cn } from "cn";

/**
 * The demo's next-step card, at the foot of a task's properties: what happens next, and who acts. It's orange only when the
 * caller passes the server's answer for this viewer as `needsYou` (they're the named reviewer, say); a state name alone never
 * makes it so. `kind` is the system's own words, and agent-written text reaches `children` only through `AgentContent` or
 * `plainLine`.
 */
export function NextStep({ kind, needsYou, children, actions }: { kind: string; needsYou: boolean; children?: React.ReactNode; actions?: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-kind`} data-slot="next-step" data-needs-you={needsYou} className={cn("flex min-w-0 flex-col gap-2 rounded-[11px] border p-4", needsYou ? "border-need-line bg-need-soft" : "border-border bg-surface")}>
      <h3 id={`${id}-kind`} className={cn("flex items-center gap-[7px] text-[12.5px] font-semibold", needsYou ? "text-need" : "text-muted-foreground")}>
        {needsYou ? <span aria-hidden className="inline-block size-2 flex-none rounded-full bg-need" /> : null}
        <span className="sr-only">Next step:</span> {kind}
      </h3>
      {children ? <div className="min-w-0 text-sm break-words">{children}</div> : null}
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </section>
  );
}
