"use client";

import { useId, useState } from "react";
import { cn } from "cn";
import { CommandNotice, useCommands } from "../team/commands";
import { explainRefusal } from "../team/model";
import { WHO_SWITCHES } from "./planning-text";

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
      <div className="flex flex-col gap-0.5 min-[560px]:items-end">
        <p>{on ? "On" : "Off"}</p>
        <p className="text-[12.5px] text-faint">{archived && manages ? "Bring this workroom back to change this." : WHO_SWITCHES}</p>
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
    <div className="flex flex-col gap-1.5 min-[560px]:items-end">
      <div className="flex items-center gap-3">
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
      <p id={who} className="text-[12.5px] text-faint">
        {WHO_SWITCHES}
      </p>
      <CommandNotice commands={commands} />
    </div>
  );
}
