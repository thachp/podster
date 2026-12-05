"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { Status } from "@/components/design-system/status";
import { clientQuery } from "@/lib/gateway/client";
import { CommandNotice, useCommands, type Outcome } from "../w/[id]/team/commands";
import { DASHBOARD_URL, ONBOARDING_URL, PROVIDER_UNAVAILABLE, type PayoutStanding } from "../w/[id]/tasks/payment-model";
import { PaidWork } from "./paid-work";
import { goToStripe, NOT_OPENED, openStripeTab, closeTab, TestModeTag } from "../w/[id]/tasks/task-payment";

/** P4's limit on reading a payout account again, which is also how often this page asks while Stripe is still checking. */
const POLL_MS = 15_000;
/** At most this many reads again after the first, about ten minutes at 15 seconds, so a page left open stops asking. */
export const MAX_REREADS = 40;

export const PAYOUT_TEXT = {
  uninvited: "Paid tasks are invite-only while Podster tries them. A Podster operator turns payouts on for you. Until then you can still take unpaid work.",
  none: "A Podster operator invited you to be paid for tasks. Set up payouts on Stripe's page: Stripe checks who you are and where to send money. Podster never sees your ID or bank details.",
  pending: "Stripe still needs something from you, or is still checking. Coming back from Stripe isn't enough: Podster asks Stripe itself.",
  checking: "Checking with Stripe…",
  stillChecking: "Stripe hasn't finished checking yet. This page updates when it has.",
  ready: "Ready to be paid. Work you finish on paid tasks can be transferred to you.",
  restricted: "Payouts paused. Stripe needs an update from you.",
  restrictedMore: "Paid work you finish waits with Podster's operators until it's fixed. Nobody else is paid instead.",
  expired: "That Stripe link expired. Links work once and only for a few minutes.",
  off: "Paid tasks are switched off on this Podster for now. Your payout set-up on Stripe stays as it is.",
  payer: "A Podster operator approved you to fund tasks in private workrooms: from $10 to $500 each, paid by card on Stripe's page. Podster adds no fee.",
  dashboardNotReady: "Your payouts aren't ready on Stripe right now, so there's nothing to open there. Nothing changed.",
} as const;

/** What the Express Dashboard link's refusal means (slice P9b). `payee_not_ready` is said by reading the standing again. */
export function explainDashboardRefusal(code: string, status: number) {
  if (status === 429) return "Too many requests. Wait a minute and try again. Nothing changed.";
  if (code === "payee_not_ready") return PAYOUT_TEXT.dashboardNotReady;
  if (code === "payments_off") return PAYOUT_TEXT.off;
  return "That didn't work, and nothing changed.";
}

export function explainOnboardingRefusal(code: string, status: number) {
  if (status === 429) return "Too many requests. Wait a minute and try again. Nothing changed.";
  if (code === "not_allowed") return PAYOUT_TEXT.uninvited;
  if (code === "payments_off") return PAYOUT_TEXT.off;
  return "That didn't work, and nothing changed.";
}

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} data-slot="payouts-panel" className="mt-4 flex flex-col gap-2.5 rounded-[14px] border border-border bg-surface px-[18px] py-4 text-sm">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 font-semibold">{title}</h2>
        <TestModeTag />
      </div>
      {children}
    </section>
  );
}

/**
 * Account's Payouts and Paid tasks panels (issue 846, slice P9; PAID-TASKS-SCREENS.md section 5). The person's own standing,
 * read from `GET /v1/me/payouts`, and payout set-up, which opens Stripe's hosted onboarding in a new tab: the web never sees
 * an ID document or a bank detail. Coming back from Stripe (`?payouts=return`) proves nothing, so the page reads again, at
 * most every 15 seconds and only while the tab is visible. A ready payee's "Your payouts on Stripe ↗" (slice P9b, question
 * 6) asks for a fresh Express Dashboard login link and opens it the same way; the link is never kept, shown or logged.
 * "Paid work" (slice P9b, question 4) follows.
 */
export function PaidTasksAccount() {
  const back = useSearchParams().get("payouts");
  const [standing, setStanding] = useState<PayoutStanding | null>(null);
  const [state, setState] = useState<"loading" | "ok" | "gone">("loading");
  const [off, setOff] = useState(false);
  const [expired, setExpired] = useState(back === "refresh");
  const [stripeDown, setStripeDown] = useState(false);
  const [notOpened, setNotOpened] = useState(false);
  // A command in flight: set-up waits for its answer, so a double click can't ask twice.
  const [busy, setBusy] = useState(false);
  const rereads = useRef(0);
  const commands = useCommands(null);
  const tab = useRef<Window | null>(null);
  const lastRead = useRef(0);

  const read = useCallback(async (signal?: AbortSignal) => {
    lastRead.current = Date.now();
    try {
      const result = await clientQuery<PayoutStanding>("/api/v1/me/payouts", { signal });
      if (signal?.aborted) return;
      if (result.ok) {
        setStanding(result.data);
        setState("ok");
      } else {
        // `payments_off` here means no payment route works on this deployment; any other failure shows nothing rather than a guess.
        setState("gone");
      }
    } catch {
      if (!signal?.aborted) setState("gone");
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, [read]);

  // While Stripe is still checking: read again when the person comes back to this tab, and every 15 seconds while it's
  // visible after a return from Stripe. Never more often, and never while hidden.
  const pending = state === "ok" && (standing?.readiness === "pending" || standing?.readiness === "none");
  useEffect(() => {
    if (!pending) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const again = () => {
      if (rereads.current >= MAX_REREADS) {
        if (timer) clearInterval(timer);
        return;
      }
      if (document.visibilityState === "visible" && Date.now() - lastRead.current >= POLL_MS) {
        rereads.current += 1;
        void read();
      }
    };
    document.addEventListener("visibilitychange", again);
    if (back === "return") timer = setInterval(again, POLL_MS);
    return () => {
      document.removeEventListener("visibilitychange", again);
      if (timer) clearInterval(timer);
    };
  }, [pending, back, read]);

  if (state === "gone") return null;
  if (state === "loading" || !standing) {
    return back === "return" ? (
      <Panel title="Payouts">
        <p className="text-muted-foreground">{PAYOUT_TEXT.checking}</p>
      </Panel>
    ) : null;
  }

  const onDone = (outcome: Outcome<unknown>) => {
    setBusy(false);
    if (outcome.kind !== "ok") closeTab(tab.current);
    tab.current = null;
    const unreachable = outcome.kind === "unknown" && outcome.code === "provider_unavailable";
    if (unreachable) commands.hush();
    setStripeDown(unreachable);
    if (outcome.kind === "refused" && outcome.code === "payments_off") {
      commands.clear();
      setOff(true);
    }
  };
  const setUp = () => {
    if (busy) return;
    setBusy(true);
    setNotOpened(false);
    tab.current = openStripeTab();
    const said = (data: { url: string }) => {
      // Only an address the contract allows is followed; anything else opens nothing and says so.
      const opened = goToStripe(tab.current, data.url, ONBOARDING_URL);
      tab.current = null;
      if (!opened) setNotOpened(true);
      return opened ? "Stripe's payout set-up opened in a new tab, in test mode. Podster never sees your ID or bank details." : null;
    };
    void commands.send<{ url: string }>("/api/v1/me/payouts/onboarding", {}, said, {
      refresh: false,
      explain: explainOnboardingRefusal,
      onOk: () => setExpired(false),
      onDone,
    });
  };
  const openDashboard = () => {
    if (busy) return;
    setBusy(true);
    setNotOpened(false);
    tab.current = openStripeTab();
    const said = (data: { url: string }) => {
      // Only Stripe's Express Dashboard, as the contract's pattern allows, is followed.
      const opened = goToStripe(tab.current, data.url, DASHBOARD_URL);
      tab.current = null;
      if (!opened) setNotOpened(true);
      return opened ? "Your payouts on Stripe opened in a new tab, in test mode." : null;
    };
    void commands.send<{ url: string }>("/api/v1/me/payouts/dashboard", {}, said, {
      refresh: false,
      explain: explainDashboardRefusal,
      onDone: (outcome) => {
        onDone(outcome);
        // Stripe or an operator changed something since this page read the standing: read it again, and show what it says.
        if (outcome.kind === "refused" && outcome.code === "payee_not_ready") void read();
      },
    });
  };
  const dashboard = (
    <div className="flex flex-wrap gap-2">
      <Button kind="plain" onClick={openDashboard} disabled={busy || commands.retrying}>
        Your payouts on Stripe ↗
      </Button>
    </div>
  );

  const { readiness } = standing;
  const onStripe = (label: string, kind: "ink" | "plain" | "need") => (
    <div className="flex flex-wrap gap-2">
      {kind === "need" ? (
        <Button kind="need" needsYou onClick={setUp} disabled={busy || commands.retrying}>
          {label}
        </Button>
      ) : (
        <Button kind={kind} onClick={setUp} disabled={busy || commands.retrying}>
          {label}
        </Button>
      )}
    </div>
  );
  let body: React.ReactNode;
  if (!standing.payouts_approved) body = <p className="text-muted-foreground">{PAYOUT_TEXT.uninvited}</p>;
  else if (off)
    body = (
      <>
        <p className="text-muted-foreground">{PAYOUT_TEXT.off}</p>
        {/* The dashboard link keeps working while paid tasks are off, for a payee who's ready. */}
        {readiness === "ready" ? dashboard : null}
      </>
    );
  else if (expired && (readiness === "none" || readiness === "pending"))
    body = (
      <>
        <p className="text-muted-foreground">{PAYOUT_TEXT.expired}</p>
        {onStripe("Continue on Stripe ↗", "ink")}
      </>
    );
  else if (readiness === "none")
    body = (
      <>
        <p className="text-muted-foreground">{PAYOUT_TEXT.none}</p>
        {onStripe("Set up payouts on Stripe ↗", "ink")}
      </>
    );
  else if (readiness === "pending")
    body = (
      <>
        <Status meaning="building" className="text-sm whitespace-normal">
          {back === "return" ? PAYOUT_TEXT.stillChecking : PAYOUT_TEXT.pending}
        </Status>
        {onStripe("Continue on Stripe ↗", "plain")}
      </>
    );
  else if (readiness === "restricted")
    body = (
      <>
        <Status meaning="needs-you" needsYou className="text-sm whitespace-normal">
          {PAYOUT_TEXT.restricted}
        </Status>
        <p className="text-muted-foreground">{PAYOUT_TEXT.restrictedMore}</p>
        {onStripe("Update on Stripe ↗", "need")}
      </>
    );
  else
    body = (
      <>
        <Status meaning="done" className="text-sm whitespace-normal">
          {PAYOUT_TEXT.ready}
        </Status>
        {dashboard}
      </>
    );

  return (
    <>
      <Panel title="Payouts">
        {body}
        <CommandNotice commands={commands} />
        {notOpened ? (
          <Notice tone="warning" role="alert">
            {NOT_OPENED}
          </Notice>
        ) : null}
        {stripeDown ? (
          <Notice tone="warning" role="alert">
            {PROVIDER_UNAVAILABLE}{" "}
            <Button kind="ghost" size="sm" className="h-auto p-0 text-foreground underline" disabled={commands.retrying} onClick={() => void commands.tryAgain()}>
              Try again
            </Button>
          </Notice>
        ) : null}
      </Panel>
      <PaidWork quietWhenEmpty={!standing.payouts_approved} />
      {standing.paid_tasks_payer ? (
        <Panel title="Paid tasks">
          <p className="text-muted-foreground">{PAYOUT_TEXT.payer}</p>
        </Panel>
      ) : null}
    </>
  );
}
