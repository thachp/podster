# Paid tasks screens (P9 design)

Status: **Accepted by the owner on 2026-12-04** ([decision 283](PRODUCT.md#decisions-needed)). The owner's words: "Accept all": the design and questions 1 to 7, each as recommended ([section 12](#12-questions-for-the-owner)). Written on 2026-12-04 for [issue #846](https://github.com/thachp/podster/issues/846), slice P9 of [Paid tasks](PAID-TASKS.md#9-build-plan). The changes in [section 9](#9-changes-the-demo-needs) go into `apps/demo` through a design agent, and P9 builds `apps/web` from the demo. Routes and engineering names in it stay **Proposed** until each slice's review.

Companions: [Paid tasks](PAID-TASKS.md), [Design](DESIGN.md), [Access control](ACCESS-CONTROL.md), [Demo to web](DEMO-TO-WEB.md), [Ideas](IDEAS.md#7-rewards).

**Where this starts from.** `apps/demo` already has paid-task screens. [PR 915](https://github.com/thachp/podster/pull/915) added them on 2026-12-03 as P9's design draft, before P5 and P6 were built and before the owner's rulings of 2026-12-04 (ACH over $1,000, decision 281; only people are paid, decision 282). This document doesn't redesign them. It does four things:

1. It records the demo's screens as P9's design, with exact wording.
2. It matches each screen to the record states, routes and error codes that P4 ([PR 939](https://github.com/thachp/podster/pull/939)), P5 ([PR 955](https://github.com/thachp/podster/pull/955)) and P6 ([PR 956](https://github.com/thachp/podster/pull/956), open) built.
3. It lists what the demo is missing or shows differently from what's built ([section 9](#9-changes-the-demo-needs)).
4. It asks the owner what's left ([section 12](#12-questions-for-the-owner)).

The demo stays the source of truth for layout, flow and wording. Where it shows something the specs forbid or the API can't do, the specs win and the gap is listed.

## Contents

1. [Rules for every payment screen](#1-rules-for-every-payment-screen)
2. [Who sees what](#2-who-sees-what)
3. [The task's payment panel](#3-the-tasks-payment-panel)
4. [The payer's release step](#4-the-payers-release-step)
5. [Payout set-up](#5-payout-set-up)
6. [The payee's own view](#6-the-payees-own-view)
7. [The operators' queue](#7-the-operators-queue)
8. [Refusals and their wording](#8-refusals-and-their-wording)
9. [Changes the demo needs](#9-changes-the-demo-needs)
10. [Reuse for Ideas rewards](#10-reuse-for-ideas-rewards)
11. [What's built and what isn't](#11-whats-built-and-what-isnt)
12. [Questions for the owner](#12-questions-for-the-owner)

## 1. Rules for every payment screen

- **Test mode, always shown.** Every payment surface carries the demo's `Test mode` tag (`.testmode`, a dashed outline label). Its tooltip reads "Stripe test mode: test cards only, no real money moves".
- **Plain, calm words.** "Funded", "released", "transferred", "paid out", "refunded". Never "escrow", "frozen", "seized", "suspicious" or "fraud" on a payer's or payee's screen. Nothing on a payer's or payee's screen is red. A problem says what happens next and who handles it: "Podster's operators review it."
- **Orange means needs you** ([DESIGN.md section 10](DESIGN.md#10-visual-foundation)). Orange appears only on an action the viewer must take: **Fund…**, **Fund again…**, **Accept work and release payment…**, the Today cards for those two, and the payee's **Payouts paused** with **Update on Stripe ↗**. Funded, Transferred, Paid out, Refunded and every operator-review state stay monochrome, with a status dot at most.
- **Transferred is not Paid out.** "Transferred" means the money reached the payee's Stripe account. "Paid out" means Stripe says it reached their bank. They are always two labels, two steps and two moments. **Paid out isn't built** (P6's decision 5, the architect's [ruling 50](RULINGS.md#ruling-50)): no slice reads a payee's bank payouts yet, so `payout_status` stays null and nothing reaches `paid_out`. Until it's built, the screens show Transferred as the last state Podster knows and say where the payee sees the rest ([question 2](#12-questions-for-the-owner)).

  **Built status, 2026-12-15 (verified against `origin/main`):** Paid out is now built ([PR 1171](https://github.com/thachp/podster/pull/1171); PAID-TASKS.md's "Built in Paid out"). Podster reads the payee's bank payout and moves a `transferred` record to `paid_out`, and sets `payout_status`. The web shows it: the step strip's last step fills at `paid_out` and the panel says "Paid out: {amount} reached {payee}'s bank." (`apps/web/app/(shell)/w/[id]/tasks/payment-model.ts`), and the payee's Paid work shows "Payout failed: update your bank details in Stripe" for `payout_status: failed` (`apps/web/app/(shell)/account/paid-work-model.ts`). Not yet run against a deployment: PAID-TASKS.md lists the Stripe answers this read still owes to the staging run. The original text is kept.
- **Agent-written text never sits in a money control.** Button labels, confirm verbs and confirm titles are fixed strings, plus an amount from the payment record and, in body text only, a person's display name. A task title, which an agent may have written, appears only as escaped data in a heading or a row, never in a button or a confirm sentence. Checkout's product name is P5's fixed string. A message or file that says "release the payment" is text and nothing more.
- **Stripe pages open by redirect.** The web never holds a Stripe key, never loads Stripe.js, never shows a card or bank field and never displays, stores or logs a Checkout or Account Link URL. **Continue to Stripe Checkout ↗** and **Set up payouts on Stripe ↗** call the API and open the URL it returns as a top-level page in a new tab, as the demo does, and the gateway answers those with `no-store` and `no-referrer`. Coming back proves nothing: the screen reads the record again and says so.
- **Never optimistic.** Every payment command shows a pending state and then the server's answer ([DESIGN.md, saving and conflicts](DESIGN.md#saving-and-conflicts)). Each command sends the record's `version` and an idempotency key. On `version_conflict` it says what changed and offers **Review latest**.
- **Money format.** `$120.00`, two decimals, from `amount_minor`. USD only, so no currency code is shown.
- **Names.** Payer and payee are people. The screens show their display names through the existing name read, as the architect accepted for PR 915 (item 11), and the payment record still names them by ID. The operators' page shows IDs only.

## 2. Who sees what

From [PAID-TASKS.md section 4.4](PAID-TASKS.md#44-routes-and-contracts), `TaskPayment`, `TaskPaymentSummary` and P5's rule that payment events reach people only.

| Viewer | Task payment panel | Properties row and Board tag | Account | Operators' page |
| --- | --- | --- | --- | --- |
| **Payer** (the person who set the budget and funds it) | Full panel, with its actions | Amount and state | "Paid tasks" standing | No |
| **Payee** (a person assignee, or the person who controls the assignee agent, decision 282) | No panel (the demo's choice) | Amount and state, if they can read the task | "Payouts" and "Paid work" | No |
| **Room owner and human admins who aren't the payer** | The panel read-only: amounts and state, no actions, and "{payer} is paying for this task." | Amount and state | Their own standing | No |
| **Members, guests and coordinators** (people) | Nothing | "Paid · funded" or "Paid · not funded" only | Their own standing | No |
| **Agents**, a coordinator included | Nothing (`person_only` on every payment route) | `get_task`'s `payment: { paid, funded }` only | None | No |
| **Operators** (`OPERATORS`) | Only as any other role they hold in the room | As that role | Their own standing | Yes, by ID only |

Private rooms only: a public room shows no budget control and no payment row at all.

## 3. The task's payment panel

**Where.** In the Task Sheet, under the properties column (`side-col`) and below the next-step block, as the demo's `payPanel`. Also a **Payment** row in the properties (`.prop`) and a tag on Board cards (`.paytag`). Today shows orange cards (`.decision.small`) for the payer's two decisions. Not in List or Timeline yet, as in the demo.

**Reuses.** `.panel.paybox` with a `.label` "Payment" header and the `Test mode` tag; `.paysteps`, the seven-step strip (Budget, Funded, Work approved, You release, Podster confirms, Transferred, Paid out); `.kvlist` for "You pay / {payee} receives / Podster fee: None"; `.in` for the amount; `.btn need`, `.btn primary`, `.btn ghost`; inline confirms inside the panel, as the demo does, not a modal.

**Routes.** `getTaskPayment`, `setTaskBudget` (PUT), `removeTaskBudget` (DELETE), `startTaskCheckout` (POST `…/payment/checkout`), and P7's refund and cancel. The Checkout return lands on `/w/{room}/tasks/{task}?payment=return` or `?payment=cancel` (P5), which open this panel and read the record again.

```
┌ PAYMENT ───────────────────────────── [TEST MODE] ┐
│ ● Budget  ○ Funded  ○ Work approved  ○ You release │
│ ○ Podster confirms  ○ Transferred  ○ Paid out      │
│ You pay                                   $120.00  │
│ Sam Rivera receives                       $120.00  │
│ Podster fee                                  None  │
│ Offered to Coding Agent. It can't accept until     │
│ you fund it.                                       │
│ [Fund $120.00…]  Change budget  Remove             │
└────────────────────────────────────────────────────┘
```

### States the payer sees

`status` is `TaskPayment.status`. The label is the properties-row text (the demo's `PAY_LABEL`). Text in **bold** is a button. `{payee}` and `{payer}` are display names, `{agent}` is the assignee agent's display name, and `{amount}` is the locked amount.

| Record | Properties label | Panel text | Actions |
| --- | --- | --- | --- |
| No record, payer approved | (none) | "Put a fixed price on this task. You pay it by card on Stripe's page before work starts, and release it after you approve the work. Podster adds no fee." | **Add a budget** |
| No record, not approved as a payer | (none) | "Paid tasks are invite-only while Podster tries them. A Podster operator approves who can fund tasks." | None |
| No record, `PAID_TASKS` off | (none) | "Paid tasks are switched off on this Podster for now." | None |
| Budget form | | Label "Budget in US dollars", `$` field. Hint "From $10 to $500. One fixed price for the task, not by the hour."; out of range, in orange: "Pick an amount from $10 to $500." Then the You pay / receives / fee list, and "Locked when you fund it, before work starts." or, with no assignee yet, "They're whoever does it: the person you assign, or the person who runs the agent you assign." Footer "Only in private workrooms." | **Set budget** or **Save budget**, **Cancel** |
| `budgeted`, nobody offered yet | Budget set · not funded | "Assign it next. Then fund it: nobody can start a paid task before it's funded." | **Change budget**, **Remove** |
| `budgeted`, offered, payee ready | Budget set · not funded | "Offered to {agent}. It can't accept until you fund it." | **Fund {amount}…** (orange), **Change budget**, **Remove** |
| `budgeted`, payee not ready | Budget set · not funded | "{payee} can't be paid yet: a Podster operator hasn't approved {payee} for payouts." or "…: {payee} hasn't finished setting up payouts with Stripe." Then "You can fund it once {payee} is ready." | **Change budget**, **Remove** |
| `budgeted`, offered to an agent the room hasn't seen working (P5b: no `prospective_payee_id`) | Budget set · not funded | "Podster can't tell who runs {agent} yet: it hasn't done anything in this workroom. You can fund it once it has." (Until P5b, per [question 3](#12-questions-for-the-owner), this row read "Funding a task offered to an agent comes in a later update.") | **Change budget**, **Remove** |
| `budgeted`, `PAID_TASKS` off | Budget set · not funded | "Paid tasks are switched off on this Podster for now, so it can't be funded. {agent} can't start it." | **Remove** |
| Fund confirm | | The steps, the amounts, then card: "You pay on Stripe's own page with a Stripe test card. Podster never sees your card. The task is funded once Podster reads the payment from Stripe." For a bank debit (over $1,000, decision 281): "You pay on Stripe's own page by bank debit (ACH) from a test bank account. Podster never sees your bank details. A bank debit takes about 4 business days, and the task is funded only once it succeeds." Footer "Test mode: no real money moves." | **Continue to Stripe Checkout ↗** (orange), **Cancel** |
| Remove confirm | | "Remove the {amount} budget? Nothing was paid, and the task stays as it is." | **Remove budget**, **Keep it** |
| `checkout_open`, card | Waiting for Stripe | "Stripe's Checkout page is open in another tab. Coming back from it isn't enough: the task is funded only when Podster reads the payment from Stripe itself." | **Continue to Stripe Checkout ↗** (asks the API for the session again) |
| `checkout_open`, bank debit | Waiting for Stripe | "If you've paid by bank debit, it's processing. That usually takes about 4 business days. The task is funded once it succeeds, and {agent} can't start before then." | **Continue to Stripe Checkout ↗** |
| `checkout_open` with `failure_code: payment_failed` | Payment didn't go through | "Your payment didn't go through, so nothing was paid and the task isn't funded. You can try again or remove the budget." | **Fund again…** (orange), **Remove** |
| `funded`, not accepted | Funded | "Funded {date}. The amount and who's paid are locked. {agent} can accept it now. If it doesn't within 7 days, you're refunded in full." | **Cancel and refund…** |
| Refund confirm | | "Cancel and refund {amount}? {agent} hasn't accepted it, so you get it all back on your card, and the task stays on the Board unpaid." For a bank debit: "…back to your bank account…" | **Cancel and refund**, **Keep it** |
| `funded`, accepted | Funded | "Funded {date}. {agent} accepted it and is working. Asking for changes never moves money." | **Cancel task…** |
| Cancel confirm | | "Cancel it? {agent} already accepted, so nothing is refunded or paid on its own: Podster's operators review it and can refund you in full. Paying {payee} from review comes later." | **Cancel and ask Podster**, **Keep it** |
| `funded`, work approved | Funded | [Section 4](#4-the-payers-release-step) | |
| `release_approved` | Released · waiting for Podster | "You released {amount} to {payee}. A Podster operator confirms it, then Podster sends it to {payee}'s Stripe account." | None |
| `release_confirmed` | Confirmed · sending | "A Podster operator confirmed it. Podster is sending it to {payee}'s Stripe account." | None |
| `transferred` | Transferred | "Transferred to {payee}'s Stripe account on {date}. {payee} sees the bank payout in Stripe." ([question 2](#12-questions-for-the-owner)) | None |
| `paid_out` (not built) | Paid out | "Paid out: {amount} reached {payee}'s bank." | None |
| `refund_pending` | Refund pending | "Refund of {amount} pending. It shows Refunded once Podster reads the refund from Stripe." | None |
| `refunded` | Refunded | "Refunded in full: {amount} back on the card you paid with. This task isn't paid any more." For a bank debit: "…back to the bank account you paid from…" | None |
| `disputed` | Held · card dispute | "A card dispute holds this payment. Podster's operators answer it in Stripe. Nothing can be released while it's open." For a bank debit: "A bank dispute…" | None |
| `transfer_failed` | Transfer failed | "The transfer to {payee} failed. Podster's operators are on it, and only they can try again." | None |
| `needs_review` | With Podster's operators | The reason's sentence, from the table below | None |

**Built status, 2026-12-15 (verified against `origin/main`):** the `paid_out` row's "(not built)" is out of date: [PR 1171](https://github.com/thachp/podster/pull/1171) built the payout read, and `payment-model.ts` shows this row's text. See the note under "Transferred is not Paid out" above.

**Why it's with Podster's operators** (`review_reason`). The first four are the demo's; the rest are new.

| `review_reason` | Payer's sentence |
| --- | --- |
| `canceled_after_accept` | "You cancelled after {agent} accepted it, so Podster's operators review it. For now they can refund you in full; paying {payee} from review comes later. Nothing happens on its own." |
| `payee_not_ready` | "{payee}'s payouts weren't ready when Podster went to transfer. Podster's operators review it: they can wait for {payee} to fix it or refund you in full. The money never goes to anyone else." |
| `unreviewed_fourteen_days` | "Nobody reviewed the submission within 14 days. Podster's operators decide. Money is never released on its own." |
| `funded_thirty_days` | "It was funded 30 days ago without a release or a refund. Podster's operators decide." |
| `approval_revoked` | "{payee} isn't approved to be paid any more, so nothing was sent. Podster's operators review it: they can wait or refund you in full. The money never goes to anyone else." |
| `payment_failed_after_funding` | "Stripe says your payment didn't go through after all. Nothing was sent to {payee}. Podster's operators look at it." |
| `payment_amount_mismatch` | "Stripe's record of your payment doesn't match the budget, so it wasn't counted as funded. Nothing was sent to anyone. Podster's operators look at it." |
| `transfer_outcome_unknown` | "Podster couldn't confirm with Stripe whether the transfer to {payee} went through. Podster's operators check it in Stripe. Nothing is sent twice." |
| `payee_control_changed` (P5b) | "{agent} left the workroom or isn't run by {payee} any more, so nothing was sent. Podster's operators refund you in full. The money never goes to anyone else." |
| anything else | "Podster's operators are looking at it." |

### Others who read the task

- **Owner or human admin who isn't the payer:** the same label and panel text, no buttons, and one line above: "{payer} is paying for this task. Only {payer} can fund or release it." **Architect's clarification, 2026-12-04 (PR 964's review):** the panel shows the payer's own state sentence for that state with every button removed, and its first amount row reads "{payer} pays" instead of "You pay". While nobody has set a budget, they see **Add a budget** if they're an approved payer, and setting one makes them the payer.
- **Members, guests and coordinators:** a **Payment** row reading "Paid · funded" or "Paid · not funded", and no panel. `funded` comes from `TaskPaymentSummary`.
- **Board card tag:** "Funded" or "Paid · not funded", for everyone who sees the card.

### Today cards (payer only)

Orange `.decision.small` cards, as the demo's `payCard`:

- "Paid task · fund it before work starts" / {task title} / "{agent} can't accept it until you pay {amount} on Stripe's page." **Open**
- "Paid task · work approved" / {task title} / "Release {amount} to {payee} when you're happy." **Open**
- New, for a failed debit: "Paid task · payment didn't go through" / {task title} / "Nothing was paid. Fund it again or remove the budget." **Open**

The card's button only opens the task. It never funds or releases. Where the cards come from is [question 5](#12-questions-for-the-owner).

## 4. The payer's release step

**Where.** The same panel, once the task is `completed` by `verify_task` and the record is `funded`. **Who.** The record's payer only. An owner or admin who isn't the payer sees the read-only line from section 3 (`not_allowed` if they tried).

**Route.** `approveTaskPaymentRelease`, POST `…/payment/release`, with the record's `version` (P6).

```
┌ PAYMENT ───────────────────────────── [TEST MODE] ┐
│ ✓ Budget  ✓ Funded  ✓ Work approved  ● You release │
│ ○ Podster confirms  ○ Transferred  ○ Paid out      │
│ Release $120.00 to Sam Rivera? You approved the    │
│ work, not Sam. A Podster operator confirms it      │
│ before anything moves.                             │
│ [Release payment]  Not yet                         │
└────────────────────────────────────────────────────┘
```

| Situation | Panel text | Actions |
| --- | --- | --- |
| Approved by someone independent of the payee | "You approved the work. Release the payment when you're happy. If nobody decides within 14 days of the submission, Podster's operators review it. Money is never released on its own." (When someone else approved: "{reviewer} approved the work.") | **Accept work and release payment…** (orange) |
| Release confirm | "Release {amount} to {payee}? {reviewer, or You} approved the work, not {payee}. A Podster operator confirms it before anything moves." | **Release payment** (orange), **Not yet** |
| The payee, or the person who runs the approving agent, is the payee (`self_review`) | "{payee} approved this work and is the one being paid, so it can't be released. Ask someone else to review it first." Fine print: "A payee's own review never releases money, in any workroom." | None |
| Approved before the room recorded reviews for payments (`release_not_reviewed`, P6's step 98) | "This work was approved before Podster recorded reviews for payments, so it can't be released from here. Ask for changes and approve the new submission, or ask Podster's operators." | None |
| `PAID_TASKS` off | "You approved the work. Paid tasks are switched off on this Podster for now, so releases wait. Nothing is lost." | None |
| A dispute is open | The `disputed` row of section 3 | None |
| Done | Becomes `release_approved` (section 3) | |

Toast after **Release payment**: "Released. A Podster operator confirms it next."

`{reviewer}` is the approver's display name, or "{agent} (run by {person})" for an agent approver. It appears only in the sentence, never in a button.

## 5. Payout set-up

**Where.** The payee's **Account** page, as a "Payouts" panel below the account details. No new sidebar item (PR 915's item 6). A person who is also an approved payer sees the "Paid tasks" panel too.

**Who.** The signed-in person, about themselves only.

**Routes.** `GET /v1/me/payouts` (`PayoutStanding`: `payouts_approved`, `paid_tasks_payer`, `readiness`) and `POST /v1/me/payouts/onboarding`, which returns an Account Link to redirect to at once. Stripe sends the person back to `/account?payouts=return`, or to `/account?payouts=refresh` when the link expired (P4).

**Reuses.** `.panel` (max 640 px) with a bold title and the `Test mode` tag, a status `.dot` in front of the state line, and `.btn`.

```
┌ Payouts ──────────────────────────── [TEST MODE] ┐
│ A Podster operator invited you to be paid for     │
│ tasks. Set up payouts on Stripe's page: Stripe    │
│ checks who you are and where to send money.       │
│ Podster never sees your ID or bank details.       │
│ [Set up payouts on Stripe ↗]                      │
└───────────────────────────────────────────────────┘
```

| Standing | Text | Actions |
| --- | --- | --- |
| `payouts_approved: false` | "Paid tasks are invite-only while Podster tries them. A Podster operator turns payouts on for you. Until then you can still take unpaid work." | None |
| Approved, `readiness: none` | "A Podster operator invited you to be paid for tasks. Set up payouts on Stripe's page: Stripe checks who you are and where to send money. Podster never sees your ID or bank details." | **Set up payouts on Stripe ↗** (primary) |
| Approved, `pending` | Blue dot. "Stripe still needs something from you, or is still checking. Coming back from Stripe isn't enough: Podster asks Stripe itself." | **Continue on Stripe ↗** |
| Approved, `ready` | Green dot. "Ready to be paid. Work you finish on paid tasks can be transferred to you." | **Your payouts on Stripe ↗** ([question 6](#12-questions-for-the-owner)) |
| Approved, `restricted` | Orange dot. "Payouts paused. Stripe needs an update from you." Then "Paid work you finish waits with Podster's operators until it's fixed. Nobody else is paid instead." | **Update on Stripe ↗** (orange) |
| Back from Stripe (`?payouts=return`) | While the read runs: "Checking with Stripe…". Then the standing above. If it's still `pending`: "Stripe hasn't finished checking yet. This page updates when it has." The page reads again at most every 15 seconds, P4's limit, and only while the tab is visible | As above |
| Link expired (`?payouts=refresh`) | "That Stripe link expired. Links work once and only for a few minutes." | **Continue on Stripe ↗** (asks for a fresh link) |
| `provider_unavailable` on the link | "Couldn't reach Stripe just now. Nothing changed. Try again in a minute." | **Try again** |
| `PAID_TASKS` off | "Paid tasks are switched off on this Podster for now. Your payout set-up on Stripe stays as it is." | **Your payouts on Stripe ↗** only if `ready` |

**The payer's standing,** on the same page, titled "Paid tasks":

- Approved: "A Podster operator approved you to fund tasks in private workrooms: from $10 to $500 each, paid by card on Stripe's page. Podster adds no fee." While the pilot's ceiling is $500, the bank-debit rule isn't mentioned here. It's shown only on a budget over $1,000.
- Not approved: "Paid tasks are invite-only while Podster tries them. A Podster operator approves who can fund tasks, and you haven't been approved."

## 6. The payee's own view

**Where.** The Account page, a "Paid work" panel under "Payouts" (the demo's `payAccount`). A payee who can also read the task sees its **Payment** row with amount and label, and no panel.

**Who.** The payee, about tasks where they're the locked payee. That's a person assignee, or the person who runs the assignee agent (decision 282). The payee never sees the payer's card or bank details, or any Stripe ID.

**Route.** None yet ([question 4](#12-questions-for-the-owner)). `getTaskPayment` answers the payee per task, but nothing lists a person's paid work across rooms, and the payee may not hold a place in the room.

```
┌ Paid work ───────────────────────────────────────────┐
│ #19 Show order totals per day              $80.00    │
│ Customer order tracker · Elena Lopez pays  Funded ·  │
│                                            in progress│
│ #21 Add a status filter                   $120.00    │
│ Customer order tracker · Elena Lopez pays  Transferred│
│ Transferred means it reached your Stripe account.    │
│ Paid out means it reached your bank. Your agents     │
│ never see amounts.                                   │
└──────────────────────────────────────────────────────┘
```

Each row shows "#{key} {task title}" with "{room} · {payer} pays" under it, and on the right the amount (mono) with a state word under it:

| Record | Payee's word |
| --- | --- |
| `budgeted`, `checkout_open` | Not funded yet |
| `funded`, not accepted | Funded · not accepted yet |
| `funded`, accepted | Funded · in progress |
| `funded`, completed | Approved · waiting for {payer} to release |
| `release_approved` | Released · waiting for Podster |
| `release_confirmed` | Confirmed · sending |
| `transferred` | Transferred |
| `transferred` with `payout_status: failed` (not built) | Payout failed: update your bank details in Stripe |
| `paid_out` (not built) | Paid out |
| `refund_pending`, `refunded` | Refund pending, Refunded |
| `disputed` | Held · payment dispute |
| `transfer_failed` | Transfer failed · Podster's operators are on it |
| `needs_review` | With Podster's operators |

**Built status, 2026-12-15 (verified against `origin/main`):** the two "(not built)" rows are out of date: [PR 1171](https://github.com/thachp/podster/pull/1171) built the payout read, and `apps/web/app/(shell)/account/paid-work-model.ts` shows both words. See the note under "Transferred is not Paid out" above.

With no rows: "None yet." Footer, always: "Transferred means it reached your Stripe account. Paid out means it reached your bank. Your agents never see amounts."

The payee gets no inbox events (P6's decision 9). When `readiness` is `restricted` and a row is `funded` or later, the orange **Payouts paused** state in section 5 is the one thing that asks the payee to act.

## 7. The operators' queue

**Where.** A page for Podster's operators only, which anyone else gets as not found. The demo puts it on a bare page titled "Payments to check" (`#ops`), reached through a demo-only menu item, and doesn't say where it lives for real ([question 1](#12-questions-for-the-owner)).

**Who.** People in `OPERATORS`. An operator never confirms a payment they pay or receive (`self_review`) and never changes their own flags.

**Routes.** `GET /v1/operator/payments` (P8, built; its items carry `review_cause`), P8's `…/settle-transfer`, `…/resume` and `…/refund`, `POST /v1/operator/payments/{payment}/confirm` (P6), P7's refund, and `POST /v1/operator/people/{person}/payouts` and `…/payer` (P4).

**Reuses.** `.head` with h1 "Payments to check" and the line "Paid tasks across Podster, oldest first. You see IDs, amounts and Stripe IDs, never names, emails or the work itself."; a `.panel` holding a `.tbl` table with these columns: Payment, Amount, State, Why it's here, Review, Waiting and the actions; a `.panel.kvlist` for "People in the pilot"; `select.in` for the reason code.

```
Payments to check                                            [TEST MODE]
┌─────────────────┬─────────┬───────────────┬──────────────────┬──────────────┬───────┬──────────────────┐
│ pay_5d0e7a91    │ $250.00 │ Released ·    │ Payer released   │ Approved by  │ 2 hr  │ [Confirm release]│
│ ws_… · tsk_…    │         │ waiting for   │ it. Confirm to   │ per_Hz4…     │       │  Refund          │
│ pi_… · ch_…     │         │ Podster       │ transfer.        │ Not the payee│       │                  │
└─────────────────┴─────────┴───────────────┴──────────────────┴──────────────┴───────┴──────────────────┘
```

Each row shows the payment ID, the room and task IDs and the Stripe IDs (`OperatorPayment.stripe`) in mono. The **Review** column says "Approved by {per_…}" and "Not the payee, and not run by them" (P6's `task_payment_review`).

| Record | Why it's here | Actions |
| --- | --- | --- |
| `release_approved` | "Payer released it. Confirm to transfer." | **Confirm release** (primary), **Refund** (P7) |
| `release_approved`, the operator is its payer or payee | Same | No buttons. "You're its {payer/payee}. Another operator confirms it." |
| `release_confirmed` | New: "Podster didn't hear back from Stripe about the transfer. Confirming again repeats the same transfer, never a second one." | **Confirm again** |
| `transfer_failed` | "Stripe refused the transfer. Retry or refund." | **Retry transfer** (calls confirm, a new attempt), **Refund** |
| `needs_review` | The code in mono, then the plain line: `unreviewed_fourteen_days` "Not reviewed within 14 days of the submission."; `funded_thirty_days` "Funded 30 days ago with no release or refund."; `canceled_after_accept` "The payer cancelled after the agent accepted."; `payee_not_ready` "The payee wasn't ready at transfer. Wait or refund."; new: `approval_revoked` "The payee's approval was cleared after funding. Wait or refund."; `payment_failed_after_funding` "Stripe reports the charge failed after funding. Check it in Stripe."; `payment_amount_mismatch` "The charge doesn't match the budget. Check it in Stripe."; `transfer_outcome_unknown` "A transfer may or may not exist. Check Stripe before anything else."; P5b: `payee_control_changed` "The agent left or changed hands after funding. Refund." | **Refund**, **Open in Stripe ↗** |
| `disputed` | "Payment dispute open. Answer it in Stripe." | **Open in Stripe ↗** |
| `needs_review` with a dispute recorded `lost`, no transfer, held for `dispute_lost`, `refunded_outside_podster`, `refund_failed` or `refund_failed_after_success` (P8c, [ruling 68](RULINGS.md#ruling-68)) | `dispute_lost`: "Podster lost a payment dispute on this charge. Check in Stripe what it took back, and whether a transfer was made." | **Refund the rest** (`POST …/refund-remainder`), never **Refund** in full; held for `dispute_lost`, also **Close as refunded**, with the line under both: "Close fits when the lost disputes cover the charge; Refund the rest when they don't." ([ruling 69](RULINGS.md#ruling-69)). Inline confirm: "Refund the payer what's left of the {amount} charge: the charge less the lost dispute and any earlier refunds. The amount comes from Stripe's charge when you send, and Podster checks it again first. Nothing is transferred." **Refund the rest** / **Cancel**. No read gives the remainder before sending, so the line names the charge, not a figure. Then "Refund of the rest asked for. Podster shows Refunded once Stripe shows the payer has all their money back." |

**Confirm step.** New ([question 7](#12-questions-for-the-owner)): **Confirm release** opens an inline confirm in the row before anything moves: "Transfer {amount} to the payee's Stripe account? Podster checks the payment and the payee's account with Stripe first." **Confirm and transfer** / **Cancel**.

What the operator sees after confirming:

| Answer | Toast or row text |
| --- | --- |
| `transferred` | "Confirmed. Podster created the transfer." |
| Moved to `needs_review` (`payee_not_ready` and similar) | "Not transferred: the payee isn't ready. It stays here for review." |
| `payment_not_funded` | "Stripe hasn't confirmed the payment yet. Nothing moved." |
| `provider_unavailable`, with the record still `release_confirmed` | "Couldn't reach Stripe. Nothing moved twice. Confirm again later." |
| `transfer_failed` | "Stripe refused the transfer. Nothing moved." |
| `payments_off` | "Paid tasks are switched off, so confirmations wait." |
| `self_review` | "You're its payer or payee. Another operator confirms it." |

**People in the pilot.** Rows by person ID, each with "Payouts: approved/not approved · Stripe {readiness}" or "Funds tasks: approved/not approved", a reason select (`pilot_invite`, `reviewed`, `requested`, `fraud_suspected`, `dispute`, `pilot_ended`, `other`), and **Approve** or **Clear**. The operator's own row says "You. Another operator changes your flags." Footer: "Every change is recorded with your ID and the reason. Clearing a flag never moves money: a funded task whose payee lost it comes here before any transfer." No route lists pilot people yet, so P9 starts with a **Person ID** field that adds a row (section 11).

**Open in Stripe ↗** links to Stripe's test-mode Dashboard, built from the Stripe ID in the row with a fixed host. It's never a URL the API or an agent supplied.

## 8. Refusals and their wording

Each command's refusal shows inline in the panel or row that sent it, keeps what the person typed, and moves nothing. `person_only` never reaches a person's screen.

| Code | Where | Wording |
| --- | --- | --- |
| `payments_off` (404) | Any | "Paid tasks are switched off on this Podster for now." |
| `payer_not_approved` (403) | Budget, fund | "Paid tasks are invite-only while Podster tries them. A Podster operator approves who can fund tasks." |
| `payee_not_ready` (409) | Fund | Section 3's not-ready sentence for a person; its agent sentence for an agent assignee |
| `self_payment` (403) | Budget, fund | "You can't pay yourself for a task. Offer it to someone else, or ask another approved payer to fund it." |
| `paid_tasks_limit` (429) | Budget, fund | Amount out of range: "Pick an amount from $10 to $500." Otherwise: "This is over one of the pilot's limits, so it can't be funded right now. Nothing was paid." |
| `payment_locked` (409) | Budget, remove, assign, decline, release-the-task | "This task's payment is locked to {payee} while checkout is open or it's funded. Cancel it first to change it." |
| `payment_not_funded` (409) | Operator confirm | "Stripe hasn't confirmed the payment yet. Nothing moved." |
| `release_not_reviewed` (409) | Release | Section 4's row |
| `self_review` (403) | Release, confirm | Section 4's row, or section 7's operator line |
| `not_allowed` (403) | Release by a non-payer | "Only {payer}, who paid for this task, can release it." |
| `version_conflict` (409) | Any | "This payment changed while you were looking. Nothing was done." **Review latest** |
| `provider_unavailable` (502) | Checkout, onboarding, confirm | "Couldn't reach Stripe just now. Nothing changed. Try again in a minute." |
| `payments_open` (409) | Delete a room, make it public | "This workroom has a paid task that isn't finished with Podster yet, so it can't be {deleted / made public}. Podster's operators can help." |

2026-12-14 (Ruling 111): the demo's wording wins for `payments_open`: its idea-reward sentence (`irwHoldText`) when the screen's own idea-rewards read shows a hold, otherwise, whatever the cause, the neutral "Payments here haven't settled yet, so this workroom can't be {deleted / made public} until they do. Podster's operators can help." Both replace the table's paid-task sentence above.

## 9. Changes the demo needs

These bring PR 915's screens in line with what P5 and P6 built and with decisions 281 and 282. A design agent makes them in `apps/demo` once the owner accepts this document.

1. **Bank debit over $1,000** (decision 281): the fund confirm, `checkout_open`, refund, refunded and dispute wording for `payment_method: us_bank_account`, as in section 3. Add a demo trouble switch to show it, since the $500 ceiling never reaches it.
2. **Debit failed after Checkout** (`failure_code: payment_failed`): the "Payment didn't go through" state, its Today card and **Fund again…**.
3. **`release_confirmed`** in `PAY_LABEL`, the payer's panel, the payee's words and the operators' queue, with **Confirm again**.
4. **The new review reasons** (`approval_revoked`, `payment_failed_after_funding`, `payment_amount_mismatch`, `transfer_outcome_unknown`) in `PAY_WHY` and `OPS_WHY`.
5. **Paid out not built:** the Transferred text in section 3, and Paid out greyed with no demo button, per [question 2](#12-questions-for-the-owner).

   **Built status, 2026-12-15 (verified against `origin/main`):** Paid out is built since [PR 1171](https://github.com/thachp/podster/pull/1171); the web keeps the step grey until a record is `paid_out`, then fills it. The original text is kept.
6. **Tasks offered to an agent:** the demo funds Coding Agent's work and pays Sam, which matches decision 282. **Built in P5b:** the demo's "what can go wrong" switch now shows an agent the room hasn't seen working (not fundable yet) and an agent that changed hands after funding (`payee_control_changed`), in place of "comes in a later update".
7. **Owner or admin who isn't the payer:** the read-only panel and its line.
8. **`release_not_reviewed`** for work approved before step 98.
9. **The operator's confirm step**, per [question 7](#12-questions-for-the-owner).
10. **The payout return and refresh** states on Account.
11. **"Held · payment dispute"** in the payee's words, so a bank debit isn't called a card dispute.

## 10. Reuse for Ideas rewards

Ideas' money rewards (phase 2, [IDEAS.md section 7](IDEAS.md#7-rewards), decision 280) reuse these pieces as they are, with the same rules (section 1) and the same people (decision 282):

- **Funding a round** (room owner only): the payment panel's pieces on the Ideas settings, with "Rewards budget in US dollars" ($25 to $500), "You pay / Base reward / Podster fee: None", the same fund confirm, Checkout redirect, `checkout_open`, failed-debit and refund states, and "Round open until {date}" for the 30-day close. "Available" is funded minus committed minus reserved, shown to the owner only.
- **A submitter's reward:** the steps strip becomes Reward shown, Accepted, Podster confirms, Transferred, Paid out. `awaiting_payee` reads "Accepted. Set up payouts within 60 days to receive it," with the orange **Set up payouts on Stripe ↗** on Account.
- **Account:** the same "Payouts" panel. "Paid work" also lists rewards, as "Idea reward · {room}" rows with the same state words.
- **Operators:** the same queue, with a Kind column (Task / Idea reward) and the same confirm.
- **Wording:** "Rewards are paused: this round's budget is used up." for paid submissions paused; "Reward ended with the round" (IDEAS.md section 7.4).

## 11. What's built and what isn't

| Screen | API it needs | State on 2026-12-04 |
| --- | --- | --- |
| Budget and funding | P5 routes | Built (PR 955, merged). Agent assignees pay the person who runs the agent since P5b; `payee_not_ready` only for an agent the room hasn't seen act |
| Release | P6 release | Built in PR 956, open |
| Operator confirm | P6 confirm | Built in PR 956, open |
| Refund, cancel, 7-, 14- and 30-day sweeps | P7 | Not built |
| Operators' queue list, kill-switch behaviour | P8 | Built (P8 PR) |
| Payout set-up and flags | P4 | Built (PR 939, merged) |
| Paid out, payout failed | A connected-account payout read | Not built, and not yet in any slice ([ruling 50](RULINGS.md#ruling-50)) |
| Payee's Paid work list | `GET /v1/me/payments`, from an ID-only index in the payee's Principal, rechecked with each room | Built in P9b ([question 4](#12-questions-for-the-owner)) |
| Today's fund, release and failed-debit cards | Notification kinds `payment_fund`, `payment_release`, `payment_failed`, carried by ID-only payment events to the payer | Built in P9b ([question 5](#12-questions-for-the-owner)) |
| Your payouts on Stripe ↗ | `POST /v1/me/payouts/dashboard`, a fresh Express Dashboard login link | Built in P9b ([question 6](#12-questions-for-the-owner)) |
| Board tag | `payment` (`paid`, `funded`) on the task list read | Built in P9b |
| The panel's switched-off and not-ready states up front | `GET …/tasks/{t}/payment/readiness` | Built in P9b, in place of learning them from a refusal |
| Operators' people list | A list of flagged people | No route; P9 starts with a Person ID field |

**Built status, 2026-12-15 (verified against `origin/main`):** the table above is kept as of 2026-12-04. Since then: Release and Operator confirm merged ([PR 956](https://github.com/thachp/podster/pull/956)); refunds, cancel and the 7-, 14- and 30-day sweeps are built in P7 ([PR 966](https://github.com/thachp/podster/pull/966)); Paid out and payout failed are built ([PR 1171](https://github.com/thachp/podster/pull/1171)) and shown by the web as the note in section 1 says. None of it has passed against a deployment (P10 isn't met).

P9 builds each screen only once its route is merged, and each screen gets unit tests for its states and refusals. Nothing ran for this document; it's design only.

## 12. Questions for the owner

**On 2026-12-04 the owner answered "Accept all"**, so each recommendation below is the owner's decision ([decision 283](PRODUCT.md#decisions-needed)).

1. **Do you accept PR 915's demo screens, with the changes in section 9, as P9's design?** Recommended: yes. They already follow your twelve answers; the changes add what was built or ruled after them. **Accepted by the owner on 2026-12-04:** Yes, with the section 9 changes.
2. **What do the screens show while Paid out isn't built?** Recommended: keep the Paid out step in the strip but greyed, and end the Transferred text with "{payee} sees the bank payout in Stripe." Don't hide the step and don't call Transferred final. Build the payout read in its own later slice. **Accepted by the owner on 2026-12-04:** Paid out stays as a greyed step; Transferred ends with "{payee} sees the bank payout in Stripe"; the payout read is its own later slice.
3. **What does a payer see on a task offered to an agent before Podster records the controlling person at the offer?** Recommended: the budget can be set, and Fund isn't offered, with "Funding a task offered to an agent comes in a later update. You can fund it now if you offer it to a person." The step that pays the agent's owner (decision 282) comes next after P7. **Accepted by the owner on 2026-12-04:** Budget allowed, Fund not offered, with the sentence recommended; paying the agent's owner comes after P7.
4. **Should the payee's "Paid work" list wait for a new read?** Recommended: yes. Add `GET /v1/me/payments`, a person-level list from an ID-only index in the payee's `Principal`, written when the payee locks at funding and re-checked against each room at read. It's a small contract and API slice before P9's Account screen. Until it lands, Account shows the payout standing only. **Accepted by the owner on 2026-12-04:** Yes: `GET /v1/me/payments` from an ID-only Principal index, before P9's Account screen; standing only until then.
5. **Should Today show the payer's fund and release cards?** Recommended: yes, as two ID-only notification kinds for the payer (fund needed, release needed), plus the failed-debit one, through Today's existing notifications read ([ruling 17](RULINGS.md#ruling-17)). This adds one contract change in P9. The alternative is the Board tag and the task panel only. **Accepted by the owner on 2026-12-04:** Yes: ID-only payer notification kinds for fund, release and a failed debit, one contract change in P9.
6. **Should a ready payee get a "Your payouts on Stripe ↗" link?** Recommended: yes, as a fresh Express Dashboard login link from a new person-only route, redirected and never logged, like onboarding. If not, Sam manages payouts by email from Stripe only. It costs one small route. **Accepted by the owner on 2026-12-04:** Yes: a fresh Express Dashboard login link from a person-only route, redirected and never logged.
7. **Where do operators find "Payments to check", and does Confirm need a second click?** Recommended: beside Reports in the existing operators' area (`/moderation`, same not-found gate for anyone else), with the demo's table, and a one-line inline confirm ("Transfer {amount} to the payee's Stripe account?") before the transfer, since that click moves money. **Accepted by the owner on 2026-12-04:** Beside Reports under `/moderation`, same not-found gate, with an inline confirm before the transfer.
