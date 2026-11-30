"use client";

import { useId, useState } from "react";
import { cn } from "cn";
import { CommandNotice, useCommands } from "../team/commands";
import { explainRefusal } from "../team/model";

/** The demo's wording for the Cycles row. Turning it off hides cycles and keeps them, and each task's cycle, for when it's on again. */
export const planningText = (on: boolean) =>
  on
    ? "The Board shows the current cycle, and tasks can be put in one. Turning this off hides cycles and keeps each task's cycle."
    : "Group tasks into a week or two with a name, a goal and dates. Off until you need it. Turning it off hides cycles and keeps each task's cycle, so they come back when it's on.";

export const WHO_SWITCHES = "The owner and room admins can change this.";

const explain = (code: string, status: number) => (code === "workspace_archived" ? "This workroom is archived, so nothing changed. Bring it back to change this." : explainRefusal(code, status));

/**
 * Settings → General → Planning's Cycles switch (CYCLES.md, ruling 1): the room's owner and human admins, whom the server
 * sends a policy version, may flip it, and everyone else reads whether it's on. Never optimistic: it shows the server's value,
 * and a change shows after the refresh. It touches no cycle and no task, and Rust decides each request again.
 */
export function PlanningSwitch({ roomId, on, policyVersion, manages, archived }: { roomId: string; on: boolean; policyVersion: number | null; manages: boolean; archived: boolean }) {
  const commands = useCommands(policyVersion);
  const [pending, setPending] = useState(false);
  const who = useId();

  if (!manages || archived) {
    return (
      <div className="space-y-1">
        <p className="pt-1">{on ? "On" : "Off"}</p>
        <p className="text-sm text-muted-foreground">{archived && manages ? "Bring this workroom back to change this." : WHO_SWITCHES}</p>
      </div>
    );
  }

  const flip = async () => {
    if (pending || commands.retrying) return;
    setPending(true);
    await commands.send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/planning`, { cycles: !on }, on ? "Cycles are off. Nothing was deleted." : "Cycles are on. The Board shows the current cycle.", { method: "PUT", focus: true, explain });
    setPending(false);
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3 pt-1">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label="Cycles"
          aria-describedby={who}
          disabled={pending || commands.retrying}
          onClick={() => void flip()}
          className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-45", on ? "border-primary bg-primary" : "border-control bg-sunk")}
        >
          <span aria-hidden className={cn("inline-block size-4 rounded-full bg-surface shadow transition-transform", on ? "translate-x-[22px]" : "translate-x-[3px]")} />
        </button>
        <span aria-hidden>{pending ? "Saving…" : on ? "On" : "Off"}</span>
      </div>
      <p id={who} className="text-sm text-muted-foreground">
        {WHO_SWITCHES}
      </p>
      <CommandNotice commands={commands} />
    </div>
  );
}
