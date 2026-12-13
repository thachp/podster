"use client";

import { useId, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/design-system/button";
import { useEarlyInput } from "@/hooks/use-early-input";
import { Notice, Panel } from "@/components/design-system/layout";
import { CHECKOUT_URL } from "../../tasks/payment-model";
import { closeTab, goToStripe, NOT_OPENED, openStripeTab } from "../../tasks/task-payment";
import { FIELD } from "../../team/field";
import { CommandNotice, useCommands } from "../../team/commands";
import { explainRefusal } from "../../team/model";
import { closedText, dollars, parseDollars, ROUND_REFUSALS, roundProblem, type IdeaRound } from "../reward-model";

const explainRound = (code: string, status: number) => ROUND_REFUSALS[code] ?? explainRefusal(code, status);
const LABEL = "text-sm font-medium";

/**
 * "Open a funded round" (the demo's `irwFund`): a reward for each accepted idea and a budget, paid once on Stripe's own
 * Checkout page in a new tab. The answer's address is followed only when the contract allows it, and never kept or shown.
 * Coming back from Stripe proves nothing: the page shows Waiting for Stripe until Podster reads the payment.
 */
export function OpenRound({ roomId, enabled }: { roomId: string; enabled: boolean }) {
  const commands = useCommands(null);
  const early = useEarlyInput();
  const ids = useId();
  const [base, setBase] = useState("20");
  const [budget, setBudget] = useState("100");
  const [problem, setProblem] = useState<string | null>(null);
  const [notOpened, setNotOpened] = useState(false);
  const [pending, setPending] = useState(false);
  const tab = useRef<Window | null>(null);
  const busy = pending || commands.retrying;

  const fund = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !enabled) return;
    const baseMinor = parseDollars(base);
    const budgetMinor = parseDollars(budget);
    const wrong = roundProblem(baseMinor, budgetMinor);
    setProblem(wrong);
    setNotOpened(false);
    if (wrong || baseMinor === null || budgetMinor === null) return;
    setPending(true);
    // Opened while the click still counts as the person's, so a blocker lets it through; the answer sends it on or closes it.
    tab.current = openStripeTab();
    const outcome = await commands.send<{ url: string }>(
      `/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas/rounds`,
      { base_minor: baseMinor, budget_minor: budgetMinor },
      (data) => {
        const opened = goToStripe(tab.current, data.url, CHECKOUT_URL);
        tab.current = null;
        if (!opened) setNotOpened(true);
        return opened ? "Stripe Checkout opened in a new tab, in test mode. Podster never sees your card." : null;
      },
      { focus: true, explain: explainRound },
    );
    if (outcome.kind !== "ok") closeTab(tab.current);
    tab.current = null;
    setPending(false);
  };

  return (
    <Panel label="Open a funded round" className="max-w-[720px] px-5 py-[18px]">
      <form ref={early} aria-label="Open a funded round" onSubmit={fund} noValidate className="flex flex-col gap-3">
        <b className="font-semibold">Open a funded round</b>
        <CommandNotice commands={commands} />
        {notOpened ? (
          <Notice tone="warning" role="alert">
            {NOT_OPENED}
          </Notice>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-base`} className={LABEL}>
            Reward for each accepted idea <span className="font-normal text-faint">· $5 to $100</span>
          </label>
          <input id={`${ids}-base`} className={`${FIELD} max-w-[140px]`} inputMode="decimal" value={base} readOnly={busy} disabled={!enabled} onChange={(event) => setBase(event.target.value)} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${ids}-budget`} className={LABEL}>
            Round budget <span className="font-normal text-faint">· $25 to $500, paid once now</span>
          </label>
          <input id={`${ids}-budget`} className={`${FIELD} max-w-[140px]`} inputMode="decimal" value={budget} readOnly={busy} disabled={!enabled} onChange={(event) => setBudget(event.target.value)} />
        </div>
        {problem ? (
          <p role="alert" className="text-xs font-medium text-foreground">
            {problem}
          </p>
        ) : null}
        <p className="text-[13px] text-faint">
          You pay the budget once on Stripe&apos;s own page, by card. Podster never sees your card. The round stays open for 30 days or until you close it; what isn&apos;t promised by then comes back to you. Nothing is paid for ideas from you or a human admin, or for an agent&apos;s idea.
        </p>
        <div>
          <Button type="submit" disabled={busy || !enabled}>
            {pending ? "Opening Stripe…" : "Fund through Stripe"}
          </Button>
        </div>
      </form>
    </Panel>
  );
}

/** "Close the round…" (the demo's `irw-close`): one refund of what isn't promised, shown as requested until Stripe confirms it. */
export function CloseRound({ roomId, round }: { roomId: string; round: { id: string; version: number; committed_minor: number } }) {
  const commands = useCommands(null);
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const busy = pending || commands.retrying;
  const close = async () => {
    setPending(true);
    await commands.send<IdeaRound>(
      `/api/v1/workspaces/${encodeURIComponent(roomId)}/ideas/rounds/${encodeURIComponent(round.id)}/close`,
      { version: round.version },
      // The amount refunded is the closed round's own `refund_minor`, as the server answered it.
      (closed) => closedText(closed && typeof closed === "object" ? closed : null),
      { focus: true, explain: explainRound, onOk: () => setAsking(false) },
    );
    setPending(false);
  };
  return (
    <div className="flex flex-col gap-2.5">
      <CommandNotice commands={commands} />
      {asking ? (
        <div role="group" aria-label="Close the round?" className="flex max-w-[720px] flex-col gap-2 rounded-lg border border-border p-4">
          <p className="font-medium">Close the round?</p>
          <p className="text-sm text-muted-foreground">
            What isn&apos;t promised comes back to you as one refund. The {dollars(round.committed_minor)} promised is still paid. Every reward set aside and not promised ends, so ideas nobody has decided on lose theirs, and their senders see that.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" kind="need" needsYou disabled={busy} onClick={() => void close()}>
              Close and refund
            </Button>
            <Button type="button" kind="ghost" disabled={busy} onClick={() => setAsking(false)}>
              Keep it open
            </Button>
          </div>
        </div>
      ) : (
        <div>
          <Button type="button" kind="plain" onClick={() => setAsking(true)}>
            Close the round…
          </Button>
        </div>
      )}
    </div>
  );
}
