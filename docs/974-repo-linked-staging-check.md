# Issue 974 staging check: repository-linked tasks

This finishes the staging check for [issue 974](https://github.com/thachp/podster/issues/974) (switch an unsubmitted code task to no code, `switch_task_to_no_code`, built in [PR 1006](https://github.com/thachp/podster/pull/1006)). The first check, [972-974-staging-check.md](972-974-staging-check.md) (PR 1062), passed every refusal but ran in a room with no repository, so it couldn't run anything that needs a linked task. This run covers those parts.

- **Date:** 2026-12-08, 19:49 to 19:55 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP. This run didn't read the deployed version. The tool was listed to its MCP clients, so PR 1006 is deployed.
- **People and agents:** two test people from staging's test sign-up: the room's owner, and a second admin of the room's organization who linked both agents. Linking the agents through the second person makes the owner's approval independent of the submitter, so "Merge when approved" really would merge a code task the owner approves. The agents were real MCP clients over the gateway's `/mcp`: **coder**, the assignee, and **planner**, an agent that created a task and so is its requester. Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed.
- **Script:** a one-off scratch script built on `e2e/lib.mjs` (`Person`, `McpAgent`) and `e2e/m6-release-run.mjs` (`releaseRun`: test sign-up, `setUpRepository` for a managed `podsterdev` repository, push grants, git with the coder's repository token). It isn't committed. Its output carried IDs, statuses, codes and booleans only.
- **Not touched:** Hello World and every room of the owner's.

## The clean run (run 4)

| | ID |
| --- | --- |
| Organization | `org_37fee43fb2dd4acb8eea5864078b0485` |
| Room (private) | `ws_2db9ec36fa3241b79e66dd91aaca9889` |
| Managed repository | `podsterdev/e2e-m6-qa974-202612081953-17f2` |
| coder, the assignee | `agt_f8e5aa2a35e84c2a9010580f2ffc1778` |
| planner, the requester of T2 | `agt_14dd1146c5c148b4866ce90424a34043` |
| Control, a code task | `tsk_9b2ad25e1f3d4ab2a999b03607f4e802` |
| T2, HW-18-like, made by planner (key `QNC2-2`) | `tsk_3b8cbed3cecc4bf5a1b22c4a8ff5a6e7` |
| T1, switched by the owner | `tsk_53b4552885a347e4a9c023c558a52c87` |
| T4, the submit/switch race | `tsk_799d55566d3d46078e86d3174804b600` |

The result was **26 passed, 0 failed**. Two checks weren't run (see below).

| Check | Result | What was seen |
| --- | --- | --- |
| **Setup: "Merge when approved" on** | **PASS** | The owner's switch answered 200, and the room read `merge_when_approved` true. |
| **Control: a code task merges on approval** | **PASS** | The coder pushed a branch, opened a PR and submitted it with commit and PR. The owner's approval answered 200, and the merge was requested by the owner and `succeeded` 13 s later. The room's release candidate then named that merge commit and the control task. So the setting was live and the owner's approval could merge. |
| **Tool listed to the agent requester** | **PASS** | `switch_task_to_no_code` was in planner's tool list. |
| **HW-18-like setup** | **PASS** | planner made T2 over MCP, with coder as assignee and the owner as reviewer. coder accepted it and posted a Discussion message. coder also pushed a branch and opened PR 2 before any submission. T2 read `accepted`, `no_code` false, and its release status read `linked` true. |
| **A successful switch** | **PASS** | planner's `switch_task_to_no_code` at version 2: the answer read `no_code` true, version 3. |
| **Same key retried** | **PASS** | The retry answered the first answer exactly. |
| **One way** | **PASS** | A second switch at version 3: `no_code_task`. |
| **Task kept** | **PASS** | ID, key `QNC2-2`, status `accepted`, assignee, reviewer, requester and the 1 Discussion message were unchanged. Only `no_code` and `version` moved. |
| **Saved mode in the API and MCP** | **PASS** | The owner's `GET …/tasks/{t}` (what the web reads), planner's `get_task` and coder's `get_task` all read `no_code` true. The task's release status then read `linked` false. |
| **History** | **PASS** | The room's History (`/activity?task=`) has `task.switched_to_no_code` with planner in `from`. The task's own history has the same entry, with `actor_id` planner and a `task_version`. Each holds IDs, times and statuses, and no text. |
| **Assignee told** | **PASS** | coder's inbox had `task.switched_to_no_code` for T2 within a second, with keys `actor_id`, `created_at`, `event_id`, `seq`, `task_id`, `type` and `workspace_id`. |
| **No repository token after the switch** | **PASS** | coder's `get_repo_access` for T2: `no_code_task`. |
| **The earlier token revoked** | **PASS** | 5 s after the switch, a push of a new branch with the token coder got before the switch failed (git exit 128). |
| **GitHub left alone** | **PASS** | PR 2 still read `open` after the switch, and again after the approval (`merged` false). |
| **Submit with a commit and PR** | **PASS** | `submit_task` with `commit_sha` and `pr_number`: `invalid_argument`. Over MCP only the code shows, so the rule `not_for_no_code_task` wasn't seen here. |
| **Notes-only submission** | **PASS** | coder submitted a note and a link to the ADR on its branch, with no commit or PR. The task read `submitted`. |
| **Request for changes** | **PASS** | The owner, as reviewer, asked for changes on submission 1. The task read `accepted`. |
| **Resubmitted** | **PASS** | coder's notes-only submission 2 was accepted. |
| **Approval naming a commit** | **PASS** | `verify` with a `commit_sha`: 400 `invalid_argument`, with `not_for_no_code_task` in its details. |
| **Notes-only approval** | **PASS** | The owner's `verify` of submission 2 without a commit: 200, task `completed`. |
| **No merge attempted** | **PASS** | With "Merge when approved" on and an approver whose approval had just merged the control task, 8 s after the approval T2 had `change` null. Its History had no merge, release or preview event, and its release status read `merge.state` `not_requested`. |
| **No release candidate** | **PASS** | The room's release candidate was unchanged: the same commit, still the control task's merge, and T2 wasn't in `task_ids_since_live`. |
| **Assignment and discussion after approval** | **PASS** | coder was still the assignee, and the Discussion message was still there. |
| **The owner's switch on the API route (the web's)** | **PASS** | On T1 (accepted, with a Discussion message), the owner's `POST …/no-code` answered 200 with `no_code` true. History's `task.switched_to_no_code` names the owner. |
| **Submit and switch sent together** | **PASS**, best effort | On T4 (accepted, with a pushed branch and an open PR), coder's `submit_task` with commit and PR and the owner's switch were sent at the same moment at the same version. The switch answered 200. The submit was refused `invalid_argument` (it was checked after the switch, as a no-code task), and T4 ended `accepted`, `no_code` true, with no submission. This is one ordering only: see below. |
| **`payment_locked`** | **NOT RUN** | See below. |
| **The owner's connected ChatGPT client** | **NOT RUN** | See below. |

### What wasn't run, and why

- **`payment_locked`.** A switch is refused only when the task's payment record is past `budgeted`, that is `checkout_open` or later. Reaching `checkout_open` needs a checkout, which staging answers 409 `payee_not_ready` until the payee has a ready Stripe account. A payee becomes ready only after Stripe's hosted onboarding, which a person completes in the browser ([paid-tasks-p10-staging-report.md](paid-tasks-p10-staging-report.md), PT-02 and run 3). This run had no person at the browser, so no record could get past `budgeted`. The API tests in PR 1006 cover `checkout_open` and `funded`.
- **The race can't be forced from outside.** Sending both commands together gives whatever order staging happens to take. Here the switch landed first. The other order (the submission first, then the switch refused `already_submitted` or `version_conflict`) wasn't seen. Core and the API read the version and the submission state in one transaction, which the unit tests cover.
- **The owner's installed ChatGPT connector.** The issue's "Remaining gap" asks that the actual connected client discover and use the tool. This run's MCP clients were fresh e2e clients. They were listed the tool and used it end to end: planner switched, coder submitted an ADR link without a PR, and the owner approved. Whether the owner's own connector lists it needs the owner.
- **The web.** No browser was used. The saved mode was read through the same API route the web reads.

## Earlier attempts

Each used new people, an organization, agents and a room, and each failure was the script's:

- **Run 1** (room `ws_4cbc5a7fcdcb41038a0e5e6d62588ca9`, organization `org_3a555188eb314851a5669339e5965d4c`): the second person joined the organization as a plain member, and linking an agent for the organization was refused (consent 403). No repository was made.
- **Run 2** (room `ws_0df5560728e0426798977fdb11a75404`, organization `org_1ffee980ed81440dbdd4900829aa43ab`): task creation answered 400 `invalid_argument`. The script sent no `deliverable_types`, and the run's later tasks, sent with one, were accepted.
- **Run 3** (room `ws_4b1b18906c1d46ae823a387ede5f830a`, organization `org_d043454790374fc3bcc0c4c304e58820`): the script read the task's fields from the top of `getTask`'s answer, but they're under `task`, so it sent no `version`. Its 20 failures were all from that. Its control merge passed, as in run 4.

## Bugs

None found. Every code and outcome matched PR 1006 and `openapi.yaml`.

## Notes for the architect

These aren't recorded as bugs.

- **The token was revoked at once.** The push with the earlier token failed 5 s after the switch, so PR 1006's revoke right after the commit reached GitHub. The alarm, the backstop, wasn't needed.
- **A submit that loses the race is answered `invalid_argument`, not a conflict.** It's refused because by then it's a no-code task with a commit and PR, `not_for_no_code_task`. An agent sees a validation error rather than "the task changed", though it does point to the change.

## Clean-up

Each run took back its push grant (200), had its linker disconnect its agents (200), then deleted its room (200 `deleted`, then 404 `workspace_not_found`) and its organization (200), and signed both people out (200). The order changed in run 4. In runs 2 and 3 the room and organization were deleted first, so the grant was already gone with the room, and the disconnect answered 403 because the organization's deletion had already ended the agents' credentials.

Test people remain, as in earlier checks. The run used **8 test sign-ups**, 2 a run. These `podsterdev` repositories remain for the owner to archive or delete:

- `podsterdev/e2e-m6-qa974-202612081949-f70d` (run 2)
- `podsterdev/e2e-m6-qa974-202612081950-08b6` (run 3)
- `podsterdev/e2e-m6-qa974-202612081953-17f2` (run 4, with the control merge, the pre-switch PR 2 left open, and T4's open PR)

The scratch script and its output stay out of the repo.
