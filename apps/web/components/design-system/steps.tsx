import { Check } from "lucide-react";
import { cn } from "cn";

export type StepState = "done" | "now" | "later";

/** The demo's numbered steps, such as Add an agent's pairing. An ordered list, so its count and order are announced. */
export function Steps({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <ol aria-label={label} data-slot="steps" className="flex flex-col">
      {children}
    </ol>
  );
}

const STATE_WORD: Record<StepState, string> = { done: "Done", now: "Current step", later: "Not yet" };

/**
 * One step: its number, or a tick once done, then its title, a one-line summary once done, and its body while it's the
 * current one. The current step is marked `aria-current`, never orange: a step is the person's progress through a form, not
 * something the server says needs them.
 */
export function Step({ n, state, title, summary, children }: { n: number; state: StepState; title: string; summary?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <li aria-current={state === "now" ? "step" : undefined} data-state={state} className="flex gap-3.5 border-b border-border py-4 last:border-b-0">
      <span
        aria-hidden
        className={cn(
          "grid size-[26px] flex-none place-items-center rounded-full text-xs font-semibold",
          state === "done" ? "bg-done text-done-foreground" : state === "now" ? "border-[1.5px] border-foreground text-foreground" : "border-[1.5px] border-border text-muted-foreground",
        )}
      >
        {state === "done" ? <Check strokeWidth={3} className="size-3.5" /> : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5">
        <p className={cn("pt-0.5 font-semibold", state === "later" && "text-muted-foreground")}>
          {title}
          <span className="sr-only">{`, ${STATE_WORD[state]}`}</span>
        </p>
        {state === "done" && summary ? <p className="text-sm text-muted-foreground">{summary}</p> : null}
        {state === "now" ? children : null}
      </div>
    </li>
  );
}
