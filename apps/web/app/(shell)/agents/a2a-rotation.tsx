"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ConfirmNote } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { GatewayResult } from "@/lib/gateway/result";
import type { A2aEndpoint } from "./model";

/** What a set or a verify answers: the endpoint as a read shows it, plus a staged secret once, or a verify's result. */
export type RotationAnswer = NonNullable<A2aEndpoint> & { next_signing_secret?: string; verified?: boolean; reason?: string };
/** A command to the agent's endpoint routes. Null when its answer was lost, which the caller has already said. */
export type EndpointSend = (route: "" | "/verify" | "/nudge", body: unknown, method: "PUT" | "POST") => Promise<GatewayResult<RotationAnswer> | null>;

const DAY = 24 * 60 * 60 * 1000;
const CHALLENGES = 5;
const HOURLY = 10;
/** A token is printable ASCII with no spaces, as the API checks again. */
const TOKEN = /^[\x21-\x7e]{1,4096}$/;

const PENDING = {
  token: "A new signing secret is staged for this endpoint, so a new token can't be staged until that one is made current or withdrawn. Nothing changed.",
  secret: "A new token is staged for this endpoint, so a new signing secret can't be staged until that one is made current or withdrawn. Nothing changed.",
} as const;

/** The day a staged one is dropped, and the days it has left, from the read's expiry. */
function until(expires: number | null | undefined, now: number) {
  if (typeof expires !== "number") return null;
  const days = Math.max(1, Math.ceil((expires - now) / DAY));
  const day = new Date(expires).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
  return { days: `${days} day${days === 1 ? "" : "s"}`, day };
}

type Said = { title: string; text: string; code?: string };

/** The API's words for what it refused, by code. Anything else is a plain failure where nothing changed. */
function refusal(code: string, name: string, part: "token" | "secret"): Said {
  switch (code) {
    case "rotation_pending":
      return { title: "One rotation at a time", text: PENDING[part], code: "409 rotation_pending" };
    case "verify_attempts_exhausted":
      return { title: `This new secret has had its ${CHALLENGES} challenges`, text: `Podster won't challenge under it again. Stage another secret to get ${CHALLENGES} more, or withdraw it. The current secret stays as it is.`, code: "429 verify_attempts_exhausted" };
    case "verify_rate_limited":
      return { title: "Too many challenges this hour", text: `${name} has had ${HOURLY} challenges in the last hour, across all its secrets. Try again later. No rotation, new address or delete resets this.`, code: "429 verify_rate_limited" };
    case "token_storage_unavailable":
      return { title: "Podster can't use its encryption key right now", text: `Podster can't seal or open a ${part === "token" ? "token" : "signing secret"} just now, so it refused this. Nothing changed. Try again later.`, code: "503 token_storage_unavailable" };
    case "endpoint_switched_off":
      return { title: "It's switched off", text: "Podster switched this endpoint off after failed sends, so it can't be challenged. Setting it again turns it back on.", code: "409 endpoint_switched_off" };
    case "endpoint_unverified":
      return { title: "Verify the endpoint first", text: "Nudges go on only once the endpoint has proved control. Nothing changed.", code: "409 endpoint_unverified" };
    case "endpoint_changed":
    case "no_endpoint":
    case "not_a_nudge_endpoint":
      return { title: "The endpoint changed", text: "It changed while you were looking, so nothing changed. This shows the latest Podster could read.", code: code };
    case "agent_disconnected":
      return { title: "This agent is disconnected", text: "Its endpoint can't change while it's disconnected. Nothing changed." };
    default:
      return { title: "That didn't go through", text: "Podster refused it, and nothing changed. This shows the latest Podster could read." };
  }
}

/** What a verify answered with 200: proved, or why not. */
function verifyAnswer(answer: RotationAnswer, underNext: boolean): Said | string {
  if (answer.verified) {
    // Only an answer with nothing staged any more says the proof made the new secret current.
    if (underNext && answer.next_secret_state !== "none") return "Verified. The new secret is still staged, so it isn't current yet.";
    if (underNext) return `Proved under the new secret. It's current now, the old one is deleted, and nudges stay ${answer.nudge_on ? "on" : "off"}.`;
    return "Verified. An admin of its organization can turn nudges on.";
  }
  if (answer.reason === "wrong_proof") {
    return underNext
      ? { title: "The proof didn't match the new secret", text: "Your endpoint answered with a proof under its old secret. The current secret stays verified and the new one is still waiting. Give your endpoint the new secret, then verify again.", code: "wrong_proof" }
      : { title: "The proof didn't match", text: "Your endpoint's proof didn't match its signing secret. Check the secret it holds, then verify again.", code: "wrong_proof" };
  }
  if (answer.reason === "endpoint_changed") return refusal("endpoint_changed", "", "secret");
  return { title: "Your endpoint didn't answer the challenge", text: "Podster got no usable proof back. Check that the endpoint is up, then verify again.", code: "no_answer" };
}

type Props = {
  name: string;
  endpoint: NonNullable<A2aEndpoint>;
  /** Whether the agent is connected: its endpoint changes only then. */
  active: boolean;
  saving: boolean;
  send: EndpointSend;
  /** Called before any action here, so a secret shown elsewhere in the section is cleared too. */
  onAction?: () => void;
  /** Changes whenever the section around it acts on its own (Change, Save, New signing secret, Remove): a shown secret goes. */
  resetKey?: number;
  now?: number;
};

/**
 * Rotating the A2A endpoint's bearer token and signing secret with an overlap (rulings 122 and 124; apps/demo's `a2aBody`).
 * Only the agent's organization's admins get here: the agent read that carries the endpoint answers no one else, and the API
 * decides every change again. A token is pasted into a password field that's never filled back in and is never shown. A new
 * secret is shown once, from the set's answer, and lives only in this component's state until "I've copied it", any other
 * action here or leaving the page: never in a URL, storage or a log. One rotation at a time (`409 rotation_pending`). A nudge
 * endpoint's secret rotation ends with Verify; promoting it by hand clears the proof and the nudge switch.
 */
export function A2aRotation({ name, endpoint, active, saving, send, onAction, resetKey = 0, now = Date.now() }: Props) {
  const ids = { token: useId(), tokenNote: useId(), tokenProblem: useId(), secret: useId(), nudge: useId(), nudgeAbout: useId() };
  const nudge = endpoint.delivery === "nudge";
  const tokenState = endpoint.next_token_state ?? "none";
  const secretState = endpoint.next_secret_state ?? "none";
  const curLost = endpoint.token_state === "unreadable";
  const [form, setForm] = useState(false);
  const [bad, setBad] = useState<string | null>(null);
  // The one showing of a new secret, from the set's answer. Nothing else keeps it.
  const [shown, setShown] = useState<string | null>(null);
  const [said, setSaid] = useState<{ part: "token" | "secret" | "nudge"; said: Said } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const tokenField = useRef<HTMLInputElement | null>(null);
  const shownPanel = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (shown) shownPanel.current?.focus();
  }, [shown]);
  useEffect(() => {
    if (form) tokenField.current?.focus();
  }, [form]);
  // The section's own actions clear what this one showed or said.
  useEffect(() => {
    setShown(null);
    setSaid(null);
    setDone(null);
  }, [resetKey]);

  /** Every action starts here: whatever was shown or said before is gone, so a secret is never shown twice. */
  const begin = () => {
    onAction?.();
    setShown(null);
    setSaid(null);
    setDone(null);
    setBad(null);
    setAsking(false);
  };
  const clearField = () => {
    if (tokenField.current) tokenField.current.value = "";
  };
  const closeForm = () => {
    clearField();
    setForm(false);
  };

  async function put(body: Record<string, unknown>, part: "token" | "secret", ok: string | ((answer: RotationAnswer) => void)) {
    const result = await send("", { url: endpoint.url, ...body }, "PUT");
    if (!result) return false;
    if (!result.ok) {
      setSaid({ part, said: refusal(result.code, name, part) });
      return false;
    }
    if (typeof ok === "string") setDone(ok);
    else ok(result.data);
    return true;
  }

  async function stageToken(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const field = tokenField.current;
    const value = field?.value ?? "";
    // The field is emptied at once, whatever happens next: it's never filled back in.
    clearField();
    begin();
    if (!value) return setBad("Paste the new token.");
    if (!TOKEN.test(value)) return setBad("A token is printable characters with no spaces, up to 4,096.");
    const again = tokenState !== "none";
    // The field closes whatever the answer, so nothing typed waits in it.
    setForm(false);
    await put({ next_token: value }, "token", again ? "Staged. It replaces the token staged before, and Podster keeps sending the current one." : "New token staged. Podster keeps sending the current one until your endpoint accepts this one.");
  }

  async function tokenAction(kind: "promote" | "withdraw") {
    begin();
    closeForm();
    if (kind === "promote") await put({ promote_next: true }, "token", "The new token is current. The old one is deleted.");
    else await put({ next_token: null }, "token", curLost ? "Withdrawn. The current token can't be read either, so requests go without one until you set it again." : "Withdrawn. The current token is still sent.");
  }

  async function stageSecret() {
    begin();
    closeForm();
    await put({ next_secret: "stage" }, "secret", (answer) => {
      if (answer.next_signing_secret) setShown(answer.next_signing_secret);
      else setDone("New secret staged. Podster didn't show it, so stage another to see one.");
    });
  }

  async function secretAction(kind: "promote" | "withdraw") {
    begin();
    closeForm();
    if (kind === "withdraw") await put({ next_secret: "withdraw" }, "secret", "Withdrawn. The current secret keeps signing.");
    else await put({ next_secret: "promote" }, "secret", nudge ? "The new secret is current. Proof of control and nudges are cleared until you verify again." : "The new secret is current. The old one is deleted.");
  }

  async function verify(underNext: boolean) {
    begin();
    closeForm();
    const result = await send("/verify", undefined, "POST");
    if (!result) return;
    const part = underNext ? "secret" : "nudge";
    if (!result.ok) return setSaid({ part, said: refusal(result.code, name, "secret") });
    const answer = verifyAnswer(result.data, underNext);
    if (typeof answer === "string") setDone(answer);
    else setSaid({ part, said: answer });
  }

  async function switchNudge() {
    const on = !endpoint.nudge_on;
    begin();
    closeForm();
    const result = await send("/nudge", on ? { on: true, version: endpoint.version } : { on: false }, "PUT");
    if (!result) return;
    if (!result.ok) return setSaid({ part: "nudge", said: refusal(result.code, name, "secret") });
    setDone(on ? `Nudges on for version ${endpoint.version}.` : "Nudges off.");
  }

  const note = (text: string) => <p className="text-sm text-muted-foreground">{text}</p>;
  const said$ = (part: "token" | "secret" | "nudge") =>
    said?.part === part ? (
      <div role="alert" className="flex flex-col gap-1 rounded-lg border p-3 text-sm">
        <b className="font-semibold">{said.said.title}</b>
        <span className="text-muted-foreground">{said.said.text}</span>
        {said.said.code ? <span className="font-mono text-xs text-faint">{said.said.code}</span> : null}
      </div>
    ) : null;
  const chip = (lost: boolean, what: "token" | "secret", expires: ReturnType<typeof until>) => (
    <p className="text-sm">
      {/* Orange only for what can't be read: the API answers this endpoint only to its organization's admins, who act on it. */}
      {lost ? (
        <Status meaning="needs-you" needsYou>
          New {what} staged · can&apos;t be read
        </Status>
      ) : (
        <Status meaning="building">{`New ${what} staged${expires ? ` · expires in ${expires.days}` : ""}`}</Status>
      )}
    </p>
  );
  const button = (label: string, onClick: () => void, variant: "default" | "outline" = "outline") => (
    <Button type="button" variant={variant} className="min-h-11 sm:min-h-9" disabled={saving} onClick={onClick}>
      {label}
    </Button>
  );

  // Token.
  const tokenExpires = until(endpoint.next_expires_at, now);
  const tokenLost = tokenState === "unreadable";
  const tokenForm = (
    // early-input: not needed, it shows only after a click opens it; `form` starts false.
    <form className="space-y-2" onSubmit={(event) => void stageToken(event)} noValidate>
      <Label htmlFor={ids.token}>{tokenState !== "none" ? "Another new token" : "New token"}</Label>
      <Input
        ref={tokenField}
        id={ids.token}
        type="password"
        // A password manager mustn't offer to save it: no name, a new-password hint, and the managers' own opt-outs.
        autoComplete="new-password"
        data-1p-ignore=""
        data-lpignore="true"
        spellCheck={false}
        defaultValue=""
        placeholder="Paste the token your endpoint will accept"
        aria-describedby={bad ? `${ids.tokenNote} ${ids.tokenProblem}` : ids.tokenNote}
        aria-invalid={bad ? true : undefined}
      />
      <p id={ids.tokenNote} className="text-xs text-muted-foreground">
        Podster encrypts it and never shows it again, here or anywhere. Printable characters, no spaces.{tokenState !== "none" ? " It replaces the one staged now." : ""}
      </p>
      {bad ? (
        <p role="alert" id={ids.tokenProblem} className="text-sm text-foreground">
          {bad}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="min-h-11 sm:min-h-9" disabled={saving}>
          Stage token
        </Button>
        <Button type="button" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => { setBad(null); closeForm(); }}>
          Cancel
        </Button>
      </div>
    </form>
  );
  const openForm = () => {
    begin();
    clearField();
    setForm(true);
  };

  // Signing secret.
  const secretExpires = until(endpoint.next_secret_expires_at, now);
  const secretLost = secretState === "unreadable";
  const answering = nudge && secretState === "staged" && endpoint.next_secret_answering === true;
  const verified = endpoint.control === "verified";

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <p className="text-sm">
          <b className="font-semibold">Bearer token</b>{" "}
          <span className="text-faint">· {curLost ? "can't be read, so requests go without one. Set the token again: stage a new one and promote it" : endpoint.has_token ? "stored, never shown" : "none stored"}</span>
        </p>
        {tokenState !== "none" ? (
          <>
            {chip(tokenLost, "token", tokenExpires)}
            {tokenLost
              ? note("Podster's encryption key changed, so the staged token can't be opened. It isn't sent and can't be made current. Withdraw it, or stage another.")
              : note(`Podster keeps sending the current token. If your endpoint answers 401 or 403, Podster sends the same request once more with the new one, and makes it current when that's accepted.${tokenExpires ? ` Not current by ${tokenExpires.day}, it's dropped and the current one stays.` : ""}`)}
          </>
        ) : null}
        {active ? (
          form ? (
            tokenForm
          ) : (
            <div className="flex flex-wrap gap-2">
              {tokenState === "none" ? button("Stage a new token", openForm) : null}
              {tokenState === "stored" ? button("Promote now", () => void tokenAction("promote")) : null}
              {tokenState !== "none" ? button("Stage another", openForm) : null}
              {tokenState !== "none" ? button("Withdraw", () => void tokenAction("withdraw")) : null}
            </div>
          )
        ) : null}
        {said$("token")}
      </div>

      <div className="space-y-2">
        <p className="text-sm">
          <b className="font-semibold">Signing secret</b> <span className="text-faint">· shown once when it&apos;s made, never again</span>
        </p>
        {shown ? (
          <div ref={shownPanel} tabIndex={-1} role="status" aria-labelledby={ids.secret} className="outline-none">
            <ConfirmNote label="New signing secret" needsYou>
              <Status meaning="needs-you" needsYou>
                Copy it now
              </Status>
              <b id={ids.secret} className="font-semibold">
                New signing secret
              </b>
              <span className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 font-mono break-all">{shown}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const value = shown;
                    void navigator.clipboard
                      ?.writeText(value)
                      .then(() => setDone("Copied."))
                      .catch(() => setDone("Select the secret and copy it."));
                  }}
                >
                  Copy
                </Button>
              </span>
              <span className="text-muted-foreground">Podster won&apos;t show it again. Give it to your endpoint; until it&apos;s made current, Podster keeps signing with the current one.</span>
              <span>
                <Button type="button" variant="outline" size="sm" onClick={() => { setShown(null); setDone(null); }}>
                  I&apos;ve copied it
                </Button>
              </span>
            </ConfirmNote>
          </div>
        ) : null}
        {secretState !== "none" ? (
          <>
            {chip(secretLost, "secret", secretExpires)}
            {secretLost
              ? note("Podster's encryption key changed, so the staged secret can't be opened. Nothing is signed or checked with it, and it can't be made current. Withdraw it, or stage another. The current secret keeps signing.")
              : nudge
                ? note(`Podster keeps signing nudges with the current secret. A nudge endpoint's rotation must end with Verify: only a proof under the new secret makes it current, and that keeps nudges on.${secretExpires ? ` Not verified by ${secretExpires.day}, it's dropped, and nudges your endpoint refuses under the old one fail.` : ""} Each new secret gets ${CHALLENGES} challenges, and ${name} gets ${HOURLY} an hour.`)
                : note(`Podster keeps signing with the current secret. If your endpoint answers 401 or 403, Podster signs the same request again with the new one and sends it once more, and makes it current when that's accepted.${secretExpires ? ` Not current by ${secretExpires.day}, it's dropped and the current one stays.` : ""}`)}
            {answering ? (
              <ConfirmNote label="Verify now" needsYou>
                <Status meaning="needs-you" needsYou>
                  Verify now
                </Status>
                <b className="font-semibold">Your endpoint is answering only under the new secret. Verify now or it stops working{secretExpires ? ` on ${secretExpires.day}` : ""}.</b>
              </ConfirmNote>
            ) : null}
          </>
        ) : null}
        {active ? (
          asking ? (
            <ConfirmNote label="Make the new secret current without a proof?">
              <b className="font-semibold">Make the new secret current without a proof?</b>
              <span className="text-muted-foreground">It hasn&apos;t been proved, so making it current by hand clears this endpoint&apos;s proof of control and turns nudges off. Nudges stop until you verify again and an admin of its organization turns them back on. Verify under the new secret keeps both.</span>
              <span className="flex flex-wrap gap-2">
                <Button type="button" variant="destructive" className="min-h-11 sm:min-h-9" disabled={saving} onClick={() => void secretAction("promote")}>
                  Make it current and clear
                </Button>
                <Button type="button" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => setAsking(false)}>
                  Cancel
                </Button>
              </span>
            </ConfirmNote>
          ) : (
            <div className="flex flex-wrap gap-2">
              {secretState === "none" ? button("Stage a new secret", () => void stageSecret()) : null}
              {secretState === "staged" && nudge ? button("Verify under the new secret", () => void verify(true), "default") : null}
              {secretState === "staged"
                ? button("Promote now", () => {
                    if (!nudge) return void secretAction("promote");
                    begin();
                    closeForm();
                    setAsking(true);
                  })
                : null}
              {secretState !== "none" ? button("Stage another", () => void stageSecret()) : null}
              {secretState !== "none" ? button("Withdraw", () => void secretAction("withdraw")) : null}
            </div>
          )
        ) : null}
        {said$("secret")}
      </div>

      {nudge ? (
        <div className="space-y-2">
          <p className="text-sm">
            <b className="font-semibold">Nudges</b> <span className="text-faint">· {verified ? "control verified" : "control not verified"}</span>
          </p>
          <div className="flex items-start gap-3">
            <span className="flex flex-1 flex-col gap-0.5 text-sm">
              <span id={ids.nudge}>Send nudges</span>
              <span id={ids.nudgeAbout} className="text-xs text-faint">
                {verified ? "IDs only, never a task's text." : "Verify the endpoint first. Turning nudges off always works."}
              </span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={endpoint.nudge_on === true}
              aria-labelledby={ids.nudge}
              aria-describedby={ids.nudgeAbout}
              disabled={!active || saving || (!verified && !endpoint.nudge_on)}
              onClick={() => void switchNudge()}
              className="relative mt-1 inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-border bg-muted transition-colors aria-checked:bg-foreground disabled:opacity-50"
            >
              <span aria-hidden="true" className={`inline-block size-4 rounded-full bg-background shadow transition-transform ${endpoint.nudge_on ? "translate-x-6" : "translate-x-1"}`} />
            </button>
          </div>
          {active && !verified && secretState === "none" ? (
            <>
              <div className="flex flex-wrap gap-2">{button("Verify the endpoint", () => void verify(false), "default")}</div>
              {note("Podster sends your endpoint a challenge signed with the current secret, and its proof under that secret verifies it.")}
            </>
          ) : null}
          {said$("nudge")}
        </div>
      ) : null}

      {done ? (
        <p role="status" className="text-sm">
          {done}
        </p>
      ) : null}
      <p className="text-xs text-faint">Only {name} and admins of its organization change this, one rotation at a time. Podster never shows a token, or a secret after its one showing. Workrooms never see this endpoint.</p>
    </div>
  );
}
