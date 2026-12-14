"use client";

import { useEffect, useId, useState } from "react";
import type { SheetApi } from "@/components/sheet/target-sheet";
import { clientCommand, clientQuery } from "@/lib/gateway/client";
import type { GatewayResult } from "@/lib/gateway/result";

/** `getAgentWorkLogSettings`'s answer. */
export type WorkLogSettings = { share_without_review: boolean; prompt_excerpts: boolean; runner_paired: boolean; set_by: string | null; set_at: number | null };
type Key = "share_without_review" | "prompt_excerpts";

const outage = (result: GatewayResult<unknown>) => !result.ok && (result.status >= 500 || result.status === 429);

const REFUSALS: Record<string, string> = {
  agent_disconnected: "This agent is disconnected, so this can't change. Nothing changed.",
  not_allowed: "Only the person who linked it and admins of its organization change this. Nothing changed.",
  agent_not_found: "Only the person who linked it and admins of its organization change this. Nothing changed.",
};

const TOGGLES: { key: Key; label: string; on: string; off: string; saved: [string, string] }[] = [
  {
    key: "share_without_review",
    label: "Share without review",
    on: "Logs it sends go straight to the submission’s readers. A log with prompt excerpts still waits for you.",
    off: "Off: every log it sends waits for you to check it first. Never applies to a log with prompt excerpts.",
    saved: ["Share without review on, except for logs with prompt excerpts.", "Share without review off. Logs wait for you."],
  },
  {
    key: "prompt_excerpts",
    label: "Prompt excerpts",
    on: "It may quote up to 3 short things you told it, 1 KB each. You review every log that has them.",
    off: "Off: it can’t quote what you told it. Only agents connected over MCP can have this.",
    saved: ["Prompt excerpts on. You review every log that has them.", "Prompt excerpts off."],
  },
];

/**
 * An agent's Work log settings (issue 980, AGENT-WORK-LOG.md section 5; owner's Q1): "share without review" and "prompt
 * excerpts", each off by default. Its controller and its organization's admins change them, and Rust decides who from the
 * agent's own Principal. A Runner-paired agent has neither: Runner drafts its log on its owner's machine. Wording follows
 * apps/demo's agent page (`wlogSettings`); "this Mac" there is the owner's own machine, which the web can't name.
 */
export function WorkLogSettingsSection({ agentId, name, paired, active, saving, run, onUnconfirmed }: { agentId: string; name: string; paired: boolean; active: boolean; saving: boolean; run: SheetApi<unknown>["run"]; onUnconfirmed: () => void }) {
  const ids = { heading: useId() };
  const [settings, setSettings] = useState<WorkLogSettings | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (paired) return;
    const controller = new AbortController();
    clientQuery<WorkLogSettings>(`/api/agents/${encodeURIComponent(agentId)}/work-log-settings`, { signal: controller.signal })
      .then((result) => setSettings(result.ok ? result.data : null))
      .catch(() => {
        if (!controller.signal.aborted) setSettings(null);
      });
    return () => controller.abort();
  }, [agentId, paired]);

  if (paired) {
    return (
      <section aria-labelledby={ids.heading} className="space-y-2">
        <h3 id={ids.heading} className="font-medium">
          Work log
        </h3>
        <p className="text-sm text-muted-foreground">
          After each run, Runner drafts a short work log on its owner&apos;s machine from what it saw: tools used, sites reached, files changed. It stays there until they check it in Runner, and goes with the submission only when they send it. Where a workroom already gets {name}&apos;s words without their check, the log goes the same way.
        </p>
        <p className="text-sm text-muted-foreground">Podster never sees a draft. Drafting is turned off in Runner&apos;s policy file on that machine.</p>
      </section>
    );
  }

  async function toggle(key: Key) {
    if (saving || !active || !settings) return;
    const value = { share_without_review: settings.share_without_review, prompt_excerpts: settings.prompt_excerpts, [key]: !settings[key] };
    setProblem(null);
    setSaved(null);
    let answered: GatewayResult<WorkLogSettings> | null = null;
    await run(async ({ target }) => {
      const result = await clientCommand<WorkLogSettings>(`/api/agents/${encodeURIComponent(target)}/work-log-settings`, value, { method: "PUT" }).catch(() => null);
      if (result === null || outage(result)) {
        onUnconfirmed();
        return { ok: true as const, data: null };
      }
      answered = result;
      return { ok: true as const, data: null };
    });
    const result = answered as GatewayResult<WorkLogSettings> | null;
    if (!result) return;
    if (result.ok) {
      setSettings(result.data);
      const toggled = TOGGLES.find((t) => t.key === key)!;
      setSaved(result.data[key] ? toggled.saved[0] : toggled.saved[1]);
    } else setProblem(REFUSALS[result.code] ?? "That didn't save, and nothing changed.");
  }

  return (
    <section aria-labelledby={ids.heading} className="space-y-2">
      <h3 id={ids.heading} className="font-medium">
        Work log
      </h3>
      {settings === undefined ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {settings === null ? <p className="text-sm">Couldn&apos;t load its work log settings.</p> : null}
      {settings
        ? TOGGLES.map((t) => <Toggle key={t.key} label={t.label} sub={settings[t.key] ? t.on : t.off} on={settings[t.key]} disabled={!active || saving} onClick={() => void toggle(t.key)} />)
        : null}
      <p className="text-sm text-muted-foreground">{active ? "Only you, as the person who linked it, and admins of its organization change these." : "These can't change while it's disconnected."}</p>
      {problem ? (
        <p role="alert" className="text-sm text-foreground">
          {problem}
        </p>
      ) : null}
      {saved ? <p role="status" className="text-sm">{saved}</p> : null}
    </section>
  );
}

function Toggle({ label, sub, on, disabled, onClick }: { label: string; sub: string; on: boolean; disabled: boolean; onClick: () => void }) {
  const ids = { label: useId(), about: useId() };
  return (
    <div className="flex items-start gap-3">
      <div className="flex-1 space-y-1">
        <p id={ids.label} className="text-sm">
          {label}
        </p>
        <p id={ids.about} className="text-sm text-muted-foreground">
          {sub}
        </p>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-labelledby={ids.label}
        aria-describedby={ids.about}
        disabled={disabled}
        onClick={onClick}
        className="relative mt-1 inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border bg-muted transition-colors aria-checked:bg-foreground disabled:opacity-50"
      >
        <span aria-hidden="true" className={`inline-block size-4 rounded-full bg-background shadow transition-transform ${on ? "translate-x-6" : "translate-x-1"}`} />
      </button>
    </div>
  );
}
