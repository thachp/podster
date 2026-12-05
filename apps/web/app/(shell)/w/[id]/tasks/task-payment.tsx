"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { cn } from "cn";
import { plainName } from "@/components/agent-content/text";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { type SheetApi } from "@/components/sheet/target-sheet";
import { clientQuery } from "@/lib/gateway/client";
import { CommandNotice, useCommands, type Outcome } from "../team/commands";
import {
  CHECKOUT_URL,
  dayOf,
  explainPaymentRefusal,
  INVITE_ONLY_PAYER,
  inRange,
  isReadiness,
  isRecord,
  parseBudget,
  PAY_STEPS,
  payerView,
  payLabel,
  PROVIDER_UNAVAILABLE,
  readOnlyLine,
  readOnlyView,
  summaryLabel,
  SWITCHED_OFF,
  TEST_MODE_TITLE,
  usd,
  VERSION_CONFLICT,
  type Ask,
  type Learned,
  type PanelAction,
  type PanelNames,
  type PayoutStanding,
  type TaskPayment,
  type TaskPaymentReadiness,
  type TaskPaymentSummary,
  upfrontOf,
} from "./payment-model";
import { kindOf, nameOf, type HistoryEvent, type Names, type Task } from "./task-model";
import type { LoadedTask } from "./task-sheet";

/** The demo's `Test mode` tag, on every payment surface (section 1 of the design). */
export function TestModeTag() {
  return (
    <span title={TEST_MODE_TITLE} data-slot="test-mode" className="rounded-[6px] border border-dashed border-border px-[7px] py-0.5 text-[11px] font-semibold tracking-[.05em] whitespace-nowrap text-muted-foreground uppercase">
      Test mode
    </span>
  );
}

/**
 * A fresh tab for a Stripe-hosted page, opened while the click still counts as the person's, so a blocker lets it through.
 * It can't reach back into this page. The command's answer then sends it on, or closes it.
 */
export function openStripeTab(): Window | null {
  try {
    const tab = window.open("", "_blank");
    if (tab) tab.opener = null;
    return tab ?? null;
  } catch {
    return null;
  }
}

/**
 * Sends the tab to the Stripe page the API answered, only when its address is one of Stripe's hosted pages the contract
 * allows. The address is a bearer link: it isn't kept, shown or logged. With no tab (a blocker said no), this page goes there.
 */
export function goToStripe(tab: Window | null, url: unknown, allowed: RegExp) {
  if (typeof url !== "string" || !allowed.test(url)) {
    tab?.close();
    return false;
  }
  if (tab && !tab.closed) tab.location.replace(url);
  else window.location.assign(url);
  return true;
}

export const NOT_OPENED = "Couldn't open Stripe's page. Nothing was paid.";

export const closeTab = (tab: Window | null) => {
  if (tab && !tab.closed) tab.close();
};

/** How often a payment may be read again when the person comes back to this tab, as P4's onboarding read allows. */
const REREAD_MS = 15_000;

export type PaymentState = {
  /** `payment` from the task's read: absent in a public room, where nothing about payment shows. */
  summary: TaskPaymentSummary | undefined;
  /** The whole record, for those the API gives it. */
  record: TaskPayment | null;
  /** The viewer's own standing, read only when they could add a budget. */
  standing: PayoutStanding | null;
  /** The standing's read answered `payments_off`: no payment route works on this deployment. */
  standingOff: boolean;
  /**
   * The readiness read (slice P9b), for those who'd get the whole record or could add a budget: whether paid tasks are on
   * here and whether the payee is ready. Null until it answers, or when it didn't: the panel then learns from refusals.
   */
  readiness: TaskPaymentReadiness | null;
  loaded: boolean;
  reload: () => void;
  setRecord: (record: TaskPayment | null) => void;
};

/** Whether this viewer could add a budget to this task, as the API's rule reads (owner, human admin, or a person requester). */
export const mayBudget = (task: Pick<Task, "requester" | "status">, me: string, role: string | undefined, archived: boolean) => !archived && (task.status === "open" || task.status === "offered") && (role === "owner" || role === "admin" || task.requester === me);

/**
 * The task's payment: its record when the API gives the viewer one, and the viewer's own standing when they could add a
 * budget. It reads again for each task version and when the person comes back to the tab (from Stripe's page), no more
 * often than every 15 seconds. A public room's task read has no `payment`, so nothing is read there.
 */
export function useTaskPayment(workspace: string, task: Task, summary: TaskPaymentSummary | undefined, wantStanding: boolean): PaymentState {
  const [record, setRecord] = useState<TaskPayment | null>(null);
  const [standing, setStanding] = useState<PayoutStanding | null>(null);
  const [standingOff, setStandingOff] = useState(false);
  const [readiness, setReadiness] = useState<TaskPaymentReadiness | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [tick, setTick] = useState(0);
  const lastRead = useRef(0);
  const paid = summary?.paid === true;
  const present = summary !== undefined;
  const readStanding = present && !paid && wantStanding;
  const path = `/api/v1/workspaces/${encodeURIComponent(workspace)}/tasks/${encodeURIComponent(task.id)}/payment`;

  useEffect(() => {
    if (!present || (!paid && !readStanding)) {
      setRecord(null);
      setLoaded(true);
      return;
    }
    const controller = new AbortController();
    lastRead.current = Date.now();
    // Asked only of someone the panel shows to: whoever gets the whole record, or could add a budget. A member who gets the
    // two flags never asks, and would be refused.
    const readReadiness = async () => {
      const read = await clientQuery<unknown>(`${path}/readiness`, { signal: controller.signal });
      if (!controller.signal.aborted) setReadiness(read.ok && isReadiness(read.data) ? read.data : null);
    };
    void (async () => {
      try {
        if (paid) {
          const read = await clientQuery<unknown>(path, { signal: controller.signal });
          if (controller.signal.aborted) return;
          const whole = read.ok && isRecord(read.data);
          setRecord(whole ? (read.data as TaskPayment) : null);
          if (whole) await readReadiness();
          else setReadiness(null);
        } else {
          setRecord(null);
          const [read] = await Promise.all([clientQuery<PayoutStanding>("/api/v1/me/payouts", { signal: controller.signal }), readReadiness()]);
          if (controller.signal.aborted) return;
          setStanding(read.ok ? read.data : null);
          setStandingOff(!read.ok && read.code === "payments_off");
        }
      } catch {
        // A read that didn't come back shows what the task's own read said, and nothing more.
      }
      if (!controller.signal.aborted) setLoaded(true);
    })();
    return () => controller.abort();
  }, [present, paid, readStanding, path, task.version, summary?.funded, tick]);

  // Back from Stripe's page in another tab: read again, as coming back proves nothing until Podster reads it.
  useEffect(() => {
    if (!paid) return;
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - lastRead.current >= REREAD_MS) setTick((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [paid]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  return { summary, record, standing, standingOff, readiness, loaded, reload, setRecord };
}

/** The Payment property: amount and state for those who read the record, "Paid · funded" for anyone else who reads the task. */
export function PaymentRow({ payment }: { payment: PaymentState }) {
  if (!payment.summary?.paid) return null;
  const { record } = payment;
  return (
    <>
      <dt className="text-muted-foreground">Payment</dt>
      <dd>{record ? `${usd(record.amount_minor)} · ${payLabel(record)}` : summaryLabel(payment.summary)}</dd>
    </>
  );
}

/** Who approved the task's work, from its history: the last move to Completed. Null when the read doesn't say. */
const approverOf = (history: HistoryEvent[]) => [...history].reverse().find((event) => event.new_status === "completed")?.from.id ?? null;

function panelNames(record: TaskPayment | null, task: Task, history: HistoryEvent[], me: string, names: Names): PanelNames {
  const person = (id: string) => plainName(names[id] ?? id);
  const payeeId = record?.payee_id ?? record?.prospective_payee_id ?? (task.assignee && kindOf(task.assignee) === "person" ? task.assignee : null);
  const agentAssignee = task.assignee !== null && kindOf(task.assignee) === "agent";
  const approver = approverOf(history);
  return {
    payer: record ? person(record.payer_id) : "",
    payee: payeeId ? person(payeeId) : null,
    assignee: task.assignee ? person(task.assignee) : "it",
    // An agent's own name never goes in a confirmation (section 1): it may have chosen it.
    assigneeInConfirm: task.assignee === null ? "Nobody" : agentAssignee ? "The agent" : person(task.assignee),
    agentAssignee,
    approver: approver === null ? null : nameOf(approver, me, names),
    approverInConfirm: approver === null ? null : approver === me ? "You" : kindOf(approver) === "agent" ? "An agent" : person(approver),
  };
}

/** The panel's codes that change what it offers until the record is read again. */
const LEARNED: Record<string, Learned> = { payments_off: "off", payee_not_ready: "payee_not_ready", self_review: "self_review", release_not_reviewed: "release_not_reviewed" };

function Box({ children }: { children: React.ReactNode }) {
  return (
    <section aria-label="Payment" data-slot="payment-panel" className="flex flex-col gap-3 rounded-[11px] border bg-surface px-[18px] py-4 text-sm">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-xs font-semibold tracking-[.05em] text-muted-foreground uppercase">Payment</span>
        <TestModeTag />
      </div>
      {children}
    </section>
  );
}

function Steps({ steps }: { steps: { at: number; now: number } }) {
  return (
    <ol aria-label="Payment steps" className="m-0 flex list-none flex-wrap gap-x-3 gap-y-1 p-0 text-xs text-faint">
      {PAY_STEPS.map((step, index) => {
        const done = index < steps.at;
        const now = index === steps.now;
        return (
          <li key={step} aria-current={now ? "step" : undefined} className={cn("inline-flex items-center gap-[5px]", done && "text-muted-foreground", now && "font-semibold text-foreground")}>
            <span aria-hidden className={cn("inline-block size-2 rounded-full", done ? "bg-done" : now ? "bg-build" : "bg-border")} />
            {step}
            {done ? <span className="sr-only"> (done)</span> : null}
          </li>
        );
      })}
    </ol>
  );
}

function Amounts({ amount, payer, payee }: { amount: number; payer: string | null; payee: string | null }) {
  return (
    <dl className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1.5">
      <dt className="text-muted-foreground">{payer === null ? "You pay" : `${payer} pays`}</dt>
      <dd className="text-right font-mono">{usd(amount)}</dd>
      <dt className="text-muted-foreground">{payee ? `${payee} receives` : "They receive"}</dt>
      <dd className="text-right font-mono">{usd(amount)}</dd>
      <dt className="text-muted-foreground">Podster fee</dt>
      <dd className="text-right">None</dd>
    </dl>
  );
}

const Fine = ({ children }: { children: React.ReactNode }) => <p className="text-[12.5px] text-faint">{children}</p>;

/**
 * The task's payment panel (sections 3 and 4 of the design), under the next step. The payer gets the whole panel with its
 * actions; the room's owner and human admins who aren't the payer get it read-only; everyone else gets only the Payment
 * property. Every command sends the record's `version` and an idempotency key, shows the server's answer, and moves nothing
 * on its own. Stripe's pages open by redirect in a new tab: the web never sees a Stripe key or a card or bank field.
 */
export function TaskPaymentPanel({ api, payment, me, names, role, archived }: { api: SheetApi<LoadedTask>; payment: PaymentState; me: string; names: Names; role: string | undefined; archived: boolean }) {
  const { task, history } = api.data;
  const { record, summary } = payment;
  const [ask, setAsk] = useState<Ask>(null);
  const [learned, setLearned] = useState<Learned>(null);
  const [draft, setDraft] = useState("");
  const [reason, setReason] = useState("");
  const [stripeDown, setStripeDown] = useState(false);
  // A command in flight: money buttons wait for its answer, so a double click can't send twice.
  const [busy, setBusy] = useState(false);
  const [notOpened, setNotOpened] = useState(false);
  const commands = useCommands(null);
  const tab = useRef<Window | null>(null);
  const inputId = useId();
  const base = `/api/v1/workspaces/${encodeURIComponent(api.data.workspace)}/tasks/${encodeURIComponent(task.id)}`;
  // A new version of the record is a new state: what a refusal taught about the old one no longer holds.
  const version = record?.version ?? null;
  useEffect(() => setLearned(null), [version]);

  if (!summary) return null;
  // What a refusal taught wins; until one does, what the readiness read said up front (slice P9b).
  const known: Learned = learned ?? upfrontOf(payment.readiness);
  const isPayer = record !== null && record.payer_id === me;
  const manager = role === "owner" || role === "admin";
  const n = panelNames(record, task, history, me, names);
  const cents = parseBudget(draft);
  const amountOutOfRange = draft !== "" && !inRange(cents);

  const settle = (outcome: Outcome<unknown>) => {
    setBusy(false);
    closeTabIfOpen(outcome);
    setStripeDown(false);
    if (outcome.kind === "refused" && LEARNED[outcome.code]) {
      // The panel's own state then says it, in the design's words, so the refusal isn't said twice.
      commands.clear();
      setLearned(LEARNED[outcome.code]);
      setAsk(null);
    }
    if (outcome.kind === "unknown" && (outcome.code === "provider_unavailable" || outcome.code === "standing_unknown")) {
      // The API wrote nothing for these: say so in Stripe's words, and keep the attempt for Try again under the same key.
      commands.hush();
      setStripeDown(true);
    }
  };
  const closeTabIfOpen = (outcome: Outcome<unknown>) => {
    if (outcome.kind !== "ok") closeTab(tab.current);
    tab.current = null;
  };
  const explain = (code: string, status: number) => explainPaymentRefusal(code, status, { payer: n.payer || "the payer", payee: n.payee, amountOutOfRange });
  const done = (next: TaskPayment | null) => {
    if (next) payment.setRecord(next);
    setAsk(null);
    setDraft("");
    setReason("");
    payment.reload();
    api.refresh();
  };
  const send: typeof commands.send = (...args) => {
    setBusy(true);
    setNotOpened(false);
    return commands.send(...args);
  };
  const options = { refresh: false, explain, conflict: VERSION_CONFLICT, onDone: settle } as const;
  const review = () => {
    commands.clear();
    setAsk(null);
    payment.reload();
    api.refresh();
  };

  const setBudget = () => {
    if (busy || cents === null || !inRange(cents)) return;
    void send<TaskPayment>(`${base}/payment`, { amount_minor: cents, currency: "usd", version: record?.version ?? null }, `Budget set: ${usd(cents)}. Nothing is paid until you fund it.`, { ...options, method: "PUT", onOk: done });
  };
  const act = (action: PanelAction) => {
    if (busy || (!record && action !== "add")) return;
    switch (action) {
      case "add":
      case "change":
        setDraft(record ? String(record.amount_minor / 100) : "");
        setAsk("budget");
        return;
      case "fund":
        setAsk("fund");
        return;
      case "remove":
        setAsk("remove");
        return;
      case "refund":
        setAsk("refund");
        return;
      case "cancel":
        setAsk("cancel");
        return;
      case "release":
        setAsk("release");
        return;
      case "back":
        setAsk(null);
        return;
      case "checkout":
        tab.current = openStripeTab();
        void send<{ url: string; payment: TaskPayment }>(`${base}/payment/checkout`, { version: record!.version }, (data) => {
          // Only an address the contract allows is followed; anything else opens nothing and says so.
          const opened = goToStripe(tab.current, data.url, CHECKOUT_URL);
          tab.current = null;
          if (!opened) setNotOpened(true);
          return opened ? "Stripe Checkout opened in a new tab, in test mode. Podster never sees your card or bank details." : null;
        }, {
          ...options,
          onOk: (data) => {
            done(isRecord(data.payment) ? data.payment : null);
          },
        });
        return;
      case "confirm-remove":
        void send<TaskPaymentSummary>(`${base}/payment`, { version: record!.version }, "Budget removed. Nothing was paid.", { ...options, method: "DELETE", onOk: () => done(null) });
        return;
      case "confirm-refund":
        void send<TaskPayment>(`${base}/payment/refund`, { version: record!.version }, "Refund asked for. It shows Refunded once Stripe confirms.", { ...options, onOk: done });
        return;
      case "confirm-cancel":
        // The task's own cancel, which needs a reason on its history; the room sends the payment to Podster's operators.
        void send<unknown>(`${base}/cancel`, { version: task.version, reason: reason.trim() }, "Cancelled. Podster's operators decide what happens to the payment.", { ...options, onOk: () => done(null) });
        return;
      case "confirm-release":
        void send<TaskPayment>(`${base}/payment/release`, { version: record!.version }, (data) => (data.status === "release_approved" ? "Released. A Podster operator confirms it next." : "Not released. Podster's operators review it, and nothing moved."), { ...options, onOk: done });
        return;
    }
  };

  const notice = (
    <>
      <CommandNotice commands={{ ...commands, review }} />
      {notOpened ? (
        <Notice tone="warning" role="alert">
          {NOT_OPENED}
        </Notice>
      ) : null}
      {stripeDown ? (
        <Notice tone="warning" role="alert">
          {PROVIDER_UNAVAILABLE}{" "}
          <Button kind="ghost" size="sm" className="h-auto p-0 text-foreground underline" disabled={busy || commands.retrying} onClick={() => void commands.tryAgain()}>
            Try again
          </Button>
        </Notice>
      ) : null}
    </>
  );

  // No record: who may add a budget sees why they can or can't, and nobody else sees a panel.
  if (!record) {
    if (summary.paid) return null;
    if (!mayBudget(task, me, role, archived) || !payment.loaded) return null;
    if (ask === "budget") return budgetForm();
    const off = payment.standingOff || known === "off";
    // A standing that didn't read says nothing about this person, so nothing is shown rather than a guess.
    if (!off && payment.standing === null) return null;
    return (
      <Box>
        <p className="text-muted-foreground">{off ? SWITCHED_OFF : payment.standing?.paid_tasks_payer ? "Put a fixed price on this task. You pay it by card on Stripe's page before work starts, and release it after you approve the work. Podster adds no fee." : INVITE_ONLY_PAYER}</p>
        {!off && payment.standing?.paid_tasks_payer ? (
          <div className="flex flex-wrap gap-2">
            <Button kind="plain" disabled={busy} onClick={() => act("add")}>
              Add a budget
            </Button>
          </div>
        ) : null}
        {notice}
      </Box>
    );
  }

  if (!isPayer && !manager) return null;
  if (isPayer && ask === "budget") return budgetForm();
  const fundedOn = record.funded_at !== null ? dayOf(record.funded_at) : null;
  const view = isPayer ? payerView(record, task.status, n, ask, known, fundedOn) : readOnlyView(record, task.status, n, fundedOn, known === "off" ? "off" : null);

  return (
    <Box>
      {!isPayer ? <p>{readOnlyLine(n.payer)}</p> : null}
      {view.steps ? <Steps steps={view.steps} /> : null}
      {view.amounts ? <Amounts amount={record.amount_minor} payer={isPayer ? null : n.payer} payee={n.payee} /> : null}
      {view.text.map((line) => (
        <p key={line} className="text-muted-foreground">
          {line}
        </p>
      ))}
      {ask === "cancel" && isPayer ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${inputId}-reason`} className="font-medium">
            Reason
          </label>
          <textarea id={`${inputId}-reason`} rows={2} className="rounded-md border border-control bg-surface px-3 py-2 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" value={reason} onChange={(event) => setReason(event.target.value)} />
          <Fine>It goes on the task&apos;s history, as any cancel&apos;s reason does.</Fine>
        </div>
      ) : null}
      {view.actions.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {view.actions.map((item) =>
            item.kind === "need" ? (
              <Button key={item.action} kind="need" needsYou={isPayer} disabled={busy || (item.action === "confirm-cancel" && reason.trim() === "")} onClick={() => act(item.action)}>
                {item.label}
              </Button>
            ) : (
              <Button key={item.action} kind={item.kind} disabled={busy} onClick={() => act(item.action)}>
                {item.label}
              </Button>
            ),
          )}
        </div>
      ) : null}
      {view.fine ? <Fine>{view.fine}</Fine> : null}
      {isPayer ? notice : null}
    </Box>
  );

  function budgetForm() {
    return (
      <Box>
        {/* early-input: the panel appears only after a client-side read of the payment, so it is never on the page before it hydrates. */}
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setBudget();
          }}
        >
          <label htmlFor={inputId} className="font-medium">
            Budget in US dollars
          </label>
          <div className="flex items-center gap-1.5">
            <span aria-hidden className="text-muted-foreground">
              $
            </span>
            <input id={inputId} inputMode="decimal" autoComplete="off" aria-describedby={`${inputId}-hint`} aria-invalid={amountOutOfRange || undefined} className="h-9 w-[130px] rounded-md border border-control bg-surface px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" value={draft} onChange={(event) => setDraft(event.target.value)} />
          </div>
          <p id={`${inputId}-hint`} className={cn("text-[12.5px]", amountOutOfRange ? "font-medium text-foreground" : "text-faint")}>
            {amountOutOfRange ? "Pick an amount from $10 to $500." : "From $10 to $500. One fixed price for the task, not by the hour."}
          </p>
          <Amounts amount={inRange(cents) ? cents! : 0} payer={null} payee={n.payee} />
          <Fine>{n.payee ? "Locked when you fund it, before work starts." : "They're whoever does it: the person you assign, or the person who runs the agent you assign."}</Fine>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" kind="ink" disabled={busy || !inRange(cents)}>
              {record ? "Save budget" : "Set budget"}
            </Button>
            <Button type="button" kind="ghost" onClick={() => setAsk(null)}>
              Cancel
            </Button>
          </div>
          <Fine>Only in private workrooms.</Fine>
        </form>
        {notice}
      </Box>
    );
  }
}
