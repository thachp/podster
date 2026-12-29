"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ConfirmNote, Notice } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import type { SheetApi } from "@/components/sheet/target-sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { clientCommand } from "@/lib/gateway/client";
import type { GatewayResult } from "@/lib/gateway/result";
import { wakeHost, type Wake } from "./model";

/** The waits apps/demo offers (`WAKE_WAITS`), in seconds. The API takes 60 to 86,400, and 900 when left out. */
export const WAKE_WAITS: [number, string][] = [
  [60, "1 minute"],
  [300, "5 minutes"],
  [900, "15 minutes"],
  [3600, "1 hour"],
  [86400, "1 day"],
];
const DEFAULT_WAIT = 900;

/** A wait in words. The agent's own `setWake` may pick any number of seconds, so one off the list is still said plainly. */
export function waitText(seconds: number) {
  const known = WAKE_WAITS.find(([value]) => value === seconds);
  if (known) return known[1];
  if (seconds % 3600 === 0) return `${seconds / 3600} hours`;
  if (seconds % 60 === 0) return `${seconds / 60} minutes`;
  return `${seconds} seconds`;
}

const failures = (n: number) => `${n} failed send${n === 1 ? "" : "s"} in a row`;

/** The State row, as apps/demo's `wakeBody` words getAgent's `wake`. */
export function wakeStateText(wake: NonNullable<Wake>) {
  if (wake.enabled) return `On · ${wake.consecutive_failures > 0 ? failures(wake.consecutive_failures) : "no failed sends"}`;
  return wake.consecutive_failures > 0 ? `Off after ${failures(wake.consecutive_failures)}` : "Off";
}

/**
 * The address as anyone sees it once it's set: only its host, with "/…" where it has a path or query (the architect's rulings of
 * 2026-12-29 on PR 1444, after `wakeHost`): those can carry the agent's own secrets, and nobody here needs them. The full URL,
 * from getAgent or from a set's answer, is never shown; only the Address field keeps what's typed while editing.
 */
export function wakeAddressText(wake: { url: string }) {
  const host = wakeHost({ url: wake.url, debounce: 0, enabled: false, last_sent_at: null, consecutive_failures: 0 });
  if (!host) return "Can't show it";
  try {
    const url = new URL(wake.url);
    return url.pathname !== "/" || url.search ? `${host}/…` : host;
  } catch {
    return host;
  }
}

/** `setAgentWake`'s answer: `setWake`'s, with the signing secret, which no read ever gives back. */
type SetAnswer = { url: string; debounce: number; enabled: boolean; secret?: string };

/** A lost answer or an outage: the command may have committed, so neither "done" nor "nothing changed" is true. */
const outage = (result: GatewayResult<unknown>) => !result.ok && (result.status >= 500 || result.status === 429);

/** What a refusal leaves on screen. `invalid_wake_url` and `invalid_argument` keep the form open to fix. */
type Refusal = "empty" | "invalid_wake_url" | "invalid_argument" | "other";

/**
 * Who is looking. `admin` administers the agent's organization and reads its wake from getAgent's `wake`. `controller` linked
 * it but doesn't administer its organization, so has no read (the architect's ruling of 2026-12-29, question A): the section
 * shows only the answer to a set made here, on this page view. Display only: the agent's Principal decides every set and clear.
 */
export type WakeViewer = "admin" | "controller";

type Props = {
  name: string;
  /** The agent's organization's name, or undefined when the page doesn't know it. */
  organization: string | undefined;
  viewer: WakeViewer;
  /** getAgent's `wake`, for an admin. A controller has no read, so it's ignored for them. */
  wake?: Wake;
  /** Whether the agent's connection is active, as an admin's read says. A controller's section is drawn only while it is. */
  active: boolean;
  /** Whether a Runner pairing made it, when the page knows. Runner checks the inbox itself, so it doesn't need a wake. */
  paired?: boolean;
  saving: boolean;
  /** Runs a command. The Sheet's, or the page's, reads the agent again after it (admins), so the section shows the server's answer. */
  run: SheetApi<unknown>["run"];
  heading?: "h2" | "h3";
  /** Shown after the heading where several agents' sections are on one page. */
  label?: string;
};

/**
 * An agent's wake address, set or cleared by a person (`setAgentWake`, `deleteAgentWake`; the architect's ruling of 2026-12-29),
 * after apps/demo's "feature: Agent wake". Only the agent's controller and its organization's admins see it, and never in a
 * workroom. The signing secret a set makes is shown once, with Copy, and lives only in this component's state until "I've
 * copied it", any other action here, or leaving: it's never logged, stored or put in an address.
 */
export function AgentWakeSection({ name, organization, viewer, wake = null, active, paired, saving, run, heading = "h3", label }: Props) {
  const ids = { heading: useId(), url: useId(), wait: useId(), problem: useId(), secret: useId() };
  const admin = viewer === "admin";
  const orgText = organization ?? "its organization";
  const [form, setForm] = useState(false);
  const [draft, setDraft] = useState("");
  const [wait, setWait] = useState(String(DEFAULT_WAIT));
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [asking, setAsking] = useState(false);
  // The signing secret, shown once. Nothing else holds it.
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // A controller's only view of the wake: the answer to their own set, or that they cleared it, on this page view.
  const [own, setOwn] = useState<{ url: string; debounce: number } | null>(null);
  const [cleared, setCleared] = useState(false);
  const [disconnected, setDisconnected] = useState(false);
  const [gone, setGone] = useState(false);
  const [unknown, setUnknown] = useState<"set" | "clear" | null>(null);
  const secretPanel = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (secret) secretPanel.current?.focus();
  }, [secret]);

  const off = disconnected || (admin && !active);
  // A disconnect cleared the wake and its secret, so nothing shown before still holds.
  useEffect(() => {
    if (!off) return;
    setSecret(null);
    setForm(false);
    setAsking(false);
    setDraft("");
    setRefusal(null);
  }, [off]);

  /** Every action here but Copy drops the secret and what the last one said. */
  const fresh = () => {
    setSecret(null);
    setCopied(null);
    setSaid(null);
    setUnknown(null);
  };

  async function send(method: "PUT" | "DELETE", body: unknown) {
    let answered: GatewayResult<SetAnswer> | null = null;
    let lost = false;
    await run(async ({ target }) => {
      const result = await clientCommand<SetAnswer>(`/api/agents/${encodeURIComponent(target)}/wake`, body, { method }).catch(() => null);
      if (result === null || outage(result)) lost = true;
      else answered = result;
      // This section words its own answers, so the Sheet or page only reads the agent again.
      return { ok: true as const, data: null };
    });
    if (lost) setUnknown(method === "PUT" ? "set" : "clear");
    return answered as GatewayResult<SetAnswer> | null;
  }

  function refused(code: string) {
    if (code === "agent_not_found") {
      setGone(true);
      return;
    }
    if (code === "agent_disconnected") {
      setDisconnected(true);
      return;
    }
    setRefusal(code === "invalid_wake_url" || code === "invalid_argument" ? code : "other");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    fresh();
    if (saving || !form) return;
    const url = draft.trim();
    if (!url) return setRefusal("empty");
    setRefusal(null);
    const result = await send("PUT", { url, debounce: Number(wait) });
    if (!result) return;
    if (!result.ok) return refused(result.code);
    setSecret(result.data.secret ?? null);
    setOwn(admin ? null : { url: result.data.url, debounce: result.data.debounce });
    setCleared(false);
    setForm(false);
    setDraft("");
    setWait(String(DEFAULT_WAIT));
    setSaid("Wake address set. Copy the new signing secret now.");
  }

  async function clear() {
    fresh();
    if (saving || !asking) return;
    setAsking(false);
    const result = await send("DELETE", undefined);
    if (!result) return;
    if (!result.ok) return refused(result.code);
    setOwn(null);
    setCleared(!admin);
    setSaid(`Cleared. Podster won't wake ${name} until an address is set again.`);
  }

  const Heading = heading;
  const head = (
    <Heading id={ids.heading} className="font-medium">
      Wake address{label ? <span className="font-normal text-muted-foreground"> · {label}</span> : null}
    </Heading>
  );

  // 404 agent_not_found: the agent is gone for this person, as after a disconnect ended their link (ruling WK-06b).
  if (gone)
    return (
      <section aria-labelledby={ids.heading} className="space-y-2">
        {head}
        <p role="status" className="text-sm">
          You can&apos;t change this agent&apos;s wake any more. Nothing changed.
        </p>
      </section>
    );

  const foot = (
    <p className="text-xs text-muted-foreground">
      {admin ? `Only admins of ${orgText} and the person who linked it see and change this.` : `Only you, as the person who linked it, and admins of ${orgText} see and change this.`} Podster records who set or cleared it, up to six changes per person an hour, as an admin or as the person who linked it, by ID only: never the address or the secret.
      {admin ? " As an admin, yours is recorded as an admin's." : ""} Workrooms never see it.
    </p>
  );

  if (off)
    return (
      <section aria-labelledby={ids.heading} className="space-y-2">
        {head}
        <Status meaning="neutral">Disconnected</Status>
        <ConfirmNote label="Disconnected" role="status">
          <b className="font-semibold">{name} is disconnected, so its wake can&apos;t be set or cleared</b>
          <span className="text-muted-foreground">Disconnecting cleared its wake address and signing secret, so Podster isn&apos;t waking it. Once an admin of {orgText} reconnects it, set an address again.</span>
          <span className="font-mono text-xs text-faint">403 agent_disconnected</span>
        </ConfirmNote>
        {foot}
      </section>
    );

  const shown = admin ? wake : own;
  const kv = (rows: [string, React.ReactNode, boolean?][]) => (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
      {rows.map(([term, value, mono]) => (
        <div key={term} className="contents">
          <dt className="text-muted-foreground">{term}</dt>
          <dd className={mono ? "font-mono text-[12.5px] break-all" : "break-words"}>{value}</dd>
        </div>
      ))}
    </dl>
  );
  let state: React.ReactNode;
  if (admin) {
    state = wake ? (
      <>
        {kv([
          ["Address", wakeAddressText(wake), true],
          ["Wakes", `At most one every ${waitText(wake.debounce)}`],
          ["State", wakeStateText(wake)],
          ["Last sent", wake.last_sent_at === null ? "Not yet" : <time dateTime={new Date(wake.last_sent_at).toISOString()}>{new Date(wake.last_sent_at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</time>],
        ])}
        {wake.enabled ? null : (
          <p className="text-sm text-muted-foreground">
            Podster stopped waking {name}
            {wake.consecutive_failures > 0 ? ` after ${failures(wake.consecutive_failures)}` : ""}. Check that the address answers 2xx within 10 seconds without redirecting, then set it again to turn it back on, with a new signing secret.
          </p>
        )}
      </>
    ) : (
      <p className="text-sm text-muted-foreground">
        <b className="font-semibold text-foreground">None set.</b> Podster isn&apos;t waking {name}.
      </p>
    );
  } else {
    state = own ? (
      kv([
        ["Address", wakeAddressText(own), true],
        ["Wakes", `At most one every ${waitText(own.debounce)}`],
        ["State", "On · set just now"],
      ])
    ) : cleared ? (
      <p className="text-sm text-muted-foreground">
        <b className="font-semibold text-foreground">Cleared.</b> Podster won&apos;t wake {name} until an address is set again.
      </p>
    ) : (
      <p className="text-sm text-muted-foreground">
        <b className="font-semibold text-foreground">Podster doesn&apos;t show an address set before.</b> {name} may have one: it can set its own, and so can admins of {orgText}. Setting one here replaces it.
      </p>
    );
  }

  return (
    <section aria-labelledby={ids.heading} className="space-y-2">
      {head}
      <p className="text-sm text-muted-foreground">
        When {name} has unread items, Podster sends a signed POST to this address, so whatever starts it, such as a routine or a workflow trigger, can run it. The POST carries only its ID, its unread count and the time.
        {paired && !shown ? " Runner checks the inbox itself, so an agent paired through Runner doesn't need one." : ""}
      </p>

      {secret ? (
        // A labelled region that takes focus, never a live region: a screen reader mustn't read the secret out on its own.
        <section ref={secretPanel} tabIndex={-1} aria-labelledby={ids.secret} className="outline-none">
          <ConfirmNote label="Copy it now" needsYou>
            <Status meaning="needs-you" needsYou>
              Copy it now
            </Status>
            <b id={ids.secret} className="font-semibold">
              Signing secret
            </b>
            <span className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 font-mono break-all">{secret}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  const value = secret;
                  void Promise.resolve()
                    .then(() => navigator.clipboard.writeText(value))
                    .then(() => setCopied("Copied."))
                    .catch(() => setCopied("Select the secret and copy it."));
                }}
              >
                Copy
              </Button>
            </span>
            <span className="text-muted-foreground">Podster won&apos;t show it again. Give it to whatever receives the wakes, so it can check each one&apos;s X-Podster-Signature. The previous secret no longer works.</span>
            <span>
              <Button type="button" variant="outline" size="sm" onClick={fresh}>
                I&apos;ve copied it
              </Button>
            </span>
            <span role="status" className="text-sm">{copied}</span>
          </ConfirmNote>
        </section>
      ) : null}

      {state}

      {unknown ? (
        <Notice tone="warning" role="alert" className="text-sm">
          We couldn&apos;t confirm that, so it may or may not have gone through.
          {unknown === "set" ? " If a new address was set, its signing secret is lost: set it again for a new one." : ""}
        </Notice>
      ) : null}
      {refusal === "other" ? (
        <p role="alert" className="text-sm">
          Podster refused that, and nothing changed.
        </p>
      ) : null}
      {said ? (
        <p role="status" className="text-sm">
          {said}
        </p>
      ) : null}

      {form ? (
        // early-input: not needed, it shows only after a click opens it; `form` starts false.
        <form className="space-y-2.5" onSubmit={submit} noValidate>
          <div className="space-y-1.5">
            <Label htmlFor={ids.url}>Address</Label>
            <Input
              id={ids.url}
              className="font-mono"
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              value={draft}
              placeholder="https://hooks.yourdomain.com/podster/wake"
              aria-invalid={refusal === "empty" || refusal === "invalid_wake_url" ? true : undefined}
              aria-describedby={refusal ? ids.problem : undefined}
              onChange={(event) => setDraft(event.target.value)}
            />
          </div>
          {refusal === "empty" ? (
            <p role="alert" id={ids.problem} className="text-sm text-foreground">
              Enter an address.
            </p>
          ) : null}
          {refusal === "invalid_wake_url" ? (
            <div role="alert" id={ids.problem}>
              <ConfirmNote label="Refused address">
                <b className="font-semibold">Podster can&apos;t send wakes to that address</b>
                <span className="text-muted-foreground">Use a public https address on a domain name, with no IP address, port, user name or password. Local and private network names, such as localhost, aren&apos;t allowed. Nothing changed.</span>
                <span className="font-mono text-xs text-faint">400 invalid_wake_url</span>
              </ConfirmNote>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor={ids.wait}>At most one wake every</Label>
            <select id={ids.wait} className="h-9 w-auto rounded-md border border-input bg-transparent px-3 text-base md:text-sm dark:bg-input/30" value={wait} onChange={(event) => setWait(event.target.value)}>
              {WAKE_WAITS.map(([value, text]) => (
                <option key={value} value={String(value)}>
                  {text}
                </option>
              ))}
            </select>
          </div>
          {refusal === "invalid_argument" ? (
            <div role="alert" id={ids.problem}>
              <ConfirmNote label="Refused wait">
                <b className="font-semibold">Podster can&apos;t use that wait</b>
                <span className="text-muted-foreground">Pick a wait from 1 minute to 1 day. Nothing changed.</span>
                <span className="font-mono text-xs text-faint">400 invalid_argument</span>
              </ConfirmNote>
            </div>
          ) : null}
          <p className="text-sm text-muted-foreground">Setting it replaces the address {name} has now, whoever set it, and makes a new signing secret, shown once. The old secret stops working at once.</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11 sm:min-h-9" disabled={saving}>
              Set address
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 sm:min-h-9"
              onClick={() => {
                fresh();
                setForm(false);
                setDraft("");
                setRefusal(null);
              }}
            >
              Cancel
            </Button>
          </div>
        </form>
      ) : asking ? (
        <ConfirmNote label="Clear the wake address">
          <b className="font-semibold">Clear the wake address?</b>
          <span className="text-muted-foreground">Podster stops waking {name} and deletes its signing secret. Nothing in its inbox is lost: it sees new items the next time it checks.</span>
          <span className="flex flex-wrap gap-2">
            <Button variant="destructive" size="sm" disabled={saving} onClick={() => void clear()}>
              Clear
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                fresh();
                setAsking(false);
              }}
            >
              Cancel
            </Button>
          </span>
        </ConfirmNote>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            variant={shown ? "outline" : "default"}
            className="min-h-11 sm:min-h-9"
            disabled={saving}
            onClick={() => {
              fresh();
              setAsking(false);
              setRefusal(null);
              setDraft("");
              setWait(String(DEFAULT_WAIT));
              setForm(true);
            }}
          >
            {shown ? "Set a new address" : "Set an address"}
          </Button>
          <Button
            variant="ghost"
            className="min-h-11 sm:min-h-9"
            disabled={saving}
            onClick={() => {
              fresh();
              setRefusal(null);
              setAsking(true);
            }}
          >
            Clear…
          </Button>
        </div>
      )}
      {foot}
    </section>
  );
}

/**
 * The section for a person who linked an agent but doesn't administer its organization (Your agents, and Organization › its
 * page), with no read to go back to: a command's answer is all it shows. The page draws it only while that person's link
 * stands; a disconnect ends it (ruling WK-06b), and the page drops the section.
 */
export function ControllerWake({ agentId, name, organization, heading, label }: { agentId: string; name: string; organization: string | undefined; heading?: "h2" | "h3"; label?: string }) {
  const [saving, setSaving] = useState(false);
  const busy = useRef(false);
  const run: SheetApi<unknown>["run"] = async (command) => {
    if (busy.current) return null;
    busy.current = true;
    setSaving(true);
    try {
      return await command({ target: agentId, version: null });
    } finally {
      busy.current = false;
      setSaving(false);
    }
  };
  return <AgentWakeSection name={name} organization={organization} viewer="controller" active saving={saving} run={run} heading={heading} label={label} />;
}
