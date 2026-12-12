# Paid tasks pilot with Stripe Connect

Status: **Owner's choices accepted; engineering detail still Proposed.** A design for [issue #846](https://github.com/thachp/podster/issues/846), written on 2026-12-02 after the owner said "Yes, design first". On 2026-12-02 the owner answered "Accept all" to the twelve questions in [section 7](#7-questions-for-the-owner), and named the United States for question 5 the same day. Those answers are approved; each is recorded under its question. Everything else (names, tables, routes, error codes, the pilot's limits, the 30-day and 14-day rules' mechanics, the build plan in [section 9](#9-build-plan)) stays **Proposed** engineering detail, settled in each slice's review. Nothing is built or set up yet. No Stripe account, key, webhook or connected account exists for Podster, and no Stripe call was made for this design. The owner sets Stripe up with [`scripts/wizards/stripe-test-keys.sh`](../../scripts/wizards/stripe-test-keys.sh).

Companions: [Product](PRODUCT.md), [Architecture](ARCHITECTURE.md), [Access control](ACCESS-CONTROL.md), [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md).

**It narrows the free-pilot ruling; it doesn't lift it.** On 2026-11-05 the owner ruled that early pilots stay free, with no price quoted. This design keeps Podster's own service free (no Podster fee, [question 6](#7-questions-for-the-owner)) and lets one person pay another for a task through Podster, invite-only and in Stripe's sandbox only. The owner accepted that reading of [question 1](#7-questions-for-the-owner) on 2026-12-02. Real money needs its own ruling.

## Contents

1. [Scope of the pilot](#1-scope-of-the-pilot)
2. [Money flow with Stripe Connect](#2-money-flow-with-stripe-connect)
3. [How it fits Podster's rules](#3-how-it-fits-podsters-rules)
4. [Data, routes, contracts and migrations](#4-data-routes-contracts-and-migrations)
5. [Staging plan](#5-staging-plan)
6. [Risks](#6-risks)
7. [Questions for the owner](#7-questions-for-the-owner)
8. [What this design checked, and what it didn't](#8-what-this-design-checked-and-what-it-didnt)
9. [Build plan](#9-build-plan)

## 1. Scope of the pilot

### What a paid task is

A **paid task** is an ordinary task with one fixed price attached: an amount and a currency, a **payer** and a **payee**. Everything about the task lifecycle stays as [PRODUCT.md](PRODUCT.md#task-lifecycle) defines it. Payment is a separate record beside the task, as [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md#task-details-and-action-reconciliation) requires: "Execution/financial indicators remain separate from canonical task states."

- **Fixed price only.** No hourly rate, metering, resource cap or accrued cost. That keeps the pilot clear of the metering and enforcement gates in [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md#gated-engineering-decisions-before-shipping), which stay unresolved.
- **One payer, one payee, one charge, one transfer.** No splitting, tips, partial payments, milestones or reusable balance.
- **The payer is a person.** In the pilot: the room's owner, a human admin, or the task's requester when that requester is a person. Whoever funds becomes the payer of record. An agent never pays, a coordinator included.
- **The payee is a person.** It's the assignee if the assignee is a person, or the person who controls the assignee agent ([decision 195](PRODUCT.md#decisions-needed)'s "controlling person", as the room records it at the offer). An agent never receives money. The payee is locked when the task is funded and never changes afterwards.
- **Only people are paid** (owner ruling, 2026-12-04, [decision 282](PRODUCT.md#decisions-needed)): "only people are paid, people are owner of agents". When an agent does a paid task, the payee is the person who controls (owns) that agent. Rust resolves that person from current state, never from a field a client sends. Agents never hold payout accounts.
- **No self-payment.** Payer and payee are always different Podster accounts (`self_payment`, 403). The same account may be a payer on one task and a payee on another, as the issue asks.

### Who takes part

- **Invite-only.** A person takes part only after a Podster operator approves them. Operators are the person IDs in the API's `OPERATORS` secret ([decision 158](PRODUCT.md#decisions-needed)).
  - **Payees:** an audited, default-off per-person flag, `payouts_approved`, set and cleared by an operator. Only then may the person open **Set up payouts**. The operator reviews legitimacy and readiness and collects no identity documents: Stripe does that.
  - **Payers:** recommended the same, a separate flag, `paid_tasks_payer`, also operator-set ([question 11](#7-questions-for-the-owner)). Stolen-card fraud is the largest risk to a platform that bears disputes ([section 2.4](#24-refunds-disputes-chargebacks-and-payouts)).
- **To take paid work** a payee needs both the operator's approval and Stripe readiness ([section 2.1](#21-account-type)). Without them a person still browses, funds their own tasks if approved as a payer, and contributes to unpaid work.
- **Private rooms only.** Public rooms add claims by strangers and abuse paths the pilot doesn't need.

### The flow

1. A payer posts a budget on a task: amount and currency, within the pilot's limits ([section 2.5](#25-platform-fee-and-pilot-limits)).
2. The task is offered to its assignee as today. That's the "match".
3. The payer funds it through Stripe Checkout, after seeing the total and the payee's net amount. The amount, currency and payee lock.
4. Podster marks the task **funded** only after it has read a succeeded payment from Stripe itself. Until then `accept_task` on that task is refused (`payment_not_funded`, 409): no paid work starts unfunded.
5. The assignee accepts, works and submits as today. **Request changes** moves no money.
6. A reviewer who is independent of the payee verifies the exact submission ([section 3.5](#35-review-rules-before-release)).
7. The payer chooses **Accept work and release payment**. In the pilot a Podster operator then confirms the release, and only then does Podster create the transfer.
8. Podster shows **Transferred** once the transfer exists, and **Paid out** only once Stripe reports the payee's bank payout as paid. The two are never shown as one.

Publishing an app, merging a repository and releasing payment stay three separate decisions.

### Out of scope

- Live mode, real money, any country but the United States, any currency but USD ([question 5](#7-questions-for-the-owner)). No cross-border payouts: every payee's connected account is a US account.
- Hourly or metered work, caps on running agents, per-run costs ([Contributors and limits](CONTRIBUTORS-AND-LIMITS.md) stays as it is).
- Public rooms, Explore listings of paid work, matchmaking, ratings and reputation ([PRODUCT.md, out of scope](PRODUCT.md#out-of-scope)).
- Payouts to agents, agent wallets, any agent capability that reads or moves money.
- Balances held for people, credits across tasks, subscriptions, invoices, tax collection.
- Payment methods other than cards, and, from 2026-12-04, ACH Direct Debit for a funding charge over $1,000 ([section 2.3](#23-funding-timing)). Vouchers and every other method stay off.
- A Podster fee, unless the owner rules otherwise.
- Any word "escrow". Stripe says plainly: "Stripe doesn't provide escrow services or support escrow accounts" ([manual payouts](https://docs.stripe.com/connect/manual-payouts)). The web says "funded" and "released".
- Reusing OM.Farm's code, connected accounts or keys. The issue mentions OM.Farm's onboarding pattern; [CLAUDE.md](../../CLAUDE.md) says all code is written fresh, so at most the shape of the flow carries over. This design didn't read OM.Farm.

## 2. Money flow with Stripe Connect

Facts below were read from Stripe's documentation on 2026-12-02. Each cites its page. Stripe changes these pages; recheck them when building.

### 2.1 Account type

Stripe now calls Standard, Express and Custom "legacy account types" and recommends configuring connected accounts by **controller properties** or the **Accounts v2 API** instead ([connected account types](https://docs.stripe.com/connect/accounts), [controller properties](https://docs.stripe.com/connect/migrate-to-controller-properties), [Accounts v2](https://docs.stripe.com/connect/accounts-v2)). The comparison still holds as a way to choose:

| | Standard | Express | Custom |
| --- | --- | --- | --- |
| Supported charge types | Direct only | Destination, separate charges and transfers, direct | Same as Express |
| Onboarding and identity | Stripe | Stripe | Platform or Stripe |
| Fraud and dispute liability | Connected account for direct charges | Platform | Platform |
| Dashboard for the account holder | Full | Express Dashboard | None |

Source: [connected account types](https://docs.stripe.com/connect/accounts).

**Recommended: an Express-equivalent account,** created with controller properties `stripe_dashboard.type=express`, `fees.payer=application`, `losses.payments=application` and `requirement_collection=stripe`, which is the mapping Stripe gives for Express ([controller properties](https://docs.stripe.com/connect/migrate-to-controller-properties)), requesting only the `transfers` capability.

- **Not Standard:** it supports direct charges only, so the platform can't hold the funds until acceptance.
- **Not Custom:** Podster would collect identity data itself. The issue forbids keeping a second copy of identity documents, and Custom brings "additional regulatory and security requirements" ([connected account types](https://docs.stripe.com/connect/accounts)).
- **Express-equivalent:** Stripe-hosted onboarding collects identity, tax and bank details; the payee sees payouts in the Express Dashboard; Podster never sees a document or a bank number.
- **Cost of the choice:** with `losses.payments=application` "Your platform is responsible for negative balances" ([controller properties](https://docs.stripe.com/connect/migrate-to-controller-properties)). Podster carries that risk.
- **v1 or v2:** Accounts v2 configures the same thing as a `recipient` configuration with the `stripe_balance.stripe_transfers` capability ([Accounts v2](https://docs.stripe.com/connect/accounts-v2)). The `recipient` *service agreement*, which v2 can't sign, is a separate thing ([service agreement types](https://docs.stripe.com/connect/service-agreement-types)). Which API version and agreement the build uses is an engineering choice for the spike in [section 5](#5-staging-plan), not an owner question; the recommendation is v1 with controller properties and the full service agreement unless the spike shows a reason otherwise. Transfers to a `recipient` agreement account "take an additional 24 hours to become available" ([service agreement types](https://docs.stripe.com/connect/service-agreement-types)).

**Readiness** is derived server-side from Stripe's current account: the `transfers` capability is `active`, `requirements.currently_due` and `requirements.past_due` are empty, and `requirements.disabled_reason` is unset. Returning from onboarding proves nothing: Stripe's return URL "doesn't mean that all information has been collected" ([hosted onboarding](https://docs.stripe.com/connect/hosted-onboarding.md?accounts-namespace=v1)). Podster re-reads the account on return, on each `account.updated` nudge, and again before every transfer.

Onboarding uses Account Links. Each link is single-use and short-lived, and Stripe says not to "email, text, or otherwise send account link URLs outside of your platform application" ([hosted onboarding](https://docs.stripe.com/connect/hosted-onboarding.md?accounts-namespace=v1)). Podster hands it only to the signed-in person, as a redirect, and never logs it.

### 2.2 Merchant of record and charge type

Stripe has three charge types ([charges](https://docs.stripe.com/connect/charges)):

- **Direct charges:** the charge is on the connected account, and "Refunds and chargebacks reduce the connected account's balance". The payee would be the seller to the payer, and the money would reach the payee before acceptance. Rejected.
- **Destination charges:** the charge is on the platform and "A portion of the funds immediately transfers to the connected account's balance". Holding it until acceptance would mean holding it in the payee's balance, where recovering it needs a transfer reversal that depends on the payee's balance. Rejected for the pilot.
- **Separate charges and transfers:** the charge is on the platform, and a transfer the platform creates later moves the payee's share. Stripe lists "You can create a charge before being able to transfer the funds" as a use case ([charges](https://docs.stripe.com/connect/charges)). **Recommended.**

With separate charges and transfers and no `on_behalf_of`, "the platform is the business of record for the payment" ([separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers.md?platform=web&integration=checkout&ui=stripe-hosted)). So:

- **Podster is the merchant of record** (Stripe's "settlement merchant"). Podster's name is on the payer's card statement.
- Podster's balance is "debited for the cost of the Stripe fees, refunds, and chargebacks".
- Stripe recommends this charge type "only when you're responsible for negative balances of your connected accounts", which the Express-equivalent configuration is.
- `on_behalf_of` isn't used: it needs the `card_payments` capability on the payee's account, which a payee doesn't need, and cross-border payouts support this flow only "without `on_behalf_of`" ([cross-border payouts](https://docs.stripe.com/connect/connect-cross-border-payouts)).

Being merchant of record has legal and tax weight ([section 6](#6-risks), [question 3](#7-questions-for-the-owner)).

### 2.3 Funding timing

Three options:

| Option | How | Verdict |
| --- | --- | --- |
| A. Charge at funding, transfer on acceptance | Checkout captures the payment once the task is matched. Funds sit in Podster's platform balance. Transfer after acceptance | **Recommended** |
| B. Authorize on accept, capture on acceptance | Checkout with `capture_method=manual` holds the card; Podster captures after review | Rejected: an online card authorization is valid for about 7 days (Visa 5 days for merchant-initiated) and expires to `canceled` if not captured ([place a hold](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method)). Tasks often run longer |
| C. Charge on acceptance | The payer pays after accepting the work | Rejected: the payee works with no assurance of payment, and the payer's card can fail after the work is done |

Under option A:

- **Cards, and ACH Direct Debit over $1,000. Owner decision 2026-12-04.** A funding charge of $1,000 or less is paid by card. A funding charge over $1,000 must be paid by ACH Direct Debit (Stripe's `us_bank_account` payment method through Checkout), not card. Checkout offers one method for a task, chosen from the locked amount. At the pilot's limits (budgets 10 to 500, [section 2.5](#25-platform-fee-and-pilot-limits)) no task reaches $1,000, so the rule applies only if the owner raises the limit; it is specified now so the funding code doesn't assume cards. The same rule governs a funded Ideas round ([IDEAS.md section 7.3](IDEAS.md#73-funding-a-funded-round)). ACH is not instant, and the next bullet's warning applies to it in full:
  - A debit goes `processing`, then `succeeded`, and it can still fail after Checkout has completed. The task isn't funded while the PaymentIntent is `processing`.
  - **Funded only on `succeeded`.** Podster marks funded only on its own read of a succeeded PaymentIntent. `checkout.session.completed` for an ACH payment doesn't mean paid. `accept_task` keeps refusing `payment_not_funded` while the debit is processing.
  - **No transfer before success.** No release is confirmed and no transfer is created while the charge is anything but `succeeded`; `source_transaction` needs the charge, and its funds are available only after it settles.
  - **A failure after processing is handled.** A debit that fails moves the record to `checkout_open` again with a fixed failure code, notifies the payer (IDs only) and moves nothing; the payer may open a new Checkout. A debit that fails after the task was marked funded, if Stripe reports it, takes the record to `needs_review` and holds any release.
- **Card payments for $1,000 or less.** With separate charges and transfers, "Unlike destination charges, Stripe doesn't automatically reverse a transfer if the associated async payment fails" ([separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers.md?platform=web&integration=checkout&ui=stripe-hosted)). Vouchers and other asynchronous methods stay off. For cards, funding is known at once; for ACH it isn't, which is why funded means `succeeded` and nothing earlier.
- **Funded means Stripe says succeeded.** Stripe sends `checkout.session.completed` when the customer has "successfully authorized the payment", and the PaymentIntent then moves to `succeeded` or a failure ([same page](https://docs.stripe.com/connect/separate-charges-and-transfers.md?platform=web&integration=checkout&ui=stripe-hosted)). Podster marks funded only when its own read of the PaymentIntent says `succeeded`. The browser's return from Checkout proves nothing.
- **The transfer names its charge.** Podster sets `source_transaction` to the task's charge. Then the transfer can't exceed the charge, its currency must match, and the funds reach the payee only when the charge's funds are available ([same page](https://docs.stripe.com/connect/separate-charges-and-transfers.md?platform=web&integration=checkout&ui=stripe-hosted)). The `transfer_group` is the task payment's ID.
- **Holding limits.** Stripe doesn't offer escrow. The pages read for this design give no fixed limit on how long a platform may keep a charge's funds before transferring them. The limits they do give are for connected accounts' balances under manual payouts: 90 days in most countries, 2 years in the United States and 10 days in Thailand ([manual payouts](https://docs.stripe.com/connect/manual-payouts)). Podster doesn't use manual payouts; the payee's account pays out on Stripe's default schedule after the transfer. **Proposed:** a funded task must be released, refunded or put in operator review within 30 days of funding, so no funds sit long in Podster's balance, and refunds stay simple. The figure is the architect's, reviewable.

### 2.4 Refunds, disputes, chargebacks and payouts

**Refunds.** Refunding a platform charge "has no impact on any associated transfers"; the platform must reverse transfers itself ([separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers.md?platform=web&integration=checkout&ui=stripe-hosted)). A transfer reversal works only "if the connected account's available balance is greater than the reversal amount" (same page), which after a bank payout it usually isn't. So:

- **Before release:** a refund is a full refund of the charge, no transfer exists, and the money returns to the payer. Who may ask is in [question 8](#7-questions-for-the-owner).
- **After release:** no automatic refund or reversal. Only an operator acts, through Stripe's Dashboard, and Podster records what it then reads.
- A refund that finds Podster's balance short is `pending`, and fails after 45 days with `insufficient_funds` ([charges](https://docs.stripe.com/connect/charges)). Podster shows it as pending and puts the task in operator review.

**Disputes and chargebacks.** For separate charges and transfers, "Stripe debits dispute amounts and fees from your platform account", and the platform responds to the dispute ([Connect disputes](https://docs.stripe.com/connect/disputes)). Stripe's advice: reverse the transfer at once if the platform accepts the dispute; if it challenges, wait for the outcome and reverse only if it loses (same page). Proposed for the pilot ([question 7](#7-questions-for-the-owner)):

- A dispute on a task not yet released holds it: no release while the dispute is open, and an operator decides.
- A dispute after release doesn't claw back from the payee automatically. Podster absorbs the loss within the pilot's limits, and an operator may suspend the payer's `paid_tasks_payer` flag. A reversal from the payee only for fraud by the payee, by an operator.
- Operators answer disputes in Stripe's Dashboard. Podster has no dispute UI in the pilot.

**Payouts.** The transfer moves money to the payee's Stripe balance, and a payout then moves it to their bank. Payout states are `pending`, `in_transit`, `paid`, `failed` and `canceled`, and "When a payout fails, the external account involved is disabled" ([connected account payouts](https://docs.stripe.com/connect/manage-connected-account-payouts)). Payout events (`payout.paid`, `payout.failed`) belong to the connected account, so they reach Podster only through an event destination for connected accounts ([webhooks](https://docs.stripe.com/webhooks)). Podster shows **Transferred** for the transfer and **Paid out** only for a `paid` payout it has read, and a failed payout as "Payout failed: update your bank details in Stripe", with the Express Dashboard to fix it.

### 2.5 Platform fee and pilot limits

Stripe's costs, from its US pricing page ([Connect pricing](https://stripe.com/connect/pricing)), as read on 2026-12-02:

- Card processing at the standard rate of 2.9% + 30¢ per successful card charge, charged to Podster as merchant of record.
- With the platform handling pricing, which the Express-equivalent `fees.payer=application` is: $2 per active account per month ("An account is active in any month payouts are sent to its bank account or debit card") and 0.25% + 25¢ per payout.
- 1099 reporting, if used: $2.99 per form e-filed with the IRS.

The platform fee is a transfer smaller than the charge: "the platform can collect fees on a charge by reducing the amount it transfers" ([separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers.md?platform=web&integration=checkout&ui=stripe-hosted)).

**Recommended for the pilot** ([question 6](#7-questions-for-the-owner)): no Podster fee. The payer pays exactly the budget, the payee receives exactly the budget, and Podster absorbs Stripe's costs within a capped pilot. Checkout and the funding dialog both show "You pay" and "They receive", from the same locked figures. This keeps Podster's own service free.

**Pilot limits, the architect's figures, reviewable:** a budget of at least 10 and at most 500 USD; at most 5,000 USD funded and not yet released or refunded across the whole pilot; at most 3 fundings a day per payer; at most 3 open funded tasks per payee. Over any limit a funding is refused (`paid_tasks_limit`, 429).

## 3. How it fits Podster's rules

### 3.1 Rust decides; payment state lives in the room

- **The task's payment record lives in the `Workspace` DO,** beside the task, and only current state there decides anything about it. A person's payout account and operator flags live in that person's `Principal` DO.
- **Commands are CQRS commands.** `set_task_budget`, `start_task_funding`, `approve_task_release`, `confirm_task_release` and `refund_task_payment` each run `crates/policy`, then `crates/core`, then commit state, event, outbox and idempotency record in one transaction ([architecture](ARCHITECTURE.md#code-design-cqrs)). They carry an `idempotency_key` and the payment record's `version`.
- **`crates/core` decides the payment state machine,** pure and with no I/O: `budgeted → checkout_open → funded → release_approved → release_confirmed → transferred → paid_out`, with side states `refund_pending`, `refunded`, `disputed`, `transfer_failed` and `needs_review`. Each transition is a pure function of the current state and an observation Podster read from Stripe, so a late or repeated observation can't move it backwards.
- **`crates/policy` decides who:** people only, payer and payee as recorded, the operator from `OPERATORS`, the room's owner and admins as today. The gateway's assertion supplies the caller; nothing a client sends names a payer, payee or amount after funding.
- **Calls to Stripe go from `apps/api`,** as calls to GitHub do today (`apps/api/src/github.rs`): a fixed host, `api.stripe.com`, a pinned `Stripe-Version`, a Stripe idempotency key derived from the payment record's ID and step, never an email or name ([idempotent requests](https://docs.stripe.com/api/idempotent_requests)). Stripe keeps a v1 key for at least 24 hours and "errors if [parameters are] not the same", which catches a changed retry. A Stripe call happens outside the DO's transaction: the DO first commits the intent (for example `checkout_open` with its key), then calls Stripe, then commits the result, so a crash between leaves a record the reconciliation pass finishes.
- **Read models never authorize.** No D1 projection says who is paid or whether a task is funded for any decision.

### 3.2 Webhooks are nudges

The M5 rule carries over unchanged: "A webhook is a nudge, and a nudge isn't a command" ([architecture](ARCHITECTURE.md#managed-repositories-and-merge-m5)).

- **The gateway** takes Stripe's deliveries on one public route, `POST /webhooks/stripe` on the gateway's host, as it takes GitHub's (`apps/gateway/src/github-webhook.ts`). It verifies the `Stripe-Signature` header: an HMAC-SHA256 over the timestamp, a `.` and the unmodified raw body, compared in constant time against every `v1` entry, ignoring every other scheme, rejecting a timestamp outside a 5-minute tolerance ([webhooks](https://docs.stripe.com/webhooks)). With no usable secret the route refuses everything.
- **What goes on** to the API over the service binding: the event's ID, its type, the related object's ID, and the connected account's ID when there is one. Nothing else: no amounts, names, emails, card or bank details. The payload is read once and dropped.
- **The API routes it** by its own index from object ID to room and task, written when Podster created the object, never by metadata in the payload. The room marks the payment record as due a read.
- **Podster re-reads from Stripe** with its own key, and only what it read moves the state machine. Stripe "doesn't guarantee the delivery of events in the order that they're generated" and may deliver one "more than once" ([webhooks](https://docs.stripe.com/webhooks)); a re-read makes both harmless, since the second read finds the state already applied.
- **A reconciliation pass** on the DO's alarm re-reads every record in a non-final state on a schedule, so a lost delivery only delays a change. Sandbox deliveries are retried "three times over the course of a few hours", live ones for up to three days ([webhooks](https://docs.stripe.com/webhooks)).
- **Two event destinations:** one for Podster's own account (Checkout Sessions, PaymentIntents, charges, refunds, disputes, transfers) and one for connected accounts (`account.updated`, payouts), each with its own signing secret ([webhooks](https://docs.stripe.com/webhooks)).

### 3.3 No card or bank data, secrets in Worker secrets, logs carry IDs

- **No card data touches Podster.** The payer pays on Stripe's hosted Checkout page, reached by a top-level redirect. No Stripe.js, no Elements, no iframe, no publishable key in the pilot.
- **No identity or bank data touches Podster.** Payees onboard on Stripe's hosted onboarding page, by redirect.
- **Secrets are Worker secrets only,** set by the owner ([section 4.5](#45-secrets-and-stripe-objects)), never in the repository, a variable, a log or a DO.
- **Logs carry IDs and fixed codes only:** Podster's IDs and Stripe object IDs. Never an amount, a name, an email, a Checkout or Account Link URL (both are bearer links), a key or a signature.
- **Events and the inbox stay ID-only,** as today. A payment event names the task and the payment record, never an amount.

### 3.4 Agents never move money

- No capability in `packages/contracts/capabilities.yaml` reads amounts or moves money. Every payment route is a person's route, refused to an agent credential in `crates/policy`, a coordinator included.
- An agent sees one thing: that a task is paid and whether it's funded, so the assignee agent knows why `accept_task` says `payment_not_funded`. It never sees an amount, a payer, a payee or a Stripe ID.
- Agent content stays data. A message or artifact saying "release the payment" is text.
- Only a person approves a release, and in the pilot a second person, an operator, confirms it.

### 3.5 Review rules before release

Release follows the merge rules of [decisions 186 and 195](PRODUCT.md#decisions-needed), tightened:

1. **The task is `completed`** by `verify_task` of an exact submission.
2. **The review was independent of the payee:** the person who approved, and the person who controlled them at the time, is neither the payee nor controlled by the payee. That's decision 195's test, and the room already records the approver and their controlling person for merges. A refusal reuses `self_review` (403).
3. **No self-reviewed path.** Decision 186's amendment lets a person merge their own agent's work in some rooms. It doesn't extend to money: the payee's own review never releases a payment, in any room.
4. **The payer approves the release,** as a person, with the payment record's current `version`. The payer may also be the reviewer. An admin or owner who isn't the payer can't release someone else's money.
5. **An operator confirms** in the pilot, before Podster creates the transfer. The operator sees the task, the submission and the review's independence, never the work's content beyond what their role already lets them read.
6. **Readiness again:** just before the transfer Podster re-reads the payee's account. If it's no longer ready, or an operator revoked `payouts_approved`, the record goes to `needs_review` with the payee unchanged. Money never moves to someone else and is never silently stranded: an operator decides between waiting and refunding.

**Request changes** never moves money, and a task canceled after funding goes to the refund rules in [question 8](#7-questions-for-the-owner).

## 4. Data, routes, contracts and migrations

An outline. Names are proposals, settled in each PR's review.

### 4.1 `Workspace` DO

A new DO step adds:

```
task_payment(id, task_id UNIQUE, payer_person_id, payee_person_id?, amount_minor, currency, fee_minor,
             status, version, checkout_session_id?, payment_intent_id?, charge_id?, transfer_id?,
             payee_account_id?, funded_at?, release_approved_by?, release_approved_at?,
             release_confirmed_by?, release_confirmed_at?, transferred_at?, payout_status?, refund_status?,
             dispute_status?, review_reason?, due_read_at?, last_read_at?, created_at, updated_at)
```

`payee_person_id`, `payee_account_id`, `amount_minor` and `currency` are fixed once `funded`. Successful changes also write the existing `event` and `audit_event` rows, ID-only.

### 4.2 `Principal` DO (a person)

```
payout_account(stripe_account_id?, payouts_approved, approved_by?, approved_at?, revoked_by?, revoked_at?,
               readiness: none|pending|ready|restricted, transfers_active, due_count, last_read_at?)
payer_flag(paid_tasks_payer, set_by?, set_at?, cleared_by?, cleared_at?)
```

Each operator change writes an audited event naming the operator and the person by ID. The Stripe account ID never leaves the API in a response to anyone but the person and operators.

### 4.3 D1 migration

One forward-only migration adds `stripe_object_index(object_id PRIMARY KEY, kind, workspace_id?, task_id?, person_id?, created_at)`, written by the API when it creates a Checkout Session, a transfer or a connected account, and read only to route a nudge. It authorizes nothing. Per CLAUDE.md, a PR adding a migration merges alone.

### 4.4 Routes and contracts

All gateway-to-API, person-only, through the existing assertion. Paths follow today's `/v1/...` shape.

| Route | Who | What |
| --- | --- | --- |
| `GET /v1/me/payouts` | The person | Approval and readiness, as states, never Stripe's raw requirements |
| `POST /v1/me/payouts/onboarding` | An approved person | Creates the connected account if none, returns a fresh Account Link to redirect to |
| `POST /v1/operator/people/{person}/payouts` | Operator | Set or clear `payouts_approved`, with a reason |
| `POST /v1/operator/people/{person}/payer` | Operator | Set or clear `paid_tasks_payer`, with a reason |
| `PUT /v1/workspaces/{ws}/tasks/{task}/payment` | Owner, human admin, or person requester, as a payer | Set or change the budget before funding |
| `POST /v1/workspaces/{ws}/tasks/{task}/payment/checkout` | The payer | Checks the assignee's payee is ready, locks, returns a Checkout Session URL |
| `POST /v1/workspaces/{ws}/tasks/{task}/payment/release` | The payer | Approve the release of a completed, independently reviewed task |
| `POST /v1/operator/payments/{payment}/confirm` | Operator | Confirm a release; Podster then creates the transfer |
| `POST /v1/workspaces/{ws}/tasks/{task}/payment/refund` | Payer before acceptance, operator any time before release | Full refund |
| `GET /v1/workspaces/{ws}/tasks/{task}/payment` | Payer, payee, owner, human admins, operators | The record, with amounts; others get the paid/funded flag or 404 |
| `GET /v1/operator/payments` | Operator | Records in `needs_review`, `disputed`, `transfer_failed`, awaiting confirmation |
| `POST /v1/stripe/nudges` | Gateway only | A verified delivery's IDs |

`packages/contracts/openapi.yaml` gains these in the same PRs that build them. `capabilities.yaml` gains nothing. `get_task` gains a two-field `payment` summary (`paid`, `funded`) for any reader who can see the task.

New error codes: `payments_off` (404, while the kill switch is off), `payment_not_funded` (409), `payment_locked` (409), `payee_not_ready` (409), `payer_not_approved` (403), `self_payment` (403), `person_only` (403), `release_not_reviewed` (409), `paid_tasks_limit` (429), plus `self_review` and `version_conflict` as today.

### 4.5 Secrets and Stripe objects

**New Worker secrets, all set by the owner, none set by an agent:**

| Secret | Worker | What |
| --- | --- | --- |
| `STRIPE_API_KEY` | `apps/api` | A restricted key (`rk_test_...` in staging) with only the permissions below. Stripe recommends restricted keys for "most use cases" ([API keys](https://docs.stripe.com/keys)) |
| `STRIPE_WEBHOOK_SECRET` | `apps/gateway` | The `whsec_...` signing secret of the platform event destination |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | `apps/gateway` | The signing secret of the connected-accounts event destination |

**One new variable:** `PAID_TASKS`, `"true"` in staging only once the owner says so; anything else is off. That is the kill switch ([section 6](#6-risks)).

**A live-key guard:** the API refuses every payment route (`payments_off`) if `STRIPE_API_KEY` doesn't start with `rk_test_`. Taking it out is a code change that needs the owner's live ruling.

**The restricted key's permissions,** to confirm in the spike (on 2026-12-03 the spike found the staging key broader than this, allowing `POST /v1/customers`; the owner recreates it with exactly this list before P5, [section 9](#spike-before-p3)): Checkout Sessions write; PaymentIntents, Charges, Balance, Disputes and Events read; Refunds write; Transfers write; Accounts and Account Links write; payouts read on connected accounts. Stripe may limit a key unused for transfers or payouts for 180 days ([API keys](https://docs.stripe.com/keys)).

**Stripe objects Podster creates:** connected accounts (one per approved payee), Account Links, Checkout Sessions in `payment` mode with `payment_intent_data[transfer_group]`, transfers with `source_transaction`, refunds. **Objects it only reads:** PaymentIntents, Charges, Disputes, Payouts, Events. **Set up once by the owner in Stripe's Dashboard:** the platform account and its Connect settings, the onboarding branding Stripe-hosted onboarding requires ([hosted onboarding](https://docs.stripe.com/connect/hosted-onboarding.md?accounts-namespace=v1)), the countries offered, the two event destinations pointing at staging's gateway, and the restricted key.

## 5. Staging plan

- **Stripe sandbox and test keys only.** In a sandbox "card networks and payment providers don't process payments" and test keys start `rk_test_` or `sk_test_` ([API keys](https://docs.stripe.com/keys)). No live key is created, held or set before an owner ruling on live money.
- **The owner creates** the Stripe account and sandbox, the restricted test key and both event destinations, and sets the three secrets with `wrangler secret put`, through a wizard as for earlier secrets. Agents never see the values.
- **Build order:** [section 9](#9-build-plan) replaces the six-step outline first proposed here.
- **A spike first,** in the sandbox, before slice 2: confirm the controller properties, the service agreement, the readiness fields and the restricted key's permissions with Stripe's test data, and that a Rust Worker can call Stripe and verify signatures. Nothing from the spike ships.
- **Acceptance tests, all not run:**

| ID | Scenario | Required result |
| --- | --- | --- |
| PT-01 | One full cycle with test cards and a test payee | Funded only after Podster's read; transfer after release and confirm; Transferred then Paid out shown separately |
| PT-02 | Payee not approved, or approved but not ready | No onboarding without approval; no funding with an unready payee; `payee_not_ready` |
| PT-03 | Readiness lost or approval revoked after funding | `needs_review`, payee unchanged, no transfer |
| PT-04 | Duplicate, out-of-order and missing webhook deliveries | Same final state; reconciliation catches the missing one |
| PT-05 | Bad signature, stale timestamp, no secret, oversized body | Refused at the gateway; nothing reaches the API |
| PT-06 | Agent credential on every payment route; coordinator included | `person_only`; nothing changes |
| PT-07 | Payer is payee; payee reviewed their own work; release before completion | `self_payment`, `self_review`, `release_not_reviewed` |
| PT-08 | Refund before release; cancel after funding | Full refund, read back from Stripe |
| PT-09 | Transfer fails (test account restricted) | `transfer_failed`, operator queue, retry only by operator |
| PT-10 | A test dispute before and after release | Release held before; recorded after; no automatic reversal |
| PT-11 | Kill switch off mid-flight; live key set | New funding and release refused; reads, nudges and refunds still work; live key refuses all |
| PT-12 | Logs, events and inbox during PT-01 to PT-10 | IDs and codes only: no amounts, URLs, names or emails |
| PT-13 | Retried commands with the same idempotency key | One Checkout Session, one transfer, one refund |

## 6. Risks

- **Legal terms.** Podster is merchant of record and takes money for work others do. It needs terms for payers and payees (what funding means, refunds, disputes, cancellation, no-response, that payees are not Podster's staff), a privacy update naming Stripe, and a review of whether the flow fits money-transmission and marketplace rules where Podster operates. None of this is written. A sandbox pilot needs none of it; real money needs all of it ([question 9](#7-questions-for-the-owner)).
- **Tax.** As merchant of record Podster may owe sales tax or VAT on what it sells, and may have to report payees' earnings (in the United States, 1099 forms, which Stripe can file at a fee, [Connect pricing](https://stripe.com/connect/pricing)). Unreviewed.
- **KYC.** Stripe verifies payees. Podster's operator approval is a separate, lighter check and must not become a second identity store.
- **Countries and currency.** Separate charges and transfers are supported in a listed set of countries ([separate charges and transfers](https://docs.stripe.com/connect/separate-charges-and-transfers.md?platform=web&integration=checkout&ui=stripe-hosted)), and cross-border payouts only between the US, UK, EEA, Canada and Switzerland, never to recipient-agreement accounts ([cross-border payouts](https://docs.stripe.com/connect/connect-cross-border-payouts)). One country and one currency avoids all of it: the owner chose the United States and USD ([question 5](#7-questions-for-the-owner)). The US is in Stripe's list for separate charges and transfers, and Express accounts are available to US platforms ([Express accounts](https://docs.stripe.com/connect/express-accounts)).
- **Fees.** Absorbing Stripe's costs is roughly 3% plus fixed amounts per task, plus $2 per active payee a month. Small inside the pilot's limits; it grows with volume.
- **Fraud.** Stolen cards fund tasks and the payer later disputes; payer and payee collude to cash out a card. The platform bears disputes and negative balances. Mitigations: operator approval of both sides, private rooms, self-payment refused, low limits, operator confirmation of each release.
- **Operator load and approval.** Every payee, payer and release needs an operator. Fine for a handful of people; it doesn't scale, and isn't meant to.
- **Stranded money.** A payee who vanishes, a payer who never reviews. The 30-day rule and the operator queue make every funded task end in a release or a refund.
- **Kill switch.** `PAID_TASKS` off refuses new budgets, funding, releases and confirmations at once, keeps reads, nudges, reconciliation and refunds working, and leaves funded tasks for operators to finish. The owner flips it; so may an operator in an incident, by asking the owner.
- **Stripe's documentation moves.** Account types are already legacy. Recheck every cited page when building.

## 7. Questions for the owner

Each has the architect's recommendation. **On 2026-12-02 the owner answered "Accept all"**, so each recommendation below is the owner's decision, recorded as accepted on 2026-12-02. For question 5 the owner named the country the same day: the United States.

1. **Does this lift the free-pilot ruling of 2026-11-05?** Recommended: narrow it, not lift it. Podster's own service stays free and quotes no price. People may pay each other for tasks through Podster, invite-only, in Stripe's sandbox only. Real money needs its own ruling (question 10's account and question 9's legal review first). **Accepted by the owner on 2026-12-02:** Narrowed, not lifted, as recommended.
2. **Which connected account type?** Recommended: Express-equivalent, by controller properties (Stripe-hosted onboarding, Express Dashboard, Podster pays Stripe's fees and is liable for losses), with the `transfers` capability only. Not Standard (no way to hold funds until acceptance), not Custom (Podster would hold identity data). **Accepted by the owner on 2026-12-02:** Express-equivalent by controller properties, `transfers` only.
3. **Separate charges and transfers, with Podster as merchant of record?** Recommended: yes. Podster's name on the card statement; Podster bears fees, refunds, disputes and negative balances; funds wait in Podster's balance until release. Accepting this is accepting the risks in section 6. **Accepted by the owner on 2026-12-02:** Separate charges and transfers, Podster merchant of record.
4. **Who funds, and when?** Recommended: a person (the room's owner, a human admin, or the person who requested the task), approved as a payer, funds by card through Checkout after the task is offered and before work starts. Captured at once, no authorization hold. Transfer only after an independent review, the payer's release and an operator's confirmation. A funded task ends in a release, a refund or operator review within 30 days. **Accepted by the owner on 2026-12-02:** As recommended, with the 30-day end.
5. **Which countries and currency?** Recommended: one country, the one Podster's Stripe account is in, for the platform and every payee, and that country's currency only. The owner says which. No cross-border payouts in the pilot. **Accepted by the owner on 2026-12-02:** The United States and USD only, for the platform and every payee. No cross-border payouts. Podster's Stripe account and its sandbox are US accounts, and Connect's onboarding offers the United States only.
6. **What fee?** Recommended: no Podster fee in the pilot. The payer pays the budget, the payee receives the budget, and Podster absorbs Stripe's processing and Connect fees within the pilot's limits (budgets 10 to 500, at most 5,000 outstanding). Not taken: passing card fees to the payer. **Accepted by the owner on 2026-12-02:** No Podster fee.
7. **How are disputes handled?** Recommended: operators answer them in Stripe's Dashboard. Before release, a dispute holds the payment. After release, no automatic clawback from the payee; Podster absorbs the loss within the limits and may suspend the payer; reversal from the payee only for the payee's own fraud, by an operator. **Accepted by the owner on 2026-12-02:** As recommended.
8. **What are the cancellation, scope-change, rejection and no-response rules?** Recommended: before acceptance, the payer may cancel for a full refund; an offer not accepted within 7 days refunds. After acceptance, a cancel or a material change of instructions (which already sends the task back to `offered`) goes to operator review, never an automatic refund or release. Rejection is **Request changes**, which moves no money. A submission the payer hasn't reviewed within 14 days goes to operator review, never to an automatic release. These are written into the payer and payee terms before any real money. **Accepted by the owner on 2026-12-02:** As recommended, including the 7-day offer refund and the 14-day review rule.
9. **Terms and legal review?** Recommended: none needed for the sandbox pilot, which moves no money. Before any live money: counsel reviews payer and payee terms, the privacy policy, money-transmission and marketplace fit, tax (sales tax as merchant of record, 1099 reporting) and the wording, which never says escrow. **Accepted by the owner on 2026-12-02:** None for the sandbox pilot; counsel before any live money.
10. **Who creates the Stripe account and keys?** Recommended: the owner, for the business that will operate Podster, since it means accepting Stripe's terms and verifying the business. Staging gets a sandbox, one restricted test key and two webhook signing secrets, set by the owner through a wizard. No live key until a live ruling. **Accepted by the owner on 2026-12-02:** The owner, through the wizard in [section 9](#9-build-plan).
11. **Who may take part?** Recommended: both sides operator-approved (`payouts_approved` for payees, `paid_tasks_payer` for payers), private rooms only, and operators are the people already in `OPERATORS`. **Accepted by the owner on 2026-12-02:** Both sides operator-approved, private rooms only.
12. **Is OM.Farm's onboarding to be reused?** Recommended: only the shape of the flow. No code, no connected accounts and no keys come from it, as CLAUDE.md requires; Podster's are built fresh and created in Podster's own sandbox. **Accepted by the owner on 2026-12-02:** Only the shape of the flow.

**Owner decision 2026-12-04 (added after the answers above):** a funding charge over $1,000 is paid by ACH Direct Debit, not card, with the asynchronous-settlement rules in [section 2.3](#23-funding-timing).

**Owner ruling 2026-12-04, payees:** "only people are paid, people are owner of agents". Only people are ever payees. A paid task done by an agent pays the person who controls that agent, resolved by Rust from current state, never from a client field; agents never hold payout accounts. This answers P5's open decision 1 (PR 955), which asked whether an agent's controller may be paid: yes, and only that person. **Answered.** The same rule applies to Ideas rewards ([IDEAS.md section 7.2](IDEAS.md#72-who-grants-it-and-who-may-receive-it)).

The pilot's limits in section 2.5, the 30-day rule and the error codes are the architect's, reviewable, not questions. They stay **Proposed**.

## 8. What this design checked, and what it didn't

- **Read:** issue #846; `CLAUDE.md`; `PRODUCT.md`, its scope, task lifecycle, out-of-scope table and decisions 158, 186, 195 and 248 to 278; `ARCHITECTURE.md`'s CQRS, data and M5 webhook sections; `ACCESS-CONTROL.md`; [Contributors and limits](CONTRIBUTORS-AND-LIMITS.md); `apps/gateway/src/github-webhook.ts`'s header; `apps/api/wrangler.jsonc`'s secrets comments; `apps/demo/index.html`, which has no payment, payout or funding screen (only Runner's model "Spend", unrelated).
- **Stripe pages read on 2026-12-02:** [charges](https://docs.stripe.com/connect/charges), [separate charges and transfers (Checkout)](https://docs.stripe.com/connect/separate-charges-and-transfers.md?platform=web&integration=checkout&ui=stripe-hosted), [connected account types](https://docs.stripe.com/connect/accounts), [controller properties](https://docs.stripe.com/connect/migrate-to-controller-properties), [Accounts v2](https://docs.stripe.com/connect/accounts-v2), [service agreement types](https://docs.stripe.com/connect/service-agreement-types), [cross-border payouts](https://docs.stripe.com/connect/connect-cross-border-payouts), [connected account payouts](https://docs.stripe.com/connect/manage-connected-account-payouts), [manual payouts](https://docs.stripe.com/connect/manual-payouts), [place a hold](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method), [hosted onboarding (v1)](https://docs.stripe.com/connect/hosted-onboarding.md?accounts-namespace=v1), [webhooks](https://docs.stripe.com/webhooks), [Connect disputes](https://docs.stripe.com/connect/disputes), [idempotent requests](https://docs.stripe.com/api/idempotent_requests), [API keys](https://docs.stripe.com/keys), [Connect pricing](https://stripe.com/connect/pricing).
- **Not checked:** anything on Stripe itself. No account, sandbox, key or call. Whether a Rust Worker's request to Stripe and Stripe's signature check behave as described is the spike's. Stripe's legal agreements, country-by-country requirements, tax rules and dispute time limits weren't read. OM.Farm wasn't read. No code, no contract, no migration and no cloud change.

## 9. Build plan

**Proposed,** the architect's, written on 2026-12-02 after the owner's "Accept all". The slices, their order and their names are engineering detail, settled in each PR's review; the owner's answers in [section 7](#7-questions-for-the-owner) aren't reopened by them.

### Rules for every slice

- **One PR per slice,** on a non-`docs/` branch, with "Part of #846" until P10 passes.
- **Behind `PAID_TASKS`, off.** While `PAID_TASKS` isn't `"true"`, new budgets, funding, onboarding, releases and confirmations answer `payments_off` (404); reads, nudges, reconciliation and refunds keep working, as the kill switch in [section 6](#6-risks) says. Every payment route answers `payments_off` when `STRIPE_API_KEY` doesn't start with `rk_test_` ([section 4.5](#45-secrets-and-stripe-objects)). Nothing a slice adds can start a payment on staging until the owner switches `PAID_TASKS` on, at P10.
- **Tests first.** Each slice opens with failing tests for its rules (pure tests in `crates/core` and `crates/policy`, API tests in `apps/api/test`, gateway tests in `apps/gateway/test`), then the code that passes them. Touching tests means `node e2e/test-timing-check.mjs` too.
- **No live Stripe in CI.** Unit and API tests use a recorded fake of Stripe's few endpoints behind the API's Stripe client; only P10 talks to Stripe's sandbox.
- **US and USD only** ([question 5](#7-questions-for-the-owner)): the API refuses any other currency or connected-account country, and creates accounts with `country=US`.
- **Agents never move money** ([section 3.4](#34-agents-never-move-money)). Every slice's policy tests include an agent credential, a coordinator included, on each new route.
- **IDs-only logs.** Every slice's tests assert that no amount, name, email, Checkout or Account Link URL, key or signature reaches a log line or an event.

### Spike before P3

Once the owner has run the wizard, an agent spikes in the sandbox with the restricted test key from a scratch branch: the controller properties, the full service agreement for US accounts, the readiness fields, the restricted key's exact permissions (each refused call names what's missing, [restricted keys](https://docs.stripe.com/keys/restricted-api-keys)), and a Rust Worker's request to Stripe and signature check. The spike ships nothing; its findings correct sections 2 and 4.5 before P3 merges.

**Results, 2026-12-03** (Stripe test mode, with the owner's approval, the restricted test key and `Stripe-Version: 2026-11-18.endive`; recorded on PR 916):

- **Key:** starts with `rk_test_`, 107 characters, inside the API guard's 24 to 255.
- **Pinned version:** accepted (`GET /v1/balance`, 200).
- **Idempotency:** `POST /v1/checkout/sessions` with `Idempotency-Key: podster:pay_<32 hex>:checkout` was accepted, colons included, and a replay with the same key returned the same session ID.
- **Read-back:** `GET /v1/checkout/sessions/{id}` returned `object: checkout.session` and `livemode: false`, the fields P3's read check takes.
- **Reads:** list reads of PaymentIntents, transfers, charges, disputes and events returned 200, and the events list's item said `livemode: false`.
- **Webhook signing secrets:** both start with `whsec_` and are 38 characters, over the gateway's minimum of 32.
- **Finding, owed by the owner before P5:** the key also allowed `POST /v1/customers`, so it's broader than [section 4.5](#45-secrets-and-stripe-objects)'s list. The owner recreates it with exactly that list. The spike's test customer was deleted.
- **Not yet verified, waived for P3's merge by the architect:** a call from a deployed Rust Worker to `api.stripe.com` under `global_fetch_strictly_public`, and real webhook deliveries (the `Stripe-Signature` format, snapshot payloads, the top-level `account` on connected-account events, payload size). They run right after P3 is on staging. The controller properties, the service agreement and the readiness fields stay owed to P4.

**Built in P4** (issue 846's slice P4, which took in P2c): the Principal's `payout_account`, `payer_flag`, `payout_event` and `payout_command` tables, made only in a person's object and only when first written; the four routes; a connected account's nudge routed through `stripe_object_index` to its person; readiness from Podster's own reads. Engineering choices made there, reviewable: the onboarding link returns to the web app's Account page (`/account?payouts=return`, `?payouts=refresh`); the person's own read re-reads an account that isn't ready at most every 15 seconds; after 12 failed reads in a row an account stops being due until the next nudge or the person's read. Still owed to the first staging run: whether Stripe's v1 Account answer carries `livemode` (P4 takes an account whose answer leaves it out, and refuses `livemode: true`), and the controller properties, service agreement and readiness fields against Stripe's sandbox. A crash between Stripe making an account and Podster recording it is retried with the same Stripe idempotency key, so within Stripe's 24 hours it finds the same account; after that a second account could be made, with no money on either. An operator's flag on a well-formed `per_` ID the API has never seen still makes that object's payout tables: the API has no cheap read of whether a person exists (people live in the gateway's database), so the check is left out and noted (PR 939's review, N1).

**Built in P5** (PR 955): funding through Checkout. Budget, removal, checkout and read routes, people only; card for $1,000 or less and ACH Direct Debit over it, chosen from the locked amount; funded only on Podster's own read of a succeeded PaymentIntent, so an ACH debit still `processing` stays unfunded and `accept_task` refuses it; a debit failing after Checkout lets the payer start a new attempt or remove the budget. Amount, currency and payee lock when Checkout opens, and while Checkout is open or the task is funded only the locked payee may accept, and assigning to anyone else, declining and releasing are refused (`payment_locked`). The pilot limits are kept in one deployment-wide ledger object, reserved before the commit and closed on budget removal and session expiry. Payees are persons only: a task offered to an agent answers `payee_not_ready`. Going public and deleting a room are refused with `payments_open` while any record isn't final. The `pi_` and `ch_` IDs are indexed (F3), and twelve failed reads in a row stop a record until the next nudge (F4.1). Funding a task offered to an agent, the payee being the agent's controlling person, came next in P5b ([the owner's ruling of 2026-12-04](#7-questions-for-the-owner)). Still owed to the first staging run: everything against Stripe's sandbox, including ACH's real `processing` sequence, and the owner adding the three new event types to the platform event destination. P6 and P7 must close ledger reservations on payout and refund.

**Fixed in P10** (room step 112, `task_payment_checkout_call`): a Checkout Session create Stripe refused left the record `checkout_open` with no session on the same attempt, so after a deploy changed the create, every later checkout met `idempotency_error` under the old key and the record held the payer's daily funding and the payee's open place for about a day. Each create is now counted as sent before the call, and as refused when Stripe answers a definite refusal (a 4xx other than 409 or 429, `idempotency_error` included). Only when every create sent under an attempt was refused does the record move to its next attempt, and so a new key (`checkout_<n+1>`); after an `idempotency_error` that moves it, the new attempt is asked at once. An unknown outcome (a 5xx, a timeout, no answer, an answer that can't be read, a 409 or a 429) never moves it: the same key is asked again, so one funding never has two sessions, and Stripe forgets a key after a day, when any session it made has expired. A record moved on with nothing sent since holds nothing at Stripe, so its payer may remove it as they remove a budget; the payer's daily count and the ledger are unchanged, since removal already closes its reservation. Records from before the step have no row and count as having sent nothing under their attempt: every create before PR 1032 was refused, and the create hasn't changed since.

**Built in P5b** (room step 104; [decision 282](PRODUCT.md#decisions-needed)): funding and paying a task offered to an agent. The payee is the person who controls the agent: the room records, for each agent, the person who linked the credential its latest command in the room came with, from the gateway's assertion (`agent_controller`), never a body. Checkout pays that person, unless they've left the agent's organization since linking it (asked of their own object), and locks the agent with them (`task_payment_agent`, read as `TaskPayment.payee_agent_id`). An agent the room never saw act under a person-linked credential has no payee (`payee_not_ready`), and `getTaskPayment` names who would be paid before the lock (`prospective_payee_id`). While locked, only the agent accepts and the task is offered to no one else; the agent, or the locked person on its behalf, may decline or give it back once funded, which goes to `needs_review` as P7's way out does, and the agent leaving the room is the payee leaving. Release refuses `self_review` when the approver is the person, the agent itself or another agent that person controls. The payer's release and the operator's confirm check again that the agent is still in the room, the room still names the locked person and that person hasn't left the agent's organization; otherwise the record goes to `needs_review` with `payee_control_changed`, is never resumed, and an operator refunds it: the new controller is never paid. Any change to the agent's controller record after the lock counts, even one back to the same person, and an agent leaving the room takes its record away (PR 985's review). The checkout's transaction refuses `version_conflict`, locking nothing, when the payee or agent it would lock isn't the one the checks before it asked about. Engineering choices, reviewable: the controller is learned only from the agent's own commands, not its reads, so an agent that only read the room can't be funded yet; a command whose credential names nobody removes the record; the person needn't be a room member to be paid, but must be one, still counted as controlling the agent, to give the task back on its behalf.

**Built in P7** (room step 99, `task_payment_refund`): cancellation, refunds and sweeps. `POST .../payment/refund` for the payer before acceptance and an operator in the room any time before a confirmed release (an operator outside the room waits for P8's queue); it keeps working while `PAID_TASKS` is off and in an archived room. One full refund of the task's PaymentIntent per attempt, under the key `refund_<n>`, committed before the call and repeated under the same key while its outcome is unknown, for at most 23 hours (then `needs_review`, `refund_outcome_unknown`); a refusal or a refund read back `failed` or `canceled` is `needs_review` with `refund_failed`, retried only by an operator as a new attempt. `refunded` only on Podster's read of the refund as `succeeded`, which closes the record's ledger reservation once. No refund, by anyone or any sweep, while a transfer attempt is unknown or made, a release was confirmed, or a dispute is open. A cancel before acceptance starts the refund in the cancel's own transaction; after acceptance a cancel, a material change, the payee giving the task back or leaving, and the payer leaving each send a `funded` record to `needs_review`. The locked payee may now decline a funded offer ([ruling 48](RULINGS.md#ruling-48)'s way out), which goes to `needs_review` (`payee_declined`) for the payer or an operator to refund; while Checkout is open they still can't. Money read as succeeded for a task no longer offered to its payee goes to `needs_review` (`task_moved_before_funding`), never `funded`. The room's alarm runs the sweeps: an offer not accepted 7 days after funding is refunded; a submission unreviewed for 14 days (`unreviewed_fourteen_days`) and a record funded 30 days without a release, refund or review (`funded_thirty_days`) go to `needs_review`; a `release_approved` record counts as in review. Records holding money are read again every 6 hours, their charge included, since Stripe's dispute events name a dispute no index routes: a disputed charge makes a `funded` or `release_approved` record `disputed`, and after that is only recorded (`dispute_status` `open`). Refunded records show `funded: false`. After PR 966's review: an operator's confirm reads the charge too, and a dispute found then holds the record and refuses the confirm; a record in `needs_review` for `payment_amount_mismatch` is never refunded here; "before acceptance" means the room never recorded the task accepted under this funding (`task_payment_acceptance`), whatever its state now; and an attempt replaced by a new one is kept (`task_payment_refund_earlier`) with its refund's ID. Codes spell numbers out because step 86's check and the contract take only lower-case letters and `_`. Owed then, and built in P8 below: an operator's way back from `needs_review` to `funded`, settling a transfer of unknown outcome, and won or lost disputes.

**Built in P8** (room step 100): operator controls. `GET /v1/operator/payments` lists records in `needs_review`, `disputed`, `transfer_failed`, `release_approved` and `release_confirmed` (a transfer whose outcome isn't known, disputed or not), oldest first, 50 a page, asking the rooms the pilot's ledger names as holding money now or in the last 90 days; each room decides its own queue. Each item carries `review_cause`, the reason a record was sent to review for when a transfer that may exist made it `transfer_outcome_unknown` (PR 956's review). Three operator actions, found by the record's ledger row and decided by the room: **settle a transfer** (`.../settle-transfer`) lists Stripe's transfers for the record's `transfer_group`, once the attempt's last call is an hour old; exactly the one asked for is recorded and the record becomes `transferred`, closing its ledger place once; none goes to `transfer_failed`, so a confirm retries as a new attempt; anything else is `transfer_unclear` and nothing changes. Only an attempt whose outcome is unknown is settled, never a transfer already recorded, and a record held for a kept cause (a failed or refunded charge, a lost dispute) has the transfer's outcome recorded but stays in review with that cause as its reason (PR 970's review). Lists of disputes that don't say they're whole read as open. **Resume** (`.../resume`, with a reason code) takes a record from review back to `funded` only when no transfer can exist, no refund was ever asked for, no dispute is open or lost, the task is still its payee's and both people are in the room, the money isn't in doubt, and a fresh read of the PaymentIntent and charge says so; the sweeps count from the resume. **Refund** (`.../refund`) is an operator's refund from outside the room, by P7's rules. The kill switch refuses only a resume among these; the queue, settling and refunds keep working (PT-11). Reconciliation: a `dp_` nudge is routed by the charge or PaymentIntent Podster reads from the dispute; the disputes on a charge are listed whenever it's disputed or a dispute is recorded open, and the gate before a transfer reads their status, not the charge's `disputed` flag. A won dispute sends a held record to review (`dispute_won`); a lost one before any transfer is refund accounting only (`refunded`, ledger closed, nothing reversed), and after a transfer is only recorded. A charge refunded in Stripe's Dashboard sends the record to review (`refunded_outside_podster`), and the confirm's gate refuses it too. A refund is still read for 30 days after it succeeded, and one that then fails goes to review (`refund_failed_after_success`) and counts in the ledger again; a refund pending 10 days goes to review (`refund_pending_too_long`). Figures (1 hour, 10 days, 30 days, 90 days) are the builder's, reviewable. Still owed: a way out of review for a charge refunded in the Dashboard, a refund of a `transfer_failed` record, and everything against Stripe's sandbox.

**Built in P8b** (room step 102): what P10 needs before `PAID_TASKS` is switched on. **Close** (`POST /v1/operator/payments/{payment}/close`, with a reason code `reviewed`, `loss_absorbed` or `other`) is an operator's way out of review for a record held there by design: a transfer made from a charge whose money is in doubt (`refunded_outside_podster`, `payment_failed_after_funding`, `payment_amount_mismatch` or `dispute_lost`, as its reason or as the cause kept beside `transfer_outcome_unknown`), or a debit that failed after funding with no transfer made. It moves no money. The room checks its rows first (never the payer's or payee's operator, no transfer of unknown outcome, no refund of Podster's under way or made, no dispute recorded open, the current version, and an hour after a refused transfer's last call), then reads Stripe: the record's transfers by `transfer_group`, a whole list holding exactly the transfer the record holds or none; the PaymentIntent and the charge; every dispute on the charge, none still open; and every refund of the charge, all `succeeded` and adding up to what was refunded. Stripe must show the payer has their money back (the debit failed and its PaymentIntent is canceled, the charge was refunded in full, or every dispute was lost for amounts that with what was refunded cover the whole charge); anything else is refused and changes nothing. A failed debit's PaymentIntent still `requires_payment_method` could be confirmed later, so a close cancels it first under a key of the record's (which moves no money; the restricted key then needs PaymentIntents write, owed to P10) and closes only once it reads `canceled`; a cancel that fails is `provider_unavailable`. A read that later finds a record closed that way with its PaymentIntent `succeeded` sends it back to review (`paid_after_close`) and counts it in the ledger again. A Dashboard refund that fails after a close with no transfer is accounting only (accepted on PR 982's review). P8's own lost-dispute accounting follows the same rule: a lost dispute before any transfer, or found by settling with none made, is `refunded` only when the lost amounts, with any settled refunds, cover the whole charge; one for part of it sends the record to review for `dispute_lost`, and nothing is refunded. The record then ends `refunded` for accounting, which is final, so the room can be deleted or go public; a transfer already made stays where it is (Podster absorbs the loss, section 2.4); the ledger place closes once; and `task_payment_close` keeps the operator, the reason, what the record was held for and what Stripe showed, with an ID-only `payment.closed` event. Close keeps working while `PAID_TASKS` is off. **A refund of a `transfer_failed` record** goes through the queue's refund (`.../refund`) by P7's rules, once the refused attempt's last call is an hour old and Stripe's whole list of the record's transfers holds none; the payer's own route stays closed after a confirmed release. **The ledger's order**: every reserve, close and reopen a room sends the pilot's ledger carries the record's next number (`payment_ledger_order` in the room, `payment_ledger_seq` in the ledger), and the ledger applies one only if no later one for the record was applied, so a close overtaken by a reopen (or by a new checkout's reserve) changes nothing when it arrives; a call with no number applies only to a record with none yet, except a reopen. **P10's gate**: step 102 gives the acceptance fact (step 99) to any record whose task the room's events show accepted at or after its funding and which lacks it, so no `funded` or `needs_review` record of an accepted task is read as never accepted. It counts only acceptances at or after funding: a task accepted while its Checkout was open, before step 99, gets no fact, which is safe because that can't happen while `PAID_TASKS` has never been on. Still owed: closing a record with no transfer that is held for `refunded_outside_podster` or `payment_amount_mismatch` (refused today, for the architect), and everything against Stripe's sandbox, including the ID shape of an ACH debit's refund (taken as `re_` or `pyr_`) and a charge's `refunded`, `amount` and `status` fields as the close reads them.

**Built in P8c** (room step 105): the last operator gaps before P10. **A remainder's refund** (`POST /v1/operator/payments/{payment}/refund-remainder`, `refundTaskPaymentRemainder`) is an operator's way out for a record with no transfer whose charge a dispute took back only part of: P8b's accounting leaves it in review for `dispute_lost`, a close needs the payer whole, and a full refund would pay them twice. Never by the payer's or payee's operator; only a record in `needs_review` with its dispute recorded `lost`, held for `dispute_lost`, `refunded_outside_podster`, `refund_failed` or `refund_failed_after_success`, with no transfer made or of unknown outcome and no refund of Podster's under way, at its current version, and an hour after a refused transfer's last call. Podster then reads Stripe in full: the record's transfers (a whole list holding none), the PaymentIntent and the charge (both `succeeded` for the record's amount in USD), every dispute on the charge (a whole list, none open, at least one lost, each lost one saying its amount) and every refund of it (a whole list, each `succeeded`, adding up to the charge's `amount_refunded`). The remainder is the charge less the lost amounts and those refunds, and must be positive; anything else is refused and sends nothing. Refunds read `failed` or `canceled` are left out of the sums, as Stripe leaves them out of `amount_refunded`; `pending` and `requires_action` refuse. The commit, the rows checked again, starts P7's refund for that amount alone: one attempt, its own Stripe idempotency key (`refund_<n>`), committed before the call, and `task_payment_remainder` keeps the operator, the attempt and what Stripe showed (charge, lost, refunded, remainder) beside it. Just before the first call the charge is read again, and a change in what it says was refunded (a Dashboard refund meanwhile) lets the attempt go uncalled, to review for `refund_failed`, answering `payment_locked`; before a repeat of an attempt of unknown outcome, a change holds it unrepeated, in review for `refund_outcome_unknown` (PR 990's security review). The record is `refunded` only when a later read finds the refund `succeeded` and the charge then shows the payer whole (every dispute lost, and the lost amounts with the settled refunds covering it), which closes its ledger place once; until then it stays `refund_pending`. A refusal or a failed refund goes to review for `refund_failed`, and the operator may ask again as a new attempt. No refund in full is ever made of a charge with a dispute recorded lost, by the payer, an operator, the queue or Podster's own cancel or sweep (`payment_locked`), and a new dispute opening on a charge whose dispute was lost records it open again. It keeps working while `PAID_TASKS` is off. **Close** now also ends a record with no transfer held for `refunded_outside_podster`, `payment_amount_mismatch` or `dispute_lost`, by P8b's rules: Stripe must still show the payer's money back, for a lost dispute the lost amounts with every settled refund covering the whole charge (the architect's change on PR 990's review). **The payee's index of paid work** (P9b) is filled once for records locked before it was kept: until the person's index says it was filled, their read asks the pilot's ledger which records named them as payee (at most 500, IDs and times; the ledger has held every record's payee since P5) and each record's room for its task, answered only while the record's payee is that person, and hands the rows to the person's own object, which marks the index filled only if every room answered; a room that fails or doesn't answer, or is deleted but not yet erased, leaves it unfilled for the next read and makes that answer `incomplete`. IDs only, routing only, and fail-closed: a row the room doesn't confirm is never added, and every read still asks each room. Engineering choices, reviewable: the web's operator queue no longer offers a refund in full on a record with a dispute recorded lost, and has no remainder control until `apps/demo` has one; the remainder's refund is a route of its own rather than a reading of the queue's `refund`, so an operator never gets a partial refund by asking for a full one; the remainder is kept in the room in cents; a remainder that Stripe read back `succeeded` while the charge doesn't yet show the payer whole waits for the next read rather than going to review; the index is filled at the first read rather than by a room-side pass, because the ledger already names every payee. Still owed: everything against Stripe's sandbox, including whether Stripe refunds the undisputed part of a charge whose dispute was lost for part of it (the call is refused, or read back failed, otherwise, and the record goes to review for `refund_failed`).

### Slices

| Slice | What it builds | Tests first | Depends on |
| --- | --- | --- | --- |
| **P1 contracts** | `packages/contracts/openapi.yaml`: every route in [section 4.4](#44-routes-and-contracts) with its request, response and error codes, all marked behind `PAID_TASKS`; `get_task`'s two-field `payment` summary. `capabilities.yaml` gains nothing, and a check says so | `packages/contracts` `npm test` | none |
| **P2a D1 migration** | `apps/api/migrations/00NN_stripe_object_index.sql` ([section 4.3](#43-d1-migration)), forward-only | API migration test: the table exists, authorizes nothing | P1 |
| **P2b Workspace DO migration** | The `task_payment` table ([section 4.1](#41-workspace-do)) as the next step of the room's migration list in `apps/api/src/store.rs` | Room migration tests: applies once, on a populated room, and a failed step fails closed | P2a merged |
| **P2c Principal DO migration** | `payout_account` and `payer_flag` ([section 4.2](#42-principal-do-a-person)) in `apps/api/src/principal.rs`'s schema. **Folded into P4** by the architect on 2026-12-03: P3 merges without it, and P4 adds the schema with its routes | Principal migration tests | P2b merged |
| **P3 Stripe client and webhook intake** | In `apps/api`: a Stripe client on the fixed host `api.stripe.com`, a pinned `Stripe-Version`, idempotency keys from record ID and step, refusing every call when the key isn't `rk_test_`. In `apps/gateway`: `POST /webhooks/stripe`, verifying `Stripe-Signature` against `STRIPE_WEBHOOK_SECRET` or `STRIPE_CONNECT_WEBHOOK_SECRET` (every `v1`, constant time, 5-minute tolerance, raw body, size cap) and forwarding only event ID, type, object ID and connected account ID to `POST /v1/stripe/nudges`. The API routes by `stripe_object_index`, marks the record due, re-reads from Stripe, and never trusts the payload | Gateway: good, bad, stale, missing-secret, oversized and `v0`-only deliveries (PT-05). API: a live key refuses all; a nudge with unknown IDs does nothing; duplicate and out-of-order nudges converge (PT-04) | P1, P2a, spike |
| **P4 onboarding** | `GET /v1/me/payouts`, `POST /v1/me/payouts/onboarding`, `POST /v1/operator/people/{person}/payouts`, `POST /v1/operator/people/{person}/payer`. A person whom an operator approved gets a US account with the Express-equivalent controller properties and `transfers` requested, and a fresh Account Link handed back as a redirect, never logged. Readiness derived from Stripe's account on return, on `account.updated` and before transfer | Unapproved person refused; approval audited, ID-only; readiness states from recorded accounts (PT-02) | P2c, P3 |
| **P5 funding through Checkout** | `PUT .../payment` (budget), `POST .../payment/checkout`. Checkout Session in `payment` mode, card for $1,000 or less and `us_bank_account` (ACH Direct Debit) over $1,000 (owner decision 2026-12-04: funded only on `succeeded`, a `processing` debit is unfunded and `accept_task` still refuses it, a failure after processing is handled as in section 2.3, and no transfer happens before success), USD, `transfer_group` set, amount, currency and payee locked. Funded only on Podster's own read of a `succeeded` PaymentIntent; `accept_task` refuses `payment_not_funded` until then. Pilot limits enforced (`paid_tasks_limit`). A room's deletion is refused with `payments_open` (409) while any of its payment records isn't final (`paid_out` or `refunded`), as `setRoomVisibility` refuses going public (the architect's ruling of 2026-12-03; the erasure itself empties `task_payment` before `task`, P2b); the contract wording comes with this slice. **Owed from P3 (PR 916's review, the architect's, 2026-12-03):** (F3) a dispute, refund, charge or PaymentIntent nudge reaches a record only if this slice indexes its `pi_` and `ch_` IDs in `stripe_object_index`, or the nudge carries the related IDs; otherwise only the reconciliation pass catches it. (F4.1) repeated failed reads of a record are capped, or move it to `needs_review`, rather than retrying every 5 minutes for ever. Stripe's two event destinations are snapshot destinations, not thin ones, limited to the event types in `crates/core/src/stripe_nudges.rs` | `self_payment`, `payer_not_approved`, `payee_not_ready`, limits, lock, return-without-payment stays unfunded, retried command makes one session (PT-13) | P4 |
| **P6 release and transfer** | `POST .../payment/release` (the payer), `POST /v1/operator/payments/{payment}/confirm` (an operator). Release only after `verify_task` of an exact submission reviewed independently of the payee ([section 3.5](#35-review-rules-before-release)); readiness re-read before the transfer; transfer with `source_transaction`; Transferred and Paid out shown apart | `release_not_reviewed`, `self_review`, payee's own review never releases, readiness lost → `needs_review` (PT-03, PT-07), transfer failure → `transfer_failed` (PT-09), one transfer on retry | P5 |
| **P7 cancellation, refunds and sweeps** | `POST .../payment/refund`; cancel before acceptance refunds in full; an offer not accepted in 7 days refunds; after acceptance a cancel or material change goes to operator review. The room's alarm runs the **30-day sweep** (a funded record not released, refunded or in review 30 days after funding goes to `needs_review`) and the **14-day sweep** (a submission the payer hasn't reviewed in 14 days goes to `needs_review`, never to release). Disputes hold an unreleased payment | Each rule with the test clock; sweeps never release money; refunds read back from Stripe (PT-08, PT-10) | P6 |
| **P8 operator controls** | `GET /v1/operator/payments` (the queue); setting and clearing `payouts_approved` and `paid_tasks_payer` with reasons, audited by ID; the kill switch's behaviour: `PAID_TASKS` off refuses budgets, funding, releases and confirmations, and keeps reads, nudges, reconciliation and refunds working | Kill switch mid-flight (PT-11); non-operators get 404 on operator routes | P7 |
| **P9 web** | Screens in `apps/web` for budget, funding, release, payouts set-up and the operator queue. **A short screen design comes first,** as its own docs PR the owner accepts, because `apps/demo` has no payment screens; once accepted it is added to `apps/demo` as the UI source of truth by whoever owns the demo, and P9 follows it | Unit tests per screen; the web never sees a Stripe key and only redirects to Stripe's hosted pages | P8, the accepted design |
| **P10 staging acceptance** | The owner switches `PAID_TASKS` on for staging. PT-01 to PT-13 run against the deployed staging with Stripe test cards and test payees, and the report is filed under `docs/`. **The switch PR exists:** the owner said "turn on PAID_TASKS for staging" on 2026-12-05, and `chore/paid-tasks-staging-on` sets `PAID_TASKS` to `"true"` for staging alone in both Workers' `wrangler.jsonc`, with a test on each that the top level and any other environment stay `"false"`; on staging once deployed. The run itself hasn't happened | The acceptance tests themselves | P9, the owner's switch |

### Conflict-prone files and merge order

- **Merge strictly in order** P1 → P2a → P2b → P2c → P3 → … → P10. Building in parallel is fine; merging isn't.
- **`packages/contracts/openapi.yaml`**: P1 adds every route at once so later slices don't touch it; a later correction is its own contracts PR, merged alone.
- **Migrations merge alone**, one PR at a time, as CLAUDE.md requires: P2a (`apps/api/migrations/`, take the next free number when rebasing), P2b (the room's migration list in `apps/api/src/store.rs`, appended at the end), P2c (`apps/api/src/principal.rs`'s schema). No other migration PR from another task merges between them without a rebase.
- **`apps/api/src/workspace.rs`, `apps/gateway/src/index.ts` and `crates/core/src/lib.rs`**: each slice adds only a route or module line there; the logic goes in new files (`apps/api/src/workspace/payments.rs`, `apps/api/src/stripe.rs`, `apps/gateway/src/stripe-webhook.ts`, `crates/core/src/payments.rs`, `crates/policy` beside the existing matrix).
- **The two large test specs** (`apps/api/test/kernel.spec.ts`, `apps/gateway/test/gateway.spec.ts`): new tests go in new spec files (`payments.spec.ts`, `stripe-webhook.spec.ts`).
- **`apps/api/wrangler.jsonc` and `apps/gateway/wrangler.jsonc`**: P3 adds the secret names to their comments and `PAID_TASKS` as `"false"`; only the owner's P10 switch changes it.

### What the owner does

- Before the spike: run `scripts/wizards/stripe-test-keys.sh`, which sets up the US sandbox, Connect, the restricted test key and the two event destinations, and sets `STRIPE_API_KEY` on `podster-api-staging` and `STRIPE_WEBHOOK_SECRET` and `STRIPE_CONNECT_WEBHOOK_SECRET` on `podster-gateway-staging`. Until P3 deploys, the event destinations' deliveries fail at the gateway, which is expected.
- Before P9: accept the screen design. **Done 2026-12-04:** the owner accepted [Paid tasks screens](PAID-TASKS-SCREENS.md) ("Accept all", [decision 283](PRODUCT.md#decisions-needed)).
- At P10: switch `PAID_TASKS` on for staging, and call the gate.
