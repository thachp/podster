# Paid tasks P10: acceptance tests on staging

Slice P10 of [issue 846](https://github.com/thachp/podster/issues/846) ([PAID-TASKS.md](spec/PAID-TASKS.md), sections 5 and 9): PT-01 to PT-13 against deployed staging with `PAID_TASKS` on.

**Bottom line: P10 isn't met.** Payout onboarding for an approved payee fails on staging with 502 `provider_unavailable`, and Stripe shows no connected account was made ([finding 1](#1-onboarding-fails-for-an-approved-payee)). Without a ready payee nothing can be funded, so every test that needs money (PT-01, PT-03, PT-08, PT-09, PT-10, and the funded parts of PT-04, PT-07, PT-12 and PT-13) couldn't run. Everything that doesn't need money behaved as the spec says.

- **Date:** 2026-12-05, 16:43 to 16:46 UTC (two passes: the first stopped at a script error after its PT-02 checks, see [notes](#notes)).
- **Staging:** `gateway-staging.podster.dev`, deployed at `c5bf5f69` (PR 1002 merged, `PAID_TASKS` `"true"` for staging), every signed-out probe passing, as the coordinator reported.
- **Stripe:** the sandbox's restricted test key (`rk_test_`), only through Podster's own routes. The script made two read-only calls with the test key (listing connected accounts and Checkout Sessions) to see what Stripe holds. No Stripe setting was touched.
- **People and agents:** four test people from staging's test sign-up: staging's fixed test operator (stable sign-up, already in `OPERATORS`), a payer, a payee and an unapproved person. One MCP agent was made under the payer. Nobody's real session or token was used. All sessions were signed out at the end.
- **Script:** a one-off script built on `e2e/lib.mjs` (sign-up, MCP agent), with `wrangler tail` on the API and the gateway (ambient login), and two read-only D1 queries. It isn't committed. Its output carried IDs, states and codes only. No URL, cookie, token or secret was printed or logged.

## Gate before switching on

**PASS.** No `funded` or `needs_review` record can exist without an acceptance fact, because no payment record ever got past `budgeted`:

- Staging's `stripe_object_index` (D1 `podster-api-staging`, read-only `SELECT kind, count(*) … GROUP BY kind`) held **0 rows**. Podster indexes every Checkout Session, PaymentIntent, charge, transfer and connected account it makes, so none was ever made.
- The operators' queue (`GET /v1/operator/payments`, as the test operator) answered 200 with **0 records**.

## Results

| Test | Result | IDs and what was seen |
| --- | --- | --- |
| PT-01 Full cycle | **NOT COVERED** | Blocked by finding 1: no payee can become ready, so no Checkout can open. |
| PT-02 Payee not approved, or approved but not ready | **PASS** for its required results; finding 1 found here | Unapproved person: `GET /v1/me/payouts` 200 `payouts_approved=false`, `readiness=none`; onboarding 403 `not_allowed`. Payee before approval: onboarding 403 `not_allowed` (first pass). The operator then approved the payer (`paid_tasks_payer`) and the payee (`payouts_approved`), both 200. An operator setting their own flag got 403 `not_allowed`. A non-operator got 404 `not_found` on the queue and on a flag route. Budget on `tsk_b7962725…` (payee) gave `pay_376583ab8bb04876bcc991fe3b294cf3`, `budgeted`. Readiness: `switched_on=true`, `payee_ready=false`. Checkout: 409 `payee_not_ready`, both before and after the payee's onboarding attempt. Task `tsk_7bcc119e…`, offered to the unapproved person (`pay_8971ccb25d3c45d78766aaa6076647c2`): checkout 409 `payee_not_ready`. **The approved payee's onboarding answered 502 `provider_unavailable`, twice** (finding 1). |
| PT-03 Readiness lost or approval revoked after funding | **NOT COVERED** | Needs a funded record. |
| PT-04 Duplicate, out-of-order, missing deliveries | **NOT COVERED** | Needs a record or connected account to converge on, and finding 1 left none. What was shown: a correctly signed delivery with unknown IDs went through, as the next row says, and the API logged `stripe.nudge` with outcome `no_record`. |
| PT-05 Bad signature, stale, no secret, oversized | **PASS** (the "no secret" case not covered) | At `/webhooks/stripe`: no signature 401 `invalid_signature`; an all-zero `v1` 401; signed with a wrong secret 401; correctly signed but 10 minutes stale 401; `v0` only 401; 300 KiB correctly signed 413 `body_too_large`; a correctly signed `livemode: true` event 400 `invalid_payload`. A correctly signed event with unknown IDs (`evt_p1005f09c75ae2f4c06a6e4674a57582ab5`) answered 200. The API's tail shows exactly **one** `/v1/stripe/nudges` call in the window, 202, for that event. The refused deliveries reached nothing. "No secret" can't happen on staging, where both secrets are set: the gateway's own tests cover it. |
| PT-06 Agent credential on every payment route | **PASS** (the coordinator case not covered) | Agent `agt_f98985b05bd649e3ae10a3e62dda0d67`, a room member. None of its 63 MCP tools reaches a payment route. `get_task` on the paid task gave `payment` with exactly `paid=true, funded=false`. Its OAuth bearer token on all 12 payment routes (task payment read, budget, removal, checkout, release, refund, readiness, `me/payouts`, onboarding, `me/payments`, operator queue, operator flag), both under `/api` and at the root, got 401 (`/api`) or 404 (root) on all 24 calls. The record's version, state and amount were unchanged, and so was the payee's approval. Adding the agent with role `coordinator` was refused 400 `invalid_argument` (an agent takes that preset through a role opening), so it ran as a member. The coordinator case rests on the API tests. |
| PT-07 `self_payment`, `self_review`, `release_not_reviewed` | **PARTIAL**: `self_payment` PASS; the other two NOT COVERED | Task `tsk_e6229cb1…`, offered to the payer (`pay_af7f195693c44720a18ad013eaeddbf3`): checkout 403 `self_payment`. A release on the unfunded record answered 409 `payment_locked` and changed nothing. `self_review` and `release_not_reviewed` need a funded task. |
| PT-08 Refund before release; cancel after funding | **NOT COVERED** | Needs a funded record. |
| PT-09 Transfer fails | **NOT COVERED** | Needs a funded, released record. |
| PT-10 A test dispute before and after release | **NOT COVERED** | Needs a funded record. |
| PT-11 Kill switch off mid-flight; live key set | **NOT COVERED** on staging | Switching `PAID_TASKS` off needs a deploy, and a live key needs a secret change. Neither is this run's to do. `payment-kill-switch.spec.ts` and `stripe-live-key.spec.ts` cover it in CI. |
| PT-12 Logs, events and inbox | **PARTIAL PASS**: only what ran | The tails held 143 API and 70 gateway events in the run's window. They logged two lines, both ID-only: `{"at":"stripe.nudge","event":"evt_…","outcome":"no_record","room":null}` and `{"at":"stripe.webhook","event":"evt_…","outcome":"accepted"}`. A scan for emails, URLs, `stripe.com`, amounts, `whsec_`, `rk_test_`, bearer and cookie found nothing. No exceptions. The funded flow's logs, events and inbox weren't exercised. `wrangler tail` samples under load: the gateway tail held 3 of the 8 webhook deliveries. |
| PT-13 Retried commands with the same key | **NOT COVERED** for its required result | One Checkout Session, transfer and refund need funding. What was shown: a budget change sent twice with one idempotency key answered the same record twice (version 1 to 2, once), and a refused checkout sent twice with one key answered 409 `payee_not_ready` both times. |

## Findings

### 1. Onboarding fails for an approved payee

`POST /v1/me/payouts/onboarding` by a person whom the operator had approved answered **502 `provider_unavailable`** at about 16:44:00 to 16:44:10 UTC, twice. The person's object answered 502 on `/internal/payouts-onboard`. Afterwards:

- `GET /v1/me/payouts` still read `readiness=none`.
- `stripe_object_index` held no row for the person.
- Stripe's connected-account list (read-only, with the test key) was empty.

So Stripe never made the account, or Podster refused its answer. `create_account` in `apps/api/src/principal/payouts.rs` maps any Stripe failure to `provider_unavailable`, and that file deliberately writes no log line, so the tails can't say which. The account fields (`crates/egress/src/stripe.rs`, `account_fields`: US, Express dashboard, application pays fees and losses, Stripe collects requirements, `transfers` requested) were never tried against the sandbox. Section 9 lists the controller properties as owed to the first staging run.

Steps: approve a test person with `POST /v1/operator/people/{person}/payouts` `{approved: true, reason: pilot_invite}`, then as that person `POST /api/v1/me/payouts/onboarding` `{}`.

**What the owner can check:** Stripe Dashboard → Developers → Logs, around those times, for the refused `POST /v1/accounts` and its error. Likely causes, none confirmed:

- the restricted key lacking Accounts write;
- the sandbox's Connect platform profile not covering losses for connected accounts;
- a controller combination Stripe refuses.

Product code wasn't changed.

**Before the next run:** Podster's Stripe idempotency key for account creation is fixed per person (the person's ID plus `create_account`). For 24 hours, Stripe may replay a saved refusal for this payee. A rerun should use a new test payee.

**Follow-up suggestion (architect's call):** an ID-only outcome log for onboarding failures, giving Stripe's HTTP status and error type but never its text. Without it, a failure like this can't be diagnosed from Podster's side.

### 2. Stripe's hosted pages need a person

The brief has the script enter Stripe's published test card, ACH and identity values into Stripe's hosted Checkout and onboarding pages on deployed staging. This run's agent doesn't type card, bank-account or identity numbers into payment pages on a deployed site, test values included. The funded tests need a person at the browser for those steps, or a run against a local stack. Finding 1 blocks them first in any case.

## Notes

- **First pass:** org `org_6d3172fdbc254dc59403c2cf1a7f0986`, room `ws_b5fb91d3849a458ab408bba63618351f`. It stopped when the script made a task offered to its own requester without a reviewer (422 `self_sign_off`, correct behaviour). Its PT-02 checks up to the operator's approvals passed, including the payee's 403 before approval.
- **Second pass:** org `org_245bf7ea7cce416490717aad232b20f4`, room `ws_9b0218af269d453db1feb3a6ec575fa1`. It reused the same people. Its "payee before approval" line read 502 only because the payee was still approved from the first pass. The first pass's 403 is the result that counts.
- **Clean-up:**
  - The three budgets were removed (200 each).
  - The operator cleared the payer's and payee's flags (`pilot_ended`, 200 each).
  - The agent was disconnected (200).
  - The payer deleted both rooms (200 `deleted`).
  - The operators' queue read 0 afterwards.
  - The two test organizations were left, as earlier runs leave theirs.
  - Stripe holds no connected account from this run. The sandbox's one Checkout Session predates P10 (the spike's).

## Not covered

PT-01, PT-03, PT-08, PT-09, PT-10 and PT-11 are not covered. So are PT-04's convergence on a real object, PT-07's `self_review` and `release_not_reviewed`, PT-12 on the funded flow, PT-13's one-session, one-transfer, one-refund checks, the coordinator half of PT-06, and the "no secret" case of PT-05. The web UI wasn't exercised: this run was API-only.

## Second run

**Bottom line: P10 still isn't met.** Account creation now works, but Stripe refuses the onboarding link: `POST /v1/account_links` answers 403 `more_permissions_required` to the restricted test key, so Podster answers 502 `provider_unavailable` ([finding 3](#3-the-test-key-cant-make-account-links)). The payee never reaches Stripe's onboarding page and never becomes ready, so nothing could be funded. The funded tests (PT-01, PT-03, PT-08, PT-09, PT-10 and the funded parts of PT-04, PT-07, PT-12 and PT-13) are not covered again. The run waited 30 minutes for the key's permission to change, then stopped and cleaned up. Everything that needs no money passed again, with fresh people.

- **Date:** 2026-12-05, 17:05 to 17:50 UTC.
- **Staging:** `gateway-staging.podster.dev`, `PAID_TASKS` on, deployed at `c5bf5f69` or later.
- **Stripe:** the restricted test key, through Podster's own routes. One read-only call with the test key (listing connected accounts) checked what Stripe holds. No Stripe setting, secret or cloud resource was touched. The coordinator separately confirmed the refusal with a safe probe: `POST /v1/account_links` gives 403 `more_permissions_required`, and Login Links is already allowed.
- **People:** staging's fixed test operator, a payer and a **fresh** payee, as run 1's finding 1 asked. Staging's test sign-up had reached its cap of 40 people a day (other sessions' runs), so this run had no separate unapproved person and no second payer. The payee, before approval, stood in for the unapproved person. One MCP agent was made under the payer.
- **Browser:** the in-app Browser pane was already signed in to `app-staging.podster.dev` as the owner. A test person's cookie can't replace that session, and the run didn't act in it. The plan was to drive Podster through the API as the test people and open only Stripe's hosted pages in the pane, through a localhost redirect, so no Stripe URL reached a transcript or log. No Stripe page was ever opened, because no onboarding link was made.
- **Script:** one-off scripts on `e2e/lib.mjs`, with `wrangler tail` on both Workers and read-only D1 queries. They aren't committed. Their output carried IDs, states and codes only.

### Results

| Test | Result | IDs and what was seen |
| --- | --- | --- |
| PT-01 Full cycle | **NOT COVERED** | Blocked by finding 3. |
| PT-02 Payee not approved, or approved but not ready | **PASS** for its required results; finding 3 found here | Payee `per_e2e_4a4d9e26b8eb4d198f062cf8be7a69cc` before approval: `GET /v1/me/payouts` 200 `payouts_approved=false`, `readiness=none`; onboarding 403 `not_allowed`; checkout on their task 409 `payee_not_ready`. A non-operator got 404 on the queue and on a flag route. An operator setting their own flag got 403 `not_allowed`. The operator approved the payer `per_e2e_4586617d4aac45efa405d2289148da1a` and the payee (200 each). Budgets were set on five tasks, all `card` (for example `pay_39258c912be04df7a800f88a933fcd8f` on `tsk_7496cc434cf94ac089984f7249c5a606`). Readiness: `switched_on=true`, `payee_ready=false`. Checkout: 409 `payee_not_ready`. After approval, onboarding **made the account**: `acct_1UjMW7R6tKhZU1Ph`, indexed in `stripe_object_index` (kind `account`), with readiness now `pending`. Stripe shows it with the controller properties section 2.1 asks for: Express dashboard, application pays fees and losses, Stripe collects requirements, `transfers` requested (inactive). Run 1's finding 1 is fixed. The Account Link then failed on every try: 502 `provider_unavailable`, 11 times from 17:12:59 to 17:48:12 UTC (finding 3). |
| PT-03 Readiness lost or approval revoked after funding | **NOT COVERED** | Needs a funded record. |
| PT-04 Duplicate, out-of-order, missing deliveries | **PARTIAL PASS**: account convergence passed; payments not covered | On the real connected account `acct_1UjMW7R6tKhZU1Ph`: four Connect-signed `account.updated` deliveries (one, the same again, an older one, the first again) all answered 200, and the API logged `stripe.nudge` `marked_due` for each. The payee's readiness read `pending` before and after: the same final state, from Podster's own re-read. A platform-signed delivery naming the account also answered 200, recorded as seen, as in run 1. Payment-object convergence and the reconciliation of a missing delivery need a funded record. |
| PT-05 Bad signature, stale, no secret, oversized | **PASS** (the "no secret" case not covered, as in run 1) | No signature, an all-zero `v1`, a wrong secret, 10 minutes stale and `v0` only: each 401 `invalid_signature`. 300 KiB: 413 `body_too_large`. A `livemode: true` event: 400 `invalid_payload`. The API's tail shows no nudge in that window. It saw six nudges in all, at 17:14: PT-04's five deliveries, and one a few seconds earlier, most likely Stripe's own `account.updated` for the new account (its event ID wasn't matched against Stripe). |
| PT-06 Agent credential on every payment route | **PASS** (the coordinator case not covered) | Agent `agt_839e63d7127a48a4a53f69c4ad0501f8`, a room member. None of its 63 tools reaches a payment route. `get_task` gave `payment` with exactly `funded, paid`. Its bearer token on 16 routes (run 1's 12, plus the Express Dashboard link, operator confirm, operator refund and operator resume), under `/api` and at the root, got 401 or 404 on all 32 calls. The record was unchanged. |
| PT-07 `self_payment`, `self_review`, `release_not_reviewed` | **PARTIAL**: `self_payment` PASS; the other two NOT COVERED | `tsk_9106c4af20f34a739d190c638e53e51e`, offered to the payer (`pay_3ccc8158c9cb4a63ba2620cbf181509d`): checkout 403 `self_payment`. |
| PT-08 Refund before release; cancel after funding | **NOT COVERED** | Needs a funded record. Planned: the payer's cancel before acceptance, and the payer's refund refused after acceptance. |
| PT-09 Transfer fails | **NOT COVERED** | Needs a funded, released record. It would also need a test account Stripe refuses transfers to, which this run couldn't arrange without changing Stripe. |
| PT-10 A test dispute before and after release | **NOT COVERED** | Needs a funding with Stripe's dispute test card. "After release" can't be produced on staging in any case: the test card's dispute arrives at once, before any release. |
| PT-11 Kill switch off mid-flight; live key set | **NOT COVERED** on staging | As in run 1: CI covers it. |
| PT-12 Logs, events and inbox | **PARTIAL PASS**: only what ran | The tails held 1,220 API and 309 gateway events. Every log line was ID-only: `stripe.nudge` and `stripe.webhook` lines with event IDs and outcomes, and the reconcile and hostname lines. A scan for emails, URLs, `stripe.com`, amounts, `whsec_`, `rk_test_`, bearer and cookie found nothing. The API had no exceptions. The gateway had two "Network connection lost" exceptions at 17:22:50 on `/api/orgs` and `/api/v1/workspaces/cards`, when none of this run's scripts were running. The onboarding failure itself left no log line (finding 3). The funded flow wasn't exercised. |
| PT-13 Retried commands with the same key | **NOT COVERED** for its required result | A budget change sent twice with one key answered once (version 1 to 2). One session, one transfer and one refund need funding. |

**ACH over $1,000 ([ruling 43](spec/RULINGS.md#ruling-43)): NOT COVERED on staging.** The pilot's largest budget is $500 (`MAX_BUDGET_MINOR`). A budget of 50,000 cents was taken (`card`); 50,001 and 100,001 cents were refused 429 `paid_tasks_limit`. No record on staging can reach the ACH path. It needs a local stack with a raised cap, or a decision to raise staging's.

**Sweeps (7-, 14- and 30-day): NOT COVERED.** Podster makes Checkout Sessions without a Stripe customer, and test clocks attach to customers, so no test clock reaches them on staging.

### 3. The test key can't make Account Links

`POST /v1/me/payouts/onboarding` for the approved, fresh payee made the connected account (run 1's finding 1 no longer happens), then failed at `POST /v1/account_links` (`onboard` in `apps/api/src/principal/payouts.rs`). Podster mapped Stripe's refusal to 502 `provider_unavailable`. The coordinator's probe shows the cause: the restricted test key needs Connect **Account Links** set to **Write**. This is a key setting, not a Podster bug. Podster's answer check accepts any `https://connect.stripe.com/` path, so a valid link would have passed.

**Next run:** once the owner sets Account Links to Write, the same payee can retry. The account exists and is reused, and the link call takes a fresh idempotency key each time, so Stripe has no saved refusal to replay. The payee's test session has been signed out, though, and test people can't sign in again, so a rerun needs a new payee (and a new account). Run 1's suggestion stands: an ID-only outcome log for onboarding failures (Stripe's HTTP status and error type, never its text) would have shown this from Podster's side.

**Before the funded steps, the Browser pane needs a session that isn't the owner's.** Either the owner signs out of `app-staging.podster.dev` in the pane, or, as planned here, Podster is driven through the API and only Stripe's pages are opened in the pane.

### Clean-up

- All six budgets were removed (200 each).
- The operator cleared the payer's and payee's flags (`pilot_ended`, 200 each).
- The agent was disconnected (200).
- Room `ws_2ee3f1523d3c4a98b254bd369385ee88` was deleted (200 `deleted`).
- The operators' queue read 0 afterwards.
- All three sessions were signed out.
- Organization `org_8ee99bd559734d5ab11c05cb6b2fcb87` was left, as earlier runs leave theirs.
- Stripe keeps the test connected account `acct_1UjMW7R6tKhZU1Ph`, with nothing in it. Removing it would be a Stripe write outside Podster, so it was left for the owner.

## Third run

**Bottom line: P10 still isn't met.** Account Links now work: a fresh payee was onboarded by the owner on Stripe's hosted page and read `ready`. Checkout then failed on a Podster bug: Stripe's pinned API version refuses `payment_method_types` on Checkout Session create ([finding 4](#4-checkout-sent-a-parameter-the-pinned-api-version-refuses)), fixed by PR 1032. The three records it hit couldn't be retried ([finding 5](#5-a-refused-checkout-kept-its-stripe-key)), fixed by PR 1034, and couldn't be removed ([finding 6](#6-a-stuck-checkout-record-cant-be-removed)). Before the retry under PR 1034 could run, the test people's sessions had expired ([finding 7](#7-test-sessions-expire-before-a-gated-run-ends)). A fresh cast (run 3d) was set up at 06:34, but the owner wasn't at the browser for its payee's onboarding, and its sessions expired at about 08:34 with the payee still `pending`. No record was ever funded, so the funded tests (PT-01, PT-03, PT-08, PT-09, PT-10 and the funded parts of PT-04, PT-07, PT-12 and PT-13) are not covered again. Everything that needs no money passed again with fresh people.

- **Date:** 2026-12-06, 03:15 to 08:36 UTC.
- **Staging:** `gateway-staging.podster.dev`, `PAID_TASKS` on. From 04:20 at `61d03d7d` (PR 1032); from about 06:30 at `4513ccec` (PR 1034, room step 112), each deployed by the coordinator with every probe passing.
- **Stripe:** the restricted test key, through Podster's own routes. Read-only or no-object calls made with the test key directly: an empty `POST /v1/checkout/sessions` (400 `parameter_missing`, to show the permission is there; it makes nothing) and `GET /v1/account` (only whether the platform's business name and display name are set, and `charges_enabled`). No Stripe setting, secret or cloud resource was touched. No card, bank or identity value was typed by the agent: the owner did the hosted onboarding.
- **People:** staging's fixed test operator; run 3: a payer (`per_e2e_3dc0350434fb4750970b602149f76a07`), a fresh payee (`per_e2e_e6a798d6fd3a466ba4be531df4c2f241`) and a second payer (`per_e2e_63f6c427308e4926941d295e2cc07e19`); run 3d: a payer (`per_e2e_97afca0a89ff41ba8e5a020568edd33e`) and a payee (`per_e2e_2aa002edcc0d4a4c9d1a82d18af9c726`). Three more test sign-ups were spent by mistake (finding 7), and the fixed test operator signed up again (stable) for clean-up. One MCP agent was made under the payer.
- **Script:** run 2's one-off scripts on `e2e/lib.mjs`, with `wrangler tail` on both Workers and read-only D1 queries. Not committed. Output carried IDs, states and codes only. Stripe-hosted URLs went only to the coordinator, for the owner.

### Results

| Test | Result | IDs and what was seen |
| --- | --- | --- |
| PT-01 Full cycle | **NOT COVERED** | No record was funded: findings 4 to 7. |
| PT-02 Payee not approved, or approved but not ready | **PASS** | Room `ws_b4ed13170d29422d994a866ef59c651c`, org `org_24fb043c86c34cc4ab0564c7597f6475`. Payee before approval: `GET /v1/me/payouts` 200 `payouts_approved=false`, `readiness=none`; onboarding 403 `not_allowed`. A non-operator got 404 `not_found` on the queue and on a flag route; an operator setting their own flag got 403 `not_allowed`. The operator approved the payer and the payee (200 each). Budgets on five tasks, all `card` (for example `pay_662e86bbd8b84277aa4b1c5229494e06` on `tsk_8f92619981da4315b7b19bbc7085700a`). Checkout before the payee had an account: 409 `payee_not_ready`; readiness `switched_on=true`, `payee_ready=false`. After approval, onboarding answered 200 with a link on `connect.stripe.com` and made `acct_1UjVztJkvNPnfW17` (readiness `pending`); run 2's finding 3 is gone now that the key has Account Links write. The owner completed Stripe's hosted onboarding and the payee read **`ready` at 03:24:51 UTC**, from Podster's own re-read after Stripe's `account.updated` deliveries. A fourth funding in a day (`pay_27e34dcab69a4bb280846c81dbdf11ce`) answered 429 `paid_tasks_limit` (see finding 5 on what was counted). Run 3d repeated the approvals and budgets (`pay_41fd2b9227b94784b828c2e0bdb86a96`, `pay_43eec7e1117a49d4ba48d4490d0a6e47`, `pay_fe96f9366d6143db8ddc441d4e74fd88`) and made `acct_1UjZ1fJDQR7YZght`. |
| PT-03 Readiness lost or approval revoked after funding | **NOT COVERED** | Needs a funded record. |
| PT-04 Duplicate, out-of-order, missing deliveries | **PARTIAL PASS**: account convergence passed; payments not covered | On `acct_1UjVztJkvNPnfW17`: four Connect-signed `account.updated` deliveries (one, the same again, an older one, the first again) answered 200 each; readiness read `pending` before and after. A platform-signed one naming the account answered 200. The API saw 11 nudges at 03:20–03:24 (202 each), including Stripe's own deliveries as the owner onboarded, and readiness converged to `ready`. Payment-object convergence and a missing delivery need a funded record. |
| PT-05 Bad signature, stale, no secret, oversized | **PASS** (the "no secret" case not covered, as before) | At 03:20 UTC: no signature, an all-zero `v1`, a wrong secret, 10 minutes stale and `v0` only: 401 `invalid_signature` each; 300 KiB 413 `body_too_large`; `livemode: true` 400 `invalid_payload`. The API's tail shows no nudge in that window; its first nudge is at 03:20:45, from PT-04. |
| PT-06 Agent credential on every payment route | **PASS** (the coordinator case not covered) | Agent `agt_fc523530071943e7b18047f9aaff2659`, a room member. None of its 72 tools reaches a payment route. `get_task` gave `payment` with exactly `funded, paid`. Its bearer token on run 2's 16 routes, under `/api` and at the root: 401 or 404 on all 32 calls. The record was unchanged (version 2, `budgeted`). |
| PT-07 `self_payment`, `self_review`, `release_not_reviewed` | **PARTIAL**: `self_payment` PASS; the other two NOT COVERED | `tsk_a6f00c42c5d946f486e4e08e15b45c4c`, offered to the payer (`pay_74f85ae6615e4cb59e346cb7bc5d5a8b`): checkout 403 `self_payment`. The `self_review` case (the payee's own agent as reviewer) was scripted but needs a funded record. |
| PT-08 Refund before release; cancel after funding | **NOT COVERED** | Needs a funded record. |
| PT-09 Transfer fails | **NOT COVERED** | Needs a funded, released record, and a test account Stripe refuses transfers to. |
| PT-10 A test dispute before and after release | **NOT COVERED** | Needs a funding with the dispute test card. |
| PT-11 Kill switch off mid-flight; live key set | **NOT COVERED** on staging | As before: CI covers it. |
| PT-12 Logs, events and inbox | **PARTIAL PASS**: only what ran | The tails held 11,157 API and 2,890 gateway events from 03:15 to 08:35 UTC. Every log line was ID-only: `stripe.webhook`, `stripe.nudge`, `stripe.failed` (endpoint, failure kind, HTTP status, Stripe's error type and code, payment and room IDs), `provider.delivery`, `workspace.slot_released` and the reconcile lines. A scan for emails, URLs, `stripe.com`, amounts, `whsec_`, `rk_test_`, bearer and cookie found nothing. No exceptions. The new `stripe.failed` line is what let findings 4 and 5 be diagnosed from Podster's side. |
| PT-13 Retried commands with the same key | **NOT COVERED** for its required result | A budget change sent twice with one key answered once (version 1 to 2). One session, one transfer and one refund need funding. |

**ACH over $1,000 and the sweeps: NOT COVERED,** for run 2's reasons: 50,000 cents was taken, 50,001 and 100,001 were refused 429 `paid_tasks_limit`.

### 4. Checkout sent a parameter the pinned API version refuses

With the payee ready, checkout on `pay_662e86bbd8b84277aa4b1c5229494e06` (03:25:09 UTC), `pay_dc061ffc88724d2bbabde42628d8c111` (03:25:12) and `pay_b323d3539e8443a6bb427f7d908270df` (03:25:15) each answered 502 `provider_unavailable`. The API logged `stripe.failed` for `checkout.sessions.create` with status 400 and type `invalid_request_error`, no code. The test key may create Checkout Sessions (an empty create answered 400 `parameter_missing`), and the platform's name is set. The coordinator found the cause: Stripe's pinned API version `2026-11-18.endive` no longer takes `payment_method_types` on Checkout Session create and wants `allowed_payment_method_types` (`checkout_session_fields` in `crates/egress/src/stripe.rs`). **A Podster bug found by P10,** fixed by PR 1032 and deployed at `61d03d7d`. The recorded Stripe fake in CI accepted the old field, so no test could catch it.

### 5. A refused checkout kept its Stripe key

After PR 1032 was deployed, the same three records were retried at 04:22:39 to 04:22:47 UTC. Each answered 502 again, now with `stripe.failed` `failure=idempotency`, status 400, type `idempotency_error`. The record's attempt stayed at 1, so the retry reused the key `podster:pay_…:checkout_1` with a different body, and Stripe refuses a key reused with other parameters for 24 hours. A record whose Checkout Session was refused had no way to a new attempt or key. The three records also stayed `checkout_open` and counted toward the payer's 3 fundings a day and the payee's 3 open reservations: a fourth funding by the payer, and three fundings by a second payer to the same payee (`pay_3d7fead96c9948e88dbbdb0a8f01d4bb`, `pay_95fd15ae4b9041388092e2d71f88d071`, `pay_f5d8e869bec741b48e44d8bd28302271`, about 04:31 UTC), all answered 429 `paid_tasks_limit`. **A Podster bug found by P10,** fixed by PR 1034 (a definite Stripe refusal moves the checkout to a new attempt and key), deployed at `4513ccec`. It wasn't exercised on staging: see finding 7.

### 6. A stuck checkout record can't be removed

At about 04:36 UTC the payer removed the budget on each of the three stuck records (`DELETE …/payment` at its current version): **409 `payment_locked`** on all three, and each still read `checkout_open`. With no Checkout Session ever made, the payer couldn't remove the record, retry it (finding 5) or fund anything else to that payee. For the architect: whether a `checkout_open` record with no session should be removable by its payer, or should fall back to `budgeted` once the refusal is definite.

### 7. Test sessions expire before a gated run ends

The run waited about three hours for the two fixes. By 06:33 UTC, about three hours after sign-up, the test people's sessions had expired: the retry under PR 1034 answered 403 `not_allowed` on all three records, and so did the payer's own room and payment reads. Test people can't sign in again, so the room's owner, its ready payee and the second payer can't act. The script's sign-up helper (carried over from run 2) then signed up a replacement person under the same role, which spent three test sign-ups (`per_e2e_b09faaa3bdc74c80a4ff8c4a1395062d`, `per_e2e_524d975e9f7b4ec081c2eb0b3593c4d0`, `per_e2e_8474390989e141d8b477eb711d6d7c4c`) on people who changed nothing. The helper now refuses to sign up again. Run 3d's cast, signed up at 06:34, was refused 401 at 08:34, so a test session lasts about two hours. The fixed test operator's own session had also expired; its stable sign-up made it again for clean-up. **Not a product bug:** a run that waits on fixes or on the owner must finish its funded steps within about two hours of sign-up. A rerun should schedule the owner's two hosted steps (onboarding, then the three Checkouts) before signing anyone up, or use stable test sign-ups for the payer and payee as the operator does.

### Clean-up

- Nothing could be removed by a room's owner, whose sessions had expired (finding 7). What's left:
  - **Owed, operator view only:** room `ws_b4ed13170d29422d994a866ef59c651c` (org `org_24fb043c86c34cc4ab0564c7597f6475`) holds `pay_662e86bbd8b84277aa4b1c5229494e06`, `pay_dc061ffc88724d2bbabde42628d8c111` and `pay_b323d3539e8443a6bb427f7d908270df` in `checkout_open` with no Checkout Session; budgets `pay_27e34dcab69a4bb280846c81dbdf11ce`, `pay_74f85ae6615e4cb59e346cb7bc5d5a8b`, `pay_e1f1f557c4b04883839b9ddc4b93f1b5` and payer2's three are `budgeted`. Agent `agt_fc523530071943e7b18047f9aaff2659` stays connected. The operator cleared every flag this run set, for all five people (`pilot_ended`, 200 each), and the operators' queue read 0 afterwards.
  - Room `ws_c2929f54780f4114a6e034dfc14b80d0` (org `org_ad6b22aeb3b74f248e9e6adb014aa473`, run 3d) holds three `budgeted` records: `pay_41fd2b9227b94784b828c2e0bdb86a96`, `pay_43eec7e1117a49d4ba48d4490d0a6e47` and `pay_fe96f9366d6143db8ddc441d4e74fd88`. A `budgeted` record holds no money and no ledger place.
  - The organizations are left, as earlier runs leave theirs. All sessions are expired or signed out.
- Stripe keeps the test connected accounts `acct_1UjVztJkvNPnfW17` and `acct_1UjZ1fJDQR7YZght`, with nothing in them, left for the owner.
