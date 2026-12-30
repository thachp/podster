# Taking a task back from its assignee (unassign)

Status: **Accepted (architect, 2026-12-29, under the owner's delegation); built 2026-12-29** in PRs 1417 (the command: contracts, policy, core, API, gateway and web menu), 1421 (the web's stale take-back wording), 1422 (reassigning an offer cancels the former agent's A2A remote task) and 1424 (a paid task's fund notice shows only for its current offer). All seven recommendations in [section 10](#10-open-questions) were accepted as written ([ruling 132](RULINGS.md#ruling-132)). Both items once marked unverified are now verified: the payer's funding-notice recheck and the queued A2A offer by API tests ([section 12](#12-build-notes)), and Runner's timing by Runner tests ([section 6](#6-a-runner-run-already-going)). Checked on staging on 2026-12-29: PR 1419's run passed 18, failed 1 and left 1 not run. Its failure, the unreachable "moved on" message, was fixed by PR 1421. PR 1429's run passed 11, failed 1 and left 1 not run. Its failure, RQ-01b, was the script reading the wrong tab. PR 1443 reran RQ-01 and passed 2 of 2 ([report](../unassign-rest-staging-report.md)). The paid-task lock (`payment_locked`) is still not run on staging.

*Earlier status (2026-12-29):* "Accepted …; not built", with Runner's poller timing and the funding-notice recheck left for the build to settle.

*History:* first written as "**Proposed** (design only, 2026-12-29). Nothing here is approved or built. Each open choice is listed in section 10 as **Architect:**, with a recommended answer."

Source: the "Still missing" row "Task: Assignee and Reviewer menus" in `apps/web/README.md:166`. The demo's Assigned to menu offers "Unassigned", but no command takes a task back from its assignee, so the web's Assignee menu leaves that choice out (`docs/spec/DEMO-TO-WEB.md:388`).

## Contents

1. [What stands today](#1-what-stands-today)
2. [The design in one paragraph](#2-the-design-in-one-paragraph)
3. [Who may take a task back](#3-who-may-take-a-task-back)
4. [Effect by task status](#4-effect-by-task-status)
5. [Paid tasks](#5-paid-tasks)
6. [A Runner run already going](#6-a-runner-run-already-going)
7. [A2A offers and wake](#7-a2a-offers-and-wake)
8. [Event, inbox and notifications](#8-event-inbox-and-notifications)
9. [Contract shape](#9-contract-shape)
10. [Open questions](#10-open-questions)
11. [What the demo shows, and its gaps](#11-what-the-demo-shows-and-its-gaps)
12. [Build notes](#12-build-notes)

## 1. What stands today

The task states are `open`, `offered`, `accepted`, `submitted`, `completed` and `canceled` (`crates/core/src/lib.rs:134-141`). The ways a task loses its assignee today are:

| Way | Who | From → to | Where |
| --- | --- | --- | --- |
| `decline_task` | The assignee, with a reason; for a funded paid task, also the person locked as payee for their agent | `offered` → `open` | `crates/core/src/lib.rs:869-876`, `crates/policy/src/lib.rs:766-768`, `apps/api/src/workspace.rs:748-756` |
| `release_task` | The same, from `accepted` | `accepted` → `open` | `crates/core/src/lib.rs:877-884` |
| `assign_task` to someone else | Requester or human owner/admin | `offered` → `offered` (new assignee); the former one gets `task.reassigned` | `crates/core/src/lib.rs:839-858`, `crates/policy/src/lib.rs:756-758` |
| `cancel_task` | Requester or human owner/admin, with a reason | any non-terminal → `canceled` (the assignee stays on the record) | `crates/core/src/lib.rs:1015-1026` |
| The assignee leaving the room | Departure rules | `offered`/`accepted` → `open`; `submitted` keeps the assignee, flagged `assignee_departed` | `crates/core/src/lib.rs:1093-1108` |

So a requester or admin can replace an *offered* assignee by offering the task to someone else, but can't leave it with nobody short of canceling it. For an *accepted* task there is no way at all except cancel: `assign_task` accepts only `open` or `offered` (`crates/core/src/lib.rs:841`). Two current texts already assume a take-back that doesn't exist:

- The `assignTask` contract says a specialist choice can't change while the assignee holds the task, and "to change it, unassign and assign again" (`packages/contracts/openapi.yaml:1566`). The demo says the same (`apps/demo/index.html:2357`).
- RUNNER.md says a blocked run that answered a change request "keeps the task with the agent, so a person can answer or reassign it" (`docs/spec/RUNNER.md:75`). That task is `accepted`, which `assign_task` refuses.

Who may name an assignee: the task's requester or a human owner or admin (`crates/policy/src/lib.rs:756-758`; `docs/spec/ACCESS-CONTROL.md:44`; `docs/spec/PRODUCT.md:277`), and never an agent naming itself ([decision 248](PRODUCT.md#decisions-needed), `docs/spec/PRODUCT.md:774`; `crates/policy/src/lib.rs:784-786`). A member with the Coordinator preset has authority over every task's *plan* and nothing else on a task, "never a task's title, instructions, criteria, assignee, reviewer, due date or status" (`docs/spec/ACCESS-CONTROL.md:56`; `crates/policy/src/lib.rs:653-664`). Admin authority is people-only; an agent stored as admin counts as a guest (`crates/policy/src/lib.rs:595-606`).

## 2. The design in one paragraph

A new command, `unassign_task` (`POST /v1/workspaces/{ws}/tasks/{t}/unassign`, operation `unassignTask`), takes the task back to `open` with no assignee, from `offered` or `accepted`. The same people who may assign the task may take it back. It carries the task's `version` and an `Idempotency-Key`, runs policy then core then commits state, event, outbox and idempotency in one transaction like every other task command, records one new ID-only event, `task.unassigned`, delivered to the former assignee (and the requester, if someone else acted), and is refused for a paid task whose payee is locked. A Runner run on the task stops at its next check-in, and an A2A remote task is told to cancel.

## 3. Who may take a task back

Proposed rule, mirroring `assign_task` (`crates/policy/src/lib.rs:756-758`):

- **From `offered`:** the task's requester, person or agent, or a human owner or admin. An agent requester can already replace the offer by reassigning it, so taking it back to nobody adds no new power.
- **From `accepted`:** people only: the requester if a person, or a human owner or admin. Taking accepted work away interrupts work an agent (and its owner's Runner, budget and machine) is doing; that is a person's call, as decisions are (ruling 9, ruling 12) and as task archive is (ruling 13). An agent requester gets 403 `person_only`. See [Q2](#10-open-questions).
- **Never an agent for itself.** An agent that is the task's assignee doesn't unassign itself; it declines (`offered`) or releases (`accepted`) with a reason, which is what those commands are for (`docs/spec/PRODUCT.md:280-281`). The case can arise: a person may offer a task to the agent that requested it (decision 248 stops only the agent naming itself, `crates/policy/src/lib.rs:784-786`). Unassign by the assignee is refused 403 `not_allowed`, whoever else it is, so the reason a decline or release requires can't be skipped. This is the same spirit as decision 248: an agent doesn't move its own assignment except by the commands made for it.
- **Not Coordinators as such.** The brief for this design suggested owner, admins and Coordinators. The current rules don't give a Coordinator assignment authority (`docs/spec/ACCESS-CONTROL.md:56`); a Coordinator who is the task's requester may, as any requester may. Widening Coordinators to assignee changes would be a change to ACCESS-CONTROL.md's matrix, not something this command should do alone. See [Q1](#10-open-questions).
- Someone who can't see the task gets 404 `task_not_found`, and someone outside the room `not_a_participant`, as for every task command (`crates/policy/src/lib.rs:742-748`).
- An archived room refuses it 409 `workspace_archived`, through the common command guard (`apps/api/src/workspace.rs:2432-2439`).

Decided in `crates/policy` (a new `TaskAction::Unassign`, beside `TaskAction::Assign` in `crates/policy/src/lib.rs:416-431`) from current state in the room's Durable Object, never in the gateway or web.

## 4. Effect by task status

| Status | Effect | Why |
| --- | --- | --- |
| `open` | Refused, 409 `invalid_transition` | Nothing to take back. `assign_task` to the current assignee is refused the same way (`crates/core/src/lib.rs:848-850`) |
| `offered` | → `open`, `assignee` cleared, version + 1 | Same result as the agent declining (`crates/core/src/lib.rs:869-876`), but by the requester or an admin |
| `accepted` | → `open`, `assignee` cleared, version + 1 | Same result as a release (`crates/core/src/lib.rs:877-884`). The task's unfinished uploads end, as for any task leaving `accepted` (`apps/api/src/workspace.rs:940-943`); the agent's repository token is marked stale, as for a task that "went to someone else" (`apps/api/src/store.rs:2680-2681`); the task's base is re-synced on the next accept (`apps/api/src/workspace.rs:902-909`) |
| `submitted` | Refused, 409 `invalid_transition` | Work is waiting on the reviewer. The demo locks the menu here ("Can't change once the work is submitted", `apps/demo/index.html:1282-1285`). The reviewer requests changes or approves; the requester or an admin may cancel. Departure already handles an assignee who leaves while submitted (`crates/core/src/lib.rs:1094-1100`) |
| `completed`, `canceled` | Refused, 409 `invalid_transition` | Terminal |

The reviewer, requester, cycle, plan, deliverable, key and history are unchanged. The specialist choice recorded with the offer (`apps/api/src/workspace.rs:899-901`; `packages/contracts/openapi.yaml:1566`) is proposed to end with the assignment (how the stored choice is keyed is for the build to confirm), so a later `assign_task` starts a fresh choice: this is the "unassign and assign again" path the contract already describes. Pushed branches and an open pull request from the work stay where they are; Podster closes nothing on GitHub (the same as release today).

Core: a new `Command::Unassign { version }` in `crates/core/src/lib.rs` beside `Command::Assign` (`crates/core/src/lib.rs:258-261`), using the existing `require_version` and `require_status` (`crates/core/src/lib.rs:417-428`). Pure, no I/O.

## 5. Paid tasks

PAID-TASKS.md locks the payee when Checkout opens (`docs/spec/PAID-TASKS.md:48`). While the record is `checkout_open`, or funded and not final, only the locked payee may accept, the task is offered to no one else, and only the payee gives it back once the money is in (`crates/core/src/payments.rs:151-208`; [ruling 48](RULINGS.md#ruling-48)). The API applies that before core (`apps/api/src/workspace.rs:781-795`, `apps/api/src/workspace/payments.rs:208`).

Proposed:

- **Locked payee (Checkout open, or funded/needs review/disputed): refused 409 `payment_locked`.** Taking the task from the payee is the same as offering it to no one else, which the lock already refuses. The payer's ways out stay as they are: cancel the task (a refund before acceptance, operator review after, `crates/core/src/payment_refunds.rs:255-272`) or ask the payee to decline or release. In core, a new `TaskMove::Unassign` that is refused whenever the lock holds; or `TaskMove::Offer { to: "" }`, which never matches the payee. See [Q3](#10-open-questions).
- **Budgeted only (no Checkout yet):** allowed. Nothing is locked (`crates/core/src/payments.rs:188-190` filters out `budgeted`). The payer's "fund this offer" notice for the old offer (`apps/api/src/workspace.rs:896`) goes stale; P9b's notice already rechecks the task at read, per ruling 8's rule that access is rechecked at read (verified 2026-12-29 by an API test; see [build notes](#12-build-notes)).
- **No record:** allowed as for any task.
- The payee rule ([ruling 51](RULINGS.md#ruling-51)) is untouched: nothing here pays or names anyone.

## 6. A Runner run already going

Runner checks in during a run every 60 seconds (`apps/runner/src/core/lifecycle.ts:137`). At a check-in it stops the run when the task isn't readable, is canceled, or "isn't accepted by this agent" (`apps/runner/src/core/lifecycle.ts:1832-1837`), as RUNNER.md requires (`docs/spec/RUNNER.md:76`, R-50 at `docs/spec/RUNNER.md:347`). Once unassigned, the agent is no longer a party, so an agent whose scope is its own tasks can't read the task at all (`crates/policy/src/lib.rs:666-676`) and stops as `not_readable`; one that sees all tasks stops as `task_open`. Either way:

- The run stops within one check-in interval (at most about 60 s), plus whatever overshoot the adapter has. Work already pushed isn't undone (`docs/spec/RUNNER.md:76`).
- Runner never submits: its submit path rechecks the task is accepted by this agent first (`apps/runner/src/core/lifecycle.ts:2214`, `:2330`). A submit that races the unassign is refused by core, since `submit_task` needs `accepted` (`crates/core/src/lib.rs:891`) and policy needs the assignee (`crates/policy/src/lib.rs:766-768`).
- The inbox event wakes the agent's wake URL (section 7). Runner's poller doesn't act on `task.unassigned` itself; the check-in is the guarantee. **Verified 2026-12-29** by Runner tests in `apps/runner/test/lifecycle.test.ts`: "TASK-UNASSIGN §6: a take-back mid-run …" (for both scopes, the run stops at the next check-in as `task_open` or `not_readable`, and nothing starts, is accepted, released or submitted afterwards) and "TASK-UNASSIGN §6: task.unassigned never counts as an attempt or starts a run …" (the event starts no record for a task Runner doesn't hold, since `apps/runner/src/core/record.ts` starts records only for offers and change requests, and for a held one only moves its marker, since it is in neither `TRIGGERS` nor `RECHECKS` in `apps/runner/src/core/lifecycle.ts`).
- The repository token is marked stale in the same transaction (`apps/api/src/store.rs:2680-2681`); a token already handed to Runner may work at GitHub until it is revoked or expires (`docs/spec/RUNNER.md:416`).

The demo's toast says "Unassigned. Coding Agent stops working on it." (`apps/demo/index.html:6724`), which matches, with the 60-second bound unstated.

## 7. A2A offers and wake

**A2A.** An offer to an agent with an A2A endpoint records an attempt in the same transaction (`apps/api/src/store.rs:2632-2638`, `:2667-2669`). Today only a **cancel** marks the task's sent attempts `cancel_state = 'due'`, so the remote gets `CancelTask` once and reading ends (`apps/api/src/store.rs:2672-2679`; `apps/api/src/a2a_out.rs:966-1010`). A reassignment sends nothing; a later read is ignored as "not the agent's" and reading stops (`crates/core/src/a2a.rs:242-246`, `:287-289`), and RUNNER.md notes "Podster sends nothing for a removal, a reassignment or a disconnect" (`docs/spec/RUNNER.md:272`).

Proposed: unassign marks the former assignee's sent, still-read attempts on this task `cancel_state = 'due'`, `read_ended_reason = 'task_unassigned'`, as cancel does, so a remote agent stops working on something it no longer holds. Without it, the remote keeps working until its own limit, and a finished response would be ignored. A `queued` attempt not yet sent is dropped by the send-time check that the task is still offered to that agent (Principal decides at send, `apps/api/src/store.rs:2632-2633`; verified 2026-12-29 by an API test, see [build notes](#12-build-notes)). See [Q4](#10-open-questions).

**Reassignment (built 2026-12-29, Q4's second half).** When `assign_task` moves an *offered* task to a different principal, the former assignee's sent, still-read attempts on that task are marked the same way, with `read_ended_reason = 'task_reassigned'`, in the assign's transaction (`apps/api/src/workspace/task_assign.rs`). Only that agent's attempts on that task change; the new assignee's offer is untouched. Re-offering the agent the task is already offered to is refused (`invalid_transition`) and cancels nothing, and a queued offer to the former agent not yet sent ends as `offer_moved_on` without sending (`podster_core::a2a::may_send_kind`). Runner's nudge endpoint creates no remote task, so it gets no `CancelTask`; a Runner run only starts after acceptance, which reassignment doesn't apply to.

**Wake.** `task.unassigned` is an inbox event for the former assignee. Every delivered inbox event queues a wake unless its type is in `QUIET_EVENTS`, which holds only `asset.linked` and `asset.unlinked` (`apps/api/src/principal.rs:647`, `:2898-2905`). So the former agent is woken, with no content, and finds the event in its inbox. Proposed: keep it waking, since the agent should stop.

## 8. Event, inbox and notifications

- **New event `task.unassigned`** (a new `EventKind::TaskUnassigned`, beside `TaskReassigned` at `crates/core/src/lib.rs:312-349`). ID-only like every task event: actor, task, prior and new status, task version (`apps/api/src/store.rs:2625-2630`). No reason field by default, matching `assign_task` and the demo's one-click choice; see [Q5](#10-open-questions).
- **Recipients:** the former assignee and the requester, never the actor (`apps/api/src/store.rs:2619-2624` drops the actor and anyone who left). The reviewer isn't told: nothing changes for them until new work is submitted.
- **Why not reuse `task.reassigned`:** it means "you lost this to someone else" and comes with a `task.offered` to the new assignee (`crates/core/src/lib.rs:853-856`). Unassign leaves no one, and History must say so.
- **History label:** the PR that adds the event adds `"task.unassigned": "took a task back from its assignee"` (or similar) to `EVENT_LABELS` in `apps/web/app/(shell)/w/[id]/activity/event-labels.ts`, in the same PR, or the web job fails (`event-labels.ts:122-133` holds the neighbouring task labels).
- **Not a handoff:** `handoff_of` returns none for it (`crates/core/src/lib.rs:625-639`).
- **Notifications (Today):** none. The per-person notification store holds mentions, review requests and approvals ([ruling 8](RULINGS.md#ruling-8)); an unassignment is none of those. A person who was the assignee sees it in their inbox and History.
- PRODUCT.md's inbox list ("a task of its canceled or reassigned", `docs/spec/PRODUCT.md:397`) gains "or taken back".

## 9. Contract shape

`packages/contracts/openapi.yaml`, beside `assignTask` (`packages/contracts/openapi.yaml:1560-1569`):

```yaml
/v1/workspaces/{ws}/tasks/{t}/unassign:
  parameters: [{ $ref: "#/components/parameters/ws" }, { $ref: "#/components/parameters/t" }]
  post:
    operationId: unassignTask
    tags: [commands]
    summary: "Take an offered or accepted task back from its assignee, to open with no assignee"
    parameters: [{ $ref: "#/components/parameters/idempotencyKey" }]
    requestBody: { required: true, content: { application/json: { schema: { $ref: "#/components/schemas/UnassignTask" } } } }
    responses: { "200": { $ref: "#/components/responses/Task" }, default: { $ref: "#/components/responses/Error" } }
```

Body `UnassignTask`: `{ "version": <integer> }`, closed (unknown keys refused 400 `invalid_argument`, as `only_keys` does for every task verb, `apps/api/src/workspace.rs:595-613`). The answer is the task, as for every task command.

| Refusal | Status, code |
| --- | --- |
| Outside the room | 403 `not_a_participant` |
| Can't see the task | 404 `task_not_found` |
| Not the requester or a human owner/admin; or the caller is the assignee | 403 `not_allowed` |
| An agent requester, from `accepted` (if [Q2](#10-open-questions) is accepted) | 403 `person_only` |
| Stale `version` | 409 `version_conflict` (`crates/core/src/lib.rs:417-422`) |
| `open`, `submitted`, `completed`, `canceled` | 409 `invalid_transition` |
| Locked payee | 409 `payment_locked` |
| Archived room | 409 `workspace_archived` |
| No `Idempotency-Key` | 400 `idempotency_required`; same key, other body: `idempotency_mismatch` (`apps/api/src/workspace.rs:3440-3449`, `:3536`) |

Idempotency follows the shared path: the record is kept 7 days and a retry returns the first answer (`apps/api/src/workspace.rs:40`, `:3442-3470`; `docs/spec/PRODUCT.md:294-295`).

`packages/contracts/capabilities.yaml` gets `unassign_task: { kind: command, operation: unassignTask }` beside `assign_task` (`packages/contracts/capabilities.yaml:59`), so an agent requester can take back an offer it made. Runner's allowlist doesn't add it (decision 230 keeps Runner's capabilities fixed). The gateway translates only; Rust decides.

## 10. Open questions

1. **Architect: may a Coordinator who isn't the requester take a task back?** Recommended: **no**, as today for assigning (`docs/spec/ACCESS-CONTROL.md:56`). A Coordinator who requested the task may, as any requester. If Coordinators should manage assignees, decide it for `assign_task` and `unassign_task` together in ACCESS-CONTROL.md.
   - **Ruling (architect, 2026-12-29):** accepted as recommended.
2. **Architect: may an agent requester take back an *accepted* task?** Recommended: **no, people only from `accepted`** (403 `person_only`); an agent requester may take back an *offer*, which it could already replace by reassigning. Interrupting running work on someone else's machine and budget is a person's decision.
   - **Ruling (architect, 2026-12-29):** accepted as recommended.
3. **Architect: for a paid task with a locked payee, refuse, or allow with a `needs_review` effect?** Recommended: **refuse `payment_locked`**, as an offer to anyone else is refused. The payer already has cancel (refund before acceptance, review after) and the payee has decline/release ([ruling 48](RULINGS.md#ruling-48)). A third path into `needs_review` adds an operator case for no new outcome.
   - **Ruling (architect, 2026-12-29):** accepted as recommended.
4. **Architect: send `CancelTask` to an A2A remote on unassign?** Recommended: **yes**, the cancel job as for `cancel_task`, read end reason `task_unassigned`. Should reassignment do the same? Recommended: yes, but as its own change, since it alters today's reassign behaviour.
   - **Ruling (architect, 2026-12-29):** accepted as recommended.
   - **Built (2026-12-29):** reassignment of an offer now cancels the former agent's remote task, read end reason `task_reassigned` ([section 7](#7-a2a-offers-and-wake)).
5. **Architect: require a reason?** Recommended: **no reason**, matching `assign_task` and the demo's single choice. A requester who wants to explain writes in the task's thread. If a reason is wanted, it's required like decline/release/cancel (`crates/core/src/lib.rs:871-879`) and the demo needs a prompt.
   - **Ruling (architect, 2026-12-29):** accepted as recommended.
6. **Architect: should unassign also be allowed from `submitted` (the reviewer then has nothing to review)?** Recommended: **no**, matching the demo's lock; request changes, approve or cancel instead.
   - **Ruling (architect, 2026-12-29):** accepted as recommended.
7. **Architect: one command for "take back", or fold it into `assignTask` with `assignee: null`?** Recommended: **a separate command**: `assignTask` means "offer", with its own refusals, specialist choice and A2A offer; a null there would make every refusal conditional. The web menu calls either from the same list.
   - **Ruling (architect, 2026-12-29):** accepted as recommended.

## 11. What the demo shows, and its gaps

What `apps/demo` shows (the UI/UX source of truth):

- The Assigned to menu lists the room's agents and "Unassigned" ("Nobody yet"), with the current one ticked (`apps/demo/index.html:1283-1287`). It's disabled once the work is submitted or done: "Can't change once the work is submitted" (`apps/demo/index.html:1282`, `:1285`).
- Choosing Unassigned sets the task to Planned with no assignee, "unassigned just now", and toasts "Unassigned. Coding Agent stops working on it." if the agent was building, else "Unassigned." (`apps/demo/index.html:6724`).
- A blocked task offers "Take the task back", which does the same from the agent's blocked run: Planned, nobody, "taken back from Coding Agent", toast "Taken back. It's on the board as Planned." (`apps/demo/index.html:1278`, `:2965`, `:7016`). That's this command too.
- Dragging started work to Planned says "Started work can't go back to Planned. Take it back from the task instead." (`apps/demo/index.html:7101`).
- The specialist row says "To change it, unassign and assign again." (`apps/demo/index.html:2357`).

Gaps between the demo and this design (the specs win where they differ):

- **Who sees the choice.** The demo offers it to the viewer it's built for. The web must offer Unassigned only to those [section 3](#3-who-may-take-a-task-back) allows, and show the row as plain text to others, as `DEMO-TO-WEB.md:388` already does for Assignee.
- **Paid tasks.** The demo's unassign doesn't look at the payment record (`apps/demo/index.html:6720-6725`; compare `payHold` at `:5443-5447`, which only covers assigning). Under [section 5](#5-paid-tasks) a locked task refuses it; the web shows the refusal under the properties as it does for others. The demo has no wording for that case: a design question for a design agent ("Funded for Coding Agent. To take it back, cancel the task or ask them to give it back.").
- **Run stop timing.** The toast implies the agent stops at once; it stops within about a minute. Fine to keep; noted.
- **No reason prompt**, matching recommendation 5.

## 12. Build notes

Not part of the decision; for whoever builds it.

- One contract PR (route, schema, capability, `task.unassigned` in the event enum), then core + policy, then the API handler in `handle_task_command_with` (`apps/api/src/workspace.rs:727-950`), then the web menu. No migration is expected: the task row already allows `assignee_id` null, and the cancel-job columns exist (`apps/api/src/store.rs:185-187`).
- `payment_refunds::after_task_change` maps verbs to payment effects (`apps/api/src/workspace/payment_refunds.rs:226-235`). With [Q3](#10-open-questions)'s refusal no new `TaskChange` is needed, since a funded record never reaches it; a `checkout_open` record is refused too, so no "task moved before funding" case arises from unassign.
- Check that P9b's payer notice for a budgeted offer clears or rechecks when the task goes back to `open` (`apps/api/src/workspace.rs:896`). **Verified 2026-12-29** by "stops asking to fund a budgeted offer once the task is taken back to open" in `apps/api/test/paid-tasks-p9b.spec.ts` (its pool has `PAID_TASKS` on): the notice is rechecked at read (`podster_core::payment_notices::visible`) and shows nothing while the task is `open` with nobody; offered again, a new `payment.fund_due` asks again. Seen there, then changed by PR 1424: the first notice used to show again beside the new one, as after any re-offer; now only the task's newest `payment.fund_due` shows, so the payer sees one notice per task. Between a re-offer's commit and the new item's delivery, neither shows (a short window, noted in `apps/api/src/workspace/payment_notices.rs`).
- Check, and test, that a queued (unsent) A2A attempt for the former assignee is never sent after the unassign. **Verified 2026-12-29** by "never sends a queued, unsent A2A offer to the former assignee, even once the task is offered to it again" in `apps/api/test/task-unassign.spec.ts`: the attempt stops as `offer_moved_on` at send time (`podster_core::a2a::may_send_kind`), whether the task stays `open` or is offered to the same agent again, and nothing reaches the endpoint.
- Tests: core (each status, version, the assignee refused), policy (each role and kind, Q1/Q2), the API (payment lock, A2A cancel due, uploads ended, repo token stale, event recipients and wake), the gateway capability, and the web menu. The event label goes in the same PR as the event.
- This design checked no deployed behaviour; every "today" claim is from reading `origin/main` at the time of writing.
