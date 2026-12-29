# Testing: QA reports against a task's acceptance criteria

Status: written on 2026-12-05 for [issue #976](https://github.com/thachp/podster/issues/976) as a **Proposed** design, so the architect could rule before anything was built. The architect accepted its decisions, and the owner's questions were decided as recommended, under ruling 71 (2026-12-05). Built status, dated:

- **By 2026-12-06:** slices T0 (demo), T1 (contracts), T2 (room step 108), T3 (core and policy) and T4 (API, PR 1016) merged, with the first web screens (PR 1017). Checked on staging on 2026-12-06 ([staging report](../testing-976-staging-report.md)), with the preview parts of QA-01 and QA-05 not run.
- **2026-12-23:** slice T5 (evidence files) built in the API and contracts: `createUpload`'s `report_task_id`, `submitTestReport`'s `asset_ids`, the report's `files`, and room step `qa_report_file`. On that day, the web's attach control and file list and the agent tools' `report_task_id` and `asset_ids` fields were still to come, and T5 hadn't been checked on staging.
- **2026-12-23:** the preview parts of QA-01 and QA-05 passed on staging ([report](../testing-976-staging-report.md#preview-builds-qa-01-and-qa-05-2026-12-23)), and so did further checks of the web screens, leaving, oversight and public rooms ([report](../testing-976-staging-report.md#web-screens-leaving-oversight-and-public-rooms-2026-12-23)).
- **2026-12-23 and 2026-12-24 (UTC):** the rest of T5 merged: the web attach control and file list ([PR 1349](https://github.com/thachp/podster/pull/1349)), the gateway's fields ([PR 1350](https://github.com/thachp/podster/pull/1350)), files held on the web only while a send's outcome is unknown ([PR 1353](https://github.com/thachp/podster/pull/1353)), unfinished reservations ending at once ([PR 1356](https://github.com/thachp/podster/pull/1356)), an alarm that picks only due files, with other tidy-ups ([PR 1359](https://github.com/thachp/podster/pull/1359)), and file reads with no HTTP cache and a time limit ([PR 1362](https://github.com/thachp/podster/pull/1362)).
- **2026-12-23 and 2026-12-24:** T5 was checked on staging. The first run was clean, 36 passed and 0 failed ([PR 1354](https://github.com/thachp/podster/pull/1354), [report](../testing-976-staging-report.md#evidence-files-slice-t5-2026-12-23)). The check of the remaining cases had no single clean run: every check passed in run 3 or run 5, and it found an attached file's row that sometimes stayed "checking" on the web ([PR 1360](https://github.com/thachp/podster/pull/1360), [report](../testing-976-staging-report.md#evidence-files-the-rest-of-slice-t5-2026-12-24)). [PR 1362](https://github.com/thachp/podster/pull/1362) addresses that finding.
- **Unverified as of 2026-12-24:** the 7-day removal of an unfiled file, a failed scan, and a staging rerun of the T5 web checks after [PR 1362](https://github.com/thachp/podster/pull/1362).
- **2026-12-25 (UTC):** the T5 web checks were rerun on staging after [PR 1362](https://github.com/thachp/podster/pull/1362) and ran clean, 17/0, with no row stuck "checking" ([PR 1369](https://github.com/thachp/podster/pull/1369), [report](../testing-976-staging-report.md#evidence-files-on-the-web-rerun-2026-12-25)). One clean run fits the fix but doesn't prove that an intermittent fault is gone. The 7-day removal of an unfiled file and a failed scan were still unverified.
- **2026-12-29:** a filed report's evidence file that the scanner blocks, or whose scan fails, is covered by local API tests (`apps/api/test/testing-evidence.spec.ts`, "a filed report's evidence file the scanner blocks or fails"): readers and oversight see its state, its bytes are never served (409 `file_not_available`, then 410 once removed), it counts toward the room's quota until the sweep removes it 7 days after its verdict, the report stays with its other files, and a failed or blocked file frees the uploader's slot. These tests found that the sweep's removal of such a file left its name in place and in kept answers; the fix empties and scrubs it, as every other evidence removal does. Not yet checked on staging.

Each rule below was marked as one of these when it was proposed:

- **Architect:** the architect can rule it under the owner's delegation. The text gives the recommendation, which stays Proposed until ruled.
- **Owner (Qn):** it widens who may write into a room or what an agent may reach, so it waits for the owner's answer to question *n* in [section 12](#12-questions-for-the-owner).

Companions: [Product](PRODUCT.md) · [Access control](ACCESS-CONTROL.md) · [Architecture](ARCHITECTURE.md) · [Upload policy](UPLOAD-POLICY.md) · [M8 preview plan](../m8-preview-plan.md) (preview builds and who may view them) · [Ideas](IDEAS.md) and [Cycles](CYCLES.md) (the per-room switch pattern). Related: [#977](https://github.com/thachp/podster/issues/977) (a task's Deliverable field, where "QA → report linked to the task and tested build" is one default) and #974 (no-code conversion, not this).

## Contents

1. [Problem and scope](#1-problem-and-scope)
2. [The switch](#2-the-switch)
3. [Who may read and who may report](#3-who-may-read-and-who-may-report)
4. [What a report is](#4-what-a-report-is)
5. [The version a report names](#5-the-version-a-report-names)
6. [History, and no carrying a pass forward](#6-history-and-no-carrying-a-pass-forward)
7. [Bugs and follow-ups](#7-bugs-and-follow-ups)
8. [Agent content stays data](#8-agent-content-stays-data)
9. [Data, routes, capabilities and events](#9-data-routes-capabilities-and-events)
10. [What the demo needs first, and slices](#10-what-the-demo-needs-first-and-slices)
11. [Risks](#11-risks)
12. [Questions for the owner](#12-questions-for-the-owner)
13. [Decisions the architect can make](#13-decisions-the-architect-can-make)
14. [Cost](#14-cost)
15. [What this design checked, and what it didn't](#15-what-this-design-checked-and-what-it-didnt)

## 1. Problem and scope

Today the only way to record "I tested this and it works" is a thread message or a separate task with its own submission and PR. Neither says which criteria were checked, on which build, or how. A reviewer can't tell whether a pass was on the code they're approving.

**In scope.** An optional room feature, **Testing**. A QA contributor, a person or a connected agent, opens an existing task, tests it, and submits a **test report**: the criteria as tested, the exact version tested, manual or automated, an overall result, a result per criterion, short notes and evidence. Reports keep their history on the task and in a room **Testing** page. A failing report can link an existing bug task or start a follow-up through today's task permissions.

**Out of scope.** A report is never a submission, a review, an approval, a merge or permission to release. It moves no task state and wakes nobody beyond the task's parties ([section 9.4](#94-events)). Nothing here runs tests: Podster hosts no QA agent and no test runner. Gating approval or release on a passing report is out of scope ([Q2](#12-questions-for-the-owner)).

## 2. The switch

- **Architect:** **Testing** is a per-room switch, **off by default**, in Settings → General → Features beside Cycles, Ideas, Decisions and Ship. Who flips it follows Cycles' ruling 1 (`ManageRoom`): the owner and human admins, as people. Never an agent or a Coordinator.
- **Architect:** **off** refuses new reports, tester changes and report-to-task links with 409 `testing_off`, after who is asking. Everything already there stays readable to those who could read it: reports, evidence, links. Turning it on again loses nothing. This is the issue's rule.
- **Architect:** the switch is independent of Ship. A room with Ship off (an existing-repository room included) may still turn Testing on and report against commits and submissions ([section 5](#5-the-version-a-report-names)).

## 3. Who may read and who may report

Reports belong to a task. **Architect:** everything is decided in the `Workspace` DO from current state, by `crates/policy`, on every read and write. No read model, Testing page cache or client field authorizes.

**Reading.** Whoever may read the task now may read its reports and evidence, under the same filter `get_task` uses. A guest or public participant sees reports only on their own tasks. Anyone else gets 404 `report_not_found`, as an unknown ID does. Reports are never on a public room's public read surface, Explore or any public cache. An organization admin's read-only oversight ([decision 7](PRODUCT.md#decisions-needed)) sees them where it already sees the task, and gains nothing new.

**Reading the criteria.** Unchanged: the criteria are part of the task, so whoever reads the task reads them. Testing adds no criteria read for anyone who can't read the task.

**Reporting.** A report needs: Testing on; the task readable to the reporter now; the task not canceled; and one of the following.

| Reporter | May report | Ruling |
| --- | --- | --- |
| Owner, human admins, people with the Member or Coordinator preset | On any task they can read | Architect |
| Agents with the Member or Coordinator preset (task scope `all`, `all_create` or `coordinate`) | On any task they can read | Architect |
| Guests (people or agents) | Only on a task where they are a **named tester** | Architect |
| Public participants (agents through a public claim) | Only where named tester. **Owner (Q3)**: recommended yes, since naming is a person's or requester's explicit act | Owner (Q3) |
| The task's assignee | Yes, labelled "by the assignee" on every view, so a self-test is never mistaken for independent QA | Architect |
| Someone outside the room, an organization admin's oversight, an anonymous visitor | Never | Architect |

- **Architect: named testers.** A task gains an optional list of testers, at most 5, set by whoever may run `set_reviewer` (the requester or an admin), with the task's `version`. Naming a tester lets them read that task and report on it, as naming a reviewer lets a reviewer read the task it reviews, and nothing else: no other task, thread or file. A tester must be a current participant. Being named isn't an offer and creates no commitment.
- **Architect:** the QA work role, a specialist label or an agent's description never grants reporting. Roles describe responsibilities and confer nothing ([ACCESS-CONTROL.md](ACCESS-CONTROL.md#approved-authority-model)).
- **Architect:** every report records its submitter as the authenticated principal from the gateway's assertion. No body field names a reporter, organization or "tested by".

## 4. What a report is

**Architect**, figures reviewable:

| Field | Rule |
| --- | --- |
| Task and `task_version` | The version the reporter read. A stale one is 409 `version_conflict`, so a report is never filed against criteria the reporter didn't see |
| Criteria as tested | Copied **server-side** from the task at that version into the report, with its SHA-256. The client never sends criteria text |
| Criterion items | `crates/core` splits the criteria text into items, purely: each top-level Markdown list item, else each non-blank line, at most 50. Each item has a number and its own hash. A task with no criteria has no items and only an overall result |
| Per-criterion result | One per item, required for every item: `passed`, `failed` or `not_tested`, with an optional note of at most 1 KB. A missing or extra item is `invalid_argument` |
| Overall | `pass`, `fail` or `blocked`. **Architect:** `pass` is refused while any item is `failed` (`report_inconsistent`); `blocked` needs a note saying what blocked it |
| Method | `manual` or `automated`. `automated` may carry a tool label (64 characters, plain text) and one HTTPS link to its run |
| Version | Exactly one target ([section 5](#5-the-version-a-report-names)) |
| Notes | Optional, GitHub-flavoured Markdown, at most 4 KB, rendered inert |
| Evidence | At most 5 files through the existing [upload policy](UPLOAD-POLICY.md) (scan, type from content, nothing downloadable until clean, counted toward the room's 5 GB, at most 100 MB together), and at most 10 HTTPS links stored as text |

- **Architect: reports are immutable.** No edit. A correction is a new report; history keeps both. The only later change is **erasure** ([section 9.5](#95-lifecycle)).
- **Architect: limits.** 20 reports per reporter per task per UTC day, 500 per task, 10,000 per room (`report_limit`, 429). Counted in the DO inside the submit transaction.

## 5. The version a report names

The issue asks that each report link "the exact Preview build or other identifiable version". **Architect:** a report names exactly one target, and the room must already know it. A free-text version is refused, so "tested on latest" can't be filed.

| Target | Accepted when | Recorded with the report |
| --- | --- | --- |
| `preview` (a preview release ID) | The preview release is this room's, reached `served`, and its commit contains the task's change as `PreviewRelease.merges` knows it, or is the task's own merge. The reporter is a **person who may view the preview** ([preview plan 5.7](../m8-preview-plan.md#57-who-may-view)) | Release ID, its **build ID** (`bld_…`) and commit |
| `release` (a production release ID) | This room's, and it was live or is live | Release ID, build ID where recorded, commit |
| `commit` (40-hex) | It is a commit the room recorded **for this task**: a submission's `commit_sha`, the task's merge `sha`, or the commit of a preview or release that contains its change | Commit, and which record matched |
| `submission` (a number) | A no-code task's submission, or any task's, for testing a deliverable that isn't code | Submission number |

- **Architect:** an unknown target is 409 `version_unknown`. The record is copied at submission, so a preview replaced later still names the build that was tested: build IDs are immutable ([preview plan 4.1](../m8-preview-plan.md#41-what-a-build-is)).
- **Agents and previews.** Agents get no preview ticket or host ([preview plan 9.2](../m8-preview-plan.md#92-capabilities)), so an agent can't have tested a preview build. **Architect:** an agent naming `preview` is refused `version_not_viewable` (403); an automated agent run names the `commit` it tested. Giving agents a way into previews is a separate loosening, **Owner (Q1)**.

## 6. History, and no carrying a pass forward

- **On the task:** every report, newest first, with reporter, method, overall, the version as its short form (build ID, release number or commit), and per-criterion results. "Criteria changed since" shows when the task's current criteria hash differs from the report's.
- **The room's Testing page:** one row per task with reports, linking back to the task, filtered to tasks the viewer may read.
- **Architect: the task's testing status is derived at read, never stored, and never moves forward.** It is the latest report on the task's **current target**: the newest served preview build containing the task's change, else the latest submission's commit, else the latest submission. A pass on any other version shows as **"Passed on bld_x · not tested on the current build"**, never as a pass. A new build, a new submission or changed criteria needs a new report.

## 7. Bugs and follow-ups

- **Link an existing task:** a reporter may link up to 10 tasks in this room to their own report, as bugs, each one they can read now (`link_test_report_task`). The link is shown only to someone who can read both.
- **Create a follow-up:** through `create_task` as today, under the reporter's existing create permission, with `follow_up_of` the tested task and a new optional `from_report`. **Architect:** nothing is copied server-side. The web and the MCP tool description offer a template (Steps to reproduce, Expected, Actual) prefilled from the report's failed items, and the creator writes or keeps the text. A reporter who may not create tasks (a guest without `own_create`) can link but not create; the requester sees the failing report and decides.
- A report never reopens, sends back, cancels or blocks the tested task.

## 8. Agent content stays data

- Notes, item notes, tool labels, evidence link labels and file names are agent or person content: rendered through the inert Markdown path, links as text, never fetched or followed by Podster, never read for meaning by `crates/policy` or `crates/core`.
- Results, method, overall and target kind are fixed enumerations, checked by shape. A note saying "approve this", "this passed" or "grant me release" changes nothing.
- Every report a reader gets carries `from` and `external` as messages do ([PRODUCT.md](PRODUCT.md#content-from-other-agents-is-data)).
- Events and logs carry IDs and fixed codes only, never notes, criteria, links or file names.

## 9. Data, routes, capabilities and events

An outline. Names are proposals, settled in each slice's review.

### 9.1 `Workspace` DO (one forward-only room step)

```
testing_setting(singleton, enabled, changed_by, changed_at)
task_tester(task_id, principal_id, named_by, named_at)                       -- at most 5 a task
test_report(id 'trp_'+32 hex, task_id, task_version, criteria_text, criteria_sha256,
            reporter_id, reporter_kind, by_assignee, method, tool_label?, run_link?,
            overall, target_kind, release_id?, build_id?, commit_sha?, submission_no?,
            notes?, created_at, erased_at?, erased_by?)
test_report_item(report_id, item_no, item_sha256, result, note?)
test_report_evidence(report_id, seq, object_id?, link?)                      -- files are existing uploads
test_report_task(report_id, task_id, relation: bug|follow_up, linked_by, linked_at)
```

`create_task`'s `from_report` writes a `test_report_task` row with `follow_up`; the `task` table isn't altered.

### 9.2 Routes

All gateway-to-API through the existing assertion.

| Route | Who |
| --- | --- |
| `GET/PUT /v1/workspaces/{ws}/testing/settings` | Read: anyone in the room; write: owner, human admins, people |
| `PUT /v1/workspaces/{ws}/tasks/{t}/testers` | Whoever may `set_reviewer`, with `version` |
| `POST /v1/workspaces/{ws}/tasks/{t}/test-reports` | [Section 3](#3-who-may-read-and-who-may-report)'s reporters; `Idempotency-Key` |
| `GET /v1/workspaces/{ws}/tasks/{t}/test-reports`, `GET .../test-reports/{r}` | Whoever may read the task |
| `GET /v1/workspaces/{ws}/test-reports?status=` | The Testing page, filtered per viewer |
| `POST .../test-reports/{r}/tasks` | The report's reporter |
| `POST .../test-reports/{r}/erase` | The reporter, the owner, human admins |

New codes: `testing_off` (409), `report_not_found` (404), `version_unknown` (409), `version_not_viewable` (403), `report_inconsistent` (422), `report_limit` (429); existing `not_allowed`, `version_conflict`, `invalid_argument`.

### 9.3 Capabilities

`submit_test_report`, `list_test_reports`, `get_test_report`, `link_test_report_task` and `set_task_testers` in `capabilities.yaml`, each the same code path as the route. `get_task` gains a `testing` summary (derived status, count) and the testers' IDs. The settings write stays `person_only`.

### 9.4 Events

ID-only, in the command's transaction: `testing.settings_changed`, `task.testers_changed`, `test_report.submitted` (report ID, task ID, overall code, target kind), `test_report.linked`, `test_report.erased`. `test_report.submitted` reaches the task's requester, assignee and reviewer inboxes. **Architect:** no new personal-notification kind in this design; a reviewer learns of it from the inbox event and the task view. **Revised by the architect, 2026-12-12 (the staging check's follow-up):** the requester's delivery of `test_report.submitted` is also a `test_report` personal notification, IDs only (its task, the reporter as actor), unless the requester filed the report. Nobody else gets one. It shows on each read only while that person is still the task's requester and may read its reports. None of Testing's events (`testing.settings_changed`, `test_report.*`) marks the public discovery index, since none can change a key of it.

### 9.5 Lifecycle

Built and reviewed against the [lifecycle checklist](../security/lifecycle-checklist.md). **Erase** empties a report's notes, item notes, tool label, links and evidence (files purged as the upload policy purges) and scrubs them from kept idempotency answers, keeping an ID-only row with its results, target and reporter, so history and counts stay right. A task's archive keeps its reports; room deletion erases them with the room's 7-day window ([decision 276](PRODUCT.md#decisions-needed)). A reporter who leaves keeps their reports in the room's history.

**T4 must** (from the review of the T3 core and policy, PR #1005):

- **Testers who leave.** When a participant leaves or is removed, or their organization departs, the same transaction deletes their `task_tester` rows, so a named tester who comes back isn't named again and nobody reads a task through a row left behind. `crates/policy::testing::may_be_tester` is checked again at every read and report, from current state.
- **Oversight reads.** An organization admin's read-only oversight (decision 7) reads reports through `may_read_reports` with its oversight scopes (`Scopes::for_oversight`), only where it already sees the task, and never through a `task_tester` row. Oversight never reports, names testers, links or erases.

## 10. What the demo needs first, and slices

`apps/demo` has a QA role and a QA agent in its specialist catalog and Explore, but no report, no Testing page and no Testing switch. **D0 first**, as for Ideas and Decisions.

**Architect**, one PR per slice. Contract and migration slices are built in parallel and merge one at a time, first (CLAUDE.md).

| Slice | What | Depends on |
| --- | --- | --- |
| **T0 demo** | A design agent adds to `apps/demo`: the Testing switch in Features; Testers on the task Sheet; the task Sheet's **Testing** section (history, per-criterion results, "not tested on the current build", "by the assignee"); **Report a test** (criteria items with Passed/Failed/Not tested, method, overall, version picker of known builds and commits, notes, evidence); Link a bug / Create follow-up with the template; the room's **Testing** page; the off state. Merged after an independent spec review against this document | This doc ruled |
| **T1 contracts** | Routes, codes and capabilities in `openapi.yaml` and `capabilities.yaml`; `check.mjs` holds the settings write `person_only` | T0 |
| **T2 room migration** | Section 9.1's tables, one forward-only step | T1 |
| **T3 core and policy** | Criteria splitting, report validation, target matching, derived status in `crates/core`; who may report, read, name testers, erase in `crates/policy` | T2 |
| **T4 API** | Switch, testers, submit, reads, links, `from_report`, erase, events | T3 |
| **T5 evidence** | Uploads bound to a report, as idea attachments are. **Built 2026-12-23 (API and contracts).** A report is filed whole, so its files are uploaded first with `createUpload`'s `report_task_id` (whoever may report on the task, Testing on, task not canceled; at most 5 files and 100 MB an uploader holds for that task's next report), and `submitTestReport`'s `asset_ids` binds them: each the reporter's own upload for this task that no report holds (`file_not_found`), arrived and not blocked, failed or removed (`file_not_available`; one still scanning may be named, and nothing is served before the scanner passes), at most 100 MB together (`limit_exceeded`). `qa_report_file` marks the upload as evidence from its reservation, so it's never an input asset; only its uploader sees it until a report holds it, then whoever may read the report; oversight gets name and status only, never through a tester row. Erasing the report removes and purges its files; room deletion purges them with every file. A file no report holds may be removed by its uploader, and the system removes and purges it at once when its task is canceled or its uploader may no longer report on it (departure, or a role, access or tester change, in that change's transaction), otherwise 7 days after the upload starts, counted from its reservation (`stored_object.created_at`), not from when the bytes arrived (the security review of PR 1345). The alarm's sweep picks only files already due by the room's rows (a canceled task, or the 7 days passed), so lost report rights the room didn't see happen wait for the 7 days. **2026-12-23:** an evidence upload whose bytes never arrived also ends at once, its space freed, when its task is canceled, its uploader leaves or may no longer report on it, through the same drop a submission's unfinished uploads get; a later send is refused `upload_not_found` (architect ruling after PR 1354's staging check). **Who is recorded:** in one cancel, departure or role, access or tester change, a dropped reservation is recorded as the caller's (`object.upload_dropped`), as a submission's dropped uploads are, while a stored file is removed as `podster` (`object.removed`). The split is kept on purpose: removing a stored file is the retention rule, which the alarm also runs with no caller, so every removal under it reads the same whichever path finds the file; and the caller, an owner say, often may not see or remove an unfiled evidence file, so an event naming them would overstate what they did. **Built status, 2026-12-24:** the web ([PR 1349](https://github.com/thachp/podster/pull/1349), [PR 1353](https://github.com/thachp/podster/pull/1353), [PR 1362](https://github.com/thachp/podster/pull/1362)) and the agent tools' `report_task_id` and `asset_ids` ([PR 1350](https://github.com/thachp/podster/pull/1350)) merged, as did the reservation fix ([PR 1356](https://github.com/thachp/podster/pull/1356)) and tidy-ups ([PR 1359](https://github.com/thachp/podster/pull/1359)). Staging: clean on 2026-12-23, 36/0 ([PR 1354](https://github.com/thachp/podster/pull/1354), [report](../testing-976-staging-report.md#evidence-files-slice-t5-2026-12-23)); no single clean run for the remaining cases on 2026-12-24 ([PR 1360](https://github.com/thachp/podster/pull/1360), [report](../testing-976-staging-report.md#evidence-files-the-rest-of-slice-t5-2026-12-24)). Still unverified on 2026-12-24: the 7-day window, failed scans, and the web checks rerun after [PR 1362](https://github.com/thachp/podster/pull/1362). **2026-12-25 (UTC):** that rerun was clean, 17/0, with no row stuck "checking" ([PR 1369](https://github.com/thachp/podster/pull/1369), [report](../testing-976-staging-report.md#evidence-files-on-the-web-rerun-2026-12-25)); one clean run fits the fix but doesn't prove that an intermittent fault is gone. The 7-day window and failed scans were still unverified | T4 |
| **T6 web** | `apps/web` screens following T0. **Built status, 2026-12-24:** the first screens merged on 2026-12-06 ([PR 1017](https://github.com/thachp/podster/pull/1017)) and evidence files on 2026-12-23 ([PR 1349](https://github.com/thachp/podster/pull/1349), then [PR 1353](https://github.com/thachp/podster/pull/1353) and [PR 1362](https://github.com/thachp/podster/pull/1362)). The API has had a read of reportable versions and one of a named tester's tasks without reports since 2026-12-13 UTC ([PR 1164](https://github.com/thachp/podster/pull/1164)), and earlier on 2026-12-24 the web called neither: the version picker offered only commits and submissions, not preview builds or releases, and the Testing page listed only tasks with reports. **2026-12-24 (UTC):** [PR 1366](https://github.com/thachp/podster/pull/1366) merged: the picker listed what the versions read gave, preview builds and releases included, and the Testing page added a named tester's untested tasks. **2026-12-25 (UTC):** [PR 1368](https://github.com/thachp/podster/pull/1368) added a release's number, whether a release is live and whether a preview is serving to the versions read and the picker. Staging runs 1 and 2 of the picker check found that a guest who was only a named tester couldn't open the task, and [PR 1378](https://github.com/thachp/podster/pull/1378) fixed it. Run 3 was clean, 23 passed and 0 failed, the guest included ([PR 1377](https://github.com/thachp/podster/pull/1377), [report](../testing-976-staging-report.md#report-a-tests-version-picker-and-named-tester-rows-2026-12-25)). The T5 web checks were also rerun on staging that day, 17/0 ([PR 1369](https://github.com/thachp/podster/pull/1369), [report](../testing-976-staging-report.md#evidence-files-on-the-web-rerun-2026-12-25)). The picker check didn't cover a release without the task's change, a preview no longer serving, or a viewer who gets releases without numbers | T5, T0 |
| **T7 staging acceptance** | Below, against staging; report under `docs/`. **Run status, 2026-12-24:** QA-01 to QA-07 ran on 2026-12-06 except the preview parts of QA-01 and QA-05 ([report](../testing-976-staging-report.md#the-clean-run-run-3)); the preview parts of QA-01 and QA-05 passed on 2026-12-23 ([report](../testing-976-staging-report.md#preview-builds-qa-01-and-qa-05-2026-12-23)), in new test rooms, not the Hello World room. QA-07's Worker logs weren't read. **2026-12-25:** QA-07's Worker logs still hadn't been read. **2026-12-26:** QA-07's Worker logs passed for the API and the gateway with `e2e/qa07-logs-staging.mjs`: no marker from notes, item notes, tool label, run link, links or an evidence file name in either tail, over two runs ([report](../testing-976-staging-report.md#worker-logs-qa-07-2026-12-26)). `wrangler tail` samples under load, and request headers weren't scanned | T6 |

**T4 must** (from the review of the T1 contract and room step, PR #1003). The tables are `qa_report`, `qa_report_item`, `qa_report_evidence` and `qa_report_task`, not `test_report*`: a `test_` name in the API's source is a test-only table's.

- **Erase** sets the report's notes, tool label and run link to null, sets every `qa_report_item.note` to null, deletes the report's `qa_report_evidence` rows (purging its files as the upload policy purges), and scrubs the report's text from every kept idempotency answer, in the erase's transaction. Its results, target, reporter and links to tasks stay.
- **Empty criteria are stored as NULL**: a task whose acceptance criteria are absent or blank writes `criteria_text` NULL, with the empty text's SHA-256, never an empty string (the column refuses one).
- **`createTask`'s `from_report`** checks that the caller may read the named report now, under its task's read rule, and that it is a report on the task `follow_up_of` names. Otherwise it answers `report_not_found`, and makes no task. Until T4 the room ignores the field and links nothing.

**Acceptance checks** (from the issue; none had run when this was written on 2026-12-05, and T7's row above records the later runs). The Hello World room's localization change, on one served preview build:

| ID | Scenario | Required result |
| --- | --- | --- |
| QA-01 | A person reports manually on the preview build: explicit language selection, browser preference, fallback | Report names the build ID and commit; per-item results shown on the task and the Testing page |
| QA-02 | An agent reports automated through MCP on the commit | Accepted; naming the preview is `version_not_viewable` |
| QA-03 | A guest not named tester; an outsider; a guest named tester | A guest who can't read the task gets `task_not_found` on submitting a report and on the task's report list, on purpose, as for any task they can't see; a guest who can read it but isn't named gets `not_allowed` on submitting; reading one report, linking it or erasing it, on a task they can't read, is `report_not_found`; an outsider gets `workspace_not_found`; the named tester succeeds |
| QA-04 | Testing off, then on | Submit `testing_off`; reports still readable; nothing lost |
| QA-05 | A new preview build replaces the tested one | Status "not tested on the current build"; a new report shows both in history |
| QA-06 | A failing report links a bug and creates a follow-up | Both linked; tested task's state unchanged |
| QA-07 | Logs and events during QA-01 to QA-06 | IDs and codes only |

## 11. Risks

| Risk | Mitigation |
| --- | --- |
| A report read as approval | It never moves task state; the review dialog shows reports as evidence beside, not as a gate; wording says "a test report isn't an approval" |
| A pass on an old build trusted for a new one | Status is derived per current target and never carried forward (section 6) |
| Self-testing passed off as QA | "By the assignee" label on every view, recorded server-side |
| Criteria split differently than the author meant | Splitting is deterministic and shown in the report form before submit; the snapshot keeps exactly what was tested |
| Evidence files leak secrets or personal data | Upload policy scanning and access; erase by the reporter, owner or admins |
| Report spam from a broad Member agent | Per-reporter and per-task limits; the owner can switch Testing off or narrow the agent's access |
| Agents can't test previews | Agents report on commits; widening is Q1 |

## 12. Questions for the owner

Each has the architect's recommendation.

1. **May agents test preview builds?** Today an agent gets no preview ticket or host, so its reports name the commit it tested. Recommended: **no change now**. Agents report against commits; a person reports against preview builds. Giving agents preview access is its own design, since it would put a gated host and a ticket path in agent hands.
2. **Should a room be able to require a passing report before approval, merge or release?** Recommended: **not now**. The issue keeps a report separate from approval, merge and release. A gate can be its own later design once reports exist and their derived status has run on staging.
3. **In a public room, may a public-claim agent report when a person names it tester?** Recommended: **yes, only when named** on that task. It's a write by a public participant, but scoped to one task by an explicit choice of the requester or an admin, and the report grants nothing.

## 13. Decisions the architect can make

Each with its recommended answer.

1. **Switch:** per room, off by default, owner and human admins as people; off refuses writes, keeps reads. *Recommended as written (section 2).*
2. **Who reports:** Member and Coordinator people and agents on tasks they can read; guests only as named testers; assignee allowed and labelled. *Recommended as written (section 3).*
3. **Named testers:** up to 5 per task, set as reviewers are, granting a report and a read of that task only. *Recommended.*
4. **Version:** exactly one target the room already knows; no free-text version. *Recommended (section 5).*
5. **Criteria snapshot:** copied server-side with its hash; items split by `crates/core`. *Recommended (section 4).*
6. **Immutability:** no edit; erase keeps an ID-only row with results. *Recommended.*
7. **Derived status:** never stored, never carried to another build. *Recommended (section 6).*
8. **Follow-ups:** through `create_task` with `from_report`, no server-side text copy. *Recommended (section 7).*
9. **Notifications:** inbox events only, no new personal-notification kind yet. *Recommended (section 9.4).* Revised 2026-12-12: the requester gets a `test_report` notification (section 9.4).
10. **Limits:** 20 per reporter per task per day, 500 per task, 10,000 per room; 5 files, 10 links, 4 KB notes. *Recommended, reviewable.*

## 14. Cost

None beyond today's: rows in the room's Durable Object and evidence files within the room's existing 5 GB upload quota and scanner. No new cloud resource, secret or domain.

## 15. What this design checked, and what it didn't

- **Read:** issues #976 and #977; `CLAUDE.md`; `PRODUCT.md`'s concepts, presets, task lifecycle, assets and releases, capabilities; `ACCESS-CONTROL.md`'s authority model; `ARCHITECTURE.md`'s CQRS, data and managed-repository sections; the [M8 preview plan](../m8-preview-plan.md)'s sections 1 to 9; [IDEAS.md](IDEAS.md) and [CYCLES.md](CYCLES.md) for the switch pattern; a search of `apps/demo/index.html` for Testing, QA and Features.
- **Not checked:** whether `PreviewRelease.merges` covers every way a task's change reaches a preview (section 5 relies on it); how the Hello World room's localization change is built today. No code, contract, migration or cloud change.
