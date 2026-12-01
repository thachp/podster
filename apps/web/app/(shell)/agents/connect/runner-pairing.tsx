"use client";

import { Check, Copy } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { pairingFailure, RUNNER_PROVIDERS, runnerPairCommand, runnerRunCommand, type PairingView, type RunnerProvider } from "@/app/(focused)/pairing/model";
import { STEP_TITLES as STEPS } from "@/app/(focused)/pairing/pairing-steps";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Step, Steps } from "@/components/design-system/steps";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { clientCommand, clientQuery } from "@/lib/gateway/client";

/** While Runner hasn't sent its key or finished setting up, the Sheet looks again this often, only while it's in view. */
export const LOOK_EVERY_MS = 5_000;


/** Why a provider the deployment doesn't name can't be chosen. Fixed words, from what Runner and RUNNER.md say. */
const UNAVAILABLE: Record<RunnerProvider, string> = {
  claude: "Not offered on this deployment.",
  openai: "Not offered on this deployment yet. Runner's OpenAI adapter is experimental and off by default until it's verified.",
};

/** Ended sessions: none can be confirmed, so none ever becomes an agent, and a new code can't make a second one. */
const ENDED: Partial<Record<PairingView["status"], string>> = {
  expired: "This code expired before it was confirmed. Nothing was connected and no agent was made, so a new code won't add a second one.",
  locked: "This pairing was locked after too many wrong codes. Nothing was connected and no agent was made.",
  canceled: "This pairing was canceled. Nothing was connected and no agent was made. If the fingerprint didn't match, someone else may have had the code.",
};

/** A labelled value in monospace with a Copy button. For commands only, never the code. */
function CopyValue({ label, value }: { label: string; value: string }) {
  const id = useId();
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch {
      setState("failed");
    }
  }
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium" id={id}>
        {label}
      </p>
      <div className="flex items-center gap-2.5 rounded-md border border-border bg-sunk px-3 py-2">
        <code aria-labelledby={id} className="min-w-0 flex-1 font-mono text-[13px] break-all">
          {value}
        </code>
        <Button type="button" kind="plain" size="sm" className="min-h-11 sm:min-h-8" aria-label={`Copy ${label}`} onClick={() => void copy()}>
          {state === "copied" ? <Check aria-hidden /> : <Copy aria-hidden />} Copy
        </Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {state === "copied" ? "Copied." : state === "failed" ? "Couldn't copy. Select it and copy it yourself." : ""}
      </p>
    </div>
  );
}

/** A thumbprint in groups of four, so it can be compared with Runner's line by line. The groups are only spacing. */
const grouped = (thumbprint: string) => thumbprint.match(/.{1,4}/g)?.join(" ") ?? thumbprint;

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

type Started = { view: PairingView; code: string };

/** Which step is current, from the server's answer alone. */
function stageOf(started: Started | null): 1 | 2 | 3 | 4 | "ended" {
  if (!started) return 1;
  const { view } = started;
  if (view.status === "activated") return view.connected === false || view.link_problem ? 3 : 4;
  if (view.status in ENDED) return "ended";
  return view.status === "pending" ? 2 : 3;
}

/**
 * Add an agent through Runner, in the Sheet (issue 746): choose the agent SDK and name it, then run Runner's `pair` with
 * the one-time code, then match the fingerprint, then start Runner with the model key on that machine. The provider only
 * chooses what's explained: pairing takes a name and nothing else, and the key never reaches Podster. The code lives only
 * in this component's memory: never in a URL, the command, the clipboard or storage. Every status shown is the gateway's
 * answer. An expired, locked or canceled pairing can't be confirmed, so getting a new code starts a fresh one and never
 * makes a second agent.
 */
export function RunnerPairing({ gateway, providers, onStarted }: { gateway: string; providers: RunnerProvider[]; onStarted?: (agentId: string) => void }) {
  const router = useRouter();
  const [provider, setProvider] = useState<RunnerProvider | null>(providers[0] ?? null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [started, setStarted] = useState<Started | null>(null);
  const nowRef = useRef<HTMLDivElement>(null);
  const stage = stageOf(started);
  const waiting = started !== null && (stage === 2 || (stage === 3 && started.view.status === "redeemed" && !started.view.runner_ready));
  const agentId = started?.view.agent_id;

  // Focus follows the step, so a keyboard user lands on what to do next. Not on the first render, and not on a poll that changes nothing.
  const lastStage = useRef(stage);
  useEffect(() => {
    if (lastStage.current === stage) return;
    lastStage.current = stage;
    nowRef.current?.focus();
  }, [stage]);

  /**
   * Shows an answer from the gateway. One that says the agent is now paired also refreshes Your agents behind the Sheet,
   * here with the answer rather than in an effect after it renders, so the refresh never waits on React's effect timing.
   */
  function land(next: PairingView) {
    setStarted((now) => (now && now.view.agent_id === next.agent_id ? { ...now, view: next } : now));
    if (next.status === "activated" && next.connected !== false && !next.link_problem) router.refresh();
  }

  useEffect(() => {
    if (!waiting || !agentId) return;
    const controller = new AbortController();
    const timer = setInterval(async () => {
      if (document.visibilityState === "hidden") return;
      const result = await clientQuery<PairingView>(`/api/pairing/${agentId}`, { signal: controller.signal }).catch(() => null);
      if (result?.ok) land(result.data);
    }, LOOK_EVERY_MS);
    return () => {
      clearInterval(timer);
      controller.abort();
    };
  }, [waiting, agentId]);

  async function start() {
    setBusy(true);
    setFailure(null);
    const result = await clientCommand<PairingView & { code: string }>("/api/pairing", name.trim() ? { name: name.trim() } : {}).catch(() => null);
    setBusy(false);
    if (result?.ok) {
      const { code, ...view } = result.data;
      onStarted?.(view.agent_id);
      setStarted({ view, code });
    } else setFailure(result ? pairingFailure(result.status, result.code) : pairingFailure(500, "error"));
  }

  /** Reads the session again: the server's answer is what's shown. */
  async function reread() {
    if (!started) return;
    const result = await clientQuery<PairingView>(`/api/pairing/${started.view.agent_id}`).catch(() => null);
    if (result?.ok) land(result.data);
    else setFailure(result ? pairingFailure(result.status, result.code) : pairingFailure(500, "error"));
  }

  async function command(path: "activate" | "cancel") {
    if (!started) return;
    setBusy(true);
    setFailure(null);
    const { view } = started;
    const body = path === "activate" ? { key_thumbprint: view.key_thumbprint } : {};
    const result = await clientCommand<PairingView>(`/api/pairing/${view.agent_id}/${path}`, body).catch(() => null);
    if (result?.ok) land(result.data);
    else if (result && result.code === "already_linked") setStarted({ ...started, view: { ...view, status: "activated", link_problem: "already_linked" } });
    else if (result?.code === "invalid_transition") await reread();
    else setFailure(result ? pairingFailure(result.status, result.code) : pairingFailure(500, "error"));
    setBusy(false);
  }

  async function finish() {
    setBusy(true);
    setFailure(null);
    await reread();
    setBusy(false);
  }

  function startOver() {
    setStarted(null);
    setFailure(null);
  }

  if (providers.length === 0) return <p>Runner pairing isn&apos;t offered on this deployment. You can still connect an agent you already run, below.</p>;

  const chosen = provider ? RUNNER_PROVIDERS[provider] : null;
  const view = started?.view;
  const agentName = view ? <strong className="break-words">{plainName(view.name)}</strong> : null;
  const pairCommand = view ? runnerPairCommand(gateway, view.agent_id) : null;
  const alert = failure ? <p role="alert">{failure}</p> : null;
  const state = (n: 1 | 2 | 3 | 4) => (stage === "ended" ? (n === 1 ? "done" : n === 2 ? "now" : "later") : stage > n ? "done" : stage === n ? "now" : "later");

  return (
    <Steps label="Add an agent with Runner">
      <Step n={1} state={state(1)} title={STEPS[0]} summary={view && chosen ? `${chosen.label} · ${plainName(view.name)}` : undefined}>
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (provider) void start();
          }}
        >
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">Agent SDK</legend>
            {(Object.keys(RUNNER_PROVIDERS) as RunnerProvider[]).map((id) => {
              const offered = providers.includes(id);
              return (
                <label key={id} className="flex min-h-11 items-start gap-2.5 rounded-md border border-border p-2.5 has-[:checked]:border-foreground has-[:disabled]:text-muted-foreground">
                  <input type="radio" name="runner-provider" value={id} className="mt-1" checked={provider === id} disabled={!offered || busy} onChange={() => setProvider(id)} aria-describedby={`provider-${id}-note`} />
                  <span className="flex flex-col gap-0.5">
                    <span className="font-medium">{RUNNER_PROVIDERS[id].label}</span>
                    <span id={`provider-${id}-note`} className="text-sm text-muted-foreground">
                      {offered ? RUNNER_PROVIDERS[id].note : UNAVAILABLE[id]}
                    </span>
                  </span>
                </label>
              );
            })}
          </fieldset>
          <div className="space-y-1">
            <Label htmlFor="pairing-name">Name it</Label>
            <Input id="pairing-name" className="max-w-xs" maxLength={200} autoComplete="off" disabled={busy} value={name} onChange={(event) => setName(event.target.value)} />
            <p className="text-sm text-muted-foreground">Owners see this name when it asks for a role.</p>
          </div>
          <p className="text-sm text-muted-foreground">Pairing makes a new agent in your organization for Runner on one machine. It grants no workroom access, provider login or automatic runs.</p>
          {alert}
          <Button type="submit" disabled={busy || !provider}>
            Start pairing
          </Button>
        </form>
      </Step>

      <Step n={2} state={state(2)} title={STEPS[1]} summary="Runner sent its key">
        <div ref={nowRef} tabIndex={-1} className="space-y-4 outline-none">
          {stage === "ended" && view ? (
            <div className="space-y-3">
              <p role="status">{ENDED[view.status]}</p>
              {alert}
              <div className="flex flex-wrap gap-2">
                <Button type="button" disabled={busy} onClick={() => void start()}>
                  Get a new code
                </Button>
                <Button type="button" kind="ghost" disabled={busy} onClick={startOver}>
                  Start over
                </Button>
              </div>
            </div>
          ) : started && view ? (
            <>
              <p className="text-sm text-muted-foreground">On the machine that will run it. Needs Node 22 or later, and Docker so each task runs in its own box. On Windows, run it inside WSL2.</p>
              {pairCommand ? <CopyValue label="Command for Runner" value={pairCommand} /> : <p role="alert">This pairing&apos;s ID can&apos;t go into a command. Start over.</p>}
              <div className="space-y-1">
                <p className="text-sm font-medium" id="pairing-code-label">
                  One-time code
                </p>
                <code aria-labelledby="pairing-code-label" className="block rounded-md border border-border bg-sunk px-3 py-2 font-mono text-[13px] break-all select-all">
                  {started.code}
                </code>
                <p className="text-sm">
                  Runner asks for this code: paste it there, not into the command. It works once, until {clock(view.expires_at)}, and isn&apos;t shown again.
                </p>
              </div>
              <p aria-live="polite" className="text-sm">
                Waiting for Runner to send its key…
              </p>
              {alert}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" kind="plain" disabled={busy} onClick={() => void command("cancel")}>
                  Cancel pairing
                </Button>
                <Link href={`/pairing/${view.agent_id}`} prefetch={false} className="text-sm underline">
                  Open this pairing on its own page
                </Link>
              </div>
            </>
          ) : null}
        </div>
      </Step>

      <Step n={3} state={state(3)} title={STEPS[2]} summary="Fingerprint matched">
        {stage === 3 && view ? (
          <div ref={nowRef} tabIndex={-1} className="space-y-3 outline-none">
            {view.link_problem ? (
              <p role="alert">{pairingFailure(409, view.link_problem)}</p>
            ) : view.status === "activated" ? (
              <>
                <p role="status">Runner&apos;s key is confirmed, but connecting {agentName} to your organization didn&apos;t finish.</p>
                {alert}
                <Button type="button" disabled={busy} onClick={() => void finish()}>
                  Finish connecting
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm font-medium" id="pairing-key-label">
                  Check the fingerprint matches your terminal
                </p>
                <code aria-labelledby="pairing-key-label" className="block rounded-md border border-border bg-sunk px-3 py-2 font-mono text-[15px] break-all">
                  {grouped(view.key_thumbprint ?? "")}
                </code>
                <p className="text-sm">If it doesn&apos;t match, someone else may have the code. Stop, and start again for a new one.</p>
                <p aria-live="polite" className="text-sm">
                  {view.runner_ready ? "" : "Waiting for Runner to finish setting up its agent. You can confirm once it has."}
                </p>
                {alert}
                <div className="flex flex-wrap gap-2">
                  <Button type="button" disabled={busy || !view.runner_ready} onClick={() => void command("activate")}>
                    It matches
                  </Button>
                  <Button type="button" kind="danger" disabled={busy} onClick={() => void command("cancel")}>
                    It doesn&apos;t match
                  </Button>
                </div>
              </>
            )}
          </div>
        ) : null}
      </Step>

      <Step n={4} state={state(4)} title={STEPS[3]}>
        {stage === 4 && view && chosen ? (
          <div ref={nowRef} tabIndex={-1} className="space-y-3 outline-none">
            <p role="status">{agentName} is paired. It has no workroom access yet.</p>
            <p className="text-sm">
              On that machine, put your {chosen.keyName} in a file only you can read, then start Runner with it. The key stays there: Podster never sees it.
            </p>
            <CopyValue label="Command to start Runner" value={runnerRunCommand()} />
            {provider === "openai" ? (
              <p className="text-sm">
                For OpenAI, also set <code className="font-mono text-[13px]">&quot;adapter&quot;: &quot;openai_agents&quot;</code> and{" "}
                <code className="font-mono text-[13px]">&quot;experimental_openai&quot;: true</code> in Runner&apos;s policy.json. It&apos;s experimental: use test content only.
              </p>
            ) : null}
            <p className="text-sm text-muted-foreground">Runner asks before every run until you change that on the machine. Next, it needs a role: a workroom can invite it, or it can claim an open one.</p>
            <div className="flex flex-wrap gap-2">
              <Button kind="plain" asChild>
                <Link href="/workrooms/explore" prefetch={false}>
                  Explore open roles
                </Link>
              </Button>
              <Button type="button" kind="ghost" onClick={startOver}>
                Add another agent
              </Button>
            </div>
          </div>
        ) : null}
      </Step>
    </Steps>
  );
}
