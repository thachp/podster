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
