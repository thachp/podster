import Link from "next/link";
import { notFound } from "next/navigation";
import { UnderlineLinks } from "@/components/design-system/controls";
import { gatewayQuery, getIdentity } from "@/lib/gateway/server";
import { PAY_LABEL, usd } from "../../w/[id]/tasks/payment-model";
import { TestModeTag } from "../../w/[id]/tasks/task-payment";
import { PaymentActions, PilotPeople } from "./payment-actions";
import { CURSOR, offersFor, operatorTabs, ownPart, setAsideLine, stripeDashboardUrl, waitingFor, whyHere, type OperatorPaymentList } from "./payments-model";

export const metadata = { title: "Payments to check · Podster" };

/**
 * "Payments to check" (issue 846, slice P9; PAID-TASKS-SCREENS.md section 7): paid tasks across Podster that wait on an
 * operator, oldest first, by ID, amount and Stripe ID only. Only Podster's operators, checked in Rust, get the read: for
 * anyone else, and while paid tasks can't run on this deployment, this page isn't there.
 */
export default async function PaymentsToCheck({ searchParams }: { searchParams?: Promise<{ cursor?: string }> } = {}) {
  const params = (await searchParams) ?? {};
  const cursor = typeof params.cursor === "string" && CURSOR.test(params.cursor) ? params.cursor : null;
  const [read, identity] = await Promise.all([gatewayQuery<OperatorPaymentList>(`/api/v1/operator/payments${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`), getIdentity()]);
  // Only a successful read proves the person is an operator, so anything else looks like a page that isn't there.
  if (!read.ok) notFound();
  // Without the operator's own ID the page can't tell their own records or flags from others', so it offers nothing.
  if (!identity.ok) notFound();
  const me = identity.data.id;
  const now = Date.now();
  const rows = read.data.payments;
  return (
    <section className="space-y-5">
      <UnderlineLinks label="Operators" items={operatorTabs("payments")} />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Payments to check</h1>
          <p className="mt-1 max-w-3xl text-sm text-muted-foreground">Paid tasks across Podster, oldest first. You see IDs, amounts and Stripe IDs, never names, emails or the work itself.</p>
        </div>
        <TestModeTag />
      </header>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">{cursor ? "No more payments to check." : "Nothing to check."}</p>
      ) : (
        <div className="overflow-x-auto rounded-[14px] border border-border bg-surface">
          <table className="w-full min-w-[880px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th scope="col" className="px-3 py-2 font-medium">Payment</th>
                <th scope="col" className="px-3 py-2 font-medium">Amount</th>
                <th scope="col" className="px-3 py-2 font-medium">State</th>
                <th scope="col" className="px-3 py-2 font-medium">Why it&apos;s here</th>
                <th scope="col" className="px-3 py-2 font-medium">Release</th>
                <th scope="col" className="px-3 py-2 font-medium">Waiting</th>
                <th scope="col" className="px-3 py-2 font-medium">
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => {
                const { payment, stripe } = item;
                const mine = ownPart(payment, me);
                const dashboard = stripeDashboardUrl(item);
                const stripeIds = [stripe.payment_intent_id, stripe.charge_id, stripe.transfer_id].filter((value): value is string => typeof value === "string");
                const reviewCode = payment.status === "needs_review" ? payment.review_reason : null;
                const setAside = setAsideLine(payment.retired_at, now);
                return (
                  <tr key={payment.id} className="border-b border-border align-top last:border-b-0">
                    <td className="px-3 py-3">
                      <span className="font-mono">{payment.id}</span>
                      <br />
                      <span className="font-mono text-[11.5px] text-faint">
                        {item.workspace_id} · {payment.task_id}
                      </span>
                      {stripeIds.length > 0 ? (
                        <>
                          <br />
                          <span className="font-mono text-[11.5px] break-all text-faint">{stripeIds.join(" · ")}</span>
                        </>
                      ) : null}
                    </td>
                    <td className="px-3 py-3 font-mono">{usd(payment.amount_minor)}</td>
                    <td className="px-3 py-3">
                      {PAY_LABEL[payment.status] ?? payment.status}
                      {setAside ? (
                        <>
                          <br />
                          <span className="text-[11.5px] text-faint">{setAside}</span>
                        </>
                      ) : null}
                    </td>
                    <td className="px-3 py-3 text-[13px]">
                      {reviewCode ? (
                        <>
                          <span className="font-mono">{reviewCode}</span>
                          {item.review_cause ? <span className="font-mono text-faint"> (kept: {item.review_cause})</span> : null}
                          <br />
                        </>
                      ) : null}
                      {whyHere(item)}
                      <br />
                      <span className="font-mono text-[11.5px] text-faint">
                        payer {payment.payer_id} · payee {payment.payee_id ?? "none"}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-[13px]">
                      {payment.release_approved_by ? (
                        <>
                          Released by <span className="font-mono">{payment.release_approved_by}</span>
                          <br />
                          <span className="text-faint">Its approval was checked as not the payee&apos;s at release</span>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-3 whitespace-nowrap text-faint">{waitingFor(payment.updated_at, now)}</td>
                    <td className="px-3 py-3">
                      <div className="flex flex-col items-end gap-2">
                        {mine && (payment.status === "release_approved" || payment.status === "release_confirmed" || payment.status === "transfer_failed" || payment.status === "needs_review") ? <span className="text-right text-[12.5px] text-faint">You&apos;re its {mine}. Another operator confirms it.</span> : null}
                        <PaymentActions payment={{ id: payment.id, version: payment.version, amount_minor: payment.amount_minor }} offers={offersFor(item, me)} />
                        {dashboard && (payment.status === "needs_review" || payment.status === "disputed" || payment.dispute_status === "open") ? (
                          <a href={dashboard} target="_blank" rel="noreferrer noopener" className="text-sm whitespace-nowrap underline underline-offset-2">
                            Open in Stripe ↗
                          </a>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap gap-4">
        {cursor ? (
          <Link href="/moderation/payments" prefetch={false} className="text-primary underline">
            Back to the oldest
          </Link>
        ) : null}
        {read.data.next_cursor && CURSOR.test(read.data.next_cursor) ? (
          <Link href={`/moderation/payments?cursor=${encodeURIComponent(read.data.next_cursor)}`} prefetch={false} className="text-primary underline">
            More payments
          </Link>
        ) : null}
      </div>
      <PilotPeople me={me} />
    </section>
  );
}
