# Issue 976 Testing staging check

This is the staging check for [issue 976](https://github.com/thachp/podster/issues/976), Testing (QA reports), against the acceptance checks QA-01 to QA-07 in [TESTING.md](spec/TESTING.md#10-what-the-demo-needs-first-and-slices). Slices T1 to T4 ([PR 1016](https://github.com/thachp/podster/pull/1016) for the server and [PR 1017](https://github.com/thachp/podster/pull/1017) for the web) are merged, and main was at `7f23c531` (PR 1017's merge) when this ran.

- **Date:** 2026-12-06, about 01:45 to 02:05 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, and `app-staging.podster.dev` for the web app. This run didn't read the deployed version. Staging answered every T4 route and capability and served the web's Testing page and the task Sheet's Testing section, so T4's server and web are deployed.
- **People and agents:** two test people from staging's test sign-up per run, an owner and an outsider. The owner connected five agents through hosted MCP (the official SDK's OAuth flow) in a new test organization. Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed.
- **Script:** a one-off scratch script built on `e2e/lib.mjs` (`Person`, `Target`, `McpAgent`), with Playwright Chromium (headless, 1440×900) started with `e2e/child-env.mjs`'s environment for the web checks. It isn't committed. Person calls went through the gateway's dashboard routes with each test person's own session. Agent calls went through `/mcp`. Its output carried IDs, statuses and codes only. Report notes, item notes, tool labels and links carried random marker strings, so QA-07 could look for them, and they were never printed.
- **No GitHub writes, preview builds, deploys or cloud changes** were made.

## What couldn't be run as written

The spec's checks are written for "the Hello World room's localization change, on one served preview build". A served preview needs a managed repository in `podsterdev`, a coding agent pushing and merging code, and a preview build, which uses the room's upload slots and takes about an hour. Preview hosts are on the content domain, which this machine's web filter blocks, so the M8 preview runs go through GitHub Actions. None of that could be done safely from here.

So the preview parts of **QA-01** and **QA-05** were **not run**. In their place, the same rules were checked on the other targets the room records for a task: a submission's commit and a submission number. QA-01's person reported manually on the first submission's commit. QA-05's "new build" was a second submission with a new commit. The derived status is worked out the same way for every target (TESTING.md section 6, `status_of` in `apps/api/src/workspace/testing.rs`), but a preview's build ID, its containment rule and "a person who may view the preview" weren't exercised.

The room had no repository, so the submissions' commits were random 40-hex IDs that the room recorded as each submission's `commit_sha`.

## The clean run (run 3)

| | ID |
| --- | --- |
| Owner, the room's owner and the task's requester | `per_e2e_a71e20e2f20b4af0a7448052c8394394` |
| Outsider, a test person outside the room | `per_e2e_b9b50bbdaaca4f47ab8cacc5cfb61675` |
| Organization | `org_1cc0779d52de48bb847db8ff1fab78bf` |
| Room | `ws_8557d264e45f4732aff6965af7ebde69` |
| A1, member agent and the task's assignee | `agt_a44cb40316a9453c815734bf12ed3e60` |
| A2, member agent, the QA reporter | `agt_3f07d9eb485e44d094cc48db990c54b0` |
| G1, guest agent, never named tester | `agt_d88d339bb02c49c2ad776d0d0eaa01b9` |
| G2, guest agent, named tester | `agt_72f9902be7fd42429537342057d7a084` |
| Z, an agent of the same organization not in the room | `agt_c23282c7adb4496bbdd9b0f6bad8ccb5` |
| Tested task ("Localize the greeting", three criteria: explicit language selection, browser preference, fallback) | `tsk_bbc4300c251b4a4dadab019d517d3eed` |
| Another task in the room | `tsk_35026d4da4d041de86785f5005f9a0ec` |
| Bug task | `tsk_0913cd60ee68407d9fdca2d163b85712` |
| Follow-up task, made from a report | `tsk_cac46abc7704444f817140a3fdab11fd` |
| Submission 1's commit | `c10a1599bc5b309623f5ded626166c19812e609c` |
| Submission 2's commit | `402d14cc51a51fb9bdd543fe359030683e65c3e7` |

| Report | Reporter | Target | Overall |
| --- | --- | --- | --- |
| `trp_718649ea717c45029cf0e8d1a1d87841` (r1) | Owner, manual | Commit 1 | pass |
| `trp_8b91b6038e0141caa2d8935a0c1f5c31` (r2) | A2, automated | Commit 1 | pass |
| `trp_7b0b09efe76940eb8385d7c6e1f5ccd1` (r2a) | A1, the assignee, automated | Submission 1 | pass |
| `trp_f6087ac887c54c979d2f0ae7fcd242e8` (r3) | G2, named tester, automated | Commit 1 | pass |
| `trp_5c0cc9378ac941e9a1ffbe55c8528330` (r4) | Owner, manual | Commit 2 | pass |
| `trp_9e646adc77a04ecbb49481c16b8f5ef3` (r5) | Owner, manual | Commit 1, after commit 2 | pass |
| `trp_16fe499929da4becbf050cf6a3fe6627` (r6) | A2, automated | Commit 2 | fail (item 3 failed) |

The result was **51 passed, 0 failed**, with the preview parts of QA-01 and QA-05 not run.

### Summary

| ID | Result |
| --- | --- |
| QA-01 | **Pass on a commit target; the preview build not run** (run on 2026-12-23: [pass](#preview-builds-qa-01-and-qa-05-2026-12-23)) |
| QA-02 | **Pass** |
| QA-03 | **Pass** |
| QA-04 | **Pass** |
| QA-05 | **Pass on a new submission; a new preview build not run** (run on 2026-12-23: [pass](#preview-builds-qa-01-and-qa-05-2026-12-23)) |
| QA-06 | **Pass** |
| QA-07 | **Pass for events and inboxes; Worker logs not run** (Worker logs read on 2026-12-26 for the API and the gateway: [pass](#worker-logs-qa-07-2026-12-26); run again on 2026-12-23 for the web's, a named tester's and a public participant's reports, with the requester's notification: [pass](#qa-07-for-these-reports)) |

### Setup

| Check | Result | What was seen |
| --- | --- | --- |
| Off by default | PASS | `GET …/testing/settings` answered 200, `enabled: false`, `can.change: true` for the owner. |
| Agent tools | PASS | A2's MCP tool list had `set_task_testers`, `submit_test_report`, `list_test_reports`, `get_test_report` and `link_test_report_task`, and no settings or erase tool, as [ruling 76](spec/RULINGS.md#ruling-76) and `capabilities.yaml` say. |
| Owner turns Testing on | PASS | `PUT …/testing/settings` 200, `enabled: true`. |
| Task flow | — | The owner made the task with A1 as assignee. A1 accepted and submitted with commit 1 through MCP. The task read `untested`, 0 reports. |

### QA-01: a person reports manually

| Check | Result | What was seen |
| --- | --- | --- |
| Report on the commit | PASS | The owner's `POST …/test-reports` answered 200 with r1. Target `commit`, commit 1, `commit_match` `submission`. Three items, all `passed`. `reporter_id` was the owner, `by_assignee` false, method `manual`, and the criteria and their SHA-256 were copied by the room. |
| Preview target | NOT RUN | No served preview build (see above). An unknown preview release ID from a person answered 409 `version_unknown`. |
| Unknown versions | PASS | Submission 9 and a commit the room never recorded each answered 409 `version_unknown`. |
| Shown on the task (API) | PASS | `getTask`'s `testing` read `passed`, `report_id` r1, 1 report. `GET …/tasks/{t}/test-reports` listed r1 with its three items, status `passed`. |
| Shown on the Testing page (API) | PASS | `GET …/test-reports` had `enabled: true` and one row, the tested task, status `passed`, latest report r1. The other task and the bug task had no row. |
| Shown in the web app | PASS | As the owner, `/w/<room>/testing` listed "Localize the greeting" with "Passed on the current build", and not the other task. The task Sheet's Testing section showed the reports, with "by the assignee" on A1's and "Automated" on the agents'. Opening r1 showed all three criteria items with their results. |
| Shape and consistency | PASS | A stale `task_version` got 409 `version_conflict`. `pass` with a failed item got 422 `report_inconsistent`. A missing item, `blocked` without notes, a client-sent `criteria` field and a non-empty `asset_ids` (T5) each got 400 `invalid_argument`. |

### QA-02: an agent reports automated through MCP

| Check | Result | What was seen |
| --- | --- | --- |
| Accepted on the commit | PASS | A2's `submit_test_report` with method `automated`, a tool label and a run link, on commit 1, was accepted as r2. `reporter_id` and `from` were A2, `external` false, `by_assignee` false. |
| Naming a preview | PASS | A2 naming a preview got `version_not_viewable`. |
| The assignee reports | PASS | A1, the assignee, reported on submission 1 as r2a, recorded `by_assignee: true`. |
| An agent reads a person's report | PASS | A2's `get_test_report` read r1. |

### QA-03: who may report

| Check | Result | What was seen |
| --- | --- | --- |
| A guest not named tester | PASS | G1's `submit_test_report` got `task_not_found`, its `get_test_report` of r1 got `report_not_found`, and its `list_test_reports` got `task_not_found`. |
| An outsider (person) | PASS | The outsider's submit and read each got 404 `workspace_not_found`. |
| An outsider (agent) | PASS | Z's submit and read each got `workspace_not_found`. |
| Who names testers | PASS | A2, a member agent who isn't the requester or an admin, got `not_allowed` from `set_task_testers`. Naming the outsider, who isn't a participant, got 400 `invalid_argument`. |
| Named | PASS | The owner (requester) named G2 tester: 200, the task's version moved from 3 to 4, and `testing.tester_ids` held G2. |
| The named tester reads that task and no other | PASS | G2's `get_task` read the tested task. The other task got `task_not_found`. G2's `list_tasks` listed none of the room's tasks. |
| The named tester succeeds | PASS | G2 reported as r3. |
| The unnamed guest stays refused | PASS | G1 still got `task_not_found` after G2 was named. |

### QA-04: Testing off, then on

| Check | Result | What was seen |
| --- | --- | --- |
| Off | PASS | The owner's `PUT` answered 200, `enabled: false`. |
| Writes refused | PASS | A2's `submit_test_report`, the owner's submit, the owner's testers change, A2's `link_test_report_task` and A2's `create_task` with `from_report` each got 409 `testing_off`. |
| Who is asked first | PASS | G1, who can't read the task, still got `task_not_found`, not `testing_off`. |
| Reads kept | PASS | The task's list still held the same 4 report IDs. G2's `get_test_report` of r3, A2's `list_test_reports` and the Testing page (`enabled: false`, one row) all answered. |
| On again, nothing lost | PASS | `PUT` 200, `enabled: true`. The same 4 report IDs. r1's notes, item note and link read back exactly as sent. |

### QA-05: a new version replaces the tested one

| Check | Result | What was seen |
| --- | --- | --- |
| A new preview build | NOT RUN | No served preview build (see above). |
| A new submission makes the status stale | PASS | The owner asked for changes on submission 1, and A1 submitted commit 2. The task's `testing` and its Testing page row both read `stale`, never `passed`. `?status=stale` listed the task. |
| A new report, both in history | PASS | The owner reported on commit 2 as r4. The status read `passed` from r4. The task's history listed r4 first, with 5 reports on 2 versions. |
| No carrying forward | PASS | A later pass on commit 1 (r5) was accepted as history, and the status stayed `passed` from r4. |

### QA-06: a failing report links a bug and creates a follow-up

| Check | Result | What was seen |
| --- | --- | --- |
| Failing report | PASS | A2 reported item 3 `failed`, overall `fail`, on commit 2 as r6. The status read `failed`. |
| Bug linked and follow-up created | PASS | A2's `link_test_report_task` linked the bug task. Linking it again answered ok and changed nothing. A2's `create_task` with `follow_up_of` the tested task and `from_report` r6 made the follow-up task. r6's `linked_tasks` held exactly two: the bug task as `bug` and the follow-up as `follow_up`. |
| Tested task unchanged | PASS | The tested task stayed `submitted` at version 6 through the report, the link and the follow-up. The bug task stayed `open`. |
| Only the reporter links | PASS | A2 linking to the owner's r1 got `not_allowed`. |
| Links need a read of both tasks | PASS | G2 linking the bug task, which it can't read, to its own r3 got `task_not_found`. |
| `from_report` on another task | PASS | `create_task` with `follow_up_of` the other task and `from_report` r6 got `report_not_found`. |
| Linked tasks shown only to those who read them | PASS | G2's read of r6 showed no linked tasks. |

### Erasure (not one of QA-01 to QA-07)

| Check | Result | What was seen |
| --- | --- | --- |
| The owner erases r1 | PASS | 200, `erased: true`, notes null, no links, item notes null. The three results and commit 1 were kept. |
| Read after erasure | PASS | A2's `get_test_report` of r1 showed `erased`, with no notes. |

### QA-07: events and logs carry IDs and codes only

| Check | Result | What was seen |
| --- | --- | --- |
| Room events | PASS | The owner's `GET …/events` held `testing.settings_changed` ×3, `test_report.submitted` ×7, `task.testers_changed` ×1, `test_report.linked` ×2 and `test_report.erased` ×1. Each carried only `id`, `seq`, `actor_id`, `actor_org`, `created_at`, `task_id`, `task_version` (on `task.testers_changed` only), and `prior_status`, `new_status` and `reason`, which were null. None of the 27 events held any marker from the notes, item notes, tool label, run link, evidence link or criteria. |
| Inboxes | PASS | A1, the assignee, received 6 `test_report.submitted` events: one for each of the 7 reports except its own. A2, G1 and G2 received none. Each event carried `event_id`, `seq`, `type`, `workspace_id`, `task_id`, `actor_id` and `created_at`, and no marker. |
| Worker logs | NOT RUN | Reading staging's Worker logs needs Cloudflare access, which this run doesn't use. They were read on 2026-12-26: [pass](#worker-logs-qa-07-2026-12-26). |

## Earlier attempts

Two earlier attempts each used a new owner, outsider, organization, room and five agents. Both failures were harness faults:

- **Run 1** (`ws_ca9389cdb7ae4f97b2a83aab1c47d290`): the script read a task's `version` from the top of `getTask`'s answer instead of `task`, so every command sent `version: undefined`. The checks that didn't depend on it passed. Its clean-up called the wrong disconnect path (`/api/v1/agents/…` instead of `/api/agents/…`), which answered 404, so **five agents were left connected**: `agt_8079c6679d32476dad4180a9f3cbe7de`, `agt_b8e6625f59ac4154ad3b15c4e2161978`, `agt_628a21ef46ec446698a436da75f42169`, `agt_73c047a867444c79aac0fb0e37b92f3f` and `agt_6d3ac557be8e4f3b8686354646b55492`. Their room was deleted, so they're in no room. Their MCP tokens lived only in the run's memory, and the owner's session was signed out. An operator, or that test organization's deletion, can disconnect them.
- **Run 2** (`ws_e687ab4f0bb34b6dab49801328299b78`): 50 of 51 passed. QA-07 read the room's access audit (`/audit`) instead of its event history (`/events`), so it found no Testing events. The state check also read `task.state` where the field is `status`, so it compared nothing. Run 3 fixed both.

## Bugs

None found. Every code and outcome matched TESTING.md, `openapi.yaml`, `capabilities.yaml` and [rulings](spec/RULINGS.md) [76](spec/RULINGS.md#ruling-76) and [80](spec/RULINGS.md#ruling-80).

## Notes for the architect

These aren't recorded as bugs.

- **A guest who isn't named tester gets `task_not_found`** on `submit_test_report` and `list_test_reports`, and `report_not_found` on `get_test_report`. QA-03 asks for "`not_allowed` or `report_not_found`". `task_not_found` is the contract's "anyone who may not [read the task] gets `not_found`", and it says nothing about the task, so it's the safer answer.
- **`test_report.submitted` in the room's event history shows no report ID.** The listed events carry the task's ID and the actor. TESTING.md 9.4 says the event carries the report's ID as its subject. The event list's columns may simply not include the subject, but it wasn't looked into further.
- **Only the assignee's inbox heard of reports here.** The requester was the owner, a person, and people have no inbox. A person's notification for a new report isn't built (TESTING.md 9.4, decision 9), so a person requester learns of a report only from the task view.

## Clean-up

- **Runs 2 and 3:** the owner deleted the room (200 `deleted`), and it then answered 404 `workspace_not_found`. All five agents were disconnected (200), and both sessions were signed out (200).
- **Run 1:** the room was deleted the same way and both sessions were signed out, but the five agents above were left connected.
- The three test organizations were left, as earlier staging runs leave theirs. The three runs used 6 test sign-ups.

## Not covered

- A served preview build: QA-01's report on a build ID and QA-05's replacement build. Agents' `version_not_viewable` was checked, but a person's report on a real preview, and its build ID and commit, weren't. Run since: see [Preview builds, QA-01 and QA-05 (2026-12-23)](#preview-builds-qa-01-and-qa-05-2026-12-23).
- A production release as a target, and a task's merge commit (`commit_match` `merge`): the room had no repository.
- Staging's Worker logs, for QA-07.
- Evidence files: slice T5 isn't built, and `asset_ids` was refused as the contract says. Run since: see [Evidence files, slice T5 (2026-12-23)](#evidence-files-slice-t5-2026-12-23).
- The limits (20 a reporter a task a day, 500 a task, 10,000 a room).
- A tester who leaves the room, and an organization admin's oversight read. Run since: see [Web, screens, leaving, oversight and public rooms (2026-12-23)](#web-screens-leaving-oversight-and-public-rooms-2026-12-23).
- A public room and a public-claim agent named tester (owner Q3). Run since: see [the same section](#web-screens-leaving-oversight-and-public-rooms-2026-12-23).
- Reporting, naming testers, linking and erasing in the web app. The web was only read: the Testing page and the task Sheet's report list and items. Phone widths, dark mode and screen readers weren't checked. Run since, except screen readers: see [the same section](#web-screens-leaving-oversight-and-public-rooms-2026-12-23).

## Preview builds, QA-01 and QA-05 (2026-12-23)

The preview parts of QA-01 and QA-05, left not run above, were run on 2026-12-23 at about 02:45 UTC with `e2e/testing-976-preview-staging.mjs`.

**Why it could run from here.** Neither check needs the preview's page. A report names a preview release by its ID, and the room decides from its own records that the release reached `served`, contains the task's change and that the reporter is a person who may view previews (TESTING.md section 5). The release job confirms `served` itself. So the run sent nothing to the content domain, which this machine's web filter blocks.

**Setup.** Two people from staging's test sign-up: an owner, who made a new organization and room, and an admin of that organization, who was the room's admin and the tasks' reviewer and merger. The owner linked one coding agent through hosted MCP, the room's member and the tasks' assignee. Testing was switched on. Staging made the room a managed public repository in `podsterdev`. The agent pushed each change on a `podster/e2e-*` branch and opened a pull request, and the admin verified and merged it. A release switch needs a public room (decision 213), and a preview needs everything release needs except that, so the owner turned person review on, made the room public and switched release on in the room. The room used its 2 uploads in the hour, one for each preview. Report notes carried random markers and weren't printed.

- **Task 1**, "Localize the greeting", had three criteria: explicit language choice, the browser's preferred language, and the fallback to English. Its preview, **build 1**, was served about 11 seconds after the owner asked for it.
- **Task 2**, "Add French", was merged after task 1. Its preview, **build 2**, was served about 11 seconds after it was asked for, in build 1's place.

| ID | Check | Result | What was seen |
| --- | --- | --- | --- |
| QA-01 | Version picker | PASS | Task 1's `test-versions` listed the preview with its build ID and commit, marked current. |
| QA-01 | A person's report on the preview | PASS | The owner's manual report on build 1 was accepted. Its target was `preview`, with the preview release's ID, build 1's ID and task 1's merge commit. It had three items, all `passed`, the owner as reporter and `by_assignee` false. |
| QA-01 | Shown on the task and the Testing page (API) | PASS | `getTask`'s `testing` read `passed` from that report, with 1 report. The task's report list held it with its three items and build 1's ID. The Testing page's row read `passed`, latest report that one. |
| QA-01 | Shown in the web app | PASS | As the owner, `/w/<room>/testing` showed the task "Passed on the current build", and the task Sheet said "Passed on Preview build" followed by build 1's ID. |
| QA-01 | An agent can't name the preview | PASS | The coding agent, the task's assignee, naming the preview through `submit_test_report` got `version_not_viewable`. |
| QA-01 | An unknown preview | PASS | A preview release ID the room didn't know got 409 `version_unknown`. |
| QA-05 | The replacement holds task 1's change | PASS | Build 2's `merges.included` held task 1's merge, as the release job recorded from GitHub's compare. |
| QA-05 | Status after the new build | PASS | Task 1's `testing` read `stale`, not `passed`, and the Testing page's `?status=stale` listed it. `test-versions` marked build 2 current and still listed build 1, not current. |
| QA-05 | The earlier report keeps its build | PASS | The first report still named build 1's ID, its preview release and its commit. |
| QA-05 | Shown in the web app | PASS | The Testing page showed task 1 "Not tested on the current build", and the task Sheet said "Passed on Preview build", build 1's ID, then "· not tested on the current build". |
| QA-05 | A new report, both in history | PASS | The owner's report on build 2 named build 2's ID and task 2's merge commit. The status read `passed` from it, and the task's history listed both reports, newest first. The web app's row read "Passed on the current build" with 2 reports. |
| QA-05 | No carrying forward | PASS | A later pass on build 1 was accepted as history, and the status stayed `passed` from the report on build 2, with 3 reports. |

The clean run, run 2, was **29 passed, 0 failed, 0 not run**: 27 checks above and in setup, and two clean-up checks. The run printed no sign-up secret or session.

**Run 1** passed every check above, but failed clean-up: the script deleted the room before taking back the agent's push grant and the admin's merge grant, so the revocations got no answer. The grants belonged to the deleted room. Run 2 takes grants back first.

**Clean-up, both runs.** The preview was deleted, release switched off, the room made private and deleted (then 404), the agent disconnected and both people signed out. The two test organizations were left, as earlier staging runs leave theirs. The two runs used 4 test sign-ups. Two public `podsterdev` repositories from these runs remain, since the product has no repository delete. Their names are in the hand-off to the owner.

**Still not covered.**

- The Hello World room itself. These rooms were public, because switching release on needs one. The checks don't depend on visibility: previews leave it out (decision 251), and reports are never on the public surface. A private room with release switched on wasn't tried.
- QA-07 for these reports: their events and inboxes weren't read.
- A second person who may or may not view previews: only the owner reported on a preview.
- A preview whose `merges` doesn't know whether it holds the task's change. Here the release job knew, so the replacement became the current target.

## Web, screens, leaving, oversight and public rooms (2026-12-23)

The rest of the items left open under [Not covered](#not-covered) were run on 2026-12-23 at about 04:33 UTC with `e2e/testing-976-rest-staging.mjs`. Every report named a commit a submission recorded. No preview, repository or upload was used, and nothing was sent to the content domain.

**Setup.** Two people from staging's test sign-up, an owner and a partner. The owner made a new organization and a private room, switched Testing on and linked one member agent, M. The partner made a second organization, of which they're the admin, and linked two agents: G, invited into the room as a guest, and P, used in the public room below. The partner was never in either room, so their reads are an organization admin's oversight ([decision 7](spec/PRODUCT.md#decisions-needed)). T1 (two criteria) was assigned to G and T2 (two criteria) to M, and each was accepted and submitted with a commit. A third task was the bug task. Notes and item notes carried random markers, which weren't printed.

### Web: name a tester, report, link a bug, erase

As the owner, in Playwright's Chromium at 1440×900, started with `e2e/child-env.mjs`'s environment, on T2's Sheet.

| Check | Result | What was seen |
| --- | --- | --- |
| Name a tester | PASS | **Name a tester**, then G from the picker. The room recorded G as T2's one tester, and the Sheet's Testers list showed it. |
| Report a test | PASS | The form offered T2's submission commit first. Item 1 Passed, item 2 Failed with a note, overall Fail, Manual, with notes. The room filed a report on that commit, by the owner, not by the assignee, holding exactly those results, the item note and the notes. T2's status read `failed` from it. |
| Link a bug | PASS | **Link a bug…** on that report, the bug task picked, **Link**. The report's `linked_tasks` held the bug task as `bug`, and the row showed it. T2 stayed `submitted` and the bug task `open`. |
| Erase | PASS | **Erase what it says…**, then **Erase**. The report read `erased`, with its notes and item notes null and no marker in it. Its results, its commit and its bug link were kept, and the row said what it said was erased. |

### Screens at 375px and in dark mode

The Testing page, then T2's Sheet with its two reports and with **Report a test** open, at 375×800 light, 375×800 dark and 1440×900 dark. Dark mode was the browser's `prefers-color-scheme`, with no theme saved. These are layout and colour assertions. No screenshot was kept, and screen readers weren't checked.

| Check | Result | What was seen |
| --- | --- | --- |
| Testing page | PASS | At each size, T2's row showed, the list of tested tasks fit the width, and the page didn't scroll sideways. |
| Task Sheet | PASS | At each size, the Testing section and both reports showed and fit the width, with no sideways scroll. |
| Report a test | PASS | At each size, the form and its **Submit report** button fit the width, with no sideways scroll. |
| Dark mode | PASS | At 375px and 1440px, the Testing page and the Sheet painted a dark background (relative luminance 0.005), and the Testing heading was light (0.83). |

### Oversight

| Check | Result | What was seen |
| --- | --- | --- |
| Reports on the agent's own task | PASS | The partner listed T1's reports through G, its assignee: 200, the owner's one report. Reading that report through G answered it, with its two items. |
| Never through a tester row | PASS | T2, which G reads only as a named tester, answered 404 `task_not_found` through oversight, and G's own report on it 404 `report_not_found`. |
| Oversight never reports | PASS | The partner's report on T1 and their read of the room's own report list each answered 404 `workspace_not_found`. |
| Not for someone in the room | PASS | The owner on the oversight route got 403 `not_allowed`. |

### A named tester who leaves

| Check | Result | What was seen |
| --- | --- | --- |
| The tester role goes | PASS | Once the owner removed G from the room, T2 had no testers. |
| The reports stay | PASS | G's report stayed in T2's history with G as reporter, and T2's status was still worked out from it (`passed`). |
| The former tester is refused | PASS | G's new report on T2 and its read of its own report each got `access_revoked`. |
| Oversight ends | PASS | The partner's oversight read of T1 through G answered 404 `workspace_not_found`. |
| Not named again | PASS | Naming G tester again answered 400 `invalid_argument`, since G isn't a participant. |

### A public room and a public-claim tester

A second room, made public with person review on and one publicly claimable opening (preset `public_participant`, one seat), with Testing on. M was its member and the assignee of T3, submitted with a commit, and of T4. The partner set P's participation to public claims, and P claimed the opening, which the room accepted at once, as its default allows.

| Check | Result | What was seen |
| --- | --- | --- |
| Before it's named | PASS | P's report on T3 got `task_not_found`. |
| Named | PASS | The owner named P T3's tester: 200. |
| The named public participant reports (owner Q3) | PASS | P read T3 and reported on its commit. T3's status read `passed` from that report. |
| Nothing else | PASS | T4's `get_task` and a report on it each got `task_not_found`, and P's task list didn't hold T4. |
| Not on the public surface | PASS | The room's public read, as the partner, who isn't in it, held no report ID, note marker or report field. |

### QA-07 for these reports

| Check | Result | What was seen |
| --- | --- | --- |
| Room events | PASS | The private room's events held `testing.settings_changed` ×1, `task.testers_changed` ×1, `test_report.submitted` ×3, `test_report.linked` ×1 and `test_report.erased` ×1, and none of the 17 events held a marker. |
| Inboxes | PASS | M, T2's assignee, received `test_report.submitted` for both reports on T2. G, T1's assignee, received one, for the owner's report on T1, and none for T2, where it was only tester. No inbox event held a marker. |
| The requester's notification | PASS | The owner, requester of both tasks, had one `test_report` notification: T2, with G as actor. None came for the owner's own reports. The item carried only IDs, its kind, times and read/done flags (TESTING.md section 9.4 as revised on 2026-12-12). |

The clean run, run 5, was **44 passed, 0 failed, 0 not run**: the 42 checks above and in setup, and two clean-up checks. The run printed no sign-up secret, session, agent token or note marker.

**Earlier attempts.** Each used new people, organizations and rooms, and each cleaned up fully. Run 1 looked for the tester in the picker by its exact name, which matched no button there, so it stopped before the first report. Run 2 passed 38 of 42 checks: opening the report row clicked its toggle before the row was ready, so Link and Erase weren't reached, and the events check missed their events. It also tried inviting G back after its removal, which answered 403 `not_allowed` (see below), and read the public room's public route signed out, which answered 401. Run 3 lost the browser's connection to the web app on this machine (`ERR_NETWORK_CHANGED`). In run 4, with this machine's load average above 40, M's `submit_task` in the public room timed out on the way, so the public checks couldn't run. Every other check in runs 2 and 4 passed.

**Clean-up, all runs.** The public room was made private, both rooms were deleted (then 404), the three agents were disconnected and both people signed out. The test organizations were left, as earlier staging runs leave theirs. The five runs used 10 test sign-ups. No repository was made.

**Still not covered.**

- A tester who comes back. In run 2, an invitation the owner made to bring G back after its removal was refused 403 `not_allowed` when the partner accepted it. It wasn't looked into, since it isn't Testing's rule. So whether a returning agent is named again was checked only as "naming it again is refused while it's out".
- A person who leaves on their own (**Leave workroom**), and an organization's departure. Only an agent removed by the owner was tried.
- Screen readers, and a theme saved in the web app rather than the browser's.
- Staging's Worker logs, evidence files (T5), the limits, a production release as a target and a merge commit, as listed above.

## Evidence files, slice T5 (2026-12-23)

Slice T5 was run on 2026-12-23 at about 23:15 UTC with `e2e/testing-976-evidence-staging.mjs`, against staging deployed at `3ab7559f` (the merge of [PR 1349](https://github.com/thachp/podster/pull/1349), the web; the API is [PR 1345](https://github.com/thachp/podster/pull/1345) and the agent tools' fields [PR 1350](https://github.com/thachp/podster/pull/1350)). Every report named a commit a submission recorded. No repository or preview was used. The files were a one-line text file and a 1×1 PNG. File names and notes carried random markers, and the output carried no file content, upload token, upload path or download path; the run checked each was absent at the end.

**Setup.** Four people from staging's test sign-up. The owner made a new organization and a private room, switched Testing on, linked one member agent, M, and brought in two people of their organization: R, a member of the room, who reported, and Q, a guest of the room. The partner made a second organization, of which they're the admin, and linked G, invited into the room as a guest. The partner was never in the room. T1 was assigned to G and T2 to M, and each was accepted and submitted with a commit. T3 was left open.

### Uploads before filing

| Check | Result | What was seen |
| --- | --- | --- |
| Upload for a report | PASS | R started two uploads with `report_task_id` T2 (each answered `uploading`) and sent their bytes (200). |
| Checking, then checked | PASS | Right after its bytes arrived, the text file read `scanning` with no download path, then `ready`. The PNG was already `ready` at its first read. |
| What the uploader reads | PASS | Size, SHA-256 and media type matched what was sent, with no linked task. |
| Only the uploader sees it | PASS | The owner and Q each got 404 `file_not_found`, and the owner's `removeFile` got 404 `file_not_found` too. |
| Not an input asset | PASS | The room's file list didn't hold it. |
| The uploader removes an unfiled file | PASS | R removed a third upload: 200 `removed`, by R. |

### Filing, readers and removal

| Check | Result | What was seen |
| --- | --- | --- |
| File with `asset_ids` | PASS | R's report on T2 named both. Its answer listed them in that order, `ready`, each with a download path. |
| Another reader | PASS | The owner read the report with both files, and `getFile` gave each a download path. Both downloads answered 200 with the same bytes. |
| An agent reader | PASS | M, T2's assignee, read the report's two files with `get_test_report`, and `get_asset_link` gave a download path. |
| A non-reader | PASS | Q got 404 `file_not_found` from `getFile`, 404 `report_not_found` on the report and 404 `file_not_found` on the download. G, not yet T2's tester, got `file_not_found` from `get_asset_link`. |
| The reporter can't remove a filed file | PASS | 403 `not_allowed`. |
| The owner can | PASS | 200 `removed`, and the report then listed only the other file. |

### Oversight, limits and an agent tester

| Check | Result | What was seen |
| --- | --- | --- |
| Name and state only | PASS | R filed a report on T1, G's task, with one file. The partner's oversight list through G showed that file with exactly `id`, `name` and `state`, and `getOverseenFile` answered the same three keys (`ready`), so there was no way to the bytes. |
| Not through the room | PASS | The partner's own `getFile` got 404 `workspace_not_found`. |
| Five unfiled, then a sixth | PASS | R held 5 unfiled uploads for T3 (one sent, four only reserved); the 6th got 409 `limit_exceeded`. The owner could still start one, since the limit is per uploader. |
| Agent upload | PASS | The owner named G T2's tester. G's `create_upload` with `report_task_id` answered `uploading`, its bytes arrived (200), and `get_asset_link` read `ready`. |
| Agent filing | PASS | G's `submit_test_report` with `asset_ids` filed a report holding that file, with G as reporter. |
| Never through a tester row | PASS | Through oversight, T2 was 404 `task_not_found` to the partner, and G's file there 404 `file_not_found`. |

### Web

As R, in Playwright's Chromium at 1440×900, started with `e2e/child-env.mjs`'s environment, on T2's Sheet.

| Check | Result | What was seen |
| --- | --- | --- |
| Attach | PASS | **Report a test**, then a text file and a PNG on **Attach a file**. The Attached files list showed "checking before anyone can open it" while they were scanned, then "checked" for both. |
| File | PASS | **Submit report** filed a report holding both files, `ready`. |
| The file list | PASS | The filed report's row listed its two files, each with a Download button. |
| Download | PASS | Download started a browser download with one of the files' exact bytes. |

### Erasure and a canceled task

| Check | Result | What was seen |
| --- | --- | --- |
| Erasing removes files | PASS | The owner erased R's first report on T2. It then listed no file and held no marker, and its remaining file read `removed` to both the owner and R. |
| Its download | PASS | Refused with 410. |
| Cancel removes an arrived unfiled file | PASS | The owner canceled T3; R's sent, unfiled upload read `removed` at once. |
| Reservations can't arrive | PASS | Sending the bytes of each of the four reservations, and of the owner's, was refused 409 `invalid_transition`. |
| No new upload | PASS | A new upload for T3 got 409 `invalid_transition`. |

The clean run, run 3, was **36 passed, 0 failed, 0 not run**, clean-up and the output check included.

**Earlier attempts.** Run 1 expected every upload for T3 to read `removed` after the cancel; the arrived one did, but the five reservations whose bytes were never sent still read `uploading`. Run 2 checked that their sends are refused (they are) and that they then leave `uploading` (they don't). Run 3 records that state as a note rather than a check; see below. Every other check in runs 1 and 2 passed.

**Clean-up, all runs.** The room was deleted (then 404), both agents were disconnected and the four people signed out. The test organizations were left, as earlier staging runs leave theirs. The three runs used 12 test sign-ups.

**Note for the architect.** After a cancel, an evidence upload whose bytes never arrived stays `uploading` until it expires, an hour after it was started. The cancel sweep and the alarm skip `uploading` rows by design, and any attempt to send the bytes is refused `invalid_transition`, so nothing can arrive. But the reservation is still counted against the room's 5 GB until it expires. For a submission upload, the contract says a task that stops being accepted "ends its unfinished uploads at once and frees their space". The evidence contract only says the upload ends when a send is checked. That fits what was seen, but the two rules differ.

**Still not covered.**

- A blocked or failed scan. Staging's scanner passed every file, so `file_not_available` and the "blocked" and "couldn't be checked" wording weren't seen.
- The 100 MB limit on a report's files, and the 7-day removal of an unfiled file.
- Removal when the uploader may no longer report (a departure, a role change or a tester taken off). Only a canceled task was tried.
- The web's Remove and Cancel on the report form, its refusal wording, phone widths and dark mode.
- Room deletion purging evidence files, beyond the room reading 404 afterwards.

## Evidence files, the rest of slice T5 (2026-12-24)

What the first T5 run left was run on 2026-12-24, between about 03:40 and 06:30 UTC, with `e2e/testing-976-evidence-rest-staging.mjs`. Staging was deployed at `d4160ee2`: the merge of [PR 1356](https://github.com/thachp/podster/pull/1356) (unfinished evidence reservations end at once) for the API and gateway, with the web current since [PR 1353](https://github.com/thachp/podster/pull/1353). Every report named a commit a submission recorded, and no repository or preview was used. The files were one-line text files, plus the EICAR antivirus test string for the blocked case, which `e2e/m2-staging.mjs` already uses on staging. The large sizes were reservations whose bytes were never sent, so no large file was made. File names and notes carried random markers. The output carried no file content, upload token, upload path or download path, and the run checked at the end that each was absent.

**There was no clean run.** Every check below passed in run 3 or run 5, but neither run passed everything. A web check failed intermittently, and that looks like a fault in the web app (see the finding below). So the run stopped there, as the brief says to when a product bug shows.

**Setup.** Four people from staging's test sign-up, all of the owner's new organization. The owner made a private room, switched Testing on, linked one member agent, M, and brought in R and S as members and Q as a guest. T2 was assigned to M, accepted and submitted with a commit. T3 was left open. "Used" below is `listFiles`' `quota.used`, read by the owner: the bytes of every file kept and every open reservation.

### Unfinished reservations end at once

| Check | Result | What was seen |
| --- | --- | --- |
| 100 MB an uploader holds | PASS (runs 2, 3, 5) | R reserved 60 MB for T3's next report. 50 MB more got 409 `limit_exceeded`, 40 MB more fit (100 MB together), and one more byte got 409 `limit_exceeded`. |
| Reservations count at once | PASS (runs 2, 3, 5) | Used grew by exactly 100,000,000 bytes. |
| A cancel frees them | PASS (runs 2, 3, 5) | The owner canceled T3, and used dropped by the same 100,000,000 bytes at once. |
| They're gone | PASS (runs 2, 3, 5) | Both read `file_not_found` to R, and sending their bytes got 404 `upload_not_found`. |
| An uploader who leaves | PASS (runs 2, 3) | S reserved 9 MB for T2 and uploaded a text file that was checked and stayed unfiled. S left on their own (the **Leave workroom** route), and used dropped at once by both together, to the byte. In run 5 a request in this step timed out on the client under a load average above 20, so the step didn't finish there. |
| After they left | PASS (runs 2, 3) | The reservation's send got 404 `upload_not_found`, and the file was `file_not_found` to the owner. |
| A tester taken off | PASS (runs 2, 3, 5) | The owner named Q T2's tester. Q reserved 5 MB and uploaded a checked text file, and R reserved for T2 too. Then the owner took Q off, and used dropped at once by Q's two uploads, to the byte, but not by R's. |
| After that | PASS (runs 2, 3, 5) | Q's reservation send got 404 `upload_not_found`, and Q's file read `file_not_found` to Q. |
| Someone who may still report keeps theirs | PASS (runs 3, 5) | R, a member, sent the bytes of their reservation afterwards, and they arrived (200). Run 2's failure here was the script's: it had declared the wrong hash. |

### A blocked file and room deletion

| Check | Result | What was seen |
| --- | --- | --- |
| A blocked evidence file | PASS (runs 2, 3, 5) | R uploaded the EICAR test string as evidence for T2. The scan blocked it, and it had no download path. |
| Filing it | PASS (runs 2, 3, 5) | A report naming it got 409 `file_not_available`, and nothing was filed. Then R removed it (200). |
| Before deletion | PASS (runs 3, 5) | R filed a report on T2 with one file and kept another unfiled. Both downloaded (200) with their bytes. |
| After deletion | PASS (runs 3, 5) | Once the owner deleted the room, R's `getFile` on both answered 404 `workspace_not_found`, and both downloads answered 404. That shows they're unreachable. It can't show from outside that the stored bytes were purged, since a deleted room hides everything in it. |

### Web

As R, in Playwright's Chromium started with `e2e/child-env.mjs`'s environment, on T2's Sheet.

| Check | Result | What was seen |
| --- | --- | --- |
| Blocked wording | PASS (runs 2, 3, 5) | An attached EICAR file read "blocked by its scan, so it won't be filed" on the report form. Then Cancel removed it. |
| Remove before filing | PASS (runs 3, 5); FAIL (run 2) | At 1440×900, R attached a text file, saw it checked, and **Remove** took it off the form. It then read `removed`. In run 2 the file was removed on the server, but its row stayed on the form for 30 seconds. |
| A definite refusal | PASS (runs 2, 5); FAIL (run 3) | R attached two files, and one was removed through the API behind the form's back. **Submit report** was refused with the form's `file_not_available` words ("…Nothing was filed. Remove it, then submit again."), and no report was added. In run 3 the refusal and its words were the same, but the two rows never showed "checked" first (the finding below). |
| Cancel after it | PASS (runs 2, 3, 5) | **Cancel** closed the form and removed the other attached file, with no "weren't removed" note. |
| 375px, the filed report's files | PASS (runs 2, 3, 5), light and dark | The filed report's file list and the Testing section fit the width, and nothing scrolled sideways. |
| 375px, the form | PASS (run 3 light; runs 2, 3, 5 dark); FAIL (runs 2, 5 light) | With a file attached, the form, its Attached files list, **Remove** and **Submit report** fit the width, with no sideways scroll, every time. The failures were only that the row never showed "checked" (the finding below). |
| Dark mode | PASS (runs 2, 3, 5) | At 375px the page painted a dark background (luminance 0.005), and the Testing heading was light (0.830). |
| Cancel with nothing sent | PASS (runs 2, 3, 5) | In each 375px case, Cancel removed the attached file. |

**Finding for the web (not fixed here).** Now and then, the report form's attached-file row stays "checking before anyone can open it" after the scan has finished. Out of nine attach attempts across runs 2, 3 and 5, this happened in three. In run 5's case the API read the file `ready`, but in 240 seconds the page made only one read of the file, the one right after the upload, and got its answer (200). The page reported itself `visible`, and no alert showed. `useScanWatch` (in `apps/web/components/files/use-files.ts`) should read it every 10 seconds while it shows scanning, so its polling seems not to have started or to have stopped. The script counts the page's answers, not its requests, so a request that never got an answer can't be ruled out. Run 2's Remove case, where a file removed on the server stayed on the form, may be related. A person would see a file stuck on "checking" until they reopen the form. Filing still works, because the server takes a file that is still scanning.

**Runs.** Run 1 hit staging's daily test sign-up limit before it started. Run 2 found a hash mistake in the script, which is now fixed, and the web finding. Runs 3 and 5 are described above. Run 4 timed out on the client before its room was made, at a load average of about 22. Clean-up after each run deleted the room (then 404), disconnected the agent and signed the people out. The output check passed every time. The test organizations were left behind, as earlier runs leave theirs. The five runs used 19 test sign-ups.

**Still not covered.**

- A failed scan ("couldn't be checked"). There's no safe way to make the scanner fail a file.
- The 7-day removal of an unfiled file.
- `submitTestReport`'s own 100 MB check. `createUpload`'s per-uploader limit is the same 100 MB, so a report can't reach it.
- That room deletion purges the stored bytes, beyond the files being unreachable afterwards.
- A departure by removal (only **Leave workroom** was tried) and a role change.

## Evidence files on the web, rerun (2026-12-25)

The web part of the section above was run again on 2026-12-25, at about 04:00 UTC. It used `e2e/testing-976-evidence-rest-staging.mjs --web-only` against staging deployed at `fb37c492`. That build includes [PR 1362](https://github.com/thachp/podster/pull/1362) (the form's file reads aren't cached and give up after 9 seconds), [PR 1364](https://github.com/thachp/podster/pull/1364) (Remove has a time limit and reads the file again after a lost answer) and [PR 1366](https://github.com/thachp/podster/pull/1366). `--web-only` sets up only what the web checks need: two test people (the owner and R, a member), the member agent M, T2 submitted with a commit, and one report R filed with a checked file. The rest was as before: Playwright's Chromium started with `e2e/child-env.mjs`'s environment, and output carrying IDs, states and counts only.

This run was **clean: 17 passed, 0 failed, 0 not run**, using 2 test sign-ups.

| Check | Result | What was seen |
| --- | --- | --- |
| Blocked wording | PASS | An attached EICAR file read "blocked by its scan, so it won't be filed". Cancel then removed it. |
| Remove before filing | PASS | At 1440×900, a checked file left the form on **Remove** and read `removed`. |
| A definite refusal | PASS | Two attached files both showed "checked". One was removed through the API, so **Submit report** was refused with the `file_not_available` words, and no report was added. |
| Cancel after it | PASS | Cancel closed the form and removed the other file, with no "weren't removed" note. |
| 375px light and dark | PASS | The filed report's file list, the Testing section and the form with an attached file (its list, **Remove** and **Submit report**) all fit, with no sideways scroll. The attached file showed "checked" both times. |
| Dark mode | PASS | The page painted a dark background (luminance 0.005), and the Testing heading was light (0.830). |
| Cancel with nothing sent | PASS | At both 375px runs, Cancel removed the attached file. |

**The stuck "checking" row.** Every attached file reached its final state on the form: five attach steps, six files. Before the fixes, it stuck in 3 of 9 attach attempts across runs 2, 3 and 5. So this one run is consistent with the fix but doesn't prove it. A further run would make a recurrence that rare less likely to hide. If the row sticks again, the script now stops and prints each of the page's reads of that file: when it started, how it ended and how long it took, with no path or body.

**Not run again here.** The reservation, departure, tester, API blocked-file and deletion checks are API-only and passed in runs 2, 3 and 5 above.

## Report a test's version picker and named-tester rows (2026-12-25)

[PR 1366](https://github.com/thachp/podster/pull/1366) made Report a test's picker list what `listTaskTestVersions` gives, and added a named tester's untested tasks to the Testing page. [PR 1368](https://github.com/thachp/podster/pull/1368) added a release's number and whether a release or preview is live. Both were checked on 2026-12-25 with the new `e2e/testing-976-picker-staging.mjs`: runs 1 and 2 at about 06:40 UTC against staging at `fb37c492` or later, and run 3 at about 11:20 UTC.

The script uses three test people. The owner makes the room. M, a member, is the task's reviewer and merger and asks for the release. G, a guest, is the task's named tester. The owner also links one coding agent, the task's assignee. Task 1 is merged through a pull request in a managed public repository. M asks for a production release of the merge, and the owner approves it (release 1, served). Then the owner asks for a preview of the same merge (served). That's the room's 2 uploads in the hour. No report is filed. The web checks ran in Playwright's Chromium, started with `e2e/child-env.mjs`'s environment.

There were three runs. Runs 1 and 2 found a product bug: the guest couldn't open the task's Sheet (described below). [PR 1378](https://github.com/thachp/podster/pull/1378) fixed it. Run 3, against staging at `4262c21d`, was **clean: 23 passed, 0 failed, 0 not run**. The three runs used 9 test sign-ups. The table is run 3's.

| Check | Result | What was seen |
| --- | --- | --- |
| The owner's read | PASS | Five rows, in this order: the preview (`serving` and `current`), release 1 (`number` 1, `live`, holds the change, not current), the merge commit, the submission's commit and submission 1. |
| The owner's picker | PASS | It showed exactly those five rows, in that order, with the same labels and lines under them. It named "Release 1" as "live for customers" and the preview build as "serving now". |
| The owner's default | PASS | A new report started on the current row, the preview, marked "· current". Not the release. |
| The member's picker | PASS | M's picker showed exactly what M's read gave: five rows covering previews, releases, commits and submissions. It started on the current row, the preview. |
| The guest's read | PASS | G's read, as the named tester, had three rows: the preview, and no release. G's task read carries the testing summary. |
| The guest's picker | PASS (run 3); FAIL (runs 1, 2) | In run 3, G opened the task's Sheet from the Testing page's link. G's picker showed exactly what G's read gave: three rows, the preview and no release. |
| The guest's default | PASS (run 3) | G's new report started on the current row, the preview. Not a release. |
| Named-tester read | PASS | `listNamedTesterTasks` listed the task for G, with no report yet. |
| Named tester on the Testing page | PASS | G's Testing page listed the task as "You're a named tester". |
| 375px, light and dark | PASS | On the owner's Report a test, all five picker rows and the form fit the width. Nothing scrolled sideways. |
| Dark mode | PASS | At 375px the Sheet with the picker painted a dark background (luminance 0.005). |

**Product finding, fixed by PR 1378.** In runs 1 and 2, a guest who was only a named tester couldn't open the task's Sheet from the web, so they couldn't report a test there. The page answered 200 but showed no Sheet after 60 seconds: no dialog, no Testing section, no Report a test. Meanwhile the API's task read and versions read both answered 200 for G. The cause was that the named tester's narrow task read leaves out a submission's `from`, and the Sheet's submissions list crashed on it. Earlier runs never opened a guest person's Sheet: their named testers were agents, or they reported through the API.

**Clean-up.** After every run the preview was deleted, release was switched off (production unpublished), the room was made private and deleted (then 404), every grant was taken back, the agent was disconnected and the people were signed out. The output check found no secret or session. Three repositories are left on GitHub for the owner to remove: `podsterdev/e2e-m6-qa976p-202612250641-eac2`, `podsterdev/e2e-m6-qa976p-202612250645-f9a5` and `podsterdev/e2e-m6-qa976p-202612251123-b6c8`.

**Not covered.** A release that doesn't hold the task's change ("without this task's change"). A preview that's no longer serving. A viewer who gets releases without numbers.

## Worker logs, QA-07 (2026-12-26)

QA-07's Worker logs, which the runs above didn't read. The same run read the work log's ([WL-04 and WL-09](work-log-980-staging-report.md#worker-logs-wl-04-and-wl-09-2026-12-26)).

Run twice on 2026-12-26, between about 04:40 and 04:57 UTC, with the new `e2e/qa07-logs-staging.mjs`, against staging deployed at `957f71ac` (the merge of [PR 1384](https://github.com/thachp/podster/pull/1384)). Both runs were **clean: 13 passed, 0 failed** each, and used 2 test sign-ups in all.

**How the logs were read.** `wrangler tail --env staging --format json` ran on the API (`apps/api`) and the gateway (`apps/gateway`), each from that app's own wrangler, on the existing `wrangler login`, with `e2e/m5-tails.mjs`'s environment (child-env's allow-list plus the account's ID, no token). A tail is read-only: no cloud resource, secret or setting was created, changed or deleted. With `--format json` a tail prints nothing when it connects, so each was shown connected by a probe request of the run's own that the tail then held, before the first sign-up: a public page of the web app for a room that doesn't exist reaches the API, and a request straight to the gateway shows in the gateway's. After clean-up each tail had to hold a closing probe too, so both covered the whole run.

**What ran inside the tails' window.** One test person, the owner, in a new organization and private room, with two MCP agents they linked: A, the assignee, and V, the reviewer. Testing was switched on, and A accepted and submitted T1 with a commit. Every free-text field below held a random marker:

- **Work log:** the owner turned prompt excerpts on for A. A attached a log with marker items in all four lists and two marker excerpts. The owner read the draft (7 of 7 markers) and shared it, and V read it shared (7 of 7).
- **A person's report:** the owner uploaded an evidence file whose name held a marker and sent its bytes. They then filed an automated report on T1 naming the file, with marker notes, two item notes, tool label, run link and two links. The read back held 8 of 8 markers and the file. The file's scan was waited out (it reached `ready`), so the queue's work fell inside the window.
- **An agent's report:** V filed a report through MCP `submit_test_report` with marker notes, two item notes, tool label, run link and a link. `get_test_report` held 6 of 6.
- **Clean-up**, also inside the window: the room deleted (then 404), both agents disconnected and the person signed out.

**The scan.** Each event's log lines, exceptions, diagnostics, request URL and every other field except the request's headers were searched for the run's 21 markers. A hit would have printed only as Worker, event and kind, never the string. The run's own output was checked to hold no marker.

| Check | Run 1 | Run 2 |
| --- | --- | --- |
| API tail: no marker | PASS: 243 events, all `ok`, 33 on the run's room, 2 log lines, 0 exceptions, 0 hits | PASS: 99 events, all `ok`, 17 on the run's room, 3 log lines, 0 exceptions, 0 hits |
| Gateway tail: no marker | PASS: 48 events, all `ok`, 12 on the run's room, 0 log lines, 0 exceptions, 0 hits. Requests sent weren't counted yet | PASS: 37 events, all `ok`, 8 on the run's room, 0 log lines, 0 exceptions, 0 hits. The run sent the gateway 59 requests |
| Log lines written | `workspace.slot_released` only | `upload.stored` and `workspace.slot_released` only |

Every log line in the window was one of those two codes. No line carried a marker or any other free text the run sent.

**What this doesn't show.** `wrangler tail` samples under load and drops events: in run 2 the gateway's tail delivered 37 events, probes and other traffic included, for 59 requests the run sent. So "no marker" covers the events the tails delivered, not every invocation. Request headers weren't scanned, though no marker was ever sent in a header. Workers Observability's stored logs weren't read, since its query API needs a token this run didn't use. The scanner Worker and the web app weren't tailed.
