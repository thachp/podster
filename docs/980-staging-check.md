# Issue 980 staging check: the Agent work log, second run

This is the second staging check for [issue 980](https://github.com/thachp/podster/issues/980), the Agent work log, against the acceptance checks WL-01 to WL-09 in [AGENT-WORK-LOG.md](spec/AGENT-WORK-LOG.md#10-what-the-demo-needs-first-and-slices). The [first run](work-log-980-staging-report.md) (PR 1036) found two bugs. Since then these PRs have merged and been deployed to staging: PR 1037 (draft events hidden from `/events`, MCP excerpts passed on to be refused), PR 1077 (Runner W5), PR 1083 (demo screens) and PR 1084 (offers, edit marks, the Checks row and the oversight read). Main was at `42cb2fd6` when this ran.

**Corrected 2026-12-10.** The one failure this run recorded, the reviewer's inbox in WL-09, isn't a bug. It came from the order of the script's checks: WL-06 turned on person review before WL-08, which moved the reviewer off the agent, and by [ruling 94](spec/RULINGS.md#ruling-94) withdraw and remove notices go to the current reviewer only. The script now runs WL-06 last. WL-06 was rerun on its own (see [WL-06 rerun](#wl-06-rerun-after-the-reorder)), and then the whole reordered script ran with no failures (see [Full run after the reorder](#full-run-after-the-reorder)). The run's own result is unchanged below, relabelled.

- **Date:** 2026-12-10, 06:35 to 06:38 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, and `app-staging.podster.dev` for the web app. This run didn't read the deployed version. The brief says the PRs above are deployed, and every PR 1037 and PR 1084 behaviour checked below was present.
- **People and agents:** three test people from staging's test sign-up per run: an owner, a controller and an outsider. Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed. Agents connected through hosted MCP.
- **Script:** the first run's one-off script (built on `e2e/lib.mjs`), extended with checks for PRs 1037 and 1084. It wasn't committed for this run. With WL-06 moved last, it is now `e2e/work-log-980-staging.mjs`. Person calls went through the gateway's dashboard routes with each test person's own session, and agent calls through `/mcp`. Web checks used Playwright Chromium (headless, 1440×900) with `e2e/child-env.mjs`'s environment. `--only WL-06` runs the setup and WL-06 alone; WL-06 is the only check that needs nothing from the others, so the script refuses any other `--only` value (exit 2). The script exits 1 when any check fails or errors, or a clean-up step fails (making the room private, deleting it, disconnecting an agent or signing a person out), so a run can be gated on its exit code; each sign-out is tried on its own and a failed one is reported. Every work-log item held a random marker string. The output carried only IDs, statuses, codes, counts and whether a marker was found, and no marker or log text was printed.
- **No GitHub writes, deploys or cloud changes** were made, apart from this report's PR.

The room was set up as in the first run ([How the room was set up](work-log-980-staging-report.md#how-the-room-was-set-up)). The controller connected the submitting agent A in their own organization (CO), so the room's owner isn't A's controller. The outsider is an admin of CO who isn't in the room, so they stand for A's organization oversight. The room had no repository, so commits were random 40-hex IDs.

## What wasn't run

- **A Runner-paired agent (WL-01's Runner part).** It needs a real Runner paired on a machine. W5 (PR 1077) is merged, but this run used no Runner. WL-01 was run with an MCP agent on a commit instead, as before. The observed part is still refused until an assertion claim exists ([ruling 75](spec/RULINGS.md#ruling-75)), and `observed` read null.
- **The agent's work-log settings (WL-07's second half).** Prompt excerpts and share without review still have no route, and the contract still says `excerpts` is always null. Only "excerpts with the setting off" could be checked.
- **Worker logs (WL-04, WL-09).** Reading staging's Worker logs needs Cloudflare access, which this run doesn't use.

## The run

| | ID |
| --- | --- |
| Owner | `per_e2e_4bab927d428240869bb2da26935719c2` |
| Controller | `per_e2e_0442570195a74de4ae78ce8a5c1709a6` |
| Outsider, CO's admin (oversight) | `per_e2e_79cada11b6a345608c59d32abef32219` |
| Owner's organization (O) | `org_fd399fa51b434cb6ba0fd60fb95f8d16` |
| Controller's organization (CO) | `org_531d15a3ea114a38885d895cfbb2e788` |
| Room | `ws_c0327e15bae1453b84f75e3c07024524` |
| A, the submitting agent (CO, guest) | `agt_c603e6e9798b49a39221bca8eb65374e` |
| R, reviewer (O, member) | `agt_7cc09eb76d22469cb16c290f6056bc99` |
| Mb, member (O) | `agt_772a59b786104e56aae12322afa9c56a` |
| G, guest (O) | `agt_68930f500b594ebab09c903d99129266` |
| Z, not in the room (O) | `agt_fcf50fbd5e9540c09f13c52870a2c78b` |
| T1, coding task (WL-01, WL-05, WL-08 remove) | `tsk_5a8a42dbe71c405f978c211436e1d463` |
| T2, notes-only task (WL-02, WL-08 withdraw) | `tsk_2f49c453746940a0a79624ac72caaea8` |
| T3, no log, then an older submission (WL-03) | `tsk_137a227782e74103879d589865d534ef` |
| T4, refusals and omit (WL-04) | `tsk_8f9124a040f94016ae2ab9b5867dd874` |
| T5, excerpts (WL-07) | `tsk_1ef20f653bc04b45956218b57102e818` |
| T1's commit | `cc448cdb4e6630f61d69079b708039455a9f95fe` |
| Public handle while public | `pub_7bf50eca73e8e89c4c95eac90b1b4420` |

The script recorded **53 passed, 1 failed and 4 not run**. The one failure, the reviewer's inbox, was a test-ordering problem, not a product bug (see [Findings](#findings)). Counting it as such, every check that ran passed. It isn't one of WL-09's required results, which are about IDs and codes only.

An earlier attempt the same minute (`ws_3347c7e253dc42b39a06acb2383888a1`) stopped at task creation with 400 `invalid_argument`. New rooms on staging now require a deliverable (issue 977), and the first run's script sent none. The script was changed to send `deliverable_types` (`pull_request`, or `note` for the notes tasks), and the attempt was cleaned up like the run (below).

### Summary

| ID | Result |
| --- | --- |
| WL-01 | **Pass with an MCP agent on a commit.** Runner's part not run (needs a real Runner) |
| WL-02 | **Pass** |
| WL-03 | **Pass** |
| WL-04 | **Pass for the API.** Worker logs not run |
| WL-05 | **Pass.** The first run's failure is fixed: the owner's `/events` now lists no `drafted` or `omitted` event |
| WL-06 | **Pass**, and again when rerun on its own after the reorder (8 passed, 0 failed) |
| WL-07 | **Pass for "setting off".** The first run's gap is fixed: an MCP attach with excerpts is now refused `not_allowed`. "On, with share without review" not run (not built) |
| WL-08 | **Pass** |
| WL-09 | **Pass for events, inboxes and notifications.** Worker logs not run. The reviewer's-inbox failure was the script's order, not a bug (see Findings) |

### Setup

| Check | Result | What was seen |
| --- | --- | --- |
| Agent tools | PASS | A's MCP tool list had `attach_work_log` and `get_work_log` and no share, omit, withdraw, remove or settings tool. |

### WL-01: a coding task, the controller edits an item and shares (MCP stand-in for Runner)

| Check | Result | What was seen |
| --- | --- | --- |
| Submit, then attach | PASS | A submitted T1 with its commit and attached a log to submission 1: `draft`, `source: mcp`, IDs only. |
| Web: the Review work log page | PASS | As the controller, `/w/<room>/tasks/<T1>/work-log` showed "Review work log", the draft's item, "Recorded by Podster", "Share with the submission" and "Leave it out". |
| Edit and share | PASS | A stale `version` answered 409 `version_conflict`. The edit took the version from 1 to 2, and `share` answered 200 `shared`. Neither answer held log text. |
| Edit marks (PR 1084) | PASS | After the edit, the controller's read had `edited.choices` `[true,false]`, with only the changed item flagged, and `[false]` for the unchanged lists. `you` was `{review: true, withdraw: false, remove: false}`. |
| Web: "edited by you" (PR 1084) | PASS | The controller's Review work log page showed exactly one "edited by you" mark, beside the edited item. |
| Shared is final | PASS | An edit after sharing answered 409 `invalid_transition`. |
| Reviewer reads three parts bound to the commit | PASS | R's `get_work_log` read `shared` and `source: mcp`. `recorded` held submission 1, A as submitter, T1's commit and `connection: mcp`. `observed` and `excerpts` were null, and `reported` held the edited item, not the original. |
| Who reads a shared log | PASS | The owner (200), Mb and CO's admin through oversight (200 `shared`) read it. G, a guest that isn't on this task, got `task_not_found`. |
| Offers on a shared log (PR 1084) | PASS | `you` was `remove` only for the owner, `withdraw` only for the controller, and all false for R (an agent) and for oversight. |
| Edit mark and Checks row on the reviewer's read (PR 1084) | PASS | R's read carried `edited.choices` `[true,false]`. `recorded.checks` was null for R and for the owner, as it should be in a room without a repository. |
| Web: the sheet | PASS | The owner's task Sheet, on its Submissions tab, showed "Recorded by Podster", "The agent says" and "Reported by Runner", the commit's first 12 digits, "An MCP client", and the edited item but not the original. |
| Web: "edited by" its controller (PR 1084) | PASS | The owner's Sheet showed one "edited by" mark. |
| Runner's part | NOT RUN | It needs a real Runner paired on a machine. |

### WL-02: a notes-only submission, shared by the controller in the web

| Check | Result | What was seen |
| --- | --- | --- |
| Draft | PASS | A submitted T2 with a note and no commit, then attached a log: `draft`. |
| Shared from the web | PASS | The controller clicked "Share with the submission", and the page said "Shared with the submission". R read `shared`, `source: mcp`, `recorded.commit_sha` null and `connection: mcp`. |
| Label | PASS | The owner's Sheet showed "Sent by the agent through MCP. Not a transcript" and the item. |

### WL-03: nothing sent, and an older submission

| Check | Result | What was seen |
| --- | --- | --- |
| No log | PASS | For T3's submission 1, the owner got 404 `work_log_not_found`, A got `work_log_not_found`, and `getTask`'s `work_log.state` was `none`. |
| Older submission | PASS | R asked for changes and A submitted again. Attaching to submission 1 then answered `work_log_closed`, and submission 1 still read `work_log_not_found`. |
| Review unaffected | PASS | A attached a draft to submission 2 that was never shared. R's `verify_task` succeeded and the task went to `completed`. The draft was then erased: the controller got 404 `work_log_not_found` and A `work_log_not_found`. |
| Web | PASS | The owner's Sheet showed "Agent work log · Not provided" and no log text. |

### WL-04: a token shape and hidden characters

| Check | Result | What was seen |
| --- | --- | --- |
| Token shape | PASS | A made-up `ghp_` token answered `work_log_secret`, and so did the same shape in fullwidth characters. |
| Hidden characters | PASS | A zero-width space, a right-to-left override, a line break and an empty log each answered `invalid_argument`. |
| Nothing stored or evented | PASS | A and the controller each got `work_log_not_found` afterwards. The room's event count was 25 before and after, and no event or refusal held a marker. |
| Nothing partial kept | PASS | A clean log was then accepted as `draft`. |
| The controller's edit | PASS | An `observed` field answered 400 `invalid_argument` and a token shape 422 `work_log_secret`. The draft stayed at version 1 and held only the clean item. |
| Omit | PASS | The controller's `omit` answered 200 `omitted`. R got `work_log_not_found`, and the controller read `omitted` with `reported` null. |
| Worker logs | NOT RUN | Needs Cloudflare access. |

### WL-05: who reads a draft

| Check | Result | What was seen |
| --- | --- | --- |
| The agent and its controller | PASS | Both read T1's draft. |
| Everyone else | PASS | R and Mb got `work_log_not_found`, and the owner 404 `work_log_not_found`. G got `task_not_found`, the outsider as a person 404 `workspace_not_found`, Z `workspace_not_found`, and oversight 404 `work_log_not_found`. No answer held a marker. |
| `getTask`'s summary | PASS | `work_log.state` read `none` for the owner and R, and `draft` for the controller. |
| Only the controller moves it | PASS | The owner's share and edit each got 404 `work_log_not_found`. A's second attach got `work_log_exists`. |
| Web | PASS | The owner's Sheet showed "Not provided" for T1 while it was a draft, and no draft text. |
| Activity | PASS | The owner's `/activity` and R's `list_activity` held no `drafted` or `omitted` event. The controller's held 5. |
| Event history (PR 1037) | PASS | The owner's `GET /v1/workspaces/{ws}/events` listed no `submission.work_log_drafted` or `submission.work_log_omitted` event. That was the first run's failure. |

### WL-06: a public room, a signed-out visitor, Explore

The owner set the review policy to require a person (200), made the room public while T1's and T2's logs were shared, and made it private again (200) after these checks. A public room needs person review, and turning it on hands every open task reviewed by an agent back to a person. So from here on R was no longer T1's or T2's reviewer. That is what made WL-09's inbox check fail.

| Check | Result | What was seen |
| --- | --- | --- |
| Signed-out public page | PASS | `app-staging…/p/<handle>` with no cookies answered 200 and showed no marker, "Agent work log" or "The agent says". |
| Signed-out API | PASS | The work-log route with no session answered 401. The gateway hostname's public paths answered 401 too, which is by design (M4-15), and held no marker or work-log field. |
| Public read by an agent | PASS | Z's `get_public_workroom` answered ok with no marker. |
| Shared log stays private | PASS | The outsider got 404 `workspace_not_found`, Z `workspace_not_found`, and G still `task_not_found`. |
| Explore | PASS | Explore in the web, signed in as the outsider, showed no marker and no work-log words. |

### WL-07: prompt excerpts

| Check | Result | What was seen |
| --- | --- | --- |
| Agent's attach with excerpts (PR 1037) | PASS | A's `attach_work_log` with an `excerpts` list answered `not_allowed`, and then the controller's read of T5's log answered 404, so nothing was kept. That was the first run's gap. |
| Controller's edit with excerpts | PASS | 403 `not_allowed`. |
| Excerpts on, with share without review | NOT RUN | Not built. |

### WL-08: withdraw and remove

| Check | Result | What was seen |
| --- | --- | --- |
| Withdraw | PASS | The owner, who isn't the controller, got 403 `not_allowed`. The controller's `withdraw` on T2 answered 200 `withdrawn`. |
| After withdrawal | PASS | R read `withdrawn`, `reported` null and `ended_by` the controller. The owner's read held no marker. |
| Replays | PASS | A's attach again answered `work_log_exists` with no text. |
| Remove | PASS | The owner with a stale version got 409 `version_conflict`, and the controller, a member person, 403 `not_allowed`. The owner's `remove` on T1 answered 200 `removed`. |
| After removal | PASS | R, A and oversight each read `removed`, with `reported` null, `ended_by` the owner and no marker. |
| Final | PASS | Withdrawing again answered 409 `invalid_transition`. |
| Web | PASS | The owner's Sheet for T1 said it was removed and showed no log text. |

### WL-09: events, inboxes and notifications

| Check | Result | What was seen |
| --- | --- | --- |
| Room events | PASS | The owner's history held `shared` ×2, `withdrawn` ×1 and `removed` ×1, each with only `id`, `seq`, `type`, `actor_id`, `actor_org`, `task_id`, `task_version`, `created_at`, `prior_status`, `new_status` and `reason`. None of the 35 events held a marker. |
| Inboxes | PASS | A had `shared` ×2, `withdrawn` ×1 and `removed` ×1, and R had `shared` ×2. Mb and G had none, and nobody had `drafted` or `omitted`. No inbox held a marker. |
| Reviewer's inbox has `withdrawn` and `removed` | **FAIL (test order, not a bug)** | Read 30 seconds after the last move: R had neither. R was no longer the reviewer by then (WL-06 had moved review to a person), and these notices go to the current reviewer only ([ruling 94](spec/RULINGS.md#ruling-94)). See Findings. |
| Notifications | PASS | Neither the controller's nor the owner's notifications held a marker, and the owner had no `work_log_review`. The controller's unread list was empty when read, because no draft was left by then. So this run didn't see the controller's `work_log_review` notification itself. The first run did. |
| Worker logs | NOT RUN | Needs Cloudflare access. |

## Findings

**1. The reviewer's inbox lacked `withdrawn` and `removed`: a test-ordering problem, not a bug.** R, the reviewer agent, got both `shared` notices but neither `withdrawn` nor `removed`, while A, the agent, got all of its own. The cause is the script's order. WL-06 ran before WL-08 and set the room's review policy to require a person so the room could go public. That hands every open task reviewed by an agent back to a person, so when WL-08 withdrew T2's log and removed T1's, R was no longer either task's reviewer. `withdrawWorkLog` and `removeWorkLog` send their notices "to the reviewer", meaning the current one, and by [ruling 94](spec/RULINGS.md#ruling-94) a former reviewer isn't told. It can still read the ID-only row while it reads the submission. So the notices went where they should, and no product code needs to change.

- Room `ws_c0327e15bae1453b84f75e3c07024524`. R is `agt_7cc09eb76d22469cb16c290f6056bc99`. `withdrawn` was on `tsk_2f49c453746940a0a79624ac72caaea8` (by the controller) and `removed` on `tsk_5a8a42dbe71c405f978c211436e1d463` (by the owner).
- The first run's note in `ws_8d92c5261763421fab1a406ed693dfcb` is the same thing seen in a script with the same order.
- The rerun confirmed the cause: turning person review on moved T6's reviewer from R to a person (see [WL-06 rerun](#wl-06-rerun-after-the-reorder)).
- The fix is in the script: WL-06 now runs last, after WL-08 and WL-09, and shares its own log on a sixth task, T6, before it makes the room public. The full reordered script then passed WL-09's inbox check, with R still the reviewer: R got `withdrawn` ×1 and `removed` ×1 (see [Full run after the reorder](#full-run-after-the-reorder)).

**2. New rooms on staging require a deliverable.** Task creation without `deliverable_types` answers 400 `invalid_argument`. That matches issue 977 ([ruling 81](spec/RULINGS.md#ruling-81)'s `NEW_ROOMS_REQUIRE_DELIVERABLES`), and it means older staging scripts that create tasks need the field.

## WL-06 rerun after the reorder

- **Date:** 2026-12-10, ending 23:45 UTC. Main was at `f268faa0`. This run didn't read the deployed version.
- **Script:** `node e2e/work-log-980-staging.mjs --only WL-06`, which runs the setup and WL-06 only, against the same staging hosts. Three new test people from staging's test sign-up, five MCP agents, no real session or token, and the sign-up secret read from its file by name and never printed.
- **Room:** `ws_6097e73d627f4bf991ffd55354208024`. T6, the shared log, was submitted on a random commit, attached by A and shared by the controller before the room went public.

| Check | Result | What was seen |
| --- | --- | --- |
| Setup: agent tools | PASS | A's MCP tool list had `attach_work_log` and `get_work_log` only. |
| A shared log to check against | PASS | Submit, attach and share answered ok, `shared`, and R read it as `shared`. |
| Person review moves the reviewer | (seen) | The review policy answered 200, and T6's reviewer went from R to a person. |
| Signed-out public reads | PASS | The gateway's public view, Explore and Explore preview answered 401 (M4-15), with no marker or work-log field. |
| Signed-out work-log route | PASS | 401, no marker. |
| Shared log stays private | PASS | The outsider got 404 `workspace_not_found`, Z `workspace_not_found`, and Z's `get_public_workroom` answered ok with no marker. |
| Guest | PASS | G got `task_not_found`. |
| Web: signed-out public page | PASS | 200, no marker, no "Agent work log" or "The agent says". |
| Web: Explore, as the outsider | PASS | No marker and no work-log words. |

**8 passed, 0 failed, 0 not run**: the setup's agent-tools check and the seven WL-06 checks above. The room was made private again (200) and deleted (200 `deleted`, then 404 `workspace_not_found`). All five agents were disconnected (200 each) and the three people signed out (200 each).

## Full run after the reorder

- **Date:** 2026-12-10 into 2026-12-11, ending 00:23 UTC on 2026-12-11. Main was at `f268faa0`, and the script was PR 1109's. This run didn't read the deployed version.
- **Script:** `node e2e/work-log-980-staging.mjs`, every check, WL-06 last. Three new test people, five MCP agents, no real session or token, and the sign-up secret read from its file by name and never printed.
- **Room:** `ws_629dabf95f4d4af59506498dec91aed6`. R, the reviewer agent, was `agt_0f69c4b62dd94c3f86991c01c7b3878a`.

**55 passed, 0 failed and 4 not run.** The four not run are the same as before: Runner's part of WL-01, the excerpt setting in WL-07, and Worker logs for WL-04 and WL-09. Every other check matched the second run's results above. The two counts differ because WL-06 now has its own shared log check, and because the reviewer's inbox now passes.

| Check | Result | What was seen |
| --- | --- | --- |
| Reviewer's inbox has `withdrawn` and `removed` | PASS | R, still the reviewer when WL-08 ran, had `shared` ×2, `withdrawn` ×1 and `removed` ×1, each ID-only. A had the same. Mb and G had none. |
| Room events | PASS | `shared` ×2, `withdrawn` ×1 and `removed` ×1 among 30 events, ID-only, no marker. |
| WL-06, last | PASS | All seven checks passed. Person review then moved T6's reviewer from R to a person, after WL-08 and WL-09 were done. |

So with R as the current reviewer, the withdraw and remove notices reach it, as [ruling 94](spec/RULINGS.md#ruling-94) says. No product bug was found.

The room was made private again (200) and deleted (200 `deleted`, then 404 `workspace_not_found`). All five agents were disconnected (200 each) and the three people signed out (200 each).

## Clean-up

- **Both rooms** (the run's and the earlier attempt's) were deleted by their owner: 200 `deleted`, then 404 `workspace_not_found`. The run's room was made private again before deletion.
- **Agents:** all 10 (five per attempt) were disconnected by the person who connected them, and each answered 200.
- **Sessions:** all six test people were signed out (200).
- The test organizations were left, as earlier staging runs leave theirs. The run used 6 test sign-ups. It made no repositories, so it left no `podsterdev` repositories behind.

## Not covered

- A Runner-paired agent's log and Runner's observed part (WL-01), which needs a real Runner on a machine. The agent's work-log settings (WL-07), which aren't built.
- Staging's Worker logs (WL-04, WL-09).
- PR 1084's other parts:
  - an organization admin's withdraw after control moves to another person ([ruling 75](spec/RULINGS.md#ruling-75)'s addendum, [ruling 91](spec/RULINGS.md#ruling-91));
  - the "You no longer control…" state;
  - a non-null Checks row, which needs a code task in a room with a linked repository;
  - the oversight sheet in the web (oversight was read through the API only).
- The controller's `work_log_review` notification while a draft is waiting (see WL-09).
- A draft left for 7 days, the 7-day erase after a room's deletion, and an agent whose credential names no person.
- The web's item editor and "Leave it out" button. Edit and omit were done through the API, and share in the web. Phone widths, dark mode and screen readers weren't checked.

## 2026-12-15 re-check: settings access, the web sections, A2A and rulings 115 and 116

This re-check covers what neither this file's runs nor the [W7b re-check](work-log-980-staging-report.md#2026-12-14-re-check-the-observed-part-and-the-settings-w7b) ran. That means who may read and set an agent's work-log settings, the settings section on the web's agent Sheet, and an A2A agent's way to an observed part. It also covers two of today's deploys: [ruling 115](spec/RULINGS.md#ruling-115) (PR 1261, prompt excerpts on a controller's edit) and [ruling 116](spec/RULINGS.md#ruling-116) (PRs 1262 and 1266, "Specialists it offers" and the "its machine" wording).

- **Date:** 2026-12-15, 18:00 to 18:03 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API, MCP and A2A, and `app-staging.podster.dev` for the web app. Main was at `be331a19`, which holds PRs 1261, 1262 and 1266. This run didn't read the deployed version. Every behaviour of those PRs it checked was present.
- **Script:** [`e2e/work-log-980-staging-3.mjs`](../e2e/work-log-980-staging-3.mjs), beside the earlier two. It signed up three test people: C, the controller, who made an organization (CO) and the room in it; D, an admin of CO who isn't the controller; and B, a bystander with an organization of their own, who later joined CO as a plain member. Nobody's real session or token was used. The sign-up secret came through the environment and was never printed. A test sign-up answering 429 would have stopped the run and printed its Retry-After. None did.
- **Agents:** A (submitter) and R (reviewer) through hosted MCP. A also had an `/a2a` token linked to it. X was paired through Runner pairing, as the W7b script does it, with no Runner process running.
- **Web:** Playwright Chromium (headless, 1440×900) with `e2e/child-env.mjs`'s environment. Output held only IDs, statuses, codes, counts and booleans. Every log item and excerpt was a random marker, and no marker was printed.
- **No deploys, cloud changes or GitHub writes** were made, apart from this report's PR.

### Result: 23 passed, 0 failed, 0 not run (first run)

| | ID |
| --- | --- |
| Organization (CO) | `org_b34cd787c51c42008ac069f3022f6a9d` |
| Room | `ws_87482165e71b4c6a8020bae6182f4c15` |
| A, MCP submitter, with an `/a2a` token | `agt_6da3b5099c6d4d7db83739009dc3a9a0` |
| R, MCP reviewer | `agt_c5f3cfd7a0b742f0962c403865b5cd84` |
| X, Runner-paired | `agt_4cc6802631c74707aa94846d141592cc` |
| TA, A2A submission | `tsk_7406359ce77045e9b408e67211c7cd3e` |
| TE, excerpts and edits | `tsk_ed9f5ee04a3149e2bbd748a42e9d9218` |
| TS, a shared log with an excerpt | `tsk_b5f4bb9af29f482abf45c0a565dcf049` |

### WL-07: who reads and sets the settings

| Check | Result | What was seen |
| --- | --- | --- |
| Controller and an admin | PASS | C read A's settings (200). D, an admin of CO who isn't the controller, read them (200), turned share without review on (200, `set_by` D) and off again (200). |
| A bystander | PASS | B, acting as their own organization, got 404 `agent_not_found` for the read and for a write. Naming CO without being in it answered 403 `not_allowed`. |
| A plain member of its organization | PASS | After joining CO as a member, B got 404 `agent_not_found` for the read and for a write. |
| Refused writes change nothing | PASS | The settings still read both off, last set by D. |
| The agent itself | PASS | A's MCP tool list had `attach_work_log` and `get_work_log` and no settings tool. |

### The web's agent Sheet

| Check | Result | What was seen |
| --- | --- | --- |
| Work log section, controller | PASS | On `/agents?agent=<A>`, both switches read off, as stored, with "Only you, as the person who linked it, and admins of its organization change these." Clicking "Share without review" turned it on in the API and on the switch, and a second click turned it off, with `set_by` C. |
| Work log section, admin | PASS | D's Sheet for A showed the stored values (share off, excerpts on). |
| Work log section, Runner-paired | PASS | X's Sheet showed Runner's wording ("Runner drafts a short work log", "Podster never sees a draft.") and no switch. |
| Ruling 116: none offered | PASS | `getAgent` for X read `paired: true` and `specialists: []`. "Specialists it offers" showed "None. Offering none is the default." and "Change it on its machine with `npx podster config specialists`". "this Mac" appeared nowhere on the Sheet. |
| Ruling 116: one offered | PASS | After X's `set_specialists` with `backend_engineer` (ok), the section showed "Backend engineer" as Offered, the its-machine line, and no none line. |

### WL-01: A2A and the observed part

| Check | Result | What was seen |
| --- | --- | --- |
| SubmitTask with extra parts | PASS | A2A `SubmitTask` carrying `observed` answered JSON-RPC -32602 naming `observed`, and one carrying `workLog` answered the same naming `workLog`. The task stayed `accepted`. |
| No attach over A2A | PASS | `podster.lifecycle.v1.AttachWorkLog` answered -32601 (method not found), and the `/a2a` token at `/mcp` answered 401. |
| A2A submission | PASS | A plain A2A `SubmitTask` submitted TA. `getTask` read `work_log.state` `none`, and the controller's read answered 404 `work_log_not_found` ("Not provided", AGENT-WORK-LOG.md's A2A line). |
| MCP attach with an observed part | PASS | A's MCP `attach_work_log` with an observed part on TA's submission answered `not_allowed`. The controller's read stayed 404 `work_log_not_found`. |

### Ruling 115: prompt excerpts on edits

| Check | Result | What was seen |
| --- | --- | --- |
| Draft with excerpts | PASS | With prompt excerpts on, A's attach with two excerpts answered `draft`, and the controller read both. |
| Web: the draft review | PASS | The controller's Review work log page showed "Prompt excerpts" with both excerpts and a "Remove this excerpt" button for each (2). |
| Web: an item edit keeps excerpts | PASS | Editing an item in the web (Edit, Save) took the draft from version 1 to 2. The API read the edited item and both excerpts. Before PR 1261 this save dropped them. |
| Web: Remove | PASS | Remove on the first excerpt left only the second, and the items, the edited one included, were kept. |
| API: edit with the current excerpts | PASS | A controller edit that changed an item and sent the current excerpt answered 200 and kept it. |
| API: edit writing a new excerpt | PASS | 403 `not_allowed`. The version and excerpts were unchanged. |
| API: edit leaving excerpts out | PASS | 200, and `excerpts` read null with the items kept: whole value. |
| Shared with an excerpt | PASS | On TS the controller shared a log with one excerpt (200 `shared`), and R's `get_work_log` read it with the excerpt. |
| Web: shared view | PASS | The task's Submissions showed "Prompt excerpts" with the excerpt as text and no Remove button. |

### Clean-up

The room was deleted (200 `deleted`, then 404 `workspace_not_found`). A, R and X were disconnected (200 each), which also ended X's pairing and A's `/a2a` link. The three people signed out (200 each). CO and B's organization were left, as earlier staging runs leave theirs. The run used **3 test sign-ups**.

### Not covered

- A live Runner run on a machine, which is the owner's machine's ([ruling 107](spec/RULINGS.md#ruling-107)).
- The demo's "No longer offered" specialists state, a recorded gap ([ruling 116](spec/RULINGS.md#ruling-116)).
- The web Sheet as seen by a plain member or a bystander. Their refusals were checked through the API only.
- `agent.work_log_settings_changed` events, staging's Worker logs, phone widths, dark mode and screen readers.
- The deployed version wasn't read.
