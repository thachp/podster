"use client";

import { useEffect, useId, useRef, useState } from "react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { clientCommand } from "@/lib/gateway/client";
import type { SheetApi } from "@/components/sheet/target-sheet";
import type { GatewayResult } from "@/lib/gateway/result";
import { A2aRotation, type EndpointSend, type RotationAnswer } from "./a2a-rotation";
import { endpointHost, endpointLabel, endpointUrlProblem, TOKEN_LABEL, type A2aEndpoint } from "./model";

/** What the Sheet gives this section: its runner, so a change reloads the agent, and whether something's already running. */
type Props = {
  name: string;
  endpoint: A2aEndpoint | undefined;
  active: boolean;
  saving: boolean;
  run: SheetApi<unknown>["run"];
  onUnconfirmed: () => void;
};

/** A verify's 429s are the API's own refusals, which changed nothing: they're worded, not read as a lost answer. */
const COUNTED = new Set(["verify_attempts_exhausted", "verify_rate_limited"]);
/** And a 503 that says Podster can't seal a token or secret: a definite refusal, where nothing changed. */
const REFUSED = new Set(["token_storage_unavailable"]);
const outage = (result: GatewayResult<unknown>) => !result.ok && !REFUSED.has(result.code) && (result.status >= 500 || (result.status === 429 && !COUNTED.has(result.code)));

const REFUSALS: Record<string, string> = {
  invalid_endpoint_url: "That URL can't be used: it must be public HTTPS on a DNS name, with no IP address, port or credentials.",
  token_storage_unavailable: "Podster can't store a token right now. Set the endpoint without one, or try again later.",
  agent_disconnected: "This agent is disconnected, so its endpoint can't be set.",
};

/**
 * The agent's A2A endpoint on its Sheet (M3 step 15, decision 119): where Podster sends it task offers. An organization admin
 * can see it, set it and remove it, as the agent can. The signing secret is shown once, right after a set makes one, and the
 * token is write-only: neither is ever read back. Rotating either with an overlap (rulings 122 and 124) is `A2aRotation`.
 */
export function A2aEndpointSection({ name, endpoint, active, saving, run, onUnconfirmed }: Props) {
  const ids = { url: useId(), token: useId(), problem: useId() };
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  // Bumped by every action of this section's own, so a secret the rotation showed is cleared too: never two at once.
  const [epoch, setEpoch] = useState(0);
  const resetShown = () => setEpoch((n) => n + 1);
  // One confirmation at a time: removing the endpoint, or replacing its signing secret.
  const [confirming, setConfirming] = useState<"remove" | "rotate" | null>(null);
  // Where focus goes back to after the secret panel or a dialog closes.
  const trigger = useRef<HTMLButtonElement | null>(null);
  const changeButton = useRef<HTMLButtonElement | null>(null);
  const rotateButton = useRef<HTMLButtonElement | null>(null);
  const removeButton = useRef<HTMLButtonElement | null>(null);
  const secretPanel = useRef<HTMLDivElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    if (secret) secretPanel.current?.focus();
  }, [secret]);
  /** Back to the button that started it, else to Change, else to the section's heading, as after a removal. */
  const returnFocus = () => {
    const back = [trigger.current, changeButton.current].find((el) => el?.isConnected);
    (back ?? heading.current)?.focus();
  };
  /** A token is only ever for the URL it was typed with, so any change to the URL, or leaving the form, clears it. */
  const editUrl = (value: string) => {
    setUrl(value);
    setToken("");
  };
  // The form replaces the buttons, so focus goes back to Change once it's rendered again.
  const refocusChange = useRef(false);
  useEffect(() => {
    if (editing || !refocusChange.current) return;
    refocusChange.current = false;
    (changeButton.current ?? heading.current)?.focus();
  }, [editing]);
  const closeForm = () => {
    refocusChange.current = true;
    setEditing(false);
    setToken("");
    setUrl("");
  };
  const host = endpointHost(endpoint);
  const path = (target: string) => `/api/agents/${encodeURIComponent(target)}/a2a-endpoint`;

  async function send(body: unknown, method: "PUT" | "DELETE" | "POST", route: "" | "/verify" | "/nudge" = "") {
    setProblem(null);
    // Before the command is sent, so whatever it answers shows on its own.
    resetShown();
    let answered: GatewayResult<RotationAnswer & { signing_secret?: string }> | null = null;
    await run(async ({ target }) => {
      const result = await clientCommand<RotationAnswer & { signing_secret?: string }>(path(target) + route, body, { method }).catch(() => null);
      if (result === null || outage(result)) {
        onUnconfirmed();
        return { ok: true as const, data: null };
      }
      answered = result;
      // This section words its own refusals, so the Sheet only reloads.
      return { ok: true as const, data: null };
    });
    return answered as GatewayResult<RotationAnswer & { signing_secret?: string }> | null;
  }
  const rotationSend: EndpointSend = (route, body, method) => send(body, method, route);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const wrong = endpointUrlProblem(url);
    if (wrong) return setProblem(wrong);
    const result = await send({ url: url.trim(), ...(token ? { token } : {}) }, "PUT");
    if (!result) return;
    if (!result.ok) return setProblem(REFUSALS[result.code] ?? "Podster couldn't set it.");
    setSecret(result.data.signing_secret ?? null);
    // A new secret takes focus itself. Otherwise it goes back to Change.
    refocusChange.current = !result.data.signing_secret;
    trigger.current = null;
    setEditing(false);
    setToken("");
    setUrl("");
  }

  async function rotate() {
    if (!endpoint) return;
    const result = await send({ url: endpoint.url, rotate_secret: true }, "PUT");
    if (result?.ok) setSecret(result.data.signing_secret ?? null);
    else if (result) setProblem(REFUSALS[result.code] ?? "Podster couldn't make a new secret.");
  }

  async function remove() {
    setConfirming(null);
    setSecret(null);
    const result = await send(undefined, "DELETE");
    if (result && !result.ok) setProblem("Podster couldn't remove it.");
  }

  return (
    <section aria-labelledby="agent-a2a" className="space-y-2">
      <h3 id="agent-a2a" ref={heading} tabIndex={-1} className="font-medium">
        A2A endpoint
      </h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-foreground">Status</dt>
        <dd className="break-words">
          {endpointLabel(endpoint)}
          {host ? ` · ${host}` : ""}
        </dd>
        {endpoint ? (
          <>
            <dt className="text-muted-foreground">Token</dt>
            <dd className={endpoint.token_state === "unreadable" ? "text-foreground" : undefined}>{TOKEN_LABEL[endpoint.token_state]}</dd>
            {endpoint.consecutive_failures > 0 ? (
              <>
                <dt className="text-muted-foreground">Failed sends</dt>
                <dd>{endpoint.consecutive_failures} in a row</dd>
              </>
            ) : null}
          </>
        ) : null}
      </dl>
      <p className="text-xs text-muted-foreground">Podster sends task offers here, and reads back what the agent reports. It grants nothing in any workroom.</p>
      {endpoint && !endpoint.enabled ? <p className="text-sm text-foreground">Off, so nothing is sent. Setting it again turns it back on.</p> : null}
      {endpoint ? (
        <A2aRotation
          name={name}
          endpoint={endpoint}
          active={active && !editing}
          saving={saving}
          send={rotationSend}
          resetKey={epoch}
          onAction={() => {
            setSecret(null);
            setProblem(null);
          }}
        />
      ) : null}

      {secret ? (
        <div role="status" ref={secretPanel} tabIndex={-1} aria-labelledby="agent-a2a-secret" className="space-y-1 rounded-lg border p-3 text-sm">
          <p id="agent-a2a-secret" className="font-medium">Signing secret, shown only now</p>
          <p className="font-mono break-all">{secret}</p>
          <p className="text-xs text-muted-foreground">Give it to the agent to check each request's signature. Podster won't show it again: if it's lost, make a new one.</p>
          <Button variant="outline" size="sm" onClick={() => { setSecret(null); returnFocus(); }}>
            Done
          </Button>
        </div>
      ) : null}
      {problem ? (
        <p role="alert" id={ids.problem} className="text-sm text-foreground">
          {problem}
        </p>
      ) : null}

      {active && editing ? (
        // early-input: not needed, it shows only after a click opens it; `editing` starts false.
        <form className="space-y-2" onSubmit={save} noValidate>
          <div className="space-y-1">
            <Label htmlFor={ids.url}>Endpoint URL</Label>
            <Input id={ids.url} type="url" inputMode="url" autoComplete="off" value={url} onChange={(e) => editUrl(e.target.value)} aria-describedby={problem ? ids.problem : undefined} required />
          </div>
          <div className="space-y-1">
            <Label htmlFor={ids.token}>Bearer token (optional)</Label>
            <Input id={ids.token} type="password" autoComplete="new-password" data-1p-ignore="" data-lpignore="true" value={token} onChange={(e) => setToken(e.target.value)} />
            <p className="text-xs text-muted-foreground">Stored encrypted and never shown again. Leave it empty to keep the one stored for the same URL.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-11 sm:min-h-9" disabled={saving}>
              Save
            </Button>
            <Button type="button" variant="outline" className="min-h-11 sm:min-h-9" onClick={closeForm}>
              Cancel
            </Button>
          </div>
        </form>
      ) : active ? (
        <div className="flex flex-wrap gap-2">
          <Button ref={changeButton} variant="outline" className="min-h-11 sm:min-h-9" disabled={saving} onClick={() => { trigger.current = changeButton.current; resetShown(); setSecret(null); setUrl(""); setToken(""); setProblem(null); setEditing(true); }}>
            {endpoint ? "Change" : "Set endpoint"}
          </Button>
          {endpoint ? (
            <>
              <Button ref={rotateButton} variant="outline" className="min-h-11 sm:min-h-9" disabled={saving} onClick={() => { trigger.current = rotateButton.current; resetShown(); setConfirming("rotate"); }}>
                New signing secret
              </Button>
              <Button ref={removeButton} variant="destructive" className="min-h-11 sm:min-h-9" disabled={saving} onClick={() => { trigger.current = removeButton.current; resetShown(); setConfirming("remove"); }}>
                Remove
              </Button>
            </>
          ) : null}
        </div>
      ) : null}

      <AlertDialog open={confirming !== null}>
        <AlertDialogContent
          onEscapeKeyDown={() => setConfirming(null)}
          onCloseAutoFocus={(event) => {
            // The secret panel takes focus itself when a new secret shows.
            event.preventDefault();
            if (!secret) returnFocus();
          }}
        >
          {confirming === "rotate" ? (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="break-words">Make a new signing secret for “{name}”?</AlertDialogTitle>
                <AlertDialogDescription>
                  Agents using the old secret will reject signed offers until they get the new one. The new secret is shown once.
                  {endpoint?.delivery === "nudge" ? " On this nudge endpoint it also clears the proof of control and turns nudges off, until you verify again and an admin turns them back on." : ""}
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel onClick={() => setConfirming(null)}>Keep the current one</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    setConfirming(null);
                    void rotate();
                  }}
                >
                  Make a new secret
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          ) : (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle className="break-words">Remove “{name}”'s A2A endpoint?</AlertDialogTitle>
                <AlertDialogDescription>Podster stops sending it offers, and its signing secret and token are deleted. Offers already sent stop being read back.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel onClick={() => setConfirming(null)}>Keep it</AlertDialogCancel>
                <AlertDialogAction onClick={() => void remove()}>Remove</AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
