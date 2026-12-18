# Closing a report without action

Status: **Accepted** by [ruling 125](RULINGS.md#ruling-125) (2026-12-18), with the four answers in section 4 as recommended. A short design, written 2026-12-18, for the follow-up [ruling 120](RULINGS.md#ruling-120) names: "Until reports get a way to close (such as an operator's 'close report', which would be a contract change), app reports and unacted room reports are kept with no limit". Sections 2 and 3 are built (2026-12-18: the API, `crates/core` and `crates/policy`, the contract and the web's close control on the operators' Reports page). Line references are to `origin/main` at `93ecb91c`.

Companions: [ruling 120](RULINGS.md#ruling-120) · [ruling 125](RULINGS.md#ruling-125) · [PRODUCT.md decisions 158 and 160](PRODUCT.md#decisions-needed) · [Access control](ACCESS-CONTROL.md) · [Architecture](ARCHITECTURE.md).

## 1. Today

- **Filing.** A signed-in person files `POST /v1/reports` about a public room (`apps/api/src/moderation.rs:229`) or, while release is on, `POST /v1/app-reports` about an app's host (`:311`). Agents are refused by kind. Both count against one limit of 10 a day (`crates/policy/src/moderation.rs:90`) and are kept by the one `Moderation` Durable Object in `report` or `app_report` (schema `:37-49`, `keep_report` `:1087`), sharing one `seq` order and the `rpt_` ID prefix. The reporter's answer is `{ id, created_at }`, and no route lets a reporter read a report back.
- **Listing.** `GET /v1/moderation/reports` (`:378`, routed at `apps/api/src/lib.rs:745`) is operators only: `require_operator` (`:189`) checks the verified caller against `OPERATORS` in Rust (`is_operator`, `crates/policy/src/moderation.rs:55`). `list` (`:1190`) answers 50 a page, newest first, with no state: open and acted-on reports look the same. The web page is `apps/web/app/(shell)/moderation/page.tsx`; `apps/demo` has no operator Reports screen, only "Payments to check" (`apps/demo/index.html:5012`).
- **Acting.** On a room's report, `suspend-room` or `lift-room` by report (`:658`, `lib.rs:748`) finds the room from the report (`/report-room`, `:1028`) and records an `operator_action` row with `subject_kind = 'report'`, intent first and outcome after (`recorded_action`, `:574`). On an app's report, the web calls `/v1/moderation/app-hosts/{host}/suspend` (`apps/web/app/(shell)/moderation/operator-actions.tsx:131`), which records `subject_kind = 'app_host'` and the host (`apps/api/src/releases.rs:445`), never the report.
- **Retention.** `prune_kept` (`:1329`) treats a room's report as closed at its latest by-report action that ended `done`; `to_prune` (`crates/core/src/moderation_retention.rs:59`) then removes it after 400 days or past 10,000 rows. Three kinds are never pruned: **every app report** (no action names one, and `app_report` isn't in the pass at all), **room reports nobody acted on**, and room reports whose actions were refused or lost. Nor does deleting or erasing a room touch its reports: no code deletes from `report` or `app_report`. So the reporter's ID and free-text note stay with no limit beyond the daily 10 per person.

## 2. Proposal

**One operator command, `POST /v1/moderation/reports/{report}/close`, `{ reason }`** (`closeReport`), for a room's report or an app's.

- **Who.** Operators only, checked by `require_operator` in Rust in the API, as every moderation route is. The gateway only forwards it as a `person_only` operation; it decides nothing. An agent is refused by kind, even with a listed ID.
- **Reason.** A fixed code from a new list in `podster_policy::moderation`, `CloseReason`: `no_violation`, `duplicate`, `not_enough_information`, `handled_elsewhere`. No free text, and `reason_of`-style closed bodies refuse any other key. The code is for operators; nothing shows it to the reporter or the room.
- **Where it's decided.** One transaction in the `Moderation` object: find the report in either table (unknown, malformed or pruned: `not_found`), decide from current rows with a pure `podster_core::moderation_retention::may_close(closure)`, then insert an `operator_action` row `{ subject_kind: 'report', subject: rpt_…, action: 'close', reason, outcome: 'done', at, ended_at }`. The close touches no other object, so there is no intent/outcome pair, no `pending` row and no lost outcome.
- **Becoming prunable.** A report's closure becomes "the latest `done` operator action naming it, by-report suspend or lift, or close", for both tables. `prune_kept` gains an `app_report` pass (reports, then app reports, then actions, each at most `PRUNE_BATCH`), and `ACTION_MAY_GO` (`:1364`) keeps an action while the report it names is still in **either** table. `to_prune` itself doesn't change: the 400 days and the 10,000 cap apply per table, and an open report is still never removed.
- **After closing.** Suspend-room and lift-room by report still work on a closed room report, since a lift must always be possible; a later `done` action moves the closing time later. Closing doesn't reopen and there is no reopen command (question 2). App-host actions are unchanged.
- **Queue.** Each listed report gains `closed_at` (number or null) and `closed_by`, `close` or `action` or null: when and how it closed, nothing more. The operator's ID and the close reason are never returned (ruling 125); they stay in the `operator_action` audit row. Nothing else in the queue changes, and with release off the shape is M4's plus these two fields.
- **No bulk close** (question 3). One report per request.
- **Audit and logs.** The `operator_action` row is the audit: IDs and codes only. No room event, since a report isn't room data and the room never learned of it. A refusal logs nothing; an internal failure logs `moderation: close failed: code=…` with no report text, note, handle or host.
- **The reporter sees nothing new.** No notification, no read and no change to their answer. A closed report still counts toward their 10 a day while inside the window.

## 3. Contracts, tests and failure cases

**Contracts, merged alone.** `packages/contracts/openapi.yaml`: the new path beside `suspendRoomByReport` (`:104`), a `CloseReportReason` schema beside `OperatorReason` (`:2670`), and `listReports` (`:102`) gaining `closed_at` and `closed_by`. `capabilities.yaml`: `closeReport` under `person_only` beside `listReports` (`:310`). **No migration:** the `Moderation` object has no step list, its schema is `CREATE TABLE IF NOT EXISTS`, and a close is a row in the existing `operator_action` table, whose `reason` is `TEXT`.

| Case | Answer |
| --- | --- |
| Close twice | `409 report_closed`, no new row. The web shows "Already closed", which also covers a retry after a lost answer. |
| Close after a `done` suspend or lift by report | `409 report_closed`: ruling 120 already counts it closed. |
| Close after a refused or lost (`pending`, `unknown`) action | Allowed: the report is still open. |
| Close a report on a deleted, erased, private or renamed room | Allowed, the same as any other: the close reads only the report. |
| Close a pruned or unknown report, or an ID without `rpt_` | `404 not_found`. |
| Not an operator, an agent, a bad reason or an extra key | `403 not_allowed` before any read; `400 invalid_argument`. |

**Tests.** Core: `may_close` for open, closed by close, closed by action, refused-only and lost-only. API spec (`apps/api/test/`, beside `moderation-retention.spec.ts` and `app-reports.spec.ts`): every row of the table; a closed app report pruned at 400 days and over the cap, an open one never; an action naming a kept app report not pruned, and pruned in the same or a later pass once its report goes; `listReports` shows `closed_at` with release off and on; the close and refusals log no note, handle or host. Contracts `npm test`, and `node e2e/test-timing-check.mjs`. Web: the button, its confirm and "Already closed".

## 4. Answers (ruling 125)

The architect accepted all four as recommended in [ruling 125](RULINGS.md#ruling-125), 2026-12-18:

1. **App reports close too: yes.** They are the larger unbounded set, since no action ever names one; leaving them out would leave ruling 120's gap open.
2. **A reopen command: no.** A person can file again, and an operator can still act by report on a closed room report. A reopen would mean a new state and a new way for a pruned row to matter.
3. **Bulk close: no, for now.** At 10 reports a day per person the queue stays small, and one at a time keeps each close a deliberate, audited choice. Revisit with a measured backlog.
4. **Demo first: yes.** A design agent adds an operator Reports screen with "Close without action" and the reason choice to `apps/demo` (PR 1305, spec-reviewed clean), since the demo had no Reports screen and is the UI source of truth. The server and contract are built in parallel and merge first.

Clarification in the ruling: the report list shows only when and how a report closed (`close` or `action`), never the operator's ID or the reason, which stay in the `operator_action` audit.
