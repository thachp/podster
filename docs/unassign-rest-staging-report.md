# The rest of task unassign: staging check, 2026-12-29

This run checks what the [first unassign check](unassign-editcredit-ownorg-staging-report.md) left unverified for taking a task back ([TASK-UNASSIGN.md](spec/TASK-UNASSIGN.md), ruling 132). It also covers two later PRs:

- PR 1421: the web's "moved on" message for a stale take-back
- PR 1422: reassigning an offer cancels the former agent's A2A remote task

**Result: 11 passed, 1 failed, 1 not run. No product bug was found.** The one failure, RQ-01b, was the script's own mistake: it looked for the History label on the wrong tab of the task page ([below](#rq-01b-the-scripts-miss)).

**Rerun (PR 1443): RQ-01 passed 2 of 2, so RQ-01b now passes.** Counting the rerun, 12 checks passed and 1 (PT-01) is not run ([below](#rerun-of-rq-01-pr-1443)).

## The run

- **When:** 2026-12-29, about 13:13 to 13:22 UTC, run once.
- **Staging:** `gateway-staging.podster.dev` and `app-staging.podster.dev`, deployed at `7e2868ae` (PR 1424). PRs 1422 and 1425 were deployed before it. The merge queue's log (`mq-1424b`) says every probe passed. This run didn't read the deployed version itself.
- **Script:** [`e2e/unassign-rest-staging.mjs`](../e2e/unassign-rest-staging.mjs). It uses:
  - `e2e/lib.mjs`'s `Person`, `McpAgent` and `linkedA2aToken`;
  - the [test A2A server](../e2e/a2a-test-server/README.md), with each endpoint's values sealed under its `RUN_KEY`, as `a2a-roundtrip.mjs` does;
  - Playwright's Chromium, started with `e2e/child-env.mjs`'s environment, one browser at a time;
  - `wrangler tail --env staging` on the API, through `m5-tails.mjs`. Its stderr was never printed, and the script printed no account ID.
- **People and agents:** two test sign-ups, with no 429.
  - A made an organization (OA) and room R1. A connected G and G2 as members, and RA and RB as guests whose A2A endpoints are the test server.
  - B joined OA as an admin and R1 as a room admin.
- An earlier attempt used the wrong sign-up secret file and got 404 before any person was made. It used no sign-up and made nothing.
- The run's own check found no token, secret, cookie or sealed bearer in its output.

| | ID |
| --- | --- |
| Organization OA | `org_a77a09ee49e24bbdaa1bc4c55c80d1bd` |
| R1 (deleted) | `ws_2543bce133e44effb73342e4302da2c6` |
| G, G2 (disconnected) | `agt_9efa72d8a85f4f759d11037a0f1df0a8`, `agt_ec8a855b6c7e452998790341ccb606a0` |
| RA, RB (endpoints deleted, disconnected) | `agt_8a425f34df73455eb901363b1f64362b`, `agt_6aa7fadcd86f4f499486f82a85f3cc82` |

Titles and instructions were random markers, and the run never printed them.

## Results

### 1. The requester is told when someone else takes the task back

| ID | Check | Result |
| --- | --- | --- |
| RQ-01a | B (a person) requested a task offered to G, and A took it back. B and G each got `task.unassigned`. B's event had keys `actor_id, created_at, event_id, seq, task_id, type, workspace_id`, `actor_id` was A, and there was no marker. A, the actor, got none | pass |
| RQ-01b | B's task page shows the History label "took this task back from its assignee" | **fail (script)**, see below; **passed on the rerun** |
| RQ-02 | G (an agent) requested a task that G2 accepted, and A took it back. G and G2 each got `task.unassigned` with the same ID-only keys | pass |

### 2. Edit credit through the web's own Edit task form

| ID | Check | Result |
| --- | --- | --- |
| EW-01 | B opens A's task, clicks Edit task, changes only the title and saves. The page says "Saved your edit." and stores the title. The brief's author line, read on A's page, is unchanged | pass |
| EW-02 | B changes the instructions in the same form (the Markdown editor) and saves. The instructions are stored and the author line is no longer A's. The history's `changed_fields` are `[["title"],["instructions"]]` | pass |

### 3. A2A

| ID | Check | Result |
| --- | --- | --- |
| A2A-01a | A task offered to RA is accepted by the test server's WORKING read (`task.accepted`, origin `a2a_remote`). A takes it back, and the task reads `open` with no assignee | pass |
| A2A-01b | CancelTask goes to RA's endpoint once. The API logged one `a2a.cancel` for RA's attempt (`att_e2b8ed88e0f149e7a79fab7b6f53e63c`), outcome `sent`. No `cancel_task` was called, so only the unassign could have marked that cancel due | pass |
| A2A-01c | Four minutes after the take-back, past the read that would have answered COMPLETED, the task is still `open`, with no submission and no event by RA | pass |
| A2A-02a | An offer to RA is reassigned to RB after the API logged RA's `a2a.send` `sent` and before RA's first read | pass |
| A2A-02b | CancelTask goes to RA's endpoint for the reassigned task: one `a2a.cancel` for RA, outcome `sent` (PR 1422) | pass |
| A2A-02c | RB's offer goes out (`a2a.send` `sent`), and RB's WORKING read accepts it (origin `a2a_remote`). RA records nothing more | pass |

The tail's `a2a.*` lines for RA and RB, in order:

- `send:RA:sent` twice
- `cancel:RA:sent`
- `send:RB:sent`
- `read:RA:accept`
- `cancel:RA:sent`
- `read:RB:accept`
- `cancel:RB:sent`

The last cancel came from canceling the reassigned task at the end of A2A-02.

The read end reasons (`task_unassigned`, `task_reassigned`) are stored only in the room's `a2a_attempt` row, and no route reads that row. They weren't seen directly.

### 4. "Moved on" from a stale page (PR 1421)

| ID | Check | Result |
| --- | --- | --- |
| MO-01 | A's page shows the task accepted. G submits, then A chooses Unassigned on the stale page. The page says "This task has moved on (submitted or finished), so it can't be taken back.", with no generic conflict box. The task stays `submitted` with its assignee | pass |

This closes the first check's finding UN-04a.

### 5. The paid-task lock

| ID | Check | Result |
| --- | --- | --- |
| PT-01 | `payment_locked` on unassign | not run |

Funding needs a payee onboarded through Stripe Connect and an operator's approval. No existing staging flow does that without an owner step, as the [P10 report](paid-tasks-p10-staging-report.md) found.

### RQ-01b: the script's miss

The History list is behind the task page's **Activity** tab, and the script read the page while the Discussion tab was showing. The screenshot shows the take-back itself worked: the task is Open, the Assignee is "Nobody yet", and the Discussion tab is selected. The script now clicks Activity first. The label text is in the web's `task-model.ts` and covered by its unit tests.

## Rerun of RQ-01 (PR 1443)

- **When:** 2026-12-29, at about 20:41 UTC, run once with `node unassign-rest-staging.mjs --only RQ-01`. This run didn't read which version was deployed on staging.
- **What `--only RQ-01` does:** it runs the requester case only: two test sign-ups (A and B), an organization, a room and one hosted MCP agent G as a member. B is an org admin and a room admin. It makes no remote agents and opens no log tail.
- **Sign-ups:** 2, with no 429.
- **Result:** 2 passed, 0 failed, 0 not run, with exit 0 and no clean-up failures. The run's own check found no secrets in its output.

| ID | Check | Result |
| --- | --- | --- |
| RQ-01a | B requested a task offered to G, and A took it back. B and G each got `task.unassigned`. B's event had keys `actor_id, created_at, event_id, seq, task_id, type, workspace_id`, and `actor_id` was A. A got none | pass |
| RQ-01b | On B's task page, the Activity tab was clicked and showed as selected, and the History showed "took this task back from its assignee". The screenshot also shows the task Open, with "Nobody yet" as its assignee | pass |

| | ID |
| --- | --- |
| Organization | `org_e58670aabc9c4067963c529c4ed01500` |
| Room (deleted) | `ws_a99dd42dd35240f58e3e017c2b5c84c4` |
| G (disconnected) | `agt_da6addd1bfe44332a2b132998b015956` |
| Task | `tsk_3d208b9633494f0c9fdb4afe5f6798ce` |

Clean-up: the room was deleted (200 `deleted`, then 404), G was disconnected (200) and both people were signed out (200).

## Clean-up

- R1 was deleted (200 `deleted`, then 404).
- RA's and RB's endpoints were deleted.
- All four agents were disconnected (200).
- Both people were signed out (200).
- No podsterdev repository was made, so none is left.

## Not verified

- The paid-task lock and its wording (PT-01).
- The stored read end reasons `task_unassigned` and `task_reassigned`. The `a2a.cancel` log lines stand in for them.
- Whether a queued A2A offer that hasn't been sent yet is dropped after an unassign or reassign.
- A Runner run stopping at its next check-in. No Runner was used.
- Phone width, dark mode and a11y.
