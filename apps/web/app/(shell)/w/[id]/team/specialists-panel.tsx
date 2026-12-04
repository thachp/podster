"use client";

import { useEffect, useRef, useState } from "react";
import { cn } from "cn";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/design-system/layout";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import { MOBILE_TARGET } from "./field";
import { asSpecialists, draftChanges, isOffered, listedSpecialists, sameList, specialistDescription, specialistLabel, specialistNarrows, specialistProblem, stoppedTasks, toggled, usableSpecialists, type AgentSpecialists } from "./specialists-model";

export const specialistsPath = (roomId: string, agent: string) => `/api/v1/workspaces/${encodeURIComponent(roomId)}/members/${encodeURIComponent(agent)}/specialists`;

/**
 * Team › agent › Specialists (issue 749, slice 3; apps/demo's `specPanel`). For the room's owner and human admins: what the
 * agent's Runner offers, a switch for each to allow it here, Auto as a way to run, and "Never" for approving, merging,
 * releasing and changing access. A change is a draft until Save, and the box says which running task it stops. Members
 * see one line and nothing else. Rust decides every grant; a specialist only narrows what the agent may do.
 */
export function SpecialistsPanel({ roomId, agentId, agentName, manages, archived }: { roomId: string; agentId: string; agentName: string; manages: boolean; archived: boolean }) {
  const [read, setRead] = useState<AgentSpecialists | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // One key per draft, so sending the same draft again after a lost answer gets the stored answer.
  const key = useRef(crypto.randomUUID());

  useEffect(() => {
    if (!manages) return;
    const controller = new AbortController();
    void clientQuery<unknown>(specialistsPath(roomId, agentId), { signal: controller.signal })
      .then((result) => {
        const checked = result.ok ? asSpecialists(result.data) : null;
        if (checked) setRead(checked);
        else if (result.ok) setFailed("Couldn't read this agent's specialists. Try again.");
        else setFailed(specialistProblem(result.code) ?? "Couldn't read this agent's specialists. Try again.");
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [manages, roomId, agentId]);

  const heading = (
    <h3 id="access-specialists" className="font-medium">
      Specialists
    </h3>
  );

  if (!manages) {
    return (
      <section aria-labelledby="access-specialists" className="space-y-1">
        {heading}
        <p className="text-sm text-muted-foreground">Only the owner and human admins see and choose which specialists {agentName} may run here. What it ran shows in each task&apos;s activity.</p>
      </section>
    );
  }
  if (!read) {
    return (
      <section aria-labelledby="access-specialists" className="space-y-1">
        {heading}
        {/* A status, not an alert: the Sheet's own refusals are its alerts, and this read is only part of it. */}
        <p className="text-sm text-muted-foreground" role="status">
          {failed ?? "Reading…"}
        </p>
      </section>
    );
  }

  const listed = listedSpecialists(read);
  if (listed.length === 0) {
    return (
      <section aria-labelledby="access-specialists" className="space-y-1">
        {heading}
        <p className="text-sm text-muted-foreground">{agentName} offers no specialists. Only its owner can offer them, from their own machine.</p>
      </section>
    );
  }

  const current = draft ?? read.granted;
  const { adds, removes } = draftChanges(read, current);
  const stops = stoppedTasks(read, current);
  const usable = usableSpecialists(read, current);

  const flip = (id: string) => {
    setNotice(null);
    const next = toggled(current, id);
    key.current = crypto.randomUUID();
    setDraft(sameList(next, read.granted) ? null : next);
  };

  const save = async () => {
    if (!draft) return;
    setSaving(true);
    setNotice(null);
    const result = await clientCommand<AgentSpecialists>(specialistsPath(roomId, agentId), { specialists: draft }, { method: "PUT", idempotencyKey: key.current });
    setSaving(false);
    const saved = result.ok ? asSpecialists(result.data) : null;
    if (saved) {
      setRead(saved);
      setDraft(null);
      key.current = crypto.randomUUID();
      setNotice("Saved. Its owner is told.");
    } else {
      setNotice((!result.ok && specialistProblem(result.code)) || "Couldn't save. Try again.");
    }
  };

  return (
    <section aria-labelledby="access-specialists" className="space-y-3">
      {heading}
      <p className="text-sm text-muted-foreground">Its owner&apos;s Runner can run {agentName} as one of these. Allowing one lets you assign tasks to it here. It never gives {agentName} more than what it may do here, above: it only narrows it.</p>
      <ul className="divide-y rounded-lg border text-sm">
        {listed.map((id) => {
          const on = current.includes(id);
          const offered = isOffered(read, id);
          return (
            <li key={id} className="flex items-center gap-3 p-3">
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span>
                  {specialistLabel(id)} <span className="font-mono text-[11.5px] text-faint">{id}</span>
                </span>
                <small className="text-[12.5px] text-muted-foreground">{specialistDescription(id)}</small>
                <small className="text-[12px] text-faint">{specialistNarrows(id)}</small>
                {offered ? null : <small className="text-[12px] text-faint">Its owner&apos;s Runner doesn&apos;t offer this now. Your choice is kept, but no task can use it until it&apos;s offered again.</small>}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={`Allow ${specialistLabel(id)} here`}
                // A switch can only turn off what's no longer offered: nothing new can be allowed that isn't offered.
                disabled={saving || archived || (!on && !offered)}
                onClick={() => flip(id)}
                className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-45", on ? "border-primary bg-primary" : "border-control bg-sunk")}
              >
                <span aria-hidden className={cn("inline-block size-4 rounded-full bg-surface shadow transition-transform", on ? "translate-x-[22px]" : "translate-x-[3px]")} />
              </button>
            </li>
          );
        })}
        <li className="flex items-center gap-3 p-3">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span>Auto</span>
            <small className="text-[12px] text-faint">A way to run, not a role. {agentName} runs the specialists you allow, one after another, and picks the order. It can&apos;t pick any other.</small>
          </span>
          <span className="whitespace-nowrap text-faint">{usable.length ? `${usable.length} to pick from` : "Allow one first"}</span>
        </li>
        <li className="flex items-center gap-3 p-3">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span>Approve, merge, release, change access</span>
            <small className="text-[12px] text-faint">No specialist gives these, Product manager included.</small>
          </span>
          <span className="text-faint">Never</span>
        </li>
      </ul>
      {adds.length || removes.length ? (
        <div className="space-y-2 rounded-lg bg-muted p-3 text-sm" role="group" aria-label="Pending change">
          <p>{[...adds.map((id) => `Allows: ${specialistLabel(id)}`), ...removes.map((id) => `Stops allowing: ${specialistLabel(id)}`)].join(" · ")}</p>
          {stops.map((task) => (
            <p key={task.task_id} className="text-[13px] text-muted-foreground">
              A task running as {specialistLabel(task.specialist)} stops at its Runner&apos;s next check, and the task comes back to you.
            </p>
          ))}
          <div className="flex flex-wrap gap-2">
            <Button type="button" className={MOBILE_TARGET} disabled={saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save"}
            </Button>
            <Button type="button" variant="outline" className={MOBILE_TARGET} disabled={saving} onClick={() => setDraft(null)}>
              Cancel
            </Button>
          </div>
          <p className="text-[12.5px] text-faint">Its owner is told about the change.</p>
        </div>
      ) : null}
      {notice ? (
        <Notice tone="info" role="status" className="text-sm">
          {notice}
        </Notice>
      ) : null}
      {archived ? <p className="text-sm text-muted-foreground">Read-only while this workroom is archived.</p> : null}
      <p className="text-[12.5px] text-faint">Its owner chooses which specialists {agentName} offers, on their own machine. You and human admins choose which it may run here. Neither choice changes its role or what it may do.</p>
    </section>
  );
}
