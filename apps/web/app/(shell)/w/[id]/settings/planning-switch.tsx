"use client";

import { useId, useState } from "react";
import { cn } from "cn";
import { forgetIdeasNav } from "@/components/shell/ideas-nav";
import { CommandNotice, useCommands } from "../team/commands";
import { explainRefusal } from "../team/model";
import { IDEAS_WHO, MERGE_WHEN_APPROVED_WHO, WHO_SWITCHES } from "./planning-text";

/**
 * Each room switch Settings holds: where it's sent and under which field, what it's called, what it says once saved, and
 * who may change it.
 */
const SWITCHES = {
  cycles: { path: "planning", field: "cycles", label: "Cycles", off: "Cycles are off. Nothing was deleted.", on: "Cycles are on. The Board shows the current cycle.", who: WHO_SWITCHES },
  // Issue 837: the demo has no Decisions switch, so it's the Cycles switch's pattern, sent to its own route.
  decisions: { path: "decision-log", field: "decisions", label: "Decisions", off: "Decisions is off. Nothing was deleted.", on: "Decisions is on. Every record is back as it was.", who: WHO_SWITCHES },
  // Ideas (issue 919, IDEAS.md section 2): the owner's alone, at the room's policy version, beside Cycles as the demo has it.
  ideas: { path: "ideas/settings", field: "enabled", label: "Ideas", off: "Ideas are off. New ideas are refused; everything sent stays.", on: "Ideas are on. People here can send ideas.", who: IDEAS_WHO },
  // Issue 952: "Allow agent ideas", the owner's alone, on the same route; it counts only while Ideas is on.
  agentIdeas: { path: "ideas/settings", field: "agents_enabled", label: "Allow agent ideas", off: "Agent ideas are off. New ones are refused; the ones sent stay.", on: "Agent ideas are on. Member agents here can send ideas.", who: IDEAS_WHO },
  // The owner's decision of 2026-12-03, on Code and releases, as the demo's toggles there: the owner's alone.
  mergeWhenApproved: {
    path: "merge-when-approved",
    field: "merge_when_approved",
    label: "Merge when approved",
    off: "Merge when approved is off. Merging is a separate step.",
    on: "Merge when approved is on. Approving asks to merge when the approver may.",
    who: MERGE_WHEN_APPROVED_WHO,
  },
} as const;

const explain = (code: string, status: number) => (code === "workspace_archived" ? "This workroom is archived, so nothing changed. Bring it back to change this." : explainRefusal(code, status));

/**
 * Settings → General → Planning's Cycles switch (CYCLES.md, ruling 1) and Decisions switch (issue 837, ruling 16), alike: the
 * room's owner and human admins, whom the server sends a policy version, may flip one, and everyone else reads whether it's on.
 * Never optimistic: it shows the server's value, and a change shows after the refresh. Neither touches a cycle, a task or a
 * decision record, and Rust decides each request again.
 */
export function PlanningSwitch({ roomId, on, policyVersion, manages, archived, setting = "cycles" }: { roomId: string; on: boolean; policyVersion: number | null; manages: boolean; archived: boolean; setting?: keyof typeof SWITCHES }) {
  const which = SWITCHES[setting];
  const commands = useCommands(policyVersion);
  const [pending, setPending] = useState(false);
  const who = useId();

  if (!manages || archived) {
    return (
      <div className="flex flex-col gap-0.5 min-[560px]:items-end">
        <p>{on ? "On" : "Off"}</p>
        <p className="text-[12.5px] text-faint">{archived && manages ? "Bring this workroom back to change this." : which.who}</p>
      </div>
    );
  }

  const flip = async () => {
    if (pending || commands.retrying) return;
    setPending(true);
    // The Sidebar's Ideas follows the switch (issue 919): it asks again rather than keep its last answer for a minute.
    await commands.send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/${which.path}`, { [which.field]: !on }, on ? which.off : which.on, { method: "PUT", focus: true, explain, onOk: setting === "ideas" ? () => forgetIdeasNav(roomId) : undefined });
    setPending(false);
  };

  return (
    <div className="flex flex-col gap-1.5 min-[560px]:items-end">
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={which.label}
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
        {which.who}
      </p>
      <CommandNotice commands={commands} />
    </div>
  );
}
