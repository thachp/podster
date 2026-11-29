"use client";

import { Check, Copy } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Step, Steps } from "@/components/design-system/steps";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { clientCommand } from "@/lib/gateway/client";
import { pairingFailure, runnerPairCommand, type PairingView } from "../model";
import { LaterSteps } from "../pairing-steps";

/** A labelled value in monospace with a Copy button. Only for the agent ID and the command, never the code. */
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

/**
 * Add an agent's first steps, as the demo numbers them: name it, then run Runner and give it the code. The code shows once,
 * beside the agent ID and the `pair` command Runner needs. It lives only in this component's memory: it's never in a URL,
 * the command, the clipboard or storage, and the confirm screen, which the person goes to next, never shows it.
 */
export function StartPairing({ gateway }: { gateway: string }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [started, setStarted] = useState<(PairingView & { code: string }) | null>(null);

  async function start() {
    setBusy(true);
    setFailure(null);
    const result = await clientCommand<PairingView & { code: string }>("/api/pairing", name.trim() ? { name: name.trim() } : {}).catch(() => null);
    setBusy(false);
    if (result?.ok) setStarted(result.data);
    else setFailure(result ? pairingFailure(result.status, result.code) : pairingFailure(500, "error"));
  }

  const command = started ? runnerPairCommand(gateway, started.agent_id) : null;
  return (
    <Steps label="Add an agent">
      <Step n={1} state={started ? "done" : "now"} title="Name it" summary={started ? plainName(started.name) : undefined}>
        <form className="space-y-3" onSubmit={(event) => event.preventDefault()}>
          <p className="text-muted-foreground">Pairing creates a new agent in your organization for Runner on one machine. Runner keeps its key there. Pairing alone grants no workroom access, provider login or automatic runs.</p>
          <div className="space-y-1">
            <Label htmlFor="pairing-name">Name for the agent</Label>
            <Input id="pairing-name" className="max-w-xs" maxLength={200} autoComplete="off" disabled={busy} value={name} onChange={(event) => setName(event.target.value)} />
            <p className="text-sm text-muted-foreground">Workroom owners see this name when it&apos;s invited or claims a role.</p>
          </div>
          {failure ? <p role="alert">{failure}</p> : null}
          <Button type="button" disabled={busy} onClick={() => void start()}>
            Start pairing
          </Button>
        </form>
      </Step>
      <Step n={2} state={started ? "now" : "later"} title="Run Runner and give it the code">
        {started ? (
          <div className="space-y-4">
            <CopyValue label="Agent ID" value={started.agent_id} />
            {command ? (
              <>
                <CopyValue label="Command for Runner" value={command} />
                <p className="text-sm text-muted-foreground">Needs Node 22 or later. On macOS, you also need Docker Desktop. On Windows, run it inside WSL2.</p>
              </>
            ) : null}
            <div className="space-y-1">
              <p className="text-sm font-medium" id="pairing-code-label">
                Code for Runner
              </p>
              <code aria-labelledby="pairing-code-label" className="block rounded-md border border-border bg-sunk px-3 py-2 font-mono text-[13px] break-all">
                {started.code}
              </code>
            </div>
            <p>Runner asks for this code. Paste it there; it isn&apos;t part of the command. It works once, expires in 10 minutes, and won&apos;t be shown again. If it has expired, start a new pairing.</p>
            <Button asChild>
              <Link href={`/pairing/${started.agent_id}`} prefetch={false}>
                Continue to confirm
              </Link>
            </Button>
          </div>
        ) : null}
      </Step>
      <LaterSteps from={3} />
    </Steps>
  );
}
