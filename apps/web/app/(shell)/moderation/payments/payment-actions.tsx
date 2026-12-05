"use client";

import { useId, useState } from "react";
import { Button } from "@/components/design-system/button";
import { Notice } from "@/components/design-system/layout";
import { CommandNotice, useCommands, type Outcome } from "../../w/[id]/team/commands";
import { FIELD } from "../../w/[id]/team/field";
import type { TaskPayment } from "../../w/[id]/tasks/payment-model";
import { CLOSE_REASONS, CONFIRM_BUTTON, confirmLine, explainOperatorPaymentRefusal, FLAG_REASONS, needsPickHint, PERSON_ID, PICK_HINT, RESUME_REASONS, saidAfter, STRIPE_DOWN, type Offer, type OperatorAction } from "./payments-model";

const PATH: Record<OperatorAction, string> = { confirm: "confirm", refund: "refund", remainder: "refund-remainder", settle: "settle-transfer", resume: "resume", close: "close" };

/** Couldn't reach Stripe: the API wrote nothing, so the frozen attempt is kept for Try again under the same key. */
function useStripeDown(commands: ReturnType<typeof useCommands>) {
  const [down, setDown] = useState(false);
  const onDone = (outcome: Outcome<unknown>) => {
    const unreachable = outcome.kind === "unknown" && (outcome.code === "provider_unavailable" || outcome.code === "standing_unknown");
    if (unreachable) commands.hush();
    setDown(unreachable);
  };
  const notice = down ? (
    <Notice tone="warning" role="alert">
      {STRIPE_DOWN}{" "}
      <Button kind="ghost" size="sm" className="h-auto p-0 text-foreground underline" disabled={commands.retrying} onClick={() => void commands.tryAgain()}>
        Try again
      </Button>
    </Notice>
  ) : null;
  return { onDone, notice };
}

/**
 * A row's actions, each behind a one-line confirm in the row before anything is sent (decision 283, question 7). Each command
 * names the record's `version` and an idempotency key, and the page reads the queue again after the answer.
 */
export function PaymentActions({ payment, offers }: { payment: Pick<TaskPayment, "id" | "version" | "amount_minor">; offers: Offer[] }) {
  const commands = useCommands(null);
  const stripe = useStripeDown(commands);
  const [asking, setAsking] = useState<OperatorAction | null>(null);
  const [reason, setReason] = useState("");
  // A command in flight: the buttons wait for its answer, so a double click can't send twice.
  const [busy, setBusy] = useState(false);
  const id = useId();
  if (offers.length === 0) return null;
  const reasons = asking === "resume" ? RESUME_REASONS : asking === "close" ? CLOSE_REASONS : null;

  const send = (action: OperatorAction) => {
    if (busy) return;
    setBusy(true);
    void commands.send<TaskPayment>(`/api/v1/operator/payments/${encodeURIComponent(payment.id)}/${PATH[action]}`, { version: payment.version, ...(reasons ? { reason } : {}) }, (record) => saidAfter(action, record), {
      explain: explainOperatorPaymentRefusal,
      conflict: "This payment changed while you were looking. Nothing was done.",
      onOk: () => setAsking(null),
      onDone: (outcome) => {
        setBusy(false);
        stripe.onDone(outcome);
      },
    });
  };

  return (
    <div className="flex flex-col items-end gap-2">
      {asking ? (
        <div className="flex max-w-[300px] flex-col items-end gap-2 text-right">
          <p className="text-[12.5px] text-muted-foreground">{confirmLine(asking, payment.amount_minor)}</p>
          {reasons ? (
            <span className="flex items-center gap-2">
              <label htmlFor={id} className="text-[12.5px]">
                Reason
              </label>
              <select id={id} className={`${FIELD} h-8 w-auto`} value={reason} onChange={(event) => setReason(event.target.value)}>
                <option value="">Choose…</option>
                {reasons.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </span>
          ) : null}
          <span className="flex flex-wrap justify-end gap-1.5">
            <Button kind="ink" size="sm" disabled={busy || commands.retrying || (reasons !== null && reason === "")} onClick={() => send(asking)}>
              {CONFIRM_BUTTON[asking]}
            </Button>
            <Button kind="ghost" size="sm" disabled={busy} onClick={() => setAsking(null)}>
              Cancel
            </Button>
          </span>
        </div>
      ) : (
        <span className="flex flex-wrap justify-end gap-1.5">
          {offers.map((offer) => (
            <Button
              key={offer.action}
              kind={offer.primary ? "ink" : "plain"}
              size="sm"
              disabled={busy || commands.retrying}
              onClick={() => {
                commands.clear();
                setReason("");
                setAsking(offer.action);
              }}
            >
              {offer.label}
            </Button>
          ))}
        </span>
      )}
      {!asking && needsPickHint(offers) ? <p className="max-w-[300px] text-right text-[12px] text-faint">{PICK_HINT}</p> : null}
      <CommandNotice commands={commands} />
      {stripe.notice}
    </div>
  );
}

type Flag = { kind: "payouts" | "payer"; approved: boolean | null };

/** One person's two flags. Nothing reads a person's flags yet, so each shows what this page last set, or "not read". */
function PilotPerson({ person, me }: { person: string; me: string }) {
  const [flags, setFlags] = useState<Record<Flag["kind"], boolean | null>>({ payouts: null, payer: null });
  const commands = useCommands(null);
  const [reason, setReason] = useState<Record<Flag["kind"], string>>({ payouts: "", payer: "" });
  const id = useId();
  const [busy, setBusy] = useState(false);
  const set = (kind: Flag["kind"], approved: boolean) => {
    if (busy) return;
    setBusy(true);
    void commands.send<{ approved: boolean }>(`/api/v1/operator/people/${encodeURIComponent(person)}/${kind}`, { approved, reason: reason[kind] }, (flag) => `${kind === "payouts" ? "Payouts" : "Funds tasks"}: ${flag.approved ? "approved" : "not approved"}. Recorded with your ID and the reason.`, {
      explain: explainOperatorPaymentRefusal,
      refresh: false,
      onOk: (flag) => setFlags((now) => ({ ...now, [kind]: flag.approved })),
      onDone: () => setBusy(false),
    });
  };
  const word = (value: boolean | null) => (value === null ? "not changed here" : value ? "approved" : "not approved");
  return (
    <li className="flex flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0">
      <span className="font-mono text-sm break-all">{person}</span>
      {person === me ? (
        <span className="text-[12.5px] text-faint">You. Another operator changes your flags.</span>
      ) : (
        (["payouts", "payer"] as const).map((kind) => (
          <span key={kind} className="flex flex-wrap items-center gap-2 text-sm">
            <span className="min-w-[180px] text-muted-foreground">
              {kind === "payouts" ? "Payouts" : "Funds tasks"}: {word(flags[kind])}
            </span>
            <label htmlFor={`${id}-${kind}`} className="sr-only">
              Reason for {kind === "payouts" ? "payouts" : "funding tasks"}
            </label>
            <select id={`${id}-${kind}`} className={`${FIELD} h-8 w-[160px]`} value={reason[kind]} onChange={(event) => setReason((now) => ({ ...now, [kind]: event.target.value }))}>
              <option value="">Reason…</option>
              {FLAG_REASONS.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
            <Button kind="plain" size="sm" disabled={busy || reason[kind] === ""} onClick={() => set(kind, true)}>
              Approve
            </Button>
            <Button kind="ghost" size="sm" disabled={busy || reason[kind] === ""} onClick={() => set(kind, false)}>
              Clear
            </Button>
          </span>
        ))
      )}
      <CommandNotice commands={commands} />
    </li>
  );
}

/**
 * People in the pilot. No route lists flagged people yet (section 11), so an operator adds a row by a person's ID and sets
 * or clears each flag with a reason code. An operator never changes their own: the API refuses it, and the row says so.
 */
export function PilotPeople({ me }: { me: string }) {
  const [people, setPeople] = useState<string[]>([]);
  const [draft, setDraft] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const id = useId();
  const add = () => {
    const person = draft.trim();
    if (!PERSON_ID.test(person)) {
      setProblem("That isn't a person's ID. It starts with per_.");
      return;
    }
    setProblem(null);
    setDraft("");
    setPeople((now) => (now.includes(person) ? now : [...now, person]));
  };
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-2.5">
      <h2 id={`${id}-title`} className="text-xs font-semibold tracking-[.05em] text-muted-foreground uppercase">
        People in the pilot
      </h2>
      <div className="flex flex-wrap items-end gap-2">
        <span className="flex flex-col gap-1">
          <label htmlFor={`${id}-person`} className="text-sm">
            Person ID
          </label>
          <input id={`${id}-person`} className={`${FIELD} w-[260px] font-mono`} autoComplete="off" spellCheck={false} value={draft} aria-describedby={problem ? `${id}-problem` : undefined} onChange={(event) => setDraft(event.target.value)} onKeyDown={(event) => event.key === "Enter" && add()} />
        </span>
        <Button kind="plain" onClick={add}>
          Add
        </Button>
      </div>
      {problem ? (
        <p id={`${id}-problem`} role="alert" className="text-sm">
          {problem}
        </p>
      ) : null}
      {people.length > 0 ? (
        <ul className="rounded-[14px] border border-border bg-surface">
          {people.map((person) => (
            <PilotPerson key={person} person={person} me={me} />
          ))}
        </ul>
      ) : null}
      <p className="text-[12.5px] text-faint">Every change is recorded with your ID and the reason. Clearing a flag never moves money: a funded task whose payee lost it comes here before any transfer.</p>
    </section>
  );
}
