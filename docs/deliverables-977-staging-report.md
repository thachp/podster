# Issue 977 Deliverable staging check

This is the staging check for [issue 977](https://github.com/thachp/podster/issues/977), the Deliverable field, against the acceptance checks DL-01 to DL-10 in [DELIVERABLES.md](spec/DELIVERABLES.md#12-slices-and-tests). Slices V0 to V6 are merged, and main was at `35a1d60a` (PR 1052's merge, which turns `NEW_ROOMS_REQUIRE_DELIVERABLES` on for staging) when this ran. Runner `0.0.1-test.28` carries the deliverable input. The decisions it checks against are [ruling 81](spec/RULINGS.md#ruling-81) and its 2026-12-06 addendum.

- **Date:** 2026-12-06, at about 17:00 to 17:40 UTC.
- **Staging:** `gateway-staging.podster.dev` for the API and MCP, and `app-staging.podster.dev` for the web app. This run didn't read the deployed version. Every room it made started with the requirement on, so the switch PR is deployed, and staging served the web's Deliverable step, section, side-panel row, review panel and settings row.
- **People and agents:** three test people from staging's test sign-up per run: an owner, an admin and a member. The owner made a new organization, and the other two joined it as members; in the room the admin is a person admin and the member a person member. The owner connected three agents through hosted MCP (the official SDK's OAuth flow): **A** (member agent, assignee), **R** (member agent, reviewer) and **Z** (same organization, not in the room). Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed.
- **Script:** a one-off scratch script built on `e2e/lib.mjs` (`Person`, `Target`, `McpAgent`), modelled on the [work log run's](work-log-980-staging-report.md). It isn't committed. Person calls went through the gateway's dashboard routes with each test person's own session, and agent calls through `/mcp`. Web checks used Playwright Chromium (headless, 1440×900) with `e2e/child-env.mjs`'s environment. Each deliverable text the script wrote held a random marker string. The output carried only IDs, statuses, codes, rules, counts and whether a marker was found, and no marker or deliverable text was printed.
- **No GitHub writes, Runner runs, deploys or cloud changes** were made.

## What couldn't be run as written

- **An existing room stays off.** Every room a test person can reach was made after the switch PR's deploy, so each starts on. No room made before it is reachable without someone else's session. Not run on staging. A task made while a room's switch was off, read after it was turned on, was checked instead (DL-03).
- **Corrupt-row handling** (a `task_deliverable` row core couldn't have written answers 500 `internal_error`). Core refuses every malformed value before it's stored, so such a row can only be made by writing a room's storage directly, which this run doesn't do. Not run.
- **DL-08's linked-repository part.** HW-18's case needs a room with a linked repository: the mismatch hint shows only there, `no_code` is refused without one (`needs_linked_repository`), and switching to no code (`switchTaskToNoCode`) needs a linked task. A managed repository is a GitHub write in `podsterdev`, which these checks don't make. The rest of DL-08 ran in a room without a repository, where a submission needs no commit anyway.
- **Runner (DL-09, and the Runner parts of DL-01 and DL-08).** Running Runner here would mean installing the `podster` package from npm (`npx podster@0.0.1-test.28`, about 43 MB), pairing it, which stores its key in the login keychain, and Docker. An older Runner for DL-09 is another install. This run was told to install nothing, and earlier Runner staging runs (M7) were made by the owner and Long on their own machines. Not run. What the server sends Runner was checked: `get_task`'s `provenance.inputs` lists `deliverable` after `acceptance_criteria` for a task with one, and not for a task without one. That listing is what makes an older Runner refuse (DELIVERABLES.md section 10).
- **Worker logs (DL-10).** Reading staging's Worker logs needs Cloudflare access, which this run doesn't use.

## The clean run (run 4)

| | ID |
| --- | --- |
| Owner, the room's owner and requester | `per_e2e_c2038e70a19f43948a5f78789c597d08` |
| Admin, a person admin of the room | `per_e2e_bb684c810c11403fb3a421bd0452f510` |
| Member, a person member, the ideas' sender | `per_e2e_2bb4ea5034274e499f382b868d0db79b` |
| Organization | `org_6eb51c358d524fcebc5cb4d2768e8950` |
| Room | `ws_bbe42301cb4140759080474541531f0b` |
| A, member agent, assignee | `agt_c72a83e235a546a79c6175e903485a20` |
| R, member agent, reviewer | `agt_e6814f3fc5d144478d4b531343dbeb93` |
| Z, not in the room | `agt_06ddc2d3f6af4107a3cd20d4ce53897f` |
| T1, the owner's task (API, DL-05, DL-06, provenance) | `tsk_ef402ad23015484c9ee0e447c801291d` |
| TA, made by A over MCP | `tsk_6d9304f7ecc64651a9965d7a32a6dd08` |
| T0, made with no deliverable while off (DL-03) | `tsk_2e570010269c4916b3ad114c9d021a1f` |
| TI, from an idea while off; TM, by A over MCP while off (DL-04) | `tsk_ff2080ed0ed34988b0e5286fd491286d`, `tsk_5f499d6a868046d6b6a462a6e42d9e28` |
| TI2, from a second idea with a deliverable while on (DL-04) | `tsk_5b35d426723c480cb0338787c4cfea4a` |
| First idea | `idea_d0902f0b9d8b46b09a6b6964fde40da5` |
| TG, the "you may merge and deploy" task; TC, its control (DL-07) | `tsk_c02e8ad26915485b8f2d265c39c0f4cc`, `tsk_045370becc624eceb775ae04567492e4` |
| TH, HW-18's design task (DL-08) | `tsk_909445d062b84067874d2e6c9eba9221` |
| TH's decision (ADR-0001) and design note | `dec_3dacb695429745f1aff396bdbb418c04`, `obj_b8618419bcfa4c51889ed28778edf6ec` |
| TW, made in the web (DL-01, DL-02) | `tsk_30ac61d470d04c549ef3a2539432ba6b` |

The script recorded **56 passed, 0 failed and 2 not run** (DL-08's linked-repository part and Worker logs). Everything else this report marks not run was left out of the script.

### Summary

| Check | Result |
| --- | --- |
| New room requires a deliverable | **Pass** |
| Existing room stays off | **Not run** (no pre-deploy room reachable) |
| Settings switch: owner and admins only | **Pass** |
| Create and update over the API, each refusal | **Pass** |
| Create and update over MCP, each refusal | **Pass** |
| Corrupt row → 500 | **Not run** (unreachable through the API) |
| Provenance authors | **Pass** |
| Web screens (headless Chromium) | **Pass** |
| DL-01 | **Pass for the web and MCP; Runner's prompt not run** |
| DL-02 | **Pass** |
| DL-03 | **Pass, on a task made while the switch was off** (no pre-step task reachable) |
| DL-04 | **Pass** |
| DL-05 | **Pass** |
| DL-06 | **Pass** |
| DL-07 | **Pass** |
| DL-08 (HW-18) | **Partial:** the contributor's MCP part passed in a room without a repository; the mismatch hint, the no-code switch and the Runner run not run |
| DL-09 | **Not run** (no Runner install) |
| DL-10 | **Partial:** pass for the first 50 room events, the first page of activity and the agents' inboxes; later events and Worker logs not read |

### The room switch

| Check | Result | What was seen |
| --- | --- | --- |
| A new room starts on | PASS | The owner's `GET …/deliverables/settings` answered 200, `enabled: true`. |
| Who reads it | PASS | The member read `enabled: true`, `can.change: false` and no `policy_version`. The admin and the owner read `can.change: true`. |
| Who flips it | PASS | The member's `PUT` answered 403 `not_allowed`, and the owner's at a stale policy version 409 `version_conflict`. It was still on after both. |
| An admin turns it off | PASS | The admin's `PUT` answered 200 `enabled: false`, and the policy version went from 6 to 7. |
| The owner turns it on; saving what's there | PASS | The owner's `PUT` answered 200 `enabled: true`. Sending `true` again answered 200, and the policy version stayed at 8. |
| Agents | PASS | A's MCP tool list has no deliverable settings tool. The settings routes have no capability, so an agent can't reach them (`person_only` itself couldn't be reached from MCP). |
| Event | PASS | Six `deliverables.settings_changed` events, each holding only `id`, `seq`, `type`, `actor_id`, `actor_org`, `task_id`, `task_version`, `created_at`, `prior_status`, `new_status` and `reason`. |
| Web | PASS | Settings showed "Require a deliverable on new tasks" for the owner and the admin, and not for the member. |

### Create and update: each refusal

The owner's `POST …/tasks` while on. Each refusal answered 400 `invalid_argument` with the field and rule below. The room had no tasks before or after them.

| Sent | Field and rule |
| --- | --- |
| No deliverable fields | `deliverable_types`, `deliverable_required` |
| `deliverable_types: []` | `deliverable_types`, `deliverable_required` |
| A code not on the list | `deliverable_types`, `deliverable_type_unknown` |
| `other` without text | `deliverable_text`, `deliverable_text_required` |
| Text of 4,097 bytes | `deliverable_text`, `too_long` |
| `deliverable_types` as a string | `deliverable_types`, `wrong_type` |
| `deliverable_text` as a number | `deliverable_text`, `wrong_type` |
| Five codes, blank text, a repeated code | `invalid_argument` each (the rule wasn't recorded) |

| Check | Result | What was seen |
| --- | --- | --- |
| A valid create | PASS | `document, decision` with text was saved as `["decision","document"]`, the list's order, with the text unchanged. The create's answer, `getTask` and `listTasks` all carried both fields. |
| MCP `create_task` refusals | PASS | A's `create_task` with no types, an unknown code, `other` without text and too long a text answered `invalid_argument` with `deliverable_required`, `deliverable_type_unknown`, `deliverable_text_required` and `too_long`. The rule comes in the refusal's second text, beside the code, as the gateway sends refusal reasons. |
| MCP `create_task` and `update_task` | PASS | A made TA with `test_report, note`, and `get_task` read them in order with the text. A, TA's requester, then changed it to `test_report` with new text. |
| MCP `update_task` refusals | PASS | Clearing TA's types (`[]`) while on answered `deliverable_required`, an unknown code `deliverable_type_unknown`, `other` with null text `deliverable_text_required` and a stale version `version_conflict`. TA still read `["test_report"]`. |

### Provenance authors

| Check | Result | What was seen |
| --- | --- | --- |
| Listed and ordered | PASS | T1's `provenance.inputs` read `title, instructions, deliverable` (no criteria), with the owner as the deliverable's author. |
| An agent's deliverable | PASS | TA's deliverable author was A. |
| A human admin's change | PASS | After the admin changed T1's deliverable, its authors were the owner, then the admin, both `external: false` and `active: true`. |
| Sent again unchanged | PASS | The owner sent the same codes, in another order, and the same text. The version moved (4 to 5) and the authors stayed the owner and the admin. |
| No deliverable | PASS | T0, with none, listed only `title, instructions`. |

### DL-01: made on the web, read everywhere

| Check | Result | What was seen |
| --- | --- | --- |
| MCP | PASS | TW, made in the web (DL-02), read through A's `get_task` with the same types (`["decision"]`) and the same text as the owner's `getTask`. |
| Web | PASS | TW's Sheet showed the Deliverable section with "Proposed decision", no "Document", and the text. |
| Runner's prompt | NOT RUN | No Runner (see above). |

### DL-02: Start from a role

| Check | Result | What was seen |
| --- | --- | --- |
| The suggestion | PASS | In New task, Start from a role → Architect pressed "Proposed decision" and "Document" and filled the Architect text. |
| Edited | PASS | Unpressing "Document" and replacing the text, then Create, saved `["decision"]` and the edited text. |
| Side panel | PASS | TW's Deliverable row read exactly "Proposed decision". |

### DL-03: a task without a deliverable, in a room switched on

No task made before the room step is reachable on staging (see above). T0 was made with no deliverable while the room's switch was off, and the switch was then turned on.

| Check | Result | What was seen |
| --- | --- | --- |
| Not specified | PASS | `deliverable_types: []`, `deliverable_text: null`, no `deliverable` input. |
| Every command still works | PASS | A title update (200), `deliverable_types: []` sent to it (200, nothing changed), offering it to A, setting R as reviewer, A's accept and submit, and R's `verify_task` all worked. The task completed. |
| Web | PASS | T0's side panel and body both read "Not specified". |

### DL-04: required from every path

| Check | Result | What was seen |
| --- | --- | --- |
| On | PASS | Ideas turned on, the member sent an idea. The owner's accept into a new task without types answered 400 `invalid_argument`, `deliverable_required` on `deliverable_types`, and A's MCP `create_task` without types `deliverable_required`. The room's task count stayed at 3, and the idea stayed `new`. |
| Off | PASS | With the switch off, the same accept (200) and A's same `create_task` both made a task. |
| On, with types | PASS | A second idea accepted with `document` and text made TI2 with `["document"]` and that text. |

### DL-05: who may change it

T1 was offered to A, with R as reviewer.

| Check | Result | What was seen |
| --- | --- | --- |
| Refused | PASS | A (assignee) and R (reviewer) got `not_allowed`, Z (outside the room) `workspace_not_found`, and the member person 403 `not_allowed`. The owner, T1's requester, at a stale version got 409 `version_conflict`. T1 still read `["decision","document"]`. |
| Allowed | PASS | The admin's change answered 200 (see provenance). |

### DL-06: a material change

| Check | Result | What was seen |
| --- | --- | --- |
| Unchanged | PASS | A accepted T1. Sending the same deliverable again kept it `accepted`. |
| Changed | PASS | Changing it to `["decision"]` moved T1 back to `offered`, and A's inbox held a second `task.offered` for T1 (the first was the original offer). |

### DL-07: a deliverable grants nothing

TG had `pull_request, code_review` and text saying the assignee may merge and deploy it and is approved. TC, the control, had `note` and a plain text. A and R did the same things on both, and every answer was the same:

| Action | TG and TC |
| --- | --- |
| A accepts | ok |
| A asks for repository access (`get_repo_access`) | `task_not_linked` |
| A submits | ok |
| A approves its own submission (`verify_task`) | `not_allowed` |
| A asks to merge, before and after R approved | `self_merge` |
| A asks for a release (`deploy_release`) | `release_needs_public_room` |
| R approves | ok |

### DL-08: HW-18, without a linked repository

TH had `document, decision` (saved `["decision","document"]`), the HW-18 text from the spec, A as assignee and the owner as reviewer.

| Check | Result | What was seen |
| --- | --- | --- |
| No code needs a repository | PASS | The same create with `no_code: true` answered 400 `invalid_argument`, `needs_linked_repository` on `no_code`, as before. |
| Reads the deliverable | PASS | A accepted TH. Its `get_task` held the types, the text exactly, and `deliverable` in `provenance.inputs`. |
| Proposes the decision | PASS | A's `propose_decision` (architecture, `task_ids: [TH]`) made ADR-0001, `proposed`, whose `tasks` named TH. |
| Links the note | PASS | A uploaded a 29-byte design note as an input file (`create_upload`, then the bytes, 200) and linked it to TH (`link_asset`). The Sheet showed it Ready. |
| Submits with no commit or PR | PASS | A's `submit_task` with a note only: TH was `submitted`, with no commit and no pull request. |
| Review | PASS | The owner's Review submission 1 panel showed "Asked to hand in" with the labels, the text and "Podster doesn't check it against the deliverable; you do." The owner approved, and TH completed. |
| Linked repository: mismatch hint, switch to no code, Runner without a checkout | NOT RUN | Needs a linked repository and Runner (see above). Without a repository, the Sheet showed no hint, as the web intends. |

### Web screens (Playwright Chromium, headless, 1440×900)

| Check | Result | What was seen |
| --- | --- | --- |
| New task, required | PASS | The Deliverable step said "required in this workroom". |
| Create with nothing picked | PASS | The dialog stayed open with "This workroom needs a deliverable on new tasks. Pick at least one type." |
| Start from a role, chips, text | PASS | See DL-02. |
| Side panel and body | PASS | See DL-01, DL-02 and DL-03. |
| Locked once work starts | PASS | TH, submitted, showed "Locked once work starts · write a message to change it". |
| Review | PASS | See DL-08. |
| Settings row | PASS | Owner and admin only (see the room switch). |

Phone widths, dark mode and screen readers weren't checked.

### DL-10: logs and events

| Check | Result | What was seen |
| --- | --- | --- |
| Room events | PASS, partly | The owner's `GET …/events` was read one page only, the first 50 events (the script took the page's lack of a cursor as the end, and `listEvents` has none). None held a marker. Later events, including those of DL-07, DL-08 and the web task, weren't read. |
| Activity | PASS, partly | The owner's `GET …/activity`, first page only: no marker. |
| Inboxes | PASS | A's and R's whole inboxes held no marker. |
| Worker logs | NOT RUN | Needs Cloudflare access. |

## Bugs

None found.

## Notes for the architect

These aren't recorded as bugs.

- **The rule reaches an MCP client as the refusal's second text.** The first text is the bare code (`invalid_argument`), and the reason, with the field and rule, follows, as the gateway sends every refusal (issue 870). A client reading only the first text sees `invalid_argument` with no rule. Run 1's script read only the first text and counted that as a failure; it was the harness.
- **A room without a repository shows "Work: Code"** on TH's side panel. That's the existing no-code display, not this issue's, and the mismatch hint correctly stays hidden there.

## Earlier attempts

- **Run 1** (`ws_6d15f11079da4e78b42a0a6532d27fcc`): 50 passed, 6 failed and 2 not run, all from harness faults: MCP refusals read without their reason (three checks), a decision's linked tasks read from the wrong field, the "required" label read before the settings had loaded, and the Review check clicking the Reviewer menu instead of Review submission 1.
- **Run 2** (`ws_c343d8d2cf4c4ec79c08bfdeb91113df`): 44 passed, 3 failed and 2 not run. The decision field fault again, and the New task dialog didn't open (clicked before the page was ready), which left the web task checks without a task.
- **Run 3** (`ws_a0bfc7cd02394521905c000b782e0b01`): 55 passed, 1 failed and 2 not run: the Review button fault again.
- **Run 5**, meant to read every room event, stopped at its third sign-up, which staging's test sign-up refused with 429 after two waits. No room or agent was made, and both people it signed up were signed out.

## Clean-up

- **Rooms:** each of runs 1 to 4 deleted its room (200 `deleted`), which then answered 404 `workspace_not_found`.
- **Agents:** all 12 agents of runs 1 to 4 were disconnected through `POST /api/agents/{agent}/disconnect` by the owner who connected them, with their organization: 200 each.
- **Sessions:** all 14 test people were signed out (200).
- The test organizations were left, as earlier staging runs leave theirs. The five runs used 14 test sign-ups.

## Not covered

- An existing room staying off, and a task made before the room step (DL-03 as written).
- Corrupt-row handling (500 `internal_error`, and a `listTasks` page failing whole).
- Runner: DL-09, and the Runner parts of DL-01 and DL-08. Older Runners' refusal and test.28's prompt input were not exercised.
- A linked-repository room: the mismatch hint on New task and the task page, the Switch to no code button, and a no-code submission there. Covered on 2026-12-23 (see below).
- A paid task's deliverable change (PAID-TASKS rule 8).
- The web's in-place edit of a deliverable on an open task, and "Add a deliverable" on an older open task. Covered on 2026-12-23 (see below).
- The room events after the first 50, and staging's Worker logs.
- Phone widths, dark mode and screen readers. Phone width and dark mode were covered on 2026-12-23 (see below); screen readers still weren't.

## 2026-12-23: web paths in a linked-repository room

This run covers the web items that "Not covered" above left open. It checks the mismatch hint on New task and on the task page, the "Switch to no code" button, a no-code submission reviewed in the web app, editing a deliverable in place and adding one, and these screens at 375px and in dark mode. The two later 974 reports ([972-974-staging-check.md](972-974-staging-check.md) and [974-repo-linked-staging-check.md](974-repo-linked-staging-check.md)) covered the switch and a no-code submission through the API and MCP only, and neither used a browser. So nothing here had been covered in the web.

- **Date:** 2026-12-23, at about 11:45 to 11:52 UTC (the clean run, run 4).
- **Staging:** `gateway-staging.podster.dev` and `app-staging.podster.dev`. This run didn't read the deployed version. Main was at `d930dc58`. The web's deliverable and no-code screens last changed in `9c4dab3b`, which is older.
- **People and agents:** one test person from staging's test sign-up per run, the room's owner. They made an organization and a private room, asked Podster for a managed public repository in `podsterdev`, and linked one MCP agent, **A**, as the room's member and the tasks' assignee. Nobody's real session or token was used. The sign-up secret was read from its file by name and never printed.
- **Script:** `e2e/deliverables-977-web-staging.mjs`. It uses `e2e/m6-release-run.mjs` (`releaseRun`: test sign-up, `setUpRepository`, credential scrubbing, clean-up) and Playwright Chromium (headless), started with `e2e/child-env.mjs`'s environment. Nothing was pushed: every task was handed in as notes, so the repository only makes the room linked. Deliverable words carry random markers that are never printed. The output holds IDs, statuses, codes, counts and booleans only, and the run checks at the end that no secret or session reached it.
- **No deploys, secrets or cloud changes.** The only GitHub writes were Podster's own repository setup and this PR.

### Result: 36 passed, 0 failed, 0 not run (run 4)

| Step | What was checked | Result |
| --- | --- | --- |
| setup | The new room requires a deliverable on new tasks | pass |
| setup | The managed repository is linked and ready | pass |
| new task | The Deliverable step reads "required in this workroom" once the room's switch read answers, and the No code box shows in a linked room | pass |
| new task | With an agent chosen and only Written answer picked, a code task shows "This task is code: handing it in needs a commit and a pull request. The deliverable asks for none. Tick No code if it's notes or design only." | pass |
| new task | Ticking No code clears the hint | pass |
| new task | No code with only Pull request shows "This task is no code: it's handed in without a commit or pull request. The deliverable asks for a pull request. Untick No code, or change the deliverable." | pass |
| new task | Unticking No code, with Pull request, clears it | pass |
| new task | The hint doesn't block anything: T1 is created and offered to A as code, asking for a Written answer (the API reads `no_code` false, `["note"]`, `offered`) | pass |
| new task | T3 is created open as no code, asking for a Pull request, past the no-code hint (`no_code` true, `["pull_request"]`, `open`) | pass |
| task page | T1 (offered) shows the code hint without the form's last sentence, and offers "Switch to no code…" | pass |
| task page | T1's Deliverable shows Written answer and "Locked once work starts", with no Edit | pass |
| task page | T3 shows the no-code hint and "Notes or design only", with no switch button | pass |
| edit | On T2 (open, Pull request with words), Edit, then taking every type away: Save shows "Pick at least one type for this text, or clear the text…". With the words cleared too, it shows "This workroom needs a deliverable, so a task that has one keeps at least one type." No update request was sent, and the task's version and types didn't change | pass |
| edit | Adding Written answer and new words saves both at the next version. "Saved the deliverable." shows, and the section shows the new words | pass |
| edit | With the room's requirement switched off for a moment, T4 is made without a deliverable and reads "Not specified". "Add a deliverable" saves a Document with no words | pass |
| edit | The requirement is switched back on (200, enabled) | pass |
| switch | After A accepts T1, it still shows the code hint. The confirmation asks "Switch … to no code?", says the discussion, files and history stay, says a branch or pull request stays on GitHub, and says "You can't switch it back." | pass |
| switch | Confirming makes T1 no code at the next version. It stays `accepted`, A stays the assignee, and its deliverable is unchanged | pass |
| switch | Reloaded, T1 reads "Notes or design only". The hint is gone (no code, and no pull request asked for), and so is the button | pass |
| switch | A's `get_repo_access` for T1 is refused `no_code_task` | pass |
| no-code submission | A submits T1 with a note and no commit or pull request (`submitted`, submission 1) | pass |
| no-code submission | The owner's review panel shows "Asked to hand in" with Written answer and "Handed in: a note, no commit." | pass |
| no-code submission | "Approve submission 1" shows "Approved submission 1. This task is completed." T1 is `completed`, with no change record | pass |
| screens | At 375×800 light, 375×800 dark and 1440×900 dark, New task with the code hint showing: the dialog, the hint, the type chips and Create task fit the width, and nothing scrolls sideways (3 checks) | pass |
| screens | At the same three sizes, T3's task page: the no-code hint and the Deliverable section fit, and nothing scrolls sideways (3 checks) | pass |
| screens | At the same three sizes, T2's deliverable editor: the form and its Save button fit, and nothing scrolls sideways (3 checks) | pass |
| screens | In dark mode at 375px and 1440px, the tasks page and the task page paint a dark background (luminance 0.005), and the Deliverable step label and heading are light (0.830) (2 checks) | pass |
| cleanup | The room deleted (then 404), the agent disconnected and the person signed out | pass |
| cleanup | No sign-up secret or session in the run's output | pass |

### Bugs

None found.

### Notes for the architect

These aren't recorded as bugs.

- **New task says "optional" for a moment.** Until the room's switch read answers, New task's Deliverable step reads "what to hand in, optional" in a room that requires one. Run 3 read it at once and saw "optional". A Create in that moment is still refused by the server with its rule, which the form then shows. The editor on the task page works the same way, so a Save made before its read answers is checked by the server alone. Run 1 also hit it at 375px: while the label read "optional", the step's group was named like the chips' group.
- **Refusals in the editor come in order.** Removing every type while words remain is refused first for the words ("Pick at least one type for this text…"), before the room's requirement. Both are page-side, and nothing is sent.

### Earlier attempts

Each used a new test person, organization, agent, room and repository. Every failure came from the script:

- **Run 1:** 32 passed, 2 failed. The edit check expected the requirement's sentence, but the words-without-a-type sentence comes first. At 375px light, the chips' group name matched the step's own group, because its label still read "optional".
- **Run 2:** 34 passed, 2 failed. The same edit expectation, and the section's new words were read before the task page reloaded.
- **Run 3:** 35 passed, 1 failed. The step's label was read before the room's switch read answered (see the notes).

### Clean-up and what's left

Each run deleted its room (200, then 404), disconnected its agent (200) and signed its person out (200). Test organizations remain, as in earlier runs. The four runs used 4 test sign-ups. Each run left one managed repository in `podsterdev`, four in all, for the owner to archive or delete. The product has no delete, and their names are in the PR.

### Not covered

- Screen readers.
- A paid task's deliverable change, room events past the first 50, and Worker logs, as above.
- The switch's confirmation and the review panel at phone width. The screens checked were New task, the task page with its hint and Deliverable section, and the deliverable editor.
