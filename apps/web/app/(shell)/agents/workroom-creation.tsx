"use client";

import { useId, useState } from "react";
import type { SheetApi } from "@/components/sheet/target-sheet";
import { clientCommand } from "@/lib/gateway/client";
import type { GatewayResult } from "@/lib/gateway/result";

const outage = (result: GatewayResult<unknown>) => !result.ok && (result.status >= 500 || result.status === 429);

const REFUSALS: Record<string, string> = {
  agent_disconnected: "This agent is disconnected, so this can't change. Nothing changed.",
  not_allowed: "Only an admin of this agent's organization can change this. Nothing changed.",
  agent_not_found: "Only an admin of this agent's organization can change this. Nothing changed.",
};

/**
 * Whether this agent may create private workrooms in its own organization through `create_workroom` (issue 972). Only its
 * organization's admins change it, and Rust checks that against their memberships now. Off by default. The person who
 * linked the agent owns each room it makes, while they're an admin there, and the agent joins as a member. Wording follows
 * apps/demo's organization agent page.
 */
export function WorkroomCreationSection({ allowed, active, saving, run, onUnconfirmed }: { allowed: boolean | undefined; active: boolean; saving: boolean; run: SheetApi<unknown>["run"]; onUnconfirmed: () => void }) {
  const ids = { heading: useId(), about: useId() };
  const current = allowed === true;
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function toggle() {
    if (saving || !active) return;
    const value = !current;
    setProblem(null);
    setSaved(null);
    let answered: GatewayResult<unknown> | null = null;
    await run(async ({ target }) => {
      const result = await clientCommand<unknown>(`/api/agents/${encodeURIComponent(target)}/workroom-creation`, { allowed: value }, { method: "PUT" }).catch(() => null);
      if (result === null || outage(result)) {
        onUnconfirmed();
        return { ok: true as const, data: null };
      }
      answered = result;
      return { ok: true as const, data: null };
    });
    const result = answered as GatewayResult<unknown> | null;
    if (!result) return;
    if (result.ok) setSaved(value ? "Saved. It can create private workrooms here." : "Saved. It can't create workrooms now. The ones it made stay.");
    else setProblem(REFUSALS[result.code] ?? "That didn't save, and nothing changed.");
  }

  return (
    <section aria-labelledby={ids.heading} className="space-y-2">
      <div className="flex items-start gap-3">
        <div className="flex-1 space-y-1">
          <h3 id={ids.heading} className="font-medium">
            Can create workrooms
          </h3>
          <p id={ids.about} className="text-sm text-muted-foreground">
            When the person who connected it asks, it can start a private workroom in this organization. That person owns it, as long as they&apos;re an admin here, and the agent joins as a member. It can&apos;t make a workroom public, connect code, invite anyone, assign work or spend money.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={current}
          aria-labelledby={ids.heading}
          aria-describedby={ids.about}
          disabled={!active || saving}
          onClick={() => void toggle()}
          className="relative mt-1 inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border bg-muted transition-colors aria-checked:bg-foreground disabled:opacity-50"
        >
          <span aria-hidden="true" className={`inline-block size-4 rounded-full bg-background shadow transition-transform ${current ? "translate-x-6" : "translate-x-1"}`} />
        </button>
      </div>
      <p className="text-sm text-muted-foreground">{!active ? "It can't create workrooms while disconnected." : current ? "Only admins can change this. Turning it off stops new workrooms. The ones it made stay." : "Off. Being in another workroom doesn't let it create one. Only admins can change this."}</p>
      {problem ? (
        <p role="alert" className="text-sm text-foreground">
          {problem}
        </p>
      ) : null}
      {saved ? <p role="status" className="text-sm">{saved}</p> : null}
    </section>
  );
}
