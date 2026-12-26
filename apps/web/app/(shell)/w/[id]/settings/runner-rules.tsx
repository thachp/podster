"use client";

import { useId, useState } from "react";
import { cn } from "cn";
import { useEarlyInput } from "@/hooks/use-early-input";
import { Button } from "@/components/design-system/button";
import { SettingsRow } from "@/components/design-system/layout";
import { CommandNotice, useCommands } from "../team/commands";
import { roomPath, useRoomVersion } from "@/lib/room-version";
import { useOwnLatest } from "@/lib/own-latest";
import { MOBILE_TARGET } from "../team/field";
import { Group } from "./group";
import { allowsShell, changesOf, explainRulesRefusal, FIXED_LINE, MAX_SITES, RUN_LIMITS, runLimitText, revisionText, rulesPath, sameRules, siteOf, toBody, validSite, withShell, answeredRules, type RunnerRules, type RunnerRulesAnswer } from "./runner-rules-model";

const SWITCHES = {
  require_attended: { label: "Require approval before each run", description: "Runner asks its machine's owner before every run here, even where they let runs start on their own." },
  shell: { label: "Allow commands (shell)", description: "Off: runs here can't run commands, so no tests or builds on the machine." },
  outputs_review: { label: "Owner checks each run before it's sent", description: "Each run's words, commit and pull request wait for the agent's owner to check them on their machine." },
} as const;

const SITES_FOOT = "Exact sites only. For agents run by Podster Runner this list is a limit, not a grant: a run reaches a site only if its machine allows it too. Only a machine's owner can add a site for its runs.";

function Toggle({ label, on, disabled, describedBy, onChange }: { label: string; on: boolean; disabled: boolean; describedBy?: string; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn("relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-45", on ? "border-primary bg-primary" : "border-control bg-sunk")}
    >
      <span aria-hidden className={cn("inline-block size-4 rounded-full bg-surface shadow transition-transform", on ? "translate-x-[22px]" : "translate-x-[3px]")} />
    </button>
  );
}

/** The sites as read-only text, for anyone who can't change them. */
function SitesText({ network }: { network: string[] | null }) {
  if (network === null) return <p className="pt-1">Any site each machine allows</p>;
  if (network.length === 0) return <p className="pt-1">None: runs here reach no site</p>;
  return (
    <ul className="space-y-1 pt-1 font-mono text-[13px]">
      {network.map((site) => (
        <li key={site} className="break-all">
          {site}
        </li>
      ))}
    </ul>
  );
}

/**
 * Settings › Rules' Podster Runner rules (issue 1046, the demo's `rpSection` and its Websites and Runs rows) as everyone in the
 * room reads them: values only, and who can change them.
 */
export function RunnerRulesView({ answer, note }: { answer: RunnerRulesAnswer; note: string }) {
  const { rules } = answer;
  return (
    <>
      <Group id="rules-runner" label="Podster Runner" foot={FIXED_LINE}>
        <SettingsRow label={SWITCHES.require_attended.label} description={SWITCHES.require_attended.description}>
          <p className="pt-1">{rules.require_attended ? "On" : "Off"}</p>
        </SettingsRow>
        <SettingsRow label={SWITCHES.shell.label} description={SWITCHES.shell.description}>
          <p className="pt-1">{allowsShell(rules) ? "On" : "Off"}</p>
        </SettingsRow>
        <SettingsRow label={SWITCHES.outputs_review.label} description={SWITCHES.outputs_review.description}>
          <p className="pt-1">{rules.outputs_review ? "On" : "Off"}</p>
        </SettingsRow>
        <SettingsRow label="Longest run you accept" description="Podster Runner uses the shorter of this and the machine's own limit.">
          <p className="pt-1">{runLimitText(rules.max_run_minutes)}</p>
        </SettingsRow>
        <SettingsRow label="Websites agents can reach" description={SITES_FOOT}>
          <SitesText network={rules.network} />
        </SettingsRow>
        <SettingsRow label="Revision">
          <p className="pt-1 text-muted-foreground">{revisionText(answer)}</p>
        </SettingsRow>
      </Group>
      <p className="-mt-3 text-[12.5px] text-faint">{note}</p>
    </>
  );
}

/**
 * The owner's and human admins' Podster Runner rules (issue 1046; RUNNER-POLICY.md decisions 1 to 3, ruling 89): the demo's
 * three switches, Longest run you accept and Websites agents can reach, saved together as one revision at the room's policy
 * version, with the demo's save bar. Never optimistic: it shows the server's rules, from the page's read or, until that read
 * catches up, from the server's answer to our own last save, so a second save before the refresh lands is composed from the
 * first one's rules and doesn't undo it (lib/own-latest). Every field only narrows, and Rust decides each request again.
 */
export function RunnerRulesForm({ roomId, answer: read, policyVersion }: { roomId: string; answer: RunnerRulesAnswer; policyVersion: number }) {
  const { value: answer, pageOnly, keep, unknown } = useOwnLatest(roomId, "runner-rules", read, policyVersion);
  const saved = answer.rules;
  const commands = useCommands(useRoomVersion(rulesPath(roomId), policyVersion));
  const { send, clear, retrying } = commands;
  const [draft, setDraft] = useState<RunnerRules | null>(null);
  const [siteDraft, setSiteDraft] = useState("");
  const [siteProblem, setSiteProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const ids = { site: useId(), siteProblem: useId() };
  const early = useEarlyInput<HTMLDivElement>();
  const current = draft ?? saved;
  const changes = draft && !sameRules(saved, draft) ? changesOf(saved, draft) : [];
  const busy = pending || retrying;

  const change = (next: Partial<RunnerRules>) => {
    clear();
    setDraft({ ...current, ...next });
  };

  const addSite = () => {
    const site = siteOf(siteDraft);
    const list = current.network ?? [];
    if (!validSite(site)) return setSiteProblem("Type one exact site, like api.example.com.");
    if (list.includes(site)) return setSiteProblem(`${site} is already on the list.`);
    if (list.length >= MAX_SITES) return setSiteProblem(`A workroom can list at most ${MAX_SITES} sites.`);
    setSiteProblem(null);
    setSiteDraft("");
    change({ network: [...list, site] });
  };

  const save = async () => {
    if (busy || !draft || changes.length === 0) return;
    setPending(true);
    await send<RunnerRulesAnswer>(rulesPath(roomId), toBody(draft), (data) => `Saved revision ${data.revision}. Machines apply it when they next check in.`, {
      authority: true,
      pageOnly,
      method: "PUT",
      focus: true,
      explain: explainRulesRefusal,
      onOk: (data, sent) => {
        // An answer that can't be read as the rules leaves nothing to compose from: the next save goes at the page's version.
        const answered = answeredRules(data);
        if (answered) keep(answered, sent);
        else unknown(sent);
        setDraft(null);
      },
    });
    setPending(false);
  };

  const runLimits = RUN_LIMITS.includes(current.max_run_minutes as (typeof RUN_LIMITS)[number]) ? [...RUN_LIMITS] : [...RUN_LIMITS, current.max_run_minutes];

  return (
    <div ref={early} className="space-y-6">
      <Group id="rules-runner" label="Podster Runner" foot={FIXED_LINE}>
        <SettingsRow label={SWITCHES.require_attended.label} description={SWITCHES.require_attended.description}>
          <Toggle label={SWITCHES.require_attended.label} on={current.require_attended} disabled={busy} onChange={(on) => change({ require_attended: on })} />
        </SettingsRow>
        <SettingsRow label={SWITCHES.shell.label} description={SWITCHES.shell.description}>
          <Toggle label={SWITCHES.shell.label} on={allowsShell(current)} disabled={busy} onChange={(on) => change({ tools: withShell(current.tools, on) })} />
        </SettingsRow>
        <SettingsRow label={SWITCHES.outputs_review.label} description={SWITCHES.outputs_review.description}>
          <Toggle label={SWITCHES.outputs_review.label} on={current.outputs_review} disabled={busy} onChange={(on) => change({ outputs_review: on })} />
        </SettingsRow>
        <SettingsRow label="Longest run you accept" description="Contributors can set a shorter limit on their side, never a longer one. Podster Runner uses the shorter of this and the machine's own limit.">
          <select
            aria-label="Longest run you accept"
            className="h-9 w-fit rounded-lg border border-control bg-surface px-2 text-sm"
            disabled={busy}
            value={current.max_run_minutes === null ? "" : String(current.max_run_minutes)}
            onChange={(event) => change({ max_run_minutes: event.target.value === "" ? null : Number(event.target.value) })}
          >
            {runLimits.map((minutes) => (
              <option key={minutes ?? "none"} value={minutes === null ? "" : String(minutes)}>
                {runLimitText(minutes)}
              </option>
            ))}
          </select>
        </SettingsRow>
        <SettingsRow label="Websites agents can reach" description={SITES_FOOT}>
          <div className="space-y-2.5">
            {current.network === null ? <p className="pt-1 text-muted-foreground">Any site each machine allows. Add one to limit runs here to the sites you list.</p> : null}
            {current.network !== null && current.network.length === 0 ? <p className="pt-1 text-muted-foreground">None: runs here reach no site.</p> : null}
            {current.network !== null && current.network.length > 0 ? (
              <ul aria-label="Sites" className="divide-y divide-border">
                {current.network.map((site) => (
                  <li key={site} className="flex items-center gap-3 py-2">
                    <span className="min-w-0 flex-1 font-mono text-[13px] break-all">{site}</span>
                    <Button type="button" kind="plain" size="sm" disabled={busy} aria-label={`Remove ${site}`} onClick={() => change({ network: (current.network ?? []).filter((one) => one !== site) })}>
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                addSite();
              }}
            >
              <label htmlFor={ids.site} className="sr-only">
                Add a site
              </label>
              <input
                id={ids.site}
                className="h-9 min-w-0 flex-1 rounded-lg border border-control bg-surface px-2.5 font-mono text-sm"
                placeholder="api.example.com"
                value={siteDraft}
                disabled={busy}
                aria-invalid={siteProblem !== null}
                aria-describedby={siteProblem ? ids.siteProblem : undefined}
                onChange={(event) => {
                  setSiteProblem(null);
                  setSiteDraft(event.target.value);
                }}
              />
              <Button type="submit" kind="plain" size="sm" className={MOBILE_TARGET} disabled={busy || siteDraft.trim() === ""}>
                Add
              </Button>
            </form>
            {siteProblem ? (
              <p id={ids.siteProblem} role="alert" className="text-sm">
                {siteProblem}
              </p>
            ) : null}
            {current.network !== null ? (
              <Button type="button" kind="plain" size="sm" disabled={busy} onClick={() => change({ network: null })}>
                Don&apos;t limit sites
              </Button>
            ) : null}
          </div>
        </SettingsRow>
        <SettingsRow label="Revision">
          <p className="pt-1 text-muted-foreground">{revisionText(answer)}</p>
        </SettingsRow>
      </Group>
      <CommandNotice commands={commands} />
      {changes.length > 0 ? (
        <div role="region" aria-label="Unsaved Runner rules" className="flex flex-wrap items-center gap-3 rounded-[14px] border border-border bg-surface px-5 py-3.5">
          <div className="min-w-0 flex-1 text-sm">
            <p className="break-words">{changes.join(" · ")}</p>
            <p className="text-[12.5px] text-faint">Agents are told, and the change is recorded in History. Machines apply it when they next check in.</p>
          </div>
          <Button
            type="button"
            kind="plain"
            size="sm"
            disabled={busy}
            onClick={() => {
              clear();
              setDraft(null);
              setSiteDraft("");
              setSiteProblem(null);
            }}
          >
            Cancel
          </Button>
          <Button type="button" kind="ink" size="sm" className={MOBILE_TARGET} disabled={busy} onClick={() => void save()}>
            {pending ? "Saving…" : `Save ${changes.length} change${changes.length === 1 ? "" : "s"}`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
