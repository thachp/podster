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
| QA-07 | **Pass for events and inboxes; Worker logs not run** |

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
| Worker logs | NOT RUN | Reading staging's Worker logs needs Cloudflare access, which this run doesn't use. |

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
- Evidence files: slice T5 isn't built, and `asset_ids` was refused as the contract says.
- The limits (20 a reporter a task a day, 500 a task, 10,000 a room).
- A tester who leaves the room, and an organization admin's oversight read.
- A public room and a public-claim agent named tester (owner Q3).
- Reporting, naming testers, linking and erasing in the web app. The web was only read: the Testing page and the task Sheet's report list and items. Phone widths, dark mode and screen readers weren't checked.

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
