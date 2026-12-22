# Emailing operators when a finding appears

Status: **Accepted** for the answers in [ruling 123](RULINGS.md#ruling-123) (2026-12-17), and **built, switched off**: `OPERATOR_ALERTS` is unset on the API and the gateway in every environment. Switching it on anywhere, the sender address (`OPERATOR_ALERTS_FROM`) and allowing it on the email binding, and any deploy are the owner's. Written on 2026-12-16; line references are to `origin/main` at `82c0c4be`. Section 6 records where the build settled details this design left open.

Companions: [Worker version check](WORKER-VERSION-RECONCILE.md) (its question 4 owes this) · [ADR 0004](../adr/0004-email-sign-in.md) (the only email Podster sends today) · [Managed services](MANAGED-SERVICES.md) · [Staging settings](../staging.md).

## 1. What exists today

**One record, pulled only.** Every finding is a row in `takedown_finding` in the one `Moderation` Durable Object (`apps/api/src/reconcile.rs:71-73`), keyed by `(code, subject)`, with `detail`, `first_seen_at`, `last_seen_at` and `seen`. Every write goes through one function, `reconcile::record` (`reconcile.rs:194`), either directly or through `keep` (`:255`), which rooms and other objects reach at `POST /takedown-finding` (`moderation.rs:836`). Rows go away in five places: the 7-day prune of rows not seen again (`reconcile.rs:1305`), `release_setting_undecided`'s clear (`:1274`), the store reconcile's `untell` (`store_reconcile.rs:194`, `:513`) and the repository ceiling (`repo_ceiling.rs:105`, `:181`).

**What surfaces it:** only `GET /v1/moderation/takedown-findings` (`listTakedownFindings`, `releases.rs:592`, contract `openapi.yaml:1980`). It's operators only, at most 200 rows, and it answers 404 while `RELEASES` is off. Staging has `RELEASES` on. No web screen, no `apps/demo` screen, no email and no notification shows any finding. The codes below have no other operator surface. The only partial exception is `release_branch_unexpected`, which a room's own promotion also refuses with (`workspace/release_promotion.rs:324`).

**Email today:** only the gateway sends, and only sign-in links. It uses the staging-only `send_email` binding `EMAIL`, whose sole allowed sender is `sign-in@podster.dev` (`apps/gateway/wrangler.jsonc:79`), through `send` (`apps/gateway/src/email-sign-in.ts:79`). Its limits are fixed in code (`:17-20`): 1 a minute and 5 an hour per mailbox, 5 a minute and 30 a day per client, and 20 a minute and 100 a day across all clients, against a 3,000-a-month allowance (ADR 0004). A failed counter refuses. **There's no notification email** to build on, despite what the brief assumed. The API holds no email addresses. `OPERATORS` holds person IDs (`moderation.rs:176`, `crates/policy/src/moderation.rs:60`), and their addresses live only in the gateway's Better Auth `user` table.

**Not findings:** the managed-services spend ceiling refuses the request (`service_quota_exceeded`/`spend_ceiling`, `crates/core/src/app_services.rs:308`, `:326`) and records nothing for operators. F-2's billing alert is Cloudflare's own. The paid-task review queue already has its screen (`/moderation/payments`). Log-only codes such as `deleted_rooms_owing_failed` (`workspace/room_delete.rs:854`) aren't findings either. All of these are out of scope.

### Inventory, with the proposed tier

Tier **A** emails at once. Tier **B** goes in the hourly digest. Tier **—** stays pulled only. Section 2 defines the tiers.

| Code | Where it's told (file:line) | Tier |
| --- | --- | --- |
| `worker_version_differs` *(built in PR 1298, ruling 121)* | WORKER-VERSION-RECONCILE.md §3 | A |
| `worker_version_unread` *(built in PR 1298)* | same | B |
| `stop_key_differs`, `stop_key_without_stop` | `content_stop.rs:95`, `:85`, told at `reconcile.rs:1352` | A |
| `script_binding_foreign`, `script_binding_held` | `reconcile.rs:1177`, `:1188` (codes in `core/app_bindings.rs:51`, `:54`) | A |
| `release_branch_unexpected` | `workspace/release_branch_check.rs:31`, `:551` | A |
| `release_setting_undecided` | `reconcile.rs:1285` | A |
| `stripe_dispute_unrouted` | `stripe.rs:64`, `:699` | A |
| `repo_unpublish_held` | `repo_ceiling.rs:49`, `:184` | A |
| `findings_full` | `reconcile.rs:235` | A |
| `failures_full` | `reconcile.rs:524`, `:1224` | B |
| `repo_unpublish_stalled` | `repo_ceiling.rs:51`, `:195`, `workspace/repo_unpublish.rs:143` | B |
| `installation_unconfirmed` | `workspace/repo_unpublish.rs:45`, `:351` | B |
| `branch_rules_backfill_failing` *(F-6, [AGENT-TOKEN-RULESETS.md](AGENT-TOKEN-RULESETS.md), ruling 130)* | `workspace/branch_rules.rs` | B |
| `script_delete_failing`, `store_delete_failing`, `service_delete_failing` | `workspace/takedown.rs:802`, `:829`, `:858` | B |
| `release_bookkeeping_failing` | `workspace/takedown.rs:65`, `:782` | B |
| `storage_cap_unread` | `workspace/service_size.rs:479-488` | B |
| `storage_key_orphan` | `reconcile.rs:555`, `:808` | B |
| `app_label_taken` | `workspace/release_approval.rs:82`, `:700` | B |
| `host_refused` | `workspace/takedown.rs:792` | B |
| `hostname_notice_unanswered` | `hostname_claim.rs:623` | B |
| `custom_hostname_list_too_long` | `workspace/custom_hostname.rs:584` | B |
| `release_switch_notice_unanswered`, `…_misdirected` | `principal.rs:1127`, `:1130`, told at `:2118`, `:2161` | B |
| `entry_keeps_failing`, `script_keeps_failing` | `reconcile.rs:542-546` | B |
| `script_bindings_keep_unread` | `reconcile.rs:1236` | B |
| `store_orphan`, `store_made_gone`, `store_walk_unwhole` | `store_reconcile.rs:507`, `:235`, `:527` | B |
| `store_list_unread` | `store_reconcile.rs:585` | B |
| `entry_without_room`, `script_without_room`, `custom_entry_without_claim` | `reconcile.rs:599`/`:691`, `:1036`/`:1120`/`:1652`, `:835` | B |
| `script_delete_queued` | `workspace/takedown.rs:873` | — (routine, told for 7 days) |
| `store_id_settled`, `store_name_reappeared` | `store_reconcile.rs:451`, `:433` | — (informational) |
| `entry_foreign_name`, `script_foreign_name` | `reconcile.rs:811`, `:1032`/`:1649` | — (left alone by design) |
| `entry_unreadable` | `reconcile.rs:660` | — (the room rewrites it) |
| `entry_reads_failing`, `script_list_incomplete`, `script_bindings_unread` | `reconcile.rs:1368`, `:1425`, `:1465` | — (per pass; the `keeps_*` codes cover persistence) |
| `preview_script_list_incomplete`, `demo_script_list_incomplete` | `reconcile.rs:1521`, `:1594` | — |

Four built codes are missing from `listTakedownFindings`'s prose: `release_branch_unexpected`, `custom_hostname_list_too_long`, `preview_script_list_incomplete` and `demo_script_list_incomplete`. The build PR adds them, since it touches that prose anyway.

## 2. Proposal

**Switch: `OPERATOR_ALERTS`**, on only when it's exactly `true`, read by both the API and the gateway. It's unset everywhere. While it's off, nothing is decided, queued, called or sent, and findings behave exactly as today.

**The decision is pure core.** `crates/core/src/operator_alert.rs` holds:

- `tier(code) -> A | B | None`: the table above, as one `match`. Unknown codes get `None`, so a new code is silent until someone tiers it, and a test lists every code `record` can be given.
- `on_seen(tier, state: Option<AlertState>, now) -> Option<Send>`.
- `on_sweep(tier, state, finding: Option<Seen>, now) -> Option<Send>`, where `Send` is `Appeared | Reminder | Cleared`.

`AlertState` is `(appeared_sent_at, last_sent_at, cleared_at, flaps)`. Core has no I/O.

**Dedupe and cooldown, for each `(code, subject)`:**

1. **Appears:** Tier A queues `Appeared` at once. Tier B queues it for the next hourly digest.
2. **Reminder:** Tier A only, at most once in 24 hours, and only while the row was seen again within that 24 hours (`last_seen_at`). A finding that went quiet gets no reminder.
3. **Clears:** `Cleared` is sent for tier A when the row has been gone for at least 1 hour (12 passes), whichever path removed it. A row that was only pruned after 7 days unseen says so ("not seen for 7 days"). Tier B gets no clear email. The digest just stops listing it.
4. **Flaps:** a row that comes back within 24 hours of its last `Appeared` sends nothing at once. It bumps `flaps`, and the next reminder says "came back N times". So one key costs at most one `Appeared`, one `Reminder` and one `Cleared` a day.

**Where it's recorded: an outbox in the same transaction as the finding.** The Moderation object gains two tables, created with `CREATE TABLE IF NOT EXISTS` like the rest of its schema (`moderation.rs:783-788`):

- `operator_alert`: state keyed by `(code, subject)`.
- `operator_alert_outbox`: `seq`, `code`, `subject`, `detail`, `kind`, `tier`, `queued_at`, `claimed_until`, `tries`.

`record` writes the finding row, then runs `on_seen`, then writes the state row and any outbox row, all in one `transaction_sync`. Today `record` takes `&SqlStorage`, so it gains the `State`. Reminders and clears come from a sweep at the end of each 5-minute entries pass, which reads `takedown_finding` against `operator_alert` and writes state and outbox rows in one transaction. The sweep is what catches every delete path without changes to the five deleters. The outbox is capped at 500 rows. Past it, one `alerts_overflow` row counts what was dropped. Rows unclaimed for 7 days are dropped and counted in the same way.

**How it's sent: the gateway pulls, because it holds the addresses.** The pattern is the pairing sweep's (`apps/api/src/lib.rs:501`, `principal/pairing.rs:286-309`):

1. A new gateway cron, `*/5 * * * *`, sits beside the hourly one. `scheduled` branches on `event.cron` so the existing hourly sweeps stay hourly.
2. On each run, the gateway calls `POST /v1/operator-alerts/claim` under a new service assertion kind (`crates/assertion`, `verify_operator_alerts`, bound to the exact body). The API answers up to 50 outbox rows: all tier A rows, plus tier B rows only on the hourly run. It leases them for 10 minutes. It also answers the operator person IDs, **read from `OPERATORS` at that moment** in Rust. The gateway never decides who is an operator.
3. The gateway looks up each ID's address only where `emailVerified = 1`. It sends **one email per operator per run**, listing the rows, from a separate sender (question 2).
4. It calls `POST /v1/operator-alerts/ack` with the sent `seq`s, or with a failure code. Delivery is at least once, so a lost ack can resend one email. The lease keeps two runs apart.

**Email content: codes and IDs only.** The CLAUDE.md log rule applies to email too.

- The email subject line is "Podster: N operator findings", with no code or name in it.
- Each item in the body gives the kind, the code, the tier, `first_seen_at`, `last_seen_at`, `seen` and `flaps`.
- The `subject` is shown only when core classes it as an ID or a fixed name. That covers a room, organization or dispute ID, `namespace`, `serve-entries`, `RELEASES`, `d1`, `provisioning_installation`, `CONTENT_STORE_TOKEN` and the Workers' fixed names. Hostnames, labels, keys and script names are shown as `ref:` plus the first 12 hex characters of their SHA-256 (question 3). An operator matches that against `listTakedownFindings`.
- `detail` is shown only if it matches `[A-Za-z0-9_-]{1,64}`.
- There are no links, URIs, tokens, message bodies or amounts. The email ends with a fixed line saying to read `listTakedownFindings` for the full record.

**The gateway's own limits**, separate from sign-in's counters (`STRICT_COUNTER` names `operator-alert:*`):

- At most 1 email per operator per 5-minute run.
- At most 30 a day per operator, and 100 a day for the deployment.
- Past a limit, rows stay queued and go in the next allowed email.
- A failed counter refuses, as sign-in's does.

Logs carry `seq`, code and person ID only.

## 3. Contracts, migration, merge order, tests

- **Contracts, in one PR:** `openapi.yaml` gains the two service routes (as `/v1/pairing/sweep` is listed, `:2170`), a new finding code `operator_alerts_failing` (below) and the four missing codes in `listTakedownFindings`. There's no capability, no agent tool and no new event. It's a contracts PR, so it merges alone.
- **Migration:** none numbered. The two Moderation tables are additive `CREATE TABLE IF NOT EXISTS`, forward-only, so there's no room step and no D1 migration. The gateway needs no table.
- **Config:** `apps/gateway/wrangler.jsonc` gains the second cron, and a second address in `send_email.allowed_sender_addresses` if question 2 is accepted. Deploying it, and setting `OPERATOR_ALERTS`, are the owner's.
- **Order:**
  1. Core `operator_alert` with its tests.
  2. Contracts, the assertion kind, and the API tables, `record`, sweep and routes, in one PR because they share the contract.
  3. The gateway's cron, claim, send and ack.
  4. A security review, then the switch.
- **Tests:**
  - Core table tests for every tier and every transition: appear, re-seen, reminder at 24 hours and its absence after a quiet day, clear after 1 hour gone, prune clear, flap inside and outside 24 hours, and an unknown code.
  - An API spec with the switch off: zero outbox rows.
  - On: the finding and the outbox row commit together. A failpoint in the outbox write rolls back the finding row too.
  - Claim leasing, ack, 7-day drop and the 500-row overflow.
  - Every recipient comes from `OPERATORS` at claim time. A changed secret between queue and claim changes who receives.
  - A gateway spec with a fake `EMAIL` checks:
    - one email per operator;
    - unverified addresses skipped;
    - the limits;
    - a send that throws leaves rows unacked;
    - captured email bodies and logs never contain seeded hostnames, labels, version IDs or tokens.
  - Fake IDs are registered with `fakeIds(...)`, and `node e2e/test-timing-check.mjs` and `node e2e/fake-ids-check.mjs --self-test` both run.

## 4. Failure cases

- **The email provider is down or refuses:** the send throws, nothing is acked, and the rows are claimed again after the lease. After 12 failed runs in a row, the gateway's ack carries a failure code, and the API records the finding `operator_alerts_failing`. Its subject is `EMAIL`, with `refused` or `unavailable` in `detail`. It stays pulled only, since email is what failed. Rows still wait, up to 7 days.
- **`OPERATORS` is empty, or no operator has a verified address:** claim answers no recipients, or the gateway finds no address. Nothing is sent or acked, and the finding `operator_alerts_failing` is recorded with `no_recipients`. Rows wait and drop after 7 days, counted. Nobody else is ever emailed instead.
- **A finding flaps:** rule 4 above caps it at one `Appeared` a day per key. A Tier A kind stuck on and off across many subjects is bounded by one email per run per operator and the daily caps. `findings_full` itself is tier A, so a flood that fills the record is told.
- **A burst at switch-on:** see question 4.
- **The gateway cron doesn't run:** the outbox simply waits. Nothing on the API side depends on delivery. If the sweeps stop for over an hour (the switch off, or neither the entries pass nor a claim running), the next sweep seeds what it doesn't know silently: a tier A finding that appeared in the gap is told only as a count in that sweep's summary, never as its own `Appeared` (section 6).
- **One operator's sends keep failing:** after six failed sends of a row to that operator, their share of it is given up and `operator_alerts_failing` is recorded with `operator_gave_up`, and the claim takes rows tried fewer times first, so that operator's backlog never holds newer alerts back from the others (ruling 123's addendum).
- **The claim fails:** the gateway acks with `claim_failed`, which counts toward `operator_alerts_failing` as a provider failure does. If that ack fails too, it is only logged.

## 5. Questions for the architect

1. **API decides, gateway sends by pulling?** *Recommend yes.* The addresses already live in the gateway, the API stays private and needs no outbound binding, and the service-assertion pull is an existing pattern. The alternative is copying operator addresses into the API, which would be a second store of personal data, with its own `send_email` binding.
2. **A separate sender, `alerts@podster.dev`?** *Recommend yes.* It keeps sign-in's reputation and counters apart. The domain is already onboarded, so it's one address added to the binding, in config the owner deploys. Reusing `sign-in@` needs no binding change, but it mixes the two.
3. **Hash name-like subjects in email?** *Recommend yes,* as `ref:` plus 12 hex characters. Custom hostnames and labels are owner-chosen names that point at app content, and an inbox is a weaker store than the operator-only read. The cost is a lookup in `listTakedownFindings` before acting.
4. **What happens to open findings when the switch first goes on?** *Recommend: seed `operator_alert` from the current rows without sending, then send one summary email with counts by code.* Otherwise up to 1,000 existing rows would each queue an `Appeared`.

## 6. As built

Where the build settled what the design above left open. The ruling's answers are in [ruling 123](RULINGS.md#ruling-123).

- **Where it lives.** Core: `crates/core/src/operator_alert.rs` (tiers, `on_seen`, `on_sweep`, `seed`, `forget`, what an email may show, when a failure is told). API: `apps/api/src/operator_alerts.rs` and its tables in the `Moderation` object. Gateway: `apps/gateway/src/operator-alerts.ts`. Assertion: `podster_assertion::verify_operator_alerts`, with a `route` claim (`claim` or `ack`) beside the body's SHA-256.
- **One transaction.** While the switch is on, `reconcile::record` writes the finding, the key's state and any outbox row inside one `transactionSync`, or inside the transaction it is already in. A failed outbox write rolls the finding back.
- **The sweep runs at each claim too,** not only at the end of each 5-minute entries pass, since that pass runs only while a content provider is configured, and Stripe disputes, release switch notices and other findings arrive without one.
- **Seeding.** The record is seeded (Q4) on the first sweep with the switch on, and again whenever the last sweep is over an hour old, which covers the switch going off and on. Only keys the alert state doesn't know are seeded; each code's count is one `summary` row. While the record isn't seeded or swept recently, a new finding's write queues nothing and the next sweep counts it in the summary: **a tier A finding that appeared during such a gap shows only as a count in the summary,** not as its own `Appeared` with its subject. Its reminders and its clear follow as for any key.
- **Keys.** A key's state also keeps when its row was first found gone, when it closed, when its last `Cleared` went, and its last seen time. A closed key is forgotten a day after it closed, its `Appeared` and its `Cleared`.
- **Delivery to each operator.** An outbox row goes once every current operator has it, or has had their share given up: the ack names, for each operator, the rows they got, or no longer need because they have no verified address (`done`), and the rows whose send to them failed (`failed`). After six failed sends of a row to one operator, that operator's share is given up and `operator_alerts_failing` is recorded with `operator_gave_up`, and the claim takes rows tried fewer times first, so one stuck operator never holds newer alerts back from the others (ruling 123's addendum). One operator over a limit still gets the row on a later run, and a row isn't sent twice to the one who got it. If no operator has a verified address, nothing is acked and the rows wait. An ack's outcome for an operator counts only against their own live lease on the row, once; `sent` is capped at the number of operators whose rows the ack settled, and any `failed` entry blocks the reset, whatever `failure` says. The claim orders by tier, then tries, then seq, so a tried tier A row never waits behind fresh tier B rows on the digest.
- **Failures.** The gateway reports each failed run; the API counts them and records `operator_alerts_failing` from the twelfth `refused`, `unavailable` or `claim_failed` run in a row, and at once for `no_recipients` and `no_sender`. A failed claim is acked with `claim_failed`; an ack that fails too is only logged. The ack carries `sent`, how many emails the run sent, and only a run with no failure that emailed someone resets the count and takes the finding away: done-marks for operators with no verified address aren't a send. A send that threw with a provider code is `refused`; anything else is `unavailable`.
- **Limits.** One email per operator per run, and at most one a minute; 30 a day per operator and 100 a day for the deployment, on `STRICT_COUNTER` objects named `operator-alert:all` and `operator-alert:person:<id>`. The deployment's slot is taken first, then the operator's. A slot taken for an email that isn't sent, because the operator's own limit refused or the send failed, is given back through the counter's `giveBack`, never below zero; a give-back that fails keeps the slot, which only sends less. A give-back can land in a minute, or a day, after the one the slot was taken in, which at most lets one more email past that minute's or that day's cap; that is accepted. Only counters named `operator-alert:` give a slot back: `giveBack` does nothing on sign-in's or any other counter. A counter that fails to take refuses.
- **The two crons.** The gateway's `*/5 * * * *` runs tier A alone. Its existing hourly `17 * * * *` also runs the digest, tier A and B.
- **Content.** The API renders each row (subject, detail) before it leaves the object, and the gateway checks every field again against the same shapes and leaves out a row that fails. A `summary` or `overflow` row has no subject. The email has no link. An ID is shown as it is only up to 64 characters in all, the length the gateway's check allows; a longer one is hashed like a name.


- **No replay record for the assertion.** The `operator_alerts` assertion's `jti` isn't stored, as the pairing sweep's isn't. It lives 60 seconds and is bound to its route and the exact body. A replayed claim only leases rows again, and the lease keeps two runs apart. A replayed ack finds nothing to count: each claim gives every operator a row is owed to a lease of their own (`operator_alert_lease`), and an ack's `done` or `failed` entry for an operator counts only against that operator's live lease on that row, while they don't already have it, and spends the lease. Seqs and operators named twice in one ack count once (ruling 123's addendum).
- **A forward check of the codes.** `packages/contracts/finding-codes.mjs` reads every call site that gives the record a code and fails if a code isn't in core's `CODES`, tiered or pulled only.
