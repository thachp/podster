"use client";

import { useId, useRef, useState } from "react";
import { cn } from "cn";
import { seedDesignNav } from "@/components/shell/design-nav";
import { seedIdeasNav } from "@/components/shell/ideas-nav";
import { seedTestingNav } from "@/components/shell/testing-nav";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { useOwnLatest } from "@/lib/own-latest";
import { explainRefusal } from "../team/model";
import { useFeatureToast, useRefocus } from "./feature-toasts";
import { IDEAS_WHO, MERGE_WHEN_APPROVED_WHO, WHO_SWITCHES } from "./planning-text";

/**
 * Each room switch Settings holds: where it's sent and under which field, what it's called, what it says once saved, and
 * who may change it. The feature switches' words name the feature and its new state, for one toast (issue 958).
 */
const SWITCHES = {
  cycles: { path: "planning", field: "cycles", label: "Cycles", off: "Cycles turned off. Every cycle and each task's cycle are kept.", on: "Cycles turned on. The Board shows the current cycle.", who: WHO_SWITCHES },
  // Issue 837: the demo has no Decisions switch, so it's the Cycles switch's pattern, sent to its own route.
  decisions: { path: "decision-log", field: "decisions", label: "Decisions", off: "Decisions turned off. Nothing can be proposed or changed, and every record is kept.", on: "Decisions turned on. Every record is back as it was.", who: WHO_SWITCHES },
  // Ideas (issue 919, IDEAS.md section 2): the owner's alone, at the room's policy version, beside Cycles as the demo has it.
  ideas: { read: "ideas/settings", path: "ideas/settings", field: "enabled", label: "Ideas", off: "Ideas turned off. New submissions are closed, and existing ideas are kept.", on: "Ideas turned on. People here can send ideas.", who: IDEAS_WHO },
  // Issue 952: "Allow agent ideas", the owner's alone, on the same route; it counts only while Ideas is on.
  agentIdeas: { read: "ideas/settings", path: "ideas/settings", field: "agents_enabled", label: "Allow agent ideas", off: "Agent ideas turned off. New agent ideas are refused, and the ones sent are kept.", on: "Agent ideas turned on. Member agents here can send ideas.", who: IDEAS_WHO },
  // Testing (issue 976, TESTING.md section 2): the owner's or a human admin's, at the room's policy version, beside Decisions.
  testing: { read: "testing/settings", path: "testing/settings", field: "enabled", label: "Testing", off: "Testing turned off. New reports are refused, and every report is kept.", on: "Testing turned on. People and agents here can file test reports.", who: WHO_SWITCHES },
  // Deliverables (issue 977, DELIVERABLES.md section 5): the owner's or a human admin's, at the room's policy version, beside Testing.
  deliverables: {
    read: "deliverables/settings",
    path: "deliverables/settings",
    field: "enabled",
    label: "Require a deliverable on new tasks",
    off: "Deliverables optional again. Every task keeps the deliverable it has.",
    on: "Deliverables required. Each new task needs at least one type; older tasks are left as they are.",
    who: WHO_SWITCHES,
  },
  // Design (issue 979, DESIGN-DEMO.md section 2): the owner's or a human admin's, at the room's policy version, after Ship.
  // Off takes nothing down: the current Demo keeps serving until someone retires it.
  design: { path: "design/settings", field: "enabled", label: "Design", off: "Design turned off. The current Demo keeps serving until someone retires it.", on: "Design turned on. Its page is in the Sidebar.", who: WHO_SWITCHES },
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
 * Settings → General → Features' Cycles switch (CYCLES.md, ruling 1), Ideas switch (issue 919) and Decisions switch (issue 837,
 * ruling 16), and Code and releases' Merge when approved: whoever the server sends a policy version and leave to change it may
 * flip one, and everyone else reads whether it's on. Never optimistic: it shows the server's value, and a change shows once
 * the server has answered it, held until the page's refresh catches up (lib/own-latest). Inside Features (issue 958) the outcome is one toast; elsewhere it's the notice under the switch. None touches
 * a cycle, a task, an idea or a decision record, and Rust decides each request again.
 */
export function PlanningSwitch({ roomId, on: read, policyVersion, manages, archived, setting = "cycles" }: { roomId: string; on: boolean; policyVersion: number | null; manages: boolean; archived: boolean; setting?: keyof typeof SWITCHES }) {
  const which = SWITCHES[setting];
  // What our own last flip set, until the page's read catches up, so a second flip before the refresh lands flips that.
  const { value: on, pageOnly, keep } = useOwnLatest(roomId, `switch:${setting}`, read, policyVersion);
  const commands = useCommands(useRoomVersion("read" in which ? `${roomPath(roomId)}/${which.read}` : roomPath(roomId), policyVersion));
  const [pending, setPending] = useState(false);
  const who = useId();
  const toasts = useFeatureToast(commands, which.label, !on);
  const control = useRef<HTMLButtonElement>(null);
  const refocus = useRefocus(control, pending || commands.retrying, toasts);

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
    refocus();
    // The Sidebar's Ideas follows the switch once it saves (issues 919 and 958): shown while it's on, gone while it's off.
    const next = !on;
    await commands.send(`/api/v1/workspaces/${encodeURIComponent(roomId)}/${which.path}`, { [which.field]: next }, next ? which.on : which.off, {
      method: "PUT",
      whole: true,
      pageOnly,
      focus: !toasts,
      explain,
      onOk: (data, sent) => {
        // The value as the server answered it where it names one, else what we sent.
        const answered = data !== null && typeof data === "object" ? (data as Record<string, unknown>)[which.field] : undefined;
        const now = typeof answered === "boolean" ? answered : next;
        keep(now, sent);
        if (setting === "ideas") seedIdeasNav(roomId, now);
        else if (setting === "testing") seedTestingNav(roomId, now);
        else if (setting === "design") seedDesignNav(roomId, now);
      },
    });
    setPending(false);
  };

  return (
    <div className="flex flex-col gap-1.5 min-[560px]:items-end">
      <div className="flex items-center gap-3">
        <button
          ref={control}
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
      {/* Inside Features only an unknown outcome or a signed-out person stays here; the rest is a toast (issue 958). */}
      <CommandNotice commands={commands} />
    </div>
  );
}

/**
 * A switch the viewer can't flip, shown greyed with why, as the demo's Design row is for members and in a locked room
 * (follow-up of PR 1090's review). It sends nothing.
 */
export function DisabledSwitch({ label, on, why }: { label: string; on: boolean; why: string }) {
  const note = useId();
  return (
    <div className="flex flex-col gap-1.5 min-[560px]:items-end">
      <div className="flex items-center gap-3">
        <button
          type="button"
          role="switch"
          aria-checked={on}
          aria-label={label}
          aria-describedby={note}
          disabled
          aria-disabled="true"
          title={why}
          className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border outline-none disabled:opacity-45", on ? "border-primary bg-primary" : "border-control bg-sunk")}
        >
          <span aria-hidden className={cn("inline-block size-4 rounded-full bg-surface shadow", on ? "translate-x-[22px]" : "translate-x-[3px]")} />
        </button>
        <span aria-hidden>{on ? "On" : "Off"}</span>
      </div>
      <p id={note} className="text-[12.5px] text-faint">
        {why}
      </p>
    </div>
  );
}
